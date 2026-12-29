import { Check } from 'typebox/value'
import { deliverySchema } from './protocol.ts'
import { allCovered, deliver, effectiveTopicSpec, facilitatedReport, findStaleSettledTopic, invalidateReview, MAX_GUIDANCE_REOPENS, missingBallots, pendingCorrections, raise, reconcile, recordResult, reviseAgenda, reviewedDraft, staleGuidanceForTopic, subject, unresolved, validateConcern, validateProposalArtifact } from './deliberation.ts'
import { counted, proposalLabels } from './contract.ts'
import type {
  CreateRoom, Entry, Member, Motion, Note, OwnerAction, Room, Seat, SeatAction, SystemAction,
} from './contract.ts'
import { DEBATE_STANCES, DEFAULT_DEBATE_CONFIG, mergeDebateConfig, normalizeDebateConfig, passesVote } from './debate-config.ts'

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

function entry(room: Room, at: number, by: string, kind: string, message: string, links?: Pick<Entry, 'motion' | 'replyTo' | 'agent' | 'working' | 'next' | 'topic' | 'objection' | 'correction' | 'stance' | 'speakers' | 'floorKind'>) {
  const item: Entry = { id: crypto.randomUUID(), at, by, kind, text: message }
  if (links?.motion !== undefined) item.motion = links.motion
  const topic = links?.topic ?? (links?.motion && room.motions.find(m=>m.id===links.motion)?.topic)
  if (topic) item.topic = topic
  if (links?.objection !== undefined) item.objection = links.objection
  if (links?.correction) item.correction = true
  if (links?.stance !== undefined) item.stance = links.stance
  if (links?.speakers !== undefined) item.speakers = links.speakers
  if (links?.floorKind !== undefined) item.floorKind = links.floorKind
  if (links?.replyTo !== undefined) item.replyTo = links.replyTo
  if (links?.agent !== undefined) item.agent = links.agent
  if (links?.working !== undefined) item.working = links.working
  if (links?.next !== undefined) item.next = links.next
  room.entries.push(item)
}

export function invite(input: CreateRoom, seats: Seat[], now: number, notebook: Note[]): Room {
  const { project, invites, minutes = 180, web } = input
  if (input.prepared) requireState(input.requireSources && input.reportOnly && input.isolated, 'Completed research requires an isolated report-only source.')
  if (input.noResearch) requireState(!input.requireSources, 'Existing-context conferences do not screen an external source.')
  requireState((project === '' || project === text(project)) && typeof web === 'boolean', 'Invalid project or web option')
  duration(minutes, now)
  requireState(seats.length >= 3 && seats.length <= 10 && invites.length === seats.length, 'Choose 3–10 agents')
  requireState(new Set(invites.map(i => i.id)).size === seats.length, 'Duplicate invitation')
  const members = invites.map(({ id, role, agenda }): Member => {
    const seat = seats.find(s => s.id === id)
    requireState(id === text(id) && !['user', 'system', 'facilitator'].includes(id) && seat !== undefined, 'Invalid agent')
    requireState(Number.isFinite(seat.percent) && seat.percent >= 0, 'Missing context usage')
    return { id, project, name: seat.name, engine: seat.engine, model: seat.model, effort: seat.effort,
      percent: seat.percent, ...(seat.turns !== undefined && { turns: seat.turns }), ...(seat.pet && { pet: seat.pet }), role: text(role), agenda: text(agenda), status: 'invited' }
  })
  const debate = input.tools || input.debate ? mergeDebateConfig(DEFAULT_DEBATE_CONFIG, input.debate) : undefined
  const room: Room = {
    id: crypto.randomUUID(), revision: 0, title: text(input.title), project, goal: text(input.goal),
    web, minutes, createdAt: now, status: 'inviting', members, entries: [], motions: [], notebook, done: [],
    isolated:input.isolated===true, reportOnly:input.reportOnly===true, requireSources:input.requireSources===true,
    ...(input.prepared ? { prepared:true } : {}),
    ...(input.noResearch ? { noResearch:true } : {}),
    ...(input.tools ? { tools:true } : {}),
    ...(debate ? { debate } : {}),
    outputs:input.tools && !input.outputs?.length ? [text(input.goal)] : input.outputs?.map(text) ?? [], topics:[], reviews:[],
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
  }
  if (room.deadline === undefined) {
    if (room.tools) {
      for (const m of room.members) if (m.id !== by) {
        delete m.opening
        delete m.dossier
      }
    } else room.members = room.members.filter(m=>m.id===by)
    room.notebook = room.tools ? room.notebook.filter(n => n.by === by && n.room === room.id) : []
    room.entries = room.entries.filter(e=>e.by===by || e.by==='user')
  }
  for (const m of room.motions) {
    if (!counted(room, m)) m.votes = []
  }
  room.entries = room.entries.filter(e => visible(room, e))
  return room
}

