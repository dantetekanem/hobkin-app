import type { SavedJobSession } from '#shared/commands/registry.ts'
import { useView } from '../../app/view-store.ts'
import { hostStore } from '../../lib/host/client.ts'
import type { HostState } from '../../lib/host/state.ts'
import { useReports } from './store.ts'
import type { Report } from './report.ts'
export type SavedRunState = { phase: 'loading' } | { phase: 'error'; message: string } | { phase: 'ready'; session: SavedJobSession }
interface ReadingScope {
  current: () => boolean
  subscribe: (changed: () => void) => () => void
}
export function savedRunScope(report: string, origin: Pick<HostState, 'home' | 'epoch' | 'owner'>, exactReport?: Report): ReadingScope {
  return {
    current: () => {
      const host = hostStore.getState(), reports = useReports.getState()
      return (!exactReport || reports.inbox.reports.includes(exactReport)) && host.owner === origin.owner && host.home === origin.home && host.epoch === origin.epoch && host.link === 'open' && useView.getState().screen === 'reports' && reports.openId === report
    },
    subscribe: changed => {
      const stops = [hostStore.subscribe(changed), useView.subscribe(changed), useReports.subscribe(changed)]
      return () => stops.forEach(stop => stop())
    },
  }
}
export const savedRunAccepted = (state: SavedRunState, report: string) => state.phase === 'ready' && state.session.report === report && state.session.limit === 2 * 1024 * 1024 && !state.session.cut

/** A view owns one load. Leaving its report/home/connection invalidates it, even if the user returns before it settles. */
export function loadSavedRun(report: string, read: (report: string) => Promise<SavedJobSession>, show: (state: SavedRunState) => void, scope?: ReadingScope): () => void {
  let active = true
  const changed = () => {
    if (active && scope && !scope.current()) {
      active = false
      show({ phase: 'error', message: 'The report, connection or home changed. Return to the report and open its saved run again.' })
    }
  }
  const unsubscribe = scope?.subscribe(changed)
  show({ phase: 'loading' })
  changed()
  if (active) void read(report).then(
    session => {
      changed()
      if (active) show(session.report === report ? { phase: 'ready', session } : { phase: 'error', message: 'The saved run did not belong to this report.' })
    },
    error => {
      changed()
      if (active) show({ phase: 'error', message: error instanceof Error ? error.message : String(error) })
    },
  )
  return () => { active = false; unsubscribe?.() }
}

/** When Pi wrote a stored entry: the entry's own time (ISO text), else its message's (milliseconds). Null when it has neither. */
export function entryTime(entry: Record<string, unknown>): number | string | null {
  const message = entry.message !== null && typeof entry.message === 'object' ? (entry.message as Record<string, unknown>) : null
  for (const value of [entry.timestamp, message?.timestamp]) if (typeof value === 'number' || (typeof value === 'string' && value)) return value
  return null
}
