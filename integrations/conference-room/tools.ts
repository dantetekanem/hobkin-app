import { Type, type TSchema } from 'typebox'
import { defineTool, type AgentTool, type SwarmCandidate, type ToolRun } from '#host/integration-contract.ts'
import type { Room, SeatAction, SwarmProposal, SwarmProposalInput } from './contract.ts'
import { debateConfigPatchSchema, debateStanceSchema } from './debate-config.ts'
import { discussion } from './discussion.ts'
import { effectiveTopicSpec } from './deliberation.ts'
import { currentTopic } from './journal-domain.ts'
import { invitationFields, minutes } from './integration.ts'
import { deliverySchema, line, object } from './protocol.ts'

/** The room as one of its members may touch it. Both calls refuse anyone who has no seat. */
export interface Floor {
  read(room: string, by: string): Room
  act(room: string, by: string, action: SeatAction): Room
}

/** Only the turn itself says who is speaking. No argument of a call can name another agent. */
export function speaker({ agent, signal }: ToolRun) {
  signal?.throwIfAborted()
  const id = /^hobkin:([a-f0-9]{8}):\d+$/.exec(agent)?.[1]
  if (!id) throw Error('Only a durable agent invited to this conference can use this tool.')
  return id
}

const room = Type.String({ minLength: 1, maxLength: 128, description: 'The room ID from your invitation.' })
const topic = Type.String({ minLength: 1, maxLength: 128, description: 'The topic ID, such as T2.' })
const motion = Type.String({ minLength: 1, maxLength: 128, description: 'The proposal ID, such as P3.' })
const same = (a: string, b: string) => a.toLowerCase() === b.trim().toLowerCase()

function topicId(view: Room, given: string) {
  const found = view.topics?.find(t => same(t.id, given) || same(t.title, given))
  if (!found) throw Error(`There is no topic ${given}. ${view.topics?.length ? 'Topics: ' + view.topics.map(t => `${t.id} ${t.title}`).join('; ') : 'The agenda is not set yet.'}`)
  return found.id
}
function motionId(view: Room, given: string) {
  const found = view.motions.find(m => same(m.id, given))
  if (!found) throw Error(`There is no proposal ${given}. ${view.motions.length ? 'Proposals: ' + view.motions.map(m => m.id).join(', ') : 'None has been made yet.'}`)
  return found.id
}
const cut = (text = '', length = 1200) => text.length > length ? text.slice(0, length) + '…' : text

/** Enough to catch up, from the view the journal gives this seat: private notes and unfinished ballots are already out of it. */
export function summary(view: Room, id: string) {
  const name = (by: string) => by === 'user' ? 'The user' : by === 'facilitator' ? 'Facilitator' : by === 'system' ? 'Conference Room' : view.members.find(m => m.id === by)?.name ?? by
  const open = view.motions.find(m => m.status === 'open' || m.status === 'voting')
  return {
    room: view.id, title: view.title, goal: view.goal, status: view.status, ...(view.deadline && { ends: new Date(view.deadline).toISOString() }),
    ...(view.debate && { debate: view.debate }),
    requiredOutputs: view.outputs, you: name(id), currentTopic: currentTopic(view)?.id,
    members: view.members.map(m => ({ name: m.name, role: m.role, status: m.status, opening: cut(m.opening, 600) || undefined })),
    topics: (view.topics ?? []).map(t => {
      const spec = effectiveTopicSpec(view, t)
      return {
        id: t.id, title: t.title, lead: name(t.owner), status: t.status, decide: t.summary,
        format: spec.requiredKind ?? t.format,
        ...(spec.channel ? { channel: spec.channel } : {}),
        ...(spec.needsWording ? { exactWordingRequired: true } : {}),
        ...(spec.adviceOnly ? { adviceOnly: true } : {}),
        outcome: t.outcome,
      }
    }),
    ...(open && { proposal: { id: open.id, topic: open.topic, by: name(open.author), kind: open.kind ?? 'proposal', status: open.status, text: open.text, rationale: open.rationale, evidence: open.evidence } }),
    votes: view.motions.filter(m => m.votes.length).map(m => ({ proposal: m.id, result: m.status, yes: m.votes.filter(v => v.yes).length, no: m.votes.filter(v => !v.yes).length, missing: view.members.filter(s => !m.votes.some(v => v.by === s.id)).map(s => s.name) })),
    messages: discussion(view).slice(-20).map(e => ({ id: e.id, by: name(e.by), kind: e.kind, topic: e.topic, proposal: e.motion, ...(e.replyTo && { replyTo: e.replyTo }), ...(e.stance && { stance: e.stance }), objection: e.objection || undefined, correction: e.correction || undefined, text: cut(e.text) })),
    notebook: view.notebook.slice(-30).map(n => ({ by: name(n.by), label: n.label, text: n.text, source: n.source || undefined })),
  }
}

