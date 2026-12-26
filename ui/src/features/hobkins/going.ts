import { useIsPresent, usePresenceData } from 'motion/react'
import { useRef } from 'react'
import { tween } from '@/lib/motion.ts'

/**
 * How an agent's page goes. When another page takes its place, it fades out under that one. When its whole screen goes,
 * it stays as it is and the screen carries it off: a page that fades in the meantime leaves the slide with nothing in it.
 */

/** What `PagePresence` tells its pages while the screen stays: one that goes now is replaced by another. */
export const REPLACED = 'replaced'

const FADES = { opacity: 0, transition: tween.exit } as const
/** One still fading in as its screen goes ends solid. */
const STAYS = { opacity: 1, transition: tween.exit } as const

/** The page's exit. It is settled as the page starts to go, so one already fading goes on when its screen leaves too. */
export function useGoing(): typeof FADES | typeof STAYS {
  const present = useIsPresent()
  const way = usePresenceData() === REPLACED ? FADES : STAYS
  const settled = useRef(way)
  const was = useRef(present)
  if (present || was.current) settled.current = way
  was.current = present
  return settled.current
}
