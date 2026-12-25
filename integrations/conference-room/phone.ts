import { remoteText } from '#host/remote/contents.ts'
import { GONE, keyed, ROOM_FOLLOWS, type ListContent } from '#host/remote/lists.ts'
import { safeRemoteActivity, safeRemotePreviewText, visibleMetadata } from '#host/remote/principal.ts'
import { isConferenceId, WINDOW_MOST, type ConferenceHead, type ConferenceItem } from '#shared/remote/messaging.ts'
import { counted, type LiveSummary, type Room } from './contract.ts'
import { discussion } from './discussion.ts'

// Unlike a chat, these lists never mint file tokens, even for links in the final brief.
const withoutFiles = (text: string) => text.replace(/(?:file:\/\/|~\/)[^\s,;)`"']+/gi, '[path]')
const speaker = (name: string) => safeRemoteActivity(withoutFiles(name), 120) ?? 'Participant'
const MAX_DETAIL_BYTES = 2 * 1024 * 1024
const origin = 'Conference Room'

/** Only what the public discussion shows. Never forward raw journal objects, private logs or file capabilities. */
function detail(room: Room, summary?: LiveSummary): ListContent {
  const names = new Map(room.members.filter(visibleMetadata).map(m => [m.id, speaker(m.name)]))
  names.set('facilitator', 'Facilitator').set('user', 'You').set('system', origin)
  const settled = new Set(room.motions.filter(m => counted(room, m)).map(m => m.id))
  const entries = discussion(room).filter(e => e.kind !== 'report' && visibleMetadata(e) && !e.agent && e.working === undefined &&
    isConferenceId(e.id) && names.has(e.by) && (e.kind !== 'vote' || (e.motion && settled.has(e.motion))))
  const last = room.entries.at(-1)?.at ?? room.createdAt
  const rows = entries.slice(-WINDOW_MOST).map(({ id, kind, by, text, at }) => ({ id, kind, by: names.get(by)!, text, at }))
  for (const topic of room.topics ?? []) {
    if (!topic.outcome || topic.status === 'open' || !visibleMetadata(topic) || !/^T\d+$/.test(topic.id)) continue
    const motion = room.motions.findLast(m => m.topic === topic.id && m.text === topic.outcome)
    const at = room.entries.findLast(e => e.topic === topic.id || (motion && e.motion === motion.id))?.at ?? last
    rows.push({ id: `outcome:${topic.id}`, kind: 'outcome', by: origin, text: `${topic.title} (${topic.status}): ${topic.outcome}`, at })
  }
  // The desktop digest may paraphrase a ballot. Withhold it while even one is sealed.
  if (summary?.now && visibleMetadata(summary) && summary.revision > 0 && summary.revision <= room.revision &&
      (room.status === 'live' || room.status === 'inviting' || summary.revision === room.revision) &&
      !room.motions.some(m => m.votes.length && !settled.has(m.id))) {
    rows.push({ id: 'summary', kind: 'summary', by: origin, text: summary.now, at: summary.updatedAt ?? last })
  }
  if (room.report && ['completed', 'expired', 'cancelled'].includes(room.status)) {
    rows.push({ id: 'report', kind: 'report', by: origin, text: room.report, at: last })
  }
  rows.sort((a, b) => a.at - b.at)
  const items: ConferenceItem[] = []
  let bytes = 0
  let start = entries.length <= WINDOW_MOST
  for (const row of rows.reverse()) {
    const text = remoteText(withoutFiles(row.text))?.text
    if (!text) continue
    const item = keyed({ ...row, text })
    bytes += Buffer.byteLength(JSON.stringify(item))
    if (bytes > MAX_DETAIL_BYTES || items.length === WINDOW_MOST) { start = false; break }
    items.push(item)
  }
  return { items: items.reverse(), start }
}

/** Reuse startup replay and committed events for the index. Read only a known, selected room, once per version. */
export class PhoneConferences {
  readonly #heads = new Map<string, ConferenceHead>()
  readonly #details = new Map<string, { summary?: string; at?: number; revision?: number; content: ListContent }>()
  readonly #snapshot: (id: string) => Room | undefined
  readonly #summary: (id: string) => LiveSummary | undefined
  #index?: ListContent

  constructor(snapshot: (id: string) => Room | undefined, summary: (id: string) => LiveSummary | undefined) {
    this.#snapshot = snapshot
    this.#summary = summary
  }

  accept(room: Room) {
    const { id, createdAt, revision, status } = room
    if (!visibleMetadata(room) || !isConferenceId(id)) return this.forget(id)
    this.#heads.set(id, keyed({ id, createdAt, revision, status,
      title: safeRemoteActivity(withoutFiles(room.title), 640) ?? origin,
      goal: safeRemotePreviewText(withoutFiles(room.goal), 8000) ?? '',
      members: room.members.filter(visibleMetadata).slice(0, 10).map(m => speaker(m.name)),
    }))
    if (this.#heads.size > WINDOW_MOST) this.forget(this.#heads.keys().next().value!)
    this.#details.delete(id)
    this.#index = undefined
  }

  forget(id: string) {
    this.#heads.delete(id)
    this.#details.delete(id)
    this.#index = undefined
  }

  read(id?: string): ListContent {
    if (id === undefined) return this.#index ??= { items: [...this.#heads.values()].sort((a, b) => a.createdAt - b.createdAt), start: true }
    const head = this.#heads.get(id)
    if (!head) return GONE
    const summary = this.#summary(id)
    const known = this.#details.get(id)
    this.#details.delete(id)
    if (known && known.summary === summary?.now && known.at === summary?.updatedAt && known.revision === summary?.revision) {
      this.#details.set(id, known)
      return known.content
    }
    const room = this.#snapshot(id)
    if (!room || room.id !== id || room.revision !== head.revision || !visibleMetadata(room)) return GONE
    const content = detail(room, summary)
    this.#details.set(id, { summary: summary?.now, at: summary?.updatedAt, revision: summary?.revision, content })
    if (this.#details.size > ROOM_FOLLOWS) this.#details.delete(this.#details.keys().next().value!)
    return content
  }
}
