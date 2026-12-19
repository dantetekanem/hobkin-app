import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { layoutZones, NODE_SIZE, nodeRect, ZONE_FRAME, zoneRects, type Rect, type ZoneNode } from '#shared/review/layout.ts'
import { stressReview } from '#shared/review/stress.ts'
import type { Review } from '#shared/review/types.ts'
import { BESIDE_GAP, briefPlacement, cameraFor, composeShot, FRAME, openingFocus, storyDock, storyZoom, frameBriefStep, frameStep, framingOf, headingsOf, placeCard, revealNode, toScreen, uncoveredArea, viewportFor, type Camera, type Size } from '../src/features/review/story/camera.ts'
import { createCameraRig } from '../src/features/review/story/rig.ts'
import { alignViewport } from '../src/features/review/story/useCamera.ts'
import { arrange } from '../src/features/review/graph/arrange.ts'
import { wireCurve } from '../src/features/review/graph/wire-path.ts'
import { pullReview } from '../src/features/review/sample/pull.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const idOf = (title: string) => sample.nodes.find((node) => node.title === title)!.id
/** The sample pull request as the canvas draws it: tests folded, the flow laid out. */
const pull = pullReview('pr:hobkin-sample/storefront/482')
const arranged = { ...pull, ...arrange(pull) } as Review
/** The width the step's card is drawn at. */
const CARD = 380

const inside = (inner: Rect, outer: Rect, slack = 0.5) =>
  inner.x >= outer.x - slack && inner.y >= outer.y - slack && inner.x + inner.width <= outer.x + outer.width + slack && inner.y + inner.height <= outer.y + outer.height + slack
/** Two boxes overlap by more than a hair, a pixel each way. */
const overlap = (a: Rect, b: Rect) => a.x + 1 < b.x + b.width && b.x + 1 < a.x + a.width && a.y + 1 < b.y + b.height && b.y + 1 < a.y + a.height

/** The canvas at window widths from 1100 to 1600, with the chat bar open and closed, at three window heights. */
const canvases: Size[] = []
for (const window of [1100, 1280, 1440, 1600]) {
  for (const chat of [440 + 216, 440, 340]) {
    for (const height of [700, 860, 1000]) canvases.push({ width: window - chat - 12, height: height - 20 })
  }
}
const TOP = 76
const RAIL = 60
/** The code panel takes a share of the window's height. Closed, 30% and 70% are the cases that matter. */
const covers = (canvas: Size) => [0, 0.3, 0.7].map((share) => ({ top: TOP, bottom: RAIL + Math.round((canvas.height + 20) * share) }))
/** Room for a node and its card beside it at a reading size, with the margins around them. */
const roomy = (area: Rect) => area.width >= 2 * FRAME.margin + 288 * FRAME.reading + BESIDE_GAP + CARD && area.height >= 2 * FRAME.margin + 420

function rectsOf(review: Review, ids: readonly string[]): Rect[] {
  return ids.map((id) => {
    const node = review.nodes.find((entry) => entry.id === id)!
    return nodeRect(node.kind, node.position)
  })
}

test('frames a step inside the uncovered area, its card beside its node', async () => {
  let shots = 0
  for (const review of [sample, await stressReview(), arranged]) {
    for (const step of review.story.filter((entry) => entry.focus.length > 0)) {
      const focus = rectsOf(review, step.focus)
      const others = review.nodes.filter((node) => !step.focus.includes(node.id)).map((node) => nodeRect(node.kind, node.position))
      for (const canvas of canvases) {
        for (const cover of covers(canvas)) {
          const area = uncoveredArea(canvas, cover)
          for (const height of [null, 180, 420]) {
            const shot = frameStep({ focus, others, area, card: height ? { width: CARD, height } : null })
            const where = `${review.id} ${step.id} in ${canvas.width}x${canvas.height} under ${cover.bottom}, card ${height}`
            // The node the card is beside is always in the frame, and so is the card.
            const told = focus[shot.card?.anchor ?? 0]!
            assert.ok(inside(toScreen(told, shot.camera, area), area), `${where}: ${JSON.stringify(toScreen(told, shot.camera, area))} not in ${JSON.stringify(area)}`)
            if (height) assert.ok(shot.card && inside(shot.card, area), `${where}: its card is in the frame too`)
            // The card is beside its node, never on a node of the focus.
            if (shot.card) for (const rect of focus) assert.equal(overlap(shot.card, toScreen(rect, shot.camera, area)), false, `${where}: the card lies on the focus`)
            if (shot.whole) for (const rect of focus) assert.ok(inside(toScreen(rect, shot.camera, area), area), `${where}: every focus node is in the frame`)
            assert.ok(shot.camera.zoom > 0 && shot.camera.zoom <= FRAME.maxZoom, 'it never zooms past a little over full size to fill the room')
            // The cards are never shown smaller than they read, however the focus is wired or spread.
            if (roomy(area)) assert.ok(shot.camera.zoom >= FRAME.reading - 1e-9, `${where}: framed at ${shot.camera.zoom}`)
            shots += 1
          }
        }
      }
    }
  }
  assert.ok(shots > 5000)
})

