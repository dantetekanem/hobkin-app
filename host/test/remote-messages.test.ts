import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ActivityEntry } from '#shared/protocol/activity.ts'
import type { HobkinTurn } from '#shared/protocol/hobkins.ts'
import type { ChatItem, LaunchItem, RemoteActionItem, RemoteActivityItem, RemoteRoutineItem, ReportHead, ReportItem, UsageItem } from '#shared/remote/messaging.ts'
import { isRemoteId } from '#shared/remote/messaging.ts'
import { fromHost } from '#shared/tiers/host-tiers.ts'
import { JobActivity } from 'hobkin/src/cli/job-activity.mjs'
import { phoneRows, RemoteContents, usageItemFromReading, type PhoneSnapshot } from '../src/remote/contents.ts'
import { launchItem, legacyStartFolder, startFor, type LaunchSources } from '../src/remote/launch.ts'
import { RemoteVoiceLeases } from '../src/remote/leases.ts'
import { Once } from '../src/remote/once.ts'
import type { RemoteAgentRow } from '../src/remote/principal.ts'
import { projectSnapshotAgents } from '../src/voice/bridge.ts'

const AT = '2026-12-24T12:00:00.000Z', MS = Date.parse(AT)
const SECRET = `sk-ant-api03-${'a1B2c3D4'.repeat(8)}`, PATH = '/Users/someone/Private/taxes.pdf'
const hobkin = (row: object) => ({ id: 'a1b2c3d4', title: 'Fix the relay', state: 'waiting', turns: 1, run: null, last: { status: 'completed', said: 'x', at: AT }, waiting: { since: AT, seen: false }, createdAt: AT, ...row })
const report = (row: object) => ({ id: 'r:1', title: 'Two emails', at: AT, body: '**Useful:** One is about a delivery.\n**Next:** Answer the carpenter.\n\n# Emails\n\nAnswer them.', outcome: 'completed', category: 'communication', ...row })
const turn = (row: Partial<HobkinTurn>): HobkinTurn => ({ n: 1, run: 'run-1', asked: 'Hello', askedAt: AT, status: 'completed', reply: 'Hi', error: null, endedAt: AT, ...row })

function contents(snapshot: PhoneSnapshot, { turns = [] as HobkinTurn[], activity = {} as Record<string, ActivityEntry[]>, launch = sources() } = {}) {
  const read: string[] = []
  let changes = 0
  const all = new RemoteContents({
    snapshot: () => snapshot,
    mainThread: () => 'session-1',
    activity: (run) => activity[run] ?? [],
    readHobkin: async (id) => (read.push(id), { hobkin: {} as never, turns }),
    readLaunch: async () => launchItem(launch),
    changed: () => void changes++,
  })
  const items = async <Item = ChatItem>(list: string): Promise<Item[]> => {
    if (!all.read(list)) await new Promise((resolve) => setTimeout(resolve, 5))
    return [...(all.read(list)?.items ?? [])] as unknown as Item[]
  }
  return { all, items, read, changes: () => changes }
}

const sources = (): LaunchSources => {
  const tier = { model: 'openai/gpt-6', effort: 'high', follows: null }
  const host = { lead: { model: 'openai/gpt-6', effort: 'high' }, tiers: { fast: tier, mid: tier, high: tier, max: tier }, review: {} } as never
  return {
    tiers: fromHost(host, { config: {} as never, checks: null }),
    models: [],
    claude: { isInstalled: true, settings: {} as never, tiers: {} },
    antigravity: { isInstalled: true, settings: {} as never, tiers: {}, models: [{ id: 'gemini-pro', name: 'Gemini Pro', efforts: ['low', 'high'] }] as never },
    projects: [{ slug: 'shop', name: 'Shop', path: '/Users/someone/Poetry/shop', state: 'chosen' }, { slug: 'old', name: 'Old', path: '/Users/someone/old', state: 'dropped' }],
  }
}

test('a conversation holds every turn in order, with who said it', async () => {
  const turns = [
    turn({ notes: [{ noteId: 'n1', text: 'And hurry', at: MS + 2_000, queue: 'steer' }], earlierReplies: [{ text: 'On it', at: MS + 1_000 }] }),
    turn({ n: 2, asked: 'The limit is 64.', from: { kind: 'hobkin', id: 'deadbeef', title: 'Read the server' }, reply: null, error: 'It ran out of quota' }),
    turn({ n: 3, asked: '<hobkin-schedule>\n{"schedules":[{"name":"Watch CI"}]}\n</hobkin-schedule>', reply: 'CI passed' }),
  ]
  const { all, items } = contents({ hobkins: [hobkin({ turns: 3 })] }, { turns })
  all.sent.sending('a1b2c3d4', '0F0E0D0C-0B0A-4908-8706-050403020100', ' Hello ', MS)
  const chat = await items('chat/a1b2c3d4')
  assert.deepEqual(chat.map(({ role, text }) => [role, text.split('\n')[0]!.slice(0, 40)]), [
    ['user', 'Hello'], ['assistant', 'On it'], ['user', 'And hurry'], ['assistant', 'Hi'],
    ['agent', 'The limit is 64.'], ['notice', 'It ran out of quota'], ['notice', chat[6]!.text], ['assistant', 'CI passed'],
  ])
  assert.match(chat[6]!.text, /^Woken by /)
  assert.equal(chat[0]!.sent, '0f0e0d0c-0b0a-4908-8706-050403020100', 'the phone knows its own message')
  assert.equal(chat[4]!.from, 'Read the server')
  assert.equal(chat[5]!.tone, 'error')
  assert.equal(new Set(chat.map(({ key }) => key)).size, 8)
})

