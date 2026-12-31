import { Menu as MenuPrimitive } from '@base-ui/react/menu'
import { ArrowDown, ArrowUp, ArrowUpToLine, Square, Ungroup, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode, type RefObject } from 'react'
import { Hob } from '@/avatar/Hob.tsx'
import { PalCrab, PalGemini } from '@/avatar/Pals.tsx'
import { usePetChoice } from '@/avatar/use-pet.ts'
import { AgentHood } from '@/components/Mark.tsx'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx'
import { FACE_COLUMN } from '@/features/chat/face-place.ts'
import { agentGroups } from '@/features/hobkins/list.ts'
import { Pulse } from '@/features/pulse/Pulse.tsx'
import { showRows } from '@/features/voice/screen-rows.ts'
import { ScheduleRing } from '@/features/schedules/ScheduleRing.tsx'
import { ChildCluster, ChildFaces } from '@/features/work/ChildAgents.tsx'
import { agentEntry } from '@/features/work/agent-entry.ts'
import { childrenSummary, helpersNow, HOBKIN_HUE } from '@/features/work/child-summary.ts'
import { useMainChildren } from '@/features/work/children.ts'
import { closeAgentsNow } from '@/features/work/end-agent.ts'
import { endTarget } from '@/features/work/talk.ts'
import { hostStore } from '@/lib/host/index.ts'
import { cn } from '@/lib/utils.ts'
import { usePoolVisibility } from '@/lib/host/pool.ts'
import { DelegatedJobs } from './pool-jobs.tsx'
import { moveDockUnit, unitPlacement, useDockOrder, type MoveDirection } from './dock-order.ts'
import { centeredOn, dragged, fadesOf, followedAgent, headsOf, leastHeight, listHeight, ROW, rowsInView, rowTop, stepped, tallest, viewHeight, type DockShape } from './dock-rows.ts'
import { ResizeHandle } from './Divider.tsx'
import { AgentModelPill } from './AgentModelChoice.tsx'
import { useAgentDrag } from './agent-drag.ts'
import { agentInputOf, focusInput, requestCanvasFocus } from './focus.ts'
import { addPreviewToGrid, separateFromGrid, useGrids } from './grid-store.ts'
import { GridGlyph } from './GridGlyph.tsx'
import { gridOf, inGrid, menuItems, namesOf, partnersIn, type Grid } from './grids.ts'
import { agentControls, agentCounts, askAgent, atRest, othersCount, useAgentControl, useAgentWords, useRunningAgents, waitingRowWords, type RunningAgent } from './running-agents.ts'
import { holdStill, useStill } from './still.ts'
import { useView } from './view-store.ts'

/** The face's column beside each agent's box: as wide as the one Hobkin's own face has beside the input (`face-place.ts`). */
const FACE_CELL = { width: FACE_COLUMN } as const
/**
 * What a box keeps from its edges, which are the input's own: its words start where the input's paperclip does, and its
 * model ends where the input's Send does.
 */
const BOX_INSET = 'pr-[7px] pl-4 no-pet:pl-0'

/**
 * The agents working right now, at the bottom of the chat, under the input.
 *
 * Navigation follows pi-extended-teams' activity card. Down from an empty message enters the list.
 * Moving onto an agent shows its canvas at once. A click on an agent shows its canvas to stay, as it is. Enter does
 * too, and puts the keyboard in the agent's input, which is always at the bottom of its canvas. Escape there comes
 * back onto the same agent. Escape in the list, or Up from the first agent, returns to the input and puts the canvas
 * back as it was. Inside the list only Up and Down move: Tab is the menu's again once the keyboard has left it.
 *
 * Each agent's small face shows what it is doing. An agent that waits for the user (a question, or help it
 * asked for) comes first, wears a question mark, and says what it is waiting on. Enter on it, or Command+G
 * from anywhere, opens its question in the same sheet Action Items uses.
 *
 * An agent that spawned helpers shows their small faces beside its model, each showing how it stands. They are not
 * rows of their own: Hobkin cannot open, stop or message them. The helpers Hobkin's own chat spawned stand on one
 * line of their own above the agents while any is out, and the list is drawn for them alone too. Walking passes
 * them by: they are not agents to open.
 *
 * The user's durable Hobkins (034-durable-hobkins) come first with no header, then a thin line, then the agents that
 * come and go under their count. With no agents at work there is neither count nor line. Up and Down walk both
 * groups as one list.
 *
 * A new agent pops up into the list like a bubble rising, and the others make room. The list is not drawn
 * when nothing is running. It shows four agents at a time, or as many as fit the height the user drags its top edge to,
 * and the chat above gives it the room. With more, it follows the selection like a
 * camera: the selected agent glides to the middle, and the edges fade where the list goes on. With no agent on the
 * canvas it goes back to its top. Only the rows in view are drawn, each at its place in the whole list, with the
 * selected one wherever it is (`dock-rows.ts`).
 */
