import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import type { CanvasState } from '#shared/protocol/canvas.ts'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import { applyPlan, openPane, separateAgent, useGrids } from '../src/app/grid-store.ts'
import { columnsOf, planDrop, type Grid } from '../src/app/grids.ts'
import { browserConversation, canvasGrowth, gridCanvasBounds, launchView, splitSizes, useView } from '../src/app/view-store.ts'
import { sidebarLayout } from '../src/app/chat-back.ts'
import { CanvasOwnerBar } from '../src/features/canvas-panel/CanvasPane.tsx'
import { canvasShowingNow, closeCanvas, mainCanvasInMenu, watchSplitOwner } from '../src/features/canvas-panel/controls.ts'
import { nextPreferredSplitOwner, showingCanvas, splitCandidates, splitOwner } from '../src/features/canvas-panel/rules.ts'
import { useCanvasBoards } from '../src/features/canvas-panel/store.ts'
import type { ActiveSplit } from '../src/features/canvas-panel/use-board.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { initialHostState } from '../src/lib/host/state.ts'
import { mountView } from './view-draws.ts'

const PAGE_A: CanvasState = { open: true, url: 'https://alpha.example.com/', title: 'Alpha Docs', kind: 'page', revision: 1 }
const PAGE_B: CanvasState = { open: true, url: 'https://beta.example.com/', title: 'Beta App', kind: 'page', revision: 1 }
const DRAWING_C: CanvasState = { open: true, url: 'http://127.0.0.1:9/canvas/c?r=1', title: 'Architecture', kind: 'drawing', revision: 2 }
const CLOSED: CanvasState = { open: false, url: null, title: null }

test('a focused browser leaves the review strip while it fits, including a restored agent grid', () => {
  for (const windowWidth of [1100, 1224, 1250, 1440, 1450, 1900]) {
    for (const conversationWidth of [360, 460, 720]) {
      const view = { windowWidth, conversationWidth, voiceOpen: false, needsModel: false, besideReview: false, trail: [] }
      const grow = canvasGrowth({ ...view, screen: 'review', canvasEngaged: true })
      for (const screen of ['agent', 'canvas'] as const) {
        const options = { ...view, screen, canvasEngaged: screen === 'canvas', canvas: PAGE_A }
        const layout = sidebarLayout(options)
        const rail = Math.round(windowWidth / 50)
        if (screen === 'agent' || windowWidth - rail <= 1200) {
          // The projected chat can reflow. Compare its visible edge, not the distance it moved.
          assert.equal(layout.chatWidth - layout.grow, conversationWidth - grow)
          assert.equal(layout.strip, rail)
          assert.equal(layout.back, 'dim')
        }
        assert.equal(layout.underPage, screen === 'agent' ? 'browser' : undefined)
        if (screen === 'agent') {
          for (const columns of [1, 2, 3]) {
            const sizes = splitSizes(layout.availableWidth, conversationWidth, columns, null, {})
            assert.equal(rail + sizes.pageWidth + sizes.canvasWidth, windowWidth)
            assert.ok(sizes.canvasWidth <= 1200)
          }
        } else {
          assert.equal(layout.availableWidth, Math.min(1200, windowWidth - rail))
          assert.equal(layout.chatWidth + 10 - layout.grow + layout.availableWidth, windowWidth)
        }
        assert.equal(sidebarLayout({ ...options, canvas: CLOSED }).grow, 0)
        assert.equal(sidebarLayout({ ...options, needsModel: true }).grow, 0)
        const drawing = sidebarLayout({ ...options, canvas: DRAWING_C })
        assert.equal(drawing.strip, null)
        assert.equal(drawing.back, screen === 'agent' ? 'gone' : null)
      }
    }
  }
})

test('only the visible page can minimize the main chat, and returning to chat preserves its saved width', () => {
  const view = useView.getState()
  useView.setState({ screen: 'work', conversationWidth: 513, canvasEngaged: false })
  const layout = () => sidebarLayout({ ...useView.getState(), needsModel: false, besideReview: false, windowWidth: 1440, voiceOpen: false, canvas: PAGE_A })
  assert.equal(layout().grow, 0)
  view.openCanvasPlace()
  assert.equal(layout().strip, 240)
  view.disengageCanvas()
  assert.equal(layout().strip, null)
  assert.equal(layout().grow, 0)
  view.closeCanvasPlace()
  assert.equal(useView.getState().conversationWidth, 513)
  useView.setState(view)
})

