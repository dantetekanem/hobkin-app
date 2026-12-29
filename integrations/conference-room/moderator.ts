import { readFileSync } from 'node:fs'
import type { ConferenceAgents } from '#host/integration-contract.ts'
import { counted, type Entry, type Member, type Motion, type Room, type SystemAction, type Topic } from './contract.ts'
import { normalizeDebateConfig, postureLabel, votingRuleBadge, votingRuleText, type DebateConfig } from './debate-config.ts'
import { effectiveTopicSpec, finalMotion, findStaleSettledTopic, guidesAfterMotion, missingBallots, pendingCorrections, submissions } from './deliberation.ts'
import { currentTopic, topicFloorRounds, topicRevisions, topicTrackStart } from './journal-domain.ts'

/** What the moderator may touch: ordinary turns of the invited agents, one neutral helper, and the room's own record. */
export interface Meeting {
  agents: Pick<ConferenceAgents, 'send' | 'facilitate'>
  signal: AbortSignal
  get(): Room
  system(action: SystemAction): Room
}

function sections(file: URL) {
  const text = readFileSync(file, 'utf8')
  const found = new Map(text.trim().split(/^## /m).slice(1).map(block => {
    const [name, ...lines] = block.split('\n')
    return [name!.trim(), lines.join('\n').trim()] as const
  }))
  return (name: string) => {
    const section = found.get(name)
    if (!section) throw Error(`Missing prompt: ${name}`)
    return section
  }
}
// Each file is named whole: the packaged app carries only what its packing step can read in the code.
const say = sections(new URL('./prompts/conference.md', import.meta.url))
const chair = sections(new URL('./prompts/facilitator.md', import.meta.url))

const reason = (error: unknown) => error instanceof Error ? error.message : String(error)
const nameOf = (room: Room, id: string) => id === 'user' ? 'The user' : id === 'facilitator' ? 'Facilitator' : room.members.find(m => m.id === id)?.name ?? id
const standing = (room: Room) => room.motions.find(m => m.status === 'open' || m.status === 'voting')
const thread = (room: Room, motion: Motion) => room.entries.filter(e => e.kind === 'say' && e.motion === motion.id && e.by !== 'facilitator')
const guidance = (room: Room) => room.entries.filter(e => e.kind === 'guide').slice(-12).map(e => e.text)
const notes = (room: Room) => room.notebook.slice(-40).map(n => ({ by: nameOf(room, n.by), text: n.text, label: n.label, source: n.source || 'none given' }))
const questions = (room: Room, topic: Topic) => submissions(room).filter(q => topic.concerns.includes(q.id)).map(q => `${nameOf(room, q.by)}: ${q.question}`)
const quoted = (room: Room, said: Entry[]) => said.map(e => ({
  id: e.id,
  by: nameOf(room, e.by),
  ...(e.kind === 'floor' && { kind: 'floor' }),
  ...(e.motion && { on: e.motion }),
  ...(e.replyTo && { replyTo: e.replyTo }),
  ...(e.stance && { stance: e.stance }),
  ...(e.objection && { objection: true }),
  ...(e.correction && { correction: true }),
  text: e.text,
}))
// A revision answers what was said about the wording before it, so a topic is always shown whole.
const discussed = (room: Room, topic: string) => quoted(room, room.entries.filter(e => (e.kind === 'say' || e.kind === 'floor' || e.kind === 'reopen') && e.topic === topic))
const wording = ({ id, text, rationale, evidence, kind }: Motion, by: string) => ({ id, ...(kind === 'counter' && { kind }), by, text, rationale, evidence })
const settled = (room: Room) => (room.topics ?? []).filter(t => t.status !== 'open').map(t => ({ topic: t.title, status: t.status, text: t.outcome }))

/** Waits for every turn, so nothing is still speaking when the room moves on, then reports the first real failure. */
async function together<T>(turns: Promise<T>[]) {
  const done = await Promise.allSettled(turns)
  return done.map(turn => { if (turn.status === 'rejected') throw turn.reason; return turn.value })
}

type Stage = 'join' | 'propose' | 'counter' | 'challenge' | 'discuss' | 'counter_pitch' | 'respond' | 'vote'
type ModerationAction = 'open_floor' | 'author_respond' | 'invite_counter' | 'call_vote' | 'incomplete'

const calls: Record<Stage, string> = {
  join: 'conference_room_join',
  propose: 'conference_room_propose',
  counter: 'conference_room_propose',
  challenge: 'conference_room_say',
  discuss: 'conference_room_say',
  counter_pitch: 'conference_room_say',
  respond: 'conference_room_propose or conference_room_say',
  vote: 'conference_room_vote',
}

