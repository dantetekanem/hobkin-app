import { Gauge } from 'lucide-react'
import { contextCard, contextMeter, type AgentContext, type ContextTone } from '#shared/protocol/context.ts'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx'
import { cn } from '@/lib/utils.ts'

const TONE: Record<ContextTone, string> = { plain: 'text-muted-foreground', warn: 'text-warn-fg', bad: 'text-bad-fg' }

/**
 * How full the agent's context is, beside End (`083-context-meter`), as Pi's footer writes it: `45.2%/272k (auto)`, a
 * warning past 70% and trouble past 90%. Its card, on hover or focus, says what the context holds and how the agent's
 * engine compacts it by itself. Nothing without a reading.
 */
export function ContextMeter({ context }: { context: AgentContext | null }) {
  const meter = contextMeter(context)
  if (!context || !meter) return null
  const card = contextCard(context)
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            data-context-meter=""
            tabIndex={0}
            className={cn(
              'inline-flex h-7 shrink-0 cursor-default items-center gap-1.5 rounded-md px-1.5 text-[12.5px] tabular-nums whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring',
              TONE[meter.tone],
            )}
          />
        }
        aria-label={`Context ${meter.text}. ${card.held} ${card.how}`}
      >
        <Gauge aria-hidden="true" className="size-3.5" />
        {meter.text}
      </TooltipTrigger>
      <TooltipContent side="bottom" align="end" sideOffset={6} className="max-w-xs text-left leading-snug whitespace-normal">
        <span className="flex flex-col gap-1.5">
          <span>{card.held}</span>
          <span className="opacity-80">{card.how}</span>
        </span>
      </TooltipContent>
    </Tooltip>
  )
}
