import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { afterTest, temporaryDirectory } from './support.ts'
import { agentScheduleCancelHttp, type ScheduleCancelSeat } from '../src/agent-schedule-control.ts'
import { HobkinApplication } from 'hobkin/src/cli/application.mjs'
// @ts-expect-error the native JS runner does not publish TS declarations
import { AgentScheduleRunner, readAgentSchedules } from 'hobkin/src/cli/agent-schedule-runner.mjs'

const cli = fileURLToPath(import.meta.resolve('hobkin/src/cli/main.mjs'))
function run(root: string, ...args: string[]) {
  return new Promise<{ status: number | null; out: string; err: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'agent-schedules', ...args], { cwd: root, env: { HOME: root, HOBKIN_HOME: root, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' }, stdio: ['ignore','pipe','pipe'] })
    let out = '', err = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { err += chunk })
    child.on('error', reject)
    child.on('close', status => resolve({ status, out, err }))
  })
}

test('native owner-bound cancellation requires independent approval and refuses drift, wrong owner and replay', async t => {
  const home = realpathSync(temporaryDirectory(t)), token = 'fixture-native-approval-token'
  let shellCalls = 0, refreshed = 0
  mkdirSync(join(home, 'runtime'), { recursive: true })
  const runner = new AgentScheduleRunner({ root: home, now: () => Date.parse('2026-01-01T00:00:00.000Z'), shell: () => { shellCalls++; throw Error('fixture must not execute') } }).open()
  const first = { kind: 'hobkin', id: 'deadbeef' }, second = { kind: 'hobkin', id: 'f00df00d' }
  const wake = runner.make(first, home, { in: '10m', note: 'fixture only' })
  const other = runner.make(second, home, { in: '10m', note: 'fixture only' })
  // Mount the same native runtime method used by production without opening any processes or running a tick.
  const proto = HobkinApplication.prototype as unknown as { captureScheduleCancellation: ScheduleCancelSeat['cancellation']; scheduleCommand: (...args: unknown[]) => unknown }
  const app = { agentSchedules: runner, requestRefresh: () => { refreshed++ }, scheduleCommand: proto.scheduleCommand, captureScheduleCancellation: proto.captureScheduleCancellation }
  let prompts = 0, approve = false, drift = false, epochDrift = false, epoch = 'one'
  const handler = agentScheduleCancelHttp(token, () => ({ home, dataRoot: home, epoch, cancellation: (owner, id, action) => app.captureScheduleCancellation(owner, id, action) }), async prompt => {
    prompts++
    assert.match(prompt, new RegExp(wake.id))
    assert.match(prompt, /durable:deadbeef/)
    assert.doesNotMatch(prompt, /fixture only/)
    if (drift) runner.pause(wake.id, true)
    if (epochDrift) epoch = 'two'
    return approve
  })
  const server = createServer((request, response) => { if (!handler(request, response)) response.writeHead(404).end() })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  afterTest(t, () => server.close())
  const { port } = server.address() as { port: number }
  mkdirSync(join(home, 'client'), { recursive: true })
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ port, token }))
  const cancel = (id = wake.id, owner = 'durable:deadbeef') => run(home, 'cancel', id, '--owner', owner, '--json')
  const wrong = await cancel(wake.id, 'durable:f00df00d')
  assert.notEqual(wrong.status, 0)
  assert.match(wrong.err, /stale/)
  assert.equal(prompts, 0)
  const declined = await cancel()
  assert.notEqual(declined.status, 0)
  assert.match(declined.err, /declined/)
  assert.equal(runner.find(wake.id).state, 'waiting')
  approve = true; drift = true
  const stale = await cancel()
  assert.notEqual(stale.status, 0)
  assert.match(stale.err, /stale/)
  assert.equal(runner.find(wake.id).state, 'paused')
  drift = false; epochDrift = true
  const changedHome = await cancel()
  assert.notEqual(changedHome.status, 0)
  assert.match(changedHome.err, /stale/)
  assert.equal(runner.find(wake.id).state, 'paused')
  epochDrift = false
  const applied = await cancel()
  assert.equal(applied.status, 0, applied.err)
  assert.deepEqual(JSON.parse(applied.out), { status: 'cancelled', owner: 'durable:deadbeef', id: wake.id })
  assert.equal(runner.find(wake.id).state, 'cancelled')
  assert.equal(runner.find(other.id).state, 'waiting')
  assert.equal(readAgentSchedules(home).schedules.find((row: { id: string }) => row.id === wake.id).state, 'cancelled')
  assert.equal(prompts, 4)
  assert.equal(refreshed, 1)
  assert.equal(shellCalls, 0)
  const reused = await cancel()
  assert.notEqual(reused.status, 0)
  assert.equal(prompts, 4)
  const unverified = await fetch(`http://127.0.0.1:${port}/agent-schedules/cancel`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(home), 'x-hobkin-data-root': encodeURIComponent(home), 'content-type': 'application/json' }, body: JSON.stringify({ owner: 'durable:f00df00d', id: other.id, approved: true }) })
  assert.equal(unverified.status, 400)
  assert.equal(runner.find(other.id).state, 'waiting')
})


