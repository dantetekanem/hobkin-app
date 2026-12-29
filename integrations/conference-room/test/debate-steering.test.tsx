import { afterEach, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ConferenceAgents, ConferenceMember, ConferenceTurnResult, HostPart } from '#host/integration-contract.ts'
import { mountView } from '../../../ui/test/view-draws.ts'
import { proposalLabels, type CreateRoom, type Entry, type Room, type Screen } from '../contract.ts'
import {
  DEBATE_PRESETS,
  DEFAULT_DEBATE_CONFIG,
  detectPreset,
  mergeDebateConfig,
  normalizeDebateConfig,
  passesVote,
  presetConfig,
  type DebateConfig,
  type UpdateSettingsArgs,
} from '../debate-config.ts'
import host from '../host.ts'
import manifest from '../integration.ts'
import { buildSummaryFeed, deterministicRightNow } from '../live-summary-model.ts'
import { ConferenceSettingsStore } from '../settings.ts'
import { CreateConference } from '../window/CreateRoom.tsx'
import { RoomView } from '../window/RoomView.tsx'
import { ConferenceSettingsPanel } from '../window/SettingsPanel.tsx'

const ids = ['a1111111', 'b2222222', 'c3333333', 'd4444444'] as const
const [cost, law, maps, plan] = ids
const baseMembers: ConferenceMember[] = ids.map((id, i) => ({
  id, name: ['Cost', 'Law', 'Maps', 'Plan'][i]!, project: '', engine: 'pi',
  model: 'test', effort: 'high', state: 'waiting', percent: 20, turns: 2,
}))

interface Turn { id: string; label: string; prompt: string; signal: AbortSignal }
interface World {
  root: string
  part: HostPart
  room: string
  turns: Turn[]
  helper: { task: string; prompt: string }[]
  call(id: string, name: string, args?: object): Promise<string>
  read(): Promise<Room>
  until(check: (room: Room) => boolean): Promise<Room>
  screen(): Promise<Screen>
  control(action: unknown): Promise<unknown>
}

const cleanup: (() => unknown)[] = []
afterEach(async () => { while (cleanup.length) await cleanup.pop()!() })

async function startMeeting(opts: {
  members?: ConferenceMember[]
  debate?: CreateRoom['debate']
  initialSettings?: UpdateSettingsArgs
  turn?(turn: Turn, world: World): unknown
  facilitate?(task: 'agenda' | 'moderate', prompt: string, count: number): string | undefined
} = {}): Promise<World> {
  const root = mkdtempSync(join(tmpdir(), 'conference-steering-'))
  const panel = opts.members ?? baseMembers
  const turns: Turn[] = []
  const helper: World['helper'] = []
  const agents: ConferenceAgents = {
    list: () => panel,
    subscribe: () => () => {},
    send: async (id, { label, prompt, signal, room }) => {
      world.room = room
      const turn = { id, label, prompt, signal }
      turns.push(turn)
      const answer = opts.turn ? await opts.turn(turn, world) : 'default'
      if (answer === 'default') await defaultPlay(turn, world)
      return { status: 'completed', text: 'Done.', ...(typeof answer === 'object' && answer as Partial<ConferenceTurnResult>) }
    },
    facilitate: async ({ prompt }) => {
      const task = prompt.includes('Build the agenda') ? 'agenda' : 'moderate'
      const count = helper.filter(h => h.task === task).length
      const custom = opts.facilitate?.(task, prompt, count)
      helper.push({ task, prompt })
      if (custom !== undefined) return { model: 'high', effort: 'high', text: custom }
      if (task === 'agenda') {
        return {
          model: 'high', effort: 'high',
          text: JSON.stringify({
            topics: [
              { title: 'Architecture', owner: panel[0]!.id, summary: 'Pick the core design.', covers: ['G1', 'C1'] },
              { title: 'Rollout', owner: panel[1]!.id, summary: 'Pick the rollout.', covers: ['G2', 'C2'] },
              { title: 'Metrics', owner: panel[2]!.id, summary: 'Pick success metrics.', covers: ['G3', 'C3'] },
            ],
          }),
        }
      }
      return { model: 'high', effort: 'high', text: '{"action":"call_vote","note":"Ready to vote."}' }
    },
    delegateReport: async () => {},
  }
  const part = await host({
    id: manifest.id, live: true, options: {}, changed() {}, connected: () => true, log() {},
    hobkin: () => { throw Error('Not used') },
    dataRoot: () => root, snapshotWork: () => undefined,
    startWorkflow: async () => { throw Error('Not used') },
    conferenceAgents: () => agents,
  })
  cleanup.push(async () => { await part.close?.(); rmSync(root, { recursive: true, force: true }) })
  if (opts.initialSettings) {
    await part.handlers!['conference-room.update-settings']!(opts.initialSettings as never)
  }
  let clock = 0
  const screen = (version?: string) => part.handlers!['conference-room.watch']!({ room: world.room, version } as never) as Promise<Screen>
  const world: World = {
    root, part, room: '', turns, helper, screen,
    call: async (id, name, args = {}) => {
      const tool = part.tools!.find(t => t.name === name)!
      const res = await tool.execute({ room: world.room, ...args }, { agent: `hobkin:${id}:${++clock}`, id: `call-${clock}` })
      return typeof res === 'string' ? res : res.text
    },
    read: async () => (await screen()).room!,
    until: async check => {
      let s = await screen()
      while (!check(s.room!)) s = await screen(s.version)
      return s.room!
    },
    control: async action => part.handlers!['conference-room.control']!({ room: world.room, action } as never),
  }
  const createArgs: CreateRoom = {
    title: 'Design Debate', goal: 'Pick the sharpest plan', project: '', minutes: 60, web: false,
    outputs: ['Architecture', 'Rollout', 'Metrics'],
    ...(opts.debate ? { debate: opts.debate } : {}),
    invites: panel.map(m => ({ id: m.id, role: `role-${m.name}`, agenda: `agenda-${m.name}` })),
  }
  world.room = await (part.handlers!['conference-room.create']!(createArgs as never) as Promise<string>)
  return world
}

