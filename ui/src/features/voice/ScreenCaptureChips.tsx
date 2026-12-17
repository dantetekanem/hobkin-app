import { Monitor, X } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { holdStill, useStill } from '@/app/still.ts'
import { spring, tween } from '@/lib/motion.ts'
import {
  dropScreenCapture,
  formatCaptureDuration,
  screenCapturesOf,
  useScreenCaptures,
  type ScreenCaptureTarget,
} from './screen-capture.ts'

/**
 * Finalized screen captures waiting to go with the next message from a composer,
 * styled alongside QuoteChips and ReportChip.
 */
export function ScreenCaptureChips({ target }: { target: ScreenCaptureTarget }) {
  const captures = useScreenCaptures((state) => screenCapturesOf(state, target))
  const still = useStill()
  return (
    <AnimatePresence initial={false}>
      {captures.map((capture) => {
        const framesLabel = capture.frameCount === 1 ? '1 screenshot' : `${capture.frameCount} screenshots`
        return (
          <motion.div
            key={capture.id}
            initial={holdStill({ opacity: 0, transform: 'translateY(6px)' }, still)}
            animate={holdStill({ opacity: 1, transform: 'translateY(0px)', transition: spring.alive }, still)}
            exit={holdStill({ opacity: 0, transform: 'translateY(4px)', transition: tween.exit }, still)}
            data-part="screen-capture-chip"
            data-screen-capture-id={capture.id}
            className="flex items-center gap-2 px-2 pt-0.5 pb-1.5 text-[13px]"
          >
            <Monitor className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate" title={capture.metadataPath}>
              <span className="font-heading font-medium">Screen capture</span>{' '}
              <span className="text-muted-foreground">
                · {framesLabel} ({formatCaptureDuration(capture.durationMs)}) goes with your next message.
              </span>
            </span>
            <button
              type="button"
              onClick={() => dropScreenCapture(target, capture.id)}
              aria-label={`Drop screen capture (${framesLabel}) from the message`}
              className="flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[12px] text-muted-foreground outline-offset-1 transition-[transform,background-color,color] duration-[140ms] ease-out hover:bg-surface-2 hover:text-foreground active:scale-[0.97]"
            >
              <X className="size-3" aria-hidden="true" />
              Drop
            </button>
          </motion.div>
        )
      })}
    </AnimatePresence>
  )
}
