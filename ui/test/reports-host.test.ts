import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { unreadReportCount, useReports, watchFirstReport, watchReportRead } from '../src/features/reports/store.ts'
import { useView } from '../src/app/view-store.ts'
import { HostConnection } from '../src/lib/host/connection.ts'
import { UNDO_MS } from '../src/features/reports/inbox.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { applyHostMessage, applyLink, initialHostState } from '../src/lib/host/state.ts'

const report = {
  id: 'local:recap:1',
  title: 'Morning recap',
  body: 'Useful: A real finding.\n\nFull details.',
  outcome: 'completed',
  scheduleId: 'morning-recap',
  at: '2026-11-10T08:00:00Z',
}
const hello = (home = '/hobkin') => hostStore.setState({ home, link: 'open' })
const snapshot = (reports: unknown, reset = true) => {
  hostStore.setState((state) => applyHostMessage(state, { type: 'state', rev: 1, ...(reset ? { reset: true } : {}), set: { reports } }))
}
const ids = () => useReports.getState().inbox.reports.map(({ id }) => id)

afterEach(() => {
  useReports.getState().undo()
  hostStore.setState(initialHostState, true)
  useReports.getState().setTitle('')
  useReports.getState().setKind('all')
  useReports.getState().close()
})

test('reports that found nothing new are neither listed nor unread, so only real ones count', () => {
  hello()
  snapshot([report, { ...report, id: 'local:recap:2', body: 'Nothing new.' }, { ...report, id: 'local:recap:3', body: '**nothing new**' }, { ...report, id: 'local:recap:4', body: 'Nothing new.\n\nChecked 14 feeds.' }])
  assert.deepEqual(ids(), [report.id])
  assert.equal(useReports.getState().inbox.reports.filter(({ id }) => !useReports.getState().inbox.read.has(id)).length, 1)
})

test('the menu counts the whole admitted inbox, not the filtered page, hidden rows or another home', () => {
  const count = () => unreadReportCount(useReports.getState())
  assert.equal(count(), 0, 'no sample badge while connecting')
  hello()
  const backlog = Array.from({ length: 120 }, (_, i) => ({ ...report, id: String(i) }))
  const covered = { ...report, id: 'covered', readState: 'caught-up' }
  const digest = { ...report, scheduleId: 'catch-up', id: 'digest', body: 'Blocked: A card needs review.' }
  snapshot([...backlog, covered, digest, { ...report, readState: 'read' }, { ...report, id: 'quiet', body: 'Nothing new.' }, null])
  useReports.getState().setTitle('no matches')
  useReports.getState().setKind('done')
  assert.equal(count(), 121)
  useReports.getState().remove(report.id)
  assert.equal(count(), 121, 'a hidden read row must not cancel out another unread row')
  useReports.getState().undo()
  useReports.getState().remove(digest.id)
  assert.equal(count(), 120)
  useReports.getState().undo()
  assert.equal(count(), 121)
  hostStore.setState(state => applyLink(state, 'lost'))
  assert.equal(count(), 121)
  hello('/other')
  assert.equal(count(), 0)
  snapshot([report])
  assert.equal(count(), 1)
  snapshot([{ ...report, readState: 'read' }])
  assert.equal(count(), 0)
})

test('the publication, not the exact completion copy in the reader, supplies the saved read', () => {
  hello()
  snapshot([report])
  useReports.getState().open(report.id, { ...report, body: 'Exact copy' })
  assert.equal(unreadReportCount(useReports.getState()), 1)
  snapshot([{ ...report, readState: 'read' }])
  assert.equal(useReports.getState().inbox.reports[0]?.body, 'Exact copy')
  assert.equal(unreadReportCount(useReports.getState()), 0)
})

