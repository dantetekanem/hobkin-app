import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { diffMessages, applyMessageOps } from '#shared/protocol/message-ops.ts'
import type { HostMessage } from '#shared/protocol/messages.ts'
import type { ChatMessage } from '#shared/protocol/snapshot.ts'
import type { TurnEvent } from '#shared/protocol/turn.ts'
import { buildConversation, createConversationBuilder, type Entry } from '../src/features/chat/conversation.ts'
import { readDigest, reportsByNotice } from '../src/features/chat/digest.ts'
import type { Report } from '../src/features/reports/report.ts'
import { applyHostMessage, initialHostState, type HostState } from '../src/lib/host/state.ts'
import { storedBesideLive } from '../src/lib/host/live.ts'

const NOW = Date.parse('2026-11-09T15:00:00Z')
const keys = (entries: Entry[]) => entries.map(({ key }) => key)

test('native shells stay distinct, ordered and literal beside normal messages', () => {
  const outcomes = [
    { exitCode: 0, cancelled: false, outcome: 'success' },
    { exitCode: 7, cancelled: false, outcome: 'failed' },
    { exitCode: null, cancelled: false, outcome: 'unknown' },
    { exitCode: undefined, cancelled: false, outcome: 'unknown' },
    { exitCode: 0, cancelled: true, outcome: 'cancelled' },
  ]
  for (const { outcome, ...status } of outcomes) {
    const shell: ChatMessage = { id: 'shell', role: 'bashExecution', content: '', command: 'echo **raw**', output: '  <tag>\n', truncated: true, outputPreviewCut: true, ...status }
    const entries = buildConversation({ messages: [{ id: 'u', role: 'user', content: 'Before' }, shell, { id: 'a', role: 'assistant', content: 'After' }], now: NOW }).flatMap(({ entries }) => entries)
    assert.deepEqual(keys(entries), ['u', 'shell', 'a'])
    const entry = entries[1]!
    assert.equal(entry.kind, 'shell')
    if (entry.kind !== 'shell') throw new Error('missing native shell entry')
    assert.equal(entry.outcome, outcome)
    assert.equal(entry.command, shell.command)
    assert.equal(entry.text, shell.output)
    assert.equal(entry.truncated, true)
    assert.equal(entry.outputPreviewCut, true)
  }
})

test('groups stored messages by day', () => {
  const messages: ChatMessage[] = [
    { id: 'a', role: 'user', content: 'An older question', at: '2025-12-30T09:00:00Z' },
    { id: 'b', role: 'user', content: 'Last week', at: '2026-11-05T09:00:00Z' },
    { id: 'c', role: 'assistant', content: 'Its answer', at: '2026-11-05T09:01:00Z' },
    { id: 'd', role: 'user', content: 'Late yesterday', at: '2026-11-08T23:30:00Z' },
    // hobkin stamps some messages in milliseconds.
    { id: 'e', role: 'notice', content: 'Morning recap finished', tone: 'useful', at: Date.parse('2026-11-09T08:00:00Z') },
    { id: 'f', role: 'assistant', content: 'The newest', at: '2026-11-09T14:59:00Z' },
  ]
  const days = buildConversation({ messages, now: NOW, timeZone: 'UTC' })

  assert.deepEqual(
    days.map((day) => [day.label, keys(day.entries)]),
    [
      ['Tue, Dec 30, 2025', ['a']],
      ['Thu, Nov 5', ['b', 'c']],
      ['Yesterday', ['d']],
      ['Today', ['e', 'f']],
    ],
  )
  assert.equal(days.at(-1)?.entries.at(-1)?.key, 'f', 'the newest message is last, where the view opens')
  assert.equal(new Set(days.map((day) => day.key)).size, days.length)

  // A day is the user's day: the same moment falls on the evening before further west.
  const lateNight: ChatMessage[] = [{ id: 'x', role: 'user', content: 'Hi', at: '2026-11-09T03:00:00Z' }]
  assert.equal(buildConversation({ messages: lateNight, now: NOW, timeZone: 'UTC' })[0]?.label, 'Today')
  assert.equal(buildConversation({ messages: lateNight, now: NOW, timeZone: 'America/Los_Angeles' })[0]?.label, 'Yesterday')

  // A message with no time stays with the day before it, and a conversation with no times has one group.
  const undated = buildConversation({ messages: [messages[1]!, { id: 'u', role: 'assistant', content: 'No time' }], now: NOW, timeZone: 'UTC' })
  assert.deepEqual(undated.map((day) => [day.label, keys(day.entries)]), [['Thu, Nov 5', ['b', 'u']]])
  assert.deepEqual(buildConversation({ messages: [{ id: 'u', role: 'assistant', content: 'No time' }], now: NOW, timeZone: 'UTC' }).map((day) => day.label), ['Earlier'])
  assert.deepEqual(buildConversation({ messages: [], now: NOW, timeZone: 'UTC' }), [])
})

