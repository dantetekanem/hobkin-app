import type { Entry, Motion, Room, Topic } from './contract.ts'
import type { Delivery } from './protocol.ts'

export type CommunicationMedium = 'written' | 'spoken'

export const MAX_GUIDANCE_REOPENS = 2

export interface ChannelDirective {
  medium: CommunicationMedium
  channel: string
}

export interface TopicRequirementSpec {
  /** Whether the outcome requires copy-ready or speak-ready exact wording rather than advice alone. */
  needsWording: boolean
  /** Whether the outcome explicitly asks for advice, strategy, tradeoffs, or boundaries without exact wording. */
  adviceOnly: boolean
  /** Whether the outcome asks for a concrete time/day/window to act. */
  needsTiming: boolean
  /** Active communication medium resolved chronologically from initial requests, settled decisions, and user guidance. */
  medium?: CommunicationMedium
  /** Human-readable channel label for the active medium (e.g. text, email, phone call). */
  channel?: string
  /** Latest room entry index that established the active channel/wording override, if from a live entry. */
  directiveEntryIndex?: number
  /** Required delivery kind when uniquely constrained by format/channel/wording requirements. */
  requiredKind?: Delivery['kind']
  /** All delivery kinds permitted for this topic under current requirements. */
  allowedKinds: readonly Delivery['kind'][]
}

export interface ValidationIssue {
  kind: 'missing-artifact' | 'channel-mismatch' | 'placeholder'
  field: string
  message: string
}

export interface StaleGuidanceIssue {
  topic: Topic
  motion: Motion
  spec: TopicRequirementSpec
  reason: string
  guide: Entry
  canReopen: boolean
}

export interface DeliverableGap {
  topicId: string
  title: string
  kind: 'missing-artifact' | 'channel-mismatch' | 'placeholder' | 'stale-guidance' | 'unresolved'
  reason: string
  motionId?: string
  expectedFormat?: Delivery['kind']
  expectedChannel?: string
}

/** Render a structured delivery into the exact canonical lines included in every ballot. */
export function renderDelivery(d: Delivery): string {
  if (d.kind === 'finding') return [d.answer, 'Limit: ' + d.limit, 'Check: ' + d.check].join('\n')
  if (d.kind === 'advice') return [d.answer, 'Avoid: ' + d.avoid, 'Check: ' + d.check].join('\n')
  if (d.kind === 'message') {
    return [
      'Channel: ' + d.channel,
      ...(d.subject ? ['Subject: ' + d.subject] : []),
      d.answer,
      'Who: ' + d.who,
      ...(d.when ? ['When: ' + d.when] : []),
      ...(d.reply ? ['If pressed: ' + d.reply] : []),
      ...(d.fallback ? ['Fallback: ' + d.fallback] : []),
    ].join('\n')
  }
  return [
    ...(d.kind === 'conversation' && d.channel ? ['Channel: ' + d.channel] : []),
    d.answer,
    'Who: ' + d.who,
    'When: ' + d.when,
    d.kind === 'conversation' ? 'If pressed: ' + d.reply : 'Check: ' + d.check,
    'Fallback: ' + d.fallback,
  ].join('\n')
}

/** Recover the free-form body that followed the rendered delivery in a stored motion. */
export function motionBody(motion: Motion): string {
  if (!motion.delivery) return motion.text
  const prefix = renderDelivery(motion.delivery) + '\n\n'
  return motion.text.startsWith(prefix) ? motion.text.slice(prefix.length) : motion.text
}

// Non-channel idioms that contain "call" or "text" without choosing a communication medium.
const NON_CHANNEL_IDIOMS = /\b(?:(?:api|tool|function|rpc|method|system|service|callback|on[\s-]call|close|tough|hard|judgment|final|executive|good|bad|right|wrong|make\s+the|made\s+the|making\s+the)\s+call|call\s+(?:a\s+)?(?:vote|ballot|meeting|question|out|off|attention)|(?:full|plain|raw|body|exact|original|legal|contract|policy|source|input|output|quoted|adopted|voted|ballot)\s+text|text\s+(?:of\s+the|field|input|area|box|editor|file|format|string|search))\b/gi

function stripNonChannelIdioms(value: string): string {
  return value.replace(NON_CHANNEL_IDIOMS, ' ')
}

const CHANNEL_MOD = '(?:(?:a|an|the|short|brief|quick|calm|polite|concise|simple|direct|firm|formal|written|spoken|live|long)\\s+){0,3}'
const WRITTEN_TERMS = '(?:text(?:ing|\\s+messages?|\\s+msg)?|sms|imessage|whatsapp|signal|telegram|e-?mail(?:ing|s)?|slack|teams|dm(?:s|ing)?|direct\\s+messages?|chat(?:ting)?|written(?:\\s+(?:message|note|reply|response|letter|communication))?|in\\s+writing|letters?|memos?|written\\s+post|written\\s+comment)'
const WRITTEN_CONTRAST_TERMS = `(?:${WRITTEN_TERMS}|messages?|messaging)`
const SPOKEN_TERMS = '(?:in[\\s-]person|face[\\s-]to[\\s-]face|phone(?:\\s+calls?)?|voice(?:\\s+(?:calls?|notes?))?|video(?:\\s+calls?)?|zoom(?:\\s+calls?)?|live\\s+(?:call|conversation|meeting)|talk(?:ing)?\\s+(?:on\\s+the\\s+phone|by\\s+phone|live|in[\\s-]person)|speak(?:ing)?\\s+(?:on\\s+the\\s+phone|by\\s+phone|live|in[\\s-]person)|spoken(?:\\s+(?:call|script|conversation|words))?|calls?|calling)'
const SPOKEN_CONTRAST_TERMS = `(?:${SPOKEN_TERMS}|speak(?:ing)?|talk(?:ing)?)`

const WRITTEN_OVER_SPOKEN = [
  new RegExp(`\\b(${WRITTEN_CONTRAST_TERMS})\\b[^.!?;]{0,36}\\b(?:instead\\s+of|rather\\s+than|over|not|vs\\.?\\s+no)\\s+${CHANNEL_MOD}\\b${SPOKEN_CONTRAST_TERMS}\\b`, 'i'),
  new RegExp(`\\b(?:prefer|choose|chose|chosen|choosing|pick|picked|picking|go\\s+with|going\\s+with|went\\s+with|use|using|opt\\s+for|opted\\s+for)\\s+${CHANNEL_MOD}(${WRITTEN_CONTRAST_TERMS})\\b[^.!?;]{0,32}\\b(?:over|to|instead\\s+of|rather\\s+than)\\s+${CHANNEL_MOD}\\b${SPOKEN_CONTRAST_TERMS}\\b`, 'i'),
  new RegExp(`\\b(?:switch(?:ed|ing)?|move(?:d|ing)?|change(?:d|ing)?|pivot(?:ed|ing)?)\\b[^.!?;]{0,24}\\bfrom\\s+${CHANNEL_MOD}${SPOKEN_CONTRAST_TERMS}\\b[^.!?;]{0,20}\\bto\\s+${CHANNEL_MOD}(${WRITTEN_CONTRAST_TERMS})\\b`, 'i'),
  new RegExp(`\\b(?:do\\s+not|don['’]?t|avoid|skip|drop|stop|no|never)\\s+${CHANNEL_MOD}${SPOKEN_CONTRAST_TERMS}\\b[^.!?]{0,40}\\b(${WRITTEN_CONTRAST_TERMS})\\b`, 'i'),
  new RegExp(`\\b(${WRITTEN_CONTRAST_TERMS})\\b[^.!?]{0,32}\\b(?:do\\s+not|don['’]?t|no|never|without)\\s+${CHANNEL_MOD}${SPOKEN_CONTRAST_TERMS}\\b`, 'i'),
]

