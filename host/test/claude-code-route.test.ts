import assert from 'node:assert/strict'
import { afterEach, beforeEach, test } from 'node:test'
import { CLAUDE_CODE_DEFAULTS, changeClaudeCode, type ClaudeCodeSettings } from '#shared/protocol/claude-code.ts'
import type { ClaudeTiers } from '#shared/tiers/claude-code.ts'
import type { TierId } from '#shared/tiers/tiers.ts'
import { scheduleDirections } from '../src/claude-code/directions.ts'
import { routeHarness, type ClaudeLaunch, type HarnessRoute, type RunFacts } from '../src/claude-code/route.ts'

// These tests exercise launches with no inherited turn token by default. Bun's
// parallel workers may inherit one from the parent when tests run in a Hobkin turn.
let inheritedTurn: string | undefined
beforeEach(() => {
  inheritedTurn = process.env.HOBKIN_TURN
  delete process.env.HOBKIN_TURN
})
afterEach(() => {
  if (inheritedTurn === undefined) delete process.env.HOBKIN_TURN
  else process.env.HOBKIN_TURN = inheritedTurn
})

interface Call {
  harness: 'pi' | 'claude'
  request: Record<string, unknown>
  options: unknown
  launch?: ClaudeLaunch
}

/** A router over fake harnesses, with the runs Hobkin has admitted by harness id. */
function router(
  settings: ClaudeCodeSettings & { tiers?: ClaudeTiers },
  runs: Record<string, RunFacts> = {},
  claudePath: string | null = '/usr/local/bin/claude',
  workTier?: (run: RunFacts, root: string | undefined) => TierId | null,
) {
  const calls: Call[] = []
  const lookups: string[] = []
  const signals: (AbortSignal | undefined)[] = []
  const chosenBy: unknown[] = []
  const run = routeHarness({
    ...(workTier ? { workTier } : {}),
    pi: async (request, options) => {
      calls.push({ harness: 'pi', request, options })
      return { status: 'completed', via: 'pi' }
    },
    claude: async (request, options, launch) => {
      calls.push({ harness: 'claude', request, options, launch })
      return { status: 'completed', via: 'claude' }
    },
    settings: () => settings,
    findClaude: () => claudePath,
    runFor: async (harnessId, signal) => {
      lookups.push(harnessId)
      signals.push(signal)
      return runs[harnessId]
    },
    directions: (purpose, build) => {
      chosenBy.push(build)
      return `directions for ${purpose ?? 'a routine'}`
    },
  })
  return { run, calls, lookups, signals, chosenBy }
}

const work = { id: 'w1', harness: 'pi', purpose: 'work-do', cwd: '/tmp/project', prompt: 'Do the item.', sessionFile: '/tmp/w1.jsonl' }
const routine = { id: 'r1', harness: 'pi', cwd: '/tmp', prompt: 'Check the inbox.', sessionFile: '/tmp/r1.jsonl' }
const session = { id: 's1', harness: 'pi', cwd: '/tmp', prompt: 'Read brief.md and follow it.', sessionFile: '/tmp/s1.jsonl' }
const runs: Record<string, RunFacts> = {
  w1: { scheduleId: 'work.project.item', title: 'Fix the login redirect' },
  r1: { scheduleId: 'daily-inbox', title: 'Inbox check' },
  s1: { scheduleId: 'session.research', title: 'Research the move' },
}

test('with Claude Code off every run goes to Pi', async () => {
  const { run, calls, lookups } = router(CLAUDE_CODE_DEFAULTS, runs)
  const options = { onEvent: () => {} }
  for (const request of [work, routine, session, { ...routine, id: 'x', purpose: 'reflection' }]) {
    assert.deepEqual(await run(request, options), { status: 'completed', via: 'pi' })
  }
  assert.deepEqual(calls.map((call) => call.harness), ['pi', 'pi', 'pi', 'pi'])
  // Pi gets the very request and options Hobkin gave, so nothing about a Pi run changes.
  assert.equal(calls[0].request, work)
  assert.equal(calls[0].options, options)
  assert.deepEqual(lookups, [], 'with it off, no run is even looked up')
})

