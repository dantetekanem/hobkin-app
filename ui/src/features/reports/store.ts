import { create } from 'zustand'
import { toast } from 'sonner'
import { withoutNothingNew } from '#shared/reports/nothing-new.ts'
import { hostStore, runCommand } from '../../lib/host/client.ts'
import type { HostState } from '../../lib/host/state.ts'
import { hasHost } from '../../lib/host/frame.ts'
import { countsAsRead, type Report } from './report.ts'
import { createInbox, isUnread, openReport, removeReport, settle, undoRemove, type Inbox, type KindFilter } from './inbox.ts'
import { sampleRead, sampleReports } from './sample.ts'
import { visitReports, watchReportsVisits } from './selection.ts'

type ReportsScreenVisit = {
  read: () => string
  subscribe: (changed: () => void) => () => void
}

export const watchFirstReport = (screen?: ReportsScreenVisit) => {
  const startVisit = () => visitReports(useReports.getState, useReports.subscribe)
  if (!screen) return startVisit()
  return watchReportsVisits(screen.read, screen.subscribe, startVisit)
}

interface ReportsState {
  sample: boolean
  ready: boolean
  selectionRevision: number
  inbox: Inbox
  kind: KindFilter
  /** Active category filter slug, or null for all categories. */
  category: string | null
  /** Active routine filter (`scheduleId`), set when jumping from Routines › See reports. */
  routineId: string | null
  /** Human-readable routine label shown in the active routine filter badge. */
  routineTitle: string | null
  /** The title filter's text. */
  title: string
  /** The report open in the reader, if any. */
  openId: string | null

  setKind: (kind: KindFilter) => void
  setCategory: (category: string | null) => void
  setRoutine: (routineId: string | null, routineTitle?: string | null) => void
  openForRoutine: (routineId: string, routineTitle?: string) => void
  setTitle: (title: string) => void
  /** Opens a report locally. The mounted reader records sustained reading separately. */
  open: (id: string, completed?: Report) => void
  close: () => void
  /** Takes a report off the list. It can be brought back until its undo line leaves. */
  remove: (id: string) => void
  undo: (expected?: NonNullable<Inbox['removed']>) => void
}

/** Count the same marks as the list, before filtering or paging. The read set can include a pending deletion. */
export function unreadReportCount({ ready, inbox }: ReportsState): number {
  if (!ready) return 0
  let unread = 0
  for (const report of inbox.reports) if (isUnread(inbox, report.id)) unread++
  return unread
}

let settling: ReturnType<typeof setTimeout> | undefined
/** The real report in its undo time, which hobkin has not been told about. */
let pending: { id: string; home: string; epoch: number; owner: HostState['owner']; removed: NonNullable<Inbox['removed']> } | null = null
/** Reports hobkin was told to delete, until its snapshot stops listing them. */
const deleting = new Set<string>()
const READ_MS = 3000

type ReadTimer = (callback: () => void, delay: number) => () => void
const scheduleRead: ReadTimer = (callback, delay) => {
  const timer = setTimeout(callback, delay)
  return () => clearTimeout(timer)
}

/** The mounted reader owns this lifetime, not its retained selection after leaving Reports. */
export function watchReportRead(id: string, schedule: ReadTimer = scheduleRead): () => void {
  const { home } = hostStore.getState()
  if (useReports.getState().sample || home === null) return () => {}
  let cancelRead = () => {}
  let recorded = false
  const start = () => {
    cancelRead()
    const host = hostStore.getState()
    if (recorded || host.home !== home || host.link !== 'open') return
    cancelRead = schedule(() => {
      if (hostStore.getState().home !== home || useReports.getState().openId !== id) return
      recorded = true
      void runCommand('report.read', { id, dwellMs: READ_MS }).catch((error: unknown) => {
        recorded = false
        if (hostStore.getState().home === home) {
          toast.error(error instanceof Error ? error.message : 'Could not save the report read.')
        }
      })
    }, READ_MS)
  }
  const unsubscribe = hostStore.subscribe((state, previous) => {
    if (state.home !== previous.home || state.link !== previous.link) start()
  })
  start()
  return () => {
    cancelRead()
    unsubscribe()
  }
}

// Keep the exact completion report readable until the reader closes or the home changes.
let completedOpen: Report | null = null

