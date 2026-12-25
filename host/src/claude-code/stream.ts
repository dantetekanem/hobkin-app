import { randomUUID } from 'node:crypto'
import type { AgentContext } from '#shared/protocol/context.ts'
import type { EarlierReply } from '#shared/protocol/hobkins.ts'

/**
 * Claude Code's stream, as a Pi run gives it (`033-claude-code-agents`). `claude -p --output-format stream-json` prints
 * one record per line. This turns them into the events hobkin's `JobActivity` reads from a Pi run, so the dock and the
 * agent canvas draw a Claude run unchanged and hobkin's pulse follows it (`pulse.mjs`), and into lines of a session
 * file in Pi's format, so Work reads its usage, its activity and its identity as it reads a Pi run's. Pure: nothing here
 * reads or writes anything.
 */

/** A record Claude Code printed. */
export type ClaudeRecord = Record<string, unknown>
/** An event as a Pi run gives it. */
export type PiEvent = Record<string, unknown>
/** A line for the run's session file. */
export type SessionLine = Record<string, unknown>

export interface StreamOptions {
  /** The folder the run works in, for the session file's header. */
  cwd: string
  /** Whether Claude Code compacts by itself (`autoCompacts` in `harness.ts`), for its context reading. Unknown when not given. */
  auto?: boolean | null
  now?: () => Date
  newId?: () => string
}

interface Usage {
  input: number
  output: number
  cacheRead: number
  cacheWrite: number
}

interface Reply {
  id: string
  model: string
  usage: Usage
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const recordsIn = (value: unknown): Record<string, unknown>[] => (Array.isArray(value) ? value.filter(isRecord) : [])
const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')
const tokensOf = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0)
const none = (): Usage => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })
const isEmpty = (usage: Usage) => !usage.input && !usage.output && !usage.cacheRead && !usage.cacheWrite
const fresh = (usage: Usage) => usage.input + usage.cacheWrite + usage.output
/** What a reply leaves in the context, as Pi counts it: its whole request, read from cache or not, and its output. */
const held = (usage: Usage) => usage.input + usage.cacheRead + usage.cacheWrite + usage.output
/** The event hobkin's runtime keeps a run's context reading from (`context-meter.mjs`). */
const CONTEXT_EVENT = 'hobkin_context'

/**
 * The window of the run's own model in Claude's count of the session (`result.modelUsage`), which also counts its
 * subagents' models: the model's own entry, one named after it, or the only one. Zero when none says.
 */
function windowOf(modelUsage: unknown, model: string | null): number {
  if (!isRecord(modelUsage)) return 0
  const counts = Object.entries(modelUsage).filter((entry): entry is [string, Record<string, unknown>] => isRecord(entry[1]))

  const own = model ? counts.find(([name]) => name === model) : undefined
  const namedAfter = model ? counts.find(([name]) => name.startsWith(model) || model.startsWith(name)) : undefined
  const only = counts.length === 1 ? counts[0] : undefined
  const count = own ?? namedAfter ?? only
  return count ? tokensOf(count[1].contextWindow) : 0
}
// How much of a failed call's words its session line keeps. hobkin's hold brief shows less of each.
const MAX_FAILURE = 2000

/** Claude's counts are running totals within a reply, so the largest seen is the latest. */
function merge(usage: Usage, counted: unknown): void {
  if (!isRecord(counted)) return
  usage.input = Math.max(usage.input, tokensOf(counted.input_tokens))
  usage.output = Math.max(usage.output, tokensOf(counted.output_tokens))
  usage.cacheRead = Math.max(usage.cacheRead, tokensOf(counted.cache_read_input_tokens))
  usage.cacheWrite = Math.max(usage.cacheWrite, tokensOf(counted.cache_creation_input_tokens))
}

/** The words in a message's content. Claude gives a string, or blocks with text and images among them. */
function textIn(content: unknown, separator: string): string {
  if (typeof content === 'string') return content
  return recordsIn(content)
    .filter((block) => block.type === 'text')
    .map((block) => textOf(block.text))
    .join(separator)
}