function brief(room: Room, seat: Member, stage: Stage, floorNote?: string) {
  const topic = currentTopic(room), motion = standing(room)
  const spec = topic ? effectiveTopicSpec(room, topic) : undefined
  const debate = normalizeDebateConfig(room.debate)
  const mustRepair = Boolean(motion && motion.status === 'open'
    && pendingCorrections(room, motion).some(e => e.by === motion.author || e.by === 'facilitator' || e.by === 'user'))
  const revisionLimit = mustRepair ? debate.maxRevisions + 1 : debate.maxRevisions
  return JSON.stringify({
    room: room.id, title: room.title, goal: room.goal, requiredOutputs: room.outputs, ...(room.project && { folder: room.project }),
    debatePolicy: {
      posture: debate.posture,
      votingRule: votingRuleText(debate.votingThreshold),
      revisionsRemaining: topic ? Math.max(0, revisionLimit - topicRevisions(room, topic.id)) : debate.maxRevisions,
      floorRoundsRemaining: topic ? Math.max(0, debate.discussionRounds - topicFloorRounds(room, topic.id)) : debate.discussionRounds,
      counterProposals: debate.counterProposals,
      ...(debate.steeringNote ? { steeringNote: debate.steeringNote } : {}),
    },
    you: { id: seat.id, name: seat.name, role: seat.role, agenda: seat.agenda },
    colleagues: room.members.filter(m => m.id !== seat.id).map(m => ({ id: m.id, name: m.name, role: m.role })),
    guidance: guidance(room), reportOnly: room.reportOnly,
    ...(floorNote ? { floorPrompt: floorNote } : {}),
    ...(stage !== 'join' && topic && spec && {
      topic: {
        id: topic.id,
        title: topic.title,
        decide: topic.summary,
        format: spec.requiredKind ?? topic.format,
        ...(spec.channel ? { channel: spec.channel } : {}),
        ...(spec.needsWording ? { exactWordingRequired: true } : {}),
        ...(spec.adviceOnly ? { adviceOnly: true } : {}),
        ...(spec.needsTiming ? { timingRequired: true } : {}),
        questions: questions(room, topic),
      },
      alreadySettled: settled(room), notebook: notes(room),
    }),
    // Each agent keeps its own chat, so the openings it read on the first topic need no repeat.
    ...((stage === 'propose' || stage === 'challenge') && topic?.id === 'T1' && !topic.counterUsed && {
      openings: room.members.filter(m => m.id !== seat.id).map(m => ({ by: m.name, text: m.opening })),
    }),
    ...(motion && topic && { proposal: wording(motion, nameOf(room, motion.author)), discussion: discussed(room, topic.id) }),
    ...(!motion && topic?.counterUsed && { discussion: discussed(room, topic.id) }),
  }, null, 1)
}

/**
 * One ordinary turn in the agent's own chat, and one more when it ended without the call the room waits for.
 * The journal decides whether the call happened, never the words of the reply. Answers why it is still missing:
 * a turn that failed, or one that ended without the call.
 */
async function ask(
  meeting: Meeting,
  seat: Member,
  stage: Stage,
  label: string,
  done: (room: Room) => boolean,
  floorNote?: string,
): Promise<{ why: string; failed: boolean } | undefined> {
  const { agents, signal, get, system } = meeting
  let missing = ''
  for (let attempt = 0; attempt < 2; attempt++) {
    signal.throwIfAborted()
    const room = get()
    if (done(room)) return
    const debate = normalizeDebateConfig(room.debate)
    const reminder = attempt > 0 && !missing
    const prompt = reminder
      ? `${say('remind')}\n\nTool: ${calls[stage]}\nRoom ID: ${room.id}\n\n${say(stage)}`
      : `${say(stage)}\n\n${say(`posture-${debate.posture}`)}\n\n${say('rules')}\n\n${brief(room, seat, stage, floorNote)}`
    system({ type: 'log', agent: seat.id, working: true, text: `${label}…` })
    const result = await agents.send(seat.id, { room: room.id, title: room.title, label: attempt ? `${label} (again)` : label, prompt, signal })
      .catch(error => ({ status: 'failed' as const, error: reason(error) }))
    signal.throwIfAborted()
    missing = result.status === 'failed' ? result.error || 'its turn failed' : ''
    system({ type: 'log', agent: seat.id, working: false, text: missing ? `could not finish: ${missing}` : `finished: ${label}` })
  }
  if (!done(get())) return { why: missing || `it did not call ${calls[stage]}`, failed: Boolean(missing) }
}

const MAX_FACILITATOR_BYTES = 180_000
const MAX_REPORT_BRIEF_BYTES = 180_000
const utf8Bytes = (value: string) => Buffer.byteLength(value, 'utf8')
const clip = (text = '', max = 400) => text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text

