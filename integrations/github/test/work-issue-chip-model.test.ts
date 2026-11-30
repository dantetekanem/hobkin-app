import assert from 'node:assert/strict'
import { test } from 'node:test'
import { issueChip, type WorkPlace } from '../window/issue-work.ts'
import type { IssueWork } from '../protocol.ts'

// WorkIssueChip.tla: each Observe accepts exactly this projection, independently of prior observations.
const observations = [
  [null, false, false],
  [{ on: 'queue' }, true, false],
  [{ on: 'merging' }, false, false],
  ...(['left', 'needs', 'merge', 'refresh'] as const).map(group => [{ on: 'card', group }, true, true] as const),
] as const

const item: IssueWork = { slug: 'sample', project: 'sample', item: 'one', state: 'open', pr: null }

test('issue chip observations follow the passive Work model and reject a warning without a destination', () => {
  const allowed = (place: WorkPlace, target: boolean, warns: boolean) => observations.some(([p, t, w]) =>
    JSON.stringify(p) === JSON.stringify(place) && t === target && w === warns)
  for (const [place] of observations) {
    const chip = issueChip(item, place)
    assert.ok(allowed(place, chip.target !== null, chip.tone === 'warn'))
  }
  assert.equal(allowed(null, false, true), false)
})
