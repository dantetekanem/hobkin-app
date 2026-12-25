import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { applyHostMessage, applyLink, initialHostState } from '../src/lib/host/state.ts'
import { useGrids, watchGrids } from '../src/app/grid-store.ts'
import { useView } from '../src/app/view-store.ts'
import {
  afterEnd,
  cssOf,
  dividersOf,
  dropTarget,
  evened,
  gridsFromPairs,
  menuItems,
  nearestSide,
  nudged,
  paneRects,
  partnersIn,
  placesOf,
  planDrop,
  planAddAgent,
  pruneGrids,
  rectIn,
  resized,
  saneGrids,
  separate,
  type Axis,
  type Grid,
  type Line,
  type Point,
  type Rect,
  type Side,
} from '../src/app/grids.ts'

const SCREEN = { left: 0, top: 0, width: 1000, height: 800 }
const SIDES: readonly Side[] = ['left', 'right', 'top', 'bottom']

const one = (agent: string, size = 1): Line => ({ size, cells: [{ agent, size: 1 }] })
const line = (agents: readonly string[], size = 1): Line => ({ size, cells: agents.map((agent) => ({ agent, size: 1 })) })
const grid = (axis: Axis, lines: Line[], joined?: string[]): Grid => ({
  axis,
  lines,
  joined: joined ?? lines.flatMap((each) => each.cells.map((cell) => cell.agent)),
})
const sideBySide = (...agents: string[]) => grid('row', agents.map((agent) => one(agent)))
const stacked = (...agents: string[]) => grid('column', agents.map((agent) => one(agent)))
/** A grid's agents by line, for a short look at its shape. */
const shape = (made: Grid | null | undefined) => made && { axis: made.axis, lines: made.lines.map((each) => each.cells.map((cell) => cell.agent)) }
const rects = (made: Grid, rect: Rect) => Object.fromEntries(paneRects(rect, made))
const round = (value: number) => Math.round(value * 1000) / 1000
/** The share of the room each line takes. */
const shares = (made: Grid) => {
  const total = made.lines.reduce((sum, each) => sum + each.size, 0)
  return made.lines.map((each) => round(each.size / total))
}

test('the drop lands on the side nearest the pointer, and nowhere off the page or on its own page', () => {
  assert.equal(nearestSide({ x: 100, y: 400 }, SCREEN), 'left')
  assert.equal(nearestSide({ x: 900, y: 400 }, SCREEN), 'right')
  assert.equal(nearestSide({ x: 500, y: 60 }, SCREEN), 'top')
  assert.equal(nearestSide({ x: 500, y: 760 }, SCREEN), 'bottom')
  // Measured against the page's own proportions, so a wide page still has its top and bottom.
  assert.equal(nearestSide({ x: 200, y: 100 }, SCREEN), 'top')
  assert.equal(nearestSide({ x: 1100, y: 400 }, SCREEN), null, 'off the page')

  const alone = { screen: SCREEN, page: 'a', grid: null }
  assert.deepEqual(dropTarget({ ...alone, point: { x: 900, y: 400 }, dragged: 'b' }), { kind: 'side', agent: 'a', side: 'right' })
  assert.equal(dropTarget({ ...alone, point: { x: 900, y: 400 }, dragged: 'a' }), null, 'an agent on its own page')
  assert.equal(dropTarget({ ...alone, point: { x: -10, y: 400 }, dragged: 'b' }), null, 'off the page')
  assert.equal(dropTarget({ ...alone, page: null, point: { x: 900, y: 400 }, dragged: 'b' }), null, 'no agent page open')
})

test('keyboard add uses the committed page, fills available grid space and never replaces a page', () => {
  assert.deepEqual(shape(planAddAgent([], 'a', 'b')?.grid), shape(sideBySide('a', 'b')))
  assert.equal(planAddAgent([], null, 'b'), null)
  assert.equal(planAddAgent([], 'a', 'a'), null)
  const existing = sideBySide('a', 'b', 'c')
  assert.equal(planAddAgent([existing], 'a', 'b'), null)
  const four = planAddAgent([existing], 'a', 'd')!
  assert.deepEqual(shape(four.grid), shape(grid('row', [line(['a', 'd']), one('b'), one('c')])))
  const five = planAddAgent(four.grids, 'd', 'e')!
  const six = planAddAgent(five.grids, 'e', 'f')!
  assert.equal(six.grid.joined.length, 6)
  assert.equal(planAddAgent(six.grids, 'a', 'g'), null)
  assert.equal(existing.joined.length, 3)
})