test('the main browser gives spare room to chat on open, focus change, resize and restore', () => {
  const original = useView.getState()
  const layout = (windowWidth: number) => sidebarLayout({ ...useView.getState(), windowWidth, needsModel: false, besideReview: false, voiceOpen: false, canvas: PAGE_A })
  try {
    useView.setState({ screen: 'work', conversationWidth: 460, browserWidths: {} })
    original.openCanvasPlace()
    for (const width of [1224, 1225, 1570, 1670, 5120, 1100, 3440]) {
      const main = layout(width)
      assert.equal(main.availableWidth, Math.min(1200, width - Math.round(width / 50)))
      if (width >= 1570) {
        assert.equal(main.strip, null)
        assert.equal(main.chatWidth + 10 + main.availableWidth, width)
      }
    }
    original.disengageCanvas()
    assert.equal(layout(1440).availableWidth, 970)
    assert.equal(layout(5120).availableWidth, 1200)
    original.resizeBrowser('main', 960)
    original.engageCanvas()
    assert.equal(layout(5120).availableWidth, 960)
    assert.equal(layout(1100).availableWidth, 730)
    assert.equal(layout(5120).availableWidth, 960)
    assert.deepEqual(launchView(useView.getState()).browserWidths, { main: 960 })
    useView.setState({ browserWidths: { main: 3100 } })
    assert.equal(layout(5120).availableWidth, 1200)
    assert.equal(useView.getState().conversationWidth, 460)
    original.closeCanvasPlace()
    assert.equal(layout(5120).availableWidth, 4650)
  } finally { useView.setState(original) }
})

test('agent browsers resize from the displayed seam and give excess width to the agent or grid', () => {
  for (const total of [1078, 1669, 1670, 1671, 3371, 5018]) {
    const single = splitSizes(total, 460, 1, null, {})
    assert.equal(single.canvasWidth, Math.min(total - 470, 1200))
    assert.equal(single.pageWidth + single.canvasWidth, total)
    const seam = browserConversation(total, 460)
    assert.equal(seam.width + 10, single.pageWidth)
    assert.ok(seam.width + 16 <= seam.max)
    const resized = splitSizes(total, 460, 1, null, { width: single.canvasWidth - 16 })
    assert.equal(resized.pageWidth, single.pageWidth + 16)
    assert.equal(splitSizes(total, 460, 1, null, { width: 4000 }).canvasWidth, Math.min(1200, total - 370))
    for (const columns of [2, 3]) {
      for (const share of [null, 0.15, 0.85]) {
        const drawing = splitSizes(total, 460, columns, share)
        const browser = splitSizes(total, 460, columns, share, {})
        assert.equal(browser.canvasWidth, Math.min(1200, drawing.canvasWidth))
        assert.equal(browser.pageWidth + browser.canvasWidth, total)
        assert.ok(browser.canvasWidth <= gridCanvasBounds(total, columns, true).max)
      }
    }
  }
  assert.equal(splitSizes(5018, 460).canvasWidth, 4548)
  assert.equal(gridCanvasBounds(5018, 2, true).max, 1200)
})

const one = (agent: string) => ({ size: 1, cells: [{ agent, size: 1 }] })
const line = (agents: readonly string[]) => ({ size: 1, cells: agents.map((agent) => ({ agent, size: 1 })) })

