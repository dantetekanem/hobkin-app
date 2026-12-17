import assert from 'node:assert/strict'

import { after, mock, test } from 'node:test'
import { Activity, createElement, memo, useEffect, useMemo, useSyncExternalStore } from 'react'
import type { HostMessage } from '../../shared/protocol/messages.ts'
import type { ChatMessage } from '../../shared/protocol/snapshot.ts'
import type { TurnEvent } from '../../shared/protocol/turn.ts'
import type { Entry } from '../src/features/chat/conversation.ts'
import type { OutboxEntry } from '../src/features/chat/outbox.ts'
import { applyHostMessage } from '../src/lib/host/state.ts'
import { mountCounting } from './render-count.ts'

Object.defineProperty(globalThis, 'window', { configurable: true, value: {
  localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
} })
// The app's `@/` imports point at ui/src, as Vite resolves them.

mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
const { HostConnection } = await import('../src/lib/host/connection.ts')
mock.method(HostConnection.prototype, 'start', () => { throw new Error('Connection must stay stopped') })
mock.method(HostConnection.prototype, 'command', async () => { throw new Error('Nothing here sends commands') })
const { hostStore } = await import('../src/lib/host/client.ts')
const { useHost } = await import('../src/lib/host/index.ts')
const { buildConversation } = await import('../src/features/chat/conversation.ts')
const { arrangementOf, arrivalsOf, copyOf, drawnOf } = await import('../src/features/chat/chat-rows.ts')
after(() => {
  mock.restoreAll()
  mock.timers.reset()
  Reflect.deleteProperty(globalThis, 'window')
})

const NOW = Date.parse('2026-11-21T15:00:00Z')
let rev = 1
let seq = 1
const send = (message: HostMessage) => hostStore.setState((state) => applyHostMessage(state, message), true)
const turn = (event: TurnEvent): HostMessage => ({ type: 'turn', seq: seq++, event })

const stored: ChatMessage[] = Array.from({ length: 40 }, (_, index) => ({
  id: `m${index}`,
  role: index % 2 ? 'assistant' : 'user',
  content: `Message ${index} with **some** words`,
  at: NOW - (40 - index) * 60000,
}))
// Two identical notices in a row fold into one line, and one message the user sent waits in the outbox.
stored.push({ id: 'n1', role: 'notice', content: 'Morning recap finished', tone: 'useful', at: NOW - 30000 }, { id: 'n2', role: 'notice', content: 'Morning recap finished', tone: 'useful', at: NOW - 20000 })
const outbox: OutboxEntry[] = [{ id: 1, text: 'And one more thing', at: NOW - 10000, accepted: true }]

send({ type: 'hello', protocol: 1, home: '/fake/home', model: 'live', models: null, viewState: null, owner: { state: 'live', limits: { images: 4, imageBytes: 1 } }, signIn: { status: 'signed-in' } })
send({ type: 'state', rev: rev++, reset: true, set: { busy: true }, messages: [{ op: 'reset', messages: stored }] })

test('a live delta leaves history unread; stored copies and moved rows still match by words or key', () => {
  let reads = 0
  const old: Entry = { kind: 'message', role: 'assistant', key: 'old', at: NOW, get text() { reads++; return 'Old answer' } }
  const row = (key: string, text: string): Entry => ({ kind: 'message', role: 'assistant', key, text, at: NOW })
  const day = (...entries: Entry[]) => ({ key: 'today', label: 'Today', entries })
  const first = drawnOf([day(old, row('live:0', 'First'))], 1)
  const next = [day(old, row('live:0', 'First reply'))]
  assert.equal(arrivalsOf(next, 1, first).size, 0)
  const before = drawnOf(next, 1)
  assert.equal(reads, 0)
  const changed = [day(row('a', 'New A'), row('saved', 'First reply'), row('old', 'Edited'), row('b', 'New B'))]
  assert.deepEqual([...arrivalsOf(changed, 1, before)], [['a', 0], ['b', 1]])
  assert.equal(arrivalsOf(changed, 2, before).size, 0)
})

