import { proposalLabels } from './contract.ts'
import type {
  CreateRoom, Entry, Member, Motion, Note, OwnerAction, Room, Seat, SeatAction, SystemAction,
} from './contract.ts'

function requireState(valid: unknown, message: string): asserts valid {
  if (!valid) throw new Error(message)
}

function text(value: string): string {
  requireState(typeof value === 'string' && value.trim(), 'Expected nonempty text')
  return value.trim()
}

function duration(minutes: number, from: number) {
  const deadline = from + minutes * 60_000
  requireState(Number.isSafeInteger(minutes) && minutes > 0 && Number.isFinite(new Date(deadline).getTime()), 'Invalid duration')
  return deadline
}

function entry(room: Room, at: number, by: string, kind: string, message: string, links?: Pick<Entry, 'motion' | 'replyTo' | 'agent' | 'working' | 'next'>) {
  const item: Entry = { id: crypto.randomUUID(), at, by, kind, text: message }
  if (links?.motion !== undefined) item.motion = links.motion
  if (links?.replyTo !== undefined) item.replyTo = links.replyTo
  if (links?.agent !== undefined) item.agent = links.agent
  if (links?.working !== undefined) item.working = links.working
  if (links?.next !== undefined) item.next = links.next
  room.entries.push(item)
}

export function invite(input: CreateRoom, seats: Seat[], now: number, notebook: Note[]): Room {
  const { project, invites, minutes = 180, web } = input
  requireState((project === '' || project === text(project)) && typeof web === 'boolean', 'Invalid project or web option')
  duration(minutes, now)
  requireState(seats.length >= 3 && seats.length <= 10 && invites.length === seats.length, 'Choose 3–10 agents')
  requireState(new Set(invites.map(i => i.id)).size === seats.length, 'Duplicate invitation')
  const members = invites.map(({ id, role, agenda }): Member => {
    const seat = seats.find(s => s.id === id)
    requireState(id === text(id) && id !== 'user' && id !== 'system' && seat !== undefined, 'Invalid agent')
    requireState(Number.isFinite(seat.percent) && seat.percent >= 0, 'Missing context usage')
    return { id, project, name: seat.name, engine: seat.engine, model: seat.model, effort: seat.effort,
      percent: seat.percent, ...(seat.pet && { pet: seat.pet }), role: text(role), agenda: text(agenda), status: 'invited' }
  })
  const room: Room = {
    id: crypto.randomUUID(), revision: 0, title: text(input.title), project, goal: text(input.goal),
    web, minutes, createdAt: now, status: 'inviting', members, entries: [], motions: [], notebook, done: [],
  }
  entry(room, now, 'user', 'create', room.goal)
  return room
}

function member(room: Room, by: string) {
  const seat = room.members.find(m => m.id === by)
  requireState(seat, 'Not a member of this room')
  return seat
}

// Only called on a freshly decoded snapshot, never on the stored owner state.
export function redact(room: Room, by: string) {
  member(room, by)
  for (const m of room.members) {
    if (m.id !== by) delete m.notes
    if (room.deadline === undefined && m.id !== by) delete m.opening
  }
  for (const m of room.motions) {
    if (m.votes.length < room.members.length) m.votes = []
  }
  room.entries = room.entries.filter(e => visible(room, e))
  return room
}

function visible(room: Room, e: Entry) {
  return e.kind !== 'log' && (e.kind !== 'vote' || room.motions.some(m => m.id === e.motion && m.votes.length === room.members.length))
}

function report(room: Room) {
  const labels = proposalLabels(room.motions)
  const summary = room.motions.map(m => {
    const votes = m.votes.length === room.members.length
      ? m.votes.map(v => `${member(room, v.by).name} (${v.yes ? 'yes' : 'no'}): ${v.reason}`)
      : []
    return [`${labels.get(m.id)} · ${m.status} — ${m.text}`, `Rationale: ${m.rationale}`, ...m.evidence, ...votes].join('\n')
  })
  const conclusions = room.done.map(by => {
    const confirmation = room.entries.findLast(e => e.kind === 'done' && e.by === by)
    requireState(confirmation, 'Missing goal confirmation')
    return `${member(room, by).name}: ${confirmation.text}`
  })
  const approved = room.motions.filter(m => m.status === 'approved')
  return [
    `${room.title} — ${room.status}`, `Goal: ${room.goal}`,
    `Summary: ${room.done.length}/${room.members.length} members confirmed the goal. Approved decisions: ${approved.length}. Recorded versions: ${room.motions.length}.`,
    ...conclusions, ...summary, 'Suggested post-work (recommendations only; no permission to act):',
    ...(approved.length ? approved.map(m => `Review implementation of: ${m.text}`) : ['Review unresolved issues with the owner.']),
  ].join('\n\n')
}

function active(room: Room) {
  return room.motions.find(m => m.status === 'open' || m.status === 'voting')
}

function target(room: Room, id: string) {
  const current = active(room)
  requireState(current && current.id === id, 'No matching active proposal')
  return current
}

