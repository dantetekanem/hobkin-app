import assert from 'node:assert/strict'
import { mock } from 'bun:test'
import { after, test } from 'node:test'
import { createElement, useState, type ReactNode } from 'react'
import type { AgentTask } from '../src/features/agent-activity/tasks.ts'
import { mountView, passing, readViews } from './view-draws.ts'

// Keep real HTML elements for motion.button / motion.div / motion.ol / motion.li / motion.span so refs,
// DOM containment, and click handlers behave as they do in the real window.
const MOTION_PROPS = new Set(['initial', 'animate', 'exit', 'transition', 'variants', 'whileTap', 'layout', 'layoutId', 'layoutScroll'])
const motionCache = new Map<string, (props: Record<string, unknown> & { children?: ReactNode }) => ReactNode>()
const domMotion = new Proxy(
  {},
  {
    get: (_, tag: string) => {
      let component = motionCache.get(tag)
      if (!component) {
        component = function MotionElement({ children, ...rest }: Record<string, unknown> & { children?: ReactNode }) {
          const props: Record<string, unknown> = {}
          for (const [key, value] of Object.entries(rest)) {
            if (!MOTION_PROPS.has(key)) props[key] = value
          }
          return createElement(tag, props, children)
        }
        motionCache.set(tag, component)
      }
      return component
    },
  },
)

readViews({
  'motion/react': { AnimatePresence: passing, motion: domMotion, useIsPresent: () => true },
})

const { useDrop } = await import('../src/features/agent-activity/drop.ts')
const { Tasks } = await import('../src/features/agent-activity/TaskList.tsx')
const { FoldLine } = await import('../src/features/teams/FoldLine.tsx')

const TASKS: readonly AgentTask[] = [
  { id: '1', title: 'Check diff', state: 'done', order: 0 },
  { id: '2', title: 'Run tests', state: 'now', order: 1, description: 'Verify click outside closes' },
]

interface FakeNode {
  tagName: string
  attributes: Record<string, string>
  childNodes: FakeNode[]
  parentNode: FakeNode | null
  scrollTop: number
  click(): void
  focus(): void
  getAttribute(name: string): string | null
  querySelector(selector: string): FakeNode | null
  querySelectorAll(selector: string): FakeNode[]
  contains(node: FakeNode): boolean
}

type PointerListener = (event: { target: unknown; currentTarget: unknown }) => void