export function AgentsDock() {
  const still = useStill()
  const running = useRunningAgents()
  const { snapshot: pool } = usePoolVisibility()
  // Agents sharing the screen (`091-agents-in-a-grid`): combined screens cluster together in their group, each is
  // marked with how their pages stand, its own lit, and while they show, all their rows are lit.
  const grids = useGrids((state) => state.grids)
  const order = useDockOrder((state) => state.order)
  const { durable, others, walk: agents } = useMemo(() => agentGroups(running, grids, order), [running, grids, order])
  const [contextMenu, setContextMenu] = useState<{ agentId: string; x: number; y: number } | null>(null)
  const openContextMenu = useCallback((agentId: string, x: number, y: number) => {
    setContextMenu({ agentId, x, y })
  }, [])
  // The agents change with every step they take. What voice mode calls them by changes far less.
  const named = JSON.stringify(agents.map(({ id, title, durable }) => ({ id, title, state: durable?.state ?? 'working' })))
  useEffect(() => showRows('agent', JSON.parse(named)), [named])
  const previewAgent = useView((view) => view.previewAgent)
  const endAgentPreview = useView((view) => view.endAgentPreview)
  const openAgentCanvas = useView((view) => view.openAgentCanvas)
  const openAgent = useView((view) => view.openAgent)
  const onAgent = useView((view) => view.screen === 'agent')
  const list = useRef<HTMLDivElement | null>(null)
  /** How far the list is scrolled, which says which rows it draws and which of its edges fade. */
  const [scrollTop, setScrollTop] = useState(0)
  /** One row's height as the page draws it, which every row's place follows. */
  const [row, setRow] = useState(ROW)
  const windowHeight = useWindowHeight()
  const agentsHeight = useView((view) => view.agentsHeight)
  const shape: DockShape = { durable: durable.length, others: others.length, row, tall: Math.min(agentsHeight, tallest(windowHeight)) }
  const whole = listHeight(shape)
  const fades = fadesOf(shape, scrollTop)
  /** The agents now, and the ones the list has drawn before: a row of one of those that comes into view does not arrive again. */
  const present = useMemo(() => new Set(agents.map((agent) => agent.id)), [agents])
  const known = useRef<ReadonlySet<string>>(present)
  const id = useId()
  const helpers = helpersNow(useMainChildren())
  // With No Pet, Hobkin's own face is not drawn, so its row starts at the words.
  const drawsPet = usePetChoice() !== 'none'
  const partners = useMemo(() => partnersIn(menuItems(agents.map((agent) => agent.id), grids)), [agents, grids])
  const shownGrid = onAgent ? gridOf(grids, openAgent) : null

  const measure = () => {
    const element = list.current
    if (element) setScrollTop(element.scrollTop)
  }
  // A list that agents left may be shorter than it was scrolled.
  useEffect(measure, [agents.length])
  useEffect(() => {
    known.current = present
  })
  // A row is as tall as its lines; the first one drawn says how tall, before the page shows the list.
  const hasRows = agents.length > 0
  useLayoutEffect(() => {
    const element = list.current?.querySelector('[data-agent-row]')
    const height = element ? Number.parseFloat(getComputedStyle(element).height) : 0
    if (height > 0) setRow(height)
  }, [hasRows])
  // Whatever chose the agent on the canvas, the list brings its row to the middle, drawn there before the page shows it,
  // as soon as the list has it.
  const followed = followedAgent(onAgent, openAgent, agents)
  useLayoutEffect(() => {
    if (followed) follow(agents.findIndex((agent) => agent.id === followed))
  }, [followed])
  // Off the agents' pages there is no row to follow, whichever way the user left: the browser, the menu, Back.
  useLayoutEffect(() => {
    if (!onAgent) rest()
  }, [onAgent])

  /** Selection is visible immediately; browser-defined smooth scrolling has no entry deadline. */
  const follow = (index: number) => {
    const element = list.current
    if (!element || index < 0) return
    const top = centeredOn(shape, index)
    element.scrollTop = top
    setScrollTop(top)
  }

  /** Takes the list back to its top, where its first agent is. */
  const rest = () => {
    if (list.current?.scrollTop) list.current.scrollTo({ top: 0, behavior: still ? 'auto' : 'smooth' })
  }

  if (agents.length === 0 && helpers.length === 0 && !pool?.jobs.length) return null
  // The selected agent is the one on the canvas.
  const shown = onAgent ? agents.findIndex((agent) => agent.id === openAgent) : -1
  const at = shown < 0 ? null : shown
  const counts = agentCounts(others)
  const heads = headsOf(shape)

  const select = (index: number, direction: 1 | -1) => {
    previewAgent(agents[index]!.id, direction)
    follow(index)
  }

  // A durable Hobkin is never ended from here: x stops only its turn in flight, and while it waits there is none.
  const stop = (agent: RunningAgent) => {
    if (!agent.durable) agentControls.request(agent.id)
    else if (agent.durable.run) agentControls.request(agent.durable.run)
  }

  const backToInput = () => {
    const view = useView.getState()
    if (view.previewReturn !== null || view.previewFrom !== null) endAgentPreview()
    else view.closeAgentCanvas()
    // Leaving an agent already takes the list to its top. With none open, the user may have scrolled it.
    if (!onAgent) rest()
    focusInput()
  }

  // A waiting agent is answered in the question sheet. Any other keeps its canvas, with the keyboard in its input.
  const enter = (index: number) => {
    const agent = agents[index]!
    if (askAgent(agent.id)) return
    openAgentCanvas(agent.id)
    requestCanvasFocus(agentInputOf(agent.id))
  }

  return (
    <div className="select-none-chrome shrink-0 pb-2">
      <div className="conversation-rail">
        <AnimatePresence initial={false}>
          {helpers.length ? (
            <motion.div
              key="helpers"
              data-main-helpers
              initial={holdStill({ opacity: 0, transform: 'translateY(34px) scale(0.5)' }, still)}
              animate={holdStill({ opacity: 1, transform: 'translateY(0px) scale(1)', transition: agentEntry(still) }, still)}
              exit={holdStill({ opacity: 0, transform: 'translateY(0px) scale(0.7)', transition: { duration: 0.18 } }, still)}
              className="flex items-center"
            >
              {drawsPet ? (
                <span className="flex shrink-0 items-center pl-px" style={FACE_CELL}>
                  <span className="grid w-7 shrink-0 place-items-center">
                    <Hob mood="working" size={24} still={still} stage="var(--background)" />
                  </span>
                </span>
              ) : null}
              <span className={cn('flex min-w-0 flex-1 items-center gap-2.5 py-1.5', BOX_INSET)}>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[13px] leading-tight">Hobkin's helpers</span>
                  <span className="block truncate text-[11px] text-muted-foreground">{childrenSummary(helpers)}</span>
                </span>
                <ChildFaces spawned={helpers} hue={HOBKIN_HUE} />
              </span>
            </motion.div>
          ) : null}
        </AnimatePresence>
        {agents.length ? (
          <div className="group/side relative">
            {whole > leastHeight(shape) ? <DockEdge shape={shape} windowHeight={windowHeight} /> : null}
            {/* The fades at the edges say the list goes on, instead of a row cut in half. A list that goes on nowhere has no
                fade to draw. They are on a box that does not scroll: masking the scrolling layer itself triggers stale WebKit
                repaints, which leave rows on screen where they were before the scroll. */}
            <div
              style={{
                maskImage:
                  fades.above || fades.below
                    ? `linear-gradient(to bottom, ${fades.above ? 'transparent' : 'black'}, black ${fades.above}px, black calc(100% - ${fades.below}px), ${fades.below ? 'transparent' : 'black'})`
                    : undefined,
              }}
            >
              <div
                ref={list}
                role="listbox"
                aria-label="Agents working now"
                aria-keyshortcuts="Shift+Enter"
                title="Shift+Enter adds the selected agent to the previous agent screen"
                aria-activedescendant={at === null ? undefined : `${id}-${agents[at]!.id}`}
                // Reached only by Down from an empty message (011 A11). Tab passes by, so it never swaps the canvas.
                tabIndex={-1}
                data-agents-dock
                data-entry-agent={at === null ? agents[0]?.id : undefined}
                // Four rows tall, or as tall as the user dragged it, with room for the headers and the line between the groups.
                className="group/dock overflow-x-hidden overflow-y-auto outline-none [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                style={{ height: viewHeight(shape) }}
                onScroll={measure}
                onBlur={(event) => {
                  const next = event.relatedTarget
                  // Losing the window isn't leaving the list.
                  if (!next && !document.hasFocus()) return
                  // The Stop confirmation, an agent's model choice, or its right-click menu takes the keyboard for a moment.
                  if (useAgentControl.getState().target) return
                  if (next instanceof Element && (next.closest('[data-agent-model]') || next.closest('[data-agent-dock-menu]'))) return
                  // Only Escape or Up cancels a walk. Moving focus elsewhere keeps what the user is reading.
                  const view = useView.getState()
                  if (view.screen === 'agent' && view.openAgent && (view.previewReturn !== null || view.previewFrom !== null)) {
                    view.openAgentCanvas(view.openAgent)
                  }
                }}
                onKeyDown={(event) => {
                  // Restored focus can have no selection. Never act on an unselected row.
                  if (event.key === 'Escape' || (at === null && event.key === 'ArrowUp')) backToInput()
                  else if (at === null && event.key === 'ArrowDown') select(0, 1)
                  else if (at === null) return
                  else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                    // Up from the first agent goes back to the input, the way the list was entered.
                    const next = stepped(at, event.key, agents.length)
                    if (next === 'input') backToInput()
                    else if (next !== at) select(next, event.key === 'ArrowDown' ? 1 : -1)
                  } else if (event.key === 'Enter' && event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
                    addPreviewToGrid(agents[at]!.id)
                  } else if (event.key === 'Enter') enter(at)
                  else if (event.key === 'x' && !event.metaKey && !event.ctrlKey && !event.altKey) stop(agents[at]!)
                  else if (event.key === 'i' && !event.metaKey && !event.ctrlKey && !event.altKey) agentControls.interrupt(agents[at]!.id)
                  else return
                  event.preventDefault()
                }}
              >
                {/* The whole list's height, with each piece at its own place in it, so rows out of view need not be drawn. */}
                <div className="relative" style={{ height: whole }}>
                  <AnimatePresence initial={false} custom={present}>
                    {/* The agents that come and go start under their count, and under a line when durable Hobkins sit above. */}
                    {heads.line === null ? null : <GroupLine key="line" still={still} top={heads.line} whole={whole} />}
                    {heads.head === null ? null : <OthersHead key="head:others" still={still} top={heads.head} whole={whole} count={othersCount(counts)} needYou={counts.needYou} />}
                    {rowsInView(shape, scrollTop, at).map((index) => {
                      const agent = agents[index]!
                      const partner = partners.get(agent.id)
                      const partnerTitles = partner ? namesOf(partner.map((other) => agents.find((each) => each.id === other)?.title ?? 'another agent')) : null
                      const grid = partner ? gridOf(grids, agent.id) : null
                      const above = index > 0 ? agents[index - 1]! : null
                      const below = index + 1 < agents.length ? agents[index + 1]! : null
                      const sameGroup = (other: RunningAgent | null) => other !== null && Boolean(other.durable) === Boolean(agent.durable)
                      const gridAbove = grid !== null && sameGroup(above) && inGrid(grid, above!.id)
                      const gridBelow = grid !== null && sameGroup(below) && inGrid(grid, below!.id)
                      return (
                        <AgentRow
                          key={agent.id}
                          agent={agent}
                          top={rowTop(shape, index)}
                          whole={whole}
                          known={known}
                          selected={index === at}
                          beside={index !== at && shownGrid !== null && inGrid(shownGrid, agent.id)}
                          grid={grid}
                          gridAbove={gridAbove}
                          gridBelow={gridBelow}
                          partnerTitles={partnerTitles}
                          still={still}
                          listId={id}
                          list={list}
                          faceBeside={drawsPet}
                          openAgentCanvas={openAgentCanvas}
                          onContextMenu={openContextMenu}
                        />
                      )
                    })}
                  </AnimatePresence>
                </div>
              </div>
            </div>
            <AgentDockContextMenu
              menu={contextMenu}
              onClose={() => setContextMenu(null)}
              durable={durable}
              others={others}
              grids={grids}
              onStop={stop}
            />
          </div>
        ) : null}
        <DelegatedJobs pool={pool} />
      </div>
    </div>
  )
}

