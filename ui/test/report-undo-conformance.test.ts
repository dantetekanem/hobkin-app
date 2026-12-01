import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createInbox, removeReport, settle, undoRemove, UNDO_MS } from '../src/features/reports/inbox.ts'
import type { Report } from '../src/features/reports/report.ts'

const reports: Report[] = ['a', 'b'].map(id => ({ id, title: id, body: '', outcome: 'completed' }))
const actions = ['a', 'b', 'undo', 'expire'] as const
type Action = typeof actions[number]
type State = { listed: string[]; pending: string[]; settled: string[] }
const initial: State = { listed: ['a', 'b'], pending: [], settled: [] }
const step = (s: State, action: Action): State => {
  if (action === 'undo') return { ...s, listed: [...s.listed, ...s.pending].sort(), pending: [] }
  if (action === 'expire') return { ...s, settled: [...s.settled, ...s.pending].sort(), pending: [] }
  if (!s.listed.includes(action)) return s
  return { listed: s.listed.filter(id => id !== action), pending: [action], settled: [...s.settled, ...s.pending].sort() }
}
const observe = (inbox: ReturnType<typeof createInbox>): State => {
  const listed = inbox.reports.map(report => report.id).sort()
  const pending = inbox.removed ? [inbox.removed.report.id] : []
  return { listed, pending, settled: ['a', 'b'].filter(id => !listed.includes(id) && !pending.includes(id)) }
}

test('ReportUndo: bounded traces preserve the local removal partition', () => {
  const walk = (state: State, inbox: ReturnType<typeof createInbox>, depth: number) => {
    assert.deepEqual(observe(inbox), state)
    if (depth === 0) return
    for (const action of actions) {
      const next = action === 'undo' ? undoRemove(inbox) : action === 'expire' ? settle(inbox, UNDO_MS) : removeReport(inbox, action, 0)
      walk(step(state, action), next, depth - 1)
    }
  }
  walk(initial, createInbox(reports), 4)
})

test('ReportUndo: restoring an already settled report is incompatible', () => {
  const expected = step(step(step(initial, 'a'), 'expire'), 'undo')
  assert.throws(() => assert.deepEqual(initial, expected), assert.AssertionError)
})
