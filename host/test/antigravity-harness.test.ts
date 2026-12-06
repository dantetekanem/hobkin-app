import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ANTIGRAVITY_DEFAULTS } from '#shared/protocol/antigravity.ts'
import { KeptAcpSessions } from '../src/antigravity/acp-client.ts'
import { AntigravityCommands } from '../src/antigravity/commands.ts'
import { runAntigravityHarness, type AntigravityChild, type AntigravityHarnessOptions } from '../src/antigravity/harness.ts'

/** Writes an executable fake `agy` script speaking ACP v1 JSON-RPC 2.0 over stdio. */
function makeFakeAgy(dir: string, logFile: string): string {
  const script = join(dir, 'fake-agy')
  const js = `#!/usr/bin/env node
const fs = require('node:fs');
const readline = require('node:readline');
const logFile = ${JSON.stringify(logFile)};
const log = (entry) => fs.appendFileSync(logFile, JSON.stringify({ pid: process.pid, argv: process.argv.slice(2), ...entry }) + '\\n');
const send = (msg) => process.stdout.write(JSON.stringify(msg) + '\\n');

let sessionId = 'agy-sess-1';
let currentModel = 'gemini-4-neon';
let currentEffort = 'medium';
let pendingCancel = null;
let activeSteerable = null;

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  log({ method: msg.method, id: msg.id, params: msg.params });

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
      send({ jsonrpc: '2.0', id: prev.id, result: { stopReason: 'cancelled', usage: { inputTokens: 300, outputTokens: 10 } } });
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
    const text = (msg.params.prompt || []).map((b) => b.text || '').join(' ');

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
      activeSteerable = { id: msg.id };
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
  } finally {
    kept.closeAll()
    rmSync(dir, { recursive: true, force: true })
  }
})
