import type { FrameId } from '#shared/remote/calls.ts'

/** Hobkin's voice: 24,000 samples of two bytes a second. */
const BYTES_PER_MS = 48
/** One frame to the phone holds this much of it, 170 ms. */
const PIECE_BYTES = 8_192
/**
 * The phone gets the voice this far ahead of the ear. More would wait in the relay, which drops what does not fit, and
 * would still arrive after the user talked over it.
 */
const AHEAD_MS = 3_000
/** What was sent is kept for this much sound. The Mac notices a lost line after 30 seconds at the latest. */
const KEPT_BYTES = 40_000 * BYTES_PER_MS

/** Sends one piece and names the frame it went in. Null when the session is over. */
type Play = (pcm: Buffer) => FrameId | null

/** What Hobkin says in a call, on its way to the phone and until the phone surely has it. */
export class SpokenSound {
  readonly #now: () => number
  #play: Play | null = null
  #waiting: Buffer[] = []
  #sent: { frame: FrameId; pcm: Buffer }[] = []
  #sentBytes = 0
  /** When the phone has played everything it was sent. */
  #heardAt = 0
  #timer: ReturnType<typeof setTimeout> | undefined

  constructor(now = Date.now) {
    this.#now = now
  }

  say(pcm: Buffer): void {
    // A turn of the voice service can begin with a sample or two of silence, long before its first word.
    if (pcm.length <= 4 && pcm.every((byte) => byte === 0)) return
    for (let at = 0; at < pcm.length; at += PIECE_BYTES) this.#waiting.push(pcm.subarray(at, at + PIECE_BYTES))
    this.#pump()
  }

  /** The user talked over it, or the call is over. */
  forget(): void {
    this.#waiting = []
    this.#sent = []
    this.#sentBytes = 0
    this.#heardAt = 0
    clearTimeout(this.#timer)
  }

  /** There is a phone to play it. Without `heard` it has nothing of what was sent so far. */
  start(play: Play, heard: FrameId | null): void {
    const last = heard
      ? this.#sent.findLastIndex(({ frame }) => frame.sessionId === heard.sessionId && frame.epoch === heard.epoch && frame.seq <= heard.seq)
      : -1
    this.#waiting = [...this.#sent.slice(last + 1).map((one) => one.pcm), ...this.#waiting]
    this.#sent = []
    this.#sentBytes = 0
    this.#go(play)
  }

  /** The same phone plays on after a hold. */
  resume(play: Play): void {
    this.#go(play)
  }

  #go(play: Play): void {
    this.#play = play
    this.#heardAt = 0
    this.#pump()
  }

  stop(): void {
    this.#play = null
    clearTimeout(this.#timer)
  }

  #pump(): void {
    clearTimeout(this.#timer)
    while (this.#play && this.#waiting.length) {
      const now = this.#now(), early = this.#heardAt - now - AHEAD_MS
      if (early > 0) {
        this.#timer = setTimeout(() => this.#pump(), early)
        this.#timer.unref?.()
        return
      }
      const pcm = this.#waiting[0]!
      const frame = this.#play(pcm)
      if (!frame) return // It waits here for the next session.
      this.#waiting.shift()
      this.#heardAt = Math.max(this.#heardAt, now) + pcm.length / BYTES_PER_MS
      this.#sent.push({ frame, pcm })
      this.#sentBytes += pcm.length
      while (this.#sentBytes > KEPT_BYTES) this.#sentBytes -= this.#sent.shift()!.pcm.length
    }
  }
}
