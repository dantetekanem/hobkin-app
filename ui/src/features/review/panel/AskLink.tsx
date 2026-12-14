import { Check, MessageCircleQuestion, Search, TriangleAlert } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useStore } from 'zustand'
import { cn } from '@/lib/utils.ts'
import { useSessionStore } from '../state/context.tsx'
import { startInvestigation, type AskReview } from './ask.ts'
import { INVESTIGATION_ACTIONS, type InvestigationScope } from './investigate.ts'

const LINK = 'rv-ask-link flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 font-heading text-[13px] font-semibold [&_svg]:size-3.5'

/** Disclosure only. Its buttons are the only send events, and the chat receipt never counts as proof. */
export function InvestigationMenu({ scope, ask, iconOnly = false, open, setOpen }: {
  scope: InvestigationScope
  ask: AskReview
  iconOnly?: boolean
  open: boolean
  setOpen: (open: boolean) => void
}) {
  const session = useSessionStore()
  const ledger = useStore(session, (state) => state.investigations)
  const entries = useStore(ledger, (state) => state.entries)
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (open) popup.current?.querySelector<HTMLButtonElement>('button')?.focus()
  }, [open])
  const name = `Investigate: ${scope.criterion?.text || scope.gap}`
  return (
    <div className="relative min-w-0 shrink-0" onBlur={(event) => {
      if (open && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }} onKeyDown={(event) => {
      if (!open || event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus()
    }}>
      <button ref={trigger} type="button" data-stop aria-label={name} title={name} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
        className={cn(LINK, iconOnly && 'w-7 justify-center px-0')} onClick={() => setOpen(!open)}>
        <Search aria-hidden="true" />{iconOnly ? null : 'Investigate'}
      </button>
      {open ? (
        <div ref={popup} id={id} role="dialog" aria-label="Read-only investigations" className={cn('absolute right-0 z-10 mt-1 w-60 max-w-[calc(100vw-2rem)] rounded-lg border border-border bg-background p-1.5 shadow-lg', !iconOnly && 'right-auto left-0')}>
          {INVESTIGATION_ACTIONS.map(({ id: actionId, label }) => {
            const entry = entries.findLast((attempt) => !attempt.stale && attempt.scopeKey === scope.key && attempt.actionId === actionId)
            const active = entry?.state === 'in-flight'
            const retry = entry?.state === 'cancelled' || entry?.state === 'failed'
            return (
              <div key={actionId} className="flex flex-col">
                <button type="button" data-stop className="rv-matter min-h-8 rounded-md px-2 text-left font-heading text-[13px] font-semibold"
                  title={entry?.error} onClick={() => active ? ledger.getState().cancel(entry.request) : startInvestigation(session, scope, actionId, ask)}>
                  {active ? `Cancel · ${label}` : retry ? `Retry · ${label}` : label}
                </button>
                {entry?.state === 'answered' ? <span role="status" className="px-2 pb-1 text-xs text-muted-foreground">Sent to the review agent · not verified evidence</span> : null}
                {entry?.state === 'failed' ? <span role="status" className="px-2 pb-1 text-xs text-muted-foreground">{entry.error}</span> : null}
                {entry?.state === 'cancelled' ? <span role="status" className="px-2 pb-1 text-xs text-muted-foreground">Cancelled here; the agent may still receive it.</span> : null}
              </div>
            )
          })}
        </div>
      ) : null}
    </div>
  )
}

export function InvestigationLink({ scope, ask, iconOnly }: { scope: InvestigationScope; ask: AskReview; iconOnly?: boolean }) {
  const [open, setOpen] = useState(false)
  return <InvestigationMenu scope={scope} ask={ask} iconOnly={iconOnly === true} open={open} setOpen={setOpen} />
}

type AskState = 'idle' | 'sending' | 'asked' | 'failed'
const ICON = { idle: MessageCircleQuestion, sending: MessageCircleQuestion, asked: Check, failed: TriangleAlert } as const
const SAID: Record<Exclude<AskState, 'idle'>, string> = { sending: 'Sending…', asked: 'Sent', failed: 'Not sent' }

/**
 * A quick way to discuss one thing with the review's own agent: it sends its words at once, the agent opens beside the
 * review to answer (086-review-rework), and it says so. Its name carries the words it sends. `compact` is the short
 * form, and `iconOnly` the shortest, for a list of one line each, where its name says it.
 */
export function AskLink({ words, ask, compact = false, iconOnly = false, className }: {
  words: string
  /** Sends words to the review's agent. Null where hobkin is not connected, as in a sample review. */
  ask: ((text: string) => Promise<boolean>) | null
  compact?: boolean
  iconOnly?: boolean
  className?: string
}) {
  const [state, setState] = useState<AskState>('idle')
  const Icon = ICON[state]
  const name = !ask ? 'Hobkin is not connected to this sample review' : state === 'failed' ? 'It did not go. The line under the review’s input says why. Click to try again.' : `Discuss with the agent: ${words}`
  return (
    <button
      type="button"
      data-stop
      disabled={!ask || state === 'sending' || state === 'asked'}
      aria-label={name}
      title={name}
      onClick={async () => {
        if (!ask) return
        setState('sending')
        setState((await ask(words)) ? 'asked' : 'failed')
      }}
      className={cn(
        'rv-ask-link flex h-7 shrink-0 items-center gap-1.5 rounded-full px-2.5 font-heading text-[13px] font-semibold transition-[background-color,transform] duration-[140ms] ease-[var(--ease-out)] active:scale-[0.97] disabled:active:scale-100 [&_svg]:size-3.5',
        iconOnly && 'w-7 justify-center px-0',
        state === 'failed' && 'rv-ask-link-failed',
        className,
      )}
    >
      <Icon aria-hidden="true" />
      {iconOnly ? null : state === 'idle' ? (compact ? 'Discuss' : 'Discuss with the agent') : SAID[state]}
    </button>
  )
}
