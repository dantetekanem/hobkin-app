import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import { useVoice } from '@/features/voice/store.ts'
import { agentEntry } from '@/features/work/agent-entry.ts'
import { holdLoops } from './away.ts'
import { useStill } from './still.ts'
import { spring } from '@/lib/motion.ts'
import { focusInput } from './keys.ts'
import { covered, useView } from './view-store.ts'

/** Frame clips the sidebar to its visible strip in the same render as the canvas. */
export function ChatDim({ side, dim, growth, agentBrowser }: {
  side: RefObject<HTMLElement | null>
  dim: boolean
  growth: number
  agentBrowser: boolean
}) {
  const still = useStill()
  const voiceOpen = useVoice((state) => state.open)
  const disengageCanvas = useView((view) => view.disengageCanvas)
  const transition = still ? agentEntry(true) : spring.screen

  useCoveredChat(side, still, growth)

  // Do not leave even an exiting scrim over the newly exposed input.
  if (voiceOpen && !agentBrowser) return null
  return (
    <AnimatePresence>
      {dim ? (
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
              if (agentBrowser) useView.getState().closeAgentCanvas()
              disengageCanvas()
              focusInput()
            }}
          />
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
}

/** How long the canvas takes to grow over the chat, in milliseconds: the spring it grows on (Canvas.tsx). */
const GROW_MS = spring.screen.duration * 1000

/**
 * While the canvas covers the whole chat (`covered` in view-store.ts), the chat's endless loops hold still (holdLoops in
 * away.ts) and `side` is marked `data-covered`, which takes the blur over it away (globals.css). Animations that run
 * once still run. It all comes once the canvas has grown, and goes in the same draw that starts it shrinking, or as soon
 * as the keyboard goes into the chat.
 */
function useCoveredChat(side: RefObject<HTMLElement | null>, still: boolean, growth: number) {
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
