import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { HobkinApplication } from 'hobkin/src/cli/application.mjs'
import { atomicJson, initialize } from 'hobkin/src/cli/config.mjs'
import { ANTIGRAVITY_DEFAULTS } from '#shared/protocol/antigravity.ts'
import { KeptAcpSessions } from '../src/antigravity/acp-client.ts'
import { AntigravityCommands } from '../src/antigravity/commands.ts'
import { AntigravitySubagents } from '../src/antigravity/subagents.ts'
import {
  matchesTranscriptUserInput,
  runAntigravityHarness,
  steerMarker,
  type AntigravityChild,
  type AntigravityHarnessOptions,
  type AntigravityHarnessRequest,
  type AntigravityHarnessResult,
} from '../src/antigravity/harness.ts'

/** Writes an executable fake `agy` script speaking ACP v1 JSON-RPC 2.0 over stdio. */
function makeFakeAgy(dir: string, logFile: string, permissionRequests: { sessionId?: string; path: string; content: string; before?: string }[] = []): string {
  const script = join(dir, 'fake-agy')
  const js = `#!/usr/bin/env node
const fs = require('node:fs');
const readline = require('node:readline');
const logFile = ${JSON.stringify(logFile)};
const permissionRequests = ${JSON.stringify(permissionRequests)};
const log = (entry) => fs.appendFileSync(logFile, JSON.stringify({ pid: process.pid, argv: process.argv.slice(2), ...entry }) + '\\n');
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');

let sessionId = 'agy-sess-1';
let currentModel = 'gemini-4-neon';
let currentEffort = 'medium';
let pendingCancel = null;
let activeSteerable = null;
let permissionPrompt = null;
let nextPermission = 0;
const askPermission = () => {
  const request = permissionRequests[nextPermission];
  send({ jsonrpc: '2.0', id: 'permission-' + nextPermission, method: 'session/request_permission', params: {
    sessionId: request.sessionId || sessionId,
    toolCall: { toolCallId: 'file-' + nextPermission, kind: 'edit',
      name: request.before === undefined ? 'write_to_file' : 'replace_file_content',
      rawInput: request.before === undefined
        ? { TargetFile: request.path, CodeContent: request.content, Overwrite: true, Append: false, Description: 'Write a note' }
        : { TargetFile: request.path, TargetContent: request.before, ReplacementContent: request.content, StartLine: 1, EndLine: 1, AllowMultiple: false },
      locations: [{ path: request.path }] },
    options: [{ optionId: 'always', kind: 'allow_always' }, { optionId: 'once', kind: 'allow_once' }, { optionId: 'deny', kind: 'reject_once' }],
  } });
};

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  log({ method: msg.method, id: msg.id, params: msg.params, outcome: msg.result?.outcome });

  if (permissionPrompt !== null && msg.id === 'permission-' + nextPermission && msg.result?.outcome) {
    const { path, content, before } = permissionRequests[nextPermission++];
    if (msg.result.outcome.optionId === 'once') {
      fs.writeFileSync(path, before === undefined ? content : fs.readFileSync(path, 'utf8').replace(before, content));
    }
    if (nextPermission < permissionRequests.length) askPermission();
    else send({ jsonrpc: '2.0', id: permissionPrompt, result: { stopReason: 'end_turn' } });
    return;
  }

  if (msg.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { promptCapabilities: { image: true } },
        _meta: { antigravity: { tier: { name: 'Google AI Ultra' } } },
      },
    });
    return;
  }

  if (msg.method === 'session/new') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId,
        models: { availableModels: [{ modelId: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
        configOptions: [
          { id: 'model', currentValue: currentModel, options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }] },
          { id: 'thought_level', currentValue: currentEffort, options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'max' }] },
        ],
      },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'available_commands_update',
          availableCommands: [{ name: 'plan', description: 'Plan first' }, { name: 'compact', description: 'Compact' }],
        },
      },
    });
    return;
  }

  if (msg.method === 'session/resume') {
    if (msg.params.sessionId === 'gone') return send({ id: msg.id, error: { message: '429 Too many requests' } });
    sessionId = msg.params.sessionId || sessionId;
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        sessionId,
        configOptions: [
          { id: 'model', currentValue: currentModel },
          { id: 'thought_level', currentValue: currentEffort },
        ],
      },
    });
    return;
  }

  if (msg.method === 'session/set_config_option') {
    if (msg.params.configId === 'model') currentModel = msg.params.value;
    if (msg.params.configId === 'thought_level') currentEffort = msg.params.value;
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        configOptions: [
          { id: 'model', currentValue: currentModel },
          { id: 'thought_level', currentValue: currentEffort },
        ],
      },
    });
    return;
  }

  if (msg.method === 'session/cancel') {
    if (activeSteerable) {
      const prev = activeSteerable;
      activeSteerable = null;
      if (prev.rejectOnCancel) {
        send({ jsonrpc: '2.0', id: prev.id, error: { code: -32800, message: 'Request cancelled' } });
      } else {
        send({ jsonrpc: '2.0', id: prev.id, result: { stopReason: 'cancelled', usage: { inputTokens: 300, outputTokens: 10 } } });
      }
      return;
    }
    if (pendingCancel) {
      const done = pendingCancel;
      pendingCancel = null;
      done();
    }
    return;
  }

  if (msg.method === 'session/close') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
    return;
  }

  if (msg.method === 'session/prompt') {
    if (permissionRequests.length) {
      permissionPrompt = msg.id;
      askPermission();
      return;
    }
    const text = (msg.params.prompt || []).map((b) => b.text || '').join(' ');

    if (text === 'native-activity') {
      const transcript = ${JSON.stringify(join(dir, 'agy-sess-1', '.system_generated', 'logs', 'transcript.jsonl'))};
      const update = fields => send({ method: 'session/update', params: { sessionId, update: fields } });
      for (const Role of ['Writer', 'Inspector']) {
        update({ sessionUpdate: 'tool_call', name: 'invoke_subagent', toolCallId: Role, rawInput: { Role, Prompt: 'Inspect ' + 'x'.repeat(3000) } });
        update({ sessionUpdate: 'tool_call_update', toolCallId: Role, status: 'completed' });
      }
      fs.appendFileSync(transcript, fs.readFileSync(transcript + '.next'));
      return send({ id: msg.id, result: { stopReason: 'end_turn' } });
    }
    if (text === 'helper-activity') {
      const update = (toolCallId, fields, owner = sessionId) => send({ method: 'session/update', params: {
        sessionId: owner, update: { sessionUpdate: fields.name ? 'tool_call' : 'tool_call_update', toolCallId, ...fields },
      } });
      update('a', { name: 'invoke_subagent', rawInput: { Role: 'Inspector' } });
      update('a', { status: 'completed', rawOutput: {}, content: [{ type: 'content', content: { type: 'text', text: '{"conversationId":"child"}' } }] });
      update('b', { name: 'invoke_subagent', args: { Role: 'Writer' } });
      update('b', { status: 'completed', rawOutput: { conversation_id: 'writer' } });
      update('b', { status: 'failed' }, 'another-session');
      update('stop', { name: 'manage_subagents', rawInput: { Action: 'kill', ConversationIds: ['writer'] } });
      update('stop', { status: 'completed', content: [{ type: 'text', text: 'Successfully killed 1 subagent(s) and their descendants.' }] });
      update('sw', { name: 'swarm', args: { action: 'add', name: 'scout' } });
      update('sw', { status: 'failed' });
      return send({ id: msg.id, result: { stopReason: 'end_turn' } });
    }
    if (text === 'quota-error') return send({ id: msg.id, error: { code: -32603, message: 'Request failed', data: { status: 429, retryAfter: 12 } } });
    if (text === 'quota-warning' || text === 'quota-after-work') {
      if (text === 'quota-after-work') {
        send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Checking the file.' } } } });
        send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'usage_update', used: 100 } } });
      }
      for (const part of ['01:38:56 PM Individual quota reached. Please upgrade your subscription ', 'to increase your limits. Resets in 7m11s.']) {
        send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: part } } } });
      }
      return send({ id: msg.id, result: { stopReason: 'end_turn' } });
    }

    // Simulate real agy acp concurrent session/prompt steering:
    // resolve the superseded prompt IMMEDIATELY and transfer execution to the new prompt.
    if (activeSteerable) {
      const prev = activeSteerable;
      activeSteerable = null;
      send({
        jsonrpc: '2.0',
        id: prev.id,
        result: { stopReason: 'end_turn', usage: { inputTokens: 500, outputTokens: 20 } },
      });
      if (text.includes('STEER_HOLD')) {
        activeSteerable = { id: msg.id };
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Re-steering...' } } },
        });
        return;
      }
      setTimeout(() => {
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-steer', status: 'completed', rawOutput: 'ok' } },
        });
        send({
          jsonrpc: '2.0',
          method: 'session/update',
          params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Steered reply: ' + text } } },
        });
        send({
          jsonrpc: '2.0',
          id: msg.id,
          result: { stopReason: 'end_turn', usage: { inputTokens: 600, outputTokens: 40 } },
        });
      }, 30);
      return;
    }

    if (text.includes('WAIT_FOR_STEER')) {
      activeSteerable = { id: msg.id, rejectOnCancel: text.includes('REJECT_ON_CANCEL') };
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: {
          sessionId,
          update: {
            sessionUpdate: 'tool_call',
            toolCallId: 'tc-steer',
            name: 'run_command',
            args: { CommandLine: 'sleep 1' },
            status: 'in_progress',
          },
        },
      });
      return;
    }

    if (text.includes('WAIT_FOR_CANCEL')) {
      send({
        jsonrpc: '2.0',
        method: 'session/update',
        params: { sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Working...' } } },
      });
      pendingCancel = () => {
        send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'cancelled', usage: { inputTokens: 200, outputTokens: 5 } } });
      };
      return;
    }

    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId, update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Thinking quietly' } } },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'tc-1',
          title: 'run_command',
          rawInput: { CommandLine: 'echo ok' },
          status: 'in_progress',
        },
      },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'tc-1',
          status: 'completed',
          rawOutput: 'Command exited with code 0.\\n\\nCommand output:\\nok\\n',
        },
      },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Reply(' + currentModel + '/' + currentEffort + '): ' + text } },
      },
    });
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId, update: { sessionUpdate: 'usage_update', used: 12000, size: 1000000 } },
    });
    send({
      jsonrpc: '2.0',
      id: msg.id,
      result: {
        stopReason: 'end_turn',
        usage: { inputTokens: 8000, outputTokens: 400, cachedReadTokens: 3600 },
      },
    });
  }
});
`
  writeFileSync(script, js)
  chmodSync(script, 0o755)
  return script
}

