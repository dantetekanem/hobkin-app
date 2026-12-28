import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ConferenceAgents, ConferenceMember, ConferenceReportBrief, ConferenceTurnResult, HostPart } from '#host/integration-contract.ts'
import type { CreateRoom, OwnerAction, Room, Screen } from '../contract.ts'
import type { DebateConfigPatch } from '../debate-config.ts'
import host from '../host.ts'
import manifest from '../integration.ts'
import { Journal } from '../journal.ts'
import { afterReportBrief, readAgenda } from '../moderator.ts'

/** Minimal single-pass debate policy matching pre-steering conferences, used by compact baseline tests. */
const compactDebate: DebateConfigPatch = {
  posture: 'collaborative',
  discussionRounds: 0,
  maxRevisions: 1,
  counterProposals: 'off',
  rubberStampCheck: 'off',
  facilitatorActivism: 'light',
  votingThreshold: 'supermajority',
}

const ids = ['a1111111', 'b2222222', 'c3333333', 'd4444444'] as const
const [cost, law, maps, plan] = ids
const members: ConferenceMember[] = ids.map((id, i) => ({
  id, name: ['Cost', 'Law', 'Maps', 'Plan'][i]!, project: '', engine: (['pi', 'claude', 'antigravity', 'claude'] as const)[i]!,
  model: 'test', effort: 'high', state: i ? 'waiting' : 'working', percent: 80, turns: 3,
}))
const input: CreateRoom = { title: 'Next year', goal: 'Choose a plan', project: '', minutes: 60, web: false, outputs: ['A shortlist', 'A timeline'],
  invites: ids.map(id => ({ id, role: `role of ${id}`, agenda: `agenda of ${id}` })) }
const agenda = { topics: [
  { title: 'Eligibility', owner: law, summary: 'Decide who can apply.', covers: ['C2'] },
  { title: 'Shortlist', owner: cost, summary: 'Decide the shortlist.', covers: ['G1', 'C1'] },
  { title: 'Timeline', owner: plan, summary: 'Decide the dates.', covers: ['G2', 'C3'] },
] }

type Stage = 'Join' | 'Propose' | 'Challenge' | 'Answer' | 'Vote'
interface Turn { id: string; stage: Stage; label: string; prompt: string; signal: AbortSignal; attempt: number }
interface Script {
  /** What an agent does in its turn. 'default' plays the ordinary part, and an object changes how the turn ends. */
  turn?(turn: Turn, world: World): unknown
  facilitate?(task: 'agenda' | 'moderate' | 'report', prompt: string, count: number): string | undefined
  delegate?(): Promise<void>
}
interface World {
  part: HostPart; room: string; turns: Turn[]; helper: { task: string; prompt: string }[]; briefs: ConferenceReportBrief[]
  call(id: string, name: string, args?: object): Promise<string>
  read(): Promise<Room>
  until(check: (room: Room) => boolean): Promise<Room>
  control(action: OwnerAction): Promise<unknown>
  screen(): Promise<Screen>
}

const cleanup: (() => unknown)[] = []
afterEach(async () => { while (cleanup.length) await cleanup.pop()!() })

