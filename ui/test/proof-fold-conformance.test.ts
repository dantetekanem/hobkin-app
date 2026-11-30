import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ProofObligation } from '#shared/protocol/proofs.ts'
import { foldRows, proofRows } from '../src/features/proofs/math/proof-tree.ts'

const statuses: ProofObligation['status'][] = ['proved', 'failed', 'omitted', 'missing', 'pending']
const depths = [1, 2, 3, 2, 3]
const rowsFor = (left: ProofObligation['status'], right: ProofObligation['status']) => proofRows({
  strict: true,
  obligations: depths.map((depth, index) => ({
    id: String(index), label: 'step', depth,
    status: index === 2 ? left : index === 4 ? right : 'proved',
  })),
})
const allowed = (left: ProofObligation['status'], right: ProofObligation['status']) => [0, 1, ...(left === 'proved' ? [] : [2]), 3, ...(right === 'proved' ? [] : [4])]

test('folded proof keeps every shallow row and exposes precisely the branches with unfinished children', () => {
  for (const left of statuses) for (const right of statuses) {
    assert.deepEqual(foldRows(rowsFor(left, right)).map(row => row.index), allowed(left, right))
  }
})

test('hiding every deep row violates the model when a child fails', () => {
  const rows = rowsFor('failed', 'proved')
  assert.notDeepEqual(rows.filter(row => row.indent <= 1).map(row => row.index), allowed('failed', 'proved'))
})
