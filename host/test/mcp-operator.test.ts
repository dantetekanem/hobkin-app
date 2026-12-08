import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { Integrations, type McpSource, type PiMcpCheck, type PiMcpServer } from '../src/integrations.ts'
import { McpOperator, parseMcpOperatorRequest } from '../src/mcp-operator.ts'

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'mcp-operator-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const path = join(root, 'mcp.json')
  const secret = 'SAMPLE-PRIVATE-VALUE'
  const servers: PiMcpServer[] = [
    { name: 'docs', config: { url: 'https://example.invalid/hidden-url', headers: { Authorization: secret } } },
    { name: 'local', config: { command: 'private-command', args: ['private-argument'], env: { PRIVATE_ENV: secret } } },
    { name: 'dropped', config: { command: 'private-command' } },
    { name: 'failed', config: { command: 'private-command' } },
    { name: 'quiet', config: { enabled: false, command: 'private-command' } },
    { name: secret, config: { enabled: false, command: 'private-command' } },
    { name: 'duplicate', config: { enabled: false, command: 'private-command' } },
    { name: 'duplicate', config: { enabled: false, command: 'private-command' } },
    { name: '-flag', config: { enabled: false, command: 'private-command' } },
  ]
  writeFileSync(path, JSON.stringify(servers))
  let loads = 0, checks = 0, writes = 0
  const manager: McpSource = {
    path,
    load: () => { loads++; return { servers: JSON.parse(readFileSync(path, 'utf8')), problems: ['private-manager-error'] } },
    check: async server => {
      checks++
      const state: PiMcpCheck['state'] = server.name === 'docs' ? 'needs-auth' : server.name === 'dropped' ? 'disconnected' : server.name === 'failed' ? 'failed' : 'connected'
      return { state, error: `private-error ${secret}`, tools: [{ name: 'private-tool-name', description: `private-tool ${secret}` }] }
    },
    setEnabled: () => { writes++; throw Error('unexpected write') },
    remove: () => { writes++; throw Error('unexpected write') },
  }
  const integrations = new Integrations({ source: async () => manager, onChange: () => {} })
  t.after(() => integrations.close())
  const admitted = { home: root, root, epoch: 'one' }
  let epoch = admitted.epoch
  const capture = () => ({ ...admitted, epoch })
  const operator = new McpOperator({ capture, read: () => integrations.operatorRead() })
  const run = (body: Parameters<McpOperator['run']>[0]) => operator.run(body, admitted, new AbortController().signal)
  return { path, servers, integrations, run, admitted, capture, advance: () => { epoch = 'two' }, counts: () => ({ loads, checks, writes }) }
}

