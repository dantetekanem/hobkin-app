import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadFresh, markLoaded, markReady, revise, startFrames } from '../src/features/canvas-panel/live-frame.ts'

function observeRoute(ready: boolean, pending: boolean) {
  let frames = markLoaded(startFrames('old', 'old'), 0)
  if (ready) frames = markReady(frames, 0)
  if (pending) frames = loadFresh(frames, 'pending', 'pending')
  const result = revise(frames, 'new', 'new')
  return result.post ? 'post' : 'fresh'
}

test('RevisionRouting agrees with every modeled frame observation', () => {
  for (const ready of [false, true]) {
    for (const pending of [false, true]) {
      assert.equal(observeRoute(ready, pending), ready && !pending ? 'post' : 'fresh')
    }
  }
})

test('RevisionRouting rejects posting before readiness', () => {
  assert.throws(() => assert.equal(observeRoute(false, false), 'post'), { code: 'ERR_ASSERTION' })
})
