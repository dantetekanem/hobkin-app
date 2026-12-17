import { Globe, Presentation } from 'lucide-react'
import { motion } from 'motion/react'
import { agentInputOf, requestCanvasFocus } from '@/app/focus.ts'
import { openPane } from '@/app/grid-store.ts'
import { useAgent } from '@/app/running-agents.ts'
import { useStill } from '@/app/still.ts'
import { AgentHood } from '@/components/Mark.tsx'
import { useSlice } from '@/integration/use-slice.ts'
import { spring, tween } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import './canvas-control.css'
import { CanvasView } from './CanvasView.tsx'
import { canvasControlOf, useCanvasControl } from './control.ts'
import { CANVAS_TOP, type SplitCandidate } from './rules.ts'
import { useCanvasBoards } from './store.ts'
import { useArrival, type ActiveSplit } from './use-board.ts'

/** An agent's own color at `alpha`, matching `AgentHood` and `AgentDragLayer`. */
const tint = (hue: number, alpha: number) => `oklch(var(--agent-l, 0.62) 0.11 ${hue} / ${alpha})`

/**
 * An agent's canvas in its split (`040-canvas-board`, `091-agents-in-a-grid`): at the right, sliding in from the right
 * edge on the same spring as the page moving over the chat. Under Still it only fades. Shows which agent is currently
 * using the canvas/browser and lets the user switch between open canvases when multiple agents share a grid.
 */
export function CanvasPane({ split, width }: { split: ActiveSplit; width: number }) {
  const still = useStill()
  const arrived = useArrival(spring.screen.duration)
  const control = useCanvasControl(split.owner)

  return (
    <motion.aside
      aria-label="Canvas"
      data-canvas-split-owner={split.owner}
      data-canvas-split-agent={split.agent}
      className="absolute inset-y-0 right-0 flex flex-col overflow-hidden rounded-l-[26px] bg-surface shadow-float"
      style={{ width }}
      initial={still ? { opacity: 0 } : { transform: 'translateX(100%)' }}
      animate={still ? { opacity: 1, transition: tween.enter } : { transform: 'translateX(0%)', transition: spring.screen }}
      exit={still ? { opacity: 0, transition: tween.exit } : { transform: 'translateX(100%)', transition: spring.screenExit }}
    >
      <div aria-hidden="true" className="cb-panel-aurora" data-controlled={control.active ? 'true' : undefined}>
        <span className="cb-panel-aurora-wash" />
        <span className="cb-panel-aurora-beam" />
      </div>
      <div className="absolute inset-x-0 bottom-0 flex min-h-0 flex-col rounded-bl-[26px]" style={{ top: CANVAS_TOP }}>
        <CanvasOwnerBar split={split} controlled={control.active} />
        <CanvasView key={split.owner} owner={split.owner} agent={split.agent} arrived={arrived} className="min-h-0 flex-1 rounded-bl-[26px]" />
      </div>
    </motion.aside>
  )
}

/**
 * Attribution strip at the top of a split canvas: clearly names the agent using this browser/canvas (with its colored
 * face), focuses that agent on click, and offers compact pills to switch when multiple grid agents have open canvases.
 */
export function CanvasOwnerBar({ split, controlled }: { split: ActiveSplit; controlled: boolean }) {
  const kind = split.canvas.kind ?? 'page'
  const Icon = kind === 'drawing' ? Presentation : Globe
  const roleLabel = controlled ? 'Controlling' : kind === 'drawing' ? 'Drawing' : 'Using browser'
  const multiple = split.candidates.length > 1

  return (
    <div
      data-canvas-owner-bar
      data-canvas-owner-agent={split.agent}
      className="relative z-10 flex h-9 shrink-0 items-center gap-1.5 border-b border-border bg-surface/95 px-2.5 text-[12px]"
    >
      <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {split.candidates.map((candidate) => (
          <OwnerPill
            key={candidate.owner}
            candidate={candidate}
            active={candidate.owner === split.owner}
            multiple={multiple}
          />
        ))}
      </div>
      <span className={cn('flex shrink-0 items-center gap-1 text-[11px] font-medium whitespace-nowrap', controlled ? 'text-foreground' : 'text-muted-foreground')}>
        {controlled ? (
          <span aria-hidden="true" className="cb-control-dot size-1.5 shrink-0 rounded-full" />
        ) : (
          <Icon className="size-3 shrink-0" aria-hidden="true" />
        )}
        <span>{roleLabel}</span>
      </span>
    </div>
  )
}

function OwnerPill({ candidate, active, multiple }: { candidate: SplitCandidate; active: boolean; multiple: boolean }) {
  const agent = useAgent(candidate.agent)
  const slice = useSlice('browser')
  const hue = agent?.hue ?? 0
  const title = agent?.title ?? 'Agent'
  const working = agent ? !agent.waits : false
  const busy = !active && canvasControlOf(slice, candidate.owner, working).active

  const onClick = () => {
    if (!active) {
      useCanvasBoards.getState().selectSplitOwner(candidate.owner)
      return
    }
    openPane(candidate.agent)
    requestCanvasFocus(agentInputOf(candidate.agent))
  }

  return (
    <button
      type="button"
      data-canvas-owner-pill={candidate.agent}
      aria-pressed={multiple ? active : undefined}
      title={active ? `Focus ${title}` : `Show ${title}'s ${candidate.canvas.kind === 'drawing' ? 'canvas' : 'browser'}`}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      style={
        active
          ? {
              backgroundColor: tint(hue, 0.14),
              borderColor: tint(hue, 0.42),
            }
          : undefined
      }
      className={cn(
        'flex h-6 min-w-0 items-center gap-1.5 rounded-full border px-2 font-heading text-[12px] font-medium tracking-[-0.01em] transition-colors duration-[160ms] ease-[ease]',
        active
          ? 'max-w-[26ch] text-foreground hover:brightness-95 dark:hover:brightness-110'
          : 'max-w-[18ch] border-transparent text-muted-foreground hover:bg-surface-2 hover:text-foreground',
      )}
    >
      <AgentHood hue={hue} size={16} mood={agent?.mood ?? 'idle'} asking={Boolean(agent?.asks)} working={working} />
      <span className="min-w-0 truncate">{title}</span>
      {busy ? <span aria-hidden="true" className="cb-control-dot size-1.5 shrink-0 rounded-full" /> : null}
    </button>
  )
}