function visible(room: Room, e: Entry) {
  return e.kind !== 'log' && (e.kind !== 'vote' || room.motions.some(m => m.id === e.motion && counted(room, m)))
}

function report(room: Room) {
  const labels = proposalLabels(room.motions)
  const summary = room.motions.map(m => {
    const votes = counted(room, m)
      ? m.votes.map(v => `${member(room, v.by).name} (${v.yes ? 'yes' : 'no'}): ${v.reason}`)
      : []
    return [`${labels.get(m.id)} · ${m.status} — ${m.text}`, `Rationale: ${m.rationale}`, ...m.evidence,
      ...votes, counted(room, m) && missingBallots(room, m)].filter(Boolean).join('\n')
  })
  if (room.tools) {
    const unresolved = (room.outputs ?? []).filter((_, i) =>
      !room.topics?.some(t => t.status === 'decided' && t.concerns.includes('G' + (i + 1))))
    return [`${room.title} — ${room.status}`, `Goal: ${room.goal}`, ...unresolved.map(o => 'Unresolved: ' + o), ...summary].join('\n\n')
  }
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
  const { delivery } = action
  const body = text(action.text), rationale = text(action.rationale)
  if (room.tools) {
    requireState(Check(deliverySchema, delivery), 'Give a complete delivery for this vote: decision, message, conversation, advice or finding.')
    const targetTopic = room.topics?.find(t => t.id === action.topic)
    if (targetTopic && delivery) {
      const spec = effectiveTopicSpec(room, targetTopic)
      const violations = validateProposalArtifact(spec, delivery, body)
      if (violations.length) throw new Error(violations[0]!.message)
    }
  }
  const proposal = room.tools && delivery ? deliver(delivery) + '\n\n' + body : body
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
    if (room.tools) requireState(normalized(current.text) !== normalized(proposal), 'Revise the actual wording, not only the rationale.')
  }
  const changed = (m: Motion) => normalized(m.rationale) !== normalized(rationale)
    || evidence.some(source => !m.evidence.map(normalized).includes(normalized(source)))
  const reopenStart = room.tools && action.topic ? topicTrackStart(room, action.topic) : -1
  const currentTrackIds = reopenStart < 0 ? undefined : new Set(
    room.entries.slice(reopenStart + 1).filter(e => e.kind === 'propose' && e.motion).map(e => e.motion!),
  )
  const repeats = room.motions.filter(m =>
    normalized(m.text) === normalized(proposal)
    && !(room.tools && m.supersededReason)
    && (!currentTrackIds || m.topic !== action.topic || currentTrackIds.has(m.id)),
  )
  requireState(!repeats.some(m => m.status === 'approved'), 'This decision is already approved')
  requireState(repeats.every(changed) && previous.every(changed), 'Provide new rationale or evidence')
  const last = repeats.at(-1)
  requireState(!last || previous.includes(last), 'Link the previous version')

  const linked = previous.at(-1)
  if (previous.some(m=>m.topic!==action.topic)) throw Error('A revision cannot change the subject.')
  const prior = room.topics?.find(t=>t.id===action.topic)
  if (prior?.status==='rejected' && linked?.status==='rejected' && !room.draft) {
    prior.status='open'
    delete prior.outcome
    delete prior.evidence
  }
  const topic = subject(room,action.topic)
  const after = room.motions.at(-1)?.challenger ?? by
  const index = room.members.findIndex(m => m.id === after)
  const next = room.members[(index + 1) % room.members.length]
  const challenger = next.id === by ? room.members[(index + 2) % room.members.length].id : next.id
  // Agents quote a proposal back to a tool, so give it a short name. In these rooms every peer is a challenger.
  const name = room.tools ? { id: 'P' + (room.motions.length + 1), challenger: '' } : { id: crypto.randomUUID(), challenger }
  const kind = room.tools && topic.counterUsed ? 'counter' as const : undefined
  const motion: Motion = { ...name, version: 1 + Math.max(0, ...previous.map(m => m.version)),
    topic:topic.id, ...(kind ? { kind } : {}), parents, author: by, text: proposal, ...(room.tools && delivery && { delivery }), rationale, evidence, status: 'open', votes: [] }
  // One journal revision closes the old proposal and appends its replacement.
  if (current) current.status = 'superseded'
  room.motions.push(motion)
  invalidateReview(room)
  return motion
}

