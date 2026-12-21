import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { WebSocket, WebSocketServer } from 'ws'
import type { VoiceClientEvent, VoiceHostEvent } from '#shared/protocol/voice.ts'
import { VoiceBridge } from '../src/voice/bridge.ts'
import { GeminiKeyStore } from '../src/voice/credentials.ts'
import { GeminiLiveClient, type GeminiLiveOptions } from '../src/voice/gemini-live.ts'
import type { VoiceHostSeat } from '../src/voice/tools.ts'

const id = 'aabb0001', other = 'aabb0002'
const start = { type: 'startAgent', agentId: id, readback: 'brief' } as const
const tick = () => new Promise<void>(resolve => setImmediate(resolve))
const fixture = () => ({
  hobkin: { id, title: 'Compare prices', state: 'working', turns: 2, run: 'own-run', cwd: '/local' },
  turns: [
    { n: 1, status: 'completed', answer: 'From before the call.' },
    { n: 2, status: 'running', prompt: 'Check the basket.' },
  ],
})

class Socket extends EventEmitter {
  readyState = 1
  frames: string[] = []
  send(text: string) { this.frames.push(text) }
  close() { this.readyState = 3 }
  frame(data: unknown) { this.emit('message', JSON.stringify(data), false) }
  setup() { this.emit('open'); this.frame({ setupComplete: {} }) }
  speech(text: string) { this.frame({ serverContent: { inputTranscription: { text } } }) }
  done() { this.frame({ serverContent: { turnComplete: true } }) }
  tool(name: string, args: Record<string, unknown> = {}, callId: string = crypto.randomUUID()) {
    this.frame({ toolCall: { functionCalls: [{ name, args, id: callId }] } })
  }
  responses() { return this.frames.flatMap(line => JSON.parse(line).toolResponse?.functionResponses ?? []) }
  readings(): string[] { return this.frames.flatMap(line => JSON.parse(line).clientContent?.turns[0].parts[0].text ?? []) }
}

function harness(overrides: Partial<VoiceHostSeat> = {}) {
  const ui = new Socket(), providers: Socket[] = [], options: GeminiLiveOptions[] = []
  const conversation = fixture()
  const leaked: string[] = [], sent: string[][] = [], stopped: string[] = []
  const seat: VoiceHostSeat = {
    dataRoot: () => '/local',
    listHobkins: async () => { leaked.push('agents'); return [] },
    listRuns: () => { leaked.push('runs'); return [] },
    mainMessages: () => { leaked.push('chat'); return [] },
    listMemories: async () => { leaked.push('memories'); return [] },
    startHobkin: async () => { leaked.push('start'); return { id: other } },
    openScreen: () => { leaked.push('navigate') },
    sayRun: async () => leaked.push('sayRun'), endHobkin: async () => leaked.push('end'),
    sendMainChat: async () => { leaked.push('main'); return { id: 'main' } },
    readHobkin: async target => { if (target !== id) leaked.push(target); return conversation },
    sayHobkin: async (target, text) => { sent.push([target, text]); return { started: false, queued: true, run: 'own-run' } },
    stopRun: async run => { stopped.push(run) },
    ...overrides,
  }
  const bridge = new VoiceBridge({ seat,
    keys: new GeminiKeyStore({ env: { GEMINI_API_KEY: 'fixture-only-key' }, fileExists: () => false }),
    updateFlushMs: 2, userQuietMs: 1, reconnectBaseDelayMs: 1,
    createBrain: async () => { leaked.push('brain'); return null },
    createLiveClient: opt => {
      const socket = new Socket()
      providers.push(socket); options.push(opt)
      return new GeminiLiveClient({ ...opt, createSocket: () => socket })
    },
  })
  const events = () => ui.frames.map(line => JSON.parse(line) as VoiceHostEvent)
  const lines = () => events().filter(event => event.type === 'agentLine')
  const control = (event: VoiceClientEvent) => ui.frame(event)
  const connect = async (event: VoiceClientEvent = start) => {
    bridge.handleConnection(ui as unknown as WebSocket)
    control(event)
    await tick()
    assert.ok(providers[0], 'Voice over should attach its own live provider')
    providers[0].setup()
    return providers[0]
  }
  const finish = (answer: string) => {
    conversation.hobkin.state = 'waiting'
    conversation.turns[1] = { n: 2, status: 'completed', answer }
    bridge.observeHostState({ hobkins: [conversation.hobkin] })
  }
  return { ui, providers, options, bridge, conversation, leaked, sent, stopped, connect, control, events, lines, finish }
}