test('what an agent says while it works shows by paragraph, and its answer takes the same place', async () => {
  const activity = { 'run-2': [{ id: 'message:1:0', kind: 'assistant' as const, state: 'running' as const, text: 'First part.\n\nSecond pa' }] }
  const { items } = contents({ hobkins: [hobkin({ state: 'working', turns: 2, run: 'run-2' })] }, { turns: [turn({}), turn({ n: 2, status: 'running', reply: null, endedAt: null })], activity })
  const last = (await items('chat/a1b2c3d4')).at(-1)!
  assert.deepEqual([last.id, last.text, last.live], ['t2:reply', 'First part.', true])
})

test("Companion's answer shows while it is written, each once, and never one from before", async () => {
  // The Mac's own feed of the main chat's steps, which goes on from turn to turn.
  let now = MS
  const feed = new JobActivity({ now: () => now })
  const messages: object[] = [], snapshot: { busy: boolean; messages: object[]; pulses?: PhoneSnapshot['pulses'] } = { busy: false, messages }
  const activity: Record<string, ActivityEntry[]> = {}
  const { items } = contents(snapshot, { activity })
  const chat = async () => {
    activity.main = feed.snapshot() as ActivityEntry[]
    return (await items('chat/main')).map(({ id, text, live }) => [text, live ? id : null] as const)
  }
  const says = (text: string) => { now += 100; feed.accept({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text } }) }
  let began = 0
  const begins = () => { now += 100; began = now; feed.accept({ type: 'message_start', message: { role: 'assistant' } }) }
  /** The feed has the end of a message at once, and the chat a moment later. */
  const ends = (...texts: string[]) => {
    now += 100
    feed.accept({ type: 'message_end', message: { role: 'assistant', content: texts.map((text) => ({ type: 'text', text })) } })
    const row = { id: `a${messages.length}`, role: 'assistant', content: texts.join('\n'), at: began }
    return () => void messages.push(row)
  }
  const asks = (text: string) => { now += 100; messages.push({ id: `u${messages.length}`, role: 'user', content: text, at: now }) }
  const starts = () => { now += 5_000; Object.assign(snapshot, { busy: true, pulses: { '#main': { startedAt: now } } }) }

  starts()
  asks('What is left?')
  begins()
  says('Two runs.')
  ends('Two runs.')()
  assert.deepEqual(await chat(), [['What is left?', null], ['Two runs.', null]], 'the chat has it already, though the turn is not over')
  snapshot.busy = false
  const before = [['What is left?', null], ['Two runs.', null]]
  assert.deepEqual(await chat(), before)

  // The next turn: first busy, then with its message, then with its first words.
  snapshot.busy = true
  assert.deepEqual(await chat(), before, 'the answer from before is not said again, also while the time is still that of its turn')
  snapshot.pulses = undefined
  assert.deepEqual(await chat(), before)
  starts()
  assert.deepEqual(await chat(), before)
  asks('Run them')
  const asked = [...before, ['Run them', null]]
  assert.deepEqual(await chat(), asked)
  begins()
  says('I look at')
  assert.deepEqual(await chat(), asked, 'a paragraph shows when it is finished')
  says(' both.\n\nThen I')
  const first = await chat()
  assert.deepEqual(first.map(([text]) => text), [...asked.map(([text]) => text), 'I look at both.'])
  const place = first.at(-1)![1]
  assert.ok(place, 'it is still being written')
  says(' run them.')
  const isInTheChat = ends('I look at both.\n\nThen I run them.')
  assert.deepEqual((await chat()).at(-1), ['I look at both.\n\nThen I run them.', place], 'it stays in its place until the chat has it')

  // A second message of the same turn begins before the chat has the first.
  begins()
  says('Done.\n\nAl')
  const both = await chat()
  assert.deepEqual(both.slice(asked.length).map(([text]) => text), ['I look at both.\n\nThen I run them.', 'Done.'])
  assert.equal(both.at(-2)![1], place)
  assert.ok(both.at(-1)![1] && both.at(-1)![1] !== place, 'each has a place of its own')
  isInTheChat()
  const last = both.at(-1)!
  assert.deepEqual(await chat(), [...asked, ['I look at both.\n\nThen I run them.', null], last])
  assert.equal((await items('chat/main')).at(-2)!.was, place, 'the phone leaves it where it was')

  // Words in two parts are one message, and a note that Hobkin shows is none. One about a report comes after what was begun before it.
  const isDone = ends('Done.\n\nAll went well.', 'See you.')
  now += 100
  feed.accept({ type: 'message_end', message: { role: 'custom', display: true, content: 'A note' } })
  messages.push({ id: 'n1', role: 'notice', content: 'A report is there', at: now })
  assert.deepEqual((await chat()).slice(-2), [['Done.\n\nAll went well.\nSee you.', last[1]], ['A report is there', null]])
  isDone()
  Object.assign(snapshot, { busy: false, pulses: undefined })
  assert.ok((await chat()).every(([, live]) => live === null))
  const done = (await items('chat/main')).at(-1)!
  assert.equal(done.was, last[1], 'also when the turn is over at once')

  // Where it was says nothing about what it holds, so the phone does not get it again when the feed has forgotten.
  activity.main = []
  const later = (await items('chat/main')).at(-1)!
  assert.deepEqual([later.key, later.was], [done.key, undefined])
  // Without the words of the last answer, those of the next turn are not taken for it.
  starts()
  begins()
  says('More.\n\n')
  activity.main = (feed.snapshot() as ActivityEntry[]).slice(-1)
  const [answer, line] = (await items('chat/main')).slice(-2)
  assert.deepEqual([answer!.was, line!.text, line!.live], [undefined, 'More.', true])
})

