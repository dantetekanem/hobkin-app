import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import * as store from 'hobkin/src/cli/work/store.mjs'
import { WorkDirector } from 'hobkin/src/cli/work/director.mjs'
import { workInspectHttp } from '../src/work-inspect-http.ts'
import { WorkControl, type WorkControlSeat } from '../src/work-control.ts'
import { workControlHttp } from '../src/work-control-http.ts'

const { chooseProject, fileItem, readMode, workloadOf } = store
const { writeMode, requestAllowance, pendingCancels } = store as unknown as {
  writeMode(root: string, change: Record<string, unknown>): unknown
  requestAllowance(root: string, request: { limit: number; proposed: number; used: number }): unknown
  pendingCancels(root: string): unknown[]
}
const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('public Work commands travel through real named handlers without starting workers or spending on a fixture', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-work-cli-journey-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const folder = join(home, 'project')
  mkdirSync(folder)
  mkdirSync(join(home, 'client'))
  const { slug } = chooseProject(home, folder, 'important')
  const { id } = fileItem(home, slug, { key: 'fixture', kind: 'fix', title: 'Fixture work only', brief: 'No jobs should be launched.' })
  const key = `item:${slug}:${id}`
  writeMode(home, { enabled: true, pausedAt: new Date().toISOString(), dailyTokens: 500 })
  requestAllowance(home, { limit: 500, proposed: 1000, used: 500 })
  const at = (readMode(home).allowanceRequest as { at: string }).at
  let confirmations = 0, starts = 0, live = true
  const director: WorkControlSeat['director'] = {
    outlook: () => ({ running: [] }),
    startExactNow: (_key, guard) => {
      guard()
      starts++
      return { status: 'held', reason: 'Fixture is paused; no worker can start.' }
    },
  }
  const capture = () => live ? { home, epoch: 'fixture-owner', root: home, director } : null
  const control = new WorkControl({
    capture,
    confirm: async () => assert.fail('Start must not open a native dialog'),
    confirmStart: async target => {
      assert.deepEqual(target, { title: 'Fixture work only', project: 'project' })
      confirmations++
      return true
    },
  })
  const app = { director }
  const token = 'fixture-only-work-journey-token'
  const read = workInspectHttp(token, () => live ? { home, epoch: 'fixture-owner', dataRoot: home, app } : null)
  const mutate = workControlHttp(token, capture, control)
  const server = createServer((request, response) => { if (!read(request, response) && !mutate(request, response)) response.writeHead(404).end() })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())))
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ port: (server.address() as AddressInfo).port, token }))
  const run = (...args: string[]) => new Promise<{ status: number | null; value: any }>((resolve, reject) => {
    const child = spawn(process.execPath, [entry, 'work', ...args, '--home', home], { cwd: home, env: { ...process.env, HOME: home, HOBKIN_HOME: home, HOBKIN_TURN: '' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { err += chunk })
    child.on('error', reject)
    child.on('close', status => {
      try { resolve({ status, value: JSON.parse(out) }) } catch { reject(Error(`No Work JSON: ${out}\n${err}`)) }
    })
  })
  const success = async (...args: string[]) => {
    const result = await run(...args)
    assert.equal(result.status, 0, JSON.stringify(result.value))
    return result.value
  }
  const queued = await success('queue', '--details', '--project', slug)
  assert.equal(queued.enabled, true)
  assert.ok(queued.rows.some((r: { key: string }) => r.key === key))
  assert.equal((await success('queue-row', key)).row.key, key)
  const readWorkload = await success('workload', 'show')
  assert.deepEqual(readWorkload.workload, workloadOf(readMode(home)))
  assert.equal(readWorkload.allowance.at, at)
  assert.equal((await success('start-now', key, '--preview')).status, 'preview')
  assert.equal(confirmations, 0)
  assert.equal(starts, 0)
  assert.equal((await success('start-now', key)).status, 'held')
  assert.equal(confirmations, 1)
  assert.equal(starts, 1)
  assert.equal((await success('trigger', '--row', key)).status, 'queued')
  assert.equal(starts, 1, 'Run next must not enter the immediate action')
  assert.equal((await success('queue-row', key)).row.picked, true)
  assert.equal((await success('later', '--row', key)).status, 'updated')
  assert.equal((await success('queue-row', key)).row.skipped, true)
  assert.equal((await success('back', '--row', key)).status, 'updated')
  assert.equal((await success('workload', 'set', 'hours', '22:00-06:00')).status, 'updated')
  assert.deepEqual((await success('workload', 'show')).workload.hours, { from: '22:00', to: '06:00' })
  assert.equal((await success('allow', '--request-at', at, 'no')).status, 'updated')
  assert.equal((await success('workload', 'show')).allowance, null)
  const repeated = await run('allow', '--request-at', at, 'yes')
  assert.notEqual(repeated.status, 0)
  assert.match(repeated.value.message, /stale/)
  assert.equal(confirmations, 1, 'a stale request cannot open confirmation or spend')
  assert.equal(readMode(home).dailyTokens, 500)
  assert.equal(readMode(home).raisedTo ?? null, null)
  live = false
  assert.notEqual((await run('workload', 'show')).status, 0)
})