test("a run's kind decides its route", async () => {
  const workOnly = changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true, kinds: { sessions: false, routines: false } })
  const first = router(workOnly, runs)
  await first.run(work, {})
  await first.run(routine, {})
  await first.run(session, {})
  assert.deepEqual(first.calls.map((call) => call.harness), ['claude', 'pi', 'pi'])

  const everything = router(changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true }), runs)
  await everything.run(session, {})
  await everything.run(routine, {})
  // Runs that use no tools stay on Pi whatever the settings.
  for (const purpose of ['reflection', 'compatibility-check', 'humanizer', 'migration-repair', 'session-patterns']) {
    await everything.run({ ...routine, id: `p-${purpose}`, purpose }, {})
  }
  // A run Hobkin has no record of stays on Pi, since its kind is unknown.
  await everything.run({ ...routine, id: 'unknown' }, {})
  assert.deepEqual(
    everything.calls.map((call) => call.harness),
    ['claude', 'claude', 'pi', 'pi', 'pi', 'pi', 'pi', 'pi'],
  )

  // A routine's kind is in its record, and looking for the record gives up once the run is stopped.
  const stop = new AbortController()
  await everything.run({ ...routine, signal: stop.signal }, {})
  assert.equal(everything.signals.at(-1), stop.signal)
})

test('a run on Claude Code gets the binary, the settings, its title and its directions', async () => {
  const settings = changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true, model: 'opus', permissions: 'ask' })
  const { run, calls } = router(settings, runs)
  const options = { onEvent: () => {} }
  await run(work, options)
  const [call] = calls
  assert.equal(call.request, work)
  assert.equal(call.options, options)
  assert.deepEqual(call.launch, {
    claude: '/usr/local/bin/claude',
    settings,
    title: 'Fix the login redirect',
    directions: 'directions for work-do',
  })
})

test('the directions of a Work run on Claude Code are chosen by what it is about, and never by words that are not a list', async () => {
  const { run, chosenBy } = router(changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true }), runs)
  await run({ ...work, workAbout: ['order', 'item'] }, {})
  await run({ ...work, buildParts: ['pr-fix'], workAbout: ['pr-fix'] }, {})
  await run({ ...work, workAbout: 'order' }, {})
  await run(routine, {})
  assert.deepEqual(chosenBy, [{ workAbout: ['order', 'item'] }, { buildParts: ['pr-fix'], workAbout: ['pr-fix'] }, undefined, undefined])
})

test('only a sidebar session gets its writing directions beside the existing Claude format', async () => {
  const { run, calls } = router(changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true }), runs)
  for (const request of [session, routine, work]) await run({ ...request, humanFacingWriting: 'Write for a person.' }, {})
  assert.deepEqual(calls.map(call => call.launch?.directions), [
    'directions for a routine\n\nWrite for a person.', 'directions for a routine', 'directions for work-do',
  ])
})

test('a pinned request requires its own running session record and never falls back', async () => {
  const request = { ...session, harness: 'claude' }
  const record = { id: 'session:one', scheduleId: 'session.one', status: 'running', kind: 'background', harness: 'claude',
    session: { name: 'one', selection: { engine: 'claude', model: 'fable', effort: 'xhigh' } } }
  for (const bad of [{}, { ...record, status: 'completed' }, { ...record, harness: 'pi' }, { ...record, id: 'session:two' },
    { ...record, session: { ...record.session, selection: { ...record.session.selection, effort: 'typo' } } }]) {
    const host = router(CLAUDE_CODE_DEFAULTS, { s1: bad })
    await assert.rejects(host.run(request), /No admitted session/)
    assert.deepEqual(host.calls, [])
  }
  const missing = router(CLAUDE_CODE_DEFAULTS, { s1: record }, null)
  const failed = await missing.run(request) as { status: string; error: string; model?: unknown }
  assert.match(failed.error, /not installed/)
  assert.deepEqual([failed.status, failed.model, missing.calls.length], ['failed', undefined, 0])
})

test('Claude Code missing fails the run with a reason instead of moving it to Pi', async () => {
  const { run, calls } = router(changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true }), runs, null)
  const result = (await run(work, {})) as { status: string; error: string; harness: string }
  assert.equal(result.status, 'failed')
  assert.equal(result.harness, 'claude')
  assert.match(result.error, /Claude Code is not installed/)
  assert.deepEqual(calls, [], 'neither harness started')
})

test("a request to start a durable Hobkin's Pi process ahead of its turn goes to Pi as given, whatever the settings", async () => {
  // Hobkin admits no run for it, so looking one up would wait for a run that never comes.
  const ahead = { id: 'a1', harness: 'pi', purpose: 'durable', warm: true, cwd: '/tmp/project', sessionFile: '/tmp/a1.jsonl' }
  for (const settings of [CLAUDE_CODE_DEFAULTS, changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true })]) {
    const { run, calls, lookups } = router(settings, runs)
    assert.deepEqual(await run(ahead, undefined), { status: 'completed', via: 'pi' })
    assert.deepEqual(calls.map((call) => [call.harness, call.request]), [['pi', ahead]])
    assert.deepEqual(lookups, [])
  }
})