test('day labels follow the current local date across midnight, DST and timezone changes', () => {
  const message: ChatMessage = { id: 'before-midnight', role: 'assistant', content: 'Keep this reply', at: '2026-03-08T04:30:00Z' }
  const labels = (now: string, timeZone: string) => buildConversation({ messages: [message], now: Date.parse(now), timeZone }).map(({ key, label }) => [key, label])

  assert.deepEqual(labels('2026-03-08T04:45:00Z', 'America/New_York'), [['2026-03-07', 'Today']])
  assert.deepEqual(labels('2026-03-08T07:30:00Z', 'America/New_York'), [['2026-03-07', 'Yesterday']])
  assert.deepEqual(labels('2026-03-09T04:30:00Z', 'America/New_York'), [['2026-03-07', 'Sat, Mar 7']])
  assert.deepEqual(labels('2026-03-08T07:30:00Z', 'Asia/Tokyo'), [['2026-03-08', 'Today']])
  assert.deepEqual(labels('2026-03-08T07:30:00Z', 'America/New_York'), [['2026-03-07', 'Yesterday']], 'a previous call cannot pin another timezone')

  const repeatedHour: ChatMessage[] = [
    { id: 'first', role: 'user', content: 'Before fallback', at: '2026-11-01T05:30:00Z' },
    { id: 'second', role: 'assistant', content: 'After fallback', at: '2026-11-01T06:30:00Z' },
  ]
  const days = buildConversation({ messages: repeatedHour, now: Date.parse('2026-11-02T05:30:00Z'), timeZone: 'America/New_York' })
  assert.deepEqual(days.map(({ key, label, entries }) => [key, label, keys(entries)]), [['2026-11-01', 'Yesterday', ['first', 'second']]])
})

test('collapses identical notices', () => {
  const notice = (id: string, content: string, at: string, tone: ChatMessage['tone'] = 'quiet'): ChatMessage => ({ id, role: 'notice', content, tone, at })
  const messages: ChatMessage[] = [
    notice('n1', 'Report available for Morning recap', '2026-11-09T08:00:00Z'),
    notice('n2', 'Report available for Morning recap', '2026-11-09T08:05:00Z'),
    notice('n3', 'Report available for Morning recap', '2026-11-09T08:10:00Z'),
    { id: 'u1', role: 'user', content: 'Thanks', at: '2026-11-09T08:11:00Z' },
    notice('n4', 'Report available for Morning recap', '2026-11-09T09:00:00Z'),
    notice('n5', 'Deploy check: the build is red', '2026-11-09T09:01:00Z', 'critical'),
    notice('n6', 'Deploy check: the build is red', '2026-11-09T09:02:00Z', 'critical'),
    notice('n7', 'Deploy check: the build is red', '2026-11-09T09:03:00Z', 'blocked'),
    { id: 's1', role: 'system', content: 'You stopped hobkin.', at: '2026-11-09T09:04:00Z' },
    { id: 's2', role: 'system', content: 'You stopped hobkin.', at: '2026-11-09T09:05:00Z' },
  ]
  const [today] = buildConversation({ messages, now: NOW, timeZone: 'UTC' })
  const shown = today!.entries.map((entry) => (entry.kind === 'notice' ? `${entry.tone} ${entry.text} x${entry.count}` : entry.text))

  assert.deepEqual(shown, [
    'quiet Report available for Morning recap x3',
    'Thanks',
    'quiet Report available for Morning recap x1',
    'critical Deploy check: the build is red x2',
    // The same words with another tone are another notice.
    'blocked Deploy check: the build is red x1',
    // A line about what the user did is not a notice from a run, so each one stays.
    'system You stopped hobkin. x1',
    'system You stopped hobkin. x1',
  ])
  const collapsed = today!.entries[0]!
  assert.equal(collapsed.at, Date.parse('2026-11-09T08:10:00Z'), 'it keeps the time of the latest')
  assert.equal(collapsed.key, 'n1', 'and its place in the list, so it does not jump when another arrives')

  // The same notice on the next day starts over.
  const acrossDays = buildConversation({
    messages: [notice('y', 'Report available for Morning recap', '2026-11-08T08:00:00Z'), notice('t', 'Report available for Morning recap', '2026-11-09T08:00:00Z')],
    now: NOW,
    timeZone: 'UTC',
  })
  assert.deepEqual(acrossDays.map((day) => day.entries.map((entry) => entry.kind === 'notice' && entry.count)), [[1], [1]])
})

