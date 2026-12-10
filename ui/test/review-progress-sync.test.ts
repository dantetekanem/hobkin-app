import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Review } from '#shared/review/types.ts'
import { shownPlaces } from '../src/features/review/state/cursor.ts'
import { readActiveReviewState, registerActiveReviewSession, subscribeActiveReviewState } from '../src/features/review/state/live-session.ts'
import { createReviewMemory, memoryStorage, reviewProgressReader } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const scope = 'host:/fixture'
const group = sample.story.find((step) => step.focus.length > 1 && step.focus.every((id) => sample.nodes.find((node) => node.id === id)?.kind === 'test'))!
const opening = sample.story[0]!
const raw = [opening, ...group.focus.map((id, i) => ({ ...group, id: `test-${i}`, focus: [id] })), { ...opening, id: 'outcome-after-tests' }]
const review = { ...sample, id: 'change:fixture:one', memoryScope: scope, story: raw }

test('folded steps persist their constituent ids and the exact visible cursor, including after reload', () => {
  const storage = memoryStorage(), memory = createReviewMemory(storage)
  const session = createSession(review, memory), stop = session.connect()
  try {
    const steps = session.getState().view.story
    assert.equal(steps.length, 3)
    assert.notEqual(steps[2]!.id, review.story[2]!.id, 'fixture distinguishes visible and raw cursors')
    session.getState().goTo(1)
    session.getState().goTo(2)
    const stable = review.story.map((step) => step.id)
    const restored = createReviewMemory(storage)
    assert.deepEqual(restored.getState().of(review).progress?.seen, stable)
    const reader = reviewProgressReader(restored, () => scope)
    assert.deepEqual(reader.readAllReviewProgress()[review.id], {
      reviewId: review.id, opened: true, revision: review.snapshot,
      currentStep: 3, totalSteps: 3, currentStepId: steps[2]!.id, reviewedStepIds: stable,
      seenNodeCount: session.getState().seen.size, savedNoteCount: 0,
    })
    const reopened = createSession(review, restored), disconnect = reopened.connect()
    try {
      assert.equal(reader.readAllReviewProgress()[review.id]!.currentStep, 1)
      assert.deepEqual(reader.readAllReviewProgress()[review.id]!.reviewedStepIds, stable)
      assert.equal(reopened.getState().story.seen.length, 3, 'the pager counts only visible steps')
    } finally { disconnect() }
  } finally { stop() }
})

test('mounting without any entrance animation records opening; progress and active listeners observe same-step changes', () => {
  const memory = createReviewMemory(), session = createSession(review, memory)
  const reader = reviewProgressReader(memory, () => scope)
  const progress = () => reader.readAllReviewProgress()[review.id]!
  const active = () => readActiveReviewState(review.id)!
  let progressEvents = 0, activeEvents = 0
  const stopProgress = reader.subscribeReviewProgress(() => { progressEvents++ })
  const stopActive = subscribeActiveReviewState(() => { activeEvents++ })
  const unregister = registerActiveReviewSession({reviewId: review.id, session, place: 'fixture', shown: shownPlaces(null)})
  // This is Stage's unconditional mount effect, including when reduced motion supplies no entrance/timer.
  const stop = session.connect()
  const verify = () => {
    const s = session.getState(), step = s.view.story[s.story.step]!
    assert.equal(active().opened, true); assert.equal(progress().opened, true)
    assert.equal(active().stepId, step.id); assert.equal(progress().currentStepId, step.id)
    assert.equal(active().step, s.story.step + 1); assert.equal(progress().currentStep, active().step)
    assert.deepEqual(active().reviewedStepIds, progress().reviewedStepIds)
    assert.deepEqual(active().stepIds, step.steps)
    assert.equal(active().seenNodeCount, s.seen.size); assert.equal(progress().seenNodeCount, s.seen.size)
    assert.equal(active().savedNoteCount, s.notes.length); assert.equal(progress().savedNoteCount, s.notes.length)
    assert.equal(active().revision, review.snapshot); assert.equal(progress().revision, review.snapshot)
  }
  const change = (run: () => void) => {
    const p = progressEvents, a = activeEvents
    run(); verify(); assert.ok(progressEvents > p); assert.ok(activeEvents > a)
  }
  try {
    verify(); assert.ok(progressEvents > 0); assert.deepEqual(progress().reviewedStepIds, [opening.id])
    change(() => session.getState().goTo(1))
    assert.deepEqual(progress().reviewedStepIds, [opening.id, ...raw.slice(1, -1).map((step) => step.id)])
    const on = progress().currentStep, seen = progress().seenNodeCount
    const unseen = review.nodes.find((n) => !session.getState().seen.has(n.id))!
    change(() => { assert.equal(session.getState().toggleSeen(unseen.id), true) })
    assert.equal(progress().currentStep, on); assert.equal(progress().seenNodeCount, seen + 1)
    session.getState().startNote('comment')
    memory.getState().setDraft(review, {intent:'comment', text:'Kept locally'})
    assert.equal(progress().savedNoteCount, 0)
    change(() => { assert.ok(session.getState().saveNote()) })
    assert.equal(progress().savedNoteCount, 1); assert.equal(progress().currentStep, on)
    const note = session.getState().notes[0]!
    memory.getState().editNote(review, note.id, {text:'An edit is not a second note.'})
    verify(); assert.equal(progress().savedNoteCount, 1)
    change(() => memory.getState().removeNote(review, note.id))
    assert.equal(progress().savedNoteCount, 0)
    const other = { ...review, id:'change:fixture:two' }
    memory.getState().markOpened(other)
    memory.getState().markOpened({ ...other, id:'change:elsewhere:hidden', memoryScope: `${scope}:other` } as Review)
    assert.deepEqual(Object.keys(reader.readAllReviewProgress()).sort(), [review.id, other.id])
  } finally { stopProgress(); stopActive(); unregister(); stop() }
})