/** The real host part, journal and tools. Only the agents' minds and the helper's model are made up. */
async function meeting(script: Script = {}, change: Partial<CreateRoom> = {}): Promise<World> {
  const root = mkdtempSync(join(tmpdir(), 'conference-tools-'))
  const turns: Turn[] = [], helper: World['helper'] = [], briefs: ConferenceReportBrief[] = []
  const agents: ConferenceAgents = {
    list: () => members, subscribe: () => () => {},
    send: async (id, { label, prompt, signal, room }) => {
      world.room = room
      const stage = label.split(/[ :]/)[0] as Stage
      const turn = { id, stage, label, prompt, signal, attempt: label.endsWith(' (again)') ? 1 : 0 }
      turns.push(turn)
      const answer = script.turn ? await script.turn(turn, world) : 'default'
      if (answer === 'default') await play(turn, world)
      return { status: 'completed', text: 'Done.', ...(typeof answer === 'object' && answer as Partial<ConferenceTurnResult>) }
    },
    facilitate: async ({ system, prompt }) => {
      expect(system).toContain('not a judge')
      const task = prompt.includes('"author_respond"') ? 'moderate' : prompt.includes('"topics":[{"title":""') ? 'agenda' : 'report'
      const text = script.facilitate?.(task, prompt, helper.filter(h => h.task === task).length)
      helper.push({ task, prompt })
      return { model: 'high', effort: 'high', text: text ?? { agenda: '```json\n' + JSON.stringify(agenda) + '\n```', moderate: '{"action":"author_respond","note":"The cost is still open."}', report: 'Choose the shortlist first.\n\n## A shortlist\n\nTwo places.\n\n## A timeline\n\nStart in March.' }[task] }
    },
    delegateReport: async brief => { briefs.push(brief); await script.delegate?.() },
  }
  const part = await host({
    id: manifest.id, live: true, options: {}, changed() {}, connected: () => true, log() {}, hobkin: () => { throw Error('Not used') },
    dataRoot: () => root, snapshotWork: () => undefined, startWorkflow: async () => { throw Error('Not used') }, conferenceAgents: () => agents,
    restrictedAgents: () => { throw Error('Nobody may be locked') },
  })
  cleanup.push(async () => { await part.close?.(); rmSync(root, { recursive: true, force: true }) })
  const screen = (version?: string) => part.handlers!['conference-room.watch']!({ room: world.room, version } as never) as Promise<Screen>
  let clock = 0
  const world: World = {
    part, room: '', turns, helper, briefs, screen,
    call: async (id, name, args = {}) => {
      const tool = part.tools!.find(t => t.name === name)!
      const answer = await tool.execute({ room: world.room, ...args }, { agent: id.includes(':') || id.startsWith('#') ? id : `hobkin:${id}:${++clock}`, id: `call-${++clock}` })
      return typeof answer === 'string' ? answer : answer.text
    },
    read: async () => (await screen()).room!,
    until: async check => {
      let now = await screen()
      while (!check(now.room!)) now = await screen(now.version)
      return now.room!
    },
    control: async action => part.handlers!['conference-room.control']!({ room: world.room, action } as never),
  }
  world.room = await (part.handlers!['conference-room.create']!({ ...input, ...change } as never) as Promise<string>)
  return world
}

const current = async (id: string, world: World) => JSON.parse(await world.call(id, 'read')) as { currentTopic: string; proposal?: { id: string } }
async function play({ id, stage }: Turn, world: World) {
  if (stage === 'Join') return void await world.call(id, 'join', { opening: `Opening of ${id}`, concerns: [`Concern of ${id}`] })
  const { currentTopic: topic, proposal } = await current(id, world)
  if (stage === 'Propose') await world.call(id, 'propose', { topic, text: `Decision on ${topic}`, rationale: `Reasons on ${topic}`, evidence: [`https://example.invalid/${topic}`] })
  if (stage === 'Challenge') await world.call(id, 'say', { topic, motion: proposal!.id, text: `${id} accepts ${proposal!.id}`, objection: false })
  if (stage === 'Answer') await world.call(id, 'say', { topic, motion: proposal!.id, text: `${id} stands by ${proposal!.id}` })
  if (stage === 'Vote') await world.call(id, 'vote', { motion: proposal!.id, yes: true, reason: `${id} agrees` })
}