function note(room: Room, by: string, label: Note['label'], message: string, source: string) {
  room.notebook.push({ id: crypto.randomUUID(), room: room.id, by, label, text: text(message), source: text(source) })
}

function count(room: Room, m: Motion) {
  const threshold = room.debate?.votingThreshold ?? 'supermajority'
  m.status = passesVote(m.votes.filter(v => v.yes).length, room.members.length, threshold) ? 'approved' : 'rejected'
  recordResult(room, m)
}

/** Entry index of the latest guidance reopen for `topicId`, or -1 if never reopened. */
export function topicTrackStart(room: Room, topicId: string): number {
  return room.entries.findLastIndex(e => e.kind === 'reopen' && e.topic === topicId)
}

function trackMotions(room: Room, topicId: string): Motion[] {
  const start = topicTrackStart(room, topicId)
  const counterTrack = Boolean(room.topics?.find(t => t.id === topicId)?.counterUsed)
  const afterReopen = start < 0 ? undefined : new Set(
    room.entries.slice(start + 1).filter(e => e.kind === 'propose' && e.motion).map(e => e.motion!),
  )
  return room.motions.filter(m =>
    m.topic === topicId
    && Boolean(m.kind === 'counter') === counterTrack
    && (!afterReopen || afterReopen.has(m.id)),
  )
}

/** Count Facilitator floor rounds already run in the current debate track for `topicId`. */
export function topicFloorRounds(room: Room, topicId: string): number {
  const start = topicTrackStart(room, topicId)
  const trackMotionIds = new Set(trackMotions(room, topicId).map(m => m.id))
  return room.entries.slice(start + 1).filter(e => e.kind === 'floor' && e.topic === topicId && (!e.motion || trackMotionIds.has(e.motion))).length
}

/** Count wording revisions already made in the current debate track for `topicId`. */
export function topicRevisions(room: Room, topicId: string): number {
  return Math.max(0, trackMotions(room, topicId).length - 1)
}

/** The one topic under discussion. Keeps any active motion's topic aligned so a reopen never splits topic and ballot. */
export const currentTopic = (room: Room) => {
  const standing = active(room)
  return (standing?.topic ? room.topics?.find(topic => topic.id === standing.topic) : undefined)
    ?? room.topics?.find(topic => topic.status === 'open')
}

