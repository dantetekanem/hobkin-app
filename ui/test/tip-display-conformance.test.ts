import assert from 'node:assert/strict'
import test from 'node:test'
import { TipSession } from '../src/features/discovery/session.ts'

const drawing = { lesson: 'redraw' as const, key: 'revision-one', subject: 'drawing-one' }

test('a quiet observation is spent when its prerequisite disappears', () => {
  const session = new TipSession([], [])
  assert.ok(session.observe([drawing], true))
  assert.equal(session.observe([], true), null)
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
