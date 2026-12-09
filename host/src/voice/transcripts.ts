import { randomBytes } from 'node:crypto'
import { appendFileSync, chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import type {
  VoiceActiveContext,
  VoiceHostEvent,
  VoiceInterruptSource,
  VoiceKeySource,
  VoiceName,
  VoicePhase,
  VoiceReviewCursorEvent,
  VoiceThinkingLevel,
  VoiceTranscriptCounts,
  VoiceTranscriptDetail,
  VoiceTranscriptEvent,
  VoiceTranscriptList,
  VoiceTranscriptSummary,
} from '#shared/protocol/voice.ts'
import { isVoiceName, isVoiceThinkingLevel } from '#shared/protocol/voice.ts'
import { redactSecret } from './credentials.ts'

const TRANSCRIPTS_FOLDER = 'voice-transcripts'
const DEFAULT_MAX_SESSIONS = 100
const MAX_TOOL_OUTPUT_CHARS = 8_000
const MAX_ARGS_STRING_CHARS = 2_000
const MAX_TEXT_CHARS = 8_000
const MAX_CONTEXT_NOTE_PREVIEW_CHARS = 1_000
const MAX_FIRST_USER_PREVIEW_CHARS = 200
const MAX_SCRUB_DEPTH = 5
const MAX_SCRUB_ITEMS = 40

type TranscriptEventPayload = VoiceTranscriptEvent extends infer Event
  ? Event extends { seq: number; at: string; tMs: number }
    ? Omit<Event, 'seq' | 'at' | 'tMs'>
    : never
  : never

export interface VoiceTranscriptStartInfo {
  model: string
  voice: VoiceName
  thinking: VoiceThinkingLevel
  hasPersonality: boolean
  personalityChars: number
  nativeBrowser?: boolean
  toolCount?: number
  context?: VoiceActiveContext
}

export interface VoiceTranscriptStoreOptions {
  /** Maximum number of session JSONL files retained on disk (default 100). */
  maxSessions?: number
  /** Clock override for deterministic tests. */
  now?: () => number
  /** Optional diagnostic logger for filesystem errors (never throws into live audio). */
  log?: (line: string) => void
}

interface PendingUtterance {
  role: 'user' | 'assistant'
  text: string
  chunks: number
  startedAt: string
  endedAt: string
  suppressed: boolean
}

function emptyCounts(): VoiceTranscriptCounts {
  return {
    userUtterances: 0,
    assistantUtterances: 0,
    suppressedUtterances: 0,
    toolCalls: 0,
    toolErrors: 0,
    interrupts: 0,
    errors: 0,
  }
}

function formatFileTimestamp(ms: number): string {
  return new Date(ms).toISOString().replace(/[:.]/g, '-')
}

function scrubString(value: string, secret: string | null, maxChars: number): string {
  const clean = redactSecret(value, secret)
  if (clean.length <= maxChars) return clean
  const omitted = clean.length - maxChars
  return `${clean.slice(0, maxChars)}… [truncated ${omitted} chars]`
}

function scrubUnknown(value: unknown, secret: string | null, depth = 0, maxStringChars = MAX_ARGS_STRING_CHARS): unknown {
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'number') {
    return value
  }
  if (typeof value === 'string') {
    return scrubString(value, secret, maxStringChars)
  }
  if (depth >= MAX_SCRUB_DEPTH) {
    return '[max depth]'
  }
  if (Array.isArray(value)) {
    const items = value.slice(0, MAX_SCRUB_ITEMS).map((item) => scrubUnknown(item, secret, depth + 1, maxStringChars))
    if (value.length > MAX_SCRUB_ITEMS) {
      items.push(`[+${value.length - MAX_SCRUB_ITEMS} more items]`)
    }
    return items
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    const out: Record<string, unknown> = {}
    for (const [key, val] of entries.slice(0, MAX_SCRUB_ITEMS)) {
      if (val !== undefined) {
        out[key] = scrubUnknown(val, secret, depth + 1, maxStringChars)
      }
    }
    if (entries.length > MAX_SCRUB_ITEMS) {
      out.__truncatedKeys = entries.length - MAX_SCRUB_ITEMS
    }
    return out
  }
  return scrubString(String(value), secret, maxStringChars)
}

function sanitizeSessionId(raw: string): string | null {
  const trimmed = raw.trim().replace(/\.jsonl$/i, '')
  if (!trimmed || trimmed.includes('..') || !/^[a-zA-Z0-9._-]+$/.test(trimmed)) return null
  return trimmed
}

