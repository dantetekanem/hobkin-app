import type { ChildProcess, spawn } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync, watch, type FSWatcher } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import type { ImageContent } from 'hobkin/src/cli/application.mjs'
import { recordEvent } from 'hobkin/src/cli/events.mjs'
import { quotaSignal, type QuotaSignal } from 'hobkin/src/cli/quota-signal.mjs'
import { ANTIGRAVITY_ACP_MODE, type AntigravitySettings } from '#shared/protocol/antigravity.ts'
import type { AgentContext } from '#shared/protocol/context.ts'
import type { EarlierReply } from '#shared/protocol/hobkins.ts'
import { ANTIGRAVITY_PREFIX, normalizeAntigravityModel } from '#shared/tiers/antigravity.ts'
import type { SendHow } from '../claude-code/harness.ts'
import type { PiEvent, SessionLine } from '../claude-code/stream.ts'
import type { TurnContext } from '../claude-code/timing.ts'
import type { Ask } from '../questions.ts'
import { AcpClient, type KeptAcpSessions } from './acp-client.ts'
import { allowBookkeepingEditOnce, answerAcpElicitation, answerAcpPermission, autoApproveAcpPermission } from './asking.ts'
import type { AntigravityCommands } from './commands.ts'
import type { AntigravityMcpBridge } from './mcp-bridge.ts'
import { attachmentBytes, INLINE_ATTACHMENTS_FULL, INLINE_MEDIA_CHECKPOINT_AT, INLINE_MEDIA_LIMIT, isInlineMediaError, MEDIA_HISTORY_FULL, retainedInlineMedia } from './media-budget.ts'
import { AcpPromptTurn } from './prompt-turn.ts'
import type { ReportAntigravityBinding } from './runs.ts'
import { AntigravityStream, userReceipt } from './stream.ts'
import type { AntigravitySubagents } from './subagents.ts'
import { antigravityTurnTiming, type AntigravityTurnFacts, type AntigravityTurnTiming } from './timing.ts'

/**
 * Runs one Hobkin agent turn on Antigravity CLI (`agy acp`, Agent Client Protocol v1 over stdio JSON-RPC).
 *
 * Key invariants (`092-antigravity-cli`):
 * - Durable Hobkins run bypassed (`--dangerously-skip-permissions`), reuse their warm `agy acp` process
 *   via `KeptAcpSessions` between turns, and fall back to `session/resume` across restarts.
 * - `_meta.antigravity.systemPrompt.append` is sent ONLY on fresh `session/new`, NEVER mutated on
 *   `session/resume` or reused warm sessions, preserving prompt-cache prefixes so turns are never rebilled.
 * - Writes valid `parentId`-chained Pi v3 JSONL into `request.sessionFile` so finished turns restore cleanly
 *   and Work accounts token usage accurately.
 */

export interface AntigravityHarnessRequest {
  id: string
  cwd: string
  prompt: string
  images?: ImageContent[]
  sessionFile: string
  /** Session ID returned by an earlier turn of a durable Hobkin. */
  resume?: string
  /** Tool-free Conference Room turn. Antigravity ACP lacks a no-tools mode, so conference turns fail closed. */
  conferenceTurn?: boolean
  quotaSession?: string
  quotaModel?: string
  effort?: string
  tier?: string
  purpose?: string
  scheduleId?: string
  signal?: AbortSignal
}

export interface AntigravityChild {
  closed: Promise<{ code: number | null; signal: string | null }>
  force(): void
  terminate(): void
  changeBinding(change: { model?: string; effort?: string }): Promise<{ model: string; effort: string | null }>
}

export type AntigravitySent = { disposition: 'queued'; unsent?: string[] } | { steering: string[]; followUp: string[] }

export interface AntigravityHarnessOptions {
  onEvent?: (event: Record<string, unknown>) => void
  onReady?: (send: (message: string | undefined, images?: ImageContent[], how?: SendHow, assertCurrent?: () => void) => Promise<AntigravitySent>) => void
  onControl?: (child: AntigravityChild) => void
  metricsRoot?: string
  /** Runtime authority for this live run's exact bookkeeping files. */
  canWriteBookkeepingFile?: (path: unknown) => boolean
  turn?: TurnContext
}

type Signal = 'SIGTERM' | 'SIGKILL'

export interface AntigravityRunSetup {
  /** Exact Hobkin run ID (`run.id`, e.g. `hobkin.<id>.1`) for `snapshot.teamsAgents` subagent projection. */
  runId?: string
  onBinding?: ReportAntigravityBinding
  agy: string
  settings: AntigravitySettings
  title: string
  directions: string
  ask: Ask
  /** Whether this turn belongs to a durable Hobkin (eligible for warm ACP session pooling). */
  durable?: boolean
  /** Warm ACP session pool for durable Hobkins. */
  kept?: KeptAcpSessions
  /** Subagent tracker projecting `invoke_subagent` / `swarm` into `snapshot.teamsAgents`. */
  subagents?: AntigravitySubagents
  /** Slash command cache passively seeded from `available_commands_update`. */
  commands?: AntigravityCommands
  /** Optional MCP bridge exposing Hobkin's drop-in integration tools (e.g. `browser_run`). */
  mcp?: AntigravityMcpBridge
  /** Override `~/.gemini/antigravity-cli/brain` (for tests watching `CHECKPOINT` compaction records). */
  brainDir?: string
  spawnProcess?: typeof spawn
  env?: NodeJS.ProcessEnv
  signalGroup?: (child: ChildProcess, signal: Signal) => void
  stopMs?: number
  killMs?: number
  forceGraceMs?: number
  askRetryMs?: number
  askGiveUpMs?: number
}

export interface AntigravityHarnessResult {
  id: string
  harness: 'antigravity'
  status: 'completed' | 'failed' | 'interrupted'
  text: string
  cost: null
  model: string
  effort: string | undefined
  sessionId: string | null
  freshSession: true
  tokens?: number
  context?: AgentContext
  earlierReplies?: EarlierReply[]
  error?: string
  quota?: QuotaSignal
  performance?: Omit<AntigravityTurnFacts, 'steps'>
}

