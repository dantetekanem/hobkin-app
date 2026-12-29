import { counted, proposalLabels, type Review, type Room, type Topic } from '../contract.ts'
import { missingBallots, submissions } from '../deliberation.ts'
import { auditRoomReport, proposedDraftBadge, type ArtifactGap, type ProposedDraft, type RoomReportAudit } from '../report-synthesis.ts'

type Tone = 'quiet' | 'ok' | 'warn' | 'bad' | 'accent'

/** Historical archives have no topics at all. A new room has a list, even while it is empty. */
export const hasAgenda = (room: Room) => room.topics !== undefined
/** Where agents use tools, each opening counts as soon as it is posted. A sealed room opens when its last agent joins, or never. */
export const agendaRevealed = (room: Room) => hasAgenda(room) && (room.deadline !== undefined || room.tools === true && room.members.some(member => member.dossier))
export const hasOwnerReport = (room: Room) => hasAgenda(room) && Boolean(room.report)

export const topicStatus: Record<Topic['status'], string> = {
  open: 'Open', decided: 'Decided', rejected: 'Rejected', resolved: 'Resolved', blocked: 'Blocked', deferred: 'Deferred',
}
const tones: Record<Topic['status'], Tone> = { open: 'accent', decided: 'ok', rejected: 'bad', resolved: 'ok', blocked: 'warn', deferred: 'quiet' }
export const topicTone = (status: Topic['status']) => tones[status]
const isSettled = ({ status }: Topic) => status === 'decided' || status === 'rejected' || status === 'resolved'

export function topicProgress(room: Room) {
  const topics = room.topics ?? []
  const count = (status: Topic['status']) => topics.filter(topic => topic.status === status).length
  return { total: topics.length, settled: topics.filter(isSettled).length, blocked: count('blocked'), deferred: count('deferred') }
}

export type Submission = ReturnType<typeof submissions>[number]

/** Every agent's own concerns, apart from those raised once the agendas were open. The journal owns their IDs. */
export function agendaConcerns(room: Room) {
  const raised = submissions(room).filter(item => item.by !== 'user')
  const sealed = room.members.reduce((count, member) => count + (member.dossier?.concerns.length ?? 0), 0)
  return { own: raised.slice(0, sealed), added: raised.slice(sealed) }
}

export const coveringTopics = (room: Room, concern: string) => (room.topics ?? []).filter(topic => topic.concerns.includes(concern))

/** A topic's questions in words, both the user's requested outputs and the agents' own concerns. */
export const topicQuestions = (room: Room, topic: Topic) => submissions(room).filter(item => topic.concerns.includes(item.id))

/** A rejected or deferred topic keeps the wording that did not pass. Never let it read as the room's decision. */
export function topicOutcome({ status, outcome }: Topic) {
  if (!outcome) return 'No outcome recorded.'
  return status === 'rejected' ? `Rejected proposal: ${outcome}` : status === 'deferred' ? `Deferred proposal: ${outcome}` : outcome
}

/** A line of the record. It only ever repeats what the room stored. */
export interface RecordItem { key: string; text: string; title?: string; by?: string; status?: string; tone?: Tone; motion?: string; topic?: string; meta?: string; gap?: string }

/** Every adopted proposal word for word, then topics that were rejected or settled without a vote. */
export function decisions(room: Room, audit: RoomReportAudit = auditRoomReport(room)): RecordItem[] {
  const topics = room.topics ?? []
  const byTopic = new Map(audit.topics.map(ts => [ts.topic.id, ts]))
  const adopted = room.motions.filter(motion => motion.status === 'approved')
  const byVote = new Set(adopted.map(motion => motion.topic))
  return [
    ...adopted.map((motion): RecordItem => {
      const ts = motion.topic ? byTopic.get(motion.topic) : undefined
      const voted = counted(room, motion)
      const yes = voted ? motion.votes.filter(v => v.yes).length : 0
      const no = voted ? motion.votes.length - yes : 0
      const missing = voted ? missingBallots(room, motion) : ''
      const meta = voted ? [`${yes} yes, ${no} no`, missing].filter(Boolean).join(' · ') : undefined
      const gap = ts?.gaps.filter(g => g.kind !== 'no_approved_decision').map(g => g.detail).join(' ') || undefined
      return {
        key: motion.id,
        title: topics.find(topic => topic.id === motion.topic)?.title,
        text: motion.text,
        status: 'Adopted',
        tone: gap ? 'warn' : 'ok',
        motion: motion.id,
        topic: motion.topic,
        ...(meta ? { meta } : {}),
        ...(gap ? { gap } : {}),
      }
    }),
    ...topics.filter(topic => isSettled(topic) && !byVote.has(topic.id)).map((topic): RecordItem => ({
      key: topic.id, title: topic.title, text: topicOutcome(topic), status: topicStatus[topic.status], tone: topicTone(topic.status), motion: room.motions.findLast(motion => motion.topic === topic.id)?.id, topic: topic.id,
    })),
  ]
}