test('no secret and no local path crosses in any list', async () => {
  const words = `Key ${SECRET} in ${PATH}`
  const snapshot = {
    messages: [{ id: 'm1', role: 'user', content: words, at: AT, about: words }, { id: 'm2', role: 'assistant', content: words }],
    hobkins: [hobkin({ title: words })],
    reports: [report({ title: words, body: `**Critical:** ${words}\n**Next:** ${words}\n\n${words}`, short: words })],
  }
  const turns = [turn({ asked: words, reply: words, error: words, from: { kind: 'hobkin', id: 'deadbeef', title: words }, notes: [{ noteId: 'n', text: words, at: MS, queue: 'steer' }] })]
  const { all, items } = contents(snapshot, { turns })
  for (const list of ['chat/main', 'chat/a1b2c3d4', 'reports', 'report/r:1', 'launch']) {
    const held = await items(list)
    assert.ok(held.length, list)
    const crossed = JSON.stringify([held, all.read(list)!.meta])
    assert.ok(!crossed.includes(SECRET.slice(13, 60)), `${list} holds a secret`)
    assert.ok(!crossed.includes('/Users/'), `${list} holds a local path`)
  }
  const row: RemoteAgentRow = { id: 'a1b2c3d4', title: 'x', state: 'waiting', kind: 'hobkin' }
  const [shown] = phoneRows([row], snapshot, () => [])
  assert.ok(!shown!.title.includes(SECRET.slice(13, 40)) && !shown!.title.includes('/Users/'))
})

test('a secret at the very end of what is cut off does not come through in half', async () => {
  const { items } = contents({ messages: [{ id: 'm1', role: 'assistant', content: 'é'.repeat(262_142) + SECRET }] })
  const [message] = await items('chat/main')
  assert.ok(Buffer.byteLength(message!.text) <= 512 * 1024)
  assert.equal(message!.cut, true)
  assert.ok(!message!.text.includes('sk-ant'))
})

test('third-party replies never appear before their prompting message during streaming or history reload', async () => {
  // 1. Streaming race: turn 2 is marked working and already has activity, while readHobkin still only returns turn 1.
  let loadedTurns: HobkinTurn[] = [turn({ n: 1, asked: 'First question', reply: 'First answer' })]
  const activity: Record<string, ActivityEntry[]> = {
    'run-2': [{ id: 'message:1:0', kind: 'assistant', state: 'running', text: 'Second answer part.\n\nmore', at: MS + 5_000 }],
  }
  const all = new RemoteContents({
    snapshot: () => ({ hobkins: [hobkin({ state: 'working', turns: 2, run: 'run-2' })] }),
    mainThread: () => 'session-1',
    activity: (run) => activity[run] ?? [],
    readHobkin: async () => ({ hobkin: {} as never, turns: loadedTurns }),
    readLaunch: async () => launchItem(sources()),
    changed: () => {},
  })
  assert.equal(all.read('chat/a1b2c3d4'), undefined)
  await new Promise((r) => setTimeout(r, 10))
  const beforeTurn2 = all.read('chat/a1b2c3d4')!.items as readonly ChatItem[]
  assert.deepEqual(beforeTurn2.map((m) => m.id), ['t1:asked', 't1:reply'], 'live reply for turn 2 is held until t2:asked loads')

  // Wait for any in-flight retry to settle, then commit turn 2 to state.runs and verify it loads immediately.
  await new Promise((r) => setTimeout(r, 10))
  loadedTurns = [
    turn({ n: 1, asked: 'First question', reply: 'First answer' }),
    turn({ n: 2, run: 'run-2', asked: 'Second question', status: 'running', reply: null, endedAt: null }),
  ]
  all.read('chat/a1b2c3d4')
  await new Promise((r) => setTimeout(r, 10))
  const withTurn2 = all.read('chat/a1b2c3d4')!.items as readonly ChatItem[]
  assert.deepEqual(withTurn2.map((m) => [m.id, m.role, m.text]), [
    ['t1:asked', 'user', 'First question'],
    ['t1:reply', 'assistant', 'First answer'],
    ['t2:asked', 'user', 'Second question'],
    ['t2:reply', 'assistant', 'Second answer part.'],
  ])

  // 2. Claude Code / Antigravity queued mid-turn note: typed while tools ran (at < reply1.at), admitted after reply1 (receivedAt > reply1.at).
  const noteId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const queuedTurns = [
    turn({
      n: 1,
      asked: 'Start audit',
      notes: [{ noteId, text: 'Also check PDF export', at: MS + 500, receivedAt: MS + 2_000, queue: 'steer' }],
      earlierReplies: [{ text: 'Initial audit complete.', at: MS + 1_000 }],
      reply: 'PDF export checked too.',
      endedAt: new Date(MS + 3_000).toISOString(),
    }),
  ]
  const { all: queuedAll, items: queuedItems } = contents({ hobkins: [hobkin({ turns: 1 })] }, { turns: queuedTurns })
  queuedAll.sent.sending('a1b2c3d4', noteId, 'Also check PDF export', MS + 500)
  const history = await queuedItems('chat/a1b2c3d4')
  assert.deepEqual(history.map((m) => [m.role, m.text]), [
    ['user', 'Start audit'],
    ['assistant', 'Initial audit complete.'],
    ['user', 'Also check PDF export'],
    ['assistant', 'PDF export checked too.'],
  ])
  assert.equal(history[2]!.sent, noteId, 'phone-sent mid-turn note matches its exact noteId')
})

