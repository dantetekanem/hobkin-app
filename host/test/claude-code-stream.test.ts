import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ClaudeAgents } from 'hobkin/src/cli/claude-agents.mjs'
import { JobActivity } from 'hobkin/src/cli/job-activity.mjs'
// @ts-ignore The pulse has no declaration in hobkin.d.ts.
import { createPulses, feedPiEvent } from 'hobkin/src/cli/pulse.mjs'
import { AGENT_REPORT, type ActivityEntry } from '#shared/protocol/activity.ts'
import { stepsOf } from '../../ui/src/features/agent-activity/steps.ts'
import { activityLine } from '../../ui/src/features/teams/activity.ts'
import { stillShown, teamsAgentsOf } from '../../ui/src/features/teams/rules.ts'
import { ClaudeStream } from '../src/claude-code/stream.ts'

// Records as `claude -p --output-format stream-json --verbose --include-partial-messages --replay-user-messages` prints them.
const SESSION = '5f3b8c2e-7a1d-4e6f-9b2a-1c3d5e7f9a0b'
const MODEL = 'claude-opus-4-5'
const init = { type: 'system', subtype: 'init', cwd: '/work', session_id: SESSION, model: MODEL, tools: ['Bash', 'Edit', 'Read', 'Agent'], permissionMode: 'default' }
const usage = (input: number, output: number, cacheWrite = 0, cacheRead = 0) => ({ input_tokens: input, output_tokens: output, cache_creation_input_tokens: cacheWrite, cache_read_input_tokens: cacheRead })
const streamed = (event: Record<string, unknown>) => ({ type: 'stream_event', event, parent_tool_use_id: null, session_id: SESSION })
const assistant = (id: string, block: Record<string, unknown>, used = usage(10, 1), parent: string | null = null) => ({
  type: 'assistant',
  message: { id, type: 'message', role: 'assistant', model: MODEL, content: [block], stop_reason: null, usage: used },
  parent_tool_use_id: parent,
  session_id: SESSION,
})
const toolResult = (id: string, content: unknown, isError = false, parent: string | null = null) => ({
  type: 'user',
  message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content, is_error: isError }] },
  parent_tool_use_id: parent,
  session_id: SESSION,
})
const replay = (text: string) => ({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] }, parent_tool_use_id: null, session_id: SESSION, isReplay: true })
const textBlock = (index: number, ...deltas: string[]) => [
  streamed({ type: 'content_block_start', index, content_block: { type: 'text', text: '' } }),
  ...deltas.map((text) => streamed({ type: 'content_block_delta', index, delta: { type: 'text_delta', text } })),
]

