import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { readReviewAnswer } from '../src/model.ts'
import { DEFAULT_RATING_TRIES, needsFacts, rateNeeds, rateVisibility, type NeedsFacts } from '../src/needs.ts'
import type { Answered, NeedScore } from '../src/types.ts'

/** A score as the Reviewer gives it, with its path to 10 when under 10 (spec 088), so no call is made for a path. */
const score = (value: number): NeedScore => ({ score: value, evidence: `rests on test/a.test.js, score ${value}`, ...(value < 10 ? { items: [{ at: 'project', do: 'Add what is missing.', why: 'It closes the gap.', gain: 10 - value, effort: 'small' as const, by: 'reviewer' as const }] } : {}) })
const five = { coverage: score(8), proof: score(9), safety: score(9), visibility: score(6), rollback: score(9) }
const facts = (more: Partial<NeedsFacts> = {}): NeedsFacts => ({ unproven: [], proven: 1, testsChanged: 1, high: [], undoNone: [], dataOrLoad: [], monitoring: true, onlyModels: false, onlyUnread: false, brokenModels: [], uncheckedModels: [], ...more })
const answered = (scores: Answered['scores'] = five): Answered => ({ kind: 'bug-fix', scores })

/** A fake Reviewer that answers each narrow call from a list, and keeps what it was asked. */
function reviewer(...answers: (string | null | { failed: string })[]) {
  const prompts: string[] = []
  const systems: string[] = []
  const ask = async ({ system, prompt }: { system: string; prompt: string }) => {
    prompts.push(prompt)
    systems.push(system)
    const next = answers[prompts.length - 1] ?? null
    return typeof next === 'object' && next ? next : { text: next }
  }
  return { ask, prompts, systems }
}
const ratings = (scores: Answered['scores']) => JSON.stringify({ needs: { scores } })
const asked = (prompt: string) => JSON.parse(prompt.slice(prompt.indexOf('\n') + 1)) as { missing: string[]; paths: string[]; given: Record<string, unknown>; try: number; of: number }
const base = { facts: facts(), head: 'abc123', review: 'The review says things.', problems: [] as string[] }

test('an answer with all five ratings is kept with no second call', async () => {
  const { ask, prompts } = reviewer()
  const done = await rateNeeds({ ...base, answered: answered(), tries: 3, ask })
  assert.equal(prompts.length, 0)
  assert.equal(done.notRated, undefined)
  assert.deepEqual(Object.keys(done.needs!.scores), ['coverage', 'proof', 'safety', 'visibility', 'rollback'])
})

test('an answer without all five scores is asked again, narrowly, up to the tries, then not rated with why', async () => {
  // One missing: asked once, for that one only, and the others are left as they were.
  const { visibility: _gone, ...four } = five
  const one = reviewer(ratings({ visibility: score(5), coverage: score(1) }))
  const fixed = await rateNeeds({ ...base, answered: answered(four), tries: 3, ask: one.ask })
  assert.equal(one.prompts.length, 1)
  assert.deepEqual(asked(one.prompts[0]!).missing, ['visibility'])
  assert.deepEqual(Object.keys(asked(one.prompts[0]!).given), ['coverage', 'proof', 'safety', 'rollback'])
  assert.equal(fixed.notRated, undefined)
  assert.deepEqual(fixed.needs!.scores, { ...four, visibility: score(5) }, 'a score the model gave is never replaced by a later answer')

  // Two missing, one given on the first try: the second try asks only for the one still missing.
  const { coverage: _c, proof: _p, ...three } = five
  const some = reviewer(ratings({ coverage: score(7) }), ratings({ proof: score(6) }))
  const twice = await rateNeeds({ ...base, answered: answered(three), tries: 3, ask: some.ask })
  assert.deepEqual(some.prompts.map((prompt) => asked(prompt).missing), [['coverage', 'proof'], ['proof']])
  assert.deepEqual(twice.needs!.scores.proof, score(6))
  assert.equal(twice.notRated, undefined)

  // None ever given: after the tries, not rated, with how many and why; the scores that were given stay, nothing is guessed.
  const never = reviewer('nothing', { failed: 'timeout' }, ratings({ coverage: { score: 12, evidence: 'too sure' } as NeedScore }))
  const problems: string[] = []
  const lost = await rateNeeds({ ...base, problems, answered: answered({ safety: score(9), rollback: score(9), visibility: score(6) }), tries: 3, ask: never.ask })
  assert.equal(never.prompts.length, 3)
  assert.deepEqual(lost.notRated, { tries: 3, missing: ['coverage', 'proof'], why: 'after 3 tries the answer still lacked coverage and proof: coverage: not a whole number from 1 to 10' })
  assert.deepEqual(Object.keys(lost.needs!.scores), ['safety', 'visibility', 'rollback'])
  assert.ok(problems.some((problem) => problem.includes('timeout')), problems.join('\n'))

  // No answer at all: the kind is asked for too, and never invented.
  const bare = reviewer(null, null)
  const nothing = await rateNeeds({ ...base, tries: 2, ask: bare.ask })
  assert.deepEqual(asked(bare.prompts[0]!).missing, ['kind', 'coverage', 'proof', 'safety', 'visibility', 'rollback'])
  assert.deepEqual([nothing.needs, nothing.notRated?.tries, nothing.notRated?.missing.length], [undefined, 2, 6])
})

