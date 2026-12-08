import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { initialize } from 'hobkin/src/cli/config.mjs'
import { createToken } from '../src/access.ts'
import { uiPreferencesHttp, type SavedPreference, type PreferenceWindowState } from '../src/ui-preferences-http.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

function cli(directory: string, home: string) {
  return (args: string[], root = home) => new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    execFile(process.execPath, [entry, 'settings', ...args, '--json', '--home', root], { cwd: directory, timeout: 15_000,
      env: { PATH: process.env.PATH, HOME: directory, HOBKIN_HOME: home } }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }))
  })
}

test('real CLI patches and resets exact versions in the running host without changing runtime policy', async t => {
  const directory = temporaryDirectory(t)
  const home = join(directory, 'home')
  const host = await hostFor(t, { root: home, integrationFolder: [], keychain: false, scripted: { reply: () => ({ text: 'Fixture' }) } })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const path = join(home, 'ui-settings.json')
  const run = cli(directory, home)
  const revision = async () => {
    const result = await run(['revision'])
    assert.equal(result.code, 0, result.stderr)
    return JSON.parse(result.stdout).version as string
  }
  const set = (key: string, value: string, version: string, root = home) => run(['set', key, value, '--if-version', version], root)
  assert.equal(await revision(), 'missing')
  const created = await set('movement', 'still', 'missing')
  assert.equal(created.code, 0, created.stderr)
  const receipt = JSON.parse(created.stdout)
  assert.deepEqual([receipt.status, receipt.key, receipt.value, receipt.version], ['saved', 'movement', 'still', await revision()])
  assert.ok(['not observed', 'unavailable'].includes(receipt.window.status)) // The connected test client did not opt in.
  assert.deepEqual(receipt.effective, { status: 'not observed' })
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { movement: 'still' })
  writeFileSync(path, JSON.stringify({ movement: 'still', sound: false, newHobkin: { draft: 'private' }, futureKey: { private: 123 } }), { mode: 0o600 })
  const initial = await revision()
  const alias = join(directory, 'alias')
  symlinkSync(home, alias)
  const competing = await Promise.all([set('fontSize', 'large', initial, alias), set('backgroundOpacity', '0.5', initial)])
  assert.equal(competing.filter(result => result.code === 0).length, 1)
  assert.match(competing.find(result => result.code === 1)!.stderr, /conflict|stale/i)
  const winner = JSON.parse(competing.find(result => result.code === 0)!.stdout)
  assert.equal(winner.version, await revision())
  const saved = JSON.parse(readFileSync(path, 'utf8'))
  assert.equal(saved[winner.key], winner.value)
  assert.equal(Object.hasOwn(saved, winner.key === 'fontSize' ? 'backgroundOpacity' : 'fontSize'), false)
  assert.equal(saved.sound, false)
  assert.deepEqual(saved.newHobkin, { draft: 'private' })
  assert.deepEqual(saved.futureKey, { private: 123 })
  const wrong = join(directory, 'wrong')
  mkdirSync(join(wrong, 'client'), { recursive: true })
  copyFileSync(join(home, 'config.json'), join(wrong, 'config.json'))
  writeFileSync(join(wrong, 'client', 'host.json'), readFileSync(join(home, 'client', 'host.json')), { mode: 0o600 })
  for (const [key, input, typed] of [['movement', 'system', 'system'], ['animationIdleSeconds', '90', 90], ['messageReveal', 'blocks', 'blocks'], ['typeFace', 'figtree', 'figtree'], ['fontSize', 'small', 'small'], ['backgroundOpacity', '0.1', 0.1]] as const) {
    const updated = await set(key, input, await revision())
    assert.equal(updated.code, 0, updated.stderr)
    assert.equal(JSON.parse(updated.stdout).value, typed)
    assert.equal(JSON.parse(readFileSync(path, 'utf8'))[key], typed)
  }
  const config = readFileSync(join(home, 'config.json'))
  for (const [key, value] of [['soundQuietHours.start', '23:00'], ['soundQuietHours.end', '07:15'], ['sound', 'true'], ['usageEvents', 'false'], ['feedback', 'false']]) {
    const result = await set(key, value, await revision())
    assert.equal(result.code, 0, result.stderr)
    if (key === 'usageEvents' || key === 'feedback') assert.equal(JSON.parse(result.stdout).preferenceSource, 'local-mirror')
  }
  const reset = await run(['reset', 'soundQuietHours.start', '--if-version', await revision()])
  assert.equal(reset.code, 0, reset.stderr)
  assert.equal(JSON.parse(reset.stdout).version, await revision())
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).soundQuietHours, { end: '07:15' })
  assert.deepEqual(readFileSync(join(home, 'config.json')), config)
  const latest = await revision()
  const before = readFileSync(path)
  const endpoint = `http://127.0.0.1:${host.port}/settings/set`
  const headers = { authorization: `Bearer ${host.token}`, 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(home), 'x-hobkin-data-root': encodeURIComponent(home) }
  const body = { key: 'movement', value: 'still', version: latest }
  for (const [override, requestBody, status] of [[{ origin: 'http://localhost' }, body, 403], [{ authorization: 'Bearer nope' }, body, 401], [{ 'x-hobkin-data-root': 'wrong' }, body, 409], [{ 'x-hobkin-epoch': 'old' }, body, 409], [{}, { ...body, key: 'agents', value: 3 }, 400], [{}, { ...body, key: 'telemetryUpload', value: true }, 400], [{}, { ...body, key: 'animationIdleSeconds', value: '90' }, 400], [{}, { ...body, extra: 'private' }, 400]] as const) {
    const response = await fetch(endpoint, { method: 'POST', headers: { ...headers, ...override }, body: JSON.stringify(requestBody) })
    assert.equal(response.status, status)
    assert.equal(response.headers.get('access-control-allow-origin'), null)
    const text = await response.text()
    assert.ok(!text.includes(host.token) && !text.includes('private'))
  }
  for (const result of await Promise.all([set('sound', '1', latest), run(['reset', 'dailyTokens', '--if-version', latest]), set('newHobkin', 'private', latest), set('movement', '"still"', latest), set('animationIdleSeconds', '2.5', latest), set('backgroundOpacity', '0.01', latest), set('backgroundOpacity', '0.099999999999999999', latest), set('animationIdleSeconds', '90\n', latest), set('movement', 'lively', latest, wrong)])) {
    assert.equal(result.code, 1)
    assert.equal(result.stdout, '')
    assert.ok(!result.stderr.includes('private'))
  }
  assert.deepEqual(readFileSync(path), before)
  writeFileSync(path, '{private', { mode: 0o600 })
  assert.equal((await run(['revision'])).code, 1)
  assert.equal((await set('movement', 'lively', latest)).code, 1)
  assert.equal(readFileSync(path, 'utf8'), '{private')
  rmSync(path)
  rmSync(join(home, 'client', 'host.json'))
  assert.equal(await revision(), 'missing')
  const offline = await set('movement', 'still', 'missing')
  assert.equal(offline.code, 1)
  assert.match(offline.stderr, /No verified running Hobkin host/)
  assert.equal(await revision(), 'missing')
  let requests = 0
  const uncertain = createServer((request, response) => {
    requests++
    request.resume()
    response.writeHead(200, { 'content-type': 'application/json', connection: 'close' }).end(JSON.stringify({ status: 'saved', version: host.token, private: 'do not print' }))
  })
  await new Promise<void>(resolve => uncertain.listen(0, '127.0.0.1', resolve))
  afterTest(t, () => uncertain.close())
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ port: (uncertain.address() as AddressInfo).port, token: host.token, pid: process.pid }), { mode: 0o600 })
  const lost = await set('movement', 'still', 'missing')
  assert.equal(lost.code, 1)
  assert.match(lost.stderr, /indeterminate after dispatch/)
  assert.ok(!lost.stderr.includes('do not print') && !lost.stderr.includes(host.token))
  assert.equal(lost.stdout, '')
  assert.equal(requests, 1)
  assert.equal(await revision(), 'missing')
})

