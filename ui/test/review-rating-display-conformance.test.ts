import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scoresLine } from '../src/features/review/panel/needs.ts'

// ReviewRatingDisplay.Show: the displayed age depends on the supplied rating, not its score.
function allowed(present: boolean, mismatch: boolean, carried: boolean, older: boolean) {
  return older === (present && (mismatch || carried))
}

test('every bounded rating display observation matches ReviewRatingDisplay', () => {
  for (const present of [false, true]) {
    for (const mismatch of [false, true]) {
      for (const carried of [false, true]) {
        const yours = present ? {
          head: mismatch ? 'a'.repeat(40) : 'b'.repeat(40),
          by: 'change-review' as const,
          scores: { safety: { score: 5, evidence: 'Measured risk.' } },
          ...(carried ? { atOtherCommit: 'Carried from another commit.' } : {}),
        } : null
        const line = scoresLine({ yours, head: 'b'.repeat(40), underWay: false })
        assert.ok(allowed(present, mismatch, carried, line.older))
        assert.equal(line.state === 'older', line.older)
      }
    }
  }
  assert.equal(allowed(true, true, false, false), false, 'an incompatible current label is rejected')
})
