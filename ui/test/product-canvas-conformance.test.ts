import assert from 'node:assert/strict'
import { test } from 'node:test'
import { canvasGrowth } from '../src/app/view-store.ts'

type Mode = 'ordinary' | 'review' | 'proof'
const next: Record<Mode, Mode[]> = {
  ordinary: ['ordinary', 'review'],
  review: ['review', 'proof', 'ordinary'],
  proof: ['proof', 'review', 'ordinary'],
}

// ProductCanvas.tla: Growth at the bounded 1440 × 460 geometry.
function checkTrace(trace: Mode[], growth: (mode: Mode) => number) {
  assert.equal(trace[0], 'ordinary')
  for (const [index, mode] of trace.entries()) {
    if (index) assert.ok(next[trace[index - 1]].includes(mode))
    assert.equal(growth(mode), mode === 'ordinary' ? 0 : 441)
  }
}

function observedGrowth(mode: Mode) {
  return canvasGrowth({
    screen: mode === 'ordinary' ? 'work' : mode,
    canvasEngaged: mode !== 'ordinary',
    conversationWidth: 460,
    windowWidth: 1440,
    trail: mode === 'proof' ? [{ screen: 'review' }] as never : [],
  })
}

test('bounded product canvas growth conforms along every allowed three-step trace', () => {
  for (const second of next.ordinary) {
    for (const third of next[second]) {
      for (const fourth of next[third]) checkTrace(['ordinary', second, third, fourth], observedGrowth)
    }
  }
  assert.throws(() => checkTrace(['ordinary', 'review', 'proof'], mode => mode === 'proof' ? 460 : observedGrowth(mode)))
  assert.throws(() => checkTrace(['ordinary', 'proof'], observedGrowth))
})
