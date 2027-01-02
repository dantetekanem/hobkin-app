import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { accessSync, appendFileSync, chmodSync, constants, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import type { Readable } from 'node:stream'
import { stripVTControlCharacters } from 'node:util'
import type { ImageContent } from 'hobkin/src/cli/application.mjs'
import { recordEvent } from 'hobkin/src/cli/events.mjs'
import { redactSecrets } from 'hobkin/src/cli/feedback/draft.mjs'
import { quotaSignal, type QuotaSignal } from 'hobkin/src/cli/quota-signal.mjs'
import { atUtilityPriority } from 'hobkin/src/cli/priority.mjs'
import { PERMISSION_MODE, type ClaudeCodeSettings } from '#shared/protocol/claude-code.ts'
import type { AgentContext } from '#shared/protocol/context.ts'
import type { EarlierReply } from '#shared/protocol/hobkins.ts'
import { claudeMcpConfig, type AntigravityMcpBridge } from '../antigravity/mcp-bridge.ts'
import type { Ask } from '../questions.ts'
import { answerToolRequest, type AskingSetup, type ToolRequest } from './asking.ts'
import type { ContextWindows } from './context-windows.ts'
import type { ReportBinding } from './runs.ts'
import { ClaudeStream, type ClaudeRecord, type PiEvent, type SessionLine } from './stream.ts'
import { turnTiming, type TurnContext, type TurnFacts, type TurnTiming } from './timing.ts'

/**
 * One of Hobkin's agent runs on the installed `claude` CLI, headless (`033-claude-code-agents`). It takes the request,
 * callbacks and result of Hobkin's Pi harness (`runHarness` in its `src/cli/harnesses.mjs`), so Hobkin cannot tell the
 * two apart. Claude reads user messages on stdin and prints its stream on stdout, one JSON record per line, and it asks
 * for its questions and permission prompts over the same pipes.
 */

export interface ClaudeHarnessRequest {
  id: string
  cwd: string
  prompt: string
  /** Images the user attached to the prompt, as Pi takes them. */
  images?: ImageContent[]
  sessionFile: string
  /** The Claude session an earlier turn of a durable Hobkin started. Claude continues it instead of starting one. */
  resume?: string
  /**
   * When resuming a Claude Code session (non-conference), omit `--append-system-prompt` unless set to `false`
   * so Anthropic's prompt cache prefix stays intact across turns.
   */
  resumePromptUnchanged?: boolean
  quotaSession?: string
  quotaModel?: string
  effort?: string
  /** The tier the run's model came from, one of fast, mid, high and max, for a Work run or a delegated job. */
  tier?: string
  purpose?: string
  /** Tool-free Conference Room turn resuming this durable's real Claude session with live streaming. */
  conferenceTurn?: boolean
  /** The routine a scheduled run belongs to, when Hobkin names it. */
  scheduleId?: string
  signal?: AbortSignal
}

/** What Hobkin holds to force a run: the process ends, and how. */
export interface ClaudeChild {
  closed: Promise<{ code: number | null; signal: string | null }>
  force(): void
  terminate(): void
  /**
   * The turn in flight moves to another model, level or both from its next request (079-claude-code-commands), as
   * Hobkin's runtime asks any working run (`changeRun`). Answers with what Claude Code runs on now.
   */
  changeBinding(change: { model?: string; effort?: string }): Promise<{ model: string; effort: string | null }>
}

/**
 * How a message reaches a run that works, as Hobkin's runner says it (`runner.mjs`), after the keys of the message box:
 * Enter steers, Alt+Enter follows up, Control+Enter interrupts, and Alt+Up takes back what waits.
 */
export type SendHow = 'steer' | 'follow-up' | 'interrupt' | 'take-back'

/** What a send answers: the message is Claude's to take, or what came back out of the queue. */
export type Sent = { disposition: 'queued' } | { steering: string[]; followUp: string[] }

export interface ClaudeHarnessOptions {
  onEvent?: (event: Record<string, unknown>) => void
  onReady?: (send: (message: string | undefined, images?: ImageContent[], how?: SendHow) => Promise<Sent>) => void
  onControl?: (child: ClaudeChild) => void
  /** Hobkin's data root: the turn's timings go in its event log. */
  metricsRoot?: string
  canWriteBookkeepingFile?: AskingSetup['canWriteBookkeepingFile']
  /** What the runtime knows of the turn before it reached the harness. */
  turn?: TurnContext
}

type Signal = 'SIGTERM' | 'SIGKILL'

export interface ClaudeRunSetup {
  /** A pinned job records only the binding acknowledged by its own Claude process. */
  pinned?: boolean
  onBinding?: ReportBinding
  /** The claude program. */
  claude: string
  settings: ClaudeCodeSettings
  /** Who asks on the question sheet: the run's title. */
  title: string
  /** Hobkin's directions for this run, added to Claude's own system prompt. */
  directions: string
  /**
   * Claude in Chrome for an agent the user talks to. In print mode Claude Code leaves it off, whatever its "Enabled by
   * default" setting says, unless it starts with `--chrome`.
   */
  chrome?: boolean
  /** Optional MCP bridge exposing Hobkin's drop-in integration tools (including `browser_run` on Canvas). */
  mcp?: AntigravityMcpBridge
  /** Whether this run is a durable Hobkin turn (determines MCP tool visibility and canvas ownership). */
  durable?: boolean
  /** The host's run id (`hobkin:<id>:<turn>` or `session:<name>`), used to bind canvas ownership. */
  runId?: string
  ask: Ask
  spawnProcess?: typeof spawn
  env?: NodeJS.ProcessEnv
  /** Signals the run's process group. */
  signalGroup?: (child: ChildProcess, signal: Signal) => void
  /** After a stop, how long Claude has to end by itself before SIGTERM, and before SIGKILL. */
  stopMs?: number
  killMs?: number
  /** After a force, how long Claude has to end its commands between SIGTERM and SIGKILL. */
  forceGraceMs?: number
  /** After a turn an interrupting message stopped, how long Claude has to take that message before the run stops taking any. */
  interruptTakeMs?: number
  askRetryMs?: number
  askGiveUpMs?: number
  /**
   * The window each model last reported (083-context-meter). Claude Code gives a session's own only when a turn ends,
   * so until then the run's readings take the one the last session on its model reported.
   */
  windows?: Pick<ContextWindows, 'reading'>
}

export interface ClaudeHarnessResult {
  id: string
  harness: 'claude'
  status: 'completed' | 'failed' | 'interrupted'
  text: string
  /** Completed replies from earlier `result` records in this run before a queued note produced a later result. */
  earlierReplies?: EarlierReply[]
  cost: { usd: number; kind: 'estimate'; cumulative: true; sessionId: string } | null
  model?: string
  effort: string | undefined
  sessionId: string | null
  freshSession: true
  tokens?: number
  /** How full its context was when it ended (083-context-meter), as its stream last read it. */
  context?: AgentContext
  error?: string
  quota?: QuotaSignal
  /** When each moment of the turn came, and what it spent: Hobkin's `run_performance` facts. The event also lists each response. */
  performance?: Omit<TurnFacts, 'steps'>
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_LINE_BYTES = 8 * 1024 * 1024
const NEWLINE = 0x0a
const MAX_STDERR = 4096
const MAX_ERROR = 2000
const TURN_ENDED = 'Its turn has ended.'
/** The event the stream sends a context reading in (`context-meter.mjs`). */
const CONTEXT_EVENT = 'hobkin_context'
// Claude Code's levels for a tier's. It has nothing below low.
const EFFORTS = new Map([
  ['off', 'low'],
  ['minimal', 'low'],
  ['low', 'low'],
  ['medium', 'medium'],
  ['high', 'high'],
  ['xhigh', 'xhigh'],
  ['max', 'max'],
])

const clean = (value: unknown) => stripVTControlCharacters(String(value ?? '')).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const later = (run: () => void, ms: number) => {
  const timer = setTimeout(run, ms)
  timer.unref()
  return timer
}
/** A switch in the environment Claude Code reads as on. */
const switchedOn = (value: string | undefined) => /^(1|true|yes|on)$/i.test(value?.trim() ?? '')

/**
 * Whether Claude Code compacts its conversation by itself (083-context-meter): on, unless `DISABLE_AUTO_COMPACT` or
 * `DISABLE_COMPACT` is set for it or its config turns `autoCompactEnabled` off. Its config is `.claude.json` in
 * `CLAUDE_CONFIG_DIR`, or in the home folder, and is only read.
 */
export function autoCompacts(env: NodeJS.ProcessEnv, read = (path: string) => readFileSync(path, 'utf8')): boolean {
  if (switchedOn(env.DISABLE_AUTO_COMPACT) || switchedOn(env.DISABLE_COMPACT)) return false

  const folder = env.CLAUDE_CONFIG_DIR?.trim() || env.HOME || homedir()
  try {
    const config: unknown = JSON.parse(read(join(folder, '.claude.json')))
    return !(isRecord(config) && config.autoCompactEnabled === false)
  } catch {
    return true
  }
}

const signalGroup = (child: ChildProcess, signal: Signal) => {
  if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, signal)
  else child.kill(signal)
}

// A host that exits leaves no agent behind: each still running gets SIGTERM with its group. Exit cannot wait to follow
// it with SIGKILL, and SIGTERM is what lets Claude end its Bash commands.
const live = new Set<() => void>()
let reaping = false
function killAtExit(kill: () => void): () => void {
  live.add(kill)
  if (!reaping) {
    reaping = true
    process.once('exit', () => {
      for (const each of live) each()
    })
  }
  return () => live.delete(kill)
}

/** The `--effort` level Claude Code runs at, or undefined for its own. */
const levelOf = (effort: ClaudeCodeSettings['effort'], request: ClaudeHarnessRequest) => (effort === 'tier' ? EFFORTS.get(request.effort ?? '') : effort)

function claudeArguments(
  { model, effort, permissions }: ClaudeCodeSettings,
  request: ClaudeHarnessRequest,
  sessionId: string,
  directions: string,
  chrome = false,
  mcpConfig: string | null = null,
): string[] {
  const level = levelOf(effort, request)
  const slug = request.quotaSession && request.quotaSession === request.resume && request.quotaModel && /^[a-z0-9][a-z0-9._-]{0,127}$/i.test(request.quotaModel)
    ? request.quotaModel : model
  const conference = request.conferenceTurn === true
  const omitResumedDirections = !conference && Boolean(request.resume) && request.resumePromptUnchanged !== false
  return [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--replay-user-messages',
    ...(conference ? [
      '--strict-mcp-config',
      '--disable-slash-commands',
      '--tools', '',
      '--permission-mode', 'dontAsk',
      '--permission-prompts', 'none',
      '--max-turns', '1',
    ] : [
      '--permission-prompt-tool', 'stdio',
      '--permission-mode', PERMISSION_MODE[permissions],
    ]),
    ...(request.resume ? ['--resume', request.resume] : ['--session-id', sessionId]),
    ...(directions && !omitResumedDirections ? ['--append-system-prompt', directions] : []),
    ...(slug === 'default' ? [] : ['--model', slug]),
    ...(level ? ['--effort', level] : []),
    ...(!conference && chrome ? ['--chrome'] : []),
    ...(!conference && mcpConfig ? ['--mcp-config', mcpConfig] : []),
  ]
}

/**
 * A user message for Claude's input, with the images the user attached as Claude's own image blocks. Its own id lets
 * Claude acknowledge it even when it merges it with others.
 */
const userMessage = (text: string, sessionId: string, images: readonly ImageContent[] = []) => ({
  type: 'user',
  message: {
    role: 'user',
    content: [{ type: 'text', text }, ...images.map(({ data, mimeType }) => ({ type: 'image', source: { type: 'base64', media_type: mimeType, data } }))],
  },
  parent_tool_use_id: null,
  session_id: sessionId,
  uuid: randomUUID(),
})

/** Calls back with each line. A line past the bound is left out, and reading goes on. */
export function readLines(stream: Readable, onLine: (line: string) => void): void {
  let parts: Buffer[] = []
  let size = 0
  let dropping = false
  const endLine = () => {
    if (!dropping && size) onLine(Buffer.concat(parts, size).toString('utf8'))
    parts = []
    size = 0
    dropping = false
  }
  stream.on('data', (chunk: Buffer) => {
    let start = 0
    while (start <= chunk.length) {
      const newline = chunk.indexOf(NEWLINE, start)
      const stop = newline === -1 ? chunk.length : newline
      if (!dropping) {
        size += stop - start
        if (size > MAX_LINE_BYTES) {
          dropping = true
          parts = []
        } else if (stop > start) parts.push(chunk.subarray(start, stop))
      }
      if (newline === -1) return
      endLine()
      start = newline + 1
    }
  })
  stream.on('end', endLine)
}

/**
 * Appends to the run's session file, private to the user. A file that already holds lines is an earlier turn's of the
 * same durable Hobkin: it keeps its one header, so this turn adds everything but another.
 */
function sessionWriter(file: string): (lines: SessionLine[]) => void {
  let made = false
  const continued = (() => {
    try {
      return !!file && statSync(file).size > 0
    } catch {
      return false
    }
  })()
  return (all) => {
    const lines = continued ? all.filter((line) => line.type !== 'session') : all
    if (!lines.length || !file) return
    try {
      if (!made) mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
      made = true
      appendFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(''), { mode: 0o600 })
    } catch {
      // The run goes on. Work then finds no usage for it, and its identity check marks it.
    }
  }
}

