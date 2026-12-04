import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  afterEnd,
  clampShare,
  dropTarget,
  menuItems,
  nearestSide,
  paneRects,
  planDrop,
  prunePairs,
  sanePairs,
  separate,
  SMALLEST,
  type Pair,
} from '../src/app/pairs.ts'

const SCREEN = { left: 0, top: 0, width: 1000, height: 800 }
const pair = (first: string, second: string, more: Partial<Pair> = {}): Pair => ({ first, second, axis: 'row', share: 0.5, anchor: first, ...more })

test('the drop lands on the side nearest the pointer, and nowhere off the page or on its own page', () => {
  assert.equal(nearestSide({ x: 100, y: 400 }, SCREEN), 'left')
  assert.equal(nearestSide({ x: 900, y: 400 }, SCREEN), 'right')
  assert.equal(nearestSide({ x: 500, y: 60 }, SCREEN), 'top')
  assert.equal(nearestSide({ x: 500, y: 760 }, SCREEN), 'bottom')
  // Measured against the page's own proportions, so a wide page still has its top and bottom.
  assert.equal(nearestSide({ x: 200, y: 100 }, SCREEN), 'top')
  assert.equal(nearestSide({ x: 1100, y: 400 }, SCREEN), null, 'off the page')

  const alone = { screen: SCREEN, page: 'a', pair: null }
  assert.deepEqual(dropTarget({ ...alone, point: { x: 900, y: 400 }, dragged: 'b' }), { kind: 'side', side: 'right' })
  assert.equal(dropTarget({ ...alone, point: { x: 900, y: 400 }, dragged: 'a' }), null, 'an agent on its own page')
  assert.equal(dropTarget({ ...alone, point: { x: -10, y: 400 }, dragged: 'b' }), null, 'off the page')
})

test('the pages of a pair share the room with a gap between them', () => {
  const row = paneRects({ left: 0, top: 0, width: 1010, height: 800 }, pair('a', 'b'))
  assert.deepEqual(row, { first: { left: 0, top: 0, width: 500, height: 800 }, second: { left: 510, top: 0, width: 500, height: 800 } })
  const column = paneRects({ left: 20, top: 0, width: 1000, height: 810 }, pair('a', 'b', { axis: 'column', share: 0.25 }))
  assert.deepEqual(column, { first: { left: 20, top: 0, width: 1000, height: 200 }, second: { left: 20, top: 210, width: 1000, height: 600 } })

  // An agent from outside the pair takes the place of the page under the pointer, the gap going to the nearer one.
  const shown = { screen: SCREEN, page: 'a', pair: pair('a', 'b') }
  assert.deepEqual(dropTarget({ ...shown, point: { x: 200, y: 400 }, dragged: 'c' }), { kind: 'replace', agent: 'a' })
  assert.deepEqual(dropTarget({ ...shown, point: { x: 800, y: 400 }, dragged: 'c' }), { kind: 'replace', agent: 'b' })
  assert.deepEqual(dropTarget({ ...shown, point: { x: 499, y: 400 }, dragged: 'c' }), { kind: 'replace', agent: 'a' })
  // One of the pair takes a side of the whole screen.
  assert.deepEqual(dropTarget({ ...shown, point: { x: 500, y: 760 }, dragged: 'b' }), { kind: 'side', side: 'bottom' })
})

test('an agent dropped on a side of a page alone joins it there, with half of the room', () => {
  const cases = [
    ['left', { first: 'b', second: 'a', axis: 'row' }],
    ['right', { first: 'a', second: 'b', axis: 'row' }],
    ['top', { first: 'b', second: 'a', axis: 'column' }],
    ['bottom', { first: 'a', second: 'b', axis: 'column' }],
  ] as const
  for (const [side, made] of cases) {
    const plan = planDrop({ pairs: [], page: 'a', dragged: 'b', target: { kind: 'side', side } })
    assert.deepEqual(plan, { pairs: [{ ...made, share: 0.5, anchor: 'a' }], pair: { ...made, share: 0.5, anchor: 'a' }, active: 'b' }, side)
  }
  // An agent in another pair leaves it, and that pair comes apart. Pairs elsewhere stay.
  const plan = planDrop({ pairs: [pair('b', 'c'), pair('d', 'e')], page: 'a', dragged: 'b', target: { kind: 'side', side: 'right' } })
  assert.deepEqual(plan?.pairs, [pair('d', 'e'), pair('a', 'b')])
  assert.equal(planDrop({ pairs: [], page: 'a', dragged: 'a', target: { kind: 'side', side: 'right' } }), null, 'on its own page')
})

test('an agent dropped on one page of a pair takes its place and leaves its own pair', () => {
  const shown = pair('a', 'b', { share: 0.4 })
  const right = planDrop({ pairs: [shown, pair('c', 'd')], page: 'a', dragged: 'c', target: { kind: 'replace', agent: 'b' } })
  assert.deepEqual(right, { pairs: [pair('a', 'c', { share: 0.4 })], pair: pair('a', 'c', { share: 0.4 }), active: 'c' })
  // The page that was open before the pair formed is replaced: Separate then goes back to the one that stays.
  const left = planDrop({ pairs: [shown], page: 'b', dragged: 'c', target: { kind: 'replace', agent: 'a' } })
  assert.deepEqual(left?.pair, pair('c', 'b', { share: 0.4, anchor: 'b' }))
  assert.equal(planDrop({ pairs: [shown], page: 'a', dragged: 'b', target: { kind: 'replace', agent: 'a' } }), null, 'one of the pair replacing the other')
  assert.equal(planDrop({ pairs: [shown], page: 'a', dragged: 'c', target: { kind: 'side', side: 'left' } }), null, 'a third one takes a place, not a side')
})