test('four agents settle three topics with their own tools: notes, an objection, a revision, dissent and one official report', async () => {
  const world = await meeting({
    async turn({ id, stage, prompt }, world) {
      if (stage === 'Join') {
        expect(prompt).toContain('Keep using all your normal tools')
        expect(prompt).toContain('do NOT modify files')
        expect(prompt).toContain(world.room)
        if (id === law) await world.call(id, 'note', { text: 'The permit ends in May', source: 'permit.pdf:2' })
        return 'default'
      }
      const { currentTopic, proposal } = await current(id, world)
      if (currentTopic !== 'T2') return 'default'
      if (stage === 'Challenge' && id === maps && proposal!.id === 'P2') return void await world.call(id, 'say', { text: 'Too far from the coast.', objection: true })
      if (stage === 'Answer') {
        expect(prompt).toContain('Too far from the coast.')
        return void await world.call(id, 'propose', { topic: 'T2', text: 'Two places by the coast', rationale: 'Maps is right about the distance', revises: 'P2' })
      }
      if (stage === 'Vote' && id === maps) return void await world.call(id, 'vote', { motion: 'P3', yes: false, reason: 'Still too far.' })
      return 'default'
    },
  }, { debate: compactDebate })
  const room = await world.until(r => r.status === 'completed')
  expect(room.topics?.map(t => [t.id, t.title, t.status])).toEqual([['T1', 'Eligibility', 'decided'], ['T2', 'Shortlist', 'decided'], ['T3', 'Timeline', 'decided']])
  expect(room.motions.map(m => [m.id, m.status, m.author])).toEqual([['P1', 'approved', law], ['P2', 'superseded', cost], ['P3', 'approved', cost], ['P4', 'approved', plan]])
  expect(room.notebook).toMatchObject([{ by: law, text: 'The permit ends in May', source: 'permit.pdf:2', label: 'promising' }])
  // Three topics, and one model call to weigh the only objection. Completion closes immediately without a Facilitator report call; the mid-tier after-report agent writes the polished Report.
  expect(world.helper.map(h => h.task)).toEqual(['agenda', 'moderate'])
  expect(world.helper[0]!.prompt).toContain('Opening of ' + plan)
  expect(world.turns.filter(t => t.label.startsWith('Challenge: Shortlist'))).toHaveLength(6)
  expect(world.turns.every(t => t.attempt === 0)).toBe(true)
  for (const words of ['All 3 topics are settled', 'Two places by the coast', 'Minority positions', '**Maps (no) · T2**: Still too far.']) expect(room.report).toContain(words)
  expect(room.entries.some(e => e.by === 'facilitator' && e.text === 'Approved, 3 yes to 1 no.')).toBe(true)
  expect(world.briefs).toEqual([{ room: world.room, title: input.title, goal: input.goal, outputs: input.outputs!, asOf: expect.any(String),
    perspectives: input.invites.map(({ role, agenda }) => ({ role, agenda })), reviewed: expect.stringContaining('Two places by the coast') }])
  expect(world.briefs[0]!.reviewed).toContain('The permit ends in May')
  expect(world.briefs[0]!.reviewed).toContain('Still too far.')
  // Everyone can still catch up, and the finished room can be deleted.
  const caught = JSON.parse(await world.call(maps, 'read'))
  expect(caught).toMatchObject({ status: 'completed', you: 'Maps', votes: [{ proposal: 'P1', yes: 4, no: 0 }, { proposal: 'P3', yes: 3, no: 1 }, { proposal: 'P4' }] })
  expect(caught.messages.length).toBeLessThanOrEqual(20)
  await expect(world.call(maps, 'say', { text: 'One more thing' })).rejects.toThrow(/closed/i)
  expect(world.part.pauseBlocker?.()).toBeUndefined()
  await world.part.handlers!['conference-room.delete']!({ room: world.room, revision: room.revision, confirm: true } as never)
  expect((await world.screen()).rooms).toEqual([])
})

test('each opening shows as its agent joins, while the others are still at work', async () => {
  const hold = Promise.withResolvers<void>()
  const world = await meeting({ async turn({ id, stage }) { if (stage === 'Join' && id !== cost) await hold.promise; return 'default' } })
  const room = await world.until(r => r.members.some(m => m.status === 'joined'))
  expect(room.status).toBe('inviting')
  expect(room.deadline).toBeUndefined()
  expect(room.members[0]).toMatchObject({ status: 'joined', opening: 'Opening of ' + cost, dossier: { concerns: [{ question: 'Concern of ' + cost }] } })
  expect(room.members[0]!.notes).toBeUndefined()
  // An invited colleague sees it too, and one that joined can already talk.
  expect(JSON.parse(await world.call(maps, 'read')).messages).toMatchObject([{ by: 'Cost', kind: 'opening', text: 'Opening of ' + cost }])
  await world.call(cost, 'say', { text: 'Waiting for the rest.' })
  await expect(world.call(maps, 'say', { text: 'Not yet' })).rejects.toThrow(/Join the conference first/)
  await expect(world.call(cost, 'propose', { topic: 'T1', text: 'x', rationale: 'y' })).rejects.toThrow(/agenda is not set/)
  hold.resolve()
  expect((await world.until(r => r.status === 'live')).deadline).toBeNumber()
})