test('three seconds in a real report records its read; closing or changing homes cancels pending reads', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls: unknown[] = []
  t.mock.method(HostConnection.prototype, 'command', async (name: Parameters<HostConnection['command']>[0], args: Parameters<HostConnection['command']>[1]) => { calls.push([name, args]); return { ok: true } })
  hello()
  snapshot([report])
  useReports.getState().open(report.id)
  const stopReading = watchReportRead(report.id)
  t.after(stopReading)
  t.mock.timers.tick(2999)
  assert.deepEqual(calls, [])
  t.mock.timers.tick(1)
  await Promise.resolve()
  assert.deepEqual(calls, [['report.read', { id: report.id, dwellMs: 3000 }]])
  stopReading()
  const leaveReader = watchReportRead(report.id)
  t.mock.timers.tick(1000)
  leaveReader()
  t.mock.timers.tick(3000)
  assert.equal(calls.length, 1, 'unmounting the reader cancels its read even though selection is retained')
  const stopOldHome = watchReportRead(report.id)
  t.after(stopOldHome)
  hello('/different')
  t.mock.timers.tick(3000)
  assert.equal(calls.length, 1, 'never send an old-home read to the next host')
})

test('neither a glance nor a rejected read hides an unread report', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let reads = 0
  t.mock.method(HostConnection.prototype, 'command', async () => { reads++; throw new Error('refused') })
  hello()
  snapshot([report])
  useReports.getState().open(report.id)
  const glance = watchReportRead(report.id)
  t.mock.timers.tick(2999)
  glance()
  assert.equal(reads, 0)
  assert.equal(useReports.getState().inbox.read.has(report.id), false)
  const retry = watchReportRead(report.id)
  t.after(retry)
  t.mock.timers.tick(3000)
  await new Promise<void>(resolve => setImmediate(resolve))
  assert.equal(reads, 1)
  assert.equal(useReports.getState().inbox.read.has(report.id), false)
})

test('a disconnected reader waits for a fresh three seconds after reconnect', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls: unknown[] = []
  t.mock.method(HostConnection.prototype, 'command', async (name: Parameters<HostConnection['command']>[0], args: Parameters<HostConnection['command']>[1]) => { calls.push([name, args]); return { ok: true } })
  hello()
  snapshot([report])
  useReports.getState().open(report.id)
  const stop = watchReportRead(report.id)
  t.after(stop)
  t.mock.timers.tick(1000)
  hostStore.setState(state => applyLink(state, 'lost'))
  t.mock.timers.tick(3000)
  assert.deepEqual(calls, [])
  hello()
  t.mock.timers.tick(2999)
  assert.deepEqual(calls, [])
  t.mock.timers.tick(1)
  await Promise.resolve()
  assert.equal(calls.length, 1)
})

test('ReportDwell: elapsed events only emit for an active selected reader', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let emitted = 0
  t.mock.method(HostConnection.prototype, 'command', async () => { emitted++; return { ok: true } })
  hello()
  snapshot([report])
  useReports.getState().open(report.id)
  const stop = watchReportRead(report.id)
  t.after(stop)
  const check = (expected: number, observed = emitted) => assert.equal(observed, expected)
  t.mock.timers.tick(2999)
  check(0)
  assert.throws(() => check(0, 1), assert.AssertionError, 'premature emission is incompatible')
  hostStore.setState(state => applyLink(state, 'lost'))
  t.mock.timers.tick(3000)
  check(0)
  hello()
  t.mock.timers.tick(2999)
  check(0)
  useReports.getState().close()
  t.mock.timers.tick(1)
  check(0)
  stop()
  useReports.getState().open(report.id)
  const remount = watchReportRead(report.id)
  t.after(remount)
  t.mock.timers.tick(3000)
  await Promise.resolve()
  check(1)
})

