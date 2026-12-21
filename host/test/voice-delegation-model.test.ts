import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { tmpdir } from 'node:os'
import { test } from 'node:test'
import type { WebSocket } from 'ws'
import type { VoiceClientEvent, VoiceHostEvent } from '#shared/protocol/voice.ts'
import { VoiceBridge } from '../src/voice/bridge.ts'
import { captureMainChatBaseline, extractMainChatReply, type ObservedMainMessage } from '../src/voice/companion.ts'
import { GeminiKeyStore } from '../src/voice/credentials.ts'
import type { GeminiLiveCallbacks, GeminiLiveClient } from '../src/voice/gemini-live.ts'
import type { VoiceHostSeat } from '../src/voice/tools.ts'

const tick = () => new Promise<void>(resolve => setImmediate(resolve))
const user = (id: string, content: string): ObservedMainMessage => ({ id, role: 'user', content })
const assistant = (id: string, content: string): ObservedMainMessage => ({ id, role: 'assistant', content })

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>(done => { resolve = done })
  return { promise, resolve }
}

async function harness(overrides: Partial<VoiceHostSeat> = {}) {
  const callbacks: GeminiLiveCallbacks[] = [], events: VoiceHostEvent[] = [], submissions: string[] = [], stopped: string[] = []
  const responses: Array<{ id: string; response: { output?: Record<string, unknown> } }> = []
  const replies = new Map<string, ReturnType<typeof deferred<{ id: string }>>>()
  const bridge = new VoiceBridge({
    seat: {
      home: tmpdir(), dataRoot: () => '/tmp/absent-voice-delegation-model', listHobkins: async () => [], listRuns: () => [],
      readHobkin: async () => { throw Error('No agent') }, startHobkin: async () => ({ id: 'fixture-agent' }),
      sayHobkin: async () => {}, sayRun: async () => {}, endHobkin: async () => {}, openScreen: () => {},
      stopRun: async id => { stopped.push(id) },
      sendMainChat: async ({ text }) => {
        submissions.push(text)
        const pending = replies.get(text)
        return pending ? pending.promise : { id: `run-${submissions.length}` }
      }, ...overrides,
    },
    keys: new GeminiKeyStore({ env: { GEMINI_API_KEY: 'fixture-personal-key' }, fileExists: () => false }),
    createLiveClient: opts => {
      callbacks.push(opts.callbacks)
      return { isReady: true, sendUserText() {}, sendAudioPcm16() {}, sendContextNote() {}, sendAudioStreamEnd() {}, close() {},
        sendToolResponses: (r: typeof responses) => responses.push(...r) } as unknown as GeminiLiveClient
    },
  })
  const socket = Object.assign(new EventEmitter(), { readyState: 1, close() {}, send: (data: string | Buffer) => {
    if (typeof data === 'string') events.push(JSON.parse(data))
  } })
  const control = (m: VoiceClientEvent) => socket.emit('message', JSON.stringify(m), false)
  const current = () => callbacks.at(-1)!
  const start = async () => { control({ type: 'start' }); await tick(); current().onSetupComplete() }
  const call = (id: string, question: string) => current().onToolCalls([{ id, name: 'ask_companion', args: { question } }])
  const settlements = (id: string) => events.filter(e => e.type === 'tool' && e.id === id && e.status !== 'running')
  bridge.handleConnection(socket as unknown as WebSocket)
  await start()
  return { bridge, callbacks, current, start, call, control, settlements, responses, submissions, stopped, replies }
}

test('Send/Watch/Duplicate, BargeIn, Reconnect, BaselineOnly, Followup: one new-turn settlement', async t => {
  const message = '[voice mode]: Check status'
  const before = [user('old-user', message), assistant('old-reply', 'Baseline answer')]
  const h = await harness({ mainMessages: () => before }); t.after(() => h.bridge.close())
  const send = deferred<{ id: string }>(); h.replies.set(message, send)
  h.call('first', 'Check status')
  h.call('dup-sending', 'check  STATUS'); await tick()
  assert.deepEqual(h.submissions, [message]); assert.equal(h.responses.at(-1)?.response.output?.status, 'already_running')
  send.resolve({ id: 'run-1' }); await tick()
  h.call('dup-watching', 'Check status'); await tick()
  assert.deepEqual(h.submissions, [message]); assert.equal(h.responses.at(-1)?.response.output?.status, 'already_running')

  h.control({ type: 'interrupt' })
  const first = h.current(); assert.ok(first.onGoAway); first.onGoAway(); await tick()
  assert.equal(h.callbacks.length, 2); h.current().onSetupComplete()
  h.bridge.observeHostState({ busy: true, runs: [{ id: 'run-1', kind: 'main', state: 'running' }], messages: before })
  assert.equal(h.settlements('first').length, 0)
  const rows = [...before, user('new-user', message), assistant('new-reply', 'Current answer'),
    user('next-user', 'Other question'), assistant('next-reply', 'Unrelated answer')]
  const snapshot = { busy: true, runs: [{ id: 'run-1', kind: 'main' as const, state: 'running' }], messages: rows }
  assert.deepEqual(extractMainChatReply(rows, message, captureMainChatBaseline(before, message)), {
    foundUser: true, reply: 'Current answer', followedByUser: true,
  })
  h.bridge.observeHostState(snapshot); h.bridge.observeHostState(snapshot)
  assert.deepEqual(h.settlements('first').map(e => e.type === 'tool' && e.status), ['done'])
  assert.deepEqual(h.stopped, [])
})

