import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChatItem } from '#shared/remote/messaging.ts'
import { keyed, type ListContent } from '../src/remote/lists.ts'
import { phoneSession, type PhoneSeat } from '../src/remote/phone.ts'
import type { RemoteLease } from '../src/remote/leases.ts'
import type { VoiceHostSeat } from '../src/voice/tools.ts'
import { eventually, fixtureMac } from './remote-relay.ts'

const MESSAGE = '11111111-1111-4111-8111-111111111111'

/** A Mac with one conversation, which notes everything the phone gets done. */
function seat() {
  const done: unknown[] = []
  const chat = [keyed({ id: 'm1', role: 'assistant', text: 'Hello', at: 1 })]
  const phone: PhoneSeat = {
    read: (list): ListContent => (done.push(['read', list]), list === 'chat/main' ? { items: [...chat], start: true } : { items: [], start: true, gone: true }),
    rows: (rows) => [...rows],
    markRead: async (ids) => void done.push(['markRead', ids]),
    seen: async (agent) => void done.push(['seen', agent]),
  }
  const all: Partial<VoiceHostSeat> = {
    phone,
    sendRemoteAgentMessage: async (agent, text, _principal, _images, more) => {
      done.push(['send', agent, text, more])
      chat.push(keyed({ id: 'm2', role: 'user', text, at: 2, sent: more!.messageId! }))
      return { status: 'sent' }
    },
    startRemoteAgent: async (args) => (done.push(['start', args]), { agent_id: 'a1b2c3d4', title: 'New agent' }),
  }
  return { all, done, did: (what: string) => done.filter((row) => (row as unknown[])[0] === what) }
}

test('the phone reads, writes and marks over its session, and the answer to a message comes before the message itself', async (t) => {
  const mac = seat()
  const { phone, bridge } = await fixtureMac(t, { seat: mac.all })
  const session = await (await phone().call()).live()
  const grant = session.controls.find(({ type }) => type === 'voice_grant')!
  assert.deepEqual(grant.features, ['messaging-1', 'files-1'])
  assert.match(String(grant.host_boot), /^[0-9a-f]{16}$/)

  await session.opened('chat/main')
  assert.deepEqual(session.lists.shows<ChatItem>('chat/main').map(({ text }) => text), ['Hello'])

  session.send({ type: 'agent_send', agent_id: 'main', message_id: MESSAGE, text: 'What now?', report: 'email-follow-ups:2026-12-24T07:00:00Z' })
  bridge.phoneListsChanged()
  await session.next('agent_send_result', ({ message_id, status }) => message_id === MESSAGE && status === 'sent')
  bridge.phoneListsChanged()
  await session.until(() => session.lists.shows<ChatItem>('chat/main').some(({ sent }) => sent === MESSAGE), 'the message in the conversation')
  assert.deepEqual(mac.did('send'), [['send', 'main', 'What now?', { messageId: MESSAGE, report: 'email-follow-ups:2026-12-24T07:00:00Z' }]])
  const kinds = session.controls.map((control) => (control.type === 'list_data' && String(control.data).includes(MESSAGE) ? 'shown' : control.type))
  assert.ok(kinds.indexOf('agent_send_result') < kinds.indexOf('shown'))

  session.send({ type: 'agent_start', request_id: MESSAGE, text: '', engine: { kind: 'claude', model: 'opus', effort: 'high' }, cwd: '~' })
  await session.next('agent_start_result', ({ status }) => status === 'started')
  assert.deepEqual(mac.did('start'), [['start', { text: '', requestId: MESSAGE, engine: { kind: 'claude', model: 'opus', effort: 'high' }, cwd: '~' }]])

  session.send({ type: 'report_read', ids: ['r:1'] })
  session.send({ type: 'report_read', all: true })
  session.send({ type: 'chat_seen', agent_id: 'a1b2c3d4' })
  await eventually(() => mac.did('seen').length, 'the marks')
  assert.deepEqual([...mac.did('markRead'), ...mac.did('seen')], [['markRead', ['r:1']], ['markRead', 'all'], ['seen', 'a1b2c3d4']])
})

test('a paired phone follows conferences over its encrypted session only while the integration is on', async (t) => {
  const mac = seat()
  let running = true
  const room = `conference/${MESSAGE}`
  const head = keyed({ id: MESSAGE, title: 'Plan', goal: 'Choose', status: 'live', createdAt: 10, revision: 2 })
  const words = [keyed({ id: 'one', by: 'Ada', text: 'Hello', kind: 'say', at: 20 })]
  mac.all.phone = {
    ...mac.all.phone!,
    get conferences() { return running ? (id?: string) => ({ items: id ? [...words] : [head], start: true }) : undefined },
  }
  const { phone, bridge } = await fixtureMac(t, { seat: mac.all })
  const session = await (await phone().call()).live()
  assert.deepEqual((await session.next('voice_grant')).features, ['messaging-1', 'files-1', 'conferences-1'])
  await session.opened('conferences')
  await session.opened(room)
  assert.deepEqual(session.lists.shows('conferences'), [head])
  assert.deepEqual(session.lists.shows(room), words)
  words.push(keyed({ id: 'two', by: 'Bo', text: 'Next', kind: 'say', at: 30 }))
  bridge.phoneListsChanged()
  await session.until(() => session.lists.shows(room).length === 2, 'the new line')
  assert.deepEqual(session.lists.patches.at(-1)?.patch.items, [words[1]])
  running = false
  bridge.phoneListsChanged()
  await session.until(() => session.lists.lists.get(room)?.gone && session.lists.lists.get('conferences')?.gone, 'both lists withdrawn')
  assert.deepEqual(mac.done, [])
})