test('a new Reports visit defaults only after a fresh filtered list and never persists an immediate read', async t => {
  const calls: unknown[] = []
  t.mock.method(HostConnection.prototype, 'command', async () => { calls.push('command'); return { ok: true } })
  const stop = watchFirstReport()
  t.after(stop)
  await Promise.resolve()
  assert.equal(useReports.getState().openId, null, 'connecting samples are not authoritative')
  hello()
  await Promise.resolve()
  assert.equal(useReports.getState().openId, null)
  snapshot([])
  await Promise.resolve()
  assert.equal(useReports.getState().openId, null)
  useReports.getState().setTitle('morning')
  snapshot([{ ...report, id: 'other', title: 'Other', at: '2026-11-11' }, report])
  await Promise.resolve()
  assert.equal(useReports.getState().openId, report.id)
  assert.equal(useReports.getState().inbox.read.has(report.id), false, 'selection is not a read receipt')
  assert.deepEqual(calls, [])
  useReports.getState().close()
  snapshot([report])
  await Promise.resolve()
  assert.equal(useReports.getState().openId, null)
  stop()
  const nextVisit = watchFirstReport()
  t.after(nextVisit)
  await Promise.resolve()
  assert.equal(useReports.getState().openId, report.id)
  snapshot([])
  snapshot([{ ...report, id: 'replacement' }])
  await Promise.resolve()
  assert.equal(useReports.getState().openId, null, 'removal does not reopen another report during this visit')
})

test('leaving Reports rejects a late inventory and returning starts a new visit', async t => {
  const originalScreen = useView.getState().screen
  useView.getState().openScreen('home')
  const stopWatching = watchFirstReport({
    read: () => useView.getState().screen,
    subscribe: (changed) => useView.subscribe(changed),
  })
  t.after(() => {
    stopWatching()
    if (useView.getState().screen !== originalScreen) useView.getState().openScreen(originalScreen)
  })

  hello()
  snapshot([])
  useView.getState().openScreen('reports')
  await Promise.resolve()
  assert.equal(useReports.getState().openId, null)

  useView.getState().openScreen('home')
  snapshot([report])
  await Promise.resolve()
  assert.equal(useReports.getState().openId, null, 'a report arriving after departure is not opened')
  assert.equal(useReports.getState().inbox.read.has(report.id), false, 'the late report is not marked read')

  useView.getState().openScreen('reports')
  await Promise.resolve()
  assert.equal(useReports.getState().openId, report.id, 'returning starts a fresh visit against the current inventory')
})

test('restoration and an exact completed report outrank a queued visit default', async t => {
  hello()
  const stop = watchFirstReport()
  t.after(stop)
  snapshot([report, { ...report, id: 'newest', at: '2026-11-12' }])
  useReports.getState().open(report.id)
  await Promise.resolve()
  assert.equal(useReports.getState().openId, report.id)
  const completed = { ...report, id: 'completed', body: 'Exact completed body' }
  useReports.getState().open(completed.id, completed)
  useReports.getState().setTitle('excluded')
  snapshot([])
  await Promise.resolve()
  assert.equal(useReports.getState().openId, completed.id)
  assert.equal(useReports.getState().inbox.reports[0]?.body, completed.body)
})

test('a new-home visit rejects stale hello and link snapshots until publication; reconnect retains selection', async t => {
  hello()
  snapshot([report])
  useReports.getState().close()
  hello('/new-home')
  const stop = watchFirstReport()
  t.after(stop)
  hostStore.setState(state => applyLink(state, 'lost'))
  hello('/new-home')
  await Promise.resolve()
  assert.equal(useReports.getState().openId, null)
  assert.deepEqual(ids(), [])
  snapshot([{ ...report, id: 'new-home' }])
  await Promise.resolve()
  assert.equal(useReports.getState().openId, 'new-home')
  hostStore.setState(state => applyLink(state, 'lost'))
  hello('/new-home')
  snapshot([{ ...report, id: 'new-home' }, report])
  await Promise.resolve()
  assert.equal(useReports.getState().openId, 'new-home')
})

