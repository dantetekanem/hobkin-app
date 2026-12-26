import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ActivityEntry } from '#shared/protocol/activity.ts'
import type { TeamsAgent, TeamsAgents, TeamsMessage } from '#shared/protocol/teams.ts'
import { formatAntigravityToolOutput, normalizeAntigravityTool } from './stream.ts'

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

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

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
      // A resumed child can have an earlier final answer in the same tail.
      done = false
      failed = false
      reportText = ''
      endedAt = undefined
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
          if (msg && (!parentConversationId || recipient === parentConversationId)) {
            progress = clip(oneLine(msg), MAX_PROGRESS_CHARS)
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
        reportText = content
        if (at !== undefined) endedAt = at
      }
      if (status === 'ERROR' || status === 'FAILED' || status === 'CANCELLED') {
        reportText = content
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

const TOOL_ERROR = Symbol('tool error')

/** ACP can wrap either JSON or text in output/result, or put it in content instead. */
function resultValue(value: unknown): unknown {
  for (let depth = 0; depth < 5; depth++) {
    if (typeof value === 'string') {
      const text = value.trim()
      try { value = JSON.parse(text) } catch { return text }
    } else if (isRecord(value)) {
      if (value.error || value.isError || value.success === false || value.ok === false ||
          value.status === 'failed' || value.status === 'cancelled') return TOOL_ERROR
      if (value.partial || value.truncated || value.nextPageToken || value.hasMore) return null
      if (value.conversationId || value.conversation_id || value.logAbsoluteUri || value.log_absolute_uri || value.results || value.subagents) return value
      if (value.output === undefined && value.result === undefined) return value
      value = value.output ?? value.result
    } else break
  }
  return value
}

function toolOutput(raw: unknown, content: unknown): unknown {
  const result = resultValue(raw)
  if (result === null && raw != null) return null
  const metadataOnly = isRecord(result) && Object.keys(result).every(key => key === 'metadata' || key === '_meta')
  if (result != null && result !== '' && !metadataOnly) return result
  return resultValue(formatAntigravityToolOutput('', undefined, content, false).text)
}

/** Use a child identity, not an arbitrary UUID mentioned in a tool's prose. */
export function extractSubagentOutput(
  rawOutput: unknown,
  brainDir: string,
): { conversationId: string | null; transcriptPath: string | null } {
  const output = resultValue(rawOutput)
  const record = isRecord(output) ? output : {}
  const text = textOf(output)
  const uri = textOf(record.logAbsoluteUri ?? record.log_absolute_uri) || /file:\/\/[^\s"'}]+transcript\.jsonl/.exec(text)?.[0]
  let id = textOf(record.conversationId ?? record.conversation_id) ||
    /["']?conversation[ _]?id["']?\s*[:=]\s*["']?([\w-]+)/i.exec(text)?.[1] ||
    (UUID_PATTERN.test(text) ? text : '')
  if (!id && uri) {
    try {
      const path = uri.startsWith('file://') ? fileURLToPath(uri) : uri
      id = /\/([\w-]+)\/\.system_generated\/logs\/transcript\.jsonl$/.exec(path)?.[1] ?? ''
    } catch { /* Malformed URI. */ }
  }
  if (!/^[\w-]+$/.test(id)) return { conversationId: null, transcriptPath: null }
  return { conversationId: id, transcriptPath: join(brainDir, id, '.system_generated', 'logs', 'transcript.jsonl') }
}

/** The parent log has no ACP call IDs. It stores JSON-encoded arguments, clipping each at 2 KiB. */
function launchKey(parent: string, args: Record<string, unknown>, native: boolean): string | null {
  const role = textOf(args.Role) || textOf(args.TypeName)
  const prompt = textOf(args.Prompt)
  if (!role || !prompt) return null
  const encoded = (value: string) => {
    if (native) return value
    const bytes = Buffer.from(JSON.stringify(value))
    return bytes.length <= 2048 ? bytes.toString() : `${bytes.toString('utf8', 0, 2048)}\n<truncated ${bytes.length - 2048} bytes>`
  }
  return JSON.stringify([parent, encoded(role), encoded(prompt)])
}

/** Only a native creation receipt at the expected result step can name a child. */
function createdChild(content: string): string | null {
  const match = /^(?:Created At: [^\n]+\nCompleted At: [^\n]+\n)?Created the following subagent:\s*(\{[\s\S]*?\})(?:\n|$)/.exec(content)
  if (!match) return null
  let receipt: unknown
  try { receipt = JSON.parse(match[1]) } catch { return null }
  const id = isRecord(receipt) ? textOf(receipt.conversationId) : ''
  return UUID_PATTERN.test(id) ? id : null
}

interface HelperCall {
  name: string
  parent: string | null
  args: Record<string, unknown>
  targets: TrackedAgent[]
}

interface TrackedRun {
  rows: Map<string, TrackedAgent>
  // A null receipt consumes duplicate terminal deltas without retaining prompts or targets.
  calls: Map<string, HelperCall | null>
  // Native receipts and empty ACP completions can arrive in either order. Never reuse a match.
  nativeSteps: Map<string, string>
  launches: Map<string, TrackedAgent | string | null>
}

const active = (row: TrackedAgent) => row.agent.state === 'running' || row.agent.state === 'queued'

/** Return only rows the result actually covers, from the roster at request time. */
function stoppedRows(call: HelperCall, output: unknown): TrackedAgent[] {
  const { args, targets } = call
  const action = textOf(args.Action ?? args.action)
  const record = isRecord(output) ? output : {}
  if (action === 'list' && call.name === 'manage_subagents') {
    // Partial, malformed and filtered listings cannot prove an individual child disappeared.
    const rows = Array.isArray(output) ? output : record.subagents
    return Array.isArray(rows) && !rows.length && Object.keys(args).every(key => key === 'Action' || key === 'action') ? targets : []
  }
  if (action !== 'kill' && action !== 'kill_all') return []
  const receipt = /^Successfully killed (\d+) subagent\(s\) and their descendants\.(?:\nKilled roles: [^\n]*)?$/.exec(textOf(output))
  const count = receipt ? Number(receipt[1]) : undefined
  const confirmed = count !== undefined ? count > 0 : record.success === true || record.ok === true
  if (call.name === 'swarm') {
    return confirmed ? targets.filter(row => row.agent.name === args.name) : []
  }
  if (action === 'kill_all' && output === 'No active subagents to kill.') return targets
  if (!confirmed) return []
  if (action === 'kill_all') return targets
  const ids = args.ConversationIds ?? args.conversationIds ?? args.conversation_ids
  if (!Array.isArray(ids) || !ids.every(id => typeof id === 'string' && id)) return []
  const requested = new Set(ids)
  if (count !== undefined && count !== requested.size) return []
  return targets.filter(row => row.conversationId && requested.has(row.conversationId))
}

interface TrackedAgent {
  launched: boolean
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
  private readonly byRun = new Map<string, TrackedRun>()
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

  private ensureRun(runId: string): TrackedRun {
    let map = this.byRun.get(runId)
    if (!map) {
      map = { rows: new Map(), calls: new Map(), nativeSteps: new Map(), launches: new Map() }
      this.byRun.set(runId, map)
      for (const oldest of this.byRun.keys()) {
        if (this.byRun.size <= MAX_RUNS) break
        if (oldest !== runId) this.byRun.delete(oldest)
      }
    }
    return map
  }

  /** Correlate only this turn's native tool results, not prose, roster order or stale launches. */
  observeParentStep(runId: string, parent: string, step: Record<string, unknown>): void {
    const index = step.step_index
    if (step.source !== 'MODEL' || step.status !== 'DONE' || typeof index !== 'number' || !Number.isSafeInteger(index)) return
    if (step.type === 'PLANNER_RESPONSE' && Array.isArray(step.tool_calls)) {
      // The CLI writes one result per call, including unrelated tools in the same planner response.
      for (const [i, call] of step.tool_calls.entries()) {
        if (!isRecord(call) || call.name !== 'invoke_subagent' || !isRecord(call.args)) continue
        const key = launchKey(parent, call.args, true)
        if (key) this.ensureRun(runId).nativeSteps.set(`${parent}:${index + i + 1}`, key)
      }
      return
    }
    const run = this.byRun.get(runId)
    if (!run || step.type !== 'GENERIC') return
    const slot = `${parent}:${index}`
    const key = run.nativeSteps.get(slot)
    if (!key) return
    run.nativeSteps.delete(slot)
    const child = createdChild(textOf(step.content))
    if (!child || child === parent) return
    const waiting = run.launches.get(key)
    run.launches.set(key, waiting === undefined ? child : null)
    if (waiting && typeof waiting !== 'string' && active(waiting) && !waiting.conversationId) {
      if (this.followChild(waiting, child)) this.touch()
    }
  }

  /** Observes a tool call start/update/end from an Antigravity run. */
  observeTool(
    runId: string,
    parentSessionId: string | null,
    update: {
      toolCallId: string
      rawName?: string
      title?: string
      content?: unknown
      rawArgs?: Record<string, unknown>
      rawOutput?: unknown
      status?: string
    },
    onReport?: (event: Record<string, unknown>) => void,
  ): void {
    const { toolCallId } = update
    if (!runId || !toolCallId) return
    const prior = this.byRun.get(runId)?.calls.get(toolCallId)
    if (prior === null || (prior && (prior.parent !== parentSessionId || (update.rawName && prior.name !== update.rawName)))) return
    const name = prior?.name || update.rawName || update.title
    if (name !== 'invoke_subagent' && name !== 'swarm' && name !== 'manage_subagents') return

    const run = this.ensureRun(runId)
    const args = { ...prior?.args, ...update.rawArgs }
    const control = name === 'manage_subagents' || (name === 'swarm' && args.action !== 'add')
    const call: HelperCall = {
      name, parent: parentSessionId, args,
      targets: prior?.targets ?? (control ? [...run.rows.values()].filter(row =>
        row.parentSessionId === parentSessionId && active(row) && row.launched &&
        (name === 'swarm') === (row.agent.group === 'swarm')) : []),
    }
    const output = toolOutput(update.rawOutput, update.content)
    const status = update.status === 'completed' && output === TOOL_ERROR ? 'failed' : update.status
    const terminal = status === 'failed' || status === 'cancelled' || status === 'completed'
    run.calls.set(toolCallId, terminal ? null : call)
    if (name === 'invoke_subagent') {
      const specs = Array.isArray(args.Subagents) ? args.Subagents.filter(isRecord) : []
      const children = specs.length ? specs : [args]
      const results = isRecord(output) ? output.results ?? output : output
      const receipts = Array.isArray(results) ? results : [results]
      let changed = false
      for (const [index, spec] of children.entries()) {
        // The first child keeps the provisional row even when args arrive in a later delta.
        const key = index === 0 ? toolCallId : `${toolCallId}:${index}`
        const receipt = receipts.length === children.length ? receipts[index] : undefined
        if (this.observeInvokeSubagent(run, parentSessionId, key, spec, receipt, status, onReport)) changed = true
      }
      if (changed) this.touch()
    } else if (name === 'swarm' && args.action === 'add') {
      this.observeSwarm(run.rows, parentSessionId, toolCallId, args, status, onReport)
    } else if (status === 'completed') {
      this.settle(stoppedRows(call, output))
    }
  }

  private observeInvokeSubagent(
    run: TrackedRun,
    parentSessionId: string | null,
    toolCallId: string,
    rawArgs: Record<string, unknown>,
    rawOutput: unknown,
    status: string | undefined,
    onReport?: (event: Record<string, unknown>) => void,
  ): boolean {
    const runMap = run.rows
    let tracked = runMap.get(toolCallId)
    if (tracked && (!active(tracked) || tracked.parentSessionId !== parentSessionId)) return false
    let changed = false
    const nowMs = this.now()

    if (!tracked || (!tracked.launched && tracked.agent.name === 'Subagent' && (rawArgs.Role || rawArgs.TypeName))) {
      changed = true
      const role = textOf(rawArgs.Role).trim()
      const typeName = textOf(rawArgs.TypeName).trim()
      const prompt = clip(textOf(rawArgs.Prompt).trim(), MAX_TASK_CHARS)
      const model = textOf(rawArgs.Model).trim()
      const name = role || typeName || 'Subagent'
      tracked = {
        launched: false,
        toolCallId,
        parentSessionId,
        conversationId: null,
        transcriptPath: null,
        lastStatKey: null,
        reported: false,
        onReport: tracked?.onReport ?? onReport,
        agent: {
          key: toolCallId,
          name,
          task: prompt,
          ...(typeName ? { modelSlot: typeName } : {}),
          ...(model && model !== 'inherit' ? { model } : {}),
          state: 'running',
          phase: 'starting',
          startedAt: tracked?.agent.startedAt ?? nowMs,
          from: 'antigravity',
          messages: prompt ? [{ by: 'run', text: prompt, at: nowMs }] : [],
        },
      }
      runMap.set(toolCallId, tracked)
    } else if (onReport && !tracked.onReport) {
      tracked.onReport = onReport
    }

    const terminal = status === 'completed' || status === 'failed' || status === 'cancelled'
    const key = terminal && parentSessionId ? launchKey(parentSessionId, rawArgs, false) : null
    const waiting = key ? run.launches.get(key) : undefined
    if (key) run.launches.set(key, null)
    if (status === 'failed' || status === 'cancelled') {
      tracked.agent = { ...tracked.agent, state: 'failed', endedAt: nowMs }
      this.emitReport(tracked, false, textOf(rawOutput) || 'Subagent failed.')
      return true
    }

    // The tool returns when the child starts. Only the child's own transcript can report success.
    if (status === 'completed') tracked.launched = true
    const fallback = typeof waiting === 'string' ? waiting : undefined
    if (this.followChild(tracked, rawOutput, fallback)) changed = true
    if (!tracked.conversationId && key && waiting === undefined) run.launches.set(key, tracked)
    return changed
  }

  private followChild(tracked: TrackedAgent, output: unknown, fallback?: string): boolean {
    if (!tracked.transcriptPath) {
      let child = output ? extractSubagentOutput(output, this.brainDir) : undefined
      if (!child?.conversationId && fallback) child = extractSubagentOutput(fallback, this.brainDir)
      if (!child?.conversationId || child.conversationId === tracked.parentSessionId) return false
      tracked.conversationId = child.conversationId
      tracked.transcriptPath = child.transcriptPath
    }
    tracked.launched = true
    const changed = this.pollOne(tracked)
    if (active(tracked)) this.ensurePolling()
    return changed
  }

  private observeSwarm(
    runMap: Map<string, TrackedAgent>,
    parentSessionId: string | null,
    toolCallId: string,
    rawArgs: Record<string, unknown>,
    status: string | undefined,
    onReport?: (event: Record<string, unknown>) => void,
  ): void {
    const nowMs = this.now()
    const failed = status === 'failed' || status === 'cancelled'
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
      const previous = runMap.get(key)
      if (previous) {
        if (previous.toolCallId === `${toolCallId}:${workerName}` && active(previous)) {
          if (status === 'completed') previous.launched = true
          if (failed) {
            previous.agent = { ...previous.agent, state: 'failed', endedAt: nowMs }
            changed = true
          }
        }
        continue
      }
      const slice = tasks?.[idx]
      const task = slice ? clip(`${slice}\n\n${brief}`.trim(), MAX_TASK_CHARS) : brief
      runMap.set(key, {
        launched: status === 'completed',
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
          state: failed ? 'failed' : 'running',
          ...(failed ? { endedAt: nowMs } : {}),
          startedAt: nowMs,
          from: 'antigravity',
          messages: task ? [{ by: 'run', text: task, at: nowMs }] : [],
        },
      })
      changed = true
    }
    if (changed) this.touch()
  }

  /** Read any last report before retiring a stopped or unobserved child. Never invent success. */
  private settle(rows: Iterable<TrackedAgent>): void {
    let changed = false
    for (const tracked of rows) {
      if (!active(tracked)) continue
      this.pollOne(tracked)
      if (active(tracked)) tracked.agent = { ...tracked.agent, state: 'unknown', endedAt: this.now() }
      changed = true
    }
    if (changed) {
      this.touch()
      this.stopPollingIfIdle()
    }
  }

  finishRun(runId: string): void {
    const run = this.byRun.get(runId)
    if (!run) return
    run.calls.clear()
    run.nativeSteps.clear()
    run.launches.clear()
    this.settle(run.rows.values())
  }

  /** Polls all active subagents with known transcript files. Exposed for deterministic unit tests. */
  pollNow(): void {
    let anyChanged = false
    for (const runMap of this.byRun.values()) {
      for (const tracked of runMap.rows.values()) {
        if (!active(tracked)) continue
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
    const initialMessages = prev.messages?.filter(message => message.by === 'run') ?? []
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
      for (const tracked of runMap.rows.values()) {
        if (active(tracked) && tracked.transcriptPath) {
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
      if (runMap.rows.size === 0) continue
      const ours = [...runMap.rows.values()].map((t) => t.agent)
      merged[runId] = merged[runId]?.length ? [...merged[runId]!, ...ours] : ours
    }
    this.cached = { from: existing, version: this.version, merged }
    return { ...snapshot, teamsAgents: merged }
  }

  /** Snapshot of tracked subagents for a single run (used in tests). */
  forRun(runId: string): TeamsAgent[] {
    const map = this.byRun.get(runId)
    return map ? [...map.rows.values()].map((t) => t.agent) : []
  }

  close(): void {
    if (this.timer) {
      clearInterval(this.timer)
      this.timer = null
    }
  }
}