// agy can finish an ACP prompt normally with only this native notice. Do not classify ordinary replies by keyword.
const QUOTA_WARNING = /^(?:\d\d?:\d\d:\d\d [AP]M\s+)?(?:⚠️?\s*)?(Individual quota reached\. Please upgrade your subscription to increase your limits\.(?: Resets in [\d dhms]+\.)?)$/i
const MAX_ERROR = 2000
const REPO_BIN_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'node_modules', '.bin')

/**
 * Ensures the `hobkin` CLI binary and Bun runtime are resolvable from Antigravity's shell (`run_command`)
 * even when `hobkin` is not installed globally on the user's `PATH`. Appended at the end so any user-installed
 * `hobkin` takes precedence.
 */
function withHobkinOnPath(env: NodeJS.ProcessEnv | undefined): NodeJS.ProcessEnv | undefined {
  const base = env ?? process.env
  const parts = (base.PATH ?? '').split(delimiter).filter(Boolean)
  const extra: string[] = []
  const clientBinDir = join(base.HOBKIN_HOME || join(homedir(), '.hobkin'), 'client', 'bin')
  if (existsSync(join(clientBinDir, 'hobkin')) && !parts.includes(clientBinDir)) extra.push(clientBinDir)
  if (existsSync(join(REPO_BIN_DIR, 'hobkin')) && !parts.includes(REPO_BIN_DIR)) extra.push(REPO_BIN_DIR)
  const runtimeDir = dirname(process.execPath)
  if (runtimeDir && existsSync(join(runtimeDir, 'bun')) && !parts.includes(runtimeDir)) extra.push(runtimeDir)
  if (extra.length === 0) return env
  return { ...base, PATH: [...parts, ...extra].join(delimiter) }
}
const EFFORTS = new Map([
  ['off', 'low'],
  ['minimal', 'low'],
  ['low', 'low'],
  ['medium', 'medium'],
  ['high', 'high'],
  ['xhigh', 'xhigh'],
  ['max', 'max'],
])
const COMPACT_PROMPT = /^\/compact(?:\s|$)/
const RECOVER_MEDIA = /^\/recover-media(?:\s|$)/
const STEER_GUIDANCE = readFileSync(new URL('./prompts/steer.md', import.meta.url), 'utf8').trim()

const clean = (value: unknown) => stripVTControlCharacters(String(value ?? '')).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')

const levelOf = (effort: AntigravitySettings['effort'], request: AntigravityHarnessRequest): string | undefined =>
  effort === 'tier' ? EFFORTS.get(request.effort ?? '') : effort

function acpArguments(settings: AntigravitySettings, conference = false): string[] {
  return [
    'acp',
    ...(!conference && settings.permissions === 'all' ? ['--dangerously-skip-permissions'] : []),
    ...(conference || settings.sandbox ? ['--sandbox'] : []),
  ]
}

interface SessionTail {
  hasHeader: boolean
  lastParentId: string | null
  mediaBlock?: { sessionId: string; checkpoint: number }
}

/** Reads the append point and the last confirmed media failure from Hobkin's display transcript. */
function readExistingSessionTail(file: string): SessionTail {
  if (!file) return { hasHeader: false, lastParentId: null }
  try {
    const stat = statSync(file)
    if (!stat.isFile() || stat.size === 0) return { hasHeader: false, lastParentId: null }
    const text = readFileSync(file, 'utf8')
    const tail: SessionTail = { hasHeader: false, lastParentId: null }
    for (const line of text.split('\n')) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        const parsed: unknown = JSON.parse(trimmed)
        if (!isRecord(parsed)) continue
        if (parsed.type === 'session') tail.hasHeader = true
        if (typeof parsed.id === 'string' && parsed.type !== 'session') tail.lastParentId = parsed.id
        if (isRecord(parsed.message) && parsed.message.role === 'assistant' && parsed.message.stopReason === 'error') {
          const block = parsed.message.antigravityMediaBlock
          if (isRecord(block) && typeof block.sessionId === 'string' && typeof block.checkpoint === 'number') {
            tail.mediaBlock = { sessionId: block.sessionId, checkpoint: block.checkpoint }
          }
        }
      } catch {
        // Ignore truncated trailing line.
      }
    }
    return tail
  } catch {
    return { hasHeader: false, lastParentId: null }
  }
}

function sessionWriter(file: string): (lines: SessionLine[]) => void {
  let made = false
  return (lines) => {
    if (!lines.length || !file) return
    try {
      if (!made) mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      made = true
      appendFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(''), { mode: 0o600 })
    } catch {
      // Session write failures never crash the turn.
    }
  }
}

function buildPromptBlocks(text: string, images: readonly ImageContent[] = []): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = []
  if (text || images.length === 0) blocks.push({ type: 'text', text })
  for (const img of images) {
    blocks.push({ type: 'image', data: img.data, mimeType: img.mimeType })
  }
  return blocks
}

/** Extracts current model & thought_level from ACP `session/new`, `session/resume`, or `set_config_option` responses. */
function readConfigValues(payload: Record<string, unknown>): { model: string | null; effort: string | null } {
  let model: string | null = null
  let effort: string | null = null
  const modelsObj = isRecord(payload.models) ? payload.models : null
  if (typeof modelsObj?.currentModelId === 'string' && modelsObj.currentModelId) {
    model = modelsObj.currentModelId
  }
  const opts = Array.isArray(payload.configOptions) ? payload.configOptions.filter(isRecord) : []
  for (const opt of opts) {
    if (opt.id === 'model' && typeof opt.currentValue === 'string' && opt.currentValue) model = opt.currentValue
    if (opt.id === 'thought_level' && typeof opt.currentValue === 'string' && opt.currentValue) effort = opt.currentValue
  }
  return { model: model ? normalizeAntigravityModel(model) : null, effort }
}

const NOTE_PREFIX = /^(\[hobkin-note:[0-9a-f-]{36}\])/i
const CHECKPOINT_POLL_MS = 1500
const STEER_POLL_MS = 250

/** Stable substring used to recognize a prompt or steered message in Antigravity's `transcript.jsonl`. */
export function steerMarker(text: string): string {
  const note = text.match(NOTE_PREFIX)
  if (note) return note[1]!
  return text.trim().slice(0, 120)
}

/** Whether a `USER_INPUT` record's content in `transcript.jsonl` corresponds to `marker`. */
export function matchesTranscriptUserInput(content: string, marker: string): boolean {
  if (!marker) return true
  return content.includes(marker)
}