function summarizeEvents(id: string, file: string, events: readonly VoiceTranscriptEvent[]): VoiceTranscriptSummary {
  const counts = emptyCounts()
  let startedAt = ''
  let endedAt: string | null = null
  let durationMs: number | null = null
  let model: string | null = null
  let voice: VoiceName | null = null
  let thinking: VoiceThinkingLevel | null = null
  let endReason: string | null = null
  let firstUserText: string | null = null
  let lastError: string | null = null

  for (const event of events) {
    if (!startedAt && typeof event.at === 'string') startedAt = event.at
    switch (event.type) {
      case 'session_start':
        startedAt = event.at
        model = event.model
        voice = isVoiceName(event.voice) ? event.voice : null
        thinking = isVoiceThinkingLevel(event.thinking) ? event.thinking : null
        break
      case 'transcript':
        if (event.suppressed) {
          counts.suppressedUtterances += 1
        } else if (event.role === 'user') {
          counts.userUtterances += 1
          if (firstUserText === null && event.text.trim()) {
            const trimmed = event.text.trim()
            firstUserText =
              trimmed.length > MAX_FIRST_USER_PREVIEW_CHARS
                ? `${trimmed.slice(0, MAX_FIRST_USER_PREVIEW_CHARS - 1)}…`
                : trimmed
          }
        } else {
          counts.assistantUtterances += 1
        }
        break
      case 'text_input':
        if (firstUserText === null && event.text.trim()) {
          const trimmed = event.text.trim()
          firstUserText =
            trimmed.length > MAX_FIRST_USER_PREVIEW_CHARS
              ? `${trimmed.slice(0, MAX_FIRST_USER_PREVIEW_CHARS - 1)}…`
              : trimmed
        }
        break
      case 'tool_call':
        counts.toolCalls += 1
        break
      case 'tool_result':
        if (event.status === 'error') {
          counts.toolErrors += 1
          lastError = event.error || event.summary || lastError
        }
        break
      case 'interrupt':
        counts.interrupts += 1
        break
      case 'error':
        counts.errors += 1
        lastError = event.message
        break
      case 'provider_close':
        if (event.code !== 1000 && event.code !== 1001) {
          lastError = event.reason ? `Close ${event.code}: ${event.reason}` : `Close ${event.code}`
        }
        break
      case 'session_end':
        endedAt = event.at
        durationMs = event.durationMs
        endReason = event.reason
        break
    }
  }

  return {
    id,
    file,
    startedAt: startedAt || new Date(0).toISOString(),
    endedAt,
    durationMs,
    model,
    voice,
    thinking,
    endReason,
    eventCount: events.length,
    counts,
    firstUserText,
    lastError,
  }
}

function parseJsonlFile(file: string): VoiceTranscriptEvent[] {
  let raw: string
  try {
    raw = readFileSync(file, 'utf8')
  } catch {
    return []
  }
  const events: VoiceTranscriptEvent[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      const parsed = JSON.parse(trimmed) as VoiceTranscriptEvent
      if (parsed && typeof parsed === 'object' && typeof parsed.type === 'string') {
        events.push(parsed)
      }
    } catch {
      // Ignore a truncated trailing line from an abrupt crash so the rest of the session stays inspectable.
    }
  }
  return events
}

/**
 * Append-only per-session Voice Mode transcript recorder for bug analysis.
 * Coalesces streaming ASR/TTS chunks into chronological utterances and flushes
 * immediately on every boundary (speaker switch, tool call, interrupt, turn end, error, close).
 */
export class VoiceTranscriptSession {
  readonly id: string
  readonly file: string
  readonly startedAtMs: number
  private readonly now: () => number
  private readonly log: (line: string) => void
  private secret: string | null = null
  private seq = 0
  private pending: PendingUtterance | null = null
  private counts: VoiceTranscriptCounts = emptyCounts()
  private lastPhaseKey: string | null = null
  private ended = false
  private fileInitialized = false
  private writeFailed = false

