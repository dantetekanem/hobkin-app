import { describe, expect, test } from 'bun:test'
import type { Candidate, Entry, Room, RoomHeader, Screen } from '../contract.ts'
import { discussion } from '../discussion.ts'
import { buildInvites, interruption, isAtLiveEdge, matchRooms, watchScreen, workingAgents } from '../window/model.ts'

const candidate = (id: string, project = 'atlas'): Candidate => ({ id, project, name: id, engine: 'pi', model: 'test', effort: 'low', percent: 0 })
const a = candidate('a'), b = candidate('b'), c = candidate('c'), d = candidate('d', 'delta')
const invite = (id: string) => ({ id, role: ' Analyst ', agenda: ' Check assumptions. ' })
const rooms: RoomHeader[] = [
  { id: 'old', revision: 7, title: 'Planning', project: 'Atlas', goal: 'Pick the release date', status: 'completed', createdAt: 2 },
  { id: 'fresh', revision: 8, title: 'Planning', project: 'Atlas', goal: 'Pick the release checklist', status: 'cancelled', createdAt: 3 },
  { id: 'live', revision: 4, title: 'Retrospective', project: 'Delta', goal: 'Sketch process changes', status: 'live', createdAt: 1 },
]

function snapshot() {
  const room: Room = {
    ...rooms[2], status: 'inviting', web: false, minutes: 10, revision: 0, notebook: [], motions: [], done: [], entries: [],
    members: [a, b, c].map(agent => ({ ...agent, ...invite(agent.id), status: 'ready', opening: `${agent.id} opening` })),
  }
  const add = (kind: string, by: string, details: Partial<Entry> = {}) => {
    const id = String(++room.revision)
    room.entries.push({ id, kind, by, at: room.revision, text: kind, ...details })
    return id
  }
  return { room, add }
}

describe('conference view models', () => {
  test('only the named agent starts or finishes working; ordinary logs never become progress', () => {
    const { room, add } = snapshot()
    add('log', 'system', { agent: 'a', working: true, text: 'Researching' })
    add('log', 'system', { agent: 'b', working: true, text: 'Preparing' })
    add('log', 'system', { agent: 'a', text: 'Model details' })
    add('log', 'system', { agent: 'unknown', working: true })
    add('guide', 'user')
    expect([...workingAgents(room, true)]).toEqual([['a', 'Researching'], ['b', 'Preparing']])
    add('log', 'system', { agent: 'a', working: false })
    expect([...workingAgents(room, true)]).toEqual([['b', 'Preparing']])
    add('ready', 'b')
    expect(workingAgents(room, true).size).toBe(0)
  })

  test('stopped or disconnected work is not animated and cannot reappear after resume', () => {
    const { room, add } = snapshot()
    room.deadline = 9000
    room.status = 'live'
    add('join', 'a')
    add('log', 'system', { agent: 'a', working: true, text: 'Voting' })
    expect(workingAgents(room, false).size).toBe(0)
    for (const status of ['cancelled', 'expired', 'completed', 'stalled'] as const) {
      expect(workingAgents({ ...room, status }, true).size).toBe(0)
    }
    for (const kind of ['guide', 'defer', 'stall', 'expire']) {
      add('log', 'system', { agent: 'b', working: true })
      add(kind, kind === 'guide' || kind === 'defer' ? 'user' : 'system')
      add('log', 'system', { agent: 'c', working: true, text: 'Answering' })
      expect([...workingAgents(room, true)]).toEqual([['c', 'Answering']])
    }
    add('say', 'c')
    expect(workingAgents(room, true).size).toBe(0)
  })

  test('only current pause or automatic cancellation details are surfaced', () => {
    const { room, add } = snapshot()
    add('stall', 'system', { text: 'Provider unavailable' })
    expect(interruption({ ...room, status: 'stalled' })?.text).toBe('Provider unavailable')
    add('guide', 'user')
    expect(interruption(room)).toBeUndefined()
    const problem = add('log', 'system', { text: 'Could not prepare the group: provider unavailable' })
    add('cancel', 'user')
    room.status = 'cancelled'
    expect(interruption(room)?.id).toBe(problem)
    add('log', 'system', { agent: 'a', working: true, text: 'Preparing' })
    const manual = add('cancel', 'user')
    expect(interruption(room)?.id).toBe(manual)
  })

  test('released openings reuse the source IDs so links still work and the audit remains intact', () => {
    const { room, add } = snapshot()
    add('ready', 'a')
    const id = add('join', 'a')
    expect(discussion(room)).toEqual([])
    add('join', 'b'); add('join', 'c')
    room.deadline = 9000
    room.status = 'live'
    add('say', 'b', { replyTo: id })
    add('note', 'c'); add('verify', 'system'); add('call', 'b'); add('vote', 'a')
    const messages = discussion(room)
    expect(messages.map(message => message.text)).toEqual(['a opening', 'b opening', 'c opening', 'say'])
    expect(messages[0]?.id).toBe(id)
    expect(messages[3]?.replyTo).toBe(id)
    expect(room.entries[1]?.text).toBe('join')
  })

  test('matches across fields and includes cancellations in recent order', () => {
    expect(matchRooms(rooms, '  ATLAS release  ').map(room => room.id)).toEqual(['fresh', 'old'])
    expect(matchRooms(rooms, 'cancelled').map(room => room.id)).toEqual(['fresh'])
    expect(matchRooms(rooms, 'missing')).toEqual([])
  })

  test('submits distinct eligible agents with trimmed roles and agendas', () => {
    const agents = [a, b, c, d, candidate('home', '')]
    expect(buildInvites(agents, [invite('home'), invite('b'), invite('d')])).toEqual(
      ['home', 'b', 'd'].map(id => ({ id, role: 'Analyst', agenda: 'Check assumptions.' })),
    )
    for (const invalid of [['a', 'b'], ['a', 'b', 'a'], ['a', 'b', 'missing']]) {
      expect(buildInvites(agents, invalid.map(invite))).toBeUndefined()
    }
    const many = Array.from({ length: 11 }, (_, index) => candidate(String(index)))
    expect(buildInvites(many, many.map(({ id }) => invite(id)))).toBeUndefined()
  })

  test('uses a small live-edge tolerance without pulling readers down', () => {
    expect(isAtLiveEdge({ scrollTop: 481, scrollHeight: 800, clientHeight: 300 })).toBe(true)
    expect(isAtLiveEdge({ scrollTop: 250, scrollHeight: 800, clientHeight: 300 })).toBe(false)
  })
})