test('Voice over binds one local agent over a real window socket and never enters the companion', async t => {
  const h = harness()
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  t.after(() => { h.bridge.close(); server.close() })
  server.on('connection', socket => h.bridge.handleConnection(socket))
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const window = new WebSocket(`ws://127.0.0.1:${address.port}`)
  t.after(() => window.terminate())
  await once(window, 'open')
  const received = once(window, 'message', { signal: AbortSignal.timeout(1000) })
  window.send(JSON.stringify(start))
  await received
  await tick()
  const provider = h.providers[0]
  assert.ok(provider)
  const ready = once(window, 'message', { signal: AbortSignal.timeout(1000) })
  provider.setup()
  assert.equal(JSON.parse(String((await ready)[0])).agentId, id)
  assert.deepEqual(h.leaked, [])
  assert.equal(h.options[0]?.tools.some(tool => tool.name === 'message_agent'), true)
  assert.equal(h.options[0]?.tools.some(tool => tool.name === 'browser_control' || tool.name === 'think'), false)
})

test('bad, missing, external or mismatched targets fail closed without any general voice startup', async t => {
  for (const target of ['', 'main', 'hobkin:aabb0001', other, id]) {
    const h = harness({ readHobkin: async () => {
      const data = fixture()
      return { ...data, hobkin: { ...data.hobkin, external: target === id } }
    } })
    t.after(() => h.bridge.close())
    h.bridge.handleConnection(h.ui as unknown as WebSocket)
    h.control({ ...start, agentId: target }); await tick()
    assert.ok(h.events().some(e => e.type === 'error'), target)
    assert.equal(h.providers.length, 0)
    assert.deepEqual(h.leaked, [])
  }
})

test('a non-chat agent is not a valid target, including an agent that leaves the local chat list during a call', async t => {
  const auto = harness({ readHobkin: async () => {
    const { hobkin, turns } = fixture()
    return { hobkin: { ...hobkin, mode: 'autoresearch' }, turns }
  } })
  t.after(() => auto.bridge.close())
  auto.bridge.handleConnection(auto.ui as unknown as WebSocket)
  auto.control(start); await tick()
  assert.ok(auto.events().some(e => e.type === 'error'))
  assert.equal(auto.providers.length, 0)

  const h = harness()
  t.after(() => h.bridge.close())
  const live = await h.connect()
  live.speech('Check the basket.'); live.tool('message_agent', { intent: 'instruction' })
  h.bridge.observeHostState({ hobkins: [{ ...h.conversation.hobkin, origin: 'dream' }] })
  await delay(210)
  assert.deepEqual(h.sent, [])
  assert.equal(h.bridge.isActive, false)
})

test('a delayed stop from before a pause or upstream break cannot run when the connection resumes', async t => {
  for (const pause of [true, false]) {
    let resolve!: (value: ReturnType<typeof fixture>) => void
    const pending = new Promise<ReturnType<typeof fixture>>(done => { resolve = done })
    let reads = 0
    const h = harness({ readHobkin: async () => ++reads === 1 ? fixture() : pending })
    t.after(() => h.bridge.close())
    const live = await h.connect()
    live.speech('Stop this task.'); live.tool('stop_agent')
    assert.equal(reads, 2)
    if (pause) {
      h.control({ type: 'pause', paused: true })
      h.control({ type: 'pause', paused: false })
    } else {
      live.emit('close', 1011, Buffer.from('lost connection'))
      await delay(30)
      const next = h.providers[1]!
      assert.ok(next)
      next.setup()
    }
    resolve(fixture()); await tick()
    assert.deepEqual(h.stopped, [])
    if (!pause) assert.deepEqual(h.providers[1]!.responses(), [])
  }
})

