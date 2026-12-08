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
import { workInspectHttp } from '../src/work-inspect-http.ts'
import { WorkControl, type WorkControlSeat } from '../src/work-control.ts'
import { workControlHttp } from '../src/work-control-http.ts'

const { chooseProject, fileItem, readMode, workloadOf } = store
const { writeMode, requestAllowance } = store as unknown as {
  writeMode(root: string, change: Record<string, unknown>): unknown
  requestAllowance(root: string, request: { limit: number; proposed: number; used: number }): unknown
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
  const control = new WorkControl({ capture, confirm: async () => { confirmations++; return true } })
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
