import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changedMeanwhile, draftOf } from '../src/features/memory/store.ts'

function compareWarning(display: typeof changedMeanwhile) {
  const versions = [undefined, 'v1', 'v2']
  for (const hasDraft of [false, true]) {
    for (const opened of versions) {
      for (const current of versions) {
        const memory = { name: 'tea', version: current }
        const state: Parameters<typeof changedMeanwhile>[0] = {
          drafts: hasDraft ? { tea: draftOf(memory) } : {},
          draftFrom: opened === undefined ? {} : { tea: opened },
        }
        const allowed = hasDraft && opened !== undefined && current !== undefined && opened !== current
        assert.equal(display(state, memory), allowed, 'warning mismatch')
      }
    }
  }
}

test('draft warning conforms to all 18 modeled inputs', () => {
  compareWarning(changedMeanwhile)
})

test('the comparator rejects a missing warning for a changed draft', () => {
  assert.throws(() => compareWarning(() => false), /warning mismatch/)
})