const delivery = { kind: 'decision', answer: 'Use the event queue', who: 'Release lead', when: 'Before rollout', check: 'Peak load test', fallback: 'Hold rollout' } as const
async function defaultPlay({ id, label }: Turn, world: World) {
  if (label.startsWith('Join')) {
    await world.call(id, 'join', { opening: `Opening from ${id}`, concerns: [`Concern from ${id}`] })
    return
  }
  const view = JSON.parse(await world.call(id, 'read')) as { currentTopic: string; proposal?: { id: string } }
  if (label.startsWith('Propose') || label.startsWith('Counter-propose')) {
    await world.call(id, 'propose', {
      topic: view.currentTopic, delivery,
      text: `${label.startsWith('Counter') ? 'Alternative' : 'Decision'} on ${view.currentTopic}`,
      rationale: `Tradeoff for ${label}`,
      ...(label.startsWith('Counter') ? { counter: true } : {}),
    })
  } else if (label.startsWith('Challenge') || label.startsWith('Discuss') || label.startsWith('Counter-proposal')) {
    await world.call(id, 'say', { topic: view.currentTopic, motion: view.proposal!.id, text: `${id} weighs in on ${view.proposal!.id}`, stance: 'support' })
  } else if (label.startsWith('Answer')) {
    await world.call(id, 'say', { topic: view.currentTopic, motion: view.proposal!.id, text: `${id} defends ${view.proposal!.id}`, stance: 'support' })
  } else if (label.startsWith('Vote')) {
    await world.call(id, 'vote', { motion: view.proposal!.id, yes: true, reason: `${id} votes yes` })
  }
}

