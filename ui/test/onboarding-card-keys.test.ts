import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { createElement as h, type ComponentProps } from 'react'
import { NO_PICKS } from '../src/features/onboarding/cards.ts'
import type { CardButton } from '../src/features/onboarding/RoutineCard.tsx'
import { sampleGoalCards } from '../src/features/onboarding/sample-cards.ts'
import { mountView, passing, readViews } from './view-draws.ts'

// Mount both cards components and their real controls. The harness uses plain nodes instead of an animation engine.
const motionNode = <Tag extends 'div' | 'dl' | 'form'>(tag: Tag) =>
  ({ initial: _initial, animate: _animate, exit: _exit, transition: _transition, ...props }: ComponentProps<Tag> & {
    initial?: unknown; animate?: unknown; exit?: unknown; transition?: unknown
  }) => h(tag, props)
readViews({
  'motion/react': { motion: { div: motionNode('div'), dl: motionNode('dl'), form: motionNode('form') }, AnimatePresence: passing },
})
const { CardsScreen } = await import('../src/features/onboarding/CardsScreen.tsx')
const [group] = sampleGoalCards(['job'])
assert.ok(group)

let view: Awaited<ReturnType<typeof mountView>>
let backs: number
let picks: number
async function start(wide = false) {
  backs = 0
  picks = 0
  view = await mountView(() => h(CardsScreen, {
    group, picks: NO_PICKS, onPicks: () => { picks++ }, work: false, wide, still: false,
    area: { top: 0, left: 0, width: wide ? 750 : 480, height: 480 }, onDone() {}, onBack: () => { backs++ },
  }), true)
}
afterEach(async () => { await view?.unmount() })

function button(card: number, name: CardButton) {
  const target = view.container.querySelector(`[data-card="${card}"] [data-card-button="${name}"]`)
  assert.ok(target, `card ${card} has a ${name} button`)
  return target
}

function expectFocus(card: number, name: CardButton) {
  const target = button(card, name)
  assert.ok(!target.closest('[inert]'), `card ${card} ${name} is not inert`)
  assert.ok(Object.is(document.activeElement, target), `card ${card} ${name} has the keyboard`)
  assert.equal(target.parentElement?.closest('[data-suggestion-in-view]')?.getAttribute('data-suggestion-in-view'), 'true')
}

async function press(key: string, detail?: Partial<KeyboardEvent>) {
  const active = view.container.querySelectorAll('input, textarea, button').find(node => Object.is(node, document.activeElement))
  assert.ok(active, 'a control on the cards has the keyboard')
  await view.change(() => active.press(key, detail))
}

test('a narrow row hands the same button across cards, including back to an inert card', async () => {
  await start()
  expectFocus(0, 'keep')
  button(0, 'drop').focus()
  await press('ArrowRight')
  expectFocus(1, 'drop')
  assert.ok(button(0, 'drop').closest('[inert]'))
  await press('ArrowRight')
  expectFocus(2, 'drop')
  await press('ArrowRight')
  expectFocus(2, 'drop')
  await press('ArrowLeft')
  expectFocus(1, 'drop')
  await press('ArrowLeft')
  expectFocus(0, 'drop')
  await press('ArrowRight')
  expectFocus(1, 'drop')
  assert.equal(picks, 0)
  assert.equal(backs, 0)
})

test('a wide row keeps both visible cards reachable and shifts only to bring in the next card', async () => {
  await start(true)
  button(0, 'change').focus()
  await press('ArrowRight')
  expectFocus(1, 'change')
  assert.equal(button(0, 'change').closest('[inert]'), null)
  await press('ArrowRight')
  expectFocus(2, 'change')
  assert.ok(button(0, 'change').closest('[inert]'))
  await press('ArrowLeft')
  expectFocus(1, 'change')
  assert.ok(button(0, 'change').closest('[inert]'))
  await press('ArrowLeft')
  expectFocus(0, 'change')
})

test('Change keeps arrows in a field, Escape restores Change, and WebKit arrows then move cards', async () => {
  await start()
  await view.change(() => button(0, 'change').click())
  const field = view.container.querySelector('input')
  assert.ok(field && Object.is(field, document.activeElement))
  // Supply the caret and focus event that the harness's plain input node does not provide.
  Object.assign(field, { selectionStart: 0, selectionEnd: 0, type: 'text' })
  await view.change(() => field.focusIn())
  await press('ArrowRight')
  await press('\uF703')
  assert.ok(Object.is(field, document.activeElement), 'both arrows are still for the field')
  await press('Escape')
  expectFocus(0, 'change')
  assert.equal(backs, 0)
  await press('\uF703')
  expectFocus(1, 'change')
  await press('Unidentified', { code: 'ArrowLeft' })
  expectFocus(0, 'change')
  await press('Escape')
  assert.equal(backs, 1)
})

test('opening More focuses the first extra card when it is mounted, then arrows return to the starters', async () => {
  await start()
  const more = view.container.querySelector('[data-suggestions-action="more"]')
  assert.ok(more)
  more.focus()
  // A frame has not run yet; the new button should own the next key as soon as React commits it.
  const before = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame')
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: () => 1 })
  try {
    await view.change(() => more.click())
    assert.equal(view.container.querySelector('[data-suggestions-action="more"]'), null)
    expectFocus(3, 'keep')
  } finally {
    if (before) Object.defineProperty(globalThis, 'requestAnimationFrame', before)
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
  }
  await press('ArrowLeft')
  expectFocus(2, 'keep')
})
