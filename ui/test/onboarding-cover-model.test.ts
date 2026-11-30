import assert from 'node:assert/strict'
import { test } from 'node:test'
import { emptyQueue, freshWait, onSheet, raise, WAIT_MS, timeLeft } from '../src/features/questions/queue.ts'

function compare(setup: boolean, tour: boolean, pending: boolean, visible: boolean) {
  assert.equal(visible, pending && !setup && !tour)
}

test('setup and tour jointly conceal the waiting sheet', () => {
  const question = { id: 'a', from: 'hobkin', question: 'Continue?', choices: [{ value: 'yes', label: 'Yes' }] }
  for (const setup of [false, true]) for (const tour of [false, true]) for (const pending of [false, true]) {
    const queue = pending ? raise(emptyQueue, question) : emptyQueue
    compare(setup, tour, pending, onSheet(queue, setup || tour) !== null)
    const fresh = freshWait({ ...queue, idleMs: pending ? 1000 : 0 })
    assert.deepEqual(fresh.waiting, queue.waiting)
    assert.equal(timeLeft(fresh), WAIT_MS)
  }
  assert.throws(() => compare(true, false, true, true))
})