const hello: HostMessage = { type: 'hello', protocol: 1, home: '/home', model: 'scripted', owner: { state: 'live', limits: { images: 4, imageBytes: 67108864 } }, signIn: { status: 'signed-in' }, models: null, viewState: null }
const user: ChatMessage = { id: 'u1', role: 'user', content: 'Say hello', at: '2026-11-09T14:00:00Z' }
const turn = (state: HostState, ...events: TurnEvent[]) => events.reduce((now, event, index) => applyHostMessage(now, { type: 'turn', seq: index + 1, event }), state)
const shown = (state: HostState) =>
  buildConversation({ messages: state.messages, live: state.live, now: NOW, timeZone: 'UTC' }).flatMap((day) =>
    day.entries.map((entry) => (entry.kind === 'message' ? `${entry.role}${entry.state ? ` (${entry.state})` : ''}: ${entry.text}` : entry.text)),
  )

test('applies deltas to the open message and replaces it with the stored one', () => {
  let state = applyHostMessage(initialHostState, hello)
  state = applyHostMessage(state, { type: 'state', rev: 1, reset: true, set: { busy: true }, messages: [{ op: 'reset', messages: [user] }] })
  assert.deepEqual(shown(state), ['user: Say hello'])

  // Text appears as it arrives, after everything stored.
  state = turn(state, { kind: 'start' }, { kind: 'message-start', role: 'user' }, { kind: 'message-end', role: 'user' })
  assert.deepEqual(shown(state), ['user: Say hello'], 'only a reply is written live')
  state = turn(state, { kind: 'message-start', role: 'assistant' }, { kind: 'thinking-start', index: 0 }, { kind: 'thinking-end', index: 0 })
  assert.deepEqual(shown(state), ['user: Say hello'], 'nothing shows before the first word')
  state = turn(state, { kind: 'text-start', index: 1 }, { kind: 'text-delta', index: 1, delta: 'Hel' })
  assert.deepEqual(shown(state), ['user: Say hello', 'assistant (writing): Hel'])
  state = turn(state, { kind: 'text-delta', index: 1, delta: 'lo' })
  assert.deepEqual(shown(state), ['user: Say hello', 'assistant (writing): Hello'])

  // A refresh in the middle of the reply changes nothing about it.
  state = applyHostMessage(state, { type: 'state', rev: 2, set: { doing: 'writing' } })
  assert.deepEqual(shown(state), ['user: Say hello', 'assistant (writing): Hello'])

  // The block's own text is the last word on it, and the finished reply stays until hobkin has stored it.
  state = turn(state, { kind: 'text-end', index: 1, text: 'Hello!' }, { kind: 'message-end', role: 'assistant', stop: 'stop' })
  assert.deepEqual(shown(state), ['user: Say hello', 'assistant: Hello!'])

  // The stored message takes its place: one reply on screen, never two and never none.
  const stored: ChatMessage = { id: 'a1', role: 'assistant', content: 'Hello!', at: '2026-11-09T14:00:05Z' }
  state = applyHostMessage(state, { type: 'state', rev: 3, set: { busy: false, doing: null }, messages: [{ op: 'append', messages: [stored] }] })
  assert.equal(state.live, null)
  assert.deepEqual(shown(state), ['user: Say hello', 'assistant: Hello!'])
  assert.deepEqual(keys(buildConversation({ messages: state.messages, live: state.live, now: NOW, timeZone: 'UTC' })[0]!.entries), ['u1', 'a1'])
})

