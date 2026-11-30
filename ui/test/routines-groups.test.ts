import assert from 'node:assert/strict'
import { test } from 'node:test'
import { groupExpanded, groupOf } from '../src/features/routines/groups.ts'
import { factsOf, listOrder } from '../src/features/routines/rules.ts'
import { prepareRoutines } from '../src/features/routines/prepare.ts'
import { buildSample } from '../src/features/routines/sample.ts'

const NOW = Date.parse('2026-11-10T14:04:00-05:00')
const ZONE = 'America/Toronto'
const data = buildSample(NOW, ZONE)
const base = data.routines[0]!
const weekly = { ...base, id: 'weekly', cadence: 'weekly' as const, weekday: 5, at: '09:00', window: undefined }
const monthly = { ...base, id: 'monthly', cadence: 'monthly' as const, day: 30, at: '09:00', window: undefined }
const fixture = { ...data, routines: [weekly, monthly], running: {}, logs: {} }

test('weekly and monthly groups follow actual occurrences in the rolling window', () => {
  const prepared = prepareRoutines(fixture, NOW, ZONE, 0)
  for (const facts of prepared.facts) assert.equal(groupExpanded([facts], prepared.day.marks), false)
  const dueData = { ...fixture, routines: [{ ...weekly, weekday: 2, at: '16:00' }, { ...monthly, day: 10, at: '16:00' }] }
  const due = prepareRoutines(dueData, NOW, ZONE, 0)
  for (const facts of due.facts) assert.equal(groupExpanded([facts], due.day.marks), true)
})

test('a due mark, recent run or running routine keeps its group visible', () => {
  const facts = factsOf(fixture, NOW)
  for (const kind of ['due', 'ran', 'band'] as const) {
    assert.equal(groupExpanded(facts, [{ routineId: 'weekly', kind }]), true)
  }
  assert.equal(groupExpanded([{ ...facts[0]!, state: 'running' }], []), true)
  assert.equal(groupExpanded(facts, [{ routineId: 'other', kind: 'due' }]), false)
})

test('explicit expansion survives refreshed facts and a changing view window', () => {
  const facts = factsOf(fixture, NOW)
  assert.equal(groupExpanded(facts, [], true), true)
  assert.equal(groupExpanded(factsOf(fixture, NOW + 60_000), [], true), true)
  assert.equal(groupExpanded(facts, [{ routineId: 'weekly', kind: 'due' }], false), false)
})

test('group disclosure follows all six GroupDisclosure states', () => {
  const facts = factsOf(fixture, NOW)
  const check = (expand: typeof groupExpanded) => {
    for (const choice of [undefined, true, false]) {
      for (const active of [false, true]) {
        const marks = active ? [{ routineId: 'weekly', kind: 'due' as const }] : []
        assert.equal(expand(facts, marks, choice), choice === undefined ? active : choice)
      }
    }
  }
  check(groupExpanded)
  assert.throws(() => check((group, marks) => groupExpanded(group, marks)), assert.AssertionError)
})

test('display grouping matches every bounded WeekdayGrouping input', () => {
  const check = (project: typeof groupOf) => {
    for (let mask = 0; mask < 128; mask++) {
      const weekday = Array.from({ length: 7 }, (_, day) => day).filter(day => mask & (1 << day))
      for (const cadence of ['daily', 'weekly', 'monthly', 'once', 'annual'] as const) {
        const routine = { cadence, weekday }
        const expected = cadence === 'weekly' && mask === 62 ? 'daily' : cadence
        assert.equal(project(routine), expected)
        assert.equal(routine.cadence, cadence)
      }
    }
  }
  check(groupOf)
  assert.throws(() => check(({ cadence }) => cadence), assert.AssertionError)
})

test('a weekly routine that runs exactly Monday to Friday is listed, and walked, with the daily ones', () => {
  const weekdays = { ...weekly, id: 'weekdays', weekday: [1, 2, 3, 4, 5] }
  const shuffled = { ...weekly, id: 'shuffled', weekday: [5, 3, 1, 4, 2] }
  const daily = { ...base, id: 'daily', cadence: 'daily' as const }
  const others = [
    { ...weekly, id: 'friday' },
    { ...weekly, id: 'with-saturday', weekday: [1, 2, 3, 4, 5, 6] },
    { ...weekly, id: 'four', weekday: [1, 2, 3, 4] },
  ]

  assert.equal(groupOf(weekdays), 'daily')
  assert.equal(groupOf(shuffled), 'daily')
  assert.equal(groupOf(daily), 'daily')
  for (const routine of others) assert.equal(groupOf(routine), 'weekly', routine.id)
  assert.equal(groupOf(monthly), 'monthly')

  // The file stays in the weekly folder, and the keyboard's walk follows the groups.
  assert.equal(weekdays.cadence, 'weekly')
  const walk = listOrder(factsOf({ ...fixture, routines: [...others, weekdays, daily] }, NOW)).map(({ routine }) => routine.id)
  assert.deepEqual(walk.slice(0, 2).toSorted(), ['daily', 'weekdays'])
  assert.deepEqual(walk.slice(2).toSorted(), ['four', 'friday', 'with-saturday'])
})
