import assert from 'node:assert/strict'
import { test } from 'node:test'
import { contextCard, contextMeter, contextsOf, currentContext, formatTokens, type AgentContext } from '#shared/protocol/context.ts'

const pi = (fields: Partial<AgentContext> = {}): AgentContext => ({ engine: 'pi', tokens: 122_944, window: 272_000, auto: true, ...fields })

test("tokens read as Pi's footer formats them", () => {
  assert.deepEqual(
    [0, 812, 1_234, 9_999, 45_678, 272_000, 999_999, 1_000_000, 1_234_567, 12_345_678].map(formatTokens),
    ['0', '812', '1.2k', '10.0k', '46k', '272k', '1000k', '1.0M', '1.2M', '12M'],
  )
})

test("the meter reads as Pi's footer: the share to one decimal, the window, and (auto) while it compacts by itself", () => {
  assert.deepEqual(contextMeter(pi()), { text: '45.2%/272k (auto)', tone: 'plain' })
  assert.deepEqual(contextMeter(pi({ auto: false })), { text: '45.2%/272k', tone: 'plain' })
  assert.deepEqual(contextMeter(pi({ auto: null })), { text: '45.2%/272k', tone: 'plain' })
  assert.deepEqual(contextMeter(pi({ tokens: 0 })), { text: '0.0%/272k (auto)', tone: 'plain' })
})

test('past 70% the meter warns and past 90% it is trouble, as in Pi', () => {
  assert.equal(contextMeter(pi({ tokens: 190_400 }))?.tone, 'plain', 'exactly 70% is still plain')
  assert.equal(contextMeter(pi({ tokens: 190_401 }))?.tone, 'warn')
  assert.equal(contextMeter(pi({ tokens: 244_800 }))?.tone, 'warn', 'exactly 90% still warns')
  assert.deepEqual(contextMeter(pi({ tokens: 250_000 })), { text: '91.9%/272k (auto)', tone: 'bad' })
})

test('after a compaction the share is unknown until the next reply, and while one runs the meter says so', () => {
  assert.deepEqual(contextMeter(pi({ tokens: null })), { text: '?/272k (auto)', tone: 'plain' })
  assert.deepEqual(contextMeter(pi({ tokens: 250_000, compacting: true })), { text: 'Compacting…', tone: 'plain' })
})

test('without a window the meter reads the tokens alone, and with neither it reads nothing', () => {
  const claude = (fields: Partial<AgentContext>): AgentContext => ({ engine: 'claude', tokens: 123_456, window: null, auto: true, ...fields })
  assert.deepEqual(contextMeter(claude({})), { text: '123k (auto)', tone: 'plain' })
  assert.equal(contextMeter(claude({ tokens: null })), null)
  assert.equal(contextMeter(null), null)
  assert.equal(contextMeter(undefined), null)
})

test("Pi's card says what the context holds and when and how Pi compacts it by itself", () => {
  const card = contextCard(pi({ compactAt: 255_616, keepRecent: 20_000 }))
  assert.equal(card.held, '122,944 of 272,000 tokens in its context.')
  assert.equal(
    card.how,
    'Pi compacts it by itself once it holds more than 255,616 tokens, 16,384 short of the window. Between model calls the model writes a summary of the older messages, and the newest 20,000 tokens stay word for word. If the model refuses a request as too long, Pi compacts and tries once more.',
  )
  assert.equal(
    contextCard(pi()).how,
    'Pi compacts it by itself as it nears the window. Between model calls the model writes a summary of the older messages, and the newest ones stay word for word. If the model refuses a request as too long, Pi compacts and tries once more.',
    'settings it could not read leave the numbers out',
  )
})

test("Claude Code's card says it compacts by itself, and each card says when compaction is off or unknown", () => {
  const claude: AgentContext = { engine: 'claude', tokens: 123_456, window: null, auto: true }
  assert.equal(contextCard(claude).held, '123,456 tokens in its context. Claude Code gives its window when its turn ends.')
  assert.equal(contextCard(claude).how, 'Claude Code compacts it by itself as its window fills: it writes a summary of the conversation so far and carries on from it.')
  assert.equal(contextCard({ ...claude, auto: false }).how, "Claude Code's auto-compact is off in its /config, so the conversation grows until the model refuses it.")
  assert.equal(contextCard(pi({ auto: false })).how, "Pi's auto compaction is off in its settings, so the conversation grows until the model refuses it.")
  assert.equal(contextCard(pi({ auto: null })).how, 'Pi does not say whether it compacts by itself.')
})

test('the card says a compaction is under way, and after one that the count comes back with the next reply', () => {
  assert.equal(contextCard(pi({ compacting: true })).held, 'Compacting now: the model is writing a summary of the older messages.')
  assert.equal(contextCard(pi({ tokens: null })).held, 'Compacted. The count comes back with its next reply, of a 272,000-token window.')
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
  assert.deepEqual(currentContext(claude({}), pi()), claude({}), "another engine's window is not this one's")
})
