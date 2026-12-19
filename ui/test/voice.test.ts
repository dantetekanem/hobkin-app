import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Review } from '#shared/review/types.ts'
import { resolveKey, type KeyContext } from '../src/app/key-map.ts'
import { shownPlaces } from '../src/features/review/state/cursor.ts'
import {
  applyVoiceReviewCursor,
  isDuplicateVoiceCursor,
  readActiveReviewState,
  registerActiveReviewSession,
  resetActiveReviewSessionForTest,
  subscribeActiveReviewState,
} from '../src/features/review/state/live-session.ts'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { downsampleToPcm16, pcm16BytesToFloat32, pcm16Rms } from '../src/features/voice/audio.ts'

const baseContext: KeyContext = {
  zone: 'input',
  messageEmpty: true,
  screens: ['home', 'work'],
  screen: 'home',
  inOverlay: false,
  veilOpen: false,
  asking: false,
  outOfMenu: [],
}

test('Ctrl+Cmd+E toggles voice mode from anywhere and ignores repeats or partial modifiers', () => {
  assert.deepEqual(resolveKey({ key: 'e', code: 'KeyE', ctrl: true, meta: true }, baseContext), { do: 'toggle-voice' })
  assert.deepEqual(resolveKey({ key: 'e', code: 'KeyE', ctrl: true, meta: true }, { ...baseContext, inOverlay: true }), { do: 'toggle-voice' })
  assert.equal(resolveKey({ key: 'e', code: 'KeyE', ctrl: true, meta: true, repeat: true }, baseContext), null)
  assert.equal(resolveKey({ key: 'e', code: 'KeyE', ctrl: true, meta: false }, baseContext), null)
  assert.equal(resolveKey({ key: 'e', code: 'KeyE', ctrl: false, meta: true }, baseContext), null)
  assert.equal(resolveKey({ key: 'e', code: 'KeyE', ctrl: true, meta: true, shift: true }, baseContext), null)
})

test('Ctrl+Cmd+V dictates into the main draft or one agent, including beside its canvas, without taking paste or repeats', () => {
  const context: KeyContext = { ...baseContext, screen: 'agent', zone: 'canvas' }
  const chord = { key: 'v', code: 'KeyV', ctrl: true, meta: true }
  const composer = { ...context, agentComposer: true, typing: true }
  for (const place of [baseContext, context, composer, { ...context, sharing: true }, { ...composer, sharing: true }]) {
    assert.deepEqual(resolveKey(chord, place), { do: 'toggle-dictation' })
    assert.deepEqual(resolveKey({ ...chord, shift: true }, place), { do: 'toggle-dictation-screen' })
  }
  for (const patch of [{ repeat: true }, { ctrl: false }, { meta: false }, { alt: true }, { alt: true, shift: true }]) {
    assert.equal(resolveKey({ ...chord, ...patch }, context), null)
  }
  for (const other of [{ ...context, typing: true }, { ...context, veilOpen: true }, { ...context, inOverlay: true }]) {
    assert.equal(resolveKey(chord, other), null)
    assert.deepEqual(resolveKey(chord, { ...other, dictating: true }), { do: 'toggle-dictation' }, 'stop remains available off the original screen')
  }
  assert.equal(resolveKey({ ...chord, repeat: true }, { ...context, dictating: true }), null)
})

test('downsampleToPcm16 and pcm16BytesToFloat32 clamp and round-trip cleanly', () => {
  const input = new Float32Array(480) // 10ms at 48kHz
  for (let i = 0; i < input.length; i++) {
    input[i] = Math.sin((i / input.length) * Math.PI * 2) * 1.2 // intentionally slightly > 1 to test clamping
  }
  const pcm = downsampleToPcm16(input, 48_000, 16_000)
  assert.equal(pcm.byteLength, 160 * 2)
  const decoded = pcm16BytesToFloat32(pcm)
  assert.equal(decoded.length, 160)
  for (let i = 0; i < decoded.length; i++) {
    assert.ok(decoded[i]! >= -1 && decoded[i]! <= 1)
  }
})