/**
 * The Reports screen's state. It outlives the screen, so leaving Reports and coming back finds the same
 * filters and the same open report. The host persists read marks after three seconds; actions stay open.
 * A delete of a real report waits out its undo time, then hobkin deletes it (`report.delete`, which cannot be
 * undone). Until hobkin's snapshot stops listing it, snapshots do not bring it back.
 */
export const useReports = create<ReportsState>()((set, get) => ({
  sample: true,
  ready: false,
  selectionRevision: 0,
  inbox: createInbox(withoutNothingNew(sampleReports), sampleRead),
  kind: 'all',
  category: null,
  routineId: null,
  routineTitle: null,
  title: '',
  openId: null,

  setKind: (kind) => set({ kind }),
  setCategory: (category) => set({ category }),
  setRoutine: (routineId, routineTitle = null) => set({ routineId, routineTitle }),
  openForRoutine: (routineId, routineTitle) => {
    const first = get().inbox.reports.find((report) => report.scheduleId === routineId)
    set({
      kind: 'all',
      category: null,
      routineId,
      routineTitle: routineTitle ?? first?.title ?? routineId,
      title: '',
      openId: first?.id ?? null,
    })
  },
  setTitle: (title) => set({ title }),
  open: (id, completed) => {
    completedOpen = completed ?? null
    let { inbox } = get()
    if (completed?.id === id) {
      inbox = { ...inbox, reports: [completed, ...inbox.reports.filter((report) => report.id !== id)] }
    }
    if (!inbox.reports.some((report) => report.id === id)) return
    // A selection (including the automatic first row) can be a glance. Only samples have no host receipt.
    set({ openId: id, inbox: get().sample ? openReport(inbox, id) : inbox, selectionRevision: get().selectionRevision + 1 })
  },
  close: () => { completedOpen = null; set({ openId: null, selectionRevision: get().selectionRevision + 1 }) },
  remove: (id) => {
    const { inbox, openId, sample } = get()
    const next = removeReport(inbox, id, Date.now())
    const removed = next.removed
    if (next === inbox || !removed) return
    if (!sample) {
      const { home, link, epoch, owner } = hostStore.getState()
      if (home === null || link !== 'open') return toast.error('hobkin is not connected, so the report was not deleted.')
      deleteInHobkin()
      pending = { id, home, epoch, owner, removed }
    }
    set({ inbox: next, openId: openId === id ? null : openId })
    // The undo line leaves on its own, whether or not the screen is still showing.
    clearTimeout(settling)
    const finish = () => {
      if (get().inbox.removed !== removed) return
      const now = Date.now()
      if (now < removed.until) { settling = setTimeout(finish, removed.until - now); return }
      set({ inbox: settle(get().inbox, now) })
      deleteInHobkin()
    }
    settling = setTimeout(finish, Math.max(0, removed.until - Date.now()))
  },
  undo: (expected = get().inbox.removed ?? undefined) => {
    const { inbox, sample } = get()
    if (!expected || inbox.removed !== expected) return
    if (Date.now() >= expected.until) {
      clearTimeout(settling)
      set({ inbox: settle(inbox, Date.now()) })
      deleteInHobkin()
      return
    }
    if (!sample && pendingReport(expected.report.id) !== expected) return
    const publication = pending && pendingPublication(pending, hostStore.getState())
    pending = null
    clearTimeout(settling)
    const restored = undoRemove(inbox)
    set({ inbox: publication ? { ...restored, reports: restored.reports.map(row => row === expected.report ? publication : row) } : restored })
  },
}))

/** Tells hobkin to delete the report whose undo time has passed. If hobkin refuses, the report is listed again. */
function deleteInHobkin(): void {
  const settled = pending
  pending = null
  if (!settled || !pendingPublication(settled, hostStore.getState())) return
  deleting.add(settled.id)
  runCommand('report.delete', { id: settled.id }).catch((error: unknown) => {
    deleting.delete(settled.id)
    toast.error(error instanceof Error ? error.message : 'Could not delete the report.')
    if (hostStore.getState().home === settled.home) syncReports(hostStore.getState())
  })
}

/** A snapshot can refresh read/short metadata, but cannot substitute a different report for this pending ID. */
function pendingPublication(removed: NonNullable<typeof pending>, host: HostState): Report | undefined {
  if (host.home !== removed.home || host.epoch !== removed.epoch || host.owner !== removed.owner || !Array.isArray(host.snapshot.reports)) return
  const matches = host.snapshot.reports.filter(row => row?.id === removed.id)
  const before = removed.removed.report, after = matches[0]
  if (matches.length === 1 && isReport(after) && before.title === after.title && before.body === after.body && before.at === after.at && before.scheduleId === after.scheduleId && before.outcome === after.outcome) return after
}

