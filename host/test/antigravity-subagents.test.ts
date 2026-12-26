import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { TeamsAgents } from '#shared/protocol/teams.ts'
import { AntigravitySubagents, parseAntigravityTranscript } from '../src/antigravity/subagents.ts'

test('planner tool completion and messages to the parent are progress, not a final answer', () => {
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
  assert.equal(parsed.done, false)
  assert.equal(parsed.failed, false)
  assert.equal(parsed.reportText, '')
  assert.ok(parsed.steps.some((step) => step.kind === 'tool' && step.name === 'read' && step.state === 'completed'))
  assert.ok(parsed.messages.some((msg) => msg.by === 'agent' && msg.text.includes('Found all host routes')))
})

test('the first and final transcript reads invalidate cached snapshots and publish exactly one terminal report', t => {
  const brainDir = mkdtempSync(join(tmpdir(), 'hobkin-agy-cache-'))
  t.after(() => rmSync(brainDir, { recursive: true, force: true }))
  const logs = join(brainDir, 'child', '.system_generated', 'logs')
  mkdirSync(logs, { recursive: true })
  const write = (status: string, content: string) => writeFileSync(join(logs, 'transcript.jsonl'),
    JSON.stringify({ type: 'PLANNER_RESPONSE', status, content }))
  const base: { teamsAgents: TeamsAgents } = { teamsAgents: {} }
  const snapshots: TeamsAgents[] = []
  const reports: unknown[] = []
  const tracker = new AntigravitySubagents({ brainDir, onChange: () => snapshots.push(tracker.merge(base).teamsAgents) })
  t.after(() => tracker.close())
  const call = { toolCallId: 'launch', rawName: 'invoke_subagent' }
  tracker.observeTool('r', 'p', call, event => reports.push(event))
  write('RUNNING', 'Reading files')
  tracker.observeTool('r', 'p', { ...call, status: 'completed', rawOutput: { conversationId: 'child' } })
  assert.equal(snapshots.at(-1)?.r[0].progress, 'Reading files')
  assert.equal(snapshots.at(-1)?.r[0].state, 'running')
  write('DONE', 'Files checked.')
  tracker.finishRun('r')
  assert.equal(snapshots.at(-1)?.r[0].state, 'done')
  assert.equal(snapshots[0].r[0].state, 'running')
  assert.equal(reports.length, 1)
  assert.equal(snapshots.length, 3)
})

test('native identities wait for matching successful launches in either order and never override ACP', t => {
  const brainDir = mkdtempSync(join(tmpdir(), 'hobkin-agy-link-'))
  t.after(() => rmSync(brainDir, { recursive: true, force: true }))
  const tracker = new AntigravitySubagents({ brainDir })
  t.after(() => tracker.close())
  const id = '11111111-1111-1111-1111-111111111111'
  const dir = join(brainDir, id, '.system_generated', 'logs')
  mkdirSync(dir, { recursive: true })
  const done = { source: 'MODEL', status: 'DONE' }
  writeFileSync(join(dir, 'transcript.jsonl'), JSON.stringify({ ...done, type: 'PLANNER_RESPONSE', content: 'Checked.' }))
  const rawArgs = { Role: 'Reviewer', Prompt: 'Check the changes.' }
  const planner = { ...done, type: 'PLANNER_RESPONSE', step_index: 1, tool_calls: [{ name: 'invoke_subagent',
    args: { Role: JSON.stringify(rawArgs.Role), Prompt: JSON.stringify(rawArgs.Prompt) } }] }
  const receipt = { ...done, type: 'GENERIC', step_index: 2, content: `Created the following subagent:\n{"conversationId":"${id}"}` }
  const launch = { rawName: 'invoke_subagent', rawArgs, status: 'completed', toolCallId: 'start' }
  for (const run of ['early', 'late']) {
    const reports: unknown[] = []
    tracker.observeParentStep(run, 'parent', planner)
    tracker.observeParentStep(run, 'foreign', receipt)
    if (run === 'early') tracker.observeParentStep(run, 'parent', receipt)
    tracker.observeTool(run, 'parent', { ...launch, toolCallId: 'different', rawArgs: { ...rawArgs, Prompt: 'Other' } })
    tracker.observeTool(run, 'parent', launch, event => reports.push(event.text))
    assert.equal(tracker.forRun(run)[1].state, run === 'early' ? 'done' : 'running')
    tracker.observeParentStep(run, 'parent', receipt)
    tracker.observeTool(run, 'parent', { ...launch, toolCallId: 'duplicate' })
    assert.deepEqual(tracker.forRun(run).map(a => a.state), ['running', 'done', 'running'])
    assert.deepEqual(reports, ['Checked.'])
  }
  tracker.observeParentStep('direct', 'parent', planner)
  tracker.observeParentStep('direct', 'parent', receipt)
  tracker.observeTool('direct', 'parent', { ...launch, rawOutput: { conversationId: 'other' } })
  assert.equal(tracker.forRun('direct')[0].state, 'running')
  tracker.observeParentStep('failure', 'parent', planner)
  tracker.observeTool('failure', 'parent', { ...launch, status: 'failed' })
  tracker.observeParentStep('failure', 'parent', receipt)
  assert.equal(tracker.forRun('failure')[0].state, 'failed')
})