test('every named workload setting round-trips through live owner, validates ranges, compares saved vs effective values, and keeps running workers untouched', { timeout: 120_000 }, async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-work-workload-roundtrip-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const folder = join(home, 'project')
  mkdirSync(folder)
  mkdirSync(join(home, 'client'))
  const { slug } = chooseProject(home, folder, 'important')
  writeMode(home, { enabled: true, agents: 4, dailyTokens: 2_000_000 })
  const activeWorkers = [
    { id: 'worker-a', slug, item: 'i1', planKey: `item:${slug}:i1`, startedAt: '2026-12-09T12:00:00.000Z' },
    { id: 'worker-b', slug, item: 'i2', planKey: `item:${slug}:i2`, startedAt: '2026-12-09T12:05:00.000Z' },
  ]
  const director: WorkControlSeat['director'] = {
    outlook: () => ({ running: activeWorkers }),
    startExactNow: () => ({ status: 'held', reason: 'Not invoked during workload edits.' }),
  }
  const capture = () => ({ home, epoch: 'workload-owner', root: home, director })
  const control = new WorkControl({ capture, confirm: async () => false })
  const token = 'fixture-only-workload-token'
  const app = { director }
  const read = workInspectHttp(token, () => ({ home, epoch: 'workload-owner', dataRoot: home, app }))
  const mutate = workControlHttp(token, capture, control)
  const server = createServer((request, response) => { if (!read(request, response) && !mutate(request, response)) response.writeHead(404).end() })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())))
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ port: (server.address() as AddressInfo).port, token }))
  const run = (...args: string[]) => new Promise<{ status: number | null; out: string; err: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [entry, 'work', ...args, '--home', home], { cwd: home, env: { ...process.env, HOME: home, HOBKIN_HOME: home, HOBKIN_TURN: '' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { err += chunk })
    child.on('error', reject)
    child.on('close', status => resolve({ status, out, err }))
  })
  const ok = async (...args: string[]) => {
    const r = await run(...args)
    assert.equal(r.status, 0, `${args.join(' ')}\n${r.out}\n${r.err}`)
    return JSON.parse(r.out)
  }
  const checks: Array<[string, string, (w: Record<string, unknown>) => unknown, unknown]> = [
    ['agents', '1', w => w.agents, 1],
    ['autoPick', 'off', w => w.autoPick, false],
    ['autoPick', 'on', w => w.autoPick, true],
    ['dailyTokens', '5000000', w => w.dailyTokens, 5000000],
    ['changesADay', '12', w => w.changesADay, 12],
    ['changesADay', 'unlimited', w => w.changesADay, null],
    ['hours', '09:00-17:30', w => w.hours, { from: '09:00', to: '17:30' }],
    ['hours', 'always', w => w.hours, null],
    ['shipFirst', 'off', w => w.shipFirst, false],
    ['shipFirst', 'on', w => w.shipFirst, true],
    ['shipFirstAt', '15', w => w.shipFirstAt, 15],
    ['reviewOnFinish', 'on', w => w.reviewOnFinish, true],
    ['reviewOnFinish', 'off', w => w.reviewOnFinish, false],
    ['reviewPulls', 'mine', w => w.reviewPulls, 'mine'],
    ['reviewPulls', 'waiting', w => w.reviewPulls, 'waiting'],
    ['reviewPulls', 'both', w => w.reviewPulls, 'both'],
    ['reviewPulls', 'none', w => w.reviewPulls, 'none'],
  ]
  for (const [setting, value, pick, expected] of checks) {
    assert.equal((await ok('workload', 'set', setting, value)).status, 'updated')
    const shown = await ok('workload', 'show')
    assert.deepEqual(pick(shown.workload), expected, `${setting}=${value} saved and read back`)
    assert.deepEqual(shown.workload, workloadOf(readMode(home)))
  }
  // Effective vs saved: lowering agents to 1 does not stop already running workers (2 active vs 1 allowed).
  const live = await ok('workload', 'show')
  assert.equal(live.workload.agents, 1)
  assert.equal(live.agentsAllowed, 1)
  assert.equal(live.dailyTokens, 5000000)
  assert.equal(activeWorkers.length, 2, 'lowering limits never stops running workers')
  assert.equal(pendingCancels(home).length, 0)
  // Invalid values fail before writing to mode.json.
  const beforeInvalid = readMode(home)
  for (const bad of [['agents', '0'], ['agents', '101'], ['dailyTokens', '0'], ['changesADay', '0'], ['hours', '09:00-09:00'], ['hours', '25:00-06:00'], ['shipFirstAt', '0'], ['reviewPulls', 'all'], ['autoPick', 'maybe']]) {
    assert.notEqual((await run('workload', 'set', ...bad)).status, 0, `expected invalid rejection for ${bad.join(' ')}`)
  }
  assert.deepEqual(readMode(home), beforeInvalid)
})

