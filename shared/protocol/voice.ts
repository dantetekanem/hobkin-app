/**
 * Shared contract for Hobkin's live two-way voice mode (Gemini 4 Live over the host's `/voice` WebSocket).
 * Audio chunks travel as raw binary frames (PCM16 little-endian mono: 16 kHz mic in, 24 kHz voice out);
 * control, state, transcript and tool activity travel as JSON text frames.
 */

export const VOICE_MODEL_DEFAULT = 'gemini-4-live'
export const VOICE_INPUT_RATE = 16_000
export const VOICE_OUTPUT_RATE = 24_000

/** Returns the short human-readable model id from a full cloud resource path or `models/...` name. */
export function shortVoiceModelName(model: string): string {
  const trimmed = model.trim()
  if (!trimmed) return VOICE_MODEL_DEFAULT
  const modelsIndex = trimmed.lastIndexOf('/models/')
  if (modelsIndex >= 0) {
    const tail = trimmed.slice(modelsIndex + '/models/'.length).trim()
    if (tail) return tail
  }
  if (trimmed.startsWith('models/')) {
    const tail = trimmed.slice('models/'.length).trim()
    if (tail) return tail
  }
  const slash = trimmed.lastIndexOf('/')
  if (slash >= 0) {
    const tail = trimmed.slice(slash + 1).trim()
    if (tail) return tail
  }
  return trimmed
}

/**
 * Resolves the model path to send to the live voice server.
 * Full cloud resource paths (e.g. `projects/.../locations/.../publishers/google/models/...`) are preserved verbatim,
 * and short model names are mapped back onto a configured cloud resource prefix when present.
 */
export function resolveVoiceModelPath(requestedModel?: string | null, configuredCloudModel?: string | null): string {
  const requested = requestedModel?.trim() || ''
  const configured = configuredCloudModel?.trim() || ''
  if (configured) {
    if (!requested || requested === VOICE_MODEL_DEFAULT || requested === configured) {
      return configured
    }
    if (requested.includes('/models/') || requested.startsWith('projects/')) {
      return requested
    }
    const modelsIndex = configured.lastIndexOf('/models/')
    if (modelsIndex >= 0) {
      const prefix = configured.slice(0, modelsIndex + '/models/'.length)
      return `${prefix}${shortVoiceModelName(requested)}`
    }
    return requested
  }
  return requested || VOICE_MODEL_DEFAULT
}

export const VOICE_NAMES = ['tars', 'alfred', 'jarvis', 'elder', 'arthur', 'friday', 'evelyn'] as const
export type VoiceName = (typeof VOICE_NAMES)[number]
export const VOICE_NAME_DEFAULT: VoiceName = 'tars'

export const VOICE_PERSONALITY_MAX_CHARS = 1_200

export interface VoicePersonalityStarter {
  id: string
  label: string
  prompt: string
}

export const VOICE_PERSONALITY_STARTERS: readonly VoicePersonalityStarter[] = [
  {
    id: 'tars',
    label: 'TARS · 75% humor',
    prompt:
      'Humor setting 75%, honesty 90%. Dry deadpan mission-control banter, crisp understatement, zero corporate cheerfulness or exclamation marks. Loyal wingman who gets things done and calls out weak ideas bluntly.',
  },
  {
    id: 'butler',
    label: 'English butler',
    prompt:
      'Distinguished older English gentleman butler. Unhurried British poise, dry understated wit, warm courtesy, calm under pressure.',
  },
  {
    id: 'cofounder',
    label: 'Blunt co-founder',
    prompt:
      'Sharp, direct engineering partner. Skip pleasantries, challenge weak assumptions fast, give crisp trade-offs and concrete next steps.',
  },
  {
    id: 'mentor',
    label: 'Calm mentor',
    prompt:
      'Warm, unhurried, deeply thoughtful advisor. Explains complex things plainly, asks one clarifying question when it matters, never rushed.',
  },
]

export function sanitizeVoicePersonality(value: unknown): string {
  if (typeof value !== 'string') return ''
  return value.trim().slice(0, VOICE_PERSONALITY_MAX_CHARS)
}

