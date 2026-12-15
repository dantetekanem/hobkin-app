import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PROTOCOL_VERSION } from '#shared/protocol/messages.ts'
import { routineReportStats } from '../src/features/routines/report-stats.ts'
import { applyHostMessage, applyLink, initialHostState } from '../src/lib/host/state.ts'

const home = '/fixture'
const row = { scheduleId: 'check', reports: 6, read: 2, nothingNew: 4, ignored: true }
const live = { ...initialHostState, home, link: 'open' as const, snapshotReady: true }

function stats(attention: unknown) {
  return routineReportStats({ ...live, snapshot: { reportAttention: attention } }, home, row.scheduleId)
}

test('uses only the open routine’s tracked counts, including real zeros', () => {
  assert.deepEqual(stats([null, { ...row, scheduleId: 'another-routine', read: 5 }, row]), { reports: 6, read: 2, nothingNew: 4 })
  assert.deepEqual(stats([{ ...row, reports: 1, read: 0, nothingNew: 0 }]), { reports: 1, read: 0, nothingNew: 0 })
  assert.equal(stats([{ ...row, scheduleId: 'another-routine' }]), null)
})

test('omits unavailable and malformed counts instead of implying no reports were read', () => {
  for (const attention of [undefined, null, {}, [], [null, 'check', 6], [row.scheduleId],
    [{ scheduleId: row.scheduleId, reports: 6 }], [{ ...row, reports: '6' }],
    [{ ...row, reports: 0, read: 0, nothingNew: 0 }], [{ ...row, read: 7 }],
    [{ ...row, read: 0.5 }], [{ ...row, nothingNew: -1 }], [{ ...row, nothingNew: NaN }]]) {
    assert.equal(stats(attention), null)
  }
})

test('never uses retained pre-hello counts or shows another home’s counts on an exiting detail', () => {
  const state = { ...live, snapshot: { reportAttention: [row] } }
  assert.equal(routineReportStats(state, null, row.scheduleId), null)
  assert.equal(routineReportStats(applyLink(state, 'lost'), home, row.scheduleId), null)

  const otherHome = '/other-fixture'
  const awaiting = applyHostMessage(state, {
    type: 'hello', protocol: PROTOCOL_VERSION, home: otherHome, model: 'scripted', owner: { state: 'opening' },
    signIn: { status: 'unknown' }, models: null, viewState: null,
  })
  assert.deepEqual(awaiting.snapshot, state.snapshot)
  assert.equal(routineReportStats(awaiting, otherHome, row.scheduleId), null)

  const ready = applyHostMessage(awaiting, {
    type: 'state', rev: 1, reset: true, set: { reportAttention: [{ ...row, read: 5 }] },
  })
  assert.equal(routineReportStats(ready, home, row.scheduleId), null)
  assert.deepEqual(routineReportStats(ready, otherHome, row.scheduleId), { reports: 6, read: 5, nothingNew: 4 })
})