/** As Hobkin's levels say for an important project: a look on mid and a do on high. Discover has no tier. */
const importantProject = (roots: (string | undefined)[]) => (run: RunFacts, root: string | undefined): TierId | null => {
  roots.push(root)
  const lane = (run.work as { lane?: string } | undefined)?.lane
  return lane === 'do' ? 'high' : lane === 'look' ? 'mid' : null
}

test("a run at a tier on Claude Code goes there with the tier's model and level", async () => {
  // The tile's switch is off, so only the tier sends runs to Claude Code.
  const settings = { ...CLAUDE_CODE_DEFAULTS, model: 'sonnet' as const, tiers: { high: { model: 'opus', effort: 'xhigh' } } satisfies ClaudeTiers }
  const tiered: Record<string, RunFacts> = {
    s1: { scheduleId: 'session.research', title: 'Research the move', tier: 'high' },
    s2: { scheduleId: 'session.notes', title: 'Tidy the notes', tier: 'mid' },
    r1: { scheduleId: 'daily-inbox', title: 'Inbox check', tier: 'high' },
    r2: { scheduleId: 'weekly-report', title: 'Weekly report' },
    w1: { scheduleId: 'work.shop.do', title: 'Shop: Fix the login', work: { slug: 'shop', lane: 'do', item: 'i1' } },
    w2: { scheduleId: 'work.shop.look', title: 'Shop: bugs', work: { slug: 'shop', lane: 'look' } },
    w3: { scheduleId: 'work.discover', title: 'Finding projects', work: { lane: 'discover' } },
  }
  const roots: (string | undefined)[] = []
  const { run, calls } = router(settings, tiered, '/usr/local/bin/claude', importantProject(roots))
  // Hobkin gives every run its data root, where Work keeps its projects.
  const options = { metricsRoot: '/home/data' }
  await run({ ...session, id: 's1' }, options)
  await run({ ...session, id: 's2' }, options)
  await run({ ...routine, id: 'r1' }, options)
  await run({ ...routine, id: 'r2' }, options)
  await run({ ...work, id: 'w1', purpose: 'work-do' }, options)
  await run({ ...work, id: 'w2', purpose: 'work-look' }, options)
  await run({ ...work, id: 'w3', purpose: 'work-discover' }, options)
  // Runs that use no tools stay on Pi whatever their tier.
  await run({ ...session, id: 's1', purpose: 'reflection' }, options)

  assert.deepEqual(
    calls.map((call) => [call.request.id, call.harness]),
    [['s1', 'claude'], ['s2', 'pi'], ['r1', 'claude'], ['r2', 'pi'], ['w1', 'claude'], ['w2', 'pi'], ['w3', 'pi'], ['s1', 'pi']],
  )
  for (const call of calls.filter((each) => each.harness === 'claude')) {
    assert.deepEqual([call.launch?.settings.model, call.launch?.settings.effort, call.launch?.settings.permissions], ['opus', 'xhigh', 'auto'])
  }
  assert.ok(roots.length > 0 && roots.every((root) => root === '/home/data'))
})

test("the tile's switch still sends every tier, with the tile's model unless the tier names its own", async () => {
  const settings = {
    ...changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true, kinds: { sessions: false, routines: false }, model: 'sonnet' }),
    tiers: { high: { model: 'opus', effort: 'max' } } satisfies ClaudeTiers,
  }
  const tiered: Record<string, RunFacts> = {
    look: { scheduleId: 'work.shop.look', title: 'Shop: bugs', work: { slug: 'shop', lane: 'look' } },
    do: { scheduleId: 'work.shop.do', title: 'Shop: Fix the login', work: { slug: 'shop', lane: 'do', item: 'i1' } },
    high: { scheduleId: 'session.research', title: 'Research the move', tier: 'high' },
    mid: { scheduleId: 'session.notes', title: 'Tidy the notes', tier: 'mid' },
  }
  const { run, calls } = router(settings, tiered, '/usr/local/bin/claude', importantProject([]))
  await run({ ...work, id: 'look', purpose: 'work-look' }, {})
  await run({ ...work, id: 'do', purpose: 'work-do' }, {})
  await run({ ...session, id: 'high' }, {})
  await run({ ...session, id: 'mid' }, {})
  assert.deepEqual(
    calls.map((call) => [call.request.id, call.harness, call.launch?.settings.model, call.launch?.settings.effort]),
    [
      ['look', 'claude', 'sonnet', 'tier'],
      ['do', 'claude', 'opus', 'max'],
      ['high', 'claude', 'opus', 'max'],
      ['mid', 'pi', undefined, undefined],
    ],
  )

  // A host that keeps tiers, with none on Claude Code and the switch off, looks nothing up, as before.
  const none = router({ ...CLAUDE_CODE_DEFAULTS, tiers: {} }, tiered, '/usr/local/bin/claude', importantProject([]))
  await none.run({ ...work, id: 'do', purpose: 'work-do' }, {})
  assert.deepEqual([none.calls.map((call) => call.harness), none.lookups], [['pi'], []])
})

