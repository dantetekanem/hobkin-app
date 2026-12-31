import assert from 'node:assert/strict'
import { test } from 'node:test'
import { evaluateProofDecision, MAX_REQUIREMENTS, requirementWindow } from '../src/decision.ts'
import { readReviewAnswer, reviewRequest } from '../src/model.ts'
import { capNeeds, needsFacts, reapplyNeedsCaps, type NeedsFacts } from '../src/needs.ts'
import type { Answered, NeedScore, ReviewNode, Triage } from '../src/types.ts'

const HEAD = 'a'.repeat(40)
const BASE = 'b'.repeat(40)
const known = { nodes: [{ id: 'n1' }], units: [{ id: 'u1' }], claims: [] }
const score = (value: number, evidence = `rests on test/a.test.js, score ${value}`): NeedScore => ({ score: value, evidence })
const five = { coverage: score(8), proof: score(9), safety: score(9), visibility: score(6), rollback: score(9) }

test("the Reviewer's answer carries the five ratings with their evidence, the kind and what is missing; one that is malformed is dropped with why and the review still finishes", () => {
  const whole = readReviewAnswer(JSON.stringify({ events: [], needs: { kind: 'bug-fix', missing: 'A request test of the cap.', scores: { ...five, coverage: { ...score(8), facts: ['n1', 'test/a.test.js'] } } } }), known)
  assert.deepEqual(whole.needs, { kind: 'bug-fix', missing: 'A request test of the cap.', scores: { ...five, coverage: { ...score(8), facts: ['n1', 'test/a.test.js'] } } })
  assert.deepEqual(whole.problems, [])

  // A score that is no whole number from 1 to 10, or has no line of evidence, is dropped; the others hold.
  const some = readReviewAnswer(
    JSON.stringify({ needs: { kind: 'feature', scores: { ...five, proof: { score: 9.5, evidence: 'x' }, safety: { score: 11, evidence: 'too sure of it' }, rollback: { score: 7, evidence: '' }, visibility: { score: 6, evidence: 'line one\nline two' } } } }),
    known,
  )
  assert.deepEqual(Object.keys(some.needs!.scores), ['coverage'])
  assert.deepEqual(some.problems, [
    'needs.scores.proof: not a whole number from 1 to 10; dropped',
    'needs.scores.safety: not a whole number from 1 to 10; dropped',
    'needs.scores.visibility: its evidence is not one line of at most 400 characters; dropped',
    'needs.scores.rollback: its evidence is not one line of at most 400 characters; dropped',
  ])

  // An unknown kind, a needs that is no object, or one with no score that holds leaves the review not rated, never guessed.
  for (const [needs, problem] of [
    [{ kind: 'refactor', scores: five }, 'needs.kind: not one of performance, bug-fix, state-machine, package-update, small-change, feature, unclear; dropped'],
    ['all good', 'needs: not an object; dropped'],
    [{ kind: 'feature', scores: { coverage: { score: 0, evidence: 'none' } } }, 'needs: no score holds; dropped'],
  ] as const) {
    const read = readReviewAnswer(JSON.stringify({ events: [], needs }), known)
    assert.equal(read.needs, undefined)
    assert.ok(read.problems.includes(problem), read.problems.join('\n'))
  }
  assert.equal(readReviewAnswer(JSON.stringify({ events: [] }), known).needs, undefined, 'an answer without needs is not rated')
})

const facts = (more: Partial<NeedsFacts> = {}): NeedsFacts => ({ unproven: [], proven: 1, testsChanged: 1, high: [], undoNone: [], dataOrLoad: [], monitoring: true, onlyModels: false, onlyUnread: false, brokenModels: [], uncheckedModels: [], ...more })
const answered = (scores = five): Answered => ({ kind: 'bug-fix', scores })

