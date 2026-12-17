import { ChevronRight, FileText, X } from 'lucide-react'
import { memo, useMemo } from 'react'
import { requestCanvasFocus } from '@/app/focus.ts'
import { useView } from '@/app/view-store.ts'
import { hostStore } from '@/lib/host/client.ts'
import { useHost } from '@/lib/host/hooks.ts'
import { useWaitingRows } from '../actions/store.ts'
import { useNow } from '../chat/use-now.ts'
import { dismiss, useDismissals } from '../home/dismissals.ts'
import { reportHighlight } from './highlight.ts'
import type { Report } from './report.ts'
import { openPublishedReport, useReports } from './store.ts'
import { dayLabel } from './time.ts'

/** Recheck the exact publication at click time. A late click must not open a replacement or the default row. */
export function openHighlight(report: Report): boolean {
  const state = useReports.getState()
  if (!state.ready || state.inbox.read.has(report.id)) return false
  if (state.sample) {
    if (!state.inbox.reports.includes(report)) return false
    state.open(report.id)
  } else {
    const { link, snapshotReady } = hostStore.getState()
    if (link !== 'open' || !snapshotReady || !openPublishedReport(report)) return false
  }
  useReports.getState().markRead(report.id)
  useView.getState().openScreen('reports')
  requestCanvasFocus()
  return true
}

/** Outside the conversation log: no message, announcement, focus change or read receipt on arrival. */
export const ReportHighlight = memo(function ReportHighlight() {
  const elsewhere = useView(view => view.screen !== 'reports' && view.screen !== 'digest')
  const sample = useReports(state => state.sample)
  const inbox = useReports(state => state.ready ? state.inbox : null)
  const home = useHost(state => state.home)
  const live = useHost(state => state.link === 'open' && state.snapshotReady)
  const publications = useHost(state => state.snapshot.reports)
  const messages = useHost(state => state.messages)
  const waiting = useWaitingRows()
  const dismissed = useDismissals(state => state.record)
  const active = elsewhere && !!inbox && (sample || live)
  const now = useNow(active, 60_000)
  const highlight = useMemo(() => active && inbox ? reportHighlight({ inbox, home, now, messages, waiting, dismissed }) : null,
    [active, inbox, home, now, messages, waiting, dismissed])
  // The reader can hold a completion copy that is no longer a live publication.
  if (!highlight || (!sample && (!Array.isArray(publications) || !publications.includes(highlight.report)))) return null
  const { report, level, at, text, dismissId } = highlight
  const label = sample ? 'Sample report' : level === 'critical' ? 'Critical report' : 'Blocked'
  const day = dayLabel(at, now)

  return (
    <div className="shrink-0 px-4">
      <div className="mx-auto flex max-w-[640px] items-start rounded-2xl bg-tone-1">
        <button type="button" onClick={() => openHighlight(report)}
          className="min-w-0 flex-1 rounded-xl px-3 py-2 text-left hover:bg-tone-2">
          <span className="flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground">
            <FileText className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate">{label} · {day !== 'Today' ? `${day} · ` : ''}{report.title}</span>
            <ChevronRight className="size-3 shrink-0" aria-hidden="true" />
          </span>
          <span className="mt-0.5 line-clamp-2 text-[13px] leading-snug break-words text-foreground">{text}</span>
        </button>
        <button type="button" onClick={() => dismiss(dismissId)} aria-label="Dismiss summary and keep report unread"
          title="Dismiss summary, keep unread" className="mt-1 mr-1 grid size-7 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-tone-2 hover:text-foreground">
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>
    </div>
  )
})
