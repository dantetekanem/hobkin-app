import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lean, sizesFor, shadesFor } from '../src/features/onboarding/balance.ts'

function checkTargets(pull: number, sizes: number[], shades: number[]) {
  const expected = [10000 + 7 * pull, 10000 - 7 * pull, 10000 + 22 * pull, 10000 - 22 * pull]
  assert.deepEqual([...sizes, ...shades].map(value => Math.round(value * 10000)), expected)
}

test('choice targets match every bounded observation in ChoiceBalance', () => {
  for (let pull = -100; pull <= 100; pull++) {
    checkTargets(pull, sizesFor(pull / 100), shadesFor(pull / 100))
  }
  assert.throws(() => checkTargets(100, sizesFor(-1), shadesFor(1)), assert.AssertionError)
})

test('pointer targets rest between and far from choices, and lean toward the nearer one', () => {
  const left = { x: -360, y: 0 }
  const right = { x: 360, y: 0 }
  for (const [point, expected] of [[left, 1], [right, -1], [{ x: 0, y: 0 }, 0], [{ x: 0, y: 720 }, 0]] as const) {
    assert.equal(lean(point, left, right), expected)
  }
})