test("Claude's stream becomes the activity a Pi run gives", () => {
  const stream = new ClaudeStream({ cwd: '/work' })
  const activity = new JobActivity()
  const events: Record<string, unknown>[] = []
  const feed = (...records: Record<string, unknown>[]) => {
    for (const record of records) {
      for (const event of stream.accept(record).events) {
        events.push(event)
        activity.accept(event)
      }
    }
  }
  const said = () => activity.snapshot().flatMap((entry) => (entry.kind === 'assistant' ? [entry.text] : []))

  feed(
    init,
    replay('Fix the build.'),
    streamed({ type: 'message_start', message: { id: 'msg_1', model: MODEL, usage: usage(10, 1, 200) } }),
    streamed({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
    streamed({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'A private plan.' } }),
    assistant('msg_1', { type: 'thinking', thinking: 'A private plan.', signature: 'signed' }),
    streamed({ type: 'content_block_stop', index: 0 }),
    ...textBlock(1, "I'll check ", 'the'),
  )
  assert.deepEqual(said(), ["I'll check the"], 'the words stream in as Claude writes them')

  feed(
    ...textBlock(1, ' build.').slice(1),
    assistant('msg_1', { type: 'text', text: "I'll check the build." }),
    streamed({ type: 'content_block_stop', index: 1 }),
    streamed({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} } }),
    streamed({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"command":' } }),
    assistant('msg_1', { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'npm run build', description: 'Build the project' } }),
    streamed({ type: 'content_block_stop', index: 2 }),
    streamed({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 45 } }),
    streamed({ type: 'message_stop' }),
    toolResult('toolu_1', "Exit code 2\nsrc/a.ts(1,1): error TS2304: Cannot find name 'foo'.", true),

    // Claude's own subagent works under its Agent call. Only the call shows.
    assistant('msg_2', { type: 'tool_use', id: 'toolu_agent', name: 'Agent', input: { description: 'Find where foo went', prompt: 'Find foo.', subagent_type: 'Explore' } }),
    assistant('msg_sub', { type: 'text', text: 'Words inside the subagent.' }, usage(5000, 40), 'toolu_agent'),
    assistant('msg_sub', { type: 'tool_use', id: 'toolu_sub', name: 'Read', input: { file_path: '/work/src/b.ts' } }, usage(5000, 40), 'toolu_agent'),
    toolResult('toolu_sub', 'export const bar = 1', false, 'toolu_agent'),
    toolResult('toolu_agent', [{ type: 'text', text: 'foo is now bar, in src/b.ts.' }]),

    // A reply without stream events still draws.
    assistant('msg_3', { type: 'text', text: 'Fixing the import.' }),
    assistant('msg_3', { type: 'tool_use', id: 'toolu_2', name: 'Edit', input: { file_path: '/work/src/a.ts', old_string: 'foo', new_string: 'bar' } }),
    toolResult('toolu_2', 'The file /work/src/a.ts has been updated successfully.'),

    streamed({ type: 'message_start', message: { id: 'msg_4', model: MODEL, usage: usage(30, 1) } }),
    ...textBlock(0, 'Build '),
    // The user's message arrives while Claude writes. Its receipt waits until the words it interrupts are whole.
    replay('Also update the README.'),
    ...textBlock(0, 'fixed.').slice(1),
    assistant('msg_4', { type: 'text', text: 'Build fixed.' }),
    streamed({ type: 'content_block_stop', index: 0 }),
    { type: 'result', subtype: 'success', is_error: false, result: 'Build fixed.', total_cost_usd: 0.02, session_id: SESSION },
  )

  const entries = activity.snapshot() as ActivityEntry[]
  const tools = entries.filter((entry) => entry.kind === 'tool')
  assert.deepEqual(said(), ["I'll check the build.", 'Fixing the import.', 'Build fixed.'])
  assert.deepEqual(tools.map(({ name, state }) => [name, state]), [['Bash', 'failed'], ['Agent', 'completed'], ['Edit', 'completed']])
  assert.deepEqual(JSON.parse(tools[0]!.input!), { command: 'npm run build', description: 'Build the project' })
  assert.match(tools[0]!.output!, /Command exited with code 2$/)
  assert.deepEqual(JSON.parse(tools[2]!.input!), { file_path: '/work/src/a.ts', old_string: 'foo', new_string: 'bar' })
  const everything = JSON.stringify(entries)
  assert.doesNotMatch(everything, /A private plan/, 'thinking never shows')
  assert.doesNotMatch(everything, /Words inside the subagent|toolu_sub/, "the subagent's own work is not drawn")

  // The canvas reads it with the rules it reads a Pi run with.
  const steps = stepsOf(entries, { cwd: '/work', ended: true })
  assert.deepEqual(steps.map((step) => step.kind), ['says', 'shell', 'tool', 'says', 'change', 'says'])
  const [, shell, , , edit] = steps
  assert.ok(shell?.kind === 'shell' && edit?.kind === 'change')
  const { command, output, failure, exitCode } = shell.commands[0]!
  assert.deepEqual({ command, output, failure, exitCode }, {
    command: 'npm run build',
    output: "src/a.ts(1,1): error TS2304: Cannot find name 'foo'.",
    failure: 'Command exited with code 2',
    exitCode: 2,
  })
  assert.deepEqual({ path: edit.change.path, hunks: edit.change.hunks, state: edit.change.state }, { path: 'src/a.ts', hunks: [{ oldText: 'foo', newText: 'bar' }], state: 'done' })

  // hobkin's receipt for a message matches the exact text sent, with nothing else in the message.
  const receipts = events.flatMap((event, index) => {
    const message = event.message as { role?: string; content?: { type: string; text: string }[] } | undefined
    return event.type === 'message_end' && message?.role === 'user' ? [{ index, text: message.content!.map((part) => part.text).join('') }] : []
  })
  assert.deepEqual(receipts.map(({ text }) => text), ['Fix the build.', 'Also update the README.'])
  const lastWords = events.findLastIndex((event) => event.type === 'message_end' && (event.message as { role: string }).role === 'assistant')
  assert.ok(receipts[1]!.index > lastWords, 'the receipt follows the words it arrived in')
})