test('a host replaces samples with its exact report bodies and an empty snapshot stays empty', () => {
  assert.ok(ids().length > 0)
  hello()
  assert.deepEqual(ids(), [], 'samples disappear before the first snapshot')
  snapshot([report])
  assert.deepEqual(useReports.getState().inbox.reports, [report])
  snapshot([])
  assert.deepEqual(ids(), [])
})

test('updates keep filters and selection without inventing a read; removal closes the reader', () => {
  hello()
  snapshot([report])
  useReports.getState().setKind('scheduled')
  useReports.getState().setTitle('morning')
  useReports.getState().open(report.id)
  snapshot([{ ...report, body: 'Useful: Updated details.' }, { ...report, id: 'next' }], false)
  const state = useReports.getState()
  assert.equal(state.openId, report.id)
  assert.equal(state.inbox.reports[0]?.body, 'Useful: Updated details.')
  assert.equal(state.inbox.read.has(report.id), false)
  assert.equal(state.kind, 'scheduled')
  assert.equal(state.title, 'morning')
  snapshot([{ ...report, id: 'next' }])
  assert.equal(useReports.getState().openId, null)
  assert.deepEqual(ids(), ['next'])
})

test('a lost connection keeps the last real reports, and a reconnect replaces them', () => {
  hello()
  snapshot([report])
  hostStore.setState((state) => applyLink(state, 'lost'))
  assert.deepEqual(ids(), [report.id])
  hello()
  snapshot([{ ...report, id: 'reconnected' }])
  assert.deepEqual(ids(), ['reconnected'])
})

test('a different home clears the old reports and selections until its snapshot arrives', () => {
  hello()
  snapshot([report])
  useReports.getState().open(report.id)
  useReports.getState().setTitle('morning')
  hello('/another-home')
  assert.deepEqual(ids(), [])
  assert.equal(useReports.getState().openId, null)
  assert.equal(useReports.getState().title, '')
  snapshot([{ ...report, title: 'Another home' }])
  assert.equal(useReports.getState().inbox.read.has(report.id), false)
})

test('sample deletion cannot carry over to the host', () => {
  const sampleId = ids()[0]!
  useReports.getState().remove(sampleId)
  assert.ok(useReports.getState().inbox.removed)
  hello()
  snapshot([report])
  assert.equal(useReports.getState().inbox.removed, null)
})

test('a real report is deleted in hobkin once its undo time passes, and stays gone through snapshots that still list it', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const calls: unknown[] = []
  t.mock.method(HostConnection.prototype, 'command', async (name: Parameters<HostConnection['command']>[0], args: Parameters<HostConnection['command']>[1]) => { calls.push([name, args]); return { ok: true } })
  const other = { ...report, id: 'local:recap:2' }
  hello()
  snapshot([report, other])
  useReports.getState().remove(report.id)
  assert.deepEqual(ids(), [other.id])
  assert.deepEqual(calls, [], 'hobkin cannot undo a delete, so it is not told while the undo line shows')
  snapshot([report, other], false)
  assert.deepEqual(ids(), [other.id], 'a snapshot during the undo time does not bring it back')
  assert.ok(useReports.getState().inbox.removed)
  t.mock.timers.tick(UNDO_MS)
  await Promise.resolve()
  assert.deepEqual(calls, [['report.delete', { id: report.id }]])
  assert.equal(useReports.getState().inbox.removed, null)
  snapshot([report, other], false)
  assert.deepEqual(ids(), [other.id], 'hobkin has not refreshed yet, the report still stays gone')
  snapshot([other], false)
  snapshot([report, other], false)
  assert.deepEqual(ids(), [report.id, other.id], 'once hobkin dropped it, a report with that id is a new one')
})