test('columnsOf counts vertical columns across grid layouts and splitSizes makes 3 equal screens for 2 verticals + canvas', () => {
  assert.equal(columnsOf(null), 1)
  const twoVerticals: Grid = { axis: 'row', lines: [one('a'), one('b')], joined: ['a', 'b'] }
  const threeVerticals: Grid = { axis: 'row', lines: [one('a'), one('b'), one('c')], joined: ['a', 'b', 'c'] }
  const stacked: Grid = { axis: 'column', lines: [one('a'), one('b')], joined: ['a', 'b'] }
  const twoByTwoRows: Grid = { axis: 'column', lines: [line(['a', 'b']), line(['c', 'd'])], joined: ['a', 'b', 'c', 'd'] }
  const threeOverTwo: Grid = { axis: 'column', lines: [line(['a', 'b', 'c']), line(['d', 'e'])], joined: ['a', 'b', 'c', 'd', 'e'] }

  assert.equal(columnsOf(twoVerticals), 2)
  assert.equal(columnsOf(threeVerticals), 3)
  assert.equal(columnsOf(stacked), 1)
  assert.equal(columnsOf(twoByTwoRows), 2)
  assert.equal(columnsOf(threeOverTwo), 3)

  // 1 column (alone or stacked): agent side takes chat width + divider, canvas keeps the rest.
  assert.deepEqual(splitSizes(1440, 460, 1), { grow: 470, pageWidth: 470, canvasWidth: 970 })

  // 2 verticals + canvas = 3 equal screens across the full window (480px canvas, 960px for 2 agent columns).
  assert.deepEqual(splitSizes(1440, 460, 2), { grow: 470, pageWidth: 960, canvasWidth: 480 })
  assert.deepEqual(splitSizes(1728, 460, 2), { grow: 470, pageWidth: 1152, canvasWidth: 576 })

  // 3 verticals + canvas = 4 equal screens across the full window.
  assert.deepEqual(splitSizes(1440, 460, 3), { grow: 470, pageWidth: 1080, canvasWidth: 360 })

  // Custom resized share clamps between min canvas width and room needed for every agent column.
  const bounds = gridCanvasBounds(1440, 2)
  assert.deepEqual(bounds, { min: 320, max: 830, even: 480 })
  assert.deepEqual(splitSizes(1440, 460, 2, 0.5), { grow: 470, pageWidth: 720, canvasWidth: 720 })
  assert.deepEqual(splitSizes(1440, 460, 2, 0.05), { grow: 470, pageWidth: 1120, canvasWidth: 320 })
  assert.deepEqual(splitSizes(1440, 460, 2, 0.9), { grow: 470, pageWidth: 610, canvasWidth: 830 })
})

test('splitOwner and splitCandidates keep an open canvas visible across combined grid agents', () => {
  const canvases: Record<string, CanvasState> = {
    '1111aaaa': PAGE_A,
    '2222bbbb': CLOSED,
    '3333cccc': DRAWING_C,
  }
  const canvasOf = (owner: string) => canvases[owner] ?? CLOSED
  const a = 'hobkin:1111aaaa'
  const b = 'hobkin:2222bbbb'
  const c = 'hobkin:3333cccc'

  // Combining B (no canvas) onto A (open canvas) focuses B while keeping A's canvas visible.
  assert.equal(splitOwner({ screen: 'agent', openAgent: b, gridAgents: [a, b] }, canvasOf), '1111aaaa')
  assert.deepEqual(showingCanvas({ screen: 'agent', openAgent: b, gridAgents: [a, b] }, canvasOf), { owner: '1111aaaa', agent: 'talk' })

  // With two open canvases in a grid, candidates list both in grid order, preferredOwner wins when valid, else openAgent.
  const candidates = splitCandidates({ screen: 'agent', openAgent: b, gridAgents: [a, b, c] }, canvasOf)
  assert.deepEqual(candidates.map((item) => [item.agent, item.owner]), [[a, '1111aaaa'], [c, '3333cccc']])
  assert.equal(splitOwner({ screen: 'agent', openAgent: c, gridAgents: [a, b, c], preferredOwner: null }, canvasOf), '3333cccc')
  assert.equal(splitOwner({ screen: 'agent', openAgent: c, gridAgents: [a, b, c], preferredOwner: '1111aaaa' }, canvasOf), '1111aaaa')
  assert.equal(splitOwner({ screen: 'agent', openAgent: b, gridAgents: [a, b, c], preferredOwner: '3333cccc' }, canvasOf), '3333cccc')
  assert.equal(splitOwner({ screen: 'agent', openAgent: b, gridAgents: [a, b, c], preferredOwner: 'deadbeef' }, canvasOf), '1111aaaa', 'stale preferred owner falls back')

  // Off the agent screen, no split shows.
  assert.equal(splitOwner({ screen: 'home', openAgent: a, gridAgents: [a, b], preferredOwner: '1111aaaa' }, canvasOf), null)
})