/** The neutral helper. An answer that fails or cannot be used is asked for once more, with what was wrong. */
async function consult<T>({ agents, signal, get, system }: Meeting, task: 'agenda' | 'moderate', doing: string, material: object, read: (text: string, last: boolean) => T): Promise<T> {
  system({ type: 'log', working: true, text: doing })
  const header = chair(task)
  const room = get()
  const debate = normalizeDebateConfig(room.debate)
  const baseMaterial = {
    guidance: guidance(room),
    ...(debate.steeringNote ? { steeringNote: debate.steeringNote } : {}),
    ...material,
  }
  let payload = JSON.stringify(baseMaterial, null, 1)
  if (utf8Bytes(header) + utf8Bytes(payload) > MAX_FACILITATOR_BYTES) {
    const compact = { ...baseMaterial } as Record<string, unknown>
    if (Array.isArray(compact.notebook)) compact.notebook = compact.notebook.slice(-20)
    if (Array.isArray(compact.replies)) compact.replies = compact.replies.slice(-16)
    payload = JSON.stringify(compact)
    if (utf8Bytes(header) + utf8Bytes(payload) > MAX_FACILITATOR_BYTES) {
      payload = payload.slice(0, Math.max(4000, MAX_FACILITATOR_BYTES - utf8Bytes(header) - 200))
    }
  }
  const prompt = `${header}\n\n${payload}`
  let wrong = ''
  for (let attempt = 0; ; attempt++) {
    try {
      const { text } = await agents.facilitate({ system: chair('system'), prompt: prompt + wrong, signal })
      signal.throwIfAborted()
      const answer = read(text, attempt > 0)
      system({ type: 'log', working: false, text: doing })
      return answer
    } catch (error) {
      signal.throwIfAborted()
      if (attempt) throw Error(`The Facilitator gave no usable answer: ${reason(error)}`)
      wrong = `\n\nYour last answer could not be used: ${reason(error)} Answer again in the requested form.`
    }
  }
}

function json(text: string): Record<string, unknown> {
  try { return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1)) } catch { throw Error('It was not one JSON object.') }
}

async function gather(meeting: Meeting) {
  const missing = await together(meeting.get().members.filter(m => m.status === 'invited').map(async seat => {
    const missing = await ask(meeting, seat, 'join', 'Join and open', room => room.members.find(m => m.id === seat.id)?.status !== 'invited')
    return missing && `${seat.name} has not joined: ${missing.why}`
  }))
  const room = meeting.get()
  const declined = room.members.filter(m => m.status === 'declined')
    .map(m => `${m.name} declined: ${room.entries.findLast(e => e.kind === 'decline' && e.by === m.id)?.text}`)
  const problems = [...declined, ...missing.filter(Boolean)]
  if (problems.length) throw Error(problems.join(' '))
}

/** The chair assigns leads and evidence, never the number, text or order of decisions. */
export function readAgenda(room: Room, text: string, last: boolean) {
  const { topics } = json(text)
  if (!Array.isArray(topics) || !topics.length) throw Error('Give an assignment for each requested decision.')
  const items = submissions(room)
  const requests = items.filter(item => item.by === 'user')
  const remaining = new Set(items.filter(item => item.by !== 'user').map(item => item.id))
  const agenda = requests.map(({ id, question }, i) => {
    const assignment = topics.find(t => Array.isArray(t?.covers) && t.covers.includes(id))
    if (!assignment && !last) throw Error('Missing assignment for ' + id)
    const lead = room.members.find(m => m.id === assignment?.owner)
    if (!lead && !last) throw Error('Use an exact agent ID for ' + id)
    const rawFormat: Topic['format'] = ['conversation', 'message', 'decision', 'advice', 'finding'].includes(assignment?.format) ? assignment.format : undefined
    const rawChannel = typeof assignment?.channel === 'string' && assignment.channel.trim() ? assignment.channel.trim().slice(0, 80) : undefined
    const concerns = [id]
    for (const ref of assignment?.covers ?? []) if (remaining.delete(ref)) concerns.push(ref)
    const provisional: Topic = {
      id: 'T' + (i + 1), title: question, summary: question, owner: (lead ?? room.members[i % room.members.length]!).id,
      concerns, status: 'open', ...(rawFormat && { format: rawFormat }), ...(rawChannel && { channel: rawChannel }),
    }
    const spec = effectiveTopicSpec(room, provisional)
    const format = spec.requiredKind ?? rawFormat
    const channel = spec.channel ?? rawChannel
    return { title: question, summary: question, owner: provisional.owner, concerns, ...(format ? { format } : {}), ...(channel ? { channel } : {}) }
  })
  // Keep unassigned concerns available for scrutiny without creating extra business.
  if (agenda.length) agenda[0]!.concerns.push(...remaining)
  return agenda
}

async function organize(meeting: Meeting) {
  const room = meeting.get()
  const asked = submissions(room)
  const topics = await consult(meeting, 'agenda', 'Building the agenda', {
    goal: room.goal, requiredOutputs: asked.filter(q => q.by === 'user').map(({ id, question }) => ({ id, question })),
    agents: room.members.map(m => ({ id: m.id, name: m.name, role: m.role, agenda: m.agenda, opening: m.opening,
      concerns: asked.filter(q => q.by === m.id).map(({ id, question }) => ({ id, question })) })),
    notebook: notes(room),
  }, (text, last) => readAgenda(room, text, last))
  // An owner can add outcomes while the agenda call is in flight.
  const current = meeting.get()
  for (const request of current.outputs?.slice(topics.length) ?? []) {
    const i = topics.length
    topics.push({ title: request, summary: request, owner: current.members[i % current.members.length]!.id, concerns: ['G' + (i + 1)], format: undefined })
  }
  meeting.system({ type: 'facilitator_organize', topics })
}

