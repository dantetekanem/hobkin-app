import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TeamsAgents } from '#shared/protocol/teams.ts'
import { AntigravitySubagents, parseAntigravityTranscript } from '../src/antigravity/subagents.ts'

test('parseAntigravityTranscript extracts steps, model, tokens, progress, messages, and completion', () => {
  const raw = [
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      step_index: 1,
      model: 'gemini-4-neon',
      input_tokens: 1200,
      output_tokens: 300,
      cache_read_tokens: 500,
      content: 'Scanning files for routes',
      tool_calls: [{ id: 'c1', name: 'read_file', args: { Path: '/repo/host/src/host.ts' } }],
    }),
    JSON.stringify({
      type: 'TOOL_RESULT',
      tool_call_id: 'c1',
      content: 'export function createHost() {}',
      status: 'DONE',
    }),
    JSON.stringify({
      type: 'PLANNER_RESPONSE',
      step_index: 2,
      model: 'gemini-4-neon',
      tool_calls: [{ id: 'c2', name: 'send_message', args: { Recipient: 'parent-1', Message: 'Found all host routes cleanly.' } }],
      status: 'DONE',
    }),
  ].join('\n')

  const parsed = parseAntigravityTranscript(raw, 'parent-1')
  assert.equal(parsed.model, 'gemini-4-neon')
  assert.equal(parsed.tokens, 2000)
  assert.equal(parsed.done, true)
  assert.equal(parsed.failed, false)
  assert.match(parsed.reportText, /Found all host routes cleanly/)
  assert.ok(parsed.steps.some((step) => step.kind === 'tool' && step.name === 'read' && step.state === 'completed'))
  assert.ok(parsed.messages.some((msg) => msg.by === 'agent' && msg.text.includes('Found all host routes')))
})

test('AntigravitySubagents tracks invoke_subagent and swarm, merges into snapshot.teamsAgents, and emits subagent_report', () => {
  const brainDir = mkdtempSync(join(tmpdir(), 'hobkin-agy-brain-'))
  let ticks = 0
  const reports: Record<string, unknown>[] = []
  const tracker = new AntigravitySubagents({
    brainDir,
    pollMs: 60_000,
    onChange: () => {
      ticks += 1
    },
  })

  try {
    const convId = '11111111-2222-3333-4444-555555555555'
    const logDir = join(brainDir, convId, '.system_generated', 'logs')
    mkdirSync(logDir, { recursive: true })
    const transcript = join(logDir, 'transcript.jsonl')
    writeFileSync(
      transcript,
      JSON.stringify({
        type: 'PLANNER_RESPONSE',
        step_index: 1,
        model: 'gemini-4-neon',
        input_tokens: 800,
        output_tokens: 200,
        content: 'Inspecting router files',
        status: 'RUNNING',
      }) + '\n',
    )

    // 1. Subagent starts running.
    tracker.observeTool(
      'hobkin.abc.1',
      'parent-conv',
      {
        toolCallId: 'tc-sub-1',
        rawName: 'invoke_subagent',
        rawArgs: { TypeName: 'research', Role: 'Codebase Researcher', Prompt: 'Inspect host routing.' },
        status: 'in_progress',
      },
      (ev) => reports.push(ev),
    )
    assert.equal(tracker.forRun('hobkin.abc.1').length, 1)
    assert.equal(tracker.forRun('hobkin.abc.1')[0]!.name, 'Codebase Researcher')
    assert.equal(tracker.forRun('hobkin.abc.1')[0]!.from, 'antigravity')
    assert.equal(tracker.forRun('hobkin.abc.1')[0]!.state, 'running')

    // 2. Output reveals conversationId -> tails transcript immediately.
    tracker.observeTool(
      'hobkin.abc.1',
      'parent-conv',
      {
        toolCallId: 'tc-sub-1',
        rawName: 'invoke_subagent',
        rawArgs: { TypeName: 'research', Role: 'Codebase Researcher', Prompt: 'Inspect host routing.' },
        rawOutput: JSON.stringify({ conversationId: convId }),
        status: 'completed',
      },
      (ev) => reports.push(ev),
    )
    const afterStart = tracker.forRun('hobkin.abc.1')[0]!
    assert.equal(afterStart.model, 'gemini-4-neon')
    assert.equal(afterStart.tokens, 1000)

    // 3. Swarm worker add & kill.
    tracker.observeTool('hobkin.abc.1', 'parent-conv', {
      toolCallId: 'tc-sw-1',
      rawName: 'swarm',
      rawArgs: { action: 'add', name: 'tester', brief: 'Run integration tests' },
      status: 'completed',
    })
    assert.ok(tracker.forRun('hobkin.abc.1').some((a) => a.name === 'tester' && a.group === 'swarm' && a.state === 'running'))

    tracker.observeTool('hobkin.abc.1', 'parent-conv', {
      toolCallId: 'tc-sw-2',
      rawName: 'swarm',
      rawArgs: { action: 'kill', name: 'tester' },
      status: 'completed',
    })
    assert.ok(tracker.forRun('hobkin.abc.1').some((a) => a.name === 'tester' && a.state === 'done'))

    // 4. Child transcript completes -> updates state to done and emits subagent_report once.
    writeFileSync(
      transcript,
      [
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          step_index: 1,
          model: 'gemini-4-neon',
          input_tokens: 800,
          output_tokens: 200,
          content: 'Inspecting router files',
          status: 'RUNNING',
        }),
        JSON.stringify({
          type: 'PLANNER_RESPONSE',
          step_index: 2,
          model: 'gemini-4-neon',
          content: 'Routing analysis complete.',
          status: 'DONE',
        }),
      ].join('\n') + '\n',
    )
    tracker.pollNow()
    const finished = tracker.forRun('hobkin.abc.1').find((a) => a.key === 'tc-sub-1')!
    assert.equal(finished.state, 'done')
    assert.equal(reports.length, 1)
    assert.equal(reports[0]!.type, 'subagent_report')
    assert.equal(reports[0]!.name, 'Codebase Researcher')
    assert.equal(reports[0]!.ok, true)

    // 5. Merge preserves existing Pi teamsAgents on other runs.
    const base: { teamsAgents: TeamsAgents } = {
      teamsAgents: {
        'other.run': [{ key: 'k1', name: 'pi-agent', task: 'Pi work', state: 'running', from: 'teams' }],
      },
    }
    const merged = tracker.merge(base)
    assert.equal(merged.teamsAgents['other.run']!.length, 1)
    assert.equal(merged.teamsAgents['hobkin.abc.1']!.length, 2)
    assert.ok(ticks > 0)
  } finally {
    tracker.close()
    rmSync(brainDir, { recursive: true, force: true })
  }
})
