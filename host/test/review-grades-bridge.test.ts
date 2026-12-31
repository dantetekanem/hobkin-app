import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COMMANDS } from '#shared/commands/registry.ts'
import type { ReviewNeeds } from '#shared/review/needs.ts'
import { GradesBridge, gradesOf } from '../src/review/grades.ts'

const HEAD = 'a'.repeat(40)
const OTHER = 'b'.repeat(40)
const target = { kind: 'change', slug: 'shop', item: 'c1' } as const
const score = (value: number) => ({ score: value, evidence: `Because of ${value}.` })

/** A finished review's five ratings as the engine's graph holds them, with the rate and floors Hobkin's formula adds. */
const rated = (over: Partial<ReviewNeeds> = {}): ReviewNeeds => ({
  kind: 'bug-fix',
  scores: { coverage: score(8), proof: score(7), safety: score(9), visibility: { ...score(3), byRule: true } as never, rollback: score(8) },
  rate: 7.0,
  floors: [{ name: 'visibility', score: 3, needs: 7 }],
  head: HEAD,
  base: 'c'.repeat(40),
  by: 'change-review',
  monitoring: 'unknown',
  at: '2026-11-24T10:00:00.000Z',
  ...over,
})

/** A runtime that keeps what it is given, and refuses what it is told to, as Hobkin's own does with an incomplete record. */
function fakeRuntime(refuse?: string) {
  const calls: unknown[][] = []
  return { calls, recordGrades: (...args: unknown[]) => (calls.push(args), refuse ? Promise.reject(new Error(refuse)) : { ok: true }) }
}

const bridge = (runtime: ReturnType<typeof fakeRuntime> | null, log: string[] = []) =>
  new GradesBridge({ root: () => '/home/none', runtime: async () => (runtime ? { recordGrades: runtime.recordGrades as never } : {}), log: (line) => log.push(line) })

test('a finished review at the commit the change is at is recorded once, as the five scores and a kind only', async () => {
  const runtime = fakeRuntime()
  const grades = bridge(runtime)
  assert.deepEqual(await grades.send(target, rated(), HEAD), { state: 'recorded' })
  assert.equal(runtime.calls.length, 1)
  const [root, slug, item, sent] = runtime.calls[0]!
  assert.deepEqual([root, slug, item], ['/home/none', 'shop', 'c1'])
  // No rate, no floors, no marks of the engine: Hobkin works the rate out from the five.
  assert.deepEqual(Object.keys(sent as object).sort(), ['base', 'head', 'kind', 'scores'])
  assert.deepEqual((sent as { scores: Record<string, unknown> }).scores.visibility, { ...score(3), byRule: true }, 'but for the mark that a rule set it')
  assert.equal((sent as { head: string }).head, HEAD)

  // Looked at again at every refresh, it is told once.
  assert.deepEqual(await grades.send(target, rated(), HEAD), { state: 'recorded' })
  assert.equal(runtime.calls.length, 1)
})

test('proof coverage goes with complete native grades at the current head only', async () => {
  const proofCoverage = { spec: '_specs/001-state/spec.md', models: ['proofs/State.tla'], tests: ['test/state.test.ts'] }
  const needs = rated({ kind: 'state-machine', proofCoverage })
  assert.deepEqual(gradesOf(needs, HEAD)?.proofCoverage, proofCoverage)
  assert.equal(gradesOf(needs, OTHER), null)
  assert.equal(gradesOf({ ...needs, by: 'hobkin' }, HEAD), null)
  assert.equal(gradesOf({ ...needs, scores: {} }, HEAD), null)
  assert.equal(gradesOf({ ...needs, missing: 'A required rejection case.' }, HEAD)?.proofCoverage, undefined)
  assert.equal(gradesOf({ ...needs, kind: 'feature' }, HEAD)?.proofCoverage, undefined)
  const runtime = fakeRuntime()
  const grades = bridge(runtime)
  await grades.send(target, needs, HEAD)
  assert.deepEqual((runtime.calls[0]?.[3] as ReviewNeeds).proofCoverage, proofCoverage)
})