test("a work run whose request names its tier goes by that tier, whatever its project's level says", async () => {
  const settings = { ...CLAUDE_CODE_DEFAULTS, tiers: { high: { model: 'opus', effort: 'xhigh' } } satisfies ClaudeTiers }
  const record: Record<string, RunFacts> = { w1: { scheduleId: 'work.shop.do', title: 'Shop: Fix the login', work: { slug: 'shop', lane: 'do', item: 'i1' } } }
  // The project's level would give this run mid, which is not on Claude Code.
  const levelSays = (): TierId | null => 'mid'

  const named = router(settings, record, '/usr/local/bin/claude', levelSays)
  await named.run({ ...work, id: 'w1', tier: 'high' }, {})
  assert.deepEqual(named.calls.map((call) => [call.harness, call.launch?.settings.model]), [['claude', 'opus']])

  // A runtime from before sends no tier, and the run still goes by its project's level.
  const older = router(settings, record, '/usr/local/bin/claude', levelSays)
  await older.run({ ...work, id: 'w1' }, {})
  assert.deepEqual(older.calls.map((call) => call.harness), ['pi'])
})

/** A router over fake harnesses whose runtime hands each run sent to Claude Code an environment for `hobkin schedule`. */
function schedulingRouter(settings: ClaudeCodeSettings, scheduling: HarnessRoute['scheduling']) {
  const calls: Call[] = []
  const run = routeHarness({
    pi: async (request, options) => {
      calls.push({ harness: 'pi', request, options })
      return { status: 'completed', via: 'pi' }
    },
    claude: async (request, options, launch) => {
      calls.push({ harness: 'claude', request, options, launch })
      return { status: 'completed', via: 'claude' }
    },
    settings: () => settings,
    findClaude: () => '/usr/local/bin/claude',
    runFor: async (harnessId) => ({ ...runs, d1: { scheduleId: 'hobkin.a1b2c3d4', title: 'Tests' } })[harnessId],
    directions: (purpose) => `directions for ${purpose ?? 'a routine'}`,
    ...(scheduling ? { scheduling } : {}),
  })
  return { run, calls }
}

const SCHEDULING = { HOBKIN_SCHEDULE_TOKEN: 'c'.repeat(32), HOBKIN_HOME: '/home/data' }
const durableTurn = { id: 'd1', harness: 'claude', purpose: 'durable', cwd: '/tmp/project', prompt: 'Go.', directions: 'You are a durable Hobkin.', env: { HOBKIN_TURN: 'a'.repeat(32), HOBKIN_HOME: '/home/data' }, sessionFile: '/tmp/d1.jsonl' }

test('durable turns use the authorized harness and explicit Claude model and effort across settings changes', async () => {
  const piTurn = { ...durableTurn, harness: 'pi', tier: 'high' }
  const chosenClaude = { ...durableTurn, claude: { model: 'opus', effort: 'xhigh' } }
  const first = router({ ...CLAUDE_CODE_DEFAULTS, tiers: { high: { model: 'opus', effort: 'xhigh' } } })
  const reloaded = router(changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true, model: 'haiku', effort: 'low' }))
  for (const [host, resume] of [[first, undefined], [reloaded, 'saved-session']] as const) {
    await host.run(piTurn, {})
    await host.run({ ...chosenClaude, ...(resume ? { resume } : {}) }, {})
    const [pi, claude] = host.calls
    assert.equal(pi!.harness, 'pi')
    assert.equal(pi!.request, piTurn)
    assert.equal(claude!.harness, 'claude')
    assert.equal(claude!.request.resume, resume)
    assert.equal(claude!.launch?.settings.model, 'opus')
    assert.equal(claude!.launch?.settings.effort, 'xhigh')
  }

  const missing = router(CLAUDE_CODE_DEFAULTS, {}, null)
  const result = (await missing.run(chosenClaude, {})) as { status: string; harness: string; error: string }
  assert.equal(result.status, 'failed')
  assert.equal(result.harness, 'claude')
  assert.match(result.error, /Claude Code is not installed/)
  assert.deepEqual(missing.calls, [])
})

