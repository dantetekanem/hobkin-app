import { reviewIdOf, targetOfReviewId } from '#shared/review/ids.ts'

/** Sample cards never resolve to a host target. Live cards always name their actual change. */
export function finishedReviewId(change: { slug: string; item: string }, live: boolean): string | null {
  if (!live) return 'sample'
  const id = reviewIdOf({ kind: 'change', ...change })
  return targetOfReviewId(id) ? id : null
}

interface EscapableSession {
  editor: unknown
  finder: boolean
  wire: string | null
  code: string | null
  selection: unknown
  closeEditor(): void
  closeFinder(): void
  openWire(id: string | null): void
  selectLines(selection: null): void
  closeCode(): void
  /** Closes every open group of a large change, at once. False when none is open. */
  closeGroups?(): boolean
  /** The proof open beside the review (spec 053). */
  proof?: unknown
  closeProof?(): void
  /** When the proof and the code opened, as a count that goes up: the one opened last is the inner one. */
  proofAt?: number
  codeAt?: number
  /** A pull request's description beside the panel (spec 086). */
  description?: boolean
  closeDescription?(): void
  /** Graph or Code (spec 071). */
  look?: 'graph' | 'code'
  /** The code view was opened from the graph, which Escape goes back to. */
  fromGraph?: boolean
  setLook?(look: 'graph' | 'code'): void
}

/**
 * Escape closes the innermost thing first: the note editor, the finder, the description beside the panel (spec 086),
 * the proof beside the review (or first the code, with its selected lines, when the code opened after it), an open
 * wire, selected lines, the code, then every open group of a large change at once (spec 053), those the outline, U or a
 * kept place opened by themselves too: one press, never one for each. With the proof open it never leaves the review.
 * Graph focus never traps the screen's exit.
 *
 * The code view (spec 071) has no code panel, wire or group: the note, the finder, the proof, then `collapse`, which takes
 * a selection of several lines back to the cursor's line and says whether it did. Then a code view opened from the graph
 * goes back to the graph, and one the review opened in closes the review.
 */
export function escapeReview(session: EscapableSession, close: () => void, collapse?: () => boolean): void {
  if (session.look === 'code') {
    if (session.editor) session.closeEditor()
    else if (session.finder) session.closeFinder()
    else if (session.proof && session.closeProof) session.closeProof()
    else if (collapse?.()) return
    else if (session.fromGraph && session.setLook) session.setLook('graph')
    else close()
    return
  }
  const codeOverProof = session.code != null && (session.codeAt ?? 0) > (session.proofAt ?? 0)
  if (session.editor) session.closeEditor()
  else if (session.finder) session.closeFinder()
  else if (session.description && session.closeDescription) session.closeDescription()
  else if (session.proof && session.closeProof && !codeOverProof) session.closeProof()
  else if (session.wire) session.openWire(null)
  else if (session.selection) session.selectLines(null)
  else if (session.code != null) session.closeCode()
  else if (!session.closeGroups?.()) close()
}

/**
 * Whether an Escape is the review's to take. One pressed in a field is the field's: it leaves the field and keeps its
 * words, and never closes the review. One in a dialog, a menu or a list is theirs too.
 */
export function reviewTakesEscape(target: { closest(selector: string): unknown }): boolean {
  return target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"], [role="listbox"]') == null
}
