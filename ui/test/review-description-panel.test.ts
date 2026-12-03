import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Review } from '#shared/review/types.ts'
import { escapeReview } from '../src/features/review/entry.ts'
import { descriptionWidth } from '../src/features/review/panel/DescriptionPanel.tsx'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review

test('a review opens with its description put away; the Description button shows it beside the panel and puts it away again', () => {
  const session = createSession(sample, createReviewMemory(memoryStorage()))
  assert.equal(session.getState().description, false)
  session.getState().toggleDescription()
  assert.equal(session.getState().description, true)
  session.getState().toggleDescription()
  assert.equal(session.getState().description, false)
})

test('Escape puts the description away after a note and the finder, before the proof, and only then leaves the review', () => {
  const session = createSession(sample, createReviewMemory(memoryStorage()))
  let closed = 0
  const escape = () => escapeReview(session.getState(), () => void (closed += 1))

  session.getState().startNote('comment')
  session.getState().openFinder()
  session.getState().toggleDescription()
  session.getState().openProof('run-1')
  escape()
  assert.equal(session.getState().editor, null)
  escape()
  assert.equal(session.getState().finder, false)
  escape()
  assert.deepEqual([session.getState().description, session.getState().proof != null], [false, true])
  escape()
  assert.equal(session.getState().proof, null)
  escape()
  assert.equal(closed, 1)
})

test('the description is wide enough to read and to show a picture, and never takes the whole canvas', () => {
  assert.equal(descriptionWidth(700), 420)
  assert.equal(descriptionWidth(1300), 598)
  assert.equal(descriptionWidth(2400), 760)
})
