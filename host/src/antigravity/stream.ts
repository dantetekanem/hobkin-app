import { randomUUID } from 'node:crypto'
import type { ImageContent } from 'hobkin/src/cli/application.mjs'
import type { AgentContext } from '#shared/protocol/context.ts'
import type { EarlierReply } from '#shared/protocol/hobkins.ts'
import type { PiEvent, SessionLine } from '../claude-code/stream.ts'

/**
 * Translates Antigravity CLI's ACP `session/update` notifications and `PromptResponse` into:
 * 1. Canonical Pi activity events (`PiEvent`) so Hobkin's dock, pulse, rendering blocks (`ShellGroup`, `ChangeBlock`,
 *    `Looks`, `SkillsLine`, `TaskList`), and `ContextMeter` work identically to Pi.
 * 2. Valid `parentId`-chained Pi v3 session JSONL lines (`SessionLine`) so finished turns restore across restarts
 *    (`older-steps.ts`, `job-session.ts`, `hobkin-images.mjs`) and Work accounts token usage accurately.
 *
 * Pure: performs no filesystem or process I/O.
 */

export interface AntigravityStreamOptions {
  cwd: string
  /** Whether Antigravity CLI compacts automatically (true by default). */
  auto?: boolean | null
  /** Last entry ID already persisted in a continued durable session JSONL, so new lines chain seamlessly. */
  lastParentId?: string | null
  /** Whether the session header was already written to `sessionFile`. */
  hasHeader?: boolean
  now?: () => Date
  newId?: () => string
}

export interface NormalizedToolCall {
  name: string
  args: Record<string, unknown>
}

interface PendingTool {
  id: string
  rawName: string
  name: string
  args: Record<string, unknown>
  started: boolean
  ended: boolean
}

const CONTEXT_EVENT = 'hobkin_context'
const MAX_OUTPUT_PERSIST = 32_768
const MAX_FAILURE = 2000

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')
const countOf = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : 0)
const positiveInt = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : null

/** Extracts ACP diff hunks from `tool_call_update.content` (`[{ type: 'diff', path, oldText, newText }]`). */
function diffFromContent(content: unknown): { path?: string; oldText?: string; newText?: string } | null {
  if (!Array.isArray(content)) return null
  for (const item of content) {
    if (!isRecord(item) || item.type !== 'diff') continue
    return {
      ...(typeof item.path === 'string' ? { path: item.path } : {}),
      ...(typeof item.oldText === 'string' ? { oldText: item.oldText } : {}),
      ...(typeof item.newText === 'string' ? { newText: item.newText } : {}),
    }
  }
  return null
}

/**
 * Normalizes an Antigravity CLI tool name + PascalCase arguments into Hobkin's canonical Pi tool shape so
 * `steps.ts`, `skills.ts`, and `tasks.ts` render shell commands, diffs, reads, searches, skills, and checklists natively.
 */