/** Whether `program` is a file that can run where spawn finds it: a path from the run's folder, or a name on its PATH. */
function runnable(program: string, cwd: string, path: string | undefined): boolean {
  const places = program.includes('/') ? [resolve(cwd, program)] : (path ?? '').split(delimiter).filter(Boolean).map((folder) => resolve(cwd, folder, program))
  return places.some((place) => {
    try {
      accessSync(place, constants.X_OK)
      return statSync(place).isFile()
    } catch {
      return false
    }
  })
}

/**
 * Claude, and what it starts, run at utility priority on macOS (Hobkin's `priority.mjs`), so the window and the host keep
 * the fast cores. A claude that cannot run starts as it is, so it fails to start as before (`startFailure`).
 */
export function claudeCommand(claude: string, args: string[], { cwd = process.cwd(), path = process.env.PATH }: { cwd?: string; path?: string } = {}): { command: string; args: string[] } {
  return runnable(claude, cwd, path) ? atUtilityPriority(claude, args) : { command: claude, args }
}

function startFailure(error: unknown, claude: string, cwd: string): string {
  const code = (error as NodeJS.ErrnoException | null)?.code
  const why = code === 'ENOENT'
    ? (existsSync(cwd) ? `there is no program at ${claude}.` : `the folder ${cwd} is not there.`)
    : clean((error as Error | null)?.message ?? error)
  return `Claude Code could not start: ${why}`
}