test('debate-config presets, strict validation, lenient normalization, and voting thresholds', () => {
  expect(DEFAULT_DEBATE_CONFIG).toEqual(DEBATE_PRESETS['strong-opinions'])
  expect(detectPreset(DEBATE_PRESETS.collaborative)).toBe('collaborative')
  expect(detectPreset(DEBATE_PRESETS['strong-opinions'])).toBe('strong-opinions')
  expect(detectPreset(DEBATE_PRESETS.adversarial)).toBe('adversarial')
  expect(detectPreset(presetConfig('strong-opinions', 'Ship fast'))).toBe('strong-opinions')
  expect(detectPreset({ ...DEBATE_PRESETS['strong-opinions'], discussionRounds: 4 })).toBe('custom')

  expect(() => mergeDebateConfig(DEFAULT_DEBATE_CONFIG, { discussionRounds: 5 })).toThrow(/between 0 and 4/)
  expect(() => mergeDebateConfig(DEFAULT_DEBATE_CONFIG, { maxRevisions: 0 })).toThrow(/between 1 and 3/)
  expect(() => mergeDebateConfig(DEFAULT_DEBATE_CONFIG, { steeringNote: 'x'.repeat(1001) })).toThrow(/at most 1000/)
  expect(normalizeDebateConfig({ posture: 'bogus', discussionRounds: 99, votingThreshold: 'majority' })).toEqual({
    ...DEFAULT_DEBATE_CONFIG,
    votingThreshold: 'majority',
  })

  // Majority (>50%): 2/3, 3/4, 3/5, 4/6 pass; ties fail.
  expect([passesVote(2, 3, 'majority'), passesVote(1, 3, 'majority')]).toEqual([true, false])
  expect([passesVote(3, 4, 'majority'), passesVote(2, 4, 'majority')]).toEqual([true, false])
  expect([passesVote(3, 5, 'majority'), passesVote(2, 5, 'majority')]).toEqual([true, false])
  // Supermajority (>=2/3): 3/5 fails, 4/5 passes.
  expect([passesVote(3, 5, 'supermajority'), passesVote(4, 5, 'supermajority')]).toEqual([false, true])
  // Unanimous: 3/4 fails, 4/4 passes.
  expect([passesVote(3, 4, 'unanimous'), passesVote(4, 4, 'unanimous')]).toEqual([false, true])
})

test('ConferenceSettingsStore persists atomically at 0o600, quarantines corrupt JSON, and flows into new rooms', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'conf-settings-store-'))
  cleanup.push(() => rmSync(folder, { recursive: true, force: true }))
  const path = join(folder, 'settings.json')

  const first = new ConferenceSettingsStore(path)
  expect(first.get()).toEqual(DEFAULT_DEBATE_CONFIG)
  const updated = first.update({ preset: 'adversarial', debate: { steeringNote: 'Prefer simple reversible designs.' } })
  expect(updated).toEqual({ ...DEBATE_PRESETS.adversarial, steeringNote: 'Prefer simple reversible designs.' })
  expect(statSync(path).mode & 0o777).toBe(0o600)

  const reloaded = new ConferenceSettingsStore(path)
  expect(reloaded.get()).toEqual(updated)
  expect(reloaded.update({ reset: true })).toEqual(DEFAULT_DEBATE_CONFIG)

  writeFileSync(path, '{corrupt json')
  const recovered = new ConferenceSettingsStore(path)
  expect(recovered.get()).toEqual(DEFAULT_DEBATE_CONFIG)
  expect(existsSync(path)).toBe(false)
  expect(readFileSync(`${path}.unreadable`, 'utf8')).toBe('{corrupt json')

  // Host commands expose settings with privateWindow: true and merge defaults + per-room overrides.
  const world = await startMeeting({
    initialSettings: { preset: 'adversarial', debate: { steeringNote: 'Challenge scope creep.' } },
    debate: { discussionRounds: 1 },
  })
  const room = await world.until(r => r.status === 'completed')
  expect(room.debate).toEqual({
    ...DEBATE_PRESETS.adversarial,
    discussionRounds: 1,
    steeringNote: 'Challenge scope creep.',
  })
  // Saved settings stayed intact (not mutated by per-room override).
  const saved = await world.part.handlers!['conference-room.settings']!({} as never) as DebateConfig
  expect(saved.discussionRounds).toBe(DEBATE_PRESETS.adversarial.discussionRounds)
  expect(world.turns.some(t => t.prompt.includes('Challenge scope creep.'))).toBe(true)
  expect(world.helper.some(h => h.prompt.includes('Challenge scope creep.'))).toBe(true)
})