test('only a member speaking from its own durable turn can touch a room', async () => {
  const world = await meeting({ async turn({ signal }) { await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true })) } })
  const before = await world.read()
  const args = { join: { opening: 'Hello' }, say: { text: 'Hello' }, propose: { topic: 'T1', text: 'x', rationale: 'y' }, vote: { motion: 'P1', yes: true, reason: 'x' }, note: { text: 'x' }, read: {} }
  for (const [name, given] of Object.entries(args)) {
    await expect(world.call('eeeeeeee', name, given)).rejects.toThrow(/Not a member/)
    for (const agent of ['#main', 'job:background', cost.toUpperCase() + ':1', `hobkin:${cost}`, `x:hobkin:${cost}:1`, `hobkin:${cost}:1:2`]) {
      await expect(world.call(agent, name, given)).rejects.toThrow(/Only a durable agent/)
    }
    await expect(world.call(cost, name, { ...given, room: 'missing' })).rejects.toThrow(/Unknown conference/)
  }
  expect((await world.read()).revision).toBe(before.revision)
  expect(world.part.tools!.map(t => `${t.name}: ${t.agents?.join(' ')}`)).toEqual(['invite: main durable', 'list_swarm: main durable', 'propose_swarm: main durable', ...['join', 'say', 'propose', 'vote', 'note', 'read'].map(name => `${name}: durable`)])
})

test('objections that never end get one answer and a vote, not a loop', async () => {
  const world = await meeting({
    async turn({ id, stage }, world) {
      if (stage !== 'Challenge' && stage !== 'Answer') return 'default'
      const { currentTopic: topic, proposal } = await current(id, world)
      if (stage === 'Challenge') return void await world.call(id, 'say', { motion: proposal!.id, text: 'Never.', objection: true })
      return void await world.call(id, 'propose', { topic, text: `Better ${proposal!.id}`, rationale: `After ${proposal!.id}`, revises: proposal!.id })
    },
  }, { debate: compactDebate })
  const room = await world.until(r => r.status === 'completed')
  expect(room.motions).toHaveLength(6)
  for (const topic of ['T1', 'T2', 'T3']) expect(room.motions.filter(m => m.topic === topic).map(m => m.status)).toEqual(['superseded', 'approved'])
  expect(world.helper.filter(h => h.task === 'moderate')).toHaveLength(3)
  expect(world.turns.filter(t => t.stage === 'Answer')).toHaveLength(3)
})

test('an author may stand firm, the Facilitator may go straight to the vote, and a third against rejects', async () => {
  const world = await meeting({
    async turn({ id, stage }, world) {
      const { proposal } = stage === 'Join' ? {} : await current(id, world)
      if (stage === 'Challenge' && id === maps) return void await world.call(id, 'say', { motion: proposal!.id, text: 'I object.', objection: true })
      if (stage === 'Vote' && proposal!.id === 'P1' && id !== law && id !== cost) return void await world.call(id, 'vote', { motion: 'P1', yes: false, reason: 'No.' })
      return 'default'
    },
    facilitate: (task, _prompt, count) => task === 'moderate' && count ? '{"action":"call_vote","note":"The points repeat."}' : undefined,
  }, { debate: compactDebate })
  const room = await world.until(r => r.status === 'completed')
  expect(room.motions.map(m => m.status)).toEqual(['rejected', 'approved', 'approved'])
  expect(room.entries.filter(e => e.text === `${law} stands by P1`)).toHaveLength(1)
  expect(world.turns.filter(t => t.stage === 'Answer')).toHaveLength(1)
  expect(room.entries.filter(e => e.kind === 'call').map(e => e.text)).toEqual(['The wording stands. Voting is open.', 'The points repeat.', 'The points repeat.'])
})

test('a forgotten tool gets one reminder; a lead with nothing to propose blocks only its topic, and a missing ballot is no yes', async () => {
  const world = await meeting({
    async turn({ id, stage, attempt, label, prompt }, world) {
      if (attempt) expect(prompt).toContain('did not reach the room')
      if (stage === 'Join' && id === maps && !attempt) return
      if (label.includes('Eligibility')) return
      if (stage === 'Vote' && id === maps) return
      if (stage === 'Vote' && id === plan) return void await world.call(id, 'vote', { motion: (await current(id, world)).proposal!.id, yes: false, reason: 'No.' })
      return 'default'
    },
  })
  const room = await world.until(r => r.status === 'completed')
  expect(world.turns.filter(t => t.id === maps && t.stage === 'Join')).toHaveLength(2)
  expect(world.turns.filter(t => t.label.includes('Eligibility'))).toHaveLength(2)
  expect(room.topics?.map(t => t.status)).toEqual(['blocked', 'rejected', 'rejected'])
  expect(room.motions[0]!.votes.map(v => v.yes).sort()).toEqual([false, true, true])
  expect(room.report).toContain('Partial result')
})

