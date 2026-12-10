import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import { useSplit } from '@/features/canvas-panel/use-board.ts'
import { useAgentBesideReview } from '@/features/review/agent/agent-store.ts'
import { useVoice } from '@/features/voice/store.ts'
import { useNeedsSignIn } from '@/features/signin/SignInGate.tsx'
import { agentEntry } from '@/features/work/agent-entry.ts'
import { holdLoops } from './away.ts'
import { chatBack } from './chat-back.ts'
import { useStill } from './still.ts'
import { spring } from '@/lib/motion.ts'
import { focusInput } from './keys.ts'
import { canvasGrowth, covered, useView } from './view-store.ts'

/**
 * While the canvas has grown over the chat, the chat steps back (`chatBack`). Over a review that has the user's attention
 * it darkens and blurs a little, in the same movement as the canvas growing, and a click on it gives the chat its room
 * back. Under a durable hobkin's split, whose page lies where the chat was, and under a review's own agent, which lies
 * there too, `side` is marked under the page and the chat fades out (globals.css). Once the canvas covers all of the
 * chat, `side` is marked covered.
 */
export function ChatDim({ side }: { side?: RefObject<HTMLElement | null> }) {
  const still = useStill()
  const reviewing = useView((view) => view.screen === 'review' && view.canvasEngaged)
  // A review's own agent lies where the chat was, as a split's page does (086-review-rework).
  const besideReview = useAgentBesideReview()
  const split = useSplit() !== null || besideReview
  const needsModel = useNeedsSignIn()
  const voiceOpen = useVoice((state) => state.open)
  const back = chatBack({ reviewing: reviewing && !voiceOpen, split, needsModel })
  const underPage = back === 'gone'
  const disengageCanvas = useView((view) => view.disengageCanvas)
  const transition = still ? agentEntry(true) : spring.screen

  useCoveredChat(side, still, underPage, voiceOpen)
  useUnderPage(side, underPage)

  // Do not leave even an exiting scrim over the newly exposed input.
  if (voiceOpen) return null
  return (
    <AnimatePresence>
      {back === 'dim' ? (
        <motion.div key="dim" className="absolute inset-0 z-20" initial="clear" animate="dim" exit="clear" variants={{ clear: {}, dim: {} }}>
          {/* The blur and the darkening are two layers, each animating its own property, so neither pops in. */}
          <motion.div
            data-chat-blur
            className="absolute inset-0"
            variants={{ clear: { backdropFilter: 'blur(0px)' }, dim: { backdropFilter: still ? 'blur(0px)' : 'blur(2.5px)' } }}
            transition={transition}
          />
          <motion.div
            className="absolute inset-0 bg-scrim"
            variants={{ clear: { opacity: 0 }, dim: { opacity: 1 } }}
            transition={transition}
            onClick={() => {
              disengageCanvas()
              focusInput()
            }}
          />
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}

/** While `underPage`, `side` is marked `data-under-page`, and the chat fades out under the split's page (globals.css). */
function useUnderPage(side: RefObject<HTMLElement | null> | undefined, underPage: boolean) {
  useLayoutEffect(() => {
    const element = side?.current
    if (!element || !underPage) return

    element.setAttribute('data-under-page', '')
    return () => {
      element.removeAttribute('data-under-page')
    }
  }, [side, underPage])
}

/** How long the canvas takes to grow over the chat, in milliseconds: the spring it grows on (Canvas.tsx). */
const GROW_MS = spring.screen.duration * 1000

/**
 * While the canvas covers the whole chat (`covered` in view-store.ts), the chat's endless loops hold still (holdLoops in
 * away.ts) and `side` is marked `data-covered`, which takes the blur over it away (globals.css). Animations that run
 * once still run. It all comes once the canvas has grown, and goes in the same draw that starts it shrinking, or as soon
 * as the keyboard goes into the chat. `splitShown`: a durable hobkin's split is drawn.
 */
function useCoveredChat(side: RefObject<HTMLElement | null> | undefined, still: boolean, splitShown: boolean, voiceOpen: boolean) {
  // The canvas's own growth, with the same inputs Canvas.tsx gives it.
  const growth = useView((view) =>
    canvasGrowth({
      screen: view.screen,
      canvasEngaged: view.canvasEngaged && !voiceOpen,
      conversationWidth: view.conversationWidth,
      trail: view.trail,
      split: splitShown,
    }),
  )
  const conversationWidth = useView((view) => view.conversationWidth)

  // The growth the canvas has finished growing to. A new growth is not settled until its spring has run.
  const [settledAt, setSettledAt] = useState<number | null>(null)
  const settled = settledAt === growth
  const [chatFocused, setChatFocused] = useState(false)
  const isCovered = covered({ growth, conversationWidth, settled, chatFocused })

  useEffect(() => {
    if (settled) return
    const timer = setTimeout(() => setSettledAt(growth), still ? 0 : GROW_MS)
    return () => clearTimeout(timer)
  }, [growth, settled, still])

  useEffect(() => {
    const element = side?.current
    if (!element) return

    setChatFocused(element.contains(document.activeElement))
    const onFocusIn = () => setChatFocused(true)
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget
      setChatFocused(next instanceof Node && element.contains(next))
    }
    element.addEventListener('focusin', onFocusIn)
    element.addEventListener('focusout', onFocusOut)
    return () => {
      element.removeEventListener('focusin', onFocusIn)
      element.removeEventListener('focusout', onFocusOut)
    }
  }, [side])

  useLayoutEffect(() => {
    const element = side?.current
    if (!element || !isCovered) return

    element.setAttribute('data-covered', '')
    const letGo = holdLoops(element, () => element.getAnimations({ subtree: true }))
    return () => {
      letGo()
      element.removeAttribute('data-covered')
    }
  }, [side, isCovered])
}