test('nextPreferredSplitOwner satisfies GridCanvasSplit retention and switching rules', () => {
  const a = 'hobkin:1111aaaa'
  const b = 'hobkin:2222bbbb'
  const c = 'hobkin:3333cccc'
  const openMap: Record<string, CanvasState> = { '1111aaaa': PAGE_A, '2222bbbb': CLOSED, '3333cccc': DRAWING_C }
  const canvasOf = (owner: string) => openMap[owner] ?? CLOSED

  // Combining B (no canvas) onto A (open canvas) retains A's canvas.
  assert.equal(
    nextPreferredSplitOwner({
      before: { screen: 'agent', openAgent: a, gridAgents: null },
      now: { screen: 'agent', openAgent: b, gridAgents: [a, b] },
      preferred: null,
      beforeShown: '1111aaaa',
      wasActiveOpen: true,
      canvasOf,
    }),
    '1111aaaa',
  )

  // Focusing C (open canvas) switches to C's canvas even when A was preferred.
  assert.equal(
    nextPreferredSplitOwner({
      before: { screen: 'agent', openAgent: b, gridAgents: [a, b, c] },
      now: { screen: 'agent', openAgent: c, gridAgents: [a, b, c] },
      preferred: '1111aaaa',
      beforeShown: '1111aaaa',
      wasActiveOpen: false,
      canvasOf,
    }),
    '3333cccc',
  )

  // Focusing B (no canvas) from C keeps C's canvas rather than jumping back to A.
  assert.equal(
    nextPreferredSplitOwner({
      before: { screen: 'agent', openAgent: c, gridAgents: [a, b, c] },
      now: { screen: 'agent', openAgent: b, gridAgents: [a, b, c] },
      preferred: '3333cccc',
      beforeShown: '3333cccc',
      wasActiveOpen: true,
      canvasOf,
    }),
    '3333cccc',
  )

  // Focused agent B opens a canvas -> switches to B.
  openMap['2222bbbb'] = PAGE_B
  assert.equal(
    nextPreferredSplitOwner({
      before: { screen: 'agent', openAgent: b, gridAgents: [a, b, c] },
      now: { screen: 'agent', openAgent: b, gridAgents: [a, b, c] },
      preferred: '3333cccc',
      beforeShown: '3333cccc',
      wasActiveOpen: false,
      canvasOf,
    }),
    '2222bbbb',
  )

  // Another agent opens a canvas while B is focused -> keeps B's canvas without yanking.
  assert.equal(
    nextPreferredSplitOwner({
      before: { screen: 'agent', openAgent: b, gridAgents: [a, b, c] },
      now: { screen: 'agent', openAgent: b, gridAgents: [a, b, c] },
      preferred: '2222bbbb',
      beforeShown: '2222bbbb',
      wasActiveOpen: true,
      canvasOf,
    }),
    '2222bbbb',
  )
})

test('watchSplitOwner preserves open canvases across live combine, focus, switch, close, and separate flows', (t) => {
  const priorHost = hostStore.getState()
  const priorView = useView.getState()
  const priorGrids = useGrids.getState()
  const priorBoards = useCanvasBoards.getState()
  t.after(() => {
    hostStore.setState(priorHost, true)
    useView.setState(priorView, true)
    useGrids.setState(priorGrids, true)
    useCanvasBoards.setState(priorBoards, true)
  })

  const a = 'hobkin:aaaa1111'
  const b = 'hobkin:bbbb2222'
  const c = 'hobkin:cccc3333'
  hostStore.setState({
    ...initialHostState,
    link: 'open',
    snapshotReady: true,
    canvas: DRAWING_C,
    canvases: { aaaa1111: PAGE_A, bbbb2222: CLOSED, cccc3333: CLOSED },
  }, true)
  useCanvasBoards.setState({ boards: {}, dev: null, preferredSplitOwner: null })
  useGrids.setState({ grids: [] })
  useView.setState({ screen: 'agent', openAgent: a, previewFrom: null, previewReturn: null, trail: [] })

  const stop = watchSplitOwner()
  t.after(stop)

  // 1. Agent A alone has its browser open; main canvas pill yields to split.
  assert.deepEqual(canvasShowingNow(), { owner: 'aaaa1111', agent: 'talk' })
  assert.equal(mainCanvasInMenu(), false)

  // 2. Dragging Agent B (no canvas) onto the right of Agent A combines them into 2 verticals and focuses B,
  //    yet A's browser split stays visible!
  const dropB = planDrop({ grids: [], page: a, dragged: b, target: { kind: 'side', agent: a, side: 'right' } })!
  applyPlan(dropB, false)
  assert.equal(useView.getState().openAgent, b)
  assert.deepEqual(canvasShowingNow(), { owner: 'aaaa1111', agent: 'talk' })
  assert.equal(mainCanvasInMenu(), false)

  // 3. Agent B opens its own browser while focused -> split switches to B.
  hostStore.setState({ canvases: { aaaa1111: PAGE_A, bbbb2222: PAGE_B, cccc3333: CLOSED } })
  assert.deepEqual(canvasShowingNow(), { owner: 'bbbb2222', agent: 'talk' })

  // 4. User explicitly selects A's canvas from the owner bar without leaving B's pane.
  useCanvasBoards.getState().selectSplitOwner('aaaa1111')
  assert.equal(useView.getState().openAgent, b)
  assert.deepEqual(canvasShowingNow(), { owner: 'aaaa1111', agent: 'talk' })

  // 5. Clicking Agent C (added to grid, no canvas) keeps A's canvas open.
  const dropC = planDrop({ grids: useGrids.getState().grids, page: b, dragged: c, target: { kind: 'side', agent: b, side: 'bottom' } })!
  applyPlan(dropC, false)
  assert.equal(useView.getState().openAgent, c)
  assert.deepEqual(canvasShowingNow(), { owner: 'aaaa1111', agent: 'talk' })

  // 6. Clicking Agent B (which has an open canvas) switches split to B's browser.
  openPane(b)
  assert.deepEqual(canvasShowingNow(), { owner: 'bbbb2222', agent: 'talk' })

  // 7. Closing B's canvas falls back cleanly to A's still-open browser instead of vanishing.
  closeCanvas('bbbb2222')
  assert.deepEqual(canvasShowingNow(), { owner: 'aaaa1111', agent: 'talk' })

  // 8. Separating A removes A from the grid; B and C have no open canvases so split closes and main canvas returns to menu.
  separateAgent(a, false)
  assert.equal(canvasShowingNow(), null)
  assert.equal(mainCanvasInMenu(), true)
})