test("Claude's stream tells hobkin's pulse when the run works, each request, its thinking, its tool input and each reply's output", () => {
  const stream = new ClaudeStream({ cwd: '/work' })
  // The context's readings are the meter's (083-context-meter), and the pulse does not read them.
  const events = (...records: Record<string, unknown>[]) => records.flatMap((record) => stream.accept(record).events).filter((event) => event.type !== 'hobkin_context')
  // Each event by what it is, as `pulse.mjs` reads it: its type, the part of a reply an update carries, whose message ends.
  const named = (list: Record<string, unknown>[]) => list.map((event) => {
    const part = event.assistantMessageEvent as { type: string } | undefined
    const message = event.message as { role: string } | undefined
    if (part) return `${event.type}:${part.type}`
    return event.type === 'message_end' ? `${event.type}:${message!.role}` : String(event.type)
  })
  const stop = streamed({ type: 'message_stop' })
  const result = { type: 'result', subtype: 'success', is_error: false, result: 'Done.', session_id: SESSION }

  assert.deepEqual(events(init), [], 'Claude has not taken a message yet')
  const first = events(
    replay('Fix the build.'),
    streamed({ type: 'message_start', message: { id: 'msg_1', model: MODEL, usage: usage(10, 1, 200) } }),
    streamed({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }),
    streamed({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'A private plan.' } }),
    assistant('msg_1', { type: 'thinking', thinking: 'A private plan.', signature: 'signed' }),
    streamed({ type: 'content_block_stop', index: 0 }),
    ...textBlock(1, "I'll check."),
    assistant('msg_1', { type: 'text', text: "I'll check." }),
    streamed({ type: 'content_block_stop', index: 1 }),
    streamed({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} } }),
    streamed({ type: 'content_block_delta', index: 2, delta: { type: 'input_json_delta', partial_json: '{"command":"npm test"}' } }),
    assistant('msg_1', { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'npm test' } }),
    streamed({ type: 'content_block_stop', index: 2 }),
    streamed({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 45 } }),
    stop,
    toolResult('toolu_1', 'All tests pass.'),
    streamed({ type: 'message_start', message: { id: 'msg_2', model: MODEL, usage: usage(20, 1) } }),
    ...textBlock(0, 'Done.'),
    assistant('msg_2', { type: 'text', text: 'Done.' }),
    streamed({ type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }),
    stop,
    result,
  )
  assert.deepEqual(named(first), [
    'agent_start', 'message_end:user',
    'message_update:thinking_start', 'message_update:thinking_delta',
    'message_start', 'message_update:text_delta', 'message_end:assistant',
    'message_update:toolcall_start', 'message_update:toolcall_delta', 'tool_execution_start',
    'turn_end',
    'tool_execution_end', 'turn_start',
    'message_start', 'message_update:text_delta', 'message_end:assistant',
    'turn_end',
    'agent_end',
  ])
  const parts = first.flatMap((event) => (event.assistantMessageEvent ? [event.assistantMessageEvent] : []))
  assert.deepEqual(parts.slice(0, 2), [{ type: 'thinking_start', contentIndex: 0 }, { type: 'thinking_delta', contentIndex: 0, delta: 'A private plan.' }])
  assert.deepEqual(parts.slice(3, 5), [{ type: 'toolcall_start', contentIndex: 2 }, { type: 'toolcall_delta', contentIndex: 2, delta: '{"command":"npm test"}' }])
  const outputs = first.filter((event) => event.type === 'turn_end').map((event) => event.message)
  assert.deepEqual(outputs, [{ role: 'assistant', usage: { output: 45 } }, { role: 'assistant', usage: { output: 3 } }], "each reply's whole output, as Claude counts it")

  // A reply that comes without a request marked before it, as after Claude retried one, marks its own.
  assert.deepEqual(named(events(
    replay('And the README.'),
    streamed({ type: 'message_start', message: { id: 'msg_3', model: MODEL, usage: usage(30, 1) } }),
    stop,
    streamed({ type: 'message_start', message: { id: 'msg_4', model: MODEL, usage: usage(30, 1) } }),
  )), ['agent_start', 'message_end:user', 'turn_end', 'turn_start'], 'a message queued for after the result starts the run again')
  assert.deepEqual(named(stream.end().events), ['agent_end'], 'a stream cut off ends the run')
  assert.deepEqual(stream.end().events, [], 'once')
})

