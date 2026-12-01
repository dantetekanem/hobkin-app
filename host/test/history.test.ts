import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { HistoryConversation, HistoryEntry } from '#shared/commands/registry.ts'
import { History } from '../src/history.ts'
import { afterTest, Client, fakeCommands, hostFor, temporaryDirectory } from './support.ts'

/** Every file in a folder, by name, with what it holds and when it last changed. */
const filesIn = (folder: string) =>
  Object.fromEntries(readdirSync(folder).map((name) => [name, `${createHash('sha256').update(readFileSync(join(folder, name))).digest('hex')} ${statSync(join(folder, name)).mtimeMs}`]))
const said = ({ messages }: HistoryConversation) => messages.map(({ role, text }) => `${role}: ${text}`)

test('lists earlier main sessions', async (t) => {
  const host = await hostFor(t, { scripted: { reply: ({ index }) => (index === 0 ? { text: '**First** answer', thinking: 'Private reasoning' } : { text: 'Second answer' }) } })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const answered = (text: string) => client.until((now) => now.messages.some(({ content }) => content === text) && now.snapshot.busy === false, text)

  await client.run('conversation.send', { text: 'Plan the trip\nwith the details' })
  await answered('**First** answer')
  // hobkin's own /reset starts a new conversation file, and its /clear hides what Chat shows.
  await client.run('slash.run', { name: '/reset' })
  await client.run('conversation.send', { text: 'After the reset' })
  await answered('Second answer')
  await client.run('slash.run', { name: '/clear' })

  const sessions = join(host.root, 'sessions')
  const before = filesIn(sessions)
  const { conversations } = await client.run<{ conversations: HistoryEntry[] }>('history.list')
  assert.deepEqual(
    conversations.map(({ title, messages, current }) => ({ title, messages, current })),
    [
      { title: 'After the reset', messages: 2, current: true },
      { title: 'Plan the trip', messages: 2, current: false },
    ],
  )

  const earlier = await client.run<HistoryConversation>('history.open', { id: conversations[1]!.id })
  assert.deepEqual(said(earlier), ['user: Plan the trip\nwith the details', 'assistant: **First** answer'])
  assert.doesNotMatch(JSON.stringify(earlier), /Private reasoning/)
  // What /clear hid is still in the conversation, and History shows it.
  assert.deepEqual(said(await client.run<HistoryConversation>('history.open', { id: conversations[0]!.id })), ['user: After the reset', 'assistant: Second answer'])
  assert.deepEqual(filesIn(sessions), before)

  const outside = await client.command('history.open', { id: '../config.json' })
  assert.equal(!outside.ok && outside.error.code, 'invalid-arguments')
})

test('History lists main conversations and continues ended Agent and Claude Code threads', async (t) => {
  const { bin } = fakeCommands(t, ['claude'])
  const path = process.env.PATH
  process.env.PATH = `${bin}:${path}`
  afterTest(t, () => { process.env.PATH = path })
  const host = await hostFor(t)
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  await client.run('conversation.send', { text: 'Main thread' })
  await client.until(view => !view.snapshot.busy && view.messages.some(message => message.role === 'assistant'), 'main answer')
  for (const engine of [{ kind: 'tier', tier: 'fast' }, { kind: 'claude' }]) {
    const title = engine.kind === 'claude' ? 'Claude thread' : 'Agent thread'
    const { id } = await client.run<{ id: string }>('hobkin.start', { cwd: host.root, engine, text: title, title })
    await client.until(view => view.snapshot.hobkins?.some(agent => agent.id === id && agent.state === 'waiting') === true, 'agent answer')
    await client.run('hobkin.end', { id })
  }
  const { conversations } = await client.run<{ conversations: HistoryEntry[] }>('history.list')
  assert.deepEqual(conversations.map(row => [row.source, row.title]), [['claude', 'Claude thread'], ['agent', 'Agent thread'], ['main', 'Main thread']])
  for (const row of conversations.slice(0, 2)) {
    const opened = await client.run<HistoryConversation>('history.open', { id: row.id })
    assert.equal(opened.messages[0]?.text, row.title)
    assert.ok(opened.messages[1]?.text)
    assert.equal(row.messages, opened.messages.length)
    const id = row.id.slice('hobkin:'.length)
    // The scripted Pi runner returns a reply but doesn't create a session file.
    if (row.source === 'agent') {
      await assert.rejects(client.run('hobkin.reopen', { id }), /saved session is unavailable/)
      mkdirSync(join(host.root, 'hobkins'), { recursive: true })
      writeFileSync(join(host.root, 'hobkins', `${id}.jsonl`), '{"type":"session"}\n')
    }
    await client.run('hobkin.reopen', { id })
    await client.until(view => view.snapshot.hobkins?.some(agent => agent.id === id && agent.turns === 1 && agent.state === 'waiting') === true, 'original agent ready for input')
    const continued = await client.run<{ run: string }>('hobkin.say', { id, text: 'Continue this thread.' })
    await client.until(view => view.snapshot.hobkins?.some(agent => agent.id === id && agent.turns === 2 && agent.state === 'waiting') === true, continued.run)
    const transcript = await client.run<HistoryConversation>('history.open', { id: row.id })
    assert.deepEqual(transcript.messages.filter(message => message.role === 'user').map(message => message.text), [row.title, 'Continue this thread.'])
  }
})