test('the ratings are capped by the facts', () => {
  const bitten = capNeeds(answered({ coverage: score(9), proof: score(9), safety: score(9), visibility: score(8), rollback: score(9) }), facts({ unproven: ['formatScore'], proven: 0, testsChanged: 0, high: ['rebuild_all'], undoNone: ['DropColumn#change'] }), 'abc123')!
  assert.deepEqual(
    Object.fromEntries(Object.entries(bitten.scores).map(([name, kept]) => [name, [kept!.score, kept!.capped?.from]])),
    { coverage: [3, 9], proof: [4, 9], safety: [5, 9], visibility: [8, undefined], rollback: [4, 9] },
  )
  assert.equal(bitten.scores.coverage!.evidence, 'rests on test/a.test.js, score 9 Capped at 3: no test that ran proves a changed definition (formatScore).')
  assert.equal(bitten.scores.rollback!.capped!.why, 'nothing undoes DropColumn#change')
  assert.deepEqual([bitten.head, bitten.by, bitten.monitoring], ['abc123', 'change-review', 'given'])
  assert.equal(bitten.decision?.eligibility, 'held')
  assert.equal(bitten.decision?.risk, 'risky')
  assert.equal(bitten.decision?.proof, 'missing')

  // A cap that does not bite leaves the Reviewer's number and words; one proven definition is enough for coverage cap,
  // while decision still holds when an unproven definition remains.
  const kept = capNeeds(answered(), facts({ unproven: ['helper'], proven: 1 }), 'abc123')!
  assert.deepEqual(kept.scores.coverage, five.coverage)
  assert.equal(kept.decision?.proof, 'missing')
  assert.equal(kept.decision?.eligibility, 'held')

  // A TLA+ model of the change that breaks leaves proof at 3, as Hobkin's own scores do.
  const broken = capNeeds(answered(), facts({ brokenModels: ['Review.tla'] }), 'abc123')!
  assert.equal(broken.scores.proof!.score, 3)
  assert.equal(broken.decision?.proof, 'contradicted')
  assert.equal(broken.decision?.risk, 'risky')
  assert.equal(broken.decision?.eligibility, 'held')

  // A change of only models is proven by its model check, not by tests: the test caps do not apply, the check's do.
  const models = capNeeds(answered(), facts({ onlyModels: true, proven: 0, testsChanged: 0, unproven: [] }), 'abc123')!
  assert.deepEqual([models.scores.coverage!.score, models.scores.proof!.score], [8, 9])
  assert.equal(models.decision?.proof, 'demonstrated')
  assert.equal(models.decision?.eligibility, 'eligible')
  assert.equal(capNeeds(answered(), facts({ onlyModels: true, proven: 0, testsChanged: 0, brokenModels: ['Review.tla'] }), 'abc123')!.scores.proof!.score, 3)
  const unchecked = capNeeds(answered(), facts({ onlyModels: true, proven: 0, testsChanged: 0, uncheckedModels: ['Review.tla'] }), 'abc123')!
  assert.deepEqual([unchecked.scores.proof!.score, unchecked.scores.proof!.capped?.why], [4, 'the model check of Review.tla was not run at this commit'])
  assert.equal(unchecked.decision?.proof, 'missing')
  assert.equal(unchecked.decision?.eligibility, 'held')
})

const triage: Pick<Triage, 'range' | 'mode' | 'description_source' | 'totals' | 'claims' | 'directives'> = { range: 'a..b', mode: 'unflagged-change', description_source: 'none', totals: { files: 1, added: 1, deleted: 0 }, claims: [], directives: [] }
const node = { id: 'n1', kind: 'function', symbol: 'total', path: 'src/total.js', lines: [1, 3], change: 'modified', changed_lines: [2], entries: [], facts: { effect: { value: 'data', evidence: 'writes' }, proof: { value: 'none', evidence: 'none' }, exposure: { value: 'everyone', evidence: '' }, undo: { value: 'rollback', evidence: '' } }, extras: {}, conditions: [], hosts_condition: false, runs: [], sensitive: [], level: null, critical: false, findings: [], watch: null, questions: [] } as unknown as ReviewNode

test('a pull request is rated the same way, with monitoring unknown when none is given', () => {
  const data = (monitoring?: readonly string[]) => {
    const { prompt } = reviewRequest({ triage, nodes: [node], units: [], code: {}, ...(monitoring ? { monitoring } : {}) })
    return JSON.parse(prompt.slice(prompt.indexOf('\n') + 1)) as { monitoring: unknown }
  }
  assert.equal(data().monitoring, 'unknown')
  assert.deepEqual(data(['Errors go to Sentry, with an alert to the user.', 'Way back: kamal rollback.']).monitoring, ['Errors go to Sentry, with an alert to the user.', 'Way back: kamal rollback.'])

  // With no monitoring known the visibility the Reviewer gave is a guess and is not kept: it is 3 by rule, and says so.
  const problems: string[] = []
  const unknown = capNeeds(answered(), facts({ monitoring: false, dataOrLoad: ['total'] }), 'abc123', problems)
  assert.deepEqual([unknown.monitoring, Object.keys(unknown.scores)], ['unknown', ['coverage', 'proof', 'safety', 'visibility', 'rollback']])
  const { items: path, ...visibility } = unknown.scores.visibility!
  assert.deepEqual(visibility, { score: 3, evidence: 'no monitoring is known for this project, so a regression would not show', byRule: true })
  assert.deepEqual(path?.map(({ at, by }) => [at, by]), [['project', 'rule']])
  assert.deepEqual(problems, ['needs.scores.visibility: a visibility rating was given with no monitoring known, and was not kept'])
})