test("each reply's usage goes in the session record once it is final, with what Claude counted elsewhere", () => {
  let clock = 0
  const stream = new ClaudeStream({ cwd: '/work', now: () => new Date(Date.UTC(2026, 10, 12, 9, 0, clock++)), newId: () => `line-${clock}` })
  const lines = (...records: Record<string, unknown>[]) => records.flatMap((record) => stream.accept(record).lines)
  const reply = (used: Record<string, number>) => ({ role: 'assistant', provider: 'anthropic', model: MODEL, usage: { ...used, cost: { total: 0 } }, stopReason: 'stop' })

  const [header] = lines(init)
  assert.deepEqual(header, { type: 'session', version: 3, id: SESSION, timestamp: '2026-11-12T09:00:00.000Z', cwd: '/work' })
  assert.equal(stream.sessionId, SESSION)
  assert.equal(stream.model, MODEL)

  // A reply's output is only final once it is over: Claude's message_delta carries it.
  assert.deepEqual(lines(
    streamed({ type: 'message_start', message: { id: 'msg_1', model: MODEL, usage: usage(10, 1, 200) } }),
    assistant('msg_1', { type: 'text', text: 'Looking.' }, usage(10, 1, 200)),
    assistant('msg_1', { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: '/work/a.ts' } }, usage(10, 1, 200)),
    streamed({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 45 } }),
  ), [])
  const afterTool = lines(toolResult('toolu_1', 'one line'))
  assert.deepEqual(afterTool.map((line) => line.message), [
    reply({ input: 10, output: 45, cacheRead: 0, cacheWrite: 200, totalTokens: 255 }),
    { role: 'toolResult', toolCallId: 'toolu_1', toolName: 'Read', content: [], isError: false },
  ])
  assert.ok(afterTool.every((line) => line.type === 'message' && typeof line.id === 'string' && typeof line.timestamp === 'string'))

  // A subagent's tool results keep the record growing while it works. Its tokens come from Claude's own count at the end.
  assert.deepEqual(lines(
    assistant('msg_sub', { type: 'text', text: 'Inside.' }, usage(5000, 400), 'toolu_agent'),
    assistant('msg_sub', { type: 'tool_use', id: 'toolu_sub', name: 'Grep', input: { pattern: 'foo' } }, usage(5000, 400), 'toolu_agent'),
    toolResult('toolu_sub', 'found', false, 'toolu_agent'),
  ).map((line) => line.message), [{ role: 'toolResult', toolCallId: 'toolu_sub', toolName: 'Grep', content: [], isError: false }])

  const atResult = lines(
    assistant('msg_2', { type: 'text', text: 'Done.' }, usage(20, 30, 0, 200)),
    assistant('msg_2', { type: 'text', text: 'Done.' }, usage(20, 30, 0, 200)),
    {
      type: 'result', subtype: 'success', is_error: false, result: 'Done.', total_cost_usd: 0.05, session_id: SESSION,
      modelUsage: {
        [MODEL]: { inputTokens: 30, outputTokens: 75, cacheReadInputTokens: 200, cacheCreationInputTokens: 200, costUSD: 0.04 },
        'claude-haiku-4-5': { inputTokens: 5000, outputTokens: 400, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, costUSD: 0.01 },
      },
    },
  )
  assert.deepEqual(atResult.map((line) => line.message), [
    reply({ input: 20, output: 30, cacheRead: 200, cacheWrite: 0, totalTokens: 250 }),
    reply({ input: 5000, output: 400, cacheRead: 0, cacheWrite: 0, totalTokens: 5400 }),
  ])
  assert.equal(stream.tokens, 255 + 50 + 5400, 'fresh tokens: input, cache writes and output')
  assert.equal(stream.result?.result, 'Done.')
  assert.deepEqual(lines(assistant('msg_2', { type: 'text', text: 'Done.' }, usage(20, 30, 0, 200))), [], 'a reply already recorded is not counted twice')

  assert.deepEqual(stream.failed('Claude AI usage limit reached.')?.message, {
    role: 'assistant', provider: 'anthropic', model: MODEL,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { total: 0 } },
    stopReason: 'error', errorMessage: 'Claude AI usage limit reached.',
  })
  assert.equal(new ClaudeStream({ cwd: '/work' }).failed('No session to say it in.'), null)
})

test("a tool result's line names its tool and keeps a failure's words, as hobkin's hold brief reads them", () => {
  const stream = new ClaudeStream({ cwd: '/work' })
  const results = (...records: Record<string, unknown>[]) =>
    records.flatMap((record) => stream.accept(record).lines).map((line) => line.message as Record<string, unknown>).filter((message) => message?.role === 'toolResult')
  results(init)

  // What a failed call said, up to a bound.
  const failed = `Exit code 1\n${'npm ERR! Missing script: "test"\n'.repeat(100)}`
  assert.deepEqual(results(
    assistant('msg_1', { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: { command: 'npm test' } }),
    toolResult('toolu_1', failed, true),
  ), [{ role: 'toolResult', toolCallId: 'toolu_1', toolName: 'Bash', content: [{ type: 'text', text: failed.slice(0, 2000) }], isError: true }])

  // A call that worked keeps none of its output.
  assert.deepEqual(results(
    assistant('msg_2', { type: 'tool_use', id: 'toolu_2', name: 'Read', input: { file_path: '/work/package.json' } }),
    toolResult('toolu_2', [{ type: 'text', text: '{ "name": "work" }' }]),
  ), [{ role: 'toolResult', toolCallId: 'toolu_2', toolName: 'Read', content: [], isError: false }])

  // A subagent's calls are named as well, though they are not drawn.
  assert.deepEqual(results(
    assistant('msg_sub', { type: 'tool_use', id: 'toolu_sub', name: 'Grep', input: { pattern: 'foo' } }, usage(10, 1), 'toolu_agent'),
    toolResult('toolu_sub', [{ type: 'text', text: 'No files found' }], true, 'toolu_agent'),
  ), [{ role: 'toolResult', toolCallId: 'toolu_sub', toolName: 'Grep', content: [{ type: 'text', text: 'No files found' }], isError: true }])
})

