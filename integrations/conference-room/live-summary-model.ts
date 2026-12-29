import { proposalLabels, type Entry, type LiveSummary, type Motion, type Room } from './contract.ts'
import { discussion } from './discussion.ts'
import { currentTopic } from './journal-domain.ts'

export type SummaryTone = 'quiet' | 'ok' | 'warn' | 'bad' | 'accent'

export interface SummaryFeedItem {
  /** Anchor entry ID (the latest entry ID when consecutive notes are grouped). */
  id: string
  /** Every entry ID covered by this item, oldest to newest. */
  entryIds: string[]
  /** Number of grouped entries (1 for ordinary turns, >=1 for consecutive notes). */
  count: number
  at: number
  by: string
  kind: string
  topic?: string
  motion?: string
  objection?: boolean
  /** Full text of the latest entry in this item. */
  text: string
  /** All texts when consecutive notes are grouped, oldest to newest. */
  noteTexts?: string[]
  /** Badge label shown beside the speaker, if informative. */
  tag?: string
  /** Semantic tone for the badge. */
  tagTone?: SummaryTone
  /** Short deterministic fallback line when no Fast-tier summary is cached for this item yet. */
  fallback: string
  /** True when this item is substantive enough to benefit from a Fast-tier one-liner. */
  needsModel: boolean
}

export interface RightNowSummary {
  /** Short stage pill, e.g. "1/4 joined", "Topic 2/8 · Voting", "Paused". */
  stage: string
  stageTone: SummaryTone
  /** Current open topic, when one is active. */
  topic?: { id: string; index: number; total: number; title: string }
  /** Current standing proposal, when one is open or voting. */
  motion?: { id: string; label: string; status: Motion['status']; votes: number; total: number }
  /** One or two short sentences describing what is happening right now. */
  text: string
  /** True when `text` came from the Fast-tier live summarizer. */
  ai: boolean
  /** Topic progress counts for the room. */
  settled: number
  totalTopics: number
}

const SHORT_TEXT_LIMIT = 110
const FALLBACK_LIMIT = 148
const NOW_LIMIT = 240
const ITEM_LIMIT = 180