const onWindowResize = (changed: () => void) => {
  window.addEventListener('resize', changed)
  return () => window.removeEventListener('resize', changed)
}
const readWindowHeight = () => window.innerHeight
/** The window's height, which says how tall the list may be dragged. */
const useWindowHeight = () => useSyncExternalStore(onWindowResize, readWindowHeight)

/**
 * The top edge of the list. Dragged up, the list grows and the chat above gives it the room: from the four rows it always
 * has to 40% of the window's height. With the keyboard on it, Up and Down move it by a row and Home and End take it to
 * either end. A double-click goes back to four rows. Nothing at rest: a grip shows while the pointer is over the list.
 */
function DockEdge({ shape, windowHeight }: { shape: DockShape; windowHeight: number }) {
  const resize = useView((view) => view.resizeAgents)
  const drag = useRef<{ y: number; height: number } | null>(null)
  const height = viewHeight(shape)
  const least = leastHeight(shape)
  const to = (next: number) => resize(dragged(shape, windowHeight, next))

  return (
    <ResizeHandle
      aria-orientation="horizontal"
      aria-label="Resize the list of working agents"
      aria-valuemin={least}
      aria-valuemax={Math.max(least, tallest(windowHeight))}
      aria-valuenow={Math.round(height)}
      // It fills the gap under the message box and reaches a little into the list, but never over the box and its buttons.
      className="group/edge absolute inset-x-0 -top-2 z-10 h-2 touch-none outline-none before:top-0! before:-bottom-1!"
      onPointerDown={(event) => {
        drag.current = { y: event.clientY, height }
      }}
      onPointerMove={(event) => {
        if (drag.current) to(drag.current.height + drag.current.y - event.clientY)
      }}
      onPointerUp={() => (drag.current = null)}
      onLostPointerCapture={() => (drag.current = null)}
      onDoubleClick={() => resize(0)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowUp') to(height + shape.row)
        else if (event.key === 'ArrowDown') to(height - shape.row)
        else if (event.key === 'Home') to(least)
        else if (event.key === 'End') to(tallest(windowHeight))
        else return
        event.preventDefault()
      }}
    >
      <span className="absolute top-1/2 left-1/2 h-1 w-10 -translate-x-1/2 -translate-y-1/2 rounded-full bg-border-strong opacity-0 transition-opacity duration-[160ms] ease-[ease] group-hover/side:opacity-40 group-hover/edge:opacity-80 group-focus-visible/edge:opacity-100 group-active/edge:opacity-100" />
    </ResizeHandle>
  )
}

