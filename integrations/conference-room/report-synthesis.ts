import { counted, proposalLabels, type Motion, type Room, type Topic } from './contract.ts'
import { postureLabel, votingRuleBadge } from './debate-config.ts'
import {
  classifyChannelText,
  deliverableGaps,
  detectChannelDirective,
  effectiveTopicSpec,
  findMetaAdviceIssue,
  findPlaceholderIssue,
  findPlaceholderTokens,
  motionBody,
  staleGuidanceForTopic,
  validateProposalArtifact,
  type CommunicationMedium,
  type DeliverableGap,
  type TopicRequirementSpec,
} from './proposal-validation.ts'

export type ArtifactGapKind =
  | 'channel_mismatch_missing_artifact'
  | 'missing_copy_ready_wording'
  | 'misleading_placeholder'
  | 'superseded_by_guidance'
  | 'no_approved_decision'

export interface ArtifactGap {
  topicId: string
  topicTitle: string
  kind: ArtifactGapKind
  detail: string
  tokens?: string[]
  expectedChannel?: string
  expectedFormat?: string
  unanimous?: boolean
  guidanceEntryId?: string
}

export type DraftStatus = 'rejected' | 'deferred' | 'withdrawn' | 'superseded' | 'open' | 'voting'

export interface ProposedDraft {
  motionId: string
  label: string
  topicId?: string
  topicTitle?: string
  authorId: string
  authorName: string
  status: DraftStatus
  supersededReason?: string
  text: string
  voted: boolean
  yes?: number
  no?: number
  missing?: string
}

export interface GuidanceNote {
  id: string
  index: number
  at: number
  text: string
  timing: string
  medium?: CommunicationMedium
  channel?: string
}

export interface TopicReportStatus {
  topic: Topic
  motion?: Motion
  spec: TopicRequirementSpec
  adopted: boolean
  voted: boolean
  unanimous: boolean
  yes: number
  no: number
  missing: string
  wordingKind: 'adopted' | 'resolved' | 'proposed_draft' | 'blocked' | 'none'
  gaps: ArtifactGap[]
  unadoptedDrafts: ProposedDraft[]
}

export interface RoomReportAudit {
  topics: TopicReportStatus[]
  gaps: ArtifactGap[]
  guidance: GuidanceNote[]
  proposedDrafts: ProposedDraft[]
  hasGaps: boolean
  hasIncompleteArtifacts: boolean
  partial: boolean
}

export const MAX_REPORT_BRIEF_BYTES = 180_000

const utf8Bytes = (value: string) => Buffer.byteLength(value, 'utf8')
const clip = (text = '', max = 400) => text.length > max ? text.slice(0, max - 1).trimEnd() + '…' : text
const nameOf = (room: Room, id: string) => id === 'user' ? 'The user' : id === 'facilitator' ? 'Facilitator' : room.members.find(m => m.id === id)?.name ?? id
const cell = (text: string) => text.replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ').trim()

function settledMotion(room: Room, topic: Topic): Motion | undefined {
  return room.motions.findLast(m => m.topic === topic.id &&
    (m.status === 'approved' || m.status === 'rejected' || m.status === 'deferred') && m.text === topic.outcome)
}

function absentBallots(room: Room, motion: Motion): string {
  const missing = room.members.filter(s => !motion.votes.some(v => v.by === s.id)).map(s => s.name)
  return missing.length ? 'Missing ballot' + (missing.length === 1 ? ': ' : 's: ') + missing.join(', ') : ''
}

export function topicChannelField(topic: Topic): string | undefined {
  return topic.channel?.trim() || undefined
}

export function motionSupersededReason(motion: Motion): string | undefined {
  return motion.supersededReason?.trim() || undefined
}

/** End on a whole code point, not halfway through a UTF-8 sequence. */
export function clipBytes(value: string, bytes: number) {
  if (utf8Bytes(value) <= bytes) return value
  if (bytes < 3) return ''
  return Buffer.from(value).subarray(0, bytes - 3).toString('utf8').replace(/\uFFFD$/, '') + '…'
}

export const findReportPlaceholderTokens = findPlaceholderTokens