test('Strong opinions + loosely held: challenge stance keeps floor open, author defends without auto-closing, and peers engage sequentially with replyTo and concede', async () => {
  let lawChallengeEntryId = ''
  const world = await startMeeting({
    debate: { ...DEBATE_PRESETS['strong-opinions'], rubberStampCheck: 'off' },
    async turn(turn, w) {
      const { id, label, prompt } = turn
      if (label.startsWith('Join')) return 'default'
      const view = JSON.parse(await w.call(id, 'read')) as { currentTopic: string; proposal?: { id: string }; messages: { id: string; by: string; stance?: string }[] }
      if (view.currentTopic !== 'T1') return 'default'

      if (label.startsWith('Challenge') && id === law) {
        expect(prompt).toContain('Strong opinions, loosely held')
        expect(prompt).toContain('Disagree and commit')
        // Challenge without setting objection: true (my own lane is fine, but the thesis is wrong!).
        await w.call(id, 'say', { topic: 'T1', motion: view.proposal!.id, text: 'Cost is wrong to optimize latency over simplicity here.', stance: 'challenge' })
        const roomNow = await w.read()
        lawChallengeEntryId = roomNow.entries.findLast(e => e.by === law && e.kind === 'say')!.id
        return
      }
      if (label.startsWith('Answer') && id === cost) {
        // Author defends firmly instead of folding!
        await w.call(id, 'say', { topic: 'T1', motion: view.proposal!.id, text: 'Simplicity fails under peak load; the 12ms budget is real.', stance: 'support' })
        return
      }
      if (label.startsWith('Discuss')) {
        if (id === law) {
          await w.call(id, 'say', { topic: 'T1', motion: view.proposal!.id, replyTo: lawChallengeEntryId, text: 'Peak load data changes the tradeoff; I concede on latency.', stance: 'concede' })
          return
        }
        if (id === maps) {
          // Sequential floor: Maps immediately sees Law's concession in its prompt!
          expect(prompt).toContain('Peak load data changes the tradeoff; I concede on latency.')
          const lawConcede = (await w.read()).entries.findLast(e => e.by === law && e.stance === 'concede')!
          await w.call(id, 'say', { topic: 'T1', motion: view.proposal!.id, replyTo: lawConcede.id, text: 'Agreed with Law’s update; let us vote.', stance: 'support' })
          return
        }
      }
      return 'default'
    },
    facilitate(task, prompt, count) {
      if (task !== 'moderate') return undefined
      if (!prompt.includes('"topic": "Architecture"')) return '{"action":"call_vote","note":"No open tension."}'
      if (count === 0) return '{"action":"author_respond","note":"Cost, answer Law’s challenge on simplicity vs latency."}'
      if (count === 1) return JSON.stringify({ action: 'open_floor', speakers: [law, maps], note: 'Law and Maps, respond to Cost’s latency defense.' })
      return '{"action":"call_vote","note":"Law conceded on peak load. Voting is open."}'
    },
  })

  const room = await world.until(r => r.status === 'completed')
  expect(room.motions.filter(m => m.topic === 'T1')).toHaveLength(1) // Author defended and won without folding!
  expect(room.entries.some(e => e.kind === 'say' && e.by === law && e.stance === 'challenge' && !e.objection)).toBe(true)
  expect(room.entries.some(e => e.kind === 'say' && e.by === law && e.stance === 'concede')).toBe(true)
  expect(room.entries.some(e => e.kind === 'floor' && e.by === 'facilitator' && e.floorKind === 'clash')).toBe(true)
  const discussTurns = world.turns.filter(t => t.label === 'Discuss: Architecture')
  expect(discussTurns.map(t => t.id)).toEqual([law, maps])
})

test('anti-rubber-stamp: always forces a rotating pressure-test floor turn when pass 1 has no objections', async () => {
  const world = await startMeeting({
    debate: {
      ...DEBATE_PRESETS['strong-opinions'],
      rubberStampCheck: 'always',
      discussionRounds: 1,
      facilitatorActivism: 'light',
    },
  })
  const room = await world.until(r => r.status === 'completed')
  const rubberFloors = room.entries.filter(e => e.kind === 'floor' && e.floorKind === 'rubber-stamp')
  expect(rubberFloors).toHaveLength(3) // One forced pressure-test on each of the 3 unanimous topics
  expect(rubberFloors[0]!.speakers).toEqual([law]) // Rotating challenger right after Cost (T1 owner)
  expect(world.turns.filter(t => t.label.startsWith('Discuss:'))).toHaveLength(3)
})