/** Mounts a tree with real document capture pointerdown listeners and ResizeObserver support. */
async function mountWithPointer(tree: () => ReactNode, taskLayout?: { listHeight: number; rowHeight: number }) {
  const beforeResizeObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver')
  const beforeAdd = Object.getOwnPropertyDescriptor(globalThis, 'addEventListener')
  const beforeRemove = Object.getOwnPropertyDescriptor(globalThis, 'removeEventListener')
  const beforeInnerHeight = Object.getOwnPropertyDescriptor(globalThis, 'innerHeight')
  const beforeMatchMedia = Object.getOwnPropertyDescriptor(globalThis, 'matchMedia')

  class FakeResizeObserver {
    observe() {}
    disconnect() {}
  }
  Object.defineProperty(globalThis, 'ResizeObserver', { configurable: true, value: FakeResizeObserver })
  Object.defineProperty(globalThis, 'addEventListener', { configurable: true, value: () => {} })
  Object.defineProperty(globalThis, 'removeEventListener', { configurable: true, value: () => {} })
  Object.defineProperty(globalThis, 'innerHeight', { configurable: true, value: 800 })
  Object.defineProperty(globalThis, 'matchMedia', {
    configurable: true,
    value: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
  })

  const captureListeners = new Map<string, Set<PointerListener>>()
  const view = await mountView(() => {
    const doc = globalThis.document as unknown as {
      addEventListener: (type: string, fn: PointerListener, capture?: boolean) => void
      removeEventListener: (type: string, fn: PointerListener, capture?: boolean) => void
      getElementById: (id: string) => FakeNode | null
      querySelector: (selector: string) => FakeNode | null
      createElement: (tag: string) => FakeNode
    }
    if (!Object.hasOwn(doc, '__wired')) {
      const create = doc.createElement
      Object.assign(doc, {
        createElement(tag: string) {
          const node = create(tag)
          if (taskLayout && tag === 'ol') {
            Object.defineProperties(node, {
              clientHeight: { value: taskLayout.listHeight },
              scrollHeight: { get: () => node.childNodes.length * taskLayout.rowHeight },
            })
          }
          if (taskLayout && tag === 'li') {
            Object.defineProperties(node, {
              offsetTop: { get: () => (node.parentNode?.childNodes.indexOf(node) ?? 0) * taskLayout.rowHeight },
              offsetHeight: { value: taskLayout.rowHeight },
            })
          }
          return node
        },
        __wired: true,
        addEventListener(type: string, fn: PointerListener, capture?: boolean) {
          if (!capture) return
          let set = captureListeners.get(type)
          if (!set) {
            set = new Set()
            captureListeners.set(type, set)
          }
          set.add(fn)
        },
        removeEventListener(type: string, fn: PointerListener, capture?: boolean) {
          if (!capture) return
          captureListeners.get(type)?.delete(fn)
        },
        querySelector: () => null,
      })
    }
    return tree()
  }, true)

  const doc = globalThis.document as unknown as { getElementById: (id: string) => FakeNode | null; activeElement?: FakeNode | null }
  const container = view.container as unknown as FakeNode
  doc.getElementById = (id: string) => container.querySelector(`[id="${id}"]`)

  const pointerDown = async (target: FakeNode) => {
    await view.change(() => {
      for (const listener of [...(captureListeners.get('pointerdown') ?? [])]) {
        listener({ target, currentTarget: doc })
      }
    })
  }

  const pressAndClick = async (target: FakeNode) => {
    await pointerDown(target)
    await view.change(() => target.click())
  }

  return {
    container,
    doc,
    pointerDown,
    pressAndClick,
    change: view.change,
    pointerListenerCount: () => captureListeners.get('pointerdown')?.size ?? 0,
    async unmount() {
      await view.unmount()
      useDrop.setState({ open: null })
      const restore = (name: string, descriptor: PropertyDescriptor | undefined) => {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor)
        else Reflect.deleteProperty(globalThis, name)
      }
      restore('ResizeObserver', beforeResizeObserver)
      restore('addEventListener', beforeAdd)
      restore('removeEventListener', beforeRemove)
      restore('innerHeight', beforeInnerHeight)
      restore('matchMedia', beforeMatchMedia)
    },
  }
}

function SchedulesFixture() {
  return createElement(FoldLine, {
    drop: 'schedules',
    faces: [{ key: 'dot', face: createElement('span', null, '•') }],
    count: '1 schedule',
    summary: '1 schedule',
    live: false,
    hue: 42,
    list: {
      title: 'Schedules',
      counts: '1 waiting',
      label: 'Schedules',
      rows: createElement('li', { 'data-schedule-row': '' }, createElement('button', { type: 'button', 'data-row-action': '' }, 'Run now')),
    },
  })
}

after(() => {
  useDrop.setState({ open: null })
  mock.restore()
})

const expanded = (node: FakeNode) => String(node.getAttribute('aria-expanded'))

