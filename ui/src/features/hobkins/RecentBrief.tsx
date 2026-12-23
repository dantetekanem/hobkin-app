import { History, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import type { HobkinBrief } from '#shared/protocol/hobkins.ts'
import { holdStill, useStill } from '@/app/still.ts'
import { spring, tween } from '@/lib/motion.ts'
import type { BriefVisibility } from './recent-brief.ts'

interface RecentBriefProps {
  id: string
  visibility: BriefVisibility
  brief: HobkinBrief | null
  onDismiss: () => void
}

/**
 * Floating catch-up brief anchored directly above a durable hobkin's composer after going idle
 * (or on demand via `/recap`). Shows what the session is about, its project when applicable,
 * what has been done, and anything pending—without touching the agent's conversation context.
 */
export function RecentBrief({ id, visibility, brief, onDismiss }: RecentBriefProps) {
  const still = useStill()
  const visible = visibility === 'loading' || (visibility === 'shown' && Boolean(brief?.text))
  const structured = Boolean(brief && (brief.about || brief.done || brief.pending))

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
          className="mb-2 rounded-2xl border border-border bg-surface/95 px-3.5 py-2.5 shadow-panel backdrop-blur-sm"
        >
          {visibility === 'loading' ? (
            <div className="flex items-center gap-2.5">
              <History className="size-3.5 shrink-0 text-muted-foreground/80" aria-hidden="true" />
              <p className="min-w-0 flex-1 text-[12.5px] leading-[1.4] text-muted-foreground">Catching you up…</p>
              <button
                type="button"
                onClick={onDismiss}
                aria-label="Dismiss recent brief"
                className="grid size-5 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2 hover:text-foreground"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          ) : structured && brief ? (
            <div className="flex flex-col gap-1.5">
              <div className="flex items-start gap-2">
                <History className="mt-[2px] size-3.5 shrink-0 text-muted-foreground/80" aria-hidden="true" />
                <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  {brief.project ? (
                    <span className="inline-flex shrink-0 items-center rounded-md bg-surface-2 px-1.5 py-px text-[11px] font-medium text-muted-foreground">
                      {brief.project}
                    </span>
                  ) : null}
                  {brief.about ? (
                    <p className="min-w-0 text-[12.5px] font-medium leading-[1.35] text-foreground" title={brief.about}>
                      {brief.about}
                    </p>
                  ) : null}
                </div>
                <button
                  type="button"
                  onClick={onDismiss}
                  aria-label="Dismiss recent brief"
                  className="grid size-5 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2 hover:text-foreground"
                >
                  <X className="size-3.5" aria-hidden="true" />
                </button>
              </div>
              {brief.done || brief.pending ? (
                <div className="flex flex-col gap-1 pl-[22px] text-[12px] leading-[1.4]">
                  {brief.done ? (
                    <p className="line-clamp-2 text-foreground/85" title={brief.done}>
                      <span className="mr-1.5 font-medium text-muted-foreground">Done</span>
                      {brief.done}
                    </p>
                  ) : null}
                  {brief.pending ? (
                    <p className="line-clamp-2 text-foreground/95" title={brief.pending}>
                      <span className="mr-1.5 font-medium text-sun-fg">Pending</span>
                      {brief.pending}
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : (
            <div className="flex items-start gap-2.5">
              <History className="mt-[2px] size-3.5 shrink-0 text-muted-foreground/80" aria-hidden="true" />
              <p className="line-clamp-3 min-w-0 flex-1 text-[12.5px] leading-[1.4] text-foreground/90" title={brief?.text}>
                {brief?.text}
              </p>
              <button
                type="button"
                onClick={onDismiss}
                aria-label="Dismiss recent brief"
                className="grid size-5 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2 hover:text-foreground"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            </div>
          )}
        </motion.section>
      ) : null}
    </AnimatePresence>
  )
}