function resolveMemberId(room: Room, ref: unknown): string | undefined {
  if (typeof ref !== 'string') return undefined
  const trimmed = ref.trim()
  if (!trimmed) return undefined
  const byId = room.members.find(m => m.id === trimmed)
  if (byId) return byId.id
  const lower = trimmed.toLowerCase()
  return room.members.find(m => m.name.toLowerCase() === lower)?.id
}

function pickRotatingChallenger(room: Room, authorId: string): Member {
  const index = room.members.findIndex(m => m.id === authorId)
  const next = room.members[(index + 1) % room.members.length]
  return next && next.id !== authorId ? next : room.members.find(m => m.id !== authorId)!
}

function resolveFloorSpeakers(room: Room, authorId: string, requested: unknown, rubberStamp: boolean): string[] {
  const list = Array.isArray(requested)
    ? [...new Set(requested.map(ref => resolveMemberId(room, ref)).filter((id): id is string => Boolean(id)))]
    : []
  if (list.length > 0) return list.slice(0, room.members.length)
  if (rubberStamp) return [pickRotatingChallenger(room, authorId).id]
  return room.members.map(m => m.id)
}

function resolveCounterSpeaker(room: Room, authorId: string, requested: unknown, replies: Entry[]): string {
  const resolved = resolveMemberId(room, requested)
  if (resolved && resolved !== authorId) return resolved
  const strongest = replies.find(e => e.by !== authorId && (e.objection || e.stance === 'object' || e.stance === 'challenge'))
  if (strongest) return strongest.by
  return pickRotatingChallenger(room, authorId).id
}

function pickCounterAuthorAfterRejection(room: Room, topicId: string, motion: Motion): Member | undefined {
  const start = topicTrackStart(room, topicId)
  const trackEntries = room.entries.slice(start + 1)
  const pitched = trackEntries.findLast(e => e.kind === 'floor' && e.topic === topicId && e.floorKind === 'counter-pitch')?.speakers?.[0]
  if (pitched && pitched !== motion.author) {
    const found = room.members.find(m => m.id === pitched)
    if (found) return found
  }
  const noVoter = motion.votes.find(v => !v.yes && v.by !== motion.author)?.by
  if (noVoter) {
    const found = room.members.find(m => m.id === noVoter)
    if (found) return found
  }
  const challenger = trackEntries.find(e => e.kind === 'say' && e.topic === topicId && e.by !== motion.author && (e.objection || e.stance === 'object' || e.stance === 'challenge'))?.by
  if (challenger) return room.members.find(m => m.id === challenger)
  return undefined
}

function unfinishedFloor(room: Room, topicId: string, motionId: string): Entry | undefined {
  const floorIndex = room.entries.findLastIndex(e => e.kind === 'floor' && e.topic === topicId && e.motion === motionId)
  if (floorIndex < 0) return undefined
  const floorEntry = room.entries[floorIndex]!
  const speakers = floorEntry.speakers ?? []
  const after = room.entries.slice(floorIndex + 1)
  const spoken = new Set(after.filter(e => e.kind === 'say' && e.motion === motionId).map(e => e.by))
  return speakers.some(id => !spoken.has(id)) ? floorEntry : undefined
}

async function runFloor(meeting: Meeting, topic: Topic, motion: Motion, floorEntry: Entry) {
  const { get } = meeting
  const open = (room: Room) => room.motions.find(m => m.id === motion.id)?.status === 'open'
  const floorIndex = get().entries.findIndex(e => e.id === floorEntry.id)
  const spokeSince = (room: Room, id: string) =>
    room.entries.slice(floorIndex + 1).some(e => e.kind === 'say' && e.motion === motion.id && e.by === id)
  const stage: Stage = floorEntry.floorKind === 'counter-pitch' ? 'counter_pitch' : 'discuss'
  const label = floorEntry.floorKind === 'counter-pitch' ? `Counter-proposal: ${topic.title}` : `Discuss: ${topic.title}`

  // Sequential floor turns so each speaker reads the colleague right before them and can answer directly.
  for (const speakerId of floorEntry.speakers ?? []) {
    const now = get()
    if (!open(now)) return
    const seat = now.members.find(m => m.id === speakerId)
    if (!seat) continue
    const missing = await ask(meeting, seat, stage, label, latest => !open(latest) || spokeSince(latest, seat.id), floorEntry.text)
    if (missing?.failed) throw Error(`${seat.name} could not join the discussion: ${missing.why}`)
  }
}

interface ModerationDecision {
  action: ModerationAction
  note: string
  speakers?: unknown
  speaker?: unknown
}

