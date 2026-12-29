import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
// @ts-expect-error Hobkin CLI modules are plain ESM without .d.ts declarations
import { initialize } from '../../../packages/hobkin/src/cli/config.mjs'
// @ts-expect-error Hobkin CLI modules are plain ESM without .d.ts declarations
import { HobkinApplication } from '../../../packages/hobkin/src/cli/application.mjs'
// @ts-expect-error Hobkin CLI modules are plain ESM without .d.ts declarations
import { readReport } from '../../../packages/hobkin/src/cli/reports.mjs'
// @ts-expect-error Hobkin test helpers are plain ESM without .d.ts declarations
import { removeAfterTests } from '../../../packages/hobkin/test/helpers/fixture-home.mjs'
// @ts-expect-error Hobkin test helpers are plain ESM without .d.ts declarations
import { fakePi } from '../../../packages/hobkin/test/helpers/pi-session.mjs'
import type { ConferenceAgents, ConferenceMember, ConferenceReportBrief, ConferenceTurnResult, HostPart } from '#host/integration-contract.ts'
import { counted, type CreateRoom, type OwnerAction, type Room, type Screen } from '../contract.ts'
import type { DebateConfigPatch } from '../debate-config.ts'
import { deliverableGaps, deliver, MAX_GUIDANCE_REOPENS } from '../deliberation.ts'
import hostFactory from '../host.ts'
import manifest from '../integration.ts'
import { Journal } from '../journal.ts'
import { afterReportBrief } from '../moderator.ts'
import { auditRoomReport, buildClosingSummaryFromRoom, formatWrittenReport } from '../report-synthesis.ts'
import { decisions } from '../window/agenda.ts'
import { RoomView } from '../window/RoomView.tsx'