test('the pages of a grid share the room with a gap between them', () => {
  assert.deepEqual(rects(sideBySide('a', 'b'), { left: 0, top: 0, width: 1010, height: 800 }), {
    a: { left: 0, top: 0, width: 500, height: 800 },
    b: { left: 510, top: 0, width: 500, height: 800 },
  })
  assert.deepEqual(rects(grid('column', [one('a', 1), one('b', 3)]), { left: 20, top: 0, width: 1000, height: 810 }), {
    a: { left: 20, top: 0, width: 1000, height: 200 },
    b: { left: 20, top: 210, width: 1000, height: 600 },
  })
  // Three across and two down.
  const six = grid('row', [line(['a', 'd']), line(['b', 'e']), line(['c', 'f'])])
  assert.deepEqual(rects(six, { left: 0, top: 0, width: 920, height: 610 }), {
    a: { left: 0, top: 0, width: 300, height: 300 },
    d: { left: 0, top: 310, width: 300, height: 300 },
    b: { left: 310, top: 0, width: 300, height: 300 },
    e: { left: 310, top: 310, width: 300, height: 300 },
    c: { left: 620, top: 0, width: 300, height: 300 },
    f: { left: 620, top: 310, width: 300, height: 300 },
  })
  // Three over two: each row shares its own width.
  assert.deepEqual(rects(grid('column', [line(['a', 'b', 'c']), line(['d', 'e'])]), { left: 0, top: 0, width: 920, height: 610 }), {
    a: { left: 0, top: 0, width: 300, height: 300 },
    b: { left: 310, top: 0, width: 300, height: 300 },
    c: { left: 620, top: 0, width: 300, height: 300 },
    d: { left: 0, top: 310, width: 455, height: 300 },
    e: { left: 465, top: 310, width: 455, height: 300 },
  })
  // The same places as the window draws them, by its own size.
  assert.deepEqual(cssOf(placesOf(sideBySide('a', 'b')).get('b')!), {
    left: 'calc(50% + 5px)',
    top: 'calc(0% + 0px)',
    width: 'calc(50% - 5px)',
    height: 'calc(100% + 0px)',
  })
})

test('the dividers stand in the gaps between the pages', () => {
  const screen = { left: 0, top: 0, width: 1010, height: 810 }
  const four = grid('column', [line(['a', 'b']), line(['c', 'd'])])
  assert.deepEqual(
    dividersOf(four).map((divider) => ({ line: divider.line, after: divider.after, axis: divider.axis, rect: rectIn(divider.place, screen) })),
    [
      { line: null, after: 0, axis: 'column', rect: { left: 0, top: 400, width: 1010, height: 10 } },
      { line: 0, after: 0, axis: 'row', rect: { left: 500, top: 0, width: 10, height: 400 } },
      { line: 1, after: 0, axis: 'row', rect: { left: 500, top: 410, width: 10, height: 400 } },
    ],
  )
})

test('an agent dropped on a side of a page alone joins it there, with half of the room', () => {
  const cases = [
    ['left', grid('row', [one('b'), one('a')], ['a', 'b'])],
    ['right', grid('row', [one('a'), one('b')], ['a', 'b'])],
    ['top', grid('column', [one('b'), one('a')], ['a', 'b'])],
    ['bottom', grid('column', [one('a'), one('b')], ['a', 'b'])],
  ] as const
  for (const [side, made] of cases) {
    const plan = planDrop({ grids: [], page: 'a', dragged: 'b', target: { kind: 'side', agent: 'a', side } })
    assert.deepEqual(plan, { grids: [made], grid: made, active: 'b' }, side)
  }
  // An agent in another grid leaves it. A grid left with one page comes apart; one with more keeps them.
  const plan = planDrop({ grids: [sideBySide('b', 'c'), sideBySide('d', 'e', 'f')], page: 'a', dragged: 'b', target: { kind: 'side', agent: 'a', side: 'right' } })
  assert.deepEqual(plan?.grids, [sideBySide('d', 'e', 'f'), sideBySide('a', 'b')])
  const from = planDrop({ grids: [sideBySide('b', 'c'), sideBySide('d', 'e', 'f')], page: 'a', dragged: 'e', target: { kind: 'side', agent: 'a', side: 'right' } })
  assert.deepEqual(from?.grids, [sideBySide('b', 'c'), sideBySide('d', 'f'), sideBySide('a', 'e')])
  assert.equal(planDrop({ grids: [], page: 'a', dragged: 'a', target: { kind: 'side', agent: 'a', side: 'right' } }), null, 'on its own page')
  assert.equal(planDrop({ grids: [], page: null, dragged: 'b', target: { kind: 'side', agent: 'a', side: 'right' } }), null, 'no agent page open')
})

