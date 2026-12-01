import assert from 'node:assert/strict'
import test from 'node:test'
import { escapeReview } from '../src/features/review/entry.ts'

const priority = ['note', 'finder', 'proof', 'selection'] as const

test('code Escape follows the model priorities for every layer subset and origin', () => {
  for (const origin of ['graph', 'code'] as const) {
    for (let mask = 0; mask < 16; mask++) {
      const pending = priority.filter((_, index) => mask & (1 << index))
      const expected = [...pending, origin === 'graph' ? 'graph' : 'closed']
      const observed: string[] = []
      const state = {
        look: 'code' as const,
        fromGraph: origin === 'graph',
        editor: pending.includes('note'),
        finder: pending.includes('finder'),
        proof: pending.includes('proof'),
        selection: null,
        wire: null,
        code: null,
        closeEditor() {
          this.editor = false
          observed.push('note')
        },
        closeFinder() {
          this.finder = false
          observed.push('finder')
        },
        closeProof() {
          this.proof = false
          observed.push('proof')
        },
        openWire() {},
        selectLines() {},
        closeCode() {},
        setLook() { observed.push('graph') },
      }
      let selected = pending.includes('selection')
      for (const _ of expected) {
        escapeReview(state, () => observed.push('closed'), () => {
          if (!selected) return false
          selected = false
          observed.push('selection')
          return true
        })
      }
      assert.deepEqual(observed, expected)
      const incompatible = [...expected.slice(0, -1), origin === 'graph' ? 'closed' : 'graph']
      assert.throws(() => assert.deepEqual(observed, incompatible), assert.AssertionError)
    }
  }
})