const SPOKEN_OVER_WRITTEN = [
  new RegExp(`\\b(${SPOKEN_CONTRAST_TERMS})\\b[^.!?;]{0,36}\\b(?:instead\\s+of|rather\\s+than|over|not)\\s+${CHANNEL_MOD}\\b${WRITTEN_CONTRAST_TERMS}\\b`, 'i'),
  new RegExp(`\\b(?:prefer|choose|chose|chosen|choosing|pick|picked|picking|go\\s+with|going\\s+with|went\\s+with|use|using|opt\\s+for|opted\\s+for)\\s+${CHANNEL_MOD}(${SPOKEN_CONTRAST_TERMS})\\b[^.!?;]{0,32}\\b(?:over|to|instead\\s+of|rather\\s+than)\\s+${CHANNEL_MOD}\\b${WRITTEN_CONTRAST_TERMS}\\b`, 'i'),
  new RegExp(`\\b(?:switch(?:ed|ing)?|move(?:d|ing)?|change(?:d|ing)?|pivot(?:ed|ing)?)\\b[^.!?;]{0,24}\\bfrom\\s+${CHANNEL_MOD}${WRITTEN_CONTRAST_TERMS}\\b[^.!?;]{0,20}\\bto\\s+${CHANNEL_MOD}(${SPOKEN_CONTRAST_TERMS})\\b`, 'i'),
  new RegExp(`\\b(?:do\\s+not|don['’]?t|avoid|skip|drop|stop|no|never)\\s+${CHANNEL_MOD}${WRITTEN_CONTRAST_TERMS}\\b[^.!?]{0,40}\\b(${SPOKEN_CONTRAST_TERMS})\\b`, 'i'),
  new RegExp(`\\b(${SPOKEN_CONTRAST_TERMS})\\b[^.!?]{0,32}\\b(?:do\\s+not|don['’]?t|no|never|without)\\s+${CHANNEL_MOD}${WRITTEN_CONTRAST_TERMS}\\b`, 'i'),
]

const UNDECIDED_CHOICE = new RegExp(
  `\\b(?:whether\\s+to|should\\s+(?:we|i)|compare|comparing|pros\\s+and\\s+cons\\s+of|tradeoffs?\\s+(?:of|between)|decide\\s+between)\\b.*\\b(?:${WRITTEN_TERMS}|${SPOKEN_TERMS})\\b|\\b(?:${WRITTEN_TERMS})\\s+(?:or|vs\\.?|versus)\\s+(?:a\\s+|an\\s+)?(?:${SPOKEN_TERMS})\\b|\\b(?:${SPOKEN_TERMS})\\s+(?:or|vs\\.?|versus)\\s+(?:a\\s+|an\\s+)?(?:${WRITTEN_TERMS})\\b`,
  'i',
)

