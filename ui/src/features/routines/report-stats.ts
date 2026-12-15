import type { HostState } from '../../lib/host/state.ts'

type ReportStats = { reports: number; read: number; nothingNew: number }
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

/** The host's recent tracked cohort is separate from the total saved report count. */
export function routineReportStats(state: Pick<HostState, 'home' | 'link' | 'snapshotReady' | 'snapshot'>, openedHome: string | null, id: string): ReportStats | null {
  // Hello retains the old snapshot, and an exiting detail can outlast the home it was opened in.
  if (!openedHome || state.home !== openedHome || state.link !== 'open' || !state.snapshotReady) return null
  const attention = state.snapshot.reportAttention
  if (!Array.isArray(attention)) return null
  const row = attention.find((value: unknown): value is Record<string, unknown> =>
    value !== null && typeof value === 'object' && 'scheduleId' in value && value.scheduleId === id)
  if (!row) return null
  const { reports, read, nothingNew } = row
  if (!isCount(reports) || reports === 0 || !isCount(read) || read > reports || !isCount(nothingNew) || nothingNew > reports) return null
  return { reports, read, nothingNew }
}
