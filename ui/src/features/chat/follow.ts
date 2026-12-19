/**
 * When the conversation follows its newest message. Only the user reading up stops it: a wheel or trackpad moving up,
 * a key that reads up, a drag upward on the conversation or its scroll bar, or the keyboard moving onto a message above.
 * A row the user opens or closes in place holds the view where they read it, and once it settles the view follows again,
 * from the end, only if the end is in view. Layout moves the scroll too, as when content shrinks, a glide settles or the
 * input under the conversation changes height, and it never stops the following: a view that follows and is left above
 * the end by anything but the user goes back to it at once (`goesToEnd`).
 *
 * While Newest is visible, new messages and layout changes leave the reader where they are. Scrolling back down
 * to the end, a key that reads down at the end, or asking for the newest message resumes following.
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
  /** A row opened while following may resume following when it settles, unless the reader takes over. */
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
  /** The conversation's box or its content changed size. */
  | ({ type: 'resize' } & View)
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
      return event.deltaY < 0 && event.top > 0 ? { ...state, following: false, held: false } : state
    case 'key': {
      const readsUp = READS_UP.includes(event.key) || (event.key === ' ' && event.shiftKey === true)
      if (readsUp) return { ...state, following: false, held: false }
      const readsDown = READS_DOWN.includes(event.key) || (event.key === ' ' && event.shiftKey !== true)
      return readsDown && state.near ? { ...state, following: true, held: false } : state
    }
    case 'press':
      return { ...state, pressed: true }
    case 'release':
      return { ...state, pressed: false }
    case 'jump':
      return { ...state, following: true, pressed: false, near: true, held: false }
    case 'unfold':
      return state.following ? { ...state, following: false, held: true } : state
    case 'settle':
      if (!state.held) return state
      return { ...state, top: event.top, following: atEnd(event), near: atEnd(event), held: false }
    case 'resize':
      return { ...state, near: state.following || atEnd(event) }
    case 'scroll': {
      const near = atEnd(event)
      const moved = { ...state, top: event.top, near }

      if (event.top > state.top && near) return { ...moved, following: true, held: false }
      if (event.top < state.top && (state.pressed || event.keyboard === true)) return { ...moved, following: false, held: false }
      return moved
    }
  }
}

/**
 * Whether the view goes to the end now: it follows, no press is down, and it rests above `end`, the place the content
 * rests at the end. One below it, as while a message rising into place is drawn below its place, is not pulled up.
 */
export const goesToEnd = (state: Follow, view: { top: number; end: number }): boolean => state.following && !state.pressed && view.top < view.end - 1