test("Claude's stream reads its context: each reply's tokens, the window from its result and each compaction", () => {
  const stream = new ClaudeStream({ cwd: '/work', auto: true })
  const told: unknown[] = []
  const feed = (...records: Record<string, unknown>[]) => {
    for (const record of records) {
      for (const event of stream.accept(record).events) if (event.type === 'hobkin_context') told.push(event.context)
    }
  }
  const reading = (tokens: number | null, window: number | null, extra: Record<string, unknown> = {}) => ({ engine: 'claude', tokens, window, auto: true, ...extra })
  const result = (window: number) => ({
    type: 'result', subtype: 'success', is_error: false, result: 'Done.', session_id: SESSION,
    modelUsage: {
      'claude-haiku-4-5': { inputTokens: 900, outputTokens: 40, contextWindow: 100000 },
      [MODEL]: { inputTokens: 30, outputTokens: 75, cacheReadInputTokens: 200, cacheCreationInputTokens: 200, contextWindow: window },
    },
  })

  feed(init, replay('Fix the build.'))
  assert.deepEqual(told, [], 'nothing is known before the first reply')
  // A reply's request holds the context so far: its input, cache reads and cache writes. Its output adds to it.
  feed(
    streamed({ type: 'message_start', message: { id: 'msg_1', model: MODEL, usage: usage(10, 1, 2000, 30000) } }),
    assistant('msg_1', { type: 'tool_use', id: 'toolu_1', name: 'Read', input: { file_path: '/work/a.ts' } }, usage(10, 1, 2000, 30000)),
    streamed({ type: 'message_delta', delta: { stop_reason: 'tool_use' }, usage: { output_tokens: 45 } }),
    streamed({ type: 'message_stop' }),
  )
  assert.deepEqual(told, [reading(32011, null), reading(32055, null)])
  // A subagent's replies are its own context, not this one's.
  feed(assistant('msg_sub', { type: 'text', text: 'Inside.' }, usage(90000, 400), 'toolu_agent'))
  assert.equal(told.length, 2)

  feed(toolResult('toolu_1', 'one line'), result(200000))
  assert.deepEqual(told.at(-1), reading(32055, 200000), "the window is the run's own model's, from its result")
  assert.deepEqual(stream.context, reading(32055, 200000))

  // Claude Code says when it compacts, and after the boundary the count is unknown until the next reply.
  feed({ type: 'system', subtype: 'status', status: 'compacting', session_id: SESSION })
  assert.deepEqual(told.at(-1), reading(32055, 200000, { compacting: true }))
  feed({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'auto', pre_tokens: 32055 }, session_id: SESSION })
  feed({ type: 'system', subtype: 'status', status: null, session_id: SESSION })
  assert.deepEqual(told.at(-1), reading(null, 200000))
  feed(streamed({ type: 'message_start', message: { id: 'msg_2', model: MODEL, usage: usage(5, 1, 0, 9000) } }))
  assert.deepEqual(told.at(-1), reading(9006, 200000))
  assert.equal(told.length, 6, 'a reading that did not change is not told again')

  assert.equal(new ClaudeStream({ cwd: '/work' }).context, null, 'a stream that read nothing has no reading')
  const unsure = new ClaudeStream({ cwd: '/work' })
  unsure.accept(init)
  unsure.accept(streamed({ type: 'message_start', message: { id: 'msg_1', model: MODEL, usage: usage(10, 1) } }))
  assert.deepEqual(unsure.context, { engine: 'claude', tokens: 11, window: null, auto: null }, 'with no word on auto compaction it says so')
})

