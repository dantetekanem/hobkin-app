import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Review } from '#shared/review/types.ts'
import { createReviewMemory, KEPT_REVIEWS, memoryStorage } from '../src/features/review/state/memory.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const review = (id: number): Review => ({ ...sample, snapshot: id.toString(16).padEnd(64, '0') })

test('older reviews with notes or drafts survive cache trimming and reopening', () => {
  const storage = memoryStorage()
  const memory = createReviewMemory(storage)
  memory.getState().addNote(review(1), { step: sample.story[0]!.id, target: { kind: 'step' }, intent: 'comment', text: 'Keep note' })
  memory.getState().setDraft(review(2), { intent: 'comment', text: 'Keep draft' })
  memory.getState().markOpened(review(3))
  for (let id = 4; id < 4 + KEPT_REVIEWS; id++) memory.getState().markOpened(review(id))
  const reopened = createReviewMemory(storage).getState()
  assert.equal(reopened.notesOf(review(1))[0]?.text, 'Keep note')
  assert.equal(reopened.of(review(2)).draft?.text, 'Keep draft')
  assert.equal(reopened.of(review(3)).opened, false)
  assert.equal(reopened.of(review(3 + KEPT_REVIEWS)).opened, true)
  assert.throws(() => assert.equal(reopened.notesOf(review(1)).length, 0))
})