/** Strip lightweight Markdown decorations and collapse whitespace so a summary stays on 1-2 clean lines. */
export function cleanLine(raw: string): string {
  return raw
    .replaceAll('\r\n', '\n')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Clip plain text cleanly at a sentence or word boundary. */
export function clipLine(raw: string, max = FALLBACK_LIMIT): string {
  const text = cleanLine(raw)
  if (text.length <= max) return text
  // Prefer a crisp leading sentence when it carries enough substance.
  const firstEnd = text.search(/[.!?](?:\s|$)/)
  if (firstEnd >= 28 && firstEnd + 1 <= max) return text.slice(0, firstEnd + 1)
  const slice = text.slice(0, max - 1)
  const space = slice.lastIndexOf(' ')
  const cut = space >= Math.floor(max * 0.55) ? slice.slice(0, space) : slice
  return cut.replace(/[,;:\-–—\s]+$/, '') + '…'
}

function stripVotePrefix(text: string): { yes?: boolean; body: string } {
  const match = text.match(/^\s*(yes|no)\s*:\s*(.*)$/is)
  if (!match) return { body: text }
  const yes = match[1]!.toLowerCase() === 'yes'
  let body = match[2]!.trim()
  // Many agents start their reason with "Yes." / "No." right after "Yes: ".
  body = body.replace(/^(?:yes|no)[.,!:\s—–-]+/i, '').trim()
  return { yes, body: body || (yes ? 'Voted yes.' : 'Voted no.') }
}

function agendaDigest(room: Room, fallbackText: string): string {
  const topics = room.topics ?? []
  if (!topics.length) return clipLine(fallbackText, FALLBACK_LIMIT)
  const names = topics.slice(0, 3).map(t => t.title)
  const more = topics.length > 3 ? ` +${topics.length - 3} more` : ''
  return clipLine(`Set ${topics.length} topics: ${names.join('; ')}${more}.`, FALLBACK_LIMIT)
}

function itemTag(entry: Entry, count: number, labels: ReadonlyMap<string, string>, voteYes?: boolean): { tag?: string; tagTone?: SummaryTone } {
  switch (entry.kind) {
    case 'opening': return { tag: 'Opening', tagTone: 'quiet' }
    case 'agenda': return { tag: 'Agenda', tagTone: 'accent' }
    case 'propose': return { tag: labels.get(entry.motion ?? '') ?? 'Proposal', tagTone: 'accent' }
    case 'floor': return { tag: 'Floor', tagTone: 'accent' }
    case 'call': return { tag: 'Vote open', tagTone: 'accent' }
    case 'vote': return voteYes === true ? { tag: 'Yes', tagTone: 'ok' } : voteYes === false ? { tag: 'No', tagTone: 'bad' } : { tag: 'Vote', tagTone: 'quiet' }
    case 'close': return { tag: 'Vote closed', tagTone: 'quiet' }
    case 'note': return { tag: count > 1 ? `${count} notes` : 'Note', tagTone: 'quiet' }
    case 'require': return { tag: 'Requested outcome', tagTone: 'accent' }
    case 'guide': return { tag: 'Guidance', tagTone: 'accent' }
    case 'decline': return { tag: 'Declined', tagTone: 'bad' }
    case 'observation': return entry.by === 'facilitator' ? { tag: 'Unresolved', tagTone: 'warn' } : { tag: 'Settled', tagTone: 'ok' }
    case 'raise': return { tag: 'Raised', tagTone: 'warn' }
    case 'review': return { tag: 'Review', tagTone: 'quiet' }
    case 'done': return { tag: 'Confirmed', tagTone: 'ok' }
    case 'report': return { tag: 'Report', tagTone: 'ok' }
    case 'say':
      if (entry.correction) return { tag: 'Correction', tagTone: 'warn' }
      if (entry.objection || entry.stance === 'object') return { tag: 'Objection', tagTone: 'warn' }
      if (entry.stance === 'challenge') return { tag: 'Challenge', tagTone: 'warn' }
      if (entry.stance === 'concede') return { tag: 'Conceded', tagTone: 'ok' }
      return {}
    default:
      return { tag: entry.kind.replaceAll('-', ' '), tagTone: 'quiet' }
  }
}

/**
 * Chronological (oldest -> newest) compact feed of discussion turns. Consecutive `note` entries by
 * the same author collapse into a single item anchored to the newest note in that burst so evidence
 * dumps never bury the conversation.
 */
export function buildSummaryFeed(room: Room, labels: ReadonlyMap<string, string> = proposalLabels(room.motions)): SummaryFeedItem[] {
  const entries = discussion(room)
  const grouped: { latest: Entry; entries: Entry[] }[] = []
  for (const entry of entries) {
    const prev = grouped.at(-1)
    if (entry.kind === 'note' && prev && prev.latest.kind === 'note' && prev.latest.by === entry.by) {
      prev.entries.push(entry)
      prev.latest = entry
    } else {
      grouped.push({ latest: entry, entries: [entry] })
    }
  }

  return grouped.map(({ latest, entries: batch }): SummaryFeedItem => {
    const count = batch.length
    if (latest.kind === 'note') {
      const noteTexts = batch.map(item => item.text)
      const latestClean = cleanLine(latest.text)
      const suffix = count > 1 ? ` (+${count - 1} earlier)` : ''
      const fallback = clipLine(latestClean, FALLBACK_LIMIT - suffix.length) + suffix
      const needsModel = count > 1 || latestClean.length > SHORT_TEXT_LIMIT
      return {
        id: latest.id,
        entryIds: batch.map(item => item.id),
        count,
        at: latest.at,
        by: latest.by,
        kind: 'note',
        topic: latest.topic,
        text: latest.text,
        noteTexts,
        ...itemTag(latest, count, labels),
        fallback,
        needsModel,
      }
    }

    if (latest.kind === 'vote') {
      const { yes, body } = stripVotePrefix(latest.text)
      const cleaned = cleanLine(body)
      return {
        id: latest.id,
        entryIds: [latest.id],
        count: 1,
        at: latest.at,
        by: latest.by,
        kind: latest.kind,
        topic: latest.topic,
        motion: latest.motion,
        text: latest.text,
        ...itemTag(latest, 1, labels, yes),
        fallback: clipLine(cleaned, FALLBACK_LIMIT),
        needsModel: cleaned.length > SHORT_TEXT_LIMIT,
      }
    }

    if (latest.kind === 'agenda') {
      return {
        id: latest.id,
        entryIds: [latest.id],
        count: 1,
        at: latest.at,
        by: latest.by,
        kind: latest.kind,
        text: latest.text,
        ...itemTag(latest, 1, labels),
        fallback: agendaDigest(room, latest.text),
        needsModel: false,
      }
    }

    const cleaned = cleanLine(latest.text)
    const trivialKind = latest.kind === 'call' || latest.kind === 'close' || latest.kind === 'report'
    return {
      id: latest.id,
      entryIds: [latest.id],
      count: 1,
      at: latest.at,
      by: latest.by,
      kind: latest.kind,
      topic: latest.topic,
      motion: latest.motion,
      objection: latest.objection,
      text: latest.text,
      ...itemTag(latest, 1, labels),
      fallback: clipLine(cleaned, FALLBACK_LIMIT),
      needsModel: !trivialKind && cleaned.length > SHORT_TEXT_LIMIT,
    }
  })
}

const isSettledTopic = (status: string) => status === 'decided' || status === 'rejected' || status === 'resolved'

function standingMotion(room: Room): Motion | undefined {
  return room.motions.find(motion => motion.status === 'open' || motion.status === 'voting')
}

function personName(room: Room, id: string): string {
  if (id === 'system') return 'Conference Room'
  if (id === 'facilitator') return 'Facilitator'
  if (id === 'user') return 'You'
  return room.members.find(member => member.id === id)?.name ?? id
}

/**
 * Fingerprint of conversational state that warrants a fresh live summary. Working-status `log`
 * pulses are deliberately excluded so agent heartbeats never amplify model calls.
 */
export function summaryContentKey(room: Room): string {
  const feed = buildSummaryFeed(room)
  const last = feed.at(-1)
  const topic = currentTopic(room)
  const motion = standingMotion(room)
  return [
    room.status,
    topic?.id ?? '',
    motion?.id ?? '',
    motion?.status ?? '',
    motion?.votes.length ?? 0,
    feed.length,
    last?.id ?? '',
    last?.count ?? 0,
  ].join('|')
}

/** Deterministic "Right now" line — always accurate immediately, with zero model latency. */
export function deterministicRightNow(room: Room, labels: ReadonlyMap<string, string> = proposalLabels(room.motions), issueText?: string): Omit<RightNowSummary, 'ai'> {
  const topics = room.topics ?? []
  const settled = topics.filter(topic => isSettledTopic(topic.status)).length
  const totalTopics = topics.length
  const totalMembers = room.members.length
  const ready = room.members.filter(m => m.status === 'joined' || m.status === 'ready').length
  const open = currentTopic(room)
  const openIndex = open ? topics.findIndex(t => t.id === open.id) + 1 : 0
  const motion = standingMotion(room)
  const motionInfo = motion ? {
    id: motion.id,
    label: labels.get(motion.id) ?? motion.id,
    status: motion.status,
    votes: motion.votes.length,
    total: totalMembers,
  } : undefined
  const topicInfo = open ? { id: open.id, index: openIndex, total: totalTopics, title: open.title } : undefined

  if (room.status === 'inviting') {
    const waiting = room.members.filter(m => m.status !== 'joined' && m.status !== 'ready').map(m => m.name)
    const verb = room.tools ? 'joined' : 'ready'
    const text = ready === 0
      ? `Waiting for ${totalMembers} agents to ${room.tools ? 'join and post openings' : 'prepare their independent agendas'}.`
      : waiting.length
        ? `${ready} of ${totalMembers} ${verb}. Waiting on ${waiting.slice(0, 3).join(', ')}${waiting.length > 3 ? ` +${waiting.length - 3}` : ''}.`
        : `All ${totalMembers} agents ${verb}. Starting the live discussion.`
    return { stage: `${ready}/${totalMembers} ${verb}`, stageTone: 'accent', text, settled, totalTopics }
  }

  if (room.status === 'stalled') {
    const detail = issueText ? `: ${clipLine(issueText, 120)}` : ''
    return {
      stage: 'Paused', stageTone: 'warn', topic: topicInfo, motion: motionInfo,
      text: `Conference paused until you send guidance${detail}`, settled, totalTopics,
    }
  }

  if (room.status === 'expired') {
    return {
      stage: 'Time expired', stageTone: 'warn', topic: topicInfo, motion: motionInfo,
      text: 'Time is up. Extend the conference to keep going.', settled, totalTopics,
    }
  }

  if (room.status === 'completed') {
    const approved = room.motions.filter(m => m.status === 'approved').length
    const text = totalTopics > 0
      ? `All ${totalTopics} topics finished (${approved} approved). The report is ready.`
      : `Conference completed with ${approved} approved ${approved === 1 ? 'decision' : 'decisions'}.`
    return { stage: totalTopics ? `${settled}/${totalTopics} settled` : 'Completed', stageTone: 'ok', text, settled, totalTopics }
  }

  if (room.status === 'cancelled') {
    const detail = issueText && issueText !== 'Conference cancelled' ? `: ${clipLine(issueText, 120)}` : '.'
    return { stage: 'Cancelled', stageTone: 'bad', text: `Conference stopped early${detail}`, settled, totalTopics }
  }

  // Live room
  if (!totalTopics) {
    const text = room.tools
      ? `All ${totalMembers} agents joined. Facilitator is organizing the agenda.`
      : `Discussion is live with ${totalMembers} agents.`
    return { stage: room.tools ? 'Building agenda' : 'Live', stageTone: 'accent', text, settled, totalTopics }
  }

  if (!open) {
    return {
      stage: `${settled}/${totalTopics} settled`, stageTone: 'ok',
      text: room.draft ? 'Reviewing the final decision brief.' : `All ${totalTopics} topics are settled. Wrapping up the brief.`,
      settled, totalTopics,
    }
  }

  if (!motion) {
    const owner = personName(room, open.owner)
    const prior = settled > 0 ? ` ${settled} of ${totalTopics} settled so far.` : ''
    return {
      stage: `Topic ${openIndex}/${totalTopics}`, stageTone: 'accent', topic: topicInfo,
      text: `Waiting for ${owner} to propose wording on ${open.title}.${prior}`,
      settled, totalTopics,
    }
  }

  if (motion.status === 'voting') {
    return {
      stage: `Topic ${openIndex}/${totalTopics} · Voting`, stageTone: 'accent', topic: topicInfo, motion: motionInfo,
      text: `Voting on ${motionInfo!.label} for ${open.title} (${motion.votes.length} of ${totalMembers} ballots cast).`,
      settled, totalTopics,
    }
  }

  const replies = room.entries.filter(e => e.kind === 'say' && e.motion === motion.id && e.by !== 'facilitator')
  const objections = replies.filter(e => e.objection || e.stance === 'object').length
  const challenges = replies.filter(e => e.stance === 'challenge').length
  const author = personName(room, motion.author)
  const tension = objections + challenges
  const debateLine = objections > 0
    ? `${author} proposed ${motionInfo!.label} on ${open.title}. ${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}, ${objections} ${objections === 1 ? 'objection' : 'objections'}${challenges ? `, ${challenges} ${challenges === 1 ? 'challenge' : 'challenges'}` : ''}.`
    : tension > 0
      ? `${author} proposed ${motionInfo!.label} on ${open.title}. ${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}, ${challenges} ${challenges === 1 ? 'challenge' : 'challenges'}.`
      : replies.length > 0
        ? `${author} proposed ${motionInfo!.label} on ${open.title}. ${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}, no objections yet.`
        : `${author} proposed ${motionInfo!.label} on ${open.title}. Waiting for colleagues to respond.`
  return {
    stage: `Topic ${openIndex}/${totalTopics} · Debating`, stageTone: 'accent', topic: topicInfo, motion: motionInfo,
    text: debateLine, settled, totalTopics,
  }
}

/**
 * Pick the best "Right now" view: uses the Fast-tier `liveSummary.now` while it matches the room's
 * current status and hasn't been superseded by a terminal transition; otherwise falls back to the
 * instant deterministic status so the user never sees a stale stage.
 */
export function resolveRightNow(room: Room, liveSummary?: LiveSummary, labels: ReadonlyMap<string, string> = proposalLabels(room.motions), issueText?: string): RightNowSummary {
  const base = deterministicRightNow(room, labels, issueText)
  const freshAi = Boolean(
    liveSummary?.now?.trim() &&
    liveSummary.revision > 0 &&
    (room.status === 'live' || room.status === 'inviting' || liveSummary.revision >= room.revision),
  )
  if (freshAi && liveSummary) {
    return { ...base, text: clipLine(liveSummary.now, NOW_LIMIT), ai: true }
  }
  return { ...base, ai: false }
}

/** Resolve one item's displayed one-liner: Fast-tier summary if present, else instant deterministic fallback. */
export function itemSummaryText(item: SummaryFeedItem, liveSummary?: LiveSummary): string {
  const cached = liveSummary?.entries[item.id]
  if (cached && cached.trim()) return clipLine(cached, ITEM_LIMIT)
  return item.fallback
}

/** Sanitize untrusted Fast-tier JSON output to plain single-line text within strict bounds. */
export function sanitizeModelSummary(raw: string, allowedIds: ReadonlySet<string>): { now: string; items: Record<string, string> } | null {
  const start = raw.indexOf('{')
  const end = raw.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  let parsed: unknown
  try { parsed = JSON.parse(raw.slice(start, end + 1)) } catch { return null }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
  const record = parsed as Record<string, unknown>
  const nowRaw = typeof record.now === 'string' ? cleanLine(record.now) : ''
  const items: Record<string, string> = {}
  if (record.items && typeof record.items === 'object' && !Array.isArray(record.items)) {
    for (const [id, value] of Object.entries(record.items as Record<string, unknown>)) {
      if (!allowedIds.has(id) || typeof value !== 'string') continue
      const cleaned = cleanLine(value)
      if (cleaned) items[id] = clipLine(cleaned, ITEM_LIMIT)
    }
  }
  if (!nowRaw && Object.keys(items).length === 0) return null
  return { now: nowRaw ? clipLine(nowRaw, NOW_LIMIT) : '', items }
}
