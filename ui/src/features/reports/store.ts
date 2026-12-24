import { create } from 'zustand'
import { toast } from 'sonner'
import { withoutNothingNew } from '#shared/reports/nothing-new.ts'
import { hostStore, runCommand } from '../../lib/host/client.ts'
import { RESTART_NEEDED } from '../../lib/host/refusal.ts'
import type { HostState } from '../../lib/host/state.ts'
import { hasHost } from '../../lib/host/frame.ts'
import { countsAsRead, type Report } from './report.ts'
import { createInbox, isUnread, markReportsRead, openReport, readAllReports, removeReport, settle, undoRemove, type Inbox, type KindFilter } from './inbox.ts'
import { sampleRead, sampleReports } from './sample.ts'
import { visitReports, watchReportsVisits } from './selection.ts'

type ReportsScreenVisit = {
  read: () => string
  subscribe: (changed: () => void) => () => void
}

export const watchFirstReport = (screen?: ReportsScreenVisit) => {
  const startVisit = () => {
    // A new visit lists what is unread now, and still the report left open.
    useReports.setState(({ kept, openId }) => (kept.size ? { kept: openId && kept.has(openId) ? new Set([openId]) : NONE } : {}))
    return visitReports(useReports.getState, useReports.subscribe)
  }
  if (!screen) return startVisit()
  return watchReportsVisits(screen.read, screen.subscribe, startVisit)
}

const NONE: ReadonlySet<string> = new Set()
/** Under Unread, the open report is kept from the moment it is open and unread, so reading it never takes its row away. */
function keeping(kept: ReadonlySet<string>, { unreadOnly, openId, inbox }: Pick<ReportsState, 'unreadOnly' | 'openId' | 'inbox'>): ReadonlySet<string> {
  return unreadOnly && openId && isUnread(inbox, openId) && !kept.has(openId) ? new Set([...kept, openId]) : kept
}
/** No narrowing at all: how the list starts, and what a jump to one routine or category starts from. */
const WHOLE = { kind: 'all', category: null, routineId: null, routineTitle: null, title: '', unreadOnly: false, kept: NONE } as const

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
  /** The search's text. */
  title: string
  /** True while the list shows only what is unread. */
  unreadOnly: boolean
  /** The reports read since Unread was chosen, which stay listed while the user is there. Empty while every report shows. */
  kept: ReadonlySet<string>
  /** The report open in the reader, if any. */
  openId: string | null
  /** True while a batch "Mark all as read" request is in flight. */
  markingAllRead: boolean

  /** Chooses a type. Any type but routines drops the category, which narrows routines only. */
  setKind: (kind: KindFilter) => void
  /** Chooses a category, and with it routines. */
  setCategory: (category: string | null) => void
  /** Chooses Unread or All. Unread starts afresh each time: it keeps the open report only while that is unread. */
  setUnreadOnly: (unreadOnly: boolean) => void
  setRoutine: (routineId: string | null, routineTitle?: string | null) => void
  openForRoutine: (routineId: string, routineTitle?: string) => void
  /** Lists one category's reports and nothing else, with no report open. */
  openForCategory: (category: string) => void
  setTitle: (title: string) => void
  /** Opens a report locally. Programmatic opens rely on reader dwell; explicit user clicks call `markRead`. */
  open: (id: string, completed?: Report) => void
  /** Records a report read immediately (on explicit user click/open), rolling back if the host refuses. */
  markRead: (id: string) => void
  /** Marks these reports read, or every one, rolling back any report the host refuses. */
  markAllRead: (ids?: readonly string[]) => Promise<void>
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
/** Monotonic generation incremented on home change so late responses from an old home are ignored. */
let homeGeneration = 0
/** Monotonic token per click/batch read attempt so a superseded failure cannot roll back a newer attempt. */
let readAttempt = 0
/** Optimistic/settled reads awaiting confirmation in a host snapshot for the current home. */
const pendingReads = new Map<string, { token: number; settled: boolean }>()
const READ_MS = 3000

type ReadTimer = (callback: () => void, delay: number) => () => void
const scheduleRead: ReadTimer = (callback, delay) => {
  const timer = setTimeout(callback, delay)
  return () => clearTimeout(timer)
}

function publishedRows(host: HostState): Report[] {
  return Array.isArray(host.snapshot.reports) ? withoutNothingNew(host.snapshot.reports).filter(isReport) : []
}