test('a ballot stays secret from colleagues until the vote settles, and is final', async () => {
  const hold = Promise.withResolvers<void>()
  const world = await meeting({ async turn({ id, stage }) { if (stage === 'Vote' && id !== cost) await hold.promise; return 'default' } })
  const room = await world.until(r => r.motions[0]?.votes.length === 1)
  expect(room.entries.at(-1)?.text ?? '').not.toBe('')
  expect(await world.call(maps, 'read')).not.toContain(`${cost} agrees`)
  await expect(world.call(cost, 'vote', { motion: 'P1', yes: false, reason: 'Changed my mind' })).rejects.toThrow(/final/)
  await expect(world.call(law, 'propose', { topic: 'T1', text: 'New', rationale: 'Late', revises: 'P1' })).rejects.toThrow()
  await expect(world.call(maps, 'say', { motion: 'P1', text: 'Too late', objection: true })).rejects.toThrow(/before its vote/)
  hold.resolve()
  await world.until(r => r.motions[0]!.status === 'approved')
  expect(await world.call(maps, 'read')).toContain(`${cost} agrees`)
})

test('a decline pauses with its reason and keeps the other openings; guidance reaches every later turn', async () => {
  let declined = false
  const world = await meeting({ async turn({ id, stage }, world) {
    if (stage !== 'Join' || id !== maps || declined) return 'default'
    declined = true
    await world.call(id, 'join', { decline: true, reason: 'I know nothing about this.' })
  } })
  const paused = await world.until(r => r.status === 'stalled')
  expect(paused.entries.at(-1)).toMatchObject({ kind: 'stall', text: 'Maps declined: I know nothing about this.' })
  expect(paused.members.map(m => m.status)).toEqual(['joined', 'joined', 'declined', 'joined'])
  await expect(world.call(cost, 'say', { text: 'Hello?' })).rejects.toThrow(/paused/)
  await world.control({ type: 'guide', text: 'Maps, judge the distances only.' })
  await world.until(r => r.status === 'completed')
  // Those who had joined were not asked again.
  expect(world.turns.filter(t => t.stage === 'Join').map(t => t.id).sort()).toEqual([...ids, maps].sort())
  expect(world.turns.slice(4).every(t => t.prompt.includes('judge the distances only'))).toBe(true)
  expect(world.helper.every(h => h.prompt.includes('judge the distances only'))).toBe(true)
})

test('guidance in a live room stops nobody, and a deferred proposal moves the room on', async () => {
  const hold = Promise.withResolvers<void>()
  let first: AbortSignal | undefined
  const world = await meeting({ async turn({ stage, label, signal }) {
    if (stage !== 'Challenge' || !label.includes('Eligibility')) return 'default'
    first ??= signal
    await Promise.race([hold.promise, new Promise(resolve => signal.addEventListener('abort', resolve, { once: true }))])
    return signal.aborted ? { status: 'interrupted' } : 'default'
  } })
  await world.until(r => r.motions.length === 1 && Boolean(first))
  await world.control({ type: 'guide', text: 'Be brief.' })
  expect(first!.aborted).toBe(false)
  await world.control({ type: 'defer', motion: 'P1' })
  expect(first!.aborted).toBe(true)
  const room = await world.until(r => r.status === 'completed')
  expect(room.topics?.map(t => t.status)).toEqual(['deferred', 'decided', 'decided'])
})

test('Stop ends every turn at once, starts nothing more and leaves no agent held', async () => {
  const world = await meeting({ async turn({ stage, signal }) {
    if (stage !== 'Challenge') return 'default'
    await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), { once: true }))
    return { status: 'interrupted' }
  } })
  await world.until(() => world.turns.filter(t => t.stage === 'Challenge').length === 3)
  expect(world.part.pauseBlocker?.()).toBeString()
  await world.control({ type: 'cancel', confirm: true })
  const room = await world.read()
  expect(room.status).toBe('cancelled')
  expect(room.report).toContain('Decision on T1')
  expect(world.turns.filter(t => t.stage === 'Challenge').every(t => t.signal.aborted)).toBe(true)
  const count = world.turns.length
  await new Promise(resolve => setTimeout(resolve, 20))
  expect(world.turns).toHaveLength(count)
  expect((await world.read()).revision).toBe(room.revision)
  expect(world.briefs).toEqual([])
  expect(world.part.pauseBlocker?.()).toBeUndefined()
  await expect(world.call(cost, 'say', { text: 'Still here?' })).rejects.toThrow(/closed/i)
})

