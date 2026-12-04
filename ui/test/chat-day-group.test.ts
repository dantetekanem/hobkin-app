import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildConversation } from '../src/features/chat/conversation.ts'

const timestamps = [undefined, '2026-11-08T12:00:00Z', '2026-11-09T12:00:00Z']
const now = Date.parse('2026-11-09T15:00:00Z')

test('stored-message group boundaries agree with ChatDayGroup traces', () => {
  for (const a of [0, 1, 2]) for (const b of [0, 1, 2]) for (const c of [0, 1, 2]) {
    const trace = [a, b, c]
    const expected: string[][] = []
    let lastDay = 3
    for (const [index, day] of trace.entries()) {
      if (lastDay === 3 || (day !== 0 && day !== lastDay)) {
        expected.push([])
        lastDay = day
      }
      expected.at(-1)!.push(String(index))
    }
    const actual = buildConversation({ messages: trace.map((day, index) => ({ id: String(index), role: 'assistant', content: 'Message', at: timestamps[day] })), now, timeZone: 'UTC' }).map(group => group.entries.map(entry => entry.key))
    assert.deepEqual(actual, expected)
    // Deliberately incompatible transition: always open a group for undated messages.
    if (a === 0 && b === 0 && c === 0) assert.notDeepEqual(actual, [['0'], ['1'], ['2']])
  }
})