  constructor(
    id: string,
    file: string,
    startedAtMs: number,
    startInfo: VoiceTranscriptStartInfo,
    options: { now: () => number; log: (line: string) => void },
  ) {
    this.id = id
    this.file = file
    this.startedAtMs = startedAtMs
    this.now = options.now
    this.log = options.log

    this.writeEvent({
      type: 'session_start',
      sessionId: id,
      model: startInfo.model,
      voice: startInfo.voice,
      thinking: startInfo.thinking,
      hasPersonality: startInfo.hasPersonality,
      personalityChars: startInfo.personalityChars,
      ...(typeof startInfo.nativeBrowser === 'boolean' ? { nativeBrowser: startInfo.nativeBrowser } : {}),
      ...(typeof startInfo.toolCount === 'number' ? { toolCount: startInfo.toolCount } : {}),
      ...(startInfo.context ? { context: scrubUnknown(startInfo.context, null) as VoiceActiveContext } : {}),
    })
  }

  /** Registers the active session secret so every subsequent line scrubs it before writing. */
  setSecret(secret: string | null): void {
    this.secret = secret
  }

  recordReady(info: { setupMs: number; keySource: VoiceKeySource; toolCount: number }): void {
    if (this.ended) return
    this.flushTranscript()
    this.writeEvent({
      type: 'session_ready',
      setupMs: Math.max(0, Math.round(info.setupMs)),
      keySource: info.keySource,
      toolCount: info.toolCount,
    })
  }

  recordTranscriptChunk(role: 'user' | 'assistant', text: string, options?: { suppressed?: boolean }): void {
    if (this.ended || !text) return
    const suppressed = options?.suppressed === true
    const clean = redactSecret(text, this.secret)
    if (!clean) return
    const at = new Date(this.now()).toISOString()

    if (this.pending && this.pending.role === role && this.pending.suppressed === suppressed) {
      this.pending.text += clean
      this.pending.chunks += 1
      this.pending.endedAt = at
      return
    }

    this.flushTranscript()
    this.pending = {
      role,
      text: clean,
      chunks: 1,
      startedAt: at,
      endedAt: at,
      suppressed,
    }
  }

  flushTranscript(options?: { interrupted?: boolean; final?: boolean }): void {
    const current = this.pending
    if (!current) return
    this.pending = null

    if (current.suppressed) {
      this.counts.suppressedUtterances += 1
    } else if (current.role === 'user') {
      this.counts.userUtterances += 1
    } else {
      this.counts.assistantUtterances += 1
    }

    this.writeEvent({
      type: 'transcript',
      role: current.role,
      text: scrubString(current.text, this.secret, MAX_TEXT_CHARS),
      chunks: current.chunks,
      startedAt: current.startedAt,
      endedAt: current.endedAt,
      ...(options?.final ? { final: true } : {}),
      ...(options?.interrupted ? { interrupted: true } : {}),
      ...(current.suppressed ? { suppressed: true } : {}),
    })
  }

  recordTextInput(text: string): void {
    if (this.ended || !text.trim()) return
    this.flushTranscript()
    this.writeEvent({
      type: 'text_input',
      text: scrubString(text.trim(), this.secret, MAX_TEXT_CHARS),
    })
  }

  recordProactiveUpdate(count: number, text: string): void {
    if (this.ended) return
    this.flushTranscript()
    this.writeEvent({
      type: 'proactive_update',
      count,
      text: scrubString(text, this.secret, MAX_TEXT_CHARS),
    })
  }

  recordContextNote(info: { reviewId: string; placeKey: string; text: string }): void {
    if (this.ended) return
    this.flushTranscript()
    this.writeEvent({
      type: 'context_note',
      reviewId: info.reviewId,
      placeKey: info.placeKey,
      chars: info.text.length,
      preview: scrubString(info.text, this.secret, MAX_CONTEXT_NOTE_PREVIEW_CHARS),
    })
  }

  recordContextChange(context: VoiceActiveContext): void {
    if (this.ended) return
    this.writeEvent({
      type: 'context_change',
      context: scrubUnknown(context, this.secret) as VoiceActiveContext,
    })
  }

  recordToolCall(id: string, name: string, args: unknown): void {
    if (this.ended) return
    this.flushTranscript()
    this.counts.toolCalls += 1
    this.writeEvent({
      type: 'tool_call',
      id,
      name,
      args: scrubUnknown(args, this.secret),
    })
  }