test('an agent dropped on a side of a page in a grid joins it there, up to three across and two down', () => {
  const drop = (shown: Grid, at: string, side: Side) => planDrop({ grids: [shown], page: at, dragged: 'x', target: { kind: 'side', agent: at, side } })?.grid
  const two = sideBySide('a', 'b')
  assert.deepEqual(shape(drop(two, 'b', 'right')), { axis: 'row', lines: [['a'], ['b'], ['x']] })
  assert.deepEqual(shape(drop(two, 'a', 'left')), { axis: 'row', lines: [['x'], ['a'], ['b']] })
  assert.deepEqual(shape(drop(two, 'a', 'bottom')), { axis: 'row', lines: [['a', 'x'], ['b']] })
  assert.deepEqual(shape(drop(two, 'b', 'top')), { axis: 'row', lines: [['a'], ['x', 'b']] })
  // One over the other, a page beside one of them shares its row, and a third one down has no room.
  const over = stacked('a', 'b')
  assert.deepEqual(shape(drop(over, 'a', 'right')), { axis: 'column', lines: [['a', 'x'], ['b']] })
  assert.deepEqual(shape(drop(over, 'b', 'left')), { axis: 'column', lines: [['a'], ['x', 'b']] })
  assert.equal(drop(over, 'a', 'bottom'), undefined, 'three down')
  // Three across: another goes over or under one of them, never fourth across.
  const three = sideBySide('a', 'b', 'c')
  assert.equal(drop(three, 'c', 'right'), undefined, 'four across')
  assert.deepEqual(shape(drop(three, 'b', 'bottom')), { axis: 'row', lines: [['a'], ['b', 'x'], ['c']] })
  // Two by two from either side, and three by two.
  const square = grid('row', [line(['a', 'c']), line(['b', 'd'])])
  assert.deepEqual(shape(drop(square, 'b', 'right')), { axis: 'row', lines: [['a', 'c'], ['b', 'd'], ['x']] })
  assert.equal(drop(square, 'b', 'bottom'), undefined, 'three down')
  const rows = grid('column', [line(['a', 'b']), line(['c', 'd'])])
  assert.deepEqual(shape(drop(rows, 'b', 'right')), { axis: 'column', lines: [['a', 'b', 'x'], ['c', 'd']] })
  const six = grid('row', [line(['a', 'd']), line(['b', 'e']), line(['c', 'f'])])
  for (const side of SIDES) assert.equal(drop(six, 'e', side), undefined, side)
  // A page that joins takes as much room as the pages beside it have on average, and joins last.
  assert.deepEqual(drop(three, 'b', 'bottom')?.lines[1]?.cells.map((cell) => cell.size), [1, 1])
  assert.deepEqual(shares(drop(two, 'b', 'right')!), [0.333, 0.333, 0.333])
  assert.deepEqual(drop(two, 'b', 'right')?.joined, ['a', 'b', 'x'])
  assert.equal(planDrop({ grids: [two], page: 'a', dragged: 'x', target: { kind: 'side', agent: 'b', side: 'right' } })?.active, 'x')
  assert.equal(planDrop({ grids: [two], page: 'a', dragged: 'x', target: { kind: 'side', agent: 'z', side: 'right' } }), null, 'a page not on screen')
})

