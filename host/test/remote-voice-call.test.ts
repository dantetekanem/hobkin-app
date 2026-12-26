import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { test, type TestContext } from 'node:test'
import type { VoiceBrainCreateOptions, VoiceBrainSession, VoiceBrainTurnInput } from '../src/voice/brain.ts'
import { eventually, fixtureMac, PHONE, type FakeProvider, type PhoneSession } from './remote-relay.ts'

/** One question to hobkin, which answers it when a test says so. */
class Question {
  readonly input: VoiceBrainTurnInput
  answer!: (text: string) => void
  readonly done: Promise<string>
  constructor(input: VoiceBrainTurnInput) {
    this.input = input
    this.done = new Promise((resolve, reject) => {
      this.answer = resolve
      input.signal.addEventListener('abort', () => reject(new Error('Voice brain turn was cancelled.')), { once: true })
    })
    this.done.catch(() => {})
  }
  get words(): string[] {
    return this.input.verbatimTurns.map((turn) => turn.text)
  }
}

/** hobkin's own session on the Mac, for one conversation. */
class Brain {
  readonly questions: Question[] = []
  readonly options: VoiceBrainCreateOptions
  gone = false
  constructor(options: VoiceBrainCreateOptions) {
    this.options = options
  }
  session(): VoiceBrainSession {
    return {
      model: 'fixture',
      effort: 'low',
      ask: async (input) => {
        const question = new Question(input)
        this.questions.push(question)
        return { answer: await question.done, model: 'fixture', effort: 'low', durationMs: 1, toolCalls: 0 }
      },
      dispose: () => {
        this.gone = true
      },
    }
  }
}

async function ownersMac(t: TestContext) {
  const brains: Brain[] = []
  const mac = await fixtureMac(t, {
    ownerFullRemoteAccess: true,
    createBrain: async (options) => {
      const brain = new Brain(options)
      brains.push(brain)
      return brain.session()
    },
  })
  return { ...mac, brains }
}
type Mac = Awaited<ReturnType<typeof ownersMac>>

const from = (provider: FakeProvider | undefined, message: Record<string, unknown>) => {
  assert.ok(provider)
  provider.emit('message', Buffer.from(JSON.stringify(message)))
}
const ready = (provider: FakeProvider | undefined) => {
  provider?.emit('open')
  from(provider, { setupComplete: {} })
}
/** hobkin's voice, marked so that a test can tell the pieces apart. */
const voice = (mark: number, ms = 40) => Buffer.alloc(ms * 48, mark)
const speaks = (provider: FakeProvider | undefined, pcm: Buffer) =>
  from(provider, { serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: pcm.toString('base64') } }] } } })
const asks = (provider: FakeProvider | undefined, request: string, id = randomUUID()) =>
  from(provider, { toolCall: { functionCalls: [{ id, name: 'think', args: { request } }] } })
/** The pieces of the microphone's sound the voice service got. */
const heard = (provider: FakeProvider | undefined) => (provider?.sent ?? []).filter((line) => line.startsWith('{"realtimeInput":{"audio"'))
const marks = (phone: PhoneSession) => phone.sounds.filter((one) => one.pcm.length > 0).map((one) => one.pcm[0])
/** What the Mac put to the voice service as words, such as an answer to read aloud. */
const told = (provider: FakeProvider | undefined) =>
  (provider?.sent ?? []).flatMap((line) => {
    const turns = (JSON.parse(line) as { clientContent?: { turns?: { parts: { text: string }[] }[] } }).clientContent?.turns ?? []
    return turns.flatMap((turn) => turn.parts.map((part) => part.text))
  })

/** A phone in a call, with the voice service there. */
async function calling(mac: Mac, callId = randomUUID()) {
  const phone = await (await mac.phone().call()).live()
  const state = await phone.openCall(callId)
  assert.deepEqual([state.state, state.resumed], ['open', false])
  ready(mac.providers.at(-1))
  return { phone, callId }
}