const hash = (text: string | Buffer) => createHash('sha256').update(text).digest('hex')

/** A synthetic verified activation and its empty adopted main session, sufficient to start the scripted owner. */
function migrated(directory: string, home: string) {
  const id = 'cd96fa2a-2397-41a8-9ec6-39f4f1da13b6'
  const relative = `migration/${id}/data`, data = join(home, relative), controlRoot = join(directory, 'control')
  for (const dir of [controlRoot, join(data, 'sessions'), join(data, 'imported/sessions')]) mkdirSync(dir, { recursive: true, mode: 0o700 })
  const sessionId = '24843505-49c9-4017-96dd-52aebacbffd4'
  const session = JSON.stringify({ type: 'session', version: 3, id: sessionId, cwd: directory, timestamp: '2026-01-01T00:00:00.000Z' }) + '\n'
  const main = { sessionId, path: 'sessions/main.jsonl', sha256: hash(session) }
  writeFileSync(join(data, main.path), session, { mode: 0o600 })
  const write = (file: string, value: unknown) => writeFileSync(file, JSON.stringify(value), { mode: 0o600 })
  const index = { main, sessions: [] }, path = 'imported/sessions/index.json'
  write(join(data, path), index)
  const fingerprint = 'fixture-fingerprint', shutdownReceipt = 'fixture-shutdown', migration = { id, destination: home, fingerprint }
  const validation = { errors: [], ownership: { shutdownReceipt, main }, artifacts: [{ path, sha256: hash(JSON.stringify(index)) }], legacyFence: { controlRoot, migration } }
  const validationId = hash(JSON.stringify(validation))
  const activation = { version: 2, directory: relative, migrationId: id, fingerprint, validationId }
  write(join(home, 'active.json'), activation)
  write(join(home, 'migration/journal.json'), { version: 1, phase: 'verified', id, activation, manifest: { fingerprint }, validation: { id: validationId, ...validation }, fence: { validationId, shutdownReceipt } })
  write(join(controlRoot, 'fence.json'), { version: 1, ...migration })
  initialize(home, { cwd: directory })
  return data
}

