import type { Delivery } from './protocol.ts'
import type { DebateConfig, DebateConfigPatch, DebateStance } from './debate-config.ts'

/** Plain JSON shared by the native window, journal and coordinator. Times are Unix milliseconds. */
export interface Candidate {
  id: string
  name: string
  project: string
  model: string
  effort: string
  engine: 'pi' | 'claude' | 'antigravity'
  percent: number
  turns?: number
  /** An agent busy in its own chat can still be invited. Its conference turn waits for that work. */
  state?: 'waiting' | 'working'
  pet?: string
}
export interface Invite { id: string; role: string; agenda: string }
export interface ResearchPolicy {
  isolated?: boolean
  reportOnly?: boolean
  requireSources?: boolean
  /** Existing durable agents already hold completed context; skip new research and go straight to opening + agenda. */
  noResearch?: boolean
  /** Host-derived, never accepted from a participant or an invitation. */
  prepared?: boolean
  /** Host-derived: agents keep their own chats and tools, and every contribution is one of their tool calls. */
  tools?: boolean
  outputs?: string[]
  /** Resolved debate steering rules stored on the room, or a partial patch supplied at creation. */
  debate?: DebateConfig
}
export interface CreateRoom extends Omit<ResearchPolicy, 'debate'> {
  title: string
  goal: string
  project: string
  minutes: number
  invites: Invite[]
  web: boolean
  debate?: DebateConfigPatch
}
export interface Concern { question: string; position: string; evidence: string[]; challenge: string; change: string }
export interface Dossier { findings: string; concerns: Concern[]; inspected?: number }
export interface Grouping { title: string; owner: string; concerns: string[] }
export interface Topic extends Grouping {
  id: string
  /** The Facilitator’s one line on what this topic has to decide. */
  summary?: string
  status: 'open' | 'decided' | 'rejected' | 'resolved' | 'blocked' | 'deferred'
  outcome?: string
  evidence?: string[]
  format?: Delivery['kind']
  /** Active communication channel for this topic when constrained by request or user guidance (e.g. text, email, phone). */
  channel?: string
  /** Number of times this topic was reopened after a channel/guidance change (bounded). */
  reopenCount?: number
  /** True once a rejected topic has already been reopened for its single counter-proposal pass. */
  counterUsed?: boolean
}
export interface Review { by: string; approved: boolean; text: string }
export type Seat = Candidate & Invite
export interface Member extends Seat {
  status: 'invited' | 'acknowledged' | 'preparing' | 'ready' | 'joined' | 'left' | 'declined'
  notes?: string
  compacted?: boolean
  opening?: string
  dossier?: Dossier
}
export interface Entry {
  id: string
  at: number
  by: string // durable id, 'system', 'facilitator' or 'user'
  agent?: string // member associated with a private system log, not its author
  working?: boolean
  kind: string
  text: string
  replyTo?: string
  motion?: string
  topic?: string
  objection?: boolean
  correction?: boolean
  /** Explicit debate stance on a live `say` message. */
  stance?: DebateStance
  /** Speakers targeted by a Facilitator `floor` round, or metadata for pause/resume replay. */
  speakers?: string[]
  /** Distinguishes floor rounds: normal peer clash, anti-rubber-stamp pressure test, or counter-proposal pitch. */
  floorKind?: 'clash' | 'rubber-stamp' | 'counter-pitch'
  /** A volunteered step, not a command or proof of execution. Only on a final confirmation. */
  next?: string
}
export interface Ballot { by: string; yes: boolean; reason: string }
export interface Motion {
  id: string
  version: number
  parents: string[]
  author: string
  text: string
  rationale: string
  /** Included verbatim in text before any peer reads or votes on the motion. */
  delivery?: Delivery
  /** Set when a previously settled motion was superseded by a later user channel/guidance change. */
  supersededReason?: string
  evidence: string[]
  challenger: string
  topic?: string
  /** Distinguishes an owner proposal from a challenger's counter-proposal after rejection. */
  kind?: 'proposal' | 'counter'
  status: 'open' | 'voting' | 'approved' | 'rejected' | 'superseded' | 'withdrawn' | 'deferred'
  votes: Ballot[]
}
export type Classification = 'verified' | 'promising' | 'disputed' | 'dead-end'
export interface Note { id: string; by: string; text: string; label: Classification; source: string; room: string }
export interface Room extends ResearchPolicy {
  /** Absent on historical archives. Only public agenda data survives preparation. */
  topics?: Topic[]
  extra?: { by: string; concern: Concern }[]
  agendaChecks?: string[]
  draft?: string
  reviews?: Review[]
  reporter?: string
  id: string
  revision: number
  title: string
  project: string
  goal: string
  web: boolean
  createdAt: number
  minutes: number
  deadline?: number
  status: 'inviting' | 'live' | 'stalled' | 'expired' | 'cancelled' | 'completed'
  members: Member[]
  entries: Entry[]
  motions: Motion[]
  notebook: Note[]
  done: string[]
  report?: string
}
export type RoomHeader = Pick<Room, 'id' | 'title' | 'project' | 'status' | 'createdAt' | 'goal' | 'revision'>
export interface DeleteRoom { room: string; revision: number; confirm: true }
export type SeatAction =
  | { type: 'ack' | 'compact' }
  /** With an opening, the live acceptance of a room that uses tools. Without one, the last step of a sealed preparation. */
  | { type: 'join'; opening?: string; concerns?: string[] }
  | { type: 'decline'; text: string }
  | { type: 'prepare'; notes: string }
  | { type: 'ready'; opening: string; dossier?: Dossier }
  | { type: 'organize'; groups: Grouping[] }
  | { type: 'agenda'; split: string[]; add: Concern[] }
  | { type: 'raise'; concern: Concern }
  | { type: 'observation'; topic: string; status: 'resolved' | 'blocked'; text: string; evidence: string[] }
  | { type: 'draft'; summary: string; body: string }
  | { type: 'review'; approved: boolean; text: string }
  | { type: 'say'; text: string; replyTo?: string; motion?: string; topic?: string; objection?: boolean; stance?: DebateStance; correction?: boolean }
  | { type: 'propose'; topic?: string; text: string; rationale: string; evidence: string[]; parents?: string[]; counter?: boolean; delivery?: Delivery }
  | { type: 'withdraw' | 'call'; motion: string }
  | { type: 'vote'; motion: string; yes: boolean; reason: string }
  | { type: 'note'; text: string; label: Exclude<Classification, 'verified'>; source: string }
  | { type: 'done'; text: string; next?: { decision: number; step: string } | null }
