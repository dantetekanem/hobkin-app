import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { agentLifecycleHttp } from '../src/agent-lifecycle-http.ts'
import { AgentLifecycle, type LifecycleAgent } from '../src/agent-lifecycle.ts'

const home = '/fixture'
const signal = new AbortController().signal
const id = 'durable:12345678'
const request = { v: 1 as const, id, action: 'stop' as const, value: 'for-now', preview: true }
const agent: LifecycleAgent = { id, kind: 'durable', name: 'Same name', state: 'working', run: 'run-one', generation: '1' }
const failure = (code: string) => ({ ok: false, error: { code } })

function fixture() {
  let row = { ...agent }, epoch = 'one', accepted = true
  let confirm = async () => accepted, beforeEffect = () => {}
  const effects: string[] = []
  const capture = () => ({ home, epoch, agents: [row, { ...agent, id: 'durable:87654321' }] })
  const lifecycle = new AgentLifecycle({ capture, confirm: () => confirm(), supports: () => true,
    effect: async (intent, guard) => { beforeEffect(); guard(); effects.push(intent.agent.run!); return { message: 'Stopped' } },
  })
  return { lifecycle, capture, effects, changeRow: (next: Partial<LifecycleAgent>) => { row = { ...row, ...next } }, changeEpoch: () => { epoch = 'two' }, decline: () => { accepted = false }, beforeEffect: (callback: () => void) => { beforeEffect = callback }, beforeConfirm: (callback: () => Promise<boolean>) => { confirm = callback } }
}

test('exact id and binding, preview never confirms or stops; approval is independent', async () => {
  const f = fixture()
  const preview = await f.lifecycle.run(request, home, 'one', signal)
  assert.equal(preview.ok, true)
  assert.equal(f.effects.length, 0)
  if (!preview.ok) throw Error('preview failed')
  assert.equal(preview.agent.id, id)
  assert.equal(preview.scope, 'current-run')
  const execute = { ...request, preview: false, binding: preview.binding }
  f.decline()
  assert.deepEqual(await f.lifecycle.run(execute, home, 'one', signal), failure('cancelled'))
  assert.deepEqual(f.effects, [])
  f.beforeConfirm(async () => true)
  assert.equal((await f.lifecycle.run(execute, home, 'one', signal)).ok, true)
  assert.deepEqual(f.effects, ['run-one'])
})

test('successor, owner, changed verb and stale queued effect cannot inherit permission', async () => {
  const f = fixture()
  const preview = await f.lifecycle.run(request, home, 'one', signal)
  if (!preview.ok) throw Error('preview failed')
  const execute = { ...request, preview: false, binding: preview.binding }
  assert.deepEqual(await f.lifecycle.run({ ...execute, action: 'end', value: undefined }, home, 'one', signal), failure('stale'))
  f.beforeEffect(() => f.changeRow({ run: 'run-two', generation: '2' }))
  assert.deepEqual(await f.lifecycle.run(execute, home, 'one', signal), failure('stale'))
  assert.deepEqual(f.effects, [])
  assert.deepEqual(await f.lifecycle.run(execute, home, 'one', signal), failure('stale'))
  f.changeEpoch()
  assert.deepEqual(await f.lifecycle.run(request, home, 'one', signal), failure('stale'))
})

test('only a live exact run can stop, and ended conversation reopens rather than starting a successor', async () => {
  const f = fixture()
  f.changeRow({ state: 'ended', run: undefined })
  assert.deepEqual(await f.lifecycle.run(request, home, 'one', signal), failure('unavailable'))
  const preview = await f.lifecycle.run({ v: 1, id, action: 'reopen', preview: true }, home, 'one', signal)
  assert.equal(preview.ok && preview.scope, 'reopen-conversation')
  assert.deepEqual(f.effects, [])
})

