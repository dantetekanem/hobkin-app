import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ConferenceAgents, ConferenceMember, ConferenceTurnResult, HostPart } from '#host/integration-contract.ts'
import { counted, type CreateRoom, type OwnerAction, type Room, type Screen } from '../contract.ts'
import type { DebateConfigPatch } from '../debate-config.ts'
import {
  deliverableGaps,
  detectChannelDirective,
  detectWordingRequirement,
  effectiveTopicSpec,
  findMetaAdviceIssue,
  findPlaceholderIssue,
  findPlaceholderTokens,
  MAX_GUIDANCE_REOPENS,
  staleGuidanceForTopic,
  validateProposalArtifact,
} from '../deliberation.ts'
import host from '../host.ts'
import manifest from '../integration.ts'
import { Journal } from '../journal.ts'
import { topicFloorRounds, topicRevisions } from '../journal-domain.ts'

const lightDebate: DebateConfigPatch = {
  posture: 'collaborative',
  discussionRounds: 0,
  maxRevisions: 1,
  counterProposals: 'off',
  rubberStampCheck: 'off',
  facilitatorActivism: 'light',
  votingThreshold: 'supermajority',
}

const ids = ['a1111111', 'b2222222', 'c3333333', 'd4444444'] as const
const [alpha, beta, gamma] = ids
const members: ConferenceMember[] = ids.map((id, i) => ({
  id, name: ['Alpha', 'Beta', 'Gamma', 'Delta'][i]!, project: '', engine: 'pi',
  model: 'test', effort: 'high', state: 'waiting', percent: 30, turns: 2,
}))

interface Turn { id: string; label: string; prompt: string; signal: AbortSignal }
interface World {
  part: HostPart
  room: string
  turns: Turn[]
  helper: { task: 'agenda' | 'moderate'; prompt: string; payload: Record<string, unknown> }[]
  call(id: string, name: string, args?: object): Promise<string>
  read(): Promise<Room>
  until(check: (room: Room) => boolean): Promise<Room>
  control(action: OwnerAction): Promise<unknown>
}

const cleanup: (() => unknown)[] = []
afterEach(async () => { while (cleanup.length) await cleanup.pop()!() })