const WRITTEN_STANDALONE = [
  new RegExp(`\\b(?:send|write|draft|compose|use|keep|handle|contact|reach\\s+out|reply|respond|follow\\s+up|go\\s+with|switch\\s+to|let['’]?s|we['’]?ll|i['’]?ll|i\\s+want\\s+to|will|prefer|choose|chose|chosen)\\b[^.!?]{0,40}\\b(?:by\\s+|via\\s+|over\\s+|in\\s+|a\\s+|an\\s+|the\\s+)?(${WRITTEN_TERMS})\\b`, 'i'),
  /\b(?:copy[\s-]+ready|exact|actual|ready[\s-]+to[\s-]+send)\s+(text(?:\s+message)?|sms|e-?mail|dm|slack|chat|letter|written\s+(?:message|reply|note))\b/i,
  /\b(text\s+message|sms|e-?mail|slack\s+message|direct\s+message|written\s+(?:message|reply|letter))\s+(?:to\s+send|draft|wording|template)\b/i,
  /^(?:let['’]?s\s+)?(text|sms|e-?mail|dm|slack)\s+(?:them|him|her|the\s+\w+)\b/i,
]

const SPOKEN_STANDALONE = [
  new RegExp(`\\b(?:make|have|do|use|handle|contact|reach\\s+out|follow\\s+up|go\\s+with|switch\\s+to|let['’]?s|we['’]?ll|i['’]?ll|i\\s+want\\s+to|will|prefer|choose|chose|chosen)\\b[^.!?]{0,40}\\b(?:by\\s+|via\\s+|over\\s+|on\\s+|a\\s+|an\\s+|the\\s+)?(phone(?:\\s+call)?|voice\\s+call|video\\s+call|zoom\\s+call|in[\\s-]person|face[\\s-]to[\\s-]face)\\b`, 'i'),
  /\b(phone\s+script|call\s+script|spoken\s+(?:script|opening|words)|words\s+to\s+speak)\b/i,
  /^(?:let['’]?s\s+)?(call|phone)\s+(?:them|him|her|the\s+\w+)\b/i,
]

const WRITTEN_SAME_MEDIUM_SWITCH = [
  new RegExp(`\\b(?:switch(?:ed|ing)?|move(?:d|ing)?|change(?:d|ing)?|pivot(?:ed|ing)?)\\b[^.!?;]{0,28}\\bfrom\\s+${CHANNEL_MOD}${WRITTEN_TERMS}\\b[^.!?;]{0,20}\\bto\\s+${CHANNEL_MOD}(${WRITTEN_TERMS})\\b`, 'i'),
  new RegExp(`\\b(${WRITTEN_TERMS})\\b[^.!?;]{0,30}\\b(?:instead\\s+of|rather\\s+than|over|not)\\s+${CHANNEL_MOD}\\b${WRITTEN_TERMS}\\b`, 'i'),
  new RegExp(`\\b(?:prefer|choose|chose|chosen|pick|go\\s+with|use|opt\\s+for)\\s+${CHANNEL_MOD}(${WRITTEN_TERMS})\\b[^.!?;]{0,28}\\b(?:over|to|instead\\s+of|rather\\s+than)\\s+${CHANNEL_MOD}\\b${WRITTEN_TERMS}\\b`, 'i'),
]

const SPOKEN_SAME_MEDIUM_SWITCH = [
  new RegExp(`\\b(?:switch(?:ed|ing)?|move(?:d|ing)?|change(?:d|ing)?|pivot(?:ed|ing)?)\\b[^.!?;]{0,28}\\bfrom\\s+${CHANNEL_MOD}${SPOKEN_TERMS}\\b[^.!?;]{0,20}\\bto\\s+${CHANNEL_MOD}(${SPOKEN_TERMS})\\b`, 'i'),
  new RegExp(`\\b(${SPOKEN_TERMS})\\b[^.!?;]{0,30}\\b(?:instead\\s+of|rather\\s+than|over|not)\\s+${CHANNEL_MOD}\\b${SPOKEN_TERMS}\\b`, 'i'),
]

const ANY_WRITTEN_TOKEN = new RegExp(`\\b${WRITTEN_TERMS}\\b`, 'i')
const ANY_SPOKEN_TOKEN = new RegExp(`\\b${SPOKEN_TERMS}\\b`, 'i')

function writtenChannelFamily(label: string): 'text' | 'email' | 'chat' | 'letter' | undefined {
  const lower = label.trim().toLowerCase()
  if (/\b(?:sms|text|texting|imessage|whatsapp|signal|telegram)\b/.test(lower)) return 'text'
  if (/\be-?mail\b/.test(lower)) return 'email'
  if (/\b(?:slack|teams|dm|direct\s+message|chat)\b/.test(lower)) return 'chat'
  if (/\b(?:letter|memo)\b/.test(lower)) return 'letter'
  return undefined
}

export function normalizeChannelLabel(raw: string, medium: CommunicationMedium): string {
  const lower = raw.trim().toLowerCase()
  if (medium === 'written') {
    if (/\bsms\b/.test(lower)) return 'SMS'
    if (/\b(?:text|texting|imessage|whatsapp|signal|telegram)\b/.test(lower)) return 'text'
    if (/\be-?mail/.test(lower)) return 'email'
    if (/\bslack\b/.test(lower)) return 'Slack'
    if (/\bteams\b/.test(lower)) return 'Teams'
    if (/\b(?:dm|direct\s+message)/.test(lower)) return 'DM'
    if (/\bchat/.test(lower)) return 'chat'
    if (/\bletter\b/.test(lower)) return 'letter'
    if (/\bmemo\b/.test(lower)) return 'memo'
    return 'written message'
  }
  if (/\b(?:in[\s-]person|face[\s-]to[\s-]face)\b/.test(lower)) return 'in-person'
  if (/\b(?:video|zoom)\b/.test(lower)) return 'video call'
  if (/\bvoice\b/.test(lower)) return 'voice call'
  return 'phone call'
}

/** Classify a free-text channel field (such as `delivery.channel`) into written vs spoken when unambiguous. */
export function classifyChannelText(channel: string): CommunicationMedium | undefined {
  const cleaned = stripNonChannelIdioms(channel)
  const hasWritten = ANY_WRITTEN_TOKEN.test(cleaned) || /\b(?:message|messaging)\b/i.test(cleaned)
  const hasSpoken = ANY_SPOKEN_TOKEN.test(cleaned)
  if (hasWritten && !hasSpoken) return 'written'
  if (hasSpoken && !hasWritten) return 'spoken'
  return undefined
}

/** Extract the latest decisive communication channel directive from free text, ignoring undecided A-or-B questions. */
export function detectChannelDirective(raw: string): ChannelDirective | undefined {
  if (!raw.trim()) return undefined
  const sentences = raw.split(/[.!?\n]+/).map(s => s.trim()).filter(Boolean)
  let found: ChannelDirective | undefined
  for (const sentence of sentences) {
    const cleaned = stripNonChannelIdioms(sentence)
    let matched: ChannelDirective | undefined
    for (const pattern of WRITTEN_OVER_SPOKEN) {
      const m = pattern.exec(cleaned)
      if (m) {
        matched = { medium: 'written', channel: normalizeChannelLabel(m[1]!, 'written') }
        break
      }
    }
    if (!matched) {
      for (const pattern of SPOKEN_OVER_WRITTEN) {
        const m = pattern.exec(cleaned)
        if (m) {
          matched = { medium: 'spoken', channel: normalizeChannelLabel(m[1]!, 'spoken') }
          break
        }
      }
    }
    if (!matched && UNDECIDED_CHOICE.test(cleaned)) continue
    if (!matched) {
      for (const pattern of WRITTEN_SAME_MEDIUM_SWITCH) {
        const m = pattern.exec(cleaned)
        if (m) {
          matched = { medium: 'written', channel: normalizeChannelLabel(m[1]!, 'written') }
          break
        }
      }
    }
    if (!matched) {
      for (const pattern of SPOKEN_SAME_MEDIUM_SWITCH) {
        const m = pattern.exec(cleaned)
        if (m) {
          matched = { medium: 'spoken', channel: normalizeChannelLabel(m[1]!, 'spoken') }
          break
        }
      }
    }
    if (!matched) {
      const hasWritten = ANY_WRITTEN_TOKEN.test(cleaned)
      const hasSpoken = ANY_SPOKEN_TOKEN.test(cleaned)
      if (hasWritten && !hasSpoken) {
        for (const pattern of WRITTEN_STANDALONE) {
          const m = pattern.exec(cleaned)
          if (m) {
            matched = { medium: 'written', channel: normalizeChannelLabel(m[1]!, 'written') }
            break
          }
        }
      } else if (hasSpoken && !hasWritten) {
        for (const pattern of SPOKEN_STANDALONE) {
          const m = pattern.exec(cleaned)
          if (m) {
            matched = { medium: 'spoken', channel: normalizeChannelLabel(m[1]!, 'spoken') }
            break
          }
        }
      }
    }
    if (matched) found = matched
  }
  return found
}

const ADVICE_OPT_OUT = /\b(?:advice[\s-]+only|only\s+(?:want\s+|need\s+)?(?:high[\s-]+level\s+)?(?:advice|guidance|strategy|talking\s+points|principles|bullets?|tips)|just\s+(?:give\s+(?:me\s+|us\s+)?)?(?:high[\s-]+level\s+)?(?:advice|guidance|strategy|talking\s+points|tips|points)|no\s+(?:need\s+for\s+(?:an?\s+)?)?(?:exact\s+)?(?:script|wording|words|draft|text\s+message|message\s+draft|verbatim)|don['’]?t\s+(?:need\s+|want\s+|write\s+|draft\s+)(?:an?\s+)?(?:exact\s+)?(?:script|wording|message|text|email)|do\s+not\s+(?:write|draft)\s+(?:an?\s+)?(?:exact\s+)?(?:script|wording|message|text|email)|not\s+(?:an?\s+)?exact\s+(?:script|wording|message)|talking\s+points\s+only|strategy\s+only|high[\s-]+level\s+advice|(?:advice|guidance|tips|talking\s+points|strategy|themes|approach|high[\s-]+level)\s+(?:on|about|for)\s+what\s+to\s+(?:say|write|text|email|send))\b/i

const EXACT_WORDING_REQUEST = /\b(?:exact(?:ly)?\s+(?:what\s+to\s+(?:say|write|send|text|email|reply|message|ask|tell)|wording|words|text|message|email|script|phrasing|reply|response|opening)|word[\s-]+for[\s-]+word|verbatim|copy[\s-]+ready|ready[\s-]+to[\s-]+send|send[\s-]+ready|paste[\s-]+ready|words?\s+to\s+(?:say|send|write|speak|use)|what\s+to\s+(?:say|write|text|email|send)|(?:write|draft|compose|craft|give\s+(?:me\s+|us\s+)?|provide\s+(?:me\s+|us\s+)?|prepare)\s+(?:the\s+|a\s+|an\s+)?(?:(?:exact|actual|ready[\s-]+to[\s-]+send|copy[\s-]+ready|follow[\s-]+up|short|brief|initial|final|opening|closing|written|spoken|polite|firm)\s+){0,2}(?:text(?:\s+message)?|sms|e-?mail|message|script|phone\s+script|call\s+script|reply|response|letter|dm|slack\s+message|opening\s+line)|(?:phone|call|conversation|spoken)\s+script|(?:text\s+message|e-?mail|message)\s+to\s+send)\b/i

const ADVICE_TOPIC_CUE = /\b(?:advise|advice|guidance|tradeoffs?|pros\s+and\s+cons|what\s+to\s+defend|points?\s+to\s+defend|boundaries|talking\s+points|strategy|risks?\s+to\s+avoid|approach|principles|how\s+to\s+prepare|what\s+to\s+avoid)\b/i

const TIMING_CUE = /\b(?:when\s+to\s+(?:contact|reach\s+out|call|text|email|message|send|apply|act|follow\s+up|notify|respond|start|launch)|choose\s+a\s+date|timing|schedule|deadline|what\s+day|what\s+time)\b/i

/** Detect whether text explicitly requests exact wording or explicitly asks for advice-only / no script. */
export function detectWordingRequirement(raw: string): 'exact-wording' | 'advice-only' | undefined {
  if (!raw.trim()) return undefined
  const sentences = raw.split(/[.!?\n]+/).map(s => s.trim()).filter(Boolean)
  let result: 'exact-wording' | 'advice-only' | undefined
  for (const sentence of sentences) {
    if (ADVICE_OPT_OUT.test(sentence)) result = 'advice-only'
    else if (EXACT_WORDING_REQUEST.test(sentence)) result = 'exact-wording'
  }
  return result
}

export function detectTimingRequest(raw: string): boolean {
  return TIMING_CUE.test(raw)
}

function settledMotionForTopic(room: Room, topic: Topic): Motion | undefined {
  return (room.motions ?? []).findLast(m => m.topic === topic.id &&
    (m.status === 'approved' || m.status === 'rejected' || m.status === 'deferred') && m.text === topic.outcome)
}

function entryIndexOfRequire(room: Room, topicId: string): number {
  return (room.entries ?? []).findIndex(e => e.kind === 'require' && e.topic === topicId)
}

function entryIndexOfSettlement(room: Room, motionId: string): number {
  const entries = room.entries ?? []
  const closeIdx = entries.findLastIndex(e => (e.kind === 'close' || e.kind === 'vote') && e.motion === motionId)
  if (closeIdx >= 0) return closeIdx
  return entries.findIndex(e => e.kind === 'propose' && e.motion === motionId)
}

function motionOpenAtEntry(room: Room, entries: Entry[], topicId: string, beforeIndex: number): boolean {
  let proposedIdx = -1
  let motionId: string | undefined
  for (let i = beforeIndex - 1; i >= 0; i--) {
    const e = entries[i]!
    if (e.kind === 'propose' && e.topic === topicId && e.motion) {
      proposedIdx = i
      motionId = e.motion
      break
    }
  }
  if (proposedIdx < 0 || !motionId) return false
  const voters = new Set<string>()
  for (let i = proposedIdx + 1; i < beforeIndex; i++) {
    const e = entries[i]!
    if (e.motion === motionId && (e.kind === 'close' || e.kind === 'defer' || e.kind === 'withdraw' || e.kind === 'reopen' || e.kind === 'observation')) {
      return false
    }
    if (e.topic === topicId && (e.kind === 'reopen' || e.kind === 'observation')) return false
    if (e.kind === 'vote' && e.motion === motionId) voters.add(e.by)
  }
  const seatCount = room.members?.length ?? 0
  if (seatCount > 0 && voters.size >= seatCount) return false
  return true
}

const WORDING_ADJACENT_TOPIC = /\b(?:messag(?:e|ing)|wording|words|script|reply|response|outreach|draft|say|write|text|e-?mail|dm|letter)\b/i

/**
 * Resolve the effective deliverable contract for `topic` by replaying user directives chronologically:
 * initial goal/steering -> topic request & agenda format -> earlier settled decisions & live `guide` entries.
 * Channel changes preserve earlier exact-wording requests unless explicitly relaxed to advice-only.
 */
export function effectiveTopicSpec(room: Room, topic: Topic): TopicRequirementSpec {
  const entries = room.entries ?? []
  const goal = room.goal ?? ''
  const multiTopic = (room.topics?.length ?? 0) > 1 || (room.outputs?.length ?? 0) > 1
  const topicText = [topic.title, topic.summary && topic.summary !== topic.title ? topic.summary : ''].filter(Boolean).join('. ')
  const requireIdx = entryIndexOfRequire(room, topic.id)
  const latestReopenIdx = entries.findLastIndex(e => e.kind === 'reopen' && e.topic === topic.id)

  type DirectiveEvent = {
    order: number
    entryIndex?: number
    channel?: ChannelDirective
    wording?: 'exact-wording' | 'advice-only'
    format?: Delivery['kind']
  }
  const events: DirectiveEvent[] = []

  // 1. Room goal & standing steering note at creation.
  const goalChannel = detectChannelDirective(goal)
  const goalWording = !multiTopic ? detectWordingRequirement(goal) : undefined
  if (goalChannel || goalWording) events.push({ order: -3, channel: goalChannel, wording: goalWording })

  const steering = room.debate?.steeringNote ?? ''
  if (steering) {
    const sc = detectChannelDirective(steering)
    const sw = !multiTopic ? detectWordingRequirement(steering) : (detectWordingRequirement(steering) === 'advice-only' ? 'advice-only' : undefined)
    if (sc || sw) events.push({ order: -2, channel: sc, wording: sw })
  }

  // 2. Topic's own requested output (at creation or late `require` index).
  const topicOrder = requireIdx >= 0 ? requireIdx : -1
  const topicChannel = detectChannelDirective(topicText)
  const topicWording = detectWordingRequirement(topicText)
  events.push({
    order: topicOrder,
    entryIndex: requireIdx >= 0 ? requireIdx : undefined,
    channel: topicChannel,
    wording: topicWording,
  })

  // 3. Explicit topic.format/channel from initial agenda (before live user guidance) or latest guidance reopen.
  const storedChannel = topic.channel
    ? (classifyChannelText(topic.channel) ? { medium: classifyChannelText(topic.channel)!, channel: topic.channel } : detectChannelDirective(topic.channel))
    : undefined
  if (topic.format || storedChannel) {
    // Initial agenda classification never overrides an explicit user `guide` sent during inviting or live phases.
    const formatOrder = latestReopenIdx >= 0 ? latestReopenIdx : (requireIdx >= 0 ? requireIdx + 0.1 : -0.5)
    events.push({
      order: formatOrder,
      entryIndex: latestReopenIdx >= 0 ? latestReopenIdx : undefined,
      ...(topic.format ? { format: topic.format } : {}),
      ...(storedChannel ? { channel: storedChannel } : {}),
    })
  }

  // 4. Other already-decided topics establish committed baseline channel for downstream topics.
  for (const other of room.topics ?? []) {
    if (other.id === topic.id || other.status !== 'decided') continue
    const settled = settledMotionForTopic(room, other)
    if (!settled) continue
    const settledIdx = entryIndexOfSettlement(room, settled.id)
    let settledChannel: ChannelDirective | undefined
    if (settled.delivery?.kind === 'message') {
      const m = classifyChannelText(settled.delivery.channel) ?? 'written'
      settledChannel = { medium: m, channel: settled.delivery.channel }
    } else if (settled.delivery?.kind === 'decision') {
      settledChannel = detectChannelDirective(settled.delivery.answer)
    } else if (!settled.delivery && other.outcome) {
      settledChannel = detectChannelDirective(other.outcome)
    }
    if (settledChannel) events.push({ order: settledIdx >= 0 ? settledIdx : -0.25, entryIndex: settledIdx >= 0 ? settledIdx : undefined, channel: settledChannel })
  }

  // 5. All live user `guide` entries in exact chronological order (never truncated).
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i]!
    if (e.kind !== 'guide') continue
    const gc = detectChannelDirective(e.text)
    const gw = detectWordingRequirement(e.text)
    if (gc || gw) {
      const motionOpenForTopic = motionOpenAtEntry(room, entries, topic.id, i)
      const wordingForThisTopic = gw === 'advice-only' ? 'advice-only'
        : gw === 'exact-wording' && (!multiTopic || topic.format === 'message' || topic.format === 'conversation'
            || detectWordingRequirement(topicText) === 'exact-wording' || WORDING_ADJACENT_TOPIC.test(topicText) || motionOpenForTopic)
          ? 'exact-wording' : undefined
      events.push({ order: i, entryIndex: i, channel: gc, wording: wordingForThisTopic })
    }
  }

  events.sort((a, b) => a.order - b.order)

  let needsWording = false
  let adviceOnly = false
  let medium: CommunicationMedium | undefined
  let channel: string | undefined
  let explicitFormat: Delivery['kind'] | undefined
  let directiveEntryIndex: number | undefined

  for (const ev of events) {
    if (ev.format) {
      explicitFormat = ev.format
      if (ev.format === 'message' || ev.format === 'conversation') {
        needsWording = true
        adviceOnly = false
      } else if (ev.format === 'advice') {
        adviceOnly = true
        needsWording = false
      }
    }
    if (ev.wording === 'exact-wording') {
      needsWording = true
      adviceOnly = false
      if (ev.entryIndex !== undefined) directiveEntryIndex = ev.entryIndex
    } else if (ev.wording === 'advice-only') {
      needsWording = false
      adviceOnly = true
      if (explicitFormat === 'conversation' || explicitFormat === 'message') explicitFormat = undefined
      if (ev.entryIndex !== undefined) directiveEntryIndex = ev.entryIndex
    }
    if (ev.channel) {
      medium = ev.channel.medium
      channel = ev.channel.channel
      if (ev.entryIndex !== undefined) directiveEntryIndex = ev.entryIndex
      // A channel switch updates a frozen wording format while preserving exact-wording intent.
      if (needsWording) {
        if (medium === 'written' && explicitFormat === 'conversation') explicitFormat = 'message'
        if (medium === 'spoken' && explicitFormat === 'message') explicitFormat = 'conversation'
      }
    }
  }

  if (!needsWording && !adviceOnly && ADVICE_TOPIC_CUE.test(topicText) && explicitFormat !== 'decision' && explicitFormat !== 'finding') {
    adviceOnly = true
  }

  const needsTiming = detectTimingRequest(topicText)

  let requiredKind: Delivery['kind'] | undefined
  let allowedKinds: Delivery['kind'][]
  if (needsWording) {
    if (medium === 'written') {
      requiredKind = 'message'
      allowedKinds = ['message']
    } else if (medium === 'spoken') {
      requiredKind = 'conversation'
      allowedKinds = ['conversation']
    } else if (explicitFormat === 'message' || explicitFormat === 'conversation') {
      requiredKind = explicitFormat
      allowedKinds = [explicitFormat]
    } else {
      allowedKinds = ['message', 'conversation']
    }
  } else if (explicitFormat) {
    requiredKind = explicitFormat
    allowedKinds = explicitFormat === 'advice' ? ['advice'] : [explicitFormat]
  } else if (adviceOnly) {
    allowedKinds = ['advice', 'decision']
  } else {
    allowedKinds = ['decision', 'advice', 'finding', 'message', 'conversation']
  }

  return { needsWording, adviceOnly, needsTiming, medium, channel, directiveEntryIndex, requiredKind, allowedKinds }
}

const WHOLE_PLACEHOLDER = /^(?:tbd|tba|todo|to\s+be\s+(?:decided|determined|confirmed|drafted|written|filled(?:\s+in)?|provided|added|supplied)|n\/a|na|none|nil|null|pending|unknown|unclear|placeholder|draft\s+later|write\s+later|will\s+(?:draft|write|provide|add|supply|fill\s+in)\s+later|as\s+discussed|per\s+discussion|same\s+as\s+above|see\s+(?:above|below|rationale|notes|discussion|report|earlier|previous|attached)|in\s+(?:the\s+)?(?:rationale|report|notes|discussion)|refer\s+to\s+(?:above|below|rationale|report|discussion)|coming\s+soon|\.{3,}|-{3,}|_{3,})$/i

const DEFERRED_NON_ANSWER = /\b(?:will\s+(?:be\s+)?(?:drafted|written|provided|supplied|added|included)\s+(?:later|in\s+the\s+(?:final\s+)?report|after\s+the\s+vote)|(?:see|refer\s+to)\s+(?:the\s+)?(?:rationale|final\s+report|report|notes|discussion(?:\s+above)?|above|below|phone\s+script(?:\s+above)?)\s+for\s+(?:the\s+)?(?:exact\s+|actual\s+|copy[\s-]+ready\s+)?(?:wording|text(?:\s+message)?|sms|e-?mail|script|message|reply|response|letter|answer|details|dates?|timing)|(?:adapt|convert)\s+(?:the\s+)?(?:(?:phone|call|spoken|above|earlier|previous)\s+)*script(?:\s+(?:above|earlier))?\s+(?:for|to|into)\s+(?:a\s+|an\s+)?(?:text(?:ing)?|sms|e-?mail(?:ing)?|messag(?:e|ing)|written)|fill\s+in\s+(?:the\s+)?(?:exact\s+|actual\s+)?(?:wording|text(?:\s+message)?|sms|e-?mail|message|script|reply|response|date|time)\s+later)\b/i

const UNBRACKETED_PLACEHOLDER = /^(?:todo|tbd|tba|placeholder)\b\s*[:\-–—]|\b(?:insert|fill\s+in|replace\s+with|put)\s+(?:your\s+|the\s+)?(?:exact\s+|actual\s+|copy[\s-]+ready\s+)?(?:wording|text(?:\s+message)?|message|script|e-?mail|reply|date|time)\s+(?:here|before\s+sending|later)\b|\(\s*(?:insert|add|put|write|draft|fill\s+in|replace|tbd|tba|todo|placeholder|your\s+(?:exact\s+)?(?:message|text|wording|script)|exact\s+(?:message|text|wording|script))\b[^)]*\)/i

const MARKDOWN_LINK = /\[[^\]\n]+\]\([^)\n]+\)/g
const MID_SENTENCE_PLACEHOLDER = /\b(?:TBD|TBA|TODO|FIXME|PLACEHOLDER)\b/g
const SUBSTANCE_SLOT = /\[((?:insert|add|fill\s+in|put|write|draft|paste|enter|include|specify|replace|tbd|todo|tba|placeholder|your\s+(?:exact\s+)?(?:message|text|wording|script|e-?mail|reply)|exact\s+(?:message|text|wording|script|e-?mail|reply)|date|time|day|window|deadline|message|text(?:\s+message)?|script|e-?mail|subject(?:\s+line)?|wording|details?|amount|number|link|url)[^\]\n]{0,80})\](?!\()/gi
const MUSTACHE_SLOT = /\{\{\s*([^}\n]{1,80})\s*\}\}/g

