import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { FrameId } from '#shared/remote/calls.ts'
import type { VoiceBrainTurnInput } from '../src/voice/brain.ts'
import { GeminiLiveClient } from '../src/voice/gemini-live.ts'
import { RemoteTalk, type TalkLine } from '../src/voice/remote-talk.ts'
import { FakeProvider } from './remote-relay.ts'

/** The phone's end of a conversation. */
class Line implements TalkLine {
  isLive = true
  readonly pieces: Buffer[] = []
  hushed = 0
  muted = 0
  play(pcm: Buffer): FrameId {
    this.pieces.push(pcm)
    return { sessionId: 'session', epoch: 1, seq: BigInt(this.pieces.length) }
  }
  hush(): void { this.hushed++ }
  said(): void {}
  ready(): void {}
  mute(): void { this.muted++ }
  lost(): void { this.isLive = false }
  /** How much sound it was sent, in milliseconds. */
  get ms(): number { return this.pieces.reduce((sum, one) => sum + one.length, 0) / 48 }
}

/** A conversation whose voice service and hobkin a test plays, at a clock it moves. */
function conversation(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval', 'Date'], now: 1_000_000 })
  const voices: FakeProvider[] = [], questions: { input: VoiceBrainTurnInput; answer: (text: string) => void }[] = []
  const talk = new RemoteTalk({
    openVoice: (callbacks) => {
      const socket = new FakeProvider()
      voices.push(socket)
      const client = new GeminiLiveClient({
        apiKey: 'fixture', model: 'fixture', voice: 'friday', systemInstruction: '', tools: [], callbacks, createSocket: () => socket,
      })
      return { client, waiting: () => 0 }
    },
    createBrain: async () => ({
      model: 'fixture',
      effort: 'low',
      ask: (input) => new Promise((resolve, reject) => {
        questions.push({ input, answer: (answer) => resolve({ answer, model: 'fixture', effort: 'low', durationMs: 1, toolCalls: 0 }) })
        input.signal.addEventListener('abort', () => reject(new Error('cancelled')), { once: true })
      }),
      dispose() {},
    }),
    runTool: null,
    log() {},
  })
  t.after(() => talk.end())
  const line = new Line()
  talk.join(line)
  return { talk, line, voices, questions }
}
const from = (voice: FakeProvider | undefined, message: Record<string, unknown>) => {
  assert.ok(voice)
  voice.emit('message', Buffer.from(JSON.stringify(message)))
}
const ready = (voice: FakeProvider | undefined) => from(voice, { setupComplete: {} })
const speaks = (voice: FakeProvider | undefined, pcm: Buffer) =>
  from(voice, { serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: pcm.toString('base64') } }] } } })
const sound = (ms: number) => Buffer.alloc(ms * 48, 1)
const asks = (voice: FakeProvider | undefined, request: string) => from(voice, { toolCall: { functionCalls: [{ id: request, name: 'think', args: { request } }] } })
const told = (voice: FakeProvider | undefined) => (voice?.sent ?? []).filter((line) => line.includes('BRAIN REPLY'))
/** Until everything that already happened has had its effect. */
const settled = async () => { for (let i = 0; i < 20; i++) await Promise.resolve() }

test('the phone has the voice three seconds ahead of the ear, and gets nothing more once the user talks over it', (t) => {
  const { talk, line, voices } = conversation(t)
  talk.open()
  ready(voices[0])
  from(voices[0], { serverContent: { modelTurn: { parts: [{ inlineData: { mimeType: 'audio/pcm;rate=24000', data: 'AAAAAA==' } }] } } })
  assert.equal(line.pieces.length, 0, 'two samples of silence are not the start of an answer')

  speaks(voices[0], sound(20_000))
  assert.ok(line.ms >= 3_000 && line.ms < 3_400, `${line.ms} ms`)
  for (let i = 0; i < 50; i++) t.mock.timers.tick(100)
  assert.ok(line.ms >= 8_000 && line.ms < 8_400, `${line.ms} ms after five seconds`)

  from(voices[0], { serverContent: { interrupted: true } })
  assert.equal(line.hushed, 1)
  const sent = line.ms
  t.mock.timers.tick(10_000)
  assert.equal(line.ms, sent)
  speaks(voices[0], sound(500))
  assert.equal(Math.round(line.ms - sent), 500, 'the next answer starts at once')
})