test('native approved pause resume and run request affect only the captured schedule', async t => {
  const home = realpathSync(temporaryDirectory(t)), token = 'fixture-schedule-control-token'
  let shellCalls = 0, now = Date.parse('2026-01-01T00:00:00.000Z')
  mkdirSync(join(home, 'runtime'), { recursive: true })
  const runner = new AgentScheduleRunner({ root: home, now: () => now, shell: () => { shellCalls++; throw Error('fixture must not execute') } }).open()
  const owner = { kind: 'hobkin', id: 'deadbeef' }
  const wake = runner.make(owner, home, { in: '10m', note: 'fixture only' })
  const other = runner.make({ kind: 'main' }, home, { in: '1m', note: 'fixture only' })
  const proto = HobkinApplication.prototype as unknown as { captureScheduleCancellation: ScheduleCancelSeat['cancellation']; scheduleCommand: (...args: unknown[]) => unknown }
  const app = { agentSchedules: runner, requestRefresh: () => {}, scheduleCommand: proto.scheduleCommand, captureScheduleCancellation: proto.captureScheduleCancellation }
  let approve = false
  const handler = agentScheduleCancelHttp(token, () => ({ home, dataRoot: home, epoch: 'one', cancellation: (owner, id, action) => app.captureScheduleCancellation(owner, id, action) }), async prompt => {
    assert.match(prompt, new RegExp(wake.id)); assert.doesNotMatch(prompt, /fixture only/); return approve
  })
  const server = createServer((request, response) => { if (!handler(request, response)) response.writeHead(404).end() })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  afterTest(t, () => server.close())
  const { port } = server.address() as { port: number }
  mkdirSync(join(home, 'client'), { recursive: true })
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ port, token }))
  const control = (action: string) => run(home, action, wake.id, '--owner', 'durable:deadbeef', '--json')
  assert.notEqual((await control('pause')).status, 0)
  assert.equal(runner.find(wake.id).state, 'waiting')
  approve = true
  const pause = await control('pause'); assert.equal(pause.status, 0, pause.err)
  assert.equal(JSON.parse(pause.out).status, 'pause-requested')
  assert.equal(runner.find(wake.id).state, 'paused')
  assert.notEqual((await control('pause')).status, 0)
  const resume = await control('resume'); assert.equal(resume.status, 0, resume.err)
  assert.equal(JSON.parse(resume.out).status, 'resume-requested')
  assert.equal(runner.find(wake.id).state, 'waiting')
  now += 120_000
  const runNow = await control('run'); assert.equal(runNow.status, 0, runNow.err)
  assert.equal(JSON.parse(runNow.out).status, 'run-requested')
  assert.equal(runner.find(wake.id).runs, 1)
  assert.equal(runner.find(other.id).runs, 0)
  assert.equal(shellCalls, 0)
})
