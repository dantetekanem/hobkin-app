import { spawn, type ChildProcess } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Played, Spoken } from '#shared/protocol/replies.ts'

/**
 * Native macOS playback for gloss speech (_specs/093-reply-glosses). Playing directly through `/usr/bin/afplay`
 * bypasses WKWebView's Web Audio pipeline so speech stays audible and resists page re-renders, popover closes,
 * HMR updates, and WebKit audio-session wedges.
 */

const AFPLAY = '/usr/bin/afplay'
/** How many synthesized glosses are kept in memory, so repeat clicks start at once. */
const KEPT_CLIPS = 40
/** Brief window after spawn to catch immediate `afplay` failures (missing binary, unreadable file, CoreAudio init error). */
const STARTUP_CHECK_MS = 40
/** Escalation delay if a stopped `afplay` process does not exit promptly on SIGTERM. */
const KILL_GRACE_MS = 400

interface CachedClip {
  bytes: Buffer
  type: string
}

interface ActivePlayback {
  child: ChildProcess
  release: () => void
  killTimer: ReturnType<typeof setTimeout> | null
}

export type AudioSpawner = (command: string, args: readonly string[], options: { shell: false; stdio: ['ignore', 'ignore', 'pipe'] }) => ChildProcess

export interface ReplyAudioOptions {
  say: (by: string, text: string, lang: string | null) => Promise<Spoken>
  canPlay?: boolean
  afplay?: string
  spawnProcess?: AudioSpawner
  startupCheckMs?: number
  log?: (line: string) => void
}

const clipKey = (by: string, text: string, lang: string | null): string => `${by}\u0000${lang ?? ''}\u0000${text}`

function extensionOf(type: string): string {
  switch (type.toLowerCase()) {
    case 'audio/mpeg':
    case 'audio/mp3':
      return '.mp3'
    case 'audio/mp4':
    case 'audio/m4a':
    case 'audio/aac':
      return '.m4a'
    case 'audio/aiff':
    case 'audio/x-aiff':
      return '.aiff'
    default:
      return '.wav'
  }
}

function asciiAt(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!)
}

/** Exact duration in milliseconds of a PCM RIFF/WAVE clip, or null when the bytes are not a readable WAV. */
export function wavDurationMs(bytes: Uint8Array): number | null {
  if (bytes.byteLength < 44) return null
  if (asciiAt(bytes, 0) !== 'RIFF' || asciiAt(bytes, 8) !== 'WAVE') return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let byteRate = 0
  let dataSize = 0
  let pos = 12
  while (pos + 8 <= bytes.byteLength) {
    const id = asciiAt(bytes, pos)
    const size = view.getUint32(pos + 4, true)
    const payload = pos + 8
    if (payload > bytes.byteLength) break
    if (id === 'fmt ' && size >= 16 && payload + 16 <= bytes.byteLength) {
      byteRate = view.getUint32(payload + 8, true)
    } else if (id === 'data') {
      dataSize = Math.min(size, bytes.byteLength - payload)
    }
    const step = 8 + size + (size % 2)
    if (step <= 8 || pos + step > bytes.byteLength) break
    pos += step
  }
  return byteRate > 0 && dataSize > 0 ? Math.ceil((dataSize / byteRate) * 1000) : null
}

export class ReplyAudio {
  private readonly say: ReplyAudioOptions['say']
  private readonly canPlay: boolean
  private readonly afplay: string
  private readonly spawnProcess: AudioSpawner
  private readonly startupCheckMs: number
  private readonly log: (line: string) => void
  private readonly cache = new Map<string, CachedClip>()
  private readonly pending = new Map<string, Promise<CachedClip>>()
  private generation = 0
  private active: ActivePlayback | null = null
  private openingRecording = false

  /** Restarting the host would close its speaker, even when the window itself stays open. */
  get busy(): boolean { return this.openingRecording || this.active !== null }

  constructor(options: ReplyAudioOptions) {
    this.say = options.say
    this.canPlay = options.canPlay ?? process.platform === 'darwin'
    this.afplay = options.afplay ?? AFPLAY
    this.spawnProcess = options.spawnProcess ?? ((command, args, opts) => spawn(command, args, opts))
    this.startupCheckMs = options.startupCheckMs ?? STARTUP_CHECK_MS
    this.log = options.log ?? (() => {})
  }

  private async load(by: string, text: string, lang: string | null): Promise<CachedClip> {
    const key = clipKey(by, text, lang)
    const kept = this.cache.get(key)
    if (kept) {
      this.cache.delete(key)
      this.cache.set(key, kept)
      return kept
    }
    const inflight = this.pending.get(key)
    if (inflight) return inflight
    const fetched = this.say(by, text, lang)
      .then(({ audio, type }) => {
        const clip: CachedClip = { bytes: Buffer.from(audio, 'base64'), type }
        this.cache.delete(key)
        this.cache.set(key, clip)
        for (const oldest of this.cache.keys()) {
          if (this.cache.size <= KEPT_CLIPS) break
          this.cache.delete(oldest)
        }
        return clip
      })
      .finally(() => {
        this.pending.delete(key)
      })
    this.pending.set(key, fetched)
    return fetched
  }

