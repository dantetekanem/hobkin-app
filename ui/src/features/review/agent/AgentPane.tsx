import { X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import type { KeyboardEvent } from 'react'
import { reviewAgentWidth } from '@/app/drag-edge.ts'
import { useStill } from '@/app/still.ts'
import { Hob } from '@/avatar/Hob.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { useVoicePaneRef } from '@/features/voice/VoiceOverlay.tsx'
import { HobkinBeside } from '@/features/hobkins/HobkinScreen.tsx'
import { spring } from '@/lib/motion.ts'
import { useReviewAgent } from './agent-store.ts'

/**
 * The review's own agent beside the review (086-review-rework): on the left of the window, at the chat's place and the
 * chat's width plus 10%, the way a durable hobkin's page lies beside its canvas (040-canvas-board). The review stays on the
 * right, a little narrower, and keeps its place. It slides in and out on the spring the right side grows on, so the
 * two move as one.
 *
 * The user, 2026-12-03: "this possibly can have a new agent window showing in the left side (connected to a new durable
 * agent), so context is isolated ... we continue showing the review screen, new agent goes on, load whatever it needs
 * to load and work."
 */
export function AgentSide({ review, shown, width: chatWidth, onBack, onRetry }: {
  review: string | null
  shown: boolean
  /** The chat's width and its divider: what the right side grew over. */
  width: number
  /** Gives the keyboard back to the review. */
  onBack: () => void
  /** Asks the host again, after a start that failed. */
  onRetry: () => void
}) {
  const width = reviewAgentWidth(chatWidth)
  const still = useStill()
  const transition = still ? { duration: 0 } : spring.screen
  return (
    <AnimatePresence initial={false}>
      {shown && review ? (
        <motion.div
          key="agent"
          className="relative h-full shrink-0 overflow-hidden"
          initial={{ width: 0 }}
          animate={{ width, transition }}
          exit={{ width: 0, transition: still ? { duration: 0 } : spring.screenExit }}
        >
          {/* As wide as it will be from the start, so nothing in it wraps again while it slides in. */}
          <div className="absolute inset-y-0 right-0" style={{ width }}>
            <AgentPane review={review} onBack={onBack} onRetry={onRetry} />
          </div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}

/** A key pressed in the agent beside the review, and whether something in it already used the key. */
export interface PaneKey {
  key: string
  meta: boolean
  ctrl: boolean
  alt: boolean
  shift: boolean
  used: boolean
  composing: boolean
}

/**
 * Where a key in the agent beside the review sends the keyboard: back to the review for ⌘D, and for an Escape nothing in
 * the agent used. The talk box uses the first Escape while a turn runs, as the first of the two that stop it, so that
 * one stays its own. Every other key is the agent's.
 */
export function agentPaneKey(press: PaneKey): 'review' | null {
  if (press.composing) return null
  const bare = !press.meta && !press.ctrl && !press.alt && !press.shift
  if (press.meta && !press.ctrl && !press.alt && !press.shift && press.key.toLowerCase() === 'd') return 'review'
  return press.key === 'Escape' && bare && !press.used ? 'review' : null
}

/**
 * The agent's page, or while it starts, a line that says so. Escape in its talk box, when the turn has nothing to stop,
 * and ⌘D give the keyboard back to the review; the agent stays open and goes on working. Its close button ends it, with its history kept.
 */
export function AgentPane({ review, onBack, onRetry }: { review: string; onBack: () => void; onRetry: () => void }) {
  const voiceSeat = useVoicePaneRef(`review:${review}`)
  const agent = useReviewAgent((state) => state.agents[review])
  const close = useReviewAgent((state) => state.close)
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const press = { key: event.key, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey, used: event.defaultPrevented, composing: event.nativeEvent.isComposing }
    if (agentPaneKey(press) !== 'review') return
    event.preventDefault()
    onBack()
  }

  return (
    <aside aria-label="The review's agent" data-review-agent={review} className="relative flex h-full flex-col" onKeyDown={onKeyDown}>
      {/* Where the chat's header was, the window is dragged by the top of the agent, as by a split's page. */}
      <div data-tauri-drag-region className="select-none-chrome absolute inset-x-0 top-0 z-10 h-12" />
      <button
        type="button"
        aria-label="Close the review's agent. Its conversation stays in History."
        title="Close the agent"
        onClick={() => {
          void close(review)
          onBack()
        }}
        className="absolute top-3 right-3 z-20 grid size-8 place-items-center rounded-full text-muted-foreground transition-[background-color,color] duration-[160ms] hover:bg-secondary hover:text-foreground [&_svg]:size-4"
      >
        <X />
      </button>
      {agent?.hobkin ? (
        <HobkinBeside id={agent.hobkin} voiceSeat={voiceSeat} />
      ) : (
        <div ref={voiceSeat} className="relative grid h-full place-items-center px-6 text-center">
          <div className="flex max-w-[280px] flex-col items-center gap-3">
            <Hob mood={agent?.error ? 'confused' : 'searching'} size={72} stage="var(--surface)" />
            {agent?.error ? (
              <>
                <p className="text-[14px] text-pretty text-muted-foreground">The review's agent could not start. {agent.error}</p>
                <button type="button" onClick={onRetry} className="rounded-full bg-secondary px-3.5 py-1.5 font-heading text-[13px] font-semibold">
                  Try again
                </button>
              </>
            ) : (
              <p className="text-[14px] text-muted-foreground">Starting the review's agent…</p>
            )}
            <p className="flex items-center gap-1 text-[12.5px] text-muted-foreground">
              <Kbd>⌘D</Kbd> back to the review
            </p>
          </div>
        </div>
      )}
    </aside>
  )
}
