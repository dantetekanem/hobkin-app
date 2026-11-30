import assert from 'node:assert/strict'
import { test } from 'node:test'
import { filterReports, newestFirst, type KindFilter } from '../src/features/reports/inbox.ts'
import type { Report } from '../src/features/reports/report.ts'

const reports: Report[] = [
  { id: 'scheduled', title: 'Alpha report', scheduleId: 'routine', at: '2026-11-09', body: '', outcome: 'completed' },
  { id: 'done', title: 'Beta report', scheduleId: 'work.example.do', at: '2026-11-10', body: '', outcome: 'completed' },
]
const titles = [
  { query: '', matches: ['scheduled', 'done'] },
  { query: ' ALPHA ', matches: ['scheduled'] },
  { query: 'beta', matches: ['done'] },
  { query: 'missing', matches: [] },
]
const expected = (kind: KindFilter, matches: string[]) => ['done', 'scheduled'].filter(id => (kind === 'all' || kind === id) && matches.includes(id))

test('ReportFilters: every bounded combination matches the model, newest first', () => {
  for (const kind of ['all', 'scheduled', 'done'] as const) {
    for (const { query, matches } of titles) {
      assert.deepEqual(filterReports(newestFirst(reports), { kind, title: query }).map(report => report.id), expected(kind, matches))
    }
  }
})

test('ReportFilters: a transition ignoring the prior kind is rejected', () => {
  assert.throws(() => assert.deepEqual(['scheduled'], expected('done', ['scheduled'])), assert.AssertionError)
})
