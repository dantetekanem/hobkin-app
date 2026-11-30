import assert from 'node:assert/strict'
import { test } from 'node:test'
import { capNeeds, type NeedsFacts } from '../src/needs.ts'

const facts: NeedsFacts = {
  unproven: [], proven: 1, testsChanged: 1, high: [], undoNone: [], dataOrLoad: [],
  monitoring: true, onlyModels: false, onlyUnread: false, brokenModels: [], uncheckedModels: [],
}

// ReviewRatingCaps.tla: Rate can replace the score with any of these twenty states.
function allowed(raw: number, high: boolean, rating: number) {
  return rating === (high ? Math.min(raw, 5) : raw)
}

test('every bounded safety rating transition matches ReviewRatingCaps', () => {
  for (const high of [false, true]) {
    for (let raw = 1; raw <= 10; raw++) {
      const result = capNeeds({ kind: 'bug-fix', scores: { safety: { score: raw, evidence: 'Measured change risk.' } } }, { ...facts, high: high ? ['part'] : [] }, 'abc123')
      assert.ok(allowed(raw, high, result.scores.safety!.score))
    }
  }
  assert.equal(allowed(9, true, 9), false, 'an uncapped high-risk transition is rejected')
})