function exitedEarly({ code, signal }: { code: number | null; signal: string | null }, stderr: string): string {
  const said = redactSecrets(clean(stderr)).trim().slice(-1500)
  const how = signal ? `was ended by ${signal}` : `exited with code ${code}`
  return `Claude Code ${how} before finishing${said ? `: ${said}` : '.'}`
}

/**
 * Writes Claude's MCP server configuration (including the per-run bearer token) to a private `0600` file inside a
 * `0700` temp directory so the secret never appears in `argv` (`ps`), and cleans it up on run completion or host exit.
 */
function writeMcpConfigFile(json: string): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'hobkin-mcp-'))
  chmodSync(dir, 0o700)
  const path = join(dir, 'mcp.json')
  writeFileSync(path, json, { mode: 0o600 })
  let cleaned = false
  const remove = () => {
    if (cleaned) return
    cleaned = true
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // Best effort cleanup on exit.
    }
  }
  const unregister = killAtExit(remove)
  return {
    path,
    cleanup: () => {
      unregister()
      remove()
    },
  }
}

/** How a run ended, by its last result. Claude's own words for a failure are what Work's usage-limit check reads. */
function outcome(last: ClaudeRecord): { text: string } | { error: string } {
  const said = typeof last.result === 'string' ? clean(last.result).trim() : ''
  if (last.subtype === 'success' && last.is_error !== true) {
    return said ? { text: clean(last.result) } : { error: 'Claude Code finished without a final answer.' }
  }
  // A run that broke down carries no result text, only what went wrong.
  const errors = Array.isArray(last.errors)
    ? last.errors.filter((error) => typeof error === 'string').map(clean).join('\n').trim()
    : ''
  return { error: said || errors || `Claude Code stopped without finishing (${clean(last.subtype) || 'no reason given'}).` }
}