export function normalizeAntigravityTool(
  rawName: string,
  rawArgs: Record<string, unknown>,
  content?: unknown,
): NormalizedToolCall {
  const args = isRecord(rawArgs) ? rawArgs : {}
  const diff = diffFromContent(content)

  switch (rawName) {
    case 'run_command': {
      const command = textOf(args.CommandLine) || textOf(args.command)
      return { name: 'bash', args: { command } }
    }
    case 'read_file': {
      const path = textOf(args.Path) || textOf(args.path)
      const start = positiveInt(args.StartLine)
      const end = positiveInt(args.EndLine)
      const limit = start && end && end >= start ? end - start + 1 : positiveInt(args.limit) ?? undefined
      return {
        name: 'read',
        args: {
          path,
          ...(start ? { offset: start } : {}),
          ...(limit ? { limit } : {}),
        },
      }
    }
    case 'write_file': {
      const path = textOf(args.Path) || textOf(args.path) || diff?.path || ''
      const text = typeof args.Content === 'string' ? args.Content : typeof args.content === 'string' ? args.content : (diff?.newText ?? '')
      return { name: 'write', args: { path, content: text } }
    }
    case 'edit_file':
    case 'replace_file_content':
    case 'multi_replace_file_content': {
      const path = textOf(args.Path) || textOf(args.TargetFile) || textOf(args.path) || diff?.path || ''
      if (Array.isArray(args.Edits)) {
        const edits = args.Edits.filter(isRecord).map((e) => ({
          oldText: textOf(e.Target) || textOf(e.oldText),
          newText: textOf(e.Replacement) || textOf(e.newText),
        }))
        return { name: 'edit', args: { path, edits } }
      }
      if (Array.isArray(args.ReplacementChunks)) {
        const edits = args.ReplacementChunks.filter(isRecord).map((e) => ({
          oldText: textOf(e.TargetContent),
          newText: textOf(e.ReplacementContent),
        }))
        return { name: 'edit', args: { path, edits } }
      }
      const oldText =
        typeof args.Target === 'string'
          ? args.Target
          : typeof args.TargetContent === 'string'
            ? args.TargetContent
            : typeof args.oldText === 'string'
              ? args.oldText
              : (diff?.oldText ?? '')
      const newText =
        typeof args.Replacement === 'string'
          ? args.Replacement
          : typeof args.ReplacementContent === 'string'
            ? args.ReplacementContent
            : typeof args.newText === 'string'
              ? args.newText
              : (diff?.newText ?? '')
      return { name: 'edit', args: { path, oldText, newText } }
    }
    case 'list_dir': {
      const path = textOf(args.DirectoryPath) || textOf(args.Path) || textOf(args.path)
      return { name: 'ls', args: path ? { path } : {} }
    }
    case 'grep_search': {
      const pattern = textOf(args.Query) || textOf(args.pattern)
      const path = textOf(args.SearchPath) || textOf(args.path)
      return { name: 'grep', args: { pattern, ...(path ? { path } : {}) } }
    }
    case 'find_by_name': {
      const pattern = textOf(args.Pattern) || textOf(args.pattern)
      const path = textOf(args.SearchDirectory) || textOf(args.path)
      return { name: 'find', args: { pattern, ...(path ? { path } : {}) } }
    }
    case 'search_web': {
      const query = textOf(args.query) || textOf(args.Query)
      return { name: 'web_search', args: { query } }
    }
    case 'mcp_hobkin_browser_run':
      return { name: 'browser_run', args }
    default:
      return { name: rawName || 'tool', args }
  }
}

const RUN_CMD_HEADER = /^Command exited with code (\d+)\.(?:\s*\n+Command output:\n?)?/

/** Formats ACP `rawOutput` / `content` into clean text matching Hobkin's Pi renderer expectations. */
export function formatAntigravityToolOutput(
  rawName: string,
  rawOutput: unknown,
  content: unknown,
  failed: boolean,
): { text: string; isError: boolean } {
  let exitCode: number | null = null
  let text = ''

  if (isRecord(rawOutput)) {
    if (typeof rawOutput.exit_code === 'number' && Number.isFinite(rawOutput.exit_code)) {
      exitCode = rawOutput.exit_code
    }
    if (typeof rawOutput.output === 'string') text = rawOutput.output
    else if (typeof rawOutput.error === 'string') text = rawOutput.error
    else if (typeof rawOutput.result === 'string') text = rawOutput.result
    else if (Object.keys(rawOutput).length > 0) text = JSON.stringify(rawOutput)
  } else if (typeof rawOutput === 'string') {
    text = rawOutput
  } else if (Array.isArray(content)) {
    const parts: string[] = []
    for (const block of content) {
      if (!isRecord(block)) continue
      if (block.type === 'content' && isRecord(block.content) && typeof block.content.text === 'string') {
        parts.push(block.content.text)
      } else if (block.type === 'text' && typeof block.text === 'string') {
        parts.push(block.text)
      }
    }
    text = parts.join('\n')
  }

  let isError = failed
  if (rawName === 'run_command') {
    const header = RUN_CMD_HEADER.exec(text)
    if (header) {
      if (exitCode === null) exitCode = Number(header[1])
      text = text.slice(header[0].length)
    }
    if (exitCode !== null && exitCode !== 0) {
      isError = true
      const trimmed = text.replace(/\s+$/, '')
      text = `${trimmed ? `${trimmed}\n\n` : ''}Command exited with code ${exitCode}`
    }
  }

  return { text, isError }
}

const messageStart = (): PiEvent => ({ type: 'message_start', message: { role: 'assistant' } })
const textDelta = (delta: string): PiEvent => ({
  type: 'message_update',
  assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta },
})
const thoughtDelta = (delta: string): PiEvent => ({
  type: 'message_update',
  assistantMessageEvent: { type: 'thinking_delta', contentIndex: 0, delta },
})
const messageEnd = (role: 'assistant' | 'user', text: string, images: readonly unknown[] = []): PiEvent => ({
  type: 'message_end',
  message: { role, content: [{ type: 'text', text }, ...images] },
})