test("a durable Hobkin on Claude Code gets Pi's AGENTS.md after its own directions, when Hobkin gives it", async () => {
  for (const [shared, expected] of [
    ['- Prove claims.\n', 'You are a durable Hobkin.\n\n## Shared Pi Directions\n\n- Prove claims.'],
    ['', 'You are a durable Hobkin.'],
  ] as const) {
    const launches: ClaudeLaunch[] = []
    const run = routeHarness({
      pi: async () => ({ status: 'completed' }),
      claude: async (_request, _options, launch) => (launches.push(launch), { status: 'completed' }),
      settings: () => CLAUDE_CODE_DEFAULTS,
      findClaude: () => '/usr/local/bin/claude',
      runFor: async () => ({ scheduleId: 'hobkin.a1b2c3d4', title: 'Tests' }),
      directions: (purpose) => `directions for ${purpose ?? 'a routine'}`,
      sharedPi: () => shared,
    })
    await run(durableTurn, {})
    assert.equal(launches[0]!.directions, expected)
  }
})

test('only the agents the user talks to get Claude in Chrome: a durable Hobkin and a session, not a Work run or a routine', async () => {
  const { run, calls } = router(changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true }), runs)

  for (const request of [durableTurn, session, work, routine]) await run(request, {})

  const chromeByRun = calls.map((call) => [call.request.id, call.launch?.chrome])
  assert.deepEqual(chromeByRun, [['d1', true], ['s1', true], ['w1', undefined], ['r1', undefined]])
  assert.equal(calls[0]!.launch?.durable, true)
})

test('Claude Code launches carry runId and durable flag so MCP tools bind to the agent canvas', async () => {
  const withIds: Record<string, RunFacts> = {
    d1: { id: 'hobkin:874beeff:2', title: 'Browser helper' },
    s1: { id: 'session:preview', scheduleId: 'session.preview', title: 'Preview' },
  }
  const { run, calls } = router(changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true }), withIds)
  await run(durableTurn, {})
  await run(session, {})
  assert.equal(calls[0]!.launch?.runId, 'hobkin:874beeff:2')
  assert.equal(calls[0]!.launch?.durable, true)
  assert.equal(calls[1]!.launch?.runId, 'session:preview')
  assert.equal(calls[1]!.launch?.durable, undefined)
})

test('a session run on Claude Code gets its schedule token and home, and directions that say how to schedule', async () => {
  const asked: unknown[][] = []
  const scheduling = async (harnessId: string, options: { commands: boolean }) => (asked.push([harnessId, options]), SCHEDULING)
  const { run, calls } = schedulingRouter(changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true, permissions: 'all' }), scheduling)

  await run(session, {})

  const [call] = calls
  assert.deepEqual(asked, [['s1', { commands: true }]], 'permissions "all" may schedule a command')
  assert.equal(call!.launch?.env?.HOBKIN_SCHEDULE_TOKEN, SCHEDULING.HOBKIN_SCHEDULE_TOKEN)
  assert.equal(call!.launch?.env?.HOBKIN_HOME, '/home/data')
  assert.equal(call!.launch?.env?.PATH, process.env.PATH, 'with the rest of the host environment')
  assert.equal(call!.launch?.directions, `directions for a routine\n\n${scheduleDirections({ durable: false, commands: true })}`)
  assert.match(call!.launch!.directions, /hobkin background start/)
  assert.match(call!.launch!.directions, /hobkin schedule make/)
  assert.match(call!.launch!.directions, /end when its turn ends/)
  assert.doesNotMatch(call!.launch!.directions, /plain wakes only/)
})

