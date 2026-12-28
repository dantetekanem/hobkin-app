import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import { mountView, passing, readViews } from './view-draws.ts'

const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
const win = Object.assign(new EventTarget(), { innerHeight: 900, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } })
Object.defineProperty(globalThis, 'window', { configurable: true, value: win })

/** The handle at the list's top edge, as the dock last drew it. Null while there is none. */
type Handle = Record<'onPointerDown' | 'onPointerMove' | 'onPointerUp' | 'onDoubleClick' | 'onKeyDown', (event: object) => void> & Record<`aria-value${'min' | 'max' | 'now'}`, number>
let handle: Handle | null = null

readViews({
  'motion/react': { ...await import('motion/react'), motion: { div: () => null, span: passing }, AnimatePresence: passing },
  '@base-ui/react/menu': { Menu: { Root: () => null } },
  'app/Divider.tsx': { ResizeHandle: (props: Handle) => { handle = props; return null } },
  'components/ui/tooltip.tsx': { Tooltip: passing, TooltipTrigger: passing, TooltipContent: () => null },
})
const { useView } = await import('../src/app/view-store.ts')
const { useSettings } = await import('../src/features/settings/store.ts')
const { runningAgents } = await import('../src/app/running-agents.ts')
const { AgentsDock } = await import('../src/app/AgentsDock.tsx')
const { leastHeight, listHeight, ROW } = await import('../src/app/dock-rows.ts')
const initial = useView.getState()
const agents = useSettings.getState().agents

beforeEach(() => {
  handle = null
  win.innerHeight = 900
  useView.setState(initial)
  useSettings.setState({ agents: 100 })
})
after(() => {
  useView.setState(initial)
  useSettings.setState({ agents })
  if (previous) Object.defineProperty(globalThis, 'window', previous)
  else Reflect.deleteProperty(globalThis, 'window')
})

/** The dock with every sample agent at work, and what the list's own style says of its height. */
async function mountDock() {
  const page = await mountView(() => <AgentsDock />, true)
  const list = page.container.querySelector('[data-agents-dock]')!
  Object.assign(list, { scrollTo() {} })
  return { ...page, height: () => handle!['aria-valuenow'] }
}
const shape = () => ({ durable: runningAgents().filter((agent) => agent.durable).length, others: runningAgents().filter((agent) => !agent.durable).length, row: ROW, tall: 0 })

test('dragging the edge up gives the list the height the pointer asks for, up to 40% of the window, and back', async () => {
  const page = await mountDock()
  try {
    const least = leastHeight(shape())
    assert.ok(listHeight(shape()) > 360, 'the samples fill more than 40% of the window')
    assert.deepEqual([page.height(), handle!['aria-valuemin'], handle!['aria-valuemax']], [least, least, 360])

    await page.change(() => handle!.onPointerDown({ clientY: 700 }))
    assert.equal(page.height(), least, 'a press alone changes nothing')
    await page.change(() => handle!.onPointerMove({ clientY: 650 }))
    assert.equal(page.height(), least + 50)
    // Every move counts from where the drag began, so the edge meets the pointer again on its way back from beyond the end.
    await page.change(() => handle!.onPointerMove({ clientY: 100 }))
    assert.equal(page.height(), 360)
    await page.change(() => handle!.onPointerMove({ clientY: 630 }))
    assert.equal(page.height(), least + 70)
    await page.change(() => handle!.onPointerMove({ clientY: 900 }))
    assert.equal(page.height(), least)
    await page.change(() => handle!.onPointerMove({ clientY: 640 }))
    await page.change(() => handle!.onPointerUp({}))
    await page.change(() => handle!.onPointerMove({ clientY: 500 }))
    assert.equal(page.height(), least + 60, 'a pointer let go of moves nothing')

    await page.change(() => handle!.onDoubleClick({}))
    assert.equal(page.height(), least)
  } finally { await page.unmount() }
})

test('the keys move the edge by a row and to either end, and leave other keys alone', async () => {
  const page = await mountDock()
  const press = async (key: string) => {
    let taken = false
    await page.change(() => handle!.onKeyDown({ key, preventDefault: () => { taken = true } }))
    return taken
  }
  try {
    const least = leastHeight(shape())
    assert.equal(await press('ArrowUp'), true)
    assert.equal(page.height(), Math.round(least + ROW))
    await press('End')
    assert.equal(page.height(), 360)
    await press('ArrowDown')
    assert.equal(page.height(), Math.round(360 - ROW))
    await press('Home')
    assert.equal(page.height(), least)
    assert.equal(await press('Tab'), false)
  } finally { await page.unmount() }
})

test('a shorter window takes the list down with it, and the height comes back with the room', async () => {
  useView.setState({ agentsHeight: 360 })
  const page = await mountDock()
  const resize = (height: number) => page.change(() => { win.innerHeight = height; win.dispatchEvent(new Event('resize')) })
  try {
    assert.equal(page.height(), 360)
    await resize(700)
    assert.equal(page.height(), 280)
    await resize(900)
    assert.equal(page.height(), 360)
    await resize(2000)
    assert.ok(listHeight(shape()) < 800, 'the rows do not fill 40% of this window')
    await page.change(() => handle!.onPointerDown({ clientY: 1500 }))
    await page.change(() => handle!.onPointerMove({ clientY: 900 }))
    await page.change(() => handle!.onPointerUp({}))
    assert.equal(page.height(), 800, 'the handle follows the drag past the last row')
    const list = page.container.querySelector('[data-agents-dock]')!
    assert.equal(Reflect.get(list.style, 'height'), '800px', 'the list itself takes the full height')
    await page.change(() => handle!.onPointerDown({ clientY: 1060 }))
    await page.change(() => handle!.onPointerMove({ clientY: 1100 }))
    assert.equal(page.height(), 760, 'dragging back starts at the handle, not the last row')
  } finally { await page.unmount() }
})

test('with no more agents than its four rows show, the list has no edge to drag', async () => {
  useSettings.setState({ agents: 2 })
  const page = await mountDock()
  try {
    assert.ok(runningAgents().length > 0)
    assert.equal(handle, null)
  } finally { await page.unmount() }
})