test('a control the contract does not have fails the check both sides run on every frame, and reaches nothing on the Mac', async (t) => {
  const mac = seat()
  const { phone } = await fixtureMac(t, { seat: mac.all })
  const session = await (await phone().call()).live()
  for (const control of [
    { type: 'list_open', list: 'files/~', open: 1, have: '' },
    { type: 'list_open', list: 'conference/../other', open: 1, have: '' },
    { type: 'list_open', list: 'chat/main', open: 1, have: 'not keys' },
    { type: 'list_open', list: 'chat/main', open: 1, have: '', limit: 100_000 },
    { type: 'list_data', list: 'chat/main', open: 1, n: 1, part: 0, parts: 1, data: '{}' },
    { type: 'report_read', ids: [] },
    { type: 'agent_send', agent_id: 'a1b2c3d4', message_id: MESSAGE, text: 'x', report: 'r:1' },
    { type: 'agent_send', agent_id: 'main', message_id: MESSAGE, text: 'x'.repeat(12_001) },
    { type: 'agent_start', request_id: MESSAGE, text: '', engine: { kind: 'shell', model: 'sh', effort: 'high' } },
    { type: 'agent_start', request_id: MESSAGE, text: '' },
  ]) assert.throws(() => session.send(control), /Invalid remote protocol data/, JSON.stringify(control).slice(0, 80))
  await session.beat()
  assert.deepEqual(mac.done, [])
})

test('without the agents grant, or once its lease is over, the phone follows and marks nothing', () => {
  const controls = [
    { type: 'list_open', list: 'chat/main', open: 1, have: '' }, { type: 'list_close', list: 'chat/main' }, { type: 'list_ack', n: 1 },
    { type: 'list_open', list: 'conferences', open: 2, have: '' }, { type: 'list_open', list: `conference/${MESSAGE}`, open: 3, have: '' },
    { type: 'report_read', all: true }, { type: 'chat_seen', agent_id: 'main' },
  ]
  for (const [grants, isOver] of [[['voice', 'chat'], false], [['voice', 'chat', 'agents_read'], true]] as const) {
    const mac = seat(), over = new AbortController(), sent: unknown[] = []
    const lease = { id: 'lease', principal: { grants, signal: over.signal } } as unknown as RemoteLease
    const session = phoneSession({ lease, seat: mac.all.phone, send: (control) => void sent.push(control), failed: () => {} })
    if (isOver) over.abort()
    for (const control of controls) assert.throws(() => session.take(control), /scope/)
    session.changed()
    assert.equal(session.take({ type: 'agent_send' }), false)
    assert.deepEqual([mac.done, sent], [[], []])
  }
})

test('action_answer, routine_enable, and routine_run require the approvals grant', async () => {
  const actions: unknown[] = []
  const phoneSeat: PhoneSeat = {
    read: () => ({ items: [], start: true }),
    rows: (rows) => [...rows],
    markRead: async () => {},
    seen: async () => {},
    answerAction: async (args) => void actions.push(['answerAction', args]),
    enableRoutine: async (id, enabled) => void actions.push(['enableRoutine', id, enabled]),
    runRoutine: async (id) => void actions.push(['runRoutine', id]),
  }
  const writeControls = [
    { type: 'action_answer', id: 'dec-1', by: 'decision', value: 'yes' },
    { type: 'routine_enable', routine_id: 'morning-brief', enabled: false },
    { type: 'routine_run', routine_id: 'morning-brief' },
  ]

  // Without 'approvals' (even with agents_read + chat + voice), all three are refused.
  const withoutApprovals = phoneSession({
    lease: { id: 'lease', principal: { grants: ['voice', 'chat', 'agents_read'], signal: new AbortController().signal } } as unknown as RemoteLease,
    seat: phoneSeat,
    send: () => {},
    failed: () => {},
  })
  for (const control of writeControls) {
    assert.throws(() => withoutApprovals.take(control), /Approvals scope required/)
  }
  assert.deepEqual(actions, [])

  // With 'approvals', all three proceed cleanly.
  const withApprovals = phoneSession({
    lease: { id: 'lease', principal: { grants: ['voice', 'chat', 'agents_read', 'approvals'], signal: new AbortController().signal } } as unknown as RemoteLease,
    seat: phoneSeat,
    send: () => {},
    failed: () => {},
  })
  for (const control of writeControls) {
    assert.equal(withApprovals.take(control), true)
  }
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.deepEqual(actions, [
    ['answerAction', { id: 'dec-1', by: 'decision', value: 'yes' }],
    ['enableRoutine', 'morning-brief', false],
    ['runRoutine', 'morning-brief'],
  ])
})