interface TranscriptWatch {
  stop(): void
  /** True once `transcript.jsonl` has been observed on disk for this session. */
  readonly present: boolean
  /** Scans `transcript.jsonl` synchronously for newly appended checkpoints or admitted user inputs. */
  poll(): void
  /** Uses a shorter fallback poll interval while steered messages wait for admission. */
  setFast(fast: boolean): void
}

/**
 * Watches `~/.gemini/antigravity-cli/brain/<sessionId>/.system_generated/logs/transcript.jsonl` for
 * `CHECKPOINT` compaction records and `USER_INPUT` steer admissions so compaction indicators and mid-turn
 * delivery receipts reflect when Antigravity actually processes them.
 */
function watchTranscript(
  brainDir: string,
  sessionId: string,
  callbacks: {
    onCompactingStart: () => void
    onCompactingDone: () => void
    onUserInput: (content: string) => void
    onLaunchStep: (step: Record<string, unknown>) => void
  },
): TranscriptWatch {
  const file = join(brainDir, sessionId, '.system_generated', 'logs', 'transcript.jsonl')
  let present = false
  let seenSize = -1
  let launchCursor = 0
  let fast = false
  let stopped = false
  let watcher: FSWatcher | null = null
  let timer: NodeJS.Timeout | null = null
  const seenDone = new Set<number>()
  const seenActive = new Set<number>()
  const seenUserSteps = new Set<number>()

  const attachWatcher = () => {
    if (stopped || watcher || !existsSync(file)) return
    try {
      watcher = watch(file, () => scan())
      watcher.on('error', () => {
        watcher?.close()
        watcher = null
      })
      watcher.unref?.()
    } catch {
      watcher = null
    }
  }

  // Snapshot existing checkpoints and user inputs on resume so historical entries never re-trigger.
  try {
    if (existsSync(file)) {
      present = true
      const content = readFileSync(file, 'utf8')
      seenSize = Buffer.byteLength(content)
      // A resumed session may contain identical launches from previous turns.
      launchCursor = content.length
      for (const line of content.split('\n')) {
        if (!line.includes('"CHECKPOINT"') && !line.includes('"USER_INPUT"')) continue
        try {
          const rec = JSON.parse(line) as Record<string, unknown>
          if (rec.type === 'CHECKPOINT' && typeof rec.step_index === 'number') {
            seenDone.add(rec.step_index)
            seenActive.add(rec.step_index)
          } else if (rec.type === 'USER_INPUT' && typeof rec.step_index === 'number') {
            seenUserSteps.add(rec.step_index)
          }
        } catch {
          // Ignored.
        }
      }
      attachWatcher()
    }
  } catch {
    // File not created yet.
  }

  const scan = () => {
    if (stopped) return
    try {
      const stat = statSync(file)
      present = true
      attachWatcher()
      if (seenSize >= 0 && stat.size <= seenSize) return
      const content = readFileSync(file, 'utf8')
      seenSize = Buffer.byteLength(content)
      // Reuse the parent read. Only new launch records need decoding; retry a torn last line on growth.
      for (const line of content.slice(launchCursor).split('\n')) {
        if (line.includes('"invoke_subagent"') || line.includes('Created the following subagent:')) {
          let step: unknown
          try { step = JSON.parse(line) } catch { continue }
          if (isRecord(step)) callbacks.onLaunchStep(step)
        }
      }
      launchCursor = content.lastIndexOf('\n') + 1
      for (const line of content.split('\n')) {
        if (!line.includes('"CHECKPOINT"') && !line.includes('"USER_INPUT"')) continue
        let rec: unknown
        try {
          rec = JSON.parse(line)
        } catch {
          continue
        }
        if (!isRecord(rec) || typeof rec.step_index !== 'number') continue
        const idx = rec.step_index
        if (rec.type === 'CHECKPOINT') {
          if (rec.status === 'DONE') {
            if (!seenDone.has(idx)) {
              seenDone.add(idx)
              callbacks.onCompactingDone()
            }
          } else if (!seenActive.has(idx)) {
            seenActive.add(idx)
            callbacks.onCompactingStart()
          }
        } else if (rec.type === 'USER_INPUT' && !seenUserSteps.has(idx)) {
          seenUserSteps.add(idx)
          callbacks.onUserInput(textOf(rec.content))
        }
      }
    } catch {
      // Transcript not ready yet.
    }
  }

  const scheduleTimer = () => {
    if (stopped) return
    if (timer) clearInterval(timer)
    timer = setInterval(scan, fast ? STEER_POLL_MS : CHECKPOINT_POLL_MS)
    timer.unref()
  }
  scheduleTimer()

  return {
    get present() {
      return present
    },
    poll: scan,
    setFast(next: boolean) {
      if (fast === next || stopped) return
      fast = next
      scheduleTimer()
    },
    stop() {
      if (stopped) return
      stopped = true
      if (timer) clearInterval(timer)
      timer = null
      watcher?.close()
      watcher = null
    },
  }
}

function timed(result: AntigravityHarnessResult, timing: AntigravityTurnTiming, root: string | undefined): AntigravityHarnessResult {
  try {
    const facts = timing.facts()
    if (!facts) return result
    if (root) recordEvent(root, 'run_performance', facts)
    const { steps: _steps, ...performance } = facts
    return { ...result, performance }
  } catch {
    return result
  }
}

export async function runAntigravityHarness(
  request: AntigravityHarnessRequest,
  options: AntigravityHarnessOptions = {},
  setup: AntigravityRunSetup,
): Promise<AntigravityHarnessResult> {
  const { settings } = setup
  const timing = antigravityTurnTiming({
    runId: request.id,
    purpose: request.purpose,
    scheduleId: request.scheduleId,
    model: settings.model === 'default' ? null : settings.model,
    effort: levelOf(settings.effort, request) ?? null,
    turn: options.turn,
  })
  return timed(await runTurn(request, options, setup, timing), timing, options.metricsRoot)
}