/** The owner sees each opening live; peers see them only after the last join. */
function toolAction(room: Room, seat: Member, action: SeatAction, now: number) {
  mutable(room)
  const by = seat.id
  requireState(room.status !== 'expired', 'Time is up. Only the user can extend this conference.')
  const record = (message: string, links?: Parameters<typeof entry>[5]) => entry(room, now, by, action.type, message, links)
  if (action.type === 'join') {
    requireState(seat.status !== 'joined', 'You already joined this conference.')
    const concerns = [...new Set((action.concerns ?? []).map(text))]
    requireState(concerns.length <= 10, 'Bring at most 10 concerns.')
    seat.opening = text(action.opening ?? '')
    seat.dossier = { findings: seat.opening, concerns: concerns.map(question => ({ question, position: '', evidence: [], challenge: '', change: '' })) }
    seat.status = 'joined'
    // An agent the user talked around can walk in without a second invitation.
    if (room.status === 'stalled' && !room.members.some(m => m.status === 'declined')) room.status = 'inviting'
    if (room.members.every(m => m.status === 'joined')) {
      room.status = 'live'
      room.deadline = duration(room.minutes, now)
    }
    return record(seat.opening)
  }
  if (action.type === 'decline') {
    requireState(seat.status === 'invited', 'You already answered this invitation.')
    seat.status = 'declined'
    return record(text(action.text))
  }
  requireState(room.status !== 'stalled', 'The conference is paused until the user sends guidance.')
  requireState(seat.status === 'joined' || (action.type === 'note' && seat.status === 'invited'), 'Join the conference first.')
  switch (action.type) {
    case 'note':
      requireState(['promising', 'disputed', 'dead-end'].includes(action.label), 'Unknown note label')
      room.notebook.push({ id: crypto.randomUUID(), room: room.id, by, label: action.label, text: text(action.text), source: action.source.trim() })
      return record(text(action.text))
    case 'say': {
      const { motion, replyTo, topic, objection, stance, correction } = action
      if (motion !== undefined) requireState(room.motions.some(m => m.id === motion), 'Unknown proposal')
      if (topic !== undefined) requireState(room.topics?.some(t => t.id === topic), 'Unknown topic')
      if (replyTo !== undefined) requireState(room.entries.some(e => e.id === replyTo && visible(room, e)), 'Unknown reply target')
      if (stance !== undefined) requireState(DEBATE_STANCES.includes(stance), 'Unknown debate stance')
      if ((stance === 'support' || stance === 'concede') && objection === true) {
        throw new Error('Cannot object while supporting or conceding.')
      }
      if (correction || stance === 'concede') requireState(motion && target(room, motion).status === 'open', 'Corrections and concessions must precede the vote.')
      const effectiveObjection = stance === 'object' ? true : objection
      const effectiveStance = effectiveObjection === true ? 'object' : stance
      if (effectiveObjection) requireState(motion && target(room, motion).status === 'open', 'An objection must name the open proposal, before its vote.')
      if (effectiveStance === 'challenge' && motion !== undefined) {
        requireState(target(room, motion).status === 'open', 'A challenge must name the open proposal, before its vote.')
      }
      return record(text(action.text), { motion, replyTo, topic, objection: effectiveObjection, stance: effectiveStance, correction })
    }
  }
  requireState(room.status === 'live', 'Wait until everyone has joined.')
  switch (action.type) {
    case 'propose': {
      const current = currentTopic(room), standing = active(room), [revises] = action.parents ?? []
      requireState(current && action.topic === current.id, current ? `The open topic is ${current.id}: ${current.title}` : 'No topic is open.')
      if (action.counter && standing) {
        throw new Error('Put your competing case in conference_room_say first; a formal counter-proposal moves if the open proposal is rejected.')
      }
      // Only the wording on the table can change. Reviving a settled one would reopen its topic.
      requireState(standing?.id === revises, standing ? `${standing.id} is on the table. Its author can revise it. Others can object to it.` : 'That proposal is settled.')
      if (standing) {
        const debate = normalizeDebateConfig(room.debate)
        const mustRepair = pendingCorrections(room, standing).some(e => e.by === standing.author || e.by === 'facilitator' || e.by === 'user')
        const limit = mustRepair ? debate.maxRevisions + 1 : debate.maxRevisions
        requireState(topicRevisions(room, current.id) < limit, 'Revision limit reached for this topic.')
      }
      const m = propose(room, by, action)
      return record(m.text, { motion: m.id })
    }
    case 'vote': {
      const m = target(room, action.motion)
      requireState(m.status === 'voting', 'Voting has not opened on this proposal.')
      requireState(!m.votes.some(v => v.by === by), 'You already voted. A ballot is final.')
      const reason = text(action.reason)
      m.votes.push({ by, yes: action.yes, reason })
      if (m.votes.length === room.members.length) count(room, m)
      return record(`${action.yes ? 'Yes' : 'No'}: ${reason}`, { motion: m.id })
    }
    default: throw new Error('Invalid discussion action')
  }
}

