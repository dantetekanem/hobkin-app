import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dropCard, keepCard, type CardPicks } from '../src/features/onboarding/cards.ts'

const ids = ['1', '2', '3', '4', '5', '6']
const marks = [undefined, 'kept', 'dropped'] as const

function compare(rejectSixth = true) {
  for (let encoding = 0; encoding < 3 ** ids.length; encoding++) {
    const chosen: Record<string, 'kept' | 'dropped'> = {}
    ids.forEach((id, index) => {
      const mark = marks[Math.floor(encoding / 3 ** index) % 3]
      if (mark) chosen[id] = mark
    })
    const picks: CardPicks = { marks: chosen, changes: {} }
    const kept = ids.filter(id => picks.marks[id] === 'kept')
    if (kept.length === 6) continue
    for (const id of ids) {
      const full = !kept.includes(id) && kept.length === 5 && rejectSixth
      const expectedKeep = { ...picks.marks }
      if (kept.includes(id)) delete expectedKeep[id]
      else if (!full) expectedKeep[id] = 'kept'
      assert.deepEqual(keepCard(picks, id), { picks: { ...picks, marks: expectedKeep }, full })
      const expectedDrop = { ...picks.marks }
      if (expectedDrop[id] === 'dropped') delete expectedDrop[id]
      else expectedDrop[id] = 'dropped'
      assert.deepEqual(dropCard(picks, id), { ...picks, marks: expectedDrop })
    }
  }
}

test('card reducers agree with every bounded GoalCardMarks transition', () => compare())
test('comparison rejects a model that admits the sixth kept card', () => {
  assert.throws(() => compare(false), assert.AssertionError)
})