/** The turn's timings go on its result and, given Hobkin's data root, into its event log. Neither can fail the turn. */
function timed(result: ClaudeHarnessResult, timing: TurnTiming, root: string | undefined): ClaudeHarnessResult {
  try {
    const facts = timing.facts()
    if (!facts) return result
    if (root) recordEvent(root, 'run_performance', facts)
    // The responses one by one go in the event only, as on Pi: a run keeps its facts for good.
    const { steps: _steps, ...performance } = facts
    return { ...result, performance }
  } catch {
    return result
  }
}

/** Runs one request on Claude Code. It never throws for the run itself: how the run went is in the result. */
export async function runClaudeHarness(request: ClaudeHarnessRequest, options: ClaudeHarnessOptions = {}, setup: ClaudeRunSetup): Promise<ClaudeHarnessResult> {
  const { settings } = setup
  const timing = turnTiming({
    runId: request.id,
    purpose: request.purpose,
    scheduleId: request.scheduleId,
    ...(setup.pinned ? {} : { model: settings.model === 'default' ? null : settings.model, effort: levelOf(settings.effort, request) ?? null }),
    turn: options.turn,
  })
  return timed(await runTurn(request, options, setup, timing), timing, options.metricsRoot)
}

async function runTurn(request: ClaudeHarnessRequest, options: ClaudeHarnessOptions, setup: ClaudeRunSetup, timing: TurnTiming): Promise<ClaudeHarnessResult> {
  const { settings } = setup
  const result: ClaudeHarnessResult = {
    id: request.id,
    harness: 'claude',
    status: 'failed',
    text: '',
    cost: null,
    ...(setup.pinned ? {} : { model: `claude-code/${settings.model}` }),
    effort: setup.pinned ? undefined : request.effort,
    sessionId: null,
    freshSession: true,
  }
  if (request.signal?.aborted) return { ...result, status: 'interrupted', error: 'Cancelled before dispatch.' }

  if (request.resume !== undefined && !UUID.test(request.resume)) return { ...result, error: 'The Claude session to continue is not a valid session id.' }
  if (request.quotaSession !== undefined && request.quotaSession !== request.resume) return { ...result, error: 'The original Claude session is missing.' }
  const sessionId = request.resume ?? (UUID.test(request.id) ? request.id : randomUUID())
  const mcpScopeId = setup.runId ?? request.id
  const mcpPrep = !request.conferenceTurn && setup.mcp
    ? await setup.mcp.prepare({ agent: setup.durable ? 'durable' : 'runs', id: mcpScopeId }).catch(() => null)
    : null
  const mcpConfigJson = mcpPrep ? claudeMcpConfig(mcpPrep.servers) : null
  const mcpConfigFile = mcpConfigJson ? writeMcpConfigFile(mcpConfigJson) : null
  try {
    return await runClaudeProcess(request, options, setup, timing, result, sessionId, mcpConfigFile?.path ?? null)
  } finally {
    mcpConfigFile?.cleanup()
    mcpPrep?.release()
  }
}

