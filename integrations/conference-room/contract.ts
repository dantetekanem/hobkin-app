/** Plain JSON shared by the native window, journal and coordinator. Times are Unix milliseconds. */
export interface Candidate {
  id: string
  name: string
  project: string
  model: string
  effort: string
  engine: 'pi' | 'claude'
  percent: number
  pet?: string
}
export interface Invite { id: string; role: string; agenda: string }
export interface CreateRoom { title: string; goal: string; project: string; minutes: number; invites: Invite[]; web: boolean }
export type Seat = Candidate & Invite
export interface Member extends Seat {
  status: 'invited' | 'acknowledged' | 'preparing' | 'ready' | 'joined' | 'left' | 'declined'
  notes?: string
  compacted?: boolean
  opening?: string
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
  status: 'open' | 'voting' | 'approved' | 'rejected' | 'superseded' | 'withdrawn' | 'deferred'
  votes: Ballot[]
}
export type Classification = 'verified' | 'promising' | 'disputed' | 'dead-end'
export interface Note { id: string; by: string; text: string; label: Classification; source: string; room: string }
export interface Room {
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
export type RoomHeader = Pick<Room, 'id' | 'title' | 'project' | 'status' | 'createdAt' | 'goal'>
export type SeatAction =
  | { type: 'ack' | 'compact' | 'join' }
  | { type: 'decline'; text: string }
  | { type: 'prepare'; notes: string }
  | { type: 'ready'; opening: string }
  | { type: 'say'; text: string; replyTo?: string; motion?: string }
  | { type: 'propose'; text: string; rationale: string; evidence: string[]; parents?: string[] }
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
