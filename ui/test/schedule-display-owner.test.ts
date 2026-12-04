import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AgentSchedule } from '#shared/protocol/schedules.ts'
import { placeOfAgent, schedulesIn } from '../src/features/schedules/schedules.ts'

const rows: AgentSchedule[] = [
  { id: 'main', owner: { kind: 'main' } },
  { id: 'run:a', owner: { kind: 'run', id: 'abcd1234' } },
  { id: 'hobkin:a', owner: { kind: 'hobkin', id: 'abcd1234' } },
  { id: 'run:b', owner: { kind: 'run', id: 'b' } },
  { id: 'missing' },
]
const pages = [['#main', 'main'], ['abcd1234', 'run:a'], ['hobkin:abcd1234', 'hobkin:a'], ['b', 'run:b']] as const

function trace(project: typeof schedulesIn) {
  for (const [from] of pages) {
    project(rows, placeOfAgent(from))
    for (const [to, expected] of pages) {
      assert.deepEqual(project(rows, placeOfAgent(to)).map(row => row.id), [expected])
    }
  }
}

test('each bounded page selection displays only its own snapshot row', () => trace(schedulesIn))
test('the model comparison rejects an unfiltered snapshot', () => {
  assert.throws(() => trace(rows => rows), assert.AssertionError)
})
