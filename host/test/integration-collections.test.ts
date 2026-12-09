import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { test } from 'node:test'
import { IntegrationHost, type IntegrationModule } from '../src/integration-host.ts'
import { integrationCollectionsHttp } from '../src/integration-collections-http.ts'

const token = 'sample-local-token-for-collections'
const name = 'collection-fixture'
const collection = `${name}.records.v1`
const module = (id: string, host: IntegrationModule['host'], external = false): IntegrationModule => ({ folder: id, external, manifest: { id, name: id, line: 'Fixture', commands: {}, screens: [] }, host })
const gate = () => { let release!: () => void; const wait = new Promise<void>(resolve => { release = resolve }); return { wait, release } }

test('operator collections use exact admission, strict selectors, projection validation and current owner/lifetime', async t => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'hobkin-collections-'))
  const entered = gate(), finish = gate()
  let reads = 0, effects = 0, blocked = false, unsafe = false, ownerCurrent = true
  let override: object | Error | null = null
  const part = module(name, () => ({
    operatorCollections: { [collection]: { read: async query => {
      reads++
      if (blocked) { entered.release(); await finish.wait }
      if (override instanceof Error) throw override
      if (override) return override
      return unsafe ? { nested: { password: 'private-value' } } : { sample: true, query }
    } } },
    state: () => { effects++; return {} },
    beforeCommand: () => { effects++ }, afterCommand: () => { effects++ },
  }))
  const external = module('external-collection', () => ({ operatorCollections: { 'external-collection.records.v1': { read: () => { effects++; return {} } } } }), true)
  const host = await IntegrationHost.load({ integrations: [part, external], live: false, changed: () => {}, connected: () => false,
    dataRoot: () => dataRoot, hobkin: () => { throw Error('no app') }, snapshotWork: () => undefined, canChangeRunning: () => ownerCurrent })
  t.after(() => { host.close(); rmSync(dataRoot, { recursive: true, force: true }) })
  const home = '/fixture home'
  const handler = integrationCollectionsHttp(token, () => ({ home, dataRoot, integrations: host }))
  const server = createServer((request, response) => { if (!handler(request, response)) response.writeHead(404).end() })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const url = `http://127.0.0.1:${address.port}/integrations/collections/read`
  const request = (body: object, headers: Record<string, string> = {}) => fetch(url, { method: 'POST', headers: {
    authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(home), 'x-hobkin-data-root': encodeURIComponent(dataRoot), ...headers,
  }, body: JSON.stringify(body) })
  const valid = { v: 1, integration: name, collection, query: { op: 'list', order: 'newest' } }
  const result = await request(valid)
  assert.equal(result.status, 200)
  assert.deepEqual(await result.json(), { ok: true, home, integration: name, collection, data: { sample: true, query: valid.query } })
  for (const invalid of [{ ...valid, refresh: true }, { ...valid, query: { op: 'list', refresh: true } }, { ...valid, query: { op: 'show', repo: 'https://example.org/r', number: 1 } }, { ...valid, collection: 'external-collection.records.v1' }]) assert.equal((await request(invalid)).status, 400)
  assert.equal((await request(valid, { 'x-hobkin-data-root': '/wrong' })).status, 409)
  assert.equal((await request(valid, { authorization: 'Bearer wrong' })).status, 401)
  assert.equal((await request({ ...valid, integration: 'external-collection', collection: 'external-collection.records.v1' })).status, 403)
  assert.equal((await request({ ...valid, collection: `${name}.missing.v1` })).status, 404)
  assert.equal(reads, 1)
  unsafe = true
  const refused = await request(valid)
  assert.equal(refused.status, 503)
  assert.equal(await refused.text(), '{"ok":false,"error":{"code":"unavailable"}}')
  unsafe = false
  for (const bad of [{ url: 'https://id:private-value@example.org' }, { title: token }, new Error('private raw failure'), { text: 'x'.repeat(16_385) }]) {
    override = bad
    const invalid = await request(valid)
    assert.equal(invalid.status, 503)
    assert.equal(await invalid.text(), '{"ok":false,"error":{"code":"unavailable"}}')
  }
  override = null
  ownerCurrent = false
  assert.equal((await request(valid)).status, 409)
  ownerCurrent = true
  await host.setRunning(name, false)
  assert.equal((await request(valid)).status, 503)
  await host.setRunning(name, true)
  blocked = true
  const pending = request(valid)
  await entered.wait
  await host.setRunning(name, false)
  await host.setRunning(name, true)
  finish.release()
  assert.equal((await pending).status, 409)
  assert.equal(reads, 7)
  assert.equal(effects, 0)
})

test('duplicate admitted owner names cannot attest an exact collection identity', async t => {
  const dataRoot = mkdtempSync(join(tmpdir(), 'hobkin-collection-duplicate-'))
  const id = 'duplicate-collection', collection = `${id}.records.v1`
  let reads = 0
  const drop = () => module(id, () => ({ operatorCollections: { [collection]: { read: () => { reads++; return {} } } } }))
  const host = await IntegrationHost.load({ integrations: [drop(), drop()], live: false, changed: () => {}, connected: () => false,
    dataRoot: () => dataRoot, hobkin: () => { throw Error('no app') }, snapshotWork: () => undefined })
  t.after(() => { host.close(); rmSync(dataRoot, { recursive: true, force: true }) })
  assert.deepEqual(await host.readOperatorCollection(id, collection, { op: 'list' }, () => {}), { ok: false, error: { code: 'unavailable' } })
  assert.equal(reads, 0)
})