/** What an invited agent does in a conference. Each call reaches the room at once and shows as a call in the agent's own chat. */
export function participantTools(floor: () => Floor): AgentTool<any>[] {
  const tool = <P extends TSchema>(given: Omit<AgentTool<P>, 'agents'>) => defineTool<P>({ ...given, agents: ['durable'] })
  return [
    tool({
      name: 'join',
      description: 'Accept or decline a Conference Room invitation. Give your independent choice, strongest alternative and what could reverse it. Peers cannot read it until everyone joins. Concerns inform the requested decisions, not extra votes. Only for a room you were invited to.',
      parameters: object({
        room, opening: Type.Optional(line(6000)), concerns: Type.Optional(Type.Array(line(400), { maxItems: 10, description: 'Short questions or points to settle, 2 to 5 is best.' })),
        decline: Type.Optional(Type.Boolean()), reason: Type.Optional(line(1200)),
      }),
      execute({ room, opening, concerns, decline, reason }, run) {
        const by = speaker(run)
        if (decline) {
          floor().act(room, by, { type: 'decline', text: reason ?? 'No reason given.' })
          return 'You declined. The user can see your reason.'
        }
        if (!opening) throw Error('Give your opening position, or decline with a reason.')
        const { members } = floor().act(room, by, { type: 'join', opening, concerns })
        return `You joined. Your opening is recorded. ${members.filter(m => m.status === 'joined').length} of ${members.length} agents have joined.`
      },
    }),
    tool({
      name: 'say',
      description: 'Post an argument, challenge, defense, concession or answer in the Conference Room you joined. Name the open proposal as motion when you talk about it. Set stance to "challenge" to dispute an assumption, framing, tradeoff or colleague even when your own role conditions are met; "object" when you would vote against the wording (also sets objection: true); "concede" when a colleague’s evidence or reasoning changed your mind; or "support" when you back the thesis. Use replyTo with a message ID to address a colleague directly.',
      parameters: object({
        room, text: line(6000), topic: Type.Optional(topic), motion: Type.Optional(motion),
        replyTo: Type.Optional(Type.String({ minLength: 1, maxLength: 128, description: 'The ID of the message you answer, from conference_room_read or your brief.' })),
        stance: Type.Optional(debateStanceSchema),
        objection: Type.Optional(Type.Boolean()),
        correction: Type.Optional(Type.Boolean({ description: 'Flag a factual error or missing requirement in the open motion even if you support the main direction. Give the evidence and repair in text.' })),
      }),
      execute({ room, text, topic, motion, replyTo, stance, objection, correction }, run) {
        const by = speaker(run)
        const view = floor().read(room, by)
        const about = topic === undefined ? undefined : topicId(view, topic)
        // A message on the topic being debated is about its open proposal, named or not.
        const open = view.motions.find(m => (m.status === 'open' || m.status === 'voting') && (!about || m.topic === about))
        const on = motion === undefined ? open?.id : motionId(view, motion)
        floor().act(room, by, { type: 'say', text, topic: on ? undefined : about, motion: on, replyTo, stance, objection, correction })
        const label = stance === 'object' || objection ? ' as an objection' : stance === 'challenge' ? ' as a challenge' : stance === 'concede' ? ' (conceded)' : ''
        return `Posted${on ? ` on ${on}${label}` : label}.`
      },
    }),
    tool({
      name: 'propose',
      description: 'Put the complete usable answer in delivery plus supporting details in text, both voted on together. Use message for copy-ready written wording (text/SMS/email/chat/letter; answer is the exact message to send, not advice about it), conversation for spoken words (answer is the opening, reply handles pushback), decision for a plan, choice or timing, advice for legitimate advice-only, strategy, tradeoffs or boundaries when no exact script was requested, and finding for a factual conclusion. Follow the latest channel guidance without dropping requested exact wording, and never use placeholders such as TBD, N/A, [insert text] or "see rationale". To improve your own open proposal, pass its ID as revises with the full new wording and what changed. Pass counter: true when moving an alternative after the previous proposal was rejected.',
      parameters: object({
        room, topic, text: line(10000), delivery: deliverySchema, rationale: line(4000), evidence: Type.Optional(Type.Array(line(600), { maxItems: 20 })), revises: Type.Optional(motion),
        counter: Type.Optional(Type.Boolean()),
      }),
      execute({ room, topic, text, delivery, rationale, evidence = [], revises, counter }, run) {
        const by = speaker(run)
        const view = floor().read(room, by)
        const { motions } = floor().act(room, by, { type: 'propose', topic: topicId(view, topic), text, delivery, rationale, evidence, parents: revises === undefined ? [] : [motionId(view, revises)], ...(counter ? { counter: true } : {}) })
        return `Your proposal is ${motions.at(-1)!.id}. It is in the room.`
      },
    }),
    tool({
      name: 'vote',
      description: 'Cast your one final ballot on a Conference Room proposal whose vote is open, with your honest reason. Dissent is recorded in the report. Peers see it once the vote closes.',
      parameters: object({ room, motion, yes: Type.Boolean(), reason: line(2000) }),
      execute({ room, motion, yes, reason }, run) {
        const by = speaker(run)
        const id = motionId(floor().read(room, by), motion)
        const { motions, members } = floor().act(room, by, { type: 'vote', motion: id, yes, reason })
        const { status, votes } = motions.find(m => m.id === id)!
        return `Your ${yes ? 'yes' : 'no'} on ${id} is recorded. ${status === 'voting' ? `${votes.length} of ${members.length} agents have voted.` : `Result: ${status}.`}`
      },
    }),
    tool({
      name: 'note',
      description: 'Pin a fact you checked in the Conference Room notebook, with where it comes from: a file and line, a record or an address. Use label for a finding that is only promising, disputed or a dead end.',
      parameters: object({
        room, text: line(2000), label: Type.Optional(Type.Union([Type.Literal('promising'), Type.Literal('disputed'), Type.Literal('dead-end')])), source: Type.Optional(line(600)),
      }),
      execute({ room, text, label = 'promising', source = '' }, run) {
        floor().act(room, speaker(run), { type: 'note', text, label, source })
        return 'Pinned in the notebook.'
      },
    }),
    tool({
      name: 'read',
      description: 'Catch up on a Conference Room you were invited to: its status, topics, open proposal, latest messages, notebook and vote results.',
      parameters: object({ room }),
      execute({ room }, run) {
        const by = speaker(run)
        return JSON.stringify(summary(floor().read(room, by), by))
      },
    }),
  ]
}