export function agentAction(room: Room, by: string, action: SeatAction, now: number) {
  const seat = member(room, by)
  if (room.tools) return toolAction(room, seat, action, now)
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
        const dossier = action.dossier
        requireState(dossier?.concerns?.length && text(dossier.findings), 'Submit independent research and all concerns before joining.')
        dossier.concerns.forEach(validateConcern)
        if (room.prepared || room.noResearch) requireState(dossier.inspected === undefined, 'Do not claim a new record pass for completed work.')
        else if (room.requireSources) requireState(dossier.inspected && dossier.inspected>0, 'Complete the record review first.')
        seat.dossier = dossier
        seat.opening = text(action.opening)
        seat.status = 'ready'
        return record('Independent findings and agenda sealed')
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
  if (room.draft) requireState(['review','draft','raise','done'].includes(action.type), 'Review the draft or raise a missing issue.')
  switch (action.type) {
    case 'organize':
      reconcile(room,action.groups)
      return record('Proposed '+action.groups.length+' subjects from the independent agendas.')
    case 'agenda':
      reviseAgenda(room,by,action.split,action.add)
      return record('Checked the agenda. Requested splits: '+action.split.length+' · Added concerns: '+action.add.length)
    case 'raise':
      raise(room,by,action.concern)
      return entry(room,now,by,'raise',action.concern.question,{topic:room.topics?.at(-1)?.id})
    case 'observation': {
      const t=subject(room,action.topic)
      requireState(!active(room) && ['resolved','blocked'].includes(action.status) && action.evidence.length, 'Record a source or the missing evidence.')
      requireState(room.members.every(m=>room.entries.some(e=>e.kind==='say' && e.topic===t.id && e.by===m.id)), 'Discuss this finding before closing the subject.')
      t.status=action.status
      t.outcome=text(action.text)
      t.evidence=action.evidence.map(text)
      return entry(room,now,by,action.type,t.outcome,{topic:t.id})
    }
    case 'draft': {
      requireState(!active(room) && (!room.draft || room.reviews?.some(r=>!r.approved)), 'Only a requested correction can replace a draft.')
      requireState(!room.reporter || room.reporter===by, 'Only the rapporteur may correct this draft.')
      room.draft=reviewedDraft(room,text(action.summary),text(action.body))
      room.reporter=by
      room.reviews=[]
      room.done=[]
      return record('Submitted a decision brief for independent review.')
    }
    case 'review': {
      requireState(room.draft && room.reviews && !room.reviews.some(r=>r.by===by) && typeof action.approved==='boolean', 'Review the current draft only once.')
      room.reviews.push({by,approved:action.approved,text:text(action.text)})
      return record(text(action.text))
    }
    case 'say': {
      const { motion, replyTo } = action
      if (motion !== undefined) requireState(room.motions.some(m => m.id === motion), 'Unknown proposal')
      if (replyTo !== undefined) requireState(room.entries.some(e => e.id === replyTo && visible(room, e)), 'Unknown reply target')
      if (action.topic) subject(room,action.topic)
      if (action.objection!==undefined) {
        requireState(motion && target(room,motion).status==='open', 'A challenge must address the current wording.')
        if (replyTo) {
          const parent=room.entries.find(e=>e.id===replyTo)
          requireState(parent?.motion===motion && parent.objection && parent.by===by &&
            room.entries.some(e=>e.kind==='say' && e.motion===motion && e.by===target(room,motion).author && e.replyTo===replyTo),
            'Only the objector can assess a direct answer to this objection.')
        }
      }
      return entry(room,now,by,action.type,text(action.text),{motion,replyTo,topic:action.topic,objection:action.objection})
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
      requireState(by===m.author && !unresolved(room,m).length, 'Answer every objection and let its author respond before voting.')
      m.status = 'voting'
      return record('Voting opened', m.id)
    }
    case 'vote': {
      const m = target(room, action.motion)
      requireState(m.status === 'voting' && !m.votes.some(v => v.by === by) && typeof action.yes === 'boolean', 'Not voting or already voted')
      const reason = text(action.reason)
      m.votes.push({ by, yes: action.yes, reason })
      if (m.votes.length === room.members.length) count(room, m)
      return record(`${action.yes ? 'Yes' : 'No'}: ${reason}`, m.id)
    }
    case 'note':
      requireState(['promising', 'disputed', 'dead-end'].includes(action.label), 'Agents cannot verify facts')
      note(room, by, action.label, action.text, action.source)
      return record(text(action.text))
    case 'done': {
      requireState(!active(room) && !room.done.includes(by), 'Resolve proposals first; one confirmation per member')
      requireState(allCovered(room) && room.draft && room.reviews?.length===room.members.length && room.reviews.every(r=>r.approved),
        'Every subject must be accounted for and every agent must approve the same report.')
      requireState(!room.reportOnly || !action.next, 'Report-only conferences cannot start work.')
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
        room.report = room.draft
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
    case 'require': {
      requireState(room.tools, 'Only live tool rooms accept new outcomes.')
      const request = text(action.text)
      const outputs = room.outputs ??= []
      if (!outputs.length && !room.topics?.length) outputs.push(room.goal)
      requireState([...request].length <= 400 && outputs.length < 20, 'Use at most 20 outcomes of 400 characters each.')
      requireState(!outputs.some(o => normalized(o) === normalized(request)), 'That outcome is already on the agenda.')
      outputs.push(request)
      // Appending leaves every previous ID, discussion, budget and ballot intact.
      const index = outputs.length - 1
      const topic = room.topics?.length ? 'T' + (room.topics.length + 1) : undefined
      if (topic) room.topics!.push({ id: topic, title: request, summary: request, owner: room.members[index % room.members.length]!.id,
        concerns: ['G' + outputs.length], status: 'open' })
      return entry(room, now, 'user', 'require', request, { topic })
    }
    case 'guide':
      if (room.status === 'stalled') {
        room.status = room.deadline === undefined ? 'inviting' : 'live'
        for (const seat of room.members) if (seat.status === 'declined') seat.status = 'invited'
      }
      if (room.draft) invalidateReview(room)
      return record(text(action.text))
    case 'defer': {
      const m = target(room, action.motion)
      m.status = 'deferred'
      recordResult(room,m)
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
    default: return facilitatorAction(room, action, now)
  }
}

/** Order, never opinion: topics, the floor, the count and the brief. A decision only ever comes from ballots. */
function facilitatorAction(room: Room, action: SystemAction, now: number) {
  requireState(room.tools && room.status === 'live', 'The Facilitator only runs a live conference.')
  const record = (kind: string, message: string, links?: Parameters<typeof entry>[5]) => entry(room, now, 'facilitator', kind, text(message), links)
  switch (action.type) {
    case 'facilitator_organize': {
      const { topics } = action
      // A pre-upgrade room may have paused before assigning a goal-only agenda.
      if (!room.outputs?.length) room.outputs = [room.goal]
      const outputs = room.outputs
      requireState(!room.topics?.length && topics.length > 0 && topics.length === outputs.length, 'Assign each requested decision exactly once.')
      room.topics = topics.map(({ owner, concerns, format, channel }, i) => {
        const goals = concerns.filter(id => id.startsWith('G'))
        requireState(goals.length === 1 && goals[0] === 'G' + (i + 1), 'Only requested decisions can go to a vote, in order.')
        const request = outputs[i]!
        return { id: 'T' + (i + 1), title: request, owner: member(room, owner).id, summary: request,
          ...(format && { format }), ...(channel && { channel }), concerns, status: 'open' }
      })
      room.agendaChecks = room.members.map(m => m.id)
      return record('agenda', room.topics.map((t, i) => `${i + 1}. ${t.title} · ${member(room, t.owner).name}`).join('\n'))
    }
    case 'facilitator_note':
      if (action.correction) requireState(action.motion && target(room, action.motion).status === 'open', 'Voting has already opened.')
      return record('say', action.text, { topic: action.topic, motion: action.motion, correction: action.correction })
    case 'facilitator_floor': {
      const m = target(room, action.motion)
      requireState(m.status === 'open' && m.topic === action.topic, 'Can only open the floor on the active open proposal.')
      const debate = normalizeDebateConfig(room.debate)
      requireState(topicFloorRounds(room, action.topic) < debate.discussionRounds, 'Discussion round limit reached for this topic.')
      const speakers = [...new Set(action.speakers.map(id => member(room, id).id))]
      requireState(speakers.length > 0, 'Select at least one participant for the floor round.')
      return record('floor', action.text, { topic: action.topic, motion: m.id, speakers, floorKind: action.floorKind })
    }
    case 'facilitator_reopen_counter': {
      requireState(!active(room), 'Settle the open proposal first.')
      const debate = normalizeDebateConfig(room.debate)
      requireState(debate.counterProposals !== 'off', 'Counter-proposals are turned off for this conference.')
      const topic = room.topics?.find(t => t.id === action.topic)
      requireState(topic && topic.status === 'rejected' && !topic.counterUsed, 'Only a rejected topic without a prior counter-proposal can reopen.')
      const owner = member(room, action.owner).id
      topic.status = 'open'
      topic.owner = owner
      topic.counterUsed = true
      delete topic.outcome
      delete topic.evidence
      return record('say', action.text, { topic: topic.id })
    }
    case 'facilitator_reopen_guidance': {
      requireState(!active(room), 'Settle the open proposal first.')
      const topic = room.topics?.find(t => t.id === action.topic)
      requireState(topic && topic.status === 'decided', 'Only a settled decision can reopen for a guidance change.')
      requireState((topic.reopenCount ?? 0) < MAX_GUIDANCE_REOPENS, 'Guidance reopen limit reached for this topic.')
      const stale = staleGuidanceForTopic(room, topic)
      requireState(stale, 'This topic still satisfies the latest user guidance.')
      const reason = text(action.text)
      stale.motion.status = 'superseded'
      stale.motion.supersededReason = reason
      topic.status = 'open'
      topic.counterUsed = false
      topic.reopenCount = (topic.reopenCount ?? 0) + 1
      if (action.format) topic.format = action.format
      else if (stale.spec.requiredKind) topic.format = stale.spec.requiredKind
      if (action.channel) topic.channel = action.channel
      else if (stale.spec.channel) topic.channel = stale.spec.channel
      delete topic.outcome
      delete topic.evidence
      return record('reopen', reason, { topic: topic.id, motion: stale.motion.id })
    }
    case 'facilitator_call_vote': {
      const m = target(room, action.motion)
      requireState(m.status === 'open', 'Voting already opened')
      requireState(!pendingCorrections(room, m).length, 'Resolve corrections before voting.')
      m.status = 'voting'
      return record('call', action.text, { motion: m.id })
    }
    case 'facilitator_close_vote': {
      const m = target(room, action.motion)
      requireState(m.status === 'voting', 'Voting has not opened')
      requireState(m.votes.length * 3 >= room.members.length * 2, `Only ${m.votes.length} of ${room.members.length} agents voted on ${m.id}.`)
      count(room, m)
      const absent = room.members.filter(s => !m.votes.some(v => v.by === s.id)).map(s => s.name)
      return record('close', `Counted without a ballot from ${absent.join(', ')}.`, { motion: m.id })
    }
    case 'facilitator_unresolved': {
      const motion = target(room, action.motion)
      const issues = pendingCorrections(room, motion)
      requireState(motion.status === 'open' && issues.length, 'No pending corrections.')
      const topic = subject(room, motion.topic)
      motion.status = 'withdrawn'
      topic.status = 'blocked'
      const reasons = issues.map(e => (e.by === 'facilitator' ? 'Facilitator' : e.by === 'user' ? 'The user' : member(room, e.by).name) + ': ' + e.text)
      topic.outcome = 'Correction unresolved. No vote taken.\n' + reasons.join('\n')
      return record('observation', topic.outcome, { topic: topic.id, motion: motion.id })
    }
    case 'facilitator_block': {
      requireState(!active(room), 'Settle the open proposal first')
      const topic = subject(room, action.topic)
      const priorRejected = topic.counterUsed
        ? room.motions.findLast(m => m.topic === topic.id && m.status === 'rejected')
        : undefined
      if (priorRejected) {
        topic.status = 'rejected'
        topic.outcome = priorRejected.text
        topic.evidence = priorRejected.evidence.slice()
      } else {
        topic.status = 'blocked'
        topic.outcome = text(action.text)
      }
      return record('observation', text(action.text), { topic: topic.id })
    }
    case 'facilitator_report':
      requireState(room.topics?.length && !currentTopic(room), 'Settle every topic before the brief.')
      requireState(!findStaleSettledTopic(room), 'Reopen decisions invalidated by newer user guidance before the brief.')
      room.report = facilitatedReport(room, text(action.report))
      room.status = 'completed'
      return record('report', 'The decision brief is ready.')
    default: throw new Error('Invalid system action')
  }
}
