import assert from 'node:assert/strict'
import { test } from 'node:test'
import { centeredOn, dragged, fadesOf, followedAgent, leastHeight, listHeight, mostRows, MOST_ROWS, ROW, rowsInView, rowTop, stepped, tallest, viewHeight, type DockShape } from '../src/app/dock-rows.ts'

/** The dock's list as the user walks it: what Up and Down select, where the list scrolls, and which rows it mounts. */
function walk(shape: DockShape) {
  const count = shape.durable + shape.others
  const visits: number[] = []
  const look = (at: number) => {
    const top = centeredOn(shape, at)
    const rows = rowsInView(shape, top, at)
    assert.ok(rows.length <= mostRows(shape), `${rows.length} rows mounted at ${at}`)
    assert.ok(rows.includes(at), `the selected row ${at} is mounted`)
    // The selected row is wholly in view, and every row whose middle is in view is mounted.
    assert.ok(rowTop(shape, at) >= top && rowTop(shape, at) + shape.row <= top + viewHeight(shape), `row ${at} is in view`)
    for (let index = 0; index < count; index++) {
      const middle = rowTop(shape, index) + shape.row / 2
      if (middle > top && middle < top + viewHeight(shape)) assert.ok(rows.includes(index), `row ${index} in view at ${at} is mounted`)
    }
    visits.push(at)
  }
  // Down from an empty message enters the list on its first agent, and Down walks on until the last.
  let at = 0
  look(at)
  for (let next = stepped(at, 'ArrowDown', count); next !== 'input' && next !== at; next = stepped(at, 'ArrowDown', count)) {
    at = next
    look(at)
  }
  // Up walks back to the first agent, and from there leaves for the input.
  for (let next = stepped(at, 'ArrowUp', count); next !== 'input'; next = stepped(at, 'ArrowUp', count)) {
    at = next
    look(at)
  }
  return visits
}

test('100 agents mount six rows and the keys walk all of them', () => {
  for (const shape of [
    { durable: 0, others: 100, row: ROW, tall: 0 },
    { durable: 12, others: 88, row: ROW, tall: 0 },
  ]) {
    assert.equal(mostRows(shape), MOST_ROWS)
    const all = Array.from({ length: 100 }, (_, index) => index)
    assert.deepEqual(walk(shape), [...all, ...all.toReversed().slice(1)])
    // Scrolled away from the selected agent, the list still mounts it, and still six rows in all.
    const end = centeredOn(shape, 99)
    const rows = rowsInView(shape, end, 0)
    assert.equal(rows.length, MOST_ROWS)
    assert.equal(rows[0], 0)
    assert.ok(rows.includes(99))
  }
  // A short list mounts every row.
  assert.deepEqual(rowsInView({ durable: 1, others: 2, row: ROW, tall: 0 }, 0, null), [0, 1, 2])
})

test('dragged taller, the list shows more agents, and mounts one more row for each row it grew by', () => {
  const window = 1518
  const usual: DockShape = { durable: 12, others: 88, row: ROW, tall: 0 }
  const taller: DockShape = { ...usual, tall: dragged(usual, window, 607) }
  assert.equal(viewHeight(taller), 607)
  assert.equal(mostRows(taller), MOST_ROWS + 9)
  assert.equal(walk(taller).length, 199)
  // A drag can leave room after the last agent without adding scroll or fades.
  const few: DockShape = { ...taller, durable: 3, others: 4 }
  assert.equal(viewHeight(few), 607)
  assert.equal(centeredOn(few, 6), 0)
  assert.equal(walk(few).length, 13)
  assert.deepEqual(fadesOf(few, 0), { above: 0, below: 0 })
  // Dragged taller while scrolled to its end, the list has less left to scroll: with all of it in view, nothing is above.
  assert.deepEqual(fadesOf(few, 120), { above: 0, below: 0 })
})

test('the list is never shorter than its four rows, nor taller than 40% of the window', () => {
  const both: DockShape = { durable: 12, others: 88, row: ROW, tall: 0 }
  // Four rows, with the header and the line of the groups that show: what the list was before it could be dragged.
  assert.equal(leastHeight({ ...both, others: 0 }), 188)
  assert.equal(leastHeight({ ...both, durable: 0 }), 212)
  assert.equal(leastHeight(both), 225)
  assert.equal(viewHeight(both), 225)
  assert.equal(tallest(1518), 607)

  assert.equal(dragged(both, 1518, 400), 400)
  assert.equal(dragged(both, 1518, 2000), 607)
  assert.equal(dragged(both, 1518, 40), 225)
  // A window so short that 40% of it is under four rows keeps the four rows.
  assert.equal(dragged(both, 500, 400), 225)
  // A height left by the window when it was taller gives way to the window it is in now.
  assert.equal(viewHeight({ ...both, tall: Math.min(607, tallest(900)) }), 360)
})

test("the fades at the list's edges follow its own sizes and how far it is scrolled", () => {
  const twoAgents: DockShape = { durable: 2, others: 0, row: ROW, tall: 0 }
  const twelveAgents: DockShape = { durable: 2, others: 10, row: ROW, tall: 0 }
  const inTheMiddle = centeredOn(twelveAgents, 6)
  const atTheEnd = centeredOn(twelveAgents, 11)

  // Without a drag handle, a short list stays compact even with a saved height.
  assert.equal(viewHeight({ ...twoAgents, tall: 607 }), listHeight(twoAgents))
  // Two agents fit, so the list goes on nowhere, wherever a row still arriving or leaving is drawn.
  assert.deepEqual(fadesOf(twoAgents, 0), { above: 0, below: 0 })

  assert.deepEqual(fadesOf(twelveAgents, 0), { above: 0, below: 30 })
  assert.deepEqual(fadesOf(twelveAgents, inTheMiddle), { above: 30, below: 30 })
  assert.deepEqual(fadesOf(twelveAgents, atTheEnd), { above: 30, below: 0 })
  // A few pixels off an end hide a few pixels, not most of the first or last agent.
  assert.deepEqual(fadesOf(twelveAgents, 7), { above: 7, below: 30 })
  assert.deepEqual(fadesOf(twelveAgents, atTheEnd - 7), { above: 30, below: 7 })
  assert.deepEqual(fadesOf(twelveAgents, 1), { above: 0, below: 30 })
})

test('an agent opened before the list has it is followed once the list has it, and only then', () => {
  const listed = (...ids: string[]) => ids.map((id) => ({ id }))
  // The view opens the new Hobkin at once; the list that the dock reads has it up to 200 ms later.
  const opened = followedAgent(true, 'new', listed('a', 'b'))
  const arrived = followedAgent(true, 'new', listed('a', 'b', 'new'))
  assert.equal(opened, null)
  assert.equal(arrived, 'new')
  // The list moving it to another place is not a reason to follow it again.
  assert.equal(followedAgent(true, 'new', listed('new', 'a', 'b')), arrived)
  // Off the agent's screen the dock follows nothing.
  assert.equal(followedAgent(false, 'new', listed('new')), null)
})
