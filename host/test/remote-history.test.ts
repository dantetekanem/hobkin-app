import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { WebSocketServer } from 'ws'
import type { HistoryConversation, HistoryEntry } from '#shared/commands/registry.ts'
import { isPastId, type HistoryItem } from '#shared/remote/history.ts'
import type { ChatItem } from '#shared/remote/messaging.ts'
import { agentClosing, type AgentClosing, type ClosingOptions, type KeptAgent } from '../src/remote/closing.ts'
import { RemoteContents, type PhoneSnapshot } from '../src/remote/contents.ts'
import { PhoneHistory, type PhoneHistoryOptions } from '../src/remote/history.ts'
import type { RemoteLease } from '../src/remote/leases.ts'
import { RemoteLists } from '../src/remote/lists.ts'
import { phoneSession, type PhoneSeat } from '../src/remote/phone.ts'
import type { RemoteAgentRow } from '../src/remote/principal.ts'
import { eventually, FakeRelay, fixtureMac, pairedVault } from './remote-relay.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

const REQUEST = '11111111-1111-4111-8111-111111111111'
const AGENT = 'a1b2c3d4', AT = Date.parse('2026-12-24T12:00:00.000Z')
const SECRET = `sk-ant-api03-${'a1B2c3D4'.repeat(8)}`

const noLists: PhoneSeat = { read: () => undefined, rows: (rows) => [...rows], markRead: async () => {}, seen: async () => {} }

test('the phone closes an agent and opens it again over its session, and is told when it is at work', async (t) => {
  const asked: unknown[] = []
  const closing: AgentClosing = {
    close: async (id, { stop }) => (asked.push(['close', id, stop]), id === AGENT ? { status: stop ? 'closed' : 'working' } : { status: 'denied', error_code: 'not_found' }),
    reopen: async (id) => {
      asked.push(['reopen', id])
      if (id !== AGENT) throw Error('The runtime is gone.')
      return { status: 'open' }
    },
  }
  const { phone } = await fixtureMac(t, { seat: { phone: { ...noLists, closing } } })
  const session = await (await phone().call()).live()
  assert.deepEqual((await session.next('voice_grant')).features, ['messaging-1', 'files-1', 'history-1'])
  const answers = async (control: { type: string; [field: string]: unknown }) => {
    session.send({ request_id: REQUEST, ...control })
    const { request_id, agent_id, status, error_code } = await session.next(`${control.type}_result`)
    assert.deepEqual([request_id, agent_id], [REQUEST, control.agent_id])
    return [status, error_code]
  }
  assert.deepEqual(await answers({ type: 'agent_close', agent_id: AGENT }), ['working', undefined])
  assert.deepEqual(await answers({ type: 'agent_close', agent_id: AGENT, stop: true }), ['closed', undefined])
  assert.deepEqual(await answers({ type: 'agent_close', agent_id: '00000000' }), ['denied', 'not_found'])
  assert.deepEqual(await answers({ type: 'agent_reopen', agent_id: AGENT }), ['open', undefined])
  assert.deepEqual(await answers({ type: 'agent_reopen', agent_id: '00000000' }), ['error', 'unavailable'], 'what goes wrong is an answer too')
  assert.deepEqual(asked, [['close', AGENT, false], ['close', AGENT, true], ['close', '00000000', false], ['reopen', AGENT], ['reopen', '00000000']])

  for (const control of [
    { type: 'agent_close', request_id: REQUEST, agent_id: 'main' },
    { type: 'agent_close', request_id: REQUEST, agent_id: 'a1b2c3d4:0011223344556677' },
    { type: 'agent_close', request_id: REQUEST, agent_id: AGENT, stop: false },
    { type: 'agent_reopen', request_id: 'one', agent_id: AGENT },
    { type: 'agent_close_result', request_id: REQUEST, agent_id: AGENT, status: 'closed' },
  ]) assert.throws(() => session.send(control), /Invalid remote protocol data/, JSON.stringify(control))
  await session.beat()
  assert.equal(asked.length, 5)
})

test('a phone that may not write, or a Mac without it, closes nothing, and no answer follows a phone that is gone', async () => {
  const control = { type: 'agent_close', request_id: REQUEST, agent_id: AGENT }
  const over = new AbortController(), sent: unknown[] = []
  const session = (grants: string[], seat: PhoneSeat) =>
    phoneSession({ lease: { id: 'lease', principal: { grants, signal: over.signal } } as unknown as RemoteLease, seat, send: (answer) => void sent.push(answer), failed: () => {} })
  let closes = 0
  const answer = Promise.withResolvers<void>()
  const closing: AgentClosing = { close: async () => (closes++, await answer.promise, { status: 'closed' }), reopen: async () => ({ status: 'open' }) }
  assert.throws(() => session(['voice', 'agents_read'], { ...noLists, closing }).take(control), /scope/)
  assert.throws(() => session(['voice', 'agents_read', 'chat'], noLists).take(control), /scope/)
  assert.equal(closes, 0)

  assert.equal(session(['voice', 'agents_read', 'chat'], { ...noLists, closing }).take(control), true)
  over.abort('connection_lost')
  answer.resolve()
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.deepEqual([closes, sent], [1, []])
})