interface AgentRowProps {
  agent: RunningAgent
  /** Where the row sits in the whole list, in pixels. */
  top: number
  /** The whole list's height. A row glides when this or its own place changes, and only then (`glide`). */
  whole: number
  /** The agents the list drew before this row was drawn. */
  known: RefObject<ReadonlySet<string>>
  selected: boolean
  /** It shares the screen with the selected agent, so it is lit too (`091-agents-in-a-grid`). */
  beside?: boolean
  /** The agents it shares the screen with, how their pages stand, and their names. Null for an agent alone. */
  grid?: Grid | null
  /** Adjacent row above or below shares this same combined grid, so the rows visibly link together. */
  gridAbove?: boolean
  gridBelow?: boolean
  partnerTitles?: string | null
  still: boolean
  listId: string
  list: RefObject<HTMLDivElement | null>
  /** The face stands in the face's column, beside its box. With No Pet there is no such column, and it goes into the box. */
  faceBeside: boolean
  openAgentCanvas: (id: string) => void
  onContextMenu: (agentId: string, x: number, y: number) => void
}

/**
 * What a piece of the list glides for: its own place, or the list itself growing or shrinking as agents come and go. The
 * user dragging the list taller moves every row with its edge at once, and a scroll reads no row's place.
 */
const glide = (top: number, whole: number) => `${top}/${whole}`