test('a token reuses the stored rows as a group, but edits, moves, arrivals and new glosses redraw them', async () => {
  const { splitRows, sameRows } = await import('../src/features/chat/chat-rows.ts')
  const row = (key: string, text = key): Entry => ({ kind: 'message', role: 'assistant', key, text, at: NOW })
  const history = [row('a'), row('b')]
  const sent = row('outbox:1')
  const live = row('live:1')
  assert.deepEqual(splitRows(history), [history, []])
  assert.deepEqual(splitRows([sent]), [[], [sent]])
  assert.deepEqual(splitRows([...history, live, sent]), [history, [live, sent]])
  const [entries, tail] = splitRows([...history, row('live:1', 'More words'), sent])
  assert.deepEqual(tail.map(entry => entry.text), ['More words', sent.text])
  const before = { entries: history, arrivals: new Map<string, number>(), dressable: new Set(['a', 'b']) }
  const after = { entries, arrivals: new Map<string, number>(), dressable: new Set(['b', 'a']) }
  assert.ok(sameRows(before, after))
  assert.ok(!sameRows(before, { ...after, entries: entries.toReversed() }))
  assert.ok(!sameRows(before, { ...after, entries: [row('a', 'Edited'), history[1]!] }))
  assert.ok(!sameRows(before, { ...after, entries: history.slice(0, 1) }))
  assert.ok(!sameRows(before, { ...after, dressable: new Set(['a', 'live:1']) }))
  assert.ok(!sameRows(before, { ...after, arrivals: new Map([['b', 0]]) }))
  assert.ok(!sameRows({ ...before, arrivals: new Map([['b', 0]]) }, after))
})

test('a token draws the writing row only', async () => {
  const draws = new Map<string, number>()
  // The chat's rows as MessageList draws them: one memo row per entry, with what chat-rows.ts gives it.
  const Row = memo(function Row({ entry }: { entry: Entry; order: number | null; arrangement: string }) {
    draws.set(entry.key, (draws.get(entry.key) ?? 0) + 1)
    return null
  })
  let before: ReturnType<typeof drawnOf> | null = null
  function List() {
    const messages = useHost((state) => state.messages)
    const live = useHost((state) => state.live)
    const epoch = useHost((state) => state.epoch)
    const days = useMemo(() => buildConversation({ messages, live, outbox, now: NOW, timeZone: 'UTC' }), [messages, live])
    const arrivals = arrivalsOf(days, epoch, before)
    const arrangement = arrangementOf(days)
    useEffect(() => {
      before = drawnOf(days, epoch)
    })
    return days.flatMap((day) => day.entries.map((entry) => createElement(Row, { key: entry.key, entry, order: arrivals.get(entry.key) ?? null, arrangement })))
  }
  const mounted = await mountCounting(() => createElement(List))
  // Forty messages, the folded notices and the message waiting to be stored.
  assert.equal(draws.size, 42)

  await mounted.change(() => send(turn({ kind: 'message-start', role: 'assistant' })))
  await mounted.change(() => send(turn({ kind: 'text-start', index: 0 })))
  await mounted.change(() => send(turn({ kind: 'text-delta', index: 0, delta: 'Here ' })))
  // A turn that has said nothing yet draws nothing. Its first word arrives as a row: every other row learns the
  // list changed, once.
  assert.equal(draws.get('live:0'), 1)
  assert.ok([...draws].every(([key, count]) => key === 'live:0' || count === 2))
  draws.clear()

  for (const word of ['is ', 'what ', 'I ', 'found ', 'in ', 'the ', 'logs ', 'this ', 'morning. ']) {
    await mounted.change(() => send(turn({ kind: 'text-delta', index: 0, delta: word })))
  }
  assert.deepEqual([...draws], [['live:0', 9]])
  await mounted.unmount()
})

test('a reply offers its own words to copy, and no other row does', () => {
  const entries = buildConversation({ messages: stored, outbox, now: NOW, timeZone: 'UTC' }).flatMap((day) => day.entries)
  const isReply = (entry: Entry) => entry.kind === 'message' && entry.role === 'assistant'
  const reply = entries.find(isReply)
  const otherRows = entries.filter((entry) => !isReply(entry))
  assert.ok(reply, 'the conversation holds a reply')

  // The Markdown as hobkin wrote it, so it pastes with its emphasis.
  assert.equal(copyOf(reply), 'Message 1 with **some** words')

  // The user's own messages, the folded notice and the message waiting to be stored.
  for (const row of otherRows) {
    assert.equal(copyOf(row), null, `${row.kind} ${row.key}`)
  }

  const wordless = { ...reply, text: ' \n' }
  assert.equal(copyOf(wordless), null)
})

/** Text that changes from outside React, as a host message changes a step's words. */
function changing(first: string) {
  let value = first
  const listeners = new Set<() => void>()
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  return {
    get value() {
      return value
    },
    set(next: string) {
      value = next
      for (const listener of listeners) listener()
    },
    use: () => useSyncExternalStore(subscribe, () => value),
  }
}