test('a call goes on over a new session: the same voice service, the same hobkin, and what the phone missed comes again', async (t) => {
  const mac = await ownersMac(t)
  const { phone, callId } = await calling(mac)
  const [provider] = mac.providers
  for (const mark of [1, 2, 3]) speaks(provider, voice(mark))
  await phone.until(() => phone.sounds.length === 3, 'three pieces')

  // The phone's network changed after the first piece. What the Mac sent after it went nowhere.
  const back = await (await mac.phone().call()).live()
  speaks(provider, voice(4))
  const state = await back.openCall(callId, { sessionId: phone.sessionId, seq: phone.sounds[0]!.seq })
  assert.equal(state.resumed, true)
  await back.until(() => back.sounds.length === 3, 'what it missed')
  assert.deepEqual(marks(back), [2, 3, 4])
  speaks(provider, voice(5))
  await back.until(() => back.sounds.length === 4, 'what is new')

  back.speak(Buffer.alloc(1_280, 9))
  await eventually(() => heard(provider).length > 0, 'the microphone at the voice service')
  assert.equal(mac.providers.length, 1)
  assert.equal(provider?.closed, false)
  assert.equal(mac.brains.length, 1)
})

test('the Mac names the last of the user’s words that arrived, so that a phone can say the rest again', async (t) => {
  const mac = await ownersMac(t)
  const { phone, callId } = await calling(mac)
  const [provider] = mac.providers
  phone.speak(Buffer.alloc(1_280, 1))
  const last = phone.speak(Buffer.alloc(1_280, 2))
  await eventually(() => heard(provider).length === 2, 'two pieces at the voice service')

  const back = await (await mac.phone().call()).live()
  const state = await back.openCall(callId)
  assert.deepEqual(state.heard, { session_id: phone.sessionId, epoch: 1, seq: last })

  // The line drops again before a word of this session arrived. The words before it are still the last ones.
  const again = await (await mac.phone().call()).live()
  assert.deepEqual((await again.openCall(callId)).heard, state.heard)
})

test('words that never reached the voice service did not arrive, and a new call has none', async (t) => {
  const mac = await ownersMac(t)
  const phone = await (await mac.phone().call()).live()
  const callId = randomUUID()
  assert.equal((await phone.openCall(callId)).heard, undefined)
  // The voice service is still opening, so these wait here, and go with the session.
  const first = phone.speak(Buffer.alloc(1_280, 1))
  await phone.beat()

  const back = await (await mac.phone().call()).live()
  const state = await back.openCall(callId)
  assert.equal(state.resumed, true)
  // It names the frame that opened the call, which came right before the first word.
  assert.deepEqual(state.heard, { session_id: phone.sessionId, epoch: 1, seq: first - 1 })
})

test('a phone that heard nothing yet gets everything, and one that hears a new call gets nothing old', async (t) => {
  const mac = await ownersMac(t)
  const { phone, callId } = await calling(mac)
  speaks(mac.providers[0], voice(1))
  await phone.until(() => phone.sounds.length === 1, 'the piece')

  const back = await (await mac.phone().call()).live()
  await back.openCall(callId)
  await back.until(() => back.sounds.length === 1, 'the piece again')
  assert.deepEqual(marks(back), [1])

  const other = await (await mac.phone().call()).live()
  const state = await other.openCall(randomUUID())
  assert.equal(state.resumed, false)
  assert.equal(mac.providers[0]?.closed, true)
  assert.equal(mac.brains[0]?.gone, true)
  await other.beat()
  assert.deepEqual(marks(other), [])
})

test('hobkin finishes an answer while the phone is away, but starts nothing on the Mac until it is back', async (t) => {
  const mac = await ownersMac(t)
  const { phone, callId } = await calling(mac)
  asks(mac.providers[0], 'What is on today?')
  const brain = await eventually(() => mac.brains[0], 'hobkin')
  const question = await eventually(() => brain.questions[0], 'the question')
  await brain.options.admit?.() // With the phone there, a tool starts.

  mac.server.toMac(JSON.stringify({ type: 'presence', device_id: PHONE, online: false }))
  await eventually(() => mac.bridge.leases.active === null, 'the end of the lease')
  let started = false
  const tool = brain.options.admit?.(question.input.signal).then(() => { started = true })
  await new Promise((resolve) => setTimeout(resolve, 60))
  assert.equal(started, false)
  assert.equal(question.input.signal.aborted, false)

  const back = await (await mac.phone().call()).live()
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.equal(started, false, 'a new session is not yet the call')
  await back.openCall(callId, { sessionId: phone.sessionId, seq: 1 })
  await tool
  assert.equal(started, true)
  question.answer('Nothing until noon.')
  await eventually(() => told(mac.providers[0]).some((text) => text.includes('Nothing until noon.')), 'the answer to be read aloud')
})