test('counter-proposals on rejection: rejected P1 reopens once for the dissenter, and a second rejection closes without looping', async () => {
  const world = await startMeeting({
    debate: {
      ...DEBATE_PRESETS['strong-opinions'],
      discussionRounds: 0,
      counterProposals: 'on-rejection',
      rubberStampCheck: 'off',
      facilitatorActivism: 'light',
    },
    async turn({ id, label }, w) {
      if (label.startsWith('Join')) return 'default'
      const view = JSON.parse(await w.call(id, 'read')) as { currentTopic: string; proposal?: { id: string } }
      // T1: P1 rejected -> Maps moves Counter-proposal P2 -> P2 approved!
      if (view.currentTopic === 'T1' && label.startsWith('Vote') && view.proposal!.id === 'P1') {
        await w.call(id, 'vote', { motion: 'P1', yes: id === cost, reason: id === cost ? 'Yes' : 'Prefer alternative' })
        return
      }
      // T2: P3 rejected -> counter-proposal P4 ALSO rejected -> topic stays rejected (no third motion!).
      if (view.currentTopic === 'T2' && label.startsWith('Vote')) {
        await w.call(id, 'vote', { motion: view.proposal!.id, yes: false, reason: 'Still no.' })
        return
      }
      return 'default'
    },
  })

  const room = await world.until(r => r.status === 'completed')
  const t1Motions = room.motions.filter(m => m.topic === 'T1')
  expect(t1Motions.map(m => [m.id, m.kind ?? 'proposal', m.status, m.author])).toEqual([
    ['P1', 'proposal', 'rejected', cost],
    ['P2', 'counter', 'approved', law],
  ])
  expect(proposalLabels(room.motions).get('P2')).toBe('Counter-proposal 2')
  const trace = room.report!.split('Reasons and sources')[1]!.split('**T2')[0]!
  expect(trace).toContain(t1Motions[1]!.rationale)
  expect(trace).not.toContain(t1Motions[0]!.rationale)
  const t2Motions = room.motions.filter(m => m.topic === 'T2')
  expect(t2Motions.map(m => [m.kind ?? 'proposal', m.status])).toEqual([
    ['proposal', 'rejected'],
    ['counter', 'rejected'],
  ])
  expect(room.topics?.map(t => [t.id, t.status, Boolean(t.counterUsed)])).toEqual([
    ['T1', 'decided', true],
    ['T2', 'rejected', true],
    ['T3', 'decided', false],
  ])
})

test('open counter-proposals (Adversarial): Facilitator invites a competing pitch before voting, and that challenger moves it if P1 fails', async () => {
  const world = await startMeeting({
    debate: {
      ...DEBATE_PRESETS.adversarial,
      discussionRounds: 2,
      rubberStampCheck: 'off',
    },
    async turn({ id, label }, w) {
      if (label.startsWith('Join')) return 'default'
      const view = JSON.parse(await w.call(id, 'read')) as { currentTopic: string; proposal?: { id: string } }
      if (view.currentTopic !== 'T1') return 'default'
      if (label.startsWith('Challenge') && id === maps) {
        await w.call(id, 'say', { topic: 'T1', motion: view.proposal!.id, text: 'I have a better alternative architecture.', stance: 'object' })
        return
      }
      if (label.startsWith('Counter-proposal:') && id === maps) {
        await w.call(id, 'say', { topic: 'T1', motion: view.proposal!.id, text: 'Competing proposal: event-driven queue instead of polling.', stance: 'challenge' })
        return
      }
      if (label.startsWith('Vote') && view.proposal!.id === 'P1') {
        await w.call(id, 'vote', { motion: 'P1', yes: id === cost, reason: id === cost ? 'Stand by P1' : 'Prefer Maps’s queue.' })
        return
      }
      return 'default'
    },
    facilitate(task, prompt, count) {
      if (task !== 'moderate') return undefined
      if (!prompt.includes('"topic": "Architecture"')) return '{"action":"call_vote","note":"Vote now."}'
      if (count === 0) return JSON.stringify({ action: 'invite_counter', speaker: maps, note: 'Maps, present your competing architecture before voting.' })
      return '{"action":"call_vote","note":"Both options are clear. Voting on P1."}'
    },
  })

  const room = await world.until(r => r.status === 'completed')
  expect(room.entries.some(e => e.kind === 'floor' && e.floorKind === 'counter-pitch' && e.speakers?.[0] === maps)).toBe(true)
  const counterMotion = room.motions.find(m => m.topic === 'T1' && m.kind === 'counter')
  expect(counterMotion).toMatchObject({ author: maps, status: 'approved' })
})

