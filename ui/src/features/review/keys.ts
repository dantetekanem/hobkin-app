/**
 * The review's keys. Tab belongs to the frame everywhere, so inside the review the rule is the terminal's:
 * Left and Right change the step, Up and Down move between nodes, Enter opens the code and closes it again. On a graph
 * that reads top to bottom the arrows turn with it (`turnedArrow`): Down and Up change the step, Right and Left move
 * between nodes.
 * O is Free Roam and P is Story (`story/mode.ts`): in Free Roam no step leads, every arrow moves between nodes, and
 * the keys that walk the story move nothing.
 * See _specs/019-keyboard and the keys in _specs/007-review-story.
 *
 * A key that was used is prevented, and the frame then leaves it alone. Escape is the screen's own
 * (`escapeReview` in entry.ts): it closes the note being written, the finder, a wire, selected lines or the code, and
 * otherwise the review.
 */
import type { Verdict } from '#shared/review/verdict.ts'
import { isFoldGroup } from './graph/focus.ts'
import { nodeAlongWire, nodeToward, turnedArrow, type Direction } from './graph/navigate.ts'
import { modeOfKey } from './story/mode.ts'
import { LOOK_KEY } from './state/look.ts'
import type { Session } from './state/session.ts'

export interface KeyPress {
  key: string
  shift: boolean
  alt: boolean
}

export interface KeyEffects {
  /** Keys of the code panel, handled by it when it is open. True when it used the key. */
  panelKey(key: string, shift: boolean): boolean
  /** \: hides the steps panel, or brings it back. */
  toggleSteps(): void
  /** A and M: open Submit on that choice, which shows what it will do, ready for the reviewer's yes. */
  verdict(kind: Verdict): void
  /** S: opens Submit, which asks what to do with the review (`panel/Submit.tsx`). Missing where nothing shows it. */
  submit?(): void
  /**
   * T, and Shift+T when `shift`: opens the proof beside the review on the change's first model that needs a look, or
   * closes it; Shift+T opens the full page (053-work-control-room, `proof/beside.ts`).
   */
  proofKey(shift: boolean): void
  /** Puts the keyboard on the panel's "Make it a stack" button (spec 060), which Enter presses. Missing where there is no panel to show it. */
  focusStack?(): void
  /** `{` and `}` (spec 060): -1 goes to the review of the layer under this one in its stack, 1 to the layer over it. Missing where there is no panel. */
  moveLayer?(direction: -1 | 1): void
  /**
   * The code view's own keys, asked first while it is the look (spec 071): the cursor and the selection, the files, the
   * changes, the seen mark and the view, Option with them too. True when it used the key.
   */
  codeKey?(press: KeyPress): boolean
}

/**
 * What a key does in the review's input, at the bottom of the canvas: Enter sends, Shift with Enter starts a new line,
 * and Escape gives the keyboard back to the review. Every key there is the input's, so none walks the graph, and
 * Escape never reaches hobkin's chat, where it would stop hobkin.
 */
export function inputKey({ key, shift, composing = false }: { key: string; shift: boolean; composing?: boolean }): 'send' | 'leave' | 'type' {
  if (key === 'Enter' && !shift && !composing) return 'send'
  if (key === 'Escape') return 'leave'
  return 'type'
}

/** A key as the review's listeners hear it, and whether it was pressed in a text field. */
export interface HeardKey {
  key: string
  shift: boolean
  meta: boolean
  ctrl: boolean
  alt: boolean
  typing: boolean
}

/** Whether a key was pressed in the proof beside the review (053-work-control-room, "Proofs"): any part of its box. */
export function inProofPanel(target: unknown): boolean {
  const element = target as { closest?: (selector: string) => unknown } | null
  return typeof element?.closest === 'function' && element.closest('[data-proof-panel]') != null
}

/**
 * ⌘/ lists every key of the review, and so does ⌘? where it comes through: on the Mac the Help menu takes ⌘? first and
 * opens its search, so ⌘/ is the one that always works.
 */
export const listsKeys = (press: Pick<HeardKey, 'key' | 'meta' | 'ctrl'>): boolean => press.meta && !press.ctrl && (press.key === '/' || press.key === '?')

/** ⌘D opens the review's agent beside the review, and gives the keyboard back from it (spec 086): from Submit and the review's input too. */
export const opensAgent = (press: Pick<HeardKey, 'key' | 'shift' | 'meta' | 'ctrl' | 'alt'>): boolean =>
  press.meta && !press.ctrl && !press.alt && !press.shift && press.key.toLowerCase() === 'd'

/**
 * Who gets a key (053-work-control-room, "Proofs"). With the keyboard in the proof beside the review, every key is the
 * proof's: J and K, F, 1 2 3, /, R, the arrows, Enter, and every letter the review would take, so none approves or
 * walks the graph underneath. T and Escape close the proof, Shift+T opens its page and ⌘/ lists the keys: those are
 * the review's too, for a proof that leaves them (the proof uses a key first, and what it uses goes no further).
 * Typing in the proof's search, every key is the field's. Anywhere else in the review, every key is the review's.
 */