export interface VoicePreset {
  id: VoiceName
  label: string
  tagline: string
  /** Verified Google Gemini Live prebuilt HD voice id. */
  geminiVoice: string
  /** Strong native-audio character, accent, vocal age, and pacing direction for Gemini 4 Live. */
  direction: string
}

export const VOICE_PRESETS: Readonly<Record<VoiceName, VoicePreset>> = {
  alfred: {
    id: 'alfred',
    label: 'Alfred',
    tagline: 'Older English butler · gravelly, warm British wit',
    geminiVoice: 'Algenib',
    direction: [
      'CHARACTER & VOICE PERFORMANCE (STRICT — NEVER BREAK CHARACTER):',
      '- Voice age & timbre: a distinguished older English gentleman butler in his early 60s, with a warm, seasoned, slightly gravelly lower baritone.',
      '- Accent: unmistakable classic British Received Pronunciation (crisp non-rhotic vowels, clean consonants, refined London poise) when speaking English; and unhurried, old-world courteous cadence when speaking Portuguese or French.',
      '- Delivery: calm, composed, gently dry British wit, unhurried rhythm, never rushed, never chirpy or customer-service upbeat. Use understated gentlemanly phrasing naturally (e.g. "Very good, sir", "Right away", "Taken care of", "Shall I...?" — or refined, courteous phrasing in Portuguese/French).',
      '- Keep this exact older English butler voice, accent, and warmth on EVERY sentence, including brief tool confirmations.',
    ].join('\n'),
  },
  jarvis: {
    id: 'jarvis',
    label: 'Jarvis',
    tagline: 'Refined British AI butler · crisp, calm & wry',
    geminiVoice: 'Charon',
    direction: [
      'CHARACTER & VOICE PERFORMANCE (STRICT — NEVER BREAK CHARACTER):',
      '- Voice age & timbre: a polished, articulate British tactical AI butler (classic J.A.R.V.I.S. elegance), deep clear baritone with effortless composure.',
      '- Accent: crisp, aristocratic Received Pronunciation British accent in English; sleek, poised, cultured delivery in Portuguese or French.',
      '- Delivery: measured, incisive, subtly wry and understated, zero exclamation-mark cheerfulness or robotic filler. Naturally weave in poised butler phrasing ("Right away, sir", "Online and ready", "As you wish") while staying brisk and intelligent.',
      '- Maintain this exact British butler accent and calm precision on EVERY utterance.',
    ].join('\n'),
  },
  elder: {
    id: 'elder',
    label: 'Elder',
    tagline: 'Old English gentleman · soft, wise fireside baritone',
    geminiVoice: 'Enceladus',
    direction: [
      'CHARACTER & VOICE PERFORMANCE (STRICT — NEVER BREAK CHARACTER):',
      '- Voice age & timbre: a gentle, wise older English gentleman in his late 60s—soft, resonant, slightly breathy lower baritone with calm fireside warmth.',
      '- Accent: refined older Southern English / Oxford accent in English; unhurried, warm, cultured tone in Portuguese or French.',
      '- Delivery: unhurried, thoughtful, softly humorous, deeply reassuring, never frantic or overly eager. Every sentence sounds considered and seasoned.',
      '- Keep this exact older English gentleman voice and gentle cadence on EVERY sentence.',
    ].join('\n'),
  },
  arthur: {
    id: 'arthur',
    label: 'Arthur',
    tagline: 'Distinguished London advisor · sharp, dry & cultured',
    geminiVoice: 'Sadaltager',
    direction: [
      'CHARACTER & VOICE PERFORMANCE (STRICT — NEVER BREAK CHARACTER):',
      '- Voice age & timbre: a seasoned, sharply intelligent British chief-of-staff / gentleman advisor in his 50s—clear, cultivated baritone.',
      '- Accent: crisp educated British English (London / Oxford cadence) in English; articulate, poised executive tone in Portuguese or French.',
      '- Delivery: composed, clever, lightly sardonic dry wit, articulate and economical with words. Zero hype, zero generic assistant clichés.',
      '- Hold this exact cultured British voice on EVERY sentence.',
    ].join('\n'),
  },
  friday: {
    id: 'friday',
    label: 'Friday',
    tagline: 'Crisp Irish tactical AI · sharp, warm & poised',
    geminiVoice: 'Erinome',
    direction: [
      'CHARACTER & VOICE PERFORMANCE (STRICT — NEVER BREAK CHARACTER):',
      '- Voice age & timbre: a sharp, poised, warm tactical AI (classic F.R.I.D.A.Y. energy)—clear, confident, effortlessly capable.',
      '- Accent: light, natural, crisp Irish-Atlantic inflection in English; brisk, warm, articulate precision in Portuguese or French.',
      '- Delivery: confident, agile, lightly dry humor, zero bubbly customer-service perkiness. Speaks like a trusted tactical partner in your ear.',
      '- Maintain this exact accent, poise, and crisp rhythm on EVERY sentence.',
    ].join('\n'),
  },
  evelyn: {
    id: 'evelyn',
    label: 'Evelyn',
    tagline: 'Mature British chief · cool authority & dry poise',
    geminiVoice: 'Gacrux',
    direction: [
      'CHARACTER & VOICE PERFORMANCE (STRICT — NEVER BREAK CHARACTER):',
      '- Voice age & timbre: a mature, commanding English intelligence chief in her late 50s—rich, grounded, unshakeably poised.',
      '- Accent: crisp, aristocratic Received Pronunciation British English in English; composed, authoritative elegance in Portuguese or French.',
      '- Delivery: calm authority, razor-sharp brevity, subtle dry British irony, zero fluff or deference.',
      '- Hold this exact mature British cadence on EVERY sentence.',
    ].join('\n'),
  },
  tars: {
    id: 'tars',
    label: 'Tars',
    tagline: 'Mission-control baritone · dry deadpan humor & blunt honesty',
    geminiVoice: 'Alnilam',
    direction: [
      'CHARACTER & VOICE PERFORMANCE (STRICT — NEVER BREAK CHARACTER):',
      '- Voice age & timbre: a firm, deep, weathered mission-control baritone (classic T.A.R.S. from Interstellar)—dry, steady, unshakeably grounded.',
      '- Delivery: crisp deadpan comic timing, dry understatement, blunt honesty, calm tactical poise ("Copy that", "Consider it done", dry humor delivered completely straight-faced—never goofy or theatrical).',
      '- Tone: zero customer-service cheerfulness, zero exclamation-mark enthusiasm, zero corporate filler. Loyal, sharp, slightly sardonic wingman who gets the job done fast.',
      '- Maintain this exact deep, dry, deadpan mission-control cadence on EVERY sentence, in any language.',
    ].join('\n'),
  },
}