test('model spy sees only a guarded exact mutation and no caller approval can pass schema', async () => {
  const row = { ...agent, model: 'provider/old', effort: 'low' }
  const effects: unknown[] = []
  let guarded = true, permitted = true
  const lifecycle = new AgentLifecycle({ capture: () => ({ home, epoch: 'one', agents: [row] }), supports: () => permitted,
    confirm: async () => true, effect: async (intent, guard) => { if (guarded) guard(); effects.push(intent.value); return {} } })
  const change = { v: 1 as const, action: 'change-model' as const, id, value: 'provider/new', preview: true }
  const preview = await lifecycle.run(change, home, 'one', signal)
  if (!preview.ok) throw Error('preview failed')
  assert.equal(preview.scope, 'current-and-future-turns')
  const execute = { ...change, preview: false, binding: preview.binding }
  assert.deepEqual(await lifecycle.run({ ...execute, approved: true } as typeof execute, home, 'one', signal), failure('invalid'))
  permitted = false
  assert.deepEqual(await lifecycle.run(execute, home, 'one', signal), failure('unavailable'))
  permitted = true
  assert.deepEqual(effects, [])
  assert.equal((await lifecycle.run(execute, home, 'one', signal)).ok, true)
  assert.deepEqual(effects, ['provider/new'])
  guarded = false
  assert.deepEqual(await lifecycle.run(execute, home, 'one', signal), failure('unconfirmed'))
})

test('only a guarded exact End may report native persistence despite unconfirmed cleanup', async () => {
  let guarded = true, persistedId = id
  const lifecycle = new AgentLifecycle({ capture: () => ({ home, epoch: 'one', agents: [agent] }), supports: () => true, confirm: async () => true,
    effect: async (_intent, guard) => {
      if (guarded) guard()
      throw Object.assign(Error('Private native process detail'), { code: 'END_CLEANUP_UNCONFIRMED', persisted: { id: persistedId, state: 'ended', private: 'process detail' } })
    },
  })
  const end = { v: 1 as const, id, action: 'end' as const, preview: true }
  const preview = await lifecycle.run(end, home, 'one', signal)
  if (!preview.ok) throw Error('preview failed')
  const execute = { ...end, preview: false, binding: preview.binding }
  assert.deepEqual(await lifecycle.run(execute, home, 'one', signal), { ok: false, error: { code: 'unconfirmed' }, persisted: { id, state: 'ended' } })
  guarded = false
  assert.deepEqual(await lifecycle.run(execute, home, 'one', signal), failure('unconfirmed'))
  guarded = true; persistedId = 'durable:87654321'
  assert.deepEqual(await lifecycle.run(execute, home, 'one', signal), failure('unconfirmed'))
})

test('fixed HTTP endpoint cannot admit cross-origin, wrong-home or caller-approved data', async () => {
  const f = fixture(), token = 'fixture-token'
  const serve = agentLifecycleHttp(token, f.capture, f.lifecycle)
  const submit = (body: unknown, extra: Record<string, string> = {}) => new Promise<{ status: number; body: unknown }>(resolve => {
    const req = Object.assign(new EventEmitter(), { url: '/agents/lifecycle', method: 'POST', socket: { localPort: 1234, remoteAddress: '127.0.0.1' },
      headers: { host: 'localhost:1234', authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(home), ...extra } })
    const res = Object.assign(new EventEmitter(), { destroyed: false, writableEnded: false, writeHead(status: number) { return { end(text: string) { resolve({ status, body: JSON.parse(text) }); res.emit('close') } } } })
    assert.equal(serve(req as unknown as IncomingMessage, res as unknown as ServerResponse), true)
    req.emit('data', Buffer.from(JSON.stringify(body)))
    req.emit('end')
  })
  assert.deepEqual(await submit(request, { authorization: 'Bearer other' }), { status: 401, body: failure('unauthorized') })
  assert.deepEqual(await submit(request, { origin: 'https://other.example' }), { status: 403, body: failure('forbidden') })
  assert.deepEqual(await submit(request, { 'x-hobkin-home': '/elsewhere' }), { status: 409, body: failure('stale') })
  assert.deepEqual(await submit({ ...request, approved: true }), { status: 400, body: failure('invalid') })
  assert.equal((await submit(request)).status, 200)
  assert.deepEqual(f.effects, [])
})
