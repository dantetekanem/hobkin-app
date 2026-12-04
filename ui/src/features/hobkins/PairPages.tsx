import { motion } from 'motion/react'
import { useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { useAgentDrag, useDragging } from '@/app/agent-drag.ts'
import { openPane, resizePair, separateShown } from '@/app/pair-store.ts'
import { clampShare, EVEN, PANE_GAP, partnerOf, type Pair } from '@/app/pairs.ts'
import { useAgent } from '@/app/running-agents.ts'
import { AGENT_PAGE_TOP } from '@/app/screen-layout.ts'
import { useStill } from '@/app/still.ts'
import { upToAgents } from '@/features/work/agent-keys.ts'
import { spring } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { PaneContext, type PaneInfo } from './pane.ts'

/** Where the header of the page under another starts, in pixels from its own top: no menu floats over it. */
const LOWER_TOP = 18
/** How far the line between the pages moves for each arrow key. */
const KEY_STEP = 0.05

/**
 * Two agents' pages on the agent screen (`090-agents-side-by-side`): side by side, or one over the other, each the
 * agent's own page with its header, conversation and talk box, and the line between them that resizes them. `page`
 * draws one agent's page. The pages keep their order in the window as they move, so neither loses its place in its
 * conversation, and they travel to their new places on the screens' spring.
 */
export function PairPages({ pair, page }: { pair: Pair; page: (agent: string) => ReactNode }) {
  const still = useStill()
  const box = useRef<HTMLDivElement | null>(null)
  /** The first page's share while the line is dragged. The pair takes it once the line is let go. */
  const [moving, setMoving] = useState<number | null>(null)
  const share = moving ?? pair.share
  const agents = useMemo(() => [pair.first, pair.second].sort(), [pair.first, pair.second])
  const anchor = useAgent(pair.anchor)
  const other = useAgent(partnerOf(pair, pair.anchor))
  const backTo = anchor?.title ?? other?.title ?? 'one page'

  return (
    <div ref={box} data-agent-pair className={cn('relative flex h-full min-h-0 min-w-0', pair.axis === 'row' ? 'flex-row' : 'flex-col')}>
      {agents.map((agent) => (
        <Pane
          key={agent}
          agent={agent}
          pair={pair}
          grow={agent === pair.first ? share : 1 - share}
          travels={!still && moving === null}
          backTo={backTo}
        >
          {page(agent)}
        </Pane>
      ))}
      <PairLine pair={pair} share={share} box={box} onMoving={setMoving} />
    </div>
  )
}

interface PaneProps {
  agent: string
  pair: Pair
  /** Its share of the room. */
  grow: number
  /** It travels to a new place on a spring, not while the line between the pages is dragged. */
  travels: boolean
  backTo: string
  children: ReactNode
}

/**
 * One page of the pair. A click or the keyboard in it makes its agent the open one, and its face in the header moves it
 * to another side of the screen (`pane.ts`).
 */
function Pane({ agent, pair, grow, travels, backTo, children }: PaneProps) {
  const handle = useAgentDrag(agent, 'page')
  const lifted = useDragging(agent)
  const first = pair.first === agent
  const narrow = pair.axis === 'row'
  const info = useMemo<PaneInfo>(
    () => ({
      headerTop: narrow || first ? AGENT_PAGE_TOP : LOWER_TOP,
      narrow,
      onHandleDown: handle.onPointerDown,
      separate: () => void separateShown(),
      backTo,
    }),
    [narrow, first, handle, backTo],
  )
  const style = { order: first ? 0 : 2, flexGrow: grow, '--page-gutter': narrow ? 'calc(2% + 14px)' : 'calc(8% + 0px)' } as CSSProperties
  return (
    <motion.section
      data-agent-pane={agent}
      layout={travels ? 'position' : false}
      transition={spring.screen}
      className={cn('@container relative flex min-h-0 min-w-0 basis-0 flex-col transition-opacity duration-150', lifted && 'opacity-40')}
      style={style}
      onPointerDownCapture={() => openPane(agent)}
      onFocusCapture={() => openPane(agent)}
      onKeyDown={upToAgents}
    >
      <PaneContext.Provider value={info}>{children}</PaneContext.Provider>
    </motion.section>
  )
}

/**
 * The line between the two pages. Dragged, it resizes them; focused, the arrow keys move it and Home and End take it to
 * either end; a double-click shares the room evenly again. Each page keeps its smallest room (`clampShare`).
 */
function PairLine({ pair, share, box, onMoving }: { pair: Pair; share: number; box: RefObject<HTMLDivElement | null>; onMoving: (share: number | null) => void }) {
  const row = pair.axis === 'row'
  const held = useRef<DOMRect | null>(null)
  const room = () => {
    const rect = box.current?.getBoundingClientRect()
    return rect ? (row ? rect.width : rect.height) : 0
  }
  const shareAt = (event: { clientX: number; clientY: number }, rect: DOMRect) => {
    const size = row ? rect.width : rect.height
    const along = (row ? event.clientX - rect.left : event.clientY - rect.top) - PANE_GAP / 2
    return clampShare(along / (size - PANE_GAP), size, pair.axis)
  }
  const keep = (value: number) => resizePair(pair.first, value, room())
  const [back, on] = row ? ['ArrowLeft', 'ArrowRight'] : ['ArrowUp', 'ArrowDown']

  return (
    <div
      role="separator"
      aria-orientation={row ? 'vertical' : 'horizontal'}
      aria-label="Resize the two agents"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(share * 100)}
      tabIndex={0}
      data-pair-line
      className={cn('group relative z-10 shrink-0 touch-none outline-none', row ? 'w-2.5 cursor-col-resize' : 'h-2.5 cursor-row-resize')}
      style={{ order: 1 }}
      onPointerDown={(event) => {
        const rect = box.current?.getBoundingClientRect()
        if (event.button !== 0 || !rect) return
        event.currentTarget.setPointerCapture(event.pointerId)
        held.current = rect
        onMoving(share)
      }}
      onPointerMove={(event) => {
        if (held.current) onMoving(shareAt(event, held.current))
      }}
      onPointerUp={(event) => {
        const rect = held.current
        if (!rect) return
        held.current = null
        keep(shareAt(event, rect))
        onMoving(null)
      }}
      onPointerCancel={() => {
        held.current = null
        onMoving(null)
      }}
      onDoubleClick={() => keep(EVEN)}
      onKeyDown={(event) => {
        if (event.key === back) keep(share - KEY_STEP)
        else if (event.key === on) keep(share + KEY_STEP)
        else if (event.key === 'Home') keep(0)
        else if (event.key === 'End') keep(1)
        else return
        event.preventDefault()
      }}
    >
      {/* The pages share one surface: a faint line between them says where one ends. A grip shows on hover and focus. */}
      <span aria-hidden="true" className={cn('absolute bg-border', row ? 'inset-y-4 left-1/2 w-px -translate-x-1/2' : 'inset-x-4 top-1/2 h-px -translate-y-1/2')} />
      <span
        aria-hidden="true"
        className={cn(
          'absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-border-strong opacity-0 transition-opacity duration-[160ms] ease-[ease] group-hover:opacity-60 group-focus-visible:opacity-100 group-active:opacity-100',
          row ? 'h-10 w-1' : 'h-1 w-10',
        )}
      />
    </div>
  )
}
