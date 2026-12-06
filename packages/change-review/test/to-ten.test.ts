import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { readRatings, readReviewAnswer, reviewRequest } from '../src/model.ts'
import { capNeeds, needsFacts, rateNeeds, type NeedsFacts } from '../src/needs.ts'
import type { NeedScore, ReviewNode, ScorePathItem } from '../src/types.ts'

const item = (gain: number) => ({ at: 'n1', do: 'Add a test.', why: 'Prove the result.', gain, effort: 'small' })

test('rating paths retain only bounded valid items, largest gain first', () => {
  const answer = readRatings(JSON.stringify({ scores: { coverage: { score: 6, evidence: 'Partial coverage.', items: [item(1), item(3), item(2), { ...item(1), effort: 'unknown' }] } } }), ['coverage'], false, new Set(['n1']))
  assert.deepEqual(answer.scores.coverage?.items?.map(({ gain }) => gain), [3, 1])
  assert.ok(answer.why.some(line => line.includes('effort')))
})

test('an item is kept at a node or a changed line of the review, and dropped elsewhere, named in the problems', () => {
  const at = (place: string) => ({ ...item(1), at: place })
  const known = { nodes: [{ id: 'n1', path: 'src/total.ts', changed_lines: [12] }], units: [], claims: [] }
  const needs = { kind: 'bug-fix', scores: { coverage: { score: 5, evidence: 'Half the paths are proven.', items: [at('n1'), at('src/total.ts:12'), at('project'), at('src/total.ts:13'), at('n9')] } } }
  const read = readReviewAnswer(JSON.stringify({ events: [], needs }), known)
  assert.deepEqual(read.needs?.scores.coverage?.items?.map((kept) => kept.at), ['n1', 'src/total.ts:12', 'project'])
  assert.deepEqual(read.problems, ['needs.scores.coverage.items[3]: location is not in the review; dropped', 'needs.scores.coverage.items[4]: location is not in the review; dropped'])
})

// ───────────────────────── Rule items: a measured gap always has an item (spec 088 A2) ─────────────────────────

const place = (id: string, symbol: string, path = 'src/total.ts', lines: [number, number] = [10, 20]) => ({ id, symbol, path, lines, changed_lines: [lines[0] + 2] })
const measured = (more: Partial<NeedsFacts> = {}): NeedsFacts => ({ unproven: [], proven: 1, testsChanged: 1, high: [], undoNone: [], dataOrLoad: [], monitoring: true, onlyModels: false, onlyUnread: false, brokenModels: [], uncheckedModels: [], ...more })
const said = (value: number, items?: ScorePathItem[]): NeedScore => ({ score: value, evidence: `score ${value}`, ...(items ? { items } : {}) })
const reviewer = (at: string, gain: number, words = 'Add a test that calls total([]) and expects 0.'): ScorePathItem => ({ at, do: words, why: 'Proves the empty cart.', gain, effort: 'small', by: 'reviewer' })
const sum = (items: readonly ScorePathItem[] = []) => items.reduce((total, { gain }) => total + gain, 0)

test('rule items: each changed definition no test proves gets a coverage item that names the cap it lifts and shares the points it holds back', () => {
  const facts = measured({ unproven: ['total', 'sum'], proven: 0, places: { unproven: [place('n1', 'total'), place('n2', 'sum', 'src/sum.ts')], unprovenByChange: [], undoNone: [] } })
  const coverage = capNeeds({ kind: 'bug-fix', scores: { coverage: said(3) } }, facts, 'abc').scores.coverage!
  assert.deepEqual(coverage.items?.map(({ at, gain, by }) => [at, gain, by]), [['n1', 4], ['n2', 3]].map(([at, gain]) => [at, gain, 'rule']))
  assert.ok(coverage.items!.every((item) => item.lifts?.most === 3 && item.do.length <= 200 && item.why.length <= 200))
  assert.ok(coverage.items![0]!.do.includes('total') && coverage.items![1]!.do.includes('sum'))
  assert.equal(coverage.explains, undefined, 'the items explain every point the score lost')

  // Capped from the Reviewer's 8: the cap holds back 5 points, the rule shares them, and the Reviewer's own 2 stay.
  const capped = capNeeds({ kind: 'bug-fix', scores: { coverage: said(8, [reviewer('n3', 2)]) } }, facts, 'abc').scores.coverage!
  assert.equal(capped.score, 3)
  assert.deepEqual(capped.items?.map(({ at, gain, by }) => [at, gain, by]), [['n1', 3, 'rule'], ['n2', 2, 'rule'], ['n3', 2, 'reviewer']])
})