export type OwnerAction =
  | { type: 'cancel'; confirm: true; restart?: true }
  | { type: 'time' | 'extend'; minutes: number }
  | { type: 'guide'; text: string }
  | { type: 'require'; text: string }
  | { type: 'defer'; motion: string }
export type SystemAction =
  | { type: 'expire' }
  | { type: 'stall'; text: string }
  | { type: 'log'; text: string; agent?: string; working?: boolean }
  | { type: 'verify'; text: string; source: string }
  /** The Facilitator keeps order in a room that uses tools. It never proposes, objects or votes. */
  | { type: 'facilitator_organize'; topics: (Grouping & { summary: string; format?: Delivery['kind']; channel?: string })[] }
  | { type: 'facilitator_note'; text: string; topic?: string; motion?: string; correction?: boolean }
  | { type: 'facilitator_floor'; topic: string; motion: string; speakers: string[]; floorKind: 'clash' | 'rubber-stamp' | 'counter-pitch'; text: string }
  | { type: 'facilitator_reopen_counter'; topic: string; owner: string; text: string }
  | { type: 'facilitator_reopen_guidance'; topic: string; format?: Delivery['kind']; channel?: string; text: string }
  | { type: 'facilitator_call_vote'; motion: string; text: string }
  /** Counts the ballots in hand when an agent never cast one. A missing ballot is not a yes. */
  | { type: 'facilitator_close_vote'; motion: string }
  | { type: 'facilitator_block'; topic: string; text: string }
  | { type: 'facilitator_unresolved'; motion: string }
  | { type: 'facilitator_report'; report: string }