test("Claude's background subagents run on after their calls return, and each reports back as a teams agent does", () => {
  const stream = new ClaudeStream({ cwd: '/work' })
  const activity = new JobActivity()
  const feed = (...records: Record<string, unknown>[]) => {
    for (const record of records) for (const event of stream.accept(record).events) activity.accept(event)
  }
  const entries = () => activity.snapshot() as ActivityEntry[]
  const calls = () => entries().filter((entry) => entry.kind === 'tool' && entry.name !== AGENT_REPORT).map(({ name, state }) => [name, state])
  const reports = () => entries().filter((entry) => entry.name === AGENT_REPORT)
  const system = (subtype: string, fields: Record<string, unknown>) => ({ type: 'system', subtype, ...fields, session_id: SESSION })
  const agent = (id: string, description: string, background = true) => assistant(`msg_${id}`, {
    type: 'tool_use', id, name: 'Agent',
    input: { description, prompt: `${description}, then report back.`, subagent_type: 'general-purpose', ...(background ? { run_in_background: true } : {}) },
  })
  // Claude answers a background launch at once, with the id of the agent it started.
  const launched = (id: string, agentId: string) => ({
    ...toolResult(id, [{ type: 'text', text: `Async agent launched successfully.\nagentId: ${agentId}` }]),
    tool_use_result: { isAsync: true, status: 'async_launched', agentId, outputFile: `/tmp/tasks/${agentId}.output` },
  })

  feed(
    init,
    replay('Check the suite and the docs.'),
    agent('toolu_tests', 'Run the test suite'),
    system('task_started', { task_id: 'a1b2c3', tool_use_id: 'toolu_tests', description: 'Run the test suite', task_type: 'local_agent', is_backgrounded: true }),
    launched('toolu_tests', 'a1b2c3'),
    agent('toolu_docs', 'Check the docs'),
    launched('toolu_docs', 'd4e5f6'),
    assistant('msg_said', { type: 'text', text: 'Both are working.' }),
    { type: 'result', subtype: 'success', is_error: false, result: 'Both are working.', session_id: SESSION },
  )
  const working = stepsOf(entries(), { cwd: '/work' })
  const rows = working.flatMap((step) => (step.kind === 'tool' ? [[step.name, step.summary, step.state]] : []))
  assert.deepEqual(rows, [['Agent', 'Run the test suite', 'running'], ['Agent', 'Check the docs', 'running']], 'each launch is a row with its description that says it is running')
  assert.deepEqual(reports(), [], 'no report before an agent ends')

  feed(
    system('task_progress', { task_id: 'a1b2c3', tool_use_id: 'toolu_tests', description: 'Run the test suite', usage: { total_tokens: 1200, tool_uses: 2, duration_ms: 9000 }, last_tool_name: 'Bash' }),
    system('task_notification', {
      task_id: 'a1b2c3', tool_use_id: 'toolu_tests', status: 'completed', output_file: '/tmp/tasks/a1b2c3.output',
      summary: '## All 48 tests pass\n\nThe slowest takes 2s.', usage: { total_tokens: 5400, tool_uses: 7, duration_ms: 65000 },
    }),
    // A notification that names only its task is paired by the agent id its launch gave.
    system('task_notification', { task_id: 'd4e5f6', status: 'failed', output_file: '', summary: 'Agent stalled.', usage: { total_tokens: 800, tool_uses: 1, duration_ms: 4000 } }),
  )
  assert.deepEqual(calls(), [['Agent', 'completed'], ['Agent', 'failed']], 'each launch ends with its agent')
  const [tests, docs] = reports()
  assert.deepEqual(JSON.parse(tests!.input!), { name: 'Run the test suite', ok: true, summary: 'All 48 tests pass', elapsedMs: 65000, tokens: 5400 })
  assert.equal(tests!.output, '## All 48 tests pass\n\nThe slowest takes 2s.', 'the whole report opens under its row')
  assert.deepEqual(JSON.parse(docs!.input!), { name: 'Check the docs', ok: false, summary: 'Agent stalled.', elapsedMs: 4000, tokens: 800 })

  // The canvas draws each as the report of one of the agent's own agents.
  const drawn = stepsOf(entries(), { cwd: '/work' }).flatMap((step) => (step.kind === 'report' ? [step] : []))
  assert.deepEqual(drawn.map(({ from, ok, summary, elapsedMs, tokens }) => ({ from, ok, summary, elapsedMs, tokens })), [
    { from: 'Run the test suite', ok: true, summary: 'All 48 tests pass', elapsedMs: 65000, tokens: 5400 },
    { from: 'Check the docs', ok: false, summary: 'Agent stalled.', elapsedMs: 4000, tokens: 800 },
  ])

  // A foreground agent's words come back in its own result, and a background command is no agent: neither reports.
  feed(
    agent('toolu_now', 'Read the config', false),
    system('task_notification', { task_id: 'f7a8b9', tool_use_id: 'toolu_now', status: 'completed', output_file: '', summary: 'Read the config', usage: { total_tokens: 300, tool_uses: 1, duration_ms: 2000 } }),
    toolResult('toolu_now', [{ type: 'text', text: 'The config sets port 3000.' }]),
    assistant('msg_cmd', { type: 'tool_use', id: 'toolu_cmd', name: 'Bash', input: { command: 'npm run dev', run_in_background: true } }),
    toolResult('toolu_cmd', 'Command running in background with ID: b1'),
    system('task_notification', { task_id: 'b1', tool_use_id: 'toolu_cmd', status: 'completed', output_file: '', summary: 'Background command "npm run dev" completed (exit code 0)' }),
  )
  assert.deepEqual(calls().slice(2), [['Agent', 'completed'], ['Bash', 'completed']])
  assert.equal(reports().length, 2)
})

