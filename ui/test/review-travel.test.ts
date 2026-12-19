import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { NODE_SIZE } from '#shared/review/layout.ts'
import type { Review } from '#shared/review/types.ts'
import { applyMemory, createReviewMemory } from '../src/features/review/state/memory.ts'
import { pickTravel, wireEnds } from '../src/features/review/story/travel.ts'
import { wireCurve } from '../src/features/review/graph/wire-path.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const idOf = (title: string) => sample.nodes.find((node) => node.title === title)!.id
const focusOf = (title: string) => sample.story.find((step) => step.title === title)!.focus
const [doingAfter, toolDoing, searchingTool] = [idOf('doingAfter'), idOf('toolDoing'), idOf('searchingTool')]

test('picks the connecting wire, or a straight glide when there is none', () => {
  const word = focusOf('doingAfter: from an event to a word')
  const helpers = focusOf('Two helpers, one for each kind of event')
  const context = focusOf('A rule that was already there')
  const runtime = focusOf('The runtime keeps the word for one turn')

  // Forward along the story: the wire that joins the old focus to the new one, ridden in its own direction.
  assert.deepEqual(pickTravel(sample.edges, word, helpers), { wire: `calls:${doingAfter}>${toolDoing}`, reversed: false })
  assert.deepEqual(pickTravel(sample.edges, helpers, context), { wire: `calls:${toolDoing}>${searchingTool}`, reversed: false })
  // Back along the story: the same wire, ridden the other way.
  assert.deepEqual(pickTravel(sample.edges, helpers, word), { wire: `calls:${doingAfter}>${toolDoing}`, reversed: true })
  // Nothing joins the context to the runtime, so the camera glides straight.
  assert.equal(pickTravel(sample.edges, context, runtime), null)
  // From or to the whole graph there is no wire to ride.
  assert.equal(pickTravel(sample.edges, [], word), null)
  assert.equal(pickTravel(sample.edges, word, []), null)
  // Staying on the same node is no travel at all.
  assert.equal(pickTravel(sample.edges, word, word), null)

  // Every step of the sample agrees with the wire the review file names for it.
  for (let index = 1; index < sample.story.length; index += 1) {
    const step = sample.story[index]!
    const picked = pickTravel(sample.edges, sample.story[index - 1]!.focus, step.focus, step.travel)
    assert.equal(picked?.wire, step.travel, step.title)
  }

  // A jump across the story, as from the rail, still rides a wire when one joins the two places.
  assert.deepEqual(pickTravel(sample.edges, focusOf('Three promises about one word'), word), { wire: `implements:A3>${doingAfter}`, reversed: false })

  // A wire the reviewer removed is not there to ride.
  const memory = createReviewMemory()
  memory.getState().decideWire(sample, `calls:${toolDoing}>${searchingTool}`, 'removed')
  const view = applyMemory(sample, memory.getState().of(sample))
  assert.equal(pickTravel(view.edges, helpers, context), null)
})

test('a wire leaves the middle of the right edge of its source', () => {
  const edge = sample.edges.find((entry) => entry.id === `calls:${doingAfter}>${toolDoing}`)!
  const ends = wireEnds(edge, sample.nodes)
  const from = sample.nodes.find((node) => node.id === doingAfter)!
  assert.deepEqual(ends.source, { x: from.position.x + NODE_SIZE.code.width, y: from.position.y + NODE_SIZE.code.height / 2 })
})

test('proposed wires follow the same pins and curve within half a screen pixel at maximum zoom', () => {
  for (const flow of ['left-to-right', 'top-to-bottom'] as const) {
    for (const target of [{ x: 4000, y: 5000 }, { x: -700, y: -40 }, { x: 20, y: 20 }, { x: 12.3, y: 100.34 }]) {
      const source = { x: 20, y: 20 }
      const curve = wireCurve(source, target, flow)
      const points = curve.dashed.slice(1).split('L').map((pair) => pair.split(' ').map(Number))
      assert.deepEqual(points[0], [source.x, source.y])
      assert.deepEqual(points.at(-1), [target.x, target.y])
      assert.ok(points.length > 1 && points.length <= 257)
      for (let i = 1; i < points.length; i++) {
        const [x, y] = points[i - 1]!
        const [toX, toY] = points[i]!
        for (const t of [0.25, 0.5, 0.75]) {
          const exact = curve.pointAt((i - 1 + t) / (points.length - 1))
          const error = Math.hypot(x! + (toX! - x!) * t - exact.x, y! + (toY! - y!) * t - exact.y)
          assert.ok(1.6 * error < 0.5)
        }
      }
    }
  }
})

