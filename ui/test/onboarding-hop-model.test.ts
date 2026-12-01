import { test } from 'node:test'
import assert from 'node:assert/strict'
import { arrivalFor, LAYER } from '../src/features/onboarding/world-geometry.ts'

// ArrivalProjection's finite trace, projected onto landing position, scale and layer.
const narrow = [[700, 60, 45], [645, 72, 60], [545, 92, 60], [500, 100, 60]]
const wide = [narrow[0]!, narrow[1]!, [590, 83, 60], ...narrow.slice(2)]
const allowed = (trace: number[][], width: number) =>
  JSON.stringify(trace) === JSON.stringify(width >= 1100 ? wide : narrow)

test('arrival landing traces match the bounded width classes', () => {
  for (const width of [600, 1099, 1100, 1600]) {
    const trace = arrivalFor({ width, height: 800 }).hops.map(({ to, layer }) =>
      [Math.round(to.x / width * 1000), Math.round(to.scale * 100), layer])
    assert.ok(allowed(trace, width))
    const incompatible = trace.map((hop, index) => index === 0 ? [hop[0]!, hop[1]!, LAYER.ridges[3]] : hop)
    assert.equal(allowed(incompatible, width), false)
  }
})
