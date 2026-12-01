import assert from 'node:assert/strict'
import { test } from 'node:test'
import { troubleAt } from '../src/features/onboarding/story.ts'

function compare(current: string, origin: string | null, shown: boolean) {
  assert.equal(shown, origin === current)
}

test('a quiet line belongs only to the beat where it was reported', () => {
  for (const current of ['hello', 'sound'] as const) {
    for (const origin of [null, 'hello', 'sound'] as const) {
      compare(current, origin, troubleAt(origin ? { at: origin, words: 'A problem' } : null, current) !== null)
    }
  }
  assert.throws(() => compare('sound', 'hello', true))
})