// ───────────────────────── Nothing that runs changed (spec 106 A10) ─────────────────────────

const nothingToShow = { score: 10, evidence: 'nothing that runs changed, so there is no regression to show', byRule: true }

test('where nothing that runs changed, visibility is 10 by rule with no items, whatever is known of the monitoring and whatever the Reviewer said', () => {
  for (const only of [{ onlyTests: true }, { onlyModels: true }, { onlyUnread: true }]) {
    for (const monitoring of [true, false]) {
      const measured = facts({ ...only, monitoring, proven: 0 })
      const problems: string[] = []
      const needs = capNeeds(answered(), measured, HEAD, problems)
      assert.deepEqual(needs.scores.visibility, nothingToShow)
      assert.deepEqual(problems, ['needs.scores.visibility: a visibility rating was given where nothing that runs changed, and was not kept'])
      assert.deepEqual(Object.keys(needs.scores), ['coverage', 'proof', 'safety', 'visibility', 'rollback'])
      assert.equal(needs.monitoring, monitoring ? 'given' : 'unknown', 'it still says what was known')
      assert.deepEqual(reapplyNeedsCaps(needs, measured).scores.visibility, nothingToShow, 'as when its checks settle')
    }
  }
})

test('a rule that found nothing to run still holds when the facts are read again without all the review knew', () => {
  const unread = capNeeds(answered(), facts({ onlyUnread: true, monitoring: false }), HEAD)
  assert.deepEqual(reapplyNeedsCaps(unread, facts({ monitoring: false })).scores.visibility, nothingToShow, 'the host reads no search of who names the files')
  const unwatched = capNeeds(answered(), facts({ monitoring: false }), HEAD)
  assert.equal(reapplyNeedsCaps(unwatched, facts({ monitoring: false })).scores.visibility!.score, 3, 'a change of code stays at the other rule')
})

test('notes nothing reads are held to no test of their own when their checks settle, as when they were reviewed', () => {
  const notes = { onlyUnread: true, proven: 0, testsChanged: 0, monitoring: false }
  const reviewed = capNeeds(answered(), facts(notes), HEAD)
  const { onlyUnread: _unknown, ...seen } = notes
  const settled = reapplyNeedsCaps(reviewed, facts(seen))
  assert.deepEqual(settled.scores, reviewed.scores)
  assert.equal(settled.decision?.proof, reviewed.decision?.proof)
  // A change of code with no test is held to it however often its checks are read.
  const code = capNeeds(answered(), facts(seen), HEAD)
  assert.equal(reapplyNeedsCaps(code, facts(seen)).scores.proof!.score, 4)
})

test('what the Reviewer wrote would raise a score stays when its checks come in, and what Hobkin itself wrote is written anew', () => {
  const total = { id: 'n1', symbol: 'total', path: 'src/total.js', lines: [1, 9] as [number, number] }
  const places = { unproven: [total], unprovenByChange: [], undoNone: [] }
  const written = (at: string, what: string) => ({ at, do: what, why: 'Nothing covers it.', gain: 1, effort: 'small' as const, by: 'reviewer' as const })
  const items = [written('project', 'Test an empty cart.'), written('src/total.js:4', 'Test a refund.')]
  const unproven = facts({ unproven: ['total'], proven: 0, places })
  const saw = (needs: ReturnType<typeof capNeeds>) => needs.scores.coverage!.items!.map(({ do: what, gain, by, lifts }) => [what, gain, by, lifts?.most])

  const capped = capNeeds(answered({ ...five, coverage: { ...score(8), items } }), unproven, HEAD)
  assert.deepEqual(saw(capped), [['Test a refund.', 5, 'reviewer', 3], ['Test an empty cart.', 1, 'reviewer', undefined]])

  // CI ran a test of it, which lifts the cap a little, then the review's own runs prove it, which takes the cap away.
  const inCi = reapplyNeedsCaps(capped, { ...unproven, ciPassed: 1 })
  assert.deepEqual(saw(inCi), [['Test a refund.', 4, 'reviewer', 4], ['Test an empty cart.', 1, 'reviewer', undefined]])
  const proven = reapplyNeedsCaps(inCi, facts())
  assert.deepEqual([proven.scores.coverage!.score, saw(proven)], [8, [['Test a refund.', 1, 'reviewer', undefined], ['Test an empty cart.', 1, 'reviewer', undefined]]])

  // Where the Reviewer wrote nothing on a part, Hobkin's item says what closes its gap, and goes once the gap is closed.
  const ruled = capNeeds(answered({ ...five, coverage: { ...score(8), items: [items[0]!] } }), unproven, HEAD)
  assert.deepEqual(ruled.scores.coverage!.items!.map(({ by }) => by), ['rule', 'reviewer'])
  assert.deepEqual(saw(reapplyNeedsCaps(ruled, facts())), [['Test an empty cart.', 1, 'reviewer', undefined]])
})

