import { VOICE_INPUT_RATE } from '#shared/protocol/voice.ts'
import { VoiceAudioEngine } from './audio.ts'
import { DictationMeter } from './dictation-meter.ts'

type Cursor = { text: string; start: number; end: number }

export interface DictationSegment {
  startMs: number
  endMs: number
  text: string
}

export interface AudioClip {
  pcm: ArrayBuffer
  startMs: number
  endMs: number
}

export const TRANSCRIBED_AUDIO_PREFIX = '[Transcribed audio]'

/** Only replace a selection if it's still the draft the user started with. */
export function insertSpeech(cursor: Cursor, draft: string, transcript: string): Cursor {
  const { start, end } = draft === cursor.text ? cursor : { start: draft.length, end: draft.length }
  const left = draft.slice(0, start), right = draft.slice(end)
  const words = transcript.trim()
  if (!words) return { text: draft, start, end }
  const text = left.includes(TRANSCRIBED_AUDIO_PREFIX) || words.startsWith(TRANSCRIBED_AUDIO_PREFIX)
    ? words
    : `${TRANSCRIBED_AUDIO_PREFIX} ${words}`
  const space = /\S$/u.test(left) && !/^[,.:;!?)]/u.test(text) ? ' ' : ''
  const suffix = /^\S/u.test(right) && !/^[,.:;!?)]/u.test(right) ? ' ' + right : right
  const before = left + space + text
  return { text: before + suffix, start: before.length, end: before.length }
}

export type DictationPhase = 'starting' | 'recording' | 'transcribing' | 'retry' | 'idle'
interface Options {
  ready(signal: AbortSignal): Promise<void>
  transcribe(pcm: ArrayBuffer, signal: AbortSignal): Promise<string>
  insert(words: string): void
  changed(phase: DictationPhase, note?: string): void
  /** Called once microphone is live right before entering `recording`. */
  onRecordingStarted?(): Promise<void> | void
  /** When true, slices on tighter natural pauses (3-9s) so screen frames align closely to phrases. */
  tightChunking?(): boolean
  /** Called immediately when the microphone stops capturing new audio (including before retry). */
  onMicClosed?(): void
  /** Called after all clips have finished transcribing and before entering `idle` normally. */
  onComplete?(segments: readonly DictationSegment[], durationMs: number): Promise<void> | void
  /** Called when the session is explicitly cancelled or discarded. */
  onDiscard?(): void
}

const BYTES_PER_SECOND = VOICE_INPUT_RATE * 2
const MAX_PENDING = 4

/** Prefer a pause between sentences. Even uninterrupted speech stays within Whisper's 30 s window. */
class SpeechBuffer {
  private frames: { pcm: ArrayBuffer; level: number; startMs: number; endMs: number }[] = []
  private bytes = 0
  private quiet = 0
  private totalBytes = 0

  elapsedMs(): number {
    return Math.round((this.totalBytes / BYTES_PER_SECOND) * 1000)
  }

  push(pcm: ArrayBuffer, level: number, tight = false): AudioClip | undefined {
    const startMs = Math.round((this.totalBytes / BYTES_PER_SECOND) * 1000)
    this.totalBytes += pcm.byteLength
    const endMs = Math.round((this.totalBytes / BYTES_PER_SECOND) * 1000)
    this.frames.push({ pcm, level, startMs, endMs })
    this.bytes += pcm.byteLength
    this.quiet = level < 0.008 ? this.quiet + pcm.byteLength : 0

    const pauseMinSeconds = tight ? 3 : 12
    const pauseQuietSeconds = tight ? 0.4 : 0.48
    const maxSeconds = tight ? 9 : 28
    const scanTailSeconds = tight ? 2 : 3

    if (this.bytes >= pauseMinSeconds * BYTES_PER_SECOND && this.quiet >= pauseQuietSeconds * BYTES_PER_SECOND) {
      return this.take()
    }
    if (this.bytes < maxSeconds * BYTES_PER_SECOND) return
    // Cut at the quietest frame in the final tail window, retaining the rest for the next clip.
    let cut = this.frames.length, scanned = 0
    for (let i = cut - 1; i >= 0 && scanned < scanTailSeconds * BYTES_PER_SECOND; i--) {
      const frame = this.frames[i]!
      if (frame.level < this.frames[cut - 1]!.level) cut = i + 1
      scanned += frame.pcm.byteLength
    }
    return this.take(cut)
  }