/** What a lead may ask about the agents it started. Neither call can restore one or open a room. */
export interface SwarmDesk {
  listSwarm(parentId: string): Promise<SwarmCandidate[]>
  proposeSwarm(parentId: string, input: SwarmProposalInput): Promise<SwarmProposal>
}

const lead = Type.Optional(Type.String({ minLength: 1, maxLength: 128, description: 'Whose swarm: main, or a durable agent’s handle such as durable:1a2b3c4d. Your own when left out.' }))

/** The lead whose swarm a call is about: the caller, unless it names another. */
export function swarmParent({ agent: caller, signal }: ToolRun, given?: string) {
  signal?.throwIfAborted()
  const own = caller === '#main' ? 'main' : /^hobkin:([a-f0-9]{8}):\d+$/.exec(caller)?.[1]
  if (!own) throw Error('Only the main chat or a durable agent can look at a swarm.')
  if (given === undefined) return own
  const named = /^(?:#?(main)|(?:durable:|hobkin:)?([a-f0-9]{8}))$/.exec(given.trim())
  if (!named) throw Error('Name main or a durable agent’s handle, such as durable:1a2b3c4d.')
  return named[1] ?? named[2]!
}

export function swarmTools(desk: () => SwarmDesk): AgentTool<any>[] {
  const tool = <P extends TSchema>(given: Omit<AgentTool<P>, 'agents'>) => defineTool<P>({ ...given, agents: ['main', 'durable'] })
  return [
    tool({
      name: 'list_swarm',
      description: 'List the subagents you started, or that another lead started: what each one did, the files it changed, and whether its own session can really be restored for a conference. Read-only.',
      parameters: object({ agent: lead }),
      async execute({ agent }, run) {
        const parentId = swarmParent(run, agent)
        const agents = await desk().listSwarm(parentId)
        const restorableCount = agents.filter(a => a.restorable).length
        return JSON.stringify({
          parentId, total: agents.length, restorableCount, canProposeConference: restorableCount >= 3,
          agents: agents.map(({ key, name, engine, model, effort, status, summary, changedPaths, restorable, unrestorableReason, sessionKind }) =>
            ({ key, name, engine, model, effort, status, summary: cut(summary), changedPaths, restorable, unrestorableReason, sessionKind })),
        })
      },
    }),
    tool({
      name: 'propose_swarm',
      description: 'Propose a conference between 3–10 finished subagents of one swarm, with an individual role and agenda for each. Call conference_room_list_swarm first and use its keys. Every participant must be restorable, or nothing is proposed. The user sees the proposal in Conference Room with the work each agent did. No agent comes back and no room opens until the user approves it there. List only the user’s requested decisions or artifacts in outputs, one vote per item. Without outputs the goal is the only decision. Pass project, an absolute folder, only when the discussion is about its files. Default 180 minutes.',
      parameters: object({
        title: invitationFields.title, goal: invitationFields.goal, outputs: invitationFields.outputs, reportOnly: invitationFields.reportOnly,
        debate: Type.Optional(debateConfigPatchSchema),
        minutes: Type.Optional(minutes), project: Type.Optional(Type.String({ maxLength: 4096 })), agent: lead,
        participants: Type.Array(object({ key: line(400), role: line(120), agenda: line(1600) }), { minItems: 3, maxItems: 10 }),
      }),
      async execute({ agent, ...input }, run) {
        const { id, status, title, participants, excluded } = await desk().proposeSwarm(swarmParent(run, agent), input)
        return JSON.stringify({
          proposalId: id, status, title,
          participants: participants.map(({ key, name, role, sessionKind }) => ({ key, name, role, sessionKind })),
          excluded: excluded.map(({ key, name, reason }) => ({ key, name, reason })),
          note: 'Pending user approval in Conference Room. No agents were respawned yet.',
        })
      },
    }),
  ]
}
