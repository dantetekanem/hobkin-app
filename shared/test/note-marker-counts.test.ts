import assert from 'node:assert/strict'
import { test } from 'node:test'
import { countNotes, type Note } from '../review/notes.ts'

const targets = {
  none: null,
  step: { kind: 'step' },
  node: { kind: 'node', node: 'n' },
  wire: { kind: 'wire', wire: 'w' },
  lines: { kind: 'lines', fileId: 'f', side: 'added', startLine: 1, endLine: 2, hash: 'hash' },
} as const

test('two observed notes agree with the bounded marker-count model for every target kind', () => {
  const note = (id: string, intent: Note['intent'], target: Note['target']): Note => ({ id, step: 's', target, intent, text: 'x', author: 'user', at: 1 })
  for (const c of Object.values(targets)) {
    for (const q of Object.values(targets)) {
      const counts = countNotes([...(c ? [note('c', 'comment', c)] : []), ...(q ? [note('q', 'question', q)] : [])])
      const observed = [counts.steps.s?.comments ?? 0, counts.steps.s?.questions ?? 0, counts.nodes.n ?? 0, counts.wires.w ?? 0, counts.lines[0]?.count ?? 0]
      const expected = [Number(c !== null), Number(q !== null), ...['node', 'wire', 'lines'].map(kind => Number(c?.kind === kind) + Number(q?.kind === kind))]
      assert.deepEqual(observed, expected)
      assert.throws(() => assert.deepEqual([observed[0], observed[1], observed[2]! + 1, observed[3], observed[4]], expected))
    }
  }
})
