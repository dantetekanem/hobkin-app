import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { countKinds, filterOf, filterReports, newestFirst } from '../src/features/reports/inbox.ts'
import { useReports, watchFirstReport } from '../src/features/reports/store.ts'
import { HostConnection } from '../src/lib/host/connection.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { applyHostMessage, initialHostState } from '../src/lib/host/state.ts'

const row = (id: string, over: Record<string, unknown> = {}) => ({
  id, title: `Report ${id}`, body: `Useful: Finding ${id}.`, outcome: 'completed', scheduleId: 'morning-recap', category: 'calendar', at: `2026-12-24T0${id.length}:00:00Z`, ...over,
})
const a = row('a', { at: '2026-12-24T09:00:00Z' })
const b = row('b', { at: '2026-12-24T08:00:00Z', readState: 'read' })
const c = row('c', { at: '2026-12-24T07:00:00Z', scheduleId: 'work.shop.do', category: 'work' })
const read = <T extends object>(report: T) => ({ ...report, readState: 'read' })

const hello = (home = '/hobkin') => hostStore.setState({ home, link: 'open' })
const snapshot = (...reports: unknown[]) => hostStore.setState((state) => applyHostMessage(state, { type: 'state', rev: 1, set: { reports } }))
const reports = () => useReports.getState()
/** The rows the screen draws, from the store alone. */
const listed = () => filterReports(newestFirst(reports().inbox.reports), filterOf(reports())).map(({ id }) => id)
const settled = () => new Promise<void>((resolve) => setImmediate(resolve))

afterEach(() => {
  hostStore.setState(initialHostState, true)
  const state = reports()
  state.setTitle('')
  state.setKind('all')
  state.setUnreadOnly(false)
  state.close()
})

test('All lists every report, and Unread only the ones not read yet', () => {
  hello()
  snapshot(a, b, c)
  assert.equal(reports().unreadOnly, false, 'Unread is offered, never chosen for the user')
  assert.deepEqual(listed(), ['a', 'b', 'c'])
  reports().setUnreadOnly(true)
  assert.deepEqual(listed(), ['a', 'c'])
  reports().setUnreadOnly(false)
  assert.deepEqual(listed(), ['a', 'b', 'c'])
})

test('a report read under Unread stays in the list while the user is there, and is gone on the next visit', async (t) => {
  t.mock.method(HostConnection.prototype, 'command', async () => ({ ok: true }))
  hello()
  snapshot(a, b, c)
  reports().setUnreadOnly(true)
  for (const report of [a, c]) {
    reports().open(report.id)
    reports().markRead(report.id)
  }
  await settled()
  snapshot(read(a), b, read(c))
  assert.deepEqual(listed(), ['a', 'c'], 'neither the one being read nor the one read before it leaves')

  const stop = watchFirstReport()
  assert.deepEqual(listed(), ['c'], 'a new visit keeps only the report still open')
  stop()
  reports().close()
  watchFirstReport()()
  assert.deepEqual(listed(), [])
})

test('choosing Unread keeps the open report only while it is unread, and choosing it again starts afresh', () => {
  hello()
  snapshot(a, b, c)
  reports().open(b.id)
  reports().setUnreadOnly(true)
  assert.deepEqual(listed(), ['a', 'c'], 'a report already read is not one of the unread')

  reports().setUnreadOnly(false)
  reports().open(a.id)
  reports().setUnreadOnly(true)
  snapshot(read(a), b, c)
  assert.deepEqual(listed(), ['a', 'c'], 'the open report was unread when Unread was chosen')
  reports().setUnreadOnly(true)
  assert.deepEqual(listed(), ['c'])

  reports().open(c.id)
  reports().setUnreadOnly(false)
  assert.equal(reports().kept.size, 0, 'All keeps nothing')
})

test('Mark all read marks only what it is given and empties Unread; what the host refuses comes back unread', async (t) => {
  const asked: unknown[] = []
  let refuse = false
  t.mock.method(HostConnection.prototype, 'command', async (_name: unknown, args: unknown) => {
    asked.push(args)
    if (refuse) throw new Error('refused')
    return { ok: true }
  })
  hello()
  snapshot(a, b, c)
  reports().setUnreadOnly(true)
  reports().setKind('scheduled')
  reports().open(a.id)
  await reports().markAllRead(listed())
  assert.deepEqual(asked, [{ ids: ['a'] }], 'the unread work report was filtered out, so it is left alone')
  assert.deepEqual(listed(), [], 'the user asked for an empty list')
  reports().setKind('all')
  assert.deepEqual(listed(), ['c'])

  refuse = true
  await reports().markAllRead(listed())
  assert.deepEqual(listed(), ['c'])
})