/** The live undo target, not a title, a past receipt, or an outgoing animated undo line. */
export function pendingReport(id: string): NonNullable<Inbox['removed']> | undefined {
  if (pending?.id === id && pending.removed === useReports.getState().inbox.removed && Date.now() < pending.removed.until && pendingPublication(pending, hostStore.getState())) return pending.removed
}

function isReport(value: unknown): value is Report {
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

/** The exact current publication, not the copy held open by a completion handoff. */
export function publishedReport(id: string): Report | undefined {
  const state = useReports.getState(), rows = hostStore.getState().snapshot.reports
  if (state.sample || !state.ready || !Array.isArray(rows)) return
  const matches = rows.filter(row => row?.id === id)
  const admitted = state.inbox.reports.filter(row => row.id === id)
  if (matches.length !== 1 || admitted.length !== 1 || !isReport(matches[0]) || withoutNothingNew(matches).length !== 1) return
  const report = matches[0]
  if (admitted[0] === report || (admitted[0] === completedOpen && state.openId === id)) return report
}

/** Explicitly opening a live publication releases a retained completion copy, preserving native selection/read handling. */
export function openPublishedReport(report: Report): boolean {
  if (publishedReport(report.id) !== report) return false
  const state = useReports.getState()
  const held = state.inbox.reports.find(row => row.id === report.id)
  if (held !== report) {
    useReports.setState({ inbox: { ...state.inbox, reports: state.inbox.reports.map(row => row === held ? report : row) } })
    useReports.getState().open(report.id)
  } else if (state.openId !== report.id) {
    state.open(report.id)
  } else {
    completedOpen = null
  }
  return true
}

function syncReports(state: HostState, previous?: HostState): void {
  if (previous && state.home === previous.home && state.snapshot.reports === previous.snapshot.reports && state.epoch === previous.epoch && state.owner === previous.owner && state.link === previous.link) {
    return
  }
  const changedHome = previous !== undefined && state.home !== previous.home
  const sample = !hasHost(state)
  const current = useReports.getState()
  // A new host's hello still carries the previous snapshot. Link changes cannot publish it.
  const published = !changedHome && (!previous || state.snapshot.reports !== previous.snapshot.reports || state.epoch !== previous.epoch)
  const ready = sample ? state.link === 'none' : !changedHome && (current.ready || published)
  const rows = ready ? state.snapshot.reports : []
  // Whatever the host sends, a report that found nothing new is no report: not listed, not unread, not counted.
  const reports = Array.isArray(rows) ? withoutNothingNew(rows).filter(isReport) : []
  // Take receipts from the publication before retaining an exact completion body or hiding an undoable deletion.
  const read = reports.filter(countsAsRead).map(({ id }) => id)
  if (changedHome) {
    completedOpen = null
    pending = null
    deleting.clear()
  }
  if (pending && !pendingPublication(pending, state)) pending = null
  if (completedOpen && current.openId === completedOpen.id) {
    const index = reports.findIndex(({ id }) => id === completedOpen!.id)
    if (index < 0) reports.unshift(completedOpen)
    else reports[index] = completedOpen
  }
  // What the user deleted stays off the list while hobkin's snapshot still lists it.
  if (ready) for (const id of deleting) if (!reports.some((report) => report.id === id)) deleting.delete(id)
  const hidden = sample ? [] : reports.filter((report) => deleting.has(report.id) || report.id === pending?.id)
  if (hidden.length) reports.splice(0, reports.length, ...reports.filter((report) => !hidden.includes(report)))
  const inbox = sample ? createInbox(withoutNothingNew(sampleReports), sampleRead) : createInbox(reports, read)
  if (pending) inbox.removed = current.inbox.removed
  else clearTimeout(settling)
  useReports.setState({
    sample,
    ready,
    inbox,
    openId: !changedHome && inbox.reports.some(({ id }) => id === current.openId) ? current.openId : null,
    ...(changedHome ? { kind: 'all', category: null, routineId: null, routineTitle: null, title: '' } : {}),
  })
}

syncReports(hostStore.getState())
const unsubscribe = hostStore.subscribe(syncReports)
import.meta.hot?.dispose(() => {
  unsubscribe()
  clearTimeout(settling)
})
