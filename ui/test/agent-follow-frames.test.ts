import assert from 'node:assert/strict'

import { mock, test } from 'node:test'



const { createElement, useState } = await import('react')

const ignore = () => {}
Object.assign(globalThis, { window: { addEventListener: ignore, removeEventListener: ignore } })
/** The page's ResizeObserver: once a frame, after the page has laid it out, it tells what changed size. */
const observers = new Set<() => void>()
Object.assign(globalThis, {
  ResizeObserver: class {
    readonly callback: () => void
    constructor(callback: () => void) { this.callback = callback; observers.add(callback) }
    observe() {}
    disconnect() { observers.delete(this.callback) }
  },
})
const frame = () => observers.forEach((callback) => callback())

let clock = 0
mock.method(performance, 'now', () => clock)

const { mountCounting } = await import('./render-count.ts')
const { useFollow, holdMountedReading } = await import('../src/features/agent-activity/use-follow.ts')

/** The transcript's box, which counts every scroll asked of it and how. Its list of steps is `page.list` tall. */
const page = { list: 2000, box: 600 }
const scrolls = { writes: 0, smooth: 0, layoutReads: 0 }
const scroller = {
  dataset: {} as Record<string,string>,
  scrollTop: 0,
  scrollLeft: 0,
  get scrollHeight() {
    return page.list
  },
  get clientHeight() {
    return page.box
  },
  scrollTo({ top = 0, behavior = 'auto' }: ScrollToOptions) {
    scrolls.writes += 1
    // A smooth scroll has only begun when the call returns.
    if (behavior === 'smooth') scrolls.smooth += 1
    else scroller.scrollTop = Math.max(0, Math.min(top, page.list - page.box))
  },
  scrollBy: ignore,
  getBoundingClientRect: () => ({ top: 0 }),
  addEventListener: ignore,
  removeEventListener: ignore,
}
const list = {
  getBoundingClientRect: () => {
    scrolls.layoutReads += 1
    return { top: 0 }
  },
  addEventListener: ignore,
  removeEventListener: ignore,
}

let addStep = () => {}
let jump = () => {}
let onScroll = () => {}
/** An agent's exchange as the screens draw it: a list of steps that grows, followed by the hook. */
function Exchange() {
  const [, setSteps] = useState(0)
  addStep = () => setSteps((count) => count + 1)
  const scroll = useFollow()
  jump = scroll.jumpToLatest
  onScroll = scroll.onScroll
  scroll.scroller.current = scroller as never
  scroll.content.current = list as never
  return null
}

test('ten updates inside one frame scroll the view to the end once, at once, and read no layout while drawing', async () => {
  const exchange = await mountCounting(() => createElement(Exchange))
  assert.equal(scroller.scrollTop, page.list - page.box, 'it opens at the newest step')
  // Well past the opening, when a step used to be followed with a glide.
  clock += 5_000
  Object.assign(scrolls, { writes: 0, smooth: 0, layoutReads: 0 })

  for (let index = 0; index < 10; index++) {
    page.list += 50
    await exchange.change(() => addStep())
  }
  frame()

  assert.deepEqual(scrolls, { writes: 1, smooth: 0, layoutReads: 0 })
  assert.equal(scroller.scrollTop, page.list - page.box, 'at the end')
  await exchange.unmount()
})

test('a fast scroll back to the end publishes each follow change once, even through elastic overscroll', async () => {
  const writes: string[] = []
  const original = scroller.dataset
  scroller.dataset = new Proxy(original, {
    set(target, key, value) {
      if (key === 'agentFollowing') writes.push(value)
      return Reflect.set(target, key, value)
    },
  })
  const exchange = await mountCounting(() => createElement(Exchange))
  try {
    await exchange.change(() => holdMountedReading(scroller as never))
    const end = page.list - page.box
    // Approach the end, pass it and spring back, as in the recorded Mac scroll.
    for (const gap of [340, 150, 70, -4, -30, -40, -61, -30, 0]) {
      scroller.scrollTop = end - gap
      await exchange.change(onScroll)
      assert.equal(scroller.scrollTop, end - gap)
    }
    assert.deepEqual(writes, ['true', 'false', 'true'])
  } finally {
    await exchange.unmount()
    scroller.dataset = original
  }
})

test('mounted native reading hold and newest action stay at the exact position until following resumes', async () => {
  const exchange = await mountCounting(() => createElement(Exchange))
  try {
    assert.equal(scroller.dataset.agentFollowing, 'true')
    await exchange.change(() => { holdMountedReading(scroller as never); scroller.scrollTop = 400 })
    assert.equal(scroller.dataset.agentFollowing, 'false')
    page.list += 100
    frame()
    assert.equal(scroller.scrollTop, 400)
    await exchange.change(jump)
    assert.equal(scroller.dataset.agentFollowing, 'true')
    assert.equal(scroller.scrollTop, page.list - page.box)
  } finally { await exchange.unmount() }
})