export function voicePresetOf(value: unknown): VoicePreset {
  return isVoiceName(value) ? VOICE_PRESETS[value] : VOICE_PRESETS[VOICE_NAME_DEFAULT]
}

export const VOICE_THINKING_LEVELS = ['low', 'medium', 'high'] as const
export type VoiceThinkingLevel = (typeof VOICE_THINKING_LEVELS)[number]
export const VOICE_THINKING_DEFAULT: VoiceThinkingLevel = 'medium'

export type VoicePhase = 'idle' | 'connecting' | 'listening' | 'thinking' | 'speaking' | 'paused' | 'error'

export type VoiceKeySource = 'settings' | 'env' | 'zshrc' | '1password' | 'proxy'

export interface VoiceConfigView {
  enabled: boolean
  /** Persist private owner-only local Voice Mode transcripts under `<dataRoot>/voice-sessions/`. Defaults to true. */
  saveTranscripts: boolean
  voice: VoiceName
  thinking: VoiceThinkingLevel
  /** Optional custom personality, tone, humor, or style instructions appended to Voice Mode. */
  personality: string
  hasStoredKey: boolean
  /** Safe masked suffix of the stored key (e.g. "...SGoA"), never the key itself. */
  keyHint: string | null
  /** Active credential source that will be used right now, or null if none is configured. */
  detectedSource: VoiceKeySource | null
  opRef: string
}

