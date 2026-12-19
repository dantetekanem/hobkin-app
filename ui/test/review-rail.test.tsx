import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Review } from '#shared/review/types.ts'
import { TooltipProvider } from '../src/components/ui/tooltip.tsx'
import { pressKey } from '../src/features/review/keys.ts'
import { StageProvider } from '../src/features/review/state/context.tsx'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { Rail } from '../src/features/review/story/Rail.tsx'
import { createCameraRig } from '../src/features/review/story/rig.ts'
import { mountView } from './view-draws.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const effects = { panelKey: () => false, toggleSteps: () => {}, talk: () => {}, verdict: () => {}, proofKey: () => {} }

test('a long pager walks both ways without measuring its dots or remounting their buttons', async () => {
  const [opening, , , walk] = sample.story
  const review = { ...sample, story: Array.from({ length: 49 }, (_, index) => ({
    ...(index === 0 ? opening! : walk!), id: `pager-${index}`, title: `Position ${index + 1}`,
  })) }
  const session = createSession(review, createReviewMemory(memoryStorage()))
  const source = { async getReview() { return review }, async getFile() { throw new Error('No file expected') } }
  const stage = { session, source, camera: createCameraRig() }
  let reads = 0
  let restore: (() => void) | undefined
  let page: Awaited<ReturnType<typeof mountView>> | undefined
  try {
    page = await mountView(() => {
      if (!restore) {
        Object.assign(document, { documentElement: document.createElement('html') })
        const proto = window.HTMLElement.prototype
        const measure = proto.getBoundingClientRect
        proto.getBoundingClientRect = function (this: HTMLElement) {
          if (this.closest('ol')) reads++
          return measure.call(this)
        }
        const { addEventListener, removeEventListener } = window
        window.addEventListener ??= () => {}
        window.removeEventListener ??= () => {}
        restore = () => {
          window.addEventListener = addEventListener
          window.removeEventListener = removeEventListener
          proto.getBoundingClientRect = measure
        }
      }
      return <StageProvider value={stage}><TooltipProvider><Rail /></TooltipProvider></StageProvider>
    }, true)
    const dots = page.container.querySelector('ol')!
    const buttons = dots.querySelectorAll('button')
    const label = page.container.querySelector('[aria-live="polite"]')!
    const next = page.container.querySelector('button[aria-label="Next step"]')!
    const previous = page.container.querySelector('button[aria-label="Previous step"]')!
    assert.equal(buttons.length, 49)
    assert.equal(buttons[0]?.getAttribute('aria-label'), `Step 1: ${review.change.title}`)
    assert.equal(buttons[48]?.getAttribute('aria-label'), 'Step 49: Position 49')
    assert.equal(previous.disabled, true)
    assert.equal(next.disabled, false)

    const travel = async (key: string, index: number) => {
      await page!.change(() => assert.equal(pressKey(session.getState(), { key, shift: false, alt: false }, effects), true))
      assert.equal(dots.querySelector('[aria-current="step"]'), buttons[index])
      assert.equal(label.textContent, `Step ${index + 1} of 49`)
    }
    reads = 0
    for (const index of [1, 2, 3, 4, 5, 6]) await travel('ArrowRight', index)
    for (const index of [5, 4, 3, 2, 1, 0]) await travel('ArrowLeft', index)
    assert.equal(reads, 0, `arrow travel measured the dots ${reads} times`)
    for (const [index, button] of dots.querySelectorAll('button').entries()) assert.equal(button, buttons[index])
    assert.equal(buttons.filter((button) => String(button.getAttribute('data-seen')) === 'true').length, 7)

    const marker = () => dots.querySelector('li[aria-hidden]')!
    const target = () => {
      const { style } = marker()
      assert.ok('transform' in style)
      return style.transform
    }
    const indicator = marker()
    const start = target()
    await travel('ArrowRight', 1)
    const forward = target()
    assert.notEqual(forward, start)
    await travel('ArrowRight', 2)
    assert.notEqual(target(), forward)
    await travel('ArrowLeft', 1)
    assert.equal(target(), forward)
    assert.equal(marker(), indicator)

    await page.change(() => buttons[48]!.click())
    assert.equal(dots.querySelector('[aria-current="step"]'), buttons[48])
    assert.equal(next.disabled, true)
    assert.equal(previous.disabled, false)
    await page.change(() => previous.click())
    assert.equal(dots.querySelector('[aria-current="step"]'), buttons[47])

    await page.change(() => session.getState().focusOn(sample.nodes.find((node) => node.title === 'CHANGELOG.md')!.id))
    assert.equal(label.textContent, 'Back to step 48')
    assert.equal(dots.querySelector('[aria-current="step"]'), null)
    await page.change(() => label.querySelector('button')!.click())
    assert.equal(dots.querySelector('[aria-current="step"]'), buttons[47])
  } finally {
    try { await page?.unmount() } finally { restore?.() }
  }
})