export const userReceipt = (text: string, images: readonly ImageContent[] = []): PiEvent => messageEnd('user', text, images)

export class AntigravityStream {
  sessionId: string | null = null
  model: string | null = null
  /** Fresh tokens (input + cacheWrite + output) accumulated across this run's prompts. */
  tokens = 0
  /** Latest final assistant text produced during this run. */
  lastText = ''
  /** Completed replies emitted earlier in this run before a steer or follow-up produced a later reply. */
  earlierReplies: EarlierReply[] = []
  /** Session title emitted via `session_info_update`, if any. */
  title: string | null = null

  private holds: number | null = null
  private window: number | null = null
  private compacting = false
  private readonly auto: boolean | null
  private told: string | null = null

  private readonly cwd: string
  private readonly now: () => Date
  private readonly newId: () => string
  private parentId: string | null
  private headerWritten: boolean

  private working = false
  private openText: string | null = null
  private lastTextAt: number | null = null
  private turnText = ''
  private readonly tools = new Map<string, PendingTool>()
  private assistantBlocks: Record<string, unknown>[] = []
  private pendingToolResults: SessionLine[] = []
  private readonly finishedTextSegments: string[] = []

  constructor({
    cwd,
    auto = true,
    lastParentId = null,
    hasHeader = false,
    now = () => new Date(),
    newId = randomUUID,
  }: AntigravityStreamOptions) {
    this.cwd = cwd
    this.auto = auto
    this.parentId = lastParentId
    this.headerWritten = hasHeader
    this.now = now
    this.newId = newId
  }

  /** The last completed response, separate from any progress earlier in the prompt. */
  get finalMessage(): string {
    return this.finishedTextSegments.at(-1) ?? ''
  }

  get lastEntryId(): string | null {
    return this.parentId
  }

  /** True while any ACP tool call in the current step has not yet reached a terminal state. */
  get hasRunningTools(): boolean {
    for (const tool of this.tools.values()) {
      if (!tool.ended) return true
    }
    return false
  }

  get context(): AgentContext | null {
    if (this.holds === null && this.window === null && !this.compacting && this.told === null) return null
    return {
      engine: 'antigravity',
      tokens: this.holds,
      window: this.window,
      auto: this.auto,
      ...(this.compacting ? { compacting: true } : {}),
    }
  }

  /** Initializes session identity and writes the Pi v3 session header if not yet written. */
  startSession(sessionId: string, model: string | null = null, window: number | null = null): { events: PiEvent[]; lines: SessionLine[] } {
    const events: PiEvent[] = []
    const lines: SessionLine[] = []
    this.sessionId = sessionId
    if (model) this.model = model
    if (window !== null && window > 0) this.window = window
    if (!this.headerWritten) {
      this.headerWritten = true
      lines.push({
        type: 'session',
        version: 3,
        id: sessionId,
        timestamp: this.now().toISOString(),
        cwd: this.cwd,
      })
    }
    this.tell(events)
    return { events, lines }
  }

  /** Records the user prompt into the `parentId`-chained session JSONL and begins the turn. */
  beginPrompt(
    prompt: string,
    images: readonly ImageContent[] = [],
    isCompactCommand = false,
  ): { events: PiEvent[]; lines: SessionLine[] } {
    const events: PiEvent[] = []
    const lines: SessionLine[] = []
    if (!this.working) {
      this.working = true
      events.push({ type: 'agent_start' })
    }
    this.closeOpenText(events)
    this.keepEarlierReply()
    events.push({ type: 'turn_start' })
    this.turnText = ''
    this.lastTextAt = null
    this.finishedTextSegments.length = 0
    if (isCompactCommand) {
      this.compacting = true
    }

    const imageBlocks = images.map((img) => ({ type: 'image', data: img.data, mimeType: img.mimeType }))
    const content: Record<string, unknown>[] = [{ type: 'text', text: prompt }, ...imageBlocks]
    this.appendMessage(lines, { role: 'user', content, timestamp: this.now().getTime() })
    this.tell(events)
    return { events, lines }
  }

