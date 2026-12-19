import { ChevronLeft, ChevronRight } from 'lucide-react'
import { useIsPresent } from 'motion/react'
import { memo, useCallback, useMemo } from 'react'
import { Kbd } from '@/components/ui/kbd.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx'
import { ARROW, turnedArrow } from '../graph/navigate.ts'
import { useReduced, useSession, useSessionStore } from '../state/context.tsx'
import { awayFrom, pagerOf, type PagerPosition } from './pager.ts'

/** Room for each position, and the most the row of them takes: a long story packs its positions closer, in one row. */
const POSITION = 13
const MOST = 320
const LONG = 32
const PILL_WIDTH = 22

/** The step pager: seen steps are filled, the current one is wide, and each button goes straight to its step. */
export function Rail() {
  const store = useSessionStore()
  const { steps, index: step } = useSession((session) => session.walk)
  const request = useSession((session) => session.review.change.title)
  const seen = useSession((session) => session.story.seen)
  const away = useSession((session) => awayFrom(session.story))
  const pending = useSession((session) => session.pendingDigits)
  const flow = useSession((session) => session.view.flow)
  const reduced = useReduced()
  const present = useIsPresent()
  const pick = useCallback((index: number) => store.getState().walkTo(index), [store])
  const pager = useMemo(() => {
    const labeled = steps[0]?.kind === 'outcome' && request ? [{ id: steps[0].id, title: request }, ...steps.slice(1)] : steps
    return pagerOf({ steps: labeled, step, seen, away, pending })
  }, [away, pending, request, seen, step, steps])
  const gap = steps.length > LONG ? 1 : 3

  return (
    <nav aria-label="Steps" inert={!present} aria-hidden={!present} data-away={away} className="rv-float rv-pager pointer-events-auto min-w-0">
      <PagerArrow label={away ? `Back to step ${step + 1}` : 'Previous step'} keys={ARROW[turnedArrow('left', flow)]} disabled={!pager.back} delta={-1} />
      <div className="rv-pager-middle min-w-0">
        <span className="rv-pager-label" aria-live="polite" aria-label={pending || away ? undefined : `${pager.label}, ${pager.positions.filter((position) => position.seen).length} seen`}>
          {pending ? (
            // A digit waiting for a second one: the number typed so far, in the accent, until it is taken.
            <span className="rv-pager-typed">{pager.label}</span>
          ) : away ? (
            <button type="button" onClick={() => store.getState().back()} className="underline underline-offset-2">{pager.label}</button>
          ) : (
            <>
              Step <b>{step + 1}</b> of {steps.length}
            </>
          )}
        </span>
        <ol className="rv-dots relative" style={{ width: Math.min(MOST, steps.length * POSITION + 12), gap }}>
          {pager.positions.map((position) => (
            <PagerDot key={steps[position.index]!.id} {...position} selected={!away && position.current} pick={pick} />
          ))}
          {steps[step] && <ActivePill step={step} total={steps.length} gap={gap} away={away} reduced={reduced} />}
        </ol>
      </div>
      <PagerArrow label="Next step" keys={ARROW[turnedArrow('right', flow)]} disabled={!pager.next} delta={1} />
    </nav>
  )
}

/** Native buttons take their settled widths immediately. Only the pointer-transparent accent moves. */
function ActivePill({ step, total, gap, away, reduced }: { step: number; total: number; gap: number; away: boolean; reduced: boolean }) {
  const other = total - 1
  // Match .rv-dot's flex geometry: each passive dot takes its share of the free width, clamped to 2–10px.
  // The row is centered even when that clamp leaves slack. Count strides from its midpoint, using the actual width.
  const stride = other ? `(${gap}px + clamp(2px, (100% - ${PILL_WIDTH + other * gap}px) / ${other}, 10px))` : '0px'
  return (
    <li aria-hidden="true" className="pointer-events-none absolute inset-0 grid place-items-center" style={{
      transform: `translateX(calc(${step - other / 2} * ${stride}))`,
      transition: reduced ? 'none' : 'transform var(--dur-fast) var(--ease-in-out)',
    }}>
      <span className="h-[6px] rounded-full" style={{
        width: PILL_WIDTH, background: 'var(--hb-accent)', boxShadow: '0 0 0 1px var(--rv-ring-edge)', opacity: away ? 0.45 : 1,
        transition: reduced ? 'none' : 'opacity var(--dur-fast) var(--ease-out)',
      }} />
    </li>
  )
}

const PagerDot = memo(function PagerDot({ index, title, current, seen, selected, pick }: PagerPosition & { selected: boolean; pick: (index: number) => void }) {
  return (
    <li className="contents">
      <Tooltip>
        <TooltipTrigger render={
          <button type="button" className="rv-dot" data-current={current} data-seen={seen}
            aria-current={selected ? 'step' : undefined} aria-label={`Step ${index + 1}: ${title}`} onClick={() => pick(index)} />
        }>
          <i hidden={current} className="rounded-full" />
        </TooltipTrigger>
        <TooltipContent sideOffset={8}>
          <span className="text-background/60">{index + 1}</span> {title}
        </TooltipContent>
      </Tooltip>
    </li>
  )
})

const PagerArrow = memo(function PagerArrow({ label, keys, disabled, delta }: { label: string; keys: string; disabled: boolean; delta: -1 | 1 }) {
  const store = useSessionStore()
  return (
    <Tooltip>
      <TooltipTrigger render={<button type="button" aria-label={label} disabled={disabled} onClick={() => store.getState().step(delta)} className="rv-pager-arrow" />}>
        {delta < 0 ? <ChevronLeft /> : <ChevronRight />}
      </TooltipTrigger>
      <TooltipContent sideOffset={8}>
        {label} <Kbd>{keys}</Kbd>
      </TooltipContent>
    </Tooltip>
  )
})
