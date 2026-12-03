import { Check, MessageCircleQuestion, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { cn } from '@/lib/utils.ts'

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