test("reads only hobkin's main session files, within its bounds", async (t) => {
  const home = temporaryDirectory(t)
  const sessions = join(home, 'sessions')
  mkdirSync(sessions)
  let entries = 0
  const conversation = (at: number, steps: [role: string, content: unknown, parent?: string][]) => {
    let parentId: string | null = null
    const lines = [{ type: 'session', version: 3, id: `s${at}`, timestamp: new Date(at).toISOString(), cwd: home }]
    for (const [role, content, parent] of steps) {
      const id = `e${++entries}`
      lines.push({ type: 'message', id, parentId: parent ?? parentId, timestamp: new Date(at).toISOString(), message: { role, content, timestamp: (at += 1000) } } as never)
      parentId = id
    }
    return lines.map((line) => JSON.stringify(line)).join('\n') + '\n'
  }
  const A = 'main-11111111-1111-4111-8111-111111111111.jsonl'
  const B = 'main-33333333-3333-4333-8333-333333333333.jsonl'
  const pairs = [1, 2, 3, 4, 5].flatMap((n): [string, string][] => [['user', `Question ${n}`], ['assistant', `Answer ${n}`]])
  writeFileSync(
    join(sessions, A),
    conversation(Date.UTC(2026, 10, 9), [
      ['user', '<hobkin-work>\n{"queued":1}\n</hobkin-work>\n\nWhat is *new*?\nMore words'],
      ['assistant', [{ type: 'text', text: 'Abandoned branch' }]],
      ['assistant', [{ type: 'thinking', thinking: 'hidden reasoning' }, { type: 'text', text: 'Two **things**.' }, { type: 'toolCall', id: 'c1', name: 'read', arguments: { path: '/secret' } }], 'e1'],
      ['toolResult', [{ type: 'text', text: 'tool output' }]],
      ['user', '<hobkin-wake>\n{}\n</hobkin-wake>'],
      ...pairs,
    ]),
  )
  const limit = statSync(join(sessions, A)).size
  writeFileSync(join(sessions, B), conversation(Date.UTC(2026, 10, 1), [['user', 'Big start'], ['user', 'y'.repeat(limit)], ['user', 'Never read']]))
  writeFileSync(join(sessions, 'notes.jsonl'), conversation(Date.UTC(2026, 10, 10), [['user', 'Not a main session']]))
  writeFileSync(join(sessions, 'main.jsonl'), '{"type":"message"}\n')
  writeFileSync(join(home, 'elsewhere.jsonl'), conversation(Date.UTC(2026, 10, 10), [['user', 'Through a link']]))
  symlinkSync(join(home, 'elsewhere.jsonl'), join(sessions, 'main-22222222-2222-4222-8222-222222222222.jsonl'))
  const before = filesIn(sessions)

  const history = new History(home, () => join(sessions, A), { files: 10, bytes: limit, messages: 11 })
  const { conversations } = await history.list()
  assert.deepEqual(
    conversations.map(({ id, title, messages, current, cut }) => ({ id, title, messages, current, cut })),
    [
      { id: A, title: 'What is *new*?', messages: 12, current: true, cut: false },
      { id: B, title: 'Big start', messages: 1, current: false, cut: true },
    ],
  )

  const opened = await history.open(A)
  assert.equal(opened.earlier, 1)
  assert.deepEqual(said(opened).slice(0, 3), ['assistant: Two **things**.', 'user: Question 1', 'assistant: Answer 1'])
  assert.equal(opened.messages.length, 11)
  assert.doesNotMatch(JSON.stringify([conversations, opened]), /hidden reasoning|\/secret|tool output|hobkin-wake|Abandoned/)
  assert.deepEqual(said(await history.open(B)), ['user: Big start'])

  for (const id of ['notes.jsonl', 'main-22222222-2222-4222-8222-222222222222.jsonl', 'main-44444444-4444-4444-8444-444444444444.jsonl']) {
    await assert.rejects(history.open(id), /not one of hobkin's conversations/)
  }
  assert.deepEqual(filesIn(sessions), before)
})

test('History shows a made title in place of the first line, asks for the ones it lacks, and says how many are being made', async (t) => {
  const home = temporaryDirectory(t)
  const sessions = join(home, 'sessions')
  mkdirSync(sessions)
  const file = (at: number, lines: object[]) =>
    [{ type: 'session', version: 3, id: `s${at}`, timestamp: new Date(at).toISOString(), cwd: home }, ...lines].map((line) => JSON.stringify(line)).join('\n') + '\n'
  const message = (id: string, parentId: string | null, role: string, text: string, at: number) => ({ type: 'message', id, parentId, timestamp: new Date(at).toISOString(), message: { role, content: text, timestamp: at } })
  const A = 'main-11111111-1111-4111-8111-111111111111.jsonl'
  const B = 'main-22222222-2222-4222-8222-222222222222.jsonl'
  const C = 'main-33333333-3333-4333-8333-333333333333.jsonl'
  const D = 'main-44444444-4444-4444-8444-444444444444.jsonl'
  const at = Date.UTC(2026, 10, 9)
  writeFileSync(join(sessions, A), file(at, [message('a1', null, 'user', 'Help me plan a trip\nwith details', at), message('a2', 'a1', 'assistant', 'Sure.', at + 1000)]))
  writeFileSync(join(sessions, B), file(at - 1e6, [message('b1', null, 'user', 'Fix the login bug', at - 1e6), { type: 'session_info', id: 'b2', parentId: 'b1', name: 'Named by Pi' }]))
  writeFileSync(join(sessions, C), file(at - 2e6, [message('c1', null, 'user', 'Already titled', at - 2e6), message('c2', 'c1', 'assistant', 'Yes.', at - 2e6 + 1000)]))
  writeFileSync(join(sessions, D), file(at - 3e6, [message('d1', null, 'assistant', 'Only an answer', at - 3e6)]))
  const before = filesIn(sessions)

  const wanted: [string, string[]][] = []
  const titles = {
    get: (key: string, words: string[]) => (key === C && words.join() === 'Already titled,Yes.' ? 'A made title' : null),
    want: (key: string, words: string[]) => void wanted.push([key, words]),
    pending: () => wanted.length,
  }
  const history = new History(home, () => join(sessions, A), undefined, titles)
  const listed = await history.list()
  assert.deepEqual(
    listed.conversations.map(({ id, title }) => [id, title]),
    [[A, 'Help me plan a trip'], [B, 'Named by Pi'], [C, 'A made title'], [D, 'A conversation without words']],
  )
  // Pi's own name is kept, a made title is not asked for again, and a conversation with no word from the user waits.
  assert.deepEqual(wanted, [[A, ['Help me plan a trip\nwith details', 'Sure.']]])
  assert.equal(listed.titling, 1)
  assert.equal((await history.open(C)).title, 'A made title')
  assert.equal((await history.open(B)).title, 'Named by Pi')
  assert.deepEqual(filesIn(sessions), before)

  // A host with no titles answers as it always did.
  assert.equal('titling' in (await new History(home, () => null).list()), false)
})