async function startRoom(opts: {
  title?: string
  goal?: string
  outputs?: string[]
  debate?: DebateConfigPatch
  agendaTopics?: { owner: string; format?: string; channel?: string; covers: string[] }[]
  turn?(turn: Turn, world: World): unknown
  facilitate?(task: 'agenda' | 'moderate', payload: Record<string, unknown>, count: number): string | undefined
}): Promise<World> {
  const root = mkdtempSync(join(tmpdir(), 'conference-validation-'))
  const turns: Turn[] = []
  const helper: World['helper'] = []
  const outputs = opts.outputs
  const agents: ConferenceAgents = {
    list: () => members,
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
      const task = prompt.startsWith('Build the agenda') ? 'agenda' : 'moderate'
      const payload = JSON.parse(prompt.slice(prompt.indexOf('\n\n{\n')).split('\n\nYour last answer')[0]!) as Record<string, unknown>
      const count = helper.filter(h => h.task === task).length
      const custom = opts.facilitate?.(task, payload, count)
      helper.push({ task, prompt, payload })
      if (custom !== undefined) return { model: 'high', effort: 'high', text: custom }
      if (task === 'agenda') {
        const topics = opts.agendaTopics ?? (outputs ?? [opts.goal ?? 'Goal']).map((_, i) => ({
          owner: ids[i % ids.length]!, covers: [`G${i + 1}`, `C${i + 1}`],
        }))
        return { model: 'high', effort: 'high', text: JSON.stringify({ topics }) }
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
  let seq = 0
  const screen = (version?: string) => part.handlers!['conference-room.watch']!({ room: world.room, version } as never) as Promise<Screen>
  const world: World = {
    part, room: '', turns, helper,
    call: async (id, name, args = {}) => {
      const tool = part.tools!.find(t => t.name === name)!
      const res = await tool.execute({ room: world.room, ...args }, { agent: `hobkin:${id}:${++seq}`, id: `c-${seq}` })
      return typeof res === 'string' ? res : res.text
    },
    read: async () => (await screen()).room!,
    until: async check => {
      let s = await screen()
      while (!check(s.room!)) {
        if (s.room!.status === 'stalled') {
          throw Error(`Room stalled unexpectedly: ${s.room!.entries.at(-1)?.text ?? 'unknown'}`)
        }
        s = await screen(s.version)
      }
      return s.room!
    },
    control: async action => part.handlers!['conference-room.control']!({ room: world.room, action } as never),
  }
  const createArgs: CreateRoom = {
    title: opts.title ?? 'Outreach Plan',
    goal: opts.goal ?? 'Decide when to contact the vendor, exactly what to say, and what to defend.',
    project: '',
    minutes: 60,
    web: false,
    ...(outputs ? { outputs } : {}),
    ...(opts.debate ? { debate: opts.debate } : {}),
    invites: ids.map(id => ({ id, role: `role-${id}`, agenda: `agenda-${id}` })),
  }
  world.room = await (part.handlers!['conference-room.create']!(createArgs as never) as Promise<string>)
  return world
}

const readView = async (id: string, world: World) => JSON.parse(await world.call(id, 'read')) as {
  currentTopic?: string
  proposal?: { id: string; topic?: string }
  topics: { id: string; format?: string; channel?: string; exactWordingRequired?: boolean; adviceOnly?: boolean }[]
}

async function defaultPlay({ id, label }: Turn, world: World) {
  if (label.startsWith('Join')) {
    await world.call(id, 'join', { opening: `Opening from ${id}`, concerns: [`Concern from ${id}`] })
    return
  }
  const view = await readView(id, world)
  if (label.startsWith('Challenge') || label.startsWith('Discuss')) {
    await world.call(id, 'say', { topic: view.currentTopic, motion: view.proposal!.id, text: `${id} supports ${view.proposal!.id}`, stance: 'support' })
  } else if (label.startsWith('Answer')) {
    await world.call(id, 'say', { topic: view.currentTopic, motion: view.proposal!.id, text: `${id} stands by ${view.proposal!.id}`, stance: 'support' })
  } else if (label.startsWith('Vote')) {
    await world.call(id, 'vote', { motion: view.proposal!.id, yes: true, reason: `${id} votes yes` })
  }
}

test('channel and wording detection distinguish decisive switches, undecided choices, non-channel idioms, and advice-only opt-outs', () => {
  expect(detectChannelDirective('Actually, choose text over calling.')).toEqual({ medium: 'written', channel: 'text' })
  expect(detectChannelDirective('Switch from calling to a short email.')).toEqual({ medium: 'written', channel: 'email' })
  expect(detectChannelDirective('Switch from text to email.')).toEqual({ medium: 'written', channel: 'email' })
  expect(detectChannelDirective("Don't text them — talk in person instead.")).toEqual({ medium: 'spoken', channel: 'in-person' })
  expect(detectChannelDirective('We discussed whether to call or text. Let us go with texting.')).toEqual({ medium: 'written', channel: 'text' })

  // Undecided questions and non-channel idioms must never force a channel.
  expect(detectChannelDirective('Should we text or call?')).toBeUndefined()
  expect(detectChannelDirective('Compare calling vs texting and summarize tradeoffs.')).toBeUndefined()
  expect(detectChannelDirective('Make the final call on the API call timeout and review the plain text of the contract.')).toBeUndefined()
  expect(detectChannelDirective('Handle the on-call rotation and call a vote.')).toBeUndefined()

  // Wording vs advice-only detection.
  expect(detectWordingRequirement('Exactly what to say')).toBe('exact-wording')
  expect(detectWordingRequirement('Draft the follow-up message')).toBe('exact-wording')
  expect(detectWordingRequirement('What to defend')).toBeUndefined()
  expect(detectWordingRequirement('Advice on what to say without writing an exact script')).toBe('advice-only')
  expect(detectWordingRequirement('Actually I just want high-level advice and talking points, no exact wording needed.')).toBe('advice-only')
})

test('placeholder and meta-advice validation reject disguised non-answers while permitting real slot tokens and advice-only deliveries', () => {
  for (const bad of [
    'TBD', 'N/A', 'pending', 'See rationale', 'See report for exact wording',
    'See rationale for the exact email.',
    'Refer to the report for the exact reply.',
    'Fill in the exact email later.',
    'Adapt the phone script above for texting.',
    'Confirm Tuesday at 10 AM and finalize fee TBD.',
    'Hello [Vendor Name] — confirming the [Date] delivery window at [Time].',
    'Please review [Amount] and [Link] before confirming.',
    '[Insert copy-ready text message here]',
    '(insert message here)',
    'TODO: write the actual text before sending',
    'Hi [Name], [explain the Tuesday schedule and hold firm on the deposit].',
    '___',
  ]) {
    expect(findPlaceholderIssue('delivery.answer', bad)).toBeString()
  }
  expect(findPlaceholderTokens('Confirm [Date] and pay TBD per [policy](https://example.invalid/policy)')).toEqual(['[Date]', 'TBD'])

  // Short recipient personalization slots and Markdown links inside real copy-ready wording remain valid.
  expect(findPlaceholderIssue('delivery.answer', 'Hi [Name], can we confirm Tuesday at 10 AM for the key handoff?')).toBeUndefined()
  expect(findPlaceholderIssue('delivery.answer', 'Hello [Vendor Name] — confirming Tuesday at 2 PM per the [handoff checklist](https://example.invalid/checklist).')).toBeUndefined()

  // Meta-advice coaching is rejected as verbatim wording.
  for (const coaching of [
    'Send a short, calm text explaining the Tuesday schedule and asking for written confirmation.',
    'Text them politely that Tuesday works and avoid debating the fee.',
    'Keep the message brief, neutral, and focused on timing.',
    'Open by acknowledging their timeline, then state your boundary.',
    'Talking points: confirm Tuesday, hold firm on inspection, request confirmation.',
    'If they push back, explain firmly that the cutoff date cannot move.',
  ]) {
    expect(findMetaAdviceIssue('delivery.answer', coaching)).toBeString()
  }

  // Real copy-ready / speak-ready wording passes.
  for (const verbatim of [
    'Hi Alex, can we confirm Tuesday at 10 AM for the handoff? We need the checklist signed before release.',
    'Can we clarify the timing?',
    'Please confirm by Friday at 5 PM whether Tuesday at 10 AM works for you.',
    'I hear that the schedule is tight, and Tuesday at 10 AM is the earliest we can release the keys.',
  ]) {
    expect(findMetaAdviceIssue('delivery.answer', verbatim)).toBeUndefined()
  }

  // Legitimate advice-only spec accepts concrete guidance without requiring a script.
  const adviceSpec = {
    needsWording: false, adviceOnly: true, needsTiming: false,
    allowedKinds: ['advice', 'decision'] as const,
  }
  expect(validateProposalArtifact(adviceSpec, {
    kind: 'advice',
    answer: 'Send a short text instead of calling to preserve a written record, and keep the tone neutral.',
    avoid: 'Avoid arguing over past delays.',
    check: 'An urgent same-day change would warrant a quick call.',
  }, 'Prioritize clarity and written confirmation.')).toEqual([])
})

test('repro: switching from calling to text preserves exact-wording requirement, blocks phone scripts and advice-about-texting, and allows advice for boundaries', async () => {
  let guided = false
  let checkedRejections = false
  const world = await startRoom({
    outputs: ['When to contact the vendor', 'Exactly what to say', 'What to defend'],
    debate: lightDebate,
    agendaTopics: [
      { owner: alpha, format: 'decision', covers: ['G1', 'C1'] },
      { owner: beta, format: 'conversation', covers: ['G2', 'C2'] },
      { owner: gamma, format: 'advice', covers: ['G3', 'C3'] },
    ],
    async turn(turn, w) {
      if (turn.label.startsWith('Join')) return 'default'
      const view = await readView(turn.id, w)
      if (view.currentTopic === 'T1' && turn.label.startsWith('Propose')) {
        if (!guided) {
          guided = true
          // Send a channel switch followed by 6 unrelated guidance notes to verify earlier channel directives are never lost.
          await w.control({ type: 'guide', text: 'Actually, choose text over calling.' })
          for (let i = 1; i <= 6; i++) await w.control({ type: 'guide', text: `Minor note ${i}: keep tone steady.` })
        }
        // Vague timing and calling-first answers are rejected after the switch to text.
        await expect(w.call(turn.id, 'propose', {
          topic: 'T1',
          delivery: { kind: 'decision', answer: 'Send the text Tuesday morning.', who: 'Vendor rep', when: 'When ready', check: 'No earlier reply', fallback: 'Follow up Wednesday.' },
          text: 'Morning avoids end-of-day rush.', rationale: 'Clear window.',
        })).rejects.toThrow(/vague timing/i)
        await expect(w.call(turn.id, 'propose', {
          topic: 'T1',
          delivery: { kind: 'decision', answer: 'Call them on Tuesday at 10 AM.', who: 'Vendor rep', when: 'Tuesday at 10 AM', check: 'No earlier reply', fallback: 'Send a reminder.' },
          text: 'Morning window.', rationale: 'Direct.',
        })).rejects.toThrow(/written messaging|text/i)
        await w.call(turn.id, 'propose', {
          topic: 'T1',
          delivery: { kind: 'decision', answer: 'Send the text on Tuesday at 10 AM local time.', who: 'Vendor rep', when: 'Tuesday at 10 AM local time', check: 'If they write first on Monday, reply then.', fallback: 'If no reply within 24 hours, follow up with a short call.' },
          text: 'Mid-morning Tuesday maximizes same-day written confirmation.', rationale: 'Matches the chosen text channel while keeping a fallback.',
        })
        return
      }
      if (view.currentTopic === 'T2' && turn.label.startsWith('Propose')) {
        expect(turn.prompt).toContain('"format": "message"')
        expect(turn.prompt).toContain('"channel": "text"')
        expect(turn.prompt).toContain('"exactWordingRequired": true')
        if (!checkedRejections) {
          checkedRejections = true
          // 1. Phone script (conversation) is rejected even though agenda initially guessed conversation.
          await expect(w.call(turn.id, 'propose', {
            topic: 'T2',
            delivery: { kind: 'conversation', answer: 'Hi Alex, thanks for taking my call. Can we confirm Tuesday?', who: 'Vendor rep', when: 'Tuesday at 10 AM', reply: 'We need Tuesday confirmed.', fallback: 'Leave voicemail.' },
            text: '[pause for response]', rationale: 'Spoken script.',
          })).rejects.toThrow(/message/i)
          // 2. Advice about texting (decision or advice) is rejected.
          await expect(w.call(turn.id, 'propose', {
            topic: 'T2',
            delivery: { kind: 'decision', answer: 'Send a short polite text confirming Tuesday.', who: 'Vendor rep', when: 'Tuesday at 10 AM', check: 'Confirm receipt', fallback: 'Follow up.' },
            text: 'Keep the text concise.', rationale: 'Text advice.',
          })).rejects.toThrow(/message/i)
          // 3. Meta-advice disguised inside a message delivery is rejected.
          await expect(w.call(turn.id, 'propose', {
            topic: 'T2',
            delivery: { kind: 'message', channel: 'text', who: 'Vendor rep', answer: 'Send a calm text explaining the Tuesday handoff and asking for written confirmation.' },
            text: 'Keep it concise.', rationale: 'Coaching instead of text.',
          })).rejects.toThrow(/copy-ready|advice/i)
          // 4. Spoken/phone script disguised inside a message delivery is rejected.
          await expect(w.call(turn.id, 'propose', {
            topic: 'T2',
            delivery: { kind: 'message', channel: 'text', who: 'Vendor rep', answer: 'Hi Alex, thanks for taking my call — do you have a minute to talk on the phone?' },
            text: '[pause for response]', rationale: 'Old phone script.',
          })).rejects.toThrow(/phone-script|spoken/i)
          // 5. Misleading placeholder inside a message delivery is rejected.
          await expect(w.call(turn.id, 'propose', {
            topic: 'T2',
            delivery: { kind: 'message', channel: 'text', who: 'Vendor rep', answer: '[Insert copy-ready text message confirming Tuesday]' },
            text: 'Adapt the phone script above for texting.', rationale: 'Placeholder.',
          })).rejects.toThrow(/placeholder/i)
        }
        // Valid copy-ready text message (no timing asked on T2, so when/fallback are cleanly optional!).
        await w.call(turn.id, 'propose', {
          topic: 'T2',
          delivery: {
            kind: 'message',
            channel: 'text',
            who: 'Vendor rep',
            answer: 'Hi [Name], following up in writing to confirm Tuesday at 10 AM for the handoff and signed checklist. Does that time work on your side?',
            reply: 'I understand the week is tight, and Tuesday at 10 AM with the signed checklist is the earliest we can complete handoff.',
          },
          text: 'Send as a single concise text; wait for written confirmation before releasing items.',
          rationale: 'Copy-ready text preserving exact wording after the switch from calling.',
        })
        return
      }
      if (view.currentTopic === 'T3' && turn.label.startsWith('Propose')) {
        // Legitimate boundary/advice topic works cleanly with advice delivery (no forced who/when/fallback).
        await w.call(turn.id, 'propose', {
          topic: 'T3',
          delivery: {
            kind: 'advice',
            answer: 'Defend two hard lines: signed handoff checklist before release, and written confirmation of the refund date.',
            avoid: 'Do not agree to verbal side promises or partial release without inspection.',
            check: 'A signed written waiver from both parties would change the handoff sequence.',
          },
          text: 'Keep replies anchored to the contract checklist rather than debating fault.',
          rationale: 'Protects downside while keeping the text brief.',
        })
        return
      }
      return 'default'
    },
  })

  const room = await world.until(r => r.status === 'completed')
  expect(checkedRejections).toBe(true)
  expect(room.topics?.map(t => [t.id, t.status])).toEqual([['T1', 'decided'], ['T2', 'decided'], ['T3', 'decided']])
  expect(room.motions[1]!.delivery).toMatchObject({ kind: 'message', channel: 'text' })
  expect(room.topics![1]!.outcome).toContain('Channel: text')
  expect(room.topics![1]!.outcome).toContain('following up in writing to confirm Tuesday at 10 AM')
  expect(room.motions[2]!.delivery).toMatchObject({ kind: 'advice' })
  expect(deliverableGaps(room)).toEqual([])
})

test('channel switch while a phone-script proposal is open blocks voting even under unanimity and permits one bounded repair revision', async () => {
  let switched = false
  let revisedOrdinary = false
  const world = await startRoom({
    outputs: ['Exactly what to say'],
    debate: lightDebate, // maxRevisions: 1
    agendaTopics: [{ owner: alpha, format: 'conversation', covers: ['G1', 'C1'] }],
    async turn(turn, w) {
      if (turn.label.startsWith('Join')) return 'default'
      const view = await readView(turn.id, w)
      if (turn.label.startsWith('Propose')) {
        await w.call(turn.id, 'propose', {
          topic: 'T1',
          delivery: { kind: 'conversation', channel: 'phone call', who: 'Counterparty', when: 'Tuesday at 10 AM', answer: 'Hi Jordan, can we confirm Tuesday morning for the handoff?', reply: 'We need the checklist signed first.', fallback: 'Leave a brief voicemail.' },
          text: 'Pause after the question and wait for their reply.', rationale: 'Initial spoken opening.',
        })
        // Consume the single ordinary revision (P1 -> P2) while still on phone channel.
        if (!revisedOrdinary) {
          revisedOrdinary = true
          await w.call(turn.id, 'propose', {
            topic: 'T1', revises: 'P1',
            delivery: { kind: 'conversation', channel: 'phone call', who: 'Counterparty', when: 'Tuesday at 10 AM', answer: 'Hi Jordan, can we confirm Tuesday at 10 AM sharp for the handoff?', reply: 'We need the signed checklist before release.', fallback: 'Leave a brief voicemail.' },
            text: 'Pause briefly after asking for confirmation.', rationale: 'Sharpened the time window.',
          })
        }
        return
      }
      if (turn.label.startsWith('Challenge') && turn.id === beta && !switched) {
        switched = true
        // All peers support P2, and then user switches channel to text while P2 is still open!
        await w.call(turn.id, 'say', { topic: 'T1', motion: view.proposal!.id, text: 'Looks good.', stance: 'support' })
        await w.control({ type: 'guide', text: 'Switch from calling to text instead.' })
        return
      }
      if (turn.label.startsWith('Answer') && turn.id === alpha) {
        // Real LLM must see revisionsRemaining: 1 during the bounded +1 mandatory repair turn!
        expect(turn.prompt).toContain('"revisionsRemaining": 1')
        // Bounded +1 mandatory repair revision succeeds even though maxRevisions: 1 was already used!
        await w.call(turn.id, 'propose', {
          topic: 'T1', revises: view.proposal!.id,
          delivery: { kind: 'message', channel: 'text', who: 'Counterparty', when: 'Tuesday at 10 AM', answer: 'Hi Jordan, confirming in writing: does Tuesday at 10 AM work for the handoff and signed checklist?', reply: 'Tuesday at 10 AM with the signed checklist is our firm handoff window.' },
          text: 'Keep the text to two sentences and wait for their reply.', rationale: 'Converted to copy-ready text after user channel switch.',
        })
        return
      }
      return 'default'
    },
  })

  const room = await world.until(r => r.status === 'completed')
  expect(room.motions.map(m => [m.id, m.status, m.delivery?.kind, m.votes.length])).toEqual([
    ['P1', 'superseded', 'conversation', 0],
    ['P2', 'superseded', 'conversation', 0],
    ['P3', 'approved', 'message', 4],
  ])
  expect(room.topics![0]!.outcome).toContain('Channel: text')
  expect(deliverableGaps(room)).toEqual([])
})

test('unrevised stale open proposal after a channel switch is blocked as unresolved rather than voted on', async () => {
  let switched = false
  const world = await startRoom({
    outputs: ['Exactly what to say'],
    debate: lightDebate,
    agendaTopics: [{ owner: alpha, format: 'conversation', covers: ['G1', 'C1'] }],
    async turn(turn, w) {
      if (turn.label.startsWith('Join')) return 'default'
      const view = await readView(turn.id, w)
      if (turn.label.startsWith('Propose')) {
        await w.call(turn.id, 'propose', {
          topic: 'T1',
          delivery: { kind: 'conversation', who: 'Counterparty', when: 'Tuesday at 10 AM', answer: 'Hi Jordan, can we confirm Tuesday at 10 AM?', reply: 'We need written sign-off first.', fallback: 'Leave voicemail.' },
          text: 'Pause after asking.', rationale: 'Phone script.',
        })
        return
      }
      if (turn.label.startsWith('Challenge') && turn.id === beta && !switched) {
        switched = true
        await w.call(turn.id, 'say', { topic: 'T1', motion: view.proposal!.id, text: 'I support this.', stance: 'support' })
        await w.control({ type: 'guide', text: 'Choose text over calling.' })
        return
      }
      // On Answer, defaultPlay only defends with `say` instead of revising -> must block!
      return 'default'
    },
  })

  const room = await world.until(r => r.status === 'completed')
  expect(room.topics![0]!.status).toBe('blocked')
  expect(room.topics![0]!.outcome).toContain('The user: Choose text over calling.')
  expect(room.motions[0]!.status).toBe('withdrawn')
  expect(room.motions[0]!.votes).toHaveLength(0)
  expect(world.turns.filter(t => t.label.startsWith('Vote'))).toHaveLength(0)
})

test('channel switch after earlier topics already settled reopens invalidated topics cleanly, supersedes old motions, and resets track budgets', async () => {
  let switchedDuringT3 = false
  let t3AbortedOnGuide: boolean | undefined
  const t1Count = { n: 0 }
  const t2Count = { n: 0 }
  const world = await startRoom({
    outputs: ['When to contact', 'Exactly what to say', 'What to defend'],
    debate: lightDebate,
    agendaTopics: [
      { owner: alpha, format: 'decision', covers: ['G1', 'C1'] },
      { owner: beta, format: 'conversation', covers: ['G2', 'C2'] },
      { owner: gamma, format: 'advice', covers: ['G3', 'C3'] },
    ],
    async turn(turn, w) {
      if (turn.label.startsWith('Join')) return 'default'
      const view = await readView(turn.id, w)
      if (view.currentTopic === 'T1' && turn.label.startsWith('Propose')) {
        t1Count.n++
        if (t1Count.n === 1) {
          await w.call(turn.id, 'propose', {
            topic: 'T1',
            delivery: { kind: 'decision', answer: 'Call them on Tuesday at 10 AM.', who: 'Counterparty', when: 'Tuesday at 10 AM', check: 'No earlier update', fallback: 'Leave voicemail.' },
            text: 'Morning call.', rationale: 'Phone plan.',
          })
        } else {
          // Reopened T1 after channel switch to text!
          await w.call(turn.id, 'propose', {
            topic: 'T1',
            delivery: { kind: 'decision', answer: 'Send the text on Tuesday at 10 AM.', who: 'Counterparty', when: 'Tuesday at 10 AM', check: 'No earlier update', fallback: 'Call if no reply in 24 hours.' },
            text: 'Updated for text channel.', rationale: 'Follows latest user channel choice.',
          })
        }
        return
      }
      if (view.currentTopic === 'T2' && turn.label.startsWith('Propose')) {
        t2Count.n++
        if (t2Count.n === 1) {
          await w.call(turn.id, 'propose', {
            topic: 'T2',
            delivery: { kind: 'conversation', who: 'Counterparty', when: 'Tuesday at 10 AM', answer: 'Hi Jordan, can we confirm Tuesday at 10 AM on this call?', reply: 'We need the signed checklist first.', fallback: 'Leave voicemail.' },
            text: 'Pause after the opening.', rationale: 'Initial phone script.',
          })
        } else {
          // Reopened T2 after channel switch to text!
          await w.call(turn.id, 'propose', {
            topic: 'T2',
            delivery: { kind: 'message', channel: 'text', who: 'Counterparty', answer: 'Hi Jordan, confirming in writing: does Tuesday at 10 AM work for the handoff and signed checklist?', reply: 'Tuesday at 10 AM with the signed checklist is firm on our side.' },
            text: 'Copy-ready text replacing the superseded phone script.', rationale: 'Matches user switch to text.',
          })
        }
        return
      }
      if (view.currentTopic === 'T3' && turn.label.startsWith('Propose')) {
        if (!switchedDuringT3) {
          switchedDuringT3 = true
          await w.control({ type: 'guide', text: 'Actually I want to text instead of calling.' })
          t3AbortedOnGuide = turn.signal.aborted
        }
        await w.call(turn.id, 'propose', {
          topic: 'T3',
          delivery: { kind: 'advice', answer: 'Hold firm on the signed checklist and refund date.', avoid: 'Do not waive written confirmation.', check: 'Signed amendment.' },
          text: 'Clear boundaries.', rationale: 'Risk protection.',
        })
        return
      }
      return 'default'
    },
  })

  const room = await world.until(r => r.status === 'completed')
  expect(t3AbortedOnGuide).toBe(false)
  expect(t1Count.n).toBe(2)
  expect(t2Count.n).toBe(2)
  // Old phone decisions (P1, P2) are superseded with explicit reasons; only updated motions are approved!
  expect(room.motions.find(m => m.id === 'P1')).toMatchObject({ status: 'superseded', supersededReason: expect.stringContaining('Reopened T1') })
  expect(room.motions.find(m => m.id === 'P2')).toMatchObject({ status: 'superseded', supersededReason: expect.stringContaining('Reopened T2') })
  expect(counted(room, room.motions.find(m => m.id === 'P2')!)).toBe(true)
  expect(room.motions.filter(m => m.status === 'approved').map(m => [m.topic, m.delivery?.kind])).toEqual([
    ['T3', 'advice'],
    ['T1', 'decision'],
    ['T2', 'message'],
  ])
  expect(room.topics?.map(t => [t.id, t.status, t.reopenCount ?? 0])).toEqual([
    ['T1', 'decided', 1],
    ['T2', 'decided', 1],
    ['T3', 'decided', 0],
  ])
  expect(room.entries.filter(e => e.kind === 'reopen')).toHaveLength(2)
  expect(topicRevisions(room, 'T2')).toBe(0)
  expect(topicFloorRounds(room, 'T2')).toBe(0)
  expect(deliverableGaps(room)).toEqual([])
})

test('mid-vote channel switch preserves the active ballot intact and immediately reopens the settled topic afterward', async () => {
  const holdVote = Promise.withResolvers<void>()
  let p1VotesDuringGuide = 0
  let proposedCount = 0
  const world = await startRoom({
    outputs: ['Exactly what to say', 'What to defend'],
    debate: lightDebate,
    agendaTopics: [
      { owner: alpha, format: 'conversation', covers: ['G1', 'C1'] },
      { owner: beta, format: 'advice', covers: ['G2', 'C2'] },
    ],
    async turn(turn, w) {
      if (turn.label.startsWith('Join')) return 'default'
      const view = await readView(turn.id, w)
      if (view.currentTopic === 'T1' && turn.label.startsWith('Propose')) {
        proposedCount++
        if (proposedCount === 1) {
          await w.call(turn.id, 'propose', {
            topic: 'T1',
            delivery: { kind: 'conversation', who: 'Partner', when: 'Wednesday at 2 PM', answer: 'Hi Sam, can we confirm Wednesday at 2 PM?', reply: 'Wednesday at 2 PM is firm.', fallback: 'Leave voicemail.' },
            text: 'Spoken script.', rationale: 'Phone first.',
          })
        } else {
          await w.call(turn.id, 'propose', {
            topic: 'T1',
            delivery: { kind: 'message', channel: 'email', subject: 'Confirming Wednesday handoff', who: 'Partner', answer: 'Hi Sam, writing to confirm Wednesday at 2 PM for the handoff and signed checklist. Please reply to confirm.', reply: 'Wednesday at 2 PM with written sign-off is our firm window.' },
            text: 'Copy-ready email matching the user switch.', rationale: 'Updated to email.',
          })
        }
        return
      }
      if (turn.label.startsWith('Vote') && view.proposal?.id === 'P1' && turn.id !== alpha) {
        await holdVote.promise
      }
      if (view.currentTopic === 'T2' && turn.label.startsWith('Propose')) {
        await w.call(turn.id, 'propose', {
          topic: 'T2',
          delivery: { kind: 'advice', answer: 'Defend the Wednesday deadline.', avoid: 'No informal extensions.', check: 'Written agreement.' },
          text: 'Keep boundaries clear.', rationale: 'Protects schedule.',
        })
        return
      }
      return 'default'
    },
  })

  const midVote = await world.until(r => r.motions[0]?.status === 'voting' && r.motions[0].votes.length === 1)
  p1VotesDuringGuide = midVote.motions[0]!.votes.length
  await world.control({ type: 'guide', text: 'Use email instead of calling.' })
  // Active ballot P1 is untouched while voting!
  const stillVoting = await world.read()
  expect(stillVoting.motions[0]!.status).toBe('voting')
  expect(stillVoting.motions[0]!.votes).toHaveLength(p1VotesDuringGuide)
  holdVote.resolve()

  const room = await world.until(r => r.status === 'completed')
  // P1 reopened immediately BEFORE T2 was proposed, so P2 is the email on T1 and P3 is on T2!
  expect(room.motions.map(m => [m.id, m.topic, m.status, m.delivery?.kind])).toEqual([
    ['P1', 'T1', 'superseded', 'conversation'],
    ['P2', 'T1', 'approved', 'message'],
    ['P3', 'T2', 'approved', 'advice'],
  ])
  expect(room.topics![0]!.outcome).toContain('Channel: email')
  expect(room.topics![0]!.outcome).toContain('Subject: Confirming Wednesday handoff')
})

test('omission despite unanimity: light activism still audits wording topics and Facilitator can force revision or block', async () => {
  let moderateCalls = 0
  let revised = false
  const world = await startRoom({
    goal: 'Decide when to contact the vendor, exactly what to say, and what to defend.',
    // Single combined goal-only outcome with light activism and zero objections!
    debate: lightDebate,
    async turn(turn, w) {
      if (turn.label.startsWith('Join')) return 'default'
      const view = await readView(turn.id, w)
      if (turn.label.startsWith('Propose')) {
        await w.control({ type: 'guide', text: 'Use text instead of calling.' })
        await w.call(turn.id, 'propose', {
          topic: 'T1',
          delivery: { kind: 'message', channel: 'text', who: 'Vendor', when: 'Tuesday at 10 AM', answer: 'Hi Alex, does Tuesday at 10 AM work for the handoff?' },
          text: 'Short text only.', rationale: 'Draft 1 omits boundaries.',
        })
        return
      }
      if (turn.label.startsWith('Answer') && !revised) {
        revised = true
        await w.call(turn.id, 'propose', {
          topic: 'T1', revises: view.proposal!.id,
          delivery: { kind: 'message', channel: 'text', who: 'Vendor', when: 'Tuesday at 10 AM', answer: 'Hi Alex, can we confirm Tuesday at 10 AM for the handoff and signed deposit checklist?', reply: 'We cannot release keys without the signed checklist.' },
          text: 'Defend: signed checklist before release and written refund date.', rationale: 'Added requested boundaries after Facilitator incomplete check.',
        })
        return
      }
      return 'default'
    },
    facilitate(task, payload) {
      if (task !== 'moderate') return undefined
      moderateCalls++
      expect(payload.availableActions).toContain('incomplete')
      if (moderateCalls === 1) return JSON.stringify({ action: 'incomplete', note: 'Missing what to defend from the combined request.' })
      return JSON.stringify({ action: 'call_vote', note: 'Complete copy-ready text, timing, and boundaries.' })
    },
  })

  const room = await world.until(r => r.status === 'completed')
  expect(moderateCalls).toBe(2)
  expect(room.motions.map(m => [m.id, m.status, m.votes.length])).toEqual([
    ['P1', 'superseded', 0],
    ['P2', 'approved', 4],
  ])
  expect(room.topics![0]!.outcome).toContain('signed deposit checklist')
})

test('legitimate advice-only requests and explicit advice-only guidance downgrades pass without demanding a script', async () => {
  // 1. Native advice-only request (undecided channel + advice/tradeoffs).
  const adviceWorld = await startRoom({
    title: 'Channel Strategy',
    goal: 'Should we call or text? Advise on tradeoffs and key points to defend. No exact script needed.',
    outputs: ['Channel tradeoffs and strategy', 'Key boundaries to defend'],
    debate: lightDebate,
    agendaTopics: [
      { owner: alpha, format: 'advice', covers: ['G1', 'C1'] },
      { owner: beta, format: 'advice', covers: ['G2', 'C2'] },
    ],
    async turn(turn, w) {
      if (turn.label.startsWith('Join')) return 'default'
      const view = await readView(turn.id, w)
      if (turn.label.startsWith('Propose')) {
        await w.call(turn.id, 'propose', {
          topic: view.currentTopic,
          delivery: {
            kind: 'advice',
            answer: view.currentTopic === 'T1'
              ? 'Text for routine confirmation so there is a written record; call only if same-day urgency requires live coordination.'
              : 'Defend the agreed timeline and signed checklist requirement without debating side issues.',
            avoid: 'Avoid ambiguous verbal side commitments.',
            check: 'Reassess if the deadline moves inside 24 hours.',
          },
          text: 'Strategic guidance only, as requested.',
          rationale: 'Answers the advice-only request cleanly.',
        })
        return
      }
      return 'default'
    },
  })
  const adviceRoom = await adviceWorld.until(r => r.status === 'completed')
  expect(adviceRoom.topics?.map(t => t.status)).toEqual(['decided', 'decided'])
  expect(deliverableGaps(adviceRoom)).toEqual([])

  // 2. User originally asks for exact wording, then explicitly relaxes to advice-only via guide.
  const relaxWorld = await startRoom({
    title: 'Downgraded to Advice',
    goal: 'Exactly what to say to the vendor',
    outputs: ['Exactly what to say'],
    debate: lightDebate,
    agendaTopics: [{ owner: alpha, format: 'conversation', covers: ['G1', 'C1'] }],
    async turn(turn, w) {
      if (turn.label.startsWith('Join')) return 'default'
      if (turn.label.startsWith('Propose')) {
        await w.control({ type: 'guide', text: 'Actually just give high-level advice and talking points, no exact script needed.' })
        await w.call(turn.id, 'propose', {
          topic: 'T1',
          delivery: { kind: 'advice', answer: 'Focus on the Tuesday date, written confirmation, and deposit terms.', avoid: 'Avoid relitigating prior delays.', check: 'If they ask for a formal notice, draft one then.' },
          text: 'High-level coaching points only.', rationale: 'Follows latest advice-only guidance.',
        })
        return
      }
      return 'default'
    },
  })
  const relaxRoom = await relaxWorld.until(r => r.status === 'completed')
  expect(relaxRoom.topics![0]!.status).toBe('decided')
  expect(relaxRoom.motions[0]!.delivery?.kind).toBe('advice')
  expect(deliverableGaps(relaxRoom)).toEqual([])
})

test('dissent and counter-proposals preserve minority ballots and enforce the same channel and artifact validation', async () => {
  let checkedCounterGuard = false
  const world = await startRoom({
    outputs: ['When to contact', 'Exactly what to say'],
    debate: {
      posture: 'strong-opinions',
      discussionRounds: 0,
      maxRevisions: 1,
      counterProposals: 'on-rejection',
      rubberStampCheck: 'off',
      facilitatorActivism: 'light',
      votingThreshold: 'supermajority',
    },
    agendaTopics: [
      { owner: alpha, format: 'decision', covers: ['G1', 'C1'] },
      { owner: beta, format: 'conversation', covers: ['G2', 'C2'] },
    ],
    async turn(turn, w) {
      if (turn.label.startsWith('Join')) return 'default'
      const view = await readView(turn.id, w)
      if (view.currentTopic === 'T1' && turn.label.startsWith('Propose')) {
        // Settled T1 itself chooses text over calling (no user guide needed) -> T2 inherits text!
        await w.call(turn.id, 'propose', {
          topic: 'T1',
          delivery: { kind: 'decision', answer: 'Use text instead of calling on Wednesday at 11 AM.', who: 'Counterparty', when: 'Wednesday at 11 AM', check: 'No earlier reply', fallback: 'Call Thursday.' },
          text: 'Written trail first.', rationale: 'Clear written timestamp.',
        })
        return
      }
      if (view.currentTopic === 'T2' && turn.label.startsWith('Propose')) {
        // Primary copy-ready text (valid, but panel will reject it on substance).
        await w.call(turn.id, 'propose', {
          topic: 'T2',
          delivery: { kind: 'message', channel: 'text', who: 'Counterparty', answer: 'Hi Sam, could we check in on Wednesday at 11 AM about the checklist?' },
          text: 'Softer phrasing.', rationale: 'Low friction.',
        })
        return
      }
      if (view.currentTopic === 'T2' && turn.label.startsWith('Vote') && view.proposal?.id === 'P2') {
        await w.call(turn.id, 'vote', { motion: 'P2', yes: turn.id === beta, reason: turn.id === beta ? 'Prefer softer tone' : 'Too vague on the firm deadline.' })
        return
      }
      if (view.currentTopic === 'T2' && turn.label.startsWith('Counter-propose')) {
        if (!checkedCounterGuard) {
          checkedCounterGuard = true
          // Counter-proposal cannot smuggle a phone script or meta-advice either!
          await expect(w.call(turn.id, 'propose', {
            topic: 'T2', counter: true,
            delivery: { kind: 'conversation', who: 'Counterparty', when: 'Wednesday at 11 AM', answer: 'Hi Sam, calling to confirm Wednesday.', reply: 'Wednesday is firm.', fallback: 'Leave voicemail.' },
            text: 'Phone script counter.', rationale: 'Wrong channel.',
          })).rejects.toThrow(/message/i)
        }
        await w.call(turn.id, 'propose', {
          topic: 'T2', counter: true,
          delivery: { kind: 'message', channel: 'text', who: 'Counterparty', answer: 'Hi Sam, confirming in writing that we need the signed checklist by Wednesday at 11 AM before handoff.', reply: 'Wednesday at 11 AM is our firm deadline for release.' },
          text: 'Direct copy-ready text with firm boundary.', rationale: 'Fixes the soft wording that caused P2 to fail.',
        })
        return
      }
      if (view.currentTopic === 'T2' && turn.label.startsWith('Vote') && view.proposal?.id === 'P3') {
        // 3 yes / 1 principled no -> passes supermajority and preserves minority dissent!
        await w.call(turn.id, 'vote', { motion: 'P3', yes: turn.id !== beta, reason: turn.id === beta ? 'Still prefer softer phrasing.' : 'Clear and copy-ready.' })
        return
      }
      return 'default'
    },
  })

  const room = await world.until(r => r.status === 'completed')
  expect(checkedCounterGuard).toBe(true)
  expect(room.motions.map(m => [m.id, m.kind ?? 'proposal', m.status, m.delivery?.kind])).toEqual([
    ['P1', 'proposal', 'approved', 'decision'],
    ['P2', 'proposal', 'rejected', 'message'],
    ['P3', 'counter', 'approved', 'message'],
  ])
  const p3 = room.motions[2]!
  expect(p3.votes.filter(v => !v.yes)).toEqual([{ by: beta, yes: false, reason: 'Still prefer softer phrasing.' }])
  expect(room.topics![1]!.outcome).toContain('signed checklist by Wednesday at 11 AM')
})

test('reopen budget is strictly bounded and read-side helpers still surface stale guidance gaps after budget exhaustion', () => {
  const db = new Journal(':memory:')
  try {
    const { id } = db.create({
      title: 'Bounded Reopens',
      goal: 'Exactly what to say',
      project: '', minutes: 60, web: false, tools: true,
      outputs: ['Exactly what to say'],
      invites: ids.map(seatId => ({ id: seatId, role: 'Spec', agenda: 'Check' })),
    }, members.map((m, i) => ({ ...m, role: 'Spec', agenda: `Agenda ${i}` })))
    for (const seatId of ids) db.agent(id, seatId, { type: 'join', opening: `Opening ${seatId}` })
    db.system(id, { type: 'facilitator_organize', topics: [{ title: 'Exactly what to say', summary: 'Exactly what to say', owner: alpha, format: 'conversation', concerns: ['G1'] }] })

    const settle = (delivery: Parameters<Journal['agent']>[2] & { type: 'propose' }) => {
      db.agent(id, alpha, delivery)
      const motionId = db.get(id).motions.at(-1)!.id
      db.system(id, { type: 'facilitator_call_vote', motion: motionId, text: 'Vote.' })
      for (const seatId of ids) db.agent(id, seatId, { type: 'vote', motion: motionId, yes: true, reason: 'Yes.' })
    }

    // Initial phone script settles.
    settle({
      type: 'propose', topic: 'T1',
      delivery: { kind: 'conversation', who: 'Partner', when: 'Tuesday at 10 AM', answer: 'Hi Sam, can we confirm Tuesday at 10 AM?', reply: 'Tuesday is firm.', fallback: 'Leave voicemail.' },
      text: 'Phone opening.', rationale: 'Phone first.', evidence: [],
    })
    // Switch 1: phone -> text (reopen 1 of 2).
    db.owner(id, { type: 'guide', text: 'Switch from calling to text.' })
    expect(() => db.system(id, { type: 'facilitator_report', report: 'Done.' })).toThrow(/guidance/i)
    db.system(id, { type: 'facilitator_reopen_guidance', topic: 'T1', format: 'message', channel: 'text', text: 'Switched to text.' })
    settle({
      type: 'propose', topic: 'T1',
      delivery: { kind: 'message', channel: 'text', who: 'Partner', answer: 'Hi Sam, confirming Tuesday at 10 AM in writing.' },
      text: 'Text message.', rationale: 'Now text.', evidence: [],
    })
    // Switch 2: text -> email (reopen 2 of 2).
    db.owner(id, { type: 'guide', text: 'Switch from text to email.' })
    db.system(id, { type: 'facilitator_reopen_guidance', topic: 'T1', format: 'message', channel: 'email', text: 'Switched to email.' })
    settle({
      type: 'propose', topic: 'T1',
      delivery: { kind: 'message', channel: 'email', subject: 'Tuesday handoff', who: 'Partner', answer: 'Hi Sam, writing to confirm Tuesday at 10 AM for the handoff.' },
      text: 'Email message.', rationale: 'Now email.', evidence: [],
    })
    // Switch 3: email -> phone call hits MAX_GUIDANCE_REOPENS (2); reopen refused, read-side audit still flags the stale gap!
    db.owner(id, { type: 'guide', text: 'Switch from email to a phone call.' })
    const afterThirdSwitch = db.get(id)
    expect(afterThirdSwitch.topics![0]!.reopenCount).toBe(MAX_GUIDANCE_REOPENS)
    expect(() => db.system(id, { type: 'facilitator_reopen_guidance', topic: 'T1', format: 'conversation', channel: 'phone call', text: 'Third reopen.' })).toThrow(/limit reached/i)
    const stale = staleGuidanceForTopic(afterThirdSwitch, afterThirdSwitch.topics![0]!)
    expect(stale).toMatchObject({ canReopen: false, spec: { requiredKind: 'conversation', medium: 'spoken' } })
    expect(deliverableGaps(afterThirdSwitch)).toMatchObject([{ topicId: 'T1', kind: 'stale-guidance', expectedFormat: 'conversation' }])
    // Room can still terminate cleanly once reopen budget is exhausted (no deadlock).
    db.system(id, { type: 'facilitator_report', report: 'Closed at reopen cap.' })
    expect(db.get(id).status).toBe('completed')
  } finally { db.close() }
})

test('effectiveTopicSpec and deliverableGaps audit legacy rooms without structured delivery and peer correction rebuttal vs concession', async () => {
  // 1. Legacy room without motion.delivery: phone script after user switched to text is still flagged by deliverableGaps.
  const legacyRoom = {
    id: 'legacy-1', revision: 5, title: 'Legacy Outreach', project: '', goal: 'Exactly what to say', web: false, tools: true,
    createdAt: 1, minutes: 60, status: 'completed', outputs: ['Exactly what to say'],
    members: members.map(m => ({ ...m, role: 'Spec', agenda: 'Check', status: 'joined' as const })),
    topics: [{ id: 'T1', title: 'Exactly what to say', owner: alpha, concerns: ['G1'], status: 'decided' as const, outcome: 'Phone script: Hi, thanks for taking my call. [pause for response]' }],
    motions: [{ id: 'P1', version: 1, parents: [], author: alpha, topic: 'T1', text: 'Phone script: Hi, thanks for taking my call. [pause for response]', rationale: 'Spoken', evidence: [], challenger: '', status: 'approved' as const, votes: [] }],
    entries: [
      { id: 'e1', at: 1, by: alpha, kind: 'propose', topic: 'T1', motion: 'P1', text: 'Phone script' },
      { id: 'e2', at: 2, by: 'user', kind: 'guide', text: 'Choose text over calling.' },
    ],
    notebook: [], done: [],
  } as unknown as Room
  expect(effectiveTopicSpec(legacyRoom, legacyRoom.topics![0]!)).toMatchObject({ needsWording: true, medium: 'written', channel: 'text', requiredKind: 'message' })
  expect(deliverableGaps(legacyRoom)).toMatchObject([{ topicId: 'T1', kind: 'stale-guidance', expectedFormat: 'message', expectedChannel: 'text' }])

  // 2. Peer factual correction rebutted directly with stance support + replyTo clears; author concession forces revision.
  let peerCorrectionId = ''
  const world = await startRoom({
    outputs: ['Exactly what to say'],
    debate: lightDebate,
    agendaTopics: [{ owner: alpha, format: 'message', channel: 'text', covers: ['G1', 'C1'] }],
    async turn(turn, w) {
      if (turn.label.startsWith('Join')) return 'default'
      const view = await readView(turn.id, w)
      if (turn.label.startsWith('Propose')) {
        await w.call(turn.id, 'propose', {
          topic: 'T1',
          delivery: { kind: 'message', channel: 'text', who: 'Vendor', answer: 'Hi Alex, confirming our Tuesday 10 AM handoff and signed checklist.' },
          text: 'Verified against the lease addendum.', rationale: 'Accurate date.',
        })
        return
      }
      if (turn.label.startsWith('Challenge') && turn.id === beta) {
        await w.call(turn.id, 'say', { topic: 'T1', motion: view.proposal!.id, text: 'Wait, check whether handoff is Wednesday.', correction: true })
        peerCorrectionId = (await w.read()).entries.findLast(e => e.correction && e.by === beta)!.id
        return
      }
      if (turn.label.startsWith('Answer') && turn.id === alpha) {
        await w.call(turn.id, 'say', { topic: 'T1', motion: view.proposal!.id, replyTo: peerCorrectionId, text: 'Checked lease addendum section 4: handoff is Tuesday at 10 AM.', stance: 'support' })
        return
      }
      return 'default'
    },
  })
  const room = await world.until(r => r.status === 'completed')
  expect(room.topics![0]!.status).toBe('decided')
  expect(room.motions).toHaveLength(1)
  expect(room.motions[0]!.status).toBe('approved')
})

test('later exact-wording guide does not corrupt an already-settled timing topic, A->B->A channel switch can reuse original wording, and pre-motion non-channel guide still audits in light mode', async () => {
  // 1. T1 ("When to contact") settles unanimously (full-panel votes, no 'close' entry). Later during T2,
  // user guides "Give me copy-ready text instead of calling." T1 must stay a decision (not flipped to message!).
  const db = new Journal(':memory:')
  try {
    const { id } = db.create({
      title: 'Settled Timing Protected',
      goal: 'Decide timing and wording',
      project: '', minutes: 60, web: false, tools: true,
      outputs: ['When to contact', 'Messaging'],
      invites: ids.map(seatId => ({ id: seatId, role: 'Spec', agenda: 'Check' })),
    }, members.map((m, i) => ({ ...m, role: 'Spec', agenda: `Agenda ${i}` })))
    for (const seatId of ids) db.agent(id, seatId, { type: 'join', opening: `Opening ${seatId}` })
    db.system(id, {
      type: 'facilitator_organize',
      topics: [
        { title: 'When to contact', summary: 'When to contact', owner: alpha, format: 'decision', concerns: ['G1'] },
        { title: 'Messaging', summary: 'Messaging', owner: beta, format: 'decision', concerns: ['G2'] },
      ],
    })
    // T1 settles unanimously with channel-neutral timing.
    db.agent(id, alpha, {
      type: 'propose', topic: 'T1',
      delivery: { kind: 'decision', answer: 'Contact them on Tuesday at 10 AM.', who: 'Vendor', when: 'Tuesday at 10 AM', check: 'No earlier reply', fallback: 'Follow up Wednesday.' },
      text: 'Neutral timing window.', rationale: 'Best response window.', evidence: [],
    })
    db.system(id, { type: 'facilitator_call_vote', motion: 'P1', text: 'Vote on T1.' })
    for (const seatId of ids) db.agent(id, seatId, { type: 'vote', motion: 'P1', yes: true, reason: 'Agreed.' })
    // T2 opens, then user sends exact-wording + channel guide.
    db.owner(id, { type: 'guide', text: 'Give me copy-ready text instead of calling.' })
    const afterGuide = db.get(id)
    expect(effectiveTopicSpec(afterGuide, afterGuide.topics![0]!)).toMatchObject({ needsWording: false, requiredKind: 'decision' })
    expect(staleGuidanceForTopic(afterGuide, afterGuide.topics![0]!)).toBeUndefined()
    expect(effectiveTopicSpec(afterGuide, afterGuide.topics![1]!)).toMatchObject({ needsWording: true, requiredKind: 'message', channel: 'text' })

    // 2. A -> B -> A channel switch on a single topic: phone -> text -> phone reusing original phone wording succeeds!
    const phoneDelivery = { kind: 'conversation' as const, who: 'Partner', when: 'Tuesday at 10 AM', answer: 'Hi Sam, can we confirm Tuesday at 10 AM?', reply: 'Tuesday is firm.', fallback: 'Leave voicemail.' }
    const aba = db.create({
      title: 'ABA Switch', goal: 'Exactly what to say', project: '', minutes: 60, web: false, tools: true,
      outputs: ['Exactly what to say'], invites: ids.map(seatId => ({ id: seatId, role: 'Spec', agenda: 'Check' })),
    }, members.map((m, i) => ({ ...m, role: 'Spec', agenda: `Agenda ${i}` })))
    for (const seatId of ids) db.agent(aba.id, seatId, { type: 'join', opening: `Opening ${seatId}` })
    db.system(aba.id, { type: 'facilitator_organize', topics: [{ title: 'Exactly what to say', summary: 'Exactly what to say', owner: alpha, format: 'conversation', concerns: ['G1'] }] })
    const settleAba = (proposal: Parameters<Journal['agent']>[2] & { type: 'propose' }) => {
      db.agent(aba.id, alpha, proposal)
      const mid = db.get(aba.id).motions.at(-1)!.id
      db.system(aba.id, { type: 'facilitator_call_vote', motion: mid, text: 'Vote.' })
      for (const seatId of ids) db.agent(aba.id, seatId, { type: 'vote', motion: mid, yes: true, reason: 'Yes.' })
    }
    settleAba({ type: 'propose', topic: 'T1', delivery: phoneDelivery, text: 'Pause after opening.', rationale: 'Phone first.', evidence: [] })
    db.owner(aba.id, { type: 'guide', text: 'Switch from calling to text.' })
    db.system(aba.id, { type: 'facilitator_reopen_guidance', topic: 'T1', format: 'message', channel: 'text', text: 'Switch to text.' })
    settleAba({
      type: 'propose', topic: 'T1',
      delivery: { kind: 'message', channel: 'text', who: 'Partner', answer: 'Hi Sam, confirming Tuesday at 10 AM in writing.' },
      text: 'Short text.', rationale: 'Text pass.', evidence: [],
    })
    db.owner(aba.id, { type: 'guide', text: 'Switch from text to a phone call.' })
    db.system(aba.id, { type: 'facilitator_reopen_guidance', topic: 'T1', format: 'conversation', channel: 'phone call', text: 'Switch back to phone.' })
    // Reusing exact original phone wording must NOT hit the repeats/parents dead-end!
    settleAba({ type: 'propose', topic: 'T1', delivery: phoneDelivery, text: 'Pause after opening.', rationale: 'Restored original phone script after user switched back.', evidence: [] })
    expect(db.get(aba.id).topics![0]!.status).toBe('decided')
    expect(db.get(aba.id).motions.at(-1)!.status).toBe('approved')
  } finally { db.close() }

  // 3. Pre-motion non-channel user guide under light activism still audits completeness with `incomplete` available.
  let preGuideAudits = 0
  let guideSent = false
  const world = await startRoom({
    title: 'Pre-motion Guide Audit',
    goal: 'Pick the rollout plan',
    outputs: ['Rollout checklist'],
    debate: lightDebate,
    agendaTopics: [{ owner: alpha, format: 'decision', covers: ['G1', 'C1'] }],
    async turn(turn, w) {
      if (turn.label.startsWith('Join')) {
        await w.call(turn.id, 'join', { opening: `Opening ${turn.id}` })
        if (turn.id === alpha && !guideSent) {
          guideSent = true
          await w.control({ type: 'guide', text: 'Make sure rollback criteria are explicit.' })
        }
        return
      }
      if (turn.label.startsWith('Propose')) {
        await w.call(turn.id, 'propose', {
          topic: 'T1',
          delivery: { kind: 'decision', answer: 'Ship to 10% first and roll back if error rate exceeds 1%.', who: 'Release lead', when: 'Monday at 9 AM', check: 'Error rate < 1%', fallback: 'Revert immediately.' },
          text: 'Includes explicit rollback threshold.', rationale: 'Meets user guidance.',
        })
        return
      }
      return 'default'
    },
    facilitate(task, payload) {
      if (task !== 'moderate') return undefined
      preGuideAudits++
      expect(payload.availableActions).toContain('incomplete')
      return '{"action":"call_vote","note":"Rollback threshold verified."}'
    },
  })
  const done = await world.until(r => r.status === 'completed')
  expect(preGuideAudits).toBe(1)
  expect(done.topics![0]!.status).toBe('decided')
})
