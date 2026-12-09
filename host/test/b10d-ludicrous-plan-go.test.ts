import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { LudicrousOperations } from '../src/ludicrous-operations.ts'
import { ludicrousOperationsHttp } from '../src/ludicrous-operations-http.ts'
import { ludicrousPlanHttp } from '../src/ludicrous-plan-http.ts'
import { CONFIG, ludicrousHome, PLAN, roleOf, SPEC, valuesOf, write, writesOf, type FakePi } from '../../packages/hobkin/test/helpers/ludicrous.mjs'

const planningModule = await import(`${'../../packages/hobkin/src/cli/ludicrous/planning.mjs'}`) as {
  planningTasks: (folder: string, run: Record<string, unknown>) => { tasks: unknown[] }
}
const runModule = await import(`${'../../packages/hobkin/src/cli/ludicrous/run.mjs'}`) as {
  readRun: (root: string, id?: string) => Record<string, unknown> & { phase?: string; step?: string; compile?: unknown; pr?: unknown; planned?: boolean }
  runDirectory: (root: string, id: string) => string
}
const jobsModule = await import(`${'../../packages/hobkin/src/cli/pool/jobs.mjs'}`) as {
  poolFolder: (root: string) => string
  readJobs: (root: string) => unknown[]
}
const workFixtureModule = await import(`${'../../packages/hobkin/test/helpers/work-fixture.mjs'}`) as {
  commit: (cwd: string, file: string, message: string) => string
  writeJson: (file: string, value: unknown) => void
}
const { planningTasks } = planningModule
const { readRun, runDirectory } = runModule
const { poolFolder, readJobs } = jobsModule
const { commit, writeJson } = workFixtureModule

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

function plannerWrites(folder: string, agent: FakePi) {
  for (const path of writesOf(agent)) {
    if (path.endsWith('plan.json')) write(folder, path, JSON.stringify(PLAN))
    else if (path.endsWith('/spec.md')) write(folder, path, SPEC)
    else write(folder, path, `What ${agent.env.LUDICROUS_AGENT} thinks.\n`)
  }
  agent.finish()
}

function cli(home: string, cwd: string, args: string[], stdinText = '') {
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [entry, 'ludicrous', ...args, '--home', home], {
      cwd,
      env: { HOME: cwd, HOBKIN_HOME: home, HOBKIN_TURN: '', PATH: process.env.PATH ?? '', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
      stdio: ['pipe', 'pipe', 'pipe'],
    })
    let stdout = '', stderr = ''
    child.stdout.on('data', chunk => { stdout += String(chunk) })
    child.stderr.on('data', chunk => { stderr += String(chunk) })
    child.on('error', reject)
    child.on('close', code => resolve({ code: code ?? 1, stdout, stderr }))
    child.stdin.on('error', () => {})
    child.stdin.end(stdinText)
  })
}