test('real CLI from a verified migrated outer home changes only the selected active settings file', async t => {
  const directory = temporaryDirectory(t), home = join(directory, 'home'), alias = join(directory, 'home-alias')
  const data = migrated(directory, home), outer = join(home, 'ui-settings.json'), active = join(data, 'ui-settings.json')
  const decoy = '{"sound":true}', bytes = '{"openByDefault":{"shell":false,"future":"private"}}'
  writeFileSync(outer, decoy, { mode: 0o600 }); writeFileSync(active, bytes, { mode: 0o600 }); symlinkSync(home, alias)
  const host = await hostFor(t, { root: home, integrationFolder: [], keychain: false, scripted: { reply: () => ({ text: 'Fixture' }) } })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const run = cli(directory, home), key = 'openByDefault.shell'
  const set = await run(['set', key, 'true', '--if-version', hash(bytes)])
  assert.equal(set.code, 0, set.stderr)
  assert.deepEqual(JSON.parse(readFileSync(active, 'utf8')), { openByDefault: { shell: true, future: 'private' } })
  const version = JSON.parse(set.stdout).version
  assert.equal(version, hash(readFileSync(active)))
  const reset = await run(['reset', key, '--if-version', version], alias)
  assert.equal(reset.code, 0, reset.stderr)
  assert.deepEqual(JSON.parse(readFileSync(active, 'utf8')), { openByDefault: { future: 'private' } })
  assert.equal(readFileSync(outer, 'utf8'), decoy)
  const saved = readFileSync(active), wrong = await fetch(`http://127.0.0.1:${host.port}/settings/reset`, { method: 'POST', headers: {
    'content-type': 'application/json', authorization: `Bearer ${host.token}`, 'x-hobkin-home': encodeURIComponent(home), 'x-hobkin-data-root': encodeURIComponent(home),
  }, body: JSON.stringify({ key, version: hash(saved) }) })
  assert.equal(wrong.status, 409)
  const pointer = join(home, 'active.json'), verified = readFileSync(pointer)
  try {
    writeFileSync(pointer, '{}')
    assert.notEqual((await run(['set', key, 'false', '--if-version', hash(saved)], data)).code, 0)
    assert.deepEqual(readFileSync(active), saved)
    assert.equal(readFileSync(outer, 'utf8'), decoy)
  } finally { writeFileSync(pointer, verified) }
})

