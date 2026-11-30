import assert from 'node:assert/strict'
import { test } from 'node:test'
import { applyHostMessage, initialHostState } from '../src/lib/host/state.ts'
import { sampleWork } from '../src/features/work/sample.ts'
import type { StateMessage } from '#shared/protocol/messages.ts'
import { issueChip, placeOnWork } from '../../integrations/github/window/issue-work.ts'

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

// WorkSnapshotChip.tla: both views read the same accepted Work slice.
test('removing Work also removes the issue chip destination and warning', () => {
  const work = frames.supply.work
  const card = work.finished.flatMap(group => group.changes)[0]!
  const item = { slug: card.slug, project: card.project, item: card.item, state: 'branch', pr: null }
  const chipAt = (state: typeof initialHostState) => issueChip(item, placeOnWork(state.work, item.slug, item.item))
  const joint = (known: boolean, target: boolean, warns: boolean) => known || (!target && !warns)

  for (const event of ['omit', 'remove', 'reset'] as const) {
    const supplied = applyHostMessage(initialHostState, { type: 'state', rev: 0, work })
    assert.ok(chipAt(supplied).target)
    const next = applyHostMessage(supplied, { type: 'state', rev: 1, ...frames[event] })
    const chip = chipAt(next)
    assert.ok(joint(next.work !== null, chip.target !== null, chip.tone === 'warn'))
    if (event === 'omit') assert.deepEqual(chip, chipAt(supplied))
    else assert.equal(chip.target, null)
  }
  assert.equal(joint(false, true, true), false)
})
