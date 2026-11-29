import { FIELD_GUIDE } from '../discovery/discoveries.ts'
import type { StripItem, Thought, Tip } from './types.ts'
export { thoughtsOf } from '../discovery/discoveries.ts'

export const TIPS: readonly Tip[] = FIELD_GUIDE

/**
 * The live strip items: hobkin's thoughts first, so the proactive ones surface, then the base tips. Dismissed items
 * (by their `tip:` / `thought:` key) drop out for good. The order is stable; the strip rotates a window over it.
 */
export function stripItems(tips: readonly Tip[], thoughts: readonly Thought[], dismissed: ReadonlySet<string>): StripItem[] {
  const items: StripItem[] = [
    ...thoughts.map((thought): StripItem => ({ kind: 'thought', id: `thought:${thought.id}`, text: thought.text })),
    ...tips.map((tip): StripItem => ({ kind: 'tip', id: `tip:${tip.id}`, text: tip.text, ...(tip.kbd ? { kbd: tip.kbd } : {}) })),
  ]
  return items.filter(item => !dismissed.has(item.id))
}

/**
 * The `size` items visible now: the whole list when it fits, otherwise a window that slides by `step` and wraps, so
 * the strip rotates through every item over time while always showing several at once. Pure: the caller advances `step`.
 */
export function rotationWindow<T>(items: readonly T[], step: number, size: number): T[] {
  if (items.length <= size) return [...items]
  const start = ((step % items.length) + items.length) % items.length
  return Array.from({ length: size }, (_, offset) => items[(start + offset) % items.length]!)
}