async function runTurn(
  request: AntigravityHarnessRequest,
  options: AntigravityHarnessOptions,
  setup: AntigravityRunSetup,
  timing: AntigravityTurnTiming,
): Promise<AntigravityHarnessResult> {
  const { onEvent = () => {}, onReady = () => {}, onControl = () => {} } = options
  const { settings, stopMs = 2000, killMs = 4000, forceGraceMs = 1000 } = setup
  const runId = setup.runId ?? request.id
  const desiredEffort = levelOf(settings.effort, request)

  const requestedModel = request.quotaSession && request.quotaModel ? request.quotaModel : normalizeAntigravityModel(settings.model)
  const result: AntigravityHarnessResult = {
    id: request.id,
    harness: 'antigravity',
    status: 'failed',
    text: '',
    cost: null,
    model: `${ANTIGRAVITY_PREFIX}${requestedModel}`,
    effort: desiredEffort ?? request.effort,
    sessionId: request.resume ?? null,
    freshSession: true,
  }

  if (request.signal?.aborted) {
    return { ...result, status: 'interrupted', error: 'Cancelled before dispatch.' }
  }

  // Antigravity ACP (`agy acp`) has no `--no-tools` mode; fail closed before touching warm sessions, MCP, or spawning.
  if (request.conferenceTurn === true) {
    return {
      ...result,
      status: 'failed',
      error: 'Antigravity CLI cannot run tool-free Conference Room turns because agy acp lacks a no-tools mode.',
    }
  }

  if (request.quotaSession !== undefined && (!request.resume || request.resume !== request.quotaSession || RECOVER_MEDIA.test(request.prompt.trimStart()))) {
    return { ...result, error: 'The original Antigravity session is required.' }
  }
  let recoveryPrompt: string | null = null
  let recoveryDispatched = false
  const words = request.prompt.trimStart()
  if (RECOVER_MEDIA.test(words)) {
    if (!setup.durable || !request.resume) {
      return { ...result, error: '/recover-media is only for an existing Antigravity conversation.' }
    }
    recoveryPrompt = words.slice('/recover-media'.length).trimStart()
    if (!recoveryPrompt.trim() || recoveryPrompt.startsWith('/')) {
      return { ...result, error: 'Send /recover-media followed by a new plain-text request. Earlier turns stay in this chat but will not be replayed.' }
    }
    if (attachmentBytes(request.images) > INLINE_MEDIA_LIMIT) return { ...result, error: INLINE_ATTACHMENTS_FULL }
    // Evict only this chat's idle client. Its native session and transcript stay on disk.
    setup.kept?.close(request.sessionFile)
  }

  // Prepare per-session MCP bridge for Hobkin's drop-in integration tools (e.g. `browser_run`).
  const mcpPrep = setup.mcp
    ? await setup.mcp.prepare({ agent: setup.durable ? 'durable' : 'runs', id: runId }).catch(() => ({
        servers: [],
        key: 'none',
        release: () => {},
      }))
    : { servers: [], key: 'none', release: () => {} }

  const tail = readExistingSessionTail(request.sessionFile)
  const stream = new AntigravityStream({
    cwd: request.cwd,
    auto: true,
    hasHeader: tail.hasHeader,
    lastParentId: tail.lastParentId,
  })
  const writeSession = sessionWriter(request.sessionFile)
  const emit = (events: PiEvent[]) => {
    for (const event of events) {
      try {
        onEvent(event)
      } catch {
        // Drawing errors must never fail the run.
      }
    }
  }

  // Try reusing a warm `agy acp` process for durable Hobkins (0 spawn latency + warm prompt cache!).
  const kept = recoveryPrompt === null && setup.durable && request.resume && setup.kept
    ? setup.kept.take(request.sessionFile, {
        sessionId: request.resume,
        cwd: request.cwd,
        permissions: settings.permissions,
        sandbox: settings.sandbox,
        mcpKey: mcpPrep.key,
      })
    : null

  let client: AcpClient
  let reused = false
  let sessionId: string | null = null
  let currentModel: string | null = kept?.model ?? (requestedModel === 'default' ? null : requestedModel)
  let currentEffort: string | null = kept?.effort ?? desiredEffort ?? null
  let knownWindow: number | null = kept?.window ?? null

  if (kept) {
    // Release the freshly allocated token since we're reusing the warm session's existing MCP scope.
    mcpPrep.release()
    client = kept.client
    reused = true
    sessionId = kept.sessionId
    timing.spawned(sessionId)
  } else {
    try {
      client = new AcpClient({
        agy: setup.agy,
        args: acpArguments(settings),
        cwd: request.cwd,
        env: withHobkinOnPath(setup.env),
        spawnProcess: setup.spawnProcess,
        signalGroup: setup.signalGroup,
      })
    } catch (error) {
      mcpPrep.release()
      return { ...result, error: `Antigravity CLI could not start: ${clean((error as Error | null)?.message ?? error)}` }
    }
    if (client.child.pid === undefined) {
      await client.closed
      mcpPrep.release()
      const why = (client.spawnError as NodeJS.ErrnoException | null)?.code === 'ENOENT'
        ? (existsSync(request.cwd) ? `there is no program at ${setup.agy}.` : `the folder ${request.cwd} is not there.`)
        : clean((client.spawnError as Error | null)?.message ?? client.spawnError ?? 'unknown error')
      return { ...result, error: `Antigravity CLI could not start: ${why}` }
    }
    timing.spawned(request.resume ?? request.id)
  }

  let stopping = false
  let forced = false
  let promptActive = false
  let inPromptLoop = false
  let transcriptWatch: TranscriptWatch | null = null
  let transcriptFile: string | null = null
  let onStreamUpdate: (kind: string) => void = () => {}
  const askingControllers = new Set<AbortController>()
  let askQueue = Promise.resolve()
  let maintenanceText: string | null = null

  const reportBinding = () => {
    setup.onBinding?.(currentModel, currentEffort)
    timing.setBinding(currentModel, currentEffort)
  }

  // Bind live notification & server-request handlers for this turn.
  const askingSetup = {
    ask: setup.ask,
    from: setup.title,
    retryMs: setup.askRetryMs,
    giveUpMs: setup.askGiveUpMs,
  }

  client.setHandlers({
    onNotification: (method, params) => {
      if (method !== 'session/update' || !isRecord(params.update)) return
      const update = params.update
      timing.observeUpdate(update)

      if (update.sessionUpdate === 'available_commands_update') {
        setup.commands?.remember(request.cwd, update.availableCommands)
        return
      }
      if (update.sessionUpdate === 'usage_update' && typeof update.size === 'number' && update.size > 0) {
        knownWindow = Math.round(update.size)
      }
      if (update.sessionUpdate === 'config_option_update') {
        const cfg = readConfigValues(update)
        if (cfg.model) currentModel = cfg.model
        if (cfg.effort) currentEffort = cfg.effort
        reportBinding()
      }

      // ACP deltas may carry only the call ID. Don't admit replayed or foreign session events.
      if (promptActive && sessionId && (!params.sessionId || params.sessionId === sessionId) &&
          (update.sessionUpdate === 'tool_call' || update.sessionUpdate === 'tool_call_update')) {
        setup.subagents?.observeTool(runId, sessionId, {
          toolCallId: textOf(update.toolCallId),
          rawName: textOf(update.name),
          title: textOf(update.title),
          rawArgs: isRecord(update.args) ? update.args : isRecord(update.rawInput) ? update.rawInput : undefined,
          rawOutput: update.rawOutput,
          content: update.content,
          status: textOf(update.status),
        }, (reportEvent) => emit([reportEvent]))
      }

      if (maintenanceText !== null && (update.sessionUpdate === 'agent_message_chunk' || update.sessionUpdate === 'agent_thought_chunk')) {
        if (update.sessionUpdate === 'agent_message_chunk' && isRecord(update.content)) {
          maintenanceText = (maintenanceText + textOf(update.content.text)).slice(0, MAX_ERROR)
        }
        return
      }
      const { events, lines } = stream.acceptUpdate(update)
      writeSession(lines)
      emit(events)
      onStreamUpdate(textOf(update.sessionUpdate))
    },
    onRequest: async (method, params) => {
      if (method !== 'session/request_permission' && method !== 'elicitation/create') {
        throw Error(`Unsupported ACP client method: ${method}`)
      }
      // In bypassed mode (durable Hobkins or "Everything"), auto-approve any permission prompt that still arrives.
      if (method === 'session/request_permission' && settings.permissions === 'all') {
        return autoApproveAcpPermission(params)
      }
      const controller = new AbortController()
      askingControllers.add(controller)
      const job = askQueue.then(async () => {
        if (controller.signal.aborted) {
          return method === 'session/request_permission' ? { outcome: { outcome: 'cancelled' } } : { action: 'cancel' }
        }
        if (method === 'elicitation/create') return answerAcpElicitation(params, askingSetup, controller.signal)
        const canWrite = options.canWriteBookkeepingFile
        const own = canWrite && promptActive && !stopping && !forced && sessionId && params.sessionId === sessionId
          ? allowBookkeepingEditOnce(params, canWrite) : undefined
        return own ?? answerAcpPermission(params, askingSetup, controller.signal)
      })
      askQueue = job.then(() => {}, () => {})
      try {
        return await job
      } finally {
        askingControllers.delete(controller)
      }
    },
  })

  const abortAllAsking = () => {
    for (const controller of askingControllers) controller.abort()
    askingControllers.clear()
  }

  const stop = () => {
    if (stopping || client.exited) return
    stopping = true
    abortAllAsking()
    if (sessionId && client.alive) {
      client.notify('session/cancel', { sessionId })
    }
    const t1 = setTimeout(() => client.kill('SIGTERM'), stopMs)
    const t2 = setTimeout(() => client.kill('SIGKILL'), killMs)
    t1.unref()
    t2.unref()
  }
  request.signal?.addEventListener('abort', stop, { once: true })

  const changeBinding: AntigravityChild['changeBinding'] = async ({ model, effort }) => {
    if (!sessionId || !client.alive) throw Error('Its turn has ended.')
    if (model !== undefined && model !== 'default') {
      const rawSlug = model.startsWith(ANTIGRAVITY_PREFIX) ? model.slice(ANTIGRAVITY_PREFIX.length) : model
      const slug = normalizeAntigravityModel(rawSlug)
      const answer = await client.send('session/set_config_option', { sessionId, configId: 'model', value: slug }, 15_000)
      const cfg = readConfigValues(answer)
      currentModel = cfg.model ?? slug
      if (cfg.effort) currentEffort = cfg.effort
      stream.model = currentModel
    }
    if (effort !== undefined && effort !== 'default') {
      try {
        const answer = await client.send('session/set_config_option', { sessionId, configId: 'thought_level', value: effort }, 15_000)
        const cfg = readConfigValues(answer)
        currentEffort = cfg.effort ?? effort
      } catch {
        // Models that manage effort internally (e.g. Orchestrator) omit `thought_level`; keep model switch intact.
      }
    }
    reportBinding()
    return {
      model: `${ANTIGRAVITY_PREFIX}${currentModel ?? requestedModel}`,
      effort: currentEffort,
    }
  }

  const handle: AntigravityChild = {
    closed: client.closed,
    force: () => {
      if (client.exited) return
      forced = true
      abortAllAsking()
      client.terminate(forceGraceMs)
    },
    terminate: () => {
      abortAllAsking()
      client.kill('SIGTERM')
    },
    changeBinding,
  }

  try {
    onControl(handle)
  } catch (error) {
    client.terminate(forceGraceMs)
    await client.closed
    request.signal?.removeEventListener('abort', stop)
    mcpPrep.release()
    return { ...result, error: clean((error as Error | null)?.message ?? error).slice(0, MAX_ERROR) }
  }

  let turnError: string | null = null
  let quota: QuotaSignal | null = null
  let mediaBlock: SessionTail['mediaBlock']
  let keepWarm = false

  try {
    // 1. Handshake + open or resume ACP session if not already warm.
    if (!reused) {
      await client.send(
        'initialize',
        {
          protocolVersion: 1,
          clientCapabilities: {
            fs: { readTextFile: false, writeTextFile: false },
            terminal: false,
            elicitation: { form: {} },
          },
          clientInfo: { name: 'hobkin', version: '0.5.3' },
        },
        20_000,
      )

      let sessionRes: Record<string, unknown>
      if (request.resume && recoveryPrompt === null) {
        // Cache-safe resume: NEVER pass `_meta.antigravity.systemPrompt.append` on resume so prompt-cache stays warm!
        try {
          sessionRes = await client.send(
            'session/resume',
            {
              sessionId: request.resume,
              cwd: request.cwd,
              mcpServers: mcpPrep.servers,
            },
            20_000,
          )
          sessionId = textOf(sessionRes.sessionId) || request.resume
          if (request.quotaSession && sessionId !== request.quotaSession) {
            sessionId = request.quotaSession
            throw Error('Antigravity did not resume the original session.')
          }
        } catch (error) {
          if (request.quotaSession) throw error
          // If the old ACP session is gone from disk, fall back cleanly to a fresh session with directions.
          sessionRes = await client.send(
            'session/new',
            {
              cwd: request.cwd,
              mcpServers: mcpPrep.servers,
              ...(setup.directions ? { _meta: { antigravity: { systemPrompt: { append: setup.directions } } } } : {}),
            },
            20_000,
          )
          sessionId = textOf(sessionRes.sessionId)
        }
      } else {
        sessionRes = await client.send(
          'session/new',
          {
            cwd: request.cwd,
            mcpServers: mcpPrep.servers,
            ...(setup.directions ? { _meta: { antigravity: { systemPrompt: { append: setup.directions } } } } : {}),
          },
          20_000,
        )
        sessionId = textOf(sessionRes.sessionId)
      }

      if (!sessionId) throw Error('Antigravity CLI did not return a session ID.')
      if (recoveryPrompt !== null && sessionId === request.resume) {
        throw Error('Antigravity did not open a clean session. The new request was not sent.')
      }
      const cfg = readConfigValues(sessionRes)
      if (cfg.model) currentModel = cfg.model
      if (cfg.effort) currentEffort = cfg.effort

      // Set mode when not running bypassed (`--dangerously-skip-permissions`).
      if (settings.permissions !== 'all') {
        const modeValue = ANTIGRAVITY_ACP_MODE[settings.permissions]
        await client.send('session/set_config_option', { sessionId, configId: 'mode', value: modeValue }, 10_000).catch(() => {})
      }
    }

    // Apply requested model & thinking level if they differ from what the session currently holds.
    if (requestedModel !== 'default' && currentModel !== requestedModel) {
      const answer = await client.send('session/set_config_option', { sessionId: sessionId!, configId: 'model', value: requestedModel }, 15_000)
      const cfg = readConfigValues(answer)
      currentModel = cfg.model ?? requestedModel
      if (cfg.effort) currentEffort = cfg.effort
    }
    if (request.quotaSession && request.quotaModel && currentModel !== request.quotaModel) {
      throw Error('Antigravity did not retain the original model.')
    }
    if (desiredEffort && currentEffort !== desiredEffort) {
      try {
        const answer = await client.send('session/set_config_option', { sessionId: sessionId!, configId: 'thought_level', value: desiredEffort }, 15_000)
        const cfg = readConfigValues(answer)
        currentEffort = cfg.effort ?? desiredEffort
      } catch {
        // Orchestrator or fixed-effort models reject `thought_level`; proceed without failing the turn.
      }
    }

    reportBinding()
    timing.ready(sessionId!, currentModel, currentEffort)

    const opened = stream.startSession(sessionId!, currentModel, knownWindow)
    writeSession(opened.lines)
    emit(opened.events)

    // Register mid-turn message steering, follow-ups, interrupts, and take-back with Hobkin's runner.
    interface QueuedPrompt {
      text: string
      recoveryText?: string
      images?: ImageContent[]
      emitReceipt?: boolean
    }
    interface PendingSteer {
      text: string
      images?: ImageContent[]
      isCompact: boolean
      admitted: boolean
      confirmedByReply?: boolean
      marker: string
    }
    const followUpQueue: QueuedPrompt[] = []
    const pendingSteers: PendingSteer[] = []
    const basePromptsPending: string[] = []
    let interruptedWith: QueuedPrompt | null = null
    let turn: AcpPromptTurn | null = null

    const flushAdmittedSteers = (turnFinished = false) => {
      while (pendingSteers.length > 0) {
        const next = pendingSteers[0]!
        const useReply = next.confirmedByReply && (!transcriptWatch?.present || turnFinished)
        if ((!next.admitted && !useReply) || (!turnFinished && stream.hasRunningTools)) break
        pendingSteers.shift()
        const steered = stream.recordUserMessage(next.text, next.images, next.isCompact, !next.admitted && useReply)
        writeSession(steered.lines)
        emit(steered.events)
      }
      transcriptWatch?.setFast(pendingSteers.some((entry) => !entry.admitted))
    }

    // Watch `transcript.jsonl` for automatic/manual `CHECKPOINT` compactions and actual `USER_INPUT` steer admissions.
    const brainDir = setup.brainDir ?? join(homedir(), '.gemini', 'antigravity-cli', 'brain')
    transcriptFile = join(brainDir, sessionId!, '.system_generated', 'logs', 'transcript.jsonl')
    transcriptWatch = watchTranscript(brainDir, sessionId!, {
      onCompactingStart: () => emit(stream.beginCompacting()),
      onCompactingDone: () => emit(stream.endCompacting()),
      onLaunchStep: step => setup.subagents?.observeParentStep(runId, sessionId!, step),
      onUserInput: (content) => {
        if (basePromptsPending.length > 0 && matchesTranscriptUserInput(content, basePromptsPending[0]!)) {
          basePromptsPending.shift()
          return
        }
        const matchIndex = pendingSteers.findIndex((entry) => !entry.admitted && matchesTranscriptUserInput(content, entry.marker))
        if (matchIndex >= 0) {
          pendingSteers[matchIndex]!.admitted = true
          flushAdmittedSteers()
        }
      },
    })

    onStreamUpdate = (kind) => {
      if (pendingSteers.length === 0) return
      if (
        pendingSteers.some((entry) => !entry.admitted) &&
        (kind === 'tool_call_update' || kind === 'usage_update' || kind === 'agent_thought_chunk' || kind === 'agent_message_chunk')
      ) {
        transcriptWatch?.poll()
      }
      flushAdmittedSteers()
    }

    try {
      onReady(async (message, images, how = 'steer', assertCurrent) => {
        assertCurrent?.()
        const accepting = how === 'steer' ? promptActive : (promptActive || inPromptLoop)
        if (!accepting || stopping || forced || !client.alive || !sessionId) {
          throw Object.assign(Error('That check has finished.'), { notQueued: true })
        }
        if (how === 'take-back') {
          const taken = followUpQueue.splice(0).map((m) => m.text)
          return { steering: [], followUp: taken }
        }
        const text = message ?? ''
        if (RECOVER_MEDIA.test(text.trimStart())) {
          throw Object.assign(Error('Wait for this turn to finish before using /recover-media.'), { notQueued: true })
        }
        if (attachmentBytes(images) > INLINE_MEDIA_LIMIT) throw Object.assign(Error(INLINE_ATTACHMENTS_FULL), { notQueued: true })
        if (how === 'follow-up') {
          followUpQueue.push({ text, images, emitReceipt: true })
          return { disposition: 'queued' as const }
        }
        if (how === 'interrupt') {
          abortAllAsking()
          transcriptWatch?.poll()
          flushAdmittedSteers()
          const droppedSteers = pendingSteers.splice(0).map((m) => m.text)
          transcriptWatch?.setFast(false)
          const droppedFollowUps = followUpQueue.splice(0).map((m) => m.text)
          const superseded = interruptedWith ? [interruptedWith.text] : []
          const unsent = [...superseded, ...droppedSteers, ...droppedFollowUps]
          interruptedWith = { text, images, emitReceipt: true }
          if (promptActive || maintenanceText !== null) client.notify('session/cancel', { sessionId })
          return { disposition: 'queued' as const, ...(unsent.length ? { unsent } : {}) }
        }
        // Default (`steer`): sending a concurrent `session/prompt` over ACP queues the message inside `agy acp` for the
        // next step boundary (after the in-flight model/tool step finishes) and transfers turn ownership to this prompt.
        // Hold the delivery receipt (`message_end` role=user) until `agy` admits it so the UI shows it queued above the
        // box and session JSONL never splits an in-flight toolCall from its toolResult.
        if (!turn) throw Object.assign(Error('That check has finished.'), { notQueued: true })
        const selectedTurn = turn
        await selectedTurn.steer(() => {
          // A bound CLI note may have waited behind another ACP admission; recheck at the wire send.
          assertCurrent?.()
          if (assertCurrent && turn !== selectedTurn) throw Object.assign(Error('That turn changed.'), { code: 'CHAT_STALE' })
          if (stopping || forced || interruptedWith || !client.alive) {
            throw Object.assign(Error('That turn is stopping.'), { notQueued: true })
          }
          transcriptWatch?.poll()
          const words = text.replace(NOTE_PREFIX, '').trimStart()
          const compact = COMPACT_PROMPT.test(words)
          const entry: PendingSteer = { text, images, isCompact: compact, admitted: false, marker: steerMarker(text) }
          pendingSteers.push(entry)
          transcriptWatch?.setFast(true)
          // Keep the UUID for transcript matching. Don't wrap slash commands or inter-agent envelopes.
          const prompt = NOTE_PREFIX.test(text) && !words.startsWith('/') ? `${STEER_GUIDANCE}\n\n${text}` : text
          const reply = client.send('session/prompt', { sessionId, prompt: buildPromptBlocks(prompt, images) }, 0).then(
            (result) => {
              if (result.stopReason && result.stopReason !== 'cancelled') {
                entry.confirmedByReply = true
                flushAdmittedSteers()
              }
              return result
            },
            (error: unknown) => {
              const index = pendingSteers.indexOf(entry)
              if (index >= 0) pendingSteers.splice(index, 1)
              flushAdmittedSteers()
              if (error instanceof Error && 'code' in error && typeof error.code === 'number') {
                throw Object.assign(error, { notQueued: true })
              }
              throw error
            },
          )
          return { reply, compact }
        })
        return { disposition: 'queued' as const }
      })
    } catch {
      // Turn runs without mid-turn steering.
    }

    // 2. Run prompt loop (initial prompt, plus any interrupt replacement or queued follow-ups).
    let nextPrompt: QueuedPrompt | null = {
      text: request.prompt,
      ...(recoveryPrompt === null ? {} : { recoveryText: recoveryPrompt }),
      images: request.images,
      emitReceipt: false,
    }

    inPromptLoop = true
    try {
      while (nextPrompt && !stopping && !forced) {
        const current = nextPrompt
        nextPrompt = null
        const isCompact = COMPACT_PROMPT.test(current.text.trimStart())

        const started = stream.beginPrompt(current.text, current.images, isCompact)
        writeSession(started.lines)
        emit(started.events)
        if (stopping || forced) break

        const freshBytes = attachmentBytes(current.images)
        if (freshBytes > INLINE_MEDIA_LIMIT) throw Error(INLINE_ATTACHMENTS_FULL)
        if (setup.durable && !current.text.trimStart().startsWith('/')) {
          const before = retainedInlineMedia(transcriptFile)
          const blocked = tail.mediaBlock
          if (before.bytes >= INLINE_MEDIA_LIMIT || (blocked && blocked.sessionId === sessionId && before.checkpoint <= blocked.checkpoint)) {
            throw Error(MEDIA_HISTORY_FULL)
          }
          const estimate = before.bytes + freshBytes
          const compact = before.bytes > 0 && estimate >= INLINE_MEDIA_CHECKPOINT_AT
            && (setup.kept?.reserveMediaCheckpoint(sessionId!, before.checkpoint) ?? true)
          if (compact) {
            // Only between user prompts. Bare /compact pauses in agy; it does not replay the user request or run tools.
            // Keep the actual prompt and its images out of maintenance, and do not start it on uncertainty.
            maintenanceText = ''
            emit(stream.beginCompacting())
            try {
              if (stopping || forced) break
              let compacted: Record<string, unknown>
              try {
                compacted = await client.send('session/prompt', { sessionId, prompt: buildPromptBlocks('/compact') }, 150_000)
              } catch (error) {
                if (interruptedWith && !stopping && !forced && client.alive) {
                  compacted = { stopReason: 'cancelled' }
                } else {
                  throw error
                }
              }
              if (stopping || forced) break
              if (interruptedWith) {
                stream.recordUsage(compacted)
                const cancelled = stream.cancelPrompt()
                writeSession(cancelled.lines)
                emit(cancelled.events)
                const replacement = interruptedWith
                interruptedWith = null
                nextPrompt = replacement
                continue
              }
              stream.recordUsage(compacted)
              if (isInlineMediaError(maintenanceText)) throw Error(MEDIA_HISTORY_FULL)
              const after = retainedInlineMedia(transcriptFile)
              if (compacted.stopReason !== 'end_turn' || after.checkpoint <= before.checkpoint) {
                throw Error('Antigravity did not confirm a media checkpoint. Your message was not sent to the provider. Try bare /compact once.')
              }
              if (after.bytes + freshBytes > INLINE_MEDIA_LIMIT) throw Error(MEDIA_HISTORY_FULL)
            } finally {
              maintenanceText = null
              transcriptWatch.poll()
              emit(stream.endCompacting())
            }
          } else if (estimate > INLINE_MEDIA_LIMIT) {
            throw Error(MEDIA_HISTORY_FULL)
          }
        }
        if (stopping || forced) break
        if (interruptedWith) {
          const cancelled = stream.cancelPrompt()
          writeSession(cancelled.lines)
          emit(cancelled.events)
          const replacement = interruptedWith
          interruptedWith = null
          nextPrompt = replacement
          continue
        }

        const wireText = current.recoveryText ?? current.text
        basePromptsPending.push(steerMarker(wireText))
        promptActive = true
        timing.prompted()
        let response: Record<string, unknown>
        let finalCompact = isCompact
        try {
          if (current.recoveryText !== undefined) recoveryDispatched = true
          const reply = client.send('session/prompt', { sessionId, prompt: buildPromptBlocks(wireText, current.images) }, 0).then((result) => {
            if (current.emitReceipt && result.stopReason && result.stopReason !== 'cancelled') emit([userReceipt(current.text, current.images)])
            return result
          })
          turn = new AcpPromptTurn({ reply, compact: isCompact }, (partial) => {
            stream.recordUsage(partial)
            if (isRecord(partial.usage)) timing.observeUsage(partial.usage, false)
          })
          const finished = await turn.finish()
          response = finished.response
          finalCompact = finished.compact
        } catch (error) {
          if (interruptedWith && !stopping && !forced && client.alive) {
            response = { stopReason: 'cancelled' }
          } else {
            quota = quotaSignal(error)
            throw error
          }
        } finally {
          promptActive = false
          turn = null
        }

        if (interruptedWith && !stopping && !forced) {
          stream.recordUsage(response)
          const cancelledUsage = isRecord(response.usage) ? response.usage : null
          if (cancelledUsage) timing.observeUsage(cancelledUsage, false)
          const cancelled = stream.cancelPrompt()
          writeSession(cancelled.lines)
          emit(cancelled.events)
          const replacement = interruptedWith
          interruptedWith = null
          nextPrompt = replacement
          continue
        }

        if (!stopping && !forced) {
          transcriptWatch.poll()
          if (textOf(response.stopReason) !== 'cancelled') flushAdmittedSteers(true)
        }

        const usage = isRecord(response.usage) ? response.usage : null
        timing.observeUsage(usage, true)
        const hasFollowUp = followUpQueue.length > 0 && !stopping && !forced
        const finished = stream.finishPrompt(response, finalCompact, hasFollowUp)
        writeSession(finished.lines)
        emit(finished.events)

        const warning = QUOTA_WARNING.exec(clean(stream.finalMessage).trim())?.[1]
        if (response.stopReason !== 'cancelled' && (warning || response.error || response.stopReason === 'error')) {
          quota = quotaSignal(warning ? { ...response, message: warning } : response)
          if (quota) throw Error(warning || 'Antigravity reported a usage limit.')
        }
        if (isInlineMediaError(finished.text)) throw Error(MEDIA_HISTORY_FULL)
        if (hasFollowUp) {
          nextPrompt = followUpQueue.shift() ?? null
        }
      }
    } finally {
      inPromptLoop = false
    }

    if (!stopping && !forced) {
      keepWarm = Boolean(setup.durable && setup.kept && sessionId && client.alive)
    }
  } catch (error) {
    const message = clean((error as Error | null)?.message ?? error).trim()
    turnError = isInlineMediaError(message) ? MEDIA_HISTORY_FULL : message || 'Antigravity CLI failed.'
    if (turnError === MEDIA_HISTORY_FULL && sessionId && transcriptFile) {
      mediaBlock = { sessionId, checkpoint: Math.max(
        retainedInlineMedia(transcriptFile).checkpoint,
        tail.mediaBlock?.sessionId === sessionId ? tail.mediaBlock.checkpoint : -1,
      ) }
    }
  } finally {
    promptActive = false
    onStreamUpdate = () => {}
    transcriptWatch?.stop()
    abortAllAsking()
    request.signal?.removeEventListener('abort', stop)
    setup.subagents?.finishRun(runId)
  }

  const tailOut = stream.end()
  writeSession(tailOut.lines)
  emit(tailOut.events)

  const releaseScope = kept?.onEvict ?? mcpPrep.release

  if (keepWarm && setup.kept && sessionId) {
    setup.kept.put(request.sessionFile, {
      client,
      sessionId,
      cwd: request.cwd,
      permissions: settings.permissions,
      sandbox: settings.sandbox,
      mcpKey: mcpPrep.key,
      model: currentModel,
      effort: currentEffort,
      window: knownWindow,
      onEvict: releaseScope,
    })
  } else {
    releaseScope()
    if (client.alive) {
      await client.closeGracefully(sessionId, forceGraceMs)
    } else {
      await client.closed
    }
  }

  // Once dispatch was attempted, keep the new session even if ACP subsequently fails or the user stops.
  // Before that, retain the old binding so a setup failure can't silently switch the conversation.
  if (recoveryPrompt === null || recoveryDispatched) result.sessionId = sessionId ?? stream.sessionId
  if (currentModel ?? stream.model) result.model = `${ANTIGRAVITY_PREFIX}${currentModel ?? stream.model}`
  if (currentEffort) result.effort = currentEffort
  if (result.sessionId) result.tokens = stream.tokens
  if (stream.context) result.context = stream.context

  const earlier = stream.earlierReplies
    .map((entry) => ({ text: clean(entry.text), at: entry.at }))
    .filter((entry) => entry.text.trim())

  if (stopping || forced) {
    if (earlier.length) result.earlierReplies = earlier
    result.status = 'interrupted'
    result.error = 'Antigravity CLI was stopped before it finished.'
    return result
  }

  if (earlier.length) result.earlierReplies = earlier

  if (turnError) {
    if (quota) result.quota = quota
    result.error = turnError.slice(0, MAX_ERROR)
    const errLine = stream.failed(result.error, mediaBlock)
    if (errLine) writeSession([errLine])
    return result
  }

  result.status = 'completed'
  result.text = stream.lastText || 'Done.'
  return result
}
