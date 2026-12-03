/**
 * The outline as a card tucked behind the steps panel (spec 086), and how it comes out and goes back. The user,
 * 2026-12-03: "outline should be collapsed by default, like a card, and no button opens, a mouse hover (so it has
 * 15px~ of design showing, behind the left sidebar) and a mmouse over of about 1-2sec it will show more".
 *
 * Tucked, only its edge is in view. The pointer on the edge brings it out a little at once, so the reader sees it
 * answer, and resting there brings it out whole; a click does that at once, and L does it with the keyboard in its
 * filter. The pointer off it a moment tucks it again, unless the keyboard is in it; Escape and a row chosen tuck it.
 * Out, it floats over the graph and takes no room from the camera. Pure, so its timing is tested without a pointer.
 */

/** Where the card is: tucked behind the panel, hinted a little further out for the pointer on it, or out whole. */
export type PeekAt = 'tucked' | 'hinted' | 'out'

export interface Peek {
  at: PeekAt
  /** The pointer is on the card. */
  pointer: boolean
  /** The keyboard is in the card, as L puts it in its filter: then the pointer leaving it does not tuck it. */
  keyboard: boolean
}

/**
 * What happens to the card: the pointer comes onto it or leaves it, the wait it started ends (`peekTimer`), a click on
 * it, L (`key`), the keyboard coming into it or leaving it another way than Escape, a row chosen, Escape.
 */
export type PeekEvent = 'enter' | 'leave' | 'timer' | 'click' | 'key' | 'focus' | 'blur' | 'choose' | 'escape'

/** How every review opens: tucked, a review in Focus too, and one that comes back from another page. */
export const TUCKED: Peek = { at: 'tucked', pointer: false, keyboard: false }

/** How long the pointer rests on the edge before the card comes out whole, and how long it is off the card before it tucks. */
export const PEEK_MS = { out: 1200, tuck: 400 } as const

/** The card's width, the room between it and the panel when out, how much of it shows tucked, and how much more the pointer brings out at once. */
export const OUTLINE = { width: 272, gap: 10, edge: 15, hint: 24 } as const

/** How many pixels of the card stand past the panel's right edge, at each place. */
export function peekReach(at: PeekAt): number {
  if (at === 'tucked') return OUTLINE.edge
  if (at === 'hinted') return OUTLINE.edge + OUTLINE.hint
  return OUTLINE.width + OUTLINE.gap
}

/** The pointer rests on the hint: the card comes out whole when the wait ends. */
const waitsToComeOut = (peek: Peek): boolean => peek.at === 'hinted' && peek.pointer

/** Out or hinted with neither the pointer nor the keyboard on it: the card tucks when the wait ends. */
const waitsToTuck = (peek: Peek): boolean => peek.at !== 'tucked' && !peek.pointer && !peek.keyboard

/** The card after an event. The same card when the event changes nothing, so nothing draws again for it. */
export function peekNext(peek: Peek, event: PeekEvent): Peek {
  const change = (next: Partial<Peek>): Peek => {
    const changed = { ...peek, ...next }
    const same = changed.at === peek.at && changed.pointer === peek.pointer && changed.keyboard === peek.keyboard
    return same ? peek : changed
  }

  switch (event) {
    case 'enter':
      return change({ pointer: true, at: peek.at === 'tucked' ? 'hinted' : peek.at })
    case 'leave':
      return change({ pointer: false })
    case 'timer':
      if (waitsToComeOut(peek)) return change({ at: 'out' })
      if (waitsToTuck(peek)) return change({ at: 'tucked' })
      return peek
    case 'click':
      return change({ at: 'out', pointer: true })
    case 'key':
      return change({ at: 'out', keyboard: true })
    // Only a card that is out has anything to hold the keyboard.
    case 'focus':
      return peek.at === 'out' ? change({ keyboard: true }) : peek
    case 'blur':
      return change({ keyboard: false })
    case 'choose':
    case 'escape':
      return change({ at: 'tucked', keyboard: false })
  }
}

/**
 * How long until the `timer` event changes the card, in milliseconds, or null when nothing waits: the pointer resting
 * on the hint brings it out, and a card out or hinted with neither the pointer nor the keyboard on it tucks.
 */
export function peekTimer(peek: Peek): number | null {
  if (waitsToComeOut(peek)) return PEEK_MS.out
  if (waitsToTuck(peek)) return PEEK_MS.tuck
  return null
}
