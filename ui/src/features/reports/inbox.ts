import { compareCategories } from '#shared/reports/categories.ts'
import { categoryOf, kindOf, summaryOf, toneOf, type Report, type ReportKind, type Tone } from './report.ts'
import { dayKey, dayLabel, timeOf } from './time.ts'

/**
 * The reports the user holds: which are read, how the list is ordered, narrowed and grouped, and what a
 * delete and its undo do. Pure, so the rules can be tested without a window. Spec: 012-reports-actions.
 */

/** Everything, or one type of report. */
export type KindFilter = 'all' | ReportKind

export interface ReportFilter {
  kind: KindFilter
  /** Narrows routines to one category. It counts only while the type is routines, or null for all categories. */
  category?: string | null
  /** Narrows the list to reports from one exact routine (`scheduleId`), or null for all routines. */
  routineId?: string | null
  /** Narrows the list to reports whose title or finding holds this text. */
  title: string
  /**
   * Narrows the list to unread reports, or null for all of them. `kept` are the reports opened since Unread was
   * chosen: they stay listed once read, so a report never leaves the list while the user is reading it.
   */
  unread?: { read: ReadonlySet<string>; kept: ReadonlySet<string> } | null
}

/** What narrows the list, as the store holds it. */
export interface ListState extends Omit<ReportFilter, 'unread'> {
  inbox: Inbox
  unreadOnly: boolean
  kept: ReadonlySet<string>
}

export function filterOf({ kind, category, routineId, title, inbox, unreadOnly, kept }: ListState): ReportFilter {
  return { kind, category, routineId, title, unread: unreadOnly ? { read: inbox.read, kept } : null }
}

/** How long a deleted report can still be brought back. hobkin is told only once this has passed, because its delete cannot be undone. */
export const UNDO_MS = 8000

export interface Inbox {
  /** In the order hobkin gave them. */
  reports: readonly Report[]
  read: ReadonlySet<string>
  /** The report deleted last, where it was in the list, and until when its undo line shows. */
  removed: { report: Report; index: number; until: number } | null
}

export function createInbox(reports: readonly Report[], read: Iterable<string> = []): Inbox {
  return { reports, read: new Set(read), removed: null }
}

export function isUnread(inbox: Inbox, id: string): boolean {
  return !inbox.read.has(id)
}

/** Newest first, as hobkin lists them. Reports without a time come last, and equal times keep their order. */
export function newestFirst(reports: readonly Report[]): Report[] {
  return reports.toSorted((left, right) => (right.at ?? '').localeCompare(left.at ?? ''))
}

/** What a search reads of each report: its title and what it found. Kept, because finding it takes a look through the body. */
const searchTexts = new WeakMap<Report, string>()

function searchText(report: Report): string {
  let text = searchTexts.get(report)
  if (text === undefined) {
    text = `${report.title}\n${summaryOf(report)}`.toLowerCase()
    searchTexts.set(report, text)
  }
  return text
}

/** The reports that pass every filter, in the order given. */
export function filterReports(reports: readonly Report[], { kind, category = null, routineId = null, title, unread = null }: ReportFilter): Report[] {
  const text = title.trim().toLowerCase()
  const inCategory = kind === 'scheduled' ? category : null
  return reports.filter((report) =>
    (kind === 'all' || kindOf(report) === kind)
    && (!inCategory || categoryOf(report) === inCategory)
    && (!routineId || report.scheduleId === routineId)
    && (!unread || !unread.read.has(report.id) || unread.kept.has(report.id))
    && (!text || searchText(report).includes(text)),
  )
}

/** How many reports each type would list under the other filters, so a menu's number is what choosing it shows. */
export function countKinds(reports: readonly Report[], filter: ReportFilter): Record<KindFilter, number> {
  const counts: Record<KindFilter, number> = { all: 0, scheduled: 0, done: 0, 'catch-up': 0 }
  for (const report of filterReports(reports, { ...filter, kind: 'all' })) {
    const kind = kindOf(report)
    counts.all += 1
    if (kind !== 'scheduled' || !filter.category || categoryOf(report) === filter.category) counts[kind] += 1
  }
  return counts
}