test('hanging up closes the voice service at once, and hobkin still does what it was asked last and writes the answer down', async (t) => {
  const mac = await ownersMac(t)
  const { phone, callId } = await calling(mac)
  asks(mac.providers[0], 'Start an agent for the release notes.')
  const question = await eventually(() => mac.brains[0]?.questions[0], 'the question')
  assert.equal(mac.bridge.isTalking, true)

  phone.send({ type: 'call_close', call_id: callId })
  await eventually(() => mac.providers[0]?.closed, 'the voice service to close')
  assert.equal(mac.bridge.isTalking, false)
  await phone.beat()
  assert.equal(mac.bridge.leases.active?.id, phone.lease, 'the messages stay connected')
  assert.equal(question.input.signal.aborted, false)
  question.answer('It is on it.')
  const written = await phone.next('companion_update')
  assert.equal(written.text, 'Hobkin: It is on it.')
  assert.equal(mac.providers.length, 1, 'nobody is there to hear it')

  // hobkin knows what was said when the user calls again on the same connection.
  await phone.openCall(randomUUID())
  assert.equal(mac.providers.length, 2)
  assert.equal(mac.brains.length, 1)
  assert.equal(mac.brains[0]?.gone, false)
})

test('words from the end of one call never reach the next', async (t) => {
  const mac = await ownersMac(t)
  const phone = await (await mac.phone().call()).live()
  const callId = randomUUID()
  await phone.openCall(callId)
  phone.speak(Buffer.alloc(1_280, 1)) // The voice service is not there yet, so this waits.
  phone.send({ type: 'call_close', call_id: callId })
  phone.speak(Buffer.alloc(1_280, 2))
  await phone.beat()
  assert.equal(mac.providers.length, 1, 'sound outside a call opens nothing')

  await phone.openCall(randomUUID())
  ready(mac.providers[1])
  phone.speak(Buffer.alloc(1_280, 3))
  await phone.beat()
  const pieces = heard(mac.providers[1]).map((line) => (JSON.parse(line) as { realtimeInput: { audio: { data: string } } }).realtimeInput.audio.data)
  assert.deepEqual(pieces.map((data) => Buffer.from(data, 'base64')[0]), [3])
})

const endings: Record<string, (mac: Mac, callId: string) => Promise<unknown> | unknown> = {
  'the user talks to hobkin on the Mac': (mac) => {
    const window = Object.assign(new EventEmitter(), { readyState: 1, send() {}, ping() {}, terminate() {}, close() {} })
    mac.bridge.handleConnection(window as never, 'window-A')
  },
  'the phone is removed': (mac) => mac.owner.access.revoke(PHONE),
  'remote access is switched off': (mac) => mac.owner.access.killAll(),
  'the Mac closes': (mac) => mac.bridge.close(),
  'the phone hangs up after all': async (mac, callId) => {
    const phone = await (await mac.phone().call()).live()
    phone.send({ type: 'call_close', call_id: callId })
    await phone.beat()
  },
}
for (const [why, end] of Object.entries(endings)) {
  test(`a call that waits for its phone is over at once when ${why}`, async (t) => {
    const mac = await ownersMac(t)
    const { callId } = await calling(mac)
    asks(mac.providers[0], 'What is on today?')
    const question = await eventually(() => mac.brains[0]?.questions[0], 'the question')
    mac.server.toMac(JSON.stringify({ type: 'presence', device_id: PHONE, online: false }))
    await eventually(() => mac.bridge.leases.active === null, 'the end of the lease')
    assert.equal(mac.providers[0]?.closed, false)
    const refused = assert.rejects(async () => mac.brains[0]?.options.admit?.())

    await end(mac, callId)
    assert.equal(mac.providers[0]?.closed, true)
    assert.equal(question.input.signal.aborted, true)
    assert.equal(mac.brains[0]?.gone, true)
    await refused
  })
}

test('what the phone ends itself is not kept', async (t) => {
  const mac = await ownersMac(t)
  const { phone } = await calling(mac)
  phone.send({ type: 'session_close', reason: 'user_disconnect' })
  await eventually(() => mac.providers[0]?.closed, 'the voice service to close')
})

