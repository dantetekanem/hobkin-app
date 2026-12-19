import { motion, useIsPresent } from 'motion/react'
import type { ReactNode } from 'react'
import { spring, tween } from '@/lib/motion.ts'
import { useReduced, useSession } from '../state/context.tsx'
import { briefPlacement, REVIEW_COVER } from './camera.ts'

/** Only the paper catches clicks. A reader can still pan the graph around it. */
export function BriefWindow({ label, left, right, room, verdict, panelHeight = 0, pageKey, children }: {
  label: string
  pageKey?: string
  left: number
  right: number
  room: number
  panelHeight?: number
  verdict?: string
  children: ReactNode
}) {
  const { width, inset } = briefPlacement(room, verdict != null)
  const present = useIsPresent()
  const reduced = useReduced()
  const review = useSession((session) => session.review.id)
  // The first measurement arrives before paint. Never project from the
  // one-pixel placeholder the placement math returns for an unmeasured canvas.
  if (room <= 0) return null
  return (
    <div className="pointer-events-none absolute z-10 flex items-center justify-end" style={{ top: REVIEW_COVER.top, bottom: `calc(${panelHeight}px + max(${REVIEW_COVER.bottom}px, var(--rv-dock-height, 0px)))`, left, right: right + inset }}>
      {/* The decision and steps share the sheet's geometry, not its scroll position or live controls. */}
      <motion.section key={pageKey} aria-label={label} tabIndex={0} inert={!present} aria-hidden={!present}
        data-rv-reader={present ? '' : undefined} data-rv-brief={verdict ? '' : undefined} data-verdict={verdict}
        className="rv-step rv-step-scroll rv-reader pointer-events-auto max-h-full max-w-full focus-visible:outline-ring"
        style={{ width }} layoutId={reduced ? undefined : `review-reader-${review}`}
        initial={verdict && !reduced ? { opacity: 0.75 } : false}
        transition={{ layout: spring.follow, opacity: tween.enter }}
        animate={{ opacity: 1 }} exit={{ opacity: 0, transition: reduced ? { duration: 0 } : tween.exit }}>
        <motion.div className="overflow-x-clip" layout={reduced ? false : 'position'}>{children}</motion.div>
      </motion.section>
    </div>
  )
}
