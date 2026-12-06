import { useEffect, useLayoutEffect, useRef, useState } from 'react'

/** The least time between two changes of text being written on screen. A word slower than this shows as soon as it is whole. */
export const CADENCE_MS = 100

/**
 * Advances `next` from empty until it settles, so a caller that omits `initial` still renders every safe piece already
 * received on mount or when returning to a hidden view instead of replaying it step by step.
 */
function settle(text: string, next: (text: string, shown: string) => string): string {
  let shown = ''
  for (let steps = 0; steps < 10_000; steps++) {
    const after = next(text, shown)
    if (after === shown) return shown
    shown = after
  }
  return shown
}

/**
 * What shows of text that is still being written: at most one change every CADENCE_MS, the first at once, so it grows
 * a few words at a time and is drawn ten times a second at most, however often it arrives. `next` says what shows next
 * of `text` given what shows now; by default all of it. `initial` says what already-received text shows at once on mount
 * or when returning to a hidden page (`<Activity>`), so opening an active conversation never replays already-arrived
 * text or animates scrolling downward. Text that is not `live` shows whole at once.
 */
export function usePaced(
  text: string,
  live: boolean,
  next: (text: string, shown: string) => string = (all) => all,
  initial?: (text: string) => string,
): string {
  const catchUp = (all: string) => (initial ? initial(all) : settle(all, next))
  const [shown, setShown] = useState(() => (live ? catchUp(text) : text))
  const last = useRef(0)
  const latest = useRef({ text, live, catchUp })
  latest.current = { text, live, catchUp }
  const hidden = useRef(false)

  // A kept page hidden by <Activity mode="hidden"> pauses effects while text keeps arriving; jump straight to everything
  // already received before paint when it becomes visible again.
  useLayoutEffect(() => {
    if (hidden.current && latest.current.live) {
      hidden.current = false
      setShown(latest.current.catchUp(latest.current.text))
    }
    return () => {
      hidden.current = true
    }
  }, [])

  const target = live ? next(text, shown) : text
  useEffect(() => {
    if (!live || target === shown) return
    const timer = setTimeout(() => {
      last.current = performance.now()
      setShown(target)
    }, Math.max(0, last.current + CADENCE_MS - performance.now()))
    return () => clearTimeout(timer)
  }, [live, target, shown])
  return live ? shown : text
}
