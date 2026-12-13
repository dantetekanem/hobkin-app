import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { initialize } from 'hobkin/src/cli/config.mjs'
import * as store from 'hobkin/src/cli/work/store.mjs'
import { workInspectHttp, type WorkInspectSeat } from '../src/work-inspect-http.ts'

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))
const { writeMode, answerAllowance } = store as unknown as {
  writeMode(root: string, change: object): void
  answerAllowance(root: string, answer: number): void
}
const files = (root: string) => Object.fromEntries(readdirSync(root, { recursive: true, withFileTypes: true }).filter(entry => entry.isFile()).map(entry => {
  const path = join(entry.parentPath, entry.name)
  return [path, readFileSync(path).toString('base64')]
}))

test('settings reads distinguish local mirror, recorded Work limits and the authenticated live workload, without changing Work', async t => {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'operator-work-settings-')))
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const home = join(directory, 'home')
  initialize(home, { cwd: directory })
  writeMode(home, { enabled: false, agents: 4, dailyTokens: 50_000_000, folder: 'private fixture path' })
  answerAllowance(home, 75_000_000)
  writeFileSync(join(home, 'ui-settings.json'), JSON.stringify({ agents: 8, dailyTokens: 90_000_000 }), { mode: 0o600 })
  // Bun's test runner keeps time in UTC and a child process keeps the machine's zone, so in the evening the two would
  // disagree on the day the raise above was answered. The CLI runs in the test's own zone.
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const cli = (...args: string[]) => new Promise<string>((resolve, reject) => {
    execFile(process.execPath, [entry, 'settings', ...args, '--home', home], {
      cwd: directory, timeout: 15000, env: { PATH: process.env.PATH, HOME: directory, HOBKIN_HOME: home, TZ: zone },
    }, (error, stdout, stderr) => error ? reject(new Error(stderr)) : resolve(stdout))
  })
  const run = async (key: string) => JSON.parse(await cli('get', key, '--json')) as {
    configured: { source: string; value: number }
    canonical: { status: string; value: number; today?: number }
    effective: { status: string; value?: number }
  }
  const offline = await run('agents')
  assert.deepEqual(offline.configured, { source: 'local-mirror', value: 8 })
  assert.equal(offline.canonical.value, 4)
  assert.equal(offline.canonical.status, 'recorded')
  assert.equal(offline.effective.status, 'unavailable')
  const token = randomBytes(32).toString('base64url')
  let calls = 0
  let replace = false
  const workers: unknown[] = []
  let starts = 0
  const app = { director: { outlook: () => ({ running: workers, checks: 0, lastStartAt: null }), startExactNow: () => { starts++; throw Error('No worker should start') } } }
  const seat: WorkInspectSeat = { home, dataRoot: home, epoch: 'fixture-epoch', app }
  let active = seat
  const handler = workInspectHttp(token, () => (++calls % 2 === 0 && replace ? { ...active, epoch: 'replaced' } : active))
  const server = createServer((request, response) => { if (!handler(request, response)) response.writeHead(404).end() })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const address = join(home, 'client', 'host.json')
  mkdirSync(join(home, 'client'), { recursive: true })
  writeFileSync(address, JSON.stringify({ port: (server.address() as AddressInfo).port, token, pid: process.pid }), { mode: 0o600 })
  const before = files(home)
  const listing = JSON.parse(await cli('list', '--json'))
  assert.equal(listing.settings.find((setting: { key: string }) => setting.key === 'agents').effective.status, 'not observed')
  assert.equal(calls, 0, 'passive list does not request the live host')
  const agents = await run('agents')
  assert.deepEqual(agents.effective, { status: 'observed', source: 'running Work host', enabled: false, value: 1, configured: 4 })
  const tokens = await run('dailyTokens')
  assert.equal(tokens.configured.value, 90_000_000)
  assert.equal(tokens.canonical.value, 50_000_000)
  assert.equal(tokens.canonical.today, 75_000_000)
  const rendered = await cli('get', 'agents')
  assert.match(rendered, /local-mirror.*effective running Work host: 1.*configured 4; Work off/)
  assert.ok(!rendered.includes(home) && !rendered.includes(token) && !rendered.includes('private fixture path'))
  assert.deepEqual(tokens.effective, { status: 'observed', source: 'running Work host', enabled: false, value: 75_000_000, configured: 50_000_000, tokensToday: 0 })
  replace = true
  assert.equal((await run('dailyTokens')).effective.status, 'stale-or-wrong-home')
  replace = false
  active = { ...seat, dataRoot: directory }
  assert.equal((await run('agents')).effective.status, 'stale-or-wrong-home')
  active = { ...seat, home: directory }
  assert.equal((await run('agents')).effective.status, 'stale-or-wrong-home')
  assert.equal(store.readMode(home).enabled, false)
  assert.equal(starts, 0)
  assert.equal(workers.length, 0)
  assert.deepEqual(files(home), before)
  const mode = join(home, 'work', 'mode.json')
  writeFileSync(mode, '{invalid private fixture')
  active = seat
  const invalidBefore = files(home)
  const unknown = await run('agents')
  assert.equal(unknown.canonical.status, 'unknown')
  assert.equal(unknown.effective.status, 'unknown')
  assert.equal(Object.hasOwn(unknown.effective, 'value'), false)
  assert.deepEqual(files(home), invalidBefore)
})