test('the card goes right of its node, or left when the right has no room, and covers as little as it can', () => {
  const area = { x: 300, y: 76, width: 1000, height: 700 }
  const node = { x: 420, y: 200, width: 288, height: 136 }
  const card = { width: CARD, height: 260 }
  const right = placeCard({ node, card, area })
  assert.deepEqual([right.side, right.x, right.y], ['right', node.x + node.width + BESIDE_GAP, node.y], 'on the right, level with the top of its node')

  // Near the right edge of what is uncovered, there is no room on the right: it goes left.
  const edge = { ...node, x: area.x + area.width - node.width - 40 }
  const left = placeCard({ node: edge, card, area })
  assert.deepEqual([left.side, left.x], ['left', edge.x - BESIDE_GAP - CARD])
  // And never under the steps panel: no room on the left inside the area either, so it goes under or over.
  const narrow = { x: 300, y: 76, width: 560, height: 700 }
  assert.ok(['below', 'above'].includes(placeCard({ node: { ...node, x: 420 }, card, area: narrow }).side))

  // A card never lies on what it must leave in view: with a neighbor beside it on the right, it goes left.
  const middle = { ...node, x: 760 }
  const neighbor = { x: middle.x + middle.width + 60, y: middle.y - 20, width: 288, height: 136 }
  assert.equal(placeCard({ node: middle, card, area, keep: [neighbor] }).side, 'left')
  // It covers as little of the other nodes as it can: it slides along its side, clear of a node in its way.
  const wide = { ...area, width: 1400 }
  const lower = { ...neighbor, y: middle.y + 180 }
  const slid = placeCard({ node: middle, card, area: wide, others: [lower] })
  assert.deepEqual([slid.side, overlap(slid, lower)], ['right', false])
  // A right side full of cards is no room.
  const column = [0, 164, 328, 492].map((y) => ({ ...neighbor, y }))
  assert.notEqual(placeCard({ node: middle, card, area: wide, others: column }).side, 'right')
})

test('in the sample pull request the card beside each unit covers no other card', () => {
  // A window of 1100 by 880, and one of 1432 by 840 with the chat beside the canvas, the steps panel open in both.
  for (const [canvas, left] of [[{ width: 1100, height: 860 }, 340], [{ width: 980, height: 820 }, 294]] as const) {
    const area = uncoveredArea(canvas, { top: TOP, bottom: RAIL, left })
    for (const step of arranged.story.filter((entry) => entry.unit)) {
      const focus = rectsOf(arranged, step.focus)
      const others = arranged.nodes.filter((node) => !step.focus.includes(node.id))
      // The card as it first shows: its TL;DR, "Read more" closed, and Open code.
      const shot = frameStep({ focus, others: others.map((node) => nodeRect(node.kind, node.position)), area, card: { width: CARD, height: 260 } })
      const where = `${step.title} in ${canvas.width}x${canvas.height}`
      for (const node of others) assert.equal(overlap(shot.card!, toScreen(nodeRect(node.kind, node.position), shot.camera, area)), false, `${where}: its card covers ${node.title}`)
      assert.ok(inside(shot.card!, area) && inside(toScreen(focus[0]!, shot.camera, area), area), `${where}: framed clear of the steps panel`)
    }
  }
})

