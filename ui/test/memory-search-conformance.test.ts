import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scoreOf } from '../src/features/memory/groups.ts'

function compare(score: typeof scoreOf) {
  for (let mask = 0; mask < 64; mask++) {
    const fields = [0, 1, 2].map(field => ['oak', 'elm'].filter((_, word) => mask & (1 << (field * 2 + word))).join('-'))
    const weights = [3, 2, 1]
    const sums = [0, 1].map(word => weights.reduce((total, weight, field) => total + ((mask & (1 << (field * 2 + word))) ? weight : 0), 0))
    const expected = sums.every(sum => sum > 0) ? sums[0] + sums[1] : null
    assert.equal(score({ name: fields[0], description: fields[1], text: fields[2], kind: 'user' }, ['oak', 'elm']), expected)
  }
}

test('search scoring conforms to all 64 two-word field combinations', () => compare(scoreOf))
test('search comparator rejects accepting a missing word', () => {
  assert.throws(() => compare((memory, words) => scoreOf(memory, words) ?? 0))
})
