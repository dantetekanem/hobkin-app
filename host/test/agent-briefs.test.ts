import assert from 'node:assert/strict'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { hobkinBriefKey, type HobkinConversation, type HobkinSummary, type HobkinTurn } from '#shared/protocol/hobkins.ts'
import { AgentBriefs, BRIEF_MAX_CHARS, buildBriefPrompt, cleanBrief } from '../src/agent-briefs.ts'
import { afterTest, temporaryDirectory } from './support.ts'

type AskCall = { system: string; prompt: string; signal: AbortSignal }

const settled = async (briefs: AgentBriefs) => {
  for (let tries = 0; briefs.pending() > 0 && tries < 500; tries++) await new Promise((done) => setTimeout(done, 2))
  assert.equal(briefs.pending(), 0)
}

const makeTurn = (n: number, overrides: Partial<HobkinTurn> = {}): HobkinTurn => ({
  n,
  run: `hobkin:a1b2c3d4:${n}`,
  asked: `Step ${n} request`,
  askedAt: '2026-12-22T17:00:00.000Z',
  status: 'completed',
  reply: `Finished step ${n} cleanly and updated the tests.`,
  error: null,
  endedAt: `2026-12-22T17:0${n}:00.000Z`,
  ...overrides,
})

const makeSummary = (overrides: Partial<HobkinSummary> = {}): HobkinSummary => ({
  id: 'a1b2c3d4',
  title: 'Fix auth redirect',
  cwd: '/Users/leo/Poetry/app',
  engine: { kind: 'tier', tier: 'mid' },
  state: 'waiting',
  turns: 2,
  run: null,
  last: { status: 'completed', said: 'Finished step 2 cleanly.', at: '2026-12-22T17:02:00.000Z' },
  waiting: { since: '2026-12-22T17:02:00.000Z', seen: false },
  createdAt: '2026-12-22T16:50:00.000Z',
  ...overrides,
})

const makeConversation = (summary: HobkinSummary, turns: HobkinTurn[]): HobkinConversation => ({ hobkin: summary, turns })

test('hobkinBriefKey tracks settled turn state and stays stable while a newer turn is in flight', () => {
  const empty = makeSummary({ turns: 0, last: null, waiting: { since: '2026-12-22T17:00:00.000Z', seen: true } })
  assert.equal(hobkinBriefKey(empty), null)

  const settledTwo = makeSummary({ turns: 2, run: null, last: { status: 'completed', said: 'Done', at: '2026-12-22T17:02:00.000Z' } })
  const workingThree = makeSummary({ state: 'working', turns: 3, run: 'hobkin:a1b2c3d4:3', waiting: null, last: settledTwo.last })
  assert.equal(hobkinBriefKey(settledTwo), 'a1b2c3d4:2:completed:2026-12-22T17:02:00.000Z')
  assert.equal(hobkinBriefKey(workingThree), hobkinBriefKey(settledTwo))

  const interruptedThree = makeSummary({ turns: 3, run: null, last: { status: 'interrupted', said: 'Stopped', at: '2026-12-22T17:05:00.000Z' } })
  assert.equal(hobkinBriefKey(interruptedThree), 'a1b2c3d4:3:interrupted:2026-12-22T17:05:00.000Z')
})

test('cleanBrief strips markdown, labels, and caps cleanly within 200 characters', () => {
  assert.equal(cleanBrief('Brief: Fixed the login redirect loop and added tests. Ready for your review.'), 'Fixed the login redirect loop and added tests. Ready for your review.')
  assert.equal(cleanBrief('```md\n- **Updated** `auth.ts`.\n- Waiting for deploy approval.\n```'), 'Updated auth.ts. Waiting for deploy approval.')
  assert.equal(cleanBrief('   \n  '), null)
  assert.equal(cleanBrief('"**"'), null)

  const twoSentences = 'Fixed the login redirect loop in auth.ts and verified the full suite passes locally. ' + 'Now waiting on your decision about whether to merge into main or add one more migration check before shipping to production tonight.'
  const cleaned = cleanBrief(twoSentences)!
  assert.ok(cleaned.length <= BRIEF_MAX_CHARS)
  assert.equal(cleaned, 'Fixed the login redirect loop in auth.ts and verified the full suite passes locally.')

  const longSingle = `Implemented ${'word '.repeat(60)}end`
  const cut = cleanBrief(longSingle)!
  assert.ok(cut.length <= BRIEF_MAX_CHARS)
  assert.ok(cut.endsWith('…'))
})