test('empty ACP results recover each child from the current parent turn before the lead finishes', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'hobkin-agy-native-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const log = (id: string, records: object[]) => {
    const dir = join(cwd, id, '.system_generated', 'logs')
    mkdirSync(dir, { recursive: true })
    const file = join(dir, 'transcript.jsonl')
    writeFileSync(file, records.map(r => JSON.stringify(r)).join('\n') + '\n')
    return file
  }
  const invoke = (role: string) => ({ name: 'invoke_subagent', args: {
    Role: JSON.stringify(role), Prompt: '"Inspect ' + 'x'.repeat(2039) + '\n<truncated 962 bytes>',
  } })
  const receipt = (step_index: number, conversationId: string) => ({
    type: 'GENERIC', status: 'DONE', source: 'MODEL', step_index,
    content: `Created At: 2026-12-26T11:36:13-05:00\nCompleted At: 2026-12-26T11:37:23-05:00\nCreated the following subagent:\n${JSON.stringify({ conversationId }, null, 2)}\nThe subagent will send you a message.`,
  })
  const planner = { type: 'PLANNER_RESPONSE', source: 'MODEL', status: 'DONE' }
  const old = '11111111-1111-1111-1111-111111111111'
  const child = '22222222-2222-2222-2222-222222222222'
  const writer = '33333333-3333-3333-3333-333333333333'
  const file = log('agy-sess-1', [
    { ...planner, step_index: 0, tool_calls: [invoke('Inspector')] }, receipt(1, old),
  ])
  log(old, [{ ...planner, content: 'Wrong turn.' }])
  log(child, [{ ...planner, content: 'Checked.' }])
  log(writer, [{ ...planner, content: 'Still editing', tool_calls: [{ name: 'edit_file' }] }])
  writeFileSync(file + '.next', [
    { ...planner, step_index: 2, tool_calls: [{ name: 'read_file' }, invoke('Inspector'), invoke('Writer')] },
    receipt(3, old), receipt(4, child), receipt(5, writer),
  ].map(r => JSON.stringify(r)).join('\n') + '\n')
  const subagents = new AntigravitySubagents({ brainDir: cwd })
  t.after(() => subagents.close())
  const reports: unknown[] = []
  const states: unknown[] = []
  const result = await runAntigravityHarness({ cwd, id: 'run', prompt: 'native-activity', sessionFile: join(cwd, 'turn.jsonl') }, {
    onEvent(event) {
      if (event.type === 'subagent_report') reports.push([event.name, event.text])
      if (event.type === 'turn_end') states.push(subagents.forRun('run').map(a => [a.name, a.state, a.progress]))
    },
  }, { agy: makeFakeAgy(cwd, join(cwd, 'rpc.jsonl')), settings: ANTIGRAVITY_DEFAULTS, title: 'Test', directions: '',
    ask: async () => null, brainDir: cwd, subagents })
  assert.equal(result.status, 'completed', result.error)
  assert.deepEqual(states, [[['Writer', 'running', 'Still editing'], ['Inspector', 'done', 'Checked.']]])
  assert.deepEqual(reports, [['Inspector', 'Checked.']])
})

