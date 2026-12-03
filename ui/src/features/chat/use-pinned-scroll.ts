import { animate, type AnimationPlaybackControls } from 'motion/react'
import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useStill } from '@/app/still.ts'
import { UNFOLD } from '@/features/agent-activity/follow.ts'
import { spring } from '@/lib/motion.ts'
import { followAfter, goesToEnd, START, type FollowEvent } from './follow.ts'

/** Where a pointer or finger is let go, ending a drag. A touch that pans cancels its pointer while the finger is still down. */
const RELEASES = ['pointerup', 'touchend', 'touchcancel']
/** How long the view holds still once a row opened or closed in place, as an agent's transcript holds. */
const HOLD_MS = 350

/** How far the list is drawn below its place while it glides up into it. Zero at rest. */
const liftOf = (list: HTMLElement) => new DOMMatrixReadOnly(getComputedStyle(list).transform).m42

/**
 * How far the view scrolls to rest at the end of the content as it is laid out. What is still gliding or rising
 * into place is drawn below its place for a moment, and the view must not follow it there and then fall back.
 */
const restingEnd = (element: HTMLDivElement, list: HTMLOListElement) =>
  Math.max(0, element.scrollTop + list.getBoundingClientRect().bottom - liftOf(list) - (element.getBoundingClientRect().top + element.clientTop + element.clientHeight))

export interface PinnedScroll {
  /** The element that scrolls. */
  scroller: RefObject<HTMLDivElement | null>
  /** The content inside it, watched for growth. */
  content: RefObject<HTMLOListElement | null>
  /** True while the view follows the newest message. */
  pinned: boolean
  /** Goes to the newest message and follows it again. */
  jumpToLatest: () => void
  /** Goes to the newest message if the view is following. Called as content is drawn, before the browser paints. */
  stick: () => void
  /** Moves by part of a screen, for keys pressed in the input. */
  scrollByPage: (direction: 1 | -1) => void
  onScroll: () => void
}

/**
 * Keeps a conversation at its newest message while it grows, unless the user scrolled up to read (`follow.ts`).
 * It opens at the newest message. When a reply grows by a block, the view goes to the end at once, so the scroll
 * stays the user's, and the content is drawn where it was seen and glides up into place on the spring the rows
 * make room with. Under Still it does not glide. Whatever else leaves a view that follows above the end, it goes
 * straight back there.
 */
