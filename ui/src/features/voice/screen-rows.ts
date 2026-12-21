import type { VoiceScreenRow } from '#shared/protocol/voice.ts'

/**
 * The lists the user is looking at, told by the lists themselves while they are on screen. Voice mode sends them along,
 * so "the second one" is the second row the user sees, in the order they chose.
 */
type Kind = VoiceScreenRow['kind']

const MOST_ROWS = 30
const LONGEST_TITLE = 140
const KINDS: readonly Kind[] = ['review', 'action', 'agent']
/** On the page of one item, "the next one" still means the list it was opened from. */
const OPENED_FROM: Readonly<Record<string, Kind>> = { review: 'review', actions: 'action', agent: 'agent' }

const lists = new Map<Kind, { rows: readonly VoiceScreenRow[]; shown: boolean }>()
const listeners = new Set<() => void>()

function changed(): void {
  for (const listener of [...listeners]) listener()
}

/** Shows a list for as long as it is on screen. Returns what takes it away. */
export function showRows(kind: Kind, rows: readonly Omit<VoiceScreenRow, 'kind'>[]): () => void {
  const list = {
    rows: rows.slice(0, MOST_ROWS).map(({ id, title, state }) => ({ kind, id, title: title.slice(0, LONGEST_TITLE), ...(state ? { state } : {}) })),
    shown: true,
  }
  lists.set(kind, list)
  changed()
  return () => {
    list.shown = false
    if (lists.get(kind) === list) changed()
  }
}

export function rowsOnScreen(screen: string): VoiceScreenRow[] {
  return KINDS.flatMap((kind) => {
    const list = lists.get(kind)
    return list && (list.shown || OPENED_FROM[screen] === kind) ? list.rows : []
  })
}

export function subscribeRows(listener: () => void): () => void {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}
