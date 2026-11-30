import assert from 'node:assert/strict'
import { test } from 'node:test'
import { BUDGET, formatTokens, stepBudget } from '../src/features/settings/rules.ts'

test('the budget moves in steps and stays in range', () => {
  assert.equal(stepBudget(100_000_000, 1), 100_000_000 + BUDGET.step)
  assert.equal(stepBudget(100_000_000, -1), 100_000_000 - BUDGET.step)
  assert.equal(stepBudget(BUDGET.min, -1), BUDGET.min, 'stops at the least')
  assert.equal(stepBudget(BUDGET.max, 1), BUDGET.max, 'stops at the most')
})

test('a budget between steps snaps to the nearest step', () => {
  assert.equal(stepBudget(BUDGET.min + BUDGET.step * 3 + 4_000_000, 0), BUDGET.min + BUDGET.step * 3)
  assert.equal(stepBudget(BUDGET.min + BUDGET.step * 3 + 6_000_000, 0), BUDGET.min + BUDGET.step * 4)
})

test('DailyBudget model transitions match every bounded keyboard and drag step', () => {
  const unit = 10_000_000
  const clamp = (n: number) => Math.min(20, Math.max(1, n))
  const compare = (step: typeof stepBudget) => {
    for (let budget = 1; budget <= 20; budget++) {
      for (const delta of [-1, 1] as const) {
        assert.equal(step(budget * unit, delta), clamp(budget + delta) * unit)
      }
    }
    for (let n = 0; n <= 21; n++) {
      assert.equal(step(n * unit, 0), clamp(n) * unit)
    }
  }
  compare(stepBudget)
  assert.throws(() => compare((current, delta) => current + delta * unit), assert.AssertionError)
})

test('tokens are written the way a person says them', () => {
  assert.equal(formatTokens(100_000_000), '100M')
  assert.equal(formatTokens(25_000_000), '25M')
  assert.equal(formatTokens(1_500_000), '1.5M')
  assert.equal(formatTokens(950_000), '950K')
  assert.equal(formatTokens(0), '0')
})