async function consultModeration(
  meeting: Meeting,
  topic: Topic,
  motion: Motion,
  cfg: DebateConfig,
  availableActions: readonly ModerationAction[],
  rubberStampTrigger: boolean,
): Promise<ModerationDecision> {
  const now = meeting.get()
  const author = now.members.find(m => m.id === motion.author)!
  const spec = effectiveTopicSpec(now, topic)
  return consult(meeting, 'moderate', 'Weighing the debate', {
    goal: now.goal, requiredOutputs: now.outputs, questions: questions(now, topic),
    format: spec.requiredKind ?? topic.format,
    ...(spec.channel ? { channel: spec.channel } : {}),
    exactWordingRequired: spec.needsWording,
    adviceOnly: spec.adviceOnly,
    ...(spec.needsTiming ? { timingRequired: true } : {}),
    guidanceAfterProposal: guidesAfterMotion(now, motion).map(e => e.text),
    topic: topic.title,
    availableActions,
    rubberStampTrigger,
    debatePolicy: {
      posture: cfg.posture,
      facilitatorActivism: cfg.facilitatorActivism,
      floorRoundsRemaining: Math.max(0, cfg.discussionRounds - topicFloorRounds(now, topic.id)),
      revisionsRemaining: Math.max(0, cfg.maxRevisions - topicRevisions(now, topic.id)),
      counterProposals: cfg.counterProposals,
    },
    members: now.members.map(m => ({ id: m.id, name: m.name, role: m.role })),
    proposal: wording(motion, author.name),
    replies: discussed(now, topic.id),
    notebook: notes(now),
  }, text => {
    const answer = json(text)
    const rawAction = answer.action
    const valid = typeof rawAction === 'string' && availableActions.includes(rawAction as ModerationAction)
    if (!valid) throw Error(`Choose one of: ${availableActions.join(', ')}.`)
    const action = rawAction as ModerationAction
    if (action === 'incomplete' && !(typeof answer.note === 'string' && answer.note.trim())) throw Error('Name the missing part of the answer.')
    const fallbackNote = action === 'call_vote' ? 'Both sides are on the record. Voting is open.' : 'There are open tensions to resolve before voting.'
    const note = typeof answer.note === 'string' && answer.note.trim() ? answer.note.trim() : fallbackNote
    return { action, note, speakers: answer.speakers, speaker: answer.speaker }
  })
}