function normalized(value: string) { return value.toLowerCase().replace(/\s+/g, ' ') }

function propose(room: Room, by: string, action: Extract<SeatAction, { type: 'propose' }>) {
  const { parents = [] } = action
  const proposal = text(action.text), rationale = text(action.rationale)
  requireState(Array.isArray(action.evidence) && Array.isArray(parents) && new Set(parents).size === parents.length, 'Invalid evidence or parents')
  const evidence = action.evidence.map(text)
  const previous = parents.map(id => {
    const m = room.motions.find(p => p.id === id)
    requireState(m, 'Unknown parent proposal')
    requireState(m.status !== 'approved', 'Approved proposals are final; start a separate proposal')
    requireState(m.status === 'rejected' || m.status === 'withdrawn' || m.status === 'open', 'Proposal cannot be revised')
    return m
  })
  // Citing an older version alone must not fork a second v2 or bypass a later approval.
  for (const m of room.motions) {
    if (m.parents.some(id => parents.includes(id))) requireState(parents.includes(m.id), 'Link the latest revision')
  }
  const current = active(room)
  if (current) {
    requireState(current.status === 'open' && current.author === by && previous.includes(current), 'Only the author can amend an open proposal')
  }
  const changed = (m: Motion) => normalized(m.rationale) !== normalized(rationale)
    || evidence.some(source => !m.evidence.map(normalized).includes(normalized(source)))
  const repeats = room.motions.filter(m => normalized(m.text) === normalized(proposal))
  requireState(!repeats.some(m => m.status === 'approved'), 'This decision is already approved')
  requireState(repeats.every(changed) && previous.every(changed), 'Provide new rationale or evidence')
  const last = repeats.at(-1)
  requireState(!last || previous.includes(last), 'Link the previous version')

  const after = room.motions.at(-1)?.challenger ?? by
  const index = room.members.findIndex(m => m.id === after)
  const next = room.members[(index + 1) % room.members.length]
  const challenger = next.id === by ? room.members[(index + 2) % room.members.length].id : next.id
  const motion: Motion = { id: crypto.randomUUID(), version: 1 + Math.max(0, ...previous.map(m => m.version)),
    parents, author: by, text: proposal, rationale, evidence, challenger, status: 'open', votes: [] }
  // One journal revision closes the old proposal and appends its replacement.
  if (current) current.status = 'superseded'
  room.motions.push(motion)
  room.done = []
  return motion
}

function note(room: Room, by: string, label: Note['label'], message: string, source: string) {
  room.notebook.push({ id: crypto.randomUUID(), room: room.id, by, label, text: text(message), source: text(source) })
}

export function agentAction(room: Room, by: string, action: SeatAction, now: number) {
  const seat = member(room, by)
  const record = (message: string, motion?: string, replyTo?: string) => entry(room, now, by, action.type, message, { motion, replyTo })
  if (room.status === 'inviting') {
    switch (action.type) {
      case 'ack':
        requireState(seat.status === 'invited', 'Already acknowledged')
        seat.status = 'acknowledged'
        return record('Invitation acknowledged')
      case 'decline':
        requireState(seat.status !== 'joined', 'Already joined')
        seat.status = 'declined'
        room.status = 'stalled'
        return record(text(action.text))
      case 'prepare':
        requireState(seat.status === 'acknowledged', 'Acknowledge before preparing')
        seat.notes = text(action.notes)
        seat.status = 'preparing'
        return record('Private preparation saved')
      case 'compact':
        requireState(seat.status === 'preparing' && seat.percent > 50 && !seat.compacted, 'Compaction not required')
        seat.compacted = true
        return record('Host confirmed compaction')
      case 'ready':
        requireState(seat.status === 'preparing' && (seat.percent <= 50 || seat.compacted), 'Prepare and complete required compaction first')
        seat.opening = text(action.opening)
        seat.status = 'ready'
        return record('Opening sealed')
      case 'join':
        requireState(seat.status === 'ready' && room.members.every(m => m.status === 'ready' || m.status === 'joined'), 'Everyone must be ready')
        seat.status = 'joined'
        if (room.members.every(m => m.status === 'joined')) {
          room.status = 'live'
          room.deadline = duration(room.minutes, now)
        }
        return record('Joined')
      default: throw new Error('Wait for everyone to join')
    }
  }
  requireState(room.status === 'live' && seat.status === 'joined', 'Conference is not live')
  switch (action.type) {
    case 'say': {
      const { motion, replyTo } = action
      if (motion !== undefined) requireState(room.motions.some(m => m.id === motion), 'Unknown proposal')
      if (replyTo !== undefined) requireState(room.entries.some(e => e.id === replyTo && visible(room, e)), 'Unknown reply target')
      return record(text(action.text), motion, replyTo)
    }
    case 'propose': {
      const m = propose(room, by, action)
      return record(m.text, m.id)
    }
    case 'withdraw': {
      const m = target(room, action.motion)
      requireState(m.author === by && m.status === 'open', 'Only the author can withdraw before voting')
      m.status = 'withdrawn'
      return record('Withdrawn', m.id)
    }
    case 'call': {
      const m = target(room, action.motion)
      requireState(m.status === 'open' && room.entries.some(e => e.kind === 'say' && e.by === m.challenger && e.motion === m.id), 'Require a challenge before voting')
      m.status = 'voting'
      return record('Voting opened', m.id)
    }
    case 'vote': {
      const m = target(room, action.motion)
      requireState(m.status === 'voting' && !m.votes.some(v => v.by === by) && typeof action.yes === 'boolean', 'Not voting or already voted')
      const reason = text(action.reason)
      m.votes.push({ by, yes: action.yes, reason })
      if (m.votes.length === room.members.length) {
        m.status = m.votes.filter(v => v.yes).length * 3 >= room.members.length * 2 ? 'approved' : 'rejected'
      }
      return record(`${action.yes ? 'Yes' : 'No'}: ${reason}`, m.id)
    }
    case 'note':
      requireState(['promising', 'disputed', 'dead-end'].includes(action.label), 'Agents cannot verify facts')
      note(room, by, action.label, action.text, action.source)
      return record(text(action.text))
    case 'done': {
      requireState(!active(room) && !room.done.includes(by), 'Resolve proposals first; one confirmation per member')
      const conclusion = text(action.text)
      if (action.next) {
        const { decision, step } = action.next
        const motion = room.motions[decision - 1]
        requireState(Number.isSafeInteger(decision) && motion?.status === 'approved', 'Choose an approved decision or set next to null')
        const next = text(step)
        requireState([...next].length <= 400, 'Keep the next step under 401 characters')
        entry(room, now, by, 'done', conclusion + '\nNext in my chat: ' + next, {motion: motion.id, next})
      } else record(action.next === null ? conclusion + '\nNo follow-up for me.' : conclusion)
      room.done.push(by)
      if (room.done.length === room.members.length) {
        room.status = 'completed'
        room.report = report(room)
      }
      return
    }
    default: throw new Error('Invalid discussion action')
  }
}

