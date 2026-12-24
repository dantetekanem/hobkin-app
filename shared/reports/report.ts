import type { ReportReadState } from '../protocol/reports.ts'

/**
 * A report as hobkin lists it (`src/cli/application.mjs`, `project`): what one finished run brought back.
 * Everything here reads a report the way hobkin does (`src/cli/reports.mjs`), so hobkin, the window and the iPhone say
 * the same thing about it. Pure, so the rules can be tested without a window.
 * Spec: 012-reports-actions.
 */
export interface Report {
  id: string
  /** The routine's title, or the title of the work item. */
  title: string
  /** The routine or source the run belongs to. Native sessions use `session.<name>`. */
  scheduleId?: string
  /** Resolved routine or report category slug (e.g. `communication`, `finances`, `code`, `work`, `dream`). */
  category?: string
  /** When the run finished, as an ISO date. */
  at?: string
  /** Markdown. Its first line may carry the triage. */
  body: string
  /** How the run ended: `completed`, `failed`, `incomplete` and so on. */
  outcome: string
  /**
   * The short version hobkin wrote on its fast tier, read first, with the full report under it (051-short-reports).
   * Only a report that has one carries it: none while Short reports is off, still being written, or not written.
   */
  short?: string
  /** Read in the reader, or counted by a catch-up (069-report-catch-up). A report with neither is unread. */
  readState?: ReportReadState
}

/** Whether a row of the snapshot can be read as a report. An older hobkin, or a file edited by hand, may leave fields out. */
export function isReport(value: unknown): value is Report {
  if (!value || typeof value !== 'object') return false
  const row = value as Record<string, unknown>
  return (
    typeof row.id === 'string' && row.id.length > 0 &&
    typeof row.title === 'string' &&
    typeof row.body === 'string' &&
    typeof row.outcome === 'string' &&
    (row.at === undefined || typeof row.at === 'string') &&
    (row.scheduleId === undefined || typeof row.scheduleId === 'string') &&
    (row.category === undefined || typeof row.category === 'string')
  )
}

/** Whether hobkin counts the report as read: opened in the reader, or covered by a catch-up. Either empties its mark. */
export function countsAsRead({ readState }: Report): boolean {
  return readState === 'read' || readState === 'caught-up'
}

/** The short version to read first, or null when the report has none and reads as it always has. */
export function shortOf(report: Report): string | null {
  const short: unknown = report.short
  return typeof short === 'string' && short.trim() ? short.trim() : null
}

/** Scheduled: a routine ran. Done: work mode or another session finished something. Catch-up: hobkin's catch-up over unread reports. */
export type ReportKind = 'scheduled' | 'done' | 'catch-up'

/** The source of hobkin's own catch-up reports (069-report-catch-up). */
export const CATCH_UP_SOURCE = 'catch-up'

export type TriageLevel = 'critical' | 'blocked' | 'useful' | 'nothing'

/** What a run said about its own report in the first line: whether it is worth the user's time, and what to do next. */
export interface Triage {
  level: TriageLevel
  message?: string
  next?: string
}

/** How a report is colored in the list. `plain` is a report that said nothing about itself. */
export type Tone = TriageLevel | 'plain'

/** The report's category slug, falling back cleanly when an older host omits `category`. */
export function categoryOf(report: Report): string {
  if (typeof report.category === 'string' && report.category.trim()) return report.category.trim()
  if (report.scheduleId === CATCH_UP_SOURCE) return 'catch-up'
  if (report.scheduleId === 'dream' || report.scheduleId === 'daily/dream') return 'dream'
  const schedule = String(report.scheduleId ?? '')
  if (schedule.startsWith('work.') || schedule.startsWith('session.')) return 'work'
  return 'general'
}

export function kindOf({ scheduleId }: Report): ReportKind {
  if (scheduleId === CATCH_UP_SOURCE) return 'catch-up'
  const schedule = String(scheduleId ?? '')
  const isFinishedRun = schedule.startsWith('work.') || schedule.startsWith('session.')
  return isFinishedRun ? 'done' : 'scheduled'
}

/**
 * Where a report came from: the routine's name, the project work mode, another session or hobkin's catch-up. Work mode's schedules are
 * `work.<project>.<lane>`, `work.discover` when it looks for projects, and `work.session` for another session; native
 * session reports use `session.<name>`.
 */
