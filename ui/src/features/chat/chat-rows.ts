import type { DayGroup, Entry } from './conversation.ts'

/**
 * What the conversation's rows are drawn with (`MessageList.tsx`): which entries arrive with movement, and what tells
 * every row the list moved. A reply being written changes its own entry only, so only its row draws again. Pure, so
 * the rules are tested without a window.
 */

const said = new WeakMap<Entry, string>()

/** What an entry says, whatever its key. A reply keeps it when its stored copy takes the place of the one written live. */
export function wordsOf(entry: Entry): string {
  let words = said.get(entry)
  if (words === undefined) {
    words = saying(entry)
    said.set(entry, words)
  }
  return words
}

function saying(entry: Entry): string {
  switch (entry.kind) {
    case 'shell':
      return `shell\n${entry.command}\n${entry.text}`
    case 'message':
      return `${entry.role}\n${entry.text}`
    case 'notice':
      return `${entry.tone}\n${entry.text}`
    case 'schedule':
      return `schedule\n${entry.key}`
  }
}

/** What a row's Copy puts on the clipboard: a reply's words as hobkin wrote them. No other row offers one. */
export function copyOf(entry: Entry): string | null {
  const isReply = entry.kind === 'message' && entry.role === 'assistant'
  if (!isReply) return null

  const hasWords = entry.text.trim().length > 0
  return hasWords ? entry.text : null
}

/** A reply still held live: being written, or finished and waiting for hobkin to store it. Its blocks do the moving. */
export const isLive = (entry: Entry) => entry.key.startsWith('live:')

/** The builder appends live replies and sent messages after history. Keep them together even before the first word. */
export function splitRows(entries: readonly Entry[]): [readonly Entry[], readonly Entry[]] {
  const end = entries.findLastIndex(entry => !isLive(entry) && !entry.key.startsWith('outbox:')) + 1
  return end === entries.length ? [entries, []] : [entries.slice(0, end), entries.slice(end)]
}

export interface RowGroup {
  entries: readonly Entry[]
  arrivals: ReadonlyMap<string, number>
  dressable: ReadonlySet<string>
}

/** A token changes none of the stored rows' props. On arrival or a change of gloss targets, check each row as usual. */
export function sameRows(before: RowGroup, after: RowGroup): boolean {
  if (before.arrivals.size || after.arrivals.size || before.dressable.size !== after.dressable.size) return false
  for (const key of before.dressable) if (!after.dressable.has(key)) return false
  const { entries } = before
  return entries === after.entries || (entries.length === after.entries.length && entries.every((entry, i) => entry === after.entries[i]))
}

/** What the last paint showed. Only what is new since then arrives with movement. */
export interface Drawn {
  epoch: number
  days: readonly DayGroup[]
}

export function drawnOf(days: readonly DayGroup[], epoch: number): Drawn {
  return { epoch, days }
}

function indexRows(days: readonly DayGroup[]) {
  const keys = new Set<string>()
  const words = new Set<string>()
  for (const day of days) {
    for (const entry of day.entries) {
      keys.add(entry.key)
      words.add(wordsOf(entry))
    }
  }
  return { keys, words }
}

/**
 * The entries arriving now, each with its place among them, in the order they are drawn. Nothing arrives in a
 * conversation that was just replaced, and a reply written live, or the stored copy that takes its place, never does.
 */
export function arrivalsOf(days: readonly DayGroup[], epoch: number, before: Drawn | null): Map<string, number> {
  const arriving = new Map<string, number>()
  if (before === null || before.epoch !== epoch) return arriving
  // The builder shares immutable days and entries. While only the live tail changes, no lookup is needed.
  let previous: ReturnType<typeof indexRows> | undefined
  for (let d = 0; d < days.length; d++) {
    const day = days[d]!
    const last = before.days[d]
    if (day === last) continue
    for (let i = 0; i < day.entries.length; i++) {
      const entry = day.entries[i]!
      if (entry === last?.entries[i] || isLive(entry)) continue
      previous ??= indexRows(before.days)
      if (!previous.keys.has(entry.key) && !previous.words.has(wordsOf(entry))) arriving.set(entry.key, arriving.size)
    }
  }
  return arriving
}

/**
 * The days and entries in order, by key. It changes when something arrives, leaves or is replaced, which is when the
 * rows may have moved and measure where they are. A reply growing inside its row leaves it as it was.
 */
export const arrangementOf = (days: readonly DayGroup[]): string => days.map((day) => `${day.key}:${day.entries.map(({ key }) => key).join(',')}`).join('|')
