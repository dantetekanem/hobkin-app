import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { LudicrousState } from '#shared/protocol/ludicrous.ts'
import { LudicrousKeeper, type LudicrousConductor } from '../src/ludicrous.ts'

const frame = { run: null, machine: { picked: 30, checks: 0, perAgentMb: 0, spareMb: 0, tiers: [] } } as LudicrousState

function producer(view: () => LudicrousState): LudicrousConductor {
  return { view, plan: async () => undefined, go: async () => undefined, stop: async () => undefined }
}

test('publishedFor refuses an unobserved replacement before its first frame', () => {
  let originalViews = 0
  let replacementViews = 0
  const original = producer(() => { originalViews++; return frame })
  const replacement = producer(() => { replacementViews++; return frame })
  let current = original
  const keeper = new LudicrousKeeper({ conductor: () => current, onChange: () => {}, pollMs: 60_000 })

  try {
    current = replacement
    assert.equal(keeper.publishedFor(replacement), undefined)
    assert.equal(keeper.publishedFor(original), undefined)
    assert.equal(originalViews + replacementViews, 0, 'inspection does not read either conductor')

    assert.equal(keeper.read(), frame)
    assert.equal(keeper.publishedFor(replacement), frame)
    assert.equal(keeper.publishedFor(original), undefined)
    assert.equal(originalViews, 0)
    assert.equal(replacementViews, 1)
  } finally {
    keeper.close()
  }
})

test('a failed replacement read stays unpublished until its identical next frame succeeds', () => {
  let originalViews = 0
  let replacementViews = 0
  let replacementFails = true
  const original = producer(() => { originalViews++; return frame })
  const replacement = producer(() => {
    replacementViews++
    if (replacementFails) throw new Error('unavailable')
    return frame
  })
  let current = original
  let changes = 0
  const keeper = new LudicrousKeeper({ conductor: () => current, onChange: () => changes++, pollMs: 60_000 })

  try {
    assert.equal(keeper.read(), frame)
    assert.equal(keeper.publishedFor(original), frame)
    assert.equal(changes, 1)

    current = replacement
    assert.equal(keeper.publishedFor(replacement), undefined)
    assert.equal(keeper.read(), frame, 'the window retains its previous frame after a failed read')
    assert.equal(keeper.publishedFor(replacement), undefined)
    assert.equal(keeper.publishedFor(original), frame)

    replacementFails = false
    assert.equal(keeper.read(), frame, 'a byte-identical successful view need not emit a window change')
    assert.equal(changes, 1)
    assert.equal(keeper.publishedFor(replacement), frame)
    assert.equal(keeper.publishedFor(original), undefined)
    assert.equal(originalViews, 1)
    assert.equal(replacementViews, 2)

    keeper.close()
    assert.equal(keeper.publishedFor(replacement), undefined, 'a closed keeper cannot expose its cached frame')
  } finally {
    keeper.close()
  }
})
