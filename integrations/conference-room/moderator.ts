import { readFileSync } from 'node:fs'
import type { ConferenceAgents } from '#host/integration-contract.ts'
import { counted, type Entry, type Member, type Motion, type Room, type SystemAction, type Topic } from './contract.ts'
import { submissions } from './deliberation.ts'
import { currentTopic } from './journal-domain.ts'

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
const guidance = (room: Room) => room.entries.filter(e => e.kind === 'guide').slice(-5).map(e => e.text)
const notes = (room: Room) => room.notebook.slice(-40).map(n => ({ by: nameOf(room, n.by), text: n.text, label: n.label, source: n.source || 'none given' }))
const questions = (room: Room, topic: Topic) => submissions(room).filter(q => topic.concerns.includes(q.id)).map(q => `${nameOf(room, q.by)}: ${q.question}`)
const quoted = (room: Room, said: Entry[]) => said.map(e => ({ by: nameOf(room, e.by), ...(e.motion && { on: e.motion }), ...(e.objection && { objection: true }), text: e.text }))
// A revision answers what was said about the wording before it, so a topic is always shown whole.
const discussed = (room: Room, topic: string) => quoted(room, room.entries.filter(e => e.kind === 'say' && e.topic === topic && e.by !== 'facilitator'))
const wording = ({ id, text, rationale, evidence }: Motion, by: string) => ({ id, by, text, rationale, evidence })
const settled = (room: Room) => (room.topics ?? []).filter(t => t.status !== 'open').map(t => ({ topic: t.title, status: t.status, text: t.outcome }))

/** Waits for every turn, so nothing is still speaking when the room moves on, then reports the first real failure. */
async function together<T>(turns: Promise<T>[]) {
  const done = await Promise.allSettled(turns)
  return done.map(turn => { if (turn.status === 'rejected') throw turn.reason; return turn.value })
}

type Stage = 'join' | 'propose' | 'challenge' | 'respond' | 'vote'
const calls: Record<Stage, string> = {
  join: 'conference_room_join', propose: 'conference_room_propose', challenge: 'conference_room_say',
  respond: 'conference_room_propose or conference_room_say', vote: 'conference_room_vote',
}

function brief(room: Room, seat: Member, stage: Stage) {
  const topic = currentTopic(room), motion = standing(room)
  return JSON.stringify({
    room: room.id, title: room.title, goal: room.goal, requiredOutputs: room.outputs, ...(room.project && { folder: room.project }),
    you: { id: seat.id, name: seat.name, role: seat.role, agenda: seat.agenda },
    colleagues: room.members.filter(m => m.id !== seat.id).map(m => ({ name: m.name, role: m.role })),
    guidance: guidance(room),
    ...(stage !== 'join' && topic && {
      topic: { id: topic.id, title: topic.title, decide: topic.summary, questions: questions(room, topic) },
      alreadySettled: settled(room), notebook: notes(room),
    }),
    // Each agent keeps its own chat, so the openings it read on the first topic need no repeat.
    ...((stage === 'propose' || stage === 'challenge') && topic?.id === 'T1' && { openings: room.members.filter(m => m.id !== seat.id).map(m => ({ by: m.name, text: m.opening })) }),
    ...(motion && topic && { proposal: wording(motion, nameOf(room, motion.author)), discussion: discussed(room, topic.id) }),
  }, null, 1)
}

/**
 * One ordinary turn in the agent's own chat, and one more when it ended without the call the room waits for.
 * The journal decides whether the call happened, never the words of the reply. Answers why it is still missing:
 * a turn that failed, or one that ended without the call.
 */