/**
 * One agent's row. It draws again only when its own agent, or whether it is selected, changes: the list draws for every
 * agent's latest words.
 */
const AgentRow = memo(function AgentRow({ agent, top, whole, known, selected, beside = false, grid = null, gridAbove = false, gridBelow = false, partnerTitles = null, still, listId: id, list, faceBeside, openAgentCanvas, onContextMenu }: AgentRowProps) {
  const asks = agent.asks
  // Dragged onto an agent's page, it joins it there (`091-agents-in-a-grid`).
  const drag = useAgentDrag(agent.id, 'list')
  // A durable Hobkin between turns, or a run waiting for its time: its face holds still and its label says it waits.
  const waits = atRest(agent)
  const faceSize = faceBeside ? (agent.durable ? 22 : 24) : 28
  const face = <AgentHood hue={agent.hue} size={faceSize} mood={agent.mood} asking={Boolean(asks)} working={!waits} />
  const faceCell = (
    <span className="grid w-7 shrink-0 place-items-center no-pet:w-12 no-pet:-mr-2 no-pet:[&_[role=img]]:bg-transparent">
      {/* A durable Hobkin stays: its face sits in a faint ring, apart from the agents that come and go. The ring is lit
          in the sun while it keeps a live schedule. */}
      {agent.durable ? (
        <ScheduleRing agentId={agent.id} activeResearch={agent.activeResearch} className="grid size-7 place-items-center rounded-full ring-1 ring-border-strong/50 no-pet:ring-0">
          {face}
        </ScheduleRing>
      ) : (
        <span className="grid place-items-center rounded-full">{face}</span>
      )}
    </span>
  )
  // Overlap the face by 12px after accounting for each layout's gap.
  const pal = agent.onClaudeCode ? (
    <PalCrab className={cn('z-10', faceBeside ? '-ml-3.5' : '-ml-5')} size={agent.durable ? 22 : 24} mood={agent.mood} asking={Boolean(asks)} working={!waits} />
  ) : agent.onAntigravity ? (
    <PalGemini className={cn('z-10', faceBeside ? '-ml-3.5' : '-ml-5')} size={agent.durable ? 22 : 24} mood={agent.mood} asking={Boolean(asks)} working={!waits} />
  ) : null
  return (
    <motion.div
      layout={still ? false : 'position'}
      layoutDependency={glide(top, whole)}
      transition={agentEntry(still)}
      id={`${id}-${agent.id}`}
      role="option"
      aria-selected={selected}
      aria-label={asks ? `${agent.title}, waiting for you: ${asks}` : waits ? `${agent.title}, ${agent.waits || agent.idle ? agent.doing : 'waiting'}` : undefined}
      aria-describedby={`${id}-${agent.id}-children`}
      data-agent-row={agent.id}
      data-asking={asks ? true : undefined}
      // A new agent bubbles up from below and overshoots a little, like a bubble reaching the surface. One the list
      // drew before, scrolled into view, is simply there.
      initial={known.current.has(agent.id) ? false : holdStill({ opacity: 0, transform: 'translateY(34px) scale(0.5)' }, still)}
      animate={holdStill({ opacity: 1, transform: 'translateY(0px) scale(1)', transition: agentEntry(still) }, still)}
      // An agent that leaves shrinks away where it stood. A row only scrolled out of view goes at once.
      variants={{
        gone: (present?: ReadonlySet<string>) =>
          present?.has(agent.id) ? {} : holdStill({ opacity: 0, transform: 'translateY(0px) scale(0.7)', transition: { duration: 0.18 } }, still),
      }}
      exit="gone"
      style={{ top }}
      // The row keeps the keyboard where it is: a click must not blur the list and end a preview first.
      onMouseDown={(event) => event.preventDefault()}
      onPointerDown={drag.onPointerDown}
      onContextMenu={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onContextMenu(agent.id, event.clientX, event.clientY)
      }}
      // Clicking an agent puts the keyboard on it in the list (once the open has re-rendered), so Up walks
      // to the agent above it, instead of falling back to the message input and recalling the last message.
      onClick={() => {
        openAgentCanvas(agent.id)
        requestAnimationFrame(() => list.current?.focus())
      }}
      // The question mark on the face is the only sign that an agent waits. The row itself stays as any other.
      className="group/agent absolute inset-x-0 flex cursor-default items-center"
    >
      {faceBeside && gridAbove ? (
        <span
          aria-hidden="true"
          data-grid-link="above"
          className={cn(
            'pointer-events-none absolute top-0 left-[14.5px] h-2 w-px transition-colors duration-150',
            selected || beside ? 'bg-foreground/30' : 'bg-border-strong/70',
          )}
        />
      ) : null}
      {faceBeside && gridBelow ? (
        <span
          aria-hidden="true"
          data-grid-link="below"
          className={cn(
            'pointer-events-none absolute bottom-0 left-[14.5px] h-2 w-px transition-colors duration-150',
            selected || beside ? 'bg-foreground/30' : 'bg-border-strong/70',
          )}
        />
      ) : null}
      {!faceBeside && (gridAbove || gridBelow) ? (
        <span
          aria-hidden="true"
          data-grid-link={gridAbove && gridBelow ? 'both' : gridAbove ? 'above' : 'below'}
          className={cn(
            'pointer-events-none absolute left-0 w-[2px] transition-colors duration-150',
            gridAbove ? 'top-0' : 'top-2.5 rounded-t-full',
            gridBelow ? 'bottom-0' : 'bottom-2.5 rounded-b-full',
            selected || beside ? 'bg-foreground/35' : 'bg-border-strong/70',
          )}
        />
      ) : null}
      {faceBeside ? (
        <span className="flex shrink-0 items-center gap-0.5 pl-px">
          {faceCell}
          {pal}
        </span>
      ) : null}
      <span className="flex min-w-0 flex-1 items-center gap-2 py-0.5 pl-2 no-pet:pl-0">
        {faceBeside ? null : faceCell}
        {faceBeside ? null : pal}
        <span className={cn(
          'min-w-0 flex-1 rounded-lg px-2 py-1 transition-colors duration-150',
          gridAbove && 'rounded-t-[4px]',
          gridBelow && 'rounded-b-[4px]',
          selected
            ? 'bg-foreground/[0.08] group-focus-visible/dock:outline-2 group-focus-visible/dock:-outline-offset-2 group-focus-visible/dock:outline-ring'
            : beside
              ? 'bg-foreground/[0.08]'
              : 'group-hover/agent:bg-foreground/[0.04]',
        )}>
          <span className="flex min-w-0 items-center gap-1.5 text-[13px] leading-tight">
            {grid ? (
              <span role="img" aria-label={`On screen with ${partnerTitles ?? 'other agents'}`} className="flex shrink-0 text-muted-foreground">
                <GridGlyph grid={grid} lit={agent.id} />
              </span>
            ) : null}
            <span className="truncate">{agent.title}</span>
          </span>
          <AgentWords agent={agent} />
        </span>
        {/* Its helpers by the agent's own id, as its screen finds them: a durable Hobkin's turn has an id of its own that holds none. */}
        <ChildCluster runId={agent.id} hue={agent.hue} summaryId={`${id}-${agent.id}-children`} />
        {/* The model it works on now, which opens a choice of another (AgentModelChoice.tsx). */}
        <AgentModelPill agent={agent} />
      </span>
    </motion.div>
  )
})

