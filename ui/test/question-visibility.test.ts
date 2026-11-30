import assert from 'node:assert/strict'
import { test } from 'node:test'
import { emptyQueue, onSheet, type Question } from '../src/features/questions/queue.ts'

const question = (id: string): Question => ({ id, from: 'sample', question: id, choices: [] })
const a = question('a')
const b = question('b')
const queues = [[], [a], [b], [a, b], [b, a]]

test('sheet observations match QuestionVisibility', () => {
  for (const waiting of queues) {
    for (const covered of [false, true]) {
      const expected = covered ? null : waiting[0] ?? null
      assert.equal(onSheet({ ...emptyQueue, waiting }, covered), expected)
    }
  }
  assert.notEqual(onSheet({ ...emptyQueue, waiting: [a, b] }, false), b, 'reject a last-in-first-out display')
  assert.notEqual(onSheet({ ...emptyQueue, waiting: [a] }, true), a, 'reject display behind setup')
})