test('briefs are generated once per settled state, coalesced when concurrent, persisted across restarts, and refreshed on again', async (t) => {
  const file = join(temporaryDirectory(t), 'client', 'agent-briefs.json')
  let clock = Date.parse('2026-12-22T17:10:00.000Z')
  const calls: AskCall[] = []
  let current = makeConversation(makeSummary(), [makeTurn(1), makeTurn(2)])
  let releaseAsk: ((text: string) => void) | null = null

  const make = (askImpl?: (call: AskCall) => Promise<string | null>) =>
    new AgentBriefs({
      ask: askImpl ?? (async (call) => {
        calls.push(call)
        return new Promise<string>((resolve) => {
          releaseAsk = resolve
        })
      }),
      read: async () => current,
      file: () => file,
      now: () => clock,
    })

  const briefs = make()
  afterTest(t, () => briefs.close())

  // Concurrent requests for the same (id, key) coalesce into one fast-tier call.
  const first = briefs.brief('a1b2c3d4')
  const second = briefs.brief('a1b2c3d4')
  await new Promise((done) => setTimeout(done, 5))
  assert.equal(calls.length, 1)
  assert.match(calls[0]!.prompt, /Fix auth redirect/)
  releaseAsk!('Summary: Fixed redirect loop in step 2. Ready to commit on main.')

  const [a, b] = await Promise.all([first, second])
  assert.equal(a?.text, 'Fixed redirect loop in step 2. Ready to commit on main.')
  assert.equal(a?.cached, false)
  assert.deepEqual(b, a)

  // Subsequent reads hit memory cache with zero LLM calls.
  const hit = await briefs.brief('a1b2c3d4')
  assert.equal(hit?.cached, true)
  assert.equal(hit?.text, a?.text)
  assert.equal(calls.length, 1)

  // Persisted privately and survives restart.
  assert.equal(statSync(file).mode & 0o777, 0o600)
  const stored = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(stored.version, 1)
  assert.equal(stored.briefs.a1b2c3d4.text, a?.text)

  const restarted = make(async (call) => {
    calls.push(call)
    return 'Refreshed brief after explicit request.'
  })
  afterTest(t, () => restarted.close())
  const fromDisk = await restarted.brief('a1b2c3d4')
  assert.equal(fromDisk?.cached, true)
  assert.equal(fromDisk?.text, a?.text)
  assert.equal(calls.length, 1)

  // Explicit `again: true` forces regeneration.
  clock += 1000
  const refreshed = await restarted.brief('a1b2c3d4', { again: true })
  assert.equal(refreshed?.cached, false)
  assert.equal(refreshed?.text, 'Refreshed brief after explicit request.')
  assert.equal(calls.length, 2)
})

