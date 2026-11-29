import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useRef } from 'react'
import { holdStill, useStill } from '@/app/still.ts'
import { bubbleCue } from '@/features/sound/cues.ts'
import { play } from '@/features/sound/index.ts'
import { spring, tween } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import type { Bubble } from './bubble.ts'

const move = { default: spring.alive, opacity: tween.enter }

/** The greeting or current activity, anchored to hobkin's face. */
export function SpeechBubble({ bubble }: { bubble: Bubble | null }) {
  const still = useStill()
  // A new line hobkin says babbles once. The ref outlives a hot update, so an update does not say the line again.
  const heard = useRef(bubble)
  useEffect(() => {
    const cue = bubbleCue(heard.current, bubble)
    heard.current = bubble
    if (cue) play(cue.name, cue.detail)
  }, [bubble])
  return (
    <AnimatePresence initial={false}>
      {bubble ? (
        <motion.div
          key="bubble"
          layout={!still}
          role={bubble.kind === 'doing' ? 'status' : 'note'}
          initial={holdStill({ opacity: 0, transform: 'translate(-6px, 6px) scale(0.96)' }, still)}
          animate={holdStill({ opacity: 1, transform: 'translate(0px, 0px) scale(1)', transition: move }, still)}
          exit={holdStill({ opacity: 0, transform: 'translate(-4px, 4px) scale(0.96)', transition: tween.exit }, still)}
          transition={move}
          // It grows from its tail, which points at the face.
          style={{ transformOrigin: '0% 100%' }}
          className={cn(
            'group/bubble absolute bottom-0 left-[96px] z-20 flex min-h-6 min-w-0 items-center rounded-full border border-border bg-card px-2.5 text-[12px] shadow-xs',
            'pointer-events-none h-6 select-none', bubble.kind === 'doing' ? 'max-w-[calc(100%-var(--status-reserve,196px))]' : 'max-w-[calc(100%-96px)]',
          )}
        >
          <span aria-hidden="true" className="absolute bottom-[5px] -left-[4.5px] size-2 rotate-45 border-b border-l border-border bg-card" />
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.span
              key={`${bubble.kind}:${bubble.text}`}
              layout={still ? false : 'position'}
              initial={holdStill({ opacity: 0, transform: 'translateY(6px)' }, still)}
              animate={holdStill({ opacity: 1, transform: 'translateY(0px)', transition: move }, still)}
              exit={holdStill({ opacity: 0, transform: 'translateY(-6px)', transition: tween.exit }, still)}
              className="relative min-w-0 truncate"
            >
              <span className={cn(bubble.kind === 'doing' ? 'text-foreground' : 'text-muted-foreground')}>{bubble.text}</span>
            </motion.span>
          </AnimatePresence>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}
