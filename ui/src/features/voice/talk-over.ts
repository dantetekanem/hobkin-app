/**
 * Lets the user talk over hobkin while hobkin talks through the same Mac's speakers.
 *
 * The microphone also hears the speakers, so a loud frame can be the user or hobkin's own echo. Level alone cannot
 * tell them apart. This asks the room: at the first sign of a voice it turns hobkin down. An echo gets quieter with
 * the speakers. A person does not, and then hobkin stops.
 *
 * Nothing the user said while hobkin talked is dropped: frames wait here, and go out from just before the first word.
 */

/** hobkin's volume while this listens for who is talking: 12 dB down. */
export const DUCKED_VOLUME = 0.25

/** Quieter than this is a room, not a voice. Loudness is the root mean square of a frame, from 0 to 1. */
const VOICE_FLOOR = 0.018
const NOISE_MARGIN = 3
/** How far above the expected echo a frame must be to count as a sign of a voice. */
const ECHO_MARGIN = 1.6
/** The same, once hobkin is down: an echo followed it down by a factor of four, and a voice did not. */
const PROBE_MARGIN = 1.6

/** So loud next to the speakers that turning hobkin down to ask is not needed. */
const CLEAR_FLOOR = 0.03
const CLEAR_NOISE_MARGIN = 4
const CLEAR_ECHO_MARGIN = 3.5
const CLEAR_OUTPUT_SHARE = 0.35

/** Frames are 40 ms. */
const SIGN_FRAMES = 2
const SIGN_WINDOW = 3
const CLEAR_FRAMES = 4
const CLEAR_WINDOW = 6
/** How long an echo made before the volume went down can still arrive. */
const SETTLE_FRAMES = 5
const PROBE_FRAMES = SETTLE_FRAMES + 10
const PROBE_QUIET_FRAMES = 4
/** The shortest sound that is a word, such as "stop", and not a knock or a crackle. */
const WORD_FRAMES = 6
/** A pause this long starts a new sentence. */
const PAUSE_FRAMES = 10
/** Sent from before the first loud frame, since words start quietly. */
const LEAD_FRAMES = 4
const HELD_FRAMES = 25
/** Hearing hobkin alone for this long is enough to know how much of it the microphone picks up. */
const KNOWN_FRAMES = 25

const FIRST_ECHO = 0.25
const LEAST_ECHO = 0.02
const ECHO_DECAY = 0.95
const AUDIBLE_OUTPUT = 0.01

/**
 * hold: keep waiting. duck: turn hobkin down and keep listening. restore: it was an echo, so turn hobkin back up.
 * open: the user is talking, so stop hobkin and send what they said.
 */
export type TalkOverAct = 'hold' | 'duck' | 'restore' | 'open'

export interface TalkOverStep<Frame> {
  act: TalkOverAct
  /** What the user said so far, oldest first. Only with `open`. */
  send: Frame[]
}

interface Held<Frame> { frame: Frame; loud: boolean; clear: boolean }

/** hobkin is turned down, to hear whether the loud sound goes down with it. */
interface Probe { age: number; mic: number; output: number; signs: number; after: number; voice: number; quiet: number }

export class TalkOver<Frame> {
  #held: Held<Frame>[] = []
  #probe: Probe | null = null
  #noise = VOICE_FLOOR / NOISE_MARGIN
  /** The share of hobkin's own sound that comes back through the microphone, learned as hobkin talks. */
  #echo = FIRST_ECHO
  #known = 0

  /** A frame heard while hobkin is silent. It only teaches how loud the room is. */
  listen(mic: number): void {
    this.#noise = mic < this.#noise ? this.#noise * 0.8 + mic * 0.2 : Math.min(this.#noise * 1.005 + 1e-6, 0.03)
  }

