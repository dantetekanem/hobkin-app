import type { FrameId } from '#shared/remote/calls.ts'
import type { VoiceBrainSession, VoiceBrainUtterance } from './brain.ts'
import { redactSecret } from './credentials.ts'
import type { GeminiLiveCallbacks, GeminiLiveClient, GeminiToolCall } from './gemini-live.ts'
import { SpokenSound } from './spoken-sound.ts'

/** The live session a conversation is on: what may go to the phone, for as long as its lease holds. */
export interface TalkLine {
  readonly isLive: boolean
  /** Sends a piece of hobkin's voice and names the frame it went in. */
  play(pcm: Buffer): FrameId
  /** The phone stops playing what it has. */
  hush(): void
  /** What one of the two said, for the phone's screen. */
  said(line: string): void
  /** The voice service listens from now on. */
  ready(): void
  /** The voice service cannot be reached, so nobody would answer. */
  mute(): void
  /** Something could not be sent, so the session is over. */
  lost(): void
}

export interface VoiceConnection {
  readonly client: GeminiLiveClient
  /** Bytes that wait to go to the voice service. */
  waiting(): number
}

export interface TalkOptions {
  openVoice(callbacks: GeminiLiveCallbacks): VoiceConnection
  /** Makes hobkin's own session for this conversation. Null when this caller has none. */
  createBrain: ((admit: (signal?: AbortSignal) => Promise<void>) => Promise<VoiceBrainSession | null>) | null
  /** Does what the voice service asks for, when it does not go to hobkin's own session. */
  runTool: ((call: GeminiToolCall, signal: AbortSignal) => Promise<Record<string, unknown>>) | null
  log(line: string): void
}

/** A voice service that refused is asked again after these waits, not with every piece of the microphone's sound. */
const RETRY_MS = [0, 500, 1_000, 2_000, 4_000]
/** Nobody waits longer than this for a call to be answered. */
const NO_ANSWER_MS = 10_000
/** The user still talks when the voice service understood something of him this short a while ago. */
const TALKING_MS = 1_000
/** hobkin waits no longer than this for him to be done. */
const POLITE_MS = 5_000
/** More than this on its way to the voice service means that its connection is stuck. */
const UPSTREAM_BYTES = 1024 * 1024

/**
 * A conversation of the phone with hobkin on this Mac: the voice service's connection, hobkin's own session, what was
 * said, and the sound the phone has not heard yet. It is only memory. What hobkin may do for it takes a live lease, so
 * no tool starts while there is no line (`_specs/tla/remote/RemoteCallLine.tla`).
 */
export class RemoteTalk {
  readonly #o: TalkOptions
  readonly #sound = new SpokenSound()
  #line: TalkLine | null = null
  #voice: VoiceConnection | null = null
  /** Since when it is being opened. Null when it is there, or when nobody needs it. */
  #openingSince: number | null = null
  #refused = 0
  #retryAt = 0
  #brain: Promise<VoiceBrainSession | null> | null = null
  #made: VoiceBrainSession | null = null
  #history: VoiceBrainUtterance[] = []
  /** What hobkin works on: the user's words, the newest last. */
  #question: { asked: string[]; stop: AbortController } | null = null
  #tools = new Map<string, AbortController>()
  #used = new Set<string>()
  /** An answer the voice service was not there for. */
  #untold: string | null = null
  #heard = ''
  #heardAt = 0
  #spoken = ''
  #unsaid: string[] = []
  #lastWork: ReturnType<typeof setTimeout> | undefined
  #waiters = new Set<() => void>()
  #isOver = false
  #isHeld = false
  /** The user hung up. An answer goes to the phone's screen, not to the voice service. */
  #hasHungUp = false
  /** hobkin is in the middle of a sentence. */
  #isSpeaking = false
  /** The voice service closes this connection soon. A new one takes over when neither of the two is talking. */
  #isLeaving = false
  #callId: string | null = null
  #arrived: FrameId | null = null

  constructor(options: TalkOptions) {
    this.#o = options
  }

  /** The call this is, once the phone said so. */
  get callId(): string | null {
    return this.#callId
  }
  /** The last frame of the user's voice that went to the voice service in this call, or the one that opened the call. */
  get arrived(): FrameId | null {
    return this.#arrived
  }
  get isReady(): boolean {
    return this.#voice?.client.isReady ?? false
  }
  get isHeld(): boolean {
    return this.#isHeld
  }
  get history(): readonly VoiceBrainUtterance[] {
    return this.#history
  }