test('closed MCP read lists only safe identifiers, preserves historical states and rereads exact configuration', async t => {
  const f = fixture(t)
  const original = await f.run({ action: 'list' })
  assert.ok(original.ok)
  const publicPayload = ({ home, ...fields }: typeof original) => {
    assert.equal(home, f.admitted.home) // The selected path itself can legitimately contain /private/.
    return JSON.stringify(fields)
  }
  assert.deepEqual(original.servers.map(row => [row.name, row.state, row.freshness]), [
    ['docs', 'unknown', 'not-checked'], ['local', 'unknown', 'not-checked'], ['dropped', 'unknown', 'not-checked'], ['failed', 'unknown', 'not-checked'], ['quiet', 'disabled', 'not-checked'],
  ])
  assert.deepEqual(f.counts(), { loads: 1, checks: 0, writes: 0 })
  assert.equal(original.checkedAt, null)
  assert.ok(original.servers.every(row => row.tools === null && row.source === 'pi-global'))
  assert.doesNotMatch(publicPayload(original), /PRIVATE|private|hidden-url|duplicate|-flag/)
  const shown = await f.run({ action: 'show', name: 'docs' })
  assert.ok(shown.ok && shown.servers.length === 1 && shown.servers[0]?.name === 'docs')
  const duplicate = await f.run({ action: 'show', name: 'duplicate' })
  assert.ok(!duplicate.ok && duplicate.code === 'not-found')
  await f.integrations.refresh()  // Native window check, fake manager only; the public API never calls check.
  const historical = await f.run({ action: 'list' })
  assert.ok(historical.ok && historical.checkedAt)
  assert.deepEqual(historical.servers.map(row => [row.state, row.freshness]), [
    ['login-required', 'cached'], ['connected', 'cached'], ['disconnected', 'cached'], ['failed', 'cached'], ['disabled', 'not-checked'],
  ])
  assert.doesNotMatch(publicPayload(historical), /PRIVATE|private|hidden-url/)
  const replaced = `${f.path}.new`
  writeFileSync(replaced, JSON.stringify(f.servers))
  renameSync(replaced, f.path)
  const rechecked = await f.run({ action: 'refresh' })
  assert.ok(rechecked.ok)
  assert.equal(rechecked.checkedAt, null)
  assert.deepEqual(rechecked.servers.map(row => [row.state, row.freshness]), [
    ['unknown', 'stale'], ['unknown', 'stale'], ['unknown', 'stale'], ['unknown', 'stale'], ['disabled', 'not-checked'],
  ])
  assert.equal(f.counts().checks, 4)
})

test('enable, disable, removal and login remain narrow handoffs, not connection or mutation', async t => {
  const f = fixture(t)
  const before = readFileSync(f.path)
  for (const action of ['enable', 'disable', 'remove'] as const) {
    const result = await f.run({ action, name: 'docs' })
    assert.ok(!result.ok && result.code === 'unavailable')
    assert.match(result.message, /cannot verify exact concurrent changes/)
  }
  const login = await f.run({ action: 'login-help', name: 'docs' })
  assert.ok(login.ok && login.notice.includes('No login was started'))
  assert.deepEqual(readFileSync(f.path), before)
  assert.equal(f.counts().checks, 0)
  assert.equal(f.counts().writes, 0)
})

test('rejects stale owner generation even when the config read started with a valid seat', async t => {
  const f = fixture(t)
  const operator = new McpOperator({ capture: f.capture, read: async () => {
    const result = await f.integrations.operatorRead()
    f.advance()
    return result
  } })
  const result = await operator.run({ action: 'list' }, f.admitted, new AbortController().signal)
  assert.ok(!result.ok && result.code === 'stale')
  assert.equal(f.counts().writes, 0)
})

test('cancellation and native manager failures do not publish stale or raw exception data', async t => {
  const f = fixture(t)
  const stop = new AbortController()
  const cancelled = new McpOperator({ capture: f.capture, read: async () => {
    const result = await f.integrations.operatorRead()
    stop.abort()
    return result
  } })
  const gone = await cancelled.run({ action: 'refresh' }, f.admitted, stop.signal)
  assert.ok(!gone.ok && gone.code === 'cancelled')
  const broken = new McpOperator({ capture: f.capture, read: async () => { throw Error('private credentials from Pi') } })
  const refused = await broken.run({ action: 'refresh' }, f.admitted, new AbortController().signal)
  assert.ok(!refused.ok && refused.code === 'unavailable')
  assert.doesNotMatch(JSON.stringify(refused), /private|credentials/)
})

test('operator grammar accepts only closed actions, exact names and no extra fields', () => {
  assert.deepEqual(parseMcpOperatorRequest({ action: 'remove', name: 'my-notes' }), { action: 'remove', name: 'my-notes' })
  for (const bad of [null, [], { action: 'connect', name: 'a' }, { action: 'list', name: 'a' }, { action: 'show', name: '-flag' }, { action: 'show', name: '/a' }, { action: 'remove', name: 'a', confirmed: true }]) {
    assert.equal(parseMcpOperatorRequest(bad), null)
  }
})