test('CanvasOwnerBar renders the active agent attribution bar and switches split owner on pill click', async (t) => {
  const priorHost = hostStore.getState()
  const priorBoards = useCanvasBoards.getState()
  const globals = Object.fromEntries(['window', 'IS_REACT_ACT_ENVIRONMENT'].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]))
  t.after(() => {
    hostStore.setState(priorHost, true)
    useCanvasBoards.setState(priorBoards, true)
    for (const [key, descriptor] of Object.entries(globals)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  })

  const at = '2026-12-16T18:00:00Z'
  const h1: HobkinSummary = {
    id: 'aaaa1111',
    title: 'Research pricing',
    cwd: '/tmp',
    engine: { kind: 'pi', model: 'test/model', effort: 'medium' },
    state: 'working',
    turns: 1,
    run: 'run-1',
    last: null,
    waiting: null,
    createdAt: at,
  }
  const h2: HobkinSummary = { ...h1, id: 'bbbb2222', title: 'Draft proposal', state: 'waiting', run: null, waiting: { since: at, seen: true } }
  hostStore.setState({
    ...initialHostState,
    home: '/tmp/hobkin-test',
    link: 'open',
    owner: { state: 'live', limits: { images: 0, imageBytes: 0 } },
    snapshotReady: true,
    canvases: { aaaa1111: PAGE_A, bbbb2222: DRAWING_C },
    snapshot: { ...initialHostState.snapshot, connection: 'connected', hobkins: [h1, h2], runs: [] },
  }, true)
  useCanvasBoards.setState({ boards: {}, dev: null, preferredSplitOwner: null })

  const split: ActiveSplit = {
    owner: 'aaaa1111',
    agent: 'hobkin:aaaa1111',
    canvas: PAGE_A as CanvasState & { url: string },
    candidates: [
      { agent: 'hobkin:aaaa1111', owner: 'aaaa1111', canvas: PAGE_A as CanvasState & { url: string } },
      { agent: 'hobkin:bbbb2222', owner: 'bbbb2222', canvas: DRAWING_C as CanvasState & { url: string } },
    ],
    inGrid: true,
  }

  const mount = await mountView(() => createElement(CanvasOwnerBar, { split, controlled: false }))
  try {
    const bar = mount.container.querySelector('[data-canvas-owner-bar]')
    assert.ok(bar, 'owner attribution bar is rendered')
    assert.equal(bar.getAttribute('data-canvas-owner-agent'), 'hobkin:aaaa1111')
    assert.ok(bar.textContent?.includes('Research pricing'), 'renders the active agent title')
    assert.ok(bar.textContent?.includes('Draft proposal'), 'renders switcher pill for the second grid agent with an open canvas')
    assert.ok(bar.textContent?.includes('Using browser'), 'indicates browser usage')

    const secondPill = mount.container.querySelector('[data-canvas-owner-pill="hobkin:bbbb2222"]') as HTMLButtonElement | null
    assert.ok(secondPill, 'second agent switcher button is mounted')
    assert.equal(String(secondPill.getAttribute('aria-pressed')), 'false')
    await mount.change(() => secondPill.click())
    assert.equal(useCanvasBoards.getState().preferredSplitOwner, 'bbbb2222', 'clicking another grid agent pill switches the split canvas owner')
  } finally {
    await mount.unmount()
  }
})
