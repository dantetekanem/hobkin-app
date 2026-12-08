import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { PiServerEntry } from '#shared/integrations/types.ts'
import type { IntegrationsState } from '#shared/integrations/wire.ts'
import type { McpSource } from '../src/integrations.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('public MCP inventory is separate from full integrations, reads without connections and refreshes disposable configuration', { timeout: 60_000 }, async t => {
  const directory = temporaryDirectory(t)
  const home = join(directory, 'home')
  const configPath = join(directory, 'mcp.json')
  const secret = 'fixture-only-credential-do-not-print'
  const config: Record<string, PiServerEntry> = {
    notes: { command: 'not-an-executable-fixture', env: { TOKEN: secret } },
    archive: { command: 'not-an-executable-fixture', enabled: false },
    login: { url: 'https://example.invalid/mcp', headers: { Authorization: `Bearer ${secret}` } },
    'notes-copy': { command: 'not-an-executable-fixture' },
    dropped: { command: 'not-an-executable-fixture', env: { TOKEN: secret } },
    failed: { command: 'not-an-executable-fixture', env: { TOKEN: secret } },
  }
  writeFileSync(configPath, JSON.stringify(config))
  let reads = 0
  let checks = 0
  let ambiguous = false
  const writes: string[] = []
  const source: McpSource = {
    path: configPath,
    load() {
      reads++
      const entries: Record<string, PiServerEntry> = JSON.parse(readFileSync(configPath, 'utf8'))
      const servers = Object.entries(entries).map(([name, config]) => ({ name, config }))
      if (ambiguous) servers.push({ name: 'notes', config: { command: 'duplicate-fixture' } })
      return { servers, problems: [] }
    },
    async check({ name }) {
      checks++
      if (name === 'login') return { state: 'needs-auth', tools: [], error: null }
      if (name === 'dropped') return { state: 'disconnected', tools: [], error: `Simulated disconnection: ${secret}` }
      if (name === 'failed') return { state: 'failed', tools: [], error: `Simulated failure: ${secret}` }
      return {
        state: 'connected', tools: [{ name: 'find_note', description: 'Looks up a note.', annotations: { readOnlyHint: true } }], error: null,
      }
    },
    setEnabled(name, on) { writes.push(`${name}:${on}`) },
    remove(name) { writes.push(name); return false },
  }
  const integration = { id: 'notes', name: 'Full notes integration', line: 'Fixture', commands: {}, screens: [] }
  const host = await hostFor(t, {
    root: home, integrationFolder: [{ folder: 'notes', manifest: integration }], integrations: async () => source,
    keychain: false, scripted: { reply: () => ({ text: 'Unexpected fixture model invocation' }) },
  })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const cli = (args: string[], requestedHome = home) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    execFile(process.execPath, [entry, ...args, '--json', '--home', requestedHome], {
      cwd: directory, env: { HOME: directory, HOBKIN_HOME: requestedHome, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' }, timeout: 15_000,
    }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }))
  })
  const read = async (...args: string[]) => {
    const result = await cli(args)
    assert.equal(result.code, 0, `${args.join(' ')}: ${result.stderr}`)
    for (const hidden of [secret, host.token]) assert.ok(!`${result.stdout}${result.stderr}`.includes(hidden))
    return JSON.parse(result.stdout)
  }
  const refuse = async (args: string[], requestedHome = home) => {
    const result = await cli(args, requestedHome)
    assert.notEqual(result.code, 0, `${args.join(' ')} unexpectedly succeeded: ${result.stdout}`)
    assert.equal(result.stdout, '')
    for (const hidden of [secret, host.token]) assert.ok(!result.stderr.includes(hidden))
    return result.stderr
  }
  const fullBefore = await read('integrations', 'list')
  assert.deepEqual(fullBefore.map(({ id }: { id: string }) => id), ['notes'])
  assert.equal(reads, 0)
  assert.equal(checks, 0)
  const first = await read('integrations', 'mcp', 'list')
  assert.equal(checks, 0)
  assert.equal(first.servers.find(({ name }: { name: string }) => name === 'notes')?.state, 'unknown')
  assert.equal(first.servers.find(({ name }: { name: string }) => name === 'archive')?.state, 'disabled')
  assert.ok(first.servers.every(({ freshness }: { freshness: string }) => freshness === 'not-checked'))
  assert.equal(first.checkedAt, null)
  assert.match(first.notice, /configuration read only/i)
  assert.deepEqual(await read('mcp', 'list'), first, 'both public spellings route to the same separate inventory')

  // Configuration changes made by this fixture are seen on explicit refresh, not simulated by a cached CLI receipt.
  config.archive = { ...config.archive, enabled: true }
  writeFileSync(configPath, JSON.stringify(config))
  const beforeRefresh = reads
  const refreshed = await read('integrations', 'mcp', 'refresh')
  assert.ok(reads > beforeRefresh)
  assert.notDeepEqual(refreshed, first)
  assert.equal(refreshed.servers.find(({ name }: { name: string }) => name === 'archive')?.state, 'unknown')
  assert.equal(checks, 0, 'CLI configuration refresh does not connect to any server')

  // Existing window refresh measures through our fake source only. CLI must honestly show that it is a cached measurement.
  const measured = await client.run<IntegrationsState>('integrations.refresh')
  assert.equal(measured.servers.find(server => server.name === 'notes')?.state, 'connected')
  assert.equal(measured.servers.find(server => server.name === 'login')?.state, 'sign-in')
  const checked = checks
  const seen = await read('integrations', 'mcp', 'list')
  assert.equal(seen.servers.find(({ name }: { name: string }) => name === 'notes')?.state, 'connected')
  assert.equal(seen.servers.find(({ name }: { name: string }) => name === 'login')?.state, 'login-required')
  assert.equal(seen.servers.find(({ name }: { name: string }) => name === 'dropped')?.state, 'disconnected')
  assert.equal(seen.servers.find(({ name }: { name: string }) => name === 'failed')?.state, 'failed')
  assert.ok(seen.servers.every(({ freshness }: { freshness: string }) => freshness === 'cached'))
  assert.ok(seen.servers.every(({ tools }: { tools: unknown }) => tools === null), 'tool impact was not inspected by public read')
  assert.ok(seen.checkedAt)
  assert.equal(checks, checked)
  const help = await read('integrations', 'mcp', 'login-help', 'login')
  assert.match(JSON.stringify(help), /pi mcp login/)
  assert.match(JSON.stringify(help), /no login was started/i)
  assert.equal(checks, checked, 'login help never opens or checks the third-party server')
  // Same-name replacement invalidates any prior native observation; the new entry is not already measured.
  config.notes = { command: 'replacement-fixture', env: { TOKEN: secret } }
  writeFileSync(configPath, JSON.stringify(config))
  const replacement = await read('integrations', 'mcp', 'refresh')
  assert.equal(replacement.servers.find(({ name }: { name: string }) => name === 'notes')?.state, 'unknown')
  assert.equal(replacement.servers.find(({ name }: { name: string }) => name === 'notes')?.freshness, 'stale')
  assert.equal(checks, checked)
  const beforeChanges = readFileSync(configPath)
  for (const action of ['enable', 'disable', 'remove']) {
    const preview = await read('integrations', 'mcp', action, 'notes', '--preview')
    assert.deepEqual(preview.servers.map(({ name }: { name: string }) => name), ['notes'])
    assert.equal(preview.applied, false)
    await refuse(['integrations', 'mcp', action, 'not'])
    assert.match(await refuse(['integrations', 'mcp', action, 'notes']), /unavailable.*Pi.*MCP manager/i)
  }
  ambiguous = true
  await refuse(['integrations', 'mcp', 'show', 'notes'])
  await refuse(['integrations', 'mcp', 'remove', 'notes'])
  ambiguous = false
  const wrong = join(directory, 'other-home')
  mkdirSync(join(wrong, 'client'), { recursive: true })
  writeFileSync(join(wrong, 'client', 'host.json'), readFileSync(join(home, 'client', 'host.json')))
  await refuse(['integrations', 'mcp', 'disable', 'notes'], wrong)
  assert.deepEqual(readFileSync(configPath), beforeChanges)
  assert.deepEqual(await read('integrations', 'list'), fullBefore)
  assert.deepEqual(writes, [])
  await host.close()
  await refuse(['integrations', 'mcp', 'disable', 'notes'])
  assert.deepEqual(readFileSync(configPath), beforeChanges)
  assert.deepEqual(writes, [])
})
