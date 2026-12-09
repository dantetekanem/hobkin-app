import assert from 'node:assert/strict'
import { test } from 'node:test'
import { keptOf } from '../src/features/proofs/kept.ts'
import { selectMathDefinition, selectMathStep } from '../src/features/proofs/math/drive-selection.ts'
import { proofNote } from '../src/features/proofs/math/proof-tree.ts'
import { brokenRun } from './proof-graph-fixture.ts'

const first = { ...brokenRun(), id: 'math-run-first', definitions: [{ name: 'Shared', line: 3, lines: ['Shared ≜ TRUE'] }] }
const second = { ...brokenRun(), id: 'math-run-second', definitions: [{ name: 'Shared', line: 9, lines: ['Shared ≜ FALSE'] }] }

test('exact definition selection remains independent across two runs with the same definition name', () => {
  assert.equal(selectMathDefinition(first, 'Shared'), true)
  assert.equal(keptOf(first.id).math.block, 'Shared')
  assert.equal(keptOf(second.id).math.block, undefined)
  assert.equal(selectMathDefinition(second, 'shared'), false)
  assert.equal(selectMathDefinition(second, 'Sha'), false)
  assert.equal(selectMathDefinition({ ...second, definitions: [] }, 'Shared'), false)
  assert.equal(selectMathDefinition({ ...second, definitions: [...second.definitions, ...second.definitions] }, 'Shared'), false)
  assert.equal(selectMathDefinition(second, 'Shared'), true)
  assert.equal(keptOf(second.id).math.block, 'Shared')
  assert.equal(first.definitions[0]!.lines[0], 'Shared ≜ TRUE')
  assert.equal(second.definitions[0]!.lines[0], 'Shared ≜ FALSE')
})

test('public step numbers select a precise position even where the source step labels repeat', () => {
  const run = { ...second, proof: { strict: true, obligations: [
    { id: '<2>1', label: 'Shared', status: 'proved' as const, depth: 2 },
    { id: '<2>1', label: 'Shared', status: 'failed' as const, depth: 2, goal: 'FALSE', known: ['TRUE'] },
  ] } }
  assert.equal(selectMathStep(run, 2), true)
  const selected = keptOf(run.id).math
  assert.equal(selected.step, 1)
  assert.equal(selected.all, true)
  assert.equal(proofNote(run, run.proof, selected.step).goal, 'FALSE')
  assert.equal(selectMathStep(run, 0), false)
  assert.equal(selectMathStep(run, 3), false)
  assert.equal(selectMathStep(run, 1.5), false)
  assert.equal(selectMathStep({ ...run, proof: undefined }, 2), false)
  assert.equal(keptOf(run.id).math.step, 1)
  assert.equal(selectMathDefinition(run, 'Shared'), true)
  assert.equal(keptOf(run.id).math.step, null)
})
