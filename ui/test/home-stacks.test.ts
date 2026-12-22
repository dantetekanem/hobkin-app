import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { BoardWidget } from 'hobkin/src/cli/widget-shapes.mjs'
import { balance, bandsOf, unitKey } from '../src/features/home/stacks.ts'

const board = (...widgets: [string, BoardWidget['size']][]) => widgets.map(([id, size]) => ({ id, kind: 'clock', size }) as BoardWidget)
const shape = (widgets: BoardWidget[]) => bandsOf(widgets).map((band) => band.kind === 'row' ? band.widgets.map(({ id }) => id).join(' ') : band.units.map((unit, at) => `${'LR'[band.sides[at]!]}:${unitKey(unit)}`))

test('halves stack in two columns, and what does not part in the middle keeps its row', () => {
  assert.deepEqual(shape(board(['stage', 'full'], ['today', 'half'], ['weather', 'third'], ['clock', 'sixth'], ['plans', 'half'], ['needs', 'half'], ['week', 'half'], ['projects', 'full'])), [
    'stage', ['L:today', 'R:weather+clock', 'L:plans', 'R:needs', 'L:week'], 'projects',
  ])
  assert.deepEqual(shape(board(['a', 'third'], ['b', 'third'], ['c', 'third'], ['d', 'half'], ['e', 'half'])), ['a b c', ['L:d', 'R:e']])
  assert.deepEqual(shape(board(['a', '40%'], ['b', '60%'], ['c', '50%'], ['d', '50%'])), ['a b', 'c d'], 'a width the user gave as a percentage stays as it is')
  assert.deepEqual(shape([]), [])
})

test('the columns end as near each other as they can, and a widget changes side only when that saves space', () => {
  // Today, the weather with the clock, subscriptions, needs you, YOLO mode, problems and this week, as they were on a real Home.
  const heights = [176, 160, 170, 370, 358, 110, 270]
  const sides = balance(heights, [0, 1, 0, 1, 0, 1, 0], 16)
  assert.deepEqual(sides, [0, 1, 1, 1, 0, 1, 0], 'only subscriptions changes side')
  const end = (side: number) => heights.reduce((sum, height, at) => sum + (sides[at] === side ? height + 16 : 0), 0)
  assert.ok(Math.abs(end(0) - end(1)) < 40)

  assert.deepEqual(balance([200, 200, 200, 200], [0, 1, 0, 1], 16), [0, 1, 0, 1], 'equal cards stay')
  assert.deepEqual(balance([200, 190, 200, 210], [0, 1, 0, 1], 16), [0, 1, 0, 1], 'and nearly equal ones')
  assert.deepEqual(balance([400, 100, 100, 100], [0, 1, 0, 1], 16), [0, 1, 1, 1], 'short ones stack beside a tall one')
  assert.deepEqual(balance([], [], 16), [])
  const many = Array.from({ length: 40 }, () => 100)
  assert.equal(balance(many, many.map((_, at) => (at % 2) as 0 | 1), 16).filter((side) => side === 1).length, 20, 'a long board is parted too')
})