test('rule items: no test changed with the change, a part nothing undoes and no monitoring known each have an item, whatever the Reviewer said', () => {
  const facts = measured({ monitoring: false, testsChanged: 0, undoNone: ['migrate'], places: { unproven: [], unprovenByChange: [place('n1', 'total')], undoNone: [place('n4', 'migrate', 'db/migrate.rb')] } })
  const needs = capNeeds({ kind: 'feature', scores: { proof: said(9), rollback: said(6), safety: said(10) } }, facts, 'abc')
  // Capped from the Reviewer's 9 to 4: the cap holds back 5 points, and the point the Reviewer's own 9 lost is not explained.
  assert.deepEqual(needs.scores.proof?.items?.map(({ at, gain, by, lifts }) => [at, gain, by, lifts?.most]), [['n1', 5, 'rule', 4]])
  assert.deepEqual(needs.scores.proof?.explains, { points: 5, of: 6 })
  assert.deepEqual(needs.scores.rollback?.items?.map(({ at, gain, by }) => [at, gain, by]), [['n4', 2, 'rule']], 'capped from 6 to 4: 2 points held back')
  assert.deepEqual(needs.scores.visibility?.items?.map(({ at, gain, by }) => [at, gain, by]), [['project', 7, 'rule']])
  assert.equal(needs.scores.safety?.items, undefined, 'a score of 10 has none')
})

test('rule items: past five, the rest are one item that names them, and the gains still add up to what the cap holds back', () => {
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
  const facts = measured({ unproven: names, proven: 0, places: { unproven: names.map((name, index) => place(`n${index}`, name, `src/${name}.ts`)), unprovenByChange: [], undoNone: [] } })
  const coverage = capNeeds({ kind: 'bug-fix', scores: { coverage: said(3) } }, facts, 'abc').scores.coverage!
  assert.equal(coverage.items?.length, 5)
  assert.equal(sum(coverage.items), 7)
  const rest = coverage.items!.find((item) => item.gain === 3)!
  assert.ok(['e', 'f', 'g'].every((name) => rest.do.includes(name)), rest.do)
})

test("rule items: a Reviewer's item on the same part and question takes the rule item's place, at a node or at its changed line", () => {
  const facts = measured({ unproven: ['total', 'sum'], proven: 0, places: { unproven: [place('n1', 'total'), place('n2', 'sum', 'src/sum.ts')], unprovenByChange: [], undoNone: [] } })
  for (const at of ['n1', 'src/total.ts:12']) {
    const coverage = capNeeds({ kind: 'bug-fix', scores: { coverage: said(3, [reviewer(at, 5)]) } }, facts, 'abc').scores.coverage!
    assert.deepEqual(coverage.items?.map((item) => [item.at, item.by, item.gain]), [[at, 'reviewer', 4], ['n2', 'rule', 3]])
    assert.equal(coverage.items![0]!.do, 'Add a test that calls total([]) and expects 0.')
    assert.equal(coverage.items![0]!.lifts?.most, 3)
  }
})

test('items that explain less than the score lost say how many points they explain', () => {
  const coverage = capNeeds({ kind: 'bug-fix', scores: { coverage: said(6, [reviewer('n1', 2)]) } }, measured(), 'abc').scores.coverage!
  assert.deepEqual(coverage.explains, { points: 2, of: 4 })
})

test('the facts a review measured name the parts behind each gap, by node id', () => {
  const node = (id: string, symbol: string, proof: string, undo = 'revert') => ({ id, kind: 'function', symbol, path: `src/${symbol}.ts`, lines: [1, 9], change: 'modified', changed_lines: [3], entries: [], facts: { proof: { value: proof, evidence: 'e' }, undo: { value: undo, evidence: 'e' }, effect: { value: 'compute', evidence: 'e' }, exposure: { value: 'request', evidence: 'e' } }, extras: {}, findings: [], conditions: [], hosts_condition: false, runs: [] }) as unknown as ReviewNode
  const facts = needsFacts({ nodes: [node('n1', 'total', 'none'), node('n2', 'sum', 'isolated', 'none')], files: [], checks: [], monitoring: false })
  assert.deepEqual(facts.places?.unproven.map(({ id }) => id), ['n1'])
  assert.deepEqual(facts.places?.unprovenByChange.map(({ id }) => id), ['n1', 'n2'])
  assert.deepEqual(facts.places?.undoNone.map(({ id }) => id), ['n2'])
})

// ───────────────────────── The narrow call asks for a path (spec 088 A1) ─────────────────────────