const browserGlobals = { ResizeObserver: class { observe() {} disconnect() {} }, HTMLDetailsElement: class {} }
const priorDescriptors = Object.keys(browserGlobals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
beforeAll(() => {
  for (const [name, value] of Object.entries(browserGlobals)) Object.defineProperty(globalThis, name, { configurable: true, value })
})
afterAll(() => {
  for (const [name, value] of priorDescriptors) {
    if (value) Object.defineProperty(globalThis, name, value)
    else Reflect.deleteProperty(globalThis, name)
  }
})

const cleanup: (() => unknown)[] = []
afterEach(async () => { while (cleanup.length) await cleanup.pop()!() })

const panelIds = ['a1111111', 'b2222222', 'c3333333'] as const
const [advisorA, advisorB, advisorC] = panelIds
const panelMembers: ConferenceMember[] = panelIds.map((id, i) => ({
  id,
  name: ['Advisor A', 'Advisor B', 'Advisor C'][i]!,
  project: '',
  engine: 'pi',
  model: 'synthetic-model',
  effort: 'high',
  state: 'waiting',
  percent: 20,
  turns: 2,
}))

const lightPolicy: DebateConfigPatch = {
  posture: 'collaborative',
  discussionRounds: 0,
  maxRevisions: 1,
  counterProposals: 'off',
  rubberStampCheck: 'off',
  facilitatorActivism: 'light',
  votingThreshold: 'supermajority',
}

interface MockTurn { id: string; label: string; prompt: string; signal: AbortSignal }
interface MockWorld {
  part: HostPart
  room: string
  turns: MockTurn[]
  helper: { task: 'agenda' | 'moderate'; payload: Record<string, unknown> }[]
  briefs: ConferenceReportBrief[]
  call(id: string, name: string, args?: object): Promise<string>
  read(): Promise<Room>
  until(check: (room: Room) => boolean): Promise<Room>
  control(action: OwnerAction): Promise<unknown>
}

async function openMockRoom(opts: {
  title: string
  goal: string
  outputs?: string[]
  debate?: DebateConfigPatch
  agendaTopics?: { owner: string; format?: string; channel?: string; covers: string[] }[]
  turn?(turn: MockTurn, world: MockWorld): unknown
  facilitate?(task: 'agenda' | 'moderate', payload: Record<string, unknown>, count: number): string | undefined
}): Promise<MockWorld> {
  const root = mkdtempSync(join(tmpdir(), 'conference-reg-e2e-'))
  const turns: MockTurn[] = []
  const helper: MockWorld['helper'] = []
  const briefs: ConferenceReportBrief[] = []
  const agents: ConferenceAgents = {
    list: () => panelMembers,
    subscribe: () => () => {},
    send: async (id, { label, prompt, signal, room }) => {
      world.room = room
      const turn = { id, label, prompt, signal }
      turns.push(turn)
      const outcome = opts.turn ? await opts.turn(turn, world) : 'default'
      if (outcome === 'default') await standardTurn(turn, world)
      return { status: 'completed', text: 'Done.', ...(typeof outcome === 'object' && outcome as Partial<ConferenceTurnResult>) }
    },
    facilitate: async ({ prompt }) => {
      const task = prompt.startsWith('Build the agenda') ? 'agenda' : 'moderate'
      const payload = JSON.parse(prompt.slice(prompt.indexOf('\n\n{\n')).split('\n\nYour last answer')[0]!) as Record<string, unknown>
      const count = helper.filter(h => h.task === task).length
      const custom = opts.facilitate?.(task, payload, count)
      helper.push({ task, payload })
      if (custom !== undefined) return { model: 'high', effort: 'high', text: custom }
      if (task === 'agenda') {
        const topics = opts.agendaTopics ?? (opts.outputs ?? [opts.goal]).map((_, i) => ({
          owner: panelIds[i % panelIds.length]!,
          covers: [`G${i + 1}`, `C${i + 1}`],
        }))
        return { model: 'high', effort: 'high', text: JSON.stringify({ topics }) }
      }
      return { model: 'high', effort: 'high', text: '{"action":"call_vote","note":"Ready to vote."}' }
    },
    delegateReport: async brief => { briefs.push(brief) },
  }
  const part = await hostFactory({
    id: manifest.id,
    live: true,
    options: {},
    changed() {},
    connected: () => true,
    log() {},
    hobkin: () => { throw Error('Not used') },
    dataRoot: () => root,
    snapshotWork: () => undefined,
    startWorkflow: async () => { throw Error('Not used') },
    conferenceAgents: () => agents,
  })
  cleanup.push(async () => { await part.close?.(); rmSync(root, { recursive: true, force: true }) })
  let seq = 0
  const screen = (version?: string) => part.handlers!['conference-room.watch']!({ room: world.room, version } as never) as Promise<Screen>
  const world: MockWorld = {
    part,
    room: '',
    turns,
    helper,
    briefs,
    call: async (id, name, args = {}) => {
      const tool = part.tools!.find(t => t.name === name)!
      const res = await tool.execute({ room: world.room, ...args }, { agent: `hobkin:${id}:${++seq}`, id: `call-${seq}` })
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
    title: opts.title,
    goal: opts.goal,
    project: '',
    minutes: 60,
    web: false,
    reportOnly: true,
    ...(opts.outputs ? { outputs: opts.outputs } : {}),
    ...(opts.debate ? { debate: opts.debate } : {}),
    invites: panelIds.map((id, i) => ({ id, role: `Specialist ${i + 1}`, agenda: `Review perspective ${i + 1}` })),
  }
  world.room = await (part.handlers!['conference-room.create']!(createArgs as never) as Promise<string>)
  return world
}

const readRoomView = async (id: string, world: MockWorld) => JSON.parse(await world.call(id, 'read')) as {
  currentTopic?: string
  proposal?: { id: string; topic?: string }
  topics: { id: string; format?: string; channel?: string; exactWordingRequired?: boolean; adviceOnly?: boolean }[]
}

async function standardTurn({ id, label }: MockTurn, world: MockWorld) {
  if (label.startsWith('Join')) {
    await world.call(id, 'join', { opening: `Opening from ${id}`, concerns: [`Concern from ${id}`] })
    return
  }
  const view = await readRoomView(id, world)
  if (label.startsWith('Challenge') || label.startsWith('Discuss')) {
    await world.call(id, 'say', { topic: view.currentTopic, motion: view.proposal!.id, text: `${id} supports ${view.proposal!.id}`, stance: 'support' })
  } else if (label.startsWith('Answer')) {
    await world.call(id, 'say', { topic: view.currentTopic, motion: view.proposal!.id, text: `${id} defends ${view.proposal!.id}`, stance: 'support' })
  } else if (label.startsWith('Vote')) {
    await world.call(id, 'vote', { motion: view.proposal!.id, yes: true, reason: `${id} agrees` })
  }
}

describe('independent end-to-end Conference Room deliverable regression coverage', () => {
  test('full stack (HobkinApplication + ConferenceBridge + native Report + Window UI): channel switch from calling to text blocks phone script/advice/placeholders, repairs into copy-ready text, and keeps advice-only boundaries clean', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-conf-reg-full-')))
    removeAfterTests(root)
    initialize(root, { cwd: root })
    const project = join(root, 'workspace')
    mkdirSync(project)

    const lifetime = new AbortController()
    let toolsMap = new Map<string, (args: any, run: { agent: string; id: string }) => unknown>()
    let controlHandler!: (args: { room: string; action: OwnerAction }) => Promise<unknown>
    const appRef: { current?: any } = {}
    let reportBriefJson = ''
    let switchedDuringT2 = false
    let checkedToolRejections = false
    let t2InitialRevised = false
    const copyReadyText = 'Hi [Name], following up in writing to confirm Wednesday at 10:00 AM for the handoff and signed checklist. Please reply to confirm that time works.'

    const app = await HobkinApplication.open(root, {
      createMain: fakePi(root).createMain,
      intervalMs: 60000,
      runHarness: async (request: any) => {
        if (request.purpose === 'conference-facilitator') {
          const prompt = String(request.prompt)
          if (prompt.startsWith('Build the agenda')) {
            const ids = Object.keys(appRef.current.hobkins.records)
            return {
              status: 'completed',
              model: request.model,
              effort: request.effort,
              cost: null,
              text: JSON.stringify({
                topics: [
                  { owner: ids[0], format: 'decision', covers: ['G1', 'C1'] },
                  { owner: ids[1], format: 'conversation', channel: 'phone call', covers: ['G2', 'C2'] },
                  { owner: ids[2], format: 'advice', covers: ['G3', 'C3'] },
                ],
              }),
            }
          }
          return {
            status: 'completed',
            model: request.model,
            effort: request.effort,
            cost: null,
            text: JSON.stringify({ action: 'call_vote', note: 'Requirements and wording verified. Voting is open.' }),
          }
        }

        if (request.purpose === 'conference-report') {
          reportBriefJson = String(request.prompt)
          const brief = JSON.parse(reportBriefJson) as ConferenceReportBrief
          expect(brief.reviewed).toContain('Actually, I choose text over calling.')
          expect(brief.reviewed).toContain(copyReadyText)
          expect(brief.reviewed).not.toContain('## Artifact and completeness gaps')
          return {
            status: 'completed',
            text: `# Synthetic Outreach Report\n\n## Exact copy-ready text\n\n${copyReadyText}\n\nRoom: ${brief.title} (${brief.room})`,
            cost: null,
          }
        }

        expect(request.conferenceTurn).toBeUndefined()
        const state = await appRef.current.runtime.state()
        const runEntry = Object.values(state.runs as Record<string, any>).find((r: any) => r.harnessId === request.id)
        const agentRunId = runEntry?.id as string | undefined
        const agentId = runEntry?.hobkin?.id as string | undefined
        const prompt = String(request.prompt)
        const room = /"room":\s*"([a-f0-9-]+)"/.exec(prompt)?.[1]
        if (!agentRunId || !agentId || !room) {
          return { status: 'completed', text: 'Idle.', cost: null, sessionId: `sid-${agentId ?? 'x'}` }
        }

        const run = { agent: agentRunId, id: crypto.randomUUID() }
        if (prompt.startsWith('You are invited to this conference.')) {
          await toolsMap.get('join')!({ room, opening: `Position from ${agentId}`, concerns: [`Risk from ${agentId}`] }, run)
          return { status: 'completed', text: 'Joined.', cost: null, sessionId: `sid-${agentId}` }
        }

        const view = JSON.parse(String(await toolsMap.get('read')!({ room }, run))) as {
          currentTopic?: string
          proposal?: { id: string }
        }
        const topic = view.currentTopic

        if (prompt.startsWith('You lead this topic.')) {
          if (topic === 'T1') {
            await toolsMap.get('propose')!({
              room,
              topic: 'T1',
              delivery: {
                kind: 'decision',
                answer: 'Reach out Wednesday at 10:00 AM local time so there is a full business day before the cutoff.',
                who: 'Vendor coordinator',
                when: 'Wednesday at 10:00 AM local time',
                check: 'If the vendor writes on Tuesday, answer the same afternoon.',
                fallback: 'Send one brief follow-up Thursday at 10:00 AM.',
              },
              text: 'Mid-morning Wednesday avoids end-of-week congestion.',
              rationale: 'Maximizes same-day confirmation.',
              evidence: ['schedule-policy.md:4'],
            }, run)
          } else if (topic === 'T2') {
            await toolsMap.get('propose')!({
              room,
              topic: 'T2',
              delivery: {
                kind: 'conversation',
                channel: 'phone call',
                who: 'Vendor coordinator',
                when: 'Wednesday at 10:00 AM',
                answer: 'Hi Jordan, do you have five minutes to confirm Wednesday at 10:00 AM for the handoff?',
                reply: 'We need the signed checklist before releasing anything.',
                fallback: 'Leave a brief voicemail and follow up in writing.',
              },
              text: 'Pause after asking for confirmation.',
              rationale: 'Initial spoken script before channel switch.',
              evidence: ['handoff-checklist.md:2'],
            }, run)
            // Exhaust the single ordinary revision (maxRevisions: 1) before the channel switch arrives.
            if (!t2InitialRevised) {
              t2InitialRevised = true
              await toolsMap.get('propose')!({
                room,
                topic: 'T2',
                revises: 'P2',
                delivery: {
                  kind: 'conversation',
                  channel: 'phone call',
                  who: 'Vendor coordinator',
                  when: 'Wednesday at 10:00 AM',
                  answer: 'Hi Jordan, do you have a minute to confirm Wednesday at 10:00 AM sharp for the handoff?',
                  reply: 'We need written confirmation and the signed checklist first.',
                  fallback: 'Leave a short voicemail.',
                },
                text: 'Pause briefly after the opening question.',
                rationale: 'Tightened the spoken wording.',
                evidence: ['handoff-checklist.md:2'],
              }, run)
            }
          } else if (topic === 'T3') {
            await toolsMap.get('propose')!({
              room,
              topic: 'T3',
              delivery: {
                kind: 'advice',
                answer: 'Defend two hard boundaries: signed checklist before release and written confirmation of the refund date.',
                avoid: 'Do not accept informal verbal extensions or debate past delays.',
                check: 'A signed written addendum from both sides would change the sequence.',
              },
              text: 'Stay anchored on contract terms rather than side disputes.',
              rationale: 'Protects core terms without escalating.',
              evidence: ['handoff-checklist.md:9'],
            }, run)
          }
          return { status: 'completed', text: `Proposed on ${topic}.`, cost: null, sessionId: `sid-${agentId}` }
        }

        if (prompt.startsWith('Review the open proposal')) {
          await toolsMap.get('say')!({
            room,
            topic,
            motion: view.proposal!.id,
            text: `Unanimous support from ${agentId}.`,
            stance: 'support',
          }, run)
          if (topic === 'T2' && !switchedDuringT2) {
            switchedDuringT2 = true
            // User switches channel to text while P3 (phone script) is open and unanimously supported!
            await controlHandler({ room, action: { type: 'guide', text: 'Actually, I choose text over calling.' } })
          }
          return { status: 'completed', text: 'Reviewed.', cost: null, sessionId: `sid-${agentId}` }
        }

        if (prompt.startsWith('Colleagues challenged or objected')) {
          // Verify brief truthfully reports 1 repair revision remaining during the +1 mandatory repair turn!
          expect(prompt).toContain('"revisionsRemaining": 1')
          if (!checkedToolRejections) {
            checkedToolRejections = true
            // 1. Phone script rejected after switch to text.
            await expect(toolsMap.get('propose')!({
              room, topic: 'T2', revises: view.proposal!.id,
              delivery: { kind: 'conversation', channel: 'phone call', who: 'Vendor coordinator', when: 'Wednesday at 10:00 AM', answer: 'Hi Jordan, thanks for taking my call.', reply: 'Wednesday is firm.', fallback: 'Leave voicemail.' },
              text: 'Phone script again.', rationale: 'Still phone.',
            }, run)).rejects.toThrow(/message/i)
            // 2. Advice about texting rejected when exact wording was requested.
            await expect(toolsMap.get('propose')!({
              room, topic: 'T2', revises: view.proposal!.id,
              delivery: { kind: 'advice', answer: 'Keep your text short, calm, and factual.', avoid: 'Avoid debating over text.', check: 'If urgent, call.' },
              text: 'Texting tips.', rationale: 'Advice only.',
            }, run)).rejects.toThrow(/message/i)
            // 3. Meta-advice disguised inside a message delivery rejected.
            await expect(toolsMap.get('propose')!({
              room, topic: 'T2', revises: view.proposal!.id,
              delivery: { kind: 'message', channel: 'text', who: 'Vendor coordinator', answer: 'Send a brief polite text confirming Wednesday and asking for written sign-off.' },
              text: 'Coaching disguised as text.', rationale: 'Summary.',
            }, run)).rejects.toThrow(/copy-ready|advice/i)
            // 4. Misleading placeholders (mid-sentence TBD and [Date]) rejected.
            await expect(toolsMap.get('propose')!({
              room, topic: 'T2', revises: view.proposal!.id,
              delivery: { kind: 'message', channel: 'text', who: 'Vendor coordinator', answer: 'Hi [Name], confirming [Date] at TBD for the handoff.' },
              text: 'Has unfilled placeholders.', rationale: 'Placeholder.',
            }, run)).rejects.toThrow(/placeholder/i)
          }
          // Bounded +1 repair revision supplies real copy-ready text with a legitimate [Name] slot!
          await toolsMap.get('propose')!({
            room,
            topic: 'T2',
            revises: view.proposal!.id,
            delivery: {
              kind: 'message',
              channel: 'text',
              who: 'Vendor coordinator',
              answer: copyReadyText,
              reply: 'I prefer keeping dates in writing so we both have the same record; Wednesday at 10:00 AM is our firm window.',
            },
            text: 'Send as one concise text and wait for written confirmation.',
            rationale: 'REPAIR_WINNING_TEXT_RATIONALE',
            evidence: ['handoff-checklist.md:2'],
          }, run)
          return { status: 'completed', text: 'Repaired wording.', cost: null, sessionId: `sid-${agentId}` }
        }

        if (prompt.startsWith('Voting is open')) {
          await toolsMap.get('vote')!({
            room,
            motion: view.proposal!.id,
            yes: true,
            reason: `Endorsed by ${agentId}`,
          }, run)
          return { status: 'completed', text: 'Voted.', cost: null, sessionId: `sid-${agentId}` }
        }

        return { status: 'completed', text: 'Reply.', cost: null, sessionId: `sid-${agentId}` }
      },
    })
    appRef.current = app

    const part = await hostFactory({
      id: 'conference-room',
      live: true,
      options: {},
      log: () => {},
      changed: () => {},
      connected: () => true,
      hobkin: () => app as any,
      conferenceAgents: () => app.hobkins.conference.bind('conference-room', lifetime.signal),
      dataRoot: () => root,
      snapshotWork: () => ({}),
      startWorkflow: async () => { throw Error('unused') },
    })
    toolsMap = new Map((part.tools ?? []).map(t => [t.name, t.execute as any]))
    controlHandler = part.handlers!['conference-room.control'] as any

    try {
      const h = app.hobkins
      const a1 = (await h.start({ cwd: project, engine: { kind: 'pi', model: 'synthetic/m1', effort: 'high' }, title: 'Timing Lead' })).id
      const a2 = (await h.start({ cwd: project, engine: { kind: 'pi', model: 'synthetic/m1', effort: 'high' }, title: 'Wording Lead' })).id
      const a3 = (await h.start({ cwd: project, engine: { kind: 'pi', model: 'synthetic/m1', effort: 'high' }, title: 'Risk Lead' })).id

      const invited = JSON.parse(String(await toolsMap.get('invite')!({
        title: 'Vendor Outreach Plan',
        goal: 'Decide when to contact the vendor, exactly what to say, and what to defend',
        outputs: ['When to contact the vendor', 'Exactly what to say', 'What to defend'],
        reportOnly: true,
        debate: lightPolicy,
        invites: [
          { id: `durable:${a1}`, role: 'Timing', agenda: 'Optimize timing' },
          { id: `durable:${a2}`, role: 'Wording', agenda: 'Draft exact wording' },
          { id: `durable:${a3}`, role: 'Boundaries', agenda: 'Define boundaries' },
        ],
      }, { agent: '#main', id: 'inv-reg-1' })))
      const roomId = invited.room as string

      const watch = part.handlers!['conference-room.watch'] as (args: any) => Promise<Screen>
      let screen: Screen = await watch({ room: roomId })
      const deadline = Date.now() + 15_000
      while (screen.room?.status !== 'completed' && Date.now() < deadline) {
        screen = await watch({ room: roomId, version: screen.version })
      }
      const room = screen.room!
      expect(room.status).toBe('completed')
      expect(checkedToolRejections).toBe(true)
      for (const id of [a1, a2, a3]) expect(h.records[id].readOnlyHold).toBeUndefined()

      // Verify Facilitation + Reporting agreement: zero gaps, copy-ready text adopted, advice clean, superseded phone drafts isolated.
      expect(deliverableGaps(room)).toEqual([])
      expect(auditRoomReport(room).hasGaps).toBe(false)
      expect(room.topics?.map(t => [t.id, t.status])).toEqual([['T1', 'decided'], ['T2', 'decided'], ['T3', 'decided']])
      expect(room.topics![1]!.outcome).toContain('Channel: text')
      expect(room.topics![1]!.outcome).toContain(copyReadyText)
      expect(room.report).toContain('All 3 topics are settled.')
      expect(room.report).toContain(copyReadyText)
      expect(room.report).toContain('Proposed drafts (not adopted)')
      expect(room.report).toContain('REPAIR_WINNING_TEXT_RATIONALE')
      expect(room.report).not.toContain('Initial spoken script before channel switch.')

      // Verify native Hobkin Report received the enriched afterReportBrief and wrote cleanly.
      const reportId = `conference:${roomId}`
      await h.runner.jobs.get(reportId)
      await app.refresh()
      expect(reportBriefJson).not.toBe('')
      expect(readReport(root, reportId, '')).toContain(copyReadyText)

      // Verify Window UI rendering keeps record folded cleanly, separates proposed drafts, and shows zero artifact gaps.
      const html = renderToStaticMarkup(createElement(RoomView, { room, connected: true, back: () => {} }))
      expect(html).not.toContain('Missing or unready artifacts')
      expect(html).toContain('Proposed drafts (not adopted)')
      expect(html).toContain(copyReadyText)
      expect(html).toContain('<details class="cr-owner-record"><summary>')
    } finally {
      lifetime.abort()
      await part.close?.()
      await app.close()
    }
  })

  test('mid-vote and post-settlement channel switches preserve active ballots, protect already-settled non-wording topics, support A->B->A reopen round-trip, and isolate superseded rationales', async () => {
    const holdP2Vote = Promise.withResolvers<void>()
    let t2ProposeRound = 0
    let switchedBack = false
    const phoneOpening = 'Hi Jordan, do you have a minute to confirm Wednesday at 10:00 AM on the phone?'
    const textMessage = 'Hi Jordan, confirming in writing: does Wednesday at 10:00 AM work for the handoff and signed checklist?'

    const world = await openMockRoom({
      title: 'Channel Reopen Round-Trip',
      goal: 'Decide when to contact the vendor, exactly what to say, and what to defend',
      outputs: ['When to contact the vendor', 'Exactly what to say', 'What to defend'],
      debate: lightPolicy,
      agendaTopics: [
        { owner: advisorA, format: 'decision', covers: ['G1', 'C1'] },
        { owner: advisorB, format: 'conversation', channel: 'phone call', covers: ['G2', 'C2'] },
        { owner: advisorC, format: 'advice', covers: ['G3', 'C3'] },
      ],
      async turn(turn, w) {
        if (turn.label.startsWith('Join')) return 'default'
        const view = await readRoomView(turn.id, w)

        if (view.currentTopic === 'T1' && turn.label.startsWith('Propose')) {
          await w.call(turn.id, 'propose', {
            topic: 'T1',
            delivery: {
              kind: 'decision',
              answer: 'Reach out Wednesday at 10:00 AM local time so confirmation arrives before Friday.',
              who: 'Vendor coordinator',
              when: 'Wednesday at 10:00 AM local time',
              check: 'Shift earlier if they write Tuesday.',
              fallback: 'Follow up Thursday at noon.',
            },
            text: 'Timing works regardless of medium.',
            rationale: 'T1_TIMING_RATIONALE',
          })
          return
        }

        if (view.currentTopic === 'T2' && turn.label.startsWith('Propose')) {
          t2ProposeRound++
          if (t2ProposeRound === 1) {
            await w.call(turn.id, 'propose', {
              topic: 'T2',
              delivery: { kind: 'conversation', channel: 'phone call', who: 'Vendor coordinator', when: 'Wednesday at 10:00 AM', answer: phoneOpening, reply: 'Wednesday at 10:00 AM is firm.', fallback: 'Leave voicemail.' },
              text: 'Pause after asking.',
              rationale: 'SUPERSEDED_PHONE_V1_RATIONALE',
            })
          } else if (t2ProposeRound === 2) {
            await w.call(turn.id, 'propose', {
              topic: 'T2',
              delivery: { kind: 'message', channel: 'text', who: 'Vendor coordinator', answer: textMessage, reply: 'Written confirmation protects both sides.' },
              text: 'Send as a single concise text.',
              rationale: 'SUPERSEDED_TEXT_V2_RATIONALE',
            })
          } else {
            // Re-proposing the exact original phone wording after A (phone) -> B (text) -> A (phone) must succeed!
            await w.call(turn.id, 'propose', {
              topic: 'T2',
              delivery: { kind: 'conversation', channel: 'phone call', who: 'Vendor coordinator', when: 'Wednesday at 10:00 AM', answer: phoneOpening, reply: 'Wednesday at 10:00 AM is firm.', fallback: 'Leave voicemail.' },
              text: 'Pause after asking.',
              rationale: 'WINNING_PHONE_V3_RATIONALE',
            })
          }
          return
        }

        if (turn.label.startsWith('Vote') && view.proposal?.id === 'P2' && turn.id !== advisorA) {
          await holdP2Vote.promise
        }

        if (view.currentTopic === 'T3' && turn.label.startsWith('Propose')) {
          if (!switchedBack) {
            switchedBack = true
            // Switch back from text to phone call during T3 -> reopens T2 a 2nd time without touching T1 or aborting T3!
            await w.control({ type: 'guide', text: 'Actually switch from text back to a phone call instead.' })
            expect(turn.signal.aborted).toBe(false)
          }
          await w.call(turn.id, 'propose', {
            topic: 'T3',
            delivery: { kind: 'advice', answer: 'Defend the signed checklist and refund date.', avoid: 'No informal verbal waivers.', check: 'Signed written amendment.' },
            text: 'Keep boundaries clear.',
            rationale: 'T3_BOUNDARY_RATIONALE',
          })
          return
        }

        return 'default'
      },
    })

    // Wait until T1 is unanimously settled (full votes -> no `close` entry!) and P2 (T2 phone script) is mid-vote with 1 ballot cast.
    const midVote = await world.until(r => r.motions.find(m => m.id === 'P2')?.status === 'voting' && r.motions.find(m => m.id === 'P2')!.votes.length === 1)
    expect(midVote.topics![0]!.status).toBe('decided')
    expect(midVote.entries.some(e => e.kind === 'close' && e.topic === 'T1')).toBe(false)

    // Send exact-wording + channel switch guide MID-VOTE on P2!
    await world.control({ type: 'guide', text: 'Give me copy-ready text instead of calling.' })
    const stillVoting = await world.read()
    expect(stillVoting.motions.find(m => m.id === 'P2')).toMatchObject({ status: 'voting', votes: [{ by: advisorA, yes: true }] })
    holdP2Vote.resolve()

    const room = await world.until(r => r.status === 'completed')
    // T1 (timing decision) was NEVER falsely turned into `message` or reopened!
    expect(room.topics?.map(t => [t.id, t.status, t.reopenCount ?? 0])).toEqual([
      ['T1', 'decided', 0],
      ['T2', 'decided', 2],
      ['T3', 'decided', 0],
    ])
    expect(t2ProposeRound).toBe(3)
    const p2 = room.motions.find(m => m.id === 'P2')!
    const p3 = room.motions.find(m => m.id === 'P3')!
    expect(p2.status).toBe('superseded')
    expect(p2.supersededReason).toContain('Reopened T2')
    expect(p3.status).toBe('superseded')
    expect(p3.supersededReason).toContain('Reopened T2')
    expect(counted(room, p2)).toBe(true)
    expect(counted(room, p3)).toBe(true)
    // Only final approved motions appear in decisions(room); superseded prior votes stay separate.
    expect(decisions(room).map(d => d.motion)).toEqual(['P1', 'P4', 'P5'])
    expect(auditRoomReport(room).hasGaps).toBe(false)

    const brief = world.briefs[0]!.reviewed
    expect(brief).toContain('## User guidance (chronological)')
    expect(brief).toContain('Give me copy-ready text instead of calling.')
    expect(brief).toContain('Actually switch from text back to a phone call instead.')
    expect(brief).toContain('WINNING_PHONE_V3_RATIONALE')
    expect(brief).not.toContain('SUPERSEDED_PHONE_V1_RATIONALE')
    expect(brief).not.toContain('SUPERSEDED_TEXT_V2_RATIONALE')
    expect(brief).toContain('Superseded after guidance (no longer active)')
  })

  test('omission despite unanimity: light activism still audits live non-channel guidance and blocks unrevised omissions; exhausted reopen cap still surfaces unanimous channel gap honestly across report, brief, and UI', async () => {
    // Part A: Light activism + pre-proposal non-channel guidance + unanimous peer support -> Facilitator incomplete -> author defends instead of revising -> blocked (0 votes).
    let moderateCalls = 0
    const blockedWorld = await openMockRoom({
      title: 'Unanimous Omission Audit',
      goal: 'Decide rollout timing and refund guardrails',
      outputs: ['Rollout timing'],
      debate: lightPolicy,
      agendaTopics: [{ owner: advisorA, format: 'decision', covers: ['G1', 'C1'] }],
      async turn(turn, w) {
        if (turn.label.startsWith('Join')) return 'default'
        if (turn.label.startsWith('Propose')) {
          await w.control({ type: 'guide', text: 'Include the 14-day refund cutoff explicitly in the decision.' })
          await w.call(turn.id, 'propose', {
            topic: 'T1',
            delivery: { kind: 'decision', answer: 'Launch Tuesday at 10:00 AM.', who: 'Release lead', when: 'Tuesday at 10:00 AM', check: 'No blockers', fallback: 'Delay 24 hours.' },
            text: 'Timing only; omitted the 14-day refund cutoff.',
            rationale: 'Short schedule.',
          })
          return
        }
        // Author defends via standardTurn instead of revising -> must block!
        return 'default'
      },
      facilitate(task, payload) {
        if (task !== 'moderate') return undefined
        moderateCalls++
        expect(payload.availableActions).toContain('incomplete')
        return JSON.stringify({ action: 'incomplete', note: 'Missing the 14-day refund cutoff requested in user guidance.' })
      },
    })
    const blockedRoom = await blockedWorld.until(r => r.status === 'completed')
    expect(moderateCalls).toBe(1)
    expect(blockedRoom.topics![0]!.status).toBe('blocked')
    expect(blockedRoom.motions[0]!.votes).toHaveLength(0)
    expect(blockedRoom.report).toContain('**Partial result.**')
    expect(blockedRoom.report).toContain('Missing the 14-day refund cutoff requested in user guidance.')
    expect(blockedWorld.briefs[0]!.reviewed).toContain('## Artifact and completeness gaps')
    expect(blockedWorld.briefs[0]!.reviewed).toContain('No approved decision (blocked):')

    // Part B: After MAX_GUIDANCE_REOPENS is exhausted, a further channel switch lets the room close without deadlock
    // while Report Synthesis, afterReportBrief, and Window UI honestly surface the unanimous channel gap!
    const db = new Journal(':memory:')
    try {
      const { id } = db.create({
        title: 'Exhausted Reopen Honest Gap',
        goal: 'Exactly what to say to the counterparty',
        project: '', minutes: 60, web: false, tools: true, reportOnly: true,
        outputs: ['Exactly what to say'],
        invites: panelIds.map(seatId => ({ id: seatId, role: 'Advisor', agenda: 'Advise' })),
      }, panelMembers.map(m => ({ ...m, role: 'Advisor', agenda: 'Advise' })))
      for (const seatId of panelIds) db.agent(id, seatId, { type: 'join', opening: `Open ${seatId}` })
      db.system(id, { type: 'facilitator_organize', topics: [{ title: 'Exactly what to say', summary: 'Exactly what to say', owner: advisorA, format: 'conversation', channel: 'phone call', concerns: ['G1'] }] })

      const approve = (delivery: Parameters<Journal['agent']>[2] & { type: 'propose' }) => {
        db.agent(id, advisorA, delivery)
        const motionId = db.get(id).motions.at(-1)!.id
        db.system(id, { type: 'facilitator_call_vote', motion: motionId, text: 'Vote open.' })
        for (const seatId of panelIds) db.agent(id, seatId, { type: 'vote', motion: motionId, yes: true, reason: 'Unanimous yes.' })
      }

      approve({
        type: 'propose', topic: 'T1',
        delivery: { kind: 'conversation', channel: 'phone call', who: 'Counterparty', when: 'Tuesday at 10 AM', answer: 'Hi Sam, can we confirm Tuesday at 10 AM?', reply: 'Tuesday is firm.', fallback: 'Leave voicemail.' },
        text: 'Spoken phone script.', rationale: 'Phone pass.', evidence: [],
      })
      db.owner(id, { type: 'guide', text: 'Switch from calling to text.' })
      db.system(id, { type: 'facilitator_reopen_guidance', topic: 'T1', format: 'message', channel: 'text', text: 'Reopened for text.' })
      approve({
        type: 'propose', topic: 'T1',
        delivery: { kind: 'message', channel: 'text', who: 'Counterparty', answer: 'Hi Sam, confirming Tuesday at 10 AM in writing.' },
        text: 'Copy-ready text.', rationale: 'Text pass.', evidence: [],
      })
      db.owner(id, { type: 'guide', text: 'Switch from text to email.' })
      db.system(id, { type: 'facilitator_reopen_guidance', topic: 'T1', format: 'message', channel: 'email', text: 'Reopened for email.' })
      approve({
        type: 'propose', topic: 'T1',
        delivery: { kind: 'message', channel: 'email', subject: 'Tuesday confirmation', who: 'Counterparty', answer: 'Hi Sam, writing to confirm Tuesday at 10 AM for the handoff.' },
        text: 'Copy-ready email.', rationale: 'Email pass.', evidence: [],
      })
      // 3rd switch hits MAX_GUIDANCE_REOPENS (2): cannot reopen again, closes cleanly with explicit unanimous artifact gap!
      db.owner(id, { type: 'guide', text: 'Actually switch back from email to a phone call.' })
      expect(db.get(id).topics![0]!.reopenCount).toBe(MAX_GUIDANCE_REOPENS)
      db.system(id, { type: 'facilitator_report', report: buildClosingSummaryFromRoom(db.get(id)) })
      const finished = db.get(id)

      expect(finished.status).toBe('completed')
      expect(finished.report).toContain('**Partial result.**')
      expect(finished.report).toContain('## Missing or unready artifacts')
      expect(finished.report).toContain('despite unanimous vote')
      expect(finished.report).toContain('Hi Sam, writing to confirm Tuesday at 10 AM for the handoff.')

      const brief = afterReportBrief(finished)
      expect(brief).toContain('## User guidance (chronological)')
      expect(brief).toContain('Actually switch back from email to a phone call.')
      expect(brief).toContain('## Artifact and completeness gaps')
      expect(brief).toContain('unanimous vote, 3 yes / 0 no')

      const html = renderToStaticMarkup(createElement(RoomView, { room: finished, connected: true, back: () => {} }))
      expect(html).toContain('Missing or unready artifacts')
      expect(html).toContain('Unanimous vote · artifact gap')
      expect(html).toContain('<details class="cr-owner-record" open="">')
    } finally { db.close() }
  })

  test('shared placeholder contract agrees 100% between Facilitation and Reporting, including Markdown links, recipient slots, and legacy unstructured archives', async () => {
    let checkedCases = false
    const cleanCopy = 'Hi [Name], per our [handoff policy](https://example.invalid/policy), can you confirm Thursday at 2:00 PM in writing by Tuesday?'
    const world = await openMockRoom({
      title: 'Placeholder Consistency Check',
      goal: 'Draft exact email wording for the vendor',
      outputs: ['Exact email wording'],
      debate: lightPolicy,
      agendaTopics: [{ owner: advisorA, format: 'message', channel: 'email', covers: ['G1', 'C1'] }],
      async turn(turn, w) {
        if (turn.label.startsWith('Join')) return 'default'
        if (turn.label.startsWith('Propose')) {
          if (!checkedCases) {
            checkedCases = true
            for (const bad of [
              'TBD',
              'See rationale for the exact email.',
              'Refer to the report for the exact reply.',
              'Hi [Name], please confirm [Date] at [Time] regarding [Amount].',
              'Hi [Name], we will confirm TBD by Friday.',
              'Hi [Name], {{message_body}}',
              'Hi [Name], [insert exact wording here].',
              'Adapt the phone script above for email.',
            ]) {
              await expect(w.call(turn.id, 'propose', {
                topic: 'T1',
                delivery: { kind: 'message', channel: 'email', subject: 'Handoff confirmation', who: 'Vendor', answer: bad },
                text: 'Supporting note.',
                rationale: 'Testing rejection.',
              })).rejects.toThrow(/placeholder|usable answer|defer/i)
            }
          }
          await w.call(turn.id, 'propose', {
            topic: 'T1',
            delivery: { kind: 'message', channel: 'email', subject: 'Confirming Thursday handoff', who: 'Vendor', answer: cleanCopy },
            text: 'Wait for written reply before scheduling pickup.',
            rationale: 'Complete copy-ready email with valid recipient slot and public link.',
            evidence: ['https://example.invalid/policy'],
          })
          return
        }
        return 'default'
      },
    })

    const room = await world.until(r => r.status === 'completed')
    expect(checkedCases).toBe(true)
    expect(deliverableGaps(room)).toEqual([])
    expect(auditRoomReport(room).hasGaps).toBe(false)
    expect(room.report).toContain(cleanCopy)

    // Pre-fix unstructured archive that slipped through with a phone script + advice about texting + [TBD] is STILL caught by Reporting!
    const archivedLegacy: Room = {
      ...room,
      id: 'archived-legacy-room',
      outputs: ['Exact words to say'],
      topics: [{
        id: 'T1', title: 'Exact words to say', owner: advisorA, concerns: ['G1'], status: 'decided',
        outcome: 'Phone script: "Hi Jordan, do you have five minutes to talk about [Date]?"\n\nFor texting, keep it brief and confirm TBD.',
      }],
      motions: [{
        id: 'P1', version: 1, parents: [], author: advisorA, topic: 'T1',
        text: 'Phone script: "Hi Jordan, do you have five minutes to talk about [Date]?"\n\nFor texting, keep it brief and confirm TBD.',
        rationale: 'Legacy motion without structured delivery.', evidence: [], challenger: '', status: 'approved',
        votes: panelIds.map(by => ({ by, yes: true, reason: 'Agreed.' })),
      }],
      entries: [
        { id: 'g1', at: 100, by: 'user', kind: 'guide', text: 'Choose text over calling.' },
        { id: 'p1', at: 200, by: advisorA, kind: 'propose', topic: 'T1', motion: 'P1', text: 'Phone script' },
        { id: 'v1', at: 300, by: advisorC, kind: 'vote', topic: 'T1', motion: 'P1', text: 'Yes: Agreed.' },
      ],
    }
    const legacyAudit = auditRoomReport(archivedLegacy)
    expect(legacyAudit.partial).toBe(true)
    expect(legacyAudit.topics[0]!.gaps.some(g => g.kind === 'channel_mismatch_missing_artifact')).toBe(true)
    expect(legacyAudit.topics[0]!.gaps.some(g => g.kind === 'misleading_placeholder')).toBe(true)
    const legacyReport = formatWrittenReport(archivedLegacy, '', buildClosingSummaryFromRoom(archivedLegacy))
    expect(legacyReport).toContain('**Partial result.**')
    expect(legacyReport).toContain('despite unanimous vote')
  })

  test('legitimate advice-only room with dissent and missing ballot quorum settles cleanly with zero false alarms and honest tallies', async () => {
    const world = await openMockRoom({
      title: 'Negotiation Strategy (Advice Only)',
      goal: 'Should we call or text? Compare tradeoffs and advise on what boundaries to defend. Advice only, no script needed.',
      outputs: ['Channel tradeoffs (advice only)', 'Boundaries to defend'],
      debate: lightPolicy,
      agendaTopics: [
        { owner: advisorA, format: 'advice', covers: ['G1', 'C1'] },
        { owner: advisorB, format: 'advice', covers: ['G2', 'C2'] },
      ],
      async turn(turn, w) {
        if (turn.label.startsWith('Join')) return 'default'
        const view = await readRoomView(turn.id, w)
        if (turn.label.startsWith('Propose')) {
          if (view.currentTopic === 'T1') {
            await w.call(turn.id, 'propose', {
              topic: 'T1',
              delivery: {
                kind: 'advice',
                answer: 'Use written messages for date and fee terms to keep an audit trail; reserve live calls for same-day logistics.',
                avoid: 'Avoid settling financial terms verbally without a written recap.',
                check: 'Urgent same-day handoff changes would warrant a short call.',
              },
              text: 'Strategy tradeoffs only, as requested.',
              rationale: 'Balances speed with written clarity.',
            })
          } else {
            await w.call(turn.id, 'propose', {
              topic: 'T2',
              delivery: {
                kind: 'advice',
                answer: 'Hold firm on the agreed handoff date and signed checklist; stay flexible on the exact pickup hour.',
                avoid: 'Do not reopen already-signed clauses.',
                check: 'A written mutual amendment.',
              },
              text: 'Boundary checklist only.',
              rationale: 'Protects downside.',
            })
          }
          return
        }
        if (turn.label.startsWith('Vote')) {
          // T1: 2 yes / 1 principled dissent.
          if (view.proposal?.id === 'P1') {
            await w.call(turn.id, 'vote', {
              motion: 'P1',
              yes: turn.id !== advisorC,
              reason: turn.id === advisorC ? 'Prefer calling first when rapport is fragile.' : 'Written trail reduces ambiguity.',
            })
            return
          }
          // T2: 2 yes / 0 no / 1 missing ballot (Advisor C abstains -> quorum, NOT unanimous!).
          if (view.proposal?.id === 'P2') {
            if (turn.id === advisorC) return
            await w.call(turn.id, 'vote', { motion: 'P2', yes: true, reason: 'Clear boundaries.' })
            return
          }
        }
        return 'default'
      },
    })

    const room = await world.until(r => r.status === 'completed')
    expect(deliverableGaps(room)).toEqual([])
    const audit = auditRoomReport(room)
    expect(audit.hasGaps).toBe(false)
    expect(audit.partial).toBe(false)
    expect(audit.topics.every(ts => ts.spec.adviceOnly && !ts.spec.needsWording)).toBe(true)
    expect(audit.topics[0]!.unanimous).toBe(false)
    expect(audit.topics[1]!.unanimous).toBe(false)
    expect(audit.topics[1]!.missing).toBe('Missing ballot: Advisor C')

    expect(room.report).toContain('All 2 topics are settled.')
    expect(room.report).toContain('Minority positions')
    expect(room.report).toContain('Prefer calling first when rapport is fragile.')
    expect(room.report).toContain('approved · 2 yes, 0 no · Missing ballot: Advisor C')
    expect(room.report).not.toContain('Partial result')
    expect(room.report).not.toContain('Missing or unready artifacts')
    expect(room.report).not.toContain('Who:')
    expect(room.report).not.toContain('Fallback:')

    const brief = world.briefs[0]!.reviewed
    expect(brief).toContain('Advice / boundaries / strategy (verbatim script not requested)')
    expect(brief).toContain('Vote: approved (2 yes, 0 no)')
    expect(brief).not.toContain('2 yes, 0 no, unanimous')
    expect(brief).toContain('Missing ballot: Advisor C')
    expect(brief).not.toContain('## Artifact and completeness gaps')

    const html = renderToStaticMarkup(createElement(RoomView, { room, connected: true, back: () => {} }))
    expect(html).not.toContain('Missing or unready artifacts')
    expect(html).toContain('Missing ballot: Advisor C')
    expect(html).toContain('<details class="cr-owner-record"><summary>')
  })

  test('renderDelivery and deliver keep advice-only wording free of placeholder labels and preserve structured fields for message deliveries', () => {
    const adviceText = deliver({
      kind: 'advice',
      answer: 'Prioritize written confirmation over speed.',
      avoid: 'Avoid verbal promises.',
      check: 'Emergency deadline inside 24 hours.',
    })
    expect(adviceText).not.toContain('Who:')
    expect(adviceText).not.toContain('When:')
    expect(adviceText).not.toContain('Fallback:')

    const messageText = deliver({
      kind: 'message',
      channel: 'SMS',
      who: 'Vendor rep',
      answer: 'Hi Alex, confirming Thursday at 2:00 PM for handoff.',
    })
    expect(messageText).toContain('Channel: SMS')
    expect(messageText).toContain('Who: Vendor rep')
    expect(messageText).not.toContain('When:')
    expect(messageText).not.toContain('Fallback:')
  })
})
