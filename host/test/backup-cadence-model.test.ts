import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nextRunAt } from '../src/backup.ts'

test('backup cadence observations match bounded last-copy ages and reject immediate scheduling', () => {
  const hour = 3_600_000
  const now = 100 * hour
  const verify = (next: typeof nextRunAt) => {
    for (const cadence of ['hourly', 'daily'] as const) {
      const interval = cadence === 'hourly' ? 1 : 24
      for (const age of [null, 0, 1, 23, 24, 25]) {
        const expected = age === null || age >= interval ? now : now + (interval - age) * hour
        assert.equal(next(age === null ? null : now - age * hour, cadence, now), expected)
      }
    }
  }
  verify(nextRunAt)
  assert.throws(() => verify((_last, _cadence, now) => now), assert.AssertionError)
})