  /**
   * A frame heard while hobkin talks, or while its last words still ring in the room.
   * `output` is the loudest hobkin was, at full volume, over the time an echo takes to arrive.
   */
  hear(frame: Frame, mic: number, output: number, playing = true): TalkOverStep<Frame> {
    const probe = this.#probe
    if (probe) probe.age += 1
    const settled = probe !== null && probe.age > SETTLE_FRAMES
    const share = probe ? this.#ratio(probe.mic, probe.output) : this.#echo
    const room = Math.max(VOICE_FLOOR, this.#noise * NOISE_MARGIN)
    const echo = settled ? output * DUCKED_VOLUME * share * PROBE_MARGIN : output * this.#echo * ECHO_MARGIN
    const loud = mic > Math.max(room, echo)
    const clear = loud && this.#known >= KNOWN_FRAMES && mic > Math.max(
      CLEAR_FLOOR, this.#noise * CLEAR_NOISE_MARGIN, output * this.#echo * CLEAR_ECHO_MARGIN, output * CLEAR_OUTPUT_SHARE,
    )
    this.listen(mic)
    this.#held.push({ frame, loud, clear })
    if (this.#held.length > HELD_FRAMES) this.#held.shift()

    // hobkin's last words are over, so there is nothing to turn down and little left to echo.
    if (!playing) return this.#recent(SIGN_WINDOW, 'loud') >= SIGN_FRAMES ? this.#open() : { act: 'hold', send: [] }
    if (this.#recent(CLEAR_WINDOW, 'clear') >= CLEAR_FRAMES) return this.#open()
    if (probe) return this.#ask(probe, { mic, output, loud, settled })
    if (this.#recent(SIGN_WINDOW, 'loud') >= SIGN_FRAMES) {
      this.#probe = { age: 0, mic, output, signs: SIGN_FRAMES, after: 0, voice: 0, quiet: 0 }
      return { act: 'duck', send: [] }
    }
    if (!loud && output > AUDIBLE_OUTPUT) this.#learn(mic, output, room)
    return { act: 'hold', send: [] }
  }

  /** hobkin's sound is over and nobody was found talking. A word that had just begun still goes out. */
  end(): Frame[] {
    const begun = this.#held.at(-1)?.loud || this.#recent(CLEAR_WINDOW, 'clear') >= CLEAR_FRAMES - 1
    const send = begun ? this.#sentence() : []
    this.reset()
    return send
  }

  /** Forgets what is held. What was learned about the room stays. */
  reset(): void {
    this.#held = []
    this.#probe = null
  }

  #ask(probe: Probe, heard: { mic: number; output: number; loud: boolean; settled: boolean }): TalkOverStep<Frame> {
    const ratio = this.#ratio(heard.mic, heard.output)
    if (!heard.settled) {
      if (heard.loud) {
        probe.mic += heard.mic
        probe.output += heard.output
        probe.signs += 1
      }
      return { act: 'hold', send: [] }
    }
    if (heard.loud) {
      probe.voice += 1
      probe.quiet = 0
      if (probe.voice >= SIGN_FRAMES) return this.#open()
    } else {
      probe.quiet += 1
      probe.after = Math.max(probe.after, ratio / DUCKED_VOLUME)
    }
    if (probe.quiet < PROBE_QUIET_FRAMES && probe.age < PROBE_FRAMES) return { act: 'hold', send: [] }
    const share = this.#ratio(probe.mic, probe.output)
    // An echo keeps its share of the sound at any volume. A sound that did not ended by itself: a short word, or a knock.
    const ended = probe.after < share / 2
    if (ended && probe.signs >= WORD_FRAMES && this.#known >= KNOWN_FRAMES) return this.#open()
    this.#echo = Math.max(this.#echo, ended ? Math.min(share, this.#echo * 1.5) : share)
    this.#known += 1
    this.#probe = null
    return { act: 'restore', send: [] }
  }

  #learn(mic: number, output: number, room: number): void {
    this.#known += 1
    const heard = mic > room ? this.#ratio(mic, output) : 0
    this.#echo = Math.max(this.#echo * ECHO_DECAY, heard, LEAST_ECHO)
  }

  #ratio(mic: number, output: number): number {
    return Math.min(1, mic / Math.max(output, AUDIBLE_OUTPUT))
  }

  #open(): TalkOverStep<Frame> {
    const send = this.#sentence()
    this.reset()
    return { act: 'open', send }
  }

  #recent(window: number, sign: 'loud' | 'clear'): number {
    return this.#held.slice(-window).filter((held) => held[sign]).length
  }

  /** From just before the sentence being said now, to the latest frame. */
  #sentence(): Frame[] {
    let start = this.#held.length
    let pause = 0
    for (let i = this.#held.length - 1; i >= 0 && pause < PAUSE_FRAMES; i--) {
      if (this.#held[i]!.loud) {
        start = i
        pause = 0
      } else pause += 1
    }
    return this.#held.slice(Math.max(0, start - LEAD_FRAMES)).map((held) => held.frame)
  }
}