test('over a grid, the middle of a page takes its place and its sides join beside it while there is room', () => {
  const screen = { left: 0, top: 0, width: 1010, height: 800 }
  const target = (shown: Grid, point: Point, dragged = 'x') => dropTarget({ point, screen, page: 'a', grid: shown, dragged })
  const two = sideBySide('a', 'b')
  assert.deepEqual(target(two, { x: 760, y: 400 }), { kind: 'replace', agent: 'b' }, 'the middle')
  assert.deepEqual(target(two, { x: 990, y: 400 }), { kind: 'side', agent: 'b', side: 'right' })
  assert.deepEqual(target(two, { x: 530, y: 400 }), { kind: 'side', agent: 'b', side: 'left' })
  assert.deepEqual(target(two, { x: 250, y: 780 }), { kind: 'side', agent: 'a', side: 'bottom' })
  assert.deepEqual(target(two, { x: 503, y: 400 }), { kind: 'side', agent: 'a', side: 'right' }, 'between two pages, the nearer one')
  assert.equal(target(two, { x: 250, y: 400 }, 'a'), null, 'a page over its own place')
  assert.equal(target(two, { x: 1100, y: 400 }), null, 'off the screen')
  // With no room on that side, the side takes the page's place too.
  const three = sideBySide('a', 'b', 'c')
  assert.deepEqual(target(three, { x: 1000, y: 400 }), { kind: 'replace', agent: 'c' })
  assert.deepEqual(target(three, { x: 845, y: 790 }), { kind: 'side', agent: 'c', side: 'bottom' })
  // A page of the grid moving where it already is stays a side, which lands nowhere.
  assert.deepEqual(target(two, { x: 530, y: 400 }, 'a'), { kind: 'side', agent: 'b', side: 'left' })
  assert.equal(planDrop({ grids: [two], page: 'a', dragged: 'a', target: { kind: 'side', agent: 'b', side: 'left' } }), null)
})

test('an agent dropped in the middle of a page takes its place and leaves its own grid', () => {
  const shown = grid('row', [one('a', 0.4), one('b', 0.6)])
  const made = grid('row', [one('a', 0.4), one('c', 0.6)], ['a', 'c'])
  assert.deepEqual(planDrop({ grids: [shown, sideBySide('c', 'd')], page: 'a', dragged: 'c', target: { kind: 'replace', agent: 'b' } }), {
    grids: [made],
    grid: made,
    active: 'c',
  })
  // The page the grid formed on is replaced: the one that joined next is the first now.
  const first = planDrop({ grids: [shown, sideBySide('c', 'd', 'e')], page: 'b', dragged: 'd', target: { kind: 'replace', agent: 'a' } })
  assert.deepEqual(first?.grids, [grid('row', [one('d', 0.4), one('b', 0.6)], ['b', 'd']), sideBySide('c', 'e')])
  assert.equal(planDrop({ grids: [shown], page: 'a', dragged: 'x', target: { kind: 'replace', agent: 'z' } }), null, 'a page not on screen')
  assert.equal(planDrop({ grids: [], page: 'a', dragged: 'x', target: { kind: 'replace', agent: 'a' } }), null, 'a page alone has no place to take')
})

test('a page of the grid dragged beside another moves there keeping its size, and onto the middle of another swaps with it', () => {
  const shown = grid('row', [one('a', 0.3), one('b', 0.7)])
  const move = (dragged: string, side: Side) =>
    planDrop({ grids: [shown], page: 'b', dragged, target: { kind: 'side', agent: dragged === 'a' ? 'b' : 'a', side } })
  assert.deepEqual(move('a', 'right')?.grid, grid('row', [one('b', 0.7), one('a', 0.3)], ['a', 'b']))
  assert.deepEqual(move('a', 'bottom')?.grid, grid('column', [one('b', 0.7), one('a', 0.3)], ['a', 'b']))
  assert.deepEqual(move('a', 'top')?.grid, grid('column', [one('a', 0.3), one('b', 0.7)], ['a', 'b']))
  assert.deepEqual(move('b', 'left')?.grid, grid('row', [one('b', 0.7), one('a', 0.3)], ['a', 'b']))
  assert.equal(move('a', 'right')?.active, 'a', 'the page moved is the open one')
  assert.equal(move('a', 'left'), null, 'where it already is')
  assert.equal(move('b', 'right'), null, 'where it already is')

  // With more pages, a page alone in its line keeps its line's size as it moves to a line of its own.
  const three = grid('row', [one('a', 2), one('b'), one('c')])
  assert.deepEqual(planDrop({ grids: [three], page: 'a', dragged: 'a', target: { kind: 'side', agent: 'c', side: 'right' } })?.grid, grid('row', [one('b'), one('c'), one('a', 2)], ['a', 'b', 'c']))
  // A page leaving a column of two leaves the other the whole column.
  const column = grid('row', [line(['a', 'b']), one('c')])
  assert.deepEqual(shape(planDrop({ grids: [column], page: 'a', dragged: 'b', target: { kind: 'side', agent: 'c', side: 'right' } })?.grid), { axis: 'row', lines: [['a'], ['c'], ['b']] })
  assert.deepEqual(shape(planDrop({ grids: [column], page: 'a', dragged: 'a', target: { kind: 'side', agent: 'c', side: 'top' } })?.grid), { axis: 'row', lines: [['b'], ['a', 'c']] })
  assert.equal(planDrop({ grids: [column], page: 'a', dragged: 'c', target: { kind: 'side', agent: 'b', side: 'bottom' } }), null, 'three down')

  // Onto the middle of another page, the two swap places, each taking the other's room.
  assert.deepEqual(planDrop({ grids: [shown], page: 'a', dragged: 'a', target: { kind: 'replace', agent: 'b' } })?.grid, grid('row', [one('b', 0.3), one('a', 0.7)], ['a', 'b']))
  assert.equal(planDrop({ grids: [shown], page: 'a', dragged: 'a', target: { kind: 'replace', agent: 'a' } }), null, 'with itself')
})