async function debate(meeting: Meeting, topic: Topic, motion: Motion) {
  const { get, system } = meeting
  const open = (room: Room) => room.motions.find(m => m.id === motion.id)?.status === 'open'
  const spoke = (room: Room, id: string) => thread(room, motion).some(e => e.by === id)
  const initial = get()
  const author = initial.members.find(m => m.id === motion.author)!
  const cfg = normalizeDebateConfig(initial.debate)

  // Pass 1: every non-author who has not yet spoken on this motion gives their independent challenge.
  await together(initial.members.filter(m => m.id !== author.id).map(seat =>
    ask(meeting, seat, 'challenge', `Challenge: ${topic.title}`, now => !open(now) || spoke(now, seat.id))))

  // If the room paused mid-floor-round, finish the remaining speakers from that floor entry once.
  const resumed = open(get()) ? unfinishedFloor(get(), topic.id, motion.id) : undefined
  if (resumed) await runFloor(meeting, topic, motion, resumed)

  for (;;) {
    const now = get()
    if (!open(now)) return
    const replies = thread(now, motion)
    const floorUsed = topicFloorRounds(now, topic.id)
    const revUsed = topicRevisions(now, topic.id)
    const canFloor = floorUsed < cfg.discussionRounds
    const hasObjection = replies.some(e => e.objection === true || e.stance === 'object')
    const hasChallenge = replies.some(e => e.stance === 'challenge')
    const hasPushback = hasObjection || hasChallenge
    const lastPeerIdx = replies.findLastIndex(e => e.by !== author.id)
    const lastAuthorIdx = replies.findLastIndex(e => e.by === author.id)
    const authorNeedsReply = lastPeerIdx >= 0 && lastAuthorIdx < lastPeerIdx
    const trackEntries = now.entries.slice(topicTrackStart(now, topic.id) + 1)
    const alreadyRubberChecked = trackEntries.some(e => e.kind === 'floor' && e.topic === topic.id && e.floorKind === 'rubber-stamp')
    const alreadyCounterPitched = trackEntries.some(e => e.kind === 'floor' && e.topic === topic.id && e.floorKind === 'counter-pitch')

    // An accepted change, facilitator gap, or channel-changing user guidance is not a defense.
    // Never ballot outdated wording; allow at most one bounded repair revision beyond maxRevisions.
    const issues = pendingCorrections(now, motion)
    if (issues.length) {
      const needsRevision = issues.some(e => e.by === author.id || e.by === 'facilitator' || e.by === 'user')
      const revisionLimit = needsRevision ? cfg.maxRevisions + 1 : cfg.maxRevisions
      if (!needsRevision || revUsed < revisionLimit) {
        const before = now.entries.length
        await ask(meeting, author, 'respond', `Answer corrections: ${topic.title}`,
          latest => !open(latest) || latest.entries.slice(before).some(e => e.kind === 'say' && e.by === author.id && e.motion === motion.id),
          needsRevision ? 'Revise the actual ballot now to supply the missing usable artifact, latest channel wording, or conceded change. A defense alone cannot fix it.' :
            'Revise or rebut each flagged correction directly with stance support, replyTo its ID and cite evidence.')
      }
      const latest = get()
      if (!open(latest)) return
      const left = pendingCorrections(latest, motion)
      if (!needsRevision && left.some(e => e.by === author.id)) continue
      if (left.length) return system({ type: 'facilitator_unresolved', motion: motion.id })
      continue
    }

    // Guaranteed anti-rubber-stamp pressure test when configured to 'always' and pass 1 drew zero objections.
    if (cfg.rubberStampCheck === 'always' && !alreadyRubberChecked && floorUsed === 0 && !hasObjection && canFloor) {
      const challenger = pickRotatingChallenger(now, author.id)
      const note = `Pass 1 drew no objection. ${challenger.name}, pressure-test the strongest risk or hidden flaw in ${motion.id} before the room votes.`
      const afterFloor = system({
        type: 'facilitator_floor',
        topic: topic.id,
        motion: motion.id,
        speakers: [challenger.id],
        floorKind: 'rubber-stamp',
        text: note,
      })
      await runFloor(meeting, topic, motion, afterFloor.entries.at(-1)!)
      continue
    }

    const rubberStampTrigger = cfg.rubberStampCheck === 'when-unanimous' && !alreadyRubberChecked && floorUsed === 0 && !hasPushback && canFloor
    const canCounterPitch = cfg.counterProposals === 'open' && !topic.counterUsed && !alreadyCounterPitched && canFloor && hasPushback
    const spec = effectiveTopicSpec(now, topic)
    const requiresCompletenessAudit = now.entries.some(e => e.kind === 'guide')
      || spec.needsWording
      || spec.medium !== undefined
      || cfg.facilitatorActivism !== 'light'

    // Preserve fast-exit only when light activism has no pushback, no rubber-stamp check, and no wording/channel/guidance audit need.
    if (!hasPushback && cfg.facilitatorActivism === 'light' && !rubberStampTrigger && !requiresCompletenessAudit) {
      return system({ type: 'facilitator_call_vote', motion: motion.id, text: 'No objections. Voting is open.' })
    }

    // Build exact legal action list for the Facilitator so budgets are enforced in code.
    const availableActions: ModerationAction[] = ['call_vote']
    const allowAuthorRespond = authorNeedsReply
      && (hasPushback || cfg.facilitatorActivism !== 'light')
      && (revUsed < cfg.maxRevisions || canFloor || cfg.facilitatorActivism !== 'light')
    if (allowAuthorRespond) availableActions.unshift('author_respond')
    if (canFloor) availableActions.unshift('open_floor')
    if (canCounterPitch) availableActions.push('invite_counter')

    if (requiresCompletenessAudit || availableActions.length > 1) availableActions.push('incomplete')
    if (availableActions.length === 1) {
      const note = hasPushback ? 'Both sides are on the record. Voting is open.' : 'No objections. Voting is open.'
      return system({ type: 'facilitator_call_vote', motion: motion.id, text: note })
    }

    const decision = await consultModeration(meeting, topic, motion, cfg, availableActions, rubberStampTrigger)
    if (!open(get())) return

    if (pendingCorrections(get(), motion).length) continue
    if (decision.action === 'incomplete') {
      system({ type: 'facilitator_note', text: decision.note, motion: motion.id, correction: true })
      continue
    }
    if (decision.action === 'call_vote') {
      return system({ type: 'facilitator_call_vote', motion: motion.id, text: decision.note })
    }

    if (decision.action === 'open_floor') {
      const speakers = resolveFloorSpeakers(get(), author.id, decision.speakers, rubberStampTrigger)
      const afterFloor = system({
        type: 'facilitator_floor',
        topic: topic.id,
        motion: motion.id,
        speakers,
        floorKind: rubberStampTrigger ? 'rubber-stamp' : 'clash',
        text: decision.note,
      })
      await runFloor(meeting, topic, motion, afterFloor.entries.at(-1)!)
      continue
    }

    if (decision.action === 'invite_counter') {
      const speaker = resolveCounterSpeaker(get(), author.id, decision.speaker, replies)
      const afterFloor = system({
        type: 'facilitator_floor',
        topic: topic.id,
        motion: motion.id,
        speakers: [speaker],
        floorKind: 'counter-pitch',
        text: decision.note,
      })
      await runFloor(meeting, topic, motion, afterFloor.entries.at(-1)!)
      continue
    }

    // decision.action === 'author_respond'
    system({ type: 'facilitator_note', text: decision.note, topic: topic.id, motion: motion.id })
    const before = thread(get(), motion).filter(e => e.by === author.id).length
    const missing = await ask(
      meeting,
      author,
      'respond',
      `Answer objections: ${topic.title}`,
      latest => !open(latest) || thread(latest, motion).filter(e => e.by === author.id).length > before,
      decision.note,
    )
    if (!open(get())) return // Revised into a new motion -> outer loop starts a fresh challenge pass.
    if (pendingCorrections(get(), motion).length) continue
    if (missing || topicFloorRounds(get(), topic.id) >= cfg.discussionRounds) {
      return system({ type: 'facilitator_call_vote', motion: motion.id, text: 'The wording stands. Voting is open.' })
    }
    // Author stood firm with floor rounds still available -> let Facilitator decide between peer rebuttal and vote.
  }
}