  // MARK: Its line

  /** The conversation is on this session from now on. `heard` is the last sound the phone got on an earlier one. */
  join(line: TalkLine, heard: FrameId | null = null): void {
    clearTimeout(this.#lastWork)
    this.#line = line
    this.#isHeld = false
    for (const said of this.#unsaid.splice(0)) this.#send((to) => to.said(said))
    this.#sound.start(this.#player(line), heard)
    if (this.isReady) this.#send((to) => to.ready())
    this.#wake()
  }

  /** The phone is gone. Its lease had until `until` to live, and nothing hobkin does for it goes on past that. */
  leave(until: number): void {
    this.#line = null
    this.#sound.stop()
    clearTimeout(this.#lastWork)
    this.#lastWork = setTimeout(() => this.#stopWork(), Math.max(0, until - Date.now()))
    this.#lastWork.unref?.()
  }

  /** A phone call or Siri has the phone's sound. */
  hold(): void {
    this.#isHeld = true
    this.#sound.stop()
    this.pause()
  }
  resume(): void {
    if (!this.#isHeld) return
    this.#isHeld = false
    if (this.#line) this.#sound.resume(this.#player(this.#line))
  }
  #player(line: TalkLine) {
    return (pcm: Buffer): FrameId | null => {
      try {
        return line.play(pcm)
      } catch {
        line.lost()
        return null
      }
    }
  }

  /** The user calls, or is back in the call. `opened` is the frame that said so. */
  begin(callId: string, opened: FrameId): void {
    if (callId !== this.#callId) this.#arrived = opened
    this.#callId = callId
    this.#hasHungUp = false
    this.#startOver()
    // It may still be opening, for a while already.
    if (this.#voice && !this.isReady) this.#openingSince = Date.now()
  }

  /** The call is over, and the voice service with it. hobkin still finishes what it was asked last, and writes it down. */
  hangUp(): void {
    this.#callId = null
    this.#isHeld = false
    this.#hasHungUp = true
    this.#sound.forget()
    this.#closeVoice()
    this.#startOver()
    const untold = this.#untold
    this.#untold = null
    if (untold) this.#tell(untold)
  }

  /** The conversation is over. */
  end(): void {
    if (this.#isOver) return
    this.#isOver = true
    clearTimeout(this.#lastWork)
    this.#line = null
    this.#sound.stop()
    this.#stopAsking()
    this.hangUp()
    this.#history = []
    this.#unsaid = []
    this.#made?.dispose()
    this.#made = null
    this.#brain = null
    this.#wake()
  }

  #send(work: (line: TalkLine) => void): void {
    const line = this.#line
    if (!line) return
    try {
      work(line)
    } catch {
      line.lost()
    }
  }

  #wake(): void {
    for (const waiter of [...this.#waiters]) waiter()
    this.#waiters.clear()
  }

  // MARK: The voice service

  /** Opens it, unless it is there or refused a moment ago. */
  open(): void {
    if (this.#isOver || this.#voice || Date.now() < this.#retryAt) return
    this.#openingSince ??= Date.now()
    try {
      this.#voice = this.#connect()
    } catch (error) {
      this.#noAnswer(error instanceof Error ? error.message : String(error))
    }
  }

  #connect(): VoiceConnection {
    /** Nothing an earlier connection still says counts. */
    const mine = <T extends unknown[]>(work: (...args: T) => void) => (...args: T) => { if (this.#voice === voice) work(...args) }
    const gone = mine((why: string) => {
      this.#closeVoice()
      if (this.#openingSince === null) this.#o.log(`Remote voice upstream ${redactSecret(why)}`)
      else this.#noAnswer(why)
    })
    const voice = this.#o.openVoice({
      onSetupComplete: mine(() => {
        this.#startOver()
        this.#send((to) => to.ready())
        const untold = this.#untold
        this.#untold = null
        if (untold) this.#tell(untold)
      }),
      onAudio: mine((pcm) => {
        this.#isSpeaking = true
        this.#sound.say(pcm)
      }),
      onInterrupted: mine(() => {
        this.#flush('Hobkin')
        this.#sound.forget()
        this.#send((to) => to.hush())
        this.#sentenceEnds()
      }),
      onInputTranscript: mine((text, finished) => {
        this.#heard += text
        this.#heardAt = Date.now()
        if (finished) this.#flush('You')
      }),
      onOutputTranscript: mine((text) => {
        this.#flush('You')
        this.#spoken += text
      }),
      onTurnComplete: mine(() => {
        this.#flush('You')
        this.#flush('Hobkin')
        this.#sentenceEnds()
      }),
      onToolCalls: mine((calls) => {
        this.#flush('You')
        for (const call of calls) this.#take(call)
      }),
      onToolCallCancelled: mine((ids) => { for (const id of ids) this.#tools.get(id)?.abort() }),
      onError: (message) => gone(`error: ${message}`),
      onClose: (code, reason) => gone(`closed (${code}): ${reason || 'normal'}`),
      onGoAway: mine(() => {
        this.#isLeaving = true
        if (!this.#isSpeaking && !this.#heard) this.#sentenceEnds()
      }),
    })
    return voice
  }

  /** The next try is the first one again. */
  #startOver(): void {
    this.#openingSince = null
    this.#refused = 0
    this.#retryAt = 0
  }

  #noAnswer(why: string): void {
    this.#o.log(`Remote voice upstream refused: ${redactSecret(why)}`)
    const now = Date.now()
    this.#retryAt = now + RETRY_MS[Math.min(this.#refused++, RETRY_MS.length - 1)]!
    if (now - (this.#openingSince ?? now) >= NO_ANSWER_MS) this.#send((to) => to.mute())
  }

  #sentenceEnds(): void {
    this.#isSpeaking = false
    if (!this.#isLeaving) return
    this.#closeVoice()
    if (this.#line) this.open()
  }

  #closeVoice(): void {
    const voice = this.#voice
    this.#voice = null
    this.#isSpeaking = false
    this.#isLeaving = false
    // Their answers could only go to this connection. An answer of hobkin's own session can go to the next one.
    for (const tool of this.#tools.values()) tool.abort()
    this.#tools.clear()
    this.#used.clear()
    this.#heard = ''
    this.#spoken = ''
    voice?.client.close()
  }

  hear(pcm: Uint8Array, frame: FrameId): void {
    if (!this.#voice || this.#voice.waiting() >= UPSTREAM_BYTES) return
    this.#voice.client.sendAudioPcm16(pcm)
    this.#arrived = frame
  }
  /** Nothing more comes from the microphone for now. */
  pause(): void {
    this.#voice?.client.sendAudioStreamEnd()
  }

  #flush(role: 'You' | 'Hobkin'): void {
    const text = role === 'You' ? this.#heard : this.#spoken
    if (role === 'You') this.#heard = ''
    else this.#spoken = ''
    this.#write(role, text)
  }
  #write(role: 'You' | 'Hobkin', text: string): void {
    if (!text.trim()) return
    const line = `${role}: ${redactSecret(text.trim()).slice(0, 900)}`
    if (this.#line) this.#send((to) => to.said(line))
    else if (this.#unsaid.length < 32) this.#unsaid.push(line)
  }

  // MARK: What hobkin does

  /** Before any tool of hobkin's starts. While the phone is away the tool waits for it. */
  async #admit(signal?: AbortSignal): Promise<void> {
    for (;;) {
      signal?.throwIfAborted()
      if (this.#isOver) throw new Error('The call is over.')
      if (this.#line?.isLive) return
      await new Promise<void>((resolve) => {
        const done = () => {
          signal?.removeEventListener('abort', done)
          this.#waiters.delete(done)
          resolve()
        }
        this.#waiters.add(done)
        signal?.addEventListener('abort', done, { once: true })
      })
    }
  }

  /** Makes hobkin's own session, so that the first question does not wait for it. */
  warm(): Promise<VoiceBrainSession | null> {
    if (this.#isOver || !this.#o.createBrain) return Promise.resolve(null)
    this.#brain ??= this.#o.createBrain((signal) => this.#admit(signal)).then(
      (brain) => {
        if (this.#isOver) {
          brain?.dispose()
          return null
        }
        return this.#made = brain
      },
      (error: unknown) => {
        this.#o.log(`Remote voice brain failed: ${redactSecret(error instanceof Error ? error.message : String(error))}`)
        this.#brain = null
        return null
      },
    )
    return this.#brain
  }

  /** Puts words of the user to hobkin's own session, the newest last. */
  async ask(asked: readonly string[], signal: AbortSignal): Promise<string> {
    const request = asked.at(-1) ?? ''
    const brain = await this.warm()
    signal.throwIfAborted()
    if (!brain) throw new Error('Remote companion brain unavailable')
    const out = await brain.ask({
      request,
      verbatimTurns: asked.map((text) => ({ role: 'user', text })),
      recentHistory: this.#history.slice(-8),
      signal,
    })
    signal.throwIfAborted()
    const answer = redactSecret(out.answer).trim().slice(0, 8_000)
    if (!answer) throw new Error('Empty companion answer')
    this.#history.push({ role: 'user', text: request.slice(0, 512) }, { role: 'assistant', text: answer.slice(0, 512) })
    this.#history = this.#history.slice(-16)
    return answer
  }

  #take(call: GeminiToolCall): void {
    if (!call.id || call.id.length > 128 || this.#used.size >= 4_096 || this.#tools.size >= 8) return this.#closeVoice()
    if (this.#used.has(call.id)) return
    this.#used.add(call.id)
    void (this.#o.runTool ? this.#run(call, this.#o.runTool) : this.#think(call))
  }

  async #run(call: GeminiToolCall, runTool: NonNullable<TalkOptions['runTool']>): Promise<void> {
    const stop = new AbortController()
    this.#tools.set(call.id, stop)
    let response: Record<string, unknown> = { status: 'denied' }
    try {
      response = await runTool(call, stop.signal)
    } catch (error) {
      this.#o.log(`Remote voice tool ${call.name} failed: ${redactSecret(error instanceof Error ? error.message : String(error))}`)
    }
    if (this.#tools.get(call.id) === stop) this.#tools.delete(call.id)
    if (!stop.signal.aborted) this.#answer(call, response)
  }

  #answer(call: GeminiToolCall, response: Record<string, unknown>): void {
    this.#voice?.client.sendToolResponses([{ id: call.id, name: call.name, response }])
  }

  /** hobkin answers later, in words to read aloud. The voice service says at once that it is on it. */
  async #think(call: GeminiToolCall): Promise<void> {
    const request = call.name === 'think' && typeof call.args.request === 'string' ? call.args.request.trim() : ''
    this.#answer(call, { status: request ? 'thinking' : 'ignored' })
    const before = this.#question
    // The voice service sometimes hands over the same words twice. hobkin is on them already.
    if (!request || request === before?.asked.at(-1)) return
    before?.stop.abort()
    const question = { asked: [...(before?.asked ?? []), request].slice(-4), stop: new AbortController() }
    this.#question = question
    let answer: string
    try {
      answer = await this.ask(question.asked, question.stop.signal)
      await this.#untilQuiet(question.stop.signal)
    } catch (error) {
      if (question.stop.signal.aborted) return
      this.#o.log(`Remote owner voice brain failed: ${redactSecret(error instanceof Error ? error.message : String(error))}`)
      answer = 'Sorry, I hit an error checking that on your Mac. Try asking again.'
    }
    if (this.#question === question) this.#question = null
    this.#tell(answer)
  }

  /** hobkin does not talk into the user's words. What he adds may change the answer. */
  async #untilQuiet(signal: AbortSignal): Promise<void> {
    const latest = Date.now() + POLITE_MS
    for (;;) {
      const left = Math.min(this.#heardAt + TALKING_MS, latest) - Date.now()
      if (left <= 0) return
      await new Promise((resolve) => setTimeout(resolve, left))
      signal.throwIfAborted()
    }
  }

  /** Has the voice service read this aloud, now or when it is there again. */
  #tell(answer: string): void {
    if (this.#isOver) return
    if (this.#hasHungUp) return this.#write('Hobkin', answer)
    if (!this.isReady) {
      this.#untold = answer
      if (this.#line) this.open()
      return
    }
    this.#voice?.client.sendUserText(
      `[BRAIN REPLY]\n${answer}\n[END OF REPLY] Read the reply above aloud now, word for word and complete. Add nothing, and never say the labels.`,
    )
  }

  #stopAsking(): boolean {
    const was = this.#question
    this.#question = null
    was?.stop.abort()
    return was !== null
  }
  /** The lease of the phone that went away would have run out by now. */
  #stopWork(): void {
    if (this.#stopAsking()) this.#tell('The connection was gone for so long that I stopped working on that. Ask me again.')
  }
}
