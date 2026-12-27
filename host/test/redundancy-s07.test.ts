import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { test } from 'node:test'
import type { HobkinApplication } from 'hobkin/src/cli/application.mjs'
import { atomicJson } from 'hobkin/src/cli/config.mjs'
import type { WorkMetrics } from '#shared/protocol/metrics.ts'
import { watchParent } from '../src/parent-watch.ts'
import { poolHandlers } from '../src/pool.ts'
import { reminderReportAvailable } from '../src/reminder-operator.ts'
import { linkReviewedImports } from '../src/reviewed-imports.ts'
import { routineHandlers, type RoutinesApp } from '../src/routines.ts'
import { readSetupNeeds } from '../src/setup-needs.ts'
import { Skills, type SkillSource } from '../src/skills.ts'
import { helpGuide, SlashCommands } from '../src/slash.ts'
import { selectedTeamsSlotPackage } from '../src/teams-slot-runtime.ts'
import { WorkControl, type WorkControlSeat } from '../src/work-control.ts'
import { projectStatistics } from '../src/work-metrics-http.ts'
import { bindWorkflowTarget, offerWorkflowTarget, type WorkflowAccessSeat } from '../src/workflows.ts'

function tempDir(t: test.TestContext, prefix = 'hobkin-s07-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

test('s07-02: workflows bindWorkflowTarget/offerWorkflowTarget use single capture & preserve duplicate-ID refusal', (t) => {
  const dir = tempDir(t)
  const fileA = join(dir, 'a.md')
  const fileB = join(dir, 'b.md')
  writeFileSync(fileA, '# Workflow A\n')
  writeFileSync(fileB, '# Workflow B\n')

  const controller = new AbortController()
  let captures = 0
  const makeSeat = (duplicate = false): WorkflowAccessSeat => ({
    home: dir,
    epoch: 'epoch-1',
    catalog: [{ id: 'alpha', name: 'Alpha', running: true }],
    details: [{ id: 'alpha', paused: false, workflowFolder: true }],
    rows: [
      { id: 'alpha/run-one', integration: 'alpha', title: 'Run one', enabled: true, cadence: 'daily', on: ['press'], path: fileA },
      { id: 'alpha/run-two', integration: 'alpha', title: 'Run two', enabled: true, cadence: 'weekly', on: ['press'], path: fileB },
      ...(duplicate ? [{ id: 'alpha/run-one', integration: 'alpha', title: 'Run one dup', enabled: true, cadence: 'daily', on: ['press'], path: fileB }] : []),
    ],
    lifetime: (id) => (id === 'alpha' ? controller.signal : undefined),
  })

  const capture = () => {
    captures += 1
    return makeSeat(false)
  }

  // offerWorkflowTarget + initial bind captures once (seed reused).
  const offer = offerWorkflowTarget(capture, 'alpha/run-one', 'spot-1')
  assert.ok(offer, 'expected workflow offer')
  assert.equal(captures, 1, 'offerWorkflowTarget should capture seat once when binding')
  assert.equal(offer.guard(), true)

  // Binding an existing 'run' target captures once (not twice).
  captures = 0
  const guard = bindWorkflowTarget(capture, offer.action)
  assert.ok(guard, 'expected bound guard')
  assert.equal(captures, 1, 'bindWorkflowTarget("run") should capture seat once')
  assert.equal(guard(), true)

  // Duplicate IDs across structurally valid rows must still refuse.
  const dupGuard = offerWorkflowTarget(() => makeSeat(true), 'alpha/run-two', 'spot-2')
  assert.equal(dupGuard, null, 'duplicate workflow IDs must still invalidate the inventory')
})

test('s07-03: Skills.read(unknownPath) calls source.list() once, not twice', async () => {
  let listCalls = 0
  const source: SkillSource = {
    settingsPath: '/skills/settings.json',
    list: async () => {
      listCalls += 1
      return {
        skills: [
          {
            path: '/skills/a/SKILL.md',
            file: '/skills/a/SKILL.md',
            name: 'alpha',
            description: 'Alpha skill',
            from: 'agents',
            package: null,
            shadowedBy: null,
            commandOnly: false,
            enabled: true,
            problem: null,
          },
        ],
        problems: [],
      }
    },
    read: () => ({ text: '---\nname: alpha\n---\nBody', cut: false }),
    setEnabled: async () => {},
  }

  const skills = new Skills({ source: async () => source })
  await assert.rejects(() => skills.read('/skills/unknown/SKILL.md'), /not one of Pi's skills/)
  assert.equal(listCalls, 1, 'Skills.read(unknownPath) should call source.list() once')

  const file = await skills.read('/skills/a/SKILL.md')
  assert.equal(file.name, 'alpha')
  assert.equal(file.body, 'Body')
  assert.equal(listCalls, 2)
})

test('s07-08: pool.overview reads stored jobs once and preserves active cancel state', async (t) => {
  const root = tempDir(t)
  const pool = join(root, 'runtime', 'pool')
  mkdirSync(join(pool, 'jobs'), { recursive: true })
  mkdirSync(join(pool, 'cancel'), { recursive: true })
  writeFileSync(join(pool, 'machines.json'), JSON.stringify({
    'worker-1': { name: 'worker-1', workerId: '6d08943b-f091-4ac6-8dcc-0c299e88ce95', slots: 2, pairedAt: '2026-12-01T00:00:00.000Z' },
  }))

  const saveJob = (job: Record<string, unknown>) => {
    writeFileSync(join(pool, 'jobs', `${String(job.id)}.json`), JSON.stringify(job))
  }
  for (let i = 0; i < 12; i += 1) {
    saveJob({
      id: `job-000000000${String(i).padStart(3, '0')}`,
      machine: 'worker-1',
      title: `Done ${i}`,
      state: 'finished',
      createdAt: '2026-12-01T01:00:00.000Z',
    })
  }
  saveJob({
    id: 'job-000000000101',
    machine: 'worker-1',
    title: 'Active 1',
    state: 'running',
    createdAt: '2026-12-01T03:00:00.000Z',
  })
  saveJob({
    id: 'job-000000000102',
    machine: 'worker-1',
    title: 'Active 2',
    state: 'queued',
    createdAt: '2026-12-01T03:02:00.000Z',
  })
  writeFileSync(join(pool, 'cancel', 'job-000000000101.json'), JSON.stringify({ requestedAt: '2026-12-01T03:03:00.000Z' }))

  const handlers = poolHandlers(() => root)
  const overview = await handlers['pool.overview']!({})
  assert.equal(overview.machines.length, 1)
  assert.equal(overview.machines[0]!.occupied, 1)
  assert.equal(overview.jobs.length, 2)
  const byId = new Map(overview.jobs.map((job) => [job.id, job]))
  assert.equal(byId.get('job-000000000101')?.cancelPending, true)
  assert.equal(byId.get('job-000000000102')?.cancelPending, false)
})

test('s07-19: SlashCommands.run skips get_commands IPC for built-in /help and helpGuide is stable', async (t) => {
  const root = tempDir(t)
  let getCommandsCalls = 0
  const fakeApp = {
    runtime: {
      main: {
        request: async (payload: { type: string }) => {
          if (payload.type === 'get_commands') getCommandsCalls += 1
          return { commands: [] }
        },
      },
    },
    snapshot: { runs: [], hobkins: [] },
  } as unknown as HobkinApplication

  const slash = new SlashCommands({ root, clear: async () => {} })
  const outcome = await slash.run(fakeApp, '/help', '')
  assert.equal(getCommandsCalls, 0, '/help must not call get_commands on main session')
  assert.equal('shown' in outcome && outcome.shown === helpGuide(), true)
  assert.equal(helpGuide(), helpGuide(), 'helpGuide() should return the memoized guide string')
})

test('s07-32: readSetupNeeds lazily skips brew/npm lookups when tools are already installed', async () => {
  const lookups: string[] = []
  const readyPi = {
    node: { found: true, version: '22.12.0' },
    pi: { found: true, version: '1.0.0' },
    canInstall: true,
    canInstallNode: true,
    bunVersion: '1.4.5',
    packages: [],
  } as never
  const result = await readSetupNeeds({
    platform: 'darwin',
    pi: async () => readyPi,
    models: async () => ({
      providers: [{ id: 'anthropic', name: 'Anthropic', connected: true }],
      models: [],
    }),
    proofTools: () => ({ ready: true, java: '/usr/bin/java', tlc: '/opt/tla/tla2tools.jar', tlaps: '/opt/tla/tlapm', missing: [] }) as never,
    claude: async () => ({
      settings: { enabled: true },
      status: { installed: true, path: '/usr/local/bin/claude', version: '1.0.0', signedIn: true, account: 'test@example.com', authMethod: 'oauth', plan: null },
    }),
    antigravity: async () => ({
      settings: { enabled: false },
      status: { installed: true, path: '/usr/local/bin/agy', version: '1.0.0', signedIn: true, account: null, plan: null, quota: [], models: [] },
    }),
    find: (name) => {
      lookups.push(name)
      return `/usr/local/bin/${name}`
    },
    exec: async () => '24.0.0',
  })

  assert.equal(result.needs.length > 0, true)
  assert.equal(lookups.includes('brew'), false, 'brew must not be looked up when no tool needs installation')
  assert.equal(lookups.includes('npm'), false, 'npm must not be looked up when no tool needs installation')

  // When a tool is missing on darwin, brew is looked up at most once (memoized).
  const missingLookups: string[] = []
  await readSetupNeeds({
    platform: 'darwin',
    pi: async () => readyPi,
    models: async () => ({
      providers: [{ id: 'anthropic', name: 'Anthropic', connected: true }],
      models: [],
    }),
    proofTools: () => ({ ready: true, java: '/usr/bin/java', tlc: '/opt/tla/tla2tools.jar', tlaps: '/opt/tla/tlapm', missing: [] }) as never,
    claude: async () => ({
      settings: { enabled: true },
      status: { installed: false, path: null, version: null, signedIn: false, account: null, authMethod: null, plan: null },
    }),
    antigravity: async () => ({
      settings: { enabled: false },
      status: { installed: true, path: '/usr/local/bin/agy', version: '1.0.0', signedIn: true, account: null, plan: null, quota: [], models: [] },
    }),
    find: (name) => {
      missingLookups.push(name)
      if (name === 'gh' || name === 'qmd' || name === 'agentic-search') return null
      return `/opt/homebrew/bin/${name}`
    },
    exec: async () => 'ok',
  })
  assert.ok(missingLookups.filter((name) => name === 'brew').length <= 1, 'brew lookup should be memoized to at most 1 call')
})

test('s07-27: WorkControl consumes fresh synchronous inspect check while catching post-confirm changes', async () => {
  let inspectCalls = 0
  let revision = 1
  const seat: WorkControlSeat = {
    home: '/tmp/home',
    epoch: 'e-1',
    root: '/tmp/home',
    director: {
      outlook: () => ({}),
      startExactNow: (_key, guard) => {
        guard()
        return { status: 'started', startedId: 'run-1' }
      },
    },
  }

  const control = new WorkControl({
    capture: () => seat,
    confirm: async () => true,
    inspect: () => {
      inspectCalls += 1
      return { ok: true, identity: `fp-${revision}`, kind: 'row', title: 'Fix bug', project: 'alpha' } as never
    },
    apply: (_root, _director, _request, guard) => {
      guard()
      return { status: 'queued' }
    },
  })

  // Non-confirm action: preview (1 inspect) + apply (1 inspect, not 3).
  const ac = new AbortController()
  const preview = await control.run({ v: 1, action: 'skip', row: 'item:alpha:1', preview: true }, seat.home, seat.epoch, ac.signal)
  assert.equal(preview.ok, true)
  if (!preview.ok) return
  inspectCalls = 0
  const applied = await control.run({ v: 1, action: 'skip', row: 'item:alpha:1', preview: false, generation: preview.generation }, seat.home, seat.epoch, ac.signal)
  assert.equal(applied.ok, true)
  assert.equal(inspectCalls, 1, 'non-confirm apply should inspect once, not three times')

  // Confirm action: if revision changes during confirm, second guard catches it and returns stale.
  let confirmed = false
  const confirmControl = new WorkControl({
    capture: () => seat,
    confirm: async () => {
      confirmed = true
      revision = 2
      return true
    },
    confirmSheet: async () => {
      confirmed = true
      revision = 2
      return true
    },
    inspect: () => {
      inspectCalls += 1
      return { ok: true, identity: `fp-${revision}`, project: { slug: 'alpha', name: 'Alpha', path: '/tmp/a', remote: null, state: 'chosen', issues: 'off' } } as never
    },
    apply: (_root, _director, _request, guard) => {
      guard()
      return { status: 'updated' }
    },
  })
  const p2 = await confirmControl.run({ v: 1, action: 'issues', project: 'alpha', value: 'all', preview: true }, seat.home, seat.epoch, ac.signal)
  assert.equal(p2.ok, true)
  if (!p2.ok) return
  inspectCalls = 0
  const stale = await confirmControl.run({ v: 1, action: 'issues', project: 'alpha', value: 'all', preview: false, generation: p2.generation }, seat.home, seat.epoch, ac.signal)
  assert.equal(confirmed, true)
  assert.equal(stale.ok, false)
  if (!stale.ok) assert.equal(stale.error.code, 'stale')
  assert.equal(inspectCalls, 2, 'confirm flow should inspect before confirm and again after confirm')
})

test('s07-17: reminderReportAvailable WeakMap index matches unique, missing, and duplicate IDs', () => {
  const reports = [
    { id: 'r-1', title: 'Report 1', body: 'Details 1', outcome: 'completed' },
    { id: 'r-2', title: 'Report 2', body: 'Details 2', outcome: 'completed' },
    { id: 'r-dup', title: 'Dup A', body: 'Body A', outcome: 'completed' },
    { id: 'r-dup', title: 'Dup B', body: 'Body B', outcome: 'completed' },
    { id: '', title: 'Empty', body: 'Body', outcome: 'completed' },
    null,
  ]
  assert.equal(reminderReportAvailable(reports, 'r-1'), true)
  assert.equal(reminderReportAvailable(reports, 'r-2'), true)
  assert.equal(reminderReportAvailable(reports, 'r-dup'), false)
  assert.equal(reminderReportAvailable(reports, 'r-missing'), false)
  // Second call hits the cached index and returns identical answers.
  assert.equal(reminderReportAvailable(reports, 'r-1'), true)
  assert.equal(reminderReportAvailable(reports, 'r-dup'), false)
})

test('s07-35: linkReviewedImports skips rewriting files when no import specifiers change', (t) => {
  const dir = tempDir(t)
  const file = join(dir, 'plain.ts')
  writeFileSync(file, 'export const answer = 42\n')
  const past = new Date('2025-01-01T00:00:00.000Z')
  utimesSync(file, past, past)
  const before = statSync(file).mtimeMs

  linkReviewedImports(dir)
  const after = statSync(file).mtimeMs
  assert.equal(after, before, 'unchanged file must not be rewritten')
  assert.equal(readFileSync(file, 'utf8'), 'export const answer = 42\n')
})

test('s18-22: watchParent fires once on pipe EOF without polling alive, and stop() suppresses it', async () => {
  const pipe = new PassThrough()
  let aliveCalls = 0
  let goneCalls = 0
  const stop = watchParent(process.pid, () => { goneCalls += 1 }, {
    stdin: pipe,
    every: 50,
    alive: () => {
      aliveCalls += 1
      return true
    },
  })

  pipe.end()
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(goneCalls, 1, 'pipe EOF must fire gone once immediately')
  assert.equal(aliveCalls, 0, 'dedicated pipe must not poll alive')
  stop()

  // Calling stop() before pipe ends suppresses firing.
  const pipe2 = new PassThrough()
  let gone2 = 0
  const stop2 = watchParent(process.pid, () => { gone2 += 1 }, { stdin: pipe2, every: 50 })
  stop2()
  pipe2.end()
  await new Promise((resolve) => setTimeout(resolve, 25))
  assert.equal(gone2, 0, 'stop() must suppress gone on subsequent pipe end')
  assert.ok(pipe2 instanceof EventEmitter)
})

test('s07-12, s07-38, s07-16: projectStatistics invalid dates, routine.detail count, and teams-slot-runtime single pass', async (t) => {
  // s07-12: projectStatistics with valid and invalid timestamps
  const day = {
    day: '2026-12-10',
    merged: 1,
    mergedByYou: 1,
    mergedByItself: 0,
    declined: 1,
    reviewsSafe: 1,
    reviewsRisky: 0,
    tokens: 1000,
    reviewMs: 100,
  }
  const metrics = {
    days: 1,
    from: '2026-12-10',
    to: '2026-12-10',
    at: '2026-12-10T12:00:00.000Z',
    gaps: [],
    all: { slug: 'all', name: 'All', days: [day], spans: { review: null, waiting: null, startToMerge: null } },
    projects: [{ slug: 'alpha', name: 'Alpha', days: [day], spans: { review: null, waiting: null, startToMerge: null } }],
    decided: [
      { slug: 'alpha', id: '1', title: 'Valid', outcome: 'merged', at: '2026-12-10T15:00:00.000Z', grade: 'P1', firstPass: true },
      { slug: 'alpha', id: '2', title: 'Bad date', outcome: 'declined', at: 'not-a-date', grade: 'P1', firstPass: false },
      { slug: 'beta', id: '3', title: 'Other project', outcome: 'merged', at: '2026-12-10T15:00:00.000Z', grade: 'P1', firstPass: true },
    ],
  } as unknown as WorkMetrics
  const projected = projectStatistics(metrics, { days: 1, project: 'alpha', chart: 'merged', from: '2026-12-10', to: '2026-12-10' })
  assert.ok(projected)
  assert.equal(projected.drilldown?.rows?.length, 1)
  assert.equal(projected.drilldown?.rows?.[0]?.title, 'Valid')

  // s07-38: routine.detail reports latest match and total count accurately
  const root = tempDir(t)
  atomicJson(join(root, 'config.json'), { version: 1 })
  const fakeRoutinesApp: RoutinesApp = {
    runner: {
      trigger: async () => ({ id: 'r1' }),
      answerRoutineAlert: async () => {},
      change: async () => {},
    },
    snapshot: {
      schedules: [{ id: 'sched-1', title: 'Morning', enabled: true, category: null }],
      reports: [
        { id: 'rep-2', scheduleId: 'sched-1', at: '2026-12-10T10:00:00.000Z', outcome: 'completed', body: 'Latest' },
        { id: 'rep-other', scheduleId: 'sched-2', at: '2026-12-10T09:00:00.000Z', outcome: 'completed', body: 'Other' },
        { id: 'rep-1', scheduleId: 'sched-1', at: '2026-12-09T10:00:00.000Z', outcome: 'completed', body: 'Older' },
      ],
    },
    refresh: async () => {},
  }
  const rHandlers = routineHandlers({ app: () => fakeRoutinesApp, home: () => root })
  const detail = await rHandlers['routine.detail']!({ id: 'sched-1' })
  assert.equal(detail.reportCount, 2)
  assert.equal(detail.latestReport?.id, 'rep-2')

  // s07-16: selectedTeamsSlotPackage handles nested dirs and stops on malformed package.json
  const work = tempDir(t)
  const nested = join(work, 'a', 'b')
  mkdirSync(nested, { recursive: true })
  writeFileSync(join(work, 'a', 'package.json'), '{not valid json')
  const found = await selectedTeamsSlotPackage(nested, async () => [join(nested, 'ext.ts')])
  assert.equal(found, undefined)
})