test('journal enforces maxRevisions cap, stance invariants, and votingThreshold (majority vs unanimous)', async () => {
  // 1. 5-agent majority threshold: 3 yes / 2 no passes (would fail 2/3 supermajority!).
  const five: ConferenceMember[] = [
    ...baseMembers,
    { id: 'e5555555', name: 'Ops', project: '', engine: 'pi', model: 'test', effort: 'high', state: 'waiting', percent: 10, turns: 1 },
  ]
  const majWorld = await startMeeting({
    members: five,
    debate: { ...DEBATE_PRESETS.collaborative, discussionRounds: 0, votingThreshold: 'majority' },
    async turn({ id, label }, w) {
      if (label.startsWith('Vote')) {
        const view = JSON.parse(await w.call(id, 'read')) as { proposal: { id: string } }
        const yes = id === cost || id === law || id === maps
        await w.call(id, 'vote', { motion: view.proposal.id, yes, reason: yes ? 'Support' : 'Principled dissent' })
        return
      }
      return 'default'
    },
  })
  const majRoom = await majWorld.until(r => r.status === 'completed')
  expect(majRoom.topics?.every(t => t.status === 'decided')).toBe(true)
  expect(majRoom.motions[0]!.votes.filter(v => v.yes)).toHaveLength(3)

  // 2. Unanimous threshold rejects 3/4 yes, and stance/revision bounds throw clean errors.
  let checkedBounds = false
  const unanWorld = await startMeeting({
    debate: { ...DEBATE_PRESETS.collaborative, discussionRounds: 0, maxRevisions: 1, votingThreshold: 'unanimous' },
    async turn({ id, label }, w) {
      if (label.startsWith('Challenge') && id === law && !checkedBounds) {
        checkedBounds = true
        const view = JSON.parse(await w.call(id, 'read')) as { proposal: { id: string } }
        await expect(w.call(id, 'say', { motion: view.proposal.id, text: 'Bad combo', stance: 'concede', objection: true })).rejects.toThrow(/Cannot object/)
        await expect(w.call(id, 'propose', { topic: 'T1', text: 'Premature counter', rationale: 'Wait', counter: true })).rejects.toThrow(/conference_room_say/)
        // Author revises once (allowed), second revision hits maxRevisions: 1.
        await w.call(cost, 'propose', { topic: 'T1', delivery, text: 'Revision 1', rationale: 'Refined', revises: view.proposal.id })
        const after = JSON.parse(await w.call(id, 'read')) as { proposal: { id: string } }
        await expect(w.call(cost, 'propose', { topic: 'T1', text: 'Revision 2', rationale: 'Too many', revises: after.proposal.id })).rejects.toThrow(/Revision limit reached/)
      }
      if (label.startsWith('Vote')) {
        const view = JSON.parse(await w.call(id, 'read')) as { proposal: { id: string } }
        await w.call(id, 'vote', { motion: view.proposal.id, yes: id !== plan, reason: id !== plan ? 'Yes' : 'Holdout' })
        return
      }
      return 'default'
    },
  })
  const unanRoom = await unanWorld.until(r => r.status === 'completed')
  expect(checkedBounds).toBe(true)
  expect(unanRoom.topics?.every(t => t.status === 'rejected')).toBe(true)
})

test('pause and resume mid-floor-round continues with only remaining speakers', async () => {
  let mapsFailures = 0
  const world = await startMeeting({
    debate: { ...DEBATE_PRESETS['strong-opinions'], rubberStampCheck: 'off', counterProposals: 'off' },
    async turn({ id, label }, w) {
      if (label.startsWith('Join')) return 'default'
      const view = JSON.parse(await w.call(id, 'read')) as { currentTopic: string; proposal?: { id: string } }
      if (view.currentTopic === 'T1' && label.startsWith('Challenge') && id === law) {
        await w.call(id, 'say', { topic: 'T1', motion: view.proposal!.id, text: 'Disagree on T1.', stance: 'challenge' })
        return
      }
      if (label.startsWith('Discuss: Architecture') && id === maps && mapsFailures < 2) {
        mapsFailures++
        throw Error('Transient model failure')
      }
      return 'default'
    },
    facilitate(task, prompt, count) {
      if (task !== 'moderate') return undefined
      if (!prompt.includes('"topic": "Architecture"')) return '{"action":"call_vote","note":"Vote."}'
      if (count === 0) return JSON.stringify({ action: 'open_floor', speakers: [law, maps], note: 'Law and Maps, discuss.' })
      return '{"action":"call_vote","note":"Done."}'
    },
  })
  const paused = await world.until(r => r.status === 'stalled')
  expect(paused.entries.filter(e => e.kind === 'floor')).toHaveLength(1)
  expect(paused.entries.at(-1)?.text).toContain('Maps could not join the discussion')
  // Law spoke before Maps failed; resuming must not ask Law to repeat the same floor round.
  await world.control({ type: 'guide', text: 'Continue.' })
  await world.until(r => r.status === 'completed')
  expect(world.turns.filter(t => t.label.startsWith('Discuss: Architecture') && t.id === law)).toHaveLength(1)
  expect(world.turns.filter(t => t.label.startsWith('Discuss: Architecture') && t.id === maps)).toHaveLength(3)
})