  /**
   * Records an admitted mid-turn steered user message into the session JSONL and emits `message_end` (`role: 'user'`)
   * so Hobkin's runner confirms delivery (`✓✓`) once Antigravity accepts it into the turn.
   */
  recordUserMessage(
    prompt: string,
    images: readonly ImageContent[] = [],
    isCompactCommand = false,
    confirmedByReply = false,
  ): { events: PiEvent[]; lines: SessionLine[] } {
    const events: PiEvent[] = []
    const lines: SessionLine[] = []
    // ACP streams the answer before resolving its request. A late receipt must not close or erase that answer.
    if (!confirmedByReply) {
      this.closeOpenText(events)
      this.keepEarlierReply()
      this.flushAssistantAndResults(lines)
      this.turnText = ''
      this.lastTextAt = null
      this.finishedTextSegments.length = 0
    }
    if (isCompactCommand) {
      this.compacting = true
    }

    const imageBlocks = images.map((img) => ({ type: 'image', data: img.data, mimeType: img.mimeType }))
    const content: Record<string, unknown>[] = [{ type: 'text', text: prompt }, ...imageBlocks]
    this.appendMessage(lines, { role: 'user', content, timestamp: this.now().getTime() })
    events.push(messageEnd('user', prompt, imageBlocks))
    this.tell(events)
    return { events, lines }
  }

  /** Accumulates token usage from a superseded or cancelled `session/prompt` response before the turn ends. */
  recordUsage(result: Record<string, unknown>): void {
    const usageRaw = isRecord(result.usage) ? result.usage : null
    if (!usageRaw) return
    const input = countOf(usageRaw.inputTokens)
    const output = countOf(usageRaw.outputTokens) + countOf(usageRaw.thoughtTokens)
    const cacheWrite = countOf(usageRaw.cachedWriteTokens)
    this.tokens += input + cacheWrite + output
  }

  /** Marks compaction in progress (called from `/compact` or an active `CHECKPOINT` in `transcript.jsonl`). */
  beginCompacting(): PiEvent[] {
    const events: PiEvent[] = []
    if (!this.compacting) {
      this.compacting = true
      this.tell(events)
    }
    return events
  }

  /** Marks compaction finished: clears `compacting` and resets tokens to unknown (`?/<window>`) until next `usage_update`. */
  endCompacting(): PiEvent[] {
    const events: PiEvent[] = []
    this.compacting = false
    this.holds = null
    this.tell(events)
    return events
  }

  /** Processes one ACP `session/update` payload (`params.update`). */
  acceptUpdate(update: Record<string, unknown>): { events: PiEvent[]; lines: SessionLine[] } {
    const events: PiEvent[] = []
    const lines: SessionLine[] = []
    const kind = textOf(update.sessionUpdate)

    if (kind === 'session_info_update') {
      const title = textOf(update.title).trim()
      if (title) this.title = title
      return { events, lines }
    }

    if (kind === 'usage_update') {
      // `usage_update` is emitted once a model response completes; close any open assistant text block so replies
      // finished while waiting on background subagents transition out of `writing` immediately instead of hanging open.
      this.closeOpenText(events)
      const size = positiveInt(update.size)
      if (size !== null) this.window = size
      if (typeof update.used === 'number' && Number.isFinite(update.used) && update.used >= 0) {
        // Ignore the compaction call's own usage while compacting; real post-compact count arrives on next turn.
        if (!this.compacting) this.holds = Math.round(update.used)
      }
      this.tell(events)
      return { events, lines }
    }

    if (kind === 'config_option_update') {
      const opts = Array.isArray(update.configOptions) ? update.configOptions.filter(isRecord) : []
      const modelOpt = opts.find((o) => o.id === 'model')
      if (typeof modelOpt?.currentValue === 'string' && modelOpt.currentValue) {
        this.model = modelOpt.currentValue
      }
      return { events, lines }
    }

    if (kind === 'agent_thought_chunk') {
      const content = isRecord(update.content) ? update.content : {}
      const delta = textOf(content.text)
      if (delta) events.push(thoughtDelta(delta))
      return { events, lines }
    }

    if (kind === 'agent_message_chunk') {
      const content = isRecord(update.content) ? update.content : {}
      const delta = textOf(content.text)
      if (!delta) return { events, lines }
      this.ensureWorking(events)
      if (this.openText === null) {
        this.openText = ''
        if (this.lastTextAt === null) this.lastTextAt = this.now().getTime()
        events.push(messageStart())
      }
      this.openText += delta
      this.turnText += delta
      events.push(textDelta(delta))
      return { events, lines }
    }

    if (kind === 'tool_call' || kind === 'tool_call_update') {
      this.handleToolUpdate(update, kind === 'tool_call', events, lines)
      return { events, lines }
    }

    return { events, lines }
  }