export function sourceOf({ scheduleId }: Report): string {
  if (!scheduleId) return 'hobkin'
  if (scheduleId === CATCH_UP_SOURCE) return 'Catch-up'
  if (scheduleId === 'work.discover') return 'Work mode'
  if (scheduleId === 'work.session' || scheduleId.startsWith('session.')) return 'Another session'
  const work = /^work\.(.+)\.[^.]+$/.exec(scheduleId)
  return work ? work[1]! : scheduleId
}

// The triage line, as hobkin's background prompt asks for it. The words may be bold.
const NOTHING_NEW = /^(?:\*\*)?nothing new\.?(?:\*\*)?$/i
const TALK_BACK = /^(?:\*\*)?(critical|useful|blocked)(?:\*\*)?:(?:\*\*)?\s+(.+)$/i
const NEXT = /^(?:\*\*)?next(?:\*\*)?:(?:\*\*)?\s+(.+)$/i
const LONGEST_MESSAGE = 1024
const LONGEST_NEXT = 300

const withoutBold = (text: string) => text.replace(/\*\*$/, '').trim()

/** The triage a completed run opened its report with, or null when it gave none. */
export function triageOf(report: Report): Triage | null {
  if (report.outcome !== 'completed') return null
  const lines: string[] = []
  for (const [source] of report.body.matchAll(/[^\n]+/g)) {
    const line = source.trim()
    if (line) lines.push(line)
    if (lines.length === 2) break
  }
  const [first = '', second] = lines
  if (NOTHING_NEW.test(first)) return { level: 'nothing' }

  const match = first.match(TALK_BACK)
  if (!match) return null
  // The next step counts only as the first thing said after the marker.
  const next = second?.match(NEXT)?.[1]
  return {
    level: match[1]!.toLowerCase() as TriageLevel,
    message: withoutBold(match[2]!).slice(0, LONGEST_MESSAGE),
    ...(next ? { next: withoutBold(next).slice(0, LONGEST_NEXT) } : {}),
  }
}

/** A run that went wrong reads as a problem even though it wrote no triage. */
const OUTCOME_TONE: Record<string, Tone> = { failed: 'critical', incomplete: 'blocked', interrupted: 'blocked' }

export function toneOf(report: Report, triage = triageOf(report)): Tone {
  return triage?.level ?? OUTCOME_TONE[report.outcome] ?? 'plain'
}

/** A line of Markdown as plain words: links keep their text, and marks for bold, code, headings and lists go. */
export function plainLine(line: string): string {
  return line
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|`|~~/g, '')
    .replace(/^\s*(#{1,6}|[-*+>]|\d+[.)])\s+/, '')
    // A fold's tags (`folds.ts`) are no words of the report.
    .replace(/<\/?(?:details|summary)(?:\s+open)?\s*>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const SUMMARY_READS = 4000
const SHORTEST_SUMMARY = 12

/** The first line of a report that says something: not a rule, and not a heading that repeats its title. */
function firstTellingLine(report: Report): string {
  const title = report.title.trim().toLowerCase()
  for (const source of report.body.slice(0, SUMMARY_READS).split('\n')) {
    const text = plainLine(source)
    const isRule = /^[-=_*\s]+$/.test(text)
    const repeatsTitle = Boolean(title) && text.toLowerCase().includes(title)
    if (text.length >= SHORTEST_SUMMARY && !isRule && !repeatsTitle) return text
  }
  return ''
}

/** One line for the list: what the run said it found, or the first thing its report says. */
export function summaryOf(report: Report): string {
  const triage = triageOf(report)
  if (triage?.message) return plainLine(triage.message)
  if (triage) return 'Nothing new.'
  return firstTellingLine(report)
}

/**
 * A report as the reader draws it: the triage as pieces of their own, and the Markdown that follows it.
 * `Useful:` and its kin are words for hobkin, so the reader shows what they mean instead of the words.
 */
export function readerParts(report: Report): { triage: Triage | null; markdown: string } {
  const triage = triageOf(report)
  if (!triage) return { triage: null, markdown: report.body.trim() }

  const [, ...rest] = report.body.trim().split('\n')
  // The next step was read off the first line that follows the marker, so that line goes with it.
  const after = triage.next ? rest.slice(rest.findIndex((line) => line.trim() !== '') + 1) : rest
  return { triage, markdown: after.join('\n').trim() }
}
