import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { WorkGoal } from '#shared/protocol/work.ts'
import { goalRowsOf } from '../src/features/project/goals.ts'

// 080-project-goals: a project's goals on its page.
const PLANNER = 'a1b2c3d4'

const goal = (id: string, phase: WorkGoal['phase'], tasks: WorkGoal['tasks'], more: Partial<WorkGoal> = {}): WorkGoal => ({
  id,
  words: 'Plan a paid option to monetize the application.',
  state: phase === 'paused' ? 'paused' : 'active',
  phase,
  hobkin: PLANNER,
  tasks,
  at: '2026-11-28T12:00:00.000Z',
  ...more,
})
const waitingForYou = { id: PLANNER, state: 'waiting' as const, waiting: { since: '2026-11-28T12:05:00.000Z', seen: false } }

test('each goal reads where it stands, with its tasks counted', () => {
  const goals = [
    goal('a00001', 'planning', { total: 0, finished: 0, working: 0 }, { words: 'Plan a paid option.\nKeep a free one.' }),
    goal('a00002', 'building', { total: 3, finished: 1, working: 1 }),
    goal('a00003', 'done', { total: 2, finished: 2, working: 0 }),
    goal('a00004', 'paused', { total: 3, finished: 1, working: 0 }),
  ]

  const rows = goalRowsOf(goals, [waitingForYou])

  assert.deepEqual(rows.map(({ standing }) => standing), [
    'Planning with you · your turn',
    'Building · 1 of 3 tasks finished, 1 running',
    'Done · 2 tasks finished',
    'Paused · 1 of 3 tasks finished',
  ])
  assert.deepEqual(rows.map(({ progress }) => progress), [null, 1 / 3, 1, 1 / 3])
  assert.deepEqual(rows.map(({ pausable, resumable }) => [pausable, resumable]), [[true, false], [true, false], [false, false], [false, true]])
  assert.deepEqual([rows[0]!.title, rows[0]!.rest], ['Plan a paid option.', 'Keep a free one.'])
  assert.deepEqual([rows[1]!.title, rows[1]!.rest], ['Plan a paid option to monetize the application.', null])
})

test('bounded goal card observations agree with GoalCardDisplay', () => {
  for (let total = 0; total <= 2; total++) {
    for (let finished = 0; finished <= total; finished++) {
      for (const linked of [false, true]) {
        for (const present of [false, true]) {
          for (const busy of [false, true]) {
            const phase = total === 0 ? 'planning' : finished === total ? 'done' : 'building'
            const observation = goal('a00001', phase, { total, finished, working: 0 }, { hobkin: linked ? PLANNER : null })
            const planners = [{
              id: present ? PLANNER : 'other',
              state: busy ? 'working' as const : 'waiting' as const,
              waiting: null,
            }]

            const [row] = goalRowsOf([observation], planners)

            assert.ok(row)
            assert.equal(row.progress, total === 0 ? null : finished / total)
            assert.equal(row.talk, !linked ? null : !present ? 'ended' : busy ? 'working' : 'your-turn')
          }
        }
      }
    }
  }
})

test("a goal's conversation says whose turn it is, and when it is gone", () => {
  const planning = goal('a00001', 'planning', { total: 0, finished: 0, working: 0 })
  const standing = (hobkins: Parameters<typeof goalRowsOf>[1]) => goalRowsOf([planning], hobkins)[0]!.standing

  assert.equal(standing([{ id: PLANNER, state: 'working', waiting: null }]), 'Planning with you · it is working on it')
  assert.equal(standing([{ ...waitingForYou, waiting: { ...waitingForYou.waiting, seen: true } }]), 'Planning with you · your turn')
  assert.equal(standing([]), 'Planning with you · its conversation has ended')
  assert.equal(goalRowsOf([{ ...planning, hobkin: null }], [])[0]!.talk, null)
  assert.equal(goalRowsOf([goal('a00002', 'paused', { total: 0, finished: 0, working: 0 })], [])[0]!.standing, 'Paused before its tasks were filed')
})
