import type { QueueRow } from './work.ts'

const SHOWN_SHUT = 5

/** The Work page and CLI preview share the same selection. Callers leave out paused projects first. */
export function queueInSight(queue: readonly QueueRow[], open: boolean, most = SHOWN_SHUT): { rows: QueueRow[]; hidden: number } {
  const ready: QueueRow[] = []
  const blocked: QueueRow[] = []
  const skipped: QueueRow[] = []
  for (const row of queue) {
    if (row.skipped) skipped.push(row)
    else if (row.waiting === null) ready.push(row)
    else blocked.push(row)
  }
  const ordered = [...ready, ...blocked, ...skipped]
  if (open) return { rows: ordered, hidden: 0 }

  // Never displace an earlier turn to make room for a later P0. Only ready P0s can extend the preview.
  const rows = ordered.slice(0, most)
  for (let i = Math.max(most, 0); i < ready.length; i++) {
    const row = ready[i]!
    if (row.grade === 'P0') rows.push(row)
  }
  return { rows, hidden: ordered.length - rows.length }
}

/** A paused project starts nothing, so none of its rows appear in the preview, not even skipped ones. */
export function outsidePaused(queue: readonly QueueRow[], pausedSlugs: ReadonlySet<string>): { rows: readonly QueueRow[]; paused: number } {
  if (!pausedSlugs.size) return { rows: queue, paused: 0 }
  const rows = queue.filter(({ slug }) => !slug || !pausedSlugs.has(slug))
  return { rows, paused: queue.length - rows.length }
}
