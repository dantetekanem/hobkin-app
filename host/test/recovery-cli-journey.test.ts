import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { initialize } from 'hobkin/src/cli/config.mjs'
import { directionsControlHttp } from '../src/directions-control-http.ts'
import { backupControlHttp } from '../src/backup-control-http.ts'
import { Backups } from '../src/backup.ts'
import { OperatorHome } from '../src/operator-home.ts'
import { runCommand, type CommandHooks } from '../src/commands.ts'
import { HomeOwner } from '../src/owner.ts'

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('public recovery CLI: private versioned directions and inert backup inventory/config/preview', { timeout: 120000 }, async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-recovery-cli-')))
  const home = join(base, 'home'), directory = join(base, 'fixture-backup-inventory')
  mkdirSync(home, { mode: 0o700 })
  const token = 'r'.repeat(43), path = join(home, 'AGENTS.md')
  const secret = 'Fixture-only private directions\n'
  const name = 'hobkin-backup-2001-01-01T00-00-00.zip'
  initialize(home, { cwd: home })
  mkdirSync(directory)
  writeFileSync(join(directory, name), 'inert metadata fixture, not an archive', { mode: 0o600 })
  writeFileSync(path, secret, { mode: 0o600 })
  let epoch = 'fixture', approvals = 0, effects = 0
  let approve = () => false
  const confirm = async (_prompt: string, _signal: AbortSignal) => { approvals++; return approve() }
  const pinned = new OperatorHome()
  pinned.pin(home, home)
  const seat = () => {
    const directories = pinned.current(home, home)
    return directories && { ...directories, epoch }
  }
  // Refuse every archive operation even if an implementation accidentally reaches it.
  const backups = new Backups({ source: home, directory, timer: () => () => {}, archiver: {
    async create() { effects++; throw Error('must not archive') }, async extract() { effects++; throw Error('must not restore') },
  } })
  const serveDirections = directionsControlHttp(token, seat, confirm)
  const serveBackup = backupControlHttp(token, () => { const binding = seat(); return binding && { ...binding, backups } }, confirm)
  const server = createServer((request, response) => {
    if (!serveDirections(request, response) && !serveBackup(request, response)) response.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); backups.close(); rmSync(base, { recursive: true, force: true }) })
  const address = server.address()
  assert(address && typeof address !== 'string')
  mkdirSync(join(home, 'client'), { recursive: true, mode: 0o700 })
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ token, port: address.port, pid: process.pid }), { mode: 0o600 })
  const cli = (words: string[], input = '', env: Record<string, string> = {}) => new Promise<{ code: number | null; out: string; err: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...words, '--home', home], { cwd: home, env: { HOME: home, HOBKIN_HOME: home, PATH: process.env.PATH ?? '', ...env }, stdio: ['pipe', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { err += chunk })
    child.on('error', reject)
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('close', code => { assert.ok(!`${out}${err}`.includes(token)); resolve({ code, out, err }) })
  })
  // The closed route rejects ordinary browser origins, missing bearer, and wrong data identities
  // before invoking a human prompt or reading the directions file.
  const refusedHeaders: Record<string, string>[] = [{ authorization: 'Bearer invalid' }, { origin: 'http://127.0.0.1:8080' }, { 'x-hobkin-data-root': encodeURIComponent(`${home}-other`) }]
  for (const headers of refusedHeaders) {
    const response: Response = await fetch(`http://127.0.0.1:${address.port}/directions-control`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(home), 'x-hobkin-data-root': encodeURIComponent(home), ...headers }, body: '{"op":"get"}' })
    assert.ok(!response.ok); assert.ok(!(await response.text()).includes(secret))
  }
  const success = async (words: string[], input = '') => { const result = await cli(words, input); assert.equal(result.code, 0, result.err); return JSON.parse(result.out) }
  const refuse = async (words: string[], input = '', env: Record<string, string> = {}) => {
    const result = await cli(words, input, env)
    assert.notEqual(result.code, 0, result.out); assert.equal(result.out, ''); assert.ok(!result.err.includes(secret)); return result.err
  }
  assert.match(await refuse(['directions', 'get'], '', { HOBKIN_TURN: 'agent-fixture' }), /only available to the user/i)
  assert.equal(approvals, 0)
  await refuse(['directions', 'get'])
  assert.equal(approvals, 1)
  approve = () => true
  const read = await success(['directions', 'get'])
  assert.equal(read.text, secret)
  const set = (version: string) => ['directions', 'set', '--if-version', version, '--file', '-']
  approve = () => { writeFileSync(path, 'Fixture concurrent edit\n'); return true }
  await refuse(set(read.version), 'Fixture draft\n')
  assert.equal(readFileSync(path, 'utf8'), 'Fixture concurrent edit\n')
  approve = () => true
  const revised = await success(['directions', 'get'])
  approve = () => { epoch = 'replacement'; return true }
  await refuse(set(revised.version), 'Fixture stale owner edit\n')
  assert.equal(readFileSync(path, 'utf8'), revised.text)
  approve = () => true
  const saved = await success(set(revised.version), 'Fixture saved\n')
  assert.equal(saved.saved, true)
  assert.equal(readFileSync(path, 'utf8'), 'Fixture saved\n')
  const beforeReads = approvals
  const listed = await success(['backup', 'list'])
  assert.equal(listed.backups[0].name, name)
  assert.match(listed.backups[0].identity, /^[a-f0-9]{64}$/)
  const status = await success(['backup', 'status'])
  const config = await success(['backup', 'config'])
  assert.deepEqual(status.config, config.config)
  const preview = await success(['backup', 'restore', name])
  assert.equal(preview.status, 'preview-only')
  assert.equal(preview.entry.identity, listed.backups[0].identity)
  assert.equal(preview.archiveInspected, false)
  assert.equal((await success(['backup', 'cancel'])).status, 'cancelled')
  assert.equal(approvals, beforeReads)
  assert.equal(effects, 0)
  const patch = ['backup', 'config', '--auto', 'off', '--cadence', 'hourly', '--retention', '100', '--if-version', config.configVersion]
  approve = () => false
  await refuse(['backup', 'now'])
  await refuse(patch)
  assert.equal(effects, 0)
  approve = () => true
  const changed = await success(patch)
  assert.deepEqual(changed.config, { enabled: false, cadence: 'hourly', limit: 100 })
  await refuse(patch)
  assert.equal(effects, 0)
  // A replacement at the same path cannot inherit this startup owner's authority.
  const moved = `${home}-old`
  renameSync(home, moved)
  try {
    mkdirSync(home, { mode: 0o700 })
    assert.equal(pinned.current(home, home), null)
  } finally { rmSync(home, { recursive: true, force: true }); renameSync(moved, home) }
})