test("a subagent's own work reaches the rows under the input as a teams agent's does, and the run's own feed keeps one row for its call", () => {
  const stream = new ClaudeStream({ cwd: '/work' })
  const activity = new JobActivity()
  let now = 50_000
  const agents = new ClaudeAgents({ now: () => now })
  const feed = (...records: Record<string, unknown>[]) => {
    for (const record of records) {
      for (const event of stream.accept(record).events) {
        activity.accept(event)
        agents.observe('run', event)
      }
    }
  }
  const CALL = 'toolu_date'
  const HAIKU = 'claude-haiku-5-5'
  const system = (subtype: string, fields: Record<string, unknown>) => ({ type: 'system', subtype, ...fields, session_id: SESSION })
  // A subagent's own records as Claude Code 2.1.332 printed them (2026-12-05): whole, under its call, with its agent's id.
  const own = (message: Record<string, unknown>) => ({
    type: 'assistant',
    message: { type: 'message', role: 'assistant', model: HAIKU, stop_reason: null, ...message },
    parent_tool_use_id: CALL,
    agent_id: 'a79b',
    subagent_type: 'general-purpose',
    task_description: 'Read the date',
    session_id: SESSION,
  })
  const rows = () => teamsAgentsOf(agents.snapshot(new Set(['run'])), ['run'])
  const line = () => {
    const [row] = stillShown(rows())
    return row && activityLine({ kind: 'teams', id: row.id, teams: row }, now, [])
  }

  feed(
    init,
    replay('Read the date in the background.'),
    assistant('msg_1', { type: 'tool_use', id: CALL, name: 'Agent', input: { description: 'Read the date', prompt: 'Run `date` with Bash and reply with it.', subagent_type: 'general-purpose', model: 'haiku' } }),
    system('task_started', { task_id: 'a79b', tool_use_id: CALL, description: 'Read the date', subagent_type: 'general-purpose', is_backgrounded: true, task_type: 'local_agent' }),
    { ...toolResult(CALL, [{ type: 'text', text: 'Async agent launched successfully.\nagentId: a79b' }]), tool_use_result: { isAsync: true, status: 'async_launched', agentId: 'a79b', resolvedModel: HAIKU } },
  )
  now += 1200
  feed(
    own({ id: 'msg_c1', content: [{ type: 'thinking', thinking: 'A private plan.' }, { type: 'tool_use', id: 'toolu_c1', name: 'Bash', input: { command: 'date', description: 'Print current date' } }], usage: usage(2, 20, 21041) }),
    system('task_progress', { task_id: 'a79b', tool_use_id: CALL, description: 'Running Print current date', usage: { total_tokens: 21047, tool_uses: 1, duration_ms: 1183 }, last_tool_name: 'Bash' }),
  )
  assert.deepEqual(line(), {
    name: 'Read the date', model: HAIKU, level: '', tier: 'general-purpose', elapsed: '1s', context: { tokens: '21k' },
    doing: 'Running Print current date', ownWords: true, tone: 'live',
  }, 'a row with its description, its model, its type, how long it has been out, what its context holds and what it is doing')

  feed(
    toolResult('toolu_c1', 'Sat  5 Dec 2026 12:48:56 EST', false, CALL),
    own({ id: 'msg_c2', content: [{ type: 'text', text: 'Sat 5 Dec 2026 12:48:56 EST' }], usage: usage(2, 14, 0, 23548) }),
  )
  assert.deepEqual(rows()[0]?.steps?.map(({ kind, name, text, state, output }) => [kind, name ?? text, state, output]), [
    ['tool', 'Bash', 'completed', 'Sat  5 Dec 2026 12:48:56 EST'],
    ['assistant', 'Sat 5 Dec 2026 12:48:56 EST', 'completed', undefined],
  ], 'the navigator gets its own steps, and never its thinking')

  feed(system('task_notification', { task_id: 'a79b', tool_use_id: CALL, status: 'completed', output_file: '/tmp/tasks/a79b.output', summary: 'Sat 5 Dec 2026 12:48:56 EST', summary_is_report: true, usage: { total_tokens: 24284, tool_uses: 1, duration_ms: 11597 } }))
  assert.deepEqual(rows().map(({ state, summary }) => [state, summary]), [['done', 'Sat 5 Dec 2026 12:48:56 EST']])
  assert.deepEqual(stillShown(rows()), [], 'it leaves the live list once it reported')

  // The run's own feed is as before: a row for the call and one for its report, none of the subagent's own steps.
  const calls = (activity.snapshot() as ActivityEntry[]).filter((entry) => entry.kind === 'tool').map(({ name, state }) => [name, state])
  assert.deepEqual(calls, [['Agent', 'completed'], [AGENT_REPORT, 'completed']])
})

