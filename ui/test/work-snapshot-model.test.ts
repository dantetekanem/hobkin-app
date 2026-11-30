import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyHostMessage, initialHostState } from '../src/lib/host/state.ts'
import { sampleWork } from '../src/features/work/sample.ts'
import type { StateMessage } from '#shared/protocol/messages.ts'

const frames = {
  supply: { work: sampleWork() },
  omit: { set: { busy: true } },
  remove: { work: null },
  reset: { reset: true, set: {}, messages: [{ op: 'reset', messages: [] }] },
} satisfies Record<string, Partial<StateMessage>>

type Event = keyof typeof frames
const events = Object.keys(frames) as Event[]

// WorkSnapshot.tla, projected onto snapshot presence.
function allowed(before: boolean, event: Event, after: boolean) {
  return after === (event === 'supply' || (event === 'omit' && before))
}

test('Work snapshots follow allowed host observations and reject stale presence after reset', () => {
  for (const first of events) {
    for (const second of events) {
      let state = initialHostState
      for (const [rev, event] of [first, second].entries()) {
        const before = state.work !== null
        state = applyHostMessage(state, { type: 'state', rev, ...frames[event] })
        assert.ok(allowed(before, event, state.work !== null), `${first}, ${second}: ${event}`)
      }
    }
  }
  assert.equal(allowed(true, 'reset', true), false)
})
