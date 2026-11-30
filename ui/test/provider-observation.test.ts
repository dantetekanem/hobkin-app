import assert from 'node:assert/strict'
import { test } from 'node:test'
import { reachSince, type Reach } from '../src/features/signin/connect.ts'

const ids = ['p1', 'p2']
const snapshots = [0, 1, 2, 3].flatMap((mask) => [false, true].map((ready) => ({
  connected: ids.filter((_, index) => mask & (1 << index)),
  ready,
})))

function checkObservation(before: Reach | null, snapshot: typeof snapshots[number]) {
  const models = {
    providers: ids.map((id) => ({ id, name: id, connected: snapshot.connected.includes(id) })),
    models: [],
  }
  const actual = reachSince(before, models, snapshot.ready)
  const expected = {
    connected: before ? snapshot.connected.filter((id) => !before.connected.has(id)) : [],
    ready: before !== null && !before.ready && snapshot.ready,
  }
  assert.deepEqual([...actual.seen.connected], snapshot.connected)
  assert.equal(actual.seen.ready, snapshot.ready)
  return { actual: { connected: actual.connected.map(({ id }) => id), ready: actual.ready }, expected }
}

test('provider observations match every bounded model transition', () => {
  const prior = [null, ...snapshots.map(({ connected, ready }) => ({ connected: new Set(connected), ready }))]
  for (const before of prior) {
    for (const snapshot of snapshots) {
      const { actual, expected } = checkObservation(before, snapshot)
      assert.deepEqual(actual, expected)
    }
  }
})

test('provider observation rejects news on the initial snapshot', () => {
  const { actual } = checkObservation(null, { connected: ['p1'], ready: true })
  assert.throws(() => assert.deepEqual(actual, { connected: ['p1'], ready: true }), { name: 'AssertionError' })
})