test('ACP nameless updates publish child reports and confirmed stops before the prompt ends', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'hobkin-agy-helpers-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const logs = join(cwd, 'child', '.system_generated', 'logs')
  mkdirSync(logs, { recursive: true })
  writeFileSync(join(logs, 'transcript.jsonl'), JSON.stringify({ type: 'PLANNER_RESPONSE', status: 'DONE', content: 'All clear.' }))
  const subagents = new AntigravitySubagents({ brainDir: cwd })
  t.after(() => subagents.close())
  const states: string[][] = []
  const reports: unknown[] = []
  const result = await runAntigravityHarness({ cwd, id: 'req', prompt: 'helper-activity', sessionFile: join(cwd, 'turn.jsonl') }, {
    onEvent(event) {
      if (event.type === 'tool_execution_end') states.push(subagents.forRun('run').map(a => a.state))
      if (event.type === 'subagent_report') reports.push([event.name, event.ok, event.text])
    },
  }, { agy: makeFakeAgy(cwd, join(cwd, 'rpc.jsonl')), settings: ANTIGRAVITY_DEFAULTS, title: 'Test', directions: '',
    ask: async () => null, brainDir: cwd, runId: 'run', subagents })
  assert.equal(result.status, 'completed', result.error)
  assert.deepEqual(states, [['done'], ['done', 'running'], ['done', 'unknown'], ['done', 'unknown', 'failed']])
  assert.deepEqual(reports, [['Inspector', true, 'All clear.']])
})

test('Antigravity terminal quota warning and ACP failure carry reset time, but chat and failed resume do not', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'hobkin-agy-quota-'))
  t.after(() => rmSync(cwd, { recursive: true, force: true }))
  const log = join(cwd, 'rpc.jsonl')
  const agy = makeFakeAgy(cwd, log)
  const run = (prompt: string, resume?: string) => runAntigravityHarness({
    cwd, prompt, id: 'turn', sessionFile: join(cwd, 'turn.jsonl'), resume, quotaSession: resume,
  }, {}, { agy, brainDir: cwd, settings: ANTIGRAVITY_DEFAULTS, durable: true, title: 'Test', directions: '', ask: async () => null })
  for (const [prompt, delay] of [['quota-warning', 431000], ['quota-error', 12000], ['quota-after-work', 431000]] as const) {
    const before = Date.now()
    const result = await run(prompt)
    assert.equal(result.status, 'failed')
    assert.equal(result.sessionId, 'agy-sess-1')
    const at = result.quota?.resetAt
    assert.ok(at && at >= before + delay && at <= Date.now() + delay)
  }
  const chat = await run('Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 7m11s.')
  assert.equal(chat.status, 'completed')
  assert.equal(chat.quota, undefined)
  const gone = await run('continue', 'gone')
  assert.equal(gone.status, 'failed')
  assert.equal(gone.quota, undefined)
  assert.equal(readFileSync(log, 'utf8').trim().split('\n').filter(line => JSON.parse(line).method === 'session/new').length, 4)
})