test('the camera never pulls back for what the focus is wired to', () => {
  // With room to spare a node is shown at its closest. A node wired to twenty others is framed exactly the same.
  const area = uncoveredArea({ width: 1000, height: 840 }, { top: TOP, bottom: RAIL })
  const one = rectsOf(sample, [idOf('doingAfter')])
  const alone = frameStep({ focus: one, area })
  assert.equal(alone.camera.zoom, FRAME.maxZoom)
  const onScreen = toScreen(one[0]!, alone.camera, area)
  assert.ok(Math.abs(onScreen.x + onScreen.width / 2 - (area.x + area.width / 2)) < 1)
  assert.ok(Math.abs(onScreen.y + onScreen.height / 2 - (area.y + area.height / 2)) < 1)
  const crowd = Array.from({ length: 20 }, (_, index) => ({ x: one[0]!.x + 420, y: one[0]!.y + (index - 10) * 160, width: 288, height: 120 }))
  assert.equal(frameStep({ focus: one, others: crowd, area }).camera.zoom, alone.camera.zoom)

  // Opening the code panel shrinks the area from below, and a step framed then sits above it.
  const open = uncoveredArea({ width: 1000, height: 840 }, { top: TOP, bottom: RAIL + 258 })
  const raised = toScreen(one[0]!, frameStep({ focus: one, area: open }).camera, open)
  assert.ok(raised.y < onScreen.y)
  assert.ok(raised.y + raised.height <= open.y + open.height)

  // G frames the whole graph, every node of it, as far back as that takes.
  const all = sample.nodes.map((node) => nodeRect(node.kind, node.position))
  const whole = composeShot({ focus: all, area, card: null, others: [] })
  for (const rect of all) assert.ok(inside(toScreen(rect, whole.camera, area), area))
  assert.ok(whole.camera.zoom < 1)
  // Framed closer, around the same middle, when asked to.
  const closer = composeShot({ focus: all, area, card: null, others: [], closer: FRAME.closer })
  assert.ok(Math.abs(closer.camera.zoom - whole.camera.zoom * FRAME.closer) < 1e-9)
})

test("the frame takes in the focus's caller and its card of tests only when they fit at the step's zoom", () => {
  const area = uncoveredArea({ width: 1800, height: 1000 }, { top: TOP, bottom: RAIL, left: 300 })
  const node = { x: 840, y: 0, width: 288, height: 136 }
  const caller = { x: 420, y: 0, width: 288, height: 120 }
  const tests = { x: 476, y: 276, width: 288, height: 136 }
  const card = { width: CARD, height: 260 }
  const today = frameStep({ focus: [node], others: [caller, tests], area, card })
  assert.equal(inside(toScreen(caller, today.camera, area), area), false, 'framed alone, the caller is out of the frame')

  const shot = frameStep({ focus: [node], along: [caller, tests], others: [caller, tests], area, card })
  assert.equal(shot.camera.zoom, today.camera.zoom, 'they never change the zoom')
  for (const rect of [node, caller, tests]) {
    const onScreen = toScreen(rect, shot.camera, area)
    assert.ok(inside(onScreen, area), 'the node, its caller and its tests are in the frame')
    assert.equal(overlap(shot.card!, onScreen), false, 'and the card covers none of them')
  }
  assert.ok(inside(shot.card!, area))

  // Too far to take in at the step's zoom: framed as it always was. Of two, the one that fits comes in.
  const far = { ...caller, x: -2400 }
  assert.deepEqual(frameStep({ focus: [node], along: [far], others: [far, tests], area, card }), frameStep({ focus: [node], others: [far, tests], area, card }))
  const one = frameStep({ focus: [node], along: [far, tests], others: [far, tests], area, card })
  assert.ok(inside(toScreen(tests, one.camera, area), area) && !inside(toScreen(far, one.camera, area), area))
  assert.equal(one.camera.zoom, today.camera.zoom)

  // A room where they would fit only further back: the step keeps its zoom, and they stay out.
  const tight = uncoveredArea({ width: 800, height: 700 }, { top: TOP, bottom: RAIL, left: 0 })
  const alone = frameStep({ focus: [node], area: tight })
  const kept = frameStep({ focus: [node], along: [caller, tests], area: tight })
  assert.deepEqual(kept, alone)
})

