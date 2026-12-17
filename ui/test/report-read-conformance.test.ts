import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createInbox, openReport, readAllReports } from '../src/features/reports/inbox.ts'
import type { Report } from '../src/features/reports/report.ts'

const reports: Report[] = ['a', 'b'].map(id => ({ id, title: id, body: '', outcome: 'completed' }))
const allowedRead = (before: ReadonlySet<string>, id: string) =>
  new Set(reports.some(report => report.id === id) ? [...before, id] : before)

test('ReportRead: every bounded read transition agrees with the inbox', () => {
  for (const initial of [[], ['a'], ['b'], ['a', 'b']]) {
    for (const id of ['a', 'b', 'absent']) {
      const inbox = createInbox(reports, initial)
      const expected = allowedRead(inbox.read, id)
      assert.deepEqual(openReport(inbox, id).read, expected)
      assert.deepEqual(inbox.read, new Set(initial))
    }
    const inbox = createInbox(reports, initial)
    assert.deepEqual(readAllReports(inbox).read, new Set(['a', 'b']))
    assert.deepEqual(inbox.read, new Set(initial))
  }
})

test('ReportRead: the comparator rejects a transition clearing the previous read', () => {
  assert.throws(() => assert.deepEqual(new Set(['b']), allowedRead(new Set(['a']), 'b')), assert.AssertionError)
})
