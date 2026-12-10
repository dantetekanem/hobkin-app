import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { appendFile, chmod, mkdir, readdir, unlink } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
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

const DEFAULT_MAX_SESSIONS = 50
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
  /** Maximum number of session JSONL files retained on disk (default 50). */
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

function scrubValue(value: unknown, secret: string | null, depth = 0, maxStringChars = MAX_ARGS_STRING_CHARS): unknown {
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
    const items = value.slice(0, MAX_SCRUB_ITEMS).map((item) => scrubValue(item, secret, depth + 1, maxStringChars))
    if (value.length > MAX_SCRUB_ITEMS) {
      items.push(`[+${value.length - MAX_SCRUB_ITEMS} more items]`)
    }
    return items
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    const out: Record<string, unknown> = Object.create(null)
    for (const [key, val] of entries.slice(0, MAX_SCRUB_ITEMS)) {
      if (val !== undefined) {
        out[scrubString(key, secret, MAX_ARGS_STRING_CHARS)] = /authorization|token|apikey|secret|password|bearer|cookie|credential/i.test(key.replace(/[_-]/g, ''))
          ? '[redacted]'
          : scrubValue(val, secret, depth + 1, maxStringChars)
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
  private writes = Promise.resolve()
  private readonly pendingEvents = new Map<number, VoiceTranscriptEvent>()
  private readonly onEnd?: () => void
  private writeFailed = false

  constructor(
    id: string,
    file: string,
    startedAtMs: number,
    startInfo: VoiceTranscriptStartInfo,
    options: { now: () => number; log: (line: string) => void; onEnd?: () => void },
  ) {
    this.id = id
    this.file = file
    this.startedAtMs = startedAtMs
    this.now = options.now
    this.onEnd = options.onEnd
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
      ...(startInfo.context ? { context: scrubValue(startInfo.context, null) as VoiceActiveContext } : {}),
    })
  }

  /** Registers the active session secret so every subsequent line scrubs it before writing. */
  setSecret(secret: string | null): void {
    if (this.secret && this.secret !== secret) this.flushTranscript()
    this.secret = secret
    if (secret) {
      for (const [seq, event] of this.pendingEvents) {
        this.pendingEvents.set(seq, scrubValue(event, secret, -1, MAX_TEXT_CHARS + 64) as VoiceTranscriptEvent)
      }
    }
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
    const at = new Date(this.now()).toISOString()

    if (this.pending && this.pending.role === role && this.pending.suppressed === suppressed) {
      this.pending.text += text
      this.pending.chunks += 1
      this.pending.endedAt = at
      return
    }

    this.flushTranscript()
    this.pending = {
      role,
      text,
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

  recordProactiveUpdate(count: number, text: string, kind?: 'agent' | 'companion' | 'system'): void {
    if (this.ended) return
    this.flushTranscript()
    this.writeEvent({
      type: 'proactive_update',
      ...(kind ? { kind } : {}),
      count,
      text: scrubString(text, this.secret, MAX_TEXT_CHARS),
    })
  }

  recordCompanionDelivery(info: { id: string; status: 'done' | 'error' | 'timeout' | 'cancelled'; text: string; durationMs?: number }): void {
    if (this.ended) return
    this.flushTranscript()
    this.writeEvent({ type: 'companion_delivery', ...info, text: scrubString(info.text, this.secret, MAX_TEXT_CHARS) })
  }

  recordSessionReconnect(info: { attempt: number; reason: string; resumed: boolean }): void {
    if (this.ended) return
    this.flushTranscript()
    this.writeEvent({ type: 'session_reconnect', ...info })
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
      context: scrubValue(context, this.secret) as VoiceActiveContext,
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
      args: scrubValue(args, this.secret),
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
      ...(info.output !== undefined ? { output: scrubValue(info.output, this.secret, 0, MAX_TOOL_OUTPUT_CHARS) } : {}),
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
      ...(event.actionId ? { actionId: event.actionId } : {}),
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
    this.onEnd?.()
  }

  /** Commit any pending utterance immediately, then drain the resulting disk writes. */
  flush(): Promise<void> {
    this.flushTranscript()
    return this.writes
  }

  /** Reads are explicit inspection requests, never part of audio/event recording. */
  readEvents(): VoiceTranscriptEvent[] {
    const events = parseJsonlFile(this.file)
    const lastSeq = events.at(-1)?.seq ?? 0
    for (const event of this.pendingEvents.values()) if (event.seq > lastSeq) events.push(structuredClone(event))
    return events
  }

  private writeEvent(payload: TranscriptEventPayload): void {
    if (this.writeFailed) return
    const nowMs = this.now()
    const seq = ++this.seq
    // In addition to bounded tool payloads, scrub every metadata string, including IDs, model and context.
    const event = scrubValue({
      seq, at: new Date(nowMs).toISOString(), tMs: Math.max(0, Math.round(nowMs - this.startedAtMs)), ...payload,
    }, this.secret, -1, MAX_TEXT_CHARS + 64) as VoiceTranscriptEvent
    this.pendingEvents.set(seq, event)
    this.writes = this.writes.then(async () => {
      if (this.writeFailed) return
      if (seq === 1) {
        const directory = dirname(this.file)
        await mkdir(directory, { recursive: true, mode: 0o700 })
        await chmod(directory, 0o700)
      }
      const line = redactSecret(JSON.stringify(this.pendingEvents.get(seq)!), this.secret, 'jsonl')
      await appendFile(this.file, `${line}\n`, { mode: 0o600, flag: seq === 1 ? 'ax' : 'a' })
      if (seq === 1) await chmod(this.file, 0o600)
    }).catch(() => {
      this.writeFailed = true
      this.log('Voice transcript could not be written.')
    }).finally(() => this.pendingEvents.delete(seq))
  }
}

/** New recordings live only in voice-sessions; earlier recordings remain available for inspection. */
export class VoiceTranscriptStore {
  private readonly rootOf: () => string
  private readonly maxSessions: number
  private readonly now: () => number
  private readonly log: (line: string) => void
  private readonly active = new Map<string, VoiceTranscriptSession>()
  private maintenance = Promise.resolve()

  constructor(root: string | (() => string), options: VoiceTranscriptStoreOptions = {}) {
    this.rootOf = typeof root === 'function' ? root : () => root
    this.maxSessions = Math.max(1, options.maxSessions ?? DEFAULT_MAX_SESSIONS)
    this.now = options.now ?? (() => Date.now())
    this.log = (line) => {
      try { options.log?.(line) } catch { /* Diagnostics must not break voice recording. */ }
    }
  }

  get directory(): string {
    return join(this.rootOf(), 'voice-sessions')
  }

  private get legacyDirectory(): string {
    return join(this.rootOf(), 'client', 'voice-transcripts')
  }

  openSession(startInfo: VoiceTranscriptStartInfo): VoiceTranscriptSession {
    const dir = this.directory
    const startedAtMs = this.now()
    const id = `${formatFileTimestamp(startedAtMs)}_${randomBytes(4).toString('hex')}`
    const file = join(dir, `${id}.jsonl`)
    const session = new VoiceTranscriptSession(id, file, startedAtMs, startInfo, {
      now: this.now, log: this.log,
      onEnd: () => {
        const finished = session.flush().then(() => { this.active.delete(file) })
        this.schedulePrune(dir, finished)
      },
    })
    this.active.set(file, session)
    this.schedulePrune(dir, session.flush())
    return session
  }

  async flush(): Promise<void> {
    await Promise.all([this.maintenance, ...Array.from(this.active.values(), (session) => session.flush())])
  }

  list(limit = 30): VoiceTranscriptList {
    const cap = Math.max(1, Math.min(200, Math.floor(limit)))
    const sessions = this.filesNewestFirst().slice(0, cap).map((file) => this.readFile(file).summary)
    return { directory: this.directory, sessions }
  }

  read(rawId?: string): VoiceTranscriptDetail | null {
    if (!rawId?.trim()) {
      const file = this.filesNewestFirst()[0]
      return file ? this.readFile(file) : null
    }
    const id = sanitizeSessionId(rawId)
    if (!id) return null
    for (const dir of [this.directory, this.legacyDirectory]) {
      const file = join(dir, `${id}.jsonl`)
      if (this.active.has(file) || existsSync(file)) return this.readFile(file)
    }
    return null
  }

  private readFile(file: string): VoiceTranscriptDetail {
    const events = this.active.get(file)?.readEvents() ?? parseJsonlFile(file)
    return { summary: summarizeEvents(basename(file, '.jsonl'), file, events), events }
  }

  private filesNewestFirst(): string[] {
    const current = this.directory
    const files = new Map<string, string>()
    for (const dir of [this.legacyDirectory, current]) {
      try {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (entry.isFile() && entry.name.endsWith('.jsonl')) files.set(entry.name, join(dir, entry.name))
        }
      } catch { /* First launch, or unreadable directory. */ }
    }
    for (const file of this.active.keys()) if (dirname(file) === current) files.set(basename(file), file)
    return [...files.keys()].sort().reverse().map((name) => files.get(name)!)
  }

  private schedulePrune(dir: string, after: Promise<void>): void {
    this.maintenance = Promise.all([this.maintenance, after]).then(() => this.pruneOldSessions(dir))
      .catch(() => { this.log('Voice transcript retention could not be applied.') })
  }

  private async pruneOldSessions(dir: string): Promise<void> {
    const names = (await readdir(dir, { withFileTypes: true }))
      .filter((entry) => entry.isFile() && entry.name.endsWith('.jsonl')).map((entry) => entry.name).sort().reverse()
    for (const name of names.slice(this.maxSessions)) {
      const file = join(dir, name)
      if (!this.active.has(file)) await unlink(file)
    }
  }
}