test('Cancel clears only voice watch, and a call the provider drops keeps it; Restart fences old outstanding terminal-read callback even on reused tool id', async t => {
  const terminal = deferred<{ status: string; error: string }>()
  const h = await harness({ readMainRun: () => terminal.promise }); t.after(() => h.bridge.close())
  h.call('cancelled', 'Cancel voice watch'); await tick()
  h.current().onToolCallCancelled(['cancelled'])
  assert.deepEqual(h.settlements('cancelled'), [])
  h.control({ type: 'interrupt', cancel: true })
  h.bridge.observeHostState({ busy: false, runs: [{ id: 'run-1', kind: 'main', state: 'completed' }], messages: [
    user('u1', '[voice mode]: Cancel voice watch'), assistant('a1', 'Still completed in main chat'),
  ] })
  assert.deepEqual(h.settlements('cancelled').map(e => e.type === 'tool' && e.status), ['error'])
  assert.deepEqual(h.stopped, [])

  h.call('reuse', 'Previous request'); await tick()
  h.bridge.observeHostState({ busy: false, runs: [{ id: 'run-2', kind: 'main', state: 'interrupted' }], messages: [] })
  assert.equal(h.settlements('reuse').length, 0)
  await h.start()
  h.call('reuse', 'New request'); await tick()
  terminal.resolve({ status: 'interrupted', error: 'Old callback' }); await tick()
  assert.equal(h.settlements('reuse').length, 0)
  const completed = { busy: false, runs: [{ id: 'run-3', kind: 'main' as const, state: 'completed' }], messages: [
    user('u3', '[voice mode]: New request'), assistant('a3', 'New answer'),
  ] }
  h.bridge.observeHostState(completed); h.bridge.observeHostState(completed)
  assert.deepEqual(h.settlements('reuse').map(e => e.type === 'tool' && e.status), ['done'])
  assert.deepEqual(h.stopped, [])
})

test('Terminal read settles interrupted and failed runs once; Close fences an unfinished watch', async t => {
  const h = await harness({ readMainRun: async id => ({ status: id === 'run-1' ? 'interrupted' : 'failed', error: `Terminal ${id}` }) })
  t.after(() => h.bridge.close())
  for (const [i, state] of ['interrupted', 'failed'].entries()) {
    const id = `terminal-${i}`
    h.call(id, `Request ${i}`); await tick()
    const snapshot = { busy: false, messages: [], runs: [{ id: `run-${i + 1}`, kind: 'main' as const, state }] }
    h.bridge.observeHostState(snapshot); h.bridge.observeHostState(snapshot); await tick()
    assert.deepEqual(h.settlements(id).map(e => e.type === 'tool' && e.status), ['error'])
  }
  h.call('closed', 'After close'); await tick()
  h.control({ type: 'stop' })
  h.bridge.observeHostState({ busy: false, runs: [{ id: 'run-3', kind: 'main', state: 'completed' }], messages: [
    user('u3', '[voice mode]: After close'), assistant('a3', 'Main chat continued'),
  ] }); await tick()
  assert.deepEqual(h.settlements('closed'), []); assert.deepEqual(h.stopped, [])
})

test('Exact baseline isolation with repeated text, anchor eviction and follow-up', () => {
  const message = '[voice mode]: Lookup'
  const before = [user('before-user', message), assistant('before-answer', 'Old answer')]
  const baseline = captureMainChatBaseline(before, message)
  assert.deepEqual(extractMainChatReply(before, message, baseline), { foundUser: false, reply: null, followedByUser: false })
  assert.deepEqual(extractMainChatReply([before[0]!, user('fresh-user', message), assistant('fresh-answer', 'New answer'),
    user('later-user', 'Another request'), assistant('later-answer', 'Later answer')], message, baseline), {
    foundUser: true, reply: 'New answer', followedByUser: true,
  })
})