test('Antigravity Work writes its assigned PR note and edits its check memory without a question', async (t) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-agy-permissions-')))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const logFile = join(home, 'rpc.jsonl')
  const scheduleId = 'work.finances.do'
  const checkFolder = join(home, 'checks', scheduleId)
  const notesFolder = join(home, 'work', 'finances', 'prs')
  mkdirSync(checkFolder, { recursive: true })
  mkdirSync(notesFolder, { recursive: true })
  const own = join(checkFolder, 'memory.md')
  const note = join(notesFolder, 'd32623.md')
  const other = join(notesFolder, 'dec234.md')
  writeFileSync(own, 'Before')
  writeFileSync(other, 'Other item')
  const agy = makeFakeAgy(home, logFile, [
    { path: note, content: '# Skipping a weekly goal step fails when the next day is a break\n' },
    { path: own, before: 'Before', content: 'Checkpoint' },
    { path: other, content: 'Not mine' },
    { sessionId: 'different-session', path: own, content: 'Not my session' },
  ])
  const controller = new AbortController()
  const admission = { id: 'work:finances:do:fixture', harnessId: 'agy-work-fixture', kind: 'background', status: 'running', scheduleId,
    work: { lane: 'do', slug: 'finances', item: 'd32623', descriptionItem: 'd32623' } }
  type Turn = (request: AntigravityHarnessRequest & { purpose: string }, options?: AntigravityHarnessOptions) => Promise<AntigravityHarnessResult>
  const app = new HobkinApplication() as HobkinApplication & { ownedHarness(run: Turn): Turn }
  Object.assign(app, { config: {}, runTitle: () => undefined, runtime: {
    directory: home,
    runIndex: async () => ({ runs: { [admission.id]: admission } }),
    active: new Map([[admission.id, { request: admission, admitted: true, controller }]]),
    ownedLifecycle: { register: () => ({ cancel: async () => {} }) },
    bindHarness() {},
  } })
  const asks: string[] = []
  const run = app.ownedHarness((request, options) => runAntigravityHarness(request, options ?? {}, {
    agy, settings: { ...ANTIGRAVITY_DEFAULTS, permissions: 'ask' }, title: 'Finances fixture', directions: '',
    ask: async ({ question }) => { asks.push(question); return 'deny' },
  }))
  const result = await run({ id: admission.harnessId, purpose: 'work-do', cwd: home, prompt: 'Record the fix.',
    sessionFile: join(home, 'turn.jsonl'), signal: controller.signal })
  assert.equal(result.status, 'completed', result.error)
  const replies = readFileSync(logFile, 'utf8').trim().split('\n').map(line => JSON.parse(line)).filter(line => line.outcome)
  assert.deepEqual(replies.map(line => [line.id, line.outcome]), [
    ['permission-0', { outcome: 'selected', optionId: 'once' }],
    ['permission-1', { outcome: 'selected', optionId: 'once' }],
    ['permission-2', { outcome: 'selected', optionId: 'deny' }],
    ['permission-3', { outcome: 'selected', optionId: 'deny' }],
  ])
  assert.deepEqual(asks, [`Change ${other}?`, `Change ${own}?`])
  assert.equal(readFileSync(own, 'utf8'), 'Checkpoint')
  assert.match(readFileSync(note, 'utf8'), /next day is a break/)
  assert.equal(readFileSync(other, 'utf8'), 'Other item')
})

