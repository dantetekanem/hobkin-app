import type { Gloss, Played } from '#shared/protocol/replies.ts'
import { runCommand } from '@/lib/host/client.ts'
import { RESTART_NEEDED } from '@/lib/host/refusal.ts'
import { windowUpdates } from '@/lib/window-updates.ts'

/**
 * Playback state and controls for reply glosses (_specs/093-reply-glosses).
 *
 * On macOS, playback runs natively in the host via `/usr/bin/afplay` (`replies.play` / `replies.stop`), completely
 * bypassing WKWebView's Web Audio pipeline so speech stays audible and resists popover closes, remounts, and HMR.
 * Where native playback is unavailable (non-macOS, scripted hosts, or an older host before restart), it falls back to
 * `replies.say` decoded through a shared Web Audio context.
 */

/** How many spoken glosses are kept in the browser fallback cache, so Play again is at once. */
const KEPT_SOUNDS = 40
/** Extra time past PCM duration to cover macOS AudioQueue startup before returning the button to Play. */
const NATIVE_TAIL_MS = 250
/** Bound `AudioContext.resume()` so a suspended WebKit context outside a gesture never hangs playback forever. */
const RESUME_TIMEOUT_MS = 500
const UNKNOWN_COMMAND = /^There is no command named "/

export type Sound = 'still' | 'loading' | 'playing'

interface Playing {
  key: string
  phase: 'loading' | 'playing'
  mode: 'host' | 'recording' | 'web'
  release?: () => void
  source: AudioBufferSourceNode | null
  timer: ReturnType<typeof setTimeout> | null
}

const sounds = new Map<string, ArrayBuffer>()
const pendingSounds = new Map<string, Promise<ArrayBuffer>>()
const listeners = new Set<() => void>()
const page = globalThis as typeof globalThis & { webkitAudioContext?: typeof AudioContext }

let playing: Playing | null = null
let sharedAudio: { context: AudioContext; Ctor: typeof AudioContext } | null = null

export const soundKey = (gloss: Pick<Gloss, 'by' | 'lang' | 'shown'>): string => `${gloss.by}\u0000${gloss.lang ?? ''}\u0000${gloss.shown}`

function notifyPlayback(): void {
  for (const listener of listeners) listener()
}

export function subscribePlayback(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function soundPhase(key: string): Sound {
  return playing?.key === key ? playing.phase : 'still'
}

/** One Web Audio context for the page fallback, reused across plays so WebKit does not clip or drop audio on teardown. */
function audioContext(): AudioContext {
  const Ctor = page.AudioContext ?? page.webkitAudioContext
  if (typeof Ctor !== 'function') throw new Error('Audio playback is unavailable in this window.')
  if (sharedAudio && sharedAudio.Ctor === Ctor && sharedAudio.context.state !== 'closed') return sharedAudio.context
  const context = new Ctor()
  sharedAudio = { context, Ctor }
  return context
}

async function resumeBriefly(context: AudioContext): Promise<void> {
  if (context.state === 'running') return
  let timer: ReturnType<typeof setTimeout> | null = null
  try {
    await Promise.race([
      context.resume(),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, RESUME_TIMEOUT_MS)
      }),
    ])
  } catch {
    // Let subsequent decode/start report any real failure without wedging the Play button.
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
}

function stopSource(source: AudioBufferSourceNode | null): void {
  if (!source) return
  source.onended = null
  try {
    source.stop?.()
  } catch {
    // Already stopped or never started.
  }
  try {
    source.disconnect?.()
  } catch {
    // Already disconnected.
  }
}

function stopLocal(): Playing | null {
  const current = playing
  playing = null
  if (!current) return null
  if (current.timer !== null) {
    clearTimeout(current.timer)
    current.timer = null
  }
  stopSource(current.source)
  current.release?.()
  notifyPlayback()
  return current
}

/** Stops what plays, if anything, including native host playback. */
export function stopPlaying(): void {
  const current = stopLocal()
  if (current?.mode === 'host') void runCommand('replies.stop').catch(() => {})
  if (current?.mode === 'recording') void runCommand('voice.stopPlayback').catch(() => {})
}

function isUnsupportedPlayCommand(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  if (error.message === RESTART_NEEDED || UNKNOWN_COMMAND.test(error.message)) return true
  const cause = 'cause' in error ? error.cause : null
  return cause instanceof Error && UNKNOWN_COMMAND.test(cause.message)
}

function isPlayedResult(value: unknown): value is Played {
  return typeof value === 'object' && value !== null && 'played' in value && typeof (value as { played: unknown }).played === 'boolean'
}