test('background updates do not read stored replies while the first reply is still being written', () => {
  let reads = 0
  const earlier: ChatMessage = { id: 'a0', get role() { reads++; return 'assistant' as const }, content: 'Earlier' }
  const writing = turn({ ...initialHostState, messages: [earlier], snapshot: { busy: true } },
    { kind: 'message-start', role: 'assistant' }, { kind: 'text-delta', index: 0, delta: 'New reply' })
  reads = 0
  const next = applyHostMessage(writing, { type: 'state', rev: 2, set: { doing: 'writing' } })
  assert.equal(next.live, writing.live)
  assert.equal(reads, 0)
  const early = applyHostMessage(next, { type: 'state', rev: 3, messages: [{ op: 'append', messages: [{ id: 'a1', role: 'assistant', content: 'New reply' }] }] })
  assert.deepEqual(shown(early), ['assistant: Earlier', 'assistant (writing): New reply'])
  const ended = turn(early, { kind: 'message-end', role: 'assistant', stop: 'stop' })
  const caughtUp = applyHostMessage(ended, { type: 'state', rev: 4, set: { doing: null } })
  assert.equal(caughtUp.live, null)
  assert.deepEqual(shown(caughtUp), ['assistant: Earlier', 'assistant: New reply'])
})

test('a turn of several replies shows each once, whichever arrives first', () => {
  let state = applyHostMessage(initialHostState, hello)
  state = applyHostMessage(state, { type: 'state', rev: 1, reset: true, set: { busy: true }, messages: [{ op: 'reset', messages: [user] }] })

  const write = (text: string): TurnEvent[] => [
    { kind: 'message-start', role: 'assistant' },
    { kind: 'text-start', index: 0 },
    { kind: 'text-delta', index: 0, delta: text },
    { kind: 'text-end', index: 0, text },
    { kind: 'message-end', role: 'assistant', stop: 'toolUse' },
  ]
  // The second reply starts before hobkin has stored the first.
  state = turn(state, ...write('Looking it up.'), { kind: 'message-start', role: 'assistant' }, { kind: 'text-start', index: 0 }, { kind: 'text-delta', index: 0, delta: 'Found' })
  assert.deepEqual(shown(state), ['user: Say hello', 'assistant: Looking it up.', 'assistant (writing): Found'])

  state = applyHostMessage(state, { type: 'state', rev: 2, messages: [{ op: 'append', messages: [{ id: 'a1', role: 'assistant', content: 'Looking it up.' }] }] })
  assert.deepEqual(shown(state), ['user: Say hello', 'assistant: Looking it up.', 'assistant (writing): Found'])

  // A reply that was only a tool call has no words, so nothing of it is kept waiting for a stored copy.
  state = turn(state, { kind: 'text-end', index: 0, text: 'Found it.' }, { kind: 'message-end', role: 'assistant', stop: 'toolUse' })
  state = turn(state, { kind: 'message-start', role: 'assistant' }, { kind: 'tool-call', index: 0 }, { kind: 'message-end', role: 'assistant', stop: 'toolUse' })
  state = applyHostMessage(state, { type: 'state', rev: 3, messages: [{ op: 'append', messages: [{ id: 'a2', role: 'assistant', content: 'Found it.' }] }] })
  assert.deepEqual(shown(state), ['user: Say hello', 'assistant: Looking it up.', 'assistant: Found it.'])
  assert.equal(state.live, null)

  // A turn that stops in the middle of a reply leaves nothing live behind once hobkin says it is over.
  state = turn(state, { kind: 'message-start', role: 'assistant' }, { kind: 'text-start', index: 0 }, { kind: 'text-delta', index: 0, delta: 'Half a' })
  state = applyHostMessage(state, { type: 'state', rev: 4, set: { busy: false } })
  assert.equal(state.live, null)
  assert.deepEqual(shown(state).at(-1), 'assistant: Found it.')
})

