import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mock } from 'bun:test'
import { createElement } from 'react'
import { brokenRun } from './proof-graph-fixture.ts'
import { mountView, stillMotion } from './view-draws.ts'
import { keptOf } from '../src/features/proofs/kept.ts'
import { applyGraphDisplay, graphDisplayShown, type GraphDisplayRequest } from '../src/features/proofs/graph/drive-display.ts'

mock.module('motion/react', () => ({ motion: stillMotion }))
mock.module('@/features/proofs/graph/canvas.tsx', () => ({ GraphCanvas: () => null }))

const { GraphView } = await import('../src/features/proofs/graph/GraphView.tsx')

test('graph public choices configure and attest the mounted native views, lens, search and exact state', async () => {
  const run = { ...brokenRun(), id: 'graph-display' }
  const mounted = await mountView(() => createElement(GraphView, { run }))
  const root = mounted.container as unknown as HTMLElement
  const select = async (request: GraphDisplayRequest) => {
    await mounted.change(() => assert.equal(applyGraphDisplay(run, request), true))
    assert.ok(graphDisplayShown(root, run, request))
  }
  try {
    assert.ok(graphDisplayShown(root, run, { view: 'path' }))
    const grouped = { view: 'grouped', lens: 'head[i1]', search: 'head[i1] = 2', state: `${run.id}/s6` } as const
    assert.equal(graphDisplayShown(root, run, grouped), null)
    await select(grouped)
    assert.match(mounted.container.textContent, /Group by/)
    assert.match(mounted.container.textContent, /Showing|Saved states grouped by head\[i1\]/)
    assert.match(mounted.container.textContent, /3 states/)
    assert.match(mounted.container.textContent, /This is where it breaks/)
    assert.match(mounted.container.textContent, /Variables in this state/)
    assert.match(mounted.container.textContent, /src\/cli\/work\/yolo-pass.mjs:165/)
    await select({ view: 'around', search: 'head[i2] = 1', state: `${run.id}/f` })
    assert.match(mounted.container.textContent, /1 state/)
    assert.equal(graphDisplayShown(root, run, { view: 'grouped' }), null)
    await select({ view: 'path', state: `${run.id}/s3`, search: '' })
    assert.equal(graphDisplayShown(root, { ...run, id: 'foreign' }, { view: 'path' }), null)
    const before = keptOf(run.id).graph
    for (const request of [
      { view: 'grouped', lens: 'absent' },
      { view: 'around', lens: 'head[i1]' },
      { view: 'grouped', search: 'absent = 2' },
      { state: 'foreign/s3' },
      { state: `${run.id}/missing` },
      { state: `${run.id}/f` }, // saved, but not shown in path and no matching option
    ] satisfies GraphDisplayRequest[]) {
      assert.equal(applyGraphDisplay(run, request), false)
      assert.equal(keptOf(run.id).graph, before)
    }
    assert.ok(graphDisplayShown(root, run, { view: 'path', state: `${run.id}/s3`, search: '' }))
    await select({ view: 'around', search: 'head[i1] = 999' })
    assert.match(mounted.container.textContent, /No state/)
  } finally { await mounted.unmount() }
})

test('path without a trace and ambiguous saved state IDs are unavailable without effects', () => {
  const full = brokenRun()
  const noTrace = { ...full, id: 'graph-no-trace', trace: undefined, outcome: 'holds' as const }
  assert.equal(applyGraphDisplay(noTrace, { view: 'path' }), false)
  assert.equal(keptOf(noTrace.id).graph.view, null)
  const duplicate = { ...full, id: 'graph-duplicate', graph: { ...full.graph!, nodes: [...full.graph!.nodes, full.graph!.nodes[0]!] } }
  assert.equal(applyGraphDisplay(duplicate, { view: 'grouped', state: `${duplicate.id}/s1` }), false)
  assert.equal(keptOf(duplicate.id).graph.view, null)
})
