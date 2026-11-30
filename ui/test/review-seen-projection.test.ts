import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Review } from '#shared/review/types.ts'
import { pagerOf } from '../src/features/review/story/pager.ts'
import { goToStep, progressOf, startStory } from '../src/features/review/story/story.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const review = { ...sample, story: sample.story.slice(0, 3) }

test('the rail projects seen steps, including repeated visits and reopening', () => {
  for (const a of [0, 1, 2]) {
    for (const b of [0, 1, 2]) {
      let state = startStory(review)
      const seen = new Set([0])
      for (const index of [a, b, 0]) {
        state = goToStep(review, state, index).state
        seen.add(index)
        const rail = pagerOf({ steps: review.story, step: state.step, seen: state.seen, away: false, pending: '' })
        const actual = rail.positions.map(position => position.seen)
        const expected = [0, 1, 2].map(step => seen.has(step))
        assert.deepEqual(actual, expected)
        assert.equal(rail.positions[index]?.current, true)
        assert.throws(() => assert.deepEqual(actual.map((mark, step) => step === index ? !mark : mark), expected))
      }
      const reopened = startStory(review, progressOf(review, state))
      assert.equal(reopened.step, 0)
      assert.deepEqual(reopened.seen, state.seen)
    }
  }
})