test('a safe word that is due appears before a timer, even at startup; bursts still share a deadline', async () => {
  let now = 12
  mock.method(performance, 'now', () => now)
  const { usePaced } = await import('../src/features/chat/use-paced.ts')
  const { nextReveal, revealedNow } = await import('../src/features/chat/stream-buffer.ts')
  const words = changing('')
  const writing = changing('yes')
  const shown: string[] = []
  function Step() {
    shown.push(usePaced(words.use(), writing.use() === 'yes', (text, seen) => nextReveal(text, seen, false), revealedNow))
    return null
  }
  const mounted = await mountCounting(() => createElement(Step))
  await mounted.change(() => words.set('First **bo'))
  assert.equal(shown.at(-1), 'First', 'show the safe prefix with the incoming render')
  const advance = (ms: number) => mounted.change(() => {
    now += ms
    mock.timers.tick(ms)
  })
  await advance(40)
  await mounted.change(() => words.set('First **bold** '))
  await advance(59)
  await mounted.change(() => words.set('First **bold** word '))
  assert.equal(shown.at(-1), 'First')
  await advance(1)
  assert.equal(shown.at(-1), 'First **bold** word')
  await advance(100)
  await mounted.change(() => words.set('First **bold** word again '))
  assert.equal(shown.at(-1), 'First **bold** word again', 'no zero-delay timer at the deadline')
  await mounted.change(() => words.set('First **bold** word again now '))
  await mounted.change(() => writing.set('no'))
  await advance(200)
  assert.equal(shown.at(-1), words.value)
  await mounted.unmount()
})

test("the agent page's streaming step shows its words at most ten times a second", async () => {
  let now = 1000
  mock.method(performance, 'now', () => now)
  const { usePaced } = await import('../src/features/chat/use-paced.ts')
  const words = changing('Reading')
  const shown: string[] = []
  function Step() {
    shown.push(usePaced(words.use(), true))
    return null
  }
  const mounted = await mountCounting(() => createElement(Step))
  // Forty updates in a second, as the host sends an agent's words.
  for (let update = 0; update < 40; update++) {
    await mounted.change(() => {
      now += 25
      mock.timers.tick(25)
      words.set(`${words.value} more`)
    })
  }
  const changes = shown.filter((text, at) => at > 0 && text !== shown[at - 1]).length
  assert.ok(changes <= 10, `${changes} changes shown`)
  // Once the words stop, the last of them shows.
  await mounted.change(() => {
    now += 100
    mock.timers.tick(100)
  })
  assert.equal(shown.at(-1), words.value)
  await mounted.unmount()
})

test('entering a view with an already-written live message renders it whole at once without replaying ticks', async () => {
  let now = 2000
  mock.method(performance, 'now', () => now)
  const { usePaced } = await import('../src/features/chat/use-paced.ts')
  const { nextReveal, revealedNow } = await import('../src/features/chat/stream-buffer.ts')
  const revealNext = (all: string, shown: string) => nextReveal(all, shown, false)
  const existing = Array.from({ length: 12 }, (_, index) => `Paragraph ${index + 1} with words.\n\n`).join('')
  const words = changing(`${existing}Tail `)
  const shown: string[] = []
  function Step() {
    shown.push(usePaced(words.use(), true, revealNext, revealedNow))
    return null
  }
  const mounted = await mountCounting(() => createElement(Step))
  assert.equal(shown[0], `${existing}Tail`, 'first render already shows every complete line')
  // Advancing timers produces zero catch-up replay frames.
  await mounted.change(() => {
    now += 1000
    mock.timers.tick(1000)
  })
  assert.equal(shown.length, 1, 'no incremental replay renders on already-received text')
  await mounted.unmount()
})

test('returning to a kept hidden view (<Activity>) snaps to text received while away instead of replaying it', async () => {
  let now = 3000
  mock.method(performance, 'now', () => now)
  const { usePaced } = await import('../src/features/chat/use-paced.ts')
  const { nextReveal, revealedNow } = await import('../src/features/chat/stream-buffer.ts')
  const revealNext = (all: string, shown: string) => nextReveal(all, shown, false)
  const words = changing('First line.\n')
  const mode = changing('visible')
  const shown: string[] = []
  function Step() {
    shown.push(usePaced(words.use(), true, revealNext, revealedNow))
    return null
  }
  function Page() {
    return createElement(Activity, { mode: mode.use() as 'visible' | 'hidden', children: createElement(Step) })
  }
  const mounted = await mountCounting(() => createElement(Page))
  assert.equal(shown.at(-1), 'First line.\n')

  // Hide the page (<KeptPage>), accumulate 12 new paragraphs while hidden, then return.
  await mounted.change(() => mode.set('hidden'))
  const added = Array.from({ length: 12 }, (_, index) => `\nLater paragraph ${index + 1}.\n`).join('')
  await mounted.change(() => words.set(`First line.\n${added}`))
  const beforeShow = shown.length
  await mounted.change(() => mode.set('visible'))
  assert.equal(shown.at(-1), `First line.\n${added}`, 're-showing snaps straight to everything received while hidden')

  // Advancing timers afterward schedules no catch-up replay.
  const afterShow = shown.length
  await mounted.change(() => {
    now += 1000
    mock.timers.tick(1000)
  })
  assert.equal(shown.length, afterShow, `expected no replay after re-show (had ${afterShow - beforeShow} initial sync renders)`)
  await mounted.unmount()
})
