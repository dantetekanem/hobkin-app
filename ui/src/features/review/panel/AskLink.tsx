import { Check, MessageCircleQuestion, TriangleAlert } from 'lucide-react'
import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useStore } from 'zustand'
import { cn } from '@/lib/utils.ts'
import { useSessionStore } from '../state/context.tsx'
import { startInvestigation, type AskReview } from './ask.ts'
import { INVESTIGATION_ACTIONS, type InvestigationAction, type InvestigationScope } from './investigate.ts'

const LINK = 'rv-matter min-h-7 rounded-md px-2 py-1 text-left font-heading text-[13px] font-semibold'

/** A click sends one scoped request. Its delivery receipt is not a finding. */
export function InvestigationButton({ scope, ask, action, label }: {
  scope: InvestigationScope
  ask: AskReview
  action: InvestigationAction
  label: string
}) {
  const session = useSessionStore()
  const ledger = useStore(session, (state) => state.investigations)
  const entry = useStore(ledger, (state) => state.entries.findLast((attempt) => !attempt.stale && attempt.scopeKey === scope.key && attempt.actionId === action))
  const active = entry?.state === 'in-flight'
  const retry = entry?.state === 'cancelled' || entry?.state === 'failed'
  return (
    <div className="flex min-w-0 flex-col">
      <button type="button" data-stop className={LINK}
        onClick={() => active ? ledger.getState().cancel(entry.request) : startInvestigation(session, scope, action, ask)}>
        {active ? `Cancel · ${label}` : retry ? `Retry · ${label}` : label}
      </button>
      {entry?.state === 'answered' ? <span role="status" className="px-2 pb-1 text-xs text-muted-foreground">Sent to the review agent · not verified evidence</span> : null}
      {entry?.state === 'failed' ? <span role="status" className="px-2 pb-1 text-xs text-muted-foreground">{entry.error}</span> : null}
      {entry?.state === 'cancelled' ? <span role="status" className="px-2 pb-1 text-xs text-muted-foreground">Cancelled here; the agent may still receive it.</span> : null}
    </div>
  )
}

/** Disclosure only. Its buttons are the only send events, and the chat receipt never counts as proof. */
export function InvestigationMenu({ scope, ask, open, setOpen }: {
  scope: InvestigationScope
  ask: AskReview
  open: boolean
  setOpen: (open: boolean) => void
}) {
  const id = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const popup = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (open) popup.current?.querySelector<HTMLButtonElement>('button')?.focus()
  }, [open])
  const name = `Investigate: ${scope.criterion?.text || scope.gap}`
  return (
    <div className="min-w-0" onBlur={(event) => {
      if (open && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
    }} onKeyDown={(event) => {
      if (!open || event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      trigger.current?.focus()
    }}>
      <button ref={trigger} type="button" data-stop aria-label={name} title={name} aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
        className={`${LINK} text-muted-foreground`} onClick={() => setOpen(!open)}>
        More checks
      </button>
      {open ? (
        <div ref={popup} id={id} role="dialog" aria-label="Read-only investigations" className="mt-1 rounded-lg border border-border bg-background p-1.5">
          <p className="px-2 py-1 text-xs text-muted-foreground">Ask the review agent</p>
          {INVESTIGATION_ACTIONS.map(({ id, label }) => (
            <InvestigationButton key={id} scope={scope} ask={ask} action={id} label={label} />
          ))}
        </div>
      ) : null}
    </div>
  )
}

export function InvestigationLink({ scope, ask }: { scope: InvestigationScope; ask: AskReview }) {
  const [open, setOpen] = useState(false)
  return <InvestigationMenu scope={scope} ask={ask} open={open} setOpen={setOpen} />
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
  if (!ask) return null
  const name = state === 'failed' ? 'It did not go. The line under the review’s input says why. Click to try again.' : `Discuss with the agent: ${words}`
  return (
    <button
      type="button"
      data-stop
      disabled={state === 'sending' || state === 'asked'}
      aria-label={name}
      title={name}
      onClick={async () => {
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