// Claude's Bash tool opens a failed command's result with "Exit code N". Pi's closes it with the line the canvas reads.
const EXIT = /^Exit code (\d+)\n?/
function piOutput(tool: string, text: string, isError: boolean): string {
  const exit = isError && /^bash$/i.test(tool) ? EXIT.exec(text) : null
  if (!exit) return text
  const printed = text.slice(exit[0].length)
  return `${printed ? `${printed}\n\n` : ''}Command exited with code ${exit[1]}`
}

/** The tools Claude Code starts a subagent with: `Agent`, which it once called `Task`. */
const AGENT_TOOLS = new Set(['Agent', 'Task'])
/** A subagent one of the run's own calls started: the description the call gave, and how it runs. */
interface Subagent {
  description: string
  /** Whether the call asked for it to work in the background. */
  background: boolean
  /** Whether the call returned while it went on working. Only such a one reports back on its own. */
  launched: boolean
}
// How much of a report's first line the row it is drawn on keeps.
const MAX_HEADLINE = 200
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()
/** A report's first line with words in it, without heading marks, for the row it is drawn on. */
function headline(text: string): string {
  const lines = text.split('\n').map((line) => line.replace(/^#+\s*/, '').trim())
  const first = lines.find(Boolean) ?? ''
  return first.length > MAX_HEADLINE ? `${first.slice(0, MAX_HEADLINE - 1)}…` : first
}

const messageStart = (): PiEvent => ({ type: 'message_start', message: { role: 'assistant' } })
const textDelta = (text: string): PiEvent => ({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text } })
const messageEnd = (role: 'assistant' | 'user', text: string, images: unknown[] = []): PiEvent => ({ type: 'message_end', message: { role, content: [{ type: 'text', text }, ...images] } })
/** Thinking or a tool call as Pi streams it. Only hobkin's pulse reads these (`pulse.mjs`): nothing draws them. */
const partUpdate = (type: string, index: unknown, delta?: string): PiEvent => ({
  type: 'message_update',
  assistantMessageEvent: { type, contentIndex: index, ...(delta === undefined ? {} : { delta }) },
})
/** A reply ended, with its whole output as Claude counts it. Its words were their own messages, so the count comes on its own. */
const replyEnd = (output: number): PiEvent => ({ type: 'turn_end', message: { role: 'assistant', usage: { output } } })
/**
 * A subagent one of the run's calls starts, for its row under the input (046-teams-layer, hobkin's `claude-agents.mjs`):
 * its description as its name, what it was asked, its type, and the model and effort the call named, if any.
 */
const subagentStart = (id: string, input: Record<string, unknown>): PiEvent => ({
  type: 'subagent_start',
  toolCallId: id,
  name: oneLine(textOf(input.description)),
  task: textOf(input.prompt),
  agentType: textOf(input.subagent_type),
  model: textOf(input.model),
  thinking: textOf(input.effort),
})

/** The images in a user message, as Pi names them, without their bytes: hobkin's runner counts them to match a note. */
const imagesIn = (content: unknown) =>
  recordsIn(content)
    .filter((block) => block.type === 'image')
    .map((block) => ({ type: 'image', mimeType: textOf(isRecord(block.source) ? block.source.media_type : undefined) }))

export class ClaudeStream {
  /** Claude's own session id, from its first `system` `init` record. */
  sessionId: string | null = null
  /** The model Claude says it runs. */
  model: string | null = null
  /** The fresh tokens the session lines hold: input, cache writes and output, as Work counts them. */
  tokens = 0
  /** The last `result` record. The run's last one decides how it ended. */
  result: ClaudeRecord | null = null
  /** When the last `result`'s text began (or when the result arrived if none streamed), in epoch ms. */
  resultAt: number | null = null
  /** Completed replies from earlier `result` records in this run, before a queued note produced a later result. */
  earlierReplies: EarlierReply[] = []

  /** How full the context is (083-context-meter): the latest reply's tokens, null after a compaction until the next one. */
  private holds: number | null = null
  /** The window of its model, from its first result. */
  private window: number | null = null
  private compacting = false
  private readonly auto: boolean | null
  /** The reading last told, as JSON, so one that did not change is not told again. */
  private told: string | null = null
  private readonly cwd: string
  private readonly now: () => Date
  private readonly newId: () => string
  /** The text block Claude is writing, opened by its stream events and closed by the record that carries it whole. */
  private open: { index: unknown; text: string } | null = null
  /** When the latest assistant text block began, in epoch ms, for stamping a superseded result's earlier reply. */
  private lastTextAt: number | null = null
  /** The largest running count of thinking tokens Claude gave for the reply under way. */
  private estimated = 0
  /** Receipts that arrived while a text block was open. Sent at once, they would split its words in two. */
  private held: PiEvent[] = []
  private reply: Reply | null = null
  private readonly recorded = new Set<string>()
  private readonly counted = none()
  private readonly tools = new Map<string, string>()
  /** The subagents the run's own calls started, by call id. */
  private readonly subagents = new Map<string, Subagent>()
  /** The call that launched each background subagent, by the agent id Claude gave it, for a notification that names only that. */
  private readonly launches = new Map<string, string>()
  /** Whether Claude works on a message: from the first sign of it to its result. */
  private working = false
  /** Whether the reply to come was asked for, by the message or by the tool results that went back. */
  private asked = false

  constructor({ cwd, auto = null, now = () => new Date(), newId = randomUUID }: StreamOptions) {
    this.auto = auto
    this.cwd = cwd
    this.now = now
    this.newId = newId
  }

  /** One record: the events it gives and the session lines it adds. */
  accept(record: ClaudeRecord): { events: PiEvent[]; lines: SessionLine[] } {
    const events: PiEvent[] = []
    const lines: SessionLine[] = []
    // Claude's own subagents report under their Agent call. Their work goes to the subagent's own row under the input,
    // never to the run's own feed, and each tool result's line names its tool.
    if (typeof record.parent_tool_use_id === 'string' && record.parent_tool_use_id) {
      this.subagentRecord(record.parent_tool_use_id, record, events, lines)
      return { events, lines }
    }
    if (record.type === 'stream_event' || record.type === 'assistant' || record.isReplay === true) this.start(events)
    if (record.type === 'system' && record.subtype === 'init') this.started(record, lines)
    else if (record.type === 'stream_event' && isRecord(record.event)) this.streamed(record.event, events, lines)
    else if (record.type === 'assistant' && isRecord(record.message)) this.assistant(record.message, events, lines)
    else if (record.type === 'user' && isRecord(record.message)) this.user(record, events, lines)
    // Claude Code's status says `compacting` while it compacts, and another status once it has finished.
    else if (record.type === 'system' && record.subtype === 'thinking_tokens') this.thinking(record, events)
    else if (record.type === 'system' && record.subtype === 'status') this.compacting = record.status === 'compacting'
    else if (record.type === 'system' && record.subtype === 'compact_boundary') {
      // What the context holds now is known again with the next reply.
      this.compacting = false
      this.holds = null
    } else if (record.type === 'system' && record.subtype === 'task_notification') this.reported(record, events)
    else if (record.type === 'system' && record.subtype === 'task_progress') this.progressed(record, events)
    else if (record.type === 'result') {
      this.close(events)
      this.rest(events)
      this.flush(lines)
      this.countElsewhere(record.modelUsage, lines)
      this.window = windowOf(record.modelUsage, this.model) || this.window
      if (this.result && this.result.subtype === 'success' && this.result.is_error !== true) {
        const earlier = textOf(this.result.result)
        if (earlier.trim()) this.earlierReplies.push({ text: earlier, at: this.resultAt ?? this.now().getTime() })
      }
      this.result = record
      this.resultAt = this.lastTextAt ?? this.now().getTime()
      this.lastTextAt = null
      this.estimated = 0
    }
    this.tell(events)
    return { events, lines }
  }

  /** The stream ended: words still open close as they stand, and the last reply's usage is recorded. */
  end(): { events: PiEvent[]; lines: SessionLine[] } {
    const events: PiEvent[] = []
    const lines: SessionLine[] = []
    this.close(events)
    this.rest(events)
    this.flush(lines)
    this.tell(events)
    return { events, lines }
  }

  /**
   * How full the context is now (083-context-meter), as hobkin's runtime keeps a reading: the latest reply's tokens, the
   * window of the run's model and whether Claude Code compacts by itself. Null before anything is known.
   */
  get context(): AgentContext | null {
    // Once a reading was told, a count that became unknown is told too, so the meter does not keep the old one.
    if (this.holds === null && this.window === null && !this.compacting && this.told === null) return null
    const usd = this.result?.total_cost_usd
    return {
      engine: 'claude',
      tokens: this.holds,
      ...(typeof usd === 'number' && Number.isFinite(usd) && usd >= 0 ? { sessionCostUsd: usd } : {}),
      window: this.window,
      auto: this.auto,
      ...(this.compacting ? { compacting: true } : {}),
    }
  }

  /** A reading that changed goes among the run's events. */
  private tell(events: PiEvent[]): void {
    const context = this.context
    if (!context) return

    const said = JSON.stringify(context)
    if (said === this.told) return
    this.told = said
    events.push({ type: CONTEXT_EVENT, context })
  }

  /** The line that says why the run failed, in the provider's words, as Pi records an error. Null before any session. */
  failed(reason: string): SessionLine | null {
    return this.sessionId ? this.line({ ...this.assistantMessage(none()), stopReason: 'error', errorMessage: reason }) : null
  }

  private started(record: ClaudeRecord, lines: SessionLine[]): void {
    if (this.sessionId || !textOf(record.session_id)) return
    this.sessionId = textOf(record.session_id)
    this.model = textOf(record.model) || null
    lines.push({
      type: 'session',
      version: 3,
      id: this.sessionId,
      timestamp: this.now().toISOString(),
      cwd: this.cwd,
    })
  }

  private streamed(event: Record<string, unknown>, events: PiEvent[], lines: SessionLine[]): void {
    if (event.type === 'message_start') {
      this.estimated = 0
      this.close(events)
      if (!this.asked) this.ask(events)
      if (isRecord(event.message)) this.meter(event.message, lines)
    } else if (event.type === 'content_block_start') {
      this.close(events)
      const block = isRecord(event.content_block) ? event.content_block : {}
      if (block.type === 'thinking') events.push(partUpdate('thinking_start', event.index))
      if (block.type === 'tool_use') events.push(partUpdate('toolcall_start', event.index))
      if (block.type !== 'text') return
      this.lastTextAt = this.now().getTime()
      this.open = { index: event.index, text: textOf(block.text) }
      events.push(messageStart())
      if (this.open.text) events.push(textDelta(this.open.text))
    } else if (event.type === 'content_block_delta') {
      const change = isRecord(event.delta) ? event.delta : {}
      if (change.type === 'thinking_delta') events.push(partUpdate('thinking_delta', event.index, textOf(change.thinking)))
      if (change.type === 'input_json_delta') events.push(partUpdate('toolcall_delta', event.index, textOf(change.partial_json)))
      const text = textOf(change.text)
      if (!this.open || event.index !== this.open.index) return
      if (change.type !== 'text_delta' || !text) return
      this.open.text += text
      events.push(textDelta(text))
    } else if (event.type === 'message_delta' && this.reply) {
      merge(this.reply.usage, event.usage)
      this.holds = held(this.reply.usage)
    } else if (event.type === 'message_stop') {
      events.push(replyEnd(this.reply?.usage.output ?? 0))
      this.asked = false
    }
  }

  /**
   * While it thinks out of sight, Claude Code may stream no thinking text, only an estimate of the thinking's tokens
   * (`thinking_tokens`). It goes on as a thinking update with no text, so hobkin's pulse does not read the run as quiet.
   * The estimate is what was added, else what the running count grew by.
   */
  private thinking(record: ClaudeRecord, events: PiEvent[]): void {
    this.start(events)
    const total = tokensOf(record.estimated_tokens)
    const added = tokensOf(record.estimated_tokens_delta) || Math.max(0, total - this.estimated)
    this.estimated = Math.max(this.estimated, total)
    if (added) events.push({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', estimatedTokens: added } })
  }

  private assistant(message: Record<string, unknown>, events: PiEvent[], lines: SessionLine[]): void {
    this.meter(message, lines)
    for (const block of recordsIn(message.content)) {
      if (block.type === 'text') {
        const text = textOf(block.text)
        if (this.open) this.close(events, text)
        else if (text.trim()) {
          this.lastTextAt = this.now().getTime()
          events.push(messageStart(), messageEnd('assistant', text))
        }
      } else if (block.type === 'tool_use' && textOf(block.id)) {
        this.close(events)
        const id = textOf(block.id)
        const name = textOf(block.name)
        const input = isRecord(block.input) ? block.input : {}
        this.tools.set(id, name)
        if (AGENT_TOOLS.has(name)) {
          this.subagents.set(id, {
            description: oneLine(textOf(input.description)),
            background: input.run_in_background === true,
            launched: false,
          })
        }
        events.push({
          type: 'tool_execution_start',
          toolCallId: id,
          toolName: name,
          args: input,
        })
        if (AGENT_TOOLS.has(name)) events.push(subagentStart(id, input))
      }
    }
  }

  /**
   * A record of one of the run's subagents, under the Agent call that started it. Its words and tool calls become events
   * as a Pi run gives them, under that call (`subagent_event`), and its model and what its context holds a
   * `subagent_progress`, for its row under the input (046-teams-layer). Its thinking never shows. A subagent none of the
   * run's own calls started, such as one a subagent started, gives none.
   */
  private subagentRecord(call: string, record: ClaudeRecord, events: PiEvent[], lines: SessionLine[]): void {
    const known = this.subagents.has(call)
    const step = (event: PiEvent) => {
      if (known) events.push({ type: 'subagent_event', toolCallId: call, event })
    }
    const message = isRecord(record.message) ? record.message : {}
    if (record.type === 'assistant') {
      for (const block of recordsIn(message.content)) {
        const id = textOf(block.id)
        if (block.type === 'tool_use' && id) {
          this.tools.set(id, textOf(block.name))
          step({ type: 'tool_execution_start', toolCallId: id, toolName: textOf(block.name), args: isRecord(block.input) ? block.input : {} })
        } else if (block.type === 'text' && textOf(block.text).trim()) {
          step(messageEnd('assistant', textOf(block.text)))
        }
      }
      const usage = none()
      merge(usage, message.usage)
      const model = message.model === '<synthetic>' ? '' : textOf(message.model)
      if (known && (model || !isEmpty(usage))) {
        events.push({ type: 'subagent_progress', toolCallId: call, ...(model ? { model } : {}), ...(isEmpty(usage) ? {} : { tokens: held(usage) }) })
      }
    }
    if (record.type !== 'user') return
    for (const block of recordsIn(message.content)) {
      if (block.type !== 'tool_result') continue
      const id = textOf(block.tool_use_id)
      const name = this.tools.get(id) || 'tool'
      const isError = block.is_error === true
      step({ type: 'tool_execution_end', toolCallId: id, toolName: name, isError, result: { content: [{ type: 'text', text: piOutput(name, textIn(block.content, '\n'), isError) }] } })
    }
    this.toolResults(record, lines)
  }

  /** What Claude Code says one of the run's subagents is doing now (`task_progress`), for its row under the input. */
  private progressed(record: ClaudeRecord, events: PiEvent[]): void {
    const id = textOf(record.tool_use_id) || this.launches.get(textOf(record.task_id)) || ''
    if (!this.subagents.has(id)) return
    const doing = oneLine(textOf(record.description))
    const tool = textOf(record.last_tool_name)
    if (doing || tool) events.push({ type: 'subagent_progress', toolCallId: id, ...(doing ? { doing } : {}), ...(tool ? { tool } : {}) })
  }

  private user(record: ClaudeRecord, events: PiEvent[], lines: SessionLine[]): void {
    const message = record.message as Record<string, unknown>
    if (record.isReplay === true) {
      const said = textIn(message.content, '')
      if (!said) return
      const end = messageEnd('user', said, imagesIn(message.content))
      if (this.open) this.held.push(end)
      else events.push(end)
      return
    }
    const results = recordsIn(message.content).filter((block) => block.type === 'tool_result')
    if (!results.length) return
    this.close(events)
    this.flush(lines)
    // What Claude says a call gave back belongs to the record, so it is one call's only when the record answers one.
    const given = results.length === 1 ? record.tool_use_result : undefined
    for (const block of results) {
      const id = textOf(block.tool_use_id)
      const name = this.tools.get(id) || 'tool'
      const isError = block.is_error === true
      const output = piOutput(name, textIn(block.content, '\n'), isError)
      const result = { content: [{ type: 'text', text: output }] }
      // A subagent launched in the background says which model it runs on before it says anything else.
      const resolved = this.subagents.has(id) && isRecord(given) ? textOf(given.resolvedModel) : ''
      if (resolved) events.push({ type: 'subagent_progress', toolCallId: id, model: resolved })
      // A subagent launched in the background works on after its call returns, so the call runs until it reports back.
      if (!isError && this.launchedInBackground(id, given)) {
        events.push({ type: 'tool_execution_update', toolCallId: id, toolName: name, partialResult: result })
        continue
      }
      events.push({
        type: 'tool_execution_end',
        toolCallId: id,
        toolName: name,
        isError,
        result,
      })
    }
    // Claude sends its next request with the results.
    this.ask(events)
    this.toolResults(record, lines)
  }

  /**
   * Whether the subagent a call started went on working in the background once the call returned. Claude says so in
   * what the call gave back (`tool_use_result`), with the id of the agent it launched. Without that, the call's own
   * `run_in_background` says it.
   */
  private launchedInBackground(id: string, given: unknown): boolean {
    const subagent = this.subagents.get(id)
    if (!subagent) return false

    const result = isRecord(given) ? given : {}
    subagent.launched = result.status === undefined ? subagent.background : result.status === 'async_launched'
    const agentId = textOf(result.agentId)
    if (subagent.launched && agentId) this.launches.set(agentId, id)
    return subagent.launched
  }

  /**
   * One of Claude's tasks ended (`task_notification`). A background subagent reports back as a teams agent does, with
   * hobkin's own event, since Pi has none (`subagent_report` in hobkin's `job-activity.mjs`): the description its call
   * gave, how it ended, its report, and the time and tokens it took. Claude's summary of a subagent is its report, or
   * the description when it has none. A foreground subagent's words come back in its call's own result instead.
   */
  private reported(record: ClaudeRecord, events: PiEvent[]): void {
    const id = textOf(record.tool_use_id) || this.launches.get(textOf(record.task_id)) || ''
    const subagent = this.subagents.get(id)
    if (!subagent?.launched) return

    const summary = textOf(record.summary).trim()
    const report = oneLine(summary) === subagent.description ? '' : summary
    const usage = isRecord(record.usage) ? record.usage : {}
    events.push({
      type: 'subagent_report',
      toolCallId: id,
      name: subagent.description,
      ok: record.status === 'completed',
      summary: headline(report),
      text: report,
      elapsedMs: usage.duration_ms,
      tokens: usage.total_tokens,
    })
  }

  /** Claude takes a message: the run works, and the message asks for the first reply. */
  private start(events: PiEvent[]): void {
    if (this.working) return
    this.working = true
    this.asked = true
    events.push({ type: 'agent_start' })
  }

  /** Claude's result: the run rests until a message it queued starts it again. */
  private rest(events: PiEvent[]): void {
    if (!this.working) return
    this.working = false
    events.push({ type: 'agent_end' })
  }

  /** A request goes to the model. */
  private ask(events: PiEvent[]): void {
    this.asked = true
    events.push({ type: 'turn_start' })
  }

  /** A line for each tool result, as Pi writes one. hobkin's hold brief reads a failed call's tool and words from it. */
  private toolResults(record: ClaudeRecord, lines: SessionLine[]): void {
    const message = isRecord(record.message) ? record.message : {}
    for (const block of recordsIn(message.content)) {
      if (block.type !== 'tool_result') continue
      const id = textOf(block.tool_use_id)
      const isError = block.is_error === true
      const content = isError ? [{ type: 'text', text: textIn(block.content, '\n').slice(0, MAX_FAILURE) }] : []
      this.add(lines, { role: 'toolResult', toolCallId: id, toolName: this.tools.get(id) || 'tool', content, isError })
    }
  }

  private close(events: PiEvent[], text?: string): void {
    if (!this.open) return
    events.push(messageEnd('assistant', text ?? this.open.text), ...this.held)
    this.open = null
    this.held = []
  }

  /** Each reply is one line, written once its usage is final: when the next one starts, a tool result comes back, or the turn ends. */
  private meter(message: Record<string, unknown>, lines: SessionLine[]): void {
    const id = textOf(message.id)
    if (!id || this.recorded.has(id)) return
    if (this.reply && this.reply.id !== id) this.flush(lines)
    this.reply ??= { id, model: textOf(message.model) || this.model || 'claude', usage: none() }
    merge(this.reply.usage, message.usage)
    this.holds = held(this.reply.usage)
  }

  private flush(lines: SessionLine[]): void {
    const reply = this.reply
    if (!reply) return
    this.reply = null
    this.recorded.add(reply.id)
    this.record(lines, reply.usage, reply.model)
  }

  /**
   * Claude's result counts every model call of the session, its subagents' and its own helpers' among them. Whatever
   * that count holds beyond the replies recorded goes in as one more line, so Work counts all that the run spent.
   */
  private countElsewhere(modelUsage: unknown, lines: SessionLine[]): void {
    if (!isRecord(modelUsage)) return
    const total = none()
    for (const counted of Object.values(modelUsage)) {
      if (!isRecord(counted)) continue
      total.input += tokensOf(counted.inputTokens)
      total.output += tokensOf(counted.outputTokens)
      total.cacheRead += tokensOf(counted.cacheReadInputTokens)
      total.cacheWrite += tokensOf(counted.cacheCreationInputTokens)
    }
    this.record(lines, {
      input: Math.max(0, total.input - this.counted.input),
      output: Math.max(0, total.output - this.counted.output),
      cacheRead: Math.max(0, total.cacheRead - this.counted.cacheRead),
      cacheWrite: Math.max(0, total.cacheWrite - this.counted.cacheWrite),
    })
  }

  private record(lines: SessionLine[], usage: Usage, model?: string): void {
    if (isEmpty(usage) || !this.sessionId) return
    this.counted.input += usage.input
    this.counted.output += usage.output
    this.counted.cacheRead += usage.cacheRead
    this.counted.cacheWrite += usage.cacheWrite
    this.tokens += fresh(usage)
    this.add(lines, { ...this.assistantMessage(usage, model), stopReason: 'stop' })
  }

  private assistantMessage(usage: Usage, model = this.model ?? 'claude'): Record<string, unknown> {
    const totalTokens = usage.input + usage.output + usage.cacheRead + usage.cacheWrite
    return { role: 'assistant', provider: 'anthropic', model, usage: { ...usage, totalTokens, cost: { total: 0 } } }
  }

  private add(lines: SessionLine[], message: Record<string, unknown>): void {
    if (this.sessionId) lines.push(this.line(message))
  }

  private line(message: Record<string, unknown>): SessionLine {
    return { type: 'message', id: this.newId(), timestamp: this.now().toISOString(), message }
  }
}
