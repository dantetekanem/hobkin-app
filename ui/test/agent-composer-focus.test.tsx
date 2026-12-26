import assert from 'node:assert/strict'
import { after, beforeEach, test } from 'node:test'
import type { Grid } from '../src/app/grids.ts'
import { mountView, passing, readViews } from './view-draws.ts'

const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
const win = Object.assign(new EventTarget(), { localStorage: { getItem: () => null, setItem() {}, removeItem() {} } })
Object.defineProperty(globalThis, 'window', { configurable: true, value: win })

// Keep React's real delegated events on the pane, but skip motion and controls that need a browser.
readViews({
  'motion/react': { ...await import('motion/react'), motion: { section: 'section', div: () => null, span: passing }, AnimatePresence: passing },
  '@base-ui/react/menu': { Menu: { Root: () => null } },
  'app/Divider.tsx': { ResizeHandle: () => null },
  'features/chat/AttachmentTray.tsx': { AttachButton: () => null, AttachmentTray: () => null, SentImages: () => null },
  'features/chat/ChatAvatar.tsx': { ChatAvatar: () => null },
  'features/chat/PromptEditor.tsx': { PromptEditor: () => null },
  'features/chat/SlashPanel.tsx': { SlashPanel: () => null, slashRowId: () => '' },
  'features/chat/StatusLine.tsx': { StatusLine: () => null },
  'features/chat/TalkControls.tsx': { QueuedRows: () => null, SendButton: () => null, imagesLine: () => '' },
  'components/ui/tooltip.tsx': { Tooltip: passing, TooltipTrigger: passing, TooltipContent: () => null },
})
const { useView } = await import('../src/app/view-store.ts')
const { useGrids } = await import('../src/app/grid-store.ts')
const { useChat } = await import('../src/features/chat/chat-store.ts')
const { Composer } = await import('../src/features/chat/Composer.tsx')
const { GridPages } = await import('../src/features/hobkins/GridPages.tsx')
const { AgentsDock, focusAgentsDock } = await import('../src/app/AgentsDock.tsx')
await import('../src/app/keys.ts')
const initial = useView.getState()
const chat = useChat.getState()
const grids = useGrids.getState()
const view = () => useView.getState()
const scroll = { scroller: { current: null }, content: { current: null }, pinned: true, jumpToLatest() {}, stick() {}, scrollByPage() {}, onScroll() {} }
beforeEach(() => useView.setState({ ...initial, screen: 'home', trail: [] }))
after(() => {
  useView.setState(initial)
  useChat.setState(chat)
  useGrids.setState(grids)
  if (previous) Object.defineProperty(globalThis, 'window', previous)
  else Reflect.deleteProperty(globalThis, 'window')
})

for (const [from, entry] of [['home', 'focusIn'], ['reports', 'pointerDown']] as const) {
  test(`main composer ${entry} keeps the agent, draft and way back to ${from}`, async () => {
    useView.setState({ screen: from })
    view().openAgentCanvas('a')
    chat.change({ type: 'typed', text: 'draft' })
    const page = await mountView(() => <Composer scroll={scroll} followWithin={{ current: null }} />)
    try {
      const box = page.container.querySelector('textarea[data-chat-draft-target="main:main"]')!
      await page.change(() => box[entry]())
      assert.deepEqual([view().screen, view().openAgent], ['agent', 'a'])
      assert.equal(useChat.getState().draft.text, 'draft')
      await page.change(() => chat.change({ type: 'typed', text: 'still editing' }))
      // A window returning to the foreground can replay focus on the same element.
      await page.change(() => box.focusIn())
      assert.deepEqual([view().screen, view().openAgent, box.value], ['agent', 'a', 'still editing'])
      await page.change(() => view().back())
      assert.equal(view().screen, from)
    } finally { await page.unmount() }
  })
}

test('Command-L focuses the visible main input without acting as Back', async () => {
  view().openAgentCanvas('a')
  const page = await mountView(() => <textarea data-chat-draft-target="main:main" />, true)
  try {
    const input = page.container.querySelector('textarea')!
    Object.assign(document, { querySelector: () => input, querySelectorAll: () => [] })
    const shortcut = () => { win.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'l', metaKey: true })) }
    await page.change(shortcut)
    assert.equal(document.activeElement, input)
    assert.deepEqual([view().screen, view().openAgent], ['agent', 'a'])
    // A split covers the main chat. Its explicit shortcut must still reveal the field.
    page.container.setAttribute('data-under-page', '')
    await page.change(shortcut)
    assert.equal(view().screen, 'home')
  } finally { await page.unmount() }
})

test('only keyboard entry previews an agent; refocusing the dock keeps that preview until Escape', async () => {
  const page = await mountView(() => <><AgentsDock /><textarea data-chat-draft-target="main:main" /></>, true)
  try {
    const dock = page.container.querySelector('[data-agents-dock]')!
    const input = page.container.querySelector('textarea')!
    Object.assign(document, { querySelector: (s: string) => s.includes('textarea') ? input : dock, hasFocus: () => false, documentElement: { dataset: {} } })
    Object.assign(dock, { scrollTo() {} })
    await page.change(() => dock.focusIn())
    assert.equal(view().screen, 'home')
    await page.change(() => dock.press('Enter'))
    assert.equal(view().screen, 'home', 'an unselected row is not a navigation target')
    await page.change(() => dock.press('ArrowDown'))
    const selected = view().openAgent
    assert.ok(selected)
    await page.change(() => dock.press('ArrowUp'))
    assert.equal(view().screen, 'home')
    await page.change(() => { focusAgentsDock() })
    const first = view().openAgent
    assert.equal(first, selected)
    await page.change(() => dock.focusOut(null))
    assert.equal(view().openAgent, first)
    await page.change(() => dock.focusIn())
    await page.change(() => dock.press('Escape'))
    assert.equal(view().screen, 'home')
    assert.equal(document.activeElement, input)

    await page.change(() => { focusAgentsDock() })
    Object.assign(document, { hasFocus: () => true })
    await page.change(() => dock.focusOut(input))
    assert.deepEqual([view().screen, view().openAgent, view().previewReturn], ['agent', first, null])
    await page.change(() => dock.focusIn())
    await page.change(() => dock.press('Escape'))
    assert.equal(view().screen, 'home', 'Escape still closes a committed agent')
  } finally { await page.unmount() }
})

test('restoring focus inside a different grid pane does not select it; pressing it does', async () => {
  const joined = ['a', 'b']
  const grid: Grid = { axis: 'row', joined, lines: joined.map(agent => ({ size: 1, cells: [{ agent, size: 1 }] })) }
  useGrids.setState({ grids: [grid] })
  view().openAgentCanvas('a')
  const page = await mountView(() => <GridPages grid={grid} page={agent => <textarea data-agent-input={agent} />} />)
  try {
    const box = page.container.querySelector('[data-agent-input="b"]')!
    box.value = 'draft for b'
    await page.change(() => box.focusIn())
    assert.equal(view().openAgent, 'a')
    await page.change(() => box.pointerDown())
    assert.equal(view().openAgent, 'b')
    assert.equal(box.value, 'draft for b')
    const other = page.container.querySelector('[data-agent-input="a"]')!
    await page.change(() => other.focusIn())
    assert.equal(view().openAgent, 'b')
    await page.change(() => other.input())
    assert.equal(view().openAgent, 'a')
    await page.change(() => box.click())
    assert.equal(view().openAgent, 'b', 'keyboard activation without a pointer press')
  } finally { await page.unmount() }
})
