import assert from 'node:assert/strict'
import { test } from 'node:test'
import { barOf } from '../src/features/canvas-panel/browser.ts'

const first = 'https://first.example/'
const second = 'https://second.example/'

function field(reported: string, editing: string | null) {
  return barOf({
    url: first,
    title: 'First',
    shown: { url: reported, title: '', loading: false, back: false, forward: false },
    editing,
  }).field
}

test('reported address changes preserve drafts until editing ends', () => {
  const compare = (observe: typeof field) => {
    for (const draft of ['', 'partial']) {
      assert.equal(observe(first, null), first)
      assert.equal(observe(first, draft), draft)
      assert.equal(observe(second, draft), draft)
      assert.equal(observe(second, null), second)
    }
  }

  compare(field)
  assert.throws(() => compare((reported, editing) => editing || reported), assert.AssertionError)
})