test('HTTP pins the owner and directory across dispatch; only confirmed versions reach the private window observer', async t => {
  const directory = temporaryDirectory(t), home = join(directory, 'home'), other = join(directory, 'unrelated')
  for (const dir of [home, other]) mkdirSync(dir, { mode: 0o700 })
  const path = join(home, 'ui-settings.json'), token = createToken()
  let dataRoot = home, epoch = 'first-owner', onCapture = () => {}
  const notifications: SavedPreference[] = []
  let observe: () => PreferenceWindowState | Promise<PreferenceWindowState> = () => 'applied'
  const handler = () => uiPreferencesHttp(token, () => { onCapture(); return { home, dataRoot, epoch } }, change => { notifications.push(change); return observe() }, 2000, 50)
  let serve = handler()
  const server = createServer((req, res) => { if (!serve(req, res)) res.writeHead(404).end() })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  afterTest(t, () => server.close())
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const post = async (operation: 'set' | 'reset', body: object, extra: Record<string, string> = {}) => {
    const response = await fetch(`${url}/settings/${operation}`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(home), 'x-hobkin-data-root': encodeURIComponent(dataRoot), ...extra }, body: JSON.stringify(body) })
    const text = await response.text()
    assert.ok(!text.includes(token) && !text.includes('private'))
    return { status: response.status, body: JSON.parse(text) }
  }
  const initial = { key: 'movement', value: 'still', version: 'missing' }
  assert.equal((await post('set', initial)).status, 409) // A request cannot pin an uninitialized host.
  serve.pin(home, join(directory, 'absent'))
  serve.pin(home, dataRoot)
  assert.equal((await post('set', initial)).status, 409) // A failed startup pin stays closed.
  const alias = join(directory, 'data-alias')
  symlinkSync(home, alias)
  serve = handler()
  serve.pin(home, alias) // Same canonical data directory and inode.
  let captures = 0
  onCapture = () => { if (++captures === 2) epoch = 'replacement-owner' }
  assert.equal((await post('set', initial)).status, 409)
  onCapture = () => {}
  assert.equal((await post('set', initial, { 'x-hobkin-epoch': 'first-owner' })).status, 409)
  dataRoot = other
  assert.equal((await post('set', initial)).status, 409)
  assert.equal(existsSync(join(other, 'ui-settings.json')), false)
  dataRoot = home
  captures = 0
  onCapture = () => { if (++captures === 2) { renameSync(home, join(directory, 'moved')); mkdirSync(home, { mode: 0o700 }) } }
  assert.equal((await post('set', initial)).status, 409)
  assert.equal(existsSync(path), false)
  onCapture = () => {}
  serve.pin(home, dataRoot) // Even another trusted pin call cannot bless the replacement at the old name.
  assert.equal((await post('set', initial)).status, 409)
  assert.equal(existsSync(path), false)
  assert.equal(notifications.length, 0)
  renameSync(home, join(directory, 'replacement')); renameSync(join(directory, 'moved'), home)
  const bytes = '{"newHobkin":{"draft":"private"}}'
  writeFileSync(path, bytes, { mode: 0o600 })
  const confirmed = await post('set', { ...initial, version: hash(bytes) })
  const version = hash(readFileSync(path))
  assert.deepEqual(confirmed, { status: 200, body: { status: 'saved', version, window: 'applied' } })
  assert.deepEqual(notifications, [{ home, dataRoot: home, epoch, key: initial.key, version }])
  // Window failure AFTER the confirmed write must not change a disk success into a retryable refusal.
  for (const broken of [() => { throw Error('private observer failure') }, () => new Promise<PreferenceWindowState>(() => {})]) {
    observe = broken
    const result = await post('set', { key: 'sound', value: true, version: hash(readFileSync(path)) })
    assert.deepEqual(result, { status: 200, body: { status: 'saved', version: hash(readFileSync(path)), window: 'unavailable' } })
  }
  observe = () => { writeFileSync(path, JSON.stringify({ movement: 'lively', future: 'private' })); return 'applied' }
  const stale = await post('reset', { key: 'sound', version: hash(readFileSync(path)) })
  assert.deepEqual(stale, { status: 200, body: { status: 'saved', version: notifications.at(-1)?.version, window: 'stale' } })
  assert.notEqual(stale.body.version, hash(readFileSync(path)))
})
