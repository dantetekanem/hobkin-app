import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AntigravityStream, formatAntigravityToolOutput, normalizeAntigravityTool } from '../src/antigravity/stream.ts'

test('normalizeAntigravityTool maps native Antigravity tools to Hobkin rendering shapes', () => {
  assert.deepEqual(normalizeAntigravityTool('run_command', { CommandLine: 'bun test' }), {
    name: 'bash',
    args: { command: 'bun test' },
  })
  assert.deepEqual(
    normalizeAntigravityTool('edit_file', { Path: '/repo/a.ts', Target: 'old', Replacement: 'new' }),
    { name: 'edit', args: { path: '/repo/a.ts', oldText: 'old', newText: 'new' } },
  )
  assert.deepEqual(
    normalizeAntigravityTool('write_file', { Path: '/repo/b.ts', Content: 'export const x = 1\n' }),
    { name: 'write', args: { path: '/repo/b.ts', content: 'export const x = 1\n' } },
  )
  assert.deepEqual(
    normalizeAntigravityTool('read_file', { Path: '/repo/skills/demo/SKILL.md', StartLine: 10, EndLine: 25 }),
    { name: 'read', args: { path: '/repo/skills/demo/SKILL.md', offset: 10, limit: 16 } },
  )
  assert.deepEqual(normalizeAntigravityTool('list_dir', { DirectoryPath: '/repo/src' }), {
    name: 'ls',
    args: { path: '/repo/src' },
  })
  assert.deepEqual(normalizeAntigravityTool('grep_search', { Query: 'Antigravity', SearchPath: '/repo' }), {
    name: 'grep',
    args: { pattern: 'Antigravity', path: '/repo' },
  })
  assert.deepEqual(normalizeAntigravityTool('find_by_name', { Pattern: '*.ts', SearchDirectory: '/repo' }), {
    name: 'find',
    args: { pattern: '*.ts', path: '/repo' },
  })
  assert.deepEqual(normalizeAntigravityTool('search_web', { query: 'acp protocol' }), {
    name: 'web_search',
    args: { query: 'acp protocol' },
  })
  const steps = [{ title: 'Plan', status: 'done' }]
  assert.deepEqual(normalizeAntigravityTool('update_steps', { steps }), {
    name: 'update_steps',
    args: { steps },
  })
  assert.deepEqual(normalizeAntigravityTool('mcp_hobkin_browser_run', { target: 'canvas', do: 'read' }), {
    name: 'browser_run',
    args: { target: 'canvas', do: 'read' },
  })
})

test('formatAntigravityToolOutput normalizes shell exit codes for Hobkin shell blocks', () => {
  assert.deepEqual(
    formatAntigravityToolOutput('run_command', 'Command exited with code 0.\n\nCommand output:\nhello\n', undefined, false),
    { text: 'hello\n', isError: false },
  )
  assert.deepEqual(
    formatAntigravityToolOutput('run_command', 'Command exited with code 2.\n\nCommand output:\nboom\n', undefined, true),
    { text: 'boom\n\nCommand exited with code 2', isError: true },
  )
  assert.deepEqual(
    formatAntigravityToolOutput('run_command', 'plain failure', undefined, true),
    { text: 'plain failure', isError: true },
  )
})