  private handleToolUpdate(
    update: Record<string, unknown>,
    isStart: boolean,
    events: PiEvent[],
    lines: SessionLine[],
  ): void {
    const id = textOf(update.toolCallId)
    if (!id) return
    this.ensureWorking(events)

    const existing = this.tools.get(id)
    const rawName = textOf(update.name) || existing?.rawName || textOf(update.title) || 'tool'
    const rawArgs = isRecord(update.args)
      ? update.args
      : isRecord(update.rawInput)
        ? update.rawInput
        : existing
          ? undefined
          : {}
    const normalized = rawArgs !== undefined
      ? normalizeAntigravityTool(rawName, rawArgs, update.content)
      : { name: existing!.name, args: existing!.args }

    const status = textOf(update.status)
    const isTerminal = status === 'completed' || status === 'failed' || status === 'cancelled'

    let entry = existing
    if (!entry) {
      this.closeOpenText(events)
      entry = {
        id,
        rawName,
        name: normalized.name,
        args: normalized.args,
        started: true,
        ended: false,
      }
      this.tools.set(id, entry)
      this.assistantBlocks.push({ type: 'toolCall', id, name: entry.name, arguments: entry.args })
      events.push({
        type: 'tool_execution_start',
        toolCallId: id,
        toolName: entry.name,
        args: entry.args,
      })
    } else {
      // Update args if later `tool_call_update` supplies richer diff/args.
      if (rawArgs !== undefined || diffFromContent(update.content)) {
        const merged = normalizeAntigravityTool(entry.rawName, rawArgs ?? {}, update.content)
        if (Object.keys(merged.args).length > 0) entry.args = merged.args
      }
      if (!isStart && !isTerminal && (update.rawOutput !== undefined || update.content !== undefined)) {
        const partial = formatAntigravityToolOutput(entry.rawName, update.rawOutput, update.content, false)
        if (partial.text) {
          events.push({
            type: 'tool_execution_update',
            toolCallId: id,
            toolName: entry.name,
            partialResult: { content: [{ type: 'text', text: partial.text }] },
          })
        }
      }
    }

    if (isTerminal && !entry.ended) {
      entry.ended = true
      const failed = status === 'failed' || status === 'cancelled'
      const formatted = formatAntigravityToolOutput(entry.rawName, update.rawOutput, update.content, failed)
      // Update any stored toolCall arguments on the pending assistant message with final diff-enriched args.
      for (const block of this.assistantBlocks) {
        if (block.type === 'toolCall' && block.id === id) block.arguments = entry.args
      }
      events.push({
        type: 'tool_execution_end',
        toolCallId: id,
        toolName: entry.name,
        isError: formatted.isError,
        result: { content: [{ type: 'text', text: formatted.text }] },
      })
      const persistedText = formatted.text.slice(0, MAX_OUTPUT_PERSIST)
      this.pendingToolResults.push({
        role: 'toolResult',
        toolCallId: id,
        toolName: entry.name,
        content: persistedText ? [{ type: 'text', text: persistedText }] : [],
        isError: formatted.isError,
        timestamp: this.now().getTime(),
      })
      // Flush once every tool call in the current assistant batch has finished.
      const anyRunning = [...this.tools.values()].some((t) => !t.ended)
      if (!anyRunning) {
        this.flushAssistantAndResults(lines)
      }
    }
  }

  /** Closes open text and marks any unfinished tools cancelled when an interrupting message replaces the active prompt. */
  cancelPrompt(): { events: PiEvent[]; lines: SessionLine[] } {
    const events: PiEvent[] = []
    const lines: SessionLine[] = []
    this.closeOpenText(events)
    for (const entry of this.tools.values()) {
      if (entry.ended) continue
      entry.ended = true
      events.push({
        type: 'tool_execution_end',
        toolCallId: entry.id,
        toolName: entry.name,
        isError: true,
        result: { content: [{ type: 'text', text: 'Cancelled.' }] },
      })
      this.pendingToolResults.push({
        role: 'toolResult',
        toolCallId: entry.id,
        toolName: entry.name,
        content: [{ type: 'text', text: 'Cancelled.' }],
        isError: true,
        timestamp: this.now().getTime(),
      })
    }
    this.flushAssistantAndResults(lines)
    this.tell(events)
    return { events, lines }
  }