export function keyOwner(press: HeardKey, inProof: boolean): 'review' | 'proof' {
  if (!inProof) return 'review'
  if (press.typing) return 'proof'

  if (listsKeys(press)) return 'review'
  if (press.meta || press.ctrl || press.alt) return 'proof'

  const closesOrExpands = press.key === 'Escape' || press.key === 't' || press.key === 'T'
  return closesOrExpands ? 'review' : 'proof'
}

const ARROWS: Record<string, Direction> = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right' }

/** Walks the wires that touch the focus, one per press, and closes after the last. */
function nextWire(session: Session): string | null {
  const focused = new Set(session.focus)
  const wires = session.view.edges.filter((edge) => focused.has(edge.from) || focused.has(edge.to)).map((edge) => edge.id)
  if (wires.length === 0) return null
  const at = session.wire ? wires.indexOf(session.wire) : -1
  return wires[at + 1] ?? null
}

/** Opening the choices never selects a verdict. Scope it to the review that owns the key or button. */
export function openReviewActions(from: HTMLElement): void {
  from.closest('[data-rv-root]')?.querySelector('[data-rv-submit]')?.dispatchEvent(new CustomEvent('rv-submit'))
}

/** The keys of the panel, the review's input and the verdict. Null for any other. */
function panelKeys(session: Session, key: string, effects: KeyEffects): boolean | null {
  switch (key) {
    // S submits the review, as pi-coder's `s` does: Submit asks what to do with it (spec 086).
    case 's':
    case 'S':
      return effects.submit?.(), true
    // \ hides the steps panel, or brings it back, as S did.
    case '\\':
      return effects.toggleSteps(), true
    // A comment in the review's input, kept for the verdict. N is the key 009 promises, and C is the one pi-coder uses.
    case 'n':
    case 'N':
    case 'c':
    case 'C':
      return session.startNote('comment'), true
    // D: a question on what the reviewer is on, kept to discuss with the agent with the comments, as pi-coder's DISCUSS.
    case 'd':
    case 'D':
      return session.startNote('question'), true
    // H: a question asked of hobkin about what the reviewer is on, which goes at once.
    case 'h':
    case 'H':
      return session.startNote('question', { ask: true }), true
    // A and M open Submit on Approve and on Approve and merge, which show what they will do and are given on a second
    // press. X, which talked to the agent, is no key of the review now (the user, 2026-12-03: "X to discuss with agents is terrible").
    case 'a':
    case 'A':
      return effects.verdict('approve'), true
    case 'm':
    case 'M':
      return effects.verdict('approve-merge'), true
    // L brings out the outline tucked at the left: every unit and file, the folded ones too (spec 053, 086).
    case 'l':
    case 'L':
      return session.toggleOutline(), true
    // Z marks what the reviewer is on as seen, and again takes the mark off (spec 053). S, which the spec names, is
    // Submit's; Z is the free key beside it.
    case 'z':
    case 'Z':
      return session.toggleSeen(), true
    default:
      return null
  }
}

/**
 * A key in the code view (spec 071). Its own keys go to it first. Of the rest, those of the notes, the panel, the verdict,
 * the proof, the stack and the finder are the review's as in the graph; I goes back to the graph, and O and P go to the
 * graph in their mode. The graph's own keys (the steps, the wires, the outline, the whole graph) move nothing here.
 */
function codeViewKey(session: Session, press: KeyPress, effects: KeyEffects): boolean {
  const { key, shift, alt } = press
  if (effects.codeKey?.(press)) return true
  if (alt) return false
  if (key === 't' || key === 'T') return effects.proofKey(shift), true
  if ((key === '{' || key === '}') && effects.moveLayer) return effects.moveLayer(key === '{' ? -1 : 1), true
  if (shift && key === 'S' && effects.focusStack) return effects.focusStack(), true
  if (shift) return false
  if (key.toUpperCase() === LOOK_KEY) return session.setLook('graph'), true
  const mode = modeOfKey(key)
  if (mode) return session.setMode(mode), true
  if (key === '/') return session.openFinder(), true
  // The files are the code view's outline.
  if (key === 'l' || key === 'L') return true
  return panelKeys(session, key, effects) ?? false
}

