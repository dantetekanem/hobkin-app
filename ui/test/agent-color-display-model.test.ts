import assert from 'node:assert/strict'
import { test } from 'node:test'
import { colorsNow } from '../src/features/agent-activity/colors.ts'
import type { HighlightedText } from '../src/features/review/code/use-highlighted.ts'

const colors: HighlightedText = { lines: [], styles: [], done: true }

test('passive color display follows all bounded visibility and cache observations', () => {
  for (const code of [null, 'hello']) {
    for (const cached of [false, true]) {
      for (const near of [false, true]) {
        const actual = colorsNow({ kept: () => cached ? colors : undefined }, code, null, near)
        const expected = code === null ? { now: null, asks: false }
          : cached ? { now: colors, asks: false } : { now: null, asks: near }
        assert.deepEqual(actual, expected)
      }
    }
  }
  const far = colorsNow({ kept: () => undefined }, 'hello', null, false)
  assert.throws(() => assert.equal(far.asks, true), assert.AssertionError)
})