async function ballot(meeting: Meeting, topic: Topic, { id }: Motion) {
  const { get, system } = meeting
  const vote = (room: Room) => room.motions.find(m => m.id === id)!
  await together(get().members.map(seat =>
    ask(meeting, seat, 'vote', `Vote: ${topic.title}`, now => vote(now).status !== 'voting' || vote(now).votes.some(v => v.by === seat.id))))
  if (vote(get()).status === 'voting') system({ type: 'facilitator_close_vote', motion: id })
  const latest = get()
  const finished = vote(latest)
  const yes = finished.votes.filter(v => v.yes).length
  const no = finished.votes.length - yes
  if (finished.status === 'approved' || finished.status === 'rejected') {
    const tally = `${finished.status === 'approved' ? 'Approved' : 'Rejected'}, ${yes} yes to ${no} no.`
    system({ type: 'facilitator_note', topic: topic.id, motion: id, text: [tally, missingBallots(latest, finished)].filter(Boolean).join(' ') })
  }
  if (finished.status === 'rejected') {
    const afterNote = get()
    const cfg = normalizeDebateConfig(afterNote.debate)
    const current = afterNote.topics?.find(t => t.id === topic.id)
    if (cfg.counterProposals !== 'off' && current && current.status === 'rejected' && !current.counterUsed) {
      const counterAuthor = pickCounterAuthorAfterRejection(afterNote, topic.id, finished)
      if (counterAuthor) {
        system({
          type: 'facilitator_reopen_counter',
          topic: topic.id,
          owner: counterAuthor.id,
          text: `${finished.id} was rejected (${yes} yes to ${no} no). ${counterAuthor.name} has the floor to propose a competing decision.`,
        })
      }
    }
  }
}

async function lead(meeting: Meeting, topic: Topic) {
  const owner = meeting.get().members.find(m => m.id === topic.owner)!
  const stage: Stage = topic.counterUsed ? 'counter' : 'propose'
  const label = topic.counterUsed ? `Counter-propose: ${topic.title}` : `Propose: ${topic.title}`
  const missing = await ask(meeting, owner, stage, label, room => Boolean(standing(room)) || currentTopic(room)?.id !== topic.id)
  if (!missing) return
  // An agent that cannot run is worth waiting for. One that ran twice without proposing is not.
  if (missing.failed) throw Error(`${owner.name} could not propose: ${missing.why}`)
  meeting.system({ type: 'facilitator_block', topic: topic.id, text: `${owner.name} made no proposal, so the room took no decision.` })
}

/**
 * Builds a concise, byte-bounded Markdown summary directly from the journal so the conference always concludes
 * immediately when all topics are settled, and hands off a clean brief to the mid-tier after-report agent.
 */
export function buildClosingSummary(room: Room) {
  const topics = room.topics ?? []
  const decided = topics.filter(t => t.status === 'decided').length
  const rejected = topics.filter(t => t.status === 'rejected').length
  const blocked = topics.filter(t => t.status === 'blocked' || t.status === 'deferred').length
  const debate = room.debate ? `${postureLabel(room.debate.posture)} · ${votingRuleBadge(room.debate.votingThreshold)}` : ''
  const parts = [
    decided === topics.length ? (decided === 1 ? 'One decision approved.' : `All ${decided} topics are settled.`) :
      [`${decided} approved`, rejected && `${rejected} rejected`, blocked && `${blocked} blocked or deferred`].filter(Boolean).join(', ') + '.',
    debate ? `**Debate rules:** ${debate}` : '',
  ]
  const ballotNotes = topics.flatMap(t => {
    const final = finalMotion(room, t)
    if (!final || !counted(room, final)) return []
    const yes = final.votes.filter(v => v.yes).length
    const no = final.votes.length - yes
    const remarks = final.votes.map(v => `- **${nameOf(room, v.by)} (${v.yes ? 'yes' : 'no'}):** ${clip(v.reason, 500)}`)
    return [`### ${t.id} · ${t.title} (${final.status}, ${yes} yes / ${no} no)\n${remarks.join('\n')}`]
  })
  if (ballotNotes.length) parts.push('## Ballot reasons and reservations\n\n' + ballotNotes.join('\n\n'))
  return parts.filter(Boolean).join('\n\n')
}

/** End on a whole code point, not halfway through a UTF-8 sequence. */
function clipBytes(value: string, bytes: number) {
  if (utf8Bytes(value) <= bytes) return value
  if (bytes < 3) return ''
  return Buffer.from(value).subarray(0, bytes - 3).toString('utf8').replace(/\uFFFD$/, '') + '…'
}

/**
 * Byte-bounded brief handed to the mid-tier after-report agent (`conference-report`), preserving every settled
 * decision, vote tally, reservation/dissent, and key verified notebook sources within promptByteLimit().
 */
