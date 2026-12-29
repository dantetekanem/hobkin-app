import { ArrowDown, ArrowLeft, ArrowLeftRight, ArrowRight, ArrowUp, Globe, Pin, Presentation, Replace, type LucideIcon } from 'lucide-react'
import { AnimatePresence, motion, useSpring, useTransform, useVelocity, type Variants } from 'motion/react'
import { createPortal } from 'react-dom'
import { CANVAS_CLOSED, type CanvasState } from '#shared/protocol/canvas.ts'
import { AgentHood } from '@/components/Mark.tsx'
import { agentCanvasOwner, isOpen, splitCandidates, splitOwner, windowCanvas } from '@/features/canvas-panel/rules.ts'
import { useCanvasBoards } from '@/features/canvas-panel/store.ts'
import { useHasHost, useHost } from '@/lib/host/index.ts'
import { dragFollow, spring, tween } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { dragPoint, useAgentDrags, type AgentDrag } from './agent-drag.ts'
import { agentsOf, columnsOf, inGrid, PANE_GAP, paneRects, type Rect, type Side } from './grids.ts'
import { useAgent } from './running-agents.ts'
import { useStill } from './still.ts'
import { splitSizes, useView } from './view-store.ts'

/** What the dragged agent's card says it does: the side it takes, beside whom, or whose place. */
interface Landing {
  text: string
  icon: LucideIcon
}

const SIDES: Record<Side, Landing> = {
  left: { text: 'Left', icon: ArrowLeft },
  right: { text: 'Right', icon: ArrowRight },
  top: { text: 'Top', icon: ArrowUp },
  bottom: { text: 'Bottom', icon: ArrowDown },
}

/** Beside a page of a grid, by its agent's name. */
const BESIDE: Record<Side, (name: string) => string> = {
  left: (name) => `Left of ${name}`,
  right: (name) => `Right of ${name}`,
  top: (name) => `Above ${name}`,
  bottom: (name) => `Below ${name}`,
}

/** How far the preview's cards keep from the screen's edges, in pixels. */
const MARGIN = 12

/** An agent's own color at `alpha`, as its face wears it (`AgentHood`). */
const tint = (hue: number, alpha = 1) => `oklch(var(--agent-l, 0.62) 0.11 ${hue} / ${alpha})`

/**
 * What a drag of an agent onto a page shows (`091-agents-in-a-grid`, `agent-drag.ts`). Over the agent screen the page
 * dims under a card for each page letting go makes, at its place: the dragged agent's in its own color, with the side it
 * takes, beside whom, or whose place. When an agent on screen has an open canvas/browser, the preview shows it on the
 * right beside the combined agent cards so the resulting 3-screen layout is clear before dropping.
 */
export function AgentDragLayer() {
  return (
    <>
      <DropPreview />
      {createPortal(<DraggedFace />, document.body)}
    </>
  )
}