test('live replies hide only newly stored assistant messages, preserving stored order and objects', () => {
  const messages: ChatMessage[] = [
    { id: 'old', role: 'assistant', content: 'Earlier reply' },
    { id: 'new', role: 'assistant', content: 'Still being streamed' },
    { id: 'user', role: 'user', content: 'Another question' },
    { id: 'notice', role: 'notice', content: 'A report arrived' },
  ]
  assert.equal(storedBesideLive(messages, null), messages)
  const shown = storedBesideLive(messages, { known: ['old', 'old'], replies: [], opened: 0 })
  assert.deepEqual(shown.map(({ id }) => id), ['old', 'user', 'notice'])
  for (const message of shown) assert.equal(message, messages.find(({ id }) => id === message.id))
  assert.equal(messages.length, 4, 'the source history is unchanged')
})

test('what the app says for the user only sits where it was said', () => {
  const stored: ChatMessage[] = [
    { id: 'u1', role: 'user', content: 'Before the help', at: '2026-11-09T14:00:00Z' },
    { id: 'u2', role: 'user', content: 'After the help', at: '2026-11-09T14:10:00Z' },
  ]
  const help: ChatMessage = { id: 'local:note:1', role: 'assistant', content: 'hobkin runs your checks on a schedule.', at: Date.parse('2026-11-09T14:05:00Z') }
  const days = buildConversation({ messages: stored, local: [help], now: NOW, timeZone: 'UTC' })

  assert.deepEqual(keys(days[0]!.entries), ['u1', 'local:note:1', 'u2'])
  // With nothing newer than it, it is the last thing said.
  const late = { ...help, id: 'local:note:2', at: Date.parse('2026-11-09T14:30:00Z') }
  assert.deepEqual(keys(buildConversation({ messages: stored, local: [help, late], now: NOW, timeZone: 'UTC' })[0]!.entries), ['u1', 'local:note:1', 'u2', 'local:note:2'])
})

test('a notice that a review is ready carries the review, so the chat can open it', () => {
  const ready = { id: 'notice:client:review-ready:change:shop:4c9e21', role: 'notice', content: 'The change review of "Round the total" in shop is ready.', tone: 'useful', review: 'change:shop:4c9e21', at: Date.parse('2026-11-12T15:00:00Z') } as ChatMessage
  const plain: ChatMessage = { id: 'n2', role: 'notice', content: 'A report arrived', tone: 'quiet', at: Date.parse('2026-11-12T15:01:00Z') }

  const entries = buildConversation({ messages: [ready, plain], now: Date.parse('2026-11-12T16:00:00Z'), timeZone: 'UTC' }).flatMap((day) => day.entries)

  assert.deepEqual(entries.map((entry) => (entry.kind === 'notice' ? entry.review ?? null : 'not a notice')), ['change:shop:4c9e21', null])
})

/** A digest as hobkin's desk posts it (075-chief-of-staff S4): the point, a line on what to move, then one line per item. */
const digestMessage = (id: string, at: string): ChatMessage => ({
  id, role: 'notice', tone: 'useful', at,
  content: [
    'Digest: 1 for today, 2 that can wait.',
    'Today is too full: about 7 of 8 hours (91%). To make room, move your 17:00 block.',
    '- The change review of "Round the total" in shop is ready.',
    '- Memory tidy-desk added.',
    '- Morning recap finished.',
  ].join('\n'),
  digest: {
    levels: { P1: 1, P2: 2 },
    items: [
      { id: 'notice:client:review-ready:a', level: 'P1', content: 'The change review of "Round the total" in shop is ready.', review: 'change:shop:4c9e21' },
      { id: 'notice:memory:b', level: 'P2', content: 'Memory tidy-desk added.', memory: { change: 'chg-1', name: 'tidy-desk', did: 'added' } },
      { id: 'notice:routine:c', level: 'P2', content: 'Morning recap finished.' },
    ],
  },
})