test('a wire samples its dashes only once per geometry and falls back to the exact path for extreme spans', () => {
  let reads = 0
  const pin = {
    get x() {
      reads++
      return 20
    },
    y: 10,
  }
  const wire = wireCurve(pin, { x: 3000, y: 150 })
  const before = reads
  const first = wire.dashed
  assert.ok(reads > before && reads - before <= 260)
  const after = reads
  for (let i = 0; i < 180; i++) assert.equal(wire.dashed, first)
  assert.equal(reads, after)
  const far = wireCurve(pin, { x: 1e8, y: -1e8 })
  assert.equal(far.dashed, far.d)
})

test('a wire is a smooth curve with level ends, forward or back', () => {
  for (const [source, target] of [
    [{ x: 0, y: 0 }, { x: 300, y: 120 }],
    [{ x: 300, y: 0 }, { x: 0, y: 200 }],
    [{ x: 0, y: 0 }, { x: 40, y: 0 }],
  ] as const) {
    const curve = wireCurve(source, target)
    assert.deepEqual(curve.pointAt(0), source)
    assert.deepEqual(curve.pointAt(1), target)
    // Level ends: just after the start and just before the end, the wire has barely left its pin's height.
    assert.ok(Math.abs(curve.pointAt(0.02).y - source.y) < Math.abs(target.y - source.y) * 0.02 + 0.5)
    assert.ok(Math.abs(curve.pointAt(0.98).y - target.y) < Math.abs(target.y - source.y) * 0.02 + 0.5)
    assert.ok(curve.pointAt(0.02).x > source.x, 'it leaves to the right')
    assert.ok(curve.pointAt(0.98).x < target.x, 'and arrives from the left')
    assert.match(curve.d, /^M[-\d.]+ [-\d.]+C/)
  }
})

test('top to bottom, a wire leaves the bottom of its source downward and arrives at the top of its target from above', () => {
  const edge = sample.edges.find((entry) => entry.id === `calls:${doingAfter}>${toolDoing}`)!
  const [from, to] = [sample.nodes.find((node) => node.id === doingAfter)!, sample.nodes.find((node) => node.id === toolDoing)!]
  const ends = wireEnds(edge, sample.nodes, 'top-to-bottom')
  assert.deepEqual(ends.source, { x: from.position.x + NODE_SIZE.code.width / 2, y: from.position.y + NODE_SIZE.code.height }, 'the middle of the bottom edge')
  assert.deepEqual(ends.target, { x: to.position.x + NODE_SIZE.code.width / 2, y: to.position.y }, 'the middle of the top edge')
  assert.deepEqual(wireEnds(edge, sample.nodes, 'left-to-right'), wireEnds(edge, sample.nodes), 'left to right is the wire as it was')

  for (const [source, target] of [
    [{ x: 0, y: 0 }, { x: 120, y: 300 }],
    [{ x: 0, y: 300 }, { x: 200, y: 0 }],
    [{ x: 0, y: 0 }, { x: 0, y: 40 }],
  ] as const) {
    const curve = wireCurve(source, target, 'top-to-bottom')
    assert.deepEqual(curve.pointAt(0), source)
    assert.deepEqual(curve.pointAt(1), target)
    // Plumb ends: just after the start and just before the end, the wire has barely left its pin's place across.
    assert.ok(Math.abs(curve.pointAt(0.02).x - source.x) < Math.abs(target.x - source.x) * 0.02 + 0.5)
    assert.ok(Math.abs(curve.pointAt(0.98).x - target.x) < Math.abs(target.x - source.x) * 0.02 + 0.5)
    assert.ok(curve.pointAt(0.02).y > source.y, 'it leaves downward')
    assert.ok(curve.pointAt(0.98).y < target.y, 'and arrives from above')
    // It is the left-to-right curve turned over its diagonal.
    const turn = ({ x, y }: { x: number; y: number }) => ({ x: y, y: x })
    const across = wireCurve(turn(source), turn(target))
    for (const at of [0.25, 0.5, 0.75]) assert.deepEqual(curve.pointAt(at), turn(across.pointAt(at)))
  }
})