// Segment-level inspection for unstructured/archived outcomes where `motion.delivery` is absent or incomplete.
const METADATA_LINE = /^\s*(?:Who|When|Check|Limit|Fallback|Avoid)\s*:/i
const CHANNEL_LINE = /^\s*Channel\s*:\s*(.+)$/i
const SPOKEN_LABEL = /\b(?:phone\s+script|call\s+script|spoken\s+script|voice\s+script|on\s+the\s+phone|when\s+(?:you\s+)?call(?:ing)?|if\s+(?:you\s+)?call(?:ing)?|for\s+calling|voicemail(?:\s+script)?)\b/i
const WRITTEN_LABEL = /\b(?:copy[- ]?ready\s+text|text\s+message(?:\s+to\s+send)?|sms(?:\s+message|\s+text|\s+draft)?|text\s+script|text\s+draft|for\s+texting|when\s+texting|if\s+texting|texting\s+(?:advice|guidance|tips?|notes?)|email\s+(?:draft|message|script|template)|subject\s*:|slack\s+(?:message|draft)|dm\s+(?:draft|message)|written\s+(?:message|letter|notice))\b/i
const CALL_PHRASING = /\b(?:do\s+you\s+have\s+(?:a\s+|five|5|ten|10|a\s+few|two|2)\s+minute(?:s)?\s+to\s+talk|calling\s+(?:to|about|because)|on\s+the\s+phone|over\s+the\s+phone|thanks\s+for\s+taking\s+(?:my|this)\s+call|this\s+is\s+\w+\s+calling|leave\s+a\s+voicemail|when\s+they\s+pick\s+up)\b/i
const COACHING_PREFIX = /^(?:(?:for|when|if)\s+(?:texting|calling|emailing|messaging|writing|sending)|advice|guidance|tips?|talking\s+points?|key\s+points?|tone|approach|strategy|note|recommendation|summary|keep\b|send\b|write\b|text\s+(?:them|him|her)\b|call\s+(?:them|him|her)\b|email\s+(?:them|him|her)\b|explain\b|ask\s+(?:them|him|her|whether|if)\b|tell\s+(?:them|him|her)\b|state\b|mention\b|clarify\b|emphasize\b|focus\b|avoid\b|do\s+not\b|don'?t\b|never\b|be\s+(?:brief|calm|polite|firm|clear|neutral|concise|direct|factual)|use\s+(?:a|short|calm|neutral|clear|plain)|stick\s+to\b|lead\s+with\b|frame\b|outline\b|summarize\b|reiterate\b|remind\b|offer\s+(?:them|to)\b|follow\s+up\b|stay\s+(?:calm|brief|factual|neutral))/i
const DIRECT_VOICE_OPENING = /^(?:hi\b|hello\b|hey\b|dear\b|good\s+(?:morning|afternoon|evening)\b|subject\s*:|i['’]?m\b|i\s+am\b|i\s+wanted\b|i['’]?d\s+like\b|i\s+need\b|i\s+hope\b|we['’]?re\b|we\s+are\b|we\s+wanted\b|we\s+need\b|we\s+cannot\b|we\s+can'?t\b|we['’]?d\s+like\b|can\s+(?:we|you)\b|could\s+(?:we|you)\b|would\s+you\b|are\s+you\b|thanks\b|thank\s+you\b|following\s+up\b|just\s+(?:checking|following|wanted)\b|checking\s+in\b|please\s+(?:let\s+(?:me|us)\s+know|confirm|reply|send))/i
const NEGATIVE_QUOTE_PREFIX = /\b(?:avoid|don'?t\s+say|do\s+not\s+say|never\s+say|instead\s+of\s+saying|rather\s+than\s+saying|phrases?\s+like|not\s+saying|skip\s+phrases?\s+like)\s*$/i
const QUOTED_SPEECH = /["“]([^"”\n]{12,1500})["”]/g

interface SegmentCheck {
  medium?: CommunicationMedium
  isReplyOnly: boolean
  isCopyReady: boolean
  isSpokenPhrase: boolean
}

function stripLeadingLabel(block: string): { label: string; body: string } {
  const trimmed = block.trim().replace(/^#+\s*/, '')
  const lines = trimmed.split('\n')
  const first = lines[0]!.trim()
  const match = /^\*{0,2}([A-Za-z][A-Za-z0-9 /()-]{1,48}?)\*{0,2}\s*:\s*(.*)$/.exec(first)
  if (!match) return { label: '', body: trimmed }
  const label = match[1]!.trim()
  if (/^subject$/i.test(label)) return { label: 'Subject', body: trimmed }
  const rest = [match[2]!.trim(), ...lines.slice(1)].filter(Boolean).join('\n').trim()
  return { label, body: rest }
}

function looksLikeDirectUtterance(candidate: string): boolean {
  const cleaned = candidate.trim().replace(/^>\s*/gm, '').trim()
  if (!cleaned) return false
  const words = cleaned.split(/\s+/).filter(Boolean)
  if (words.length < 3) return false
  if (findMetaAdviceIssue('wording', cleaned)) return false
  if (COACHING_PREFIX.test(cleaned)) return false
  if (DIRECT_VOICE_OPENING.test(cleaned)) return true
  if (/\b(?:please\s+(?:reply|confirm|let\s+(?:me|us)\s+know|send)|let\s+(?:me|us)\s+know)\b/i.test(cleaned)) return true
  const hasVoice = /\b(?:i|i'm|i'd|i've|my|we|we're|we'd|our|you|your|you're)\b/i.test(cleaned)
  const hasCoaching = /\b(?:you\s+should|make\s+sure\s+you|keep\s+(?:it|the\s+(?:text|message|call|email))|ask\s+them|tell\s+them|send\s+them|remind\s+them|explain\s+to\s+them|avoid\s+(?:debating|arguing|negotiating))\b/i.test(cleaned)
  return hasVoice && !hasCoaching
}

function hasCopyReadyUtterance(body: string): boolean {
  if (!body.trim()) return false
  for (const match of body.matchAll(QUOTED_SPEECH)) {
    const before = body.slice(Math.max(0, (match.index ?? 0) - 45), match.index ?? 0)
    if (NEGATIVE_QUOTE_PREFIX.test(before)) continue
    if (looksLikeDirectUtterance(match[1]!)) return true
  }
  const quoted = body.split('\n').filter(line => /^\s*>/.test(line)).map(line => line.replace(/^\s*>\s?/, '')).join(' ').trim()
  if (quoted && looksLikeDirectUtterance(quoted)) return true
  for (const line of body.split('\n').map(l => l.trim()).filter(Boolean)) {
    if (METADATA_LINE.test(line) || CHANNEL_LINE.test(line)) continue
    if (looksLikeDirectUtterance(line)) return true
  }
  return false
}

function analyzeUnstructuredWording(raw: string): SegmentCheck[] {
  const segments: SegmentCheck[] = []
  let headingMedium: CommunicationMedium | undefined
  for (const paragraph of raw.split(/\n\s*\n/)) {
    const parts: string[] = []
    let buffer: string[] = []
    for (const line of paragraph.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed || /^---+$/.test(trimmed)) continue
      const channelHeader = CHANNEL_LINE.exec(trimmed)
      if (channelHeader) {
        if (buffer.length) { parts.push(buffer.join('\n')); buffer = [] }
        headingMedium = classifyChannelText(channelHeader[1]!)
        continue
      }
      if (METADATA_LINE.test(trimmed)) {
        if (buffer.length) { parts.push(buffer.join('\n')); buffer = [] }
        continue
      }
      if (/^\s*If\s+pressed\s*:/i.test(trimmed)) {
        if (buffer.length) { parts.push(buffer.join('\n')); buffer = [] }
        parts.push(trimmed)
        continue
      }
      buffer.push(line)
    }
    if (buffer.length) parts.push(buffer.join('\n'))

    for (const part of parts) {
      const trimmed = part.trim()
      if (/^#{1,4}\s+/.test(trimmed) && !trimmed.includes('\n')) {
        headingMedium = SPOKEN_LABEL.test(trimmed) ? 'spoken' : WRITTEN_LABEL.test(trimmed) ? 'written' : undefined
        continue
      }
      const { label, body } = stripLeadingLabel(trimmed)
      const isReplyOnly = /^if\s+pressed$/i.test(label)
      const labelSource = label || trimmed.slice(0, 80)
      const labelMedium: CommunicationMedium | undefined = SPOKEN_LABEL.test(labelSource) ? 'spoken' : WRITTEN_LABEL.test(labelSource) ? 'written' : undefined
      const isSpokenPhrase = CALL_PHRASING.test(body)
      if (label && !body && labelMedium) {
        headingMedium = labelMedium
        continue
      }
      const medium = labelMedium ?? (isSpokenPhrase ? 'spoken' : undefined) ?? (isReplyOnly ? undefined : headingMedium)
      segments.push({ medium, isReplyOnly, isCopyReady: hasCopyReadyUtterance(body), isSpokenPhrase })
    }
  }
  return segments
}

function motionTimeline(room: Room, motionId: string): { proposedIndex: number; votedIndex: number } {
  let proposedIndex = -1
  let votedIndex = -1
  for (let i = 0; i < room.entries.length; i++) {
    const e = room.entries[i]!
    if (e.motion !== motionId) continue
    if (e.kind === 'propose' && proposedIndex === -1) proposedIndex = i
    if (e.kind === 'vote' || e.kind === 'close') votedIndex = i
  }
  return { proposedIndex, votedIndex }
}

function guidanceTimingLabel(room: Room, guideIndex: number): string {
  const settledBefore: string[] = []
  const settledAfter: string[] = []
  for (const t of room.topics ?? []) {
    const m = settledMotion(room, t)
    if (!m) continue
    const { proposedIndex, votedIndex } = motionTimeline(room, m.id)
    if (votedIndex >= 0) {
      if (guideIndex > votedIndex) settledBefore.push(t.id)
      else settledAfter.push(t.id)
    } else if (proposedIndex >= 0 && guideIndex > proposedIndex) {
      settledBefore.push(`${t.id} (after proposal)`)
    }
  }
  if (settledBefore.length && settledAfter.length) {
    return `after ${settledBefore.join(', ')} settled; before ${settledAfter.join(', ')} voted`
  }
  if (settledBefore.length) return `after ${settledBefore.join(', ')} settled`
  if (settledAfter.length) return `before ${settledAfter.join(', ')} voted`
  return 'during conference'
}

export function draftStatusLabel(status: DraftStatus, supersededReason?: string): string {
  if (status === 'superseded' && supersededReason) return 'Superseded after guidance (no longer active)'
  switch (status) {
    case 'rejected': return 'Rejected draft (not adopted)'
    case 'deferred': return 'Deferred draft (not adopted)'
    case 'withdrawn': return 'Withdrawn draft (not voted)'
    case 'superseded': return 'Superseded draft (not adopted)'
    case 'open': return 'Open draft (not voted)'
    case 'voting': return 'Voting draft (not yet adopted)'
  }
}

export function proposedDraftBadge(status: DraftStatus, supersededReason?: string): string {
  if (status === 'superseded' && supersededReason) return 'Superseded after guidance · inactive'
  switch (status) {
    case 'rejected': return 'Rejected draft · not adopted'
    case 'deferred': return 'Deferred draft · not adopted'
    case 'withdrawn': return 'Withdrawn draft · not voted'
    case 'superseded': return 'Superseded draft · not adopted'
    case 'open': return 'Open draft · not voted'
    case 'voting': return 'Voting draft · not yet adopted'
  }
}

function mapDeliverableGapKind(kind: DeliverableGap['kind']): ArtifactGapKind {
  switch (kind) {
    case 'channel-mismatch': return 'channel_mismatch_missing_artifact'
    case 'missing-artifact': return 'missing_copy_ready_wording'
    case 'placeholder': return 'misleading_placeholder'
    case 'stale-guidance': return 'superseded_by_guidance'
    case 'unresolved': return 'no_approved_decision'
  }
}

/**
 * Pure deterministic audit of a conference room's outcomes, chronological user guidance,
 * deliverable/artifact completeness, misleading placeholders, and adopted-vs-draft separation.
 * Builds directly on `proposal-validation.ts` for consistent contract checking plus defensive checks
 * for archived/unstructured rooms and mid-sentence placeholders.
 */
export function auditRoomReport(room: Room): RoomReportAudit {
  const topics = room.topics ?? []
  const labels = proposalLabels(room.motions)
  const topicTitles = new Map(topics.map(t => [t.id, t.title]))

  // 1. Chronological user guidance (never truncated).
  const guidance: GuidanceNote[] = []
  for (let i = 0; i < room.entries.length; i++) {
    const e = room.entries[i]!
    if (e.kind !== 'guide' || e.by !== 'user') continue
    const directive = detectChannelDirective(e.text)
    guidance.push({
      id: e.id,
      index: i,
      at: e.at,
      text: e.text,
      timing: guidanceTimingLabel(room, i),
      ...(directive ? { medium: directive.medium, channel: directive.channel } : {}),
    })
  }

  // 2. Separate every non-adopted motion into proposed drafts / superseded prior decisions.
  const proposedDrafts: ProposedDraft[] = room.motions
    .filter((m): m is Motion & { status: DraftStatus } => m.status !== 'approved')
    .map(m => {
      const supersededReason = motionSupersededReason(m)
      const voted = counted(room, m)
      const yes = voted ? m.votes.filter(v => v.yes).length : undefined
      const no = voted ? m.votes.length - yes! : undefined
      return {
        motionId: m.id,
        label: labels.get(m.id) ?? m.id,
        topicId: m.topic,
        topicTitle: m.topic ? topicTitles.get(m.topic) : undefined,
        authorId: m.author,
        authorName: nameOf(room, m.author),
        status: m.status,
        ...(supersededReason ? { supersededReason } : {}),
        text: m.text,
        voted,
        ...(voted ? { yes, no, missing: absentBallots(room, m) || undefined } : {}),
      }
    })

  // 3. Collect shared facilitation-side deliverable gaps indexed by topic ID.
  const sharedGapsByTopic = new Map<string, DeliverableGap[]>()
  for (const gap of deliverableGaps(room)) {
    const list = sharedGapsByTopic.get(gap.topicId) ?? []
    list.push(gap)
    sharedGapsByTopic.set(gap.topicId, list)
  }

  const allGaps: ArtifactGap[] = []
  const topicStatuses: TopicReportStatus[] = topics.map(t => {
    const m = settledMotion(room, t)
    const spec = effectiveTopicSpec(room, t)
    const voted = Boolean(m && counted(room, m))
    const yes = voted && m ? m.votes.filter(v => v.yes).length : 0
    const no = voted && m ? m.votes.length - yes : 0
    const missing = voted && m ? absentBallots(room, m) : ''
    const adopted = t.status === 'decided' && (!m || m.status === 'approved')
    const unanimous = Boolean(voted && m && m.status === 'approved' && no === 0 && !missing && yes === room.members.length && room.members.length > 0)
    const unadoptedDrafts = proposedDrafts.filter(d => d.topicId === t.id)

    const topicGaps: ArtifactGap[] = []
    const addGap = (gap: ArtifactGap) => {
      if (!topicGaps.some(existing => existing.kind === gap.kind && existing.detail === gap.detail)) {
        topicGaps.push(gap)
      }
    }

    if (t.status === 'rejected' || t.status === 'blocked' || t.status === 'deferred' || t.status === 'open') {
      const reason = t.status === 'rejected'
        ? 'No approved decision (proposal rejected).'
        : t.status === 'deferred'
          ? 'No approved decision (proposal deferred).'
          : t.status === 'blocked'
            ? `No approved decision (blocked${t.outcome ? `: ${clip(t.outcome.split('\n')[0]!, 140)}` : ''}).`
            : 'No approved decision yet (topic still open).'
      addGap({ topicId: t.id, topicTitle: t.title, kind: 'no_approved_decision', detail: reason })
    } else if (adopted && t.outcome) {
      const stale = staleGuidanceForTopic(room, t)
      const shared = sharedGapsByTopic.get(t.id) ?? []
      const latestChannelGuide = guidance.findLast(g => Boolean(g.medium))
      const guidanceEntryId = stale?.guide.id ?? (spec.directiveEntryIndex !== undefined ? room.entries[spec.directiveEntryIndex]?.id : latestChannelGuide?.id)

      // Import all shared deliverable gaps and all distinct structured validation issues (not only issues[0]).
      for (const gap of shared) {
        if (gap.kind === 'unresolved') continue
        addGap({
          topicId: t.id,
          topicTitle: t.title,
          kind: mapDeliverableGapKind(gap.kind),
          detail: gap.reason,
          ...(gap.expectedChannel ? { expectedChannel: gap.expectedChannel } : {}),
          ...(gap.expectedFormat ? { expectedFormat: gap.expectedFormat } : {}),
          unanimous,
          ...(guidanceEntryId && (gap.kind === 'stale-guidance' || gap.kind === 'channel-mismatch') ? { guidanceEntryId } : {}),
        })
      }
      if (m?.delivery) {
        for (const issue of validateProposalArtifact(spec, m.delivery, motionBody(m))) {
          const kind = mapDeliverableGapKind(issue.kind)
          if (kind === 'channel_mismatch_missing_artifact' && stale) continue
          addGap({
            topicId: t.id,
            topicTitle: t.title,
            kind,
            detail: issue.message,
            ...(spec.channel ? { expectedChannel: spec.channel } : {}),
            ...(spec.requiredKind ? { expectedFormat: spec.requiredKind } : {}),
            unanimous,
            ...(guidanceEntryId && kind === 'channel_mismatch_missing_artifact' ? { guidanceEntryId } : {}),
          })
        }
      }

      // Catch mid-sentence placeholders (`TBD`, `[date]`, `{{...}}`) in adopted wording even if field-level check passed.
      const extraTokens = findReportPlaceholderTokens(t.outcome)
      if (extraTokens.length > 0 && !topicGaps.some(g => g.kind === 'misleading_placeholder')) {
        addGap({
          topicId: t.id,
          topicTitle: t.title,
          kind: 'misleading_placeholder',
          tokens: extraTokens,
          unanimous,
          detail: `Adopted wording contains unfilled placeholder${extraTokens.length === 1 ? '' : 's'}: ${extraTokens.join(', ')}.`,
        })
      }

      // Defensive wording/channel audit for unstructured/archived adopted outcomes (when `motion.delivery` is absent).
      const alreadyFlaggedWording = topicGaps.some(g =>
        g.kind === 'channel_mismatch_missing_artifact' || g.kind === 'missing_copy_ready_wording' || g.kind === 'superseded_by_guidance',
      )
      if (spec.needsWording && !m?.delivery && !alreadyFlaggedWording) {
        const segments = analyzeUnstructuredWording(t.outcome)
        const copySegments = segments.filter(s => s.isCopyReady)
        const primaryCopy = copySegments.filter(s => !s.isReplyOnly)
        const effectiveCopy = primaryCopy.length > 0 ? primaryCopy : copySegments
        const matchingMedium = spec.medium
          ? effectiveCopy.filter(s => s.medium === spec.medium || (!s.medium && !(spec.medium === 'written' && s.isSpokenPhrase)))
          : effectiveCopy
        const wrongMedium = spec.medium
          ? effectiveCopy.some(s => (s.medium && s.medium !== spec.medium) || (spec.medium === 'written' && s.isSpokenPhrase))
          : false

        if (spec.medium && matchingMedium.length === 0) {
          const targetChannel = spec.channel ?? (spec.medium === 'written' ? 'written message' : 'spoken conversation')
          addGap({
            topicId: t.id,
            topicTitle: t.title,
            kind: wrongMedium ? 'channel_mismatch_missing_artifact' : 'missing_copy_ready_wording',
            expectedChannel: targetChannel,
            unanimous,
            ...(guidanceEntryId ? { guidanceEntryId } : {}),
            detail: wrongMedium
              ? `Active channel is ${targetChannel}, but the adopted wording provides ${spec.medium === 'written' ? 'spoken/phone' : 'written'} wording and advice without copy-ready ${targetChannel} wording.`
              : `Requested copy-ready ${targetChannel} wording, but the adopted text gives advice or commentary without ready-to-send ${targetChannel} wording.`,
          })
        } else if (!spec.medium && effectiveCopy.length === 0) {
          addGap({
            topicId: t.id,
            topicTitle: t.title,
            kind: 'missing_copy_ready_wording',
            unanimous,
            detail: 'Requested exact or copy-ready wording, but the adopted text gives advice or talking points without ready-to-use wording.',
          })
        }
      }

      // Field-level placeholder catch on unstructured archived outcomes (e.g. "See rationale").
      if (!m?.delivery && !topicGaps.some(g => g.kind === 'misleading_placeholder')) {
        const issue = findPlaceholderIssue('outcome', t.outcome)
        if (issue) {
          addGap({
            topicId: t.id,
            topicTitle: t.title,
            kind: 'misleading_placeholder',
            unanimous,
            detail: issue,
          })
        }
      }
    }

    allGaps.push(...topicGaps)

    const wordingKind: TopicReportStatus['wordingKind'] = adopted
      ? 'adopted'
      : t.status === 'resolved'
        ? 'resolved'
        : t.status === 'rejected' || t.status === 'deferred'
          ? 'proposed_draft'
          : t.status === 'blocked'
            ? 'blocked'
            : 'none'

    return {
      topic: t,
      motion: m,
      spec,
      adopted,
      voted,
      unanimous,
      yes,
      no,
      missing,
      wordingKind,
      gaps: topicGaps,
      unadoptedDrafts,
    }
  })

  for (let i = 0; i < (room.outputs ?? []).length; i++) {
    const goalId = `G${i + 1}`
    if (!topics.some(t => t.concerns.includes(goalId))) {
      allGaps.push({
        topicId: goalId,
        topicTitle: room.outputs![i]!,
        kind: 'no_approved_decision',
        detail: 'Requested outcome has no settled topic or approved decision.',
      })
    }
  }

  const hasIncompleteArtifacts = topicStatuses.some(ts => ts.adopted && ts.gaps.length > 0)
  const partial = topics.some(t => t.status === 'blocked' || t.status === 'deferred' || (room.tools && t.status === 'rejected'))
    || hasIncompleteArtifacts

  return {
    topics: topicStatuses,
    gaps: allGaps,
    guidance,
    proposedDrafts,
    hasGaps: allGaps.length > 0,
    hasIncompleteArtifacts,
    partial,
  }
}

function formatGapSummaryLine(gap: ArtifactGap, status?: TopicReportStatus): string {
  const voteTag = gap.unanimous
    ? `unanimous vote, ${status?.yes ?? 0} yes / 0 no`
    : status?.voted
      ? `${status.motion?.status}, ${status.yes} yes / ${status.no} no${status.missing ? ` · ${status.missing}` : ''}`
      : status?.topic.status ?? 'unsettled'
  return `- **${gap.topicId} · ${gap.topicTitle}** (${voteTag}): ${gap.detail}`
}

/**
 * Formats the saved in-room report (`room.report` / `room.draft`) while preserving exact adopted
 * wording verbatim, surfacing missing/superseded/placeholder artifacts even on unanimous votes,
 * and clearly separating proposed drafts from voted wording.
 */
export function formatWrittenReport(room: Room, summary: string, body: string): string {
  const audit = auditRoomReport(room)
  const topics = room.topics!
  const statusByTopic = new Map(audit.topics.map(ts => [ts.topic.id, ts]))

  // Keep scripts, messages, checklists and other voted artifacts in order and intact,
  // rather than flattening their lines into a table or quoting just a synopsis.
  const outcomes = room.tools ? audit.topics.map(ts => {
    const { topic: t, motion: m, voted, yes, no, missing, gaps } = ts
    const baseResult = voted && m
      ? `${m.status} · ${yes} yes, ${no} no`
      : t.status
    const qualifier = t.status === 'rejected' || t.status === 'deferred'
      ? 'Proposed draft (not adopted)'
      : t.status === 'blocked'
        ? 'No approved decision'
        : ''
    const statusLine = [baseResult, missing, qualifier].filter(Boolean).join(' · ')
    const gapCallout = gaps.length > 0 && t.status === 'decided'
      ? gaps.map(g => `> **Missing or unready artifact${g.unanimous ? ' (despite unanimous vote)' : ''}:** ${g.detail}`).join('\n')
      : ''
    return [`## ${t.id} · ${t.title}`, statusLine, gapCallout, t.outcome].filter(Boolean).join('\n\n')
  }) : ['## Decisions and unresolved questions',
    ['| Subject | Outcome | Exact result |', '| --- | --- | --- |', ...topics.map(t => {
      const outcomeLabel = t.status === 'rejected' ? 'rejected (not adopted)' : t.status === 'deferred' ? 'deferred (not adopted)' : t.status
      return '| ' + [t.title, outcomeLabel, t.outcome!].map(cell).join(' | ') + ' |'
    })].join('\n')]

  const gapSection = audit.hasIncompleteArtifacts
    ? [
      '## Missing or unready artifacts',
      audit.gaps
        .filter(g => statusByTopic.get(g.topicId)?.adopted)
        .map(g => formatGapSummaryLine(g, statusByTopic.get(g.topicId)))
        .join('\n'),
    ].join('\n\n')
    : ''

  const dissent = topics.flatMap(t => settledMotion(room, t) ?? []).filter(m => counted(room, m)).flatMap(m => m.votes
    .filter(v => v.yes !== (m.status === 'approved')).map(v => {
      const author = room.members.find(s => s.id === v.by)!
      return '- **' + author.name + ' (' + (v.yes ? 'yes' : 'no') + ') · ' + m.topic + '**: ' + v.reason
    }))

  const trace = topics.map(t => {
    const m = settledMotion(room, t)
    return ['**' + t.id + ' · ' + t.title + '**', m?.rationale, ...(t.evidence ?? []).map(src => '- ' + src)].filter(Boolean).join('\n')
  })

  // Surface unadopted drafts and superseded prior decisions in their own fold, never mixed with adopted wording.
  const extraDrafts = room.tools
    ? audit.proposedDrafts.filter(d => {
      const topic = d.topicId ? statusByTopic.get(d.topicId)?.topic : undefined
      return !(topic && (topic.status === 'rejected' || topic.status === 'deferred') && topic.outcome === d.text)
    })
    : []
  const draftFold = extraDrafts.length
    ? [
      '<details><summary>Proposed drafts (not adopted)</summary>',
      ...extraDrafts.map(d => {
        const heading = `**${d.label}${d.topicId ? ` · ${d.topicId}` : ''} · ${draftStatusLabel(d.status, d.supersededReason)}** (${d.authorName})`
        const note = d.supersededReason ? `Reason superseded: ${d.supersededReason}` : ''
        return [heading, note, d.text].filter(Boolean).join('\n\n')
      }),
      '</details>',
    ]
    : []

  const partialBanner = audit.partial
    ? audit.hasIncompleteArtifacts
      ? '**Partial result.** Some requested outcomes have no approved answer or are missing required artifacts.'
      : '**Partial result.** Some questions have no approved answer.'
    : ''

  return [
    '# ' + room.title,
    partialBanner,
    summary,
    gapSection,
    ...(room.tools ? [...outcomes, body] : [body, ...outcomes]),
    ...(dissent.length ? ['## Minority positions', dissent.join('\n')] : []),
    ...draftFold,
    '<details><summary>Reasons and sources</summary>', ...trace, '</details>',
  ].filter(Boolean).join('\n\n')
}

/**
 * Concise Markdown closing summary for tool-mode rooms. Never claims all topics are settled when
 * an adopted outcome has missing artifacts, channel mismatches, or misleading placeholders.
 */
export function buildClosingSummaryFromRoom(room: Room): string {
  const audit = auditRoomReport(room)
  const topics = room.topics ?? []
  const decided = topics.filter(t => t.status === 'decided').length
  const rejected = topics.filter(t => t.status === 'rejected').length
  const blocked = topics.filter(t => t.status === 'blocked' || t.status === 'deferred').length
  const incompleteApproved = audit.topics.filter(ts => ts.adopted && ts.gaps.length > 0).length
  const debate = room.debate ? `${postureLabel(room.debate.posture)} · ${votingRuleBadge(room.debate.votingThreshold)}` : ''

  const lead = decided === topics.length && !audit.hasIncompleteArtifacts
    ? (decided === 1 ? 'One decision approved.' : `All ${decided} topics are settled.`)
    : [
      decided && `${decided} approved`,
      incompleteApproved && `${incompleteApproved} with missing or unready artifacts`,
      rejected && `${rejected} rejected`,
      blocked && `${blocked} blocked or deferred`,
    ].filter(Boolean).join(', ') + '.'

  const parts = [lead, debate ? `**Debate rules:** ${debate}` : '']

  const ballotNotes = audit.topics.flatMap(ts => {
    const { topic: t, motion: final, voted, yes, no, missing } = ts
    if (!final || !voted) return []
    const remarks = final.votes.map(v => `- **${nameOf(room, v.by)} (${v.yes ? 'yes' : 'no'}):** ${clip(v.reason, 500)}`)
    const tally = `${final.status}, ${yes} yes / ${no} no${missing ? ` · ${missing}` : ''}`
    return [`### ${t.id} · ${t.title} (${tally})\n${remarks.join('\n')}`]
  })
  if (ballotNotes.length) parts.push('## Ballot reasons and reservations\n\n' + ballotNotes.join('\n\n'))
  return parts.filter(Boolean).join('\n\n')
}

/**
 * Byte-bounded brief handed to the mid-tier after-report writer (`conference-report`).
 * Preserves exact adopted wording, chronological user guidance (including post-vote channel shifts),
 * honest artifact/completeness gaps even on unanimous votes, dissent, missing ballots,
 * winning-version-only rationale, and clear separation between proposed drafts and voted wording.
 */
export function buildAfterReportBrief(room: Room, maxBytes = MAX_REPORT_BRIEF_BYTES): string {
  const audit = auditRoomReport(room)
  const debate = room.debate ? `${postureLabel(room.debate.posture)} (${votingRuleBadge(room.debate.votingThreshold)})` : ''
  const statusByTopic = new Map(audit.topics.map(ts => [ts.topic.id, ts]))

  // Priority 1: Room header, chronological user guidance, and artifact/completeness gaps (never evicted by large early outcomes).
  const guidanceBudget = Math.min(16_000, Math.floor(maxBytes * 0.12))
  const gapsBudget = Math.min(16_000, Math.floor(maxBytes * 0.12))

  let guidanceSection = ''
  if (audit.guidance.length) {
    const lines = audit.guidance.map((g, i) => {
      const channelNote = g.channel ? ` [channel directive: ${g.channel} (${g.medium})]` : ''
      return `${i + 1}. (${g.timing})${channelNote} ${clip(g.text, 500)}`
    })
    guidanceSection = clipBytes(`## User guidance (chronological)\n${lines.join('\n')}`, guidanceBudget)
  }

  let gapsSection = ''
  if (audit.hasGaps) {
    const lines = audit.gaps.map(g => formatGapSummaryLine(g, statusByTopic.get(g.topicId)))
    gapsSection = clipBytes(
      [
        '## Artifact and completeness gaps (report honestly — do not invent missing wording or promote unvoted drafts)',
        ...lines,
      ].join('\n'),
      gapsBudget,
    )
  }

  const sections: string[] = [
    `# ${room.title}`,
    `Goal: ${room.goal}`,
    debate ? `Debate rules: ${debate}` : '',
    room.outputs?.length ? `Required outcomes:\n${room.outputs.map((o, i) => `${i + 1}. ${o}`).join('\n')}` : '',
    room.reportOnly ? 'Scope: Report only. Recommend clearly, but assign no follow-up work.' : 'Scope: Suggest clear next steps for the user to approve. Nothing has started.',
    guidanceSection,
    gapsSection,
  ].filter(Boolean)

  const blocks = audit.topics.map(ts => {
    const { topic: t, motion: final, spec, voted, unanimous, yes, no, missing, gaps, unadoptedDrafts } = ts
    const header = [`## ${t.id} · ${t.title} (${t.status})`]
    const details: string[] = []
    if (t.summary && t.summary !== t.title) details.push(`Question: ${t.summary}`)
    if (spec.adviceOnly) header.push('Outcome type: Advice / boundaries / strategy (verbatim script not requested)')
    else if (spec.needsWording) header.push(`Outcome type: Copy-ready wording required${spec.channel ? ` (active channel: ${spec.channel})` : ''}`)

    if (final) {
      if (final.kind === 'counter') header.push('Type: Counter-proposal after initial rejection')
      if (voted) {
        header.push(`Vote: ${final.status} (${yes} yes, ${no} no${unanimous ? ', unanimous' : ''})`, missing)
        details.push('Ballot reasons (commentary only — NOT adopted wording):')
        for (const v of final.votes) details.push(`- ${nameOf(room, v.by)} (${v.yes ? 'yes' : 'no'}): ${clip(v.reason, 900)}`)
      }
      // For approved decisions, include ONLY the winning version's rationale.
      if (final.rationale) details.unshift(`Rationale: ${clip(final.rationale, 1200)}`)
      if (final.evidence.length) details.push(`Evidence:\n${final.evidence.slice(0, 12).map(e => `- ${clip(e, 300)}`).join('\n')}`)
    }

    if (gaps.length > 0) {
      header.push(`Artifact gaps: ${gaps.map(g => g.detail).join(' ')}`)
    }

    // Surface non-adopted drafts and superseded prior decisions cleanly labeled so the writer never treats them as adopted.
    const relevantDrafts = unadoptedDrafts.filter(d => !(final && d.motionId === final.id))
    const showDrafts = t.status === 'blocked' || gaps.length > 0 || relevantDrafts.some(d => Boolean(d.supersededReason))
    if (showDrafts && relevantDrafts.length > 0) {
      details.push('Unadopted proposed drafts and superseded wording on this topic (NOT current adopted wording):')
      for (const d of relevantDrafts.slice(-3)) {
        const reasonTag = d.supersededReason ? ` — ${clip(d.supersededReason, 160)}` : ''
        details.push(`- ${d.label} [${draftStatusLabel(d.status, d.supersededReason)}${reasonTag}] by ${d.authorName}: ${clip(d.text, 400)}`)
      }
    }

    const answerLabel = t.status === 'decided'
      ? 'Adopted wording (voted verbatim — preserve exactly):'
      : t.status === 'rejected'
        ? 'Proposed draft (rejected — NOT adopted):'
        : t.status === 'deferred'
          ? 'Proposed draft (deferred — NOT adopted):'
          : t.status === 'blocked'
            ? 'No approved decision (blocked):'
            : 'No approved decision:'
    header.push(answerLabel)

    return {
      header: header.filter(Boolean).join('\n'),
      answer: t.outcome ?? 'No decision recorded.',
      details: details.join('\n'),
    }
  })

  // Give every outcome fair space before spending bytes on commentary. A long early
  // decision must never erase a later vote, guidance, or artifact gap warning.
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

  // Fill remaining byte budget with verified notebook entries.
  const remaining = maxBytes - utf8Bytes(out) - 200
  if (remaining > 1000 && room.notebook.length) {
    const picked: string[] = []
    let used = 0
    for (const n of room.notebook) {
      const line = `- [${n.label}] ${nameOf(room, n.by)}: ${clip(n.text, 280)}${n.source ? ` (${clip(n.source, 160)})` : ''}`
      const lineBytes = utf8Bytes(line) + 1
      if (used + lineBytes > remaining) break
      picked.push(line)
      used += lineBytes
    }
    if (picked.length) out += `\n\n## Verified notebook (${picked.length} of ${room.notebook.length} notes)\n${picked.join('\n')}`
  }
  return clipBytes(out, maxBytes)
}