function asking(...answers: (string | null)[]) {
  const calls: { system: string; prompt: string }[] = []
  const ask = async (call: { system: string; prompt: string }) => {
    calls.push(call)
    return { text: answers[calls.length - 1] ?? null }
  }
  return { ask, calls }
}
const ten = (value: number) => ({ score: value, evidence: `score ${value}`, ...(value < 10 ? { items: [{ at: 'project', do: 'Do the thing.', why: 'It helps.', gain: 10 - value, effort: 'small' }] } : {}) })
const all = { coverage: said(10), proof: said(10), safety: said(10), visibility: said(10), rollback: said(10) }

test('a score under 10 with no item is asked for again in the narrow rating call, within the tries, and keeps its number', async () => {
  const path = JSON.stringify({ needs: { scores: { safety: { ...ten(7), score: 8, items: [reviewer('n1', 1), reviewer('n1', 1, 'Guard the empty cart.')] } } } })
  const { ask, calls } = asking(path)
  const done = await rateNeeds({ answered: { kind: 'bug-fix', scores: { ...all, safety: said(7) } }, facts: measured(), head: 'abc', review: 'r', tries: 3, ask, locations: new Set(['n1']) })
  assert.equal(calls.length, 1)
  const data = JSON.parse(calls[0]!.prompt.slice(calls[0]!.prompt.indexOf('\n') + 1))
  assert.deepEqual([data.missing, data.paths], [[], ['safety']])
  assert.ok(calls[0]!.system.includes(readFileSync(new URL('../prompts/to-ten.md', import.meta.url), 'utf8')))
  assert.equal(done.needs?.scores.safety?.score, 7, 'the number the Reviewer gave first is kept')
  assert.deepEqual(done.needs?.scores.safety?.items?.map(({ at, gain, by }) => [at, gain, by]), [['n1', 1, 'reviewer'], ['n1', 1, 'reviewer']])
  assert.deepEqual(done.needs?.scores.safety?.explains, { points: 2, of: 3 })
  assert.equal(done.notRated, undefined)

  // Never given: asked at most the tries, then the score stays with no path and the problems say so.
  const never = asking()
  const problems: string[] = []
  const bare = await rateNeeds({ answered: { kind: 'bug-fix', scores: { ...all, proof: said(8) } }, facts: measured(), head: 'abc', review: 'r', tries: 2, ask: never.ask, problems })
  assert.equal(never.calls.length, 2)
  assert.equal(bare.needs?.scores.proof?.score, 8)
  assert.equal(bare.notRated, undefined)
  assert.ok(problems.some((line) => line.startsWith('needs.scores.proof:') && line.includes('path to 10')), problems.join('\n'))

  // A score whose measured gap gives it a rule item is not asked again.
  const ruled = asking()
  await rateNeeds({ answered: { kind: 'bug-fix', scores: { ...all, rollback: said(4) } }, facts: measured({ undoNone: ['m'], places: { unproven: [], unprovenByChange: [], undoNone: [place('n4', 'm')] } }), head: 'abc', review: 'r', tries: 3, ask: ruled.ask })
  assert.equal(ruled.calls.length, 0)
})

test('an item from the narrow call whose place is not in the review is dropped and named in the problems', async () => {
  const path = JSON.stringify({ needs: { scores: { safety: { score: 7, evidence: 'score 7', items: [reviewer('n9', 1), reviewer('n1', 1)] } } } })
  const { ask } = asking(path)
  const problems: string[] = []
  const done = await rateNeeds({ answered: { kind: 'bug-fix', scores: { ...all, safety: said(7) } }, facts: measured(), head: 'abc', review: 'r', tries: 1, ask, locations: new Set(['n1']), problems })
  assert.deepEqual(done.needs?.scores.safety?.items?.map(({ at }) => at), ['n1'])
  assert.ok(problems.includes('needs.scores.safety.items[0]: location is not in the review; dropped'), problems.join('\n'))
})

test("the Reviewer is told how to write a score's path to 10 from prompts/to-ten.md, beside review.md as it is", () => {
  const triage = { range: { base: 'a', head: 'b' }, mode: 'pull', description_source: 'none', totals: { files: 1, added: 1, deleted: 0 }, claims: [], directives: [] } as unknown as Parameters<typeof reviewRequest>[0]['triage']
  const request = reviewRequest({ triage, nodes: [], units: [], code: {} })
  const review = readFileSync(new URL('../prompts/review.md', import.meta.url), 'utf8')
  const toTen = readFileSync(new URL('../prompts/to-ten.md', import.meta.url), 'utf8')
  assert.equal(request.system, `${review}\n${toTen}`)
})