  take(count = this.frames.length): AudioClip | undefined {
    const frames = this.frames.splice(0, count)
    const length = frames.reduce((total, frame) => total + frame.pcm.byteLength, 0)
    this.bytes -= length
    this.quiet = Math.min(this.quiet, this.bytes)
    // Don't ask Whisper to guess words for long pauses or an empty final clip.
    const speechFrames = frames.filter(frame => frame.level > 0.002)
    if (!speechFrames.length) return
    const clip = new Uint8Array(length)
    let offset = 0
    for (const { pcm } of frames) {
      clip.set(new Uint8Array(pcm), offset)
      offset += pcm.byteLength
    }
    return {
      pcm: clip.buffer,
      startMs: speechFrames[0]!.startMs,
      endMs: speechFrames[speechFrames.length - 1]!.endMs,
    }
  }
}

/** One user gesture owns one mic and one serial queue. There is no voice assistant or send action here. */
export class Dictation {
  private readonly options: Options
  private readonly abort = new AbortController()
  private readonly speech = new SpeechBuffer()
  private readonly clips: AudioClip[] = []
  private readonly segments: DictationSegment[] = []
  private readonly mic: Pick<VoiceAudioEngine, 'start' | 'stop'>
  private readonly meter = new DictationMeter()
  private working = false
  private inserted = false
  private notice?: string
  phase: DictationPhase = 'starting'

  constructor(
    options: Options,
    openMic = (callbacks: ConstructorParameters<typeof VoiceAudioEngine>[0]): Pick<VoiceAudioEngine, 'start' | 'stop'> => new VoiceAudioEngine(callbacks),
  ) {
    this.options = options
    this.mic = openMic({
      onPcmChunk: pcm => {
        if (this.phase !== 'recording') return
        const tight = this.options.tightChunking?.() === true
        const clip = this.speech.push(pcm, this.meter.note(pcm), tight)
        if (!clip) return
        this.clips.push(clip)
        if (this.clips.length >= MAX_PENDING) this.stop('Dictation stopped so Hex can catch up.')
        else void this.drain()
      },
      onMicEnded: reason => this.stop(reason),
      onMicMutedChange: muted => { if (muted) this.stop('The microphone was muted.') },
    })
  }

  sampleScale() { return this.meter.scale() }

  elapsedAudioMs() { return this.speech.elapsedMs() }

  private update(phase: DictationPhase, note?: string) {
    if (phase !== 'recording') this.meter.clear()
    this.phase = phase
    this.options.changed(phase, note)
  }

  async start() {
    this.update('starting')
    const { signal } = this.abort
    try {
      await this.options.ready(signal)
      if (signal.aborted) return
      await this.mic.start()
      if (signal.aborted) {
        this.mic.stop()
        return
      }
      const started = this.options.onRecordingStarted?.()
      if (started) await started
      if (!signal.aborted) this.update('recording')
    } catch (error) {
      if (!signal.aborted) this.discard(error instanceof Error ? error.message : 'Could not start dictation.')
    }
  }

  private closeMic() {
    this.mic.stop()
    this.options.onMicClosed?.()
    const tail = this.speech.take()
    if (tail) this.clips.push(tail)
  }

  stop(note?: string) {
    if (this.phase === 'starting') return this.discard(note)
    if (this.phase !== 'recording') return
    this.notice = note
    this.update('transcribing')
    this.closeMic()
    void this.drain()
  }

  retry() {
    if (this.phase !== 'retry') return
    this.update('transcribing')
    void this.drain()
  }

  private finish(note?: string) {
    this.abort.abort()
    this.mic.stop()
    this.clips.length = 0
    this.update('idle', note)
  }

  discard(note?: string) {
    if (this.phase !== 'idle') this.options.onDiscard?.()
    this.finish(note)
  }

  private async drain() {
    if (this.working) return
    this.working = true
    const { signal } = this.abort
    try {
      while (this.clips.length) {
        const current = this.clips[0]!
        const words = (await this.options.transcribe(current.pcm, signal)).trim()
        if (signal.aborted) return
        if (words) {
          this.options.insert(words)
          this.segments.push({ startMs: current.startMs, endMs: current.endMs, text: words })
          this.inserted = true
        }
        this.clips.shift()
      }
      if (this.phase === 'transcribing') {
        const completion = this.options.onComplete?.(this.segments, this.speech.elapsedMs())
        if (completion) await completion
        if (signal.aborted) return
        this.finish(this.notice ?? (this.inserted ? undefined : 'No speech detected.'))
      }
    } catch {
      if (signal.aborted) return
      // Keep the failed clip at the head, then the last words recorded while Hex was working.
      if (this.phase === 'recording') this.closeMic()
      this.update('retry', 'Hex couldn’t finish. Retry the remaining audio or discard it.')
    } finally {
      this.working = false
    }
  }
}
