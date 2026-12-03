import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Review } from '#shared/review/types.ts'
import { pressKey } from '../src/features/review/keys.ts'
import { PEEK_MS, peekNext, peekReach, peekTimer, TUCKED, type Peek, type PeekEvent } from '../src/features/review/outline/peek.ts'
import { largeReview } from '../src/features/review/sample/large.ts'
import { createReviewMemory } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const large = largeReview().review
const keys = { panelKey: () => false, toggleSteps: () => {}, verdict: () => {}, proofKey: () => {} }

/** The outline after these events, as the pointer, the keys and the timers send them, from a review just opened. */
const play = (...events: PeekEvent[]): Peek => events.reduce((peek, event) => peekNext(peek, event), TUCKED)

test('a review opens with the outline tucked behind the panel, 15 pixels of its edge in view, a Focus review too, and one left for another page comes back tucked', () => {
  assert.deepEqual(TUCKED, { at: 'tucked', pointer: false, keyboard: false })
  assert.equal(peekReach('tucked'), 15)
  // The camera never counts room for it: the session no longer says it takes any, a large review in Focus neither.
  assert.equal(createSession(sample, createReviewMemory()).getState().outline, false)
  const memory = createReviewMemory()
  const first = createSession(large, memory)
  assert.equal(first.getState().outline, false)
  pressKey(first.getState(), { key: 'l', shift: false, alt: false }, keys)
  assert.equal(createSession(large, memory, first.getState().placeNow()).getState().outline, false)
})

test('the pointer on the edge slides the card out 24 pixels more at once, and resting there 1.2 seconds brings it out whole', () => {
  const hinted = play('enter')
  assert.deepEqual(hinted, { at: 'hinted', pointer: true, keyboard: false })
  assert.equal(peekReach('hinted') - peekReach('tucked'), 24)
  assert.equal(PEEK_MS.out, 1200)
  assert.equal(peekTimer(hinted), PEEK_MS.out)
  const out = peekNext(hinted, 'timer')
  assert.equal(out.at, 'out')
  assert.equal(peekReach('out'), 282, 'out whole: its 272 pixels, 10 clear of the panel')
  assert.equal(peekTimer(out), null, 'out under the pointer, it stays')
})

test('the pointer off the card 0.4 seconds tucks it, and coming back sooner keeps it out', () => {
  const left = play('enter', 'timer', 'leave')
  assert.equal(PEEK_MS.tuck, 400)
  assert.equal(peekTimer(left), PEEK_MS.tuck)
  assert.deepEqual(peekNext(left, 'timer'), TUCKED)
  const back = peekNext(left, 'enter')
  assert.deepEqual([back.at, peekTimer(back)], ['out', null])
  // Brushed past before it came out, it goes back the same way and never comes out.
  const brushed = play('enter', 'leave')
  assert.equal(peekTimer(brushed), PEEK_MS.tuck)
  assert.deepEqual(peekNext(brushed, 'timer'), TUCKED)
})

test('a click on the edge brings it out at once, and choosing a row tucks it', () => {
  assert.equal(play('click').at, 'out')
  assert.equal(play('enter', 'click').at, 'out')
  assert.equal(play('enter', 'click', 'choose').at, 'tucked')
})

test('L brings it out with the keyboard in its filter, where the pointer leaving does not tuck it; Escape or a row chosen tucks it', () => {
  const held = play('key')
  assert.deepEqual(held, { at: 'out', pointer: false, keyboard: true })
  assert.equal(peekTimer(held), null)
  assert.equal(peekTimer(play('key', 'enter', 'leave')), null)
  assert.deepEqual(play('key', 'escape'), TUCKED)
  assert.deepEqual(play('key', 'choose'), TUCKED)
  // Out by the pointer, L puts the keyboard in it, and holds it out the same way.
  const peeked = play('enter', 'timer', 'key', 'leave')
  assert.deepEqual([peeked.at, peeked.keyboard, peekTimer(peeked)], ['out', true, null])
})

test('the keyboard in the filter holds the card out, and once it leaves another way than Escape the pointer decides', () => {
  const typing = play('enter', 'timer', 'focus', 'leave')
  assert.equal(peekTimer(typing), null)
  const left = peekNext(typing, 'blur')
  assert.equal(peekTimer(left), PEEK_MS.tuck)
  assert.equal(peekNext(left, 'timer').at, 'tucked')
  assert.equal(peekTimer(play('key', 'enter', 'blur')), null, 'under the pointer it stays out')
  assert.deepEqual(play('focus'), TUCKED, 'a tucked card has nothing to hold the keyboard')
})