test('a digest is one row: its point, what hobkin says to move, and each line it held with its level and its own action', () => {
  const entries = buildConversation({ messages: [digestMessage('notice:digest:1', '2026-11-09T14:00:00Z')], now: NOW, timeZone: 'UTC' }).flatMap((day) => day.entries)

  assert.equal(entries.length, 1)
  const entry = entries[0]!
  if (entry.kind !== 'notice') throw new Error('a digest is a notice')
  assert.deepEqual(entry.digest, {
    point: 'Digest: 1 for today, 2 that can wait.',
    notes: ['Today is too full: about 7 of 8 hours (91%). To make room, move your 17:00 block.'],
    lines: [
      { id: 'notice:client:review-ready:a', text: 'The change review of "Round the total" in shop is ready.', level: 'P1', review: 'change:shop:4c9e21' },
      { id: 'notice:memory:b', text: 'Memory tidy-desk added.', level: 'P2', memory: { change: 'chg-1', name: 'tidy-desk', did: 'added' } },
      { id: 'notice:routine:c', text: 'Morning recap finished.', level: 'P2' },
    ],
  })
})

test('a digest report links only to the exact report available for its original notice', () => {
  const report = (id: string): Report => ({ id, title: 'Morning recap', body: 'Same words', outcome: 'completed' })
  const routine = report('morning/2026-11-09T14:00:00Z')
  const session = report('session:finished-session')
  const other = report('morning/2026-11-09T15:00:00Z')
  // The producer hashes the run ID, not its title, date, or report content.
  const hashed = `notice:report:${createHash('sha256').update(routine.id).digest('hex')}`
  const message = { content: 'Digest', digest: { items: [
    { id: hashed, content: 'Morning recap finished.' },
    { id: 'notice:session:finished-session', content: 'Morning recap finished.' },
    { id: 'notice:client:other', content: 'Morning recap finished.' },
    { id: 'notice:report:' + routine.id, content: 'Morning recap finished.' },
  ] } }
  const lines = readDigest(message)!.lines
  const index = reportsByNotice([other, routine, session])
  assert.deepEqual(lines.map(line => index.get(line.id!)), [routine, session, undefined, undefined])
  assert.equal(reportsByNotice([other]).get(hashed), undefined)
})

test('two digests with the same words stay two rows, and a host that sends no digest shows its lines as before', () => {
  const twice = buildConversation({
    messages: [digestMessage('notice:digest:1', '2026-11-09T14:00:00Z'), digestMessage('notice:digest:2', '2026-11-09T14:30:00Z')],
    now: NOW,
    timeZone: 'UTC',
  }).flatMap((day) => day.entries)
  assert.deepEqual(twice.map((entry) => entry.kind === 'notice' && entry.count), [1, 1])

  // An older hobkin: no `digest`, no `level`, or a digest whose items cannot be read.
  const older: ChatMessage[] = [
    { id: 'plain', role: 'notice', content: 'Morning recap finished.', tone: 'quiet', at: '2026-11-09T14:40:00Z' },
    { ...digestMessage('broken', '2026-11-09T14:41:00Z'), digest: { items: 'none' } } as unknown as ChatMessage,
  ]
  const shown = buildConversation({ messages: older, now: NOW, timeZone: 'UTC' }).flatMap((day) => day.entries)
  assert.deepEqual(shown.map((entry) => entry.kind === 'notice' && 'digest' in entry), [false, false])
})

