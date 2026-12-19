import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readExperiment } from '../src/experiment.ts'
import { readReviewAnswer } from '../src/model.ts'

const changed = { input: 'Expired link', before: 'Opens the form', after: 'Asks for a new link' }
const control = { input: 'Fresh link', before: 'Opens the form', after: 'Opens the form' }
const experiment = {
  question: 'What happens when the recipient opens the link?',
  choices: [changed, control],
  why: 'The form now checks expiration before opening.',
  base: { path: 'src/links.ts', line: 37 },
  head: { path: 'src/forms/links.ts', line: 42 },
}
const review = (example?: unknown) => readReviewAnswer(JSON.stringify({
  words: { title: 'Check link expiration', experiment: example },
  needs: { kind: 'feature', scores: { safety: { score: 5, evidence: 'The form checks expiration.' } } },
}), { units: [], nodes: [], claims: [] })

test('one comparison can describe a third state and retain exact references across a rename', () => {
  const third = { input: 'Revoked link', before: 'Shows an error', after: 'Shows an error' }
  const three = { ...experiment, choices: [changed, control, third] }
  const result = review(three)
  assert.deepEqual(result.words.experiment, three)
  assert.deepEqual(result.problems, [])
})

test('cached predictions project only the display fields and references', () => {
  assert.equal(readExperiment(undefined), undefined)
  assert.equal(readExperiment({ ...experiment, base: { path: ' ', line: 1 } }), undefined)
  assert.deepEqual(readExperiment({
    ...experiment,
    verdict: 'safe',
    choices: [{ ...changed, command: 'ignored' }, control],
    head: { ...experiment.head, url: 'ignored' },
  }), experiment)
})

test('an invalid comparison has no effect on the review, its words or its scores', () => {
  const ordinary = review()
  assert.equal(ordinary.needs?.scores.safety?.score, 5)
  for (const patch of [
    { choices: [changed] },
    { choices: [changed, control, control, changed] },
    { choices: [changed, { ...control, input: ' Expired link ' }] },
    { choices: [control, { ...control, input: 'Another link' }] },
    { choices: [changed, { ...control, before: 42 }] },
    { choices: [changed, null] },
    { choices: [changed, { ...control, input: 'x'.repeat(500) }] },
    { question: '  ' }, { why: 'A\nsecond line' }, { why: '`open()`' }, { why: 'x'.repeat(500) },
    { head: null }, { base: undefined },
    ...[0, -1, 1.5, 2 ** 54, '3'].map(line => ({ head: { ...experiment.head, line } })),
    ...['/root', 'C:/root', 'src\\file', 'src/../file', './file', 'src//file', 'file\u202e', 'x'.repeat(2000)].map(path => ({ base: { ...experiment.base, path } })),
  ]) assert.deepEqual(review({ ...experiment, ...patch }), ordinary, JSON.stringify(patch))
})