test('a change of tests, or of models and notes, alone has nothing that runs; one that also touches a helper, a fixture, a config or a prompt does', () => {
  const rated = (...files: (string | { path: string; oldPath?: string })[]) => {
    const changed = files.map((file) => {
      const renamed = typeof file !== 'string' && 'oldPath' in file
      const status = renamed ? ('renamed' as const) : ('modified' as const)
      return { status, added: 1, deleted: 1, binary: false, ...(typeof file === 'string' ? { path: file } : file) }
    })
    const measured = needsFacts({ nodes: [], files: changed, checks: [], monitoring: true })
    const { visibility } = capNeeds(answered({ ...five, visibility: { ...score(6), facts: ['monitoring'] } }), measured, HEAD).scores
    assert.equal(Boolean(measured.evidence!.monitoring), !visibility?.byRule, 'the monitoring is evidence only where the Reviewer rates by it')
    return visibility?.score
  }
  for (const alone of [
    ['test/cart.test.ts', 'src/cart.spec.tsx', 'spec/models/cart_spec.rb', 'tests/test_cart.py', 'cart/cart_test.go', 'crate/tests/cart.rs', 'src/relay/subscriptions_test.rs'],
    ['test/cart.test.ts', 'test/__snapshots__/cart.test.ts.snap'],
    ['test/cart.test.ts', 'README.md', 'CHANGELOG.md'],
    [{ path: 'test/cart.test.ts', oldPath: 'test/basket.test.ts' }],
    ['_specs/tla/Review.tla', '_specs/tla/Review.cfg', 'docs/review.md'],
  ]) assert.equal(rated(...alone), 10, JSON.stringify(alone))

  for (const more of [
    'src/cart.ts', 'test/helpers/cart.ts', 'spec/rails_helper.rb', 'test/fixtures/orders.json', 'test/tsconfig.json', 'vitest.config.ts',
    'shared/spec/parse.ts',
  ]) assert.equal(rated('test/cart.test.ts', more), 6, more)
  assert.equal(rated('_specs/tla/Review.tla', 'src/prompts/review.md'), 6, "an agent's prompt runs, though it is Markdown")
  assert.equal(rated({ path: 'test/cart.test.ts', oldPath: 'src/cart.ts' }), 6, 'code that became a test ran before')
  assert.equal(rated({ path: 'test/cart.test.ts', oldPath: '' }), 6, 'nobody says what it was')
  assert.equal(rated(), 6, 'no file named is not a change of tests')
})

test("a cap's words join the evidence as one clean line, whatever the names it gives look like", () => {
  const capped = capNeeds(answered(), facts({ high: [''], undoNone: ['', 'DropColumn\n  #change', '  '] }), 'abc123')!
  assert.equal(capped.scores.rollback!.capped!.why, 'nothing undoes DropColumn #change')
  assert.equal(capped.scores.safety!.capped!.why, 'a part is rated high')
  for (const kept of Object.values(capped.scores)) {
    assert.doesNotMatch(kept!.evidence, /\s{2}|[\r\n]|\(\)|: and/, kept!.evidence)
    assert.ok(kept!.evidence.length <= 400)
  }
})