test('a focus spread too far to read keeps its card, its node and the nearest of the rest', () => {
  // The steps panel open on a canvas of a common size: 692 by 704 points are left.
  const area = uncoveredArea({ width: 988, height: 840 }, { top: TOP, bottom: RAIL, left: 296 })
  const first = { x: 0, y: 0, width: 288, height: 136 }
  const next = { x: 0, y: 164, width: 288, height: 136 }
  const far = { x: 2100, y: 1400, width: 288, height: 120 }
  const shot = frameStep({ focus: [first, far, next], area, card: { width: CARD, height: 200 } })

  assert.equal(shot.whole, false)
  assert.ok(shot.camera.zoom >= FRAME.reading - 1e-9, 'the camera does not pull back to take in the far one')
  const told = [first, far, next][shot.card!.anchor]!
  assert.notEqual(told, far)
  for (const rect of [first, next]) assert.ok(inside(toScreen(rect, shot.camera, area), area), 'the card\'s node and its neighbor in the same column')
  assert.ok(inside(shot.card!, area))
  assert.equal(inside(toScreen(far, shot.camera, area), area), false)

  // The same focus without the far node fits, and is shown whole.
  assert.equal(frameStep({ focus: [first, next], area, card: { width: CARD, height: 200 } }).whole, true)
})

test('looking at a node in view moves nothing, and one out of view comes in by the least pan', () => {
  const area = uncoveredArea({ width: 1200, height: 860 }, { top: TOP, bottom: RAIL, left: 340 })
  const camera = { x: 600, y: 300, zoom: 1 }
  const card = { width: CARD, height: 240 }
  const viewport = viewportFor(camera, area)
  const graphAt = (screenX: number, screenY: number) => ({ x: (screenX - viewport.x) / viewport.zoom, y: (screenY - viewport.y) / viewport.zoom, width: 288, height: 136 })

  // A node just clicked is in view, with room beside it: the camera stays where the reviewer has it.
  assert.equal(revealNode({ node: graphAt(area.x + 60, area.y + 60), camera, area, card }), null)
  // Half under the steps panel: the least pan to the right brings it in, at the same zoom.
  const hidden = graphAt(area.x - 150, area.y + 100)
  const moved = revealNode({ node: hidden, camera, area, card })!
  assert.equal(moved.zoom, camera.zoom)
  assert.ok(inside(toScreen(hidden, moved, area), area))
  assert.equal(moved.y, camera.y, 'only across, the way it was out')
  // Pulled back too far to read, a node found by name comes in at a reading size.
  const far = revealNode({ node: { x: 5000, y: 4000, width: 288, height: 136 }, camera: { ...camera, zoom: 0.3 }, area, card })!
  assert.equal(far.zoom, FRAME.reading)
  assert.ok(inside(toScreen({ x: 5000, y: 4000, width: 288, height: 136 }, far, area), area))
})

test('the left panel is covered area too, tucked or open', async () => {
  const canvas = { width: 1500, height: 1000 }
  const stress = await stressReview()
  for (const left of [64, 320]) {
    for (const bottom of [RAIL, RAIL + 300]) {
      const area = uncoveredArea(canvas, { top: TOP, bottom, left })
      assert.deepEqual([area.x, area.width], [left, canvas.width - left], 'the uncovered area starts where the panel ends')
      for (const review of [sample, stress, arranged]) {
        for (const step of review.story.filter((entry) => entry.focus.length > 0)) {
          const focus = rectsOf(review, step.focus)
          const shot = frameStep({ focus, area, card: { width: CARD, height: 260 } })
          const framed = [focus[shot.card!.anchor]!, ...(shot.whole ? focus : [])].map((rect) => toScreen(rect, shot.camera, area))
          for (const rect of [...framed, shot.card!]) {
            assert.ok(rect.x >= left - 0.5, `${review.id} ${step.id}: nothing of the step is framed under a panel ${left} wide`)
            assert.ok(inside(rect, area))
          }
        }
      }
    }
  }
})

test('the explicit whole-graph view still fits the graph', async () => {
  const review = await stressReview()
  const all = review.nodes.map((node) => nodeRect(node.kind, node.position))
  const area = uncoveredArea({ width: 1200, height: 800 }, { top: 112, bottom: 68, left: 300 })
  const { camera } = composeShot({ focus: all, area })
  for (const rect of all) assert.ok(inside(toScreen(rect, camera, area), area))
})

