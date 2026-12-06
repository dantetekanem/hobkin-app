import assert from 'node:assert/strict'
import { test } from 'node:test'
import { categoriesOf, filterReports } from '../src/features/reports/inbox.ts'
import type { Report } from '../src/features/reports/report.ts'
import { useReports } from '../src/features/reports/store.ts'
import { isNothingNewReport } from '#shared/reports/nothing-new.ts'

const fixtures: Report[] = [
  { id: 'r1', title: 'Email follow-ups', scheduleId: 'email-follow-ups', category: 'communication', at: '2026-12-06T10:00:00Z', body: 'Useful: 2 threads waiting.', outcome: 'completed' },
  { id: 'r2', title: 'Fincol daily', scheduleId: 'morning-fincol-collection', category: 'finances', at: '2026-12-06T09:00:00Z', body: 'Useful: 4 new transactions.', outcome: 'completed' },
  { id: 'r3', title: 'Worktree cleanup', scheduleId: 'worktree-cleanup', category: 'code', at: '2026-12-06T08:00:00Z', body: 'Useful: Pruned 2 stale branches.', outcome: 'completed' },
  { id: 'r4', title: 'Work fix', scheduleId: 'work.hobkin.do', category: 'work', at: '2026-12-06T07:00:00Z', body: 'Useful: Fixed tests.', outcome: 'completed' },
]

test('reports filter cleanly by category, routineId, kind, and title together', () => {
  assert.deepEqual(categoriesOf(fixtures), [
    { value: 'communication', count: 1 },
    { value: 'finances', count: 1 },
    { value: 'code', count: 1 },
    { value: 'work', count: 1 },
  ])

  assert.deepEqual(filterReports(fixtures, { kind: 'all', category: 'finances', title: '' }).map((r) => r.id), ['r2'])
  assert.deepEqual(filterReports(fixtures, { kind: 'scheduled', category: 'code', title: '' }).map((r) => r.id), ['r3'])
  assert.deepEqual(filterReports(fixtures, { kind: 'all', routineId: 'email-follow-ups', title: '' }).map((r) => r.id), ['r1'])
  assert.deepEqual(filterReports(fixtures, { kind: 'done', category: 'finances', title: '' }), [])
})

test('openForRoutine sets routine filter, clears conflicting filters, and selects newest report from that routine', () => {
  useReports.setState({
    sample: false,
    inbox: { reports: fixtures, read: new Set(), removed: null },
    kind: 'done',
    category: 'work',
    title: 'stale',
    routineId: null,
    routineTitle: null,
    openId: null,
  })
  useReports.getState().openForRoutine('morning-fincol-collection', 'Fincol daily')
  const state = useReports.getState()
  assert.equal(state.kind, 'all')
  assert.equal(state.category, null)
  assert.equal(state.title, '')
  assert.equal(state.routineId, 'morning-fincol-collection')
  assert.equal(state.routineTitle, 'Fincol daily')
  assert.equal(state.openId, 'r2')
})

test('shared isNothingNewReport drops empty and paraphrased no-news reports while keeping errors and gaps', () => {
  assert.equal(isNothingNewReport({ outcome: 'completed', body: '' }), true)
  assert.equal(isNothingNewReport({ outcome: 'no_change', body: 'Checked cleanly.' }), true)
  assert.equal(isNothingNewReport({ outcome: 'completed', body: 'All clear, nothing to report.' }), true)
  assert.equal(isNothingNewReport({ outcome: 'failed', body: '' }), false)
  assert.equal(isNothingNewReport({ outcome: 'completed', body: 'Useful: No new mail, but Gmail auth failed.' }), false)
})
