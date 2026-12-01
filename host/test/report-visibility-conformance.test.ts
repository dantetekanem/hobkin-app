import assert from 'node:assert/strict'
import { test } from 'node:test'
import { withoutNothingNew } from '#shared/reports/nothing-new.ts'
import { toWire } from '../src/state-sync.ts'

const finding = { id: 'finding', title: 'Finding', body: 'Useful: A finding.', outcome: 'completed' }
const nothing = { id: 'nothing', title: 'Nothing', body: 'Nothing new.', outcome: 'completed' }
const project = (ids: string[]) => ids.filter(id => id !== 'nothing')
const idsOf = (rows: { id: string }[]) => rows.map(row => row.id)

test('ReportVisibility: both projections agree with every bounded inventory', () => {
  for (const rows of [[], [finding], [nothing], [finding, nothing]]) {
    const expected = project(idsOf(rows))
    const wire = toWire({ reports: rows }).values.reports as typeof rows
    assert.deepEqual(idsOf(wire), expected)
    assert.deepEqual(idsOf(withoutNothingNew(wire)), expected)
  }
})

test('ReportVisibility: an incompatible publication is rejected', () => {
  assert.throws(() => assert.deepEqual(idsOf([finding, nothing]), project(['finding', 'nothing'])), assert.AssertionError)
})