async function ask(meeting: Meeting, seat: Member, stage: Stage, label: string, done: (room: Room) => boolean): Promise<{ why: string; failed: boolean } | undefined> {
  const { agents, signal, get, system } = meeting
  let missing = ''
  for (let attempt = 0; attempt < 2; attempt++) {
    signal.throwIfAborted()
    const room = get()
    if (done(room)) return
    const reminder = attempt > 0 && !missing
    const prompt = reminder ? `${say('remind')}\n\nTool: ${calls[stage]}\nRoom ID: ${room.id}\n\n${say(stage)}` : `${say(stage)}\n\n${say('rules')}\n\n${brief(room, seat, stage)}`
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
  let payload = JSON.stringify({ guidance: guidance(get()), ...material }, null, 1)
  if (utf8Bytes(header) + utf8Bytes(payload) > MAX_FACILITATOR_BYTES) {
    const compact = { guidance: guidance(get()), ...material } as Record<string, unknown>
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

export function readAgenda(room: Room, text: string, last: boolean) {
  const { topics } = json(text)
  if (!Array.isArray(topics) || topics.length < 3 || topics.length > 8) throw Error('Give 3 to 8 topics.')
  const known = new Set(submissions(room).map(q => q.id))
  const agenda = topics.map((topic, i) => {
    const { title, owner, summary, covers } = topic ?? {}
    if (typeof title !== 'string' || !title.trim()) throw Error('Every topic needs a title.')
    const lead = room.members.find(m => m.id === owner)
    if (!lead && !last) throw Error(`Use an exact agent ID as the owner of “${title}”.`)
    const concerns = [...new Set<string>(Array.isArray(covers) ? covers.filter(id => known.has(id)) : [])]
    return { title, owner: (lead ?? room.members[i % room.members.length]!).id, summary: typeof summary === 'string' && summary.trim() || title, concerns }
  })
  if (new Set(agenda.map(t => t.title.trim().toLowerCase())).size !== agenda.length) throw Error('Give each topic a different title.')
  // A deliverable the user asked for is never dropped, whatever the helper returned.
  const lost = submissions(room).filter(q => q.by === 'user' && !agenda.some(t => t.concerns.includes(q.id)))
  if (lost.length && !last) throw Error(`List these required outputs under “covers”: ${lost.map(q => q.id).join(', ')}.`)
  for (const { id, question } of lost) {
    if (agenda.length < 8) agenda.push({ title: question, owner: room.members[agenda.length % room.members.length]!.id, summary: question, concerns: [id] })
    else agenda.at(-1)!.concerns.push(id)
  }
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
  meeting.system({ type: 'facilitator_organize', topics })
}

async function debate(meeting: Meeting, topic: Topic, motion: Motion) {
  const { get, system } = meeting
  const open = (room: Room) => room.motions.find(m => m.id === motion.id)?.status === 'open'
  const spoke = (room: Room, id: string) => thread(room, motion).some(e => e.by === id)
  const room = get(), author = room.members.find(m => m.id === motion.author)!
  await together(room.members.filter(m => m.id !== author.id).map(seat =>
    ask(meeting, seat, 'challenge', `Challenge: ${topic.title}`, now => !open(now) || spoke(now, seat.id))))

  const now = get()
  if (!open(now)) return
  const replies = thread(now, motion)
  const first = replies.findIndex(e => e.objection)
  const answered = first >= 0 && replies.slice(first).some(e => e.by === author.id)
  // One answer per topic: a revised wording gets a check by the others, then the vote. A debate cannot circle.
  const round = now.motions.filter(m => m.topic === topic.id).length
  if (first < 0) return system({ type: 'facilitator_call_vote', motion: motion.id, text: 'No objections. Voting is open.' })
  if (round >= 2 || answered) return system({ type: 'facilitator_call_vote', motion: motion.id, text: 'Both sides are on the record. Voting is open.' })

  const { action, note } = await consult(meeting, 'moderate', 'Weighing the objections', {
    topic: topic.title, round, proposal: wording(motion, author.name), replies: discussed(now, topic.id), notebook: notes(now),
  }, (text, last) => {
    let answer: Record<string, unknown> = {}
    try { answer = json(text) } catch (error) { if (!last) throw error }
    const { action, note } = answer
    if (action !== 'author_respond' && action !== 'call_vote' && !last) throw Error('Choose author_respond or call_vote.')
    return { action, note: typeof note === 'string' && note.trim() || 'There are open objections to this wording.' }
  })
  if (!open(get())) return
  if (action === 'call_vote') return system({ type: 'facilitator_call_vote', motion: motion.id, text: note })
  system({ type: 'facilitator_note', text: note, topic: topic.id, motion: motion.id })
  const before = thread(get(), motion).filter(e => e.by === author.id).length
  await ask(meeting, author, 'respond', `Answer objections: ${topic.title}`, now => !open(now) || thread(now, motion).filter(e => e.by === author.id).length > before)
  if (open(get())) system({ type: 'facilitator_call_vote', motion: motion.id, text: 'The wording stands. Voting is open.' })
}

async function ballot(meeting: Meeting, topic: Topic, { id }: Motion) {
  const { get, system } = meeting
  const vote = (room: Room) => room.motions.find(m => m.id === id)!
  await together(get().members.map(seat =>
    ask(meeting, seat, 'vote', `Vote: ${topic.title}`, now => vote(now).status !== 'voting' || vote(now).votes.some(v => v.by === seat.id))))
  if (vote(get()).status === 'voting') system({ type: 'facilitator_close_vote', motion: id })
  const { status, votes } = vote(get())
  const yes = votes.filter(v => v.yes).length
  if (status === 'approved' || status === 'rejected') system({ type: 'facilitator_note', topic: topic.id, motion: id, text: `${status === 'approved' ? 'Approved' : 'Rejected'}, ${yes} yes to ${votes.length - yes} no.` })
}

async function lead(meeting: Meeting, topic: Topic) {
  const owner = meeting.get().members.find(m => m.id === topic.owner)!
  const missing = await ask(meeting, owner, 'propose', `Propose: ${topic.title}`, room => Boolean(standing(room)) || currentTopic(room)?.id !== topic.id)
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
  const parts = [
    `All ${topics.length} topics are settled (${decided} approved${rejected ? `, ${rejected} rejected` : ''}${blocked ? `, ${blocked} blocked/deferred` : ''}). The full after-report is being written in Hobkin Reports.`,
    room.outputs?.length ? `**Requested outcomes:** ${room.outputs.join(' · ')}` : '',
  ]
  const ballotNotes = topics.flatMap(t => {
    const final = room.motions.findLast(m => m.topic === t.id && (m.status === 'approved' || m.status === 'rejected' || m.status === 'deferred'))
    if (!final || !counted(room, final)) return []
    const yes = final.votes.filter(v => v.yes).length
    const no = final.votes.length - yes
    const remarks = final.votes.map(v => `- **${nameOf(room, v.by)} (${v.yes ? 'yes' : 'no'}):** ${clip(v.reason, 500)}`)
    return [`### ${t.id} · ${t.title} (${final.status}, ${yes} yes / ${no} no)\n${remarks.join('\n')}`]
  })
  if (ballotNotes.length) parts.push('## Ballot reasons and reservations\n\n' + ballotNotes.join('\n\n'))
  return parts.filter(Boolean).join('\n\n')
}

/**
 * Byte-bounded brief handed to the mid-tier after-report agent (`conference-report`), preserving every settled
 * decision, vote tally, reservation/dissent, and key verified notebook sources within promptByteLimit().
 */
export function afterReportBrief(room: Room, maxBytes = MAX_REPORT_BRIEF_BYTES) {
  const topics = room.topics ?? []
  const sections: string[] = [
    `# ${room.title}`,
    `Goal: ${room.goal}`,
    room.outputs?.length ? `Required outcomes:\n${room.outputs.map((o, i) => `${i + 1}. ${o}`).join('\n')}` : '',
    room.reportOnly ? 'Scope: Report only. Recommend clearly, but assign no follow-up work.' : 'Scope: Suggest clear next steps for the user to approve. Nothing has started.',
  ].filter(Boolean)

  const topicBlocks = topics.map(t => {
    const final = room.motions.findLast(m => m.topic === t.id && (m.status === 'approved' || m.status === 'rejected' || m.status === 'deferred'))
    const lines = [`## ${t.id} · ${t.title} (${t.status})`]
    if (t.summary) lines.push(`Question: ${t.summary}`)
    lines.push(`Decision:\n${t.outcome ?? final?.text ?? 'No decision recorded.'}`)
    if (final) {
      if (final.rationale) lines.push(`Rationale: ${clip(final.rationale, 1200)}`)
      if (final.evidence.length) lines.push(`Evidence:\n${final.evidence.slice(0, 12).map(e => `- ${clip(e, 300)}`).join('\n')}`)
      if (counted(room, final)) {
        const yes = final.votes.filter(v => v.yes).length
        const no = final.votes.length - yes
        lines.push(`Vote: ${final.status} (${yes} yes, ${no} no)`)
        for (const v of final.votes) lines.push(`- ${nameOf(room, v.by)} (${v.yes ? 'yes' : 'no'}): ${clip(v.reason, 900)}`)
      }
    }
    return lines.join('\n')
  })

  let out = [...sections, ...topicBlocks].join('\n\n')
  if (utf8Bytes(out) > maxBytes) {
    // Tighter pass on vote/rationale commentary only; never drop a topic outcome.
    const compactTopics = topics.map(t => {
      const final = room.motions.findLast(m => m.topic === t.id && (m.status === 'approved' || m.status === 'rejected' || m.status === 'deferred'))
      const lines = [`## ${t.id} · ${t.title} (${t.status})`, `Decision: ${t.outcome ?? final?.text ?? 'None'}`]
      if (final && counted(room, final)) {
        const yes = final.votes.filter(v => v.yes).length
        lines.push(`Vote: ${final.status} (${yes}/${final.votes.length} yes)`)
        for (const v of final.votes) lines.push(`- ${nameOf(room, v.by)} (${v.yes ? 'yes' : 'no'}): ${clip(v.reason, 350)}`)
      }
      return lines.join('\n')
    })
    out = [...sections, ...compactTopics].join('\n\n')
  }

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
  return utf8Bytes(out) <= maxBytes ? out : out.slice(0, Math.floor(maxBytes * 0.9))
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
    const room = meeting.get(), topic = currentTopic(room), motion = standing(room)
    if (!topic) return conclude(meeting)
    if (!motion) await lead(meeting, topic)
    else if (motion.status === 'open') await debate(meeting, topic, motion)
    else await ballot(meeting, topic, motion)
  }
}
