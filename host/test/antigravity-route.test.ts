import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ANTIGRAVITY_DEFAULTS, changeAntigravity, type AntigravitySettings } from '#shared/protocol/antigravity.ts'
import { CLAUDE_CODE_DEFAULTS, type ClaudeCodeSettings } from '#shared/protocol/claude-code.ts'
import type { AntigravityTiers } from '#shared/tiers/antigravity.ts'
import type { ClaudeTiers } from '#shared/tiers/claude-code.ts'
import type { TierId } from '#shared/tiers/tiers.ts'
import { routeHarness, type AntigravityLaunch, type ClaudeLaunch, type RunFacts } from '../src/claude-code/route.ts'

interface Call {
  harness: 'pi' | 'claude' | 'antigravity'
  request: Record<string, unknown>
  claude?: ClaudeLaunch
  antigravity?: AntigravityLaunch
}

function makeRouter({
  claude = CLAUDE_CODE_DEFAULTS,
  antigravity = ANTIGRAVITY_DEFAULTS,
  runs = {},
  agyPath = '/usr/local/bin/agy',
  claudePath = '/usr/local/bin/claude',
  workTier,
  scheduling,
}: {
  claude?: ClaudeCodeSettings & { tiers?: ClaudeTiers }
  antigravity?: AntigravitySettings & { tiers?: AntigravityTiers }
  runs?: Record<string, RunFacts>
  agyPath?: string | null
  claudePath?: string | null
  scheduling?: (id: string, options: { commands: boolean }) => Promise<unknown>
  workTier?: (run: RunFacts, root: string | undefined) => TierId | null
}) {
  const calls: Call[] = []
  const run = routeHarness({
    scheduling,
    ...(workTier ? { workTier } : {}),
    pi: async (request) => {
      calls.push({ harness: 'pi', request })
      return { status: 'completed', via: 'pi' }
    },
    claude: async (request, _options, launch) => {
      calls.push({ harness: 'claude', request, claude: launch })
      return { status: 'completed', via: 'claude' }
    },
    settings: () => claude,
    findClaude: () => claudePath,
    runFor: async (harnessId) => runs[harnessId],
    directions: (purpose) => `claude:${purpose ?? 'routine'}`,
    antigravity: {
      run: async (request, _options, launch) => {
        calls.push({ harness: 'antigravity', request, antigravity: launch })
        return { status: 'completed', via: 'antigravity' }
      },
      settings: () => antigravity,
      findAgy: () => agyPath,
      directions: (purpose) => `agy:${purpose ?? 'routine'}`,
      sharedPi: () => 'User Pi rule.',
      skills: () => '## Hobkin & Pi Skills\n\n- copywriting (/tmp/copywriting/SKILL.md): Clear copy',
    },
  })
  return { run, calls }
}

const work = { id: 'w1', harness: 'pi', purpose: 'work-do', cwd: '/tmp/project', prompt: 'Do item.', sessionFile: '/tmp/w1.jsonl' }
const session = { id: 's1', harness: 'pi', cwd: '/tmp', prompt: 'Investigate.', sessionFile: '/tmp/s1.jsonl' }
const routine = { id: 'r1', harness: 'pi', cwd: '/tmp', prompt: 'Check inbox.', sessionFile: '/tmp/r1.jsonl' }
const runs: Record<string, RunFacts> = {
  w1: { id: 'run.w1', scheduleId: 'work.project.item', title: 'Fix login' },
  s1: { id: 'run.s1', scheduleId: 'session.research', title: 'Research' },
  r1: { id: 'run.r1', scheduleId: 'daily-inbox', title: 'Inbox check' },
  h1: { id: 'hobkin.h1.1', scheduleId: 'hobkin.h1', title: 'My Antigravity Hobkin' },
  p1: { id: 'hobkin.p1.1', scheduleId: 'hobkin.p1', title: 'My Pi Hobkin' },
}

test('Antigravity gets background command control only with command permission outside the sandbox', async () => {
  for (const sandbox of [false, true]) {
    const grants: boolean[] = []
    const { run, calls } = makeRouter({
      runs, antigravity: { ...ANTIGRAVITY_DEFAULTS, enabled: true, permissions: 'all', sandbox },
      scheduling: async (_id, options) => {
        grants.push(options.commands)
        return { HOBKIN_SCHEDULE_TOKEN: 'a'.repeat(32), HOBKIN_HOME: '/home/data' }
      },
    })
    await run({ ...session, id: 'h1', purpose: 'durable', harness: 'antigravity' }, {})
    await run(session, {})
    assert.deepEqual(grants, [!sandbox, !sandbox])
    for (const { antigravity } of calls) {
      assert.equal(antigravity?.env?.HOBKIN_SCHEDULE_TOKEN, 'a'.repeat(32))
      assert.equal(antigravity?.directions.includes('hobkin background start'), !sandbox)
    }
  }
})

test('with Antigravity off and no tier assigned, runs stay on Pi', async () => {
  const { run, calls } = makeRouter({ runs })
  await run(work, {})
  await run(session, {})
  await run(routine, {})
  assert.deepEqual(calls.map((c) => c.harness), ['pi', 'pi', 'pi'])
})

test('kind routing sends enabled kinds to Antigravity and keeps upkeep runs on Pi', async () => {
  const workOnly = changeAntigravity(ANTIGRAVITY_DEFAULTS, { enabled: true, kinds: { work: true, sessions: false, routines: false }, sandbox: true })
  const { run, calls } = makeRouter({ antigravity: workOnly, runs })
  await run(work, {})
  await run(session, {})
  await run(routine, {})
  await run({ ...routine, id: 'u1', purpose: 'reflection' }, {})

  assert.deepEqual(calls.map((c) => c.harness), ['antigravity', 'pi', 'pi', 'pi'])
  assert.equal(calls[0]!.antigravity?.agy, '/usr/local/bin/agy')
  assert.equal(calls[0]!.antigravity?.runId, 'run.w1')
  assert.equal(calls[0]!.antigravity?.settings.sandbox, true)
  assert.equal(calls[0]!.antigravity?.directions, 'agy:work-do')
})

