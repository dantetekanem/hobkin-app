import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { workControlHttp } from '../src/work-control-http.ts'
import { WorkControl, isWorkControlRequest, type WorkControlRequest, type WorkControlSeat } from '../src/work-control.ts'

const signal = () => new AbortController().signal
const fixture = () => {
  let identity = 0
  let approved = true
  let confirmations = 0
  let effects = 0
  const director: WorkControlSeat['director'] = { outlook: () => ({}), startExactNow: () => ({ status: 'started', startedId: 'work:fixture:1' }) }
  let seat: WorkControlSeat | null = { home: 'fixture', epoch: 'owner', root: '/fixture', director }
  let onConfirm = () => {}
  const control = new WorkControl({
    capture: () => seat,
    confirm: async () => { confirmations++; onConfirm(); return approved },
    confirmStart: async () => { confirmations++; onConfirm(); return approved },
    inspect: () => ({ identity, proposed: 10, start: { title: 'Fix login', project: 'API' } }),
    apply: (_root, director, request, guard) => {
      guard(); effects++
      return request.action === 'start-now' ? director.startExactNow(request.row, guard) : { status: 'updated' }
    },
  })
  return {
    run: (request: WorkControlRequest) => control.run(request, 'fixture', 'owner', signal()),
    change: () => identity++, refuse: () => { approved = false }, close: () => { seat = null },
    onConfirm: (fn: () => void) => { onConfirm = fn }, counts: () => ({ confirmations, effects }),
  }
}

const now = { v: 1, preview: true, action: 'start-now', row: 'item:api:abc' } as const
const allow = { v: 1, preview: true, action: 'allow', requestAt: '2026-06-01T12:00:00.000Z', accept: true } as const

async function effect(f: ReturnType<typeof fixture>, request: typeof now | typeof allow) {
  const preview = await f.run(request)
  assert.ok(preview.ok)
  assert.equal(preview.status, 'preview')
  return { ...request, preview: false, generation: preview.generation }
}

test('preview is not confirmation or effect; a ticket permits only one exact confirmed start', async () => {
  const f = fixture()
  const request = await effect(f, now)
  assert.deepEqual(f.counts(), { confirmations: 0, effects: 0 })
  const started = await f.run(request)
  assert.ok(started.ok)
  assert.equal(started.status, 'started')
  assert.equal(started.startedId, 'work:fixture:1')
  assert.deepEqual(await f.run(request), { ok: false, error: { code: 'stale' } })
  assert.deepEqual(f.counts(), { confirmations: 1, effects: 1 })
})

test('stale allowance replacement during native confirmation cannot spend', async () => {
  const f = fixture()
  const request = await effect(f, allow)
  f.onConfirm(f.change)
  assert.deepEqual(await f.run(request), { ok: false, error: { code: 'stale' } })
  assert.deepEqual(await f.run(request), { ok: false, error: { code: 'stale' } })
  assert.deepEqual(f.counts(), { confirmations: 1, effects: 0 })
})

test('refused start and changed owner cannot apply; changed selector cannot reuse ticket', async () => {
  const f = fixture()
  const request = await effect(f, now)
  f.refuse()
  assert.deepEqual(await f.run(request), { ok: false, error: { code: 'cancelled' } })
  assert.deepEqual(await f.run(request), { ok: false, error: { code: 'stale' } })
  const second = await effect(f, now)
  assert.ok(second.action === 'start-now')
  assert.deepEqual(await f.run({ ...second, row: 'item:api:def' }), { ok: false, error: { code: 'stale' } })
  f.close()
  assert.deepEqual(await f.run(second), { ok: false, error: { code: 'stale' } })
  assert.deepEqual(f.counts(), { confirmations: 1, effects: 0 })
})

test('Start never falls back to native approval when the sheet or its title is missing', async () => {
  const director: WorkControlSeat['director'] = { outlook: () => ({}), startExactNow: () => assert.fail('unexpected start') }
  let prompts = 0
  for (const title of ['Fix login', '', now.row]) {
    const control = new WorkControl({
      capture: () => ({ home: 'fixture', epoch: 'owner', root: '/fixture', director }),
      inspect: () => ({ identity: 1, start: { title, project: 'API' } }),
      confirm: async () => { prompts++; return true },
      confirmStart: title === 'Fix login' ? undefined : async () => { prompts++; return true },
    })
    const preview = await control.run(now, 'fixture', 'owner', signal())
    assert.ok(preview.ok)
    const answer = await control.run({ ...now, preview: false, generation: preview.generation }, 'fixture', 'owner', signal())
    assert.equal(answer.ok, false)
  }
  assert.equal(prompts, 0)
})

test('HTTP is a local authenticated exact endpoint and rejects forged approval', async () => {
  let effects = 0
  const director: WorkControlSeat['director'] = { outlook: () => ({}), startExactNow: () => ({ status: 'started', startedId: 'work:fixture:1' }) }
  const capture = () => ({ home: 'disposable home', epoch: 'owner', root: '/fixture', director })
  const control = new WorkControl({ capture, confirm: async () => true, confirmStart: async () => false, inspect: () => ({ identity: 'one', start: { title: 'Fix login', project: 'API' } }), apply: () => { effects++; return { status: 'queued' } } })
  const handle = workControlHttp('fixture-token', capture, control)
  const server = createServer((req, res) => { if (!handle(req, res)) res.writeHead(404).end() })
  await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve) })
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/work/control`
    const headers = { authorization: 'Bearer fixture-token', 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent('disposable home') }
    const post = (body: unknown, extra = {}) => fetch(url, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(body) })
    assert.equal((await post(now, { origin: 'https://example.test' })).status, 403)
    assert.equal((await post(now, { authorization: 'Bearer wrong' })).status, 401)
    assert.equal((await post(now, { 'x-hobkin-home': 'wrong' })).status, 409)
    assert.equal((await post({ ...now, approved: true })).status, 400)
    const preview = await post(now)
    assert.equal(preview.status, 200)
    const { generation } = await preview.json() as { generation: string }
    assert.equal((await post({ ...now, preview: false, generation })).status, 409)
    assert.equal(effects, 0)
  } finally { await new Promise<void>(resolve => server.close(() => resolve())) }
})

test('only documented exact workload values and selector shapes are accepted', () => {
  assert.ok(isWorkControlRequest(now))
  assert.ok(!isWorkControlRequest({ ...now, preview: false }))
  assert.ok(!isWorkControlRequest({ ...now, approve: true }))
  assert.ok(isWorkControlRequest({ v: 1, preview: true, action: 'workload', setting: 'hours', value: { from: '22:00', to: '07:00' } }))
  assert.ok(!isWorkControlRequest({ v: 1, preview: true, action: 'workload', setting: 'hours', value: { from: '24:00', to: '07:00' } }))
  assert.ok(!isWorkControlRequest({ v: 1, preview: true, action: 'workload', setting: 'agents', value: 0 }))
})