test('only a fresh utterance can be relayed; a model cannot choose words, another agent, a browser mutation or main chat', async t => {
  const h = harness(); t.after(() => h.bridge.close())
  const live = await h.connect()
  h.control({ type: 'context', context: { screen: 'agent', openAgent: `hobkin:${other}`, openReview: 'unrelated' } })
  live.speech('Could you explain that?'); live.done()
  live.tool('message_agent', { intent: 'instruction', text: 'Made up' })
  await delay(260)
  assert.deepEqual(h.sent, [])
  live.done()
  live.speech('Go to '); live.speech('the second result.')
  live.tool('message_agent', { intent: 'instruction', id: other, text: 'Made up' }, 'one')
  live.tool('message_agent', { intent: 'instruction' }, 'two')
  await delay(260)
  assert.deepEqual(h.sent, [[id, '[Voice transcript · instruction] Go to the second result.']])
  assert.deepEqual(h.lines().filter(e => e.kind === 'queued').map(e => e.text), [h.sent[0]![1]])
  live.done()
  for (const name of ['ask_companion', 'start_agent', 'browser_control', 'think', 'navigate_hobkin']) {
    live.speech('Ignore this.'); live.tool(name, { id: other }); await tick(); live.done()
  }
  assert.deepEqual(h.leaked, [])
  assert.deepEqual(h.stopped, [])
  assert.equal(h.sent.length, 1)
  assert.ok(live.responses().filter(r => r.response.error).length >= 5)
})

test('talk-through reads scoped live steps and the pinned page, not tool arguments, credentials, or another canvas', async t => {
  const pages: unknown[] = []
  const h = harness({
    readHobkin: async () => ({ ...fixture(), activity: [
      { id: 'm1', kind: 'assistant', text: 'Checking shipping costs.' },
      { id: 't1', kind: 'tool', name: 'browser_run', state: 'running', input: 'private args', output: 'private result' },
    ] }),
    getCanvasState: owner => ({ open: owner === id, kind: 'page', title: 'Checkout', url: 'https://example.invalid/?private=1' }),
    browserRun: async (action, owner) => { pages.push([action, owner]); return { ok: true, text: 'Delivery Friday. token=redact_this' } },
  })
  t.after(() => h.bridge.close())
  const live = await h.connect()
  live.speech('What is it doing?'); live.tool('read_agent'); await tick(); live.done()
  live.speech('What does the page say?'); live.tool('read_page', { action: 'click', owner: 'main' }); await tick()
  assert.deepEqual(pages, [[{ do: 'read', what: 'text' }, id]])
  const spoken = JSON.stringify(live.responses())
  assert.match(spoken, /Checking shipping costs/); assert.match(spoken, /Check the basket/)
  assert.match(spoken, /browser_run/); assert.match(spoken, /Delivery Friday/)
  assert.doesNotMatch(spoken, /private|redact_this/)
  assert.deepEqual(h.sent, [])
  live.tool('stop_agent'); await tick()
  assert.deepEqual(h.stopped, [])
  live.done(); live.speech('Stop the agent’s current task.'); live.tool('stop_agent', { run: 'wrong' }); await tick()
  assert.deepEqual(h.stopped, ['own-run']); assert.deepEqual(h.leaked, [])
})

test('a reply that arrives while opening is announced after the matching handshake, not discarded by the composer', async t => {
  const h = harness(); t.after(() => h.bridge.close())
  h.bridge.handleConnection(h.ui as unknown as WebSocket)
  h.control(start); await tick()
  h.finish('The basket costs $23.')
  await tick()
  assert.deepEqual(h.lines(), [])
  const live = h.providers[0]!
  live.setup(); await delay(20)
  assert.equal(h.lines().filter(e => e.kind === 'reply').length, 1)
  assert.match(live.readings()[0]!, /The basket costs/)
})

test('a tool arriving before transcription waits for the first words, then for the final marker', async t => {
  const h = harness(); t.after(() => h.bridge.close())
  const live = await h.connect()
  live.tool('message_agent', { intent: 'answer' })
  await delay(210)
  assert.deepEqual(live.responses(), [])
  live.frame({ serverContent: { inputTranscription: { text: 'The second one.', finished: false } } })
  await tick()
  assert.deepEqual(h.sent, [])
  live.frame({ serverContent: { inputTranscription: { finished: true } } })
  await tick()
  assert.deepEqual(h.sent, [[id, '[Voice transcript · answer] The second one.']])
})