test('runAntigravityHarness runs bypassed durable turns, reuses warm ACP session, and preserves cache on cold resume', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hobkin-agy-harness-'))
  const logFile = join(dir, 'rpc.jsonl')
  const fakeAgy = makeFakeAgy(dir, logFile)
  const kept = new KeptAcpSessions()
  const commands = new AntigravityCommands({ findAgy: () => fakeAgy })

  try {
    const sessionFile = join(dir, 'turn-1.jsonl')
    const events1: Record<string, unknown>[] = []
    let control1: AntigravityChild | null = null

    // Turn 1: fresh durable session -> bypass flag, session/new with systemPrompt.append, warm pooled afterward.
    const r1 = await runAntigravityHarness(
      {
        id: 'h-1',
        cwd: dir,
        prompt: 'First message',
        sessionFile,
      },
      {
        onEvent: (ev) => events1.push(ev),
        onControl: (child) => {
          control1 = child
        },
      },
      {
        agy: fakeAgy,
        settings: { ...ANTIGRAVITY_DEFAULTS, model: 'gemini-4-neon', effort: 'high', permissions: 'all' },
        title: 'Test Hobkin',
        directions: 'Use hobkin memory when helpful.',
        ask: async () => null,
        durable: true,
        kept,
        commands,
      },
    )

    assert.equal(r1.status, 'completed')
    assert.equal(r1.sessionId, 'agy-sess-1')
    assert.match(r1.text ?? '', /Reply\(gemini-4-neon\/high\): First message/)
    assert.ok(control1 !== null)
    // Passively remembered slash commands from `available_commands_update`.
    assert.ok((await commands.list(dir)).some((c) => c.name === 'plan'))
    // Persisted Pi v3 session JSONL.
    const jsonl1 = readFileSync(sessionFile, 'utf8').trim().split('\n')
    assert.ok(jsonl1.length >= 3)
    assert.equal(JSON.parse(jsonl1[0]!).version, 3)

    // Turn 2: same durable sessionFile hits warm pool -> SAME PID, NO session/new or session/resume!
    const r2 = await runAntigravityHarness(
      {
        id: 'h-2',
        cwd: dir,
        prompt: 'Second message',
        resume: r1.sessionId,
        sessionFile,
      },
      {},
      {
        agy: fakeAgy,
        settings: { ...ANTIGRAVITY_DEFAULTS, model: 'gemini-4-neon', effort: 'high', permissions: 'all' },
        title: 'Test Hobkin',
        directions: 'Use hobkin memory when helpful.',
        ask: async () => null,
        durable: true,
        kept,
      },
    )
    assert.equal(r2.status, 'completed')
    assert.match(r2.text ?? '', /Second message/)

    const rpcBeforeCold = readFileSync(logFile, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { pid: number; argv: string[]; method: string; params?: Record<string, unknown> })

    const newCalls = rpcBeforeCold.filter((r) => r.method === 'session/new')
    const resumeCallsBeforeCold = rpcBeforeCold.filter((r) => r.method === 'session/resume')
    const promptCallsBeforeCold = rpcBeforeCold.filter((r) => r.method === 'session/prompt')
    assert.equal(newCalls.length, 1, 'warm pool reuses session without calling session/new again')
    assert.equal(resumeCallsBeforeCold.length, 0, 'warm pool skips session/resume')
    assert.equal(promptCallsBeforeCold.length, 2)
    assert.equal(promptCallsBeforeCold[0]!.pid, promptCallsBeforeCold[1]!.pid, 'Turn 1 and Turn 2 share the exact warm PID')
    assert.ok(newCalls[0]!.argv.includes('--dangerously-skip-permissions'), 'durable session runs bypassed')
    assert.equal(
      ((newCalls[0]!.params?._meta as Record<string, unknown>)?.antigravity as { systemPrompt?: { append?: string } })?.systemPrompt?.append,
      'Use hobkin memory when helpful.',
      'directions appended on fresh session/new',
    )

    // Turn 3: evict warm pool (simulating app restart) -> cold session/resume WITHOUT mutating systemPrompt!
    kept.closeAll()
    const r3 = await runAntigravityHarness(
      {
        id: 'h-3',
        cwd: dir,
        prompt: 'After restart',
        resume: r1.sessionId,
        sessionFile,
      },
      {},
      {
        agy: fakeAgy,
        settings: { ...ANTIGRAVITY_DEFAULTS, model: 'gemini-4-neon', effort: 'high', permissions: 'all' },
        title: 'Test Hobkin',
        directions: 'Changed directions must NOT bust cache on resume!',
        ask: async () => null,
        durable: true,
        kept,
      },
    )
    assert.equal(r3.status, 'completed')
    assert.match(r3.text ?? '', /After restart/)

    const rpcAll = readFileSync(logFile, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { pid: number; method: string; params?: Record<string, unknown> })
    const resumeCalls = rpcAll.filter((r) => r.method === 'session/resume')
    assert.equal(resumeCalls.length, 1)
    assert.equal(resumeCalls[0]!.params?.sessionId, 'agy-sess-1')
    assert.equal(resumeCalls[0]!.params?._meta, undefined, 'session/resume never mutates system prompt so prompt cache stays intact')

    // Turn 4: live changeBinding + cancel mid-turn.
    const abort = new AbortController()
    let liveChild: AntigravityChild | null = null
    const turn4 = runAntigravityHarness(
      {
        id: 'h-4',
        cwd: dir,
        prompt: 'WAIT_FOR_CANCEL',
        resume: r1.sessionId,
        sessionFile,
        signal: abort.signal,
      },
      {
        onControl: (child) => {
          liveChild = child
        },
        onEvent: (ev) => {
          if (ev.type === 'message_update' && liveChild && !abort.signal.aborted) {
            void liveChild
              .changeBinding({ effort: 'max' })
              .then((binding) => {
                assert.equal(binding.effort, 'max')
                abort.abort()
              })
          }
        },
      },
      {
        agy: fakeAgy,
        settings: { ...ANTIGRAVITY_DEFAULTS, model: 'gemini-4-neon', effort: 'high', permissions: 'all' },
        title: 'Test Hobkin',
        directions: '',
        ask: async () => null,
        durable: true,
        kept,
      },
    )
    const r4 = await turn4
    assert.equal(r4.status, 'interrupted')
  } finally {
    kept.closeAll()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runAntigravityHarness follows concurrent steer prompts, emits delivery receipts, and supports follow-up/interrupt', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hobkin-agy-steer-'))
  const logFile = join(dir, 'rpc.jsonl')
  const fakeAgy = makeFakeAgy(dir, logFile)
  const kept = new KeptAcpSessions()

  try {
    const sessionFile = join(dir, 'steer.jsonl')
    const events: Record<string, unknown>[] = []
    const note1 = '[hobkin-note:11111111-1111-4111-8111-111111111111]\nSTEER_HOLD first correction'
    const note2 = '[hobkin-note:22222222-2222-4222-8222-222222222222]\nReview .hobkin and pi skills instead.'
    const followUp = '[hobkin-note:33333333-3333-4333-8333-333333333333]\nThen summarize.'

    type SendFn = Parameters<NonNullable<AntigravityHarnessOptions['onReady']>>[0]
    let sendFn: SendFn | null = null
    let steeredOnce = false
    let steeredTwice = false

    const res = await runAntigravityHarness(
      {
        id: 'steer-1',
        cwd: dir,
        prompt: 'WAIT_FOR_STEER initial work',
        sessionFile,
      },
      {
        onReady: (send) => {
          sendFn = send
        },
        onEvent: (ev) => {
          events.push(ev)
          // Trigger steer #1 as soon as the initial tool starts.
          if (!steeredOnce && ev.type === 'tool_execution_start' && sendFn) {
            steeredOnce = true
            void sendFn(note1, undefined, 'steer')
          }
          // Trigger steer #2 + a queued follow-up when steer #1 starts thinking.
          if (!steeredTwice && ev.type === 'message_update' && sendFn) {
            steeredTwice = true
            void sendFn(note2, undefined, 'steer').then(() => sendFn?.(followUp, undefined, 'follow-up'))
          }
        },
      },
      {
        agy: fakeAgy,
        settings: { ...ANTIGRAVITY_DEFAULTS, model: 'gemini-4-neon', effort: 'high', permissions: 'all' },
        title: 'Steer Test',
        directions: '',
        ask: async () => null,
        durable: true,
        kept,
      },
    )

    assert.equal(res.status, 'completed')
    assert.notEqual(res.text, 'Done.', 'turn must NOT end prematurely when superseded prompt resolves')
    assert.match(res.text, /Then summarize\./, 'queued follow-up ran after double-steered prompt completed')
    // Tokens accumulated across superseded prompts + final prompt + follow-up.
    assert.ok((res.tokens ?? 0) > 1000)

    // Every note must have an exact `message_end` (`role: 'user'`) delivery receipt for `runner.receiveNote`.
    const userReceipts = events
      .filter((e) => e.type === 'message_end' && (e.message as { role?: string } | undefined)?.role === 'user')
      .map((e) => ((e.message as { content?: { text?: string }[] }).content?.[0]?.text ?? ''))
    assert.deepEqual(userReceipts, [note1, note2, followUp])

    // Interrupt (Control+Enter): returns unread follow-ups as `unsent`, cancels active prompt, runs replacement + emits receipt.
    const interruptNote = '[hobkin-note:44444444-4444-4444-8444-444444444444]\nStop and do this now.'
    const droppedFollowUp = '[hobkin-note:55555555-5555-4555-8555-555555555555]\nNever run this.'
    const intEvents: Record<string, unknown>[] = []
    let intSend: SendFn | null = null
    let interrupted = false
    let interruptReturn: unknown = null

    const res2 = await runAntigravityHarness(
      {
        id: 'steer-2',
        cwd: dir,
        prompt: 'WAIT_FOR_STEER long work',
        resume: res.sessionId ?? undefined,
        sessionFile,
      },
      {
        onReady: (send) => {
          intSend = send
        },
        onEvent: (ev) => {
          intEvents.push(ev)
          if (!interrupted && ev.type === 'tool_execution_start' && intSend) {
            interrupted = true
            void intSend(droppedFollowUp, undefined, 'follow-up')
              .then(() => intSend?.(interruptNote, undefined, 'interrupt'))
              .then((ret) => {
                interruptReturn = ret
              })
          }
        },
      },
      {
        agy: fakeAgy,
        settings: { ...ANTIGRAVITY_DEFAULTS, model: 'gemini-4-neon', effort: 'high', permissions: 'all' },
        title: 'Interrupt Test',
        directions: '',
        ask: async () => null,
        durable: true,
        kept,
      },
    )

    assert.equal(res2.status, 'completed')
    assert.match(res2.text, /Stop and do this now\./)
    assert.deepEqual(interruptReturn, { disposition: 'queued', unsent: [droppedFollowUp] })
    const intReceipts = intEvents
      .filter((e) => e.type === 'message_end' && (e.message as { role?: string } | undefined)?.role === 'user')
      .map((e) => ((e.message as { content?: { text?: string }[] }).content?.[0]?.text ?? ''))
    assert.deepEqual(intReceipts, [interruptNote])

    // Interrupt when agy rejects the cancelled session/prompt with JSON-RPC error -32800 while a tool is running:
    // the cancelled tool closes cleanly and the replacement prompt runs to completion instead of failing the turn.
    const rejectInterrupt = '[hobkin-note:66666666-6666-4666-8666-666666666666]\nRecover after cancel rejection.'
    const rejectEvents: Record<string, unknown>[] = []
    let rejectSend: SendFn | null = null
    let rejectInterrupted = false
    const res3 = await runAntigravityHarness(
      {
        id: 'steer-3',
        cwd: dir,
        prompt: 'WAIT_FOR_STEER REJECT_ON_CANCEL long work',
        resume: res2.sessionId ?? undefined,
        sessionFile,
      },
      {
        onReady: (send) => {
          rejectSend = send
        },
        onEvent: (ev) => {
          rejectEvents.push(ev)
          if (!rejectInterrupted && ev.type === 'tool_execution_start' && rejectSend) {
            rejectInterrupted = true
            void rejectSend(rejectInterrupt, undefined, 'interrupt')
          }
        },
      },
      {
        agy: fakeAgy,
        settings: { ...ANTIGRAVITY_DEFAULTS, model: 'gemini-4-neon', effort: 'high', permissions: 'all' },
        title: 'Interrupt Reject Test',
        directions: '',
        ask: async () => null,
        durable: true,
        kept,
      },
    )
    assert.equal(res3.status, 'completed')
    assert.match(res3.text, /Recover after cancel rejection\./)
    assert.ok(rejectEvents.some((e) => e.type === 'tool_execution_end' && e.toolCallId === 'tc-steer' && e.isError === true), 'abandoned tool call is closed on interrupt')
  } finally {
    kept.closeAll()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Hobkins.tell injects multiple <hobkin-message> updates mid-turn into an active Antigravity turn without post-turn replay', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-agy-tell-')))
  const folder = join(root, 'project')
  mkdirSync(folder)
  const logFile = join(root, 'rpc.jsonl')
  const fakeAgy = makeFakeAgy(root, logFile)
  const kept = new KeptAcpSessions()
  const config = initialize(root, { cwd: root, now: '2026-01-01T00:00:00Z' })
  config.main.model = 'fixture/local'
  if (config.background) config.background.model = 'fixture/check'
  atomicJson(join(root, 'config.json'), config)

  let resolveToolStarted!: () => void
  const toolStarted = new Promise<void>((resolve) => { resolveToolStarted = resolve })
  let harnessCalls = 0
  const fakeMain = {
    sessionId: 'main-session',
    sessionFile: join(root, 'main.jsonl'),
    model: { provider: 'fixture', id: 'local' },
    thinkingLevel: 'medium',
    isStreaming: false,
    messages: [] as unknown[],
    getSessionStats: () => ({ sessionId: 'main-session', cost: 0 }),
    subscribe: () => () => {},
    prompt: async () => {},
    abort: async () => {},
    dispose: () => {},
  }
  const app = await HobkinApplication.open(root, {
    createMain: async () => fakeMain,
    intervalMs: 60_000,
    runHarness: (request, options) => {
      harnessCalls++
      const opts = (options ?? {}) as AntigravityHarnessOptions
      return runAntigravityHarness(
        request as unknown as AntigravityHarnessRequest,
        {
          ...opts,
          onEvent: (event) => {
            if (event.type === 'tool_execution_start') resolveToolStarted()
            opts.onEvent?.(event)
          },
        },
        {
          agy: fakeAgy,
          settings: { ...ANTIGRAVITY_DEFAULTS, model: 'gemini-4-neon', effort: 'high', permissions: 'all' },
          title: 'Antigravity Tell Test',
          directions: '',
          ask: async () => null,
          durable: true,
          kept,
        },
      )
    },
  })

  try {
    const hobkins = app.hobkins!
    const { id, run } = await hobkins.start({
      text: 'WAIT_FOR_STEER long running task',
      cwd: folder,
      engine: { kind: 'antigravity', model: 'gemini-4-neon', effort: 'high' },
      title: 'Agy Worker',
    })
    await toolStarted

    // Send 3 `hobkin tell` messages while Turn 1 is actively executing on Antigravity CLI.
    const r1 = await hobkins.tell!(id, { text: 'STEER_HOLD First note from main.' })
    const r2 = await hobkins.tell!(id, { text: 'STEER_HOLD Second note from main.' })
    const r3 = await hobkins.tell!(id, { text: 'Third note from main.' })
    assert.deepEqual([r1, r2, r3], [
      { started: false, queued: true, run },
      { started: false, queued: true, run },
      { started: false, queued: true, run },
    ])

    // Wait for Turn 1 to settle naturally after the 3rd steered prompt completes.
    const deadline = Date.now() + 5000
    while ((await hobkins.read(id)).hobkin.state !== 'waiting') {
      if (Date.now() > deadline) throw Error('Timed out waiting for Antigravity turn to finish.')
      await wait(15)
    }
    await wait(50)

    assert.equal(harnessCalls, 1, 'no extra post-turn runs spawned after mid-turn delivery')
    const state = (await app.runtime.state()) as { hobkinMail?: Record<string, unknown>; runs: Record<string, { notes?: unknown }> }
    assert.deepEqual(state.hobkinMail ?? {}, {}, 'no leftover queued mail after mid-turn delivery')
    assert.equal(state.runs[run!]?.notes, undefined, 'inter-Hobkin messages are not stored as user notes')

    const { turns } = await hobkins.read(id)
    assert.equal(turns.length, 1)
    assert.equal(turns[0]!.status, 'completed')
    assert.match(turns[0]!.reply ?? '', /Third note from main\./)

    // Verify all 3 mid-turn ACP session/prompt payloads arrived framed as `<hobkin-message>`.
    const rpcLog = readFileSync(logFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { method?: string; params?: { prompt?: { text?: string }[] } })
    const prompts = rpcLog
      .filter((entry) => entry.method === 'session/prompt')
      .map((entry) => (entry.params?.prompt ?? []).map((b) => b.text ?? '').join(''))
    assert.equal(prompts.length, 4, '1 initial prompt + 3 mid-turn steered <hobkin-message> prompts')
    const parsedSteers = prompts.slice(1).map((raw) => {
      assert.match(raw, /^<hobkin-message>\n[^\n]+\n<\/hobkin-message>$/)
      return JSON.parse(raw.split('\n')[1]!) as { from: string; title: string; text: string }
    })
    assert.deepEqual(parsedSteers, [
      { from: 'main', title: 'the main Hobkin', text: 'STEER_HOLD First note from main.' },
      { from: 'main', title: 'the main Hobkin', text: 'STEER_HOLD Second note from main.' },
      { from: 'main', title: 'the main Hobkin', text: 'Third note from main.' },
    ])
  } finally {
    await app.close()
    kept.closeAll()
    rmSync(root, { recursive: true, force: true })
  }
})

