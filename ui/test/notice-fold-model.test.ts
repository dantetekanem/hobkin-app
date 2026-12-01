import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChatMessage } from '#shared/protocol/snapshot.ts'
import { buildConversation } from '../src/features/chat/conversation.ts'

const now = Date.parse('2026-11-09T12:00:00Z')
function expected(sameDay: boolean, sameText: boolean, sameTone: boolean) {
  return sameDay && sameText && sameTone ? [1, 2] : [2, 1]
}

function observed(sameDay: boolean, sameText: boolean, sameTone: boolean) {
  const messages: ChatMessage[] = [
    { id: 'a', role: 'notice', content: 'Report', tone: 'useful', at: now - 86400000 },
    { id: 'b', role: 'notice', content: sameText ? 'Report' : 'Other', tone: sameTone ? 'useful' : 'critical', at: sameDay ? now - 86400000 + 1 : now },
  ]
  const rows = buildConversation({ messages, now, timeZone: 'UTC' }).flatMap(day => day.entries)
  const first = rows[0]
  assert.equal(first?.kind, 'notice')
  assert.equal(first.tone, 'useful')
  return [rows.length, first.count]
}

test('ordinary notice pairs match NoticeFold observations', () => {
  for (const day of [false, true])
    for (const text of [false, true])
      for (const tone of [false, true])
        assert.deepEqual(observed(day, text, tone), expected(day, text, tone))
})

test('NoticeFold comparison rejects folding across different tones', () => {
  assert.throws(() => assert.deepEqual(observed(true, true, false), expected(true, true, true)), assert.AssertionError)
})
