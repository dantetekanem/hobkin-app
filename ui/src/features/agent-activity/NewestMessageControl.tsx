import { ArrowDown } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { Kbd } from '@/components/ui/kbd.tsx'
import { holdStill } from '@/app/still.ts'
import { spring, tween } from '@/lib/motion.ts'

/** The action for returning a transcript to its newest message. Keep the sticky placement with the transcript. */
export function NewestMessageControl({ pinned, onJump, still }: { pinned: boolean; onJump: () => void; still: boolean }) {
  return (
    <AnimatePresence>
      {pinned ? null : (
        <motion.button
          type="button"
          data-agent-newest
          onClick={onJump}
          initial={holdStill({ opacity: 0, transform: 'translateY(10px) scale(0.96)' }, still)}
          animate={holdStill({ opacity: 1, transform: 'translateY(0px) scale(1)', transition: spring.alive }, still)}
          exit={holdStill({ opacity: 0, transform: 'translateY(10px) scale(0.96)', transition: tween.exit }, still)}
          className="pointer-events-auto absolute bottom-0 flex h-8 items-center gap-1.5 rounded-full border border-border bg-card pr-1.5 pl-3 text-[12px] font-medium shadow-panel transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2"
        >
          <ArrowDown className="size-3.5" aria-hidden="true" />
          Newest message
          <Kbd>End</Kbd>
        </motion.button>
      )}
    </AnimatePresence>
  )
}