test('a run whose permissions are not "all" asks for wakes only, and its directions say so', async () => {
  for (const permissions of ['auto', 'ask', 'edits'] as const) {
    const asked: unknown[][] = []
    const scheduling = async (harnessId: string, options: { commands: boolean }) => (asked.push([harnessId, options]), SCHEDULING)
    const { run, calls } = schedulingRouter(changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true, permissions }), scheduling)

    await run(session, {})

    assert.deepEqual(asked, [['s1', { commands: false }]], permissions)
    assert.doesNotMatch(calls[0]!.launch!.directions, /hobkin background start/)
    assert.match(calls[0]!.launch!.directions, /plain wakes only/, permissions)
  }
})

test("a durable turn on Claude Code gets its schedule token beside its own, and is told a wake starts its next turn", async () => {
  const asked: unknown[][] = []
  const scheduling = async (harnessId: string, options: { commands: boolean }) => (asked.push([harnessId, options]), SCHEDULING)
  const { run, calls } = schedulingRouter(CLAUDE_CODE_DEFAULTS, scheduling)

  await run(durableTurn, {})

  const { launch } = calls[0]!
  assert.deepEqual(asked, [['d1', { commands: true }]], 'a durable turn runs with every permission')
  assert.deepEqual([launch?.env?.HOBKIN_TURN, launch?.env?.HOBKIN_SCHEDULE_TOKEN, launch?.env?.HOBKIN_HOME], ['a'.repeat(32), SCHEDULING.HOBKIN_SCHEDULE_TOKEN, '/home/data'])
  assert.equal(launch?.directions, `You are a durable Hobkin.\n\n${scheduleDirections({ durable: true, commands: true })}`)
  assert.match(launch!.directions, /wake starts your next turn/)
})

test('a runtime without schedules, one that keeps none for the run, or one that fails leaves the run on Claude Code as it was', async () => {
  const settings = changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true })
  const before = schedulingRouter(settings, undefined)
  await before.run(session, {})
  await before.run(durableTurn, {})
  const [sessionAsBefore, durableAsBefore] = before.calls.map((call) => call.launch)
  assert.equal(sessionAsBefore && 'env' in sessionAsBefore, false, 'a session run gets no environment of its own, as before')

  const answers: HarnessRoute['scheduling'][] = [
    async () => null,
    async () => ({ HOBKIN_SCHEDULE_TOKEN: 7 }),
    async () => {
      throw Error('the runtime broke')
    },
  ]
  for (const scheduling of answers) {
    const { run, calls } = schedulingRouter(settings, scheduling)
    await run(session, {})
    await run(durableTurn, {})
    assert.deepEqual(calls.map((call) => call.launch), [sessionAsBefore, durableAsBefore])
  }

  // A run that stays on Pi never asks, nor does a Work run or a routine on Claude Code, which keep no schedules.
  const asked: unknown[] = []
  const onPi = schedulingRouter(CLAUDE_CODE_DEFAULTS, async (...args) => (asked.push(args), SCHEDULING))
  await onPi.run(session, {})
  const onClaude = schedulingRouter(settings, async (...args) => (asked.push(args), SCHEDULING))
  await onClaude.run(work, {})
  await onClaude.run(routine, {})
  assert.deepEqual(onClaude.calls.map((call) => [call.harness, call.launch?.env]), [['claude', undefined], ['claude', undefined]])
  assert.deepEqual(asked, [])
})

test("a run on Claude Code carries the name Hobkin's runtime gave it, and only a durable turn carries a turn's token", async () => {
  const { run, calls } = router(changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true }), runs)
  // Hobkin names every run it starts but a durable turn in HOBKIN_RUN (057-shared-memory), so `hobkin memory` and
  // `hobkin remember` typed in its shell are known as that run's, and only suggest.
  const named = [
    { ...session, env: { HOBKIN_RUN: 'Research the move' } },
    { ...work, env: { HOBKIN_RUN: 'Fix the login redirect' } },
    { ...routine, env: { HOBKIN_RUN: 'Inbox check', HOBKIN_TURN: 'b'.repeat(32) } },
  ]
  for (const request of named) await run(request, {})
  await run(durableTurn, {})

  const [sessionRun, workRun, routineRun, turn] = calls.map((call) => call.launch?.env)
  assert.deepEqual([sessionRun?.HOBKIN_RUN, workRun?.HOBKIN_RUN, routineRun?.HOBKIN_RUN], ['Research the move', 'Fix the login redirect', 'Inbox check'])
  assert.equal(sessionRun?.PATH, process.env.PATH, 'with the rest of the host environment')
  assert.deepEqual([sessionRun?.HOBKIN_TURN, workRun?.HOBKIN_TURN, routineRun?.HOBKIN_TURN], [undefined, undefined, undefined], 'a run that is not a turn never reads as a Hobkin')
  assert.equal(turn?.HOBKIN_TURN, 'a'.repeat(32), "a durable turn's token lets hobkin memory read its private memories")
  assert.equal(turn?.HOBKIN_RUN, undefined)
})