test('a malformed score is treated as missing, and a malformed one in the first answer is asked for again', async () => {
  const sloppy = { ...five, coverage: { score: 9.5, evidence: 'x' }, proof: { score: 9, evidence: '' } }
  const first = readReviewAnswer(JSON.stringify({ needs: { kind: 'bug-fix', scores: sloppy } }), { nodes: [], units: [], claims: [] }).needs
  const again = reviewer(ratings({ coverage: score(7), proof: score(7) }))
  const done = await rateNeeds({ ...base, answered: first, tries: 3, ask: again.ask })
  assert.deepEqual(asked(again.prompts[0]!).missing, ['coverage', 'proof'])
  assert.deepEqual([done.needs!.scores.coverage, done.needs!.scores.proof], [score(7), score(7)])
})

test('with no monitoring known visibility is 3 by rule, says so, is not asked for, and the rate exists', async () => {
  const { visibility: _v, ...four } = five
  const none = reviewer()
  const done = await rateNeeds({ ...base, facts: facts({ monitoring: false }), answered: answered(four), tries: 3, ask: none.ask })
  assert.equal(none.prompts.length, 0)
  const { items: path, ...visibility } = done.needs!.scores.visibility!
  assert.deepEqual(visibility, { score: 3, evidence: 'no monitoring is known for this project, so a regression would not show', byRule: true })
  assert.deepEqual(path?.map(({ at, gain, by }) => [at, gain, by]), [['project', 7, 'rule']])
  assert.equal(done.needs!.monitoring, 'unknown')
  assert.equal(done.notRated, undefined)
  // A visibility the Reviewer gives anyway is a guess and is replaced by the rule, said in the problems.
  const guessed = await rateNeeds({ ...base, facts: facts({ monitoring: false }), answered: answered(), tries: 3, ask: none.ask })
  assert.equal(guessed.needs!.scores.visibility!.score, 3)
  assert.equal(guessed.needs!.scores.visibility!.byRule, true)
  // Another score still missing is asked for, and never visibility.
  const { coverage: _c, ...rest } = four
  const asking = reviewer(ratings({ coverage: score(6), visibility: score(9) }))
  const mixed = await rateNeeds({ ...base, facts: facts({ monitoring: false }), answered: answered(rest), tries: 3, ask: asking.ask })
  assert.deepEqual(asked(asking.prompts[0]!).missing, ['coverage'])
  assert.equal(mixed.needs!.scores.visibility!.score, 3)
})