  recordToolResult(info: {
    id: string
    name: string
    status: 'done' | 'error' | 'aborted' | 'cancelled'
    durationMs: number
    summary: string
    output?: unknown
    error?: string
    navigate?: Extract<VoiceHostEvent, { type: 'navigate' }>
  }): void {
    if (this.ended) return
    this.flushTranscript()
    if (info.status === 'error') this.counts.toolErrors += 1
    this.writeEvent({
      type: 'tool_result',
      id: info.id,
      name: info.name,
      status: info.status,
      durationMs: Math.max(0, Math.round(info.durationMs)),
      summary: scrubString(info.summary, this.secret, MAX_ARGS_STRING_CHARS),
      ...(info.output !== undefined ? { output: scrubUnknown(info.output, this.secret, 0, MAX_TOOL_OUTPUT_CHARS) } : {}),
      ...(info.error !== undefined ? { error: scrubString(info.error, this.secret, MAX_ARGS_STRING_CHARS) } : {}),
      ...(info.navigate ? { navigate: info.navigate } : {}),
    })
  }

  recordToolCancelled(source: 'provider' | 'user', ids: readonly string[]): void {
    if (this.ended || ids.length === 0) return
    this.flushTranscript()
    this.writeEvent({
      type: 'tool_cancelled',
      source,
      ids: [...ids],
    })
  }

  recordNavigate(event: Extract<VoiceHostEvent, { type: 'navigate' }>): void {
    if (this.ended) return
    this.writeEvent({
      type: 'navigate',
      ...(event.screen ? { screen: event.screen } : {}),
      ...(event.agentId ? { agentId: event.agentId } : {}),
      ...(event.reviewId ? { reviewId: event.reviewId } : {}),
      ...(event.action ? { action: event.action } : {}),
    })
  }

  recordReviewCursor(event: VoiceReviewCursorEvent): void {
    if (this.ended) return
    this.writeEvent({
      type: 'review_cursor',
      reviewId: event.reviewId,
      ...(event.delta !== undefined ? { delta: event.delta } : {}),
      ...(event.step !== undefined ? { step: event.step } : {}),
      ...(event.stepId !== undefined ? { stepId: event.stepId } : {}),
      ...(event.rawStep !== undefined ? { rawStep: event.rawStep } : {}),
      ...(event.node !== undefined ? { node: event.node } : {}),
      ...(event.showCode !== undefined ? { showCode: event.showCode } : {}),
      ...(event.wholeGraph !== undefined ? { wholeGraph: event.wholeGraph } : {}),
    })
  }

  recordInterrupt(source: VoiceInterruptSource, hadSpeaking: boolean, runningTools: number): void {
    if (this.ended) return
    this.flushTranscript({ interrupted: true })
    this.counts.interrupts += 1
    this.writeEvent({
      type: 'interrupt',
      source,
      hadSpeaking,
      runningTools,
    })
  }

  recordPause(paused: boolean): void {
    if (this.ended) return
    this.flushTranscript()
    this.writeEvent({
      type: 'pause',
      paused,
    })
  }

  recordPhase(phase: VoicePhase, detail?: string): void {
    if (this.ended) return
    const safeDetail = detail ? scrubString(detail, this.secret, MAX_ARGS_STRING_CHARS) : undefined
    const key = `${phase}:${safeDetail ?? ''}`
    if (key === this.lastPhaseKey) return
    this.lastPhaseKey = key
    this.writeEvent({
      type: 'phase',
      phase,
      ...(safeDetail ? { detail: safeDetail } : {}),
    })
  }

  recordTurnComplete(): void {
    if (this.ended) return
    this.flushTranscript({ final: true })
    this.writeEvent({ type: 'turn_complete' })
  }

  recordError(info: {
    code?: 'missing_key' | 'disabled' | 'provider' | 'network'
    message: string
    phase?: VoicePhase
  }): void {
    if (this.ended) return
    this.flushTranscript()
    this.counts.errors += 1
    this.writeEvent({
      type: 'error',
      ...(info.code ? { code: info.code } : {}),
      message: scrubString(info.message, this.secret, MAX_ARGS_STRING_CHARS),
      ...(info.phase ? { phase: info.phase } : {}),
    })
  }

  recordProviderClose(code: number, reason: string): void {
    if (this.ended) return
    this.flushTranscript()
    this.writeEvent({
      type: 'provider_close',
      code,
      reason: scrubString(reason, this.secret, MAX_ARGS_STRING_CHARS),
    })
  }

  end(reason: string): void {
    if (this.ended) return
    this.flushTranscript()
    this.ended = true
    const durationMs = Math.max(0, Math.round(this.now() - this.startedAtMs))
    this.writeEvent({
      type: 'session_end',
      reason: scrubString(reason, this.secret, MAX_ARGS_STRING_CHARS),
      durationMs,
      counts: { ...this.counts },
    })
  }