const PLACEHOLDER_TOKEN_INNER = /^(?:insert|add|put|write|draft|fill(?:\s+in)?|replace|paste|enter|include|specify|provide|explain|describe|state|summarize|tbd|tba|todo|fixme|placeholder|your\s+(?:exact\s+)?(?:message|text|wording|script|e-?mail|reply|response|opening|answer)|exact\s+(?:message|text|wording|script|e-?mail|reply)|message\s+here|text\s+here|wording\s+here|script\s+here|reply\s+here|copy[\s-]+ready\b|date|time|day|window|deadline|message|text(?:\s+message)?|script|e-?mail|subject(?:\s+line)?|wording|details?|amount|number|link|url)\b/i

const PLACEHOLDER_VERB_CLAUSE = /\b(?:explain|describe|state|mention|confirm|ask|tell|defend|include|summarize|cover|write|draft|insert|put)\b/i

const VAGUE_TIMING = /^(?:when\s+ready|whenever(?:\s+ready|\s+convenient)?|soon|later|as\s+soon\s+as\s+(?:possible|convenient|ready)|asap|at\s+(?:the\s+)?(?:right|appropriate)\s+time|when\s+appropriate|depends|after\s+deciding|to\s+be\s+scheduled)$/i

/** Extract misleading placeholder tokens (mid-sentence TBD/TODO, unfilled decision/substance brackets, mustache slots) while ignoring Markdown links and short recipient slots like `[Name]`. */
export function findPlaceholderTokens(value: string): string[] {
  const withoutLinks = value.replace(MARKDOWN_LINK, ' ')
  const found: string[] = []
  const add = (token: string) => {
    const trimmed = token.trim()
    if (trimmed && !found.some(existing => existing.toLowerCase() === trimmed.toLowerCase())) found.push(trimmed)
  }
  for (const m of withoutLinks.matchAll(SUBSTANCE_SLOT)) add(m[0])
  for (const m of withoutLinks.matchAll(MUSTACHE_SLOT)) add(m[0])
  for (const m of withoutLinks.matchAll(MID_SENTENCE_PLACEHOLDER)) add(m[0])
  return found
}

