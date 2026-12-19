import { ArrowUp, Square } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import type { MouseEvent, ReactNode } from 'react'
import { Kbd } from '@/components/ui/kbd.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx'
import { spring, tween } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import type { QueuedRow } from '../work/talk.ts'

/**
 * The controls every message box shares, the main chat's and each agent's page: the one button that is Send, and Stop
 * while a turn runs, and the quiet rows for what waits for the turn. The keys are `composer-keys.ts`.
 */

export interface SendButtonProps {
  turnRunning: boolean
  canSend: boolean
  stopping: boolean
  onStop: () => void
  onDirectSend?: (event: MouseEvent<HTMLButtonElement>) => void
  /** What the box's sending keys do (`composer-keys.ts`), for the list's entries: Enter steers, Alt+Enter follows up, Command+Enter or Control+Enter interrupts. */
  onSendKey: (action: 'send' | 'follow-up' | 'interrupt') => void
  /** What the button sends to and stops, for a screen reader: "Send", "Stop hobkin", "Stop this agent". */
  sendLabel?: string
  stopLabel?: string
  /** The button's size, where a page's box is larger than the main chat's. */
  className?: string
}

/**
 * How the button looks: Stop while a turn runs, Send in the accent once there is something to send, and a quiet tone
 * until then, so the accent arriving says a message is ready.
 */
const LOOK = {
  stop: 'border-border-strong bg-transparent text-foreground hover:bg-surface-2 disabled:opacity-40',
  ready: 'border-transparent bg-primary text-primary-foreground',
  empty: 'border-transparent bg-surface-2 text-muted-foreground',
} as const

/**
 * Send, and Stop while a turn runs, in the same place and size, so nothing moves when it swaps. Its hover lists the keys
 * for each, and while a turn runs each entry of that list does what its keys do.
 */
export function SendButton({ turnRunning, canSend, stopping, onStop, onSendKey, onDirectSend, sendLabel = 'Send', stopLabel = 'Stop hobkin', className }: SendButtonProps) {
  const icon = 'col-start-1 row-start-1 transition-[opacity,transform] duration-[140ms] ease-out'
  const look = turnRunning ? 'stop' : canSend ? 'ready' : 'empty'
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type={turnRunning || onDirectSend ? 'button' : 'submit'}
            onClick={turnRunning ? onStop : onDirectSend}
            disabled={turnRunning ? stopping : !canSend}
            aria-label={turnRunning ? stopLabel : sendLabel}
            data-chat-stop-control={turnRunning && !stopping}
            data-chat-interrupt-control={turnRunning && !stopping && canSend}
            className={cn(
              'grid size-8 shrink-0 place-items-center rounded-full border outline-offset-2 transition-[transform,opacity,background-color,border-color,color] duration-[140ms] ease-out active:scale-[0.97]',
              LOOK[look],
              className,
            )}
          />
        }
      >
        <ArrowUp className={cn(icon, 'size-4', turnRunning && 'scale-75 opacity-0')} aria-hidden="true" />
        <Square className={cn(icon, 'size-3 fill-current', !turnRunning && 'scale-75 opacity-0')} aria-hidden="true" />
      </TooltipTrigger>
      <TooltipContent>
        {turnRunning ? (
          <span className="-my-0.5 -ml-1.5 grid grid-cols-[auto_auto] items-center gap-x-3">
            <TurnEntry label="Stop" keys={<span className="flex gap-1"><Kbd>esc</Kbd><Kbd>esc</Kbd><Kbd>⌃C</Kbd></span>} onClick={onStop} />
            <TurnEntry label="Steer" keys={<Kbd>↵</Kbd>} disabled={!canSend} onClick={() => onSendKey('send')} />
            <TurnEntry label="Send after the turn" keys={<Kbd>⌥↵</Kbd>} disabled={!canSend} onClick={() => onSendKey('follow-up')} />
            <TurnEntry label="Stop and send now" keys={<span className="flex gap-1"><Kbd>⌘↵</Kbd><Kbd>⌃↵</Kbd></span>} disabled={!canSend} onClick={() => onSendKey('interrupt')} />
          </span>
        ) : (
          <>
            {sendLabel} <Kbd>↵</Kbd>
          </>
        )}
      </TooltipContent>
    </Tooltip>
  )
}

/** One entry of the list Stop shows: what it does to the turn, its keys beside it, and a click that does the same. */
function TurnEntry({ label, keys, disabled, onClick }: { label: string; keys: ReactNode; disabled?: boolean; onClick: () => void }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="col-span-2 grid grid-cols-subgrid items-center rounded-sm px-1.5 py-0.5 text-left transition-colors duration-[140ms] ease-out hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-50"
    >
      <span>{label}</span>
      {keys}
    </button>
  )
}

/**
 * What the user sent that waits for the running turn, a quiet line each with how it waits, newest last, until the turn
 * reads it. Alt+Up brings them back into the box, as Pi's does.
 */
export function QueuedRows({ rows, owner, className }: { rows: readonly QueuedRow[]; owner?: string; className?: string }) {
  return (
    <ul data-chat-queue-target={owner} aria-label="Waiting for this turn" className={cn('flex flex-col px-3', className)}>
      <AnimatePresence initial={false}>
        {rows.map((row, index) => (
          <motion.li
            key={row.key}
            data-chat-queued-entry={row.key}
            initial={{ opacity: 0, transform: 'translateY(4px)' }}
            animate={{ opacity: 1, transform: 'translateY(0px)', transition: spring.alive }}
            exit={{ opacity: 0, transition: tween.exit }}
            className="flex min-w-0 items-center gap-2 pb-1 text-[12.5px] leading-5"
          >
            <span className="eyebrow shrink-0">{row.queue === 'follow-up' ? 'Follow-up' : 'Steer'}</span>
            <span className="min-w-0 flex-1 truncate text-muted-foreground">{row.text}</span>
            {index === rows.length - 1 ? (
              <span className="flex shrink-0 items-center gap-1 text-[11.5px] text-muted-foreground">
                <Kbd>⌥↑</Kbd> edit
              </span>
            ) : null}
          </motion.li>
        ))}
      </AnimatePresence>
    </ul>
  )
}

/** Continue, after the user stopped a turn: the same as Enter in an empty box. */
export function ContinueButton({ onContinue, className }: { onContinue: () => void; className?: string }) {
  return (
    <button
      type="button"
      className={cn(
        'inline-flex h-6 items-center gap-1 rounded-full bg-surface-2 pr-1 pl-2 align-middle text-[12px] font-medium text-foreground outline-offset-1 transition-[transform,background-color] duration-[140ms] ease-out hover:bg-secondary active:scale-[0.97]',
        className,
      )}
      onClick={onContinue}
    >
      Continue
      <Kbd>↵</Kbd>
    </button>
  )
}

/** A message of pictures alone, in words. */
export const imagesLine = (count: number) => (count === 1 ? '1 image' : `${count} images`)
