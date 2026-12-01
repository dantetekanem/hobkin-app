import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MemoryEntry } from '#shared/protocol/memory.ts'
import { saidWords } from '../src/features/memory/groups.ts'

// MemoryQuotation.Display enumerates these source labels and both word-presence values.
const sources = ['absent', 'chat', 'window', 'suggested', 'remember', 'moved'] as const

function compareDisplay(display: (memory: MemoryEntry) => string | null) {
  for (const source of sources) {
    for (const hasWords of [false, true]) {
      const words = hasWords ? 'I like tea' : ''
      const memory: MemoryEntry = {
        name: 'tea',
        source: source === 'absent' ? undefined : { kind: source, said: words },
      }
      const allowed = hasWords && (source === 'chat' || source === 'window') ? words : null
      assert.equal(display(memory), allowed, `${source}, words=${hasWords}`)
    }
  }
}

test('quotation display conforms to every modeled input', () => {
  compareDisplay(saidWords)
})

test('quotation comparator rejects a display that attributes outside words to the user', () => {
  assert.throws(() => compareDisplay((memory) => memory.source?.said || null), /suggested, words=true/)
})
