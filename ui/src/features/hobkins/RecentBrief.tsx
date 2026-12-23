import { History, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { holdStill, useStill } from '@/app/still.ts'
import { spring, tween } from '@/lib/motion.ts'
import type { BriefVisibility } from './recent-brief.ts'

interface RecentBriefProps {
  id: string
  visibility: BriefVisibility
  text: string | null
  onDismiss: () => void
}

/**
 * Floating two-line catch-up brief anchored directly above a durable hobkin's composer after going idle
 * (or on demand via `/recap`). Stays out of the conversation transcript and never alters the agent's context.
 */
export function RecentBrief({ id, visibility, text, onDismiss }: RecentBriefProps) {
  const still = useStill()
  const visible = visibility === 'loading' || (visibility === 'shown' && Boolean(text))

  return (
    <AnimatePresence initial={false}>
      {visible ? (
        <motion.section
          key="recent-brief"
          role="status"
          aria-live="polite"
          aria-label="Recent brief"
          data-agent-recent-brief={id}
          data-agent-recent-brief-state={visibility}
          initial={holdStill({ opacity: 0, transform: 'translateY(8px) scale(0.985)' }, still)}
          animate={holdStill({ opacity: 1, transform: 'translateY(0px) scale(1)', transition: spring.alive }, still)}
          exit={holdStill({ opacity: 0, transform: 'translateY(6px) scale(0.985)', transition: tween.exit }, still)}
          className="mb-2 flex items-start gap-2.5 rounded-2xl border border-border bg-surface/95 px-3.5 py-2 shadow-panel backdrop-blur-sm"
        >
          <History className="mt-[3px] size-3.5 shrink-0 text-muted-foreground/80" aria-hidden="true" />
          {visibility === 'loading' ? (
            <p className="min-w-0 flex-1 text-[12.5px] leading-[1.4] text-muted-foreground">Catching you up…</p>
          ) : (
            <p className="line-clamp-2 min-w-0 flex-1 text-[12.5px] leading-[1.4] text-foreground/90" title={text ?? undefined}>
              {text}
            </p>
          )}
          <button
            type="button"
            onClick={onDismiss}
            aria-label="Dismiss recent brief"
            className="grid size-5 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2 hover:text-foreground"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </motion.section>
      ) : null}
    </AnimatePresence>
  )
}