test('tests that passed in CI at this commit cap coverage and proof at 4 (below floor 5) and hold eligibility', () => {
  const ci = facts({ unproven: ['total'], proven: 0, testsChanged: 1, changedProof: 0, ciPassed: 1 })
  const eights = answered({ ...five, coverage: score(8), proof: score(8) })
  const lifted = capNeeds(eights, ci, HEAD, [], { base: BASE })
  assert.deepEqual([lifted.scores.coverage!.score, lifted.scores.proof!.score], [4, 4])
  assert.equal(lifted.scores.coverage!.capped!.why, 'tests passed in CI at this commit, but no test Hobkin ran proves a changed definition (total)')
  assert.equal(lifted.scores.proof!.capped!.why, 'tests passed in CI at this commit, but no added or changed test Hobkin ran was measured proving a changed definition')
  assert.equal(lifted.decision?.proof, 'missing')
  assert.equal(lifted.decision?.risk, 'unknown')
  assert.equal(lifted.decision?.eligibility, 'held')
  assert.deepEqual(lifted.decision?.candidate, { base: BASE, head: HEAD })

  const local = capNeeds(eights, { ...ci, ciPassed: 0 }, HEAD)
  assert.deepEqual([local.scores.coverage!.score, local.scores.proof!.score], [3, 4])

  // Reapplying caps after CI revocation lowers coverage from 4 back to 3 cleanly without doubling cap suffixes.
  const revoked = reapplyNeedsCaps(lifted, { ...ci, ciPassed: 0, failedTests: ['test/total.test.js'] }, { base: BASE })
  assert.deepEqual([revoked.scores.coverage!.score, revoked.scores.proof!.score], [3, 4])
  assert.equal(revoked.scores.coverage!.capped?.from, 8)
  assert.equal(revoked.decision?.proof, 'contradicted')
  assert.equal(revoked.decision?.risk, 'risky')
  assert.equal(revoked.decision?.eligibility, 'held')

  // Measured from the parts: a part CI ran tests for is counted, and stays among those no test Hobkin ran proves.
  const part = { ...node, facts: { ...node.facts, effect: { value: 'behaviour', evidence: '' }, proof: { value: 'ci-passed', evidence: 'Tests passed in CI at this commit.' } } } as ReviewNode
  const measured = needsFacts({ nodes: [part], files: [{ path: 'src/total.js', status: 'modified', added: 1, deleted: 1, binary: false }, { path: 'test/total.test.js', status: 'added', added: 4, deleted: 0, binary: false }], checks: [], monitoring: true })
  assert.deepEqual([measured.ciPassed, measured.proven, measured.unproven], [1, 0, ['total']])
  const problems: string[] = []
  const near = capNeeds({ kind: 'bug-fix', scores: { coverage: { score: 9, evidence: 'CI passed at this commit.', facts: ['n1:proof'] } } }, measured, HEAD, problems)
  assert.equal(near.scores.coverage, undefined)
  assert.match(problems[0] ?? '', /^needs\.scores\.coverage: near-complete coverage conflicts with unproven parts or branch gaps: total/)
})

test('evaluateProofDecision keeps risk, proof, and eligibility independent and validates time-bounded exceptions', () => {
  const demonstrated = evaluateProofDecision({ head: HEAD, base: BASE, facts: facts({ proven: 1, changedProof: 1, unproven: [] }) })
  assert.deepEqual([demonstrated.risk, demonstrated.proof, demonstrated.eligibility, demonstrated.nextAction], ['safe', 'demonstrated', 'eligible', null])

  // High scores never discharge missing proof or reviewer missing gap.
  const withGap = evaluateProofDecision({ head: HEAD, base: BASE, facts: facts({ proven: 1, changedProof: 1, unproven: [] }), missing: 'Empty-array edge case test.' })
  assert.deepEqual([withGap.risk, withGap.proof, withGap.eligibility], ['safe', 'missing', 'held'])
  assert.ok(withGap.blockingReasons.some((r) => r.includes('Empty-array edge case test.')))

  // Independent contradicting observation flips proof to contradicted and risk to risky.
  const contradicted = evaluateProofDecision({
    head: HEAD,
    base: BASE,
    facts: facts({ unproven: ['total'], proven: 0, ciPassed: 1, changedProof: 0 }),
    observations: [{ id: 'a1-empty', summary: 'total([]) throws TypeError', contradicts: true, expected: '0', observed: 'TypeError', evidenceId: 'obs:empty' }],
  })
  assert.deepEqual([contradicted.risk, contradicted.proof, contradicted.eligibility], ['risky', 'contradicted', 'held'])
  assert.ok(contradicted.requirements.some((req) => req.id === 'a1-empty' && req.state === 'contradicted' && req.expected === '0' && req.observed === 'TypeError'))

  // Valid unexpired exception matching head grants eligibility; expired or mismatched scope stays held.
  const now = Date.parse('2026-12-01T00:00:00.000Z')
  const validExc = evaluateProofDecision({
    head: HEAD,
    base: BASE,
    facts: facts({ unproven: ['total'], proven: 0, changedProof: 0 }),
    exception: { by: 'alice', scope: HEAD, reason: 'Emergency hotfix', expiresAt: '2026-12-02T00:00:00.000Z' },
    now,
  })
  assert.equal(validExc.eligibility, 'eligible')
  assert.equal(validExc.proof, 'missing')
  const expiredExc = evaluateProofDecision({
    head: HEAD,
    base: BASE,
    facts: facts({ unproven: ['total'], proven: 0, changedProof: 0 }),
    exception: { by: 'alice', scope: HEAD, reason: 'Expired', expiresAt: '2026-11-30T00:00:00.000Z' },
    now,
  })
  assert.equal(expiredExc.eligibility, 'held')
  const wrongScope = evaluateProofDecision({
    head: HEAD,
    base: BASE,
    facts: facts({ unproven: ['total'], proven: 0, changedProof: 0 }),
    exception: { by: 'alice', scope: 'c'.repeat(40), reason: 'Other commit', expiresAt: '2026-12-02T00:00:00.000Z' },
    now,
  })
  assert.equal(wrongScope.eligibility, 'held')
})

