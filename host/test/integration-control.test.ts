import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { IntegrationControl, type IntegrationControlRequest } from '../src/integration-control.ts'
import { integrationControlHttp } from '../src/integration-control-http.ts'
import { IntegrationHost } from '../src/integration-host.ts'
import { temporaryDirectory } from './support.ts'

const id = 'control-fixture'
const req = (running: boolean, preview = false): IntegrationControlRequest => ({ v: 1, id, running, preview })
const error = (code: string) => ({ ok: false, error: { code } })

// A separately owned disposable runtime; approvals are injected directly at the native-dialog seam, never through
// HTTP, a registered command or a UI receipt. This exercises the same real serialized activation/pause transition.
test('integration control previews, declines, and executes only an accepted change on the actual owner', async t => {
  const home = temporaryDirectory(t)
  const paused = join(home, 'client', 'paused-integrations')
  const marker = join(paused, id)
  mkdirSync(paused, { recursive: true })
  writeFileSync(marker, '')
  let starts = 0, closes = 0, factories = 0, confirmations = 0
  let epoch = 'one'
  let accept = false
  const owner = await IntegrationHost.load({
    live: false,
    integrations: [{ folder: id, manifest: { id, name: 'Fixture', line: 'Disposable', commands: {}, screens: [] }, host: () => {
      factories++
      return { start: () => { starts++ }, close: () => { closes++ } }
    } }],
    dataRoot: () => home, hobkin: () => { throw Error('no application needed') }, connected: () => true,
    snapshotWork: () => undefined, changed: () => {},
  })
  t.after(() => owner.close())
  owner.start()
  const capture = () => ({ home, epoch, catalog: owner.catalog() })
  let beforeDecision = () => {}
  const control = new IntegrationControl({ capture, setRunning: (id, running, guard) => owner.setRunning(id, running, guard), confirm: async () => {
    confirmations++
    beforeDecision()
    return accept
  } })
  const run = (request: IntegrationControlRequest, signal = new AbortController().signal) => control.run(request, home, signal, epoch)
  assert.deepEqual(await run(req(true, true)), { ok: true, home, preview: true, id, previous: false, running: true })
  assert.equal(confirmations, 0)
  assert.equal(factories, 0)
  assert.deepEqual(await run(req(true)), error('cancelled'))
  assert.equal(factories, 0)
  assert.equal(existsSync(marker), true)
  accept = true
  beforeDecision = () => { epoch = 'two' }
  assert.deepEqual(await run(req(true)), error('stale'))
  assert.equal(factories, 0)
  beforeDecision = () => {}
  assert.deepEqual(await run({ ...req(true), id: 'browser' }), error('forbidden'))
  assert.deepEqual(await run({ ...req(true), id: 'not-installed' }), error('invalid'))
  const stop = new AbortController()
  beforeDecision = () => stop.abort()
  assert.deepEqual(await run(req(true), stop.signal), error('cancelled'))
  assert.equal(factories, 0)
  beforeDecision = () => {}
  assert.deepEqual(await run(req(true)), { ok: true, home, preview: false, id, previous: false, running: true })
  assert.equal(starts, 1)
  assert.equal(factories, 1)
  assert.equal(existsSync(marker), false)
  assert.deepEqual(await run(req(false)), { ok: true, home, preview: false, id, previous: true, running: false })
  assert.equal(closes, 1)
  assert.equal(existsSync(marker), true)
  const before = confirmations
  assert.deepEqual(await run(req(false)), { ok: true, home, preview: false, id, previous: false, running: false })
  assert.equal(confirmations, before)
})

test('a real activation queued behind another user change cannot run after its consent becomes stale', async t => {
  const home = temporaryDirectory(t)
  let epoch = 'first', targetFactories = 0
  let release!: () => void, entered!: () => void, enqueued!: () => void
  const wait = new Promise<void>(resolve => { release = resolve })
  const inFactory = new Promise<void>(resolve => { entered = resolve })
  const inQueue = new Promise<void>(resolve => { enqueued = resolve })
  const blocker = 'control-blocker'
  const paused = join(home, 'client', 'paused-integrations')
  mkdirSync(paused, { recursive: true })
  for (const name of [blocker, id]) writeFileSync(join(paused, name), '', { mode: 0o600 })
  const owner = await IntegrationHost.load({
    live: false,
    integrations: [
      { folder: blocker, manifest: { id: blocker, name: 'Blocker', line: 'Test', commands: {}, screens: [] }, host: async () => { entered(); await wait; return {} } },
      { folder: id, manifest: { id, name: 'Target', line: 'Test', commands: {}, screens: [] }, host: () => { targetFactories++; return {} } },
    ],
    dataRoot: () => home, hobkin: () => { throw Error('no application needed') }, connected: () => true,
    snapshotWork: () => undefined, changed: () => {},
  })
  t.after(() => { release(); owner.close() })
  const capture = () => ({ home, epoch, catalog: owner.catalog() })
  const control = new IntegrationControl({ capture, confirm: async () => true, setRunning: (id, running, guard) => {
    const pending = owner.setRunning(id, running, guard)
    enqueued()
    return pending
  } })
  const blockingChange = owner.setRunning(blocker, true)
  await inFactory
  const change = control.run(req(true), home, new AbortController().signal, epoch)
  await inQueue
  epoch = 'second'
  release()
  await blockingChange
  assert.deepEqual(await change, error('stale'))
  assert.equal(targetFactories, 0)
})

