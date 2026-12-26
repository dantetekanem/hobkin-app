import { Gauge } from 'lucide-react'
import { useState } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx'
import { useNow } from '@/features/chat/use-now.ts'
import { compactionLimit, contextFill, contextMeter, conversationMetaLine, formatTokens, type AgentContext, type ContextTone, type ConversationMeta } from '#shared/protocol/context.ts'
import { cn } from '@/lib/utils.ts'

const TONE: Record<ContextTone, string> = { plain: 'text-muted-foreground', warn: 'text-warn-fg', bad: 'text-bad-fg' }
const FILL: Record<ContextTone, string> = { plain: 'bg-primary', warn: 'bg-warn-fg', bad: 'bg-bad-fg' }
const TRAIL = 'absolute inset-0 origin-left motion-safe:transition-transform motion-safe:delay-100 motion-safe:duration-200 motion-safe:ease-out'

/** Keep the last position while the count is unknown, so the next reading moves from the real high-water mark. */
function UsageBar({ fill, tone, limit }: { fill: number | null; tone: ContextTone; limit: number | null }) {
  const [last, setLast] = useState(fill)
  if (fill !== null && fill !== last) setLast(fill)
  const position = fill ?? last ?? 0
  const transform = `scaleX(${position})`
  return (
    <span aria-hidden="true" className="relative block h-2 w-full rounded-full bg-border">
      <span className={cn('absolute inset-0 overflow-hidden rounded-full', fill === null && 'invisible')}>
        {/* The delayed edge shows space just freed. On a gain, the bright leading strip settles into the meter color. */}
        <span className={cn(TRAIL, 'bg-ok-fg/60')} style={{ transform }} />
        <span className="absolute inset-0 bg-foreground/75" style={{ clipPath: `inset(0 ${(1 - position) * 100}% 0 0)` }}>
          <span className={cn(TRAIL, FILL[tone])} style={{ transform }} />
        </span>
      </span>
      <span className="absolute inset-0 bg-[repeating-linear-gradient(90deg,transparent_0_calc(10%_-_1px),var(--popover)_calc(10%_-_1px)_10%)]" />
      {fill !== null && fill > 0 && (
        <span
          className="pointer-events-none absolute inset-y-px w-0.5 -translate-x-full rounded-full bg-white shadow-[0_0_2px_white,0_0_5px_var(--primary)]"
          style={{ left: `${fill * 100}%` }}
        >
          <i className="context-spark -rotate-[32deg]" />
          <i className="context-spark rotate-[28deg] [--flight:720ms]" />
          <i className="context-spark -rotate-[124deg] [--flight:890ms]" />
        </span>
      )}
      {limit !== null && (
        <span className="absolute inset-y-0 w-0.5 -translate-x-1/2 rounded-full bg-orange-500 ring-1 ring-popover" style={{ left: `${limit * 100}%` }} />
      )}
    </span>
  )
}

export function ContextMeter({ context, conversation = null }: { context: AgentContext | null; conversation?: ConversationMeta | null }) {
  const [open, setOpen] = useState(false)
  const meter = contextMeter(context)
  // Tick only while the tooltip is actually open on an ongoing conversation, avoiding background re-renders.
  const now = useNow(open && Boolean(conversation?.startedAt) && !conversation?.endedAt, 60_000)
  if (!context || !meter) return null
  const fill = contextFill(context)
  const limit = compactionLimit(context)
  const reading = fill !== null && context.tokens !== null && context.window !== null
    ? `${formatTokens(context.tokens)} / ${formatTokens(context.window)} tokens`
    : context.compacting ? 'Compacting…' : 'Context usage not yet available'
  const metaLine = conversationMetaLine(conversation, now)
  return (
    <Tooltip onOpenChange={setOpen}>
      <TooltipTrigger
        render={
          <span
            data-context-meter=""
            tabIndex={0}
            className={cn(
              'inline-flex h-7 shrink-0 cursor-default items-center gap-1.5 rounded-md px-1.5 text-[12.5px] tabular-nums whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-ring',
              context.compacting ? 'context-compacting relative bg-primary font-semibold text-primary-foreground' : TONE[meter.tone],
            )}
          />
        }
        aria-label={`Context ${meter.text}`}
      >
        <Gauge aria-hidden="true" className="size-3.5" />
        {meter.text}
      </TooltipTrigger>
      <TooltipContent side="bottom" align="end" sideOffset={6}>
        <span className="flex min-w-48 flex-col gap-1.5 py-0.5 tabular-nums">
          <span className="flex items-baseline justify-between gap-3 whitespace-nowrap">
            <span>{reading}</span>
            {context.sessionCostUsd != null && <span><span className="sr-only">Estimated session cost: </span>~${context.sessionCostUsd.toFixed(2)}</span>}
          </span>
          <UsageBar fill={fill} tone={meter.tone} limit={limit} />
          {metaLine ? (
            <span className="text-[11.5px] text-muted-foreground whitespace-nowrap">{metaLine}</span>
          ) : null}
          {limit !== null && <span className="sr-only">Auto-compaction threshold: {context.compactAt?.toLocaleString()} tokens.</span>}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}