test('ReviewRequirementWindow: the production cut retains the most serious evidence in every eight-item suffix', () => {
  const ordinary = Array.from({ length: MAX_REQUIREMENTS }, (_, id) => ({ id, state: 'proven' as const, mandatory: true }))
  const states = ['proven', 'missing', 'contradicted'] as const
  for (let pattern = 0; pattern < 3 ** 8; pattern++) {
    const suffix = Array.from({ length: 8 }, (_, i) => ({ id: MAX_REQUIREMENTS + i, state: states[Math.floor(pattern / 3 ** i) % 3]!, mandatory: true }))
    const result = requirementWindow([...ordinary, ...suffix])
    const blockers = [...suffix.filter(r => r.state === 'contradicted'), ...suffix.filter(r => r.state === 'missing')]
    assert.equal(result.length, MAX_REQUIREMENTS)
    assert.deepEqual(result.slice(0, blockers.length), blockers)
    assert.equal(result.at(-1), ordinary[MAX_REQUIREMENTS - blockers.length - 1])
  }
})

test('the requirement display limit cannot hide late gaps, approve an exception for two gaps, or bury a contradiction', () => {
  const definitions = Array.from({ length: 101 }, (_, i) => ({
    id: 'n' + i, symbol: 'action' + i, path: 'app.ts', proof: 'isolated' as const, evidence: 'test detected reversal', testChangedWithIt: true,
  }))
  const missing = { ...definitions[100]!, proof: 'none' as const, evidence: 'no test' }
  for (const index of [0, 49, 99, 100]) {
    const list: NonNullable<NeedsFacts['definitions']> = definitions.slice(0, 100)
    list.splice(index, 0, missing)
    const result = evaluateProofDecision({ head: HEAD, facts: facts({ definitions: list, proven: 100, onlyModels: true }) })
    assert.equal(result.requirements[0]!.id, 'proof:n100')
    assert.equal(result.requirements.length, 100)
    assert.equal(result.requirementCount, 101)
    assert.equal(result.proof, 'missing')
    assert.equal(result.eligibility, 'held')
  }
  const two = evaluateProofDecision({
    head: HEAD, now: 1, facts: facts({ definitions: [{ ...missing, id: 'first' }, ...definitions.slice(0, 99), missing], unproven: ['first', 'last'] }),
    exception: { by: 'reviewer', scope: 'proof:first', reason: 'one waiver', expiresAt: '2030-01-01T00:00:00Z' },
  })
  assert.equal(two.eligibility, 'held')
  const disputed = evaluateProofDecision({ head: HEAD, facts: facts({ definitions: definitions.map(d => ({ ...d, proof: 'none' })) }),
    observations: [{ id: 'A1', summary: 'Once only', contradicts: true, observed: 'twice' }] })
  assert.equal(disputed.requirements[0]?.id, 'A1')
  assert.equal(disputed.proof, 'contradicted')
  const clean = evaluateProofDecision({ head: HEAD, facts: facts({ definitions, proven: definitions.length }) })
  assert.equal(clean.eligibility, 'eligible')
  assert.equal(clean.requirementCount, 101)
})

test('a change nothing reads is not held for tests it has no code to run', () => {
  const unread = capNeeds(answered(), facts({ onlyUnread: true, proven: 0, testsChanged: 0, unproven: [] }), 'abc123')!
  assert.equal(unread.scores.proof!.score, answered().scores.proof!.score)
  assert.equal(unread.scores.proof!.capped, undefined)
  assert.equal(unread.decision?.proof, 'not-applicable')
  assert.equal(unread.decision?.eligibility, 'eligible')
  assert.equal(capNeeds(answered(), facts({ proven: 0, testsChanged: 0 }), 'abc123')!.scores.proof!.score, 4, 'a change of code with no test is still held')
})