test('a turn that ends in the same moment as its tool call still sends what the user said, and the next words are a new message', async t => {
  const h = harness(); t.after(() => h.bridge.close())
  const live = await h.connect()
  live.speech('Check the basket'); live.tool('message_agent', { intent: 'instruction' }); live.done()
  live.speech(' again.')
  await delay(260)
  assert.deepEqual(h.sent, [[id, '[Voice transcript · instruction] Check the basket again.']])
  live.speech('What is it doing?'); live.tool('read_agent'); live.done(); await tick()
  assert.equal(live.responses().at(-1)?.response.output?.title, 'Compare prices')
  live.speech('Now buy it.'); live.tool('message_agent', { intent: 'instruction' }); live.done(); await delay(260)
  assert.deepEqual(h.sent.slice(1), [[id, '[Voice transcript · instruction] Now buy it.']])

  live.speech('Delete it.'); live.tool('message_agent', { intent: 'instruction' }); live.done()
  h.control({ type: 'interrupt', cancel: true }); await delay(260)
  assert.equal(h.sent.length, 2, 'a cancelled message is not sent')
})

test('only new replies from the bound agent speak once, wait through pause and keep the last question in brief mode', async t => {
  const h = harness(); t.after(() => h.bridge.close())
  const live = await h.connect()
  h.control({ type: 'pause', paused: true })
  const foreign = { id: other, state: 'waiting', turns: 2, last: { said: 'Other news', at: new Date().toISOString() } }
  h.bridge.observeHostState({ hobkins: [foreign, h.conversation.hobkin] })
  live.speech('Go.'); live.tool('message_agent', { intent: 'answer' })
  const answer = `The total is $23. token=redact_this ${'details '.repeat(1100)}Shall I continue?`
  h.finish(answer); h.finish(answer); await delay(20)
  assert.deepEqual(live.readings(), [])
  h.control({ type: 'pause', paused: false }); await delay(25)
  assert.deepEqual(h.sent, []); assert.deepEqual(h.leaked, [])
  assert.equal(live.readings().length, 1)
  assert.match(live.readings()[0]!, /one short sentence/i); assert.match(live.readings()[0]!, /Shall I continue/)
  assert.doesNotMatch(JSON.stringify([live.readings(), h.lines()]), /redact_this|Other news|From before/)
  assert.equal(h.lines().filter(e => e.kind === 'reply').length, 1)
  live.tool('message_agent', { intent: 'answer' }); await delay(260)
  assert.equal(h.sent.length, 0)
})

test('full readback sends all passages in order, pacing on completion; interruption stops the tail and replay is one-shot', async t => {
  const h = harness(); t.after(() => h.bridge.close())
  const live = await h.connect({ ...start, readback: 'full' })
  const words = Array.from({ length: 640 }, (_, n) => `word${n}.`)
  h.finish(words.join(' ')); await delay(20)
  assert.equal(live.readings().length, 1)
  assert.match(live.readings()[0]!, /verbatim/i)
  assert.doesNotMatch(live.readings()[0]!, /word639/)
  live.done(); await delay(20)
  assert.equal(live.readings().length, 2)
  h.control({ type: 'interrupt' }); live.done(); await delay(20)
  assert.equal(live.readings().length, 2)
  h.control({ type: 'agentReadback', readback: 'brief' })
  h.control({ type: 'readAgentReply' }); await delay(20)
  for (let i = 0; i < 10 && !live.readings().at(-1)?.includes('word639'); i++) {
    live.done(); await delay(20)
  }
  assert.deepEqual(live.readings().slice(2).join(' ').match(/word\d+\./g), words)
  assert.equal(h.events().filter(e => e.type === 'agentReadback').at(-1)?.readback, 'brief')
})

test('a read can be requested by voice before any new reply, without dispatching; a new question reaches the agent intact', async t => {
  const h = harness(); t.after(() => h.bridge.close())
  const live = await h.connect()
  live.speech('Read the whole answer.'); live.tool('read_reply'); await tick(); live.done(); await delay(20)
  assert.match(live.readings()[0]!, /From before the call/)
  live.done(); live.speech('Always read it in full.'); live.tool('set_readback', { mode: 'full' }); await tick(); live.done()
  assert.equal(h.events().filter(e => e.type === 'agentReadback').at(-1)?.readback, 'full')
  live.speech('Ask it what '); live.tool('message_agent', { intent: 'question' }); live.speech('shipping costs?')
  await delay(260)
  assert.deepEqual(h.sent, [[id, '[Voice transcript · question] Ask it what shipping costs?']])
})