test('what the Mac keeps private, does not have, or is no list at all is not there for the phone', async () => {
  const { all, read } = contents({
    hobkins: [hobkin({ private: true }), hobkin({ id: 'deadbeef', origin: 'dream' })],
    reports: [report({ private: true }), report({ id: 'r:2', visibility: 'local' })],
    runs: [{ id: 'run-9', title: 'Taxes', state: 'running', sensitive: true }],
  })
  for (const list of ['chat/a1b2c3d4', 'chat/deadbeef', 'chat/run-9', 'chat/00000000', 'chat/../../etc/passwd', 'report/r:1', 'report/r:2', 'report/../.hobkin/config.json', '/etc/passwd', '']) {
    assert.deepEqual(all.read(list), { items: [], start: true, gone: true }, list)
  }
  assert.deepEqual(all.read('reports')!.items, [])
  assert.deepEqual(all.listed('all'), [])
  assert.deepEqual(all.listed(['r:1', 'r:2', '../x']), [])
  assert.deepEqual(read, [], 'nothing was opened for them')
})

test('reports reach the phone as the Mac lists them, oldest first, and open whole', async () => {
  const { all, items } = contents({ reports: [report({}), report({ id: 'r:0', at: undefined, readState: 'read', outcome: 'failed', body: 'It broke.', category: 'code' })] })
  const heads = await items<ReportHead>('reports')
  assert.deepEqual(heads.map(({ id, at, read, tone, category }) => [id, at, read, tone, category]), [['r:0', 0, true, 'critical', 'code'], ['r:1', MS, false, 'useful', 'communication']])
  assert.equal(all.read('reports')!.meta!.unread, 1)
  const [whole] = await items<ReportItem>('report/r:1')
  assert.match(whole!.body, /Answer them\./)
  assert.equal(whole!.next, 'Answer the carpenter.')
})

test('an agent starts only on what this Mac offers, in a folder it knows', async () => {
  const item = launchItem(sources()) as LaunchItem
  assert.deepEqual(item.tiers.map(({ id }) => id), ['fast', 'mid', 'high', 'max'])
  assert.deepEqual(item.folders, [{ id: '~', label: 'Home' }, { id: 'shop', label: 'Shop' }])
  assert.deepEqual(startFor({ kind: 'tier', tier: 'fast' }, 'shop', '', sources()), { cwd: '/Users/someone/Poetry/shop', engine: { kind: 'tier', tier: 'fast' } })
  assert.deepEqual(startFor({ kind: 'claude', model: 'opus', effort: 'high' }, undefined, 'Go', sources()), { cwd: '~', engine: { kind: 'claude', model: 'opus', effort: 'high' }, text: 'Go' })
  for (const [engine, folder] of [
    [{ kind: 'tier', tier: 'root' }, '~'],
    [{ kind: 'claude', model: 'opus --dangerously-skip-permissions', effort: 'high' }, '~'],
    [{ kind: 'claude', model: 'opus', effort: '; rm -rf ~' }, '~'],
    [{ kind: 'antigravity', model: '$(id)', effort: 'high' }, '~'],
    [{ kind: 'antigravity', model: 'gemini-pro', effort: 'max' }, '~'],
    [{ kind: 'tier', tier: 'high' }, '/etc'],
    [{ kind: 'tier', tier: 'high' }, '../../etc'],
    [{ kind: 'tier', tier: 'high' }, '~/.ssh'],
    [{ kind: 'tier', tier: 'high' }, 'old'],
  ] as const) assert.throws(() => startFor(engine, folder, 'Go', sources()), /Unknown/, JSON.stringify([engine, folder]))
  assert.throws(() => startFor({ kind: 'claude', model: 'opus', effort: 'high' }, '~', '', { ...sources(), claude: { ...sources().claude, isInstalled: false } }), /Unknown/)
  assert.equal(legacyStartFolder(undefined, sources().projects), '~')
  assert.equal(legacyStartFolder('~', sources().projects), '~')
  assert.equal(legacyStartFolder('shop', sources().projects), '/Users/someone/Poetry/shop')
  assert.equal(legacyStartFolder('SHOP', sources().projects), '/Users/someone/Poetry/shop')
  for (const bad of ['~/.ssh', '/Users/someone/.ssh', '~/Poetry/shop', '/etc', '../../etc', 'old']) {
    assert.throws(() => legacyStartFolder(bad, sources().projects), /Unknown folder/, bad)
  }
})

test('a request of the phone has its effect once for each device and id', async () => {
  const once = new Once()
  let effects = 0
  const act = async () => ++effects
  const [first, again] = await Promise.all([once.run('phone', 'AB', act), once.run('phone', 'ab', act)])
  assert.deepEqual([first, again, effects], [1, 1, 1])
  assert.equal(await once.run('other phone', 'ab', act), 2)
  await assert.rejects(once.run('phone', 'cd', async () => { effects++; throw Error('no') }))
  await assert.rejects(once.run('phone', 'cd', act), /no/)
  assert.equal(effects, 3)
})

