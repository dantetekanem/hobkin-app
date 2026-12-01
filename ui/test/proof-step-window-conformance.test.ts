import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stepWindow } from '../src/features/proofs/graph/step.ts'

// ProofStepWindow.Select, over the bounded positions in its TLC configuration.
const allowedStart = (length: number, start: number, selected: number) => {
  const size = Math.min(6, length)
  if (selected < start) return selected
  if (selected >= start + size) return selected - size + 1
  return start
}

test('the step bar follows every valid bounded selection', () => {
  let comparisons = 0
  for (let length = 1; length <= 8; length++) {
    const size = Math.min(6, length)
    for (let start = 0; start <= length - size; start++) {
      for (let selected = 0; selected < length; selected++) {
        const from = allowedStart(length, start, selected)
        assert.deepEqual(stepWindow(length, selected, start), { from, to: from + size })
        comparisons++
      }
    }
  }
  assert.equal(comparisons, 59)
})

test('a selection outside the visible range rejects a deliberately stationary window', () => {
  const from = allowedStart(8, 0, 7)
  assert.deepEqual(stepWindow(8, 7, 0), { from, to: from + 6 })
  assert.notDeepEqual({ from: 0, to: 6 }, { from, to: from + 6 })
})
