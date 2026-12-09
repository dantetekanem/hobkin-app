import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, readdirSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { once } from 'node:events'
import { test } from 'node:test'
import { History } from '../src/history.ts'
import type { AgentHistoryState } from '../src/agent-history.ts'
import { historyDiscoveryHttp } from '../src/history-discovery-http.ts'
import { historyBadge, matchesHistory } from '../../ui/src/features/chat/history-search.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

const token = 'synthetic-fixture-token-not-for-output'
const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))
const later = '2025-01-02T02:00:00.000Z'
const earlier = '2025-01-01T02:00:00.000Z'

const fingerprint = (root: string): Record<string, string> => Object.fromEntries(readdirSync(root, { recursive: true }).map(String).sort().flatMap(name => {
  const file = join(root, name), stat = statSync(file)
  return stat.isFile() ? [[name, `${stat.mtimeMs}:${createHash('sha256').update(readFileSync(file)).digest('hex')}`]] : []
}))

async function invoke(home: string, ...args: string[]) {
  const child = spawn(process.execPath, [cli, 'history', ...args, '--home', home], { cwd: home, env: { HOME: home, HOBKIN_HOME: home, HOBKIN_TURN: '', BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0', PATH: process.env.PATH ?? '' }, stdio: ['ignore', 'pipe', 'pipe'] })
  const stdout: Buffer[] = [], stderr: Buffer[] = []
  child.stdout.on('data', chunk => stdout.push(chunk))
  child.stderr.on('data', chunk => stderr.push(chunk))
  const [code] = await once(child, 'close')
  return { code, out: Buffer.concat(stdout).toString(), error: Buffer.concat(stderr).toString() }
}

test('CLI discovery shares the veil inventory and public matching without opening or generating titles', async t => {
  const home = temporaryDirectory(t)
  mkdirSync(join(home, 'sessions'))
  mkdirSync(join(home, 'client'))
  const session = (id: string, at: string, name?: string) => {
    const lines = [
      { type: 'session', timestamp: at, cwd: '/private-path-not-for-output' },
      { type: 'message', id: 'one', message: { role: 'user', content: 'Private typed prompt not for output', timestamp: at } },
      { type: 'message', id: 'two', parentId: 'one', message: { role: 'assistant', content: 'private answer', timestamp: at } },
      ...(name ? [{ type: 'session_info', id: 'three', parentId: 'two', name }] : []),
    ]
    writeFileSync(join(home, 'sessions', id), lines.map(row => JSON.stringify(row)).join('\n') + '\n')
  }
  session('main.jsonl', later, 'Same title')
  const old = 'main-11111111-1111-1111-1111-111111111111.jsonl'
  session(old, earlier)
  const titled = 'main-22222222-2222-2222-2222-222222222222.jsonl'
  session(titled, earlier)
  let state: AgentHistoryState | undefined = {
    hobkins: {
      abcdef01: { id: 'abcdef01', title: 'Same title', titleBy: 'user', engine: { kind: 'claude' }, createdAt: earlier },
      abcdef02: { id: 'abcdef02', title: 'Private typed prompt not for output', titleBy: 'message', engine: { kind: 'tier', tier: 'fast' }, createdAt: earlier },
    },
    runs: {
      first: { hobkin: { id: 'abcdef01', turn: 1, asked: 'private durable prompt' }, startedAt: earlier, result: { text: 'private durable answer' } },
      second: { hobkin: { id: 'abcdef02', turn: 1, asked: 'Private typed prompt not for output' }, startedAt: earlier },
    },
  }
  let asked = 0
  let current: string | null = join(home, 'sessions', 'main.jsonl')
  const history = new History(home, () => current, undefined, { get: key => key === titled ? 'Saved title' : null, want: () => { asked++ }, pending: () => 0 }, async () => state!)
  let epoch: string | null = 'initial'
  let activeHome = home, activeHistory = history, changeSeatDuringRead = false
  const route = historyDiscoveryHttp(token, () => epoch ? { home: activeHome, dataRoot: activeHome, epoch } : null, { list: async discovery => {
    const listed = await activeHistory.list(discovery)
    if (changeSeatDuringRead) epoch = 'changed'
    return listed
  } })
  const server = createServer((req, res) => { if (!route(req, res)) res.writeHead(404).end() })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ port: address.port, token }))
  const before = fingerprint(home)
  const listed = await invoke(home, 'list')
  assert.equal(listed.code, 0, listed.error)
  assert.doesNotMatch(listed.out, /Private typed|private answer|private durable|private-path|synthetic-fixture/)
  const rows = JSON.parse(listed.out)
  assert.equal(asked, 0)
  const native = await history.list()
  assert.equal(asked, 1, 'only the native listing may schedule a title')
  assert.deepEqual(rows.map(({ title: _title, badge: _badge, ...rest }: Record<string, unknown>) => rest), native.conversations.map(({ title: _title, ...rest }) => rest))
  assert.deepEqual(rows.map((row: { id: string; title: string }) => [row.id, row.title]), native.conversations.map(row => [row.id, ['Same title', 'Saved title'].includes(row.title) ? row.title : 'Untitled conversation']))
  const matches = await invoke(home, 'search', 'same', 'title')
  assert.equal(matches.code, 0, matches.error)
  assert.deepEqual(JSON.parse(matches.out), rows.filter((row: { title: string; source: keyof typeof historyBadge }) => matchesHistory(row, 'same title')))
  assert.deepEqual(JSON.parse(matches.out).map((row: { id: string }) => row.id), ['main.jsonl', 'hobkin:abcdef01'])
  assert.equal(JSON.parse((await invoke(home, 'search', 'claude code')).out).length, 1)
  assert.equal((await invoke(home, 'search', 'private typed prompt')).out, '[]\n')
  assert.equal((await invoke(home, 'search', 'missing')).out, '[]\n')
  assert.equal(asked, 1)
  const bare = await invoke(home)
  assert.equal(bare.code, 0, bare.error)
  assert.deepEqual(JSON.parse(bare.out).sessions, [])
  assert.deepEqual(fingerprint(home), before)
  changeSeatDuringRead = true
  const stale = await invoke(home, 'list')
  assert.equal(stale.code, 1)
  assert.equal(stale.out, '')
  changeSeatDuringRead = false
  state = undefined
  const absent = await invoke(home, 'list')
  assert.equal(absent.code, 1)
  assert.equal(absent.out, '')
  assert.match(absent.error, /history unavailable/)
  const emptyHome = temporaryDirectory(t)
  mkdirSync(join(emptyHome, 'client'))
  state = { runs: {}, hobkins: {} }; current = null; epoch = null
  const offline = await invoke(home, 'list')
  assert.equal(offline.code, 1)
  assert.equal(offline.out, '')
  assert.deepEqual(fingerprint(home), before)
  assert.equal((await invoke(emptyHome, 'list')).code, 1, 'a missing host is not an empty list')
  writeFileSync(join(emptyHome, 'client', 'host.json'), JSON.stringify({ port: address.port, token }))
  activeHome = emptyHome; epoch = 'empty'
  activeHistory = new History(emptyHome, () => null, undefined, undefined, async () => ({ runs: {}, hobkins: {} }))
  const emptyBefore = fingerprint(emptyHome)
  assert.deepEqual(await invoke(emptyHome, 'list'), { code: 0, out: '[]\n', error: '' })
  assert.deepEqual(fingerprint(emptyHome), emptyBefore)
})