test('ConferenceSettingsPanel loads defaults, switches presets, tunes knobs to Custom, saves steering note, and resets', async () => {
  const hadWindow = Object.hasOwn(globalThis, 'window')
  let state: DebateConfig = { ...DEFAULT_DEBATE_CONFIG }
  const calls: UpdateSettingsArgs[] = []
  const view = await mountView(() => createElement(ConferenceSettingsPanel, {
    connected: true,
    load: async () => ({ ...state }),
    save: async args => {
      calls.push(args)
      if (args.reset) state = { ...DEFAULT_DEBATE_CONFIG }
      else if (args.preset) state = mergeDebateConfig(presetConfig(args.preset, state.steeringNote), args.debate)
      else state = mergeDebateConfig(state, args.debate)
      return { ...state }
    },
  }), true)

  try {
    // Allow initial async load effect to settle.
    await view.change(() => {})
    expect(view.container.textContent).toContain('Debate defaults')
    expect(view.container.textContent).toContain('Strong opinions')

    const radio = (group: string, label: string) => {
      const el = view.container.querySelector(`[role="radiogroup"][aria-label="${group}"]`)!
      const btn = el.querySelectorAll('button').find(b => b.textContent === label)
      if (!btn) throw Error(`Missing radio ${group} -> ${label}`)
      return btn
    }

    await view.change(() => radio('Conference debate preset', 'Adversarial').click())
    expect(calls.at(-1)).toEqual({ preset: 'adversarial' })
    expect(state.counterProposals).toBe('open')

    await view.change(() => radio('Voting rule', 'Unanimous').click())
    expect(calls.at(-1)).toEqual({ debate: { votingThreshold: 'unanimous' } })
    expect(view.container.textContent).toContain('Custom')

    const noteArea = view.container.querySelector('textarea#cr-default-steering-note')!
    await view.change(() => {
      const props = Object.entries(noteArea).find(([name]) => name.startsWith('__reactProps$'))?.[1] as { onChange?: (event: object) => void }
      props.onChange?.({ currentTarget: { value: 'Prioritize shipping speed.' } })
    })
    const saveBtn = view.container.querySelectorAll('button').find(b => b.textContent === 'Save note')!
    await view.change(() => saveBtn.click())
    expect(calls.at(-1)).toEqual({ debate: { steeringNote: 'Prioritize shipping speed.' } })

    const resetBtn = view.container.querySelectorAll('button').find(b => b.textContent?.includes('Reset defaults'))!
    await view.change(() => resetBtn.click())
    expect(calls.at(-1)).toEqual({ reset: true })
    expect(state).toEqual(DEFAULT_DEBATE_CONFIG)
  } finally {
    await view.unmount()
    if (!hadWindow) Reflect.deleteProperty(globalThis, 'window')
  }
})