test('TLA+ model nodes marked not-applicable are checked by model checks, never as unproven code definitions', () => {
  const provenFn = {
    ...node,
    id: 'n1',
    facts: { ...node.facts, proof: { value: 'lifecycle-observed', evidence: 'test/total.test.js fails when reverted' } },
    extras: { testChangedWithIt: true },
  } as ReviewNode
  const tlaNode = (id: string, path: string) => ({
    ...node,
    id,
    kind: 'general',
    symbol: path,
    path,
    findings: [{ rule: 'not-mapped', text: 'A TLA+ model: TLC checks it, not a test.', by: 'search' }],
    facts: { ...node.facts, proof: { value: 'not-applicable', evidence: 'a TLA+ model, checked by TLC at this commit' } },
  }) as unknown as ReviewNode
  const files = [
    { path: 'src/total.js', status: 'modified' as const, added: 5, deleted: 1, binary: false },
    { path: 'test/total.test.js', status: 'modified' as const, added: 8, deleted: 0, binary: false },
    { path: '_specs/tla/HabitStreak.tla', status: 'added' as const, added: 50, deleted: 0, binary: false },
    { path: '_specs/tla/HabitStreak.cfg', status: 'added' as const, added: 4, deleted: 0, binary: false },
  ]
  const nodes = [provenFn, tlaNode('d1', '_specs/tla/HabitStreak.cfg'), tlaNode('d2', '_specs/tla/HabitStreak.tla')]
  const holds = [{ spec: '_specs/tla/HabitStreak.tla', result: 'holds' as const, states: 42, unfired: [], rules: [{ name: 'Inv', kind: 'invariant' as const, held: true }], models: ['src/total.js'], run: 'run-1' }]
  const measured = needsFacts({ nodes, files, checks: holds, monitoring: true })
  assert.deepEqual(measured.unproven, [])
  assert.equal(measured.proven, 1)
  const decision = evaluateProofDecision({ head: HEAD, base: BASE, facts: measured, nodes, checks: holds })
  assert.equal(decision.proof, 'demonstrated')
  assert.equal(decision.eligibility, 'eligible')
  assert.deepEqual(decision.blockingReasons, [])

  // An unchecked or violated TLA+ model still holds eligibility through the model check gate.
  const uncheckedFacts = needsFacts({ nodes, files, checks: [], monitoring: true })
  assert.deepEqual(uncheckedFacts.uncheckedModels, ['HabitStreak.tla'])
  const uncheckedDecision = evaluateProofDecision({ head: HEAD, base: BASE, facts: uncheckedFacts, nodes, checks: [] })
  assert.equal(uncheckedDecision.proof, 'missing')
  assert.equal(uncheckedDecision.eligibility, 'held')
})

test('a change of tests, test helpers, and docs supplies safety and rollback evidence while still rating visibility against monitoring', () => {
  const files = [
    { path: 'CHANGELOG.md', status: 'modified' as const, added: 2, deleted: 0, binary: false },
    { path: 'README.md', status: 'modified' as const, added: 6, deleted: 0, binary: false },
    { path: 'test/controllers/home_controller_test.rb', status: 'modified' as const, added: 4, deleted: 1, binary: false },
    { path: 'test/controllers/notice_helper.rb', status: 'added' as const, added: 20, deleted: 0, binary: false },
  ]
  const passedRun = {
    outcome: 'passed' as const,
    command: 'bin/rails test test/controllers/home_controller_test.rb',
    tests: ['test/controllers/home_controller_test.rb'],
    kind: 'baseline' as const,
    condition_state: 'default' as const,
    exit_code: 0,
    seconds: 2,
    failed: [],
    cases: [{ path: 'test/controllers/home_controller_test.rb', name: 'test_home_snapshot', status: 'passed' as const }],
  }
  const measured = needsFacts({ nodes: [], files, runs: [passedRun], checks: [], monitoring: true })
  assert.equal(measured.onlyTests, true)
  assert.deepEqual(measured.mayRun, ['test/controllers/notice_helper.rb'])
  assert.ok(measured.evidence?.monitoring, 'helper may run so monitoring stays active for visibility')
  assert.deepEqual(measured.evidence?.['test/controllers/home_controller_test.rb']?.criteria, ['coverage', 'proof', 'safety', 'rollback'])
  assert.match(measured.evidence?.['test/controllers/home_controller_test.rb']?.text ?? '', /test_home_snapshot=passed/)
  assert.equal(measured.evidence?.['test/controllers/notice_helper.rb']?.uncertain, false, 'helper is not flagged unrun when named tests passed')
  const rated = capNeeds(answered({
    coverage: { score: 8, evidence: 'passed', facts: ['test/controllers/home_controller_test.rb'] },
    proof: { score: 8, evidence: 'passed', facts: ['test/controllers/home_controller_test.rb'] },
    safety: { score: 9, evidence: 'tests only', facts: ['test/controllers/home_controller_test.rb'] },
    visibility: { score: 7, evidence: 'monitoring checked', facts: ['monitoring'] },
    rollback: { score: 10, evidence: 'revertable', facts: ['test/controllers/home_controller_test.rb'] },
  }), measured, HEAD)
  assert.deepEqual(Object.keys(rated.scores), ['coverage', 'proof', 'safety', 'visibility', 'rollback'])
  assert.equal(rated.scores.visibility?.byRule, undefined)
  assert.equal(rated.decision?.eligibility, 'eligible')

  // Helper-only diff with zero test runs remains uncertain and held.
  const helperOnly = needsFacts({
    nodes: [],
    files: [{ path: 'README.md', status: 'modified', added: 2, deleted: 0, binary: false }, { path: 'test/controllers/notice_helper.rb', status: 'added', added: 20, deleted: 0, binary: false }],
    runs: [],
    checks: [],
    monitoring: true,
  })
  assert.equal(helperOnly.evidence?.['test/controllers/notice_helper.rb']?.uncertain, true)
  assert.equal(evaluateProofDecision({ head: HEAD, base: BASE, facts: helperOnly }).eligibility, 'held')
})