/**
 * What the row says under the agent's name. It follows the agent's latest words itself, so the row, which reads the
 * page's layout each time it draws, does not draw again for each of them. While the host sends its run's pulse, the
 * working line goes ahead of those words, and the whole of them opens on hover.
 */
const AgentWords = memo(function AgentWords({ agent }: { agent: RunningAgent }) {
  const update = useAgentWords(agent)
  const asks = agent.asks
  const waits = agent.durable?.state === 'waiting'
  const run = agent.durable ? agent.durable.run : agent.id
  return asks ? (
      <span className="block truncate text-[11px] text-muted-foreground">{asks}</span>
    ) : agent.waits || agent.idle ? (
      // A run waiting for its time: until when, then its note. A living job between its turns: since when, then its last words. In the same one line.
      <span className="block truncate text-[11px] text-muted-foreground">{waitingRowWords(agent, update)}</span>
    ) : waits ? (
      // Waiting for the next message, with what it said last. One the user has not looked at says so a little louder.
      <span className="block truncate text-[11px] text-muted-foreground">
        <span className={cn(agent.durable?.unseen && 'font-medium text-sun-fg')}>waiting</span>
        {' · '}
        {update ?? agent.project}
      </span>
    ) : (
      // Its project, the phase alone and its latest words, cut to one line. The time and the count are the hover's
      // (the user, 2026-11-24: "i dont need time and token count in these agents. can show when hovering"), with the
      // whole of its words, in the app's soft tooltip rather than the browser's plain one. Before it speaks, the plain
      // phase ("running the tests") stands in for its words.
      <Tooltip>
        <TooltipTrigger render={<span className="block truncate text-[11px] text-muted-foreground" />}>
          {agent.project} · <Pulse run={run} fallback={update ?? agent.doing} noticeFirst phaseOnly after={<> · {update ?? agent.doing}</>} />
        </TooltipTrigger>
        <TooltipContent side="right" align="center" sideOffset={10} className="max-w-xs text-left leading-snug whitespace-normal">
          {/* One column: the time and the count on a quiet line of their own, then the agent's words. */}
          <span className="flex flex-col gap-1">
            <Pulse run={run} fallback={null} className="whitespace-nowrap text-[11px] opacity-70" />
            <span>{update ?? agent.doing}</span>
          </span>
        </TooltipContent>
      </Tooltip>
    )
})