export function afterReportBrief(room: Room, maxBytes = MAX_REPORT_BRIEF_BYTES) {
  const topics = room.topics ?? []
  const debate = room.debate ? `${postureLabel(room.debate.posture)} (${votingRuleBadge(room.debate.votingThreshold)})` : ''
  const sections: string[] = [
    `# ${room.title}`,
    `Goal: ${room.goal}`,
    debate ? `Debate rules: ${debate}` : '',
    room.outputs?.length ? `Required outcomes:\n${room.outputs.map((o, i) => `${i + 1}. ${o}`).join('\n')}` : '',
    room.reportOnly ? 'Scope: Report only. Recommend clearly, but assign no follow-up work.' : 'Scope: Suggest clear next steps for the user to approve. Nothing has started.',
  ].filter(Boolean)

  const blocks = topics.map(t => {
    const final = finalMotion(room, t)
    const header = [`## ${t.id} · ${t.title} (${t.status})`]
    const details: string[] = []
    if (t.summary && t.summary !== t.title) details.push(`Question: ${t.summary}`)
    if (final) {
      if (final.kind === 'counter') header.push('Type: Counter-proposal after initial rejection')
      if (counted(room, final)) {
        const yes = final.votes.filter(v => v.yes).length
        header.push(`Vote: ${final.status} (${yes} yes, ${final.votes.length - yes} no)`, missingBallots(room, final))
        for (const v of final.votes) details.push(`- ${nameOf(room, v.by)} (${v.yes ? 'yes' : 'no'}): ${clip(v.reason, 900)}`)
      }
      if (final.rationale) details.unshift(`Rationale: ${clip(final.rationale, 1200)}`)
      if (final.evidence.length) details.push(`Evidence:\n${final.evidence.slice(0, 12).map(e => `- ${clip(e, 300)}`).join('\n')}`)
    }
    header.push(t.status === 'decided' ? 'Decision:' : 'No approved decision:')
    return { header: header.filter(Boolean).join('\n'), answer: t.outcome ?? 'No decision recorded.', details: details.join('\n') }
  })

  // Give every outcome space before spending bytes on commentary. A long early
  // decision must not erase a later vote, especially an outcome added mid-room.
  const fixed = [...sections, ...blocks.map(b => b.header)].join('\n\n')
  const roomForText = Math.max(0, maxBytes - utf8Bytes(fixed) - 2 * blocks.length)
  const size = (key: 'answer' | 'details') => blocks.reduce((sum, b) => sum + utf8Bytes(b[key]), 0)
  const answerBytes = size('answer'), detailBytes = size('details')
  const count = Math.max(1, blocks.length)
  // Always retain the start of each rationale alongside its own ballot.
  const commentary = Math.min(detailBytes, Math.max(roomForText - answerBytes, Math.min(count * 600, Math.floor(roomForText / 5))))
  const allowance = Math.floor((roomForText - commentary) / count)
  const answers = blocks.map(b => {
    const answer = answerBytes > roomForText - commentary ? clipBytes(b.answer, allowance) : b.answer
    const details = detailBytes <= commentary ? b.details : clipBytes(b.details, Math.floor(commentary / count))
    return [b.header, answer, details].filter(Boolean).join('\n')
  })
  let out = [...sections, ...answers].join('\n\n')

  // Fill remaining byte budget with verified notebook entries (newest/most relevant preserved first, then older).
  const remaining = maxBytes - utf8Bytes(out) - 200
  if (remaining > 1000 && room.notebook.length) {
    const picked: string[] = []
    let used = 0
    for (const n of room.notebook) {
      const line = `- [${n.label}] ${nameOf(room, n.by)}: ${clip(n.text, 280)}${n.source ? ` (${clip(n.source, 160)})` : ''}`
      const size = utf8Bytes(line) + 1
      if (used + size > remaining) break
      picked.push(line)
      used += size
    }
    if (picked.length) out += `\n\n## Verified notebook (${picked.length} of ${room.notebook.length} notes)\n${picked.join('\n')}`
  }
  return clipBytes(out, maxBytes)
}

async function conclude(meeting: Meeting) {
  const room = meeting.get()
  meeting.system({ type: 'facilitator_report', report: buildClosingSummary(room) })
}

/**
 * Runs one conference to its brief. Every step reads what is still missing from the journal, so a room that paused
 * goes on from where it was. Throwing pauses the room with the reason.
 */
export async function moderate(meeting: Meeting) {
  if (meeting.get().status === 'inviting') await gather(meeting)
  if (!meeting.get().topics?.length) await organize(meeting)
  for (;;) {
    const current = meeting.get()
    if (!standing(current)) {
      const stale = findStaleSettledTopic(current)
      if (stale) {
        meeting.system({
          type: 'facilitator_reopen_guidance',
          topic: stale.topic.id,
          format: stale.spec.requiredKind,
          channel: stale.spec.channel,
          text: `Reopened ${stale.topic.id} after user guidance: ${stale.reason}`,
        })
        continue
      }
    }
    const room = meeting.get(), topic = currentTopic(room), motion = standing(room)
    if (!topic) return conclude(meeting)
    if (!motion) await lead(meeting, topic)
    else if (motion.status === 'open') await debate(meeting, topic, motion)
    else await ballot(meeting, topic, motion)
  }
}