test('proof grades refused by an older survey are recorded when the survey catches up', async () => {
  let calls = 0
  const grades = new GradesBridge({ root: () => '/home/none', runtime: async () => ({ recordGrades() {
    if (++calls === 1) throw Object.assign(new Error('Older survey'), { code: 'STALE_SURVEY_HEAD' })
  } }) })
  const needs = rated({ kind: 'state-machine', proofCoverage: { spec: '_specs/001-state/spec.md', models: ['_specs/tla/state/State.tla'], tests: ['test/state.test.ts'] } })
  for (const expected of ['refused', 'recorded', 'recorded']) assert.equal((await grades.send(target, needs, HEAD)).state, expected)
  assert.equal(calls, 2)
})

test('a fresh review with different evidence at the same head replaces its previous grades once', async () => {
  const runtime = fakeRuntime()
  const grades = bridge(runtime)
  const original = rated()
  const rebuilt = rated({ scores: { ...original.scores, proof: score(9) } })
  for (const needs of [original, rebuilt, rebuilt]) await grades.send(target, needs, HEAD)
  assert.deepEqual(runtime.calls.map(call => (call[3] as ReviewNeeds).scores.proof), [score(7), score(9)])
})

test('what would raise a score goes with it, at most five and only what Work reads of each, and new items are new evidence', async () => {
  const item = (change: string) => ({ at: 'src/total.ts:12', do: change, why: 'No test runs it.', gain: 1, effort: 'small' as const })
  const withItems = (...items: object[]) => rated({ scores: { ...rated().scores, coverage: { ...score(5), items: items as never } } })
  const many = Array.from({ length: 7 }, (_, index) => ({ ...item(`Add test ${index}.`), by: 'reviewer', lifts: { most: 3, why: 'x' } }))
  const firstFive = [0, 1, 2, 3, 4].map((index) => item(`Add test ${index}.`))
  assert.deepEqual(gradesOf(withItems(...many), HEAD)!.scores.coverage, { ...score(5), items: firstFive })
  assert.deepEqual(gradesOf(withItems(), HEAD)!.scores.coverage, score(5), 'a review with none is as before')
  assert.deepEqual(gradesOf(rated({ scores: { ...rated().scores, safety: { ...score(9), byRule: 'yes' as never } } }), HEAD)!.scores.safety, score(9))

  const runtime = fakeRuntime()
  const grades = bridge(runtime)
  for (const needs of [withItems(item('Add one.')), withItems(item('Add one.')), withItems(item('Add another.'))]) await grades.send(target, needs, HEAD)
  assert.equal(runtime.calls.length, 2)
})

test('only ratings the host itself built, complete, for the commit the change is at, and for a change, go to the runtime', async () => {
  const runtime = fakeRuntime()
  const grades = bridge(runtime)
  const noKind = rated()
  delete noKind.kind
  const four = rated()
  delete four.scores.rollback

  const refused: [string, ReviewNeeds | null, string | null, typeof target | { kind: 'pull'; owner: string; repo: string; number: number }][] = [
    ['base unknown', rated({ base: undefined }), HEAD, target],
    ['empty range', rated({ base: HEAD }), HEAD, target],
    ['no kind', noKind, HEAD, target],
    ['four scores', four, HEAD, target],
    ['Hobkin\'s own scored run', rated({ by: 'hobkin' }), HEAD, target],
    ['made at another commit', rated({ head: OTHER }), HEAD, target],
    ['the change is at no known commit', rated(), null, target],
    ['no ratings', null, HEAD, target],
    ['a pull request that is not a change', rated(), HEAD, { kind: 'pull', owner: 'acme', repo: 'api', number: 4 }],
  ]
  for (const [why, needs, head, aim] of refused) {
    const outcome = await grades.send(aim as never, needs, head)
    assert.equal(outcome.state, 'skipped', why)
  }
  assert.deepEqual(runtime.calls, [], 'nothing reached the runtime')

  // A change that moved is rated again at its new commit, and that goes.
  assert.deepEqual(await grades.send(target, rated({ head: OTHER }), OTHER), { state: 'recorded' })
  assert.equal(runtime.calls.length, 1)
})