test('Goal Work workPrompt passes through to directions for both Claude Code and Antigravity', async () => {
  const agyOn = changeAntigravity(ANTIGRAVITY_DEFAULTS, { enabled: true })
  const a = makeRouter({ antigravity: agyOn, runs })
  await a.run({ ...work, workPrompt: 'work-goal-plan' }, {})
  assert.equal(a.calls[0]!.antigravity?.directions, 'agy:work-goal-plan')

  const claudeOn = { ...CLAUDE_CODE_DEFAULTS, enabled: true }
  const c = makeRouter({ claude: claudeOn, runs })
  await c.run({ ...work, workPrompt: 'work-goal-plan' }, {})
  assert.equal(c.calls[0]!.claude?.directions, 'claude:work-goal-plan')
})

test('tier routing sends matching tier to Antigravity while durable Pi turns stay on Pi', async () => {
  const agyWithTier = {
    ...ANTIGRAVITY_DEFAULTS,
    tiers: { high: { model: 'gemini-4-neon', effort: 'high' as const } },
  }
  const { run, calls } = makeRouter({ antigravity: agyWithTier, runs })
  await run({ ...session, tier: 'high' }, {})
  await run({ ...session, id: 's2', tier: 'fast' }, {})
  // Durable Pi turn with tier: 'high' keeps explicit Pi authorization.
  await run({ id: 'p1', harness: 'pi', purpose: 'durable', tier: 'high', cwd: '/tmp', prompt: 'Hi', sessionFile: '/tmp/p1.jsonl' }, {})

  assert.deepEqual(calls.map((c) => c.harness), ['antigravity', 'pi', 'pi'])
  assert.equal(calls[0]!.antigravity?.settings.model, 'gemini-4-neon')
  assert.equal(calls[0]!.antigravity?.settings.effort, 'high')
})

test('durable Antigravity Hobkin always bypasses permissions and fails clearly when agy is missing', async () => {
  const durableReq = {
    id: 'h1',
    harness: 'antigravity',
    purpose: 'durable',
    cwd: '/tmp/repo',
    prompt: 'Review this.',
    directions: 'Durable Hobkin directions.',
    sessionFile: '/tmp/h1.jsonl',
    antigravity: { model: 'gemini-4-neon', effort: 'max' },
  }
  const ok = makeRouter({ runs })
  await ok.run(durableReq, {})
  assert.equal(ok.calls.length, 1)
  assert.equal(ok.calls[0]!.harness, 'antigravity')
  assert.equal(ok.calls[0]!.antigravity?.durable, true)
  assert.equal(ok.calls[0]!.antigravity?.settings.permissions, 'all')
  assert.equal(ok.calls[0]!.antigravity?.settings.model, 'gemini-4-neon')
  assert.equal(ok.calls[0]!.antigravity?.settings.effort, 'max')
  assert.equal(ok.calls[0]!.antigravity?.runId, 'hobkin.h1.1')
  assert.match(ok.calls[0]!.antigravity?.directions ?? '', /# Running on Antigravity CLI/)
  assert.match(ok.calls[0]!.antigravity?.directions ?? '', /Durable Hobkin directions\./)
  assert.match(ok.calls[0]!.antigravity?.directions ?? '', /User Pi rule\./)
  assert.match(ok.calls[0]!.antigravity?.directions ?? '', /## Hobkin & Pi Skills/)

  // Missing agy fails with a readable message and NEVER falls back to Pi.
  const missing = makeRouter({ runs, agyPath: null })
  const res = (await missing.run(durableReq, {})) as { status: string; error?: string }
  assert.equal(res.status, 'failed')
  assert.match(res.error ?? '', /Antigravity CLI/)
  assert.equal(missing.calls.length, 0)
})

test('a durable Antigravity conferenceTurn routes isolated without bypass permissions, schedules, sharedPi/skills, or HOBKIN_TURN', async () => {
  let scheduled = false
  const { run, calls } = makeRouter({
    runs,
    antigravity: { ...ANTIGRAVITY_DEFAULTS, enabled: true, permissions: 'all', sandbox: false },
    scheduling: async () => {
      scheduled = true
      return { HOBKIN_SCHEDULE_TOKEN: 'a'.repeat(32), HOBKIN_HOME: '/home/data' }
    },
  })
  await run(
    {
      id: 'h1',
      harness: 'antigravity',
      purpose: 'durable',
      conferenceTurn: true,
      cwd: '/tmp/repo',
      prompt: 'Conference prompt',
      directions: 'Conference rules only',
      sessionFile: '/tmp/h1.jsonl',
      antigravity: { model: 'gemini-4-neon', effort: 'max' },
      env: { HOBKIN_TURN: 'secret-turn-token', HOBKIN_SCHEDULE_TOKEN: 'injected' },
    },
    {},
  )
  assert.equal(scheduled, false)
  assert.equal(calls.length, 1)
  const launch = calls[0]!.antigravity!
  assert.equal(launch.settings.permissions, 'ask')
  assert.equal(launch.settings.sandbox, true)
  assert.equal(launch.settings.model, 'gemini-4-neon')
  assert.equal(launch.settings.effort, 'max')
  assert.equal(launch.directions, 'Conference rules only')
  assert.equal(launch.env?.HOBKIN_TURN, undefined)
  assert.equal(launch.env?.HOBKIN_SCHEDULE_TOKEN, undefined)
})