  /** Called when `session/prompt` resolves with `{ stopReason, usage }`. */
  finishPrompt(
    result: Record<string, unknown>,
    wasCompact = false,
    keepWorking = false,
  ): { events: PiEvent[]; lines: SessionLine[]; text: string } {
    const events: PiEvent[] = []
    const lines: SessionLine[] = []

    this.closeOpenText(events)
    if (wasCompact) {
      this.compacting = false
      this.holds = null
    }

    const usageRaw = isRecord(result.usage) ? result.usage : null
    const input = countOf(usageRaw?.inputTokens)
    const output = countOf(usageRaw?.outputTokens) + countOf(usageRaw?.thoughtTokens)
    const cacheRead = countOf(usageRaw?.cachedReadTokens)
    const cacheWrite = countOf(usageRaw?.cachedWriteTokens)
    const totalTokens = countOf(usageRaw?.totalTokens) || input + output + cacheRead + cacheWrite
    const freshTokens = input + cacheWrite + output
    this.tokens += freshTokens

    const usage = { input, output, cacheRead, cacheWrite, totalTokens, cost: { total: 0 } }
    this.flushAssistantAndResults(lines, usage)

    events.push({ type: 'turn_end', message: { role: 'assistant', usage: { output } } })
    if (this.working && !keepWorking) {
      this.working = false
      events.push({ type: 'agent_end' })
    }
    this.tell(events)

    const text = this.finishedTextSegments.join('\n\n').trim() || this.turnText.trim()
    if (text) this.lastText = text
    return { events, lines, text }
  }

  /** Closes any open streaming state if the process aborted or exited before `PromptResponse`. */
  end(): { events: PiEvent[]; lines: SessionLine[] } {
    const events: PiEvent[] = []
    const lines: SessionLine[] = []
    this.closeOpenText(events)
    this.flushAssistantAndResults(lines)
    if (this.working) {
      this.working = false
      events.push({ type: 'agent_end' })
    }
    this.tell(events)
    return { events, lines }
  }

  /** Records a failure line into the session JSONL, matching Pi's error format. */
  failed(reason: string, mediaBlock?: { sessionId: string; checkpoint: number }): SessionLine | null {
    if (!this.sessionId) return null
    const lines: SessionLine[] = []
    this.appendMessage(lines, {
      role: 'assistant',
      provider: 'google',
      model: this.model ?? 'antigravity',
      content: [],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 } },
      stopReason: 'error',
      errorMessage: reason.slice(0, MAX_FAILURE),
      ...(mediaBlock ? { antigravityMediaBlock: mediaBlock } : {}),
      timestamp: this.now().getTime(),
    })
    return lines[0] ?? null
  }

  private keepEarlierReply(): void {
    const earlier = this.finishedTextSegments.join('\n\n').trim() || this.turnText.trim()
    if (!earlier) return
    this.earlierReplies.push({ text: earlier, at: this.lastTextAt ?? this.now().getTime() })
  }

  private ensureWorking(events: PiEvent[]): void {
    if (this.working) return
    this.working = true
    events.push({ type: 'agent_start' })
  }

  private closeOpenText(events: PiEvent[]): void {
    if (this.openText === null) return
    const text = this.openText
    this.openText = null
    events.push(messageEnd('assistant', text))
    if (text.trim()) {
      this.finishedTextSegments.push(text)
      this.assistantBlocks.push({ type: 'text', text })
    }
  }

  private flushAssistantAndResults(
    lines: SessionLine[],
    usage?: { input: number; output: number; cacheRead: number; cacheWrite: number; totalTokens: number; cost: { total: number } },
  ): void {
    const hasContent = this.assistantBlocks.length > 0
    const hasUsage = Boolean(usage && usage.totalTokens > 0)
    if (hasContent || hasUsage) {
      this.appendMessage(lines, {
        role: 'assistant',
        provider: 'google',
        model: this.model ?? 'antigravity',
        content: this.assistantBlocks,
        usage: usage ?? { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 } },
        stopReason: this.pendingToolResults.length > 0 ? 'toolUse' : 'stop',
        timestamp: this.now().getTime(),
      })
      this.assistantBlocks = []
    }
    for (const resultMsg of this.pendingToolResults) {
      this.appendMessage(lines, resultMsg)
    }
    this.pendingToolResults = []
  }

  private appendMessage(lines: SessionLine[], message: Record<string, unknown>): void {
    if (!this.sessionId) return
    const id = this.newId()
    const line: SessionLine = {
      type: 'message',
      id,
      parentId: this.parentId,
      timestamp: this.now().toISOString(),
      message,
    }
    this.parentId = id
    lines.push(line)
  }

  private tell(events: PiEvent[]): void {
    const context = this.context
    if (!context) return
    const said = JSON.stringify(context)
    if (said === this.told) return
    this.told = said
    events.push({ type: CONTEXT_EVENT, context })
  }
}