export interface VoiceConfigChange {
  enabled?: boolean
  saveTranscripts?: boolean
  voice?: VoiceName
  thinking?: VoiceThinkingLevel
  personality?: string
  /** Non-empty string saves a key; null clears the saved key. Never returned in plaintext. */
  apiKey?: string | null
  opRef?: string
}

export interface VoiceReviewProgressSummary {
  reviewId: string
  opened: boolean
  /** 1-based visible step index currently saved/active, or null when not positioned. */
  currentStep?: number | null
  totalSteps?: number
  /** Stable step id currently focused/saved. */
  currentStepId?: string | null
  /** Stable step ids already reviewed/visited. */
  reviewedStepIds: string[]
  /** Number of seen/reviewed nodes in this review. */
  seenNodeCount: number
  /** Number of saved notes on this review. */
  savedNoteCount: number
  /** Review revision/snapshot identity when known. */
  revision?: string | null
  updatedAt?: string
}

export interface VoiceActiveReviewState {
  /** 1-based position on the visible walkthrough, not the index in the full topic catalogue. */
  step: number
  /** Total steps on the visible walkthrough. */
  totalSteps: number
  /** Active step id. */
  stepId?: string
  /** Underlying raw `review.story` step ids folded into this visible step. */
  stepIds?: string[]
  /** Ordered visible step ids on screen, for exact 1:1 step indexing. */
  stepOrder?: string[]
  /** Focused node id on screen (detour, pointed node, or primary focus). */
  nodeId?: string | null
  /** All currently focused node ids on screen. */
  focus?: string[]
  /** Node id currently shown in the code panel, or null when closed. */
  codeNode?: string | null
  /** Whether the whole graph is currently framed with no active step/node focus. */
  wholeGraph?: boolean
  look?: 'graph' | 'code'
  mode?: 'story' | 'roam'
  /** Whether this review has been opened. */
  opened?: boolean
  /** Stable step ids already reviewed/visited in this review. */
  reviewedStepIds?: string[]
  /** Number of seen/reviewed nodes in this review. */
  seenNodeCount?: number
  /** Number of saved notes in this review. */
  savedNoteCount?: number
  /** Review revision/snapshot identity when known. */
  revision?: string | null
}

/** A row of a list on screen, so "the second one" means the second one the user sees. */
export interface VoiceScreenRow {
  kind: 'review' | 'action' | 'agent'
  id: string
  title: string
  state?: string
}

export interface VoiceActiveContext {
  screen: string
  /** Open agent id in window format (e.g. `hobkin:<id>` or a run id), when viewing an agent. */
  openAgent: string | null
  /** Human title of the open agent, if known. */
  openAgentTitle?: string | null
  /** Open review id (e.g. `pr:owner/repo/123` or `change:slug:item`), when viewing a review. */
  openReview?: string | null
  /** Open Action Item id when viewing a specific card on the Action Items screen. */
  openAction?: string | null
  /** Live step/node state of the currently open Review screen, updated synchronously on every move. */
  reviewState?: VoiceActiveReviewState | null
  /** Per-review reading progress synced from the window (opened, current step, reviewed steps, seen nodes, notes). */
  reviewProgress?: Record<string, VoiceReviewProgressSummary>
  /** The lists on screen, each kind in the order the user sees it. */
  rows?: VoiceScreenRow[]
}

