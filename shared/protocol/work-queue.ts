import type { QueueRow } from './work.ts'

const SHOWN_SHUT = 5

/** The Work page and CLI preview share the same selection. Callers leave out paused projects first. */
export function queueInSight(queue: readonly QueueRow[], open: boolean, most = SHOWN_SHUT): { rows: QueueRow[]; hidden: number } {
  const ready = queue.filter(({ skipped, waiting }) => !skipped && waiting === null)
  const blocked = queue.filter(({ skipped, waiting }) => !skipped && waiting !== null)
  const ordered = [...ready, ...blocked, ...queue.filter(({ skipped }) => skipped)]
  if (open) return { rows: ordered, hidden: 0 }

  // Never displace an earlier turn to make room for a later P0. Only ready P0s can extend the preview.
  const rows = ordered.filter((row, i) => i < most || (i < ready.length && row.grade === 'P0'))
  return { rows, hidden: ordered.length - rows.length }
}

/** A paused project starts nothing, so none of its rows appear in the preview, not even skipped ones. */
export function outsidePaused(queue: readonly QueueRow[], pausedSlugs: ReadonlySet<string>): { rows: readonly QueueRow[]; paused: number } {
  if (!pausedSlugs.size) return { rows: queue, paused: 0 }
  const rows = queue.filter(({ slug }) => !slug || !pausedSlugs.has(slug))
  return { rows, paused: queue.length - rows.length }
}