/** Proposed drafts and superseded wording kept strictly separate from adopted decisions. */
export function proposedDraftItems(room: Room, audit: RoomReportAudit = auditRoomReport(room)): RecordItem[] {
  const knownTopics = new Set(room.topics?.map(topic => topic.id))
  const topicsById = new Map((room.topics ?? []).map(topic => [topic.id, topic]))
  return audit.proposedDrafts
    .filter((draft: ProposedDraft) => {
      // Loose open/voting/deferred motions are already shown in Unresolved.
      if ((!draft.topicId || !knownTopics.has(draft.topicId)) && ['open', 'voting', 'deferred'].includes(draft.status)) return false
      // A rejected/deferred topic's own final motion is already shown with its explicit prefix.
      const topic = draft.topicId ? topicsById.get(draft.topicId) : undefined
      if (topic && (topic.status === 'rejected' || topic.status === 'deferred') && topic.outcome === draft.text) return false
      return true
    })
    .map((draft): RecordItem => {
      const tally = draft.voted && draft.yes !== undefined && draft.no !== undefined
        ? [`${draft.yes} yes, ${draft.no} no`, draft.missing].filter(Boolean).join(' · ')
        : undefined
      const meta = [draft.authorName, tally, draft.supersededReason].filter(Boolean).join(' · ')
      return {
        key: `draft-${draft.motionId}`,
        title: draft.topicTitle ? `${draft.topicTitle} · ${draft.label}` : draft.label,
        text: draft.text,
        status: proposedDraftBadge(draft.status, draft.supersededReason),
        tone: draft.status === 'rejected' ? 'bad' : draft.supersededReason ? 'warn' : 'quiet',
        motion: draft.motionId,
        topic: draft.topicId,
        ...(meta ? { meta } : {}),
      }
    })
}

export function reportAudit(room: Room): RoomReportAudit {
  return auditRoomReport(room)
}

export function reportArtifactGaps(room: Room, audit: RoomReportAudit = auditRoomReport(room)): ArtifactGap[] {
  return audit.gaps.filter(gap => gap.kind !== 'no_approved_decision')
}

/** An agent's last word on the report. */
export const latestReviews = (room: Room): Review[] => [...new Map((room.reviews ?? []).map(review => [review.by, review])).values()]

/** Topics and loose proposals with no result, and any agent who did not approve the report. */
export function unresolved(room: Room): RecordItem[] {
  const known = new Set(room.topics?.map(topic => topic.id))
  const labels = proposalLabels(room.motions)
  return [
    ...(room.topics ?? []).filter(topic => !isSettled(topic)).map((topic): RecordItem => ({
      key: topic.id, title: topic.title, text: topicOutcome(topic), status: topicStatus[topic.status], tone: topicTone(topic.status), motion: room.motions.findLast(motion => motion.topic === topic.id)?.id, topic: topic.id,
    })),
    ...room.motions.filter(motion => ['open', 'voting', 'deferred'].includes(motion.status) && !(motion.topic && known.has(motion.topic))).map((motion): RecordItem => ({
      key: motion.id, title: labels.get(motion.id), text: motion.text, status: motion.status === 'voting' ? 'Voting' : motion.status === 'open' ? 'Open' : 'Deferred', motion: motion.id,
    })),
    ...latestReviews(room).filter(review => !review.approved).map((review): RecordItem => ({ key: `review-${review.by}`, by: review.by, text: review.text })),
  ]
}

/** What the adopted proposals and the topics cite, plus the passages the room verified itself or its agents pinned from a source. */
export function sources(room: Room): string[] {
  return [...new Set([
    ...room.motions.filter(motion => motion.status === 'approved').flatMap(motion => motion.evidence),
    ...(room.topics ?? []).flatMap(topic => topic.evidence ?? []),
    ...room.notebook.filter(note => note.room === room.id && (note.label === 'verified' || room.tools && note.label === 'promising')).map(note => note.source),
  ].filter(Boolean))]
}