test('Separate takes a page off the screen, the others stay, and the keyboard goes to the last of them to join', () => {
  const alive = () => true
  const three = grid('row', [one('a'), one('b'), one('c')], ['b', 'a', 'c'])
  assert.deepEqual(separate([three, sideBySide('d', 'e')], 'c', alive), {
    grids: [grid('row', [one('a'), one('b')], ['b', 'a']), sideBySide('d', 'e')],
    show: 'a',
  })
  // Of two, the other shows alone.
  assert.deepEqual(separate([sideBySide('a', 'b'), sideBySide('d', 'e')], 'b', alive), { grids: [sideBySide('d', 'e')], show: 'a' })
  assert.deepEqual(separate([sideBySide('a', 'b')], 'a', alive), { grids: [], show: 'b' })
  // The last to join has left the list: the one before it.
  assert.equal(separate([three], 'b', (agent) => agent !== 'c')?.show, 'a')
  assert.equal(separate([three], 'x', alive), null, 'an agent shown alone')
})

test('an agent that ends leaves the others on the screen', () => {
  assert.deepEqual(afterEnd([sideBySide('a', 'b'), sideBySide('c', 'd')], 'b'), { grids: [sideBySide('c', 'd')], partner: 'a' })
  assert.deepEqual(afterEnd([sideBySide('a', 'b', 'c')], 'b'), { grids: [sideBySide('a', 'c')], partner: 'c' })
  assert.deepEqual(afterEnd([sideBySide('c', 'd')], 'b'), { grids: [sideBySide('c', 'd')], partner: null })
})

test('a divider shares the room between the pages beside it, each keeping its smallest size', () => {
  const two = sideBySide('a', 'b')
  const [between] = dividersOf(two)
  assert.deepEqual(shares(resized(two, between!, 405, 1010)), [0.4, 0.6])
  assert.deepEqual(shares(resized(two, between!, 200, 1010)), [0.3, 0.7], '300 of the 1000 pixels the two share')
  assert.deepEqual(shares(resized(two, between!, 990, 1010)), [0.7, 0.3])
  assert.deepEqual(shares(resized(two, between!, 100, 500)), [0.5, 0.5], 'too little room for two shares it evenly')
  assert.deepEqual(shares(nudged(two, between!, 0.05, 1010)), [0.55, 0.45])
  // Only the two beside it change, and a double-click evens all it stands between.
  const three = grid('row', [one('a', 0.2), one('b', 0.5), one('c', 0.3)])
  const [, second] = dividersOf(three)
  assert.deepEqual(shares(resized(three, second!, 1615, 2020)), [0.2, 0.6, 0.2])
  assert.deepEqual(shares(evened(three, second!)), [0.333, 0.333, 0.333])
  // A divider within a line moves only that line's pages, with the smallest room down.
  const four = grid('row', [line(['a', 'c']), line(['b', 'd'])])
  const inner = dividersOf(four).find((divider) => divider.line === 1)!
  const moved = resized(four, inner, 100, 610)
  assert.deepEqual(moved.lines[0], four.lines[0])
  assert.deepEqual(moved.lines[1]?.cells.map((cell) => round(cell.size)), [0.367, 0.633])
})

