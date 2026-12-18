import { scrollsInside } from './boxes.ts'

/**
 * Follows the newest step until a new reply would scroll its own opening away, or the user starts reading
 * with a wheel, a drag upward, or a key that reads up. Layout,
 * focus and scroll anchoring also move the scroll, and they never do: while it follows, whatever else moved the view off
 * the end, by a page or by a line, takes it straight back. A box the user opens or closes is read where it is: the view
 * holds still while it changes height, and follows again, from the end, only if the end is still in view.
 *
 * A view at the end stays there as what is around the transcript changes height, the input under it, the line over the
 * input or the agents under it, and follows again though a nudge up had stopped it (the user, 2026-12-02: "its not
 * anchoring in the footer when in or near the input, it should"). So does a key that reads down at the end, as Down from
 * the newest step back into the input. Only new steps below a view the user moved up leave it where it is.
 *
 * It goes to the end at once, never by a smooth scroll, and only once the page has laid out what changed: the page tells
 * what changed size once a frame (its ResizeObserver), so however many steps arrive in a frame, the view is written at
 * most once, and nothing is read of the page while it draws. A page that is hidden, or covered so it is not drawn, lays
 * nothing out and writes nothing.
 *
 * Without React or a window, so its rules are tested with stand-ins. `use-follow.ts` gives it to the screens.
 */

/** How close to the end still counts as being at the end, in pixels. */
const SLACK = 48
/** Keep the first line below the transcript's 20px fade. */
const REPLY_INSET = 20
/** Sent from a box the user opens or closes, so the transcript around it holds still. */
export const UNFOLD = 'hb-unfold'
/** How long the view holds still once a box opened or closed, before it follows again if the end is still in view. */
const HOLD_MS = 350
/** Where a pointer or touch is let go, ending a drag. */
const RELEASES = ['pointerup', 'pointercancel', 'touchend', 'touchcancel']
/** Keys that read up the transcript. Shift+Space does too. */
const READS_UP = ['ArrowUp', 'PageUp', 'Home']
/** Keys that read down it, or leave its steps for the input under it. Space does too. */
const READS_DOWN = ['ArrowDown', 'PageDown', 'End', 'Escape']

interface Sizes {
  observe(target: Element): void
  disconnect(): void
}

/**
 * Where a transcript starts: following its newest step, as one with no start does, or held `top` pixels down where the
 * user left it reading, not following until they scroll back down to the end.
 */
export interface FollowStart {
  following: boolean
  top: number
}

export interface FollowOptions {
  /** Where a pointer or touch is let go: the window. */
  page: EventTarget
  /** Watches boxes change size: the page's ResizeObserver. */
  Observer: new (callback: () => void) => Sizes
  /** Told whenever the view starts or stops following, so the way back down can be offered. */
  onPinned: (pinned: boolean) => void
  /** Where it starts. Without one, at the newest step, following it. */
  start?: FollowStart
}

export interface FollowControl {
  /** True while the view follows the newest step. */
  readonly following: boolean
  /** Goes to the end, at once. */
  toEnd(): void
  onScroll(): void
  /** Goes to the newest step and follows it again. */
  jumpToLatest(): void
  /** Gives the native reading view its next scroll instead of following the end. */
  holdReading(): void
  dispose(): void
}

/** Both live prose and the finished answer are direct li children of the positioned scroller's list. */
function newestReply(list: HTMLElement): HTMLElement | null {
  const row = list.lastElementChild as HTMLElement | null
  return row?.dataset.step === 'says' ? row : null
}

