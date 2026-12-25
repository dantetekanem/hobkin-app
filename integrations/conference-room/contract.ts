/** Plain JSON shared by the native window, journal and coordinator. Times are Unix milliseconds. */
export interface Candidate {
  id: string
  name: string
  project: string
  model: string
  effort: string
  engine: 'pi' | 'claude'
  percent: number
  turns?: number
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
  outputs?: string[]
}
export interface CreateRoom extends ResearchPolicy { title: string; goal: string; project: string; minutes: number; invites: Invite[]; web: boolean }
export interface Concern { question: string; position: string; evidence: string[]; challenge: string; change: string }
export interface Dossier { findings: string; concerns: Concern[]; inspected?: number }
export interface Grouping { title: string; owner: string; concerns: string[] }
export interface Topic extends Grouping {
  id: string
  status: 'open' | 'decided' | 'rejected' | 'resolved' | 'blocked' | 'deferred'
  outcome?: string
  evidence?: string[]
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
  by: string // durable id, 'system' or 'user'
  agent?: string // member associated with a private system log, not its author
  working?: boolean
  kind: string
  text: string
  replyTo?: string
  motion?: string
  topic?: string
  objection?: boolean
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
  evidence: string[]
  challenger: string
  topic?: string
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
  | { type: 'ack' | 'compact' | 'join' }
  | { type: 'decline'; text: string }
  | { type: 'prepare'; notes: string }
  | { type: 'ready'; opening: string; dossier?: Dossier }
  | { type: 'organize'; groups: Grouping[] }
  | { type: 'agenda'; split: string[]; add: Concern[] }
  | { type: 'raise'; concern: Concern }
  | { type: 'observation'; topic: string; status: 'resolved' | 'blocked'; text: string; evidence: string[] }
  | { type: 'draft'; summary: string; body: string }
  | { type: 'review'; approved: boolean; text: string }
  | { type: 'say'; text: string; replyTo?: string; motion?: string; topic?: string; objection?: boolean }
  | { type: 'propose'; topic?: string; text: string; rationale: string; evidence: string[]; parents?: string[] }
  | { type: 'withdraw' | 'call'; motion: string }
  | { type: 'vote'; motion: string; yes: boolean; reason: string }
  | { type: 'note'; text: string; label: Exclude<Classification, 'verified'>; source: string }
  | { type: 'done'; text: string; next?: { decision: number; step: string } | null }
export type OwnerAction =
  | { type: 'cancel'; confirm: true; restart?: true }
  | { type: 'time' | 'extend'; minutes: number }
  | { type: 'guide'; text: string }
  | { type: 'defer'; motion: string }
export type SystemAction =
  | { type: 'expire' }
  | { type: 'stall'; text: string }
  | { type: 'log'; text: string; agent?: string; working?: boolean }
  | { type: 'verify'; text: string; source: string }
export interface Screen {
  version: string
  agents: Candidate[]
  rooms: RoomHeader[]
  room?: Room
  problem?: string
}

/** Derive labels without rewriting the archive. Legacy links to approvals start independent proposals. */
export function proposalLabels(motions: readonly Motion[]) {
  const labels = new Map<string, string>()
  const revisions = new Map<string, { number: number; version: number }>()
  let count = 0
  for (const m of motions) {
    const parents = m.parents.flatMap(id => revisions.get(id) ?? [])
    const number = parents[0]?.number ?? ++count
    const version = 1 + Math.max(0, ...parents.map(p => p.version))
    labels.set(m.id, `Proposal ${number}${version > 1 ? ` · revision ${version}` : ''}`)
    if (m.status !== 'approved') revisions.set(m.id, { number, version })
  }
  return labels
}
