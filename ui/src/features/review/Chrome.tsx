import { Maximize, RotateCcw } from 'lucide-react'
import { AnimatePresence, motion, useTransform } from 'motion/react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Unit } from '#shared/review/assessment.ts'
import { Kbd } from '@/components/ui/kbd.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx'
import { spring, tween } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import type { AskCommand } from './panel/ask.ts'
import { NoteInput } from './panel/notes.tsx'
import { proofRoom } from './proof/beside.ts'
import { useReduced, useReviewMemory, useRig, useSession, useSessionStore } from './state/context.tsx'
import { MODE_KEYS, type ReviewMode } from './story/mode.ts'
import { LOOK_KEY } from './state/look.ts'
import { Rail } from './story/Rail.tsx'
import { uncoveredMiddle } from './story/useCamera.ts'

/** How long a word from the review stays before it goes by itself. */
const NOTICE_MS = 2600

/**
 * A short word from the review, such as that every node that needs the reviewer is seen (spec 053): under the frame's
 * menus, in the middle of what the panels leave uncovered, and gone by itself. Each press that asks says it again.
 */
export function Notice() {
  const rig = useRig()
  const notice = useSession((session) => session.notice)
  const [shown, setShown] = useState(notice)
  useEffect(() => {
    if (!notice) return
    setShown(notice)
    const gone = setTimeout(() => setShown(null), NOTICE_MS)
    return () => clearTimeout(gone)
  }, [notice])
  const place = useTransform(() => `translateX(calc(-50% + ${uncoveredMiddle(rig)}px))`)
  return (
    <motion.div role="status" className="pointer-events-none absolute top-[120px] left-1/2 z-30" style={{ transform: place }}>
      <AnimatePresence>
        {shown ? (
          <motion.p
            key={shown.key}
            className="rv-float flex h-9 items-center rounded-full px-4 font-heading text-[14px] font-medium whitespace-nowrap"
            initial={{ opacity: 0, transform: 'translateY(-6px) scale(0.98)' }}
            animate={{ opacity: 1, transform: 'translateY(0px) scale(1)', transition: tween.enter }}
            exit={{ opacity: 0, transition: tween.exit }}
          >
            {shown.text}
          </motion.p>
        ) : null}
      </AnimatePresence>
    </motion.div>
  )
}

// `pressable` gives the round buttons the hover and pressed layer every row and card that acts has (spec 053).
const ROUND = 'rv-float pressable pointer-events-auto grid size-9 place-items-center rounded-full text-foreground transition-[scale] duration-[140ms] ease-[var(--ease-out)] active:scale-[0.94] [&_svg]:size-4'

/** A round floating button with its name and key in a tooltip. */
function RoundButton({ label, keys, onClick, children, className }: { label: string; keys?: string; onClick: () => void; children: React.ReactNode; className?: string }) {
  const reduced = useReduced()
  return (
    <Tooltip>
      <TooltipTrigger render={<motion.button layout={reduced ? false : 'position'} transition={spring.follow} type="button" aria-label={label} onClick={onClick} className={cn(ROUND, className)} />}>{children}</TooltipTrigger>
      <TooltipContent sideOffset={8}>
        {label} {keys ? <Kbd>{keys}</Kbd> : null}
      </TooltipContent>
    </Tooltip>
  )
}

const CHOICES: { id: ReviewMode | 'code'; label: string; keys: string; tip: string }[] = [
  { id: 'code', label: 'Code', keys: LOOK_KEY, tip: 'The change as a diff, file by file, with comments and questions on its lines' },
  { id: 'roam', label: 'Free Roam', keys: MODE_KEYS.roam, tip: 'Move between nodes as you like, with nothing leading. Starts on the whole graph' },
  { id: 'story', label: 'Brief', keys: MODE_KEYS.story, tip: 'Return to the decision, then open any part of the story' },
]

/**
 * "Code | Free Roam | Story" (specs 032 and 071): how the review is read, at the bottom, with each choice's key on it, in
 * the order the keys sit on the keyboard. Code is the code view. Free Roam and Story are the graph's modes: a click on
 * either, the one on or the other, starts it from the beginning, from the code view too. The keyboard goes back to the
 * review.
 */