test('Tasks closes on clicking outside, stays open on clicks inside, and toggles cleanly on its own pill', async () => {
  useDrop.setState({ open: null })
  const view = await mountWithPointer(() =>
    createElement(
      'div',
      null,
      createElement('div', { 'data-outside': '' }, 'Transcript'),
      createElement(Tasks, { tasks: TASKS, hue: 42 }),
    ),
  )
  try {
    const outside = view.container.querySelector('[data-outside]')!
    const trigger = view.container.querySelector('button[aria-expanded]')!
    assert.equal(expanded(trigger), 'false')
    assert.equal(view.pointerListenerCount(), 0)

    await view.pressAndClick(trigger)
    assert.equal(useDrop.getState().open, 'tasks')
    assert.equal(expanded(trigger), 'true')
    const panel = view.container.querySelector('[data-task-panel]')!
    assert.ok(panel)
    assert.equal(view.pointerListenerCount(), 1)

    // Clicking inside the open panel keeps it open.
    const item = panel.querySelector('li')!
    await view.pointerDown(item)
    assert.equal(useDrop.getState().open, 'tasks')
    assert.equal(expanded(trigger), 'true')

    // Clicking outside closes it and removes the listener without stealing focus back to the trigger.
    view.doc.activeElement = outside
    await view.pointerDown(outside)
    assert.equal(useDrop.getState().open, null)
    assert.equal(expanded(trigger), 'false')
    assert.equal(view.doc.activeElement, outside)
    assert.equal(view.pointerListenerCount(), 0)

    // Reopen, then click the pill itself: pointerdown + click closes cleanly without reopening.
    await view.pressAndClick(trigger)
    assert.equal(useDrop.getState().open, 'tasks')
    await view.pressAndClick(trigger)
    assert.equal(useDrop.getState().open, null)
    assert.equal(view.pointerListenerCount(), 0)
  } finally {
    await view.unmount()
  }
})

test('a long Tasks list opens at the first running row and only repositions on reopening', async () => {
  const queue = (active: number) => Array.from({ length: 100 }, (_, index): AgentTask => ({
    id: String(index + 1),
    title: `Task ${index + 1}`,
    state: index === active || (active === 93 && index === 99) ? 'now' : index < active ? 'done' : 'queued',
    order: index,
  }))
  const rowHeight = 48
  const listHeight = 6 * rowHeight
  function Fixture() {
    const [active, setActive] = useState(93)
    return createElement('div', null,
      createElement('button', { 'data-transcript': '', onClick: () => setActive(active === 93 ? 97 : -1) }, 'Advance queue'),
      createElement(Tasks, { tasks: queue(active), hue: 42 }),
    )
  }
  const view = await mountWithPointer(() => createElement(Fixture), { listHeight, rowHeight })
  try {
    const transcript = view.container.querySelector('[data-transcript]')!
    const toggle = view.container.querySelector('button[aria-expanded]')!
    const list = () => view.container.querySelector('[data-task-panel]')!.querySelector('ol')!
    transcript.scrollTop = 120
    transcript.focus()

    await view.pressAndClick(toggle)
    assert.equal(list().scrollTop, 93 * rowHeight - (listHeight - rowHeight) / 2)
    assert.equal(transcript.scrollTop, 120)
    assert.equal(view.doc.activeElement, transcript)

    list().scrollTop = 480
    // Update the running row while open; the reader stays where they scrolled.
    await view.change(() => transcript.click())
    assert.equal(list().scrollTop, 480)

    await view.pressAndClick(toggle)
    await view.pressAndClick(toggle)
    assert.equal(list().scrollTop, 100 * rowHeight - listHeight)

    await view.pressAndClick(toggle)
    await view.change(() => transcript.click())
    await view.pressAndClick(toggle)
    assert.equal(list().scrollTop, 0)
  } finally {
    await view.unmount()
  }
})