test("each run of the main chat's schedules stands among the messages where it ended, by day, and runs in a row fold", () => {
  const messages: ChatMessage[] = [
    { id: 'asked', role: 'user', content: 'Watch the deploy', at: '2026-11-08T23:58:00Z' },
    { id: 'answer', role: 'assistant', content: 'Watching it.', at: '2026-11-09T14:00:00Z' },
  ]
  const schedule = { id: 'sch-1', name: 'Watch the deploy', does: 'shell' as const, command: 'deploy status' }
  const ran = (at: string) => ({ schedule, at: Date.parse(at), run: { at, startedAt: at, outcome: 'pending' as const, woke: false } })
  const runs = [ran('2026-11-08T23:59:00Z'), ran('2026-11-09T14:10:00Z'), ran('2026-11-09T14:12:00Z')]
  const days = buildConversation({ messages, runs, now: NOW, timeZone: 'UTC' })
  assert.deepEqual(days.map((day) => [day.label, day.entries.map((entry) => (entry.kind === 'schedule' ? `${entry.schedule.id}×${entry.runs.length}` : entry.key))]), [
    ['Yesterday', ['asked', 'sch-1×1']],
    ['Today', ['answer', 'sch-1×2']],
  ])
})


test('a chat follows the current system zone between deltas and still works without Temporal', () => {
  const build = createConversationBuilder()
  const input = { now: NOW, messages: [{ id: 'a', role: 'assistant' as const, content: 'Hello', at: '2026-11-09T02:00:00Z' }] }
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Temporal')
  let zone = 'Asia/Tokyo'
  try {
    Object.defineProperty(globalThis, 'Temporal', { configurable: true, value: { Now: { timeZoneId: () => zone } } })
    assert.equal(build(input)[0]?.label, 'Yesterday')
    zone = 'UTC'
    assert.equal(build(input)[0]?.label, 'Today')
    assert.equal(build({ ...input, timeZone: 'America/Toronto' })[0]?.label, 'Yesterday')
    Reflect.deleteProperty(globalThis, 'Temporal')
    assert.deepEqual(build(input), buildConversation({ ...input, timeZone: new Intl.DateTimeFormat().resolvedOptions().timeZone }))
  } finally {
    if (original) Object.defineProperty(globalThis, 'Temporal', original)
    else Reflect.deleteProperty(globalThis, 'Temporal')
  }
})

test('opening a turn and appending its stored row keep earlier days without exposing an early copy', () => {
  const build = createConversationBuilder()
  const messages: ChatMessage[] = [
    { id: 'a', role: 'assistant', content: 'Old', at: NOW - 86400000 },
    { id: 'u', role: 'user', content: 'Question', at: NOW },
  ]
  const input = { messages, now: NOW, timeZone: 'UTC' }
  const before = build(input)
  const live = { known: ['a', 'u'], opened: 1, replies: [{ serial: 0, blocks: ['Answer'], done: false }] }
  assert.equal(build({ ...input, live })[0], before[0])
  const saved = { ...input, messages: [...messages, { id: 'new', role: 'assistant' as const, content: 'Answer', at: NOW }] }
  const early = build({ ...saved, live })
  assert.deepEqual(keys(early[1]!.entries), ['u', 'live:0'])
  const settled = build(saved)
  assert.equal(settled[0], before[0])
  assert.deepEqual(keys(settled[1]!.entries), ['u', 'new'])
  assert.deepEqual(keys(before[1]!.entries), ['u'])
  const edited = { ...saved, messages: [{ ...messages[0]!, content: 'Changed' }, ...saved.messages.slice(1)] }
  assert.deepEqual(build(edited), buildConversation(edited))
  assert.deepEqual(build(input), before)
})

test('an appended repeated notice folds without altering the previous tail', () => {
  const build = createConversationBuilder()
  const note: ChatMessage = { id: 'n', role: 'notice', tone: 'quiet', content: 'Working', at: NOW }
  const input = { messages: [note], now: NOW, timeZone: 'UTC' }
  const first = build(input)
  const next = { ...input, messages: [note, { ...note, id: 'n2', at: NOW + 1 }] }
  assert.deepEqual(build(next), buildConversation(next))
  assert.deepEqual(first, buildConversation(input))
})