export function usePinnedScroll(): PinnedScroll {
  const scroller = useRef<HTMLDivElement | null>(null)
  const content = useRef<HTMLOListElement | null>(null)
  const follow = useRef(START)
  const [pinned, setPinned] = useState(true)
  const still = useRef(false)
  still.current = useStill()
  const lift = useRef<AnimationPlaybackControls | null>(null)
  // Focus just moved onto a control in the conversation, so the scroll that brings it into view is the user's.
  const focusMoved = useRef(false)

  const tell = useCallback((event: FollowEvent) => {
    follow.current = followAfter(follow.current, event)
    setPinned(follow.current.following)
  }, [])

  const toEnd = useCallback(() => {
    // A glide still under way ends in place first, so the end is where the content rests.
    lift.current?.stop()
    lift.current = null
    if (content.current) content.current.style.transform = ''
    const element = scroller.current
    if (element) element.scrollTop = element.scrollHeight
  }, [])

  /**
   * Puts the view where the content rests at the end, at once. With `glide`, content that brought the view down is drawn
   * where it was seen and glides up into place on the spring the rows make room with. Under Still it does not glide.
   */
  const toRestingEnd = useCallback((glide: boolean) => {
    const element = scroller.current
    const list = content.current
    if (!element || !list) return
    const before = element.scrollTop
    const end = restingEnd(element, list)
    if (Math.abs(end - before) < 0.5) return
    const drawn = liftOf(list)
    element.scrollTop = end
    if (!glide || end <= before || still.current) return
    lift.current?.stop()
    lift.current = animate(list, { transform: [`translateY(${drawn + element.scrollTop - before}px)`, 'translateY(0px)'] }, spring.sheet)
  }, [])

  /** A view that follows is never left above the end: whatever else moved it there, it goes back at once (`goesToEnd`). */
  const keepAtEnd = useCallback(
    (glide = false) => {
      const element = scroller.current
      const list = content.current
      if (!element || !list || !follow.current.following) return
      if (goesToEnd(follow.current, { top: element.scrollTop, end: restingEnd(element, list) })) toRestingEnd(glide)
    },
    [toRestingEnd],
  )

  useLayoutEffect(() => {
    const list = content.current
    const element = scroller.current
    if (!list || !element) return
    toEnd()
    // Every change in the content's height that no new message drew: a reply growing, an image that loaded, content that
    // shrank. And the conversation's own box changing height, as when the input under it grows or the window is resized.
    // A view only nudged off the end rejoins it then, unless the content grew below it (`follow.ts`).
    let height = list.offsetHeight
    const observer = new ResizeObserver((entries) => {
      const grew = list.offsetHeight > height
      height = list.offsetHeight
      const was = follow.current.following
      follow.current = followAfter(follow.current, { type: 'resize', top: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, grew })
      if (!follow.current.following) return
      // A view that rejoins the end stops offering the way down. One held by a row it opened never offered it, so it does not flash.
      if (!was) setPinned(true)
      // Only content that grew glides up into place. The box itself changing height, or content that shrank, does not.
      toRestingEnd(entries.some(({ target }) => target === list))
    })
    observer.observe(list)
    observer.observe(element)

    // A row the user opens or closes in place, such as a schedule run (`tellUnfold`), is read where it is: the view holds while
    // it changes height, and follows again only if the end is still in view, from the end, the content gliding up the last
    // of the way. The way down is offered only then, so it does not flash while a row closes at the end.
    let settling: ReturnType<typeof setTimeout> | undefined
    const settle = () => {
      tell({ type: 'settle', top: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight })
      keepAtEnd(true)
    }
    const unfold = () => {
      follow.current = followAfter(follow.current, { type: 'unfold' })
      clearTimeout(settling)
      settling = setTimeout(settle, HOLD_MS)
    }
    list.addEventListener(UNFOLD, unfold)

    // What the user does to read up. The scroll alone cannot tell it from layout. A key that reads down at the end follows
    // again, from the end.
    const wheel = (event: WheelEvent) => tell({ type: 'wheel', deltaY: event.deltaY, top: element.scrollTop })
    const key = (event: KeyboardEvent) => {
      tell({ type: 'key', key: event.key, shiftKey: event.shiftKey })
      keepAtEnd()
    }
    const press = () => tell({ type: 'press' })
    const release = () => tell({ type: 'release' })
    // The keyboard moving onto a control in the conversation brings it into view. The scroll comes before the next frame's
    // callbacks, so the mark lasts until then.
    const focused = () => {
      focusMoved.current = true
      requestAnimationFrame(() => {
        focusMoved.current = false
      })
    }
    element.addEventListener('wheel', wheel, { passive: true })
    element.addEventListener('keydown', key)
    element.addEventListener('pointerdown', press)
    element.addEventListener('touchstart', press, { passive: true })
    element.addEventListener('focusin', focused)
    // Heard on the way down, before anything on the page can keep the release to itself.
    for (const name of RELEASES) window.addEventListener(name, release, true)
    return () => {
      observer.disconnect()
      list.removeEventListener(UNFOLD, unfold)
      clearTimeout(settling)
      lift.current?.stop()
      element.removeEventListener('wheel', wheel)
      element.removeEventListener('keydown', key)
      element.removeEventListener('pointerdown', press)
      element.removeEventListener('touchstart', press)
      element.removeEventListener('focusin', focused)
      for (const name of RELEASES) window.removeEventListener(name, release, true)
    }
  }, [toEnd, tell, toRestingEnd, keepAtEnd])

  const onScroll = useCallback(() => {
    const element = scroller.current
    if (!element) return
    tell({ type: 'scroll', top: element.scrollTop, scrollHeight: element.scrollHeight, clientHeight: element.clientHeight, keyboard: focusMoved.current })
    // Whatever moved a view that follows above the end, other than the user, it goes back at once.
    keepAtEnd()
  }, [tell, keepAtEnd])

  const jumpToLatest = useCallback(() => {
    tell({ type: 'jump' })
    toEnd()
  }, [tell, toEnd])

  const scrollByPage = useCallback(
    (direction: 1 | -1) => {
      const element = scroller.current
      // Page Up in the input reads up, as it would in the conversation itself, and Page Down at the end follows again.
      tell({ type: 'key', key: direction < 0 ? 'PageUp' : 'PageDown' })
      keepAtEnd()
      element?.scrollBy({ top: direction * element.clientHeight * 0.8 })
    },
    [tell, keepAtEnd],
  )

  const stick = useCallback(() => {
    if (follow.current.following) toEnd()
  }, [toEnd])

  return { scroller, content, pinned, jumpToLatest, stick, scrollByPage, onScroll }
}