test('only confirmed native stops affect their own run, session and targets; late results cannot reopen rows', t => {
  const tracker = new AntigravitySubagents({ brainDir: '/nonexistent', now: () => 42 })
  t.after(() => tracker.close())
  const launch = (run: string, id: string) => tracker.observeTool(run, 'p', {
    toolCallId: id, rawName: 'invoke_subagent', status: 'completed', rawOutput: { conversationId: id },
  })
  for (const run of ['r', 'other']) for (const id of ['a', 'b']) launch(run, id)
  const states = (run = 'r') => tracker.forRun(run).map(a => a.state)
  const success = 'Successfully killed 1 subagent(s) and their descendants.\nKilled roles: worker'
  for (const [id, status, rawOutput] of [
    ['cancel', 'cancelled', success], ['fail', 'failed', success], ['error', 'completed', { error: 'not allowed' }],
    ['ambiguous', 'completed', 'Request sent.'], ['partial', 'completed', 'Successfully killed 0 subagent(s) and their descendants.'],
  ] as const) {
    tracker.observeTool('r', 'p', { toolCallId: id, rawName: 'manage_subagents', rawArgs: { Action: 'kill_all' }, status, rawOutput })
    assert.deepEqual(states(), ['running', 'running'])
  }
  tracker.observeTool('r', 'p', { toolCallId: 'k', rawName: 'manage_subagents', rawArgs: { Action: 'kill', ConversationIds: ['a'] } })
  tracker.observeTool('r', 'other', { toolCallId: 'k', rawName: '', status: 'completed', rawOutput: success })
  tracker.observeTool('other', 'p', { toolCallId: 'k', rawName: '', status: 'completed', rawOutput: success })
  assert.deepEqual(states(), ['running', 'running'])
  tracker.observeTool('r', 'p', { toolCallId: 'k', rawName: '', status: 'completed', rawOutput: { output: success } })
  assert.deepEqual(states(), ['unknown', 'running'])
  assert.equal(tracker.forRun('r')[0].endedAt, 42)
  tracker.observeTool('r', 'p', { toolCallId: 'all', rawName: 'manage_subagents', rawArgs: { action: 'kill_all' }, status: 'in_progress' })
  launch('r', 'later')
  tracker.observeTool('r', 'p', { toolCallId: 'all', rawName: '', status: 'completed', rawOutput: success })
  launch('r', 'a')
  assert.deepEqual(states(), ['unknown', 'unknown', 'running'])
  assert.deepEqual(states('other'), ['running', 'running'])
})

test('an explicit empty list retires 12 stale launches, not pending launches, swarm workers or later children', t => {
  const tracker = new AntigravitySubagents({ brainDir: '/nonexistent' })
  t.after(() => tracker.close())
  for (let i = 0; i < 12; i++) tracker.observeTool('r', 'p', {
    rawName: 'invoke_subagent', toolCallId: String(i), status: 'completed', rawOutput: i ? { conversationId: `child-${i}` } : undefined,
  })
  tracker.observeTool('r', 'p', { rawName: 'swarm', toolCallId: 'add', rawArgs: { action: 'add', name: 'worker' }, status: 'completed' })
  tracker.observeTool('r', 'p', { rawName: 'invoke_subagent', toolCallId: 'pending' })
  const list = { rawName: 'manage_subagents', rawArgs: { Action: 'list' }, status: 'completed' }
  tracker.observeTool('r', 'p', { ...list, toolCallId: 'bad-list', rawOutput: 'not a list' })
  assert.equal(tracker.forRun('r').filter(a => a.state === 'running').length, 14)
  tracker.observeTool('r', 'p', { ...list, toolCallId: 'list', rawOutput: '[]' })
  assert.deepEqual(tracker.forRun('r').filter(a => a.state === 'running').map(a => a.name), ['worker', 'Subagent'])
  tracker.finishRun('r')
  assert.ok(tracker.forRun('r').every(a => a.state === 'unknown'))
})