/** Starts following the end of `element`, the box that scrolls, as `list`, the steps inside it, grows. */
export function followEnd(element: HTMLElement, list: HTMLElement, { page, Observer, onPinned, start }: FollowOptions): FollowControl {
  let following = start?.following ?? true
  // Existing history opens as before. Only a reply arriving while following can claim the view.
  let reply = newestReply(list)
  let keepOpening = false
  let lastTop = 0
  let dragging = false
  let held: ReturnType<typeof setTimeout> | undefined
  // How far the view was from the end, and how tall its content was, when last seen: before what changes size now.
  let gap = 0
  let height = 0

  const gapNow = () => element.scrollHeight - element.scrollTop - element.clientHeight
  const atEnd = () => gapNow() <= SLACK
  // Whether the keyboard is on a step of the list: moving onto one brings it into view, and that is no drift.
  const onStep = () => {
    const active = list.ownerDocument?.activeElement
    return Boolean(active && list.contains(active) && active.closest('[data-step]'))
  }
  const pin = (value: boolean) => {
    keepOpening = false
    following = value
    onPinned(value)
  }
  // A transcript never scrolls sideways. Whatever moved it so is undone, and only then: each write is a scroll.
  const unscrollSideways = () => {
    if (element.scrollLeft !== 0) element.scrollLeft = 0
  }
  const moveTo = (top: number) => {
    unscrollSideways()
    if (Math.abs(element.scrollTop - top) >= 1) element.scrollTo({ top, behavior: 'auto' })
    lastTop = element.scrollTop
    gap = gapNow()
  }
  const toEnd = () => moveTo(element.scrollHeight - element.clientHeight)
  const followLayout = () => {
    const next = newestReply(list)
    if (next !== reply) {
      // The saved Answer replaces the live StepItem. Keep the reader's choice across that swap.
      const saved = next?.dataset.agentAnswerRun
      if (!saved || saved !== reply?.dataset.stepRun) keepOpening = following && next !== null
      reply = next
    }
    if (!following && !keepOpening) return
    const end = element.scrollHeight - element.clientHeight
    const top = keepOpening && reply ? Math.max(0, reply.offsetTop - REPLY_INSET) : end
    const atBottom = top >= end
    if (following !== atBottom) {
      following = atBottom
      onPinned(following)
    }
    moveTo(Math.min(top, end))
  }

  // A wheel that only scrolls a box inside the transcript leaves the view following.
  const wheel = (event: Event) => {
    const { deltaY, target } = event as WheelEvent
    if (deltaY < 0 && element.scrollTop > 0 && !scrollsInside(target as Element | null, deltaY)) pin(false)
  }
  const keyDown = (event: Event) => {
    const { key, shiftKey, target } = event as KeyboardEvent
    if ((target as Element | null)?.closest('input, textarea, [contenteditable="true"]')) return
    if (READS_UP.includes(key) || (key === ' ' && shiftKey)) pin(false)
    else if ((READS_DOWN.includes(key) || key === ' ') && atEnd()) {
      pin(true)
      toEnd()
    }
  }
  const press = () => {
    dragging = true
  }
  const release = () => {
    dragging = false
  }
  const unfold = (event: Event) => {
    keepOpening = false
    following = false
    clearTimeout(held)
    held = setTimeout(() => {
      held = undefined
      pin(atEnd())
      if (following) toEnd()
    }, HOLD_MS)

    // A box closing from above the view is brought back into it.
    const closing = (event as CustomEvent<{ closing: boolean }>).detail?.closing
    const above = (event.target as Element).getBoundingClientRect().top - element.getBoundingClientRect().top
    if (closing && above < 0) element.scrollBy({ top: above, behavior: 'auto' })
  }

  // New steps, growth from inside a step such as output that arrived, and the transcript's own box changing height, as
  // when the input under it grows or the window is resized: the page tells of them once a frame, laid out. A view that
  // was at the end follows again unless what changed was new steps below it: they leave a view the user moved up where
  // it is. A box the user opened holds it, and a press.
  const sizes = new Observer(() => {
    if (!following && !keepOpening && gap <= SLACK && element.scrollHeight <= height && held === undefined && !dragging) pin(true)
    followLayout()
    gap = gapNow()
    height = element.scrollHeight
  })
  sizes.observe(list)
  sizes.observe(element)
  element.addEventListener('wheel', wheel, { passive: true })
  element.addEventListener('keydown', keyDown)
  element.addEventListener('pointerdown', press)
  element.addEventListener('touchstart', press, { passive: true })
  // Heard on the way down, before anything on the page can keep the release to itself.
  for (const name of RELEASES) page.addEventListener(name, release, true)
  list.addEventListener(UNFOLD, unfold)
  // It opens at the newest step: no scrolling to watch. One left where the user read opens there. Given a start, it
  // says which, as a page shown again may have been following or not when it was hidden.
  if (following) toEnd()
  else if (start) {
    unscrollSideways()
    element.scrollTo({ top: start.top, behavior: 'auto' })
    lastTop = element.scrollTop
  }
  gap = gapNow()
  height = element.scrollHeight
  if (start) onPinned(following)

  return {
    get following() {
      return following
    },
    toEnd,
    onScroll() {
      // Layout, focus and scroll anchoring also move the scroll: only an actual drag gives up following here. While it
      // follows, whatever else left the view off the end takes it back, by a page or by a line: WebKit can leave it there
      // as rows are drawn, with nothing changing size to tell of it (the Safari rig, 2026-11-26). The user's own wheel or
      // key stopped the following before their scroll comes. A step the keyboard moved onto stays in view.
      const reachedEnd = atEnd()
      unscrollSideways()
      if (!following && element.scrollTop !== lastTop) keepOpening = false
      if (reachedEnd && element.scrollTop > lastTop) following = true
      else if (dragging && element.scrollTop < lastTop) {
        following = false
        keepOpening = false
      }
      lastTop = element.scrollTop
      if (following && !dragging && gapNow() >= 1 && !onStep()) followLayout()
      gap = gapNow()
      onPinned(following)
    },
    holdReading() { pin(false); clearTimeout(held); held = undefined },
    jumpToLatest() {
      // The click that asked for this is over, whether or not its release was heard: no drag is under way.
      dragging = false
      pin(true)
      toEnd()
    },
    dispose() {
      sizes.disconnect()
      element.removeEventListener('wheel', wheel)
      element.removeEventListener('keydown', keyDown)
      element.removeEventListener('pointerdown', press)
      element.removeEventListener('touchstart', press)
      for (const name of RELEASES) page.removeEventListener(name, release, true)
      list.removeEventListener(UNFOLD, unfold)
      clearTimeout(held)
    },
  }
}