test('hobkin stops when the lease of the phone that went away would have run out, and says so', async (t) => {
  const { talk, voices, questions } = conversation(t)
  talk.open()
  ready(voices[0])
  asks(voices[0], 'What is on today?')
  await settled()
  talk.leave(Date.now() + 20_000)
  t.mock.timers.tick(19_999)
  assert.equal(questions[0]?.input.signal.aborted, false)
  t.mock.timers.tick(1)
  assert.equal(questions[0]?.input.signal.aborted, true)
  assert.match(told(voices[0]).at(-1) ?? '', /Ask me again/)

  talk.join(new Line())
  asks(voices[0], 'What is on tomorrow?')
  await settled()
  t.mock.timers.tick(60_000)
  assert.equal(questions[1]?.input.signal.aborted, false, 'the time of the lost lease does not count on the new one')
})

test('hobkin does not talk into what the user is saying, and an addition still changes the answer', async (t) => {
  const { talk, voices, questions } = conversation(t)
  const says = (text: string) => from(voices[0], { serverContent: { inputTranscription: { text } } })
  talk.open()
  ready(voices[0])
  asks(voices[0], 'What is on today?')
  await settled()
  t.mock.timers.tick(5_000)
  says('and what about')
  questions[0]?.answer('Nothing until noon.')
  await settled()
  t.mock.timers.tick(700)
  says(' tomorrow?')
  t.mock.timers.tick(700)
  await settled()
  assert.equal(told(voices[0]).length, 0)

  asks(voices[0], 'And what about tomorrow?')
  await settled()
  t.mock.timers.tick(3_000)
  await settled()
  assert.equal(told(voices[0]).length, 0, 'the first answer is out of date')
  assert.deepEqual(questions[1]?.input.verbatimTurns.map((turn) => turn.text), ['What is on today?', 'And what about tomorrow?'])
  questions[1]?.answer('Today is free until noon, tomorrow all day.')
  await settled()
  assert.match(told(voices[0]).join(), /tomorrow all day/, 'in silence it answers at once')
})

test('in a loud room hobkin does not wait for silence for good', async (t) => {
  const { talk, voices, questions } = conversation(t)
  talk.open()
  ready(voices[0])
  asks(voices[0], 'What is on today?')
  await settled()
  questions[0]?.answer('Nothing until noon.')
  for (let ms = 0; ms < 6_000 && !told(voices[0]).length; ms += 200) {
    from(voices[0], { serverContent: { inputTranscription: { text: 'television' } } })
    await settled()
    t.mock.timers.tick(200)
    await settled()
  }
  assert.match(told(voices[0]).join(), /Nothing until noon/)
})

test('an answer waits for a voice service that is gone, and hobkin goes on with its work', async (t) => {
  const { talk, voices, questions } = conversation(t)
  talk.open()
  ready(voices[0])
  asks(voices[0], 'What is on today?')
  await settled()
  voices[0]?.emit('close', 1011, Buffer.from('internal'))
  assert.equal(questions[0]?.input.signal.aborted, false)
  questions[0]?.answer('Nothing until noon.')
  await settled()
  assert.equal(voices.length, 2)
  assert.equal(told(voices[1]).length, 0)
  ready(voices[1])
  assert.match(told(voices[1])[0] ?? '', /Nothing until noon/)
})

test('a voice service that refuses is asked again after a while, not with every piece of sound, and the phone hears of it after ten seconds', (t) => {
  const { talk, line, voices } = conversation(t)
  const speak = (ms: number) => {
    for (let at = 0; at < ms; at += 50) {
      talk.open()
      voices.at(-1)?.emit('close', 1011, Buffer.from('unavailable'))
      t.mock.timers.tick(50)
    }
  }
  speak(9_000)
  assert.ok(voices.length >= 4 && voices.length <= 6, `${voices.length} tries`)
  assert.equal(line.muted, 0)
  speak(4_000)
  assert.equal(line.muted, 1)

  // The next call is a new try.
  talk.hangUp()
  const before = voices.length
  talk.open()
  assert.equal(voices.length, before + 1)
})

test('a connection the voice service is about to close is replaced between two sentences', (t) => {
  const { talk, line, voices } = conversation(t)
  talk.open()
  ready(voices[0])
  speaks(voices[0], sound(200))
  from(voices[0], { goAway: { timeLeft: '50s' } })
  speaks(voices[0], sound(200))
  assert.equal(voices[0]?.closed, false)
  assert.equal(Math.round(line.ms), 400)
  from(voices[0], { serverContent: { turnComplete: true } })
  assert.equal(voices[0]?.closed, true)
  assert.equal(voices.length, 2)
})
