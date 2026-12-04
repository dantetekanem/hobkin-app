import assert from 'node:assert/strict'
import { test } from 'node:test'
import { nativeShown } from '../src/features/canvas-panel/browser.ts'

const area = { x: 100, y: 100, width: 400, height: 300 }

test('BrowserVisibility layout observations match the model guard', () => {
  const observations = [
    { open: false, covered: false, area: null, visible: false },
    { open: false, covered: false, area, visible: false },
    { open: false, covered: true, area: null, visible: false },
    { open: false, covered: true, area, visible: false },
    { open: true, covered: false, area: null, visible: false },
    { open: true, covered: false, area, visible: true },
    { open: true, covered: true, area: null, visible: false },
    { open: true, covered: true, area, visible: false },
  ]

  const compare = (observe: typeof nativeShown) => {
    for (const { visible, ...input } of observations) {
      assert.equal(observe(input), visible, JSON.stringify(input))
    }
  }

  compare(nativeShown)
  assert.throws(() => compare(input => input.open && input.area !== null), assert.AssertionError)
})