test('only the host grant can put a background command token in an agent shell', async t => {
  const old = process.env.HOBKIN_SCHEDULE_TOKEN
  process.env.HOBKIN_SCHEDULE_TOKEN = 'inherited'
  t.after(() => {
    if (old === undefined) delete process.env.HOBKIN_SCHEDULE_TOKEN
    else process.env.HOBKIN_SCHEDULE_TOKEN = old
  })
  const { run, calls } = router(changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true }), runs)
  await run(work, {})
  await run({ ...session, env: { HOBKIN_SCHEDULE_TOKEN: 'supplied' } }, {})
  await run({ ...durableTurn, env: { ...durableTurn.env, HOBKIN_SCHEDULE_TOKEN: 'supplied' } }, {})
  assert.deepEqual(calls.map(call => call.launch?.env?.HOBKIN_SCHEDULE_TOKEN), [undefined, undefined, undefined])
})

test("a turn's token the host itself inherited never reaches a run that is not a durable turn", async (t) => {
  const inherited = process.env.HOBKIN_TURN
  process.env.HOBKIN_TURN = 'c'.repeat(32)
  t.after(() => {
    if (inherited === undefined) delete process.env.HOBKIN_TURN
    else process.env.HOBKIN_TURN = inherited
  })
  const { run, calls } = router(changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true }), runs)
  await run(work, {})
  await run({ ...session, env: { HOBKIN_RUN: 'Research the move' } }, {})
  await run(durableTurn, {})

  const [workRun, sessionRun, turn] = calls.map((call) => call.launch?.env)
  assert.equal(workRun?.HOBKIN_TURN, undefined, 'a run given no environment of its own')
  assert.equal(sessionRun?.HOBKIN_TURN, undefined, 'a run given only its name')
  assert.equal(turn?.HOBKIN_TURN, 'a'.repeat(32), 'a durable turn carries its own token, not the inherited one')
})

test('a Pi effort-overridden session stays on Pi when no external route applies and refuses without fallback when routed to Claude or Antigravity', async () => {
  const piOverrideRun: RunFacts = {
    id: 'session:neon',
    scheduleId: 'session.neon',
    title: 'Neon high job',
    status: 'running',
    kind: 'background',
    harness: 'pi',
    tier: 'high',
    session: { name: 'neon', effort: 'high' },
  }
  const piOverrideRequest = { ...session, id: 's1', model: 'google-ai-ultra/gemini-4-neon', effort: 'high', tier: 'high', effortOverride: 'high' }

  // 1. High tier on Pi (no external override): runs on Pi with requested effort untouched.
  const piHost = router(CLAUDE_CODE_DEFAULTS, { s1: piOverrideRun })
  assert.deepEqual(await piHost.run(piOverrideRequest, {}), { status: 'completed', via: 'pi' })
  assert.deepEqual(piHost.calls.map(c => [c.harness, c.request.effort]), [['pi', 'high']])

  // 2. High tier routed to Claude Code: refuses without silent fallback to Claude or Pi.
  const claudeTierHost = router({ ...CLAUDE_CODE_DEFAULTS, tiers: { high: { model: 'opus', effort: 'xhigh' } } }, { s1: piOverrideRun })
  const tierRefused = await claudeTierHost.run(piOverrideRequest, {}) as Record<string, unknown>
  assert.equal(tierRefused.status, 'failed')
  assert.equal(tierRefused.requestedEffort, 'high')
  assert.equal(tierRefused.effectiveEffort, null)
  assert.match(String(tierRefused.error), /routed to Claude Code/)
  assert.deepEqual(claudeTierHost.calls, [])

  // 3. Sessions globally routed to Claude Code: refuses without silent fallback.
  const claudeSessionsHost = router(changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true }), { s1: piOverrideRun })
  const sessionsRefused = await claudeSessionsHost.run(piOverrideRequest, {}) as Record<string, unknown>
  assert.equal(sessionsRefused.status, 'failed')
  assert.equal(sessionsRefused.requestedEffort, 'high')
  assert.equal(sessionsRefused.effectiveEffort, null)
  assert.match(String(sessionsRefused.error), /routed to Claude Code/)
  assert.deepEqual(claudeSessionsHost.calls, [])

  // 4. Durable Pi turn with explicit tier effort override on a tier routed to Claude Code: refuses without bypass.
  const durablePiOverride = {
    id: 'd1', harness: 'pi', purpose: 'durable', cwd: '/tmp', prompt: 'Work.', sessionFile: '/tmp/d1.jsonl',
    model: 'google-ai-ultra/gemini-4-neon', effort: 'high', tier: 'high', effortOverride: 'high',
  }
  const durableRefused = await claudeTierHost.run(durablePiOverride, {}) as Record<string, unknown>
  assert.equal(durableRefused.status, 'failed')
  assert.equal(durableRefused.requestedEffort, 'high')
  assert.equal(durableRefused.effectiveEffort, null)
  assert.match(String(durableRefused.error), /high tier.*routed to Claude Code/)
  assert.deepEqual(claudeTierHost.calls, [])
})