test('an agent is closed when it does nothing, or when the user said yes to stopping it', async () => {
  const signal = new AbortController().signal
  const kept: Record<string, KeptAgent & { origin?: string; private?: boolean }> = {
    idle: { state: 'waiting', run: null }, works: { state: 'working', run: 'r1' }, helpers: { state: 'waiting', run: null }, over: { state: 'ended', run: null },
    private: { state: 'waiting', private: true }, dream: { state: 'waiting', origin: 'dream' },
  }
  const did: string[] = []
  const options: ClosingOptions = {
    kept: async (id) => kept[id],
    hasHelpersOut: (id) => id === 'helpers',
    end: async (id, { idle }) => {
      if (idle && kept[id]!.state === 'working') return false
      did.push(`end ${id}`)
      kept[id] = { state: 'ended', run: null }
      return true
    },
    reopen: async (id) => void did.push(`reopen ${id}`),
    shown: async () => void did.push('shown'),
  }
  const { close, reopen } = agentClosing(options)
  const closes = async (id: string, stop = false) => ({ ...(await close(id, { stop, signal })), did: did.splice(0) })
  assert.deepEqual(await closes('idle'), { status: 'closed', did: ['end idle', 'shown'] }, 'the answer comes after the lists know')
  assert.deepEqual(await closes('works'), { status: 'working', did: [] })
  assert.deepEqual(await closes('helpers'), { status: 'working', did: [] })
  assert.deepEqual(await closes('works', true), { status: 'closed', did: ['end works', 'shown'] })
  assert.deepEqual(await closes('helpers', true), { status: 'closed', did: ['end helpers', 'shown'] })
  assert.deepEqual(await closes('over'), { status: 'closed', did: ['shown'] }, 'one that is closed counts as closed')
  for (const id of ['private', 'dream', 'nobody']) assert.deepEqual(await closes(id, true), { status: 'denied', error_code: 'not_found', did: [] })

  assert.deepEqual([await reopen('over'), await reopen('private')], [{ status: 'open' }, { status: 'denied', error_code: 'not_found' }])
  assert.deepEqual(did, ['reopen over', 'shown'])
  for (const [code, error_code] of [['STILL_CLOSING', 'closing'], ['HOBKINS_FULL', 'full'], ['SESSION_UNAVAILABLE', 'unavailable']]) {
    const refusing = agentClosing({ ...options, reopen: async () => { throw Object.assign(Error('No.'), { code }) } })
    assert.deepEqual(await refusing.reopen('over'), { status: 'error', error_code })
  }
  await assert.rejects(agentClosing({ ...options, reopen: async () => { throw Error('Broken.') } }).reopen('over'), /Broken/)

  // The tidying up after an end can fail, and it can have been closed on the Mac at the same moment.
  kept.idle = { state: 'waiting', run: null }
  const untidy = (state: string) => agentClosing({ ...options, end: async () => { kept.idle = { state, run: null }; throw Error('Not tidy.') } })
  assert.deepEqual(await untidy('ended').close('idle', { stop: false, signal }), { status: 'closed' })
  kept.idle = { state: 'waiting', run: null }
  await assert.rejects(untidy('waiting').close('idle', { stop: false, signal }), /Not tidy/)
})

const entry = (row: Partial<HistoryEntry>): HistoryEntry => ({ source: 'main', id: 'main.jsonl', title: 'Plan the trip', at: AT, messages: 2, current: false, cut: false, ...row })

/** The Mac's History as it stands in `mac`, and the phone's lists over it. */
function historyOf(mac: { conversations: HistoryEntry[]; titling?: number; agents?: Record<string, object>; messages?: HistoryConversation['messages']; earlier?: number }, snapshot: PhoneSnapshot = { hobkins: [] }) {
  const reads: string[] = [], timers: (() => void)[] = []
  let changes = 0
  const options: PhoneHistoryOptions = {
    list: async () => (reads.push('list'), { conversations: mac.conversations, titling: mac.titling }),
    open: async (file) => {
      reads.push(file)
      if (!mac.messages) throw Error('Not there')
      return { ...entry({ id: file }), messages: mac.messages, earlier: mac.earlier ?? 0 }
    },
    agents: async () => mac.agents ?? {},
    changed: () => void changes++,
    later: (_ms, run) => void timers.push(run),
  }
  const contents = new RemoteContents({
    snapshot: () => snapshot, mainThread: () => 'session-1', activity: () => [], changed: () => {},
    readHobkin: async () => assert.fail('No agent is read for this'), readLaunch: async () => assert.fail('Nor the launch choices'),
    history: new PhoneHistory(options),
  })
  /** What a list holds once it is read. */
  const read = async <Item = HistoryItem>(list: string) => {
    contents.read(list)
    await new Promise((resolve) => setTimeout(resolve, 2))
    const content = contents.read(list)
    return { ...content!, items: content!.items as unknown as Item[] }
  }
  return { contents, read, reads, timers, changes: () => changes }
}

