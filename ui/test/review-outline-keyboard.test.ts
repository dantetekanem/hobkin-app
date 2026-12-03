import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { pressKey } from '../src/features/review/keys.ts'
import { useAskedFocus } from '../src/features/review/outline/asked-focus.ts'
import { largeReview } from '../src/features/review/sample/large.ts'
import { createReviewMemory } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { mountCounting } from './render-count.ts'

const keys = { panelKey: () => false, toggleSteps: () => {}, verdict: () => {}, proofKey: () => {} }

test('each L asks for the keyboard in the outline, and a review in Focus opens without asking', () => {
  const session = createSession(largeReview().review, createReviewMemory())
  const asked = () => session.getState().outlineAsked
  const pressL = () => pressKey(session.getState(), { key: 'l', shift: false, alt: false }, keys)
  assert.equal(asked(), 0, 'a review in Focus opens with the outline tucked, the keyboard in the review')
  assert.equal(pressL(), true)
  assert.equal(asked(), 1)
  // L never tucks it: Escape and a row chosen do. Pressed again, it asks again.
  pressL()
  assert.equal(asked(), 2)
})

test("the outline's filter takes the keyboard for each ask, when the press is what mounts it, and not when the pointer brings it out again", async () => {
  // The outline's body is drawn only while it is out: L and its mount come together. The asks already answered are
  // the outline's to keep, since it outlives its body.
  const field = { focused: 0, focus() { this.focused += 1 } }
  const handled = { current: 0 }
  let asked = 1
  const Body = () => {
    useAskedFocus(asked, () => field, handled)
    return null
  }
  const mounted = await mountCounting(() => createElement(Body))
  assert.equal(field.focused, 1, 'the filter takes the keyboard as the body mounts, so typed letters never reach the review')
  await mounted.change(() => {})
  assert.equal(field.focused, 1, 'drawing again without a new ask takes nothing')
  await mounted.unmount()

  // Tucked, then out again under the pointer with no new ask: the keyboard stays in the review.
  const peeked = await mountCounting(() => createElement(Body))
  assert.equal(field.focused, 1)
  await peeked.unmount()

  asked = 2
  const again = await mountCounting(() => createElement(Body))
  assert.equal(field.focused, 2)
  await again.unmount()
})
