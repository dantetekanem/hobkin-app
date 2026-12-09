import assert from 'node:assert/strict'
import { test } from 'node:test'
import { brokenRun } from './proof-graph-fixture.ts'
import { keptOf } from '../src/features/proofs/kept.ts'
import { graphStepShown, pickQualifiedState, selectGraphStep } from '../src/features/proofs/graph/drive-selection.ts'
import { stateGraph } from '../src/features/proofs/graph/model.ts'

test('one-based trace selection rejects missing steps and preserves its current step', () => {
  const run = brokenRun()
  assert.equal(selectGraphStep(run, 3), true)
  assert.deepEqual(keptOf(run.id).graph.picked, { id: 's3', step: 2 })
  for (const step of [0, 7, 1.5, NaN]) assert.equal(selectGraphStep(run, step), false)
  assert.deepEqual(keptOf(run.id).graph.picked, { id: 's3', step: 2 })
  assert.equal(selectGraphStep({ ...run, id: 'run-2', trace: undefined }, 3), false)
})

test('qualified state selection rejects a foreign run even if its node has the same local id', () => {
  const run = brokenRun()
  const nodes = stateGraph(run).nodes
  assert.equal(pickQualifiedState(run.id, nodes, 'run-1/s1'), 's1')
  assert.equal(pickQualifiedState(run.id, nodes, 'run-2/s1'), null)
  assert.equal(pickQualifiedState(run.id, nodes, 'run-1/missing'), null)
})

test('step receipt uses the mounted inspector identity and exact public step', () => {
  const root = { querySelector: () => ({ dataset: { proofGraphInspector: 'run-1', proofGraphStep: '3' } }) } as unknown as HTMLElement
  assert.equal(graphStepShown(root, 3, 'run-1'), true)
  assert.equal(graphStepShown(root, 2, 'run-1'), false)
  assert.equal(graphStepShown(root, 3, 'run-2'), false)
})

test('mounted graph exposes exact inspector, jump, previous/next and saved scope', async () => {
  const { mock } = await import('bun:test')
  const { createElement } = await import('react')
  const { mountView, stillMotion } = await import('./view-draws.ts')
  mock.module('motion/react', () => ({ motion: stillMotion }))
  mock.module('@/features/proofs/graph/canvas.tsx', () => ({ GraphCanvas: () => null }))
  const { GraphView } = await import('../src/features/proofs/graph/GraphView.tsx')
  const run = { ...brokenRun(), id: 'run-mounted' }
  assert.equal(selectGraphStep(run, 3), true)
  const mounted = await mountView(() => createElement(GraphView, { run }))
  const root = mounted.container as unknown as HTMLElement
  try {
    assert.equal(graphStepShown(root, 3, run.id), true)
    assert.match(mounted.container.textContent, /11 saved states of 4,906/)
    assert.match(mounted.container.textContent, /Saved graph is partial/)
    const elements = (node: typeof mounted.container): (typeof mounted.container)[] => [node, ...node.childNodes.flatMap(elements)]
    const button = (name: string) => elements(mounted.container).find(node => node.attributes['aria-label'] === name)!
    await mounted.change(() => button('Next step').click())
    assert.equal(graphStepShown(root, 4, run.id), true)
    await mounted.change(() => button('Previous step').click())
    assert.equal(graphStepShown(root, 3, run.id), true)
    const input = elements(mounted.container).find(node => node.tagName === 'SELECT' && node.parentElement?.textContent.startsWith('Jump to step'))!
    await mounted.change(() => input.choose('6'))
    assert.equal(graphStepShown(root, 6, run.id), true)
    assert.match(mounted.container.textContent, /This is where it breaks/)
    assert.match(mounted.container.textContent, /1 = 2[^\n]*FALSE/)
    assert.match(mounted.container.textContent, /src\/cli\/work\/yolo-pass.mjs:165/)
    assert.equal(selectGraphStep(run, 7), false)
    assert.equal(graphStepShown(root, 6, run.id), true)
  } finally { await mounted.unmount() }
})