test('batched launches retain separate identities, including when arguments arrive after the title', t => {
  const tracker = new AntigravitySubagents({ brainDir: '/nonexistent' })
  t.after(() => tracker.close())
  tracker.observeTool('r', 'p', { toolCallId: 'batch', title: 'invoke_subagent' })
  tracker.observeTool('r', 'p', { toolCallId: 'batch', rawArgs: { Subagents: [{ Role: 'A' }, { Role: 'B' }] },
    rawOutput: { results: [{ conversationId: 'first' }, { conversationId: 'second' }] }, status: 'completed' })
  const kill = { rawName: 'manage_subagents', rawArgs: { Action: 'kill', ConversationIds: ['second'] }, status: 'completed' }
  tracker.observeTool('r', 'p', { ...kill, toolCallId: 'bad', rawOutput: { success: false },
    content: [{ type: 'text', text: 'Successfully killed 1 subagent(s) and their descendants.' }] })
  assert.deepEqual(tracker.forRun('r').map(a => [a.name, a.state]), [['A', 'running'], ['B', 'running']])
  tracker.observeTool('r', 'p', { ...kill, toolCallId: 'good', rawOutput: { success: true } })
  assert.deepEqual(tracker.forRun('r').map(a => a.state), ['running', 'unknown'])
})

test('failed and cancelled launches publish once; completed tool results alone never produce a success report', t => {
  const tracker = new AntigravitySubagents({ brainDir: '/nonexistent' })
  t.after(() => tracker.close())
  const reports: unknown[] = []
  for (const id of ['failed', 'cancelled', 'completed']) {
    tracker.observeTool('r', 'p', { rawName: 'invoke_subagent', toolCallId: id }, e => reports.push(e.ok))
    tracker.observeTool('r', 'p', { toolCallId: id, status: id, rawOutput: 'Tool finished' })
    tracker.observeTool('r', 'p', { toolCallId: id, status: 'failed' })
  }
  assert.deepEqual(tracker.forRun('r').map(a => a.state), ['failed', 'failed', 'running'])
  assert.deepEqual(reports, [false, false])
})

test('native identity beats display output, and an explicit launch error cannot leave a ghost', t => {
  const tracker = new AntigravitySubagents({ brainDir: '/nonexistent' })
  t.after(() => tracker.close())
  const launch = { rawName: 'invoke_subagent', status: 'completed' }
  tracker.observeTool('r', 'p', { ...launch, toolCallId: 'a', rawOutput: { conversationId: 'child', output: 'Started' } })
  tracker.observeTool('r', 'p', { ...launch, toolCallId: 'b', rawOutput: { error: 'Quota exhausted' } })
  tracker.observeTool('r', 'p', { toolCallId: 'stop', rawName: 'manage_subagents', status: 'completed',
    rawArgs: { Action: 'kill', ConversationIds: ['child'] }, rawOutput: { metadata: {} },
    content: [{ type: 'text', text: 'Successfully killed 1 subagent(s) and their descendants.' }] })
  assert.deepEqual(tracker.forRun('r').map(a => a.state), ['unknown', 'failed'])
})

test('swarm kill needs a successful result; admission alone does not end a worker', t => {
  const tracker = new AntigravitySubagents()
  t.after(() => tracker.close())
  tracker.observeTool('r', 'p', { rawName: 'swarm', toolCallId: 'add', rawArgs: { action: 'add', name: 'w' }, status: 'completed' })
  const kill = { rawName: 'swarm', toolCallId: 'kill', rawArgs: { action: 'kill', name: 'w' } }
  tracker.observeTool('r', 'p', kill)
  assert.equal(tracker.forRun('r')[0].state, 'running')
  tracker.observeTool('r', 'p', { ...kill, status: 'failed' })
  assert.equal(tracker.forRun('r')[0].state, 'running')
  tracker.observeTool('r', 'p', { ...kill, toolCallId: 'retry', status: 'completed', rawOutput: { success: true } })
  assert.equal(tracker.forRun('r')[0].state, 'unknown')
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
      rawOutput: { success: true },
      status: 'completed',
    })
    assert.ok(tracker.forRun('hobkin.abc.1').some((a) => a.name === 'tester' && a.state === 'unknown'))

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