test('a run that emits multiple successful results keeps each earlier reply with its timestamp and skips error results', () => {
  let ms = 1_700_000_000_000
  const stream = new ClaudeStream({ cwd: '/work', now: () => new Date(ms) })
  stream.accept(init)

  ms = 1_700_000_053_000
  stream.accept(streamed({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }))
  stream.accept(streamed({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'This was a kernel panic.' } }))
  ms = 1_700_000_053_300
  stream.accept(assistant('msg_1', { type: 'text', text: 'This was a kernel panic.' }))
  stream.accept({ type: 'result', subtype: 'success', is_error: false, result: 'This was a kernel panic.', session_id: SESSION })
  assert.deepEqual(stream.earlierReplies, [], 'a single result has no earlier replies')

  // An interrupted sub-turn error result never becomes an earlier reply.
  ms = 1_700_000_055_000
  stream.accept(replay('im updating to 26.7.4'))
  ms = 1_700_000_056_000
  stream.accept({ type: 'result', subtype: 'error_during_execution', is_error: true, result: '', session_id: SESSION })
  ms = 1_700_000_057_000
  stream.accept(assistant('msg_2', { type: 'text', text: 'Good. The update fixes it.' }))
  ms = 1_700_000_058_000
  stream.accept({ type: 'result', subtype: 'success', is_error: false, result: 'Good. The update fixes it.', session_id: SESSION })

  assert.deepEqual(stream.earlierReplies, [{ text: 'This was a kernel panic.', at: 1_700_000_053_000 }])
  assert.equal(stream.result?.result, 'Good. The update fixes it.')
})

const thinkingTokens = (total?: number, delta?: number) => ({
  type: 'system', subtype: 'thinking_tokens', session_id: SESSION,
  ...(total === undefined ? {} : { estimated_tokens: total }),
  ...(delta === undefined ? {} : { estimated_tokens_delta: delta }),
})
const estimatesIn = (events: Record<string, unknown>[]) =>
  events.flatMap((event) => {
    const update = event.assistantMessageEvent as { type?: string; estimatedTokens?: number; delta?: string } | undefined
    return event.type === 'message_update' && update?.estimatedTokens !== undefined ? [update] : []
  })

test('thinking token estimates become thinking updates without text, and start the run', () => {
  const stream = new ClaudeStream({ cwd: '/work' })
  stream.accept(init)
  const { events, lines } = stream.accept(thinkingTokens(150, 150))
  assert.deepEqual(events.map((event) => event.type), ['agent_start', 'message_update'])
  assert.deepEqual(estimatesIn(events), [{ type: 'thinking_delta', estimatedTokens: 150 }])
  assert.deepEqual(lines, [])
  assert.deepEqual(estimatesIn(stream.accept(thinkingTokens(400, 250)).events).map((update) => update.estimatedTokens), [250])
  assert.deepEqual(stream.accept(thinkingTokens()).events, [], 'a record with no count says nothing')
})

test('cumulative thinking counts give only their growth within a reply', () => {
  const stream = new ClaudeStream({ cwd: '/work' })
  const added = (...records: Record<string, unknown>[]) => records.flatMap((record) => estimatesIn(stream.accept(record).events).map((update) => update.estimatedTokens))
  const reply = streamed({ type: 'message_start', message: { id: 'msg_1', model: MODEL, usage: usage(10, 1) } })
  stream.accept(init)
  assert.deepEqual(added(reply, thinkingTokens(100), thinkingTokens(100), thinkingTokens(250), thinkingTokens(300, 50), thinkingTokens(320, 0)), [100, 150, 50, 20])
  assert.deepEqual(added(reply, thinkingTokens(80)), [80], 'a new reply counts from nothing')
  assert.deepEqual(added({ type: 'result', subtype: 'success', is_error: false, result: '', session_id: SESSION }, thinkingTokens(60)), [60], 'as does a new run of work')
})

test('the pulse follows a long thought that streams no text', () => {
  const stream = new ClaudeStream({ cwd: '/work' })
  const pulses = createPulses()
  const feed = (record: Record<string, unknown>, at: number) => {
    for (const event of stream.accept(record).events) feedPiEvent(pulses, 'r', event, at)
  }
  feed(init, 0)
  feed(replay('Think hard.'), 0)
  feed(streamed({ type: 'message_start', message: { id: 'msg_1', model: MODEL, usage: usage(10, 1) } }), 10)
  feed(streamed({ type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '' } }), 20)
  feed(thinkingTokens(150, 150), 200_000)
  feed(thinkingTokens(3400, 3250), 400_000)
  const thinking = pulses.get('r')!
  assert.deepEqual([thinking.phase, thinking.direction, thinking.lastTokenAt], ['thinking', 'down', 400_000])
  const prompt = thinking.tokens - 3400
  assert.equal(prompt, 3, 'the estimates add to what the prompt counted')
  feed(streamed({ type: 'message_delta', delta: {}, usage: { output_tokens: 3600 } }), 401_000)
  feed(streamed({ type: 'message_stop' }), 401_000)
  assert.equal(pulses.get('r')!.tokens, prompt + 3600)
})