test('the camera and the viewport are two ways of saying where the graph sits', () => {
  const area = { x: 0, y: 76, width: 900, height: 600 }
  const camera = { x: 1234.5, y: 321, zoom: 0.8 }
  const viewport = viewportFor(camera, area)

  // The camera's point lands on the middle of the uncovered area.
  assert.ok(Math.abs(camera.x * viewport.zoom + viewport.x - (area.x + area.width / 2)) < 1e-9)
  assert.ok(Math.abs(camera.y * viewport.zoom + viewport.y - (area.y + area.height / 2)) < 1e-9)
  const back = cameraFor(viewport, area)
  assert.ok(Math.abs(back.x - camera.x) < 1e-9 && Math.abs(back.y - camera.y) < 1e-9 && back.zoom === camera.zoom)
})

test('only a step frames the camera: a node looked at is told where it is', () => {
  // Going to a step, jumping to one, hobkin's cursor and G frame what is in focus, or the whole graph with nothing in it.
  for (const kind of ['step', 'jump', 'whole', 'open'] as const) assert.equal(framingOf({ first: false, kind, focus: 2 }), 'step', kind)
  assert.equal(framingOf({ first: false, kind: 'whole', focus: 0 }), 'whole')
  // A node clicked, walked to with the arrows or found by name is shown only if it is out of view (revealNode).
  assert.equal(framingOf({ first: false, kind: 'detour', focus: 1 }), 'reveal')
  // The first look frames, whatever brought it.
  assert.equal(framingOf({ first: true, kind: 'detour', focus: 1 }), 'step')
})

/** The focus of each step of a review that has one, as the graph draws it. */
const focusesOf = (review: Review) => review.story.filter((step) => step.focus.length > 0).map((step) => rectsOf(review, step.focus))
/** The zooms a step is framed at, closest first: a little over full size down to the least its cards read at. */
const LADDER = [1.2, 1.15, 1.1, 1.05, 1, 0.95, 0.9]
/** A focus fits at a zoom when it is framed whole at it. */
const fitsAt = (focus: readonly Rect[], area: Rect, zoom: number) => {
  const shot = frameStep({ focus, area, maxZoom: zoom })
  return shot.whole && shot.camera.zoom === zoom
}

test('the story keeps one zoom: every step whose focus fits at it is framed at it, and the rest only as far back as they need', async () => {
  let walks = 0
  for (const review of [sample, await stressReview(), arranged]) {
    const focuses = focusesOf(review)
    for (const canvas of canvases) {
      for (const cover of covers(canvas)) {
        // The step's card is docked at the right: the room beside it is what the story is framed in.
        const graph = storyDock(uncoveredArea(canvas, cover)).graph
        const zoom = storyZoom(focuses, graph)
        const where = `${review.id} in ${canvas.width}x${canvas.height} under ${cover.bottom}`
        assert.ok(LADDER.includes(zoom), `${where}: ${zoom} is one of the zooms a step reads at`)
        // The closest zoom at which most steps' focus fits: one closer, no more than half would.
        const fitting = (at: number) => focuses.filter((focus) => fitsAt(focus, graph, at)).length
        if (zoom > FRAME.reading) assert.ok(fitting(zoom) * 2 > focuses.length, `${where}: most steps fit at ${zoom}`)
        const closer = LADDER[LADDER.indexOf(zoom) - 1]
        if (closer) assert.ok(fitting(closer) * 2 <= focuses.length, `${where}: most would not fit at ${closer}`)

        // Walking the story: each step at the story's zoom, or, when its focus does not fit there, smaller only as far as
        // it needs. The next step that fits is back at the story's zoom.
        for (const focus of focuses) {
          const shot = frameStep({ focus, area: graph, maxZoom: zoom })
          if (fitsAt(focus, graph, zoom)) assert.equal(shot.camera.zoom, zoom, `${where}: a step that fits keeps the story's zoom`)
          else if (shot.whole) {
            assert.ok(shot.camera.zoom < zoom, `${where}: a step that does not fit is framed smaller`)
            const above = LADDER[LADDER.indexOf(shot.camera.zoom) - 1]
            if (above) assert.equal(fitsAt(focus, graph, above), false, `${where}: and no smaller than it needs`)
          } else {
            // Spread too far to read whole even at 0.9: its nearest nodes, at the least zoom its cards read at.
            assert.ok(shot.camera.zoom <= FRAME.reading, `${where}: a spread step is framed at ${shot.camera.zoom}`)
          }
          walks += 1
        }
      }
    }
  }
  assert.ok(walks > 5000)
})

