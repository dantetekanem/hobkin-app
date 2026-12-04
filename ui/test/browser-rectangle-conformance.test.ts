import assert from 'node:assert/strict'
import { test } from 'node:test'
import { areaOf } from '../src/features/canvas-panel/browser.ts'

test('rounded rectangle observations fit the window or stay hidden', () => {
  const edges = [-10, 0, 23, 24, 50, 80]
  const sizes = [0, 24, 50]
  const compare = (observe: typeof areaOf) => {
    for (const window of sizes) {
      for (const left of edges) {
        for (const right of edges) {
          const start = Math.max(0, left)
          const end = Math.min(window, right)
          const length = end - start
          const expected = length >= 24 ? { x: start, y: start, width: length, height: length } : null
          assert.deepEqual(observe({ left, top: left, width: right - left, height: right - left }, { width: window, height: window }), expected)
        }
      }
    }
  }

  compare(areaOf)
  assert.throws(() => compare(box => ({ x: box.left, y: box.top, width: box.width, height: box.height })), assert.AssertionError)
})
