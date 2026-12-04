import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Review, ReviewNode } from '#shared/review/types.ts'
import { focusLevels, hoverLevels, hoverShown } from '../src/features/review/graph/levels.ts'
import { nodeAlongWire, nodeToward } from '../src/features/review/graph/navigate.ts'
import { pressKey } from '../src/features/review/keys.ts'
import { applyMemory, createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { followCursor, shownPlaces } from '../src/features/review/state/cursor.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { backToStep, focusNode, focusOf, goToStep, leaveFocus, offPath, startStory, stepFrom } from '../src/features/review/story/story.ts'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const idOf = (title: string) => sample.nodes.find((node) => node.title === title)!.id
const stepOf = (title: string) => sample.story.findIndex((step) => step.title === title)
const sorted = (ids: Iterable<string>) => [...ids].sort()
const withLevel = (levels: Record<string, string>, level: string) => sorted(Object.keys(levels).filter((id) => levels[id] === level))

test('assigns focus, neighbor and background levels for a step', () => {
  const at = stepOf('doingAfter: from an event to a word')
  const story = goToStep(sample, startStory(sample), at).state
  const focus = focusOf(sample, story)
  const doingAfter = idOf('doingAfter')
  assert.deepEqual(focus, [doingAfter])

  const levels = focusLevels(sample, focus)

  // The focus is sharp, what is wired to it is its neighbors, and everything else is background.
  assert.deepEqual(withLevel(levels.nodes, 'focus'), [doingAfter])
  const wired = sample.edges.filter((edge) => edge.from === doingAfter || edge.to === doingAfter)
  const neighbors = sorted(new Set(wired.map((edge) => (edge.from === doingAfter ? edge.to : edge.from))))
  assert.deepEqual(withLevel(levels.nodes, 'neighbor'), neighbors)
  assert.deepEqual(neighbors, sorted(['A3', idOf('toolDoing'), idOf('streamedDoing'), idOf('connectMain'), ...sample.nodes.filter((node) => node.subtitle === 'test/cli-doing.test.mjs').map((node) => node.id)]))
  assert.equal(withLevel(levels.nodes, 'background').length, sample.nodes.length - 1 - neighbors.length)
  assert.equal(withLevel(levels.nodes, 'rest').length, 0)

  // Only the step's own path stands out: the wire the story rides in on, and the one the next step leaves by.
  const path = [sample.story[at]!.travel!, sample.story[at + 1]!.travel!]
  assert.deepEqual(path, [`exercises:${idOf('what the model streams says whether it is thinking or writing its reply')}>${doingAfter}`, `calls:${doingAfter}>${idOf('toolDoing')}`])
  assert.deepEqual(withLevel(levels.wires, 'bright'), sorted(path))
  // The rest of what touches the focus is drawn, quietly, and every other wire fades.
  assert.deepEqual(withLevel(levels.wires, 'near'), sorted(wired.map((edge) => edge.id).filter((id) => !path.includes(id))))
  assert.equal(withLevel(levels.wires, 'faded').length, sample.edges.length - wired.length)
  assert.deepEqual(levels.folded?.[doingAfter], { in: [], out: [] }, 'seven neighbors in the change are few enough to draw')

  // Focus nodes wired to each other: the wire between them is the step's.
  const promise = focusLevels(sample, sample.story[stepOf('The promise that the word gets out')]!.focus)
  assert.ok(withLevel(promise.wires, 'bright').includes(`proves:A4>${idOf('what a turn is doing reaches the screen in a word, and goes when the turn ends')}`))

  // A step with several focus nodes: each is focus, and none is demoted to a neighbor of another.
  const promises = focusLevels(sample, ['A1', 'A2', 'A3'])
  assert.deepEqual(withLevel(promises.nodes, 'focus'), ['A1', 'A2', 'A3'])
  const helpers = focusLevels(sample, [idOf('doingAfter'), idOf('toolDoing')])
  assert.deepEqual(withLevel(helpers.nodes, 'focus'), sorted([idOf('doingAfter'), idOf('toolDoing')]))

  // The first step frames the whole graph: nothing is focused and nothing is pushed back.
  const whole = focusLevels(sample, focusOf(sample, startStory(sample)))
  assert.equal(withLevel(whole.nodes, 'rest').length, sample.nodes.length)
  assert.equal(withLevel(whole.wires, 'rest').length, sample.edges.length)
})

/** The sample with doingAfter calling twelve unchanged callees and called by eight unchanged callers, the fan the user saw. */
function crowded(): Review {
  const doingAfter = idOf('doingAfter')
  const others = Array.from({ length: 22 }, (_, index) => ({
    id: `v${index + 1}`,
    kind: 'context' as const,
    title: `around${index + 1}`,
    subtitle: 'src/around.ts',
    change: 'unchanged' as const,
    summary: 'Unchanged.',
    anchors: [],
    position: index < 20 ? { x: 2520, y: index * 148 } : { x: 2940, y: (index - 20) * 148 },
  }))
  const wire = (kind: 'calls' | 'called-by', from: string, to: string) => ({ id: `${kind}:${from}>${to}`, kind, from, to, certainty: 'host' as const })
  return {
    ...sample,
    nodes: [...sample.nodes, ...others],
    edges: [
      ...sample.edges,
      // v1 to v8 call doingAfter, and doingAfter calls v9 to v20.
      ...others.slice(0, 20).map((node, index) => wire(index < 8 ? 'called-by' : 'calls', doingAfter, node.id)),
      // The last caller has a caller of its own, and that one another: the way up to where the request comes in.
      wire('called-by', 'v8', 'v21'),
      wire('called-by', 'v21', 'v22'),
    ],
  }
}

test('a node with many unchanged callers and callees shows the few that matter and folds the rest', () => {
  const review = crowded()
  const doingAfter = idOf('doingAfter')
  const at = stepOf('doingAfter: from an event to a word')
  const levels = focusLevels(review, review.story[at]!.focus)
  const around = new RegExp(`^(calls|called-by):${doingAfter}>v\\d+$`)
  const unchangedNear = withLevel(levels.wires, 'near').filter((id) => around.test(id))

  // The step's path and the code of the change around it are drawn as before.
  assert.deepEqual(withLevel(levels.wires, 'bright'), sorted([review.story[at]!.travel!, review.story[at + 1]!.travel!]))
  assert.equal(withLevel(levels.wires, 'near').filter((id) => !/v\d+$/.test(id)).length, 5)

  // Of the twenty around it that the change did not touch, two callers and two callees are drawn: first one that leads
  // further, then as the review lists them, most telling first.
  assert.deepEqual(unchangedNear, sorted([`called-by:${doingAfter}>v8`, `called-by:${doingAfter}>v1`, `calls:${doingAfter}>v9`, `calls:${doingAfter}>v10`]))
  // And the way on from that caller, out to where the request comes in, is drawn with it.
  assert.deepEqual(sorted(['called-by:v8>v21', 'called-by:v21>v22'].filter((id) => levels.wires[id] === 'near')), ['called-by:v21>v22', 'called-by:v8>v21'])
  assert.deepEqual([levels.nodes.v21, levels.nodes.v22], ['neighbor', 'neighbor'])

  // The others fold into one count on the side their wires leave by, and their nodes stay in the background.
  const folded = withLevel(levels.wires, 'folded')
  assert.equal(folded.length, 16)
  assert.deepEqual(levels.folded?.[doingAfter]?.in, [])
  assert.equal(levels.folded?.[doingAfter]?.out.length, 16)
  for (const id of levels.folded![doingAfter]!.out) assert.equal(levels.nodes[id], 'background')

  // Hovering the focus, where the pointer rests, unfolds nothing. Hovering one of the folded nodes shows how it connects.
  assert.equal(hoverShown('lit', doingAfter, [doingAfter]), 'none')
  assert.equal(hoverShown('lit', levels.folded![doingAfter]!.out[0]!, [doingAfter]), 'lit')
  assert.equal(hoverShown('dim', 'v3', []), 'dim', 'with nothing in focus, hover is as it always was')

  // A folded node never draws in, since it is never on screen with the step.
  const moved = goToStep(review, startStory(review), at)
  for (const id of levels.folded![doingAfter]!.out) assert.equal(moved.fresh.nodes.includes(id), false)
  for (const id of folded) assert.equal(moved.fresh.wires.some((wire) => wire.id === id), false)
  assert.ok(moved.fresh.nodes.includes('v8') && moved.fresh.nodes.includes('v22'))
})

test("the whole of the focus's way in is lit, however far from it the way in starts", () => {
  // x is called by a1, a1 by a2, and a2 by two callers listed first and by a3, on the way from the route a5.
  const node = (id: string, x: number, y: number, extra: Partial<ReviewNode> = {}): ReviewNode => ({ id, kind: 'context', title: id, change: 'unchanged', summary: '', anchors: [], position: { x, y }, ...extra })
  const nodes = [
    node('x', 2100, 0, { kind: 'code', change: 'modified' }),
    node('a1', 1680, 0),
    node('d1', 1260, -300),
    node('d2', 1260, -150),
    node('a2', 1260, 0),
    node('a3', 840, 0),
    node('a4', 420, 0),
    node('a5', 0, 0, { entry: { kind: 'route', exact: true, route: { verbs: ['GET'], path: '/x' } } }),
  ]
  const calls = (from: string, to: string) => ({ id: `calls:${from}>${to}`, from, to, kind: 'calls' as const, certainty: 'host' as const })
  const edges = [calls('a1', 'x'), calls('d1', 'a2'), calls('d2', 'a2'), calls('a2', 'a1'), calls('a3', 'a2'), calls('a4', 'a3'), calls('a5', 'a4')]
  const levels = focusLevels({ nodes, edges, story: [] }, ['x'])
  for (const id of ['a1', 'a2', 'a3', 'a4', 'a5']) assert.equal(levels.nodes[id], 'neighbor', `${id} is on the way in`)
  for (const id of ['calls:a2>a1', 'calls:a3>a2', 'calls:a4>a3', 'calls:a5>a4']) assert.equal(levels.wires[id], 'near', id)
  // The life cycle around it is drawn as before.
  assert.deepEqual([levels.nodes.d1, levels.nodes.d2], ['neighbor', 'neighbor'])
})

test('hovering a node lights its wires and neighbors and dims the rest', () => {
  const workingRow = idOf('workingRow')
  const levels = hoverLevels(sample, workingRow)
  const wired = sample.edges.filter((edge) => edge.from === workingRow || edge.to === workingRow)

  assert.deepEqual(withLevel(levels.nodes, 'lit'), sorted([workingRow, ...wired.map((edge) => (edge.from === workingRow ? edge.to : edge.from))]))
  assert.equal(withLevel(levels.nodes, 'dim').length, sample.nodes.length - wired.length - 1)
  assert.deepEqual(withLevel(levels.wires, 'lit'), sorted(wired.map((edge) => edge.id)))
  assert.equal(withLevel(levels.wires, 'dim').length, sample.edges.length - wired.length)

  const none = hoverLevels(sample, null)
  assert.equal(withLevel(none.nodes, 'none').length, sample.nodes.length)
})

test('reveals a node once', () => {
  let story = startStory(sample)
  assert.deepEqual(story.revealed, [], 'the first step frames the whole graph and draws nothing in')

  // The first walk step: its focus and the nodes wired to it draw in, and so do the wires between them.
  const first = goToStep(sample, story, 1)
  assert.deepEqual(first.fresh.nodes.slice(0, 3), ['A1', 'A2', 'A3'])
  assert.ok(first.fresh.nodes.length > 3, 'neighbors draw in with the focus')
  assert.ok(first.fresh.wires.length > 0)
  for (const wire of first.fresh.wires) {
    const edge = sample.edges.find((entry) => entry.id === wire.id)!
    assert.ok(['A1', 'A2', 'A3'].includes(edge.from), 'only wires that touch the focus')
    assert.equal(wire.from, 'source', 'drawn from the focus, the end that is on screen')
  }

  // Walk the whole story forward. Every node and every wire draws in exactly once.
  const drawn = new Map<string, number>()
  const count = (ids: string[]) => ids.forEach((id) => drawn.set(id, (drawn.get(id) ?? 0) + 1))
  story = first.state
  count([...first.fresh.nodes, ...first.fresh.wires.map((wire) => wire.id)])
  for (let index = 2; index < sample.story.length; index += 1) {
    const moved = goToStep(sample, story, index)
    count([...moved.fresh.nodes, ...moved.fresh.wires.map((wire) => wire.id)])
    story = moved.state
  }
  assert.deepEqual(sorted(drawn.keys()), sorted([...sample.nodes.map((node) => node.id), ...sample.edges.map((edge) => edge.id)]))
  assert.ok([...drawn.values()].every((times) => times === 1))

  // On later visits everything is already there.
  for (let index = sample.story.length - 1; index >= 0; index -= 1) {
    const back = goToStep(sample, story, index)
    assert.deepEqual(back.fresh, { nodes: [], wires: [] }, sample.story[index]!.title)
    story = back.state
  }
})

test('a wire draws from the end that was already on screen', () => {
  // Jump straight to the context step: searchingTool and toolDoing are both new, and so is the wire between them.
  const context = idOf('searchingTool')
  const jumped = goToStep(sample, startStory(sample), sample.story.findIndex((step) => step.focus.includes(context)))
  assert.deepEqual(jumped.fresh.wires, [{ id: `calls:${idOf('toolDoing')}>${context}`, from: 'target' }], 'with neither end seen before, it grows out of the focus')
  assert.deepEqual(jumped.fresh.nodes, [context, idOf('toolDoing')])

  // See the row first. That shows project as a neighbor. Then go to A4, which is wired to project.
  const row = goToStep(sample, startStory(sample), stepOf('The row')).state
  assert.ok(row.revealed.includes(idOf('project')))
  const promise = goToStep(sample, row, stepOf('The promise that the word gets out'))
  const from = (id: string) => promise.fresh.wires.find((wire) => wire.id === id)?.from
  assert.equal(from(`implements:A4>${idOf('project')}`), 'target', 'project was on screen, so the wire grows from project toward A4')
  assert.equal(from(`implements:A4>${idOf('connectMain')}`), 'source', 'connectMain was not, so that wire grows out of A4')
})

test('remembers the step when focus leaves the path', () => {
  const at = stepOf('doingAfter: from an event to a word')
  const story = goToStep(sample, startStory(sample), at).state
  const changelog = idOf('CHANGELOG.md')
  assert.equal(offPath(sample, story), false)

  // Clicking a node that is not in the current step focuses it, and the step is kept.
  const detour = focusNode(sample, story, changelog).state
  assert.deepEqual(focusOf(sample, detour), [changelog])
  assert.deepEqual([detour.step, detour.detour, offPath(sample, detour)], [at, changelog, true])
  assert.deepEqual(detour.seen, story.seen, 'a detour is not a step, so nothing new is marked seen')

  // "Back to step N" returns to that step.
  const back = backToStep(sample, detour).state
  assert.deepEqual([back.step, back.detour, offPath(sample, back)], [at, null, false])
  assert.deepEqual(focusOf(sample, back), sample.story[at]!.focus)

  // Clicking a node of the current step is not a detour.
  assert.equal(focusNode(sample, story, sample.story[at]!.focus[0]!).state.detour, null)

  // Leaving focus for the whole graph is off the path too, and comes back the same way.
  const whole = leaveFocus(sample, story)
  assert.deepEqual([focusOf(sample, whole), offPath(sample, whole), whole.step], [[], true, at])
  assert.equal(backToStep(sample, whole).state.whole, false)

  // From off the path, Left returns to the step and Right moves on to the next.
  assert.equal(stepFrom(sample, detour, -1), at)
  assert.equal(stepFrom(sample, detour, 1), at + 1)
  assert.equal(stepFrom(sample, story, -1), at - 1)
  assert.equal(stepFrom(sample, story, 1), at + 1)
  // The ends of the story hold.
  assert.equal(stepFrom(sample, startStory(sample), -1), 0)
  const last = goToStep(sample, story, sample.story.length - 1).state
  assert.equal(stepFrom(sample, last, 1), sample.story.length - 1)
})

test('the arrows walk the graph: up and down a column, left and right across columns', () => {
  const column = (x: number) => sample.nodes.filter((node) => node.position.x === x).sort((a, b) => a.position.y - b.position.y)
  const spec = column(0)

  // With nothing focused the walk starts at the top left.
  assert.equal(nodeToward(sample.nodes, null, 'down'), spec[0]!.id)
  // Down and up move along the column, and stop at its ends.
  assert.equal(nodeToward(sample.nodes, spec[0]!.id, 'down'), spec[1]!.id)
  assert.equal(nodeToward(sample.nodes, spec[1]!.id, 'up'), spec[0]!.id)
  assert.equal(nodeToward(sample.nodes, spec[0]!.id, 'up'), null)
  assert.equal(nodeToward(sample.nodes, spec.at(-1)!.id, 'down'), null)
  // Right crosses to the next column, to the node nearest in height. Left comes back.
  const right = nodeToward(sample.nodes, spec[0]!.id, 'right')!
  assert.equal(sample.nodes.find((node) => node.id === right)!.kind, 'test')
  assert.equal(sample.nodes.find((node) => node.id === nodeToward(sample.nodes, right, 'left'))!.kind, 'criterion')
  assert.equal(nodeToward(sample.nodes, spec[0]!.id, 'left'), null)

  // Every node can be reached from the first by some walk.
  const reached = new Set<string>([spec[0]!.id])
  for (let grew = true; grew; ) {
    grew = false
    for (const id of [...reached]) {
      for (const direction of ['up', 'down', 'left', 'right'] as const) {
        const next = nodeToward(sample.nodes, id, direction)
        if (next && !reached.has(next)) grew = reached.add(next).size > 0
      }
    }
  }
  assert.equal(reached.size, sample.nodes.length)
})

test('Shift with the arrows follows a wire to the node it connects to', () => {
  const [doingAfter, toolDoing, streamedDoing, connectMain] = [idOf('doingAfter'), idOf('toolDoing'), idOf('streamedDoing'), idOf('connectMain')]

  // To the right, along a wire that leaves this node: of doingAfter's two, the one nearest in height.
  const right = nodeAlongWire(sample.nodes, sample.edges, doingAfter, 'right')
  assert.ok(right === toolDoing || right === streamedDoing)
  const middle = (id: string) => sample.nodes.find((node) => node.id === id)!.position.y
  const other = right === toolDoing ? streamedDoing : toolDoing
  assert.ok(Math.abs(middle(right!) - middle(doingAfter)) <= Math.abs(middle(other) - middle(doingAfter)))
  // To the left, along a wire that arrives: the tests and the runtime call doingAfter. The nearest in height wins.
  const left = nodeAlongWire(sample.nodes, sample.edges, doingAfter, 'left')!
  assert.ok(sample.edges.some((edge) => edge.from === left && edge.to === doingAfter))
  // A wire from the acceptance line leads to the test that proves it.
  assert.equal(nodeAlongWire(sample.nodes, sample.edges, 'A1', 'right'), idOf('what the model streams says whether it is thinking or writing its reply'))
  // Nothing arrives at an acceptance line, and nothing leaves context.
  assert.equal(nodeAlongWire(sample.nodes, sample.edges, 'A1', 'left'), null)
  assert.equal(nodeAlongWire(sample.nodes, sample.edges, idOf('searchingTool'), 'right'), null)
  assert.equal(nodeAlongWire(sample.nodes, sample.edges, connectMain, 'right'), doingAfter)
})

test('top to bottom, each arrow turns with the graph: what Right did is on Down, and what Down did is on Right', () => {
  const effects = { panelKey: () => false, toggleSteps: () => {}, verdict: () => {}, proofKey: () => {} }
  const open = (flow?: 'left-to-right' | 'top-to-bottom') => createSession(sample, createReviewMemory(memoryStorage()), null, flow ? { flow } : {})
  const press = (session: ReturnType<typeof open>, key: string, shift = false) => pressKey(session.getState(), { key, shift, alt: false }, effects)
  assert.equal(open().getState().view.flow, 'left-to-right', 'a review reads left to right unless it is asked otherwise')
  const down = open('top-to-bottom')
  assert.equal(down.getState().view.flow, 'top-to-bottom')

  // Down and Space go to the next step, as Right and Space do left to right, and Up to the one before.
  assert.equal(press(down, 'ArrowDown'), true)
  assert.equal(down.getState().story.step, 1)
  assert.equal(press(down, ' '), true)
  assert.equal(down.getState().story.step, 2)
  assert.equal(press(down, 'ArrowUp'), true)
  assert.equal(down.getState().story.step, 1)

  // Right and Left move to the node beside, as Down and Up move to the node below and above left to right.
  const { nodes, edges } = down.getState().view
  const from = down.getState().focus[0]!
  const beside = nodeToward(nodes, from, 'right', 'top-to-bottom')
  assert.ok(beside, 'the sample has a node beside the second step')
  assert.equal(press(down, 'ArrowRight'), true)
  assert.deepEqual([down.getState().story.step, down.getState().pointed], [1, beside], 'Right walks across, and steps nothing')

  // Shift with Down follows a wire this node sends, and Shift with Up one it receives, nearest across.
  const at = down.getState().pointed!
  const sent = nodeAlongWire(nodes, edges, at, 'right', 'top-to-bottom') ?? nodeToward(nodes, at, 'down', 'top-to-bottom')
  assert.equal(press(down, 'ArrowDown', true), true)
  assert.equal(down.getState().pointed, sent)

  // Left to right the keys are as they were: Right steps, Down walks to the node below.
  const across = open('left-to-right')
  assert.equal(press(across, 'ArrowRight'), true)
  assert.equal(across.getState().story.step, 1)
  const below = nodeToward(across.getState().view.nodes, across.getState().focus[0]!, 'down')
  assert.equal(press(across, 'ArrowDown'), true)
  assert.deepEqual([across.getState().story.step, across.getState().pointed], [1, below])
})

test('an open review turns to read top to bottom at once, on the step it was on, and the camera frames it again', () => {
  const memory = createReviewMemory(memoryStorage())
  const session = createSession(sample, memory)
  session.getState().step(1)
  session.getState().step(1)
  const before = session.getState()
  session.getState().setFlow('top-to-bottom')
  const after = session.getState()
  assert.equal(after.view.flow, 'top-to-bottom')
  assert.deepEqual(after.view.nodes.map((node) => node.position), applyMemory(sample, memory.getState().of(sample), undefined, 'top-to-bottom').nodes.map((node) => node.position), 'laid out top to bottom')
  assert.deepEqual([after.story.step, after.focus], [before.story.step, before.focus], 'on the step it was on')
  assert.deepEqual([after.move.key, after.move.kind, after.move.travel], [before.move.key + 1, 'whole', null], 'one move, framed again, with no wire to ride')
  // The same flow again changes nothing, and back to left to right lays it out as it was.
  session.getState().setFlow('top-to-bottom')
  assert.equal(session.getState().move.key, after.move.key)
  session.getState().setFlow('left-to-right')
  assert.deepEqual(session.getState().view.nodes.map((node) => node.position), before.view.nodes.map((node) => node.position))
})

test('top to bottom, a walk starts at the top left, and a wire is followed to the end nearest across', () => {
  const placed = [
    { id: 'route', kind: 'context' as const, position: { x: 400, y: 0 } },
    { id: 'near', kind: 'code' as const, position: { x: 380, y: 400 } },
    { id: 'far', kind: 'code' as const, position: { x: 0, y: 260 } },
    { id: 'left', kind: 'code' as const, position: { x: 0, y: 600 } },
  ]
  const wires = [{ from: 'route', to: 'near' }, { from: 'route', to: 'far' }]
  // The first row is read first, so the walk starts on the route, not on the node furthest left.
  assert.equal(nodeToward(placed, null, 'down', 'top-to-bottom'), 'route')
  assert.equal(nodeToward(placed, null, 'down'), 'far', 'left to right, the first column is read first')
  // Of the two the route sends, the one under it, though the other is higher up.
  assert.equal(nodeAlongWire(placed, wires, 'route', 'right', 'top-to-bottom'), 'near')
  assert.equal(nodeAlongWire(placed, wires, 'route', 'right'), 'far', 'left to right, the one nearest in height')
  assert.equal(nodeAlongWire(placed, wires, 'near', 'left', 'top-to-bottom'), 'route')
})

function keyboard() {
  const memory = createReviewMemory(memoryStorage())
  const session = createSession(sample, memory)
  const press = (key: string, shift = false) => pressKey(session.getState(), { key, shift, alt: false }, { panelKey: () => false, toggleSteps: () => {}, verdict: () => {}, proofKey: () => {} })
  return { session, press }
}

test('digits jump to a step, G shows the whole graph, and history goes back and forward', () => {
  const { session, press } = keyboard()
  // Fifteen steps: 1 could still become 10 to 15, so it waits and shows what was typed.
  assert.equal(press('1'), true)
  assert.deepEqual([session.getState().pendingDigits, session.getState().story.step], ['1', 0])
  // 5 makes 15, which cannot grow, so it is taken at once: one camera movement, not a walk through every step.
  assert.equal(press('5'), true)
  assert.deepEqual([session.getState().pendingDigits, session.getState().story.step, session.getState().move.kind], ['', 14, 'jump'])
  // 2 cannot grow into another step, so it is taken at once.
  assert.equal(press('2'), true)
  assert.equal(session.getState().story.step, 1)
  assert.equal(press('g'), true)
  assert.deepEqual(session.getState().focus, [])

  // Jump around, then walk the history back and forward. CHANGELOG.md is not part of the row's step.
  session.getState().goTo(stepOf('The row'))
  session.getState().focusOn(idOf('CHANGELOG.md'))
  assert.equal(press(','), true)
  assert.equal(session.getState().story.detour, null)
  assert.equal(session.getState().story.step, stepOf('The row'))
  assert.equal(press('.'), true)
  assert.equal(session.getState().story.detour, idOf('CHANGELOG.md'))
  // Walking the story one step at a time is not history: Left and Right already do that.
  session.getState().step(1)
  assert.equal(press(','), true)
  assert.equal(session.getState().story.detour, null)
  assert.equal(session.getState().story.step, stepOf('The row'))
})

test('a review opens where hobkin pointed, at a step or a node, once', () => {
  const memory = createReviewMemory(memoryStorage())
  const saved = new Map<string, string>()
  const storage = { getItem: (name: string) => saved.get(name) ?? null, setItem: (name: string, value: string) => void saved.set(name, value) }
  const places = shownPlaces(storage)
  const helpers = stepOf('Two helpers, one for each kind of event')

  // hobkin pointed at a step while the review was closed. Opening it goes there, and the camera moves to frame it.
  let session = createSession(sample, memory)
  const opened = session.getState().move.key
  assert.equal(followCursor(session, places, sample.id, { step: helpers + 1, at: 10 }), true)
  assert.equal(session.getState().story.step, helpers)
  assert.deepEqual(session.getState().focus, sample.story[helpers]!.focus)
  assert.ok(session.getState().move.key > opened)

  // The reviewer walks on and closes the review. Opening it again starts at step 1: that pointer was shown already.
  session.getState().step(1)
  session = createSession(sample, memory)
  assert.equal(followCursor(session, places, sample.id, { step: helpers + 1, at: 10 }), false)
  assert.equal(session.getState().story.step, 0)

  // A node hobkin pointed at afterwards is focused off the path, with the way back to the step.
  const send = idOf('send')
  assert.equal(followCursor(session, places, sample.id, { node: send, at: 20 }), true)
  assert.deepEqual(session.getState().focus, [send])
  assert.equal(session.getState().story.detour, send)

  // Pointing again at what is already in focus frames it again, for a view the reviewer may have panned away from.
  const framed = session.getState().move.key
  assert.equal(followCursor(session, places, sample.id, { node: send, at: 30 }), true)
  assert.ok(session.getState().move.key > framed)

  // A place the review does not have moves nothing, and what was shown is still known after a restart.
  assert.equal(followCursor(session, places, sample.id, { node: 'missing', at: 40 }), false)
  assert.deepEqual(session.getState().focus, [send])
  assert.equal(shownPlaces(storage).shown(sample.id), 40)
})

test('show-code opens the same node code as Enter, with a selection, never on another snapshot', () => {
  const session = createSession(sample, createReviewMemory(memoryStorage()))
  const places = shownPlaces(null)
  const node = sample.nodes.find((entry) => entry.kind === 'code' && entry.anchors.length > 0)!
  const anchor = node.anchors[0]!
  const command = {
    node: node.id,
    code: true as const,
    review: sample.id,
    snapshot: sample.snapshot,
    lines: { kind: 'lines' as const, ...anchor },
    at: 10,
  }

  // Neither another review nor another snapshot can change this session.
  assert.equal(followCursor(session, places, sample.id, { ...command, review: 'other', at: 9 }), false)
  assert.equal(followCursor(session, places, sample.id, { ...command, snapshot: 'other' }), false)
  assert.equal(session.getState().code, null)

  assert.equal(followCursor(session, places, sample.id, { ...command, at: 11 }), true)
  assert.equal(session.getState().code, node.id)
  assert.deepEqual(session.getState().selection, command.lines)
  assert.equal(followCursor(session, places, sample.id, { ...command, at: 11 }), false)
  assert.equal(followCursor(session, places, sample.id, { ...command, lines: undefined, at: 12 }), true)
  assert.equal(session.getState().selection, null)

  session.getState().setLook('code')
  assert.equal(followCursor(session, places, sample.id, { ...command, at: 13 }), true)
  assert.equal(session.getState().diff.file, anchor.fileId)
  assert.deepEqual(session.getState().diff.at, { side: anchor.side, startLine: anchor.startLine, endLine: anchor.endLine })
})
