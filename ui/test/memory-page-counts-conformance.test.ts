import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { MemoryEntry } from '#shared/protocol/memory.ts'
import { countsOf } from '../src/features/memory/groups.ts'

const today = '2026-11-23'

function compareCounts(count: typeof countsOf) {
  // The model enumerates every subset of two entries for both flags.
  for (let past = 0; past < 4; past++) {
    for (let unkept = 0; unkept < 4; unkept++) {
      const memories: MemoryEntry[] = [0, 1].map((index) => ({
        name: `memory-${index}`,
        kind: 'user',
        past: Boolean(past & (1 << index)),
        unconfirmed: Boolean(unkept & (1 << index)),
      }))
      const pastCount = memories.filter((memory) => memory.past).length
      const unkeptCount = memories.filter((memory) => memory.unconfirmed).length
      const actual = count(memories, [], today)
      assert.equal(actual.all, memories.length - pastCount, 'current count')
      assert.equal(actual.past, pastCount, 'past count')
      assert.equal(actual.unkept, unkeptCount, 'unconfirmed count')
    }
  }
}

test('page counts conform to all 16 modeled flag combinations', () => {
  compareCounts(countsOf)
})

test('the count comparator detects an incompatible current total', () => {
  assert.throws(() => compareCounts((memories, now, today) => ({
    ...countsOf(memories, now, today),
    all: memories.length,
  })), /current count/)
})