function DropPreview() {
  const drag = useAgentDrags((state) => state.drag)
  const still = useStill()
  const surface = drag?.surface ?? drag?.screen ?? null
  return (
    <AnimatePresence>
      {drag && surface ? (
        <motion.div
          key="preview"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-[15]"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: tween.enter }}
          exit={{ opacity: 0, transition: tween.exit }}
        >
          <div className="absolute inset-0 bg-background/60 backdrop-blur-[3px]" />
          <Cards drag={drag} screen={surface} still={still} />
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}

/**
 * The pages letting go makes, at their places on the screen, the dragged agent's lit. Where letting go changes nothing,
 * the screen as it is: a page of the grid says it stays where it is. When an agent in the resulting layout has an open
 * canvas/browser, it stays visible on the right as an additional preview card.
 */
function Cards({ drag, screen, still }: { drag: AgentDrag; screen: Rect; still: boolean }) {
  const target = drag.target
  const near = useAgent(target?.agent ?? null)
  const canvases = useHost((state) => state.canvases)
  const boards = useCanvasBoards((state) => state.boards)
  const preferredOwner = useCanvasBoards((state) => state.preferredSplitOwner)
  const hasHost = useHasHost()
  const conversationWidth = useView((state) => state.conversationWidth)
  const agentWidth = useView(state => state.browserWidths.agent)
  const gridCanvasShare = useView((state) => state.gridCanvasShare)

  const grid = drag.plan?.grid ?? drag.grid
  const activeAgent = drag.plan?.active ?? drag.page
  const gridAgents = grid ? agentsOf(grid) : null
  const canvasOf = (owner: string): CanvasState | null => {
    const host = canvases ? (canvases[owner] ?? CANVAS_CLOSED) : null
    return windowCanvas(host, { closed: boards[owner]?.closed ?? null, dev: null }) ?? (hasHost ? null : CANVAS_CLOSED)
  }
  const activeOwner = agentCanvasOwner(activeAgent)
  const previewPreferred =
    activeAgent !== drag.page && activeOwner && isOpen(canvasOf(activeOwner)) ? activeOwner : preferredOwner
  const previewView = { screen: 'agent', openAgent: activeAgent, gridAgents, preferredOwner: previewPreferred }
  const previewCandidates = splitCandidates(previewView, canvasOf)
  const previewOwner = splitOwner(previewView, canvasOf)
  const previewCanvas = previewOwner ? (previewCandidates.find((candidate) => candidate.owner === previewOwner) ?? null) : null

  let room: Rect = { left: MARGIN, top: MARGIN, width: screen.width - MARGIN * 2, height: screen.height - MARGIN * 2 }
  let canvasRect: Rect | null = null
  if (previewCanvas) {
    const cols = columnsOf(grid)
    const browser = previewCanvas.canvas.kind !== 'drawing' ? { width: agentWidth } : undefined
    const sizes = splitSizes(screen.width, conversationWidth, cols, gridCanvasShare, browser)
    const canvasWidth = sizes.canvasWidth > 0 ? Math.min(sizes.canvasWidth, Math.max(220, screen.width - 260)) : Math.round(screen.width / (cols + 1))
    const pageWidth = Math.max(0, screen.width - canvasWidth)
    if (pageWidth > MARGIN * 2 && canvasWidth > MARGIN * 2) {
      room = { left: MARGIN, top: MARGIN, width: pageWidth - MARGIN - PANE_GAP / 2, height: screen.height - MARGIN * 2 }
      canvasRect = { left: pageWidth + PANE_GAP / 2, top: MARGIN, width: canvasWidth - MARGIN - PANE_GAP / 2, height: screen.height - MARGIN * 2 }
    }
  }

  if (!grid) {
    return (
      <>
        {drag.page ? <Card agentId={drag.page} rect={room} lifted={false} landing={null} still={still} /> : null}
        {previewCanvas && canvasRect ? <CanvasPreviewCard agentId={previewCanvas.agent} kind={previewCanvas.canvas.kind ?? 'page'} rect={canvasRect} still={still} /> : null}
      </>
    )
  }

  const landing = landingOf(drag, near?.title ?? 'this agent')
  // In one order whatever their places, so each card travels to its new place.
  const cards = [...paneRects(room, grid)].sort(([left], [right]) => (left < right ? -1 : 1))
  return (
    <>
      {cards.map(([agent, rect]) => (
        <Card key={agent} agentId={agent} rect={rect} lifted={agent === drag.agent} landing={agent === drag.agent ? landing : null} still={still} />
      ))}
      {previewCanvas && canvasRect ? <CanvasPreviewCard agentId={previewCanvas.agent} kind={previewCanvas.canvas.kind ?? 'page'} rect={canvasRect} still={still} /> : null}
    </>
  )
}

/** Shows the retained split canvas/browser card on the right during a combine drag, noting which agent uses it. */
function CanvasPreviewCard({ agentId, kind, rect, still }: { agentId: string; kind: 'page' | 'drawing'; rect: Rect; still: boolean }) {
  const agent = useAgent(agentId)
  const hue = agent?.hue ?? 0
  const box = { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
  const Icon = kind === 'drawing' ? Presentation : Globe
  return (
    <motion.div
      key="canvas-preview"
      className="absolute flex items-center justify-center overflow-hidden rounded-[22px] border border-border bg-surface-2/80 shadow-panel"
      initial={{ ...box, opacity: 0, scale: 0.96 }}
      animate={{ ...box, opacity: 1, scale: 1 }}
      transition={still ? { duration: 0 } : spring.drop}
    >
      <div className="flex max-w-full flex-col items-center gap-2 px-5 text-center">
        <span className="flex items-center gap-1.5 rounded-full border border-border bg-surface px-2.5 py-1 text-[12px] font-medium text-foreground">
          <Icon className="size-3.5 shrink-0" aria-hidden="true" />
          {kind === 'drawing' ? 'Canvas' : 'Browser'}
        </span>
        <div className="flex max-w-full items-center gap-1.5 text-[13px] text-muted-foreground">
          <AgentHood hue={hue} size={20} mood={agent?.mood ?? 'idle'} working={agent ? !agent.waits : false} />
          <span className="max-w-[20ch] truncate">{agent?.title ?? 'Agent'}</span>
        </div>
      </div>
    </motion.div>
  )
}

/** What the dragged agent's card says: where it goes, beside or instead of `name`, or that it stays where it is. */
function landingOf(drag: AgentDrag, name: string): Landing | null {
  const target = drag.target
  const member = drag.grid !== null && inGrid(drag.grid, drag.agent)
  if (!target || !drag.plan) return member ? { text: 'Where it is', icon: Pin } : null
  if (target.kind === 'replace') {
    return member ? { text: `Swap with ${name}`, icon: ArrowLeftRight } : { text: `In place of ${name}`, icon: Replace }
  }
  // Beside a page alone the side says it all; beside a page of a grid, whose page too.
  return drag.grid ? { text: BESIDE[target.side](name), icon: SIDES[target.side].icon } : SIDES[target.side]
}

/** One page of the preview: the agent's face and name at the middle of where its page will be. */
function Card({ agentId, rect, lifted, landing, still }: { agentId: string; rect: Rect; lifted: boolean; landing: Landing | null; still: boolean }) {
  const agent = useAgent(agentId)
  const hue = agent?.hue ?? 0
  const box = { left: rect.left, top: rect.top, width: rect.width, height: rect.height }
  const Icon = landing?.icon
  return (
    <motion.div
      className={cn(
        'absolute flex items-center justify-center overflow-hidden rounded-[22px]',
        lifted ? 'border-2' : 'border border-border bg-surface-2/90 shadow-panel',
      )}
      style={
        lifted
          ? { borderColor: tint(hue), backgroundColor: tint(hue, 0.13), boxShadow: `0 0 0 5px ${tint(hue, 0.1)}, 0 26px 60px -30px ${tint(hue, 0.6)}` }
          : undefined
      }
      initial={{ ...box, opacity: 0, scale: 0.96 }}
      animate={{ ...box, opacity: 1, scale: 1 }}
      transition={still ? { duration: 0 } : spring.drop}
    >
      <div className="flex max-w-full flex-col items-center gap-2.5 px-5 text-center">
        <AgentHood hue={hue} size={lifted ? 56 : 40} mood={agent?.mood ?? 'idle'} asking={Boolean(agent?.asks)} working={lifted} />
        <span className={cn('max-w-full truncate font-heading font-semibold tracking-[-0.015em]', lifted ? 'text-[16px] text-foreground' : 'text-[14px] text-muted-foreground')}>
          {agent?.title ?? 'This agent'}
        </span>
        {landing && Icon ? (
          <span className="flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[12px] font-medium text-foreground" style={{ backgroundColor: tint(hue, 0.22) }}>
            <Icon className="size-3.5" aria-hidden="true" />
            {landing.text}
          </span>
        ) : null}
      </div>
    </motion.div>
  )
}

/** A face let go on a page shrinks into it; one let go nowhere flies back where it was picked up, and fades there. */
const leave: Variants = {
  gone: (ended: { dropped: boolean } | null) =>
    ended?.dropped
      ? { opacity: 0, scale: 0.6, transition: { duration: 0.16 } }
      : { opacity: 0, scale: 0.9, transition: { opacity: { delay: 0.16, duration: 0.18 }, scale: { duration: 0.3 } } },
}

function DraggedFace() {
  const drag = useAgentDrags((state) => state.drag)
  const ended = useAgentDrags((state) => state.ended)
  const still = useStill()
  return <AnimatePresence custom={ended}>{drag ? <Face key={`face:${drag.agent}`} drag={drag} still={still} /> : null}</AnimatePresence>
}

/** Why letting go here would do nothing, under the face. Nothing where it would. */
function hintOf(drag: AgentDrag): string | null {
  if (drag.overMenu) return 'Let go to cancel'
  if (drag.page === null) return "Open an agent's page to put agents side by side"
  if (drag.screen === null) return 'Drop it on the page'
  if (drag.target === null) return 'Already on screen'
  return null
}

/** The dragged agent, under the pointer: close behind it on a spring, swinging a little as it moves. Under Still it is simply there. */
function Face({ drag, still }: { drag: AgentDrag; still: boolean }) {
  const agent = useAgent(drag.agent)
  const followX = useSpring(dragPoint.x, dragFollow)
  const followY = useSpring(dragPoint.y, dragFollow)
  const swing = useTransform(useVelocity(followX), [-1800, 0, 1800], [-10, 0, 10], { clamp: true })
  const hue = agent?.hue ?? 0
  const hint = hintOf(drag)
  return (
    <motion.div
      aria-hidden="true"
      className="pointer-events-none fixed top-0 left-0 z-[80] origin-top-left"
      style={still ? { x: dragPoint.x, y: dragPoint.y } : { x: followX, y: followY, rotate: swing }}
      variants={leave}
      exit="gone"
    >
      <motion.div
        className="flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-1.5"
        initial={{ opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: drag.target ? 0.94 : 1.04 }}
        transition={still ? { duration: 0 } : spring.alive}
      >
        <span
          className="flex h-10 items-center gap-2 rounded-full border border-border bg-background py-1 pr-4 pl-1.5"
          style={{ boxShadow: `0 14px 34px -14px ${tint(hue, 0.7)}, 0 2px 8px -2px rgb(0 0 0 / 0.18)` }}
        >
          <AgentHood hue={hue} size={28} mood={agent?.mood ?? 'working'} asking={Boolean(agent?.asks)} working />
          <span className="max-w-[24ch] truncate font-heading text-[13px] font-medium text-foreground">{agent?.title ?? 'Agent'}</span>
        </span>
        {hint ? <span className="rounded-full bg-foreground/85 px-2.5 py-0.5 text-[11px] whitespace-nowrap text-background">{hint}</span> : null}
      </motion.div>
    </motion.div>
  )
}