test('the list says who works, on what and for whom, and what is unread', () => {
  const row = (id: string, state: RemoteAgentRow['state'], more: Partial<RemoteAgentRow> = {}): RemoteAgentRow => ({ id, title: 'Short', state, kind: 'hobkin', ...more })
  const long = 'A title that is longer than what one row of the list on the phone takes, so it ends early'
  const rows = phoneRows(
    [row('00000001', 'waiting'), row('00000002', 'waiting'), row('main', 'waiting'), row('00000003', 'working'), row('00000003:x', 'running', { kind: 'subagent', parent_id: '00000003' })],
    {
      hobkins: [hobkin({ id: '00000001', waiting: { since: AT, seen: true } }), hobkin({ id: '00000002', title: long }), hobkin({ id: '00000003', state: 'working', run: 'run-3', waiting: null })],
      runs: [{ id: 'run-3', state: 'running', startedAt: AT }],
      teamsAgents: { 'run-3': [{ state: 'running' }, { state: 'done' }] },
    },
    (run) => (run === 'run-3' ? [{ id: 'tool:1', kind: 'tool', name: 'bash', state: 'running' }] : []),
  )
  assert.deepEqual(rows.map(({ id }) => id), ['main', '00000003', '00000002', '00000001', '00000003:x'])
  assert.deepEqual([rows[1]!.doing, rows[1]!.since, rows[1]!.helpers, rows[1]!.unread], ['Running a command', MS, 1, false])
  assert.equal(rows[2]!.unread, true)
  assert.ok(rows[2]!.title.startsWith('A title that is longer') && rows[2]!.title.endsWith('…'))
  assert.equal('unread' in rows[0]!, false)
})

test('an agent that works or has something unread always gets a row, however many others there are', () => {
  const { principal } = new RemoteVoiceLeases().acquireRemote(
    { deviceId: '2c5ea4c0-4067-41e8-8b3f-0d2a6c1f7e11', sessionId: '6f9619ff-8b86-4011-b42d-00cf4fc964ff', epoch: 1, grants: ['voice', 'agents_read'] },
    'gemini_ephemeral',
  )
  const agent = (n: number, more = {}) => ({
    id: n.toString(16).padStart(8, '0'), title: `Agent ${n}`, state: 'waiting',
    last: { status: 'done', said: 'Done', at: new Date(1_790_000_000_000 + n * 1_000).toISOString() }, waiting: { seen: true }, ...more,
  })
  const working = agent(50, { state: 'working', run: 'run-50' }), unread = agent(51, { waiting: { seen: false } })
  const teamsAgents = { 'run-50': Array.from({ length: 40 }, (_, n) => ({ key: `s${n}`, name: `Helper ${n}`, state: 'running' })) }
  const idsOf = (hobkins: unknown[], runs: unknown[] = []) => projectSnapshotAgents(principal, { hobkins, runs, teamsAgents } as never).map(({ id }) => id)

  const many = idsOf([...Array.from({ length: 40 }, (_, n) => agent(n + 1)), unread, working], [{ id: 'job-1', title: 'A check', state: 'running' }])
  assert.equal(many.length, 32)
  assert.deepEqual(many.slice(0, 3), ['main', working.id, unread.id])
  assert.ok(many.includes('job-1'))
  // The newest of those that are done get what is left.
  assert.ok(many.includes(agent(40).id) && !many.includes(agent(1).id))

  const few = idsOf([working, unread])
  assert.equal(few.length, 32)
  assert.ok(few.includes(unread.id))
})

test('an agent on Claude Code or Antigravity says so in its row, as the Mac shows it', () => {
  const { principal } = new RemoteVoiceLeases().acquireRemote(
    { deviceId: '2c5ea4c0-4067-41e8-8b3f-0d2a6c1f7e11', sessionId: '6f9619ff-8b86-4011-b42d-00cf4fc964ff', epoch: 1, grants: ['voice', 'agents_read'] },
    'gemini_ephemeral',
  )
  const snapshot = {
    hobkins: [
      hobkin({ id: 'a0000001', state: 'working', run: 'run-1', engine: { kind: 'claude', model: 'opus' } }),
      hobkin({ id: 'a0000002', engine: { kind: 'antigravity' } }),
      hobkin({ id: 'a0000003', engine: { kind: 'tier', tier: 'high' } }),
    ],
    runs: [
      { id: 'job-1', title: 'A check', state: 'running', onClaudeCode: true },
      { id: 'job-2', title: 'A check', state: 'running', onAntigravity: true },
      { id: 'job-3', title: 'A check', state: 'running' },
    ],
  } as never
  const rows = phoneRows(projectSnapshotAgents(principal, snapshot), snapshot, () => [])
  assert.deepEqual(Object.fromEntries(rows.map(({ id, source }) => [id, source])), {
    main: undefined, a0000001: 'claude', a0000002: 'antigravity', a0000003: undefined, 'job-1': 'claude', 'job-2': 'antigravity', 'job-3': 'run',
  })
})

test('the helpers of a private agent or job stay off the phone, like the agent itself', () => {
  const { principal } = new RemoteVoiceLeases().acquireRemote(
    { deviceId: '2c5ea4c0-4067-41e8-8b3f-0d2a6c1f7e11', sessionId: '6f9619ff-8b86-4011-b42d-00cf4fc964ff', epoch: 1, grants: ['voice', 'agents_read'] },
    'gemini_ephemeral',
  )
  const helper = [{ key: 's1', name: 'A helper', state: 'running', task: 'Read the letter' }]
  const rows = projectSnapshotAgents(principal, {
    hobkins: [{ id: 'a1b2c3d4', title: 'Taxes', state: 'working', run: 'run-1', private: true }],
    runs: [{ id: 'job-1', title: 'A private job', state: 'running', private: true }],
    teamsAgents: { 'run-1': helper, 'job-1': helper },
  } as never)
  assert.deepEqual(rows.map(({ id }) => id), ['main'])
})

