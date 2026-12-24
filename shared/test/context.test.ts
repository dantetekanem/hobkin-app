import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compactionLimit, contextFill, contextMeter, contextsOf, conversationMetaLine, currentContext, formatConversationDuration, formatConversationSize, formatTokens, type AgentContext } from '#shared/protocol/context.ts'

const pi = (fields: Partial<AgentContext> = {}): AgentContext => ({ engine: 'pi', tokens: 122_944, window: 272_000, auto: true, ...fields })

test('compact token counts keep at most one decimal and omit trailing zeros', () => {
  assert.deepEqual(
    [0, 812, 1_234, 9_999, 45_678, 272_000, 643_729, 999_999, 1_000_000, 1_234_567, 12_345_678].map(formatTokens),
    ['0', '812', '1.2k', '10k', '45.7k', '272k', '643.7k', '1M', '1M', '1.2M', '12.3M'],
  )
})

test('the meter shows usage and window size independent of auto-compaction', () => {
  assert.deepEqual(contextMeter(pi()), { text: '45.2%/272k', tone: 'plain' })
  assert.deepEqual(contextMeter(pi({ auto: false })), { text: '45.2%/272k', tone: 'plain' })
  assert.deepEqual(contextMeter(pi({ auto: null })), { text: '45.2%/272k', tone: 'plain' })
  assert.deepEqual(contextMeter(pi({ tokens: 0 })), { text: '0%/272k', tone: 'plain' })
})

test('past 70% the meter warns and past 90% it is trouble, as in Pi', () => {
  assert.equal(contextMeter(pi({ tokens: 190_400 }))?.tone, 'plain', 'exactly 70% is still plain')
  assert.equal(contextMeter(pi({ tokens: 190_401 }))?.tone, 'warn')
  assert.equal(contextMeter(pi({ tokens: 244_800 }))?.tone, 'warn', 'exactly 90% still warns')
  assert.deepEqual(contextMeter(pi({ tokens: 250_000 })), { text: '91.9%/272k', tone: 'bad' })
})

test('after a compaction the share is unknown until the next reply, and while one runs the meter says so', () => {
  assert.deepEqual(contextMeter(pi({ tokens: null })), { text: '?/272k', tone: 'plain' })
  assert.deepEqual(contextMeter(pi({ tokens: 250_000, compacting: true })), { text: 'Compacting…', tone: 'plain' })
})

test('without a window the meter reads the tokens alone, and with neither it reads nothing', () => {
  const claude = (fields: Partial<AgentContext>): AgentContext => ({ engine: 'claude', tokens: 123_456, window: null, auto: true, ...fields })
  assert.deepEqual(contextMeter(claude({})), { text: '123.5k', tone: 'plain' })
  assert.equal(contextMeter(claude({ tokens: null })), null)
  assert.equal(contextMeter(null), null)
  assert.equal(contextMeter(undefined), null)
})

test('the bar fills with usage, falls after compaction, and never guesses a missing reading', () => {
  const fill = (fields: Partial<AgentContext>) => contextFill(pi(fields))
  assert.deepEqual([0, 204_000, 68_000, 280_000].map(tokens => fill({ tokens })), [0, 0.75, 0.25, 1])
  for (const reading of [{ window: null }, { window: 0 }, { tokens: null }, { compacting: true }]) {
    assert.equal(fill(reading), null)
  }
})

test('the orange marker uses the enabled engine threshold as a fraction of its window', () => {
  assert.equal(compactionLimit(pi({ compactAt: 255_616 })), 255_616 / 272_000)
  for (const fields of [{}, { auto: false, compactAt: 10 }, { window: null, compactAt: 10 }, { compactAt: 300_000 }]) {
    assert.equal(compactionLimit(pi(fields)), null)
  }
})

test('a snapshot gives its readings by run id, or none', () => {
  const contexts = { 'session:a': pi() }
  assert.equal(contextsOf({ contexts }), contexts)
  assert.deepEqual(contextsOf({}), {})
  assert.deepEqual(contextsOf({ contexts: [pi()] }), {})
  assert.deepEqual(contextsOf({ contexts: null }), {})
})

test("an agent's page shows its turn's reading while one runs, and its last one between turns", () => {
  const last = pi({ tokens: 90_000 })
  assert.equal(currentContext(pi(), last)?.tokens, 122_944)
  assert.equal(currentContext(undefined, last), last)
  assert.equal(currentContext(undefined, undefined), null)
  const claude = (fields: Partial<AgentContext>): AgentContext => ({ engine: 'claude', tokens: 40_000, window: null, auto: true, ...fields })
  assert.deepEqual(currentContext(claude({}), claude({ tokens: 30_000, window: 200_000 })), claude({ window: 200_000 }),
    "a Claude Code turn's reading takes the window its last turn gave until its own result gives one")
  assert.deepEqual(currentContext(claude({}), claude({ window: 1_000_000, windowRemembered: true })), claude({ window: 1_000_000, windowRemembered: true }),
    'a remembered window it takes stays marked as remembered')
  assert.deepEqual(currentContext(claude({}), pi()), claude({}), "another engine's window is not this one's")
})

test('conversation size and elapsed duration format cleanly for the context tooltip', () => {
  assert.equal(formatConversationSize(512), '512B')
  assert.equal(formatConversationSize(48.2 * 1024), '48.2Kb')
  assert.equal(formatConversationSize(12.4 * 1024 * 1024), '12.4Mb')
  assert.equal(formatConversationSize(1.5 * 1024 * 1024 * 1024), '1.5Gb')

  assert.equal(formatConversationDuration(0), '0s')
  assert.equal(formatConversationDuration(42_000), '42s')
  assert.equal(formatConversationDuration(17 * 60_000), '17m')
  assert.equal(formatConversationDuration((60 + 17) * 60_000), '1h 17m')
  assert.equal(formatConversationDuration(2 * 60 * 60_000), '2h')
  assert.equal(formatConversationDuration((24 * 2 + 3) * 60 * 60_000), '2d 3h')

  const now = Date.parse('2026-12-24T15:17:00.000Z')
  assert.equal(
    conversationMetaLine({ bytes: Math.round(12.4 * 1024 * 1024), startedAt: '2026-12-24T14:00:00.000Z' }, now),
    '12.4Mb - 1h 17m',
  )
  assert.equal(
    conversationMetaLine({ startedAt: '2026-12-24T14:00:00.000Z', endedAt: '2026-12-24T14:25:00.000Z' }, now),
    '25m',
  )
  assert.equal(conversationMetaLine({ bytes: 2048 }, now), '2.0Kb')
  assert.equal(conversationMetaLine({}, now), null)
  assert.equal(conversationMetaLine(null, now), null)
})