test('the opening frames where the walk begins, at the story\'s zoom, never the whole graph at half size', () => {
  const area = { x: 300, y: 112, width: 850, height: 640 }
  const graph = storyDock(area).graph
  const entry = { x: 7000, y: -900, width: 280, height: 120 }
  const nodes = new Map([['helper', { ...entry, x: -2000 }], ['handler', entry]])
  // The opening has no node of its own, and the first step's focus is not drawn: the walk begins at the first that is.
  const story = [{ focus: [] }, { focus: ['folded'] }, { focus: ['handler'] }, { focus: ['helper'] }]
  assert.deepEqual(openingFocus(story, nodes), ['handler'])
  assert.equal(openingFocus([{ focus: [] }, { focus: ['folded'] }], nodes), null, 'with no node to walk, nothing')

  const zoom = storyZoom([[entry], [{ ...entry, x: -2000 }]], graph)
  const opening = frameStep({ focus: [entry], area: graph, maxZoom: zoom }).camera
  assert.equal(opening.zoom, zoom)
  const box = toScreen(entry, { ...opening, offsetX: (graph.width - area.width) / 2 }, area)
  assert.ok(Math.abs(box.x + box.width / 2 - (graph.x + graph.width / 2)) < 1e-8, 'in the middle of the room beside the card')
  assert.ok(Math.abs(box.y + box.height / 2 - (graph.y + graph.height / 2)) < 1e-8)
})

/** Play each drive by hand, setting its progress as a frame would. */
function rigByHand() {
  const springs: number[] = []
  const rig = createCameraRig({
    animate: (_value, target) => {
      springs.push(target)
      return { stop: () => {} }
    },
  })
  rig.setCanvas({ width: 1200, height: 800 }, { top: 112, bottom: 148 })
  return { rig, springs }
}

test('a graph mounted after the brief takes the current shot before the next motion, without echoing a pan', () => {
  const { rig } = rigByHand()
  rig.goTo({ x: 8200, y: 420, zoom: 0.75 }, { cut: true })
  let viewport = { x: 0, y: 0, zoom: 1 }
  let writes = 0
  const graph = {
    getViewport: () => viewport,
    setViewport(next: typeof viewport) { viewport = next; writes++ },
  }
  alignViewport(graph, rig.viewport.get())
  assert.deepEqual(viewport, rig.viewport.get())
  assert.equal(writes, 1)
  viewport = { ...viewport, x: viewport.x + 40 }
  rig.takeFrom(viewport)
  alignViewport(graph, rig.viewport.get())
  assert.equal(writes, 1)
})

/** Every point on screen must follow the same straight path as the camera zooms. */
function onLine(camera: Camera, from: Camera, to: Camera, p: number, where: string) {
  const area = { x: 52, y: 112, width: 900, height: 580 }
  const [start, end, now] = [viewportFor(from, area), viewportFor(to, area), viewportFor(camera, area)] as const
  for (const key of ['x', 'y', 'zoom'] as const) {
    assert.ok(Math.abs(now[key] - (start[key] + (end[key] - start[key]) * p)) < 1e-9, `${where}: ${key} is ${now[key]} at ${p}, off the straight line`)
  }
  const offset = (from.offsetX ?? 0) * (1 - p) + (to.offsetX ?? 0) * p
  assert.ok(Math.abs((camera.offsetX ?? 0) - offset) < 1e-9)
}

test('zooming from the overview to a node and back never swings past a stationary screen anchor', () => {
  const { rig } = rigByHand()
  const overview = { x: 3000, y: 1500, zoom: 0.12 }
  const node = { x: 400, y: 200, zoom: 0.9 }
  rig.goTo(overview, { cut: true })
  const origin = rig.viewport.get()
  for (const destination of [node, overview]) {
    rig.goTo(destination)
    for (let i = 1; i <= 60; i++) {
      rig.progress.set(i / 60)
      const { x, y } = rig.viewport.get()
      assert.ok(Math.hypot(x - origin.x, y - origin.y) < 1e-8, `drift at frame ${i}: ${x}, ${y}`)
    }
  }
})

