import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bubbleNow, doingWords, GREETING_MS, GREETINGS, pickFrom } from '../src/features/chat/bubble.ts'

test("hobkin says what it is doing in its own words, as the terminal's working row does", () => {
  const said = Object.fromEntries(['thinking', 'writing', 'working', 'researching', 'delegating', 'retrying', 'compacting'].map((word) => [word, doingWords(word)]))
  assert.deepEqual(said, {
    thinking: "I'm thinking…",
    writing: "I'm writing…",
    working: "I'm working…",
    researching: "I'm researching…",
    delegating: "I'm handing this to a session…",
    retrying: "I'm trying again…",
    compacting: "I'm compacting our conversation…",
  })
  // A word hobkin adds later still reads as hobkin speaking.
  assert.equal(doingWords('pondering'), "I'm pondering…")
})

test('the bubble reports activity or greets without interrupting typing', () => {
  const openedAt = 1000
  const idle = { doing: null, typing: false, line: null, userName: null, openedAt }
  assert.deepEqual(bubbleNow({ ...idle, doing: 'thinking', typing: true, now: openedAt }), { kind: 'doing', text: "I'm thinking…" })
  assert.equal(bubbleNow({ ...idle, doing: 'thinking', line: 'problem', now: openedAt }), null)
  assert.deepEqual(bubbleNow({ ...idle, userName: 'Sam', now: openedAt + 1000 }), { kind: 'greeting', text: pickFrom(GREETINGS, Math.floor(openedAt / 1000))('Sam') })
  assert.equal(bubbleNow({ ...idle, userName: 'Sam', now: openedAt + GREETING_MS + 1 }), null)

  const at = openedAt + GREETING_MS
  assert.equal(bubbleNow({ ...idle, now: at }), null)
  assert.equal(bubbleNow({ ...idle, typing: true, now: at }), null)
  assert.equal(bubbleNow({ ...idle, line: 'reason', now: at }), null)
  assert.equal(bubbleNow({ ...idle, line: 'said', now: at }), null)

})

test('while a stop waits for its answer the row says so and the doing bubble gives way', () => {
  const openedAt = 0
  assert.equal(bubbleNow({ doing: 'thinking', typing: false, line: 'stopping', userName: null, openedAt, now: 1_000 }), null)
})