/** A group's small header in the list. It walks with its rows, and Up and Down pass it by. */
function GroupHead({ still, top, whole, children }: { still: boolean; top: number; whole: number; children: ReactNode }) {
  return (
    <motion.div
      aria-hidden="true"
      layout={still ? false : 'position'}
      layoutDependency={glide(top, whole)}
      transition={agentEntry(still)}
      initial={holdStill({ opacity: 0 }, still)}
      animate={holdStill({ opacity: 1 }, still)}
      exit={holdStill({ opacity: 0, transition: { duration: 0.18 } }, still)}
      style={{ top }}
      className="absolute inset-x-0 flex h-6 items-center gap-2"
    >
      {children}
    </motion.div>
  )
}

/** The thin line between the durable Hobkins and the other agents. */
const GroupLine = memo(function GroupLine({ still, top, whole }: { still: boolean; top: number; whole: number }) {
  return (
    <motion.div
      aria-hidden="true"
      layout={still ? false : 'position'}
      layoutDependency={glide(top, whole)}
      transition={agentEntry(still)}
      initial={holdStill({ opacity: 0 }, still)}
      animate={holdStill({ opacity: 1 }, still)}
      exit={holdStill({ opacity: 0, transition: { duration: 0.18 } }, still)}
      style={{ top }}
      className="absolute inset-x-0 my-1.5 h-px bg-border"
    />
  )
})

/**
 * The header over the agents that come and go: how many work, how many wait for their time when some do, and how many
 * need the user. Draws again only for those.
 */
const OthersHead = memo(function OthersHead({ still, top, whole, count, needYou }: { still: boolean; top: number; whole: number; count: string; needYou: number }) {
  return (
    <GroupHead still={still} top={top} whole={whole}>
      <span className="eyebrow">{count}</span>
      {needYou ? (
        <span className="flex items-center gap-1.5 text-[11px] font-medium text-sun-fg">
          <span aria-hidden="true">·</span>
          {needYou === 1 ? '1 needs you' : `${needYou} need you`}
          <Kbd>⌘G</Kbd>
        </span>
      ) : null}
    </GroupHead>
  )
})