/** The phone may read, with the agents grant. */
const reader = () =>
  new RemoteVoiceLeases().acquireRemote(
    { deviceId: '2c5ea4c0-4067-41e8-8b3f-0d2a6c1f7e11', sessionId: '6f9619ff-8b86-4011-b42d-00cf4fc964ff', epoch: 1, grants: ['voice', 'agents_read'] },
    'gemini_ephemeral',
  ).principal

test('every sub-agent at work reaches the phone under its agent, whatever its spawn call was named', () => {
  const call = 'call_Zk3p9QwErTyUiOpAsDfGhJkL|fc_0a1b2c3d4e5f60718293a4b5c6d7e8f9a0b1c2d3', out = { state: 'running', from: 'teams', task: 'Look' }
  const snapshot = {
    hobkins: [hobkin({ id: 'a0000001', state: 'working', run: 'hobkin:a0000001:3' }), hobkin({ id: 'a0000002' })],
    runs: [{ id: 'job-1', title: 'A check', state: 'running' }],
    teamsAgents: {
      'hobkin:a0000001:3': [{ ...out, key: `${call}:done`, name: 'done', state: 'done' }, { ...out, key: `${call}:one`, name: 'one', lifecycle: 'L1' }, { ...out, key: `${call}:two`, name: 'two', startedAt: MS, phase: 'bash' }],
      // An earlier turn's: the same dispatch named again, one that ended, and one that is still out.
      'hobkin:a0000001:2': [{ ...out, key: `${call}:again`, name: 'one', lifecycle: 'L1' }, { ...out, key: 'x', name: 'old', state: 'done' }, { ...out, key: 'y', name: 'three', state: 'queued' }],
      // Its agent's turn is over, and it works on.
      'hobkin:a0000002:1': [{ ...out, key: `${call}:four`, name: 'four', progress: 'Reading the relay' }],
      '#main': [{ ...out, key: `${call}:five`, name: 'five' }],
      'job-1': [{ ...out, key: `${call}:six`, name: 'six' }],
    },
    mainChildren: [{ id: 'child-1', name: 'seven', state: 'running', activeTool: 'read' }, { id: 'child-2', name: 'over', state: 'reported' }],
    jobChildren: { 'job-1': [{ name: 'eight', state: 'cancelling' }] },
  }
  const rows = phoneRows(projectSnapshotAgents(reader(), snapshot as never), snapshot as never, () => [])
  const at = (parent: string) => rows.filter((row) => row.parent_id === parent && (row.state === 'running' || row.state === 'queued')).map(({ title }) => title)
  assert.deepEqual([at('a0000001'), at('a0000002'), at('main'), at('job-1')], [['one', 'two', 'three'], ['four'], ['five', 'seven'], ['six', 'eight']])
  assert.deepEqual(rows.filter(({ parent_id }) => !parent_id).map(({ id, helpers }) => [id, helpers]), [['main', 2], ['a0000001', 3], ['job-1', 2], ['a0000002', 1]])
  assert.equal(new Set(rows.map(({ id }) => id)).size, rows.length)
  assert.ok(rows.every(({ id }) => isRemoteId(id)))
  const two = rows.find(({ title }) => title === 'two')!, four = rows.find(({ title }) => title === 'four')!
  assert.deepEqual([two.since, two.doing, four.doing, four.activity], [MS, 'Running a command', undefined, 'Reading the relay'])
})

test('the phone lists agents and who works for them: no job, and Companion once, also while it answers', () => {
  const helpers = (name: string) => [{ key: name, name, state: 'running', from: 'teams' }]
  const snapshot = {
    busy: true,
    hobkins: [hobkin({ id: 'a0000001', state: 'working', run: 'hobkin:a0000001:3' })],
    runs: [{ id: 'main:7', kind: 'main', title: 'Conversation', state: 'running' }, { id: 'job-1', kind: 'scheduled', title: 'Email follow-ups', state: 'running' }],
    teamsAgents: { 'hobkin:a0000001:3': helpers('one'), '#main': helpers('two'), 'job-1': helpers('three'), 'job-2': helpers('four') },
  } as never
  const titles = (options?: { withJobs: boolean }) => projectSnapshotAgents(reader(), snapshot, options).map(({ title }) => title)
  assert.deepEqual(titles({ withJobs: false }), ['Main Hobkin', 'Fix the relay', 'two', 'one'])
  assert.deepEqual(titles(), ['Main Hobkin', 'Fix the relay', 'Email follow-ups', 'two', 'one', 'three', 'four'], 'the voice still knows what runs')
})

test('sub-agents come after every agent, those at work first, so no agent is lost when an update is full', () => {
  const agents = Array.from({ length: 6 }, (_, n) => hobkin({ id: `a000000${n}`, state: 'working', run: `run-${n}` }))
  const teamsAgents = Object.fromEntries(agents.map((_, n) => [`run-${n}`, Array.from({ length: 10 }, (_, k) => ({ key: `k${k}`, name: `h${k}`, state: k < 5 ? 'done' : 'running', from: 'teams', task: 'word '.repeat(200) }))]))
  const snapshot = { hobkins: agents, runs: [], teamsAgents } as never
  const rows = phoneRows(projectSnapshotAgents(reader(), snapshot), snapshot, () => [])
  assert.deepEqual([rows.length, rows.slice(0, 7).every(({ kind }) => kind === 'hobkin'), rows.slice(7).every(({ kind, state }) => kind === 'subagent' && state === 'running')], [32, true, true])
  assert.ok(Buffer.byteLength(JSON.stringify(rows)) < 12_000)
})

