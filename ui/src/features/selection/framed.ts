import type { Slice } from './slice.ts'

/**
 * Words selected inside a drawing on a canvas (_specs/097-canvas-selection-comments). A drawing's frame has no origin of
 * its own, so the window cannot read its selection: the drawing's runtime reports it, the canvas places it in the window
 * and offers it here, and the selection menu shows for it as it does for words selected in the window.
 */
export interface FramedSlice extends Slice {
  /** The drawing it came from. Only that drawing moves or withdraws it. */
  source: string
  /** Lets go of the words in the drawing, once Comment has taken them. */
  release(): void
}

/** A drawing offers words, they move with its scroll or size, or they are not selected any more. */
export type FramedChange =
  | { kind: 'offer'; slice: FramedSlice }
  | { kind: 'move'; source: string; box: Slice['box'] }
  | { kind: 'withdraw'; source: string }

export const isFramed = (slice: Slice | null): slice is FramedSlice => slice !== null && 'source' in slice

/**
 * The slice the menu shows after a change: an offer takes the menu's place; a move or a withdrawal changes only a slice
 * of the same drawing, so a late word from one drawing never moves or hides another's menu.
 */
export function afterFramed(now: Slice | null, change: FramedChange): Slice | null {
  if (change.kind === 'offer') return change.slice
  if (!isFramed(now) || now.source !== change.source) return now
  return change.kind === 'move' ? { ...now, box: change.box } : null
}

const listeners = new Set<(change: FramedChange) => void>()

/** Hears each change. Returns how to stop hearing. */
export function onFramedSlices(listener: (change: FramedChange) => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function tellFramed(change: FramedChange): void {
  for (const listener of listeners) listener(change)
}
