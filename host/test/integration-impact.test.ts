import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { IntegrationControl } from '../src/integration-control.ts'
import { integrationControlHttp } from '../src/integration-control-http.ts'
import { temporaryDirectory } from './support.ts'

const id = 'fixture'
const token = 'fixture-secret-not-for-output'
const signal = new AbortController().signal
const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('preview reports only current-seat registered screens and enabled admitted workflow IDs', async t => {
  const home = realpathSync(temporaryDirectory(t))
  let epoch = 'first', sourceEpoch = epoch, running = true, observed = true
  let prompts = 0, transitions = 0
  const capture = () => ({ home, epoch, catalog: [{ id, running }], impactSource: {
    epoch: sourceEpoch,
    details: [{ id, declaredScreens: ['reviewed', 'bundled'], workflowFolder: true }, { id: 'other', declaredScreens: ['other-screen'], workflowFolder: false }],
    reviewedScreens: [{ id: 'reviewed', integration: id, secret: token }],
    workflowRows: observed ? [{ id: 'fixture/daily', integration: id, enabled: true, schema: token }, { id: 'fixture/disabled', integration: id, enabled: false },
      { id: 'other/daily', integration: 'other', enabled: true }, { id: 'fixture/foreign', integration: 'other', enabled: true }, { id: 'fixture/invalid name', integration: id, enabled: true }] : undefined,
  } })
  const control = new IntegrationControl({ capture, confirm: async () => { prompts++; return true }, setRunning: async (_id, desired, guard) => { guard(); transitions++; running = desired } })
  const run = (desired: boolean, preview = true, admittedEpoch = epoch) => control.run({ v: 1, id, running: desired, preview }, home, signal, admittedEpoch)
  assert.deepEqual(await run(false), { ok: true, home, id, previous: true, running: false, preview: true, impact: { screens: ['reviewed', 'bundled'], workflows: ['fixture/daily'], workflowFolder: true } })
  assert.deepEqual(await run(true), { ok: true, home, id, previous: true, running: true, preview: true, impact: { screens: [], workflows: [], workflowFolder: true } })
  observed = false
  assert.deepEqual(await run(false), { ok: true, home, id, previous: true, running: false, preview: true, impact: { screens: ['reviewed', 'bundled'], workflows: null, workflowFolder: true } })
  epoch = 'second'
  assert.deepEqual(await run(false, true, 'first'), { ok: false, error: { code: 'stale' } })
  assert.deepEqual(await run(false), { ok: true, home, id, previous: true, running: false, preview: true })
  sourceEpoch = epoch
  observed = true
  assert.equal(prompts, 0)
  assert.equal(transitions, 0)
  assert.deepEqual(await run(false, false), { ok: true, home, id, previous: true, running: false, preview: false })
  assert.equal(prompts, 1)
  assert.equal(transitions, 1)
  assert.deepEqual(await run(false, false), { ok: true, home, id, previous: false, running: false, preview: false })
  assert.equal(prompts, 1)
  assert.equal(transitions, 1)
  assert.deepEqual(await run(true), { ok: true, home, id, previous: false, running: true, preview: true, impact: { screens: ['reviewed', 'bundled'], workflows: null, workflowFolder: true } })

  // A real CLI subprocess against the production HTTP handler with only scripted metadata and no real plugin.
  const serve = integrationControlHttp(token, capture, control)
  const server = createServer((request, response) => { if (!serve(request, response)) response.writeHead(404).end() })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  mkdirSync(join(home, 'client'), { recursive: true })
  writeFileSync(join(home, 'client', 'host.json'), JSON.stringify({ port: (server.address() as { port: number }).port, token }))
  const cli = (...args: string[]) => new Promise<{ out: string; err: string; status: number | null }>((resolve, reject) => {
    const child = spawn(process.execPath, [entry, 'integrations', ...args, '--preview', '--home', home], { cwd: home, env: { HOME: home, HOBKIN_HOME: home, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' }, stdio: ['ignore', 'pipe', 'pipe'] })
    let out = '', err = ''
    child.stdout.on('data', chunk => { out += chunk })
    child.stderr.on('data', chunk => { err += chunk })
    child.on('error', reject)
    child.on('close', status => resolve({ out, err, status }))
  })
  const planned = await cli('enable', id, '--json')
  assert.equal(planned.status, 0, planned.err)
  assert.deepEqual(JSON.parse(planned.out), { id, previous: false, requestedRunning: true, preview: true, applied: false, affectedScreens: ['reviewed', 'bundled'], affectedWorkflows: null, impact: { screenEvidence: 'declared', workflowEvidence: 'not-observed', workflowFolderDeclared: true } })
  running = true
  const disable = await cli('disable', id)
  assert.equal(disable.status, 0, disable.err)
  assert.match(disable.out, /Registered screens potentially stopped: reviewed, bundled/)
  assert.match(disable.out, /Enabled admitted workflows potentially stopped: fixture\/daily/)
  assert.match(disable.out, /No change applied/)
  assert.ok(!(planned.out + disable.out).includes(token))
  assert.equal(prompts, 1)
  assert.equal(transitions, 1)
})
