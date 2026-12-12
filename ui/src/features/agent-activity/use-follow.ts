import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { followEnd, type FollowControl, type FollowStart } from './follow.ts'

const mountedReaders = new WeakMap<HTMLElement, FollowControl>()
export function holdMountedReading(element: HTMLElement): void {
  mountedReaders.get(element)?.holdReading()
}

export interface Follow {
  /** The element that scrolls. */
  scroller: RefObject<HTMLDivElement | null>
  /** The list inside it, watched for growth. */
  content: RefObject<HTMLOListElement | null>
  /** True while the view follows the newest step. */
  pinned: boolean
  /** Whether it follows now, read from the follower itself: up to date before the page draws again. */
  following: () => boolean
  /** Goes to the newest step and follows it again. */
  jumpToLatest: () => void
  onScroll: () => void
  holdReading: () => void
}

/**
 * Keeps an agent's exchange at its newest step while it grows, unless the user scrolled up to read (follow.ts). It goes
 * to the end at once, at most once a frame, when the page has laid out what changed. Nothing glides, and nothing is
 * read of the page while it draws. `start` says where it opens, each time it is drawn or shown again, as a kept page is:
 * where it was left reading, or at the newest step, as it opens without one.
 */
export function useFollow({ start }: { start?: () => FollowStart | undefined } = {}): Follow {
  const scroller = useRef<HTMLDivElement | null>(null)
  const content = useRef<HTMLOListElement | null>(null)
  const control = useRef<FollowControl | null>(null)
  const startFrom = useRef(start)
  startFrom.current = start
  const [pinned, setPinned] = useState(() => start?.()?.following ?? true)

  // It opens at the newest step, or where it was left: no scrolling to watch.
  useLayoutEffect(() => {
    const element = scroller.current
    const list = content.current
    if (!element || !list) return
    if (element.dataset) element.dataset.agentTranscript = ''
    // A scroll reports its position every frame. Only a change of follow mode needs a DOM write or a React update.
    let marked: boolean | undefined
    const mark = (value: boolean) => {
      if (marked === value) return
      marked = value
      if (element.dataset) element.dataset.agentFollowing = String(value)
      setPinned(value)
    }
    const from = startFrom.current?.()
    mark(from?.following ?? true)
    const follow = followEnd(element, list, { page: window, Observer: ResizeObserver, onPinned: mark, ...(from ? { start: from } : {}) })
    control.current = follow
    mountedReaders.set(element, follow)
    return () => {
      follow.dispose()
      mountedReaders.delete(element)
      if (element.dataset) { delete element.dataset.agentTranscript; delete element.dataset.agentFollowing }
      if (control.current === follow) control.current = null
    }
  }, [])

  const onScroll = useCallback(() => control.current?.onScroll(), [])
  const holdReading = useCallback(() => control.current?.holdReading(), [])
  const jumpToLatest = useCallback(() => control.current?.jumpToLatest(), [])
  const pinnedNow = useRef(pinned)
  pinnedNow.current = pinned
  const following = useCallback(() => control.current?.following ?? pinnedNow.current, [])

  return { scroller, content, pinned, following, jumpToLatest, onScroll, holdReading }
}