test('History on the phone has every conversation the user may see, the newest last, without a file name', async () => {
  const mac = {
    conversations: [
      entry({ id: 'main-0b7e4f2a-3c5d-4e6f-8a9b-1c2d3e4f5a6b.jsonl', title: 'Now', at: AT + 3_000, messages: 14, current: true }),
      entry({ id: `hobkin:${AGENT}`, source: 'claude', title: `Fix the relay ${SECRET}`, at: AT + 2_000, messages: 5 }),
      entry({ id: 'hobkin:deadbeef', source: 'agent', title: 'Taxes', at: AT + 1_000 }),
      entry({ id: 'hobkin:00000001', source: 'agent', title: 'A dream', at: AT + 1_000 }),
      entry({ id: 'main.jsonl', title: 'The first one', at: AT, messages: 3 }),
    ],
    agents: { [AGENT]: { state: 'ended' }, deadbeef: { state: 'ended', private: true }, '00000001': { state: 'ended', origin: 'dream' } },
  }
  const { read } = historyOf(mac)
  const { items, start } = await read('history')
  assert.deepEqual(items.map(({ id, at, messages, source }) => [isPastId(id) ? 'past' : id, at, messages, source]), [['past', AT, 3, 'main'], [AGENT, AT + 2_000, 5, 'claude'], ['main', AT + 3_000, 14, 'main']])
  assert.equal(start, true)
  assert.ok(!/jsonl|sk-ant|Taxes|dream/.test(JSON.stringify(items)))
})

test('the list of conversations is read again when something in it changed, and for a title still being made', async () => {
  const mac: Parameters<typeof historyOf>[0] = { conversations: [entry({ current: true })], titling: 1 }
  const snapshot = { busy: false, hobkins: [] as object[] }
  const { read, reads, timers, contents, changes } = historyOf(mac, snapshot)
  assert.equal(contents.read('history'), undefined, 'it says nothing until it knows')
  await read('history')
  await read('history')
  assert.deepEqual([reads.length, changes()], [1, 1])

  Object.assign(mac, { conversations: [entry({ current: true, title: 'A trip to Quebec' })], titling: 0 })
  timers.shift()!()
  assert.equal((await read('history')).items[0]!.title, 'A trip to Quebec')
  assert.equal(timers.length, 0)

  mac.conversations.push(entry({ source: 'agent', id: `hobkin:${AGENT}`, title: 'Fix the relay', at: AT + 1_000 }))
  mac.agents = { [AGENT]: {} }
  assert.equal((await read('history')).items.length, 1)
  snapshot.hobkins = [{ id: AGENT, title: 'Fix the relay', state: 'waiting', turns: 1 }]
  assert.equal((await read('history')).items.length, 2)
  snapshot.busy = true
  await read('history')
  assert.equal(reads.length, 4)
})

test('an earlier conversation of Companion opens to read, and no other name does', async () => {
  const messages: HistoryConversation['messages'] = [
    { id: 'u1', role: 'user', text: `Read ${SECRET}`, at: AT, about: 'Two emails' },
    { id: 's1', role: 'bashExecution', text: 'ls /Users/someone', at: AT + 1 },
    { role: 'assistant', text: 'It is in /Users/someone/Private/taxes.pdf', at: AT + 2 },
  ]
  const { read, contents, reads } = historyOf({ conversations: [entry({ id: 'main.jsonl' })], messages, earlier: 7 })
  const [{ id }] = (await read('history')).items as [HistoryItem]
  const { items, start } = await read<ChatItem>(`chat/${id}`)
  assert.deepEqual(items.map((item) => [item.id, item.role, item.at, item.about]), [['u1', 'user', AT, 'Two emails'], ['m2', 'assistant', AT + 2, undefined]])
  assert.equal(start, false, 'there are older ones on the Mac')
  assert.ok(!/sk-ant|Users/.test(JSON.stringify(items)))
  assert.equal(contents.read(`chat/${id}`), contents.read(`chat/${id}`), 'the same content for as long as it is kept')
  assert.deepEqual(reads, ['list', 'main.jsonl'])

  for (const name of ['chat/past-0000000000000000', 'chat/main.jsonl', 'chat/past-../../config']) assert.equal((await read(name)).gone, true, name)
  assert.deepEqual(reads, ['list', 'main.jsonl'])

  // The phone asks for the conversation first when it still has the list from before.
  const later = historyOf({ conversations: [entry({ id: 'main.jsonl' })], messages })
  assert.equal(later.contents.read(`chat/${id}`), undefined)
  await eventually(() => later.contents.read(`chat/${id}`)?.items.length, 'the conversation')
  const gone = historyOf({ conversations: [entry({ id: 'main.jsonl' })] })
  await eventually(() => gone.contents.read(`chat/${id}`)?.gone, 'word that it cannot be read')
})

