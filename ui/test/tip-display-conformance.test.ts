import assert from 'node:assert/strict'
import test from 'node:test'
import { TipSession } from '../src/features/discovery/session.ts'
import { observeTips } from '../src/features/discovery/observe.ts'

const drawing = { lesson: 'redraw' as const, key: 'revision-one', subject: 'drawing-one' }

test('routine completion and unrecognized dream nominations cannot introduce a lesson', () => {
  const routine = { scheduleId: 'email-follow-up', outcome: 'completed', body: 'Discovery: world' }
  const unknownDream = { scheduleId: 'dream', outcome: 'completed', body: 'Discovery: routine' }

  assert.deepEqual(observeTips({ screen: 'routines', reports: [routine, unknownDream] }), [])

  const knownDrawing = { screen: 'canvas', canvas: { open: true, kind: 'drawing' as const, revision: 1, url: null, title: null } }
  assert.deepEqual(observeTips({ ...knownDrawing, reports: [routine, unknownDream] }), observeTips(knownDrawing))
})

test('tips require actionable proof, drawing return and memory controls', () => {
  const broken = { screen: 'home', proof: 'broken-id' }
  assert.ok(!observeTips(broken).some(o => o.lesson === 'counterexample'))
  const traced = { ...broken, proofTraceLength: 2 }
  assert.ok(observeTips(traced).some(o => o.lesson === 'counterexample'))

  const canvas = { open: true, kind: 'drawing' as const, revision: 1, url: null, title: null }
  assert.ok(!observeTips({ screen: 'home', canvas }).some(o => o.lesson === 'canvas-return'))
  assert.ok(observeTips({ screen: 'home', canvas: { ...canvas, url: 'https://example.com/drawing' } }).some(o => o.lesson === 'canvas-return'))

  const memory = { screen: 'memory', memoryStamp: 'stamp' }
  assert.deepEqual(observeTips(memory), [])
  const local = [{ lesson: 'memory' as const, key: 'editable' }, { lesson: 'expiry' as const, key: 'editable' }]
  assert.deepEqual(observeTips({ ...memory, local }), local)
})

test('a visible tip outlasts its prerequisite without replaying after dismissal', () => {
  const session = new TipSession([], [])
  assert.equal(session.observe([drawing], true), drawing)
  assert.equal(session.observe([], true), drawing)
  session.end(drawing)
  assert.equal(session.observe([drawing], true), null)
})

test('a stale presentation cannot dismiss a new home’s card with the same local key', () => {
  const first = new TipSession([], [])
  const oldCard = first.observe([drawing], true)
  assert.ok(oldCard)
  const second = new TipSession([], [])
  const newCard = second.observe([{ ...drawing }], true)
  assert.ok(newCard)
  assert.deepEqual(newCard, oldCard)
  second.end(oldCard)
  assert.equal(second.current, newCard)
  second.end(newCard)
  assert.equal(second.current, null)
})

test('exposure alone is not independent evidence; homes do not share exposure', () => {
  const first = new TipSession([], [])
  const shown = first.observe([drawing], true)
  assert.ok(shown)
  first.end(shown)
  assert.ok(first.seen.has('redraw'))
  assert.equal(first.used.has('redraw'), false)
  assert.equal(first.observe([{ ...drawing, key: 'revision-two' }], true), null)
  const second = new TipSession([], [])
  assert.ok(second.observe([drawing], true))
})