test("the runtime's refusal is kept in its words and not asked again for that commit, and a Hobkin without the door says so and goes on", async () => {
  const log: string[] = []
  const runtime = fakeRuntime('The item is not finished work.')
  const grades = bridge(runtime, log)
  assert.deepEqual(await grades.send(target, rated(), HEAD), { state: 'refused', why: 'The item is not finished work.' })
  assert.deepEqual(await grades.send(target, rated(), HEAD), { state: 'refused', why: 'The item is not finished work.' })
  assert.equal(runtime.calls.length, 1)
  assert.match(log.join('\n'), /The item is not finished work\./)

  const older = bridge(null)
  assert.deepEqual(await older.send(target, rated(), HEAD), { state: 'unavailable' })
  // Once Hobkin has it, the same review goes, with nothing built again.
  const later = fakeRuntime()
  let have: ReturnType<typeof fakeRuntime> | null = null
  const grown = new GradesBridge({ root: () => '/h', runtime: async () => (have ? { recordGrades: have.recordGrades as never } : {}) })
  assert.equal((await grown.send(target, rated(), HEAD)).state, 'unavailable')
  have = later
  assert.equal((await grown.send(target, rated(), HEAD)).state, 'recorded')
  assert.equal(later.calls.length, 1)
})

test('gradesOf and GradesBridge preserve facts, missing, and candidate-bound decision while failing closed on mismatch', async () => {
  const decision = {
    policyVersion: 1 as const,
    candidate: { base: 'c'.repeat(40), head: HEAD },
    risk: 'safe' as const,
    proof: 'demonstrated' as const,
    eligibility: 'eligible' as const,
    requirements: [{ id: 'proof:n1', summary: 'Demonstrate total', mandatory: true, state: 'proven' as const, evidenceIds: ['n1:proof'] }],
    evidenceIds: ['n1:proof'],
    blockingReasons: [],
    nextAction: null,
  }
  const withDetails = rated({
    missing: 'A test for empty input.',
    scores: {
      coverage: { ...score(8), facts: ['n1:proof', 'test/total.test.js'] },
      proof: { ...score(7), facts: ['n1:proof'] },
      safety: { ...score(9), facts: ['n1:risk'] },
      visibility: { ...score(3), facts: [] },
      rollback: { ...score(8), facts: ['n1:undo'] },
    },
    decision: { ...decision, proof: 'missing', eligibility: 'held', blockingReasons: ['Missing proof: A test for empty input.'], nextAction: 'Add test.' },
    kind: 'state-machine',
    proofCoverage: { spec: '_specs/001-state/spec.md', models: ['_specs/tla/s/S.tla'], tests: ['test/s.test.ts'] },
  })
  const built = gradesOf(withDetails, HEAD)!
  assert.equal(built.missing, 'A test for empty input.')
  assert.deepEqual(built.scores.coverage.facts, ['n1:proof', 'test/total.test.js'])
  assert.equal(built.scores.visibility.facts, undefined, 'empty facts array is omitted')
  assert.deepEqual(built.decision, withDetails.decision)
  assert.equal(built.proofCoverage, undefined, 'proofCoverage stays gated when missing or held')

  // Held decision gates proofCoverage even without a missing line.
  const heldOnly = rated({
    kind: 'state-machine',
    proofCoverage: { spec: '_specs/001-state/spec.md', models: ['_specs/tla/s/S.tla'], tests: ['test/s.test.ts'] },
    decision: { ...decision, proof: 'missing', eligibility: 'held', blockingReasons: ['Unproven definition'], nextAction: 'Add test.' },
  })
  assert.equal(gradesOf(heldOnly, HEAD)?.proofCoverage, undefined)
  assert.ok(gradesOf({ ...heldOnly, decision }, HEAD)?.proofCoverage)

  // Candidate head/base mismatch in decision fails closed.
  assert.equal(gradesOf(rated({ decision: { ...decision, candidate: { base: 'c'.repeat(40), head: OTHER } } }), HEAD), null)
  assert.equal(gradesOf(rated({ decision: { ...decision, candidate: { base: OTHER, head: HEAD } } }), HEAD), null)

  const runtime = fakeRuntime()
  const grades = bridge(runtime)
  assert.deepEqual(await grades.send(target, withDetails, HEAD), { state: 'recorded' })
  assert.deepEqual((runtime.calls[0]?.[3] as { missing?: string; decision?: unknown }).missing, 'A test for empty input.')
  assert.deepEqual((runtime.calls[0]?.[3] as { decision?: unknown }).decision, withDetails.decision)
})