test('undoing a real delete tells hobkin nothing, and a second delete settles the first', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const calls: unknown[] = []
  t.mock.method(HostConnection.prototype, 'command', async (name: Parameters<HostConnection['command']>[0], args: Parameters<HostConnection['command']>[1]) => { calls.push([name, args]); return { ok: true } })
  const other = { ...report, id: 'local:recap:2' }
  hello()
  snapshot([report, other])
  useReports.getState().remove(report.id)
  useReports.getState().undo()
  t.mock.timers.tick(UNDO_MS)
  await Promise.resolve()
  assert.deepEqual(calls, [])
  assert.deepEqual(ids(), [report.id, other.id])
  useReports.getState().remove(report.id)
  useReports.getState().remove(other.id)
  await Promise.resolve()
  assert.deepEqual(calls, [['report.delete', { id: report.id }]])
  t.mock.timers.tick(UNDO_MS)
  await Promise.resolve()
  assert.deepEqual(calls.at(-1), ['report.delete', { id: other.id }])
})

test('a delete hobkin refuses brings the report back', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  t.mock.method(HostConnection.prototype, 'command', async () => { throw new Error('refused') })
  hello()
  snapshot([report])
  useReports.getState().remove(report.id)
  t.mock.timers.tick(UNDO_MS)
  await new Promise<void>((resolve) => setImmediate(resolve))
  snapshot([report], false)
  assert.deepEqual(ids(), [report.id])
})

test('only valid report rows reach the reader and imported read state is preserved', () => {
  hello()
  snapshot([null, {}, { ...report, id: 3 }, { ...report, body: null }, { ...report, at: 12 }, { ...report, readState: 'read' }])
  assert.deepEqual(ids(), [report.id])
  assert.equal(useReports.getState().inbox.read.has(report.id), true)
  snapshot(undefined)
  assert.deepEqual(ids(), [])
})

test('a report a catch-up covered arrives read, and one hobkin sends with no read state arrives unread', () => {
  hello()
  snapshot([{ ...report, readState: 'caught-up' }, { ...report, id: 'local:recap:2' }])
  assert.equal(useReports.getState().inbox.read.has(report.id), true)
  assert.equal(useReports.getState().inbox.read.has('local:recap:2'), false)
})

test('explicit click marks read immediately, avoids duplicate dwell/revisit reads, and upgrades caught-up reports', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls: unknown[] = []
  t.mock.method(HostConnection.prototype, 'command', async (name: Parameters<HostConnection['command']>[0], args: Parameters<HostConnection['command']>[1]) => {
    calls.push([name, args])
    return { ok: true }
  })
  hello()
  const other = { ...report, id: 'local:recap:2' }
  const covered = { ...report, id: 'local:recap:3', readState: 'caught-up' as const }
  const already = { ...report, id: 'local:recap:4', readState: 'read' as const }
  snapshot([report, other, covered, already])
  assert.equal(unreadReportCount(useReports.getState()), 2)

  // Clicking an unread report updates the unread state immediately and persists once.
  useReports.getState().open(report.id)
  useReports.getState().markRead(report.id)
  assert.equal(useReports.getState().inbox.read.has(report.id), true)
  assert.equal(unreadReportCount(useReports.getState()), 1)
  await Promise.resolve()
  assert.deepEqual(calls, [['report.read', { id: report.id, dwellMs: 3000 }]])

  // Intermediate snapshot before the host refresh finishes does not flicker back to unread.
  snapshot([report, other, covered, already], false)
  assert.equal(useReports.getState().inbox.read.has(report.id), true)
  assert.equal(unreadReportCount(useReports.getState()), 1)

  // Mounting the dwell watcher after clicking does not emit a duplicate read after 3s.
  const stop = watchReportRead(report.id)
  t.after(stop)
  t.mock.timers.tick(3000)
  await Promise.resolve()
  assert.equal(calls.length, 1)

  // Clicking an already confirmed read report sends nothing.
  useReports.getState().markRead(already.id)
  assert.equal(calls.length, 1)

  // Clicking a caught-up report upgrades it to a durable read.
  useReports.getState().markRead(covered.id)
  await Promise.resolve()
  assert.deepEqual(calls.at(-1), ['report.read', { id: covered.id, dwellMs: 3000 }])
})