/** One agent of a finished swarm whose own session the host can reopen, and what it would do in the conference. */
export interface SwarmProposalParticipant {
  key: string
  name: string
  role: string
  agenda: string
  engine: 'pi' | 'claude'
  model: string
  effort: string
  sessionKind: 'pi' | 'claude'
  summary: string
  changedPaths?: string[]
}
export interface SwarmExcludedAgent { key: string; name: string; engine: string; summary: string; reason: string }
/** The reason kept for an agent that could be restored, but that the proposal leaves out. */
export const notInvited = 'Restorable, but not invited to this conference.'
/** A conference an agent asks for. Nothing is restored and no room opens until the user approves it. */
export interface SwarmProposal {
  id: string
  parentId: string
  title: string
  goal: string
  outputs: string[]
  reportOnly: boolean
  minutes: number
  project: string
  debate?: DebateConfigPatch
  createdAt: number
  status: 'pending' | 'approved' | 'dismissed'
  roomId?: string
  participants: SwarmProposalParticipant[]
  excluded: SwarmExcludedAgent[]
}
export interface SwarmProposalInput {
  title: string
  goal: string
  outputs?: string[]
  reportOnly?: boolean
  minutes?: number
  project?: string
  debate?: DebateConfigPatch
  participants: { key: string; role: string; agenda: string }[]
}
export interface SwarmApproval { proposalId: string; roomId: string; agents: { key: string; id: string; name: string }[] }
/** Compact, derived sidebar digest of a conference. Never authoritative and never shown to agents. */
export interface LiveSummary {
  /** Room revision covered by the latest completed summary pass. */
  revision: number
  /** Last discussion item ID summarized so far, if any. */
  throughEntryId?: string
  /** One or two short sentences on what is happening right now. */
  now: string
  /** Short one-line summaries keyed by discussion item ID. */
  entries: Record<string, string>
  /** True while a background summary pass is running for this room. */
  updating?: boolean
  /** Unix ms when the last summary pass completed. */
  updatedAt?: number
}
export interface Screen {
  version: string
  agents: Candidate[]
  rooms: RoomHeader[]
  /** Only the ones waiting for the user. */
  proposals?: SwarmProposal[]
  /** Saved default debate settings for new conferences. */
  settings?: DebateConfig
  room?: Room
  /** Compact live sidebar summary for the selected room, when available. */
  liveSummary?: LiveSummary
  problem?: string
}

/** Ballots stay secret until the vote settles. A room that uses tools can settle one with a ballot missing. */
export const counted = (room: Room, motion: Motion) => motion.votes.length === room.members.length ||
  room.tools === true && (motion.status === 'approved' || motion.status === 'rejected' || Boolean(motion.supersededReason && motion.votes.length))

/** Derive labels without rewriting the archive. Legacy links to approvals start independent proposals. */
export function proposalLabels(motions: readonly Motion[]) {
  const labels = new Map<string, string>()
  const revisions = new Map<string, { number: number; version: number }>()
  let count = 0
  for (const m of motions) {
    const parents = m.parents.flatMap(id => revisions.get(id) ?? [])
    const number = parents[0]?.number ?? ++count
    const version = 1 + Math.max(0, ...parents.map(p => p.version))
    const kind = m.kind === 'counter' ? 'Counter-proposal' : 'Proposal'
    labels.set(m.id, `${kind} ${number}${version > 1 ? ` · revision ${version}` : ''}`)
    if (m.status !== 'approved') revisions.set(m.id, { number, version })
  }
  return labels
}
