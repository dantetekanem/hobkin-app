import { Type, type TSchema } from 'typebox'
import { defineTool, type AgentTool, type ToolRun } from '#host/integration-contract.ts'
import type { Room, SeatAction } from './contract.ts'
import { discussion } from './discussion.ts'
import { currentTopic } from './journal-domain.ts'
import { line, object } from './protocol.ts'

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
    requiredOutputs: view.outputs, you: name(id), currentTopic: currentTopic(view)?.id,
    members: view.members.map(m => ({ name: m.name, role: m.role, status: m.status, opening: cut(m.opening, 600) || undefined })),
    topics: (view.topics ?? []).map(t => ({ id: t.id, title: t.title, lead: name(t.owner), status: t.status, decide: t.summary, outcome: t.outcome })),
    ...(open && { proposal: { id: open.id, topic: open.topic, by: name(open.author), status: open.status, text: open.text, rationale: open.rationale, evidence: open.evidence } }),
    votes: view.motions.filter(m => m.votes.length).map(m => ({ proposal: m.id, result: m.status, yes: m.votes.filter(v => v.yes).length, no: m.votes.filter(v => !v.yes).length })),
    messages: discussion(view).slice(-20).map(e => ({ id: e.id, by: name(e.by), kind: e.kind, topic: e.topic, proposal: e.motion, objection: e.objection || undefined, text: cut(e.text) })),
    notebook: view.notebook.slice(-30).map(n => ({ by: name(n.by), label: n.label, text: n.text, source: n.source || undefined })),
  }
}

/** What an invited agent does in a conference. Each call reaches the room at once and shows as a call in the agent's own chat. */
export function participantTools(floor: () => Floor): AgentTool<any>[] {
  const tool = <P extends TSchema>(given: Omit<AgentTool<P>, 'agents'>) => defineTool<P>({ ...given, agents: ['durable'] })
  return [
    tool({
      name: 'join',
      description: 'Accept or decline a Conference Room invitation. Accepting posts your opening position in the room at once and saves the concerns you want settled. Only for a room you were invited to.',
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
        return `You joined. Your opening is in the room. ${members.filter(m => m.status === 'joined').length} of ${members.length} agents have joined.`
      },
    }),
    tool({
      name: 'say',
      description: 'Post an argument, challenge, defense or answer in the Conference Room you joined. Name the open proposal as motion when you talk about it. Set objection to true when you would vote against its wording.',
      parameters: object({
        room, text: line(6000), topic: Type.Optional(topic), motion: Type.Optional(motion),
        replyTo: Type.Optional(Type.String({ minLength: 1, maxLength: 128, description: 'The ID of the message you answer, from conference_room_read.' })), objection: Type.Optional(Type.Boolean()),
      }),
      execute({ room, text, topic, motion, replyTo, objection }, run) {
        const by = speaker(run)
        const view = floor().read(room, by)
        const about = topic === undefined ? undefined : topicId(view, topic)
        // A message on the topic being debated is about its open proposal, named or not.
        const open = view.motions.find(m => (m.status === 'open' || m.status === 'voting') && (!about || m.topic === about))
        const on = motion === undefined ? open?.id : motionId(view, motion)
        floor().act(room, by, { type: 'say', text, topic: on ? undefined : about, motion: on, replyTo, objection })
        return `Posted${on ? ` on ${on}${objection ? ' as an objection' : ''}` : ''}.`
      },
    }),
    tool({
      name: 'propose',
      description: 'Put one concrete decision to the Conference Room on its open topic. To improve your own open proposal, pass its ID as revises with the full new wording and what changed.',
      parameters: object({
        room, topic, text: line(6000), rationale: line(4000), evidence: Type.Optional(Type.Array(line(600), { maxItems: 20 })), revises: Type.Optional(motion),
      }),
      execute({ room, topic, text, rationale, evidence = [], revises }, run) {
        const by = speaker(run)
        const view = floor().read(room, by)
        const { motions } = floor().act(room, by, { type: 'propose', topic: topicId(view, topic), text, rationale, evidence, parents: revises === undefined ? [] : [motionId(view, revises)] })
        return `Your proposal is ${motions.at(-1)!.id}. It is in the room.`
      },
    }),
    tool({
      name: 'vote',
      description: 'Cast your one final ballot on a Conference Room proposal whose vote is open, with your honest reason. Dissent is recorded in the report. Others see it once everyone has voted.',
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