test('FoldLine (Schedules) closes on clicking outside, stays open for row controls, and switches cleanly with Tasks', async () => {
  useDrop.setState({ open: null })
  const view = await mountWithPointer(() =>
    createElement(
      'div',
      null,
      createElement('div', { 'data-outside': '' }, 'Transcript'),
      createElement(Tasks, { tasks: TASKS, hue: 42 }),
      createElement(SchedulesFixture),
    ),
  )
  try {
    const outside = view.container.querySelector('[data-outside]')!
    const triggers = view.container.querySelectorAll('button[aria-expanded]')
    const schedulesTrigger = view.container.querySelector('button[data-agent-fold="schedules"]')!
    const tasksTrigger = triggers.find((node) => node !== schedulesTrigger)!

    await view.pressAndClick(schedulesTrigger)
    assert.equal(useDrop.getState().open, 'schedules')
    assert.equal(expanded(schedulesTrigger), 'true')

    // Pressing a button inside the Schedules panel keeps it open.
    const action = view.container.querySelector('[data-row-action]')!
    await view.pointerDown(action)
    assert.equal(useDrop.getState().open, 'schedules')

    // Clicking the Tasks pill while Schedules is open closes Schedules and opens Tasks.
    await view.pressAndClick(tasksTrigger)
    assert.equal(useDrop.getState().open, 'tasks')
    assert.equal(expanded(tasksTrigger), 'true')
    assert.equal(expanded(schedulesTrigger), 'false')

    // Clicking the Schedules pill while Tasks is open closes Tasks and opens Schedules.
    await view.pressAndClick(schedulesTrigger)
    assert.equal(useDrop.getState().open, 'schedules')
    assert.equal(expanded(schedulesTrigger), 'true')
    assert.equal(expanded(tasksTrigger), 'false')

    // Clicking outside closes Schedules.
    await view.pointerDown(outside)
    assert.equal(useDrop.getState().open, null)
    assert.equal(expanded(schedulesTrigger), 'false')
    assert.equal(view.pointerListenerCount(), 0)
  } finally {
    await view.unmount()
  }
})

test('with several agents sharing the screen, clicking inside one open Tasks panel keeps it open while clicking outside both closes it', async () => {
  useDrop.setState({ open: null })
  const view = await mountWithPointer(() =>
    createElement(
      'div',
      null,
      createElement('div', { 'data-outside': '' }, 'Chat'),
      createElement('section', { 'data-pane': 'a' }, createElement(Tasks, { tasks: TASKS, hue: 42 })),
      createElement('section', { 'data-pane': 'b' }, createElement(Tasks, { tasks: TASKS, hue: 180 })),
    ),
  )
  try {
    const outside = view.container.querySelector('[data-outside]')!
    const paneA = view.container.querySelector('[data-pane="a"]')!
    const paneB = view.container.querySelector('[data-pane="b"]')!
    const triggerA = paneA.querySelector('button[aria-expanded]')!

    await view.pressAndClick(triggerA)
    assert.equal(useDrop.getState().open, 'tasks')
    // Only one shared capture listener on the document regardless of how many panes mount the drop.
    assert.equal(view.pointerListenerCount(), 1)

    // Clicking inside pane A's panel must NOT be closed by pane B.
    const itemA = paneA.querySelector('[data-task-panel] li')!
    await view.pointerDown(itemA)
    assert.equal(useDrop.getState().open, 'tasks')

    // Clicking inside pane B's panel also keeps it open.
    const itemB = paneB.querySelector('[data-task-panel] li')!
    await view.pointerDown(itemB)
    assert.equal(useDrop.getState().open, 'tasks')

    // Clicking outside both panes closes it.
    await view.pointerDown(outside)
    assert.equal(useDrop.getState().open, null)
    assert.equal(view.pointerListenerCount(), 0)
  } finally {
    await view.unmount()
  }
})

test('unmounting while a drop is open removes the document pointerdown listener', async () => {
  useDrop.setState({ open: null })
  const view = await mountWithPointer(() => createElement(Tasks, { tasks: TASKS, hue: 42 }))
  const trigger = view.container.querySelector('button[aria-expanded]')!
  await view.pressAndClick(trigger)
  assert.equal(useDrop.getState().open, 'tasks')
  assert.equal(view.pointerListenerCount(), 1)

  await view.unmount()
  assert.equal(view.pointerListenerCount(), 0)
})