test("an agent's run cannot write grades: no command, tool or channel of the app carries them to the runtime", () => {
  const names = Object.keys(COMMANDS)
  assert.deepEqual(names.filter((name) => /grade/i.test(name) || /grade/i.test(COMMANDS[name as keyof typeof COMMANDS].description)), [])
  assert.equal(gradesOf(rated({ by: 'hobkin' }), HEAD), null)
})

test('a pull request target matching a Work change forwards verified grades through recordGrades, deduplicates, and triggers onRecorded once', async () => {
  const runtime = fakeRuntime()
  const pullTarget = { kind: 'pull' as const, owner: 'acme', repo: 'shop', number: 140 }
  const unrelatedPull = { kind: 'pull' as const, owner: 'acme', repo: 'shop', number: 999 }
  const recorded: string[] = []
  const grades = new GradesBridge({
    root: () => '/home/none',
    runtime: async () => ({ recordGrades: runtime.recordGrades as never }),
    resolveTarget: (t) => (t.kind === 'pull' && t.number === 140 ? target : null),
    onRecorded: (t, head) => recorded.push(`${t.slug}:${t.item}@${head.slice(0, 7)}`),
  })

  assert.equal((await grades.send(unrelatedPull, rated(), HEAD)).state, 'skipped', 'unrelated pull stays skipped')
  assert.deepEqual(await grades.send(pullTarget, rated(), HEAD), { state: 'recorded' })
  assert.equal(runtime.calls.length, 1)
  assert.deepEqual(runtime.calls[0]!.slice(0, 3), ['/home/none', 'shop', 'c1'])
  assert.deepEqual(recorded, [`shop:c1@${HEAD.slice(0, 7)}`])

  // Sending the same grades again via either the change target or the pull target deduplicates without re-recording or re-firing onRecorded.
  assert.deepEqual(await grades.send(target, rated(), HEAD), { state: 'recorded' })
  assert.deepEqual(await grades.send(pullTarget, rated(), HEAD), { state: 'recorded' })
  assert.equal(runtime.calls.length, 1)
  assert.equal(recorded.length, 1)
  assert.deepEqual(grades.outcomeOf(pullTarget, HEAD), { state: 'recorded' })
})

test('any grade refused with STALE_SURVEY_HEAD retries once the survey catches up', async () => {
  let calls = 0
  const grades = new GradesBridge({
    root: () => '/home/none',
    runtime: async () => ({
      recordGrades() {
        if (++calls === 1) throw Object.assign(new Error('Older survey'), { code: 'STALE_SURVEY_HEAD' })
      },
    }),
  })
  assert.equal((await grades.send(target, rated(), HEAD)).state, 'refused')
  assert.equal((await grades.send(target, rated(), HEAD)).state, 'recorded')
  assert.equal((await grades.send(target, rated(), HEAD)).state, 'recorded')
  assert.equal(calls, 2)
})

test('withdrawal during an in-flight recordGrades call prevents stale caching or onRecorded firing', async () => {
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const recorded: string[] = []
  const pullTarget = { kind: 'pull' as const, owner: 'acme', repo: 'shop', number: 140 }
  const grades = new GradesBridge({
    root: () => '/tmp/nonexistent-hobkin-root-for-withdraw',
    resolveTarget: (t) => (t.kind === 'pull' && t.number === 140 ? target : null),
    onRecorded: (t, head) => recorded.push(`${t.slug}:${t.item}@${head.slice(0, 7)}`),
    runtime: async () => ({
      async recordGrades() {
        await gate
      },
    }),
  })
  const inflight = grades.send(pullTarget, rated(), HEAD)
  await Promise.resolve()
  await Promise.resolve()
  grades.withdraw(target, HEAD, 'c'.repeat(40))
  release()
  assert.equal((await inflight).state, 'skipped')
  assert.equal(grades.outcomeOf(target, HEAD), undefined)
  assert.equal(recorded.length, 0)
})
