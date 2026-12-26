import { AnimatePresence, useIsPresent } from 'motion/react'
import { useRef, type ReactNode } from 'react'
import { REPLACED } from './going.ts'

/**
 * The pages at one place on the agent screen, each going its way as the next one takes its place (`useGoing`). A page
 * leaving with its screen counts as gone too, so it takes no keyboard and no pointer.
 *
 * Once the screen leaves, its pages are held as they were. Motion takes any new element here for a page coming in, and
 * would draw the whole page that leaves a second time beside itself, just as the slide starts.
 */
export function PagePresence({ children }: { children: ReactNode }) {
  const present = useIsPresent()
  const held = useRef(children)
  if (present) held.current = children
  return (
    <AnimatePresence initial={false} propagate custom={present ? REPLACED : undefined}>
      {held.current}
    </AnimatePresence>
  )
}