test('however many earlier conversations the phone opens, each is read once and the Mac follows only the last ones', async () => {
  const conversations = Array.from({ length: 6 }, (_, n) => entry({ id: `main-${n}.jsonl`, at: AT + n }))
  const { read, contents, reads } = historyOf({ conversations, messages: [{ id: 'u1', role: 'user', text: 'Hello', at: AT }] })
  const { items } = await read('history')
  const sent: string[] = []
  const lists = new RemoteLists({ lease: 'lease', signal: new AbortController().signal, send: ({ list }) => void sent.push(list), read: (list) => contents.read(list) })
  for (const [n, { id }] of items.entries()) lists.open({ list: `chat/${id}`, open: n + 1, have: '' })
  for (let round = 0; round < 5; round++) {
    await new Promise((resolve) => setTimeout(resolve, 2))
    lists.changed()
  }
  assert.equal(new Set(sent).size, 4)
  assert.deepEqual(reads.filter((file) => file !== 'list').length, new Set(reads.filter((file) => file !== 'list')).size, 'none is read twice')
})

test('on a whole Mac, the phone closes an agent, finds it in History and opens it again', async (t) => {
  const server = await FakeRelay.start(t)
  // The voice has somewhere to connect to that never answers.
  const silent = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  afterTest(t, () => { for (const socket of silent.clients) socket.terminate(); silent.close() })
  await once(silent, 'listening')
  const root = join(temporaryDirectory(t), 'home')
  mkdirSync(join(root, 'hobkins'), { recursive: true })
  writeFileSync(join(root, 'voice.json'), JSON.stringify({ enabled: true, proxy: { wsUrl: `ws://127.0.0.1:${(silent.address() as { port: number }).port}`, tokenCommand: ['echo', 'fixture'] } }))
  let vault = pairedVault(server.origin)
  const host = await hostFor(t, { root, dev: true, remoteProtectedStore: { read: async () => vault, write: async (_home, data) => void (vault = Buffer.from(data)) } })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  await client.run('conversation.send', { text: 'Plan the trip' })
  await client.until((view) => !view.snapshot.busy && view.messages.some(({ role }) => role === 'assistant'), "Companion's answer")
  const { id } = await client.run<{ id: string }>('hobkin.start', { cwd: host.root, engine: { kind: 'tier', tier: 'fast' }, text: 'Look at the relay', title: 'Fix the relay' })
  await client.until((view) => view.snapshot.hobkins?.some((agent) => agent.id === id && agent.state === 'waiting') === true, "the agent's answer")

  await server.connected()
  const session = await (await server.phone().call()).live()
  const agents = () => (session.controls.findLast(({ type }) => type === 'agents_snapshot')?.agents as RemoteAgentRow[] | undefined)?.map((row) => row.id)
  await session.until(() => agents()?.includes(id), 'the agents')
  const history = () => session.lists.shows<HistoryItem>('history').map(({ id: of, title, messages }) => [of, title, messages])
  await session.opened('history')
  assert.deepEqual(history(), [['main', 'Plan the trip', 2], [id, 'Fix the relay', 2]])

  const asks = async (type: 'agent_close' | 'agent_reopen') => {
    session.send({ type, request_id: REQUEST, agent_id: id })
    const { status, error_code } = await session.next(`${type}_result`)
    return [status, error_code, agents()]
  }
  assert.deepEqual(await asks('agent_close'), ['closed', undefined, ['main']], 'its list knows before the answer comes')
  assert.deepEqual(await asks('agent_close'), ['closed', undefined, ['main']])
  await session.beat()
  assert.deepEqual(history().map(([of]) => of), ['main', id])

  // The scripted agent answers without keeping a session, which is what it goes on from.
  assert.deepEqual(await asks('agent_reopen'), ['error', 'unavailable', ['main']])
  writeFileSync(join(root, 'hobkins', `${id}.jsonl`), '{"type":"session"}\n')
  assert.deepEqual(await asks('agent_reopen'), ['open', undefined, ['main', id]])
  await session.opened(`chat/${id}`)
  await session.until(() => session.lists.shows<ChatItem>(`chat/${id}`).length === 2, 'its conversation')
})