test('streaming deltas reuse the historical projection without changing previous outputs', () => {
  const build = createConversationBuilder()
  const messages: ChatMessage[] = [
    { id: 'older', role: 'assistant', content: 'Previous reply', at: '2026-11-08T12:00:00Z' },
    { id: 'n1', role: 'notice', content: 'Done', at: '2026-11-09T12:00:00Z' },
    { id: 'n2', role: 'notice', content: 'Done', at: '2026-11-09T12:01:00Z' },
    { id: 'new', role: 'assistant', content: 'Stored before the stream ends', at: '2026-11-09T14:00:00Z' },
  ]
  const local: ChatMessage[] = [{ id: 'local', role: 'assistant', content: 'Help', at: NOW }]
  const runs = [{ at: NOW, schedule: { id: 'sch', name: 'Check', does: 'wake' as const }, run: { at: new Date(NOW).toISOString(), outcome: 'pending' as const } }]
  const input = { messages, local, runs, now: NOW, timeZone: 'UTC' }
  const live = { known: ['older'], opened: 1, replies: [{ serial: 0, blocks: ['Hi'], done: false }] }
  const first = build({ ...input, live })
  const secondLive = { ...live, replies: [{ ...live.replies[0]!, blocks: ['Hi there'] }] }
  const second = build({ ...input, live: secondLive })
  assert.deepEqual(first, buildConversation({ ...input, live }))
  assert.deepEqual(second, buildConversation({ ...input, live: secondLive }))
  assert.equal(second[0], first[0], 'older day projection is reused')
  assert.equal(second[1]!.entries[0], first[1]!.entries[0], 'folded notice stays the same row')
  assert.equal(second[1]!.entries[2], first[1]!.entries[2], 'schedule stays the same row')
  assert.notEqual(second[1], first[1], 'tail day is copied before appending')
  assert.equal(first[1]!.entries.at(-1)?.text, 'Hi')
  assert.equal(second[1]!.entries.at(-1)?.text, 'Hi there')

  const outbox = [{ id: 1, text: 'Just sent', at: NOW, accepted: false }, { id: 2, text: 'Waiting above input', at: NOW, accepted: false, queue: 'steer' as const }]
  const sent = build({ ...input, live: secondLive, outbox })
  assert.deepEqual(keys(sent[1]!.entries), ['n1', 'local', `schedule:sch:${runs[0]!.run.at}`, 'live:0', 'outbox:1'])
  assert.equal(second[1]!.entries.at(-1)?.key, 'live:0', 'sent messages do not mutate the previous tail')
  for (const changed of [
    { ...input, messages: [...messages, { id: 'u', role: 'user' as const, content: 'More' }], live },
    { ...input, local: [], live },
    { ...input, runs: [], live },
    { ...input, live: { ...live, known: ['older', 'new'] } },
  ]) {
    assert.deepEqual(build(changed), buildConversation(changed), 'a historical input change invalidates the cached projection')
  }
  const settled = { ...input, live: null }
  assert.deepEqual(build(settled), buildConversation(settled), 'stored reply becomes visible after settlement')
  const tomorrow = { ...input, now: NOW + 86400000, live }
  assert.deepEqual(build(tomorrow), buildConversation(tomorrow), 'midnight changes labels and the live group')
  const otherZone = { ...input, timeZone: 'Asia/Tokyo', live }
  assert.deepEqual(build(otherZone), buildConversation(otherZone), 'timezone changes the grouping')
})

test('a confirmed merge arrives as an update to the original review row without folding other review actions', () => {
  const ready = { id: 'notice:client:review-ready:a', role: 'notice', content: 'The review of acme/web#12 "Fix totals" is ready: safe to deploy. Open it from Work › Ready for Review.', review: 'change:a', at: NOW } as ChatMessage
  const other = { ...ready, id: 'notice:client:review-ready:b', review: 'change:b' }
  const before = [ready, other]
  const merged = { ...ready, reviewMerged: true }
  const updates = diffMessages(before, [merged, other])
  assert.deepEqual(updates, [{ op: 'update', id: ready.id, message: merged }])
  const messages = applyMessageOps(before, updates)
  const entries = buildConversation({ messages, now: NOW }).flatMap(day => day.entries)
  assert.deepEqual(entries.map(entry => entry.kind === 'notice' && [entry.key, entry.at, entry.review, entry.reviewMerged, entry.text]), [
    [ready.id, NOW, 'change:a', true, 'Merged: acme/web#12 "Fix totals".'], [other.id, NOW, 'change:b', undefined, ready.content],
  ])
})