test('a durable Claude conferenceTurn routes without Chrome, schedules, sharedPi directions, or turn token', async () => {
  let scheduled = false
  const launches: ClaudeLaunch[] = []
  const run = routeHarness({
    pi: async () => { throw Error('unexpected pi') },
    claude: async (_request, _options, launch) => { launches.push(launch); return { status: 'completed' } },
    settings: () => changeClaudeCode(CLAUDE_CODE_DEFAULTS, { enabled: true }),
    findClaude: () => '/usr/local/bin/claude',
    runFor: async () => ({ id: 'hobkin:6b0395a2:3', scheduleId: 'hobkin.6b0395a2', title: 'Maria · Environmental career' }),
    directions: () => 'unused',
    sharedPi: () => 'SHARED PI MEMORY DIRECTIONS',
    scheduling: async () => { scheduled = true; return SCHEDULING },
  })
  await run({
    id: 'c1', harness: 'claude', purpose: 'durable', conferenceTurn: true, cwd: '/tmp',
    prompt: 'Conference prompt', directions: 'Conference rules only',
    claude: { model: 'opus', effort: 'max' }, env: { HOBKIN_TURN: 'secret-turn-token' },
  }, {})
  assert.equal(scheduled, false)
  assert.equal(launches.length, 1)
  assert.equal(launches[0]!.chrome, false)
  assert.equal(launches[0]!.settings.model, 'opus')
  assert.equal(launches[0]!.settings.effort, 'max')
  assert.equal(launches[0]!.settings.permissions, 'ask')
  assert.equal(launches[0]!.directions, 'Conference rules only')
  assert.equal(launches[0]!.env?.HOBKIN_TURN, undefined)
})

test('a resumed durable Claude turn omits sharedPi and schedule directions for prompt caching while keeping turn and schedule tokens in env', async () => {
  let sharedPiReads = 0
  const launches: ClaudeLaunch[] = []
  const run = routeHarness({
    pi: async () => { throw Error('unexpected pi') },
    claude: async (_request, _options, launch) => { launches.push(launch); return { status: 'completed' } },
    settings: () => CLAUDE_CODE_DEFAULTS,
    findClaude: () => '/usr/local/bin/claude',
    runFor: async () => ({ id: 'hobkin:a1b2c3d4:2', scheduleId: 'hobkin.a1b2c3d4', title: 'Cache Test' }),
    directions: () => 'unused',
    sharedPi: () => { sharedPiReads++; return 'LIVE SHARED PI' },
    scheduling: async () => SCHEDULING,
  })
  await run({ ...durableTurn, resume: '5d1c8e0a-7b2f-4c3d-9e4a-6f5b8a7c9d01' }, {})
  assert.equal(sharedPiReads, 0, 'resumed durable turn should not re-read sharedPi')
  assert.equal(launches[0]!.directions, '')
  assert.equal(launches[0]!.env?.HOBKIN_TURN, 'a'.repeat(32))
  assert.equal(launches[0]!.env?.HOBKIN_SCHEDULE_TOKEN, SCHEDULING.HOBKIN_SCHEDULE_TOKEN)

  // Explicit resumePromptUnchanged: false re-attaches directions when requested.
  await run({ ...durableTurn, resume: '5d1c8e0a-7b2f-4c3d-9e4a-6f5b8a7c9d01', resumePromptUnchanged: false }, {})
  assert.equal(sharedPiReads, 1)
  assert.match(launches[1]!.directions, /LIVE SHARED PI/)
  assert.match(launches[1]!.directions, /hobkin schedule make/)
})
