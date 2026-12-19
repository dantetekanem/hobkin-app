import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { Position, ReactFlowProvider, useReactFlowStoreApi } from '@xyflow/react'
import { MotionConfig } from 'motion/react'
import { Profiler, useState } from 'react'
import { Dots } from '../src/features/review/graph/Dots.tsx'
import type { Review } from '#shared/review/types.ts'
import { Wire } from '../src/features/review/graph/Wire.tsx'
import { StageProvider } from '../src/features/review/state/context.tsx'
import { createReviewMemory } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { mountView } from './view-draws.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review

test('wire geometry ignores measured handle jitter but follows a real node move and a new endpoint', async () => {
  const session = createSession(sample, createReviewMemory())
  const stage = { session } as Parameters<typeof StageProvider>[0]['value']
  const { view, edgeOf } = session.getState()
  const [edge] = view.edges
  assert.ok(edge)
  const nodes = view.nodes.map(({ id, position }) => ({ id, position, data: {} }))
  const other = nodes.find(node => node.id !== edge.from && node.id !== edge.to)!
  let draws = 0
  session.setState({ edgeOf: new Map(edgeOf).set(edge.id, { ...edge, get kind() { draws++; return edge.kind } }) })
  let measure!: (x: number) => void
  let reconnect!: (id: string) => void
  let stores!: ReturnType<typeof useReactFlowStoreApi>
  function Edge() {
    stores = useReactFlowStoreApi()
    const [x, update] = useState(0)
    const [target, replace] = useState(edge!.to)
    measure = update
    reconnect = replace
    return <svg><Wire id={edge!.id} source={edge!.from} target={target} sourceX={x} targetX={100} sourceY={0} targetY={100} sourcePosition={Position.Right} targetPosition={Position.Left} /></svg>
  }
  const page = await mountView(() => <StageProvider value={stage}><ReactFlowProvider initialNodes={nodes}><MotionConfig isStatic><Edge /></MotionConfig></ReactFlowProvider></StageProvider>)
  try {
    const path = () => page.container.querySelector('[class="rv-wire-base"]')?.getAttribute('d')
    const first = path()
    assert.ok(first && draws > 0)
    const initial = draws
    for (let i = 1; i <= 12; i++) await page.change(() => measure(i / 10))
    assert.equal(draws - initial, 0, 'React Flow measures handles again as cards enter the viewport')
    assert.equal(path(), first)
    await page.change(() => stores.optionsStore.getState().setNodes(nodes.map(node => node.id === edge.from ? { ...node, position: { x: 137, y: 139 } } : node)))
    const moved = path()
    assert.ok(moved && moved !== first)
    await page.change(() => reconnect(other.id))
    assert.ok(path() && path() !== moved)
  } finally {
    await page.unmount()
  }
})

test('panning moves a single dot layer without asking React to rebuild the pattern on every frame', async () => {
  let viewport!: ReturnType<typeof useReactFlowStoreApi>['viewportStore']
  let paints = 0
  function Background() {
    viewport = useReactFlowStoreApi().viewportStore
    return <Profiler id="pan" onRender={() => { paints++ }}><Dots maxZoom={1.6} /></Profiler>
  }
  const page = await mountView(() => <ReactFlowProvider><Background /></ReactFlowProvider>)
  try {
    const layer = page.container.querySelector('[class="react-flow__background"]')!
    const pattern = layer.querySelector('[patternUnits]')!
    const radius = layer.querySelector('[r]')!.getAttribute('r')
    const initial = paints
    const pan = (x: number, y: number, zoom: number) => page.change(() => viewport.setState({ transform: [x, y, zoom] }))
    for (let step = -20; step <= 20; step++) await pan(step * 81.5, -step * 44.75, 1)
    assert.equal(paints - initial, 0)
    assert.equal(Number(pattern.getAttribute('width')), 32)
    await pan(-400.25, 613, 1.5)
    assert.equal(paints - initial, 1)
    assert.equal(Number(pattern.getAttribute('width')), 48)
    assert.equal(layer.querySelector('[r]')!.getAttribute('r'), radius)
    const { transform } = layer.style as unknown as CSSStyleDeclaration
    const [x, y] = transform.match(/-?[.\d]+(?=px)/g)!.map(Number)
    assert.equal(Math.abs(-400.25 - x!) % 48, 0)
    assert.equal((613 - y!) % 48, 0)
    assert.ok(x! <= 0 && y! <= 0 && x! >= -96 && y! >= -96)
  } finally {
    await page.unmount()
  }
})
