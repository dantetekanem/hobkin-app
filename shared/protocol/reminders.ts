/** Metadata for an explicitly authorized, already delivered reminder. Not a report-to-task admission API. */
export interface ReminderOccurrence {
  /** The original report's exact identity, not a newly generated reminder id. */
  id: string
  routineId: string
  on: string
  dueAt: string
  timezone: string
  deliveredAt: string
  title: string
  next: string
  status: 'pending-confirmation' | 'done' | 'dismissed'
  resolvedAt: string | null
}
export interface ReminderState {
  home: string
  entries: ReminderOccurrence[]
}

const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const words = (value: unknown, max: number): value is string => typeof value === 'string' && value.trim().length > 0 && value.length <= max
const ROUTINE_ID = /^[a-z0-9][a-z0-9._-]*$/
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/

const MAX_TIMEZONE_FORMATTERS = 64
const dayFormatters = new Map<string, Intl.DateTimeFormat>()

function dayFormatterFor(timeZone: string): Intl.DateTimeFormat {
  const cached = dayFormatters.get(timeZone)
  if (cached) return cached
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  })
  if (dayFormatters.size >= MAX_TIMEZONE_FORMATTERS) {
    const oldest = dayFormatters.keys().next().value
    if (oldest !== undefined) dayFormatters.delete(oldest)
  }
  dayFormatters.set(timeZone, formatter)
  return formatter
}

function parseIsoInstant(value: unknown): number | null {
  if (typeof value !== 'string') return null
  const ms = Date.parse(value)
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value) return null
  return ms
}

/** Reject the whole document on ambiguity, rather than picking a duplicate's pending state over a completion. */
export function decodeOccurrences(value: unknown): ReminderOccurrence[] {
  if (!record(value) || value.version !== 1 || !Array.isArray(value.entries) || value.entries.length > 100) {
    throw Error('Invalid reminder metadata.')
  }
  const ids = new Set<string>()
  const entries: ReminderOccurrence[] = []
  for (const row of value.entries) {
    const dueMs = record(row) ? parseIsoInstant(row.dueAt) : null
    const deliveredMs = dueMs !== null && record(row) ? parseIsoInstant(row.deliveredAt) : null
    if (!record(row) || !words(row.routineId, 80) || !ROUTINE_ID.test(row.routineId)
      || typeof row.on !== 'string' || !ISO_DAY.test(row.on)
      || row.id !== `${row.routineId}:${row.on}` || ids.has(row.id)
      || dueMs === null || deliveredMs === null || deliveredMs < dueMs
      || !words(row.timezone, 80) || !words(row.title, 160) || !words(row.next, 2000)
      || (row.status !== 'pending-confirmation' && row.status !== 'done' && row.status !== 'dismissed')
      || (row.status === 'pending-confirmation' ? row.resolvedAt !== null : parseIsoInstant(row.resolvedAt) === null)) {
      throw Error('Invalid reminder occurrence.')
    }
    const localDay = dayFormatterFor(row.timezone).format(dueMs)
    if (localDay !== row.on) throw Error('Reminder due date does not match its timezone.')
    ids.add(row.id)
    entries.push({
      id: row.id,
      routineId: row.routineId,
      on: row.on,
      dueAt: row.dueAt as string,
      timezone: row.timezone,
      deliveredAt: row.deliveredAt as string,
      title: row.title,
      next: row.next,
      status: row.status,
      resolvedAt: row.resolvedAt as string | null,
    })
  }
  return entries
}

/** A snapshot is data, never authority to create or complete anything. */
export function remindersOf(value: unknown): ReminderState | null {
  if (!record(value) || !words(value.home, 4096)) return null
  try {
    return { home: value.home, entries: decodeOccurrences({ version: 1, entries: value.entries }) }
  } catch {
    return null
  }
}