test('where nothing that runs changed visibility is not asked for, with monitoring known or not, and the Reviewer is not listened to on it', async () => {
  const { visibility: _v, ...four } = five
  for (const only of [{ onlyTests: true }, { onlyModels: true }, { onlyUnread: true }]) {
    for (const monitoring of [true, false]) {
      const none = reviewer()
      const done = await rateNeeds({ ...base, facts: facts({ ...only, monitoring }), answered: answered(four), tries: 3, ask: none.ask })
      assert.equal(none.prompts.length, 0)
      const { visibility } = done.needs!.scores
      assert.deepEqual([visibility!.score, visibility!.byRule, visibility!.items], [10, true, undefined])
      assert.equal(done.notRated, undefined)
      // One it gives anyway, with no path to 10, costs no call either.
      const guessed = answered({ ...four, visibility: { score: 2, evidence: 'nothing is watched' } })
      const given = await rateNeeds({ ...base, facts: facts({ ...only, monitoring }), answered: guessed, tries: 3, ask: none.ask })
      assert.deepEqual([none.prompts.length, given.needs!.scores.visibility!.score], [0, 10])
    }
  }
})

/** What a finished review measured, with the project's monitoring handed in now: evidence for every score. */
const seen = facts({
  evidence: {
    monitoring: { criteria: ['visibility'], text: 'Use the supplied project monitoring, not CI results.' },
    'n1:proof': { criteria: ['coverage', 'proof'], text: 'total: isolated' },
    'n1:risk': { criteria: ['safety'], text: 'total: mid' },
    'n1:undo': { criteria: ['rollback'], text: 'total: rollback' },
  },
})
const MONITORING = ['Error tracking: its log shows an error at once.', 'Alerts: not needed: one person runs it.']
const rateAgain = (facts: NeedsFacts, ask: ReturnType<typeof reviewer>['ask'], problems: string[] = []) =>
  rateVisibility({ kind: 'bug-fix', facts, head: 'abc123', review: 'The review says things.', monitoring: MONITORING, tries: 2, ask, problems })

test("a finished review's visibility alone is asked for once its monitoring is known, told how to rate it, the lines and what the review found", async () => {
  const rated = { ...score(8), facts: ['monitoring'] }
  const one = reviewer(ratings({ visibility: rated, coverage: score(1), rollback: score(1) }))
  assert.deepEqual(await rateAgain(seen, one.ask), rated)
  assert.equal(one.prompts.length, 1)
  const question = asked(one.prompts[0]!) as ReturnType<typeof asked> & Record<string, unknown>
  assert.deepEqual([question.missing, question.paths, question.given], [['visibility'], [], {}])
  assert.deepEqual([question.monitoring, question.review], [MONITORING, 'The review says things.'])
  assert.deepEqual(Object.keys(question.rating_evidence as object), ['monitoring'], 'nothing it could rate another score by')

  // The narrow call has none of `review.md` but what it says of this one score, and only when it is asked for.
  const rule = readFileSync(new URL('../prompts/review.md', import.meta.url), 'utf8').split('\n').find((line) => line.startsWith('- `visibility`'))!
  assert.ok(one.systems[0]!.includes(rule))
  const { coverage: _c, ...rest } = five
  const other = reviewer(ratings({ coverage: score(7) }))
  await rateNeeds({ ...base, answered: answered(rest), tries: 1, ask: other.ask })
  assert.ok(!other.systems[0]!.includes(rule))
})

test('visibility asked for alone is null when no answer holds within the tries, and a rule answers it with nobody asked where nothing that runs changed', async () => {
  const problems: string[] = []
  const lost = reviewer({ failed: 'timeout' }, ratings({ visibility: score(8) }), ratings({ visibility: { ...score(8), facts: ['monitoring'] } }))
  assert.equal(await rateAgain(seen, lost.ask, problems), null)
  assert.equal(lost.prompts.length, 2, 'the second cited nothing measured, and there is no third')
  assert.ok(problems.some((problem) => problem.includes('timeout')), problems.join('\n'))

  const none = reviewer()
  const byRule = { score: 10, evidence: 'nothing that runs changed, so there is no regression to show', byRule: true }
  assert.deepEqual(await rateAgain({ ...seen, onlyTests: true }, none.ask), byRule)
  assert.equal(none.prompts.length, 0)
})