test('a grid whose agent left the list loses it once the user leaves it', () => {
  const grids = [sideBySide('a', 'b'), sideBySide('c', 'd', 'e')]
  const listed = (agent: string) => agent !== 'b' && agent !== 'd'
  assert.deepEqual(pruneGrids(grids, listed, null), [sideBySide('c', 'e')])
  assert.deepEqual(pruneGrids(grids, listed, grids[0]!), [grids[0], sideBySide('c', 'e')], 'the grid on screen stays')
  assert.equal(pruneGrids(grids, () => true, null), grids, 'nothing to prune keeps the same list')
})

test('only well-formed grids are read back from disk, and pairs saved before come back as grids', () => {
  assert.deepEqual(saneGrids(undefined), [])
  assert.deepEqual(saneGrids({ axis: 'row' }), [])
  const good = grid('row', [line(['a', 'b']), one('c', 2)], ['c', 'a', 'b'])
  assert.deepEqual(
    saneGrids([
      good,
      grid('row', [one('d'), one('d')]),
      { axis: 'diagonal', lines: [one('e'), one('f')], joined: ['e', 'f'] },
      grid('row', [one('a'), one('g')]),
      grid('row', [one('h'), one('i'), one('j'), one('k')]),
      grid('column', [one('l'), one('m'), one('n')]),
      { axis: 'column', lines: [{ size: -1, cells: [{ agent: 'o', size: 'big' }] }, one('p')], joined: ['nobody', 'p'] },
      grid('row', [line(['q', 'r'])]),
      grid('row', [one('s')]),
      'x',
    ]),
    [good, grid('column', [one('o'), one('p')], ['p', 'o']), stacked('q', 'r')],
  )
  assert.deepEqual(
    gridsFromPairs([
      { first: 'a', second: 'b', axis: 'row', share: 0.3, anchor: 'b' },
      { first: 'c', second: 'c', axis: 'row', share: 0.5, anchor: 'c' },
      { first: 'd', second: 'e', axis: 'column', share: -3, anchor: 'd' },
      { first: 'f', second: 'g', axis: 'diagonal', share: 0.5, anchor: 'f' },
    ]),
    [grid('row', [one('a', 0.3), one('b', 0.7)], ['b', 'a']), grid('column', [one('d', 0.1), one('e', 0.9)], ['d', 'e'])],
  )
  assert.deepEqual(gridsFromPairs('x'), [])
})

test('the menu draws a grid as one item where its first agent stands', () => {
  const ids = ['a', 'b', 'c', 'd', 'e', 'f']
  const shown = grid('row', [one('d'), line(['b', 'f'])])
  assert.deepEqual(menuItems(ids, [shown]), [
    { kind: 'one', id: 'a' },
    { kind: 'grid', grid: shown, ids: ['d', 'b', 'f'] },
    { kind: 'one', id: 'c' },
    { kind: 'one', id: 'e' },
  ])
  // An agent the row does not have is left out of the item, and a grid with one agent in the row is drawn as that agent.
  assert.deepEqual(menuItems(['a', 'b', 'd'], [shown]), [
    { kind: 'one', id: 'a' },
    { kind: 'grid', grid: shown, ids: ['d', 'b'] },
  ])
  assert.deepEqual(menuItems(['a', 'b'], [sideBySide('b', 'z')]), [
    { kind: 'one', id: 'a' },
    { kind: 'one', id: 'b' },
  ])
  assert.deepEqual(
    partnersIn(menuItems(ids, [shown])),
    new Map([
      ['d', ['b', 'f']],
      ['b', ['d', 'f']],
      ['f', ['d', 'b']],
    ]),
  )
})

const hobkinSummary = (id: string, engine: HobkinSummary['engine']): HobkinSummary => ({
  id,
  title: `Agent ${id}`,
  cwd: '/tmp/project',
  engine,
  state: 'waiting',
  turns: 1,
  run: null,
  last: { status: 'completed', said: 'Done.', at: '2026-12-24T20:00:00.000Z' },
  waiting: { since: '2026-12-24T20:00:00.000Z', seen: true },
  createdAt: '2026-12-24T19:00:00.000Z',
})