test('mixed code and TLA+ model changes never treat .tla or .cfg files as unproven runtime definitions', () => {
  const runtimeNode: ReviewNode = {
    ...node,
    id: 'n1',
    symbol: 'applySave',
    path: 'src/save.ts',
    facts: {
      proof: { value: 'lifecycle-observed', evidence: 'test/save.test.ts fails when applySave is reverted' },
      effect: { value: 'data', evidence: 'writes saved row' },
      exposure: { value: 'everyone', evidence: 'route handler' },
      undo: { value: 'rollback', evidence: 'reversible' },
    },
    extras: { testChangedWithIt: true },
  }
  const tlaNode: ReviewNode = {
    ...node,
    id: 'm1',
    symbol: '_specs/tla/SaveFlow.tla',
    path: '_specs/tla/SaveFlow.tla',
    kind: 'general',
    findings: [{ rule: 'not-mapped', by: 'scan', text: 'Not mapped by language parser.' }],
    facts: {
      proof: { value: 'unknown', evidence: 'no definition was mapped, so no test was looked for' },
      effect: { value: 'data', evidence: 'specification' },
      exposure: { value: 'everyone', evidence: 'spec' },
      undo: { value: 'rollback', evidence: 'reversible' },
    },
  }
  const cfgNode: ReviewNode = {
    ...node,
    id: 'm2',
    symbol: '_specs/tla/SaveFlow.cfg',
    path: '_specs/tla/SaveFlow.cfg',
    kind: 'general',
    findings: [{ rule: 'not-mapped', by: 'scan', text: 'Not mapped by language parser.' }],
    facts: {
      proof: { value: 'unknown', evidence: 'no definition was mapped, so no test was looked for' },
      effect: { value: 'data', evidence: 'specification' },
      exposure: { value: 'everyone', evidence: 'spec' },
      undo: { value: 'rollback', evidence: 'reversible' },
    },
  }
  const files = [
    { path: 'src/save.ts', status: 'modified' as const, added: 5, deleted: 2, binary: false },
    { path: 'test/save.test.ts', status: 'modified' as const, added: 10, deleted: 0, binary: false },
    { path: '_specs/tla/SaveFlow.tla', status: 'added' as const, added: 40, deleted: 0, binary: false },
    { path: '_specs/tla/SaveFlow.cfg', status: 'added' as const, added: 6, deleted: 0, binary: false },
  ]

  // Even when the TLA+ model has not been checked yet, only uncheckedModels holds it — never unit-test revert proof.
  const uncheckedFacts = needsFacts({ nodes: [runtimeNode, tlaNode, cfgNode], files, checks: [], monitoring: true })
  assert.deepEqual(uncheckedFacts.unproven, [])
  assert.deepEqual(uncheckedFacts.uncheckedModels, ['SaveFlow.tla'])
  assert.equal(uncheckedFacts.testsNotRun, false)
  const uncheckedDecision = evaluateProofDecision({ head: HEAD, base: BASE, facts: uncheckedFacts, nodes: [runtimeNode, tlaNode, cfgNode], checks: [] })
  assert.equal(uncheckedDecision.risk, 'safe')
  assert.equal(uncheckedDecision.proof, 'missing')
  assert.equal(uncheckedDecision.blockingReasons.some((line) => /revert-tested run/.test(line)), false)

  // Once TLC holds on the model, the mixed change is fully eligible.
  const holding = [{ run: 'run-1', spec: '_specs/tla/SaveFlow.tla', result: 'holds' as const, states: 42, rules: [{ name: 'Inv', kind: 'invariant' as const, held: true }], models: ['src/save.ts'], unfired: [] }]
  const checkedFacts = needsFacts({ nodes: [runtimeNode, tlaNode, cfgNode], files, checks: holding, monitoring: true })
  assert.deepEqual(checkedFacts.unproven, [])
  assert.deepEqual(checkedFacts.uncheckedModels, [])
  const checkedDecision = evaluateProofDecision({ head: HEAD, base: BASE, facts: checkedFacts, nodes: [runtimeNode, tlaNode, cfgNode], checks: holding })
  assert.equal(checkedDecision.risk, 'safe')
  assert.equal(checkedDecision.proof, 'demonstrated')
  assert.equal(checkedDecision.eligibility, 'eligible')
})
