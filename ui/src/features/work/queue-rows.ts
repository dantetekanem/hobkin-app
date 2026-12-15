export { outsidePaused, queueInSight } from '#shared/protocol/work-queue.ts'

interface Said {
  tone: 'done' | 'refused'
  text: string
}

/**
 * What the queue says after Start now on a row. The row may leave the queue as it starts, so the line is the queue's,
 * not the row's: hobkin's own words when it started or what still holds it, which name the row, or why it could not
 * start, with the row's title in front.
 */
export function startNowLine(title: string, said: Said): Said {
  if (said.tone === 'refused') return { tone: 'refused', text: `${title} did not start: ${said.text}` }
  return { tone: 'done', text: said.text || `${title}: asked to start at once.` }
}
