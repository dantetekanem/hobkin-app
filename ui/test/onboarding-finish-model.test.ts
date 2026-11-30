import assert from 'node:assert/strict'
import { test } from 'node:test'
import { endedAs, setupMark, setupWanted, tourFollows } from '../src/features/onboarding/first-run.ts'

function compare(pi: boolean, account: boolean, skipped: boolean, seen: boolean, tour: boolean) {
  const finished = pi && (skipped || account)
  assert.equal(seen, finished)
  assert.equal(tour, finished && !skipped)
}

test('setup finish and tour projection matches every readiness observation', () => {
  for (const pi of [false, true]) for (const account of [false, true]) for (const skipped of [false, true]) {
    const ended = skipped ? 'skipped' : 'done'
    const state = endedAs(ended, account, pi)
    const mark = setupMark(state, undefined)
    compare(pi, account, skipped, !setupWanted(mark, ''), tourFollows(ended, state))
    assert.equal(setupWanted(mark, '?setup=1'), true)
  }
  assert.throws(() => compare(false, true, false, true, true))
})