/** A gloss's words as audio bytes for the Web Audio fallback: asked once from the integration, then kept. */
async function soundOf(gloss: Gloss): Promise<ArrayBuffer> {
  const key = soundKey(gloss)
  const kept = sounds.get(key)
  if (kept) return kept
  const inflight = pendingSounds.get(key)
  if (inflight) return inflight
  const fetchSound = runCommand('replies.say', { by: gloss.by, text: gloss.shown, ...(gloss.lang ? { lang: gloss.lang } : {}) })
    .then(({ audio }) => {
      const bytes = Uint8Array.from(atob(audio), (letter) => letter.charCodeAt(0)).buffer
      sounds.set(key, bytes)
      for (const oldest of sounds.keys()) {
        if (sounds.size <= KEPT_SOUNDS) break
        sounds.delete(oldest)
      }
      return bytes
    })
    .finally(() => {
      pendingSounds.delete(key)
    })
  pendingSounds.set(key, fetchSound)
  return fetchSound
}

/**
 * Plays a gloss's words, stopping anything that played. Prefers native host playback on macOS (`replies.play`), and
 * falls back to `replies.say` + Web Audio where native playback is unavailable. The sound is the page's, not the
 * word's: a word drawn again, remounted, or scrolled away still lets it finish and keeps its Stop state in sync.
 */
export async function playGloss(gloss: Gloss): Promise<void> {
  const key = soundKey(gloss)
  stopLocal()
  const current: Playing = { key, phase: 'loading', mode: 'host', source: null, timer: null }
  playing = current
  notifyPlayback()

  const args = { by: gloss.by, text: gloss.shown, ...(gloss.lang ? { lang: gloss.lang } : {}) }
  return playNative(current, () => runCommand('replies.play', args), () => soundOf(gloss))
}

async function playNative(current: Playing, start: () => Promise<Played>, fallback: () => Promise<ArrayBuffer>) {
  try {
    const result: unknown = await start()
    if (playing !== current) return
    if (isPlayedResult(result) && result.played) {
      if (result.durationMs <= 0) {
        stopLocal()
        return
      }
      current.phase = 'playing'
      notifyPlayback()
      current.timer = setTimeout(() => {
        if (playing === current) stopLocal()
      }, result.durationMs + NATIVE_TAIL_MS)
      return
    }
  } catch (error) {
    if (playing !== current) return
    if (!isUnsupportedPlayCommand(error)) {
      stopLocal()
      throw error
    }
  }

  current.mode = 'web'
  return playWeb(current, fallback)
}

/** The player owns the update hold and the Stop action, never the mounted message row. */
export async function playRecording(key: string, load: () => Promise<ArrayBuffer>, native?: (current: () => boolean) => Promise<Played>): Promise<void> {
  const release = windowUpdates.hold()
  // A new draft can spend time transferring before it reaches the native player.
  stopPlaying()
  const current: Playing = { key, phase: 'loading', mode: native ? 'recording' : 'web', source: null, timer: null, release }
  playing = current
  notifyPlayback()
  if (native) return playNative(current, () => native(() => playing === current), load)
  return playWeb(current, load)
}

async function playWeb(current: Playing, load: () => Promise<ArrayBuffer>): Promise<void> {
  try {
    const context = audioContext()
    await resumeBriefly(context)
    if (playing !== current) return
    const bytes = await load()
    if (playing !== current) return
    // Decoding takes the bytes it is given, so it gets a copy and the kept sound stays whole.
    const decoded = await context.decodeAudioData(bytes.slice(0))
    if (playing !== current) return
    await resumeBriefly(context)
    if (playing !== current) return
    if (context.state !== 'running') throw new Error('Audio output is suspended. Press Play to retry.')
    const source = context.createBufferSource()
    source.buffer = decoded
    source.connect(context.destination)
    current.source = source
    source.onended = () => {
      if (playing === current) stopLocal()
    }
    source.start()
    if (current.release && Number.isFinite(decoded.duration)) {
      // An interrupted WebKit context may never emit ended. Do not block a pending reload forever.
      current.timer = setTimeout(() => { if (playing === current) stopLocal() }, decoded.duration * 1000 + 1500)
    }
    if (playing === current) {
      current.phase = 'playing'
      notifyPlayback()
    }
  } catch (error) {
    // Stopped or replaced on the way: nothing to say about it.
    if (playing !== current) return
    stopLocal()
    throw error
  }
}

/**
 * Whether an open gloss card should resist closing on `reason`. Explicit dismissals (Escape, clicking outside, close
 * button) always close it; transient hover drops while loading, playing, showing an error, or still hovered, and inline
 * clicks on a spoken phrase, do not.
 */
export function shouldResistGlossClose(
  reason: string | undefined,
  state: { sound: Sound; hasError: boolean; playInline: boolean; hovered: boolean },
): boolean {
  if (reason === 'escape-key' || reason === 'outside-press' || reason === 'close-press') return false
  if (reason === 'trigger-press' && state.playInline) return true
  if (reason === 'trigger-hover') return state.sound !== 'still' || state.hasError || state.hovered
  return false
}

import.meta.hot?.dispose(() => {
  stopLocal()
  if (sharedAudio && sharedAudio.context.state !== 'closed') void sharedAudio.context.close().catch(() => {})
  sharedAudio = null
})
