import assert from 'node:assert/strict'
import { test } from 'node:test'
import { routinesFromHost } from '../src/features/routines/host-data.ts'

const scheduledSince = '2026-01-01T00:00:00Z'
const event = { id: 'one', label: 'Christmas', date: '12-25', daysBefore: 14, scheduledSince }
const row = {
  id: 'gifts', title: 'Gift occasions', timezone: 'UTC', enabled: false,
  harness: 'pi', model: null, effort: 'low', cwd: '/fictional', context: [],
  at: '08:00', cadence: 'annual', path: '/fictional/gifts.md', prompt: 'Fictional occasions.',
  events: [event, { ...event, id: 'two' }],
}

const decode = (value: unknown) => routinesFromHost({ schedules: [value] } as never)

test('annual detail receives distinct IDs and occasion fields from a fictional snapshot', () => {
  const { routines, errors } = decode(row)
  assert.deepEqual(errors, [])
  assert.deepEqual(routines[0]?.events, row.events)
  assert.equal(routines[0]?.at, '08:00')
  assert.equal(routines[0]?.timezone, 'UTC')
})

test('annual detail rejects malformed occasion data before drawing', () => {
  for (const invalid of [
    { ...row, events: [] },
    { ...row, at: ['08:00'] },
    { ...row, events: [{ ...event, daysBefore: '14' }] },
    { ...row, events: [{ ...event, scheduledSince: 'bad date' }] },
  ]) {
    const { routines, errors } = decode(invalid)
    assert.deepEqual(routines, [])
    assert.equal(errors.length, 1)
  }
})
