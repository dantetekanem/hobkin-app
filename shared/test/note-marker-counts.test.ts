import assert from 'node:assert/strict'
import { test } from 'node:test'
import { countNotes, type Note } from '../review/notes.ts'

test('two observed notes agree with the bounded marker-count model', () => {
  const comment: Note = { id: 'c', step: 's', target: { kind: 'node', node: 'n' }, intent: 'comment', text: 'x', author: 'user', at: 1 }
  const question: Note = { ...comment, id: 'q', intent: 'question' }
  for (const c of [false, true]) {
    for (const q of [false, true]) {
      const counts = countNotes([...(c ? [comment] : []), ...(q ? [question] : [])])
      const observed = [counts.steps.s?.comments ?? 0, counts.steps.s?.questions ?? 0, counts.nodes.n ?? 0]
      const expected = [Number(c), Number(q), Number(c) + Number(q)]
      assert.deepEqual(observed, expected)
      assert.throws(() => assert.deepEqual([observed[0], observed[1], observed[2]! + 1], expected))
    }
  }
})