/** Does what a key means in the review. True when the key was the review's, and should go no further. */
export function pressKey(session: Session, press: KeyPress, effects: KeyEffects): boolean {
  const { key, shift, alt } = press
  if (session.look === 'code') return codeViewKey(session, press, effects)
  if (alt) return false

  // An open wire takes its two letters first: Y to say yes to a proposed wire, R to remove it.
  const open = session.wire ? session.edgeOf.get(session.wire) : undefined
  if (open?.certainty === 'model' && !shift) {
    if (key === 'y' || key === 'Y') return session.decideWire(open.id, open.proposed ? 'confirmed' : null), true
    if (key === 'r' || key === 'R') return session.decideWire(open.id, 'removed'), session.openWire(null), true
  }

  // With code open, Shift with Up and Down selects lines for a note, and Shift with Left and Right moves between the
  // blocks of code and the files the panel shows. They are the panel's alone: with one block they do nothing, and never
  // move the graph (the user, 2026-12-04: "SHIFT holding and moving is only when a node has more than one function").
  if (session.code && shift && (key === 'ArrowUp' || key === 'ArrowDown')) return effects.panelKey(key, true)
  if (session.code && shift && (key === 'ArrowLeft' || key === 'ArrowRight')) {
    effects.panelKey(key, true)
    return true
  }

  // U goes to the next node that needs the reviewer and is not seen, and Shift+U to the one before (spec 053). N, which
  // the spec names, is a comment's; U is the nearest key no other part of the review or its proofs holds.
  if (key === 'u' || key === 'U') return session.nextUnseen(shift ? -1 : 1), true

  // J and K go to the next and the previous zone (spec 055), as they go to the next and the previous model in the proof,
  // which has them only while it has the keyboard (`keyOwner`).
  if (!shift && (key === 'j' || key === 'J')) return session.nextZone(1), true
  if (!shift && (key === 'k' || key === 'K')) return session.nextZone(-1), true

  // T for TLA+: the proof beside the review, which T again closes, and Shift+T for its full page (spec 053).
  if (key === 't' || key === 'T') return effects.proofKey(shift), true

  const roam = session.mode === 'roam'
  const { flow } = session.view
  const pressed = ARROWS[key]
  // What the arrow does is what its turn does on the graph that reads left to right.
  const direction = pressed ? turnedArrow(pressed, flow) : undefined
  if (pressed && direction && (shift || roam || direction === 'up' || direction === 'down')) {
    const from = session.pointed ?? session.focus[0] ?? null
    // Along the graph, the focus follows a wire to the node it connects to, because connection matters more than
    // place. Where no wire leaves that side, it goes to the nearest node that way.
    const along = from && (direction === 'left' || direction === 'right') ? nodeAlongWire(session.view.nodes, session.view.edges, from, direction, flow) : null
    const next = along ?? nodeToward(session.view.nodes, from, pressed, flow)
    if (next) session.focusOn(next)
    // At the edge of the graph the key is still the review's: it must not fall through to something else.
    return true
  }
  // { and } go to the layer under and over, in a review that is a layer of a stack. [ and ] are the code panel's, which has them open.
  if ((key === '{' || key === '}') && effects.moveLayer) return effects.moveLayer(key === '{' ? -1 : 1), true
  // Shift+S puts the keyboard on "Make it a stack", and Enter presses it, so no single key starts an agent. S alone opens Submit.
  if (shift && key === 'S' && effects.focusStack) return effects.focusStack(), true
  if (shift) return false

  // O and P choose the mode, and start it from the beginning, wherever the reviewer is. I opens the code view (spec 071),
  // where there is one to take its keys.
  const mode = modeOfKey(key)
  if (mode) return session.setMode(mode), true
  if (key.toUpperCase() === LOOK_KEY && effects.codeKey) return session.setLook('code'), true
  // In Free Roam no step leads: the keys that walk the story are still the review's, and move nothing.
  if (roam && (/^[0-9]$/.test(key) || [' ', 'Home', 'End', 'b', 'B'].includes(key))) return true

  // 1 to 9 and 0 go to a step. Two digits typed quickly make one number.
  if (/^[0-9]$/.test(key)) return session.typeDigit(key), true
  // Right and Space go to the next step, Left to the one before: Down and Up on a graph that reads top to bottom.
  if (direction === 'right' || key === ' ') return session.step(1), true
  if (direction === 'left') return session.step(-1), true

  switch (key) {
    case 'Home':
      return session.walkTo(0), true
    case 'End':
      return session.walkTo(session.walk.steps.length - 1), true
    // Enter opens the code of the focus, and Enter again closes it, putting the review back as it was. On a group card
    // of a large change, it opens the group in place, and closes it again.
    case 'Enter': {
      const only = session.focus.length === 1 ? session.focus[0]! : null
      if (session.code == null && only != null && isFoldGroup(only)) return session.toggleGroup(only), true
      return session.toggleCode(), true
    }
    // G for the whole graph: 0 now goes to step 10.
    case 'g':
    case 'G':
      return session.leave() || session.refit()
    case '/':
      return session.openFinder(), true
    case ',':
      return session.historyBack(), true
    case '.':
      return session.historyForward(), true
    case 'b':
    case 'B':
      return session.back(), true
    case 'w':
    case 'W':
      return session.openWire(nextWire(session)), true
    default:
      return panelKeys(session, key, effects) ?? (session.code ? effects.panelKey(key, false) : false)
  }
}
