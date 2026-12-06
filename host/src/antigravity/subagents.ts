import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ActivityEntry } from '#shared/protocol/activity.ts'
import type { TeamsAgent, TeamsAgents, TeamsMessage } from '#shared/protocol/teams.ts'
import { normalizeAntigravityTool } from './stream.ts'

/**
 * Projects Antigravity CLI's native subagents (`invoke_subagent`, `swarm`) into Hobkin's existing
 * `snapshot.teamsAgents` layer (`046-teams-layer`), so `SubagentActivity.tsx` and `AgentNavigator` render them
 * with the exact same UI used for `pi-extended-teams`. Also emits `subagent_report` events on completion.
 *
 * Strictly read-only: tails `~/.gemini/antigravity-cli/brain/<conversationId>/.system_generated/logs/transcript.jsonl`
 * with bounded bytes (256 KiB) and mtime+size caching. Never mutates Antigravity state or claims custody in `jobChildren`.
 */

const MAX_TAIL_BYTES = 256 * 1024
const MAX_STEPS = 30
const MAX_MESSAGES = 20
const MAX_TASK_CHARS = 2000
const MAX_PROGRESS_CHARS = 200
const MAX_SUMMARY_CHARS = 240
const MAX_RUNS = 100
const POLL_MS = 2000

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()
const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max - 1)}…` : text)
const headline = (text: string): string => {
  const first = text
    .split('\n')
    .map((line) => line.replace(/^#+\s*/, '').trim())
    .find(Boolean)
  return first ? clip(first, MAX_SUMMARY_CHARS) : ''
}

function readTail(file: string, maxBytes = MAX_TAIL_BYTES): { text: string; size: number; mtimeMs: number } | null {
  let fd: number | undefined
  try {
    const stat = statSync(file)
    if (!stat.isFile()) return null
    const start = Math.max(0, stat.size - maxBytes)
    const length = stat.size - start
    if (length <= 0) return { text: '', size: stat.size, mtimeMs: stat.mtimeMs }
    fd = openSync(file, 'r')
    const buf = Buffer.allocUnsafe(length)
    let offset = 0
    while (offset < length) {
      const n = readSync(fd, buf, offset, length - offset, start + offset)
      if (!n) break
      offset += n
    }
    let text = buf.subarray(0, offset).toString('utf8')
    if (start > 0) {
      const nl = text.indexOf('\n')
      if (nl !== -1) text = text.slice(nl + 1)
    }
    return { text, size: stat.size, mtimeMs: stat.mtimeMs }
  } catch {
    return null
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd)
      } catch {
        // Ignored.
      }
    }
  }
}

export interface ParsedSubagentTranscript {
  model?: string
  tokens?: number
  phase?: string
  progress?: string
  steps: ActivityEntry[]
  messages: TeamsMessage[]
  done: boolean
  failed: boolean
  reportText: string
  endedAt?: number
}

/**
 * Parses an Antigravity child `transcript.jsonl` (produced under `~/.gemini/antigravity-cli/brain/<id>/.system_generated/logs/`)
 * into bounded `TeamsAgent` progress, steps, token count, messages, and completion report.
 */
export function parseAntigravityTranscript(raw: string, parentConversationId?: string | null): ParsedSubagentTranscript {
  const steps: ActivityEntry[] = []
  const stepsById = new Map<string, ActivityEntry>()
  const messages: TeamsMessage[] = []
  let model: string | undefined
  let tokens: number | undefined
  let phase: string | undefined
  let progress: string | undefined
  let done = false
  let failed = false
  let reportText = ''
  let endedAt: number | undefined

  const pushStep = (entry: ActivityEntry) => {
    steps.push(entry)
    stepsById.set(entry.id, entry)
    if (steps.length > MAX_STEPS) {
      const removed = steps.shift()
      if (removed) stepsById.delete(removed.id)
    }
  }

  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    let rec: unknown
    try {
      rec = JSON.parse(trimmed)
    } catch {
      continue
    }
    if (!isRecord(rec)) continue

    const type = textOf(rec.type)
    const status = textOf(rec.status)
    const createdAt = typeof rec.created_at === 'string' ? Date.parse(rec.created_at) : Number.NaN
    const at = Number.isFinite(createdAt) ? createdAt : undefined

    if (type === 'PLANNER_RESPONSE') {
      const recModel = textOf(rec.model)
      if (recModel) model = recModel

      const inTok = typeof rec.input_tokens === 'number' ? rec.input_tokens : 0
      const cacheTok = typeof rec.cache_read_tokens === 'number' ? rec.cache_read_tokens : 0
      const outTok = typeof rec.output_tokens === 'number' ? rec.output_tokens : 0
      if (inTok + cacheTok + outTok > 0) tokens = inTok + cacheTok + outTok

      const content = textOf(rec.content).trim()
      const thinking = textOf(rec.thinking).trim()
      if (content) {
        progress = clip(oneLine(content), MAX_PROGRESS_CHARS)
        pushStep({
          id: `msg-${rec.step_index ?? steps.length}`,
          kind: 'assistant',
          text: clip(content, 2000),
          ...(at !== undefined ? { at } : {}),
        })
      } else if (thinking) {
        phase = 'thinking'
      }

      const calls = Array.isArray(rec.tool_calls) ? rec.tool_calls.filter(isRecord) : []
      for (const call of calls) {
        const callId = textOf(call.id) || `call-${rec.step_index ?? steps.length}-${steps.length}`
        const rawName = textOf(call.name) || 'tool'
        const rawArgs = isRecord(call.args) ? call.args : {}
        const normalized = normalizeAntigravityTool(rawName, rawArgs)
        phase = normalized.name

        if (rawName === 'send_message') {
          const recipient = textOf(rawArgs.Recipient)
          const msg = textOf(rawArgs.Message).trim()
          if (msg) {
            messages.push({ by: 'agent', text: clip(msg, 2000), ...(at !== undefined ? { at } : {}) })
            if (messages.length > MAX_MESSAGES) messages.shift()
          }
          if (!parentConversationId || recipient === parentConversationId) {
            done = true
            if (msg) reportText = msg
            if (at !== undefined) endedAt = at
          }
          continue
        }

        pushStep({
          id: `tool:${callId}`,
          kind: 'tool',
          name: normalized.name,
          state: 'completed',
          input: JSON.stringify(normalized.args),
          ...(at !== undefined ? { at } : {}),
        })
      }

      if (calls.length === 0 && content && status === 'DONE') {
        done = true
        if (!reportText) reportText = content
        if (at !== undefined) endedAt = at
      }
      if (status === 'ERROR' || status === 'FAILED') {
        failed = true
        done = true
        if (at !== undefined) endedAt = at
      }
    } else if (type === 'GENERIC' || type === 'TOOL_RESULT') {
      const callId = textOf(rec.tool_call_id)
      const output = textOf(rec.content) || textOf(rec.output)
      if (callId) {
        const step = stepsById.get(`tool:${callId}`)
        if (step) {
          step.output = clip(output, 2000)
          if (status === 'ERROR' || status === 'FAILED') step.state = 'failed'
        }
      }
    }
  }

  return { model, tokens, phase, progress, steps, messages, done, failed, reportText, endedAt }
}

/** Extracts `{ conversationId, transcriptPath }` from an `invoke_subagent` tool output string/object. */
export function extractSubagentOutput(
  rawOutput: unknown,
  brainDir: string,
): { conversationId: string | null; transcriptPath: string | null } {
  const tryObject = (obj: Record<string, unknown>) => {
    const conversationId = textOf(obj.conversationId) || textOf(obj.conversation_id) || null
    const logUri = textOf(obj.logAbsoluteUri) || textOf(obj.log_absolute_uri)
    let transcriptPath: string | null = null
    if (logUri) {
      try {
        transcriptPath = logUri.startsWith('file://') ? fileURLToPath(logUri) : logUri
      } catch {
        transcriptPath = null
      }
    }
    if (!transcriptPath && conversationId) {
      transcriptPath = join(brainDir, conversationId, '.system_generated', 'logs', 'transcript.jsonl')
    }
    return { conversationId, transcriptPath }
  }

  if (isRecord(rawOutput)) {
    const direct = tryObject(rawOutput)
    if (direct.conversationId || direct.transcriptPath) return direct
    if (typeof rawOutput.output === 'string') return extractSubagentOutput(rawOutput.output, brainDir)
    if (typeof rawOutput.result === 'string') return extractSubagentOutput(rawOutput.result, brainDir)
  }

  if (typeof rawOutput === 'string') {
    const trimmed = rawOutput.trim()
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (isRecord(parsed)) return tryObject(parsed)
    } catch {
      // Fall through to regex extraction.
    }
    const uriMatch = /file:\/\/[^\s"'}]+transcript\.jsonl/.exec(trimmed)
    const idMatch = /"conversationId"\s*:\s*"([^"]+)"/.exec(trimmed) ?? UUID_PATTERN.exec(trimmed)
    const conversationId = idMatch?.[1] ?? idMatch?.[0] ?? null
    let transcriptPath: string | null = null
    if (uriMatch) {
      try {
        transcriptPath = fileURLToPath(uriMatch[0])
      } catch {
        transcriptPath = null
      }
    }
    if (!transcriptPath && conversationId) {
      transcriptPath = join(brainDir, conversationId, '.system_generated', 'logs', 'transcript.jsonl')
    }
    return { conversationId, transcriptPath }
  }

  return { conversationId: null, transcriptPath: null }
}

interface TrackedAgent {
  runId: string
  toolCallId: string
  parentSessionId: string | null
  conversationId: string | null
  transcriptPath: string | null
  lastStatKey: string | null
  reported: boolean
  onReport?: (event: Record<string, unknown>) => void
  agent: TeamsAgent
}

export interface AntigravitySubagentsOptions {
  brainDir?: string
  pollMs?: number
  onChange?: () => void
  now?: () => number
}

/**
 * Tracks live and recently finished Antigravity subagents (`invoke_subagent`, `swarm`), polling their
 * child `transcript.jsonl` files read-only and merging them into `snapshot.teamsAgents` by `runId`.
 */
export class AntigravitySubagents {
  private readonly brainDir: string
  private readonly pollMs: number
  private readonly onChange?: () => void
  private readonly now: () => number
  private readonly byRun = new Map<string, Map<string, TrackedAgent>>()
  private timer: NodeJS.Timeout | null = null
  private version = 0
  private cached: { from: unknown; version: number; merged: TeamsAgents } | null = null

  constructor({
    brainDir = join(homedir(), '.gemini', 'antigravity-cli', 'brain'),
    pollMs = POLL_MS,
    onChange,
    now = Date.now,
  }: AntigravitySubagentsOptions = {}) {
    this.brainDir = brainDir
    this.pollMs = pollMs
    this.onChange = onChange
    this.now = now
  }

  private touch(): void {
    this.version++
    this.onChange?.()
  }

  private ensureRun(runId: string): Map<string, TrackedAgent> {
    let map = this.byRun.get(runId)
    if (!map) {
      map = new Map()
      this.byRun.set(runId, map)
      for (const oldest of this.byRun.keys()) {
        if (this.byRun.size <= MAX_RUNS) break
        if (oldest !== runId) this.byRun.delete(oldest)
      }
    }
    return map
  }

  /** Observes a tool call start/update/end from an Antigravity run. */
  observeTool(
    runId: string,
    parentSessionId: string | null,
    update: {
      toolCallId: string
      rawName: string
      rawArgs?: Record<string, unknown>
      rawOutput?: unknown
      status?: string
    },
    onReport?: (event: Record<string, unknown>) => void,
  ): void {
    const { toolCallId, rawName, rawArgs = {}, rawOutput, status } = update
    if (!runId || !toolCallId) return

    if (rawName === 'invoke_subagent') {
      this.observeInvokeSubagent(runId, parentSessionId, toolCallId, rawArgs, rawOutput, status, onReport)
      return
    }
    if (rawName === 'swarm') {
      this.observeSwarm(runId, parentSessionId, toolCallId, rawArgs, status, onReport)
    }
  }

  private observeInvokeSubagent(
    runId: string,
    parentSessionId: string | null,
    toolCallId: string,
    rawArgs: Record<string, unknown>,
    rawOutput: unknown,
    status: string | undefined,
    onReport?: (event: Record<string, unknown>) => void,
  ): void {
    const runMap = this.ensureRun(runId)
    let tracked = runMap.get(toolCallId)
    const nowMs = this.now()

    if (!tracked) {
      const role = textOf(rawArgs.Role).trim()
      const typeName = textOf(rawArgs.TypeName).trim()
      const prompt = clip(textOf(rawArgs.Prompt).trim(), MAX_TASK_CHARS)
      const model = textOf(rawArgs.Model).trim()
      const name = role || typeName || 'Subagent'
      tracked = {
        runId,
        toolCallId,
        parentSessionId,
        conversationId: null,
        transcriptPath: null,
        lastStatKey: null,
        reported: false,
        onReport,
        agent: {
          key: toolCallId,
          name,
          task: prompt,
          ...(typeName ? { modelSlot: typeName } : {}),
          ...(model && model !== 'inherit' ? { model } : {}),
          state: 'running',
          phase: 'starting',
          startedAt: nowMs,
          from: 'antigravity',
          messages: prompt ? [{ by: 'run', text: prompt, at: nowMs }] : [],
        },
      }
      runMap.set(toolCallId, tracked)
      this.touch()
    } else if (onReport && !tracked.onReport) {
      tracked.onReport = onReport
    }

    if (status === 'failed' || status === 'cancelled') {
      if (tracked.agent.state === 'running' || tracked.agent.state === 'queued') {
        tracked.agent = { ...tracked.agent, state: 'failed', endedAt: nowMs }
        this.emitReport(tracked, false, typeof rawOutput === 'string' ? rawOutput : 'Subagent failed.')
        this.touch()
      }
      return
    }

    if (rawOutput !== undefined) {
      const { conversationId, transcriptPath } = extractSubagentOutput(rawOutput, this.brainDir)
      if (conversationId && !tracked.conversationId) tracked.conversationId = conversationId
      if (transcriptPath && !tracked.transcriptPath) tracked.transcriptPath = transcriptPath
      if (tracked.transcriptPath) {
        this.pollOne(tracked)
        this.ensurePolling()
      }
    }
  }

  private observeSwarm(
    runId: string,
    parentSessionId: string | null,
    toolCallId: string,
    rawArgs: Record<string, unknown>,
    status: string | undefined,
    onReport?: (event: Record<string, unknown>) => void,
  ): void {
    const action = textOf(rawArgs.action)
    const runMap = this.ensureRun(runId)
    const nowMs = this.now()

    if (action === 'add') {
      const baseName = textOf(rawArgs.name).trim() || 'worker'
      const brief = clip(textOf(rawArgs.brief).trim(), MAX_TASK_CHARS)
      const model = textOf(rawArgs.model).trim()
      const tasks = Array.isArray(rawArgs.tasks) ? rawArgs.tasks.filter((t): t is string => typeof t === 'string') : null
      const count = typeof rawArgs.n === 'number' && rawArgs.n > 1 ? Math.min(16, Math.floor(rawArgs.n)) : 1
      const names = tasks && tasks.length > 0
        ? tasks.map((_, i) => `${baseName}-${i + 1}`)
        : count > 1
          ? Array.from({ length: count }, (_, i) => `${baseName}-${i + 1}`)
          : [baseName]

      let changed = false
      for (const [idx, workerName] of names.entries()) {
        const key = `swarm:${workerName}`
        if (runMap.has(key)) continue
        const slice = tasks?.[idx]
        const task = slice ? clip(`${slice}\n\n${brief}`.trim(), MAX_TASK_CHARS) : brief
        runMap.set(key, {
          runId,
          toolCallId: `${toolCallId}:${workerName}`,
          parentSessionId,
          conversationId: null,
          transcriptPath: null,
          lastStatKey: null,
          reported: false,
          onReport,
          agent: {
            key,
            name: workerName,
            task,
            group: 'swarm',
            ...(model ? { model } : {}),
            state: status === 'failed' ? 'failed' : 'running',
            startedAt: nowMs,
            from: 'antigravity',
            messages: task ? [{ by: 'run', text: task, at: nowMs }] : [],
          },
        })
        changed = true
      }
      if (changed) this.touch()
    } else if (action === 'kill') {
      const name = textOf(rawArgs.name).trim()
      const tracked = runMap.get(`swarm:${name}`)
      if (tracked && (tracked.agent.state === 'running' || tracked.agent.state === 'queued')) {
        tracked.agent = { ...tracked.agent, state: 'done', endedAt: nowMs }
        this.touch()
      }
    }
  }

  /** Marks any still-running subagents of a finished run as settled (`done` after a final poll, or `unknown`). */
  finishRun(runId: string): void {
    const runMap = this.byRun.get(runId)
    if (!runMap) return
    let changed = false
    for (const tracked of runMap.values()) {
      if (tracked.transcriptPath) this.pollOne(tracked)
      if (tracked.agent.state === 'running' || tracked.agent.state === 'queued') {
        tracked.agent = { ...tracked.agent, state: 'done', endedAt: tracked.agent.endedAt ?? this.now() }
        changed = true
      }
    }
    if (changed) this.touch()
    this.stopPollingIfIdle()
  }

  /** Polls all active subagents with known transcript files. Exposed for deterministic unit tests. */
  pollNow(): void {
    let anyChanged = false
    for (const runMap of this.byRun.values()) {
      for (const tracked of runMap.values()) {
        if (tracked.agent.state !== 'running' && tracked.agent.state !== 'queued') continue
        if (this.pollOne(tracked)) anyChanged = true
      }
    }
    if (anyChanged) this.touch()
    this.stopPollingIfIdle()
  }

  private pollOne(tracked: TrackedAgent): boolean {
    const file = tracked.transcriptPath
    if (!file || !existsSync(file)) return false
    let statKey: string
    try {
      const stat = statSync(file)
      statKey = `${stat.size}:${stat.mtimeMs}`
    } catch {
      return false
    }
    if (statKey === tracked.lastStatKey) return false
    const tail = readTail(file)
    if (!tail) return false
    tracked.lastStatKey = `${tail.size}:${tail.mtimeMs}`

    const parsed = parseAntigravityTranscript(tail.text, tracked.parentSessionId)
    const prev = tracked.agent
    const nextState = parsed.failed ? 'failed' : parsed.done ? 'done' : prev.state
    const initialMessages = prev.messages?.slice(0, 1) ?? []
    const combinedMessages = [...initialMessages, ...parsed.messages].slice(-MAX_MESSAGES)

    const next: TeamsAgent = {
      ...prev,
      ...(parsed.model ? { model: parsed.model } : {}),
      ...(parsed.tokens !== undefined ? { tokens: parsed.tokens } : {}),
      ...(parsed.phase ? { phase: parsed.phase } : {}),
      ...(parsed.progress ? { progress: parsed.progress } : {}),
      state: nextState,
      ...(parsed.done ? { endedAt: parsed.endedAt ?? prev.endedAt ?? this.now() } : {}),
      ...(parsed.reportText ? { summary: headline(parsed.reportText) } : {}),
      ...(parsed.steps.length ? { steps: parsed.steps } : {}),
      ...(combinedMessages.length ? { messages: combinedMessages } : {}),
    }

    tracked.agent = next
    if (parsed.done && !tracked.reported) {
      this.emitReport(tracked, !parsed.failed, parsed.reportText)
    }
    return true
  }

  private emitReport(tracked: TrackedAgent, ok: boolean, reportText: string): void {
    tracked.reported = true
    if (!tracked.onReport) return
    const elapsedMs = tracked.agent.startedAt ? Math.max(0, (tracked.agent.endedAt ?? this.now()) - tracked.agent.startedAt) : undefined
    try {
      tracked.onReport({
        type: 'subagent_report',
        toolCallId: tracked.toolCallId,
        name: tracked.agent.name,
        ok,
        summary: headline(reportText),
        text: reportText,
        ...(elapsedMs !== undefined ? { elapsedMs } : {}),
        ...(tracked.agent.tokens !== undefined ? { tokens: tracked.agent.tokens } : {}),
      })
    } catch {
      // Never break polling on UI listener error.
    }
  }

  private ensurePolling(): void {
    if (this.timer) return
    this.timer = setInterval(() => this.pollNow(), this.pollMs)
    this.timer.unref()
  }

  private stopPollingIfIdle(): void {
    if (!this.timer) return
    for (const runMap of this.byRun.values()) {
      for (const tracked of runMap.values()) {
        if ((tracked.agent.state === 'running' || tracked.agent.state === 'queued') && tracked.transcriptPath) {
          return
        }
      }
    }
    clearInterval(this.timer)
    this.timer = null
  }

  /** Merges tracked Antigravity subagents into `snapshot.teamsAgents` by `runId`, preserving any Pi teams rows. */
  merge<Snapshot extends object>(snapshot: Snapshot): Snapshot {
    if (this.byRun.size === 0) return snapshot
    const existing = (snapshot as { teamsAgents?: TeamsAgents }).teamsAgents
    if (this.cached && this.cached.from === existing && this.cached.version === this.version) {
      return { ...snapshot, teamsAgents: this.cached.merged }
    }

    const merged: Record<string, readonly TeamsAgent[]> = existing ? { ...existing } : {}
    for (const [runId, runMap] of this.byRun.entries()) {
      if (runMap.size === 0) continue
      const ours = [...runMap.values()].map((t) => t.agent)
      merged[runId] = merged[runId]?.length ? [...merged[runId]!, ...ours] : ours
    }
    this.cached = { from: existing, version: this.version, merged }
    return { ...snapshot, teamsAgents: merged }
  }

  /** Snapshot of tracked subagents for a single run (used in tests). */
  forRun(runId: string): TeamsAgent[] {
    const map = this.byRun.get(runId)
    return map ? [...map.values()].map((t) => t.agent) : []
  }

  close(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }
}