test('a page of the pair dragged to another side moves there and keeps its size', () => {
  const shown = pair('a', 'b', { share: 0.3 })
  const move = (dragged: string, side: 'left' | 'right' | 'top' | 'bottom') => planDrop({ pairs: [shown], page: 'b', dragged, target: { kind: 'side', side } })
  assert.deepEqual(move('a', 'right')?.pair, { first: 'b', second: 'a', axis: 'row', share: 0.7, anchor: 'a' })
  assert.deepEqual(move('a', 'bottom')?.pair, { first: 'b', second: 'a', axis: 'column', share: 0.7, anchor: 'a' })
  assert.deepEqual(move('a', 'top')?.pair, { first: 'a', second: 'b', axis: 'column', share: 0.3, anchor: 'a' })
  assert.deepEqual(move('b', 'left')?.pair, { first: 'b', second: 'a', axis: 'row', share: 0.7, anchor: 'a' })
  assert.equal(move('a', 'right')?.active, 'a', 'the page moved is the open one')
  assert.equal(move('a', 'left'), null, 'where it already is')
  assert.equal(move('b', 'right'), null, 'where it already is')
})

test('Separate goes back to the page open before the pair formed', () => {
  const pairs = [pair('b', 'a', { anchor: 'a' }), pair('c', 'd')]
  const alive = () => true
  assert.deepEqual(separate(pairs, 'b', alive), { pairs: [pair('c', 'd')], show: 'a' })
  assert.deepEqual(separate(pairs, 'a', alive), { pairs: [pair('c', 'd')], show: 'a' })
  // That agent has gone: the other one stays on screen.
  assert.deepEqual(separate(pairs, 'b', (id) => id !== 'a'), { pairs: [pair('c', 'd')], show: 'b' })
  assert.equal(separate(pairs, 'e', alive), null, 'an agent shown alone')
  assert.equal(separate(pairs, null, alive), null)
})

test('an agent that ends leaves its partner alone', () => {
  assert.deepEqual(afterEnd([pair('a', 'b'), pair('c', 'd')], 'b'), { pairs: [pair('c', 'd')], partner: 'a' })
  assert.deepEqual(afterEnd([pair('c', 'd')], 'b'), { pairs: [pair('c', 'd')], partner: null })
})

test('a share keeps both pages at least their smallest size', () => {
  const room = 1000
  const least = SMALLEST.row / (room - 10)
  assert.equal(clampShare(0.5, room, 'row'), 0.5)
  assert.equal(clampShare(0.1, room, 'row'), least)
  assert.equal(clampShare(0.95, room, 'row'), 1 - least)
  assert.equal(clampShare(0.2, 700, 'column'), SMALLEST.column / 690)
  assert.equal(clampShare(0.2, 500, 'row'), 0.5, 'too little room for two shares it evenly')
  assert.equal(clampShare(Number.NaN, room, 'row'), 0.5)
})

test('a pair whose agent left the list comes apart once the user leaves it', () => {
  const pairs = [pair('a', 'b'), pair('c', 'd')]
  const listed = (id: string) => id !== 'b'
  assert.deepEqual(prunePairs(pairs, listed, null), [pair('c', 'd')])
  assert.deepEqual(prunePairs(pairs, listed, pairs[0]!), pairs, 'the pair on screen stays')
  assert.equal(prunePairs(pairs, () => true, null), pairs, 'nothing to prune keeps the same list')
})

test('only well-formed pairs are read back from disk', () => {
  assert.deepEqual(sanePairs(undefined), [])
  assert.deepEqual(sanePairs({ first: 'a' }), [])
  assert.deepEqual(
    sanePairs([
      pair('a', 'b'),
      { first: 'c', second: 'c', axis: 'row', share: 0.5, anchor: 'c' },
      { first: 'd', second: 'e', axis: 'diagonal', share: 0.5, anchor: 'd' },
      { first: 'f', second: 'g', axis: 'column', share: 7, anchor: 'nobody' },
      pair('a', 'h'),
      'x',
    ]),
    [pair('a', 'b'), { first: 'f', second: 'g', axis: 'column', share: 0.9, anchor: 'f' }],
  )
})

test('the menu draws a pair as one item where its first agent stands', () => {
  const ids = ['a', 'b', 'c', 'd', 'e']
  assert.deepEqual(menuItems(ids, [pair('d', 'b')]), [
    { kind: 'one', id: 'a' },
    { kind: 'pair', pair: pair('d', 'b'), ids: ['d', 'b'] },
    { kind: 'one', id: 'c' },
    { kind: 'one', id: 'e' },
  ])
  // A pair with an agent not in the row is drawn as its agents alone.
  assert.deepEqual(menuItems(['a', 'b'], [pair('b', 'z')]), [
    { kind: 'one', id: 'a' },
    { kind: 'one', id: 'b' },
  ])
})