  private writeEvent(payload: TranscriptEventPayload): void {
    const nowMs = this.now()
    const event = {
      seq: ++this.seq,
      at: new Date(nowMs).toISOString(),
      tMs: Math.max(0, Math.round(nowMs - this.startedAtMs)),
      ...payload,
    } as VoiceTranscriptEvent
    try {
      appendFileSync(this.file, `${JSON.stringify(event)}\n`, { mode: 0o600 })
      if (!this.fileInitialized) {
        this.fileInitialized = true
        try {
          chmodSync(this.file, 0o600)
        } catch {
          // Ignore chmod errors on platforms that do not enforce POSIX modes.
        }
      }
    } catch (error) {
      if (!this.writeFailed) {
        this.writeFailed = true
        const msg = error instanceof Error ? error.message : String(error)
        this.log(`Voice transcript write failed (${this.file}): ${msg}`)
      }
    }
  }
}

/**
 * Owner-only (`0700` dir, `0600` files) host store for Voice Mode session transcripts
 * in `<dataRoot>/client/voice-transcripts/`. Keeps the newest `maxSessions` JSONL files.
 */
export class VoiceTranscriptStore {
  private readonly rootOf: () => string
  private readonly maxSessions: number
  private readonly now: () => number
  private readonly log: (line: string) => void

  constructor(root: string | (() => string), options: VoiceTranscriptStoreOptions = {}) {
    this.rootOf = typeof root === 'function' ? root : () => root
    this.maxSessions = Math.max(1, options.maxSessions ?? DEFAULT_MAX_SESSIONS)
    this.now = options.now ?? (() => Date.now())
    this.log = options.log ?? (() => {})
  }

  get directory(): string {
    return join(this.rootOf(), 'client', TRANSCRIPTS_FOLDER)
  }

  openSession(startInfo: VoiceTranscriptStartInfo): VoiceTranscriptSession {
    const dir = this.directory
    try {
      mkdirSync(dir, { recursive: true, mode: 0o700 })
      try {
        chmodSync(dir, 0o700)
      } catch {
        // Ignore chmod errors on platforms that do not enforce POSIX modes.
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error)
      this.log(`Voice transcript directory creation failed (${dir}): ${msg}`)
    }

    const startedAtMs = this.now()
    const suffix = randomBytes(4).toString('hex')
    const id = `${formatFileTimestamp(startedAtMs)}_${suffix}`
    const file = join(dir, `${id}.jsonl`)
    const session = new VoiceTranscriptSession(id, file, startedAtMs, startInfo, {
      now: this.now,
      log: this.log,
    })

    this.pruneOldSessions(dir, `${id}.jsonl`)
    return session
  }

  list(limit = 30): VoiceTranscriptList {
    const dir = this.directory
    const files = this.listFilenamesNewestFirst(dir)
    const cap = Math.max(1, Math.min(200, Math.floor(limit)))
    const sessions: VoiceTranscriptSummary[] = []
    for (const name of files.slice(0, cap)) {
      const id = name.replace(/\.jsonl$/i, '')
      const file = join(dir, name)
      const events = parseJsonlFile(file)
      sessions.push(summarizeEvents(id, file, events))
    }
    return { directory: dir, sessions }
  }

  read(rawId?: string): VoiceTranscriptDetail | null {
    const dir = this.directory
    let id: string | null = null
    if (typeof rawId === 'string' && rawId.trim()) {
      id = sanitizeSessionId(rawId)
      if (!id) return null
    } else {
      const latest = this.listFilenamesNewestFirst(dir)[0]
      if (!latest) return null
      id = latest.replace(/\.jsonl$/i, '')
    }

    const file = join(dir, `${id}.jsonl`)
    if (!existsSync(file)) return null
    const events = parseJsonlFile(file)
    return {
      summary: summarizeEvents(id, file, events),
      events,
    }
  }

  private listFilenamesNewestFirst(dir: string): string[] {
    if (!existsSync(dir)) return []
    try {
      return readdirSync(dir)
        .filter((name) => name.endsWith('.jsonl'))
        .sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
    } catch {
      return []
    }
  }

  private pruneOldSessions(dir: string, keepFilename: string): void {
    const files = this.listFilenamesNewestFirst(dir)
    if (files.length <= this.maxSessions) return
    for (const name of files.slice(this.maxSessions)) {
      if (name === keepFilename) continue
      try {
        unlinkSync(join(dir, name))
      } catch {
        // Ignore concurrent removals.
      }
    }
  }
}