test('a move glides straight, on one progress value, from where the camera is to where it lands', () => {
  const { rig, springs } = rigByHand()
  const from = { x: 0, y: 0, zoom: 1.1, offsetX: -120 }
  const to = { x: 900, y: -300, zoom: 1.1, offsetX: -120 }
  rig.goTo(from, { cut: true })
  assert.deepEqual(springs, [], 'a cut has no spring')
  // The wire between them ridden against its direction, so it loops far off the straight line.
  const ride = { curve: wireCurve({ x: 900, y: -300 }, { x: 0, y: 0 }), reversed: true }
  rig.goTo(to, { ride })
  assert.deepEqual(springs, [1], 'one animation carries the whole move')
  for (const p of [0, 0.1, 0.25, 0.5, 0.75, 0.9, 1]) {
    rig.progress.set(p)
    onLine(rig.current(), from, to, p, 'along a looping wire')
  }
  // The pulse still runs the wire, on the same progress.
  assert.equal(rig.ride(), ride)

  // A second move mid-flight glides straight from where the camera is.
  rig.progress.set(0.4)
  const here = rig.current()
  const next = { x: -500, y: 700, zoom: 0.95 }
  rig.goTo(next)
  assert.deepEqual(springs, [1, 1])
  assert.equal(rig.ride(), null, 'no wire joins them: no pulse')
  for (const p of [0, 0.3, 0.6, 1]) {
    rig.progress.set(p)
    onLine(rig.current(), here, next, p, 'after a second move')
  }
  // The viewport React Flow is given is the camera's, in the area nothing covers.
  assert.deepEqual(rig.viewport.get(), viewportFor(rig.current(), rig.area()))
})

test('the far look is decided by where a move lands, before it starts, and never changes while the graph moves', () => {
  const { rig } = rigByHand()
  const landed: number[] = []
  rig.landing.on('change', (zoom) => landed.push(zoom))
  rig.goTo({ x: 0, y: 0, zoom: 1.1 }, { cut: true })
  assert.deepEqual(landed, [1.1], 'a cut decides it at once')

  // G pulls far back: the cards show only their names from the start of the move, not halfway through it.
  rig.goTo({ x: 400, y: 200, zoom: 0.3 })
  assert.deepEqual(landed, [1.1, 0.3], 'decided as the move starts, by where it lands')
  for (const p of [0.1, 0.4, 0.6, 0.9, 1]) rig.progress.set(p)
  assert.deepEqual(landed, [1.1, 0.3], 'nothing changes while the graph moves')

  // Back to a step mid-flight: decided again, once.
  rig.progress.set(0.5)
  rig.goTo({ x: 0, y: 0, zoom: 1.1 })
  for (const p of [0.2, 0.7, 1]) rig.progress.set(p)
  assert.deepEqual(landed, [1.1, 0.3, 1.1])

  // The reviewer's own pinch: the far look follows their hand.
  rig.takeFrom({ x: 10, y: 20, zoom: 0.5 })
  assert.equal(rig.landing.get(), 0.5)
  assert.equal(rig.current().zoom, 0.5)
})