  /** Stops any active or in-flight playback. Answers true when an active audio process was stopped. */
  stop(): boolean {
    this.generation += 1
    this.openingRecording = false
    const current = this.active
    this.active = null
    if (!current) return false
    if (current.killTimer) {
      clearTimeout(current.killTimer)
      current.killTimer = null
    }
    try {
      current.child.kill('SIGTERM')
    } catch {
      // Already exited.
    }
    current.killTimer = setTimeout(() => {
      current.killTimer = null
      try {
        current.child.kill('SIGKILL')
      } catch {
        // Already exited.
      }
      current.release()
    }, KILL_GRACE_MS)
    current.killTimer.unref()
    return true
  }

  /** Drops cached clips (all, or for one integration), e.g. when an integration is paused or restarted. */
  clear(by?: string): void {
    if (!by) {
      this.cache.clear()
      return
    }
    const prefix = `${by}\u0000`
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) this.cache.delete(key)
    }
  }

  /** Synthesizes (or reuses cached) speech and plays it directly via macOS `afplay`. */
  async play(by: string, text: string, lang: string | null): Promise<Played> {
    if (!this.canPlay) return { played: false }
    this.stop()
    const token = this.generation
    const clip = await this.load(by, text, lang)
    if (token !== this.generation) return { played: true, durationMs: 0 }

    const dir = await mkdtemp(join(tmpdir(), 'hobkin-gloss-'))
    const removeDir = () => {
      void rm(dir, { recursive: true, force: true }).catch(() => {})
    }
    if (token !== this.generation) {
      removeDir()
      return { played: true, durationMs: 0 }
    }

    const file = join(dir, `clip${extensionOf(clip.type)}`)
    try {
      await writeFile(file, clip.bytes, { mode: 0o600 })
    } catch (error) {
      removeDir()
      this.log(`Reply audio could not write clip: ${error instanceof Error ? error.message : String(error)}`)
      return { played: false }
    }
    if (token !== this.generation) {
      removeDir()
      return { played: true, durationMs: 0 }
    }

    return this.playFile(file, wavDurationMs(clip.bytes), removeDir, token)
  }

  /** Reserve the same speaker before opening the WAV. Stop or a newer play wins even during disk I/O. */
  async playRecording(open: () => Promise<{ file: string; durationMs: number; cleanup: () => void }>): Promise<Played> {
    if (!this.canPlay) return { played: false }
    this.stop()
    const token = this.generation
    this.openingRecording = true
    try {
      const clip = await open()
      if (token !== this.generation) {
        clip.cleanup()
        return { played: true, durationMs: 0 }
      }
      return this.playFile(clip.file, clip.durationMs, clip.cleanup, token)
    } finally {
      if (token === this.generation) this.openingRecording = false
    }
  }

  private async playFile(file: string, durationMs: number | null, release: () => void, token: number): Promise<Played> {
    let child: ChildProcess
    try {
      child = this.spawnProcess(this.afplay, [file], { shell: false, stdio: ['ignore', 'ignore', 'pipe'] })
    } catch (error) {
      release()
      this.log(`Reply audio could not start ${this.afplay}: ${error instanceof Error ? error.message : String(error)}`)
      return { played: false }
    }

    const playback: ActivePlayback = { child, release, killTimer: null }
    this.active = playback

    let stderr = ''
    child.stderr?.on('data', (chunk: Buffer | string) => {
      if (stderr.length < 512) stderr += String(chunk).slice(0, 512 - stderr.length)
    })

    let cleaned = false
    const cleanup = () => {
      if (cleaned) return
      cleaned = true
      if (playback.killTimer) {
        clearTimeout(playback.killTimer)
        playback.killTimer = null
      }
      if (this.active === playback) this.active = null
      release()
    }

    return await new Promise<Played>((resolve) => {
      let settled = false
      let startupTimer: ReturnType<typeof setTimeout> | null = null
      const finish = (result: Played) => {
        if (settled) return
        settled = true
        if (startupTimer) {
          clearTimeout(startupTimer)
          startupTimer = null
        }
        resolve(result)
      }

      child.once('error', (error) => {
        cleanup()
        this.log(`Reply audio playback error: ${error instanceof Error ? error.message : String(error)}`)
        finish({ played: false })
      })

      child.once('close', (code) => {
        cleanup()
        if (token !== this.generation || code === 0) {
          finish({ played: true, durationMs: 0 })
          return
        }
        const detail = stderr.trim()
        this.log(`Reply audio exited with code ${String(code)}${detail ? `: ${detail}` : ''}`)
        finish({ played: false })
      })

      if (durationMs !== null) {
        child.once('spawn', () => {
          if (settled) return
          startupTimer = setTimeout(() => {
            startupTimer = null
            finish({ played: true, durationMs })
          }, this.startupCheckMs)
          startupTimer.unref()
        })
      }
    })
  }

  close(): void {
    this.stop()
    this.cache.clear()
    this.pending.clear()
  }
}
