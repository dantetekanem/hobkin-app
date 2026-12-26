import { motion } from 'motion/react'
import { useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { ResizeHandle } from '@/app/Divider.tsx'
import { useAgentDrag, useDragging } from '@/app/agent-drag.ts'
import { focusBoard } from '@/app/focus.ts'
import { openPane, resizeGrid, separateAgent } from '@/app/grid-store.ts'
import { agentsOf, columnsOf, cssOf, dividersOf, evened, nudged, placesOf, resized, sameLayout, shareBefore, type Divider, type Grid, type Place } from '@/app/grids.ts'
import { useAgent } from '@/app/running-agents.ts'
import { AGENT_PAGE_TOP } from '@/app/screen-layout.ts'
import { useStill } from '@/app/still.ts'
import { useCanvasBoards } from '@/features/canvas-panel/store.ts'
import { useSplit, type ActiveSplit } from '@/features/canvas-panel/use-board.ts'
import { upToAgents } from '@/features/work/agent-keys.ts'
import { spring } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { PaneContext, type PaneInfo } from './pane.ts'

/** Where the header of a page under another starts, in pixels from its own top: no menu floats over it. */
const LOWER_TOP = 18
/** Where a top pane's header starts when the menu floats over a wide right-hand split canvas instead of the grid. */
const SPLIT_TOP = 56
/** How far a line between pages moves for each arrow key, as a share of the room. */
const KEY_STEP = 0.05

/**
 * Agents' pages sharing the agent screen (`091-agents-in-a-grid`): up to three across and two down, each the agent's own
 * page with its header, conversation and talk box, and the lines between them that resize them. `page` draws one
 * agent's page. The pages keep one order in the window whatever their places, so none loses its place in its
 * conversation as they move, and they travel to their new places on the screens' spring.
 */
export function GridPages({ grid, page }: { grid: Grid; page: (agent: string) => ReactNode }) {
  const still = useStill()
  const split = useSplit()
  const columns = columnsOf(grid)
  // A single stacked column beside a canvas puts the menu over the wide right canvas, freeing top room for the top pane.
  const splitOverCanvas = split !== null && columns === 1
  const box = useRef<HTMLDivElement | null>(null)
  /** The grid while a line between pages is dragged. The grid takes its sizes once the line is let go. */
  const [moving, setMoving] = useState<Grid | null>(null)
  const shown = moving && sameLayout(moving, grid) ? moving : grid
  const places = useMemo(() => placesOf(shown), [shown])
  const dividers = useMemo(() => dividersOf(shown), [shown])
  const agents = useMemo(() => agentsOf(grid).sort(), [grid])

  return (
    <div ref={box} data-agent-grid className="relative h-full min-h-0 min-w-0">
      {splitOverCanvas ? <div data-tauri-drag-region className="select-none-chrome absolute inset-x-0 top-0 z-10 h-12" /> : null}
      {agents.map((agent) => {
        const place = places.get(agent)
        return place ? (
          <Pane key={agent} agent={agent} grid={grid} place={place} split={split} splitOverCanvas={splitOverCanvas} travels={!still && moving === null}>
            {page(agent)}
          </Pane>
        ) : null
      })}
      {dividers.map((divider) => (
        <GridLine key={`${divider.line ?? 'lines'}:${divider.after}`} divider={divider} grid={shown} box={box} onMoving={setMoving} />
      ))}
    </div>
  )
}

interface PaneProps {
  agent: string
  grid: Grid
  place: Place
  split: ActiveSplit | null
  splitOverCanvas: boolean
  /** It travels to a new place on a spring, not while a line between the pages is dragged. */
  travels: boolean
  children: ReactNode
}

/**
 * One page of the grid. A press or an edit in it makes its agent the open one, and its face in the header moves it
 * onto another page (`pane.ts`).
 */
function Pane({ agent, grid, place, split, splitOverCanvas, travels, children }: PaneProps) {
  const handle = useAgentDrag(agent, 'page')
  const lifted = useDragging(agent)
  const others = agentsOf(grid).filter((each) => each !== agent)
  const self = useAgent(agent)
  const partner = useAgent(others.length === 1 ? others[0]! : null)
  // A page at the screen's top leaves room for the floating menu (or the window controls when the menu sits over a wide split canvas).
  const atTop = place.top.part === 0 && place.top.px === 0
  const narrow = place.width.part < 1 || split !== null
  const separateTitle = others.length === 1 ? `Back to ${partner?.title ?? 'the other page'} alone` : `Show the others without ${self?.title ?? 'this agent'}`
  const candidate = split?.candidates.find((item) => item.agent === agent) ?? null
  const splitOwner = split?.owner ?? null
  const info = useMemo<PaneInfo>(
    () => ({
      headerTop: atTop ? (splitOverCanvas ? SPLIT_TOP : AGENT_PAGE_TOP) : LOWER_TOP,
      narrow,
      onHandleDown: handle.onPointerDown,
      separate: () => void separateAgent(agent),
      separateTitle,
      canvas: candidate
        ? {
            showing: splitOwner === candidate.owner,
            kind: candidate.canvas.kind ?? 'page',
            open: () => {
              if (splitOwner !== candidate.owner) useCanvasBoards.getState().selectSplitOwner(candidate.owner)
              else focusBoard(candidate.owner)
            },
          }
        : null,
    }),
    [atTop, splitOverCanvas, narrow, handle, agent, separateTitle, candidate, splitOwner],
  )
  const style = { ...cssOf(place), '--page-gutter': narrow ? 'calc(2% + 14px)' : 'calc(8% + 0px)' } as CSSProperties
  return (
    <motion.section
      data-agent-pane={agent}
      layout={travels ? 'position' : false}
      transition={spring.screen}
      className={cn('@container absolute isolate flex min-h-0 min-w-0 flex-col transition-opacity duration-150', lifted && 'opacity-40')}
      style={style}
      onPointerDownCapture={() => openPane(agent)}
      // WebKit can restore focus to a different pane on window return. Select on interaction, not focus.
      onInputCapture={() => openPane(agent)}
      onClickCapture={event => { if (event.detail === 0) openPane(agent) }}
      onKeyDown={split ? undefined : upToAgents}
    >
      <PaneContext.Provider value={info}>{children}</PaneContext.Provider>
    </motion.section>
  )
}

interface GridLineProps {
  divider: Divider
  grid: Grid
  box: RefObject<HTMLDivElement | null>
  onMoving: (grid: Grid | null) => void
}

/**
 * A line between two pages. Dragged, it resizes them; focused, the arrow keys move it and Home and End take it to
 * either end; a double-click shares the room evenly again between all the pages it stands between. Each page keeps its
 * smallest room (`resized`).
 */
function GridLine({ divider, grid, box, onMoving }: GridLineProps) {
  const upright = divider.axis === 'row'
  const held = useRef<{ rect: DOMRect; from: Grid } | null>(null)
  const roomOf = (rect: DOMRect) => (upright ? rect.width : rect.height)
  const along = (event: { clientX: number; clientY: number }, rect: DOMRect) => (upright ? event.clientX - rect.left : event.clientY - rect.top)
  const room = () => {
    const rect = box.current?.getBoundingClientRect()
    return rect ? roomOf(rect) : 0
  }
  // The store finds the grid by any of its agents.
  const member = agentsOf(grid)[0]!
  const keep = (next: Grid) => resizeGrid(member, grid, next)
  const [back, on] = upright ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']

  return (
    <ResizeHandle
      aria-orientation={upright ? 'vertical' : 'horizontal'}
      aria-label="Resize the agents beside it"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(shareBefore(grid, divider) * 100)}
      data-grid-line
      data-layout-line={divider.line ?? 'lines'}
      data-layout-after={divider.after}
      className="group absolute z-10 touch-none outline-none"
      style={cssOf(divider.place)}
      onPointerDown={() => {
        const rect = box.current?.getBoundingClientRect()
        if (!rect) return
        held.current = { rect, from: grid }
        onMoving(grid)
      }}
      onPointerMove={(event) => {
        const start = held.current
        if (start) onMoving(resized(start.from, divider, along(event, start.rect), roomOf(start.rect)))
      }}
      onPointerUp={(event) => {
        const start = held.current
        if (!start) return
        held.current = null
        resizeGrid(member, start.from, resized(start.from, divider, along(event, start.rect), roomOf(start.rect)))
        onMoving(null)
      }}
      onLostPointerCapture={() => {
        if (!held.current) return
        held.current = null
        onMoving(null)
      }}
      onDoubleClick={() => keep(evened(grid, divider))}
      onKeyDown={(event) => {
        if (event.key === back) keep(nudged(grid, divider, -KEY_STEP, room()))
        else if (event.key === on) keep(nudged(grid, divider, KEY_STEP, room()))
        else if (event.key === 'Home') keep(nudged(grid, divider, -1, room()))
        else if (event.key === 'End') keep(nudged(grid, divider, 1, room()))
        else return
        event.preventDefault()
      }}
    >
      {/* The pages share one surface: a faint line between them says where one ends. A grip shows on hover and focus. */}
      <span aria-hidden="true" className={cn('absolute bg-border', upright ? 'inset-y-4 left-1/2 w-px -translate-x-1/2' : 'inset-x-4 top-1/2 h-px -translate-y-1/2')} />
      <span
        aria-hidden="true"
        className={cn(
          'absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-border-strong opacity-0 transition-opacity duration-[160ms] ease-[ease] group-hover:opacity-60 group-focus-visible:opacity-100 group-active:opacity-100',
          upright ? 'h-10 w-1' : 'h-1 w-10',
        )}
      />
    </ResizeHandle>
  )
}