test('prewarm skips seen chats, delays while focused so active chats mark seen first, and pre-warms unseen chats immediately when unfocused', async (t) => {
  const file = join(temporaryDirectory(t), 'agent-briefs.json')
  let clock = Date.parse('2026-12-22T17:02:00.000Z')
  let calls = 0
  const summary = makeSummary({ waiting: { since: '2026-12-22T17:02:00.000Z', seen: false } })
  const conversation = makeConversation(summary, [makeTurn(1), makeTurn(2)])

  const briefs = new AgentBriefs({
    ask: async () => {
      calls += 1
      return 'Step 2 finished cleanly and awaits your review.'
    },
    read: async () => conversation,
    file: () => file,
    now: () => clock,
    prewarmDelayMs: 30,
  })
  afterTest(t, () => briefs.close())

  // While focused, an unseen turn waits prewarmDelayMs; if marked seen before then, zero calls happen.
  briefs.prewarm([summary], { focused: true })
  assert.equal(calls, 0)
  briefs.prewarm([{ ...summary, waiting: { since: '2026-12-22T17:02:00.000Z', seen: true } }], { focused: true })
  clock += 50
  await new Promise((done) => setTimeout(done, 50))
  assert.equal(calls, 0)

  // When unfocused (user stepped away), an unseen waiting turn pre-warms immediately and caches.
  briefs.prewarm([summary], { focused: false })
  await settled(briefs)
  assert.equal(calls, 1)
  assert.equal(briefs.get(summary.id, hobkinBriefKey(summary)!)?.text, 'Step 2 finished cleanly and awaits your review.')

  // Repeating prewarm for the same state costs zero calls.
  briefs.prewarm([summary], { focused: false })
  await settled(briefs)
  assert.equal(calls, 1)
})

test('buildBriefPrompt captures initial goal, recent turns, and interrupted status without running turns', () => {
  const summary = makeSummary({
    turns: 5,
    last: { status: 'interrupted', said: 'It was stopped before it finished.', at: '2026-12-22T17:05:00.000Z' },
  })
  const turns = [
    makeTurn(1, { asked: 'Migrate the database to Postgres' }),
    makeTurn(2),
    makeTurn(3),
    makeTurn(4, { status: 'interrupted', reply: null, error: 'It was stopped before it finished.' }),
    makeTurn(5, { status: 'running', reply: null, endedAt: null }),
  ]
  const prompt = buildBriefPrompt(makeConversation(summary, turns))!
  assert.match(prompt, /Initial request \(Turn 1\): Migrate the database to Postgres/)
  assert.match(prompt, /Latest turn outcome: interrupted/)
  assert.match(prompt, /Error: It was stopped before it finished\./)
  assert.doesNotMatch(prompt, /Turn 5 \(running\)/)
})

test('0-turn hobkins return null with zero model calls, and provider failures back off until restMs elapses unless again is set', async (t) => {
  const file = join(temporaryDirectory(t), 'agent-briefs.json')
  let clock = Date.parse('2026-12-22T17:10:00.000Z')
  let calls = 0
  let shouldFail = true
  const emptySummary = makeSummary({ turns: 0, last: null, waiting: { since: '2026-12-22T17:00:00.000Z', seen: true } })
  const readySummary = makeSummary()
  let current = makeConversation(emptySummary, [])

  const briefs = new AgentBriefs({
    ask: async () => {
      calls += 1
      if (shouldFail) throw new Error('provider offline')
      return 'Recovered brief after backoff.'
    },
    read: async () => current,
    file: () => file,
    now: () => clock,
    restMs: 60_000,
    log: () => {},
  })
  afterTest(t, () => briefs.close())

  // Zero settled turns -> returns null without asking the model.
  assert.equal(await briefs.brief('a1b2c3d4'), null)
  assert.equal(calls, 0)

  // Failure triggers backoff so repeated automatic calls do not hammer the model.
  current = makeConversation(readySummary, [makeTurn(1), makeTurn(2)])
  assert.equal(await briefs.brief('a1b2c3d4'), null)
  assert.equal(calls, 1)
  clock += 30_000
  assert.equal(await briefs.brief('a1b2c3d4'), null)
  assert.equal(calls, 1)

  // After backoff expires, next call succeeds and caches.
  shouldFail = false
  clock += 31_000
  const ok = await briefs.brief('a1b2c3d4')
  assert.equal(ok?.text, 'Recovered brief after backoff.')
  assert.equal(ok?.cached, false)
  assert.equal(calls, 2)
})