test('production discovery admits a stable selected-home alias but refuses alien and replaced directories', async t => {
  const folder = temporaryDirectory(t)
  const physical = join(folder, 'physical'), foreign = join(folder, 'foreign'), link = join(folder, 'alias')
  const home = join(physical, 'home'), alias = join(link, 'home'), alien = join(foreign, 'home')
  mkdirSync(home, { mode: 0o700, recursive: true })
  mkdirSync(alien, { mode: 0o700, recursive: true })
  symlinkSync(physical, link)
  let calls = 0
  const host = await hostFor(t, { root: alias, keychain: false, integrationFolder: [], scripted: { reply: () => {
    calls++
    return { text: 'unexpected reply', hold: true }
  } } })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const id = 'main-33333333-3333-3333-3333-333333333333.jsonl'
  const sessions = join(home, 'sessions')
  mkdirSync(sessions, { recursive: true })
  writeFileSync(join(sessions, id), [
    { type: 'session', timestamp: later },
    { type: 'message', id: 'one', message: { role: 'user', content: 'private production fixture prompt', timestamp: later } },
    { type: 'session_info', id: 'two', parentId: 'one', name: 'Selected history title' },
  ].map(row => JSON.stringify(row)).join('\n') + '\n')
  const before = fingerprint(home), beforeCalls = calls, beforeMessages = client.view.messages.slice()
  for (const selected of [alias, home]) {
    const result = await invoke(selected, 'search', 'Selected history title')
    assert.equal(result.code, 0, result.error)
    assert.deepEqual(JSON.parse(result.out).map(({ id, title }: { id: string; title: string }) => [id, title]), [[id, 'Selected history title']])
    assert.doesNotMatch(result.out, /private production fixture prompt/)
    assert.equal((await invoke(selected, 'search', 'private production fixture prompt')).out, '[]\n')
  }
  const request = async (selected: string, dataRoot: string) => fetch(`http://127.0.0.1:${host.port}/history/list`, { headers: {
    authorization: `Bearer ${host.token}`, 'X-Hobkin-Home': encodeURIComponent(selected), 'X-Hobkin-Data-Root': encodeURIComponent(dataRoot),
  } })
  assert.equal((await request(home, alien)).status, 409)
  assert.equal((await request(alien, home)).status, 409)
  assert.deepEqual(fingerprint(home), before)
  assert.equal(calls, beforeCalls)
  assert.deepEqual(client.view.messages, beforeMessages)

  // An unusable source is unavailable, rather than a successful empty search.
  const parkedSessions = join(home, 'parked-sessions')
  renameSync(sessions, parkedSessions)
  symlinkSync(parkedSessions, sessions)
  try {
    const result = await invoke(alias, 'list')
    assert.equal(result.code, 1)
    assert.equal(result.out, '')
    assert.match(result.error, /history unavailable/)
  } finally {
    unlinkSync(sessions)
    renameSync(parkedSessions, sessions)
  }
  // An opened alias is not permission to choose a new target later.
  unlinkSync(link)
  symlinkSync(foreign, link)
  try {
    assert.notEqual((await request(alien, alien)).status, 200)
    assert.notEqual((await request(home, home)).status, 200)
  } finally {
    unlinkSync(link)
    symlinkSync(physical, link)
  }
  // Even an identical canonical pathname is not the startup directory after replacement.
  const parkedHome = join(folder, 'parked-home')
  renameSync(home, parkedHome)
  mkdirSync(home, { mode: 0o700 })
  try {
    assert.notEqual((await request(home, home)).status, 200)
  } finally {
    renameSync(home, join(folder, 'replacement'))
    renameSync(parkedHome, home)
  }
  assert.equal(calls, beforeCalls)
  assert.deepEqual(client.view.messages, beforeMessages)
  assert.deepEqual(fingerprint(home), before)
})
