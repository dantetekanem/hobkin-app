import { motionValue } from 'motion/react'
import { useMemo, type PointerEvent as ReactPointerEvent } from 'react'
import { create } from 'zustand'
import { activeCanvasScreen } from './focus.ts'
import { applyPlan, useGrids } from './grid-store.ts'
import { dropTarget, gridOf, planDrop, type DropPlan, type DropTarget, type Grid, type Point, type Rect } from './grids.ts'
import { useView } from './view-store.ts'

/**
 * Dragging an agent onto an agent's page (`090-agents-side-by-side`, `091-agents-in-a-grid`): from the screen menu's
 * agents row, from the agents list under the chat, or a page sharing the screen by its face. A press becomes a drag
 * once the pointer moves a few pixels with the button held, so a click still opens the agent. While it drags, the store
 * says where letting go lands and what it makes, and `AgentDragLayer.tsx` draws that and the dragged face. Escape, or
 * letting go where nothing lands, cancels.
 */

/** Where a drag started: the menu's agents row, the agents list under the chat, or a page's face in a grid. */
export type DragFrom = 'menu' | 'list' | 'page'

export interface AgentDrag {
  agent: string
  from: DragFrom
  /** Where the dragged face started, in the window. A drag that lands nowhere flies back there. */
  origin: Point
  /** The agent's page or grid on screen as the drag started: `page` is the open agent, null on any other screen. */
  page: string | null
  grid: Grid | null
  /** The agent screen in the window, while the pointer is over it. */
  screen: Rect | null
  /** The full canvas surface containing both the agent screen and any split canvas pane. */
  surface: Rect | null
  /** The pointer is over the screen menu, where letting go cancels. */
  overMenu: boolean
  /** Where letting go lands, and what it makes. A target with no plan lands where the agent already is. */
  target: DropTarget | null
  plan: DropPlan | null
}

interface DragState {
  drag: AgentDrag | null
  /** How the last drag ended, for the way its face leaves. */
  ended: { agent: string; dropped: boolean } | null
}

export const useAgentDrags = create<DragState>(() => ({ drag: null, ended: null }))

/** The pointer while a drag is on, in the window's pixels. The dragged face follows it without the window drawing again. */
export const dragPoint = { x: motionValue(0), y: motionValue(0) }

/** How far, in pixels, a press moves before it is a drag. */
const THRESHOLD = 5

/** Whether `agent` is being dragged now: its item or page makes room for it. */
export const useDragging = (agent: string): boolean => useAgentDrags((state) => state.drag?.agent === agent)

/** Pointer down on `agent`'s face, item or row starts a drag from `from` once the pointer moves. */
export function useAgentDrag(agent: string, from: DragFrom): { onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void } {
  return useMemo(() => ({ onPointerDown: (event: ReactPointerEvent<HTMLElement>) => press(event, agent, from) }), [agent, from])
}

const rectOf = (box: DOMRect): Rect => ({ left: box.left, top: box.top, width: box.width, height: box.height })
const inside = (point: Point, box: DOMRect) => point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom

/** Where `drag` lands with the pointer at `point`: over the agent screen, beside a page or in its place, and what that makes. */
function landing(drag: AgentDrag, point: Point): Pick<AgentDrag, 'screen' | 'surface' | 'overMenu' | 'target' | 'plan'> {
  const menu = document.querySelector('[data-menu-surface]')?.getBoundingClientRect()
  const overMenu = menu !== undefined && inside(point, menu)
  const surfaceBox = drag.page ? document.querySelector('[data-canvas-surface]')?.getBoundingClientRect() : undefined
  // Hit-test against the actual agent section so panes align 1:1 when a split canvas occupies the right side.
  const screenBox = drag.page ? (activeCanvasScreen()?.getBoundingClientRect() ?? surfaceBox) : undefined
  if (!surfaceBox || !screenBox || overMenu || !inside(point, screenBox)) return { screen: null, surface: null, overMenu, target: null, plan: null }
  const screen = rectOf(screenBox)
  const surface = rectOf(surfaceBox)
  const target = dropTarget({ point, screen, page: drag.page, grid: drag.grid, dragged: drag.agent })
  const plan = target ? planDrop({ grids: useGrids.getState().grids, page: drag.page, dragged: drag.agent, target }) : null
  return { screen, surface, overMenu, target, plan }
}