function mutable(room: Room) {
  requireState(room.status !== 'cancelled' && room.status !== 'completed', 'Conference closed')
}

export function ownerAction(room: Room, action: OwnerAction, now: number) {
  mutable(room)
  const record = (message: string, motion?: string) => entry(room, now, 'user', action.type, message, { motion })
  if (action.type === 'cancel') {
    requireState(action.confirm === true, 'Confirm cancellation')
    room.status = 'cancelled'
    room.report = report(room)
    return record(action.restart ? 'Conference cancelled after host restart. No requests were replayed.' : 'Conference cancelled')
  }
  if (action.type === 'extend') {
    duration(action.minutes, now)
    room.minutes += action.minutes
    duration(room.minutes, room.createdAt)
    if (room.deadline !== undefined) room.deadline = duration(action.minutes, Math.max(now, room.deadline))
    if (room.status === 'expired') {
      room.status = 'live'
      delete room.report
    }
    return record(`Extended by ${action.minutes} minutes`)
  }
  requireState(room.status !== 'expired', 'Extend the expired conference first')
  switch (action.type) {
    case 'time': {
      const from = room.deadline === undefined ? now : room.deadline - room.minutes * 60_000
      const deadline = duration(action.minutes, from)
      room.minutes = action.minutes
      if (room.deadline !== undefined) room.deadline = deadline
      return record(`Duration set to ${room.minutes} minutes`)
    }
    case 'guide':
      if (room.status === 'stalled') {
        room.status = room.deadline === undefined ? 'inviting' : 'live'
        for (const seat of room.members) if (seat.status === 'declined') seat.status = 'invited'
      }
      return record(text(action.text))
    case 'defer': {
      const m = target(room, action.motion)
      m.status = 'deferred'
      return record('Deferred by owner', m.id)
    }
    default: throw new Error('Invalid owner action')
  }
}

export function due(room: Room, now: number) {
  return (room.status === 'live' || room.status === 'stalled') && room.deadline !== undefined && now >= room.deadline
}

export function systemAction(room: Room, action: SystemAction, now: number) {
  mutable(room)
  requireState(room.status !== 'expired', 'Conference expired')
  const record = (message: string) => entry(room, now, 'system', action.type, message)
  switch (action.type) {
    case 'expire':
      requireState(due(room, now), 'Deadline not reached')
      room.status = 'expired'
      room.report = report(room)
      return record('Time expired')
    case 'stall':
      room.status = 'stalled'
      return record(text(action.text))
    case 'log': {
      requireState(Object.keys(action).every(key => ['type', 'text', 'agent', 'working'].includes(key)), 'Invalid log field')
      const { agent, working } = action
      if (agent !== undefined) member(room, agent)
      requireState(working === undefined || typeof working === 'boolean', 'Invalid activity state')
      return entry(room, now, 'system', action.type, text(action.text), { agent, working })
    }
    case 'verify':
      note(room, 'system', 'verified', action.text, action.source)
      return record(text(action.text))
    default: throw new Error('Invalid system action')
  }
}