export function ModeSwitch() {
  const store = useSessionStore()
  const mode = useSession((session) => session.mode)
  const look = useSession((session) => session.look)
  const review = useSession((session) => session.review.id)
  const reduced = useReduced()
  return (
    <motion.div layout={reduced ? false : 'position'} transition={spring.follow} role="group" aria-label="How to read the review" className="rv-float pointer-events-auto flex h-9 shrink-0 items-center gap-0.5 rounded-full p-1">
      {CHOICES.map((choice) => {
        const on = choice.id === 'code' ? look === 'code' : look === 'graph' && mode === choice.id
        return (
          <Tooltip key={choice.id}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-pressed={on}
                  onClick={(event) => {
                    if (choice.id === 'code') store.getState().setLook('code')
                    else store.getState().setMode(choice.id)
                    event.currentTarget.closest<HTMLElement>('[data-rv-root]')?.focus({ preventScroll: true })
                  }}
                  className={cn(
                    'relative isolate flex h-7 items-center gap-1.5 rounded-full px-2.5 font-heading text-[13px] font-semibold whitespace-nowrap transition-colors duration-[160ms] ease-[var(--ease-out)]',
                    on ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
                  )}
                />
              }
            >
              {on ? (
                <motion.span aria-hidden className="absolute inset-0 -z-10 rounded-full bg-secondary"
                  layoutId={reduced ? undefined : `review-mode-${review}`} transition={spring.follow} />
              ) : null}
              {choice.label}
              <Kbd>{choice.keys}</Kbd>
            </TooltipTrigger>
            <TooltipContent sideOffset={8}>{choice.tip}</TooltipContent>
          </Tooltip>
        )
      })}
    </motion.div>
  )
}

/**
 * The bottom of the screen: the rail in the middle, the whole-graph button at its side, and under them the review's
 * input, where a comment is written and hobkin asked (`NoteInput`). "Free Roam | Story" leads the row; in Free Roam no
 * step leads, so the rail is not shown. It rides up on the code panel, and keeps to the middle of what the steps panel
 * leaves uncovered.
 *
 * Controls mount at their final position. A background webview can suspend the entrance halfway through.
 */
export function Dock({ room, ask, units, brief }: { room: number; ask: AskCommand | null; units?: readonly Unit[] | undefined; brief: boolean }) {
  const store = useSessionStore()
  const rig = useRig()
  const review = useSession((session) => session.review)
  const moved = useReviewMemory((memory) => Object.keys(memory.of(review).positions).length > 0)
  const story = useSession((session) => session.mode === 'story')
  const reduced = useReduced()
  // The proof beside the graph takes its width from what is left; one that covers the graph covers this too.
  const proof = useSession((session) => session.proof != null)
  const beside = proof ? proofRoom(room) : null
  const left = beside && !beside.covers ? room - beside.width : room
  // One transform on one element carries everything here above the code panel and clear of the steps panel.
  const lift = useTransform(() => `translateX(${uncoveredMiddle(rig)}px) translateY(${-rig.panel.get()}px)`)

  // Reserve the dock's actual height as the composer grows or the controls wrap.
  // The graph framing stays fixed so typing never pans the camera.
  const dock = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const element = dock.current
    const root = element?.closest<HTMLElement>('[data-rv-root]')
    if (!element || !root) return
    const fit = () => root.style.setProperty('--rv-dock-height', `${element.offsetHeight}px`)
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--rv-dock-height')
    }
  }, [])

  return (
    <motion.div ref={dock} className="rv-dock pointer-events-none absolute inset-x-0 bottom-0 z-10" style={{ transform: lift }}>
      {/* Only as wide as what the steps panel and the proof leave, so the rail never slides under them. */}
      <div className="mx-auto flex flex-col items-center gap-2.5 px-3.5 py-3.5" style={{ maxWidth: Math.max(240, left) }}>
        <div className="relative flex max-w-full flex-wrap items-center justify-center gap-2">
          <ModeSwitch />
          <RoundButton label="The whole graph" keys="G" onClick={() => store.getState().leave() || store.getState().refit()}>
            <Maximize />
          </RoundButton>
          <AnimatePresence initial={false} mode="popLayout">
            {story && !brief ? (
              <motion.div key="rail" className="min-w-0"
                initial={reduced ? false : { opacity: 0.65, transform: 'translateY(5px)' }}
                animate={{ opacity: 1, transform: 'translateY(0px)', transition: tween.enter }}
                exit={{ opacity: 0, transform: reduced ? 'none' : 'translateY(5px)', transition: reduced ? { duration: 0 } : tween.exit }}>
                <Rail />
              </motion.div>
            ) : null}
          </AnimatePresence>
          {moved && !brief ? (
            <RoundButton label="Put the nodes back" onClick={() => store.getState().resetLayout()}>
              <RotateCcw />
            </RoundButton>
          ) : null}
        </div>
        <NoteInput ask={ask} units={units} />
      </div>
    </motion.div>
  )
}
