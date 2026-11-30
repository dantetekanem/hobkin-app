import assert from 'node:assert/strict'
import { test } from 'node:test'
import { startTour, stepTour, type Tour } from '../src/features/tour/flow.ts'
import { resolveTourKey } from '../src/features/tour/keys.ts'

function compare(before: Tour, key: string, after: Tour) {
  const expected = before.ended ? before : key === 'Escape' ? { ...before, ended: 'left' }
    : key === 'ArrowLeft' ? (before.at === 0 ? before : { ...before, at: 0, direction: -1 })
      : before.at === 1 ? { ...before, ended: 'done' } : { ...before, at: 1, direction: 1 }
  assert.deepEqual(after, expected)
}

test('keyboard navigation follows the bounded two-stop tour', () => {
  const first = startTour(2)
  const second = stepTour(first, 'next')
  const states = [first, second, stepTour(second, 'back'), stepTour(second, 'next'), stepTour(first, 'end'), stepTour(second, 'end')]
  for (const before of states) for (const key of ['Enter', ' ', 'ArrowRight', 'ArrowLeft', 'Escape']) {
    const event = resolveTourKey({ key })
    assert.ok(event)
    compare(before, key, stepTour(before, event))
  }
  assert.throws(() => compare(first, 'ArrowLeft', second))
})
