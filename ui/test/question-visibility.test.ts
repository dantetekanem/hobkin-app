import assert from 'node:assert/strict'
import { test } from 'node:test'
import { emptyQueue, onSheet, shouldPeek, type Question } from '../src/features/questions/queue.ts'

const question = (id: string): Question => ({ id, from: 'sample', question: id, choices: [] })
const a = question('a')
const b = question('b')
const queues = [[], [a], [b], [a, b], [b, a]]

test('sheet observations match QuestionVisibility', () => {
  for (const waiting of queues) {
    for (const covered of [false, true]) {
      const expected = covered ? null : waiting[0] ?? null
      const shown = onSheet({ ...emptyQueue, waiting }, covered)
      assert.equal(shown, expected)
      for (const prompt of [false, true]) {
        for (const typing of [false, true]) {
          for (const opened of [undefined, 'a', 'b']) {
            const peek = shown !== null && shouldPeek(shown.id, prompt, typing, opened)
            assert.equal(peek, expected !== null && (prompt || typing) && opened !== expected.id)
          }
        }
      }
    }
  }
  assert.notEqual(onSheet({ ...emptyQueue, waiting: [a, b] }, false), b, 'reject a last-in-first-out display')
  assert.notEqual(onSheet({ ...emptyQueue, waiting: [a] }, true), a, 'reject display behind setup')
  assert.equal(shouldPeek(a.id, false, true, undefined), true, 'reject taking focus from active typing')
})