async function setupConductorHost(t: test.TestContext) {
  const h = ludicrousHome(t, { origin: false })
  const config = structuredClone(CONFIG)
  const conductor = h.conductor({
    config,
    piAgentDir: join(h.base, 'private-fixture-pi'),
    gh: () => assert.fail('no code host calls'),
  })
  const prompts: string[] = []
  let confirmImpl: (prompt: string, signal: AbortSignal) => Promise<boolean> = async () => false

  const seat = () => ({ home: h.root, root: h.root, epoch: 'epoch-1', conductor: conductor as never, state: conductor.view() })
  const operations = new LudicrousOperations({
    capture: seat,
    confirm: async (prompt, signal) => {
      prompts.push(prompt)
      return confirmImpl(prompt, signal)
    },
  })
  const token = 'b10d-fixture-token'
  const opsHttp = ludicrousOperationsHttp(token, seat, operations)
  const planHttp = ludicrousPlanHttp(token, () => ({ home: h.root, epoch: 'epoch-1', state: conductor.view() }))
  const server = createServer((req, res) => {
    if (!opsHttp(req, res) && !planHttp(req, res)) res.writeHead(404).end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  mkdirSync(join(h.root, 'client'), { recursive: true })
  writeFileSync(join(h.root, 'client', 'host.json'), JSON.stringify({ port: (server.address() as { port: number }).port, token }))

  const run = (args: string[], stdinText = '') => cli(h.root, h.base, args, stdinText)
  const pairRemote = () => {
    const workerId = '86ab82ae-8ca7-4dda-b01c-6dc537734f18'
    const machinesFile = join(poolFolder(h.root), 'machines.json')
    const contactFile = join(poolFolder(h.root), 'contact.json')
    const baseRow = {
      name: 'studio',
      workerId,
      link: { kind: 'local', home: join(h.base, 'offline-studio-1') },
      pairedAt: new Date(h.clock.now).toISOString(),
      slots: 1,
      tools: [],
      token: '2'.repeat(64),
      revokedAt: null,
    }
    const writeMachine = (changes: Record<string, unknown> = {}) => writeJson(machinesFile, { studio: { ...baseRow, ...changes } })
    writeMachine()
    writeJson(contactFile, { studio: { reachable: true, facts: { capabilities: ['ludicrous-packet-v1'] } } })
    return { writeMachine }
  }

  return {
    h,
    conductor,
    prompts,
    run,
    pairRemote,
    setConfirm: (fn: (prompt: string, signal: AbortSignal) => Promise<boolean>) => { confirmImpl = fn },
  }
}

async function drivePlanningRounds(h: ReturnType<typeof ludicrousHome>, conductor: ReturnType<ReturnType<typeof ludicrousHome>['conductor']>) {
  let peakPlanners = 0
  const seenSteps: string[] = []
  for (let n = 0; n < 200 && readRun(h.root)?.phase === 'planning'; n += 1) {
    await h.ticks(conductor, 1, () => {
      peakPlanners = Math.max(peakPlanners, h.pis.running().length)
      const step = readRun(h.root)?.step
      if (step && seenSteps.at(-1) !== step) seenSteps.push(step)
    })
    const running = h.pis.running()
    const owed = planningTasks(h.folder, readRun(h.root)).tasks.length
    if (running.length && running.length >= owed) {
      running.forEach(agent => plannerWrites(h.folder, agent))
    }
  }
  return { peakPlanners, seenSteps }
}

test('B10d LD-03/LD-04: public CLI + simulated native confirmation + actual conductor walk 4 rounds, defaults, decline/approve, changed worker/head, and no duplicate build', { timeout: 60_000 }, async t => {
  const { h, conductor, prompts, run, pairRemote, setConfirm } = await setupConductorHost(t)
  const remote = pairRemote()
  const ideaText = 'Build a harbor master with clear contracts.'

  // 1. Preflight previews cleanly without starting planners or changing git.
  const preflight = await run(['preflight', 'harbor', '--tier', '30', '--idea-file', '-', '--json'], ideaText)
  assert.equal(preflight.code, 0, preflight.stderr)
  const preflightBody = JSON.parse(preflight.stdout)
  assert.equal(preflightBody.status, 'preview')
  assert.equal(preflightBody.approvalVerified, false)
  assert.equal(preflightBody.action, 'plan')
  assert.equal(h.pis.started.length, 0)
  assert.equal(prompts.length, 0)

  // 2. Plan declined in native confirmation leaves zero run and zero planners.
  setConfirm(async () => false)
  const declinedPlan = await run(['plan', 'harbor', '--tier', '30', '--idea-file', '-', '--json'], ideaText)
  assert.notEqual(declinedPlan.code, 0)
  assert.match(declinedPlan.stderr, /declined/i)
  assert.equal(readRun(h.root), null)
  assert.equal(h.pis.started.length, 0)

  // 3. Plan approved starts planning ONLY (five planners, four rounds on this Mac).
  setConfirm(async () => true)
  const startedPlan = await run(['plan', 'harbor', '--tier', '30', '--idea-file', '-', '--json'], ideaText)
  assert.equal(startedPlan.code, 0, startedPlan.stderr)
  const planAccepted = JSON.parse(startedPlan.stdout)
  assert.equal(planAccepted.status, 'accepted')
  assert.equal(planAccepted.approvalScope, 'plan')
  assert.equal(planAccepted.phase, 'planning')
  const runId = planAccepted.run
  assert.ok(runId)
  assert.match(prompts.at(-1)!, /Start planning ONLY\? Five planners work for four rounds on this Mac/)

  // Competing plan while planning is refused as busy.
  const competingPlan = await run(['plan', 'harbor', '--tier', '30', '--idea-file', '-', '--json'], ideaText)
  assert.notEqual(competingPlan.code, 0)
  assert.match(competingPlan.stderr, /busy/i)

  // 4. Walk all 4 rounds with scripted planners on the real conductor.
  const { peakPlanners, seenSteps } = await drivePlanningRounds(h, conductor)
  assert.equal(readRun(h.root).phase, 'plan-ready')
  assert.deepEqual(seenSteps, ['drafts', 'critiques', 'plan', 'specs', 'checks', 'settle'])
  assert.equal(peakPlanners, 5)
  assert.ok(h.pis.started.every(agent => roleOf(agent) === 'planner'))
  assert.ok(h.pis.started.every(agent => valuesOf(agent.args, '--model')[0] === 'fixture/max'))

  // Public `ludicrous plan show` and `ludicrous follow` expose the exact published plan & defaults.
  const shownPlan = await run(['plan', 'show', runId, '--json'])
  assert.equal(shownPlan.code, 0, shownPlan.stderr)
  const shown = JSON.parse(shownPlan.stdout)
  assert.deepEqual(shown.run.plan.areas.map((a: { id: string }) => a.id), ['foundation', 'api'])
  assert.equal(shown.run.plan.questions[0].pick, 'b')

  const followedReady = await run(['follow', runId, '--json'])
  assert.equal(followedReady.code, 0, followedReady.stderr)
  assert.equal(JSON.parse(followedReady.stdout).phase, 'plan-ready')

  // 5. Answers preview distinguishes omitted planner defaults vs explicit selections.
  const defaultPreview = await run(['answers', runId, '--answers-json', '-', '--json'], '{}')
  assert.equal(defaultPreview.code, 0, defaultPreview.stderr)
  const defaultBody = JSON.parse(defaultPreview.stdout)
  assert.deepEqual(defaultBody.selected, {})
  assert.deepEqual(defaultBody.defaults, { q1: 'b' })
  assert.equal(defaultBody.approvalVerified, false)

  // 6. Decline Go leaves phase at plan-ready and starts zero build agents.
  const plannersCount = h.pis.started.length
  setConfirm(async () => false)
  const declinedGo = await run(['go', runId, '--answers-json', '-', '--json'], '{}')
  assert.notEqual(declinedGo.code, 0)
  assert.match(declinedGo.stderr, /declined/i)
  assert.equal(readRun(h.root).phase, 'plan-ready')
  assert.equal(h.pis.started.length, plannersCount)

  // 7. Changed HEAD during native Go confirmation is refused as stale (no build starts).
  setConfirm(async () => {
    commit(h.folder, 'moved-head.txt', 'head moved while waiting for confirmation')
    return true
  })
  const staleHeadGo = await run(['go', runId, '--answers-json', '-', '--json'], '{}')
  assert.notEqual(staleHeadGo.code, 0)
  assert.match(staleHeadGo.stderr, /stale/i)
  assert.equal(readRun(h.root).phase, 'plan-ready')
  assert.equal(h.pis.started.length, plannersCount)

  // 8. Changed remote worker identity during native Go confirmation is refused as stale with NO silent local fallback.
  setConfirm(async () => {
    remote.writeMachine({ link: { kind: 'local', home: join(h.base, 'offline-studio-replaced') } })
    return true
  })
  const staleWorkerGo = await run(['go', runId, '--answers-json', '-', '--machine', 'studio', '--json'], '{}')
  assert.notEqual(staleWorkerGo.code, 0)
  assert.match(staleWorkerGo.stderr, /stale/i)
  assert.equal(readRun(h.root).phase, 'plan-ready')
  assert.deepEqual(readJobs(h.root), [], 'no pool transfer or job created on refused worker drift')
  assert.equal(h.pis.started.length, plannersCount)

  // 9. Approve Go on the exact current plan (omitting q1 uses planner default 'b'), build begins cleanly.
  setConfirm(async () => true)
  const acceptedGo = await run(['go', runId, '--answers-json', '-', '--json'], '{}')
  assert.equal(acceptedGo.code, 0, acceptedGo.stderr)
  const goBody = JSON.parse(acceptedGo.stdout)
  assert.equal(goBody.status, 'accepted')
  assert.equal(goBody.approvalScope, 'go')
  assert.equal(goBody.phase, 'building')
  assert.match(prompts.at(-1)!, /Go: build this exact plan\?/)
  assert.match(prompts.at(-1)!, /\(planner default\)/)

  await h.ticks(conductor, 2)
  assert.equal(readRun(h.root).phase, 'building')
  const leaders = h.pis.started.slice(plannersCount).map(agent => agent.env.LUDICROUS_AGENT.split('-').slice(1).join('-'))
  assert.deepEqual(leaders, ['leader-foundation'])
  assert.deepEqual(readJobs(h.root), [])

  // 10. No duplicate build: a second Go on the same run is refused.
  const duplicateGo = await run(['go', runId, '--answers-json', '-', '--json'], '{}')
  assert.notEqual(duplicateGo.code, 0)
  assert.match(duplicateGo.stderr, /unavailable|stale|busy/i)
  assert.equal(h.pis.started.length, plannersCount + 1)
})

test('B10d LD-03/LD-05: Stop before Go halts cleanly without compile or publication, and Resume only allows a planned stopped run', { timeout: 60_000 }, async t => {
  const { h, conductor, prompts, run, setConfirm } = await setupConductorHost(t)
  setConfirm(async () => true)

  const started = await run(['plan', 'harbor', '--tier', '30', '--idea-file', '-', '--json'], 'Plan then stop before Go.')
  assert.equal(started.code, 0, started.stderr)
  const runId = JSON.parse(started.stdout).run

  await drivePlanningRounds(h, conductor)
  assert.equal(readRun(h.root).phase, 'plan-ready')
  const beforeStopAgents = h.pis.started.length

  // Stop before Go via public CLI.
  const stopPreview = await run(['stop', runId, '--preview', '--json'])
  assert.equal(stopPreview.code, 0, stopPreview.stderr)
  assert.equal(JSON.parse(stopPreview.stdout).approvalVerified, false)

  const stopped = await run(['stop', runId, '--json'])
  assert.equal(stopped.code, 0, stopped.stderr)
  const stoppedBody = JSON.parse(stopped.stdout)
  assert.equal(stoppedBody.phase, 'stopped')
  assert.match(prompts.at(-1)!, /Stop before Go\? This stops the run without starting a compile, build or publication\./)

  await h.ticks(conductor, 3)
  const afterStop = readRun(h.root)
  assert.equal(afterStop.phase, 'stopped')
  assert.equal(afterStop.compile, null)
  assert.equal(afterStop.pr, null)
  assert.equal(existsSync(join(runDirectory(h.root, runId), 'report.md')), false)
  assert.equal(h.pis.started.length, beforeStopAgents, 'no compile or build agent launched after Stop before Go')

  // Resume works on a planned stopped run via explicit confirmation.
  const resumed = await run(['resume', runId, '--json'])
  assert.equal(resumed.code, 0, resumed.stderr)
  assert.equal(JSON.parse(resumed.stdout).phase, 'building')

  // An unplanned stopped run cannot be resumed (must plan again).
  const { h: h2, conductor: c2, run: run2, setConfirm: setConfirm2 } = await setupConductorHost(t)
  setConfirm2(async () => true)
  const started2 = await run2(['plan', 'harbor', '--tier', '30', '--idea-file', '-', '--json'], 'Stop while planning.')
  assert.equal(started2.code, 0, started2.stderr)
  const runId2 = JSON.parse(started2.stdout).run
  await h2.ticks(c2, 1)
  const stopPlanning = await run2(['stop', runId2, '--json'])
  assert.equal(stopPlanning.code, 0, stopPlanning.stderr)
  assert.equal(readRun(h2.root).planned, false)
  const resumeUnplanned = await run2(['resume', runId2, '--json'])
  assert.notEqual(resumeUnplanned.code, 0)
  assert.match(resumeUnplanned.stderr, /unavailable|stale/i)
})