/** Detect misleading placeholders or deferred non-answers while permitting Markdown links and short recipient slot tokens like `[Name]` inside real prose. */
export function findPlaceholderIssue(field: string, value: string): string | undefined {
  const trimmed = value.trim()
  if (!trimmed) return `Field "${field}" cannot be empty.`
  if (WHOLE_PLACEHOLDER.test(trimmed)) {
    return `Replace placeholder "${trimmed}" in ${field} with the actual usable answer.`
  }
  if (DEFERRED_NON_ANSWER.test(trimmed)) {
    return `Put the actual usable answer directly in ${field}; do not defer wording to the rationale, report, or an earlier script.`
  }
  if (UNBRACKETED_PLACEHOLDER.test(trimmed)) {
    return `Replace placeholder wording in ${field} with actual usable content.`
  }
  if (/_{3,}/.test(trimmed)) {
    return `Replace blank underscores in ${field} with concrete wording.`
  }
  const directTokens = findPlaceholderTokens(trimmed)
  if (directTokens.length > 0) {
    return `Replace placeholder "${directTokens[0]}" in ${field} with actual usable wording.`
  }
  const withoutLinks = trimmed.replace(MARKDOWN_LINK, ' ')
  const tokens = [...withoutLinks.matchAll(/\[([^\]]+)\]|<([^>]+)>|\{\{([^}]+)\}\}/g)]
  if (tokens.length > 0) {
    for (const match of tokens) {
      const inner = (match[1] ?? match[2] ?? match[3] ?? '').trim()
      if (!inner) return `Replace empty placeholder brackets in ${field} with real content.`
      const words = inner.split(/\s+/).filter(Boolean)
      if (PLACEHOLDER_TOKEN_INNER.test(inner) || (words.length >= 4 && PLACEHOLDER_VERB_CLAUSE.test(inner))) {
        return `Replace placeholder "[${inner}]" in ${field} with actual usable wording.`
      }
    }
    const remainder = withoutLinks.replace(/\[[^\]]+\]|<[^>]+>|\{\{[^}]+\}\}/g, ' ').replace(/[^a-z0-9]+/gi, ' ').trim()
    const realWords = remainder ? remainder.split(/\s+/).filter(Boolean) : []
    if (realWords.length < 3) {
      return `Field "${field}" consists mostly of placeholders instead of a usable answer.`
    }
  }
  return undefined
}