test('ReportClickRead: rejected click rolls back unread state and stale home responses never leak', async t => {
  let rejectFirst!: (error: Error) => void
  let reportReadCalls = 0
  t.mock.method(HostConnection.prototype, 'command', (name: Parameters<HostConnection['command']>[0]) => {
    if (name !== 'report.read') return Promise.resolve({ ok: true })
    reportReadCalls += 1
    if (reportReadCalls === 1) return Promise.reject(new Error('refused'))
    return new Promise((_resolve, reject) => {
      rejectFirst = reject
    })
  })
  hello('/home-a')
  snapshot([report])
  assert.equal(unreadReportCount(useReports.getState()), 1)

  useReports.getState().markRead(report.id)
  assert.equal(unreadReportCount(useReports.getState()), 0, 'optimistic clear on click')
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(unreadReportCount(useReports.getState()), 1, 'refusal rolls back to unread')

  // Switching homes while a read is in flight clears optimistic marks and ignores late rejections from the old home.
  useReports.getState().markRead(report.id)
  assert.equal(unreadReportCount(useReports.getState()), 0)
  hello('/home-b')
  snapshot([report])
  assert.equal(unreadReportCount(useReports.getState()), 1)
  rejectFirst(new Error('late failure from home-a'))
  await new Promise<void>((resolve) => setImmediate(resolve))
  assert.equal(unreadReportCount(useReports.getState()), 1)
})

test('markAllRead clears all unread reports in sample and live modes, rolls back on refusal, and falls back on an older host', async t => {
  // Sample mode marks every sample report read locally without calling the host.
  hostStore.setState((state) => applyLink(state, 'none'))
  const sampleBefore = unreadReportCount(useReports.getState())
  assert.ok(sampleBefore > 0)
  await useReports.getState().markAllRead()
  assert.equal(unreadReportCount(useReports.getState()), 0)

  const calls: unknown[] = []
  let mode: 'batch' | 'refuse' | 'old-host' = 'batch'
  t.mock.method(HostConnection.prototype, 'command', async (name: Parameters<HostConnection['command']>[0], args: Parameters<HostConnection['command']>[1]) => {
    if (name !== 'report.read' && name !== 'reports.readAll') return { ok: true }
    calls.push([name, args])
    if (mode === 'refuse') throw new Error('host refused')
    if (mode === 'old-host' && name === 'reports.readAll') {
      throw new Error('There is no command named "reports.readAll".')
    }
    return name === 'reports.readAll' ? { marked: 2 } : { ok: true }
  })

  const second = { ...report, id: 'local:recap:2' }
  const already = { ...report, id: 'local:recap:3', readState: 'read' as const }
  hello('/home-1')
  snapshot([report, second, already])
  assert.equal(unreadReportCount(useReports.getState()), 2)

  // Refusal rolls back both unread marks cleanly.
  mode = 'refuse'
  await useReports.getState().markAllRead()
  assert.equal(unreadReportCount(useReports.getState()), 2)
  assert.equal(useReports.getState().markingAllRead, false)

  // Batch command marks all listed unread reports in one RPC.
  mode = 'batch'
  calls.length = 0
  await useReports.getState().markAllRead()
  assert.deepEqual(calls, [['reports.readAll', { ids: [report.id, second.id] }]])
  assert.equal(unreadReportCount(useReports.getState()), 0)

  // Older running host without reports.readAll falls back cleanly to per-report report.read calls.
  hello('/home-2')
  snapshot([report, second, already])
  mode = 'old-host'
  calls.length = 0
  await useReports.getState().markAllRead()
  assert.deepEqual(calls, [
    ['reports.readAll', { ids: [report.id, second.id] }],
    ['report.read', { id: report.id, dwellMs: 3000 }],
    ['report.read', { id: second.id, dwellMs: 3000 }],
  ])
  assert.equal(unreadReportCount(useReports.getState()), 0)
})