test('a lockfile-only review with no measured rating facts does not ask for scores it cannot keep', async () => {
  const measured = needsFacts({ nodes: [], checks: [], monitoring: false, files: [{ path: 'Gemfile.lock', status: 'modified', added: 16, deleted: 3, binary: false }] })
  const { ask, prompts } = reviewer(ratings(five))
  const input = { ...base, facts: measured, answered: { kind: 'package-update', scores: {} } as Answered, locations: new Set<string>() }
  const done = await rateNeeds({ ...input, tries: 3, ask })
  const noRetries = await rateNeeds({ ...input, tries: 0, ask })
  assert.equal(prompts.length, 0)
  assert.deepEqual(done.notRated?.missing, ['coverage', 'proof', 'safety', 'rollback'])
  assert.equal(done.notRated?.tries, 0)
  assert.match(done.notRated?.why ?? '', /no measured rating evidence/)
  assert.deepEqual(done.needs, noRetries.needs, 'scores and decision stay unchanged')
  assert.deepEqual(Object.keys(done.needs!.scores), ['visibility'])
})

test('even with no citable rating evidence, a missing kind is still asked for', async () => {
  const { ask, prompts } = reviewer(JSON.stringify({ needs: { kind: 'package-update' } }))
  const done = await rateNeeds({ ...base, facts: facts({ evidence: {}, monitoring: false }), tries: 3, ask })
  assert.deepEqual(prompts.map((prompt) => asked(prompt).missing), [['kind']])
  assert.equal(done.needs?.kind, 'package-update')
  assert.deepEqual(done.notRated?.missing, ['coverage', 'proof', 'safety', 'rollback'])
  assert.equal(done.notRated?.tries, 1)
})

test('without any mapped locations, file evidence can still ground a score and project items are still requested', async () => {
  const path = 'test/resolve.test.ts'
  const measured = facts({ monitoring: false, evidence: { [path]: { criteria: ['proof'], text: 'A changed test was not run.' } } })
  const first = { score: 6, evidence: 'The changed test was not run.', facts: [path] }
  const problems: string[] = []
  const { ask, prompts } = reviewer(
    ratings({ proof: { ...first, items: score(6).items!.map((item) => ({ ...item, at: 'n1' })) } }),
    ratings({ proof: score(7), rollback: score(10) }),
  )
  const done = await rateNeeds({ ...base, facts: measured, answered: answered({}), locations: new Set(), tries: 3, ask, problems })
  assert.deepEqual(prompts.map((prompt) => [asked(prompt).missing, asked(prompt).paths]), [[['proof'], []], [[], ['proof']]])
  assert.deepEqual(done.notRated?.missing, ['coverage', 'safety', 'rollback'])
  assert.deepEqual(done.needs?.scores.proof, { ...first, items: score(7).items, explains: { points: 3, of: 4 } })
  assert.ok(problems.some((problem) => problem.includes('location is not in the review')), problems.join('\n'))
})

test('the tries are a parameter: the default is 3, none asks nothing, and no model says why', async () => {
  assert.equal(DEFAULT_RATING_TRIES, 3)
  const { coverage: _c, ...four } = five
  const fresh = (count: number) => reviewer(...Array<string>(count).fill('nothing'))
  for (const tries of [1, 5]) {
    const model = fresh(tries)
    const done = await rateNeeds({ ...base, answered: answered(four), tries, ask: model.ask })
    assert.deepEqual([model.prompts.length, done.notRated?.tries], [tries, tries])
  }
  const zero = fresh(1)
  const held = await rateNeeds({ ...base, answered: answered(four), tries: 0, ask: zero.ask })
  assert.deepEqual([zero.prompts.length, held.notRated?.tries], [0, 0])
  const alone = await rateNeeds({ ...base, answered: answered(four), tries: 3 })
  assert.deepEqual(alone.notRated, { tries: 0, missing: ['coverage'], why: 'there is no model to ask: the answer lacked coverage' })
})
