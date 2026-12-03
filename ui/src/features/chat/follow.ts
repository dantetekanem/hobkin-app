/**
 * When the conversation follows its newest message. Only the user reading up stops it: a wheel or trackpad moving up,
 * a key that reads up, a drag upward on the conversation or its scroll bar, or the keyboard moving onto a message above.
 * A row the user opens or closes in place holds the view where they read it, and once it settles the view follows again,
 * from the end, only if the end is in view. Layout moves the scroll too, as when content shrinks, a glide settles or the
 * input under the conversation changes height, and it never stops the following: a view that follows and is left above
 * the end by anything but the user goes back to it at once (`goesToEnd`).
 *
 * A view the user only nudged, still within reach of the end, rejoins it as the box around the conversation changes size
 * (the input under it, the line over the input, what waits for the turn) or as content above it shrinks. New messages
 * below it leave it where it is. Scrolling back down to the end, a key that reads down at the end, or asking for the
 * newest message, follows again (the user, 2026-12-02: "its not anchoring in the footer when in or near the input, it
 * should").
 *
 * Without React or a window, so its rules are tested with plain numbers. `use-pinned-scroll.ts` gives it to the chat.
 */

/** How close to the end still counts as being at the end, in pixels. */
export const SLACK = 48

/** Keys that read up the conversation. Shift+Space does too. */
const READS_UP = ['ArrowUp', 'PageUp', 'Home']
/** Keys that read down it. Space does too. */
const READS_DOWN = ['ArrowDown', 'PageDown', 'End']

export interface Follow {
  /** The view follows the newest message. */
  following: boolean
  /** How far down the last scroll found the view. */
  top: number
  /** A pointer or finger is down on the conversation, so a scroll up is the user dragging it. */
  pressed: boolean
  /** The view was within reach of the end when last seen. */
  near: boolean
  /** A row the user opened or closed is settling: the view holds where they read it. */
  held: boolean
}

/** Where the view is: `top` pixels down content `scrollHeight` high, in a box `clientHeight` high. */
interface View {
  top: number
  scrollHeight: number
  clientHeight: number
}

export type FollowEvent =
  | { type: 'wheel'; deltaY: number; top: number }
  | { type: 'key'; key: string; shiftKey?: boolean }
  | { type: 'press' }
  | { type: 'release' }
  /** The view scrolled, whatever moved it. `keyboard`: focus had just moved onto a control in the conversation. */
  | ({ type: 'scroll'; keyboard?: boolean } & View)
  /** The conversation's box, or its content, changed size. `grew`: the content grew. */
  | ({ type: 'resize'; grew: boolean } & View)
  /** The user asked for the newest message. */
  | { type: 'jump' }
  /** The user opens or closes a row in place: the view holds while it changes height. */
  | { type: 'unfold' }
  /** A moment after a row opened or closed, where the view is now. */
  | ({ type: 'settle' } & View)

export const START: Follow = { following: true, top: 0, pressed: false, near: true, held: false }

const atEnd = ({ top, scrollHeight, clientHeight }: View) => scrollHeight - top - clientHeight <= SLACK

export function followAfter(state: Follow, event: FollowEvent): Follow {
  switch (event.type) {
    case 'wheel':
      return event.deltaY < 0 && event.top > 0 ? { ...state, following: false } : state
    case 'key': {
      const readsUp = READS_UP.includes(event.key) || (event.key === ' ' && event.shiftKey === true)
      if (readsUp) return { ...state, following: false }
      const readsDown = READS_DOWN.includes(event.key) || (event.key === ' ' && event.shiftKey !== true)
      return readsDown && state.near ? { ...state, following: true } : state
    }
    case 'press':
      return { ...state, pressed: true }
    case 'release':
      return { ...state, pressed: false }
    case 'jump':
      return { ...state, following: true, pressed: false, near: true, held: false }
    case 'unfold':
      return { ...state, following: false, held: true }
    case 'settle':
      return { ...state, top: event.top, following: atEnd(event), near: atEnd(event), held: false }
    case 'resize': {
      // A view only nudged off the end rejoins it, unless what changed was new content below it, or a row the user
      // opened holds it, or a press is down.
      const rejoins = state.near && !event.grew && !state.held && !state.pressed
      const following = state.following || rejoins
      return { ...state, following, near: following || atEnd(event) }
    }
    case 'scroll': {
      const near = atEnd(event)
      const moved = { ...state, top: event.top, near }

      if (event.top > state.top && near) return { ...moved, following: true }
      if (event.top < state.top && (state.pressed || event.keyboard === true)) return { ...moved, following: false }
      return moved
    }
  }
}

/**
 * Whether the view goes to the end now: it follows, no press is down, and it rests above `end`, the place the content
 * rests at the end. One below it, as while a message rising into place is drawn below its place, is not pulled up.
 */
export const goesToEnd = (state: Follow, view: { top: number; end: number }): boolean => state.following && !state.pressed && view.top < view.end - 1