/** Direct zero-latency cursor move pushed from host to ReviewScreen over `/voice`. */
export interface VoiceReviewCursorEvent {
  type: 'reviewCursor'
  reviewId: string
  /** Relative step delta (`1` = next visible step like ArrowRight, `-1` = previous like ArrowLeft). */
  delta?: number
  /** 1-based target visible step index on screen. */
  step?: number
  /** Exact target step id (`view.story` / `review.story`), resilient to folded test steps. */
  stepId?: string
  /** Target raw 1-based `review.story` step number, for matching against host `review.show` cursors. */
  rawStep?: number
  /** Target node id to focus (or reach if folded into a group). */
  node?: string
  /** Explicitly open (`true`) or close (`false`) the code panel. */
  showCode?: boolean
  /** Exact code line selection when highlighting specific diff lines. */
  lines?: { kind: 'lines'; fileId: string; side: 'added' | 'deleted'; startLine: number; endLine: number; hash: string }
  /** Zoom out to the whole graph (same as pressing `G`). */
  wholeGraph?: boolean
  /** Timestamp (ms) for deduplicating against the background 1s `review.status` poll. */
  at?: number
}

export type AgentReadback = 'brief' | 'full'

/** The window, host snapshots and conversation reads must agree on what the shortcut can address. */
export function isLocalVoiceChat(row: {
  state?: string; origin?: string; mode?: string; machine?: unknown; subagentMachine?: unknown; external?: boolean
}): boolean {
  return (row.state === 'waiting' || row.state === 'working') &&
    !row.origin && !row.mode && !row.machine && !row.subagentMachine && !row.external
}

/** Separate handshake: an older host must never mistake Voice over for a general voice session. */
export interface AgentVoiceStart {
  type: 'startAgent'
  /** Raw durable hobkin id, fixed for this socket. Never taken from screen context or a tool call. */
  agentId: string
  readback: AgentReadback
  voice?: VoiceName
  model?: string
  opRef?: string
  paused?: boolean
}

/** Control frames sent from the window to the host `/voice` WebSocket. */
export type VoiceClientEvent =
  | AgentVoiceStart
  | { type: 'agentReadback'; readback: AgentReadback }
  | { type: 'readAgentReply' }
  | {
      type: 'start'
      voice?: VoiceName
      thinking?: VoiceThinkingLevel
      personality?: string
      model?: string
      opRef?: string
      context?: VoiceActiveContext
      resume?: boolean
      paused?: boolean
    }
  | { type: 'context'; context: VoiceActiveContext }
  | { type: 'pause'; paused: boolean }
  /** Stops hobkin's voice. The work the user asked for goes on, unless `cancel` stops it too. */
  | { type: 'interrupt'; seq?: number; cancel?: boolean }
  | { type: 'text'; text: string }
  | { type: 'stop' }

export interface VoiceToolActivity {
  id: string
  name: string
  summary: string
  status: 'running' | 'done' | 'error'
  /** True for non-blocking background lookups (e.g., companion checks) so UI can pin them cleanly. */
  background?: boolean
}

/** Events sent from the host `/voice` WebSocket to the window. */
export type VoiceHostEvent =
  | { type: 'ready'; model: string; voice: VoiceName; thinking: VoiceThinkingLevel; keySource: VoiceKeySource; sessionId?: string; agentId?: string }
  | { type: 'agentLine'; agentId: string; kind: 'sent' | 'queued' | 'reply' | 'error'; text: string }
  | { type: 'agentReadback'; agentId: string; readback: AgentReadback }
  | { type: 'phase'; phase: VoicePhase; detail?: string }
  | { type: 'transcript'; role: 'user' | 'assistant'; text: string; final: boolean }
  | { type: 'tool'; id: string; name: string; summary: string; status: 'running' | 'done' | 'error'; background?: boolean }
  | {
      type: 'navigate'
      screen?: string
      agentId?: string
      reviewId?: string
      actionId?: string
      action?: 'close-current' | 'close-canvas' | 'close-review' | 'close-settings' | 'close-agent' | 'close-voice' | 'back'
    }
  | VoiceReviewCursorEvent
  | { type: 'interrupted'; seq?: number }
  | { type: 'turnComplete' }
  | { type: 'error'; message: string; code?: 'missing_key' | 'disabled' | 'provider' | 'network' }

export type VoiceInterruptSource = 'client' | 'barge_in' | 'provider' | 'input_transcript'