test('control refuses stale state inside the serialized transition and refuses unobserved effects', async () => {
  let running = false, epoch = 'one', accept: (value: boolean) => void = () => {}
  const capture = () => ({ home: '/fixture', epoch, catalog: [{ id, running }] })
  let setRunningCalls = 0, effects = 0
  let staleDuringQueue = false
  let failToApply = false
  const control = new IntegrationControl({ capture, confirm: () => new Promise(resolve => { accept = resolve }), setRunning: async (_id, desired, guard) => {
    setRunningCalls++
    if (staleDuringQueue) epoch = 'two'
    guard()
    if (!failToApply) { effects++; running = desired }
  } })
  const run = (request: IntegrationControlRequest) => control.run(request, '/fixture', new AbortController().signal, epoch)
  let pending = run(req(true))
  assert.deepEqual(await run(req(true)), error('busy'))
  running = true // The window made a different change while approval was pending.
  accept(true)
  assert.deepEqual(await pending, error('stale'))
  assert.equal(setRunningCalls, 0)
  running = false
  staleDuringQueue = true
  pending = run(req(true))
  accept(true)
  assert.deepEqual(await pending, error('stale'))
  assert.equal(effects, 0)
  staleDuringQueue = false
  failToApply = true
  pending = run(req(true))
  accept(true)
  assert.deepEqual(await pending, error('unconfirmed'))
  assert.equal(effects, 0)
})

test('elapsed consent cannot be accepted even if the native dialog answers positively', async () => {
  const capture = () => ({ home: '/fixture', epoch: 'one', catalog: [{ id, running: false }] })
  const control = new IntegrationControl({ capture, confirmationTimeoutMs: 1, setRunning: async () => assert.fail('expired consent cannot start code'),
    confirm: (_change, signal) => new Promise(resolve => {
      signal.addEventListener('abort', () => resolve(true), { once: true })
    }),
  })
  assert.deepEqual(await control.run(req(true), '/fixture', new AbortController().signal, 'one'), error('cancelled'))
})

test('the HTTP control only accepts the fixed local request; there is no consent parameter', async t => {
  const home = temporaryDirectory(t)
  const token = 'fixture-secret'
  let running = false, confirmations = 0, waitForDisconnect = false
  let opened!: () => void, cancelled!: () => void
  const asked = new Promise<void>(resolve => { opened = resolve })
  const disconnected = new Promise<void>(resolve => { cancelled = resolve })
  const capture = () => ({ home, epoch: 'one', catalog: [{ id, running }] })
  const control = new IntegrationControl({ capture, setRunning: async (_id, desired, guard) => { guard(); running = desired }, confirm: async (_change, signal) => {
    confirmations++
    if (!waitForDisconnect) return false
    return new Promise(resolve => {
      signal.addEventListener('abort', () => { resolve(true); cancelled() }, { once: true })
      opened()
    })
  } })
  const serve = integrationControlHttp(token, capture, control)
  const server = createServer((request, response) => { if (!serve(request, response)) response.writeHead(404).end() })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const url = `http://127.0.0.1:${address.port}/integrations/control`
  const submit = async (body: unknown, headers: Record<string, string> = {}, path = url) => {
    const response = await fetch(path, { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(home), ...headers } })
    return response.json()
  }
  assert.deepEqual(await submit(req(true), { authorization: 'Bearer incorrect' }), error('unauthorized'))
  assert.deepEqual(await submit(req(true), { origin: 'https://remote.example' }), error('forbidden'))
  assert.deepEqual(await submit(req(true), { 'x-hobkin-home': '/another' }), error('stale'))
  assert.deepEqual(await submit({ ...req(true), approved: true }), error('invalid'))
  assert.deepEqual(await submit({ ...req(true), id: '../elsewhere' }), error('invalid'))
  assert.deepEqual(await submit(req(true, true)), { ok: true, home, preview: true, id, previous: false, running: true })
  assert.equal(confirmations, 0)
  assert.deepEqual(await submit(req(true)), error('cancelled'))
  assert.equal(confirmations, 1)
  assert.equal(running, false)
  waitForDisconnect = true
  const stop = new AbortController()
  const response = fetch(url, { method: 'POST', body: JSON.stringify(req(true)), signal: stop.signal, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(home) } })
  // Disconnect after the approval screen is open. The simulated native callback's positive answer is too late.
  await asked
  stop.abort()
  await assert.rejects(response)
  await disconnected
  assert.equal(confirmations, 2)
  assert.equal(running, false)
})