const META_ADVICE_PATTERNS = [
  /^(?:send|write|draft|compose|text|sms|e-?mail|message|dm|call|phone|tell|ask|remind|inform|notify|explain\s+to|reach\s+out\s+to|contact|follow\s+up\s+with)\s+(?:them|him|her|the\s+\w+|your\s+\w+|a\s+(?:(?:short|brief|calm|polite|concise|clear|direct|firm|neutral|written|quick|simple|follow[\s-]+up)[,\s]+){0,3}(?:text(?:\s+message)?|sms|message|e-?mail|note|dm|reply|letter|script|call))\b/i,
  /^(?:keep|make)\s+(?:the|your|this)\s+(?:text|sms|message|e-?mail|reply|call|script|tone|wording|note)\b/i,
  /^(?:open|start|begin|lead|close|end|follow\s+up)\s+(?:by|with)\s+(?:acknowledging|stating|explaining|asking|confirming|thanking|reminding|setting|outlining|mentioning|noting|greeting|restating|reiterating|emphasizing)\b/i,
  /^(?:recommend|advise|suggest|prefer|choose|opt\s+for|switch\s+to|stick\s+(?:to|with)|use)\s+(?:a\s+|an\s+|the\s+)?(?:short\s+|brief\s+|calm\s+|polite\s+|concise\s+|clear\s+|written\s+)?(?:text(?:ing)?|sms|e-?mail(?:ing)?|messag(?:e|ing)|written\s+\w+|call(?:ing)?|phone(?:\s+call)?|in[\s-]person|script|approach|tone)\b/i,
  /^(?:talking\s+points?|key\s+points?|points?\s+to\s+(?:cover|make|defend|raise|include)|outline|guidance|advice(?:\s+(?:on|about|for)\s+[^:\-–—]+)?|strategy|approach|tone|summary|bullets?)\s*[:\-–—]/i,
  /^(?:state|explain|mention|emphasize|clarify|outline|highlight|reiterate|communicate|convey|acknowledge|defend|hold\s+firm\s+on)\s+(?:that|your|the|clearly|calmly|firmly|politely|briefly|why)\b/i,
  /^(?:you\s+should|the\s+user\s+should|sender\s+should|they\s+should|we\s+should\s+(?:text|call|e-?mail|send|write|tell|explain|keep|avoid|use|ask|state|remind))\b/i,
  /^(?:avoid|do\s+not|don['’]?t)\s+(?:calling|texting|e-?mailing|arguing|debating|over[\s-]+explaining|getting\s+into|mentioning|promising|conceding|negotiating)\b/i,
  /^(?:if\s+(?:they|he|she)\s+(?:push(?:es)?\s+back|object(?:s)?|ask(?:s)?|press(?:es)?|refuse(?:s)?))\s*[,:\-–—]?\s*(?:explain|tell\s+them|state|remind\s+them|reiterate|emphasize|avoid|keep|hold\s+firm|repeat\s+that|say\s+that)\b/i,
]

/** Detect coaching/meta-advice masquerading as verbatim copy-ready or speak-ready wording. */
export function findMetaAdviceIssue(field: string, value: string): string | undefined {
  const unquoted = value.trim().replace(/^["“”'‘’]+|["“”'‘’]+$/g, '').trim()
  for (const pattern of META_ADVICE_PATTERNS) {
    if (pattern.test(unquoted)) {
      return `Put the actual copy-ready or speak-ready wording directly in ${field}, not advice or talking points about what to write or say.`
    }
  }
  return undefined
}

const SPOKEN_SCRIPT_ARTIFACT = /(?:^|\n)\s*(?:phone|call|spoken)\s+script\b|\b(?:phone|call|spoken)\s+script\s*[:\-–—]|\b(?:opening\s+line\s+on\s+the\s+call|thanks\s+for\s+taking\s+my\s+call|do\s+you\s+have\s+a\s+(?:minute|moment)\s+to\s+(?:talk|chat|speak)\s+on\s+the\s+phone|i['’]?m\s+calling\s+(?:to|about|because)|calling\s+to\s+talk\s+through|pause\s+on\s+the\s+line|hang\s+up|end\s+the\s+call)\b|\[pause(?:\s+for\s+[^\]]+)?\]/i

const WRITTEN_SCRIPT_ARTIFACT = /^(?:subject\s*:|re\s*:)|\b(?:texting\s+you\s+to|sending\s+this\s+(?:text|sms|e-?mail)\s+to|e-?mailing\s+you\s+to)\b/i

const PRIMARY_SPOKEN_ACTION = /^\s*(?:call|phone|dial|ring|speak\s+(?:on\s+the\s+phone|by\s+phone|in[\s-]person)\s+with|make\s+a\s+(?:phone|voice)\s+call\s+to)\b/i
const PRIMARY_WRITTEN_ACTION = /^\s*(?:text|sms|e-?mail|dm|send\s+(?:a\s+|an\s+)?(?:text(?:\s+message)?|sms|e-?mail|dm|slack\s+message|written\s+message))\b/i

function stripFallbackClauses(value: string): string {
  return value.replace(/(?:^|\n)\s*fallback\s*:.*$/gim, '').replace(/\b(?:as\s+a\s+fallback|if\s+no\s+reply|if\s+they\s+don['’]?t\s+reply)[^.!?\n]*/gi, '')
}

/** Validate a structured delivery and body against the topic's effective requirements. */
export function validateProposalArtifact(spec: TopicRequirementSpec, delivery: Delivery, body: string): ValidationIssue[] {
  const issues: ValidationIssue[] = []

  // 1. Delivery kind vs effective topic requirement.
  if (!spec.allowedKinds.includes(delivery.kind)) {
    if (spec.needsWording && spec.medium === 'written') {
      issues.push({
        kind: delivery.kind === 'conversation' ? 'channel-mismatch' : 'missing-artifact',
        field: 'delivery.kind',
        message: `Latest direction uses ${spec.channel ?? 'written messaging'}, not ${delivery.kind}. Submit a copy-ready message delivery.`,
      })
    } else if (spec.needsWording && spec.medium === 'spoken') {
      issues.push({
        kind: delivery.kind === 'message' ? 'channel-mismatch' : 'missing-artifact',
        field: 'delivery.kind',
        message: `Latest direction uses ${spec.channel ?? 'spoken conversation'}, not ${delivery.kind}. Submit a conversation delivery.`,
      })
    } else if (spec.requiredKind) {
      issues.push({
        kind: 'missing-artifact',
        field: 'delivery.kind',
        message: `This decision needs a ${spec.requiredKind} delivery.`,
      })
    } else if (spec.needsWording) {
      issues.push({
        kind: 'missing-artifact',
        field: 'delivery.kind',
        message: 'This outcome requires exact usable wording: submit a message or conversation delivery, not advice or a summary.',
      })
    }
  }

  // 2. Placeholder checks across every supplied delivery field and body.
  const fields: [string, string | undefined][] = [
    ['delivery.answer', delivery.answer],
    ['text', body],
  ]
  if (delivery.kind === 'message') {
    fields.push(['delivery.channel', delivery.channel], ['delivery.subject', delivery.subject], ['delivery.who', delivery.who], ['delivery.when', delivery.when], ['delivery.reply', delivery.reply], ['delivery.fallback', delivery.fallback])
  } else if (delivery.kind === 'conversation') {
    fields.push(['delivery.channel', delivery.channel], ['delivery.who', delivery.who], ['delivery.when', delivery.when], ['delivery.reply', delivery.reply], ['delivery.fallback', delivery.fallback])
  } else if (delivery.kind === 'decision') {
    fields.push(['delivery.who', delivery.who], ['delivery.when', delivery.when], ['delivery.check', delivery.check], ['delivery.fallback', delivery.fallback])
  } else if (delivery.kind === 'advice') {
    fields.push(['delivery.avoid', delivery.avoid], ['delivery.check', delivery.check])
  } else if (delivery.kind === 'finding') {
    fields.push(['delivery.limit', delivery.limit], ['delivery.check', delivery.check])
  }
  for (const [field, value] of fields) {
    if (value === undefined) continue
    const problem = findPlaceholderIssue(field, value)
    if (problem) issues.push({ kind: 'placeholder', field, message: problem })
  }

  // 3. Timing checks when the topic asks when to act.
  if (spec.needsTiming && (delivery.kind === 'decision' || delivery.kind === 'message' || delivery.kind === 'conversation')) {
    const when = delivery.when?.trim()
    if (!when) {
      issues.push({ kind: 'missing-artifact', field: 'delivery.when', message: 'This outcome asks when to act. Provide a concrete day, date, or time window in delivery.when.' })
    } else if (VAGUE_TIMING.test(when)) {
      issues.push({ kind: 'placeholder', field: 'delivery.when', message: `Replace vague timing "${when}" in delivery.when with a concrete day, date, or time window.` })
    }
  }

  // 4. Verbatim wording checks (never applied to legitimate advice/decision/finding!).
  if (delivery.kind === 'message' || delivery.kind === 'conversation') {
    const answerMeta = findMetaAdviceIssue('delivery.answer', delivery.answer)
    if (answerMeta) issues.push({ kind: 'missing-artifact', field: 'delivery.answer', message: answerMeta })
    if (delivery.reply) {
      const replyMeta = findMetaAdviceIssue('delivery.reply', delivery.reply)
      if (replyMeta) issues.push({ kind: 'missing-artifact', field: 'delivery.reply', message: replyMeta })
    }
  }

  // 5. Channel consistency checks.
  if (delivery.kind === 'message') {
    const channelMedium = classifyChannelText(delivery.channel)
    if (channelMedium === 'spoken') {
      issues.push({ kind: 'channel-mismatch', field: 'delivery.channel', message: `Channel "${delivery.channel}" is spoken, not a written message channel.` })
    } else if (spec.medium === 'written' && spec.channel) {
      const wantedFamily = writtenChannelFamily(spec.channel)
      const givenFamily = writtenChannelFamily(delivery.channel)
      if (wantedFamily && givenFamily && wantedFamily !== givenFamily) {
        issues.push({
          kind: 'channel-mismatch',
          field: 'delivery.channel',
          message: `Latest direction uses ${spec.channel}, not ${delivery.channel}. Provide a copy-ready ${spec.channel} message.`,
        })
      }
    }
    if (SPOKEN_SCRIPT_ARTIFACT.test(delivery.answer) || SPOKEN_SCRIPT_ARTIFACT.test(stripFallbackClauses(body))) {
      issues.push({
        kind: 'channel-mismatch',
        field: 'delivery.answer',
        message: `Proposal still contains spoken/phone-script wording instead of copy-ready ${spec.channel ?? delivery.channel} wording.`,
      })
    }
  } else if (delivery.kind === 'conversation') {
    if (delivery.channel && classifyChannelText(delivery.channel) === 'written') {
      issues.push({ kind: 'channel-mismatch', field: 'delivery.channel', message: `Channel "${delivery.channel}" is written; use a message delivery for copy-ready written wording.` })
    }
    if (spec.medium === 'spoken' && WRITTEN_SCRIPT_ARTIFACT.test(delivery.answer)) {
      issues.push({ kind: 'channel-mismatch', field: 'delivery.answer', message: `Proposal uses written-message framing instead of spoken ${spec.channel ?? 'conversation'} wording.` })
    }
  } else if (delivery.kind === 'decision' && spec.medium) {
    const answerNoFallback = stripFallbackClauses(delivery.answer)
    const answerDir = detectChannelDirective(answerNoFallback)
    if (spec.medium === 'written' && ((PRIMARY_SPOKEN_ACTION.test(answerNoFallback) && !ANY_WRITTEN_TOKEN.test(answerNoFallback)) || answerDir?.medium === 'spoken')) {
      issues.push({
        kind: 'channel-mismatch',
        field: 'delivery.answer',
        message: `Latest direction chose ${spec.channel ?? 'written messaging'} over calling; update delivery.answer so it does not prescribe calling as the primary action.`,
      })
    } else if (spec.medium === 'spoken' && ((PRIMARY_WRITTEN_ACTION.test(answerNoFallback) && !ANY_SPOKEN_TOKEN.test(answerNoFallback)) || answerDir?.medium === 'written')) {
      issues.push({
        kind: 'channel-mismatch',
        field: 'delivery.answer',
        message: `Latest direction chose ${spec.channel ?? 'spoken conversation'} over writing; update delivery.answer so it does not prescribe a written message as the primary action.`,
      })
    }
    if (spec.medium === 'written' && SPOKEN_SCRIPT_ARTIFACT.test(stripFallbackClauses(body))) {
      issues.push({
        kind: 'channel-mismatch',
        field: 'text',
        message: `Proposal still contains spoken/phone-script wording after direction switched to ${spec.channel ?? 'written messaging'}.`,
      })
    }
  } else if (spec.medium === 'written' && SPOKEN_SCRIPT_ARTIFACT.test(stripFallbackClauses(body))) {
    issues.push({
      kind: 'channel-mismatch',
      field: 'text',
      message: `Proposal still contains spoken/phone-script wording after direction switched to ${spec.channel ?? 'written messaging'}.`,
    })
  }

  return issues
}

/** Whether any user `guide` entry arrived after `motion` was proposed. */
export function guidesAfterMotion(room: Room, motion: Motion): Entry[] {
  const entries = room.entries ?? []
  const proposedIdx = entries.findIndex(e => e.kind === 'propose' && e.motion === motion.id)
  if (proposedIdx < 0) return []
  return entries.slice(proposedIdx + 1).filter(e => e.kind === 'guide')
}

/**
 * Check whether an open motion is invalidated by newer user guidance (e.g. a channel switch after the motion
 * was drafted). Returns synthetic correction entries attributable to `'user'` so voting cannot open until revised.
 */
export function motionGuidanceIssues(room: Room, motion: Motion): Entry[] {
  if (!room.tools || motion.status !== 'open' || !motion.topic || !motion.delivery) return []
  const topic = room.topics?.find(t => t.id === motion.topic)
  if (!topic) return []
  const laterGuides = guidesAfterMotion(room, motion)
  if (!laterGuides.length) return []
  const spec = effectiveTopicSpec(room, topic)
  const issues = validateProposalArtifact(spec, motion.delivery, motionBody(motion))
  if (!issues.length) return []
  const latestGuide = laterGuides.at(-1)!
  return [{
    id: `guidance:${latestGuide.id}:${motion.id}`,
    at: latestGuide.at,
    by: 'user',
    kind: 'say',
    topic: topic.id,
    motion: motion.id,
    correction: true,
    text: `${latestGuide.text} (${issues[0]!.message})`,
  }]
}

/**
 * Inspect whether a settled (`decided`) topic's approved wording was invalidated by a newer user `guide`
 * (for example, a phone script settled before the user switched to text).
 */
export function staleGuidanceForTopic(room: Room, topic: Topic): StaleGuidanceIssue | undefined {
  if (!room.tools || topic.status !== 'decided') return undefined
  const motion = settledMotionForTopic(room, topic)
  if (!motion) return undefined
  const laterGuides = guidesAfterMotion(room, motion)
  if (!laterGuides.length) return undefined
  const spec = effectiveTopicSpec(room, topic)
  let reason: string | undefined
  if (motion.delivery) {
    reason = validateProposalArtifact(spec, motion.delivery, motionBody(motion))[0]?.message
  } else if (spec.needsWording && spec.medium === 'written' && SPOKEN_SCRIPT_ARTIFACT.test(motion.text)) {
    reason = `Latest direction uses ${spec.channel ?? 'written messaging'}, superseding the prior spoken script.`
  }
  if (!reason) return undefined
  return {
    topic,
    motion,
    spec,
    reason,
    guide: laterGuides.at(-1)!,
    canReopen: (topic.reopenCount ?? 0) < MAX_GUIDANCE_REOPENS,
  }
}

/** Find the first settled topic invalidated by newer user guidance that still has reopen budget. */
export function findStaleSettledTopic(room: Room): StaleGuidanceIssue | undefined {
  for (const topic of room.topics ?? []) {
    const stale = staleGuidanceForTopic(room, topic)
    if (stale?.canReopen) return stale
  }
  return undefined
}

/**
 * Pure read-side audit of every topic's final or current artifact against effective user requirements.
 * Works defensively on both tool-mode rooms with structured deliveries and older archived rooms.
 */
export function deliverableGaps(room: Room): DeliverableGap[] {
  const gaps: DeliverableGap[] = []
  for (const topic of room.topics ?? []) {
    const spec = effectiveTopicSpec(room, topic)
    if (topic.status === 'blocked' || topic.status === 'rejected' || topic.status === 'deferred') {
      gaps.push({
        topicId: topic.id,
        title: topic.title,
        kind: 'unresolved',
        reason: topic.outcome || `Topic is ${topic.status} with no approved answer.`,
        expectedFormat: spec.requiredKind,
        expectedChannel: spec.channel,
      })
      continue
    }
    const stale = staleGuidanceForTopic(room, topic)
    if (stale) {
      gaps.push({
        topicId: topic.id,
        title: topic.title,
        kind: 'stale-guidance',
        reason: stale.reason,
        motionId: stale.motion.id,
        expectedFormat: stale.spec.requiredKind,
        expectedChannel: stale.spec.channel,
      })
      continue
    }
    const motion = topic.status === 'decided' ? settledMotionForTopic(room, topic) : undefined
    if (motion?.delivery) {
      const issues = validateProposalArtifact(spec, motion.delivery, motionBody(motion))
      if (issues.length) {
        gaps.push({
          topicId: topic.id,
          title: topic.title,
          kind: issues[0]!.kind,
          reason: issues[0]!.message,
          motionId: motion.id,
          expectedFormat: spec.requiredKind,
          expectedChannel: spec.channel,
        })
      }
    } else if (topic.status === 'decided' && topic.outcome) {
      const placeholder = findPlaceholderIssue('outcome', topic.outcome)
      if (placeholder) {
        gaps.push({
          topicId: topic.id,
          title: topic.title,
          kind: 'placeholder',
          reason: placeholder,
          motionId: motion?.id,
          expectedFormat: spec.requiredKind,
          expectedChannel: spec.channel,
        })
      } else if (spec.needsWording && spec.medium === 'written' && SPOKEN_SCRIPT_ARTIFACT.test(topic.outcome)) {
        gaps.push({
          topicId: topic.id,
          title: topic.title,
          kind: 'channel-mismatch',
          reason: `Outcome contains spoken/phone-script wording instead of copy-ready ${spec.channel ?? 'written'} wording.`,
          motionId: motion?.id,
          expectedFormat: spec.requiredKind,
          expectedChannel: spec.channel,
        })
      }
    }
  }
  return gaps
}