test('an unusable or failing helper is asked twice, then the room pauses and guidance resumes it from there', async () => {
  let broken = true
  const world = await meeting({ facilitate: task => { if (task === 'agenda' && broken) return '{"topics":[]}'; if (task === 'report' && broken) throw Error('Busy'); return undefined } })
  const paused = await world.until(r => r.status === 'stalled')
  expect(paused.entries.at(-1)?.text).toContain('Give 3 to 8 topics')
  expect(world.helper).toHaveLength(2)
  expect(world.helper[1]!.prompt).toContain('could not be used')
  broken = false
  await world.control({ type: 'guide', text: 'Try again.' })
  await world.until(r => r.status === 'completed')
  expect(world.turns.filter(t => t.stage === 'Join')).toHaveLength(4)
})

test('a failed report handoff keeps the brief and says so', async () => {
  const world = await meeting({ delegate: async () => { throw Error('private failure') } })
  const room = await world.until(r => r.status === 'completed')
  expect(room.report).toContain('A shortlist')
  while (!(await world.screen()).problem) await new Promise(resolve => setTimeout(resolve, 5))
  expect((await world.screen()).problem).not.toContain('private failure')
})

test('an agenda covers every required output, whatever the helper forgets', () => {
  const room = { outputs: ['A', 'B'], members: members.map(m => ({ ...m, dossier: { findings: 'x', concerns: [] } })) } as unknown as Room
  const topics = (n: number, covers: string[] = []) => JSON.stringify({ topics: Array.from({ length: n }, (_, i) => ({ title: `Topic ${i}`, owner: cost, summary: 's', covers: i ? [] : covers })) })
  expect(readAgenda(room, topics(3, ['G1', 'G2', 'nope']), false)[0]!.concerns).toEqual(['G1', 'G2'])
  expect(() => readAgenda(room, topics(3, ['G1']), false)).toThrow('G2')
  expect(readAgenda(room, topics(3, ['G1']), true)).toMatchObject([{}, {}, {}, { title: 'B', concerns: ['G2'] }])
  expect(readAgenda(room, topics(8, ['G1']), true).at(-1)!.concerns).toEqual(['G2'])
  for (const n of [2, 9]) expect(() => readAgenda(room, topics(n, ['G1', 'G2']), true)).toThrow('3 to 8')
  expect(() => readAgenda(room, topics(3, ['G1', 'G2']).replaceAll(cost, 'someone'), false)).toThrow('exact agent ID')
  expect(() => readAgenda(room, 'no json', true)).toThrow('JSON')
})

test('a folder is only a place to look: any existing one will do, and a missing one sends no invitations', async () => {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'documents-')))
  cleanup.push(() => rmSync(folder, { recursive: true, force: true }))
  const world = await meeting({}, { project: folder })
  expect((await world.until(r => r.status === 'completed')).project).toBe(folder)
  expect(world.turns[0]!.prompt).toContain(folder)
  await expect(meeting({}, { project: join(folder, 'missing') })).rejects.toThrow('does not exist')
})

test('a room from before the tools keeps its own rules: sealed openings, and no Facilitator', () => {
  const store = new Journal(':memory:')
  const old = store.create(input, members.map((m, i) => ({ ...m, ...input.invites[i]! })))
  expect(old.tools).toBeUndefined()
  expect(() => store.agent(old.id, cost, { type: 'join', opening: 'Now' })).toThrow('Everyone must be ready')
  expect(() => store.system(old.id, { type: 'facilitator_note', text: 'x' })).toThrow('live conference')
  expect(JSON.stringify(store.view(old.id, cost))).not.toContain('agenda of ' + law)
  store.close()
})