async function runClaudeProcess(
  request: ClaudeHarnessRequest,
  options: ClaudeHarnessOptions,
  setup: ClaudeRunSetup,
  timing: TurnTiming,
  result: ClaudeHarnessResult,
  sessionId: string,
  mcpConfig: string | null,
): Promise<ClaudeHarnessResult> {
  const { onEvent = () => {}, onReady = () => {}, onControl = () => {} } = options
  const { settings, stopMs = 2000, killMs = 4000, forceGraceMs = 1000, interruptTakeMs = 30_000 } = setup
  // Set when a Claude Code session started the host. This run is a session of its own, not that one's child.
  const { CLAUDECODE: _code, CLAUDE_CODE_ENTRYPOINT: _entry, ...env } = setup.env ?? process.env
  let child: ChildProcess
  // A stand-in a test passes gets the command as given.
  const args = claudeArguments(settings, request, sessionId, setup.directions, setup.chrome, mcpConfig)
  const started = setup.spawnProcess ? { command: setup.claude, args } : claudeCommand(setup.claude, args, { cwd: request.cwd, path: env.PATH })
  try {
    child = (setup.spawnProcess ?? spawn)(started.command, started.args, {
      cwd: request.cwd,
      env: {
        ...env,
        CLAUDE_CODE_EMIT_SESSION_STATE_EVENTS: '1',
        ...(request.conferenceTurn === true ? { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' } : {}),
      },
      // Its own process group, so a signal reaches Claude and what it starts in that group. Claude starts its Bash
      // commands in groups of their own and ends them itself on SIGTERM, so every way to end a run sends SIGTERM first.
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
    })
  } catch (error) {
    return { ...result, error: startFailure(error, setup.claude, request.cwd) }
  }

  const stream = new ClaudeStream({ cwd: request.cwd, auto: autoCompacts(env) })
  // A reading takes the window its model last reported until the session reports its own, which is remembered.
  const reading = (context: AgentContext) => setup.windows?.reading(stream.model, context) ?? context
  const record = sessionWriter(request.sessionFile)
  const signalAll = setup.signalGroup ?? signalGroup
  const timers: NodeJS.Timeout[] = []
  const asking = new Map<string, AbortController>()
  // Hobkin's own control requests that wait for Claude's answer, by the id each went with.
  const answers = new Map<string, { resolve: (response: Record<string, unknown>) => void; reject: (error: Error) => void }>()
  // The messages sent to interrupt a turn that Claude has not taken yet, by the id each went with, and the wait for them.
  const interrupting = new Set<string>()
  let untaken: NodeJS.Timeout | null = null
  let queue = Promise.resolve()
  let exited = false
  let inputOpen = true
  let takesMessages = false
  let sessionState: 'idle' | 'running' | 'requires_action' | undefined
  let resultSeen = false
  let stopping = false
  let forced = false
  let failure: unknown = null
  let stderr = ''
  let unwatch = () => {}

  // Exit revokes the right to signal the group: its id may belong to another process by then.
  const kill = (signal: Signal) => {
    if (exited) return
    try {
      signalAll(child, signal)
    } catch {
      // Already gone.
    }
  }
  const closed = new Promise<{ code: number | null; signal: string | null }>((resolve) => {
    let done = false
    const finish = (code: number | null, signal: string | null) => {
      if (done) return
      done = true
      exited = true
      inputOpen = false
      takesMessages = false
      for (const timer of timers) clearTimeout(timer)
      for (const controller of asking.values()) controller.abort()
      for (const waiting of answers.values()) waiting.reject(Error(TURN_ENDED))
      answers.clear()
      unwatch()
      resolve({ code, signal })
    }
    child.on('error', (error) => {
      if (child.pid !== undefined) return
      failure = error
      finish(null, null)
    })
    child.once('exit', (code, signal) => {
      exited = true
      // Close waits for its output to end. Something it left behind could hold that open.
      timers.push(later(() => {
        child.stdout?.destroy()
        child.stderr?.destroy()
        finish(code, signal)
      }, 1000))
    })
    child.once('close', (code, signal) => finish(code, signal))
  })
  if (child.pid === undefined) {
    await closed
    return { ...result, error: startFailure(failure, setup.claude, request.cwd) }
  }
  timing.spawned(sessionId)
  unwatch = killAtExit(() => kill('SIGTERM'))

  const write = (line: object) => {
    if (inputOpen && child.stdin?.writable) child.stdin.write(`${JSON.stringify(line)}\n`)
  }
  // An answer can no longer reach Claude, so a question still up for it goes away.
  const endInput = () => {
    if (!inputOpen) return
    inputOpen = false
    takesMessages = false
    child.stdin?.end()
    for (const controller of asking.values()) controller.abort()
  }
  const respond = (response: Record<string, unknown>) => write({ type: 'control_response', response })
  const emit = (events: PiEvent[]) => {
    for (const event of events) {
      try {
        onEvent(event.type === CONTEXT_EVENT ? { ...event, context: reading(event.context as AgentContext) } : event)
      } catch {
        // What is drawn must not fail the run.
      }
    }
  }

  const askingSetup: AskingSetup = {
    ask: setup.ask, from: setup.title, retryMs: setup.askRetryMs, giveUpMs: setup.askGiveUpMs,
  }
  // Claude waits on each of these, so every one gets an answer, one question at a time, unless Claude withdraws it.
  const control = (line: ClaudeRecord) => {
    const id = typeof line.request_id === 'string' ? line.request_id : ''
    const body = isRecord(line.request) ? line.request : {}
    if (!id) return
    if (body.subtype !== 'can_use_tool') return respond({ subtype: 'error', request_id: id, error: `Unsupported control request: ${clean(body.subtype)}` })
    if (!inputOpen) return
    // Stream-json may omit the session envelope, but an explicit child, replay, or foreign session is not this dispatch.
    const own = line.parent_tool_use_id == null && body.parent_tool_use_id == null && body.agent_id == null
      && line.isReplay !== true && (line.session_id == null || line.session_id === sessionId)
    const controller = new AbortController()
    asking.set(id, controller)
    queue = queue
      .then(async () => {
        if (controller.signal.aborted) return
        try {
          const reply = await answerToolRequest(body as ToolRequest, own
            ? { ...askingSetup, canWriteBookkeepingFile: options.canWriteBookkeepingFile } : askingSetup, controller.signal)
          if (reply && !controller.signal.aborted) respond({ subtype: 'success', request_id: id, response: reply })
        } catch {
          if (!controller.signal.aborted) respond({ subtype: 'error', request_id: id, error: 'The question could not be asked.' })
        }
      })
      .finally(() => asking.delete(id))
  }

  /** One of Hobkin's own control requests, answered by Claude's response to it. Nothing reaches Claude once its input closed. */
  const askClaude = (request: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      if (!inputOpen) return reject(Error(TURN_ENDED))
      const id = `hobkin-${randomUUID()}`
      answers.set(id, { resolve, reject })
      write({ type: 'control_request', request_id: id, request })
    })
  /** Claude's answer to one of Hobkin's own requests: what it holds now, or its refusal in its words. Others' are not Hobkin's. */
  const answered = (line: ClaudeRecord) => {
    const response = isRecord(line.response) ? line.response : {}
    const id = String(response.request_id)
    const waiting = answers.get(id)
    if (!waiting) return

    answers.delete(id)
    if (response.subtype === 'success') waiting.resolve(isRecord(response.response) ? response.response : {})
    else waiting.reject(Error(clean(response.error).trim().slice(0, MAX_ERROR) || 'Claude Code refused it.'))
  }
  // What the turn runs on now, as Claude Code's own words: the settings' model, and the level it started with.
  const holds: { model: string; effort: string | null } = { model: settings.model, effort: levelOf(settings.effort, request) ?? null }
  let reportedModel: string | null = null
  let acknowledgedEffort: string | null = null
  const reportModel = (value: unknown, effort?: unknown) => {
    // Only identifiers cross into the window. A launch flag is not a runtime effort reading.
    reportedModel = typeof value === 'string' && /^[\w-][\w.:\[\]-]{0,159}$/.test(value) ? value : null
    const level = typeof effort === 'string' && EFFORTS.get(effort) === effort ? effort : acknowledgedEffort
    if (setup.pinned) {
      result.model = reportedModel ? `claude-code/${reportedModel}` : undefined
      result.effort = level ?? undefined
    }
    setup.onBinding?.(reportedModel, level)
  }
  const changeBinding: ClaudeChild['changeBinding'] = async ({ model, effort }) => {
    if (model !== undefined) {
      const answer = await askClaude({ subtype: 'set_model', model })
      holds.model = model
      reportModel(answer.model)
    }
    if (effort !== undefined) {
      await askClaude({ subtype: 'apply_flag_settings', settings: { effortLevel: effort } })
      holds.effort = effort
      acknowledgedEffort = effort
      reportModel(reportedModel, effort)
    }
    return { model: `claude-code/${holds.model}`, effort: holds.effort }
  }

  /** Claude took a message, which it names by the id the message went with. */
  const taken = (id: string) => {
    if (!interrupting.delete(id)) return
    // Any earlier result belonged to the interrupted turn; clear it so a trailing idle event cannot close input.
    resultSeen = false
    if (interrupting.size) return
    if (untaken) clearTimeout(untaken)
    untaken = null
  }
  /**
   * A result and an idle session end input (older CLIs report only the result). Claude may still have helpers working
   * after a result. The turn an interrupting message stopped ends with a result too, and that is not the run's end: Claude
   * takes the message next, within about a second, and the run goes on taking messages until the turn it starts ends.
   * A message Claude never takes ends the wait, so the run is not held open for good.
   */
  const turnEnded = () => {
    if (!interrupting.size) return endInput()
    if (untaken) return

    untaken = later(() => {
      interrupting.clear()
      endInput()
    }, interruptTakeMs)
    timers.push(untaken)
  }

  let prompted = false
  let rejected: ClaudeRecord | undefined
  let quota: QuotaSignal | null = null
  const take = (line: ClaudeRecord) => {
    timing.observe(line)
    if (line.type === 'control_request') return control(line)
    if (line.type === 'control_cancel_request') return asking.get(String(line.request_id))?.abort()
    if (line.type === 'control_response') return answered(line)
    if (line.type === 'user' && line.isReplay === true && typeof line.uuid === 'string') taken(line.uuid)
    if (line.session_id === sessionId && line.parent_tool_use_id == null && line.isReplay !== true) {
      const effort = line.perTurnEffort ?? line.effort
      if (line.type === 'system' && line.subtype === 'init') reportModel(line.model, effort)
      else if (line.type === 'assistant' && isRecord(line.message) && line.message.role === 'assistant' && line.message.model !== '<synthetic>') {
        reportModel(line.message.model, effort)
      }
    }
    if (line.type === 'result') quota = null
    if (prompted && line.parent_tool_use_id == null && line.isReplay !== true && (!line.session_id || line.session_id === sessionId)) {
      if (line.type === 'rate_limit_event' && isRecord(line.rate_limit_info)) {
        rejected = line.rate_limit_info.status === 'rejected' ? { ...line.rate_limit_info, code: 'rate_limit' } : undefined
      } else if (line.type === 'assistant') {
        rejected = line.error === 'rate_limit' ? rejected ?? { code: 'rate_limit' } : undefined
      } else if (line.type === 'result') {
        // A rate-limit event can precede a successful retry. Only the last failed result has authority.
        const end = outcome(line)
        if ('error' in end) quota = quotaSignal({ ...line, message: end.error, metadata: rejected })
        rejected = undefined
      }
    }
    if (line.type === 'result') resultSeen = true
    const { events, lines } = stream.accept(line)
    record(lines)
    emit(events)
    if (line.session_id === sessionId && line.parent_tool_use_id == null && line.type === 'system' && line.subtype === 'session_state_changed') {
      if (line.state === 'idle' || line.state === 'running' || line.state === 'requires_action') sessionState = line.state
      if (line.state === 'idle' && resultSeen) turnEnded()
    }
    if (line.type === 'result' && resultSeen && (!sessionState || sessionState === 'idle')) turnEnded()
  }
  if (child.stdout) {
    readLines(child.stdout, (text) => {
      try {
        const line: unknown = JSON.parse(text)
        if (isRecord(line)) take(line)
      } catch {
        // A record this cannot read is left out. Throwing here would take the host down with it.
      }
    })
  }
  child.stderr?.on('data', (chunk) => {
    stderr = (stderr + String(chunk)).slice(-MAX_STDERR)
  })
  // Claude gone breaks its input pipe. How the run ended says why.
  child.stdin?.on('error', () => {})

  const stop = () => {
    if (stopping || exited) return
    stopping = true
    write({ type: 'control_request', request_id: `hobkin-${randomUUID()}`, request: { subtype: 'interrupt' } })
    endInput()
    timers.push(
      later(() => kill('SIGTERM'), stopMs),
      later(() => kill('SIGKILL'), killMs),
    )
  }
  request.signal?.addEventListener('abort', stop, { once: true })
  const handle: ClaudeChild = {
    closed,
    force: () => {
      if (exited) return
      forced = true
      endInput()
      kill('SIGTERM')
      timers.push(later(() => kill('SIGKILL'), forceGraceMs))
    },
    terminate: () => kill('SIGTERM'),
    changeBinding,
  }

  try {
    onControl(handle)
  } catch (error) {
    endInput()
    kill('SIGTERM')
    timers.push(later(() => kill('SIGKILL'), killMs))
    await closed
    request.signal?.removeEventListener('abort', stop)
    return { ...result, error: clean((error as Error | null)?.message ?? error).slice(0, MAX_ERROR) }
  }
  if (!stopping && !forced && !exited) {
    prompted = true
    write(userMessage(request.prompt, sessionId, request.images))
    timing.prompted()
    takesMessages = true
    try {
      onReady(async (message, images, how = 'steer') => {
        if (!takesMessages || exited || !child.stdin?.writable) throw Object.assign(Error('That check has finished.'), { notQueued: true })
        // Alt+Up: Claude keeps what waits for it and gives none of it back, so nothing is written and nothing comes out.
        if (how === 'take-back') return { steering: [], followUp: [] }

        const said = userMessage(message ?? '', sessionId, images)
        // Control+Command+Enter: the turn under way stops for the message, which Claude takes next. Sent any other way, Claude
        // takes a message only once its turn has ended, however long that is.
        if (how === 'interrupt') {
          for (const controller of asking.values()) controller.abort()
          interrupting.add(said.uuid)
          write({ type: 'control_request', request_id: `hobkin-${randomUUID()}`, request: { subtype: 'interrupt' } })
        }
        resultSeen = false
        write(said)
        return { disposition: 'queued' as const }
      })
    } catch {
      // The run goes on without taking messages.
    }
  }

  const ended = await closed
  request.signal?.removeEventListener('abort', stop)
  const rest = stream.end()
  record(rest.lines)
  emit(rest.events)

  result.sessionId = stream.sessionId
  if (!setup.pinned && stream.model) result.model = `claude-code/${stream.model}`
  if (stream.sessionId) result.tokens = stream.tokens
  const context = stream.context
  if (context) result.context = reading(context)
  const last = stream.result
  const usd = last?.total_cost_usd
  const costSession = stream.sessionId ?? (typeof last?.session_id === 'string' ? last.session_id : null)
  if (typeof usd === 'number' && Number.isFinite(usd) && usd >= 0 && costSession) {
    result.cost = { usd, kind: 'estimate', cumulative: true, sessionId: costSession }
  }

  const earlier = stream.earlierReplies
    .map((entry) => ({ text: clean(entry.text), at: entry.at }))
    .filter((entry) => entry.text.trim())

  if (stopping || forced) {
    if (last && last.subtype === 'success' && last.is_error !== true && typeof last.result === 'string') {
      const kept = clean(last.result)
      if (kept.trim()) earlier.push({ text: kept, at: stream.resultAt ?? Date.now() })
    }
    if (earlier.length) result.earlierReplies = earlier
    result.status = 'interrupted'
    result.error = 'Claude Code was stopped before it finished.'
    return result
  }
  if (earlier.length) result.earlierReplies = earlier
  const ending = last ? outcome(last) : { error: exitedEarly(ended, stderr) }
  if ('text' in ending) {
    result.status = 'completed'
    result.text = ending.text
    return result
  }
  if (quota && last) {
    result.quota = quota
    result.sessionId ??= costSession
    if (reportedModel) result.model = `claude-code/${reportedModel}`
  }
  result.error = ending.error.slice(0, MAX_ERROR)
  const said = stream.failed(result.error)
  if (said) record([said])
  return result
}