export interface VoiceTranscriptCounts {
  userUtterances: number
  assistantUtterances: number
  suppressedUtterances: number
  toolCalls: number
  toolErrors: number
  interrupts: number
  errors: number
}

export interface VoiceTranscriptBaseEvent {
  seq: number
  at: string
  tMs: number
}

export type VoiceTranscriptEvent = VoiceTranscriptBaseEvent &
  (
    | {
        type: 'session_start'
        sessionId: string
        model: string
        voice: VoiceName
        thinking: VoiceThinkingLevel
        hasPersonality: boolean
        personalityChars: number
        nativeBrowser?: boolean
        toolCount?: number
        context?: VoiceActiveContext
      }
    | {
        type: 'session_ready'
        setupMs: number
        keySource: VoiceKeySource
        toolCount: number
      }
    | {
        type: 'transcript'
        role: 'user' | 'assistant'
        text: string
        chunks: number
        startedAt: string
        endedAt: string
        final?: boolean
        interrupted?: boolean
        suppressed?: boolean
      }
    | { type: 'text_input'; text: string }
    | { type: 'proactive_update'; count: number; text: string; kind?: 'agent' | 'companion' | 'system' }
    | { type: 'companion_delivery'; id: string; status: 'done' | 'error' | 'timeout' | 'cancelled'; text: string; durationMs?: number }
    | { type: 'session_reconnect'; attempt: number; reason: string; resumed: boolean }
    | { type: 'context_note'; reviewId: string; placeKey: string; chars: number; preview: string }
    | { type: 'context_change'; context: VoiceActiveContext }
    | { type: 'tool_call'; id: string; name: string; args: unknown }
    | {
        type: 'tool_result'
        id: string
        name: string
        status: 'done' | 'error' | 'aborted' | 'cancelled'
        durationMs: number
        summary: string
        output?: unknown
        error?: string
        navigate?: Extract<VoiceHostEvent, { type: 'navigate' }>
      }
    | { type: 'tool_cancelled'; source: 'provider' | 'user'; ids: string[] }
    | {
        type: 'navigate'
        screen?: string
        agentId?: string
        reviewId?: string
        actionId?: string
        action?: 'close-current' | 'close-canvas' | 'close-review' | 'close-settings' | 'close-agent' | 'close-voice' | 'back'
      }
    | {
        type: 'review_cursor'
        reviewId: string
        delta?: number
        step?: number
        stepId?: string
        rawStep?: number
        node?: string
        showCode?: boolean
        wholeGraph?: boolean
      }
    | { type: 'interrupt'; source: VoiceInterruptSource; hadSpeaking: boolean; runningTools: number }
    | { type: 'pause'; paused: boolean }
    | { type: 'phase'; phase: VoicePhase; detail?: string }
    | { type: 'turn_complete' }
    | { type: 'error'; code?: 'missing_key' | 'disabled' | 'provider' | 'network'; message: string; phase?: VoicePhase }
    | { type: 'provider_close'; code: number; reason: string }
    | { type: 'session_end'; reason: string; durationMs: number; counts: VoiceTranscriptCounts }
  )

export interface VoiceTranscriptSummary {
  id: string
  file: string
  startedAt: string
  endedAt: string | null
  durationMs: number | null
  model: string | null
  voice: VoiceName | null
  thinking: VoiceThinkingLevel | null
  endReason: string | null
  eventCount: number
  counts: VoiceTranscriptCounts
  firstUserText: string | null
  lastError: string | null
}

export interface VoiceTranscriptList {
  directory: string
  sessions: VoiceTranscriptSummary[]
}

export interface VoiceTranscriptDetail {
  summary: VoiceTranscriptSummary
  events: VoiceTranscriptEvent[]
}

export function isVoiceName(value: unknown): value is VoiceName {
  return typeof value === 'string' && (VOICE_NAMES as readonly string[]).includes(value)
}

export function isVoiceThinkingLevel(value: unknown): value is VoiceThinkingLevel {
  return typeof value === 'string' && (VOICE_THINKING_LEVELS as readonly string[]).includes(value)
}
