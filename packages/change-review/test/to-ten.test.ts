import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readRatings, readReviewAnswer } from '../src/model.ts'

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