test('real Director.startExactNow with inert start sink proves immediate vs deferred start, gate flips, and positive/negative allowance', { timeout: 30_000 }, async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-work-start-now-allow-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const folder = join(home, 'project')
  mkdirSync(folder)
  mkdirSync(join(home, 'client'))
  const { slug } = chooseProject(home, folder, 'important')
  const first = fileItem(home, slug, { key: 'first', kind: 'fix', title: 'First row', brief: 'Inert start only.' }).id
  const second = fileItem(home, slug, { key: 'second', kind: 'fix', title: 'Second row', brief: 'Deferred row.' }).id
  const firstKey = `item:${slug}:${first}`
  const secondKey = `item:${slug}:${second}`
  writeMode(home, { enabled: true, dailyTokens: 1_000_000 })
  const startedRuns: Array<{ id: string; slug: string; item: string; planKey: string; startedAt: string }> = []
  const director = new (WorkDirector as unknown as new (options: Record<string, unknown>) => WorkControlSeat['director'] & {
    active: Map<string, { id: string; slug: string; item: string; planKey: string; startedAt: string }>
    begin: (entry: { key: string; slug: string; item?: { id: string } }) => void
  })({
    root: home,
    config: {},
    runtime: { directory: home, workWaitsForChat: false },
    runner: { jobs: new Map() },
    now: () => Date.parse('2026-12-09T14:00:00.000Z'),
  })
  // Replace only begin() with an inert no-spend sink so real planWork, running(), outlook() and startExactNow() gates run.
  let counter = 0
  director.begin = entry => {
    const run = { id: `inert-run-${++counter}`, slug: entry.slug, item: entry.item?.id ?? '', planKey: entry.key, startedAt: '2026-12-09T14:00:00.000Z' }
    startedRuns.push(run)
    director.active.set(run.id, run)
  }
  let approved = true, confirmations = 0, live = true
  const capture = () => live ? { home, epoch: 'start-owner', root: home, director } : null
  const control = new WorkControl({
    capture,
    confirm: async prompt => { assert.match(prompt, /allowance/); confirmations++; return approved },
    confirmStart: async () => { confirmations++; return approved },
  })
  const token = 'fixture-start-now-token'
  const app = { director }
  const read = workInspectHttp(token, () => live ? { home, epoch: 'start-owner', dataRoot: home, app } : null)
  const mutate = workControlHttp(token, capture, control)
  const server = createServer((req, res) => { if (!read(req, res) && !mutate(req, res)) res.writeHead(404).end() })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())))
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ port: (server.address() as AddressInfo).port, token }))
  const run = (...args: string[]) => new Promise<{ status: number | null; out: string; err: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [entry, 'work', ...args, '--home', home], { cwd: home, env: { ...process.env, HOME: home, HOBKIN_HOME: home, HOBKIN_TURN: '' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { err += chunk })
    child.on('error', reject)
    child.on('close', status => resolve({ status, out, err }))
  })
  const ok = async (...args: string[]) => { const r = await run(...args); assert.equal(r.status, 0, `${args.join(' ')}\n${r.out}\n${r.err}`); return JSON.parse(r.out) }

  // 1. Run next (trigger --row) queues without starting immediately.
  const queued = await ok('trigger', '--row', secondKey)
  assert.equal(queued.status, 'queued')
  assert.equal(startedRuns.length, 0)
  assert.equal(confirmations, 0)

  // 2. Start now with declined confirmation starts nothing.
  approved = false
  assert.notEqual((await run('start-now', firstKey)).status, 0)
  assert.equal(confirmations, 1); assert.equal(startedRuns.length, 0)

  // 3. Start now with approval runs real startExactNow and starts immediately via inert sink.
  approved = true
  const started = await ok('start-now', firstKey)
  assert.equal(started.status, 'started')
  assert.equal(started.startedId, 'inert-run-1')
  assert.equal(confirmations, 2); assert.equal(startedRuns.length, 1)

  // 4. Gate flip (paused / Work off) holds start-now with explicit reason and zero additional starts.
  writeMode(home, { enabled: false })
  const heldOff = await ok('start-now', secondKey)
  assert.equal(heldOff.status, 'held')
  assert.match(heldOff.reason, /off/i)
  assert.equal(startedRuns.length, 1)
  writeMode(home, { enabled: true, pausedAt: new Date().toISOString() })
  const heldPaused = await ok('start-now', secondKey)
  assert.equal(heldPaused.status, 'held')
  assert.ok(heldPaused.reason)
  assert.equal(startedRuns.length, 1)

  // 5. Positive allowance: declined leaves budget unchanged; confirmed raises today's allowance; repeat fails stale.
  requestAllowance(home, { limit: 1_000_000, proposed: 2_000_000, used: 1_000_000 })
  const at1 = (readMode(home).allowanceRequest as { at: string }).at
  approved = false
  assert.notEqual((await run('allow', '--request-at', at1, 'yes')).status, 0)
  assert.equal(readMode(home).raisedTo ?? null, null)
  approved = true
  const raised = await ok('allow', '--request-at', at1, 'yes')
  assert.equal(raised.status, 'updated')
  assert.equal(readMode(home).raisedTo, 2_000_000)
  assert.equal(readMode(home).allowanceRequest, null)
  assert.notEqual((await run('allow', '--request-at', at1, 'yes')).status, 0, 'replaying answered allowance fails closed')

  // 6. Negative allowance clears the request without raising budget; offline fails closed.
  requestAllowance(home, { limit: 2_000_000, proposed: 3_000_000, used: 2_000_000 })
  const at2 = (readMode(home).allowanceRequest as { at: string }).at
  const declined = await ok('allow', '--request-at', at2, 'no')
  assert.equal(declined.status, 'updated')
  assert.equal(readMode(home).raisedTo, 2_000_000)
  assert.equal(readMode(home).allowanceRequest, null)
  live = false
  assert.notEqual((await run('start-now', secondKey, '--preview')).status, 0)
})