test('settled failed native owner has fenced recovery authority without a CLI execution seat', () => {
  // Simulate the settled startup state only: never open an app or its data, take a backup, or restore.
  const owner = new HomeOwner({ root: 'fixture-only', live: false, real: false, onChange() {}, onSessionEvent() {} })
  const seam = owner as unknown as { startup: { cleanupSettled: boolean }; restoring: boolean; opening: Promise<void> | null }
  assert.equal(owner.captureRecovery(), null)
  owner.state = { state: 'failed', message: 'Fixture failed startup' }
  assert.equal(owner.captureRecovery(), null)
  seam.startup.cleanupSettled = true
  const failed = owner.captureRecovery()
  assert.equal(failed?.mode, 'failed')
  assert.equal(owner.captureExecution(), null)
  seam.restoring = true
  assert.equal(owner.captureRecovery(), null)
  assert.deepEqual(owner.captureRecovery(true), failed)
  seam.restoring = false
  owner.reconnectStartup()
  assert.notEqual(owner.captureRecovery()?.epoch, failed?.epoch)
  seam.opening = Promise.resolve()
  assert.equal(owner.captureRecovery(), null)
})

test('private Settings commands are neither exposed through non-window dispatch nor integration hooks', async () => {
  let invoked = 0, hooksCalled = 0
  const handlers = { 'directions.read': () => { invoked++; return { text: 'fake private directions' } } }
  const hooks: CommandHooks = { from: 'window', before: async () => { hooksCalled++; return null }, after: () => { hooksCalled++ } }
  assert.equal((await runCommand(handlers, 'directions.read', {}, undefined)).ok, false)
  assert.equal(invoked, 0)
  const native = await runCommand(handlers, 'directions.read', {}, hooks)
  assert.equal(native.ok, true)
  assert.equal(invoked, 1)
  assert.equal(hooksCalled, 0)
})