test('AntigravityStream tracks usage, compaction, hidden thinking, diffs, and builds parentId-chained Pi v3 lines', () => {
  let idSeq = 0
  const stream = new AntigravityStream({
    cwd: '/repo',
    newId: () => `id-${++idSeq}`,
    now: () => new Date('2026-12-05T12:00:00.000Z'),
  })

  const allEvents: Record<string, unknown>[] = []
  const allLines: Record<string, unknown>[] = []
  const push = (out: { events: Record<string, unknown>[]; lines: Record<string, unknown>[] }) => {
    allEvents.push(...out.events)
    allLines.push(...out.lines)
  }

  push(stream.startSession('sess-1', 'gemini-4-neon', 1_000_000))
  push(stream.beginPrompt('Fix a.ts', [{ type: 'image', data: 'AAAA', mimeType: 'image/png' }]))
  push(stream.acceptUpdate({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Considering the edit…' } }))
  push(
    stream.acceptUpdate({
      sessionUpdate: 'tool_call',
      toolCallId: 'tc-1',
      title: 'edit_file',
      rawInput: { Path: '/repo/a.ts', Target: 'const a = 1', Replacement: 'const a = 2' },
      status: 'in_progress',
    }),
  )
  push(
    stream.acceptUpdate({
      sessionUpdate: 'tool_call_update',
      toolCallId: 'tc-1',
      status: 'completed',
      rawOutput: 'Edited a.ts',
      content: [{ type: 'diff', path: '/repo/a.ts', oldText: 'const a = 1', newText: 'const a = 2' }],
    }),
  )
  push(stream.acceptUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Updated a.ts.' } }))
  push(stream.acceptUpdate({ sessionUpdate: 'usage_update', used: 42_000, size: 1_000_000 }))
  push(
    stream.finishPrompt({
      stopReason: 'end_turn',
      usage: { inputTokens: 30_000, outputTokens: 1_500, cachedReadTokens: 10_500, cachedWriteTokens: 0 },
    }),
  )

  // Compaction lifecycle updates context meter cleanly.
  const compactStart = stream.beginCompacting()
  assert.equal(stream.context?.compacting, true)
  assert.ok(compactStart.length > 0)
  const compactEnd = stream.endCompacting()
  assert.equal(stream.context?.compacting, undefined)
  assert.equal(stream.context?.tokens, null)
  assert.equal(stream.context?.window, 1_000_000)
  assert.ok(compactEnd.length > 0)

  // Thinking deltas emit for pulse, and never leak into final visible reply.
  assert.ok(allEvents.some((e) => e.type === 'message_update' && (e.assistantMessageEvent as { type?: string })?.type === 'thinking_delta'))
  assert.ok(allEvents.some((e) => e.type === 'tool_execution_start' && e.toolName === 'edit'))
  assert.ok(allEvents.some((e) => e.type === 'tool_execution_end' && e.toolName === 'edit' && e.isError === false))
  assert.equal(stream.lastText, 'Updated a.ts.')

  // Verify strict parentId chain in generated Pi v3 session lines + image attachment.
  assert.equal(allLines[0]!.type, 'session')
  assert.equal(allLines[0]!.version, 3)
  const messages = allLines.filter((l) => l.type === 'message') as { id: string; parentId: string | null; message: { role: string; content: unknown[] } }[]
  assert.ok(messages.length >= 3)
  assert.equal(messages[0]!.message.role, 'user')
  assert.equal(messages[0]!.parentId, null)
  assert.ok(messages[0]!.message.content.some((c) => (c as { type?: string }).type === 'image'))
  for (let i = 1; i < messages.length; i++) {
    assert.equal(messages[i]!.parentId, messages[i - 1]!.id)
  }
  assert.ok(messages.some((m) => m.message.role === 'toolResult'))
})

test('usage_update closes open assistant text immediately so replies waiting on subagents finish cleanly', () => {
  let idSeq = 0
  const stream = new AntigravityStream({
    cwd: '/repo',
    newId: () => `id-${++idSeq}`,
    now: () => new Date('2026-12-05T12:00:00.000Z'),
  })
  stream.startSession('sess-2', 'gemini-4-neon', 1_000_000)
  stream.beginPrompt('Launch a helper')
  stream.acceptUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Started helper; will verify when it finishes.' } })

  // Model response completes and reports usage while the turn stays open waiting for a background subagent.
  const usageOut = stream.acceptUpdate({ sessionUpdate: 'usage_update', used: 104_000, size: 1_000_000 })
  const endedOnUsage = usageOut.events.filter((e) => e.type === 'message_end')
  assert.equal(endedOnUsage.length, 1)
  assert.deepEqual(endedOnUsage[0], {
    type: 'message_end',
    message: { role: 'assistant', content: [{ type: 'text', text: 'Started helper; will verify when it finishes.' }] },
  })

  // Later finishPrompt must not emit a duplicate message_end and still preserves the text.
  const finished = stream.finishPrompt({ stopReason: 'end_turn', usage: { inputTokens: 100_000, outputTokens: 200 } })
  assert.equal(finished.events.filter((e) => e.type === 'message_end').length, 0)
  assert.equal(finished.text, 'Started helper; will verify when it finishes.')
})

test('AntigravityStream preserves earlierReplies across mid-turn steer and follow-up prompts', () => {
  let idSeq = 0
  let tick = 1_766_600_000_000
  const stream = new AntigravityStream({
    cwd: '/repo',
    newId: () => `id-${++idSeq}`,
    now: () => new Date(tick),
  })
  stream.startSession('sess-3', 'gemini-4-neon', 1_000_000)
  stream.beginPrompt('First prompt')
  tick += 1_000
  stream.acceptUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'First reply before steer.' } })
  tick += 1_000
  stream.recordUserMessage('Steered note')
  tick += 1_000
  stream.acceptUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Second reply after steer.' } })
  stream.finishPrompt({ stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 20 } }, false, true)
  tick += 1_000
  stream.beginPrompt('Queued follow-up')
  tick += 1_000
  stream.acceptUpdate({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Final reply.' } })
  stream.finishPrompt({ stopReason: 'end_turn', usage: { inputTokens: 10, outputTokens: 20 } })

  assert.deepEqual(stream.earlierReplies, [
    { text: 'First reply before steer.', at: 1_766_600_001_000 },
    { text: 'Second reply after steer.', at: 1_766_600_003_000 },
  ])
  assert.equal(stream.lastText, 'Final reply.')
})