/** The categories in `reports` with their counts, the fullest first. The chosen one is always there, even with nothing in it. */
export function categoriesOf(reports: readonly Report[], chosen: string | null = null): { value: string; count: number }[] {
  const counts = new Map<string, number>(chosen ? [[chosen, 0]] : [])
  for (const report of reports) {
    const slug = categoryOf(report)
    counts.set(slug, (counts.get(slug) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort(([left, some], [right, others]) => others - some || compareCategories(left, right))
    .map(([value, count]) => ({ value, count }))
}

export interface DayGroup {
  key: string
  /** Today, Yesterday, or the date. */
  label: string
  reports: Report[]
}

/** Splits an ordered list where the day changes, keeping the order. */
export function byDay(reports: readonly Report[], now: number): DayGroup[] {
  const groups: DayGroup[] = []
  for (const report of reports) {
    const at = timeOf(report.at)
    const key = at === null ? 'undated' : dayKey(at)
    const last = groups.at(-1)
    if (last?.key === key) last.reports.push(report)
    else groups.push({ key, label: at === null ? 'Undated' : dayLabel(at, now), reports: [report] })
  }
  return groups
}

/** Opening a report is reading it. */
export function openReport(inbox: Inbox, id: string): Inbox {
  if (inbox.read.has(id) || !inbox.reports.some((report) => report.id === id)) return inbox
  return { ...inbox, read: new Set([...inbox.read, id]) }
}

/** Marks the given listed reports as read, preserving previously read marks. */
export function markReportsRead(inbox: Inbox, ids: Iterable<string>): Inbox {
  const listed = new Set(inbox.reports.map((report) => report.id))
  const additions: string[] = []
  for (const id of ids) {
    if (listed.has(id) && !inbox.read.has(id)) additions.push(id)
  }
  if (!additions.length) return inbox
  return { ...inbox, read: new Set([...inbox.read, ...additions]) }
}

/** Marks every currently listed report as read. */
export function readAllReports(inbox: Inbox): Inbox {
  return markReportsRead(inbox, inbox.reports.map((report) => report.id))
}

/** Takes a report off the list and keeps it for `UNDO_MS`. An earlier delete that could still be undone is settled by this one. */
export function removeReport(inbox: Inbox, id: string, now: number): Inbox {
  const index = inbox.reports.findIndex((report) => report.id === id)
  if (index === -1) return inbox
  return { ...inbox, reports: inbox.reports.toSpliced(index, 1), removed: { report: inbox.reports[index]!, index, until: now + UNDO_MS } }
}

/** Puts the last deleted report back where it was. Whether it was read is kept all along. */
export function undoRemove(inbox: Inbox): Inbox {
  if (!inbox.removed) return inbox
  const { report, index } = inbox.removed
  return { ...inbox, reports: inbox.reports.toSpliced(Math.min(index, inbox.reports.length), 0, report), removed: null }
}

/** Lets the undo line go once its time has passed. From then on the delete stands. */
export function settle(inbox: Inbox, now: number): Inbox {
  return inbox.removed && now >= inbox.removed.until ? { ...inbox, removed: null } : inbox
}

export interface Summary {
  total: number
  unread: number
  /** Every report, counted by its tone. */
  tones: Record<Tone, number>
  /** The most serious tone among the unread, and how many unread reports wear it. */
  worst: Tone | null
  worstCount: number
}

/** Most serious first. */
const SERIOUSNESS: readonly Tone[] = ['critical', 'blocked', 'useful', 'plain', 'nothing']

export function summarize(reports: readonly Report[], read: ReadonlySet<string>): Summary {
  const tones: Record<Tone, number> = { critical: 0, blocked: 0, useful: 0, nothing: 0, plain: 0 }
  const unreadTones: Record<Tone, number> = { ...tones }
  let unread = 0
  for (const report of reports) {
    const tone = toneOf(report)
    tones[tone] += 1
    if (read.has(report.id)) continue
    unread += 1
    unreadTones[tone] += 1
  }
  const worst = SERIOUSNESS.find((tone) => unreadTones[tone] > 0) ?? null
  return { total: reports.length, unread, tones, worst, worstCount: worst ? unreadTones[worst] : 0 }
}

/** The report one place along the list, or null at either end. */
export function neighbor(list: readonly Report[], id: string, delta: 1 | -1): Report | null {
  const at = list.findIndex((report) => report.id === id)
  return at === -1 ? null : (list[at + delta] ?? null)
}

/** The report that takes a deleted one's place in the list: the one below it, or the one above when it was last. */
export function successor(list: readonly Report[], id: string): Report | null {
  return neighbor(list, id, 1) ?? neighbor(list, id, -1)
}