const sameLanding = (left: Pick<AgentDrag, 'screen' | 'surface' | 'overMenu' | 'target'>, right: Pick<AgentDrag, 'screen' | 'surface' | 'overMenu' | 'target'>) =>
  JSON.stringify([left.screen, left.surface, left.overMenu, left.target]) === JSON.stringify([right.screen, right.surface, right.overMenu, right.target])

function begin(agent: string, from: DragFrom, element: HTMLElement, pointer: number, point: Point): void {
  try {
    element.setPointerCapture(pointer)
  } catch {
    // A pointer the page no longer has: the window's own listeners still follow it.
  }
  const box = element.getBoundingClientRect()
  const view = useView.getState()
  const page = view.screen === 'agent' ? view.openAgent : null
  const drag: AgentDrag = {
    agent,
    from,
    origin: { x: box.left + box.width / 2, y: box.top + box.height / 2 },
    page,
    grid: gridOf(useGrids.getState().grids, page),
    screen: null,
    surface: null,
    overMenu: false,
    target: null,
    plan: null,
  }
  dragPoint.x.jump(point.x)
  dragPoint.y.jump(point.y)
  useAgentDrags.setState({ drag: { ...drag, ...landing(drag, point) }, ended: null })
  document.documentElement.dataset.agentDrag = ''
}

function follow(point: Point): void {
  dragPoint.x.set(point.x)
  dragPoint.y.set(point.y)
  const { drag } = useAgentDrags.getState()
  if (!drag) return
  const next = landing(drag, point)
  if (!sameLanding(drag, next)) useAgentDrags.setState({ drag: { ...drag, ...next } })
}

function end(letGo: boolean): void {
  delete document.documentElement.dataset.agentDrag
  const { drag } = useAgentDrags.getState()
  if (!drag) return
  // Worked out again as it lands, from the grids as they are now.
  const plan = letGo && drag.target ? planDrop({ grids: useGrids.getState().grids, page: drag.page, dragged: drag.agent, target: drag.target }) : null
  const view = useView.getState()
  // The page it was dragged onto is still the one on screen.
  const landed = plan !== null && view.screen === 'agent' && view.openAgent === drag.page ? plan : null
  if (!landed) {
    // The face flies back to where it was picked up.
    dragPoint.x.set(drag.origin.x)
    dragPoint.y.set(drag.origin.y)
  }
  useAgentDrags.setState({ drag: null, ended: { agent: drag.agent, dropped: landed !== null } })
  if (landed) applyPlan(landed)
}

/** The click a drag's release makes on what it started from is not a click: it would open the agent. */
function swallowClick(): void {
  const stop = (event: Event) => {
    event.preventDefault()
    event.stopPropagation()
    clear()
  }
  const clear = () => {
    removeEventListener('click', stop, true)
    clearTimeout(timer)
  }
  addEventListener('click', stop, true)
  const timer = setTimeout(clear, 300)
}

function press(event: ReactPointerEvent<HTMLElement>, agent: string, from: DragFrom): void {
  if (event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
  if (useAgentDrags.getState().drag) return
  const element = event.currentTarget
  const pointer = event.pointerId
  const start = { x: event.clientX, y: event.clientY }
  let dragging = false

  const move = (moved: PointerEvent) => {
    if (moved.pointerId !== pointer) return
    const point = { x: moved.clientX, y: moved.clientY }
    if (!dragging) {
      if (Math.hypot(point.x - start.x, point.y - start.y) < THRESHOLD) return
      dragging = true
      begin(agent, from, element, pointer, point)
    }
    moved.preventDefault()
    follow(point)
  }
  const finish = (letGo: boolean) => {
    removeEventListener('pointermove', move, true)
    removeEventListener('pointerup', up, true)
    removeEventListener('pointercancel', cancel, true)
    removeEventListener('keydown', key, true)
    removeEventListener('blur', lost)
    if (!dragging) return
    dragging = false
    swallowClick()
    end(letGo)
  }
  const up = (released: PointerEvent) => {
    if (released.pointerId === pointer) finish(true)
  }
  const cancel = (cancelled: PointerEvent) => {
    if (cancelled.pointerId === pointer) finish(false)
  }
  // Escape cancels the drag and nothing else: the frame does not also leave the page.
  const key = (pressed: KeyboardEvent) => {
    if (!dragging || pressed.key !== 'Escape') return
    pressed.preventDefault()
    pressed.stopImmediatePropagation()
    finish(false)
  }
  const lost = () => finish(false)

  addEventListener('pointermove', move, true)
  addEventListener('pointerup', up, true)
  addEventListener('pointercancel', cancel, true)
  addEventListener('keydown', key, true)
  addEventListener('blur', lost)
}
