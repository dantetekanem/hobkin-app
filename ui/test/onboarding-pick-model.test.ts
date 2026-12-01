import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cloudWayOn, togglePick } from '../src/features/onboarding/picks.ts'

function compare(before: string[], choice: string, after: string[]) {
  const expected = new Set(before)
  if (expected.has(choice)) expected.delete(choice)
  else expected.add(choice)
  assert.deepEqual(after, [...expected])
  assert.equal(cloudWayOn(after), expected.size ? 'continue' : 'skip')
}

test('a bounded bubble cloud toggles membership and preserves pick order', () => {
  for (const before of [[], ['a'], ['b'], ['a', 'b'], ['b', 'a']]) {
    for (const choice of ['a', 'b']) compare(before, choice, togglePick(before, choice))
  }
  assert.throws(() => compare(['a'], 'a', ['a', 'a']))
})