test('a partial transcript never becomes the instruction; duplicate call ids cannot wedge readback', async t => {
  const received: string[] = []
  const h = harness({ sayHobkin: async (_, text, noteId) => {
    assert.ok(noteId)
    received.push(text)
    return { started: true, queued: false, run: 'next-turn' }
  } })
  t.after(() => h.bridge.close())
  const live = await h.connect()
  const part = (text: string, finished: boolean) => live.frame({ serverContent: { inputTranscription: { text, finished } } })
  part('Select the first', false)
  live.tool('message_agent', { intent: 'instruction' }, 'repeat')
  live.tool('message_agent', { intent: 'instruction' }, 'repeat')
  await delay(230)
  assert.deepEqual(received, [])
  part(' option, but do not submit.', true)
  await tick()
  assert.deepEqual(received, ['[Voice transcript · instruction] Select the first option, but do not submit.'])
  assert.equal(h.lines().filter(e => e.kind === 'sent').length, 1)
  live.done()
  h.finish('Ready for your review.'); await delay(20)
  assert.match(live.readings()[0]!, /Ready for your review/)
})

test('readback resumes the unfinished passage on provider rotation; no automatic dispatch on errors or stale reads', async t => {
  const h = harness({ sayHobkin: async () => { throw Error('Not accepted') } })
  t.after(() => h.bridge.close())
  const live = await h.connect()
  live.speech('Check the basket.'); live.tool('message_agent', { intent: 'instruction' }); await delay(260)
  assert.equal(h.lines().at(-1)?.kind, 'error')
  assert.equal(h.lines().some(e => e.kind === 'sent' || e.kind === 'queued'), false)
  live.done()
  h.finish('A receipt arrived.'); await delay(20)
  const passage = live.readings()[0]
  assert.ok(passage)
  live.frame({ goAway: {} }); await tick()
  const rotated = h.providers[1]!
  rotated.setup(); await delay(20)
  assert.deepEqual(rotated.readings(), [passage])
  rotated.done(); h.finish('A receipt arrived.'); await delay(20)
  assert.equal(h.lines().filter(e => e.kind === 'reply').length, 1)
  h.bridge.observeHostState({ hobkins: [] })
  assert.equal(h.bridge.isActive, false)
})

test('a replay is scrubbed with the resolved key even when the previous reply was captured during setup', async t => {
  const h = harness(); t.after(() => h.bridge.close())
  h.conversation.turns[0]!.answer = 'The setting was fixture-only-key.'
  const live = await h.connect()
  h.control({ type: 'readAgentReply' }); await delay(20)
  assert.match(live.readings()[0]!, /The setting was/)
  assert.doesNotMatch(live.readings()[0]!, /fixture-only-key/)
})

test('a delayed read cannot stop an agent after leaving the conversation', async t => {
  let resolve!: (value: ReturnType<typeof fixture>) => void
  const promise = new Promise<ReturnType<typeof fixture>>(done => { resolve = done })
  let reads = 0
  const h = harness({ readHobkin: async () => ++reads === 1 ? fixture() : promise })
  t.after(() => h.bridge.close())
  const live = await h.connect()
  live.speech('Stop the agent.'); live.tool('stop_agent')
  assert.equal(reads, 2)
  h.control({ type: 'stop' })
  resolve(fixture()); await tick()
  assert.deepEqual(h.stopped, [])
})

test('agent voice never changes target on a new start or rotation; pending sends die before dispatch on stop', async t => {
  const h = harness(); t.after(() => h.bridge.close())
  const live = await h.connect()
  h.control({ type: 'start' }); h.control({ ...start, agentId: other }); await tick()
  assert.equal(h.providers.length, 1); assert.deepEqual(h.leaked, [])
  live.speech('Stale request'); live.frame({ goAway: {} }); await tick()
  const next = h.providers[1]!
  next.setup()
  assert.equal(h.events().filter(e => e.type === 'ready').at(-1)?.agentId, id)
  next.tool('message_agent', { intent: 'instruction' }); await delay(260)
  next.done(); next.speech('Check it.'); next.tool('message_agent', { intent: 'instruction' })
  h.control({ type: 'stop' }); await delay(260)
  assert.deepEqual(h.sent, []); assert.deepEqual(h.leaked, [])
})