test('Brief leaves the left of the stage to the graph, inside both side panels and clear of the controls', () => {
  for (const left of [52, 372]) {
    for (const width of [240, 420, 717, 760, 908, 940, 1220, 1440, 2419, 2627]) {
      for (const height of [126, 440, 870]) {
        const area = { x: left, y: 112, width, height }
        const { card, graph } = storyDock(area, 'brief')
        assert.ok(inside(card, area) && inside(graph, area))
        const opening = briefPlacement(width, true)
        assert.equal(opening.width + 2 * opening.inset, width)
        const gutter = left + width - card.x - card.width
        assert.deepEqual(briefPlacement(width, false), { width: card.width, inset: gutter })
        assert.ok(gutter >= 16 && gutter <= 48)
        assert.equal(card.y + card.height / 2, area.y + height / 2)
        assert.ok(card.width <= 840 && card.width >= Math.min(width - 40, width >= 908 ? 580 : 396))
        if (width >= 717 && height >= 440) {
          assert.ok(graph.width >= NODE_SIZE.code.width * FRAME.reading + 2 * FRAME.margin)
          assert.ok(card.x >= left + graph.width)
          assert.ok(card.x - left > gutter * 5)
          assert.ok(!overlap(graph, card))
          const node = { x: 3000, y: 1020, ...NODE_SIZE.code }
          const { camera } = frameStep({ area: graph, focus: [node] })
          const shot = toScreen(node, { ...camera, offsetX: (graph.width - width) / 2 }, area)
          assert.ok(inside(shot, graph) && !overlap(shot, card))
        }
      }
    }
  }
})

test('a wider graph reveals the connected definitions beside the Brief without making a lone node microscopic', () => {
  const focus = [[0, 328], [840, 0], [840, 164]].map(([x, y]) => nodeRect('code', { x: x!, y: y! }))
  for (const side of [372, 52]) {
    const area = { x: side, y: 112, width: 1280 - side, height: 640 }
    const { graph, card } = storyDock(area, 'brief')
    const input = { area: graph, focus, maxZoom: 0.9 }
    const shot = frameBriefStep(input)
    if (side === 372) {
      assert.deepEqual(shot, frameStep(input), 'keep a readable anchor when the whole group cannot fit')
      continue
    }
    assert.ok(shot.whole && shot.camera.zoom >= 0.5)
    for (const node of focus) {
      const screen = toScreen(node, { ...shot.camera, offsetX: (graph.width - area.width) / 2 }, area)
      assert.ok(inside(screen, graph) && !overlap(screen, card))
    }
  }
})

test('Free Roam and compact cards reserve a strip on the right; opening code changes its height, not its anchor', () => {
  const area = { x: 300, y: 112, width: 850, height: 640 }
  const { card, graph } = storyDock(area)
  assert.equal(card.x + card.width, area.x + area.width - FRAME.margin)
  assert.equal(card.y, area.y + FRAME.margin)
  assert.ok(graph.width > 0 && graph.x + graph.width < card.x)
  const shorter = storyDock({ ...area, height: 360 }).card
  assert.deepEqual(shorter, { ...card, height: card.height - 280 })
})

/** The user's picture (2026-11-26): the zone of a test left of the zone of the code it covers, as the graph lays them out. */
function besideZones() {
  const zones = [
    { id: 'settings', layer: 'model' },
    { id: 'settings-tests', layer: 'test:model' },
  ]
  const nodes: ZoneNode[] = [
    { id: 'stores', kind: 'code', zone: 'settings', change: 'modified' },
    { id: 'rejects', kind: 'test', zone: 'settings-tests', change: 'added' },
  ]
  const positions = layoutZones(nodes, [{ from: 'rejects', to: 'stores' }], zones)
  return { cards: nodes.map((node) => nodeRect(node.kind, positions[node.id]!)), regions: [...zoneRects(nodes, positions).values()] }
}

test("a step's card keeps off a zone's heading as it keeps off a node", () => {
  // Each heading is the room its region keeps over its nodes.
  const { regions } = besideZones()
  assert.deepEqual(headingsOf(regions), regions.map((region) => ({ x: region.x, y: region.y, width: region.width, height: ZONE_FRAME.head })))
  // The focus with a zone on its right whose first card stands lower: the card on the right would sit on that heading.
  const focus = { x: 0, y: 300, ...NODE_SIZE.code }
  const lower = { x: 408, y: 400, ...NODE_SIZE.code }
  const region = { x: 380, y: 304, width: 344, height: 260 }
  const area = { x: 0, y: 0, width: 1400, height: 900 }
  const shot = frameStep({ focus: [focus], others: [lower, ...headingsOf([region])], area, card: { width: 400, height: 100 } })
  const heading = toScreen(headingsOf([region])[0]!, shot.camera, area)
  assert.ok(shot.card)
  assert.equal(overlap(shot.card, heading), false, 'the card is clear of the heading')
  assert.equal(overlap(shot.card, toScreen(lower, shot.camera, area)), false, 'and of the card under it')
})