test('afterReportBrief keeps every settled topic and stays within byte limit even for huge >500 KB rooms', () => {
  const bigTopics = Array.from({ length: 8 }, (_, i) => ({
    id: `T${i + 1}`, title: `Topic ${i + 1}`, owner: ids[i % 4]!, concerns: [], status: 'decided' as const,
    summary: `Summary ${i + 1}`, outcome: `Decision ${i + 1}: ` + 'x'.repeat(2000),
  }))
  const bigMotions = bigTopics.map((t, i) => ({
    id: `P${i + 1}`, version: 1, parents: [], author: t.owner, topic: t.id,
    text: t.outcome!, rationale: 'Rationale ' + 'r'.repeat(4000), evidence: ['source:' + i], challenger: '',
    status: 'approved' as const,
    votes: ids.map(by => ({ by, yes: true, reason: `Reservation for ${t.id}: ` + 'v'.repeat(3000) })),
  }))
  const bigNotes = Array.from({ length: 150 }, (_, i) => ({
    id: `n${i}`, room: 'r1', by: ids[i % 4]!, label: 'promising' as const,
    text: `Verified fact ${i}: ` + 'n'.repeat(1000), source: `file-${i}.pdf:1`,
  }))
  const fakeRoom = {
    id: 'r1', revision: 500, title: 'Large room', project: '', goal: 'Big goal', web: true, tools: true,
    createdAt: Date.now(), minutes: 180, status: 'completed', outputs: ['Out 1', 'Out 2', 'Out 3'],
    members: members.map((m, i) => ({ ...m, role: `role-${i}`, agenda: `ag-${i}`, status: 'joined' as const, opening: 'o'.repeat(4000) })),
    entries: [], motions: bigMotions, topics: bigTopics, notebook: bigNotes, done: [], reportOnly: true,
  } as unknown as Room
  expect(Buffer.byteLength(JSON.stringify(fakeRoom), 'utf8')).toBeGreaterThan(262_144)
  const brief = afterReportBrief(fakeRoom)
  expect(Buffer.byteLength(brief, 'utf8')).toBeLessThanOrEqual(180_000)
  for (let i = 1; i <= 8; i++) expect(brief).toContain(`## T${i} · Topic ${i}`)
})