test('a call that the voice service never answers ends, and the phone is told', async (t) => {
  const mac = await ownersMac(t)
  const phone = await (await mac.phone().call()).live()
  const callId = randomUUID()
  await phone.openCall(callId)
  mac.providers[0]?.emit('close', 1011, Buffer.from('unavailable'))
  // Twelve seconds later, on both of the Mac's clocks: one alone would look like sleep.
  const wall = Date.now, steady = performance.now.bind(performance)
  t.after(() => {
    Date.now = wall
    performance.now = steady
  })
  Date.now = () => wall() + 12_000
  performance.now = () => steady() + 12_000
  phone.speak(Buffer.alloc(1_280))
  await eventually(() => mac.providers.length === 2, 'another try')
  mac.providers[1]?.emit('close', 1011, Buffer.from('unavailable'))
  const state = await phone.next('call_state')
  assert.deepEqual([state.call_id, state.state], [callId, 'ended'])
  assert.equal(mac.bridge.isTalking, false)
  await phone.beat()
})

test('on hold nothing is played, and the rest follows after it', async (t) => {
  const mac = await ownersMac(t)
  const { phone, callId } = await calling(mac)
  speaks(mac.providers[0], voice(1))
  await phone.until(() => phone.sounds.length === 1, 'the first piece')
  phone.send({ type: 'call_hold', call_id: callId })
  await phone.beat()
  assert.equal(mac.bridge.isTalking, false)
  speaks(mac.providers[0], voice(2))
  await phone.beat()
  assert.deepEqual(marks(phone), [1])
  const state = await phone.openCall(callId)
  assert.equal(state.resumed, true)
  await phone.until(() => phone.sounds.length === 2, 'the rest')
  assert.deepEqual(marks(phone), [1, 2])
  assert.equal(mac.providers.length, 1)
})

test('hobkin gets a repeated question once, and an addition together with what it adds to', async (t) => {
  const mac = await ownersMac(t)
  await calling(mac)
  const [provider] = mac.providers
  asks(provider, 'What are my agents doing?')
  const first = await eventually(() => mac.brains[0]?.questions[0], 'the question')
  asks(provider, 'What are my agents doing?')
  asks(provider, 'And who started them?')
  const second = await eventually(() => mac.brains[0]?.questions[1], 'the addition')
  assert.equal(first.input.signal.aborted, true)
  assert.deepEqual(second.words, ['What are my agents doing?', 'And who started them?'])
  second.answer('Two are working. You started both.')
  await eventually(() => told(provider).length > 0, 'the answer')
  assert.equal(mac.brains[0]?.questions.length, 2)
  // The question that was left for a newer one says nothing, least of all that it failed.
  assert.equal(told(provider).length, 1)
  assert.match(told(provider)[0]!, /Two are working/)
})

test('on the phone a question is over after 600 ms of silence', async (t) => {
  const mac = await ownersMac(t)
  await calling(mac)
  const { setup } = JSON.parse(mac.providers[0]?.sent[0] ?? '{}') as { setup?: { realtimeInputConfig: { automaticActivityDetection: { silenceDurationMs: number } } } }
  assert.equal(setup?.realtimeInputConfig.automaticActivityDetection.silenceDurationMs, 600)
})

test('a phone that does not know calls talks as before, and its conversation ends with its session', async (t) => {
  const mac = await ownersMac(t)
  const phone = await (await mac.phone().call()).live()
  ready(mac.providers[0])
  phone.speak(Buffer.alloc(640, 1))
  await eventually(() => heard(mac.providers[0]).length > 0, 'the microphone')
  speaks(mac.providers[0], voice(1))
  await phone.until(() => phone.sounds.length === 1, 'the answer')
  assert.equal(phone.controls.some((control) => control.type === 'call_state'), false)

  await (await mac.phone().call()).live()
  assert.equal(mac.providers[0]?.closed, true)
  assert.equal(mac.providers.length, 2)
})

test('a tap on Call finds the voice service there, and the first words wait for it when it is not', async (t) => {
  const mac = await ownersMac(t)
  const phone = await (await mac.phone().call()).live()
  assert.equal(mac.providers.length, 1)
  ready(mac.providers[0])
  // Google closes a session nobody talks in.
  mac.providers[0]?.emit('close', 1008, Buffer.from('inactivity'))
  await phone.openCall(randomUUID())
  assert.equal(mac.providers.length, 2)
  // Twelve seconds, sent at once, as after a slow start.
  for (let i = 0; i < 24; i++) phone.speak(Buffer.alloc(16_000, 1))
  await phone.beat()
  ready(mac.providers[1])
  assert.equal(heard(mac.providers[1]).length, 24)
})
