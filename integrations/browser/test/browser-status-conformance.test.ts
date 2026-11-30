import assert from 'node:assert/strict'
import test from 'node:test'
import type { BrowserState } from '../protocol.ts'
import { browserCard } from '../window/model.ts'

type Status = BrowserState['engine']['state']
const statuses: Status[] = ['unknown', 'missing', 'installing', 'ready', 'failed']
const notes = [null, 'message']
const observations = statuses.flatMap(state => notes.map(note => ({ state, note })))

// BrowserStatusDisplay: Observe permits every next observation from every prior observation.
// Progress and Failure project the note exclusively into their matching status.
function allowed(state: Status, note: string | null, card: { progress: string | null; failure: string | null }) {
  return card.progress === (state === 'installing' ? note : null)
    && card.failure === (state === 'failed' ? note : null)
}

function display(observation: typeof observations[number]) {
  return browserCard({ engine: { ...observation, version: null, chrome: null }, sessions: [] }, 0)
}

test('all modeled observation pairs preserve the status message projection', () => {
  for (const before of observations) {
    assert.ok(allowed(before.state, before.note, display(before)))
    for (const after of observations) {
      assert.ok(allowed(after.state, after.note, display(after)), `${before.state} -> ${after.state}`)
    }
  }
})

test('the model comparison rejects a stale failure message after a ready observation', () => {
  const failed = display({ state: 'failed', note: 'message' })
  const ready = { ...display({ state: 'ready', note: 'message' }), failure: failed.failure }
  assert.equal(allowed('ready', 'message', ready), false)
})