test('CreateConference pre-fills from Settings defaults and sends tuned debate overrides when modified', async () => {
  const hadWindow = Object.hasOwn(globalThis, 'window')
  const sent: CreateRoom[] = []
  const defaults: DebateConfig = { ...DEBATE_PRESETS.adversarial, steeringNote: 'Check latency.' }
  const view = await mountView(() => createElement(CreateConference, {
    agents: baseMembers.map(({ id, name, project, engine, model, effort, percent }) => ({ id, name, project, engine, model, effort, percent })),
    defaults,
    back: () => {},
    connected: true,
    submit: async input => { sent.push(input) },
  }), true)

  const write = (el: object | null, value: string) => view.change(() => {
    const props = Object.entries(el ?? {}).find(([name]) => name.startsWith('__reactProps$'))?.[1] as { onChange?: (event: object) => void }
    props.onChange?.({ currentTarget: { value } })
  })

  try {
    expect(view.container.textContent).toContain('3 floor rounds')
    expect(view.container.textContent).toContain('Majority vote')

    const titleInput = view.container.querySelectorAll('label').find(l => l.textContent.includes('Title'))!.querySelector('input')!
    const goalArea = view.container.querySelectorAll('label').find(l => l.textContent.includes('Goal'))!.querySelector('textarea')!
    await write(titleInput, 'API design')
    await write(goalArea, 'Choose protocol')
    for (const name of ['Cost', 'Law', 'Maps']) {
      const box = view.container.querySelectorAll('label').find(l => l.textContent.includes(name))!.querySelector('input')!
      await view.change(() => box.click())
      await write(view.container.querySelector(`input[aria-label="${name} role"]`), 'Specialist')
      await write(view.container.querySelector(`textarea[aria-label="${name} agenda"]`), 'Inspect')
    }

    // Override floor rounds from 3 -> 4 (marks debate touched -> sends explicit debate payload).
    const roundsGroup = view.container.querySelector('[role="radiogroup"][aria-label="Floor rounds per topic"]')!
    await view.change(() => roundsGroup.querySelectorAll('button').find(b => b.textContent === '4')!.click())
    expect(view.container.textContent).toContain('Custom')

    const startBtn = view.container.querySelectorAll('button').find(b => b.textContent?.includes('Start conference'))!
    await view.change(() => startBtn.click())
    expect(sent).toHaveLength(1)
    expect(sent[0]!.debate).toMatchObject({ posture: 'adversarial', discussionRounds: 4, steeringNote: 'Check latency.' })
  } finally {
    await view.unmount()
    if (!hadWindow) Reflect.deleteProperty(globalThis, 'window')
  }
})

test('RoomView and live-summary-model surface debate posture, voting rule, stances, and floor rounds', () => {
  const entries: Entry[] = [
    { id: 'e1', at: 1, by: cost, kind: 'propose', topic: 'T1', motion: 'P1', text: 'Ship v1' },
    { id: 'e2', at: 2, by: law, kind: 'say', topic: 'T1', motion: 'P1', stance: 'challenge', text: 'Cache misses will spike.' },
    { id: 'e3', at: 3, by: 'facilitator', kind: 'floor', topic: 'T1', motion: 'P1', speakers: [cost, law], floorKind: 'clash', text: 'Cost and Law, settle cache behavior.' },
    { id: 'e4', at: 4, by: law, kind: 'say', topic: 'T1', motion: 'P1', replyTo: 'e1', stance: 'concede', text: 'Benchmark convinced me.' },
  ]
  const room: Room = {
    id: 'r1', revision: 4, title: 'Cache review', project: '', goal: 'Decide cache strategy', web: true, tools: true,
    createdAt: 1, minutes: 60, deadline: Date.now() + 60_000, status: 'live',
    debate: DEBATE_PRESETS['strong-opinions'],
    members: baseMembers.slice(0, 3).map(m => ({ ...m, role: 'Spec', agenda: 'Check', status: 'joined' as const })),
    topics: [{ id: 'T1', title: 'Cache', owner: cost, concerns: ['C1'], status: 'open' }],
    motions: [{ id: 'P1', version: 1, parents: [], author: cost, topic: 'T1', text: 'Ship v1', rationale: 'Fast', evidence: [], challenger: '', status: 'open', votes: [] }],
    entries, notebook: [], done: [],
  }
  const feed = buildSummaryFeed(room)
  expect(feed.map(item => [item.kind, item.tag, item.tagTone])).toEqual([
    ['propose', 'Proposal 1', 'accent'],
    ['say', 'Challenge', 'warn'],
    ['floor', 'Floor', 'accent'],
    ['say', 'Conceded', 'ok'],
  ])
  expect(deterministicRightNow(room).text).toContain('1 challenge')

  const html = renderToStaticMarkup(createElement(RoomView, { room, connected: true, back: () => {} }))
  expect(html).toContain('Strong opinions · 2/3 vote')
  expect(html).toContain('data-stance="challenge"')
  expect(html).toContain('data-stance="concede"')
  expect(html).toContain('Floor')
})