test('a stalled tool-mode room survives host close and restart without being cancelled', async () => {
  const root = mkdtempSync(join(tmpdir(), 'conference-restart-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  let failAgenda = true
  const makeAgents = (): ConferenceAgents => ({
    list: () => members, subscribe: () => () => {},
    send: async (id, { label, room }) => {
      if (label.startsWith('Join')) await currentPart.tools!.find(t => t.name === 'join')!.execute({ room, opening: 'Ready ' + id, concerns: ['Q ' + id] }, { agent: `hobkin:${id}:1`, id: 'c1' })
      else if (label.startsWith('Propose')) {
        const view = JSON.parse(String(await currentPart.tools!.find(t => t.name === 'read')!.execute({ room }, { agent: `hobkin:${id}:2`, id: 'c2' })))
        await currentPart.tools!.find(t => t.name === 'propose')!.execute({ room, topic: view.currentTopic, text: 'Decide ' + view.currentTopic, rationale: 'Clear' }, { agent: `hobkin:${id}:2`, id: 'c3' })
      } else if (label.startsWith('Challenge')) {
        const view = JSON.parse(String(await currentPart.tools!.find(t => t.name === 'read')!.execute({ room }, { agent: `hobkin:${id}:3`, id: 'c4' })))
        await currentPart.tools!.find(t => t.name === 'say')!.execute({ room, topic: view.currentTopic, motion: view.proposal.id, text: 'Fine', objection: false }, { agent: `hobkin:${id}:3`, id: 'c5' })
      } else if (label.startsWith('Vote')) {
        const view = JSON.parse(String(await currentPart.tools!.find(t => t.name === 'read')!.execute({ room }, { agent: `hobkin:${id}:4`, id: 'c6' })))
        await currentPart.tools!.find(t => t.name === 'vote')!.execute({ room, motion: view.proposal.id, yes: true, reason: 'Agreed' }, { agent: `hobkin:${id}:4`, id: 'c7' })
      }
      return { status: 'completed', text: 'Done.' }
    },
    facilitate: async () => {
      if (failAgenda) throw Error('Temporary outage')
      return { model: 'high', effort: 'high', text: JSON.stringify(agenda) }
    },
    delegateReport: async () => {},
  })
  const boot = () => host({
    id: manifest.id, live: true, options: {}, changed() {}, connected: () => true, log() {}, hobkin: () => { throw Error('Not used') },
    dataRoot: () => root, snapshotWork: () => undefined, startWorkflow: async () => { throw Error('Not used') }, conferenceAgents: makeAgents,
  })
  let currentPart = await boot()
  const roomId = await currentPart.handlers!['conference-room.create']!(input as never) as string
  const waitRoom = async (pred: (r: Room) => boolean) => {
    let s = await currentPart.handlers!['conference-room.watch']!({ room: roomId } as never) as Screen
    while (!pred(s.room!)) s = await currentPart.handlers!['conference-room.watch']!({ room: roomId, version: s.version } as never) as Screen
    return s.room!
  }
  expect((await waitRoom(r => r.status === 'stalled')).status).toBe('stalled')
  await currentPart.close?.()

  // Reboot host: the stalled tool room must remain stalled (not cancelled) and resume cleanly on guidance.
  failAgenda = false
  currentPart = await boot()
  cleanup.push(() => currentPart.close?.())
  const afterBoot = (await currentPart.handlers!['conference-room.watch']!({ room: roomId } as never) as Screen).room!
  expect(afterBoot.status).toBe('stalled')
  await currentPart.handlers!['conference-room.control']!({ room: roomId, action: { type: 'guide', text: 'Continue now.' } } as never)
  expect((await waitRoom(r => r.status === 'completed')).status).toBe('completed')
})

test('a completed tool room missing its after-report kicks off delegateReport once when the coordinator opens', async () => {
  const root = mkdtempSync(join(tmpdir(), 'conference-report-resume-'))
  cleanup.push(() => rmSync(root, { recursive: true, force: true }))
  const delegated: ConferenceReportBrief[] = []
  let hasReport = false
  const makeAgents = (): ConferenceAgents => ({
    list: () => members, subscribe: () => () => {},
    send: async () => ({ status: 'completed', text: 'Done.' }),
    facilitate: async () => ({ model: 'high', effort: 'high', text: JSON.stringify(agenda) }),
    delegateReport: async brief => { delegated.push(brief); hasReport = true },
    hasReport: async () => hasReport,
  })
  // Seed one completed tool room in rooms.sqlite without a persisted report job.
  const folder = join(root, 'integrations', 'conference-room')
  const { mkdirSync } = await import('node:fs')
  mkdirSync(folder, { recursive: true })
  const j = new Journal(join(folder, 'rooms.sqlite'))
  const seeded = j.create({ ...input, web: true, tools: true }, members.map((m, i) => ({ ...m, ...input.invites[i]! })))
  for (const id of ids) j.agent(seeded.id, id, { type: 'join', opening: 'Ready ' + id, concerns: ['C ' + id] })
  j.system(seeded.id, { type: 'facilitator_organize', topics: agenda.topics.map(({ covers, ...t }) => ({ ...t, concerns: covers })) })
  for (const [idx, topic] of agenda.topics.entries()) {
    const tid = `T${idx + 1}`, pid = `P${idx + 1}`
    j.agent(seeded.id, topic.owner, { type: 'propose', topic: tid, text: `Adopt plan ${tid}`, rationale: 'Solid', evidence: [] })
    j.system(seeded.id, { type: 'facilitator_call_vote', motion: pid, text: 'Vote' })
    for (const id of ids) j.agent(seeded.id, id, { type: 'vote', motion: pid, yes: true, reason: 'Yes' })
  }
  j.system(seeded.id, { type: 'facilitator_report', report: 'All settled.' })
  j.close()

  const part1 = await host({
    id: manifest.id, live: true, options: {}, changed() {}, connected: () => true, log() {}, hobkin: () => { throw Error('Not used') },
    dataRoot: () => root, snapshotWork: () => undefined, startWorkflow: async () => { throw Error('Not used') }, conferenceAgents: makeAgents,
  })
  part1.state?.()
  await new Promise(resolve => setTimeout(resolve, 25))
  expect(delegated).toHaveLength(1)
  expect(delegated[0]!.room).toBe(seeded.id)
  expect(delegated[0]!.reviewed).toContain('Adopt plan T1')
  await part1.close?.()

  // Second boot sees hasReport === true and does NOT delegate again.
  const part2 = await host({
    id: manifest.id, live: true, options: {}, changed() {}, connected: () => true, log() {}, hobkin: () => { throw Error('Not used') },
    dataRoot: () => root, snapshotWork: () => undefined, startWorkflow: async () => { throw Error('Not used') }, conferenceAgents: makeAgents,
  })
  part2.state?.()
  await new Promise(resolve => setTimeout(resolve, 25))
  expect(delegated).toHaveLength(1)
  await part2.close?.()
})
