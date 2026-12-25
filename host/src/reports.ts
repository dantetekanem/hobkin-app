import { deleteReports, readReport } from 'hobkin/src/cli/reports.mjs'
import { readShortReports, setShortReports } from 'hobkin/src/cli/short-reports.mjs'
import { reportReadStates } from 'hobkin/src/cli/telemetry.mjs'
import type { createClientTool } from './client-tool.ts'
import { Unavailable, type HostHandlers } from './commands.ts'
import { exportReportPdf } from './reports/export-pdf.ts'

interface ReportRow {
  id: string
  title?: string
  body?: string
  at?: string | number
  kind?: string
  scheduleId?: string
  readState?: unknown
  read?: unknown
}

interface ReportApp {
  snapshot: { reports?: unknown[] }
  runtime: { directory: string }
  recordReportRead(read: { id: string; dwellMs: number }): void
  recordReportsRead?(ids: string[], dwellMs?: number): number
}

const READ_MS = 3000

const isReportRow = (report: unknown): report is ReportRow =>
  report !== null && typeof report === 'object' && 'id' in report && typeof report.id === 'string' && report.id.length > 0

/** Matches UI `countsAsRead` and tolerates legacy boolean `read` test fixtures. */
export function isSnapshotReportRead(report: unknown): boolean {
  if (!report || typeof report !== 'object') return false
  const row = report as { readState?: unknown; read?: unknown }
  return row.readState === 'read' || row.readState === 'caught-up' || row.read === true
}

const listedReports = (current: ReportApp): ReportRow[] =>
  Array.isArray(current.snapshot.reports) ? current.snapshot.reports.filter(isReportRow) : []

/** Voice needs a verified count before the next snapshot. Telemetry can silently lose a write. */
export async function markAllReportsReadForVoice(current: ReportApp, client: ReturnType<typeof createClientTool>) {
  if (!Array.isArray(current.snapshot.reports)) throw new Unavailable('Reports are not available yet.')
  const root = current.runtime.directory
  const unread = (states: ReturnType<typeof reportReadStates>) =>
    new Set(listedReports(current).filter(row => !isSnapshotReportRead(row) && !states.has(row.id)).map(row => row.id))
  const targets = unread(reportReadStates(root))
  if (!targets.size) return { marked: 0, remaining: 0 }

  // Like the button, freeze the listed IDs before command hooks run. Later arrivals stay unread.
  await client.execute('voice:mark_all_reports_read', { action: 'run', name: 'reports.readAll', args: { ids: [...targets] } })
  const after = reportReadStates(root)
  let marked = 0
  for (const id of targets) if (after.get(id) === 'read') marked++
  return { marked, remaining: unread(after).size }
}

const isListed = (current: ReportApp, id: string) =>
  Array.isArray(current.snapshot.reports) &&
  current.snapshot.reports.some(report => isReportRow(report) && report.id === id)

export function reportHandlers({ app }: { app: () => ReportApp }): HostHandlers {
  return {
    // hobkin's own `reports delete`: the report leaves every list, and hobkin's watcher refreshes the snapshot.
    'report.delete': ({ id }) => {
      const current = app()
      if (!isListed(current, id)) throw new Unavailable("That report is not in hobkin's list any more.")
      deleteReports(current.runtime.directory, [id])
      return { id, deleted: true }
    },
    'report.exportPdf': async ({ id, path }) => {
      const current = app()
      const row = listedReports(current).find(report => report.id === id)
      if (!row) throw new Unavailable("That report is not in hobkin's list any more.")
      const root = current.runtime.directory
      const markdown = readReport(root, id, typeof row.body === 'string' ? row.body : '')
      if (!markdown.trim()) throw new Unavailable('That report has no content to export.')
      const kind = typeof row.kind === 'string' && row.kind.trim()
        ? row.kind
        : row.scheduleId === 'conference-room'
          ? 'conference'
          : row.scheduleId?.startsWith('session.')
            ? 'session'
            : 'report'
      return exportReportPdf({
        root,
        id,
        title: typeof row.title === 'string' && row.title.trim() ? row.title : 'Hobkin Report',
        markdown,
        at: row.at,
        kind,
        ...(path ? { outputPath: path } : {}),
      })
    },
    'report.read': ({ id, dwellMs }) => {
      const current = app()
      if (!isListed(current, id)) throw new Unavailable("That report is not in hobkin's list any more.")
      current.recordReportRead({ id, dwellMs })
      return { ok: true }
    },
    'reports.readAll': ({ ids }) => {
      const current = app()
      const listed = listedReports(current)
      let candidates: string[]
      if (ids === undefined) {
        candidates = []
        for (const report of listed) {
          if (!isSnapshotReportRead(report)) candidates.push(report.id)
        }
      } else {
        const byId = new Map<string, ReportRow>()
        for (const report of listed) byId.set(report.id, report)
        candidates = []
        const seen = new Set<string>()
        for (const id of ids) {
          if (seen.has(id)) continue
          seen.add(id)
          const row = byId.get(id)
          if (row !== undefined && row.readState !== 'read') candidates.push(id)
        }
      }
      if (!candidates.length) return { marked: 0 }
      if (current.recordReportsRead) return { marked: current.recordReportsRead(candidates, READ_MS) }
      for (const id of candidates) current.recordReportRead({ id, dwellMs: READ_MS })
      return { marked: candidates.length }
    },
    // Short reports (051-short-reports): hobkin keeps the switch in its config.json and reads it for each new report.
    'short-reports.read': () => ({ on: readShortReports(app().runtime.directory).on }),
    'short-reports.set': ({ on }) => setShortReports(app().runtime.directory, on),
  }
}