test('watchGrids keeps grouped Claude and other durable agents across restart until the live snapshot arrives', (t) => {
  const prevHost = hostStore.getState()
  const prevGrids = useGrids.getState().grids
  const prevView = useView.getState()
  let stop: (() => void) | null = null
  t.after(() => {
    stop?.()
    hostStore.setState(prevHost, true)
    useGrids.setState({ grids: prevGrids })
    useView.setState(prevView, true)
  })

  const grouped = grid('row', [one('hobkin:1111aaaa'), one('hobkin:2222bbbb'), one('hobkin:3333cccc')])
  const stale = sideBySide('hobkin:deadbeef', 'hobkin:cafebabe')
  hostStore.setState({ ...initialHostState, link: 'connecting', home: null, snapshotReady: false }, true)
  useView.setState({ screen: 'work', openAgent: null })
  useGrids.setState({ grids: [grouped, stale] })

  stop = watchGrids()
  // While connecting (even before hello gives a home in a browser tab), saved grids must not be wiped against sample data.
  assert.deepEqual(useGrids.getState().grids, [grouped, stale])

  // Restart: host accepts the socket while HomeOwner is still opening and sends sync.full() with an empty snapshot.
  hostStore.setState((state) => applyHostMessage(state, {
    type: 'hello',
    protocol: 1,
    home: '/tmp/hobkin-home',
    model: 'live',
    owner: { state: 'opening' },
    signIn: { status: 'signed-in' },
    models: null,
    viewState: null,
  }), true)
  hostStore.setState((state) => applyHostMessage(state, {
    type: 'state',
    rev: 0,
    reset: true,
    set: {},
    messages: [{ op: 'reset', messages: [] }],
    owner: { state: 'opening' },
    signIn: { status: 'signed-in' },
  }), true)
  assert.deepEqual(useGrids.getState().grids, [grouped, stale], 'empty opening snapshot must not wipe saved grids')

  // Restart lock contention: temporary failed owner state with empty snapshot also must not wipe saved grids.
  hostStore.setState((state) => applyHostMessage(state, {
    type: 'state',
    rev: 1,
    reset: true,
    set: {},
    owner: { state: 'failed', message: 'Another process holds this home.' },
  }), true)
  assert.deepEqual(useGrids.getState().grids, [grouped, stale], 'failed startup snapshot must not wipe saved grids')

  // Live connected snapshot arrives with the grouped Custom and Claude Code durable hobkins; genuinely ended grids prune.
  const hobkins: HobkinSummary[] = [
    hobkinSummary('1111aaaa', { kind: 'pi', model: 'google-ai-ultra/gemini-4-neon', effort: 'high', tier: null }),
    hobkinSummary('2222bbbb', { kind: 'claude', model: 'opus', effort: 'high' }),
    hobkinSummary('3333cccc', { kind: 'claude', model: 'sonnet', effort: 'medium' }),
  ]
  hostStore.setState((state) => applyHostMessage(state, {
    type: 'state',
    rev: 2,
    reset: true,
    set: { connection: 'connected', hobkins, runs: [] },
    owner: { state: 'live', limits: { images: 4, imageBytes: 5_000_000 } },
  }), true)
  assert.deepEqual(useGrids.getState().grids, [grouped], 'surviving grouped agents stay and ended grids prune once live')

  // Subsequent host restart while window stays open: disconnect -> opening empty reset -> live connected again.
  hostStore.setState((state) => applyLink(state, 'lost'), true)
  hostStore.setState((state) => applyHostMessage(state, {
    type: 'hello',
    protocol: 1,
    home: '/tmp/hobkin-home',
    model: 'live',
    owner: { state: 'opening' },
    signIn: { status: 'signed-in' },
    models: null,
    viewState: null,
  }), true)
  hostStore.setState((state) => applyHostMessage(state, {
    type: 'state',
    rev: 0,
    reset: true,
    set: {},
    owner: { state: 'opening' },
  }), true)
  assert.deepEqual(useGrids.getState().grids, [grouped], 'reconnect opening snapshot must not wipe grouped agents')

  hostStore.setState((state) => applyHostMessage(state, {
    type: 'state',
    rev: 1,
    reset: true,
    set: { connection: 'connected', hobkins, runs: [] },
    owner: { state: 'live', limits: { images: 4, imageBytes: 5_000_000 } },
  }), true)
  assert.deepEqual(useGrids.getState().grids, [grouped], 'grouped agents remain after host restart finishes')
})
