import assert from 'node:assert/strict'
import { test } from 'node:test'
import { stampOf } from '../src/features/agent-activity/stamp.ts'

const now = new Date(2026, 10, 15, 9).getTime()
const observations = [
  [null, 'absent'],
  [new Date(2026, 10, 15, 0, 0, 1).getTime(), 'time'],
  [new Date(2026, 10, 14, 23, 59, 59).getTime(), 'day'],
  [new Date(2025, 11, 31, 23, 59, 59).getTime(), 'year'],
] as const

function observe(value: number | null) {
  const stamp = stampOf(value, now)
  if (!stamp) return 'absent'
  assert.equal(stamp.iso, new Date(value!).toISOString())
  return stamp.date === null ? 'time' : /\d{4}$/.test(stamp.date) ? 'year' : 'day'
}

test('timestamp presentation follows the bounded calendar observations', () => {
  for (const [value, expected] of observations) assert.equal(observe(value), expected)
  assert.throws(() => assert.equal(observe(observations[2][0]), 'time'), assert.AssertionError)
})
