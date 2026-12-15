import { VOICE_INPUT_RATE } from '#shared/protocol/voice.ts'
import { pcm16Rms, VoiceAudioEngine } from './audio.ts'

type Cursor = { text: string; start: number; end: number }

/** Only replace a selection if it's still the draft the user started with. */
export function insertSpeech(cursor: Cursor, draft: string, transcript: string): Cursor {
  const { start, end } = draft === cursor.text ? cursor : { start: draft.length, end: draft.length }
  const left = draft.slice(0, start), right = draft.slice(end)
  const words = transcript.trim()
  if (!words) return { text: draft, start, end }
  const space = /\S$/u.test(left) && !/^[,.:;!?)]/u.test(words) ? ' ' : ''
  const suffix = /^\S/u.test(right) && !/^[,.:;!?)]/u.test(right) ? ' ' + right : right
  const before = left + space + words
  return { text: before + suffix, start: before.length, end: before.length }
}

export type DictationPhase = 'starting' | 'recording' | 'transcribing' | 'retry' | 'idle'
interface Options {
  ready(signal: AbortSignal): Promise<void>
  transcribe(pcm: ArrayBuffer, signal: AbortSignal): Promise<string>
  insert(words: string): void
  changed(phase: DictationPhase, note?: string): void
}

const BYTES_PER_SECOND = VOICE_INPUT_RATE * 2
const MAX_PENDING = 4

/** Prefer a pause between sentences. Even uninterrupted speech stays within Whisper's 30 s window. */
class SpeechBuffer {
  private frames: { pcm: ArrayBuffer; level: number }[] = []
  private bytes = 0
  private quiet = 0

  push(pcm: ArrayBuffer) {
    const level = pcm16Rms(pcm)
    this.frames.push({ pcm, level })
    this.bytes += pcm.byteLength
    this.quiet = level < 0.008 ? this.quiet + pcm.byteLength : 0
    if (this.bytes >= 12 * BYTES_PER_SECOND && this.quiet >= 0.48 * BYTES_PER_SECOND) return this.take()
    if (this.bytes < 28 * BYTES_PER_SECOND) return
    // Cut at the quietest frame in the final three seconds, retaining the rest for the next clip.
    let cut = this.frames.length, scanned = 0
    for (let i = cut - 1; i >= 0 && scanned < 3 * BYTES_PER_SECOND; i--) {
      const frame = this.frames[i]!
      if (frame.level < this.frames[cut - 1]!.level) cut = i + 1
      scanned += frame.pcm.byteLength
    }
    return this.take(cut)
  }

  take(count = this.frames.length) {
    const frames = this.frames.splice(0, count)
    const length = frames.reduce((total, frame) => total + frame.pcm.byteLength, 0)
    this.bytes -= length
    this.quiet = Math.min(this.quiet, this.bytes)
    // Don't ask Whisper to guess words for long pauses or an empty final clip.
    if (!frames.some(frame => frame.level > 0.002)) return
    const clip = new Uint8Array(length)
    let offset = 0
    for (const { pcm } of frames) {
      clip.set(new Uint8Array(pcm), offset)
      offset += pcm.byteLength
    }
    return clip.buffer
  }
}

/** One user gesture owns one mic and one serial queue. There is no voice assistant or send action here. */
export class Dictation {
  private readonly options: Options
  private readonly abort = new AbortController()
  private readonly speech = new SpeechBuffer()
  private readonly clips: ArrayBuffer[] = []
  private readonly mic: VoiceAudioEngine
  private working = false
  private inserted = false
  private notice?: string
  phase: DictationPhase = 'starting'

  constructor(options: Options) {
    this.options = options
    this.mic = new VoiceAudioEngine({
      onPcmChunk: pcm => {
        if (this.phase !== 'recording') return
        const clip = this.speech.push(pcm)
        if (!clip) return
        this.clips.push(clip)
        if (this.clips.length >= MAX_PENDING) this.stop('Dictation stopped so Hex can catch up.')
        else void this.drain()
      },
      onMicEnded: reason => this.stop(reason),
      onMicMutedChange: muted => { if (muted) this.stop('The microphone was muted.') },
    })
  }

  private update(phase: DictationPhase, note?: string) {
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
      if (!signal.aborted) this.update('recording')
    } catch (error) {
      if (!signal.aborted) this.discard(error instanceof Error ? error.message : 'Could not start dictation.')
    }
  }

  private closeMic() {
    this.mic.stop()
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

  discard(note?: string) {
    this.abort.abort()
    this.mic.stop()
    this.clips.length = 0
    this.update('idle', note)
  }

  private async drain() {
    if (this.working) return
    this.working = true
    const { signal } = this.abort
    try {
      while (this.clips.length) {
        const words = (await this.options.transcribe(this.clips[0]!, signal)).trim()
        if (signal.aborted) return
        if (words) {
          this.options.insert(words)
          this.inserted = true
        }
        this.clips.shift()
      }
      if (this.phase === 'transcribing') this.discard(this.notice ?? (this.inserted ? undefined : 'No speech detected.'))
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