test('pcm16Rms measures silence vs active speech amplitude cleanly for barge-in detection', () => {
  const silent = new Int16Array(640).buffer
  assert.equal(pcm16Rms(silent), 0)

  const loud = new Int16Array(640)
  for (let i = 0; i < loud.length; i++) loud[i] = Math.round(Math.sin(i * 0.2) * 10_000)
  const rms = pcm16Rms(loud.buffer)
  assert.ok(rms > 0.15 && rms < 0.3, `expected speech RMS ~0.21, got ${rms}`)
})

const sampleReview = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review

test('applyVoiceReviewCursor drives Review SessionStore synchronously like keyboard keys and syncs manual moves', () => {
  resetActiveReviewSessionForTest()
  const memory = createReviewMemory(memoryStorage(), { every: 0 })
  const session = createSession(sampleReview, memory)
  const shown = shownPlaces(null)
  const place = `sample:${sampleReview.id}`

  let notifications = 0
  const unsubState = subscribeActiveReviewState(() => {
    notifications += 1
  })
  const unregister = registerActiveReviewSession({ reviewId: sampleReview.id, session, place, shown })

  try {
    const initial = readActiveReviewState(sampleReview.id)
    assert.ok(initial)
    assert.equal(initial.step, 1)
    assert.equal(initial.totalSteps, session.getState().view.story.length)
    assert.equal(initial.stepOrder?.length, initial.totalSteps)

    // Voice delta: 1 moves instantaneously like pressing ArrowRight.
    const movedNext = applyVoiceReviewCursor({ type: 'reviewCursor', reviewId: sampleReview.id, delta: 1, step: 2, rawStep: 2, at: 5_000 })
    assert.equal(movedNext, true)
    assert.equal(session.getState().story.step, 1)
    assert.equal(readActiveReviewState(sampleReview.id)?.step, 2)
    assert.equal(shown.shown(place), 5_000)

    // Matching polled cursor within the dedupe window is ignored; a distinct agent cursor still passes through.
    assert.equal(isDuplicateVoiceCursor(place, { step: 2, at: 5_050 }), true)
    assert.equal(isDuplicateVoiceCursor(place, { step: 4, at: 5_060 }), false)

    // Voice jump to code node + open/close code + whole graph.
    const codeNode = sampleReview.nodes.find((n) => n.anchors.length > 0)!
    applyVoiceReviewCursor({ type: 'reviewCursor', reviewId: sampleReview.id, node: codeNode.id, showCode: true, at: 5_100 })
    assert.equal(session.getState().code, codeNode.id)
    applyVoiceReviewCursor({ type: 'reviewCursor', reviewId: sampleReview.id, showCode: false, at: 5_150 })
    assert.equal(session.getState().code, null)
    applyVoiceReviewCursor({ type: 'reviewCursor', reviewId: sampleReview.id, wholeGraph: true, at: 5_200 })
    assert.equal(session.getState().story.whole, true)

    // Manual keyboard move notifies voice context subscribers; hover does not spam them.
    const beforeKeyboard = notifications
    session.getState().goTo(2)
    assert.ok(notifications > beforeKeyboard, 'keyboard step change must notify voice context subscribers')
    assert.equal(readActiveReviewState(sampleReview.id)?.step, 3)

    const beforeHover = notifications
    session.getState().hoverOn(codeNode.id)
    assert.equal(notifications, beforeHover, 'pointer hover must not spam voice context updates')
  } finally {
    unregister()
    unsubState()
    resetActiveReviewSessionForTest()
  }
})

test('applyVoiceReviewCursor queues a move before Stage mounts and applies it on registration', () => {
  resetActiveReviewSessionForTest()
  const memory = createReviewMemory(memoryStorage(), { every: 0 })
  const session = createSession(sampleReview, memory)
  const shown = shownPlaces(null)
  const place = `sample:${sampleReview.id}`

  const appliedEarly = applyVoiceReviewCursor({ type: 'reviewCursor', reviewId: sampleReview.id, step: 3, rawStep: 3, at: 9_000 })
  assert.equal(appliedEarly, false)

  const unregister = registerActiveReviewSession({ reviewId: sampleReview.id, session, place, shown })
  try {
    assert.equal(session.getState().story.step, 2)
    assert.equal(readActiveReviewState(sampleReview.id)?.step, 3)
  } finally {
    unregister()
    resetActiveReviewSessionForTest()
  }
})