test('a subscription chains versions and a switched room starts unversioned', async () => {
  const requests: { room?: string; version?: string; signal: AbortSignal; resolve: (value: Screen) => void }[] = []
  const seen: string[] = []
  const watch = (room: string | undefined, version: string | undefined, signal: AbortSignal) => new Promise<Screen>(resolve => {
    requests.push({ room, version, signal, resolve })
  })
  const screen = (version: string) => ({ version, rooms: [], agents: [] })
  const begin = (id: string) => watchScreen(watch, id, value => seen.push(value.version), () => { throw new Error('unexpected watch error') })
  const stopOld = begin('old')
  expect(requests[0]).toMatchObject({ room: 'old', version: undefined })
  requests[0]!.resolve(screen('v1'))
  await Promise.resolve()
  expect(requests[1]).toMatchObject({ room: 'old', version: 'v1' })
  stopOld()
  const stopNew = begin('new')
  expect(requests[1]!.signal.aborted).toBe(true)
  expect(requests[2]).toMatchObject({ room: 'new', version: undefined })
  requests[1]!.resolve(screen('late'))
  requests[2]!.resolve(screen('v2'))
  await Promise.resolve()
  expect(seen).toEqual(['v1', 'v2'])
  stopNew()
  expect(requests[3]!.signal.aborted).toBe(true)
})

test('a failed watch is aborted and reports failure without retrying', async () => {
  let signal: AbortSignal | undefined
  const problem = new Error('disconnected')
  const errors: unknown[] = []
  const stop = watchScreen((_room, _version, supplied) => {
    signal = supplied
    return Promise.reject(problem)
  }, undefined, () => { throw new Error('unexpected snapshot') }, error => errors.push(error))
  await Promise.resolve()
  expect(errors).toEqual([problem])
  expect(signal?.aborted).toBe(true)
  stop()
})

test('disposing while rendering an update does not enqueue a new long wait', async () => {
  const calls: (string | undefined)[] = []
  const stop = watchScreen(async (_room, version) => {
    calls.push(version)
    return { version: 'v1', rooms: [], agents: [] }
  }, undefined, () => stop(), () => { throw Error('unexpected failure') })
  await Promise.resolve()
  expect(calls).toEqual([undefined])
})

test('a rejected native request after disposal cannot show a connection alert', async () => {
  const request = Promise.withResolvers<Screen>()
  const errors: unknown[] = []
  const stop = watchScreen(() => request.promise, 'old', () => { throw Error('unexpected snapshot') }, error => errors.push(error))
  stop()
  request.reject(Error('disconnected'))
  await Promise.resolve()
  expect(errors).toEqual([])
})
