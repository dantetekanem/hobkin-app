import { expect, spyOn, test } from 'bun:test'
import type { ConferenceAgents, ConferenceMember } from '#host/integration-contract.ts'
import type { ConferenceItem } from '#shared/remote/messaging.ts'
import { Coordinator } from '../coordinator.ts'
import { Journal } from '../journal.ts'
import { LiveSummarizer } from '../live-summary.ts'
import { PhoneConferences } from '../phone.ts'

const members: ConferenceMember[] = ['Ada', 'Bo', 'Cy'].map((name, i) => ({
  id: `${i}1111111`, name, engine: 'pi', model: 'internal-model', effort: 'medium', project: '', percent: 0, state: 'waiting', turns: 0,
}))
const seats = members.map(m => ({ ...m, role: 'Researcher', agenda: 'internal-agenda' }))
const input = { title: 'Plan /Users/test/file', goal: 'Choose ghp_fakepassword', invites: seats, project: '', minutes: 60, web: false }

test('only public words reach the phone, and ballots wait for the count', () => {
  const store = new Journal(':memory:')
  try {
    const room = store.create(input, seats)
    const summary = { now: 'Ballot leak', revision: 1, entries: {}, updatedAt: 4 }
    const feed = new PhoneConferences(() => room, () => summary)
    const read = () => feed.read(room.id).items as readonly ConferenceItem[]
    const add = (kind: string, text: string, by = members[0].id) => {
      const entry = { id: crypto.randomUUID(), kind, text, by, at: ++room.revision }
      room.entries.push(entry)
      return entry
    }
    room.members[0].opening = 'Sealed opening'
    room.members[0].notes = 'private notes'
    room.members[1].name = 'Bo /Users/private'
    room.draft = 'private draft'
    add('join', 'Joined')
    add('log', 'internal log')
    add('prepare', 'private preparation')
    Object.assign(add('say', 'private speech'), { private: true })
    Object.assign(add('say', 'internal activity'), { agent: members[1].id })
    feed.accept(room)
    expect(JSON.stringify(read())).not.toContain('Sealed opening')
    room.tools = true
    room.status = 'live'
    room.motions.push({ id: 'P1', version: 1, parents: [], author: members[0].id, text: 'Plan A', rationale: '', evidence: [], challenger: '', status: 'voting', votes: [{ by: members[0].id, yes: true, reason: 'Ballot' }] })
    add('say', 'Try this /Users/test/file ghp_fakepassword')
    add('say', 'See ~/code/hidden-secret or file:///opt/hidden-secret')
    Object.assign(add('vote', 'Yes: Ballot'), { motion: 'P1' })
    feed.accept(room)
    expect(feed.read().items).toMatchObject([{ id: room.id, title: 'Plan [path]', goal: 'Choose [redacted]', members: ['Ada', 'Bo [path]', 'Cy'] }])
    expect(read()).toContainEqual(expect.objectContaining({ kind: 'say', by: 'Ada', text: 'Try this [path] [redacted]' }))
    expect(JSON.stringify([feed.read(), read()])).not.toMatch(/private|internal|Ballot|hidden-secret|ghp_|\/Users|11111111|dossier/)
    room.motions[0].status = 'approved'
    room.topics = [{ id: 'T1', title: 'Choice', owner: members[0].id, concerns: [], status: 'decided', outcome: 'Plan A' }]
    room.status = 'completed'
    room.report = '# Decision\n\nPlan A /Users/test/file'
    add('report', 'ready', 'facilitator')
    feed.accept(room)
    const lines = read()
    expect(lines.some(item => item.kind === 'summary')).toBe(false) // A stale digest cannot describe a completed room.
    expect(lines.filter(item => item.kind === 'vote')).toMatchObject([{ text: 'Yes: Ballot' }])
    expect(lines.some(item => item.kind === 'outcome' && item.text.includes('Plan A'))).toBe(true)
    expect(lines.filter(item => item.kind === 'report')).toMatchObject([{ text: '# Decision\n\nPlan A [path]' }])
    expect(lines.map(item => item.at)).toEqual(lines.map(item => item.at).sort((a, b) => a! - b!))
    expect(new Set(lines.map(item => item.key)).size).toBe(lines.length)
    for (let n = 0; n < 1100; n++) add('say', 'line')
    feed.accept(room)
    expect(read().length).toBeLessThanOrEqual(1000)
    expect(feed.read(room.id).start).toBe(false)
  } finally { store.close() }
})

test('an open room follows committed speech and summaries without polling the journal', async () => {
  const store = new Journal(':memory:')
  const conference: ConferenceAgents = {
    list: () => members, subscribe: () => () => {},
    send: (_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
    facilitate: async () => { throw Error('Not ready') }, delegateReport: async () => {},
  }
  const seen = Promise.withResolvers<void>()
  const summaries = new LiveSummarizer({ debounceMs: 0, ask: async () => JSON.stringify({ now: 'Discussing options' }) })
  let id: string | undefined
  let lines: readonly ConferenceItem[] = []
  let windowRefreshes = 0
  const coordinator = new Coordinator(store, { conference }, () => { windowRefreshes++ }, {
    summaries,
    phoneChanged: () => {
      if (!id) return
      lines = coordinator.phone.read(id).items as readonly ConferenceItem[]
      if (lines.some(item => item.kind === 'summary' && item.text === 'Discussing options')) seen.resolve()
    },
  })
  try {
    id = await coordinator.create(input)
    const reads = spyOn(store, 'snapshot')
    expect(coordinator.phone.read(crypto.randomUUID()).gone).toBe(true)
    expect(reads).not.toHaveBeenCalled()
    coordinator.phone.read(id)
    const invited = windowRefreshes
    coordinator.act(id, members[0].id, { type: 'join', opening: 'I joined' })
    coordinator.act(id, members[0].id, { type: 'say', text: 'Compare plans' })
    expect(lines).toMatchObject([{ kind: 'opening', text: 'I joined' }, { kind: 'say', text: 'Compare plans' }])
    await seen.promise
    expect(windowRefreshes).toBe(invited)
    const before = reads.mock.calls.length
    for (let n = 0; n < 10; n++) coordinator.phone.read(id)
    expect(reads).toHaveBeenCalledTimes(before)
  } finally { await coordinator.close() }
})

test('reading a past deadline never expires the room or creates a journal entry', () => {
  let now = 100
  const store = new Journal(':memory:', () => now)
  try {
    const { id } = store.create({ ...input, tools: true }, seats)
    for (const { id: by } of seats) store.agent(id, by, { type: 'join', opening: 'Ready' })
    const before = store.get(id)
    const feed = new PhoneConferences(key => store.snapshot(key), () => undefined)
    store.replay(room => feed.accept(room))
    now = before.deadline! + 1
    expect(feed.read(id).items).toHaveLength(3)
    expect(store.snapshot(id)).toEqual(before)
  } finally { store.close() }
})