function hostReadInfo(host: HostState, id: string): { listed: boolean; confirmedRead: boolean } {
  const row = publishedRows(host).find((report) => report.id === id)
  return { listed: row !== undefined, confirmedRead: row?.readState === 'read' }
}

function alreadyReadOnHost(host: HostState, id: string): boolean {
  return pendingReads.has(id) || hostReadInfo(host, id).confirmedRead
}

function rebuildInboxRead(): void {
  const current = useReports.getState()
  if (current.sample || !current.ready) return
  const rows = publishedRows(hostStore.getState())
  const read = new Set<string>()
  for (const report of rows) {
    if (countsAsRead(report) || pendingReads.has(report.id)) read.add(report.id)
  }
  const inbox = { ...current.inbox, read }
  useReports.setState({ inbox, kept: keeping(current.kept, { ...current, inbox }) })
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
    if (recorded || host.home !== home || host.link !== 'open' || alreadyReadOnHost(host, id)) return
    cancelRead = schedule(() => {
      const currentHost = hostStore.getState()
      if (currentHost.home !== home || useReports.getState().openId !== id || alreadyReadOnHost(currentHost, id)) return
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
 * filters and the same open report. Explicit clicks and Mark all as read persist reads immediately with
 * rollback on host refusal; an automatically opened report records its read after three seconds. Actions
 * stay open. A delete of a real report waits out its undo time, then hobkin deletes it (`report.delete`,
 * which cannot be undone). Until hobkin's snapshot stops listing it, snapshots do not bring it back.
 */
export const useReports = create<ReportsState>()((set, get) => ({
  sample: true,
  ready: false,
  selectionRevision: 0,
  inbox: createInbox(withoutNothingNew(sampleReports), sampleRead),
  ...WHOLE,
  openId: null,
  markingAllRead: false,

  setKind: (kind) => set(kind === 'scheduled' ? { kind } : { kind, category: null }),
  setCategory: (category) => set(category === null ? { category } : { kind: 'scheduled', category }),
  setUnreadOnly: (unreadOnly) => set((state) => ({ unreadOnly, kept: keeping(NONE, { ...state, unreadOnly }) })),
  setRoutine: (routineId, routineTitle = null) => set({ routineId, routineTitle }),
  openForRoutine: (routineId, routineTitle) => {
    const first = get().inbox.reports.find((report) => report.scheduleId === routineId)
    set({ ...WHOLE, routineId, routineTitle: routineTitle ?? first?.title ?? routineId, openId: first?.id ?? null })
  },
  openForCategory: (category) => {
    get().close()
    // Catch-ups are a type of their own, not a category of routines.
    set(category === 'catch-up' ? { ...WHOLE, kind: category } : { ...WHOLE, kind: 'scheduled', category })
  },
  setTitle: (title) => set({ title }),
  open: (id, completed) => {
    completedOpen = completed ?? null
    let { inbox } = get()
    if (completed?.id === id) {
      inbox = { ...inbox, reports: [completed, ...inbox.reports.filter((report) => report.id !== id)] }
    }
    if (!inbox.reports.some((report) => report.id === id)) return
    // Programmatic/automatic selection (including the first-row visit) does not issue a read receipt.
    set({
      openId: id,
      inbox: get().sample ? openReport(inbox, id) : inbox,
      kept: keeping(get().kept, { ...get(), openId: id, inbox }),
      selectionRevision: get().selectionRevision + 1,
    })
  },
  markRead: (id) => {
    const { sample, inbox } = get()
    if (!inbox.reports.some((report) => report.id === id)) return
    if (sample) {
      set({ inbox: openReport(inbox, id) })
      return
    }
    const host = hostStore.getState()
    if (host.home === null || host.link !== 'open') return
    const info = hostReadInfo(host, id)
    if (!info.listed || info.confirmedRead || pendingReads.has(id)) return
    const gen = homeGeneration
    const token = ++readAttempt
    pendingReads.set(id, { token, settled: false })
    set({ inbox: openReport(get().inbox, id) })
    void runCommand('report.read', { id, dwellMs: READ_MS }).then(
      () => {
        if (homeGeneration !== gen || pendingReads.get(id)?.token !== token) return
        if (hostReadInfo(hostStore.getState(), id).confirmedRead) pendingReads.delete(id)
        else pendingReads.set(id, { token, settled: true })
      },
      (error: unknown) => {
        if (homeGeneration !== gen || pendingReads.get(id)?.token !== token) return
        pendingReads.delete(id)
        rebuildInboxRead()
        toast.error(error instanceof Error ? error.message : 'Could not save the report read.')
      },
    )
  },
  markAllRead: async (ids) => {
    const { sample, inbox, markingAllRead } = get()
    if (markingAllRead) return
    // The user asked for an empty list, so nothing read before stays in it.
    const emptied = (next: Inbox) => set((state) => ({ inbox: next, kept: keeping(NONE, { ...state, inbox: next }) }))
    if (sample) {
      emptied(ids ? markReportsRead(inbox, ids) : readAllReports(inbox))
      return
    }
    const host = hostStore.getState()
    if (host.home === null || host.link !== 'open') {
      toast.error('hobkin is not connected, so reports were not marked read.')
      return
    }
    const listed = new Set(publishedRows(host).map((report) => report.id))
    const asked = ids && new Set(ids)
    const targets = inbox.reports
      .filter(({ id }) => (!asked || asked.has(id)) && isUnread(inbox, id) && listed.has(id) && !pendingReads.has(id))
      .map((report) => report.id)
    if (!targets.length) return
    const gen = homeGeneration
    const token = ++readAttempt
    for (const id of targets) pendingReads.set(id, { token, settled: false })
    set({ markingAllRead: true })
    emptied(markReportsRead(get().inbox, targets))
    const settleIds = (ids: readonly string[]) => {
      if (homeGeneration !== gen) return
      const currentRows = new Map(publishedRows(hostStore.getState()).map((report) => [report.id, report]))
      for (const id of ids) {
        if (pendingReads.get(id)?.token !== token) continue
        if (currentRows.get(id)?.readState === 'read') pendingReads.delete(id)
        else pendingReads.set(id, { token, settled: true })
      }
    }
    const rollbackIds = (ids: readonly string[]) => {
      if (homeGeneration !== gen) return
      let changed = false
      for (const id of ids) {
        if (pendingReads.get(id)?.token !== token) continue
        pendingReads.delete(id)
        changed = true
      }
      if (changed) rebuildInboxRead()
    }
    try {
      await runCommand('reports.readAll', { ids: targets })
      settleIds(targets)
    } catch (error: unknown) {
      if (error instanceof Error && error.message === RESTART_NEEDED) {
        const settled: string[] = []
        const failed: string[] = []
        let firstFailure: unknown = null
        for (const id of targets) {
          if (homeGeneration !== gen) return
          try {
            await runCommand('report.read', { id, dwellMs: READ_MS })
            settled.push(id)
          } catch (itemError: unknown) {
            failed.push(id)
            firstFailure ??= itemError
          }
        }
        settleIds(settled)
        rollbackIds(failed)
        if (failed.length && homeGeneration === gen) {
          toast.error(firstFailure instanceof Error ? firstFailure.message : 'Could not mark all reports as read.')
        }
      } else {
        rollbackIds(targets)
        if (homeGeneration === gen) {
          toast.error(error instanceof Error ? error.message : 'Could not mark reports as read.')
        }
      }
    } finally {
      if (homeGeneration === gen) set({ markingAllRead: false })
    }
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
  if (changedHome) {
    homeGeneration += 1
    pendingReads.clear()
    completedOpen = null
    pending = null
    deleting.clear()
  } else if (ready) {
    const newSession = previous !== undefined && (state.epoch !== previous.epoch || state.owner !== previous.owner)
    const byId = new Map(reports.map((report) => [report.id, report]))
    for (const [id, entry] of pendingReads) {
      const row = byId.get(id)
      if (!row || row.readState === 'read' || (newSession && entry.settled)) {
        pendingReads.delete(id)
      }
    }
  }
  const read = reports.filter((report) => countsAsRead(report) || pendingReads.has(report.id)).map(({ id }) => id)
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
  const openId = !changedHome && inbox.reports.some(({ id }) => id === current.openId) ? current.openId : null
  useReports.setState({
    sample,
    ready,
    inbox,
    openId,
    kept: keeping(current.kept, { ...current, openId, inbox }),
    ...(changedHome ? { ...WHOLE, markingAllRead: false } : {}),
  })
}

syncReports(hostStore.getState())
const unsubscribe = hostStore.subscribe(syncReports)
import.meta.hot?.dispose(() => {
  unsubscribe()
  clearTimeout(settling)
})