test('the report being read keeps its row whatever the host answered before, and a read one opened by a link gets none', async (t) => {
  t.mock.method(HostConnection.prototype, 'command', async () => { throw new Error('refused') })
  hello()
  snapshot(a, b, c)
  reports().setUnreadOnly(true)
  reports().open(a.id)
  await reports().markAllRead(listed())
  assert.deepEqual(listed(), ['a', 'c'], 'refused, so both are unread again')
  snapshot(read(a), b, c)
  assert.deepEqual(listed(), ['a', 'c'], 'its read arrives while it is still open')

  reports().setUnreadOnly(true)
  reports().open(b.id)
  assert.deepEqual(listed(), ['c'], 'Unread never fills with reports read long ago')

  reports().setKind('done')
  reports().open(c.id)
  reports().setKind('scheduled')
  await reports().markAllRead(listed())
  reports().setKind('all')
  snapshot(read(a), b, read(c))
  assert.deepEqual(listed(), ['c'], 'marking another type read does not take away the one being read')
})

test("another home, a routine's reports and a category's reports all start from All", () => {
  hello()
  snapshot(a, b, c)
  const narrow = () => {
    reports().setUnreadOnly(true)
    reports().open(a.id)
  }
  const whole = () => assert.deepEqual([reports().unreadOnly, reports().kept.size], [false, 0])
  narrow()
  reports().openForRoutine('morning-recap', 'Morning recap')
  whole()
  narrow()
  reports().openForCategory('calendar')
  whole()
  narrow()
  hello('/another-home')
  whole()
})

test('a category narrows routines only: choosing one shows routines, and leaving routines drops it', () => {
  hello()
  snapshot(a, b, c, row('d', { category: 'finances' }))
  reports().setKind('done')
  reports().setCategory('finances')
  assert.equal(reports().kind, 'scheduled')
  assert.deepEqual(listed(), ['d'])
  reports().setKind('scheduled')
  assert.equal(reports().category, 'finances', 'choosing Routines again keeps the category')
  reports().setKind('all')
  assert.equal(reports().category, null)

  reports().setTitle('stale')
  reports().open(a.id)
  reports().openForCategory('finances')
  const { kind, category, title, routineId, openId } = reports()
  assert.deepEqual({ kind, category, title, routineId, openId }, { kind: 'scheduled', category: 'finances', title: '', routineId: null, openId: null })
})

test('each type counts the rows it would list under the same filters', () => {
  const list = [a, b, c, row('d', { category: 'finances' }), row('e', { scheduleId: 'catch-up', category: 'catch-up' })]
  for (const unread of [null, { read: new Set(['b', 'c']), kept: new Set(['c']) }]) {
    for (const category of [null, 'finances']) {
      for (const title of ['', 'finding d']) {
        for (const routineId of [null, 'morning-recap']) {
          const filter = { kind: 'scheduled' as const, category, title, routineId, unread }
          const counts = countKinds(list, filter)
          for (const kind of ['all', 'scheduled', 'done', 'catch-up'] as const) {
            const rows = filterReports(list, { ...filter, kind, category: kind === 'scheduled' ? category : null })
            assert.equal(counts[kind], rows.length, JSON.stringify({ kind, category, title, routineId, unread: Boolean(unread) }))
          }
        }
      }
    }
  }
})

test('the search looks in the title and in what the report found, not in the rest of its text', () => {
  const list = [
    row('leak', { title: 'Morning recap', body: 'Critical: The **webhook secret** leaked.\n\nThe backup is fine.' }),
    row('backup', { title: 'Backup check', body: 'Useful: Every copy is there.' }),
  ]
  const found = (title: string) => filterReports(list, { kind: 'all', title }).map(({ id }) => id)
  assert.deepEqual(found(' WEBHOOK secret'), ['leak'])
  assert.deepEqual(found('backup'), ['backup'])
  assert.deepEqual(found('recap'), ['leak'])
})