test('the phone reads what a sub-agent was asked, its steps and what it reported, and nothing of a private agent’s', async () => {
  const steps = [{ id: 'm1', kind: 'assistant', state: 'completed', text: `Looking in ${PATH}`, at: MS }, { id: 't1', kind: 'tool', state: 'running', name: 'bash', input: '{"command":"swift test"}', at: MS + 1 }]
  const helper = { key: 'call_1|fc_1:reader', name: 'reader', state: 'running', from: 'teams', task: `Read it with ${SECRET}`, startedAt: MS, steps }
  const row = hobkin({ id: 'a0000001', state: 'working', run: 'run-1' })
  const snapshot = { hobkins: [row], teamsAgents: { 'run-1': [helper] } }
  const { items, all } = contents(snapshot as never)
  const id = projectSnapshotAgents(reader(), snapshot as never).find(({ kind }) => kind === 'subagent')!.id
  const shown = await items<RemoteActivityItem>(`activity/${id}`)
  assert.deepEqual(shown.map(({ id, kind }) => [id, kind]), [['asked', 'notice'], ['m1', 'assistant'], ['t1', 'tool']])
  assert.ok(shown[0]!.text!.startsWith('Read it with') && !JSON.stringify(shown).includes(SECRET) && !JSON.stringify(shown).includes(PATH))

  const over = contents({ hobkins: [row], teamsAgents: { 'run-1': [{ ...helper, state: 'done', summary: 'It holds 64.' }] } } as never)
  assert.deepEqual((await over.items<RemoteActivityItem>(`activity/${id}`)).at(-1)!.text, 'It holds 64.')
  assert.equal(all.read(`activity/${id}0`)?.gone, true)
  const hidden = contents({ hobkins: [{ ...row, private: true }], teamsAgents: { 'run-1': [helper], 'hobkin:a0000001:1': [helper] } } as never)
  assert.equal(hidden.all.read(`activity/${id}`)?.gone, true)
  assert.deepEqual(projectSnapshotAgents(reader(), { hobkins: [{ ...row, private: true }], teamsAgents: { 'hobkin:a0000001:1': [helper] } } as never).map(({ id }) => id), ['main'])
})

test('an open report leads the way the Mac’s reader does: with what it found, and with the short version only when it is long', async () => {
  const short = 'Two need an answer.', long = 'word '.repeat(800)
  const { items } = contents({
    reports: [
      report({ id: 'r:1', short }),
      report({ id: 'r:2', short, body: `**Useful:** One is about a delivery.\n\n${long}` }),
      report({ id: 'r:3', short: undefined, outcome: 'failed', body: 'It stopped.' }),
    ],
  } as never)
  const [brief] = await items<ReportItem>('report/r:1'), [whole] = await items<ReportItem>('report/r:2'), [failed] = await items<ReportItem>('report/r:3')
  assert.deepEqual([brief!.headline, brief!.short, brief!.next], ['One is about a delivery.', undefined, 'Answer the carpenter.'])
  assert.equal(whole!.short, short)
  assert.deepEqual([failed!.headline, failed!.note], ['Two emails', 'The run failed. What it wrote before it stopped is below.'])
})

test('usage list mirrors logged subscription usage immediately from cache and refreshes in the background', async () => {
  let changes = 0
  const cachedReading = usageItemFromReading({
    at: AT,
    plans: [
      { id: 'claude', name: 'Claude', at: AT, windows: [{ id: '5h', leftPercent: 82, resetAt: MS + 3_600_000 }, { id: '7d', leftPercent: 64, resetAt: MS + 86_400_000 }], problem: null },
      { id: 'gemini', name: 'Gemini', at: AT, windows: [{ id: '5h', leftPercent: 100, resetAt: MS + 3_600_000 }], problem: null },
    ],
    unmetered: [{ id: 'google-ai-ultra', name: 'Gemini in Pi', state: 'ok', resetAt: null, at: AT }],
  })
  const freshReading = usageItemFromReading({
    at: '2026-12-24T12:05:00.000Z',
    plans: [
      { id: 'claude', name: 'Claude', at: '2026-12-24T12:05:00.000Z', windows: [{ id: '5h', leftPercent: 79, resetAt: MS + 3_600_000 }, { id: '7d', leftPercent: 64, resetAt: MS + 86_400_000 }, { id: '7d:Sonnet', leftPercent: 40, resetAt: MS + 86_400_000, model: 'Sonnet' }, { id: '7d:Opus', leftPercent: 80, resetAt: MS + 86_400_000, model: 'Opus' }], problem: null },
      { id: 'gemini', name: 'Gemini', at: '2026-12-24T12:05:00.000Z', windows: [{ id: '5h', leftPercent: 95, resetAt: MS + 3_600_000 }], problem: null },
    ],
    unmetered: [{ id: 'google-ai-ultra', name: 'Gemini in Pi', state: 'limited', resetAt: MS + 86_400_000, at: '2026-12-24T12:05:00.000Z' }],
  })
  const all = new RemoteContents({
    snapshot: () => ({}),
    mainThread: () => 'session-1',
    activity: () => [],
    readHobkin: async () => ({ hobkin: {} as never, turns: [] }),
    readLaunch: async () => launchItem(sources()),
    lastUsage: () => cachedReading,
    readUsage: async () => freshReading,
    changed: () => void changes++,
    now: () => MS + 5 * 60_000,
  })
  const initial = all.read('usage')
  assert.ok(initial)
  const initialUsage = initial.items[0] as UsageItem
  assert.equal(initialUsage.plans[0]!.windows[0]!.leftPercent, 82)
  assert.equal(initialUsage.plans[1]!.name, 'Antigravity Gemini')
  await new Promise((resolve) => setTimeout(resolve, 0))
  const updated = all.read('usage')
  assert.ok(updated)
  assert.ok(changes >= 1)
  const freshUsage = updated.items[0] as UsageItem
  assert.equal(freshUsage.plans[0]!.windows.map((w) => w.id).join(','), '5h,7d,7d:Sonnet')
  assert.equal(freshUsage.unmetered?.[0]?.state, 'limited')

  const staleRemote = usageItemFromReading({
    at: '2026-12-24T12:05:00.000Z',
    plans: [
      { id: 'openai', name: 'OpenAI', at: AT, windows: [{ id: '7d', leftPercent: 10, resetAt: MS + 86_400_000 }], problem: 'OpenAI did not say what is left.' },
    ],
  })
  assert.equal(staleRemote.plans[0]!.problem, 'OpenAI did not say what is left.', 'stale cached fallback keeps its refresh problem on iOS too')
})