test('runAntigravityHarness holds steer receipts until transcript USER_INPUT admission and keeps toolCall/toolResult paired', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hobkin-agy-admit-'))
  const brainDir = join(dir, 'brain')
  const sessionId = 'agy-admit-1'
  const logDir = join(brainDir, sessionId, '.system_generated', 'logs')
  mkdirSync(logDir, { recursive: true })
  const transcriptFile = join(logDir, 'transcript.jsonl')
  const sessionFile = join(dir, 'session.jsonl')
  const fakeAgy = join(dir, 'fake-agy-admit')

  // Fake agy that writes USER_INPUT to transcript.jsonl only after the active tool completes (matching real `agy acp`).
  const js = `#!/usr/bin/env node
const fs = require('node:fs');
const readline = require('node:readline');
const transcriptFile = ${JSON.stringify(transcriptFile)};
const sessionId = ${JSON.stringify(sessionId)};
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');
let stepIndex = 0;
const appendTranscript = (rec) => fs.appendFileSync(transcriptFile, JSON.stringify({ step_index: stepIndex++, ...rec }) + '\\n');
let active = null;
const queuedSteers = [];

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true } } } });
    return;
  }
  if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId, configOptions: [{ id: 'model', currentValue: 'gemini-4-neon' }] } });
    return;
  }
  if (msg.method === 'session/close') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
    return;
  }
  if (msg.method === 'session/cancel') {
    if (active) {
      const cur = active;
      active = null;
      queuedSteers.length = 0;
      send({ jsonrpc: '2.0', id: cur.id, result: { stopReason: 'cancelled' } });
    }
    return;
  }
  if (msg.method === 'session/prompt') {
    const text = (msg.params.prompt || []).map((b) => b.text || '').join('');
    if (active) {
      const prev = active;
      active = { id: msg.id, text };
      queuedSteers.push(text);
      send({ jsonrpc: '2.0', id: prev.id, result: { stopReason: 'end_turn' } });
      if (text.includes('FINISH_TOOL')) {
        // Keep the in-flight tool alive briefly so the harness must hold the receipt until tool completion + USER_INPUT.
        setTimeout(() => {
          if (!active) return;
          send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc-busy', status: 'completed', rawOutput: 'done' } } });
          for (const queued of queuedSteers.splice(0)) {
            appendTranscript({ type: 'USER_INPUT', status: 'DONE', content: '<USER_REQUEST>\\n' + queued + '\\n</USER_REQUEST>' });
          }
          setTimeout(() => {
            if (!active) return;
            const cur = active;
            active = null;
            send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Acted on steer.' } } } });
            send({ jsonrpc: '2.0', id: cur.id, result: { stopReason: 'end_turn' } });
          }, 40);
        }, 120);
      }
      return;
    }
    appendTranscript({ type: 'USER_INPUT', status: 'DONE', content: '<USER_REQUEST>\\n' + text + '\\n</USER_REQUEST>' });
    if (text.includes('HOLD_STEP')) {
      active = { id: msg.id, text };
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'tc-busy', name: 'run_command', args: { CommandLine: 'sleep 1' }, status: 'in_progress' } } });
      return;
    }
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Replaced: ' + text } } } });
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  }
});
`
  writeFileSync(fakeAgy, js, 'utf8')
  chmodSync(fakeAgy, 0o755)

  // Verify marker matching distinguishes duplicate messages by note UUID.
  const firstTag = '[hobkin-note:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa]'
  const secondTag = '[hobkin-note:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb]'
  assert.equal(steerMarker(`${firstTag}\nsame text`), firstTag)
  assert.equal(matchesTranscriptUserInput(`<USER_REQUEST>\n${secondTag}\nsame text\n</USER_REQUEST>`, steerMarker(`${firstTag}\nsame text`)), false)
  assert.equal(matchesTranscriptUserInput(`<USER_REQUEST>\n${secondTag}\nsame text\n</USER_REQUEST>`, steerMarker(`${secondTag}\nsame text`)), true)

  const kept = new KeptAcpSessions()
  try {
    const steerNote = '[hobkin-note:12121212-1212-4121-8121-121212121212]\nFINISH_TOOL pivot now'
    const events: Record<string, unknown>[] = []
    let receiptsBeforeToolEnd = -1
    let sendFn: Parameters<NonNullable<AntigravityHarnessOptions['onReady']>>[0] | null = null
    let steered = false

    const res = await runAntigravityHarness(
      { id: 'admit-1', cwd: dir, prompt: 'HOLD_STEP initial task', sessionFile },
      {
        onReady: (send) => { sendFn = send },
        onEvent: (ev) => {
          events.push(ev)
          if (!steered && ev.type === 'tool_execution_start' && sendFn) {
            steered = true
            void sendFn(steerNote, undefined, 'steer')
          }
          if (ev.type === 'tool_execution_end') {
            receiptsBeforeToolEnd = events.filter((e) => e.type === 'message_end' && (e.message as { role?: string } | undefined)?.role === 'user').length
          }
        },
      },
      {
        agy: fakeAgy,
        brainDir,
        settings: { ...ANTIGRAVITY_DEFAULTS, model: 'gemini-4-neon', effort: 'high', permissions: 'all' },
        title: 'Admit Test',
        directions: '',
        ask: async () => null,
        durable: true,
        kept,
      },
    )

    assert.equal(res.status, 'completed')
    assert.equal(receiptsBeforeToolEnd, 0, 'steer receipt must NOT fire while the in-flight tool is still running')
    const receiptIdx = events.findIndex((e) => e.type === 'message_end' && (e.message as { role?: string } | undefined)?.role === 'user')
    const toolEndIdx = events.findIndex((e) => e.type === 'tool_execution_end')
    assert.ok(toolEndIdx >= 0 && receiptIdx > toolEndIdx, 'steer receipt fires after the active tool finishes and transcript records USER_INPUT')

    // Saved Pi v3 JSONL keeps assistant(toolCall) -> toolResult -> user(steer) intact without splitting the pair.
    const roles = readFileSync(sessionFile, 'utf8')
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line) as { type?: string; message?: { role?: string } })
      .filter((entry) => entry.type === 'message')
      .map((entry) => entry.message?.role)
    assert.deepEqual(roles, ['user', 'assistant', 'toolResult', 'user', 'assistant'])

    // Cancelling via interrupt before a steer is admitted must NOT emit a false receipt for the unread steer.
    const unreadSteer = '[hobkin-note:34343434-3434-4343-8343-343434343434]\nNEVER_ADMITTED'
    const interruptNote = '[hobkin-note:56565656-5656-4565-8565-565656565656]\nSTOP_AND_REPLACE'
    const cancelEvents: Record<string, unknown>[] = []
    let cancelSend: Parameters<NonNullable<AntigravityHarnessOptions['onReady']>>[0] | null = null
    let fired = false
    const res2 = await runAntigravityHarness(
      { id: 'admit-2', cwd: dir, prompt: 'HOLD_STEP second task', resume: sessionId, sessionFile },
      {
        onReady: (send) => { cancelSend = send },
        onEvent: (ev) => {
          cancelEvents.push(ev)
          if (!fired && ev.type === 'tool_execution_start' && cancelSend) {
            fired = true
            void cancelSend(unreadSteer, undefined, 'steer').then(() => cancelSend?.(interruptNote, undefined, 'interrupt'))
          }
        },
      },
      {
        agy: fakeAgy,
        brainDir,
        settings: { ...ANTIGRAVITY_DEFAULTS, model: 'gemini-4-neon', effort: 'high', permissions: 'all' },
        title: 'Admit Cancel Test',
        directions: '',
        ask: async () => null,
        durable: true,
        kept,
      },
    )
    assert.equal(res2.status, 'completed')
    const cancelReceipts = cancelEvents
      .filter((e) => e.type === 'message_end' && (e.message as { role?: string } | undefined)?.role === 'user')
      .map((e) => ((e.message as { content?: { text?: string }[] }).content?.[0]?.text ?? ''))
    assert.deepEqual(cancelReceipts, [interruptNote])
  } finally {
    await kept.closeAll()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('runAntigravityHarness fails closed on conferenceTurn without touching warm sessions, MCP, or spawning agy', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-conf-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let keptTouched = false
  let mcpPrepared = false
  let spawned = false
  const fakeKept = {
    take: () => { keptTouched = true; return null },
    put: () => { keptTouched = true },
    close: () => { keptTouched = true },
    reserveMediaCheckpoint: () => true,
  }
  const fakeMcp = {
    prepare: async () => { mcpPrepared = true; return { servers: [], key: 'k', release: () => {} } },
  }

  const res = await runAntigravityHarness(
    {
      id: 'conf-1',
      cwd: dir,
      prompt: 'Debate point',
      resume: 'agy-sess-1',
      conferenceTurn: true,
      sessionFile: join(dir, 'conf.jsonl'),
    },
    {},
    {
      agy: '/usr/local/bin/agy',
      settings: { ...ANTIGRAVITY_DEFAULTS, permissions: 'all', sandbox: false },
      title: 'Conference Agent',
      directions: 'Conference rules only',
      ask: async () => null,
      durable: true,
      kept: fakeKept as unknown as KeptAcpSessions,
      mcp: fakeMcp as never,
      spawnProcess: (() => {
        spawned = true
        throw Error('spawnProcess must not be called on conferenceTurn')
      }) as never,
    },
  )
  assert.equal(res.status, 'failed')
  assert.match(res.error ?? '', /Conference Room|no-tools/i)
  assert.equal(keptTouched, false, 'warm ACP pool must not be touched on conferenceTurn')
  assert.equal(mcpPrepared, false, 'MCP bridge must not be prepared on conferenceTurn')
  assert.equal(spawned, false, 'agy must not spawn when ACP lacks a no-tools mode')
})