/** Right-click context menu for an agent row (or its combined grid group) in the sidebar dock. */
function AgentDockContextMenu({
  menu,
  onClose,
  durable,
  others,
  grids,
  onStop,
}: {
  menu: { agentId: string; x: number; y: number } | null
  onClose: () => void
  durable: readonly RunningAgent[]
  others: readonly RunningAgent[]
  grids: readonly Grid[]
  onStop: (agent: RunningAgent) => void
}) {
  const agent = menu ? (durable.find((each) => each.id === menu.agentId) ?? others.find((each) => each.id === menu.agentId) ?? null) : null
  const anchor = useMemo(
    () =>
      menu
        ? {
            getBoundingClientRect: () => DOMRect.fromRect({ x: menu.x, y: menu.y, width: 0, height: 0 }),
          }
        : null,
    [menu],
  )
  const section = agent ? (agent.durable ? durable : others) : []
  const sectionIds = useMemo(() => section.map((each) => each.id), [section])
  const placement = agent ? unitPlacement(sectionIds, grids, agent.id) : null
  const isGroup = placement?.isGroup ?? false
  const hostState = menu ? hostStore.getState() : null
  const canClose = agent !== null && hostState !== null && endTarget(hostState, agent.id) !== null
  const closeableGroupIds =
    isGroup && placement && hostState ? placement.ids.filter((id) => endTarget(hostState, id) !== null) : []
  const canStop = agent !== null && (!agent.durable || Boolean(agent.durable.run))
  const hasSecondary = canStop || canClose || closeableGroupIds.length >= 2

  const move = (direction: MoveDirection) => {
    if (!agent) return
    moveDockUnit(sectionIds, grids, agent.id, direction)
    onClose()
  }

  return (
    <MenuPrimitive.Root
      open={Boolean(menu && agent)}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <MenuPrimitive.Portal>
        <MenuPrimitive.Positioner
          anchor={anchor}
          side="bottom"
          align="start"
          sideOffset={2}
          className="isolate z-50 outline-none"
        >
          <MenuPrimitive.Popup
            data-slot="dropdown-menu-content"
            data-agent-dock-menu=""
            data-ui-drive-overlay="menu"
            className="z-50 min-w-44 origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-lg bg-popover p-1 text-popover-foreground shadow-md ring-1 ring-foreground/10 duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95"
          >
            {agent && placement ? (
              <>
                <DropdownMenuItem disabled={!placement.canMoveUp} onClick={() => move('up')}>
                  <ArrowUp aria-hidden="true" />
                  {isGroup ? 'Move group up' : 'Move up'}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={!placement.canMoveDown} onClick={() => move('down')}>
                  <ArrowDown aria-hidden="true" />
                  {isGroup ? 'Move group down' : 'Move down'}
                </DropdownMenuItem>
                <DropdownMenuItem disabled={!placement.canMoveTop} onClick={() => move('top')}>
                  <ArrowUpToLine aria-hidden="true" />
                  {isGroup ? 'Move group to top' : 'Move to top'}
                </DropdownMenuItem>
                {isGroup ? (
                  <DropdownMenuItem
                    onClick={() => {
                      separateFromGrid(agent.id)
                      onClose()
                    }}
                  >
                    <Ungroup aria-hidden="true" />
                    Remove from group
                  </DropdownMenuItem>
                ) : null}
                {hasSecondary ? <DropdownMenuSeparator /> : null}
                {canStop ? (
                  <DropdownMenuItem
                    onClick={() => {
                      onStop(agent)
                      onClose()
                    }}
                  >
                    <Square className="size-3.5" aria-hidden="true" />
                    Stop turn
                  </DropdownMenuItem>
                ) : null}
                {canClose ? (
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => {
                      onClose()
                      void closeAgentsNow([agent.id])
                    }}
                  >
                    <X aria-hidden="true" />
                    Close
                  </DropdownMenuItem>
                ) : null}
                {closeableGroupIds.length >= 2 ? (
                  <DropdownMenuItem
                    variant="destructive"
                    onClick={() => {
                      onClose()
                      void closeAgentsNow(closeableGroupIds)
                    }}
                  >
                    <X aria-hidden="true" />
                    Close group
                  </DropdownMenuItem>
                ) : null}
              </>
            ) : null}
          </MenuPrimitive.Popup>
        </MenuPrimitive.Positioner>
      </MenuPrimitive.Portal>
    </MenuPrimitive.Root>
  )
}

/** Moves the keyboard into the agents list. The input calls this when Down is pressed in an empty message. */
export function focusAgentsDock(): boolean {
  const dock = document.querySelector<HTMLElement>('[data-agents-dock]')
  if (!dock) return false
  dock.focus()
  // Only the deliberate keyboard command starts a preview, never a restored focus event.
  const first = dock.dataset.entryAgent
  if (first && document.activeElement === dock) useView.getState().previewAgent(first, 1)
  return true
}