test('actions and routines lists project non-private items cleanly and hide private ones', async () => {
  const { all, items } = contents({
    reports: [report({ id: 'r:1', scheduleId: 'morning-brief' })],
    decisions: [
      {
        id: 'dec-1',
        question: 'Ship the mobile update?',
        tldr: 'All simulator tests passed.',
        from: 'hobkin-ios',
        at: AT,
        recommended: 'yes',
        choices: [{ value: 'yes', label: 'Ship it' }, { value: 'no', label: 'Wait' }],
        links: [{ label: 'PR', url: 'https://example.com/pr/1' }, { label: 'Bad', url: 'file:///etc/passwd' }],
      },
      { id: 'dec-priv', question: 'Private tax note', from: 'finances', at: AT, private: true, choices: [] },
      { id: 'dec-done', question: 'Already answered', from: 'hobkin-ios', at: AT, answer: 'yes', answeredAt: AT, choices: [{ value: 'yes', label: 'Yes' }] },
    ],
    waiting: {
      reports: [{ id: 'r:1', title: 'Unread report should not inflate Action Items' }],
      branches: [{ slug: 'shop', item: '1', title: 'Work branch stays in Work' }],
      yours: [{ id: 'y1', title: 'Non-decision waiting item' }],
      proposals: [
        { id: 'a1b2c3', title: 'Refactor parser?', from: 'shop', at: AT },
        { id: 'b2c3d4', title: 'Private learning proposal', from: 'finances', at: AT, private: true },
      ],
      asks: [
        { kind: 'proposal', slug: 'private-proj', from: 'Private', offeredAt: AT, private: true },
      ],
    },
    schedules: [
      { id: 'morning-brief', title: 'Morning brief', enabled: true, cadence: 'daily', at: '08:00', category: 'communication', nextRun: { state: 'scheduled', at: AT } },
      { id: 'private-fin', title: 'Finances', enabled: true, cadence: 'daily', at: '07:00', private: true },
      { id: 'wf-1', title: 'Workflow', enabled: true, kind: 'workflow', cadence: 'daily', at: '09:00' },
    ],
  } as never)

  const actions = await items<RemoteActionItem>('actions')
  assert.equal(actions.length, 2)
  assert.deepEqual(actions.map((a) => a.id).sort(), ['dec-1', 'waiting:proposals:a1b2c3'])
  assert.equal(actions.find((a) => a.id === 'dec-1')!.links?.length, 1)
  assert.deepEqual(all.actionTarget('dec-1'), { by: 'decision', answerId: 'dec-1' })
  assert.equal(all.actionTarget('dec-priv'), null)
  assert.equal(all.actionTarget('dec-done'), null)

  const routines = await items<RemoteRoutineItem>('routines')
  assert.equal(routines.length, 1)
  assert.equal(routines[0]!.id, 'morning-brief')
  assert.equal(routines[0]!.schedule, 'Daily · 08:00')
  assert.equal(routines[0]!.latestReportId, 'r:1')
  assert.equal(all.hasRoutine('morning-brief'), true)
  assert.equal(all.hasRoutine('private-fin'), false)
})

test('activity list streams redacted thinking and command steps for visible working agents only', async () => {
  const { items } = contents(
    {
      hobkins: [
        hobkin({ id: 'a1b2c3d4', state: 'working', run: 'run-1' }),
        hobkin({ id: 'deadbeef', state: 'working', run: 'run-priv', private: true }),
      ],
    } as never,
    {
      activity: {
        'run-1': [
          { id: 'm1', kind: 'assistant', state: 'completed', text: 'Checking test suite before deploying.', at: MS },
          { id: 't1', kind: 'tool', state: 'running', name: 'bash', input: JSON.stringify({ command: `swift test && echo ${SECRET}` }), output: 'Running 77 tests...', at: MS + 1000 },
        ],
        'run-priv': [{ id: 'p1', kind: 'assistant', text: 'Secret', at: MS }],
      },
    },
  )
  const visible = await items<RemoteActivityItem>('activity/a1b2c3d4')
  assert.equal(visible.length, 2)
  assert.equal(visible[0]!.kind, 'assistant')
  assert.equal(visible[1]!.name, 'bash')
  assert.ok(visible[1]!.input?.includes('swift test'))
  assert.ok(!visible[1]!.input?.includes(SECRET))
  assert.equal((await items<RemoteActivityItem>('activity/deadbeef')).length, 0)
})
