import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { SHIPPED_SKILLS } from '../src/cli/skills-extension.mjs';
import { buildInvocation, closeKept, namingExtensions, runHarness } from '../src/cli/harnesses.mjs';
import { extensionPaths, LEFT_OUT_OF_THE_MAIN_CHAT } from '../src/cli/pi-extensions.mjs';
import { readEvents } from '../src/cli/events.mjs';
import { startRpcProcess } from '../src/cli/rpc-process.mjs';
import { codeToolGuardExtension } from '../src/cli/code-tool-crash.mjs';
import { folderChangesExtension } from '../src/cli/folder-changes-extension.mjs';
import { HANDSHAKE_FAILURE, handshakeRetryExtension, RETRYABLE_HANDSHAKE_FAILURE } from '../src/cli/handshake-retry-extension.mjs';
import { quietExtension } from '../src/cli/quiet-extension.mjs';

const id = 'f094b0ba-036c-4abc-9198-745fd1226765';
function request(t, harness = 'pi') {
  const cwd = mkdtempSync(join(tmpdir(), 'hobkin-harness-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  return {
    id,
    harness,
    cwd,
    model: null,
    effort: 'medium',
    prompt: 'A quoted "request"\nwith context.',
    sessionFile: join(cwd, 'job.jsonl'),
  };
}
function fake(program, calls = []) {
  return (command, args, options) => {
    calls.push({ command, args, options });
    return spawn(process.execPath, ['--input-type=module', '-e', program], options);
  };
}
const restrictedPiFlags = [
  '--no-tools', '--no-builtin-tools', '--tools', '--exclude-tools',
  '--no-extensions', '--no-mcp', '--no-prompt-templates',
  '--no-themes', '--no-context-files', '--no-approve', '--system-prompt',
];
function assertOrdinaryPiDefaults(args) {
  for (const flag of restrictedPiFlags) {
    assert.ok(!args.includes(flag), `${flag} should use Pi defaults`);
  }
  const appended = args.indexOf('--append-system-prompt');
  assert.ok(appended >= 0 && args[appended + 1].trim(), 'Hobkin instructions should extend the normal Pi prompt');
}
const rpc = (body, thinking = 'medium', model = { provider: 'test', id: 'model' }, statsResponse = "reply({ sessionId: 'pi-job', cost: 0.25, tokens: { input: 10, output: 5 } })", extensionReply = '', abort = 'reply();') => `
let input = '';
const send = event => process.stdout.write(JSON.stringify(event) + '\\n');
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  input += chunk;
  let end;
  while ((end = input.indexOf('\\n')) >= 0) {
    const cmd = JSON.parse(input.slice(0, end));
    input = input.slice(end + 1);
    const reply = data => send({ type: 'response', id: cmd.id, command: cmd.type, success: true, data });
    if (cmd.type === 'get_state') {
      reply({ sessionId: 'pi-job', thinkingLevel: ${JSON.stringify(thinking)}, model: ${JSON.stringify(model)} });
    } else if (cmd.type === 'get_session_stats') {
      ${statsResponse};
    } else if (cmd.type === 'set_auto_retry' || cmd.type === 'set_auto_compaction') {
      reply();
    } else if (cmd.type === 'get_commands') {
      reply({ commands: [] });
    } else if (cmd.type === 'prompt') {
      reply({ disposition: 'started' });
      ${body}
    } else if (cmd.type === 'extension_ui_response') {
      ${extensionReply}
    } else if (cmd.type === 'abort') {
      ${abort}
    }
  }
});
`;

test('a custom window controls its child over RPC without prompting or aborting the lead', { timeout: 5000 }, async t => {
  const input = { ...request(t), purpose: 'durable' };
  t.after(() => closeKept(input.sessionFile));
  const target = { name: 'reader', lifecycle: 'run-one' };
  const offer = `send({ type:'extension_ui_request', method:'input', title:'pi-extended-teams:control:v1', id:'slot'+serial++, placeholder:JSON.stringify(receipt) });`;
  const program = 'let serial = 1, receipt = {}, prompts = 0;\n' + rpc(`
    if (++prompts !== 1 || process.env.PI_TEAMS_PARENT_CONTROLS !== '1') process.exit(2);
    ${offer}
    send({ type:'tool_execution_end', toolName:'spawn_agent', result:{details:{name:'reader',lifecycleRunId:'run-one'}} });
    send({ type:'message_end', message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:'Parent stayed up.'}]} });
    send({ type:'agent_settled' });
  `, undefined, undefined, undefined, `
    const action = JSON.parse(cmd.value);
    receipt = { replyTo: action.requestId, message: action.action };
    ${offer}
  `, 'process.exit(3);');
  let lease;
  const ready = Promise.withResolvers();
  const run = runHarness(input, { spawnProcess: fake(program), teamsDir: input.cwd, onControl: handle => { lease = handle; },
    onEvent: event => { if (event.type === 'agent_settled') ready.resolve(); } });
  await ready.promise;
  await assert.rejects(lease.subagent({ ...target, lifecycle: 'replaced', action: 'stop' }), /no longer/);
  for (const action of ['message', 'interrupt', 'stop']) {
    assert.deepEqual(await lease.subagent({ ...target, action, ...(action === 'message' ? { text: 'hello' } : {}) }), { message: action });
  }
  assert.equal((await run).text, 'Parent stayed up.');
  await assert.rejects(lease.subagent({ ...target, action: 'stop' }), /not taking/);
});

for (const purpose of ['durable', 'compatibility-check']) {
  test(`only an admitted native writer can ask the private approval channel (${purpose})`, { timeout: 5000 }, async t => {
    const input = { ...request(t), purpose };
    t.after(() => closeKept(input.sessionFile));
    const expected = purpose === 'durable';
    const program = rpc(`
      if ((process.env.PI_TEAMS_AGY_APPROVALS === '1') !== ${expected}) process.exit(2);
      const slots = JSON.parse(process.env.PI_TEAMS_AGY_SLOTS ?? '{}');
      if ((slots['write-system']?.model === 'gemini-4-neon' && slots['write-system']?.effort === 'xhigh') !== ${expected}) process.exit(5);
      const offer = (id, name, runId) => send({type:'extension_ui_request', method:'input', title:'pi-extended-teams:agy-approval:v1', id,
        placeholder:JSON.stringify({name,runId,file:'/fixture/source.txt'})});
      send({ type:'tool_execution_end', toolName:'spawn_swarm_agents', result:{details:{session:'session-pi-job',spawned:[
        {name:'reader',lifecycleRunId:'read-run',role:'read',harnessKind:'agy'},
        {name:'writer',lifecycleRunId:'write-run',role:'write',harnessKind:'agy'}]}} });
      send({ type:'message_end', message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:'Waiting for Teams.'}]} });
      send({ type:'agent_settled' });
      offer('reader', 'reader', 'read-run');
      offer('stale', 'writer', 'previous-run');
      offer('writer', 'writer', 'write-run');
    `, undefined, undefined, undefined, `
      if (cmd.id !== 'writer' && !cmd.cancelled) process.exit(3);
      if (cmd.id === 'writer') {
        if (${expected} ? cmd.value !== 'allow-once' : !cmd.cancelled) process.exit(4);
        for (const name of ['reader','writer']) send({type:'message_end', message:{customType:'pi-extended-teams-report',details:{name}}});
        send({ type:'message_end', message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:'Pi still leads.'}]} });
        send({ type:'agent_settled' });
      }
    `);
    const asked = [];
    const result = await runHarness(input, { spawnProcess: fake(program), teamsDir: input.cwd,
      agySlotBindings: { 'write-system': { model: 'gemini-4-neon', effort: 'xhigh' } },
      confirmAgySlotEdit: async (target, signal) => { assert.equal(signal.aborted, false); asked.push(target); return true; } });
    assert.equal(result.status, 'completed');
    assert.equal(result.harness, 'pi');
    assert.equal(result.text, 'Pi still leads.');
    assert.deepEqual(asked, expected ? [{name:'writer',runId:'write-run',file:'/fixture/source.txt'}] : []);
  });
}

for (const mode of ['completed', 'failed', 'interrupted', 'capture-only', 'storage-error']) {
  test(`background metrics record locally after ${mode}`, { timeout: 3000 }, async t => {
    const input = request(t), controller = new AbortController();
    const message = { role: 'assistant', provider: 'test', model: 'model', timestamp: 1, responseId: 'response-1',
      stopReason: 'stop', content: [{ type: 'text', text: 'Done' }], usage: { input: 2, output: 3 } };
    const program = rpc(`
      send({ type: 'message_end', message: ${JSON.stringify(message)} });
      send({ type: 'agent_end', messages: [${JSON.stringify(message)}] });
      ${mode === 'failed' ? 'process.exit(1);' : mode === 'interrupted' ? '' : "send({ type: 'agent_settled' });"}
    `);
    const metricsRoot = mode === 'capture-only' ? undefined : mode === 'storage-error' ? input.sessionFile : input.cwd;
    if (mode === 'storage-error') writeFileSync(metricsRoot, 'not a directory');
    const result = await runHarness({ ...input, signal: controller.signal }, { metricsRoot, spawnProcess: fake(program),
      onEvent: event => { if (mode === 'interrupted' && event.type === 'message_end') controller.abort(); } });
    assert.equal(result.status, ['failed', 'interrupted'].includes(mode) ? mode : 'completed');
    assert.equal(result.performance.responses, 1);
    assert.equal(result.performance.input.value, 2);
    const saved = readEvents(input.cwd).filter(event => event.type === 'run_performance');
    if (mode === 'capture-only' || mode === 'storage-error') assert.deepEqual(saved, []);
    else {
      assert.equal(saved.length, 1);
      const { at, type, steps, ...facts } = saved[0];
      assert.deepEqual(facts, result.performance);
      assert.equal(steps.length, 1);
      assert.equal(facts.runId, input.id);
      assert.equal(facts.sessionId, 'pi-job');
    }
  });
}

test('a turn times its process start and its first text from when the turn began', { timeout: 3000 }, async t => {
  const input = request(t);
  t.after(() => closeKept(input.sessionFile));
  const partial = { role: 'assistant', provider: 'test', model: 'model', timestamp: 1 };
  const message = { ...partial, responseId: 'response-1', stopReason: 'stop', content: [{ type: 'text', text: 'Done' }], usage: { input: 2, output: 3, cacheRead: 9 } };
  const program = rpc(`
    send({ type: 'agent_start' });
    send({ type: 'message_start', message: ${JSON.stringify(partial)} });
    send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: 'hm' } });
    send({ type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'Done' } });
    send({ type: 'message_end', message: ${JSON.stringify(message)} });
    send({ type: 'agent_settled' });
  `);
  const since = Date.now() - 500;
  const result = await runHarness({ ...input, purpose: 'durable' }, { metricsRoot: input.cwd, spawnProcess: fake(program),
    turn: { since, origin: 'window', marks: { host: since + 20, admitted: since + 60 } } });
  assert.equal(result.status, 'completed');
  const { origin, kind, engine, model, effort, stages } = result.performance;
  assert.deepEqual([origin, kind, engine, model, effort], ['window', 'durable', 'pi', 'test/model', 'medium']);
  assert.deepEqual(Object.keys(stages), ['host', 'admitted', 'spawned', 'ready', 'prompted', 'started', 'requested', 'thinking', 'text', 'ended']);
  assert.deepEqual(Object.values(stages), Object.values(stages).toSorted((a, b) => a - b));
  assert.equal(stages.host, 20);
  assert.ok(stages.spawned >= 500);
  const [saved] = readEvents(input.cwd).filter(event => event.type === 'run_performance');
  assert.deepEqual(saved.steps.map(step => [step.input, step.cacheRead, step.output]), [[2, 9, 3]]);
  assert.ok(saved.steps[0].text >= saved.steps[0].at);

  // A run nobody sent counts from the moment Hobkin started it.
  const alone = await runHarness({ ...input, id: 'f094b0ba-036c-4abc-9198-745fd1226766' }, { spawnProcess: fake(program) });
  assert.deepEqual([alone.performance.origin, alone.performance.kind], ['run', 'other']);
  assert.deepEqual(Object.keys(alone.performance.stages).slice(0, 3), ['spawned', 'ready', 'prompted']);
});

for (const disposition of ['started', 'queued', 'handled', undefined]) {
  test(`steering preserves the RPC disposition ${disposition} without inventing a receipt`, { timeout: 3000 }, async t => {
    const response = disposition ? { disposition } : undefined;
    const sent = Promise.withResolvers(), events = [];
    const program = rpc(`if (cmd.streamingBehavior) {
      if (${disposition !== 'handled'}) send({ type: 'message_end', message: { role: 'user', content: cmd.message } });
      send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Done' }] } });
      send({ type: 'agent_settled' });
    }`).replace("reply({ disposition: 'started' });", `reply(cmd.streamingBehavior ? ${JSON.stringify(response) ?? 'undefined'} : { disposition: 'started' });`);
    const result = await runHarness(request(t), { spawnProcess: fake(program), onEvent: event => events.push(event),
      onReady: send => { send('A note').then(sent.resolve, sent.reject); } });
    assert.equal(result.status, 'completed');
    assert.deepEqual(await sent.promise, response);
    assert.equal(events.some(event => event.type === 'message_end' && event.message?.content === 'A note'), disposition !== 'handled');
  });
}

test('harness argv keeps job identity controls and prompt text off the command line', t => {
  const pi = buildInvocation(request(t));
  assert.equal(pi.command, process.execPath);
  assert.match(pi.args[0], /\/pi-activity\.mjs$/);
  assertOrdinaryPiDefaults(pi.args);
  assert.ok(!pi.args.includes('--model'));
  assert.equal(pi.args[pi.args.indexOf('--thinking') + 1], 'medium');
  assert.equal(pi.args[pi.args.indexOf('--mode') + 1], 'rpc');
  assert.ok(!pi.args.some(value => value.includes('quoted')));
  assert.throws(() => buildInvocation(request(t, 'claude')), /Pi/);
});

test('migrated delivery uses ordinary Pi defaults for compatibility checks', async t => {
  const input = { ...request(t), purpose: 'compatibility-check' };
  const invocation = buildInvocation(input);
  assertOrdinaryPiDefaults(invocation.args);
  assert.throws(() => buildInvocation({ ...input, harness: 'claude' }), /Pi/);
  const result = await runHarness(input, { spawnProcess: fake(rpc(`
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Ordinary report' }] } });
    send({ type: 'agent_settled' });
  `)) });
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Ordinary report');
});

test('purpose-specific jobs keep their disabled tools and cannot change harness binding', t => {
  for (const purpose of ['migration-repair', 'reflection', 'humanizer']) {
    const invocation = buildInvocation({ ...request(t), purpose });
    assert.ok(invocation.args.includes('--no-tools'));
    assert.ok(!invocation.args.includes('--tools'));
    assert.ok(invocation.args.includes('--no-extensions'));
    assert.ok(invocation.args.includes('--no-context-files'));
    assert.ok(invocation.args.includes('--no-approve'));
    assert.ok(invocation.args.includes('--system-prompt'));
    assert.throws(() => buildInvocation({ ...request(t, 'claude'), purpose }), /Pi/);
  }
  assert.throws(() => buildInvocation({ ...request(t), purpose: 'unknown' }), /purpose/);
});

test('Pi checks effective model and thinking before submission and returns session stats without counting streamed usage twice', async t => {
  const calls = [];
  const input = { ...request(t), model: 'test/model', effort: 'high' };
  const program = rpc(`
    send({
      type: 'message_end',
      message: {
        role: 'assistant',
        stopReason: 'stop',
        content: [{ type: 'text', text: 'Result \\u2028 Unicode' }],
        usage: { cost: { total: 0.25 } },
      },
    });
    send({ type: 'agent_end', messages: [] });
    send({ type: 'agent_settled' });
  `, 'high');
  const result = await runHarness(input, { spawnProcess: fake(program, calls) });
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Result \u2028 Unicode');
  assert.deepEqual(result.cost, { usd: 0.25, kind: 'estimate', cumulative: true, sessionId: 'pi-job' });
  assert.equal(result.tokens, 15);
  assert.equal(result.model, 'test/model');
  assert.equal(result.effort, 'high');
  assert.equal(result.freshSession, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].options.shell, false);
  assertOrdinaryPiDefaults(calls[0].args);
  assert.equal(calls[0].args[calls[0].args.indexOf('--model') + 1], 'test/model');
  assert.equal(calls[0].args[calls[0].args.indexOf('--thinking') + 1], 'high');
});

test('the Work owner continues a partial item in the same Pi process before admitting the final answer', { timeout: 3000 }, async t => {
  const calls = [];
  const input = { ...request(t), purpose: 'work-do' };
  const program = rpc(`
    send({ type: 'tool_execution_end', toolName: 'bash', result: {} });
    const text = cmd.message === 'Continue the remaining check.' ? 'Whole item passed.' : 'First check passed.';
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] } });
    send({ type: 'agent_settled' });`);
  const result = await runHarness(input, { spawnProcess: fake(program, calls),
    continueWork: text => text === 'First check passed.' ? 'Continue the remaining check.' : null });
  assert.equal(result.text, 'Whole item passed.');
  assert.equal(calls.length, 1);
});

const metricMessage = (timestamp, extra = {}) => ({ role: 'assistant', provider: 'test', model: 'model', timestamp,
  stopReason: 'stop', content: [{ type: 'text', text: 'PRIVATE answer' }], durationMs: 12,
  usage: { input: 10, output: 5, cacheRead: 20, cacheWrite: 2, cost: { total: 0.1 } }, ...extra });

for (const actsOnRetry of [true, false]) {
  test(`a text-only Work item gets one more turn: ${actsOnRetry ? 'worker acts' : 'worker still does nothing'}`, { timeout: 3000 }, async t => {
    const program = rpc(`
      const retry = (globalThis.prompts = (globalThis.prompts ?? 0) + 1) > 1;
      if (retry && ${actsOnRetry}) send({ type: 'tool_execution_end', toolName: 'bash', result: {} });
      send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Useful: report' }] } });
      send({ type: 'agent_settled' });
    `);
    let turns = 0;
    const result = await runHarness({ ...request(t), purpose: 'work-do' }, {
      spawnProcess: fake(program), onEvent: event => { if (event.type === 'agent_settled') turns++; },
    });
    assert.equal(turns, 2);
    assert.equal(result.status, actsOnRetry ? 'completed' : 'failed');
    if (!actsOnRetry) assert.match(result.error, /without executing a tool/);
  });
}

test('background telemetry captures native session and deduplicates multiple responses without changing cumulative billing', { timeout: 3000 }, async t => {
  const one = metricMessage(1), two = metricMessage(2);
  const events = [
    { type: 'message_start', message: one },
    { type: 'message_update', usage: one.usage, assistantMessageEvent: { type: 'text_delta', delta: 'PRIVATE delta' } },
    { type: 'message_end', message: one }, { type: 'message_end', message: structuredClone(one) },
    { type: 'turn_end', message: one }, { type: 'agent_end', messages: [one] },
    { type: 'tool_execution_end', toolName: 'bash', result: {} },
    { type: 'message_start', message: two }, { type: 'message_end', message: two },
    { type: 'agent_settled' },
  ];
  const seen = [];
  const result = await runHarness({ ...request(t), purpose: 'work-do' }, {
    spawnProcess: fake(rpc(events.map(event => `send(${JSON.stringify(event)});`).join('\n'))),
    onEvent: event => seen.push(event),
  });
  assert.equal(result.status, 'completed');
  assert.equal(result.performance.runId, id);
  assert.equal(result.performance.sessionId, 'pi-job');
  assert.equal(result.performance.responses, 2);
  assert.deepEqual(result.performance.input, { value: 20, state: 'complete' });
  assert.deepEqual(result.performance.cacheRead, { value: 40, state: 'complete' });
  assert.deepEqual(result.performance.estimatedUsd, { value: 0.2, state: 'complete' });
  assert.equal(result.performance.responseDurationMs.value, 24);
  assert.ok(result.performance.firstObservedOutputMs >= 0);
  assert.ok(result.performance.dispatchElapsedMs >= result.performance.firstObservedOutputMs);
  assert.equal(result.tokens, 15);
  assert.equal(result.cost.usd, 0.25);
  assert.equal(result.cost.cumulative, true);
  assert.equal(seen.find(event => event.type === 'message_update').message, undefined);
  assert.ok(Object.isFrozen(result.performance));
  assert.doesNotMatch(JSON.stringify(result.performance), /PRIVATE|content|provider|responseId/);
});

for (const ending of ['abort', 'exit', 'no-usage']) {
  test(`background telemetry retains honest ${ending} facts`, { timeout: 3000 }, async t => {
    const one = metricMessage(1), two = metricMessage(2, { usage: undefined });
    const events = [ { type: 'message_end', message: one }, { type: 'message_start', message: two } ];
    const finish = ending === 'exit' ? 'process.exit(2);' : ending === 'abort'
      ? "send({ type: 'agent_settled', aborted: true });"
      : `send(${JSON.stringify({ type: 'message_end', message: two })}); send({ type: 'agent_settled' });`;
    const result = await runHarness(request(t), { spawnProcess: fake(rpc(events.map(event => `send(${JSON.stringify(event)});`).join('\n') + finish)) });
    assert.equal(result.status, ending === 'abort' ? 'interrupted' : ending === 'exit' ? 'failed' : 'completed');
    assert.deepEqual(result.performance.input, { value: 10, state: 'partial' });
    assert.equal(result.performance.incomplete, ending !== 'no-usage');
    assert.equal(result.performance.responses, ending === 'no-usage' ? 2 : 1);
  });
}

test('background telemetry isolates child ownership and leaves missing usage unavailable', { timeout: 3000 }, async t => {
  const first = metricMessage(1);
  const second = metricMessage(2, { usage: undefined, durationMs: undefined });
  const run = (sessionId, message) => runHarness(request(t), { spawnProcess: fake(rpc(`
    send(${JSON.stringify({ type: 'message_start', message })});
    send({ type: 'message_update', assistantMessageEvent: { type: 'thinking_delta', delta: ' ' } });
    send(${JSON.stringify({ type: 'message_end', message })});
    send({ type: 'agent_settled' });
  `).replaceAll('pi-job', sessionId)) });
  const a = await run('native-one', first);
  const b = await run('native-two', second);
  assert.equal(a.performance.sessionId, 'native-one');
  assert.equal(b.performance.sessionId, 'native-two');
  assert.equal(a.performance.input.value, 10);
  assert.deepEqual(b.performance.input, { value: null, state: 'unavailable' });
  assert.deepEqual(b.performance.estimatedUsd, { value: null, state: 'unavailable' });
  assert.equal(b.performance.responses, 1);
  assert.ok(b.performance.firstObservedOutputMs >= 0);
  assert.equal(b.performance.incomplete, false);
});

test('background telemetry has no invented native identity before dispatch', { timeout: 3000 }, async t => {
  const result = await runHarness(request(t), { spawnProcess: fake(rpc('', 'low')) });
  assert.equal(result.status, 'failed');
  assert.equal(result.performance, undefined);
});

const teamEvents = `
  const say = text => send({
    type: 'message_end',
    message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text }] },
  });
  const started = (toolName, details, isError = false) => send({
    type: 'tool_execution_end',
    toolName,
    isError,
    result: { content: [], details },
  });
  const delivered = (customType, details) => send({
    type: 'message_end',
    message: { role: 'custom', customType, content: 'Agent result.', display: false, details },
  });
  const settled = () => send({ type: 'agent_settled' });
  const later = step => setTimeout(step, 20);
`;

test('a job waits for a spawned agent report instead of saving the interim reply', async t => {
  const program = rpc(`${teamEvents}
    started('spawn_agent', { name: 'reader' });
    say('The check is underway.');
    settled();
    later(() => {
      delivered('pi-extended-teams-report', { name: 'reader', ok: true });
      say('Useful: final report.');
      settled();
    });
  `);

  const result = await runHarness(request(t), { spawnProcess: fake(program) });

  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Useful: final report.');
});

test('a job stays alive until every spawned agent has reported', async t => {
  const program = rpc(`${teamEvents}
    started('spawn_swarm_agents', { spawned: [{ name: 'one' }, { name: 'two' }], failed: [] });
    say('Both are running.');
    settled();
    later(() => {
      delivered('pi-extended-teams-report', { name: 'one', ok: true });
      say('Still waiting for two.');
      settled();
      later(() => {
        delivered('pi-extended-teams-report', { name: 'two', ok: false });
        say('Useful: both reported.');
        settled();
      });
    });
  `);

  const result = await runHarness(request(t), { spawnProcess: fake(program) });

  assert.equal(result.text, 'Useful: both reported.');
});

test('a grouped swarm finishes on its group wake because member reports are suppressed', { timeout: 3000 }, async t => {
  const program = rpc(`${teamEvents}
    started('spawn_swarm_agents', {
      spawned: [{ name: 'one' }, { name: 'two' }],
      failed: [],
      completionGroup: { groupId: 'group-1' },
    });
    say('The group is running.');
    settled();
    later(() => {
      delivered('pi-extended-teams-wake');
      say('Useful: group finished.');
      settled();
    });
  `);

  const result = await runHarness(request(t), { spawnProcess: fake(program) });

  assert.equal(result.text, 'Useful: group finished.');
});

test('a failed spawn leaves nothing to wait for', { timeout: 3000 }, async t => {
  const program = rpc(`${teamEvents}
    started('spawn_agent', undefined, true);
    say('Useful: the agent could not start.');
    settled();
  `);

  const result = await runHarness(request(t), { spawnProcess: fake(program) });

  assert.equal(result.text, 'Useful: the agent could not start.');
});

/** Teams' own files for the fake Pi's session `pi-job`, with `editor` working: listed, joined long ago and beating now. */
function teamsWith(t) {
  const teamsDir = mkdtempSync(join(tmpdir(), 'hobkin-teams-'));
  t.after(() => rmSync(teamsDir, { recursive: true, force: true }));
  const dir = join(teamsDir, 'session-pi-job');
  mkdirSync(join(dir, 'runtime'), { recursive: true });
  const config = members => JSON.stringify({ name: 'session-pi-job', leadSessionId: 'pi-job',
    members: [{ name: 'team-lead', agentType: 'lead', joinedAt: 1 }, ...members] });
  writeFileSync(join(dir, 'config.json'), config([{ name: 'editor', agentType: 'teammate', joinedAt: 1, lifecycleRunId: 'run-1', isActive: true }]));
  const runtime = join(dir, 'runtime', 'editor.json');
  writeFileSync(runtime, JSON.stringify({ agentName: 'editor', lifecycleRunId: 'run-1', lastHeartbeatAt: Date.now() }));
  return { teamsDir, config: join(dir, 'config.json'), alone: config([]), runtime };
}
// A codemode script whose spawn calls reach Hobkin only inside the script's one tool record, with no nested record.
const scripted = `send({ type: 'tool_execution_end', toolName: 'codemode', isError: false,
  result: { content: [], details: { calls: [{ name: 'spawn_swarm_agents', status: 'ok' }] } } });`;
const write = (path, text) => `process.getBuiltinModule('node:fs').writeFileSync(${JSON.stringify(path)}, ${JSON.stringify(text)});`;

test('a job waits for agents a script started while teams still lists them as working', { timeout: 3000 }, async t => {
  const teams = teamsWith(t);
  const program = rpc(`${teamEvents}
    ${scripted}
    say('');
    settled();
    setTimeout(() => {
      ${write(teams.config, teams.alone)}
      delivered('pi-extended-teams-wake');
      say('Useful: the editor reported.');
      settled();
    }, 200);
  `);

  const result = await runHarness(request(t), { spawnProcess: fake(program), teamsDir: teams.teamsDir });

  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Useful: the editor reported.');
});

test("a group's per-report wake holds the job while its file says another member is still running", { timeout: 3000 }, async t => {
  const teams = teamsWith(t);
  const hex = 'b'.repeat(64), groupId = `group:${hex}`;
  const groupPath = join(teams.teamsDir, 'session-pi-job', 'completion-groups', `${hex}.json`);
  const group = (editor, delivered) => JSON.stringify({
    version: 1, groupId, sessionId: 'pi-job', policy: { delivery: 'immediate' }, sealed: true,
    members: [{ name: 'reader', status: 'reported' }, { name: 'editor', status: editor }],
    deliveries: delivered.map(id => ({ id, kind: 'member', status: 'enqueued', wake: { state: 'observed', entryId: id } })),
  });
  mkdirSync(join(groupPath, '..'));
  writeFileSync(groupPath, group('running', ['reader-report']));
  const wakeFor = deliveryId => `delivered('pi-extended-teams-wake', { completionGroup: ${JSON.stringify({ groupId, deliveryId })} });`;
  const program = rpc(`${teamEvents}
    started('spawn_swarm_agents', { spawned: [{ name: 'reader' }, { name: 'editor' }], failed: [], completionGroup: { groupId: ${JSON.stringify(groupId)} } });
    say('Both are working.');
    settled();
    later(() => {
      ${wakeFor('reader-report')}
      say('');
      settled();
      setTimeout(() => {
        ${write(groupPath, group('reported', ['reader-report', 'editor-report']))}
        ${write(teams.config, teams.alone)}
        ${wakeFor('editor-report')}
        say('Useful: both reported.');
        settled();
      }, 200);
    });
  `);

  const result = await runHarness(request(t), { spawnProcess: fake(program), teamsDir: teams.teamsDir });

  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Useful: both reported.');
});

test('a job is let go once teams stops hearing from an agent that never reports', { timeout: 3000 }, async t => {
  const teams = teamsWith(t);
  const program = rpc(`${teamEvents}
    ${scripted}
    say('Partial: the editor went quiet.');
    settled();
    setTimeout(() => {
      ${write(teams.runtime, JSON.stringify({ agentName: 'editor', lifecycleRunId: 'run-1', lastHeartbeatAt: 1 }))}
      send({ type: 'heartbeat_stopped' });
    }, 200);
  `);
  const seen = [];

  const result = await runHarness(request(t), { spawnProcess: fake(program), teamsDir: teams.teamsDir, teamsCheckMs: 50,
    onEvent: event => seen.push(event.type) });

  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Partial: the editor went quiet.');
  assert.ok(seen.includes('heartbeat_stopped'), 'the run waited while the editor was beating');
});

test('a running job takes a message as a steer, until the run is over', async t => {
  const program = rpc(`${teamEvents}
    if (cmd.streamingBehavior === 'steer') {
      say('Took: ' + cmd.message);
      settled();
    }
  `);
  let message;

  const result = await runHarness(request(t), {
    spawnProcess: fake(program),
    onReady: send => {
      message = send;
      void send('look at the invoices');
    },
  });

  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Took: look at the invoices');
  await assert.rejects(message('too late'), /has finished/);
});

/** A fake Pi whose first turn waits, as one at work does, with what `clear_queue` and `abort` answer given by the test. */
const workingPi = (body, { queue = { steering: [], followUp: [] }, abort = 'reply();' } = {}) => rpc(`${teamEvents}
    ${body}
  `).replace("} else if (cmd.type === 'abort') {\n      reply();", `} else if (cmd.type === 'clear_queue') {
      reply(${JSON.stringify(queue)});
    } else if (cmd.type === 'abort') {
      ${abort}`);

test('a running job takes a follow-up as Pi does, once its turn would end', async t => {
  const program = workingPi(`if (cmd.streamingBehavior) {
      say((cmd.streamingBehavior === 'followUp' ? 'Afterwards: ' : 'Steered: ') + cmd.message);
      settled();
    }`);

  const result = await runHarness(request(t), { spawnProcess: fake(program), onReady: send => void send('sum it up', undefined, 'follow-up') });

  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Afterwards: sum it up');
});

test('a running job gives back what waits in its queue, and goes on', async t => {
  const program = workingPi(`if (cmd.streamingBehavior === undefined) later(() => { say('Done anyway'); settled(); });`,
    { queue: { steering: ['[hobkin-note:1]\nonly weekdays'], followUp: ['and sum it up'] } });
  let taken;

  const result = await runHarness(request(t), { spawnProcess: fake(program), onReady: send => { taken = send(undefined, undefined, 'take-back'); } });

  assert.deepEqual(await taken, { steering: ['[hobkin-note:1]\nonly weekdays'], followUp: ['and sum it up'] });
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Done anyway');
});

test('a running job interrupted with a message stops its turn and takes the message at once, giving back what waited', async t => {
  // The first turn works until it is aborted, and the message starts the next on the same process.
  const program = workingPi(`if (cmd.message !== 'do this instead') {} else { say('Now: ' + cmd.message); settled(); }`,
    { queue: { steering: ['only weekdays'], followUp: [] }, abort: "send({ type: 'agent_settled', aborted: true }); reply();" });
  let interrupted;

  const result = await runHarness(request(t), { spawnProcess: fake(program), onReady: send => { interrupted = send('do this instead', undefined, 'interrupt'); } });

  assert.deepEqual(await interrupted, { disposition: 'started', unsent: ['only weekdays'] });
  assert.equal(result.status, 'completed', 'the run goes on: only its turn was stopped');
  assert.equal(result.text, 'Now: do this instead');
});

test('a Pi interrupt racing a normal agent_settled still runs the interrupting message instead of ending early', async t => {
  // Turn 1 settles normally while abort is in flight; the interrupting message must still run and finish the run.
  const program = workingPi(`if (cmd.message !== 'do this instead') { say('Old answer'); } else { say('New: ' + cmd.message); settled(); }`,
    { queue: { steering: [], followUp: ['later'] }, abort: "send({ type: 'agent_settled', aborted: false }); reply();" });
  let interrupted;

  const result = await runHarness(request(t), { spawnProcess: fake(program), onReady: send => { interrupted = send('do this instead', undefined, 'interrupt'); } });

  assert.deepEqual(await interrupted, { disposition: 'started', unsent: ['later'] });
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'New: do this instead');
});

/** The same fake Pi, with all it says to one command in one write, so that it is read here in one go. */
const inOneWrite = program => program.replace("const send = event => process.stdout.write(JSON.stringify(event) + '\\n');", () => `let said = '';
const send = event => {
  if (!said) queueMicrotask(() => { process.stdout.write(said); said = ''; });
  said += JSON.stringify(event) + '\\n';
};`);

test('the turn of an interrupting message ends the run also when it ends in the same read as the answer to the message', async t => {
  const program = inOneWrite(workingPi(`if (cmd.message === 'do this instead') { say('Now: ' + cmd.message); settled(); }`,
    { queue: { steering: ['only weekdays'], followUp: [] }, abort: "send({ type: 'agent_settled', aborted: true }); reply();" }));
  assert.match(program, /queueMicrotask/, 'it writes once a command');
  let interrupted;

  const result = await runHarness(request(t), { spawnProcess: fake(program), onReady: send => { interrupted = send('do this instead', undefined, 'interrupt'); } });

  assert.deepEqual(await interrupted, { disposition: 'started', unsent: ['only weekdays'] });
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Now: do this instead');
});

test('images the user attached go to Pi with the first prompt and with a steer', async t => {
  const chart = { type: 'image', data: 'aW1hZ2U=', mimeType: 'image/png' };
  const photo = { type: 'image', data: 'cGhvdG8=', mimeType: 'image/jpeg' };
  const program = rpc(`${teamEvents}
    const seen = (cmd.images ?? []).map(image => image.mimeType).join(',') || 'none';
    if (cmd.streamingBehavior === 'steer') {
      say('Steer: ' + cmd.message + ' with ' + seen);
      settled();
    } else say('First: ' + seen);
  `);
  const texts = [];

  const result = await runHarness({ ...request(t), images: [chart] }, {
    spawnProcess: fake(program),
    onEvent: event => { if (event.type === 'message_end') texts.push(event.message.content[0].text); },
    onReady: send => void send('and this one', [photo]),
  });

  assert.equal(result.status, 'completed');
  assert.deepEqual(texts, ['First: image/png', 'Steer: and this one with image/jpeg']);
});

test('an extension error is noted in the report and does not end a healthy run', async t => {
  const result = await runHarness(request(t), { spawnProcess: fake(rpc(`
    send({ type: 'extension_error', extensionPath: '/extensions/example.ts', event: 'agent_end', error: 'handler failed' });
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Useful: The answer.' }] } });
    send({ type: 'agent_settled' });
  `)) });

  assert.equal(result.status, 'completed');
  assert.match(result.text, /^Useful: The answer\./);
  assert.match(result.text, /\/extensions\/example\.ts \(agent_end\): handler failed/);
});

test('an aborted run stays interrupted even after an extension error', async t => {
  const result = await runHarness(request(t), { spawnProcess: fake(rpc(`
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Answer retained' }] } });
    send({ type: 'extension_error', extensionPath: '/extensions/example.ts', event: 'agent_end', error: 'handler failed' });
    send({ type: 'agent_settled', aborted: true });
  `)) });

  assert.equal(result.status, 'interrupted');
  assert.equal(result.text, 'Answer retained');
});

test('Pi RPC aborted settlement without an extension error is interrupted, not completed', async t => {
  const result = await runHarness(request(t), { spawnProcess: fake(rpc(`
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Answer retained' }] } });
    send({ type: 'agent_settled', aborted: true });
  `)) });
  assert.equal(result.status, 'interrupted');
  assert.equal(result.text, 'Answer retained');
  assert.match(result.error, /abort/i);
});

test('Pi keeps a completed answer when optional session statistics are rejected', async t => {
  const result = await runHarness(request(t), { spawnProcess: fake(rpc(`
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Answer retained' }] } });
    send({ type: 'agent_settled' });
  `, 'medium', undefined, "send({ type: 'response', id: cmd.id, success: false, error: 'Statistics unavailable' })")) });
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Answer retained');
  assert.equal(result.cost, null);
});

test('Pi still rejects session statistics attributed to a different session', async t => {
  const result = await runHarness(request(t), { spawnProcess: fake(rpc(`
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Answer retained' }] } });
    send({ type: 'agent_settled' });
  `, 'medium', undefined, "reply({ sessionId: 'other-session', cost: 0.25 })")) });
  assert.equal(result.status, 'failed');
  assert.equal(result.text, 'Answer retained');
  assert.equal(result.cost, null);
  assert.match(result.error, /identity/);
});

test("a Pi run reads its context as Pi's footer does, and its result keeps the last reading", { timeout: 5000 }, async t => {
  const input = { ...request(t), env: { PI_CODING_AGENT_DIR: '/settings/of/this/pi' } };
  // This Pi answers its first ask for stats as another session's, then holds a thousand tokens more with each ask.
  const stats = `
    globalThis.asked = (globalThis.asked ?? -1) + 1;
    reply({
      sessionId: globalThis.asked === 0 ? 'other-session' : 'pi-job',
      cost: 0.25,
      tokens: { input: 10, output: 5 },
      contextUsage: { tokens: 64000 + 1000 * globalThis.asked, contextWindow: 200000, percent: 32 },
    })`;
  const program = rpc(`
    setTimeout(() => {
      send({ type: 'agent_start' });
      send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Done.' }] } });
      setTimeout(() => send({ type: 'agent_settled' }), 100);
    }, 100);
  `, 'medium', { provider: 'test', id: 'model', contextWindow: 200000 }, stats);
  const read = [];
  const readCompaction = async (...asked) => {
    read.push(asked);
    return { enabled: true, reserveTokens: 10000, keepRecentTokens: 5000 };
  };
  const events = [];
  const result = await runHarness(input, { spawnProcess: fake(program), readCompaction, onEvent: event => events.push(event) });
  const reading = tokens => ({ engine: 'pi', tokens, window: 200000, auto: true, compactAt: 190000, keepRecent: 5000, sessionCostUsd: 0.25 });
  assert.equal(result.status, 'completed');
  assert.deepEqual(read, [[input.cwd, { provider: 'test', id: 'model', contextWindow: 200000 }, '/settings/of/this/pi']]);
  assert.deepEqual(events.filter(event => event.type === 'hobkin_context'), [{ type: 'hobkin_context', context: reading(65000) }],
    "the ask at the turn's start answered for another session, and the one after the reply is told");
  assert.deepEqual(result.context, reading(66000), "the result keeps Pi's final reading");
});

test('a check trusts its own folder, so it has everything the user has', t => {
  assert.equal(buildInvocation(request(t)).args.includes('--approve'), true);
});

test('a goal\'s work run reads its own prompt in place of the code prompt, and no other', t => {
  for (const [purpose, workPrompt, heading] of [['work-look', 'work-goal-look', /look at a goal/], ['work-do', 'work-goal-do', /finish one step of a goal/]]) {
    const { args } = buildInvocation({ ...request(t), purpose, workPrompt });
    const prompts = args.flatMap((arg, index) => arg === '--append-system-prompt' ? [args[index + 1]] : []);
    assert.equal(prompts.length, 2);
    assert.match(prompts[1], heading);
  }
  assert.throws(() => buildInvocation({ ...request(t), purpose: 'work-do', workPrompt: 'work-goal-look' }), /Unsupported work prompt/);
  assert.throws(() => buildInvocation({ ...request(t), purpose: 'work-do', workPrompt: '../durable' }), /Unsupported work prompt/);
});

test('a work run keeps normal Pi permissions, tools and both sets of directions', async t => {
  for (const [purpose, heading] of [['work-discover', /find the user's projects/], ['work-look', /look at a project/], ['work-do', /finish one item/]]) {
    const input = { ...request(t), purpose };
    const { args: [entry, ...args] } = buildInvocation(input);
    assert.match(entry, /\/pi-activity\.mjs$/);

    assertOrdinaryPiDefaults(args);
    const systemPrompts = args.flatMap((arg, index) => arg === '--append-system-prompt' ? [args[index + 1]] : []);
    assert.deepEqual(args, [
      '--mode', 'rpc', '--session', input.sessionFile, '--thinking', 'medium',
      '--no-skills', ...SHIPPED_SKILLS.flatMap(file => ['--skill', file]),
      '--append-system-prompt', systemPrompts[0], '--append-system-prompt', systemPrompts[1],
    ]);
    const launcher = { command: ['fixture-pi', '--no-approve'] };
    const configured = buildInvocation({ ...input, launcher, extensions: ['/fixture/teams.ts'] });
    assert.equal(configured.command, 'fixture-pi');
    assert.deepEqual(configured.args, [
      '--no-approve', ...args.slice(0, 6), '--no-extensions', '--extension', '/fixture/teams.ts', ...args.slice(6),
    ]);
    const calls = [];
    const result = await runHarness({ ...input, launcher, extensions: ['/fixture/teams.ts'] }, { spawnProcess: fake(rpc(`
      send({ type: 'tool_execution_start', toolCallId: 'read-1', toolName: 'read', args: { path: 'README.md' } });
      send({ type: 'tool_execution_end', toolCallId: 'read-1', toolName: 'read', result: { content: [{ type: 'text', text: 'Project directions' }] }, isError: false });
      send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Useful: Done.' }] } });
      send({ type: 'agent_settled' });
    `), calls) });
    assert.equal(result.status, 'completed');
    assert.deepEqual([calls[0].command, calls[0].args], [configured.command, configured.args]);
    const appended = systemPrompts;
    assert.equal(appended.length, 2);
    assert.match(appended[0], /Hobkin background check/);
    assert.match(appended[1], heading);
  }
});

test('a work run accepts the level Pi clamps to, because the top level differs by model', async t => {
  const finish = `
    send({ type: 'tool_execution_start', toolCallId: 'read-1', toolName: 'read', args: { path: 'README.md' } });
    send({ type: 'tool_execution_end', toolCallId: 'read-1', toolName: 'read', result: { content: [{ type: 'text', text: 'Project directions' }] }, isError: false });
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Useful: Done.' }], usage: { cost: { total: 0 } } } });
    send({ type: 'agent_end', messages: [] });
    send({ type: 'agent_settled' });
  `;
  const model = { provider: 'test', id: 'model', reasoning: true };

  const clamped = await runHarness(
    { ...request(t), purpose: 'work-do', effort: 'xhigh' },
    { spawnProcess: fake(rpc(finish, 'high', model)) },
  );
  assert.equal(clamped.status, 'completed');

  const changed = await runHarness(
    { ...request(t), purpose: 'work-do', effort: 'xhigh' },
    { spawnProcess: fake(rpc(finish, 'low', model)) },
  );
  assert.equal(changed.status, 'failed');
  assert.match(changed.error, /effort/);
});

test('a clamped Pi effort fails before any prompt is submitted', async t => {
  const result = await runHarness(request(t), { spawnProcess: fake(rpc("process.stderr.write('PROMPT_WAS_SENT');", 'low')) });
  assert.equal(result.status, 'failed');
  assert.match(result.error, /effort/);
  assert.doesNotMatch(result.error, /PROMPT_WAS_SENT/);
});

test('a mismatched Pi model fails before any prompt is submitted', async t => {
  const input = { ...request(t), model: 'test/requested' };
  const result = await runHarness(input, {
    spawnProcess: fake(rpc(
      "process.stderr.write('PROMPT_WAS_SENT');",
      'medium',
      { provider: 'test', id: 'effective' },
    )),
  });
  assert.equal(result.status, 'failed');
  assert.match(result.error, /model/);
  assert.doesNotMatch(result.error, /PROMPT_WAS_SENT/);
});

test('Pi handled prompts fail without waiting for settlement and reap the owned child', { timeout: 3000 }, async t => {
  let child;
  t.after(() => { if (child?.exitCode === null && child?.signalCode === null) child.kill('SIGKILL'); });
  const result = await runHarness(request(t), {
    spawnProcess: (...args) => {
      child = fake(rpc('').replace("reply({ disposition: 'started' });", "reply({ disposition: 'handled' });"))(...args);
      return child;
    },
  });
  assert.equal(result.status, 'failed');
  assert.match(result.error, /Pi handled the prompt without starting an assistant response/);
  assert.equal(result.text, '');
  assert.equal(result.cost, null);
  assert.equal(result.noModel, undefined);
  assert.notEqual(child.signalCode ?? child.exitCode, null);
});

// What Pi sends for an extension's command, as `/autoresearch` runs (080-autoresearch): what the command told the user,
// then the prompt answered as handled. A command that starts the agent starts it after that answer.
const handledBy = (program, said) => program.replace("reply({ disposition: 'started' });",
  `${said.map((message, n) => `send({ type: 'extension_ui_request', id: 'notify-${n}', method: 'notify', message: ${JSON.stringify(message)}, notifyType: 'info' });`).join(' ')} reply({ disposition: 'handled' });`);

test('a durable turn that begins with an extension command follows the agent the command starts', { timeout: 5000 }, async t => {
  const input = { ...request(t), purpose: 'durable', prompt: '/autoresearch optimize the sort' };
  t.after(() => closeKept(input.sessionFile));
  const message = { role: 'assistant', provider: 'test', model: 'model', timestamp: 1, stopReason: 'stop', content: [{ type: 'text', text: 'Baseline: 40ms.' }] };
  const program = handledBy(rpc(`
    setTimeout(() => {
      send({ type: 'agent_start' });
      send({ type: 'message_end', message: ${JSON.stringify(message)} });
      send({ type: 'agent_settled' });
    }, 50);
  `), ['Autoresearch mode ON — no .auto/prompt.md found, loading autoresearch-create skill']);
  const result = await runHarness(input, { spawnProcess: fake(program) });
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Baseline: 40ms.');
});

// pi-autoresearch stops its own run at its limit and on pause (`ctx.abort()`), and says so in its widget or a notice.
const PAUSED = { type: 'extension_ui_request', id: 'w', method: 'setWidget', widgetKey: 'autoresearch', widgetLines: ['🔬 autoresearch paused — /autoresearch resume to continue'] };
const toolTurn = { role: 'assistant', provider: 'test', model: 'model', timestamp: 1, stopReason: 'toolUse', content: [{ type: 'toolCall', id: 'c', name: 'run_experiment', arguments: {} }] };

test('a durable turn whose extension stops its own run ends completed with what the extension said, and its process is kept', { timeout: 5000 }, async t => {
  const input = { ...request(t), purpose: 'durable', prompt: '/autoresearch optimize the sort' };
  t.after(() => closeKept(input.sessionFile));
  let child;
  const program = rpc(`
    send({ type: 'extension_ui_request', id: 'n', method: 'notify', message: 'Autoresearch mode ON', notifyType: 'info' });
    send({ type: 'agent_start' });
    send({ type: 'message_end', message: ${JSON.stringify(toolTurn)} });
    send(${JSON.stringify(PAUSED)});
    send({ type: 'agent_settled', aborted: true });
  `);
  const result = await runHarness(input, { commandGraceMs: 100, spawnProcess: (...args) => (child = fake(program)(...args)) });
  assert.equal(result.status, 'completed');
  assert.equal(result.text, '🔬 autoresearch paused — /autoresearch resume to continue', 'what it said while that run went, not before it');
  assert.equal(child.exitCode === null && child.signalCode === null, true, 'the process waits for the next turn');

  // What it told the user in that run comes first.
  const told = { ...request(t), purpose: 'durable' };
  t.after(() => closeKept(told.sessionFile));
  const paused = await runHarness(told, { commandGraceMs: 100, spawnProcess: fake(rpc(`
    send({ type: 'agent_start' });
    send({ type: 'extension_ui_request', id: 'n', method: 'notify', message: "Autoresearch paused — resume with '/autoresearch resume'", notifyType: 'info' });
    send({ type: 'agent_settled', aborted: true });
  `)) });
  assert.deepEqual([paused.status, paused.text], ['completed', "Autoresearch paused — resume with '/autoresearch resume'"]);
});

test('a durable turn follows the run an extension starts after stopping its own, as /autoresearch finalize does', { timeout: 5000 }, async t => {
  const input = { ...request(t), purpose: 'durable' };
  t.after(() => closeKept(input.sessionFile));
  const finished = { role: 'assistant', provider: 'test', model: 'model', timestamp: 2, stopReason: 'stop', content: [{ type: 'text', text: 'Two branches are ready for review.' }] };
  const result = await runHarness(input, { commandGraceMs: 500, spawnProcess: fake(rpc(`
    send({ type: 'agent_start' });
    send({ type: 'message_end', message: ${JSON.stringify(toolTurn)} });
    send({ type: 'agent_settled', aborted: true });
    setTimeout(() => {
      send({ type: 'agent_start' });
      send({ type: 'message_end', message: ${JSON.stringify(finished)} });
      send({ type: 'agent_settled' });
    }, 50);
  `)) });
  assert.deepEqual([result.status, result.text], ['completed', 'Two branches are ready for review.']);
});

test("the user's stop still interrupts a durable turn", { timeout: 5000 }, async t => {
  const input = { ...request(t), purpose: 'durable' };
  t.after(() => closeKept(input.sessionFile));
  const controller = new AbortController();
  const result = await runHarness({ ...input, signal: controller.signal }, { commandGraceMs: 100, spawnProcess: fake(rpc(`send({ type: 'agent_start' });`)),
    onEvent: event => { if (event.type === 'agent_start') controller.abort(); } });
  assert.equal(result.status, 'interrupted');
});

test('a durable turn whose command starts nothing ends with what the command said, and its process is kept', { timeout: 5000 }, async t => {
  const input = { ...request(t), purpose: 'durable', prompt: '/autoresearch export' };
  t.after(() => closeKept(input.sessionFile));
  let child;
  const program = handledBy(rpc(''), ['Dashboard at http://127.0.0.1:4321 (live updates)']);
  const began = Date.now();
  const result = await runHarness(input, { commandGraceMs: 100, spawnProcess: (...args) => (child = fake(program)(...args)) });
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Dashboard at http://127.0.0.1:4321 (live updates)');
  assert.ok(Date.now() - began < 2000, 'it ends as soon as nothing has started');
  assert.equal(child.exitCode === null && child.signalCode === null, true, 'the process waits for the next turn');

  // A command that says nothing still ends the turn, in Hobkin's words.
  const quiet = { ...request(t), purpose: 'durable', prompt: '/autoresearch pause' };
  t.after(() => closeKept(quiet.sessionFile));
  const silent = await runHarness(quiet, { commandGraceMs: 100, spawnProcess: fake(handledBy(rpc(''), [])) });
  assert.equal(silent.status, 'completed');
  assert.equal(silent.text, 'Pi ran /autoresearch.');
});

test('Pi accepts older prompt replies without a disposition', async t => {
  const result = await runHarness(request(t), { spawnProcess: fake(rpc(`
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Older reply' }] } });
    send({ type: 'agent_settled' });
  `).replace("reply({ disposition: 'started' });", "reply();")) });
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Older reply');
});

test('missing, malformed, failed or oversized results never become zero-cost success', async t => {
  const failures = [
    "process.exit(0)",
    "console.log('{broken')",
    "process.stderr.write('denied');process.exit(2)",
    rpc("send({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', content: [] } }); send({ type: 'agent_settled' });"),
    "console.log('x'.repeat(1025))",
  ];
  for (const program of failures) {
    const result = await runHarness(request(t), { spawnProcess: fake(program), maxOutputBytes: 1024 });
    assert.equal(result.status, 'failed');
    assert.equal(result.cost, null);
    assert.ok(result.error);
  }
});

test('the output byte bound applies to each LF-delimited record, not to a long healthy stream', async t => {
  const longStream = fake(rpc(`
    for (let index = 0; index < 64; index++) {
      send({
        type: 'message_update',
        usage: { output: index },
        assistantMessageEvent: { type: 'text_delta', delta: 'x'.repeat(64) },
      });
    }
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Long report' }] } });
    send({ type: 'agent_settled' });
  `));
  const splitOversizedRecord = fake(rpc(`
    const record = JSON.stringify({ type: 'tool_execution_end', result: 'x'.repeat(1100) }) + '\\n';
    process.stdout.write(record.slice(0, 600));
    setTimeout(() => process.stdout.write(record.slice(600)), 20);
  `));

  const completed = await runHarness(request(t), { spawnProcess: longStream, maxOutputBytes: 1024 });
  const rejected = await runHarness(request(t), { spawnProcess: splitOversizedRecord, maxOutputBytes: 1024 });

  assert.equal(completed.status, 'completed');
  assert.equal(completed.text, 'Long report');
  assert.equal(rejected.status, 'failed');
  assert.equal(rejected.cost, null);
  assert.match(rejected.error, /record exceeded its byte limit/);
});

test('Pi quota signals require a terminal assistant failure and a continuation requires its original session', async t => {
  const now = Date.now();
  for (const [session, recovered, expected] of [['pi-job', false, 'failed'], ['pi-job', true, 'completed'], ['other', false, 'failed']]) {
    const input = { ...request(t), purpose: 'durable', quotaSession: session };
    t.after(() => closeKept(input.sessionFile));
    const result = await runHarness(input, { now: () => now, teamsDir: input.cwd, spawnProcess: fake(rpc(`
      send({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: '429', retryAfterMs: 7000, content: [] } });
      if (${recovered}) {
        send({ type: 'auto_retry_start' });
        send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Quota reached.' }] } });
      }
      send({ type: 'agent_settled' });
    `)) });
    assert.equal(result.status, expected);
    if (session !== 'pi-job') assert.match(result.error, /session.*no prompt/i);
    assert.deepEqual(result.quota, !recovered && session === 'pi-job' ? { resetAt: now + 7000 } : undefined);
  }
});

test('settled Pi failures retain only a recognized safe quota wait', async t => {
  const observed = 'Quota reached. Please wait 37m13s. (Enable AI credits fallback with /antigravity.credits on) Next: switch models or try again after reset.';
  for (const [message, expected] of [
    [{ role: 'assistant', stopReason: 'error', errorMessage: observed, content: [] }, 'Pi did not finish a response (error): Quota reached; provider reported a wait of 37m13s.'],
    [{ role: 'assistant', stopReason: 'error', content: [] }, 'Pi did not finish a response (error).'],
    [{ role: 'assistant', stopReason: 'error', errorMessage: 'Unknown provider failure', content: [] }, 'Pi did not finish a response (error).'],
    [{ role: 'assistant', stopReason: 'error', errorMessage: '{"secret":"token","message":"Quota reached. Please wait 37m13s."}', content: [] }, 'Pi did not finish a response (error).'],
    [{ role: 'assistant', stopReason: 'error', errorMessage: 'Quota reached. Please wait secret-token.', content: [] }, 'Pi did not finish a response (error).'],
    [{ role: 'assistant', stopReason: 'error', errorMessage: HANDSHAKE_FAILURE, content: [] }, 'Pi did not finish a response (error): TLS handshake to the model provider failed.'],
    [{ role: 'assistant', stopReason: 'error', errorMessage: RETRYABLE_HANDSHAKE_FAILURE, content: [] }, 'Pi did not finish a response (error): TLS handshake to the model provider failed.'],
    [{ role: 'assistant', stopReason: 'error', errorMessage: `${HANDSHAKE_FAILURE} secret=abc`, content: [] }, 'Pi did not finish a response (error).'],
    [null, 'Pi did not finish a response (missing).'],
  ]) {
    const result = await runHarness(request(t), { spawnProcess: fake(rpc(`
      ${message ? `send({ type: 'message_end', message: ${JSON.stringify(message)} });` : ''}
      send({ type: 'agent_settled' });
    `)) });
    assert.equal(result.status, 'failed');
    assert.equal(result.error.split('\n')[0], expected);
  }
});

test('Google AI Ultra third-party allowance 429 records safe error and Antigravity handoff metadata', async t => {
  const direct = "429 You've reached your monthly Google AI Ultra allowance in third-party apps. Switch to a Gemini API key (https://aistudio.google.com/apikey) or wait for it to reset. Learn more: https://ai.dev/connect";
  const directWithWait = "429 You've reached your monthly Google AI Ultra allowance in third-party apps. Switch to a Gemini API key (https://aistudio.google.com/apikey) or wait for it to reset. Resets in 3d 2h. Learn more: https://ai.dev/connect";
  const directUnsafeWait = "429 You've reached your monthly Google AI Ultra allowance in third-party apps. Resets in secret-token. Learn more: https://ai.dev/connect";
  const synthesized = '429 Rate limit exceeded Monthly Google AI Ultra allowance reached (resets in 2h 15m). Use a Gemini API key until then. Learn more: https://ai.dev/connect';

  for (const [message, expectedError, expectedHandoff] of [
    [
      { role: 'assistant', provider: 'google-ai-ultra', stopReason: 'error', errorMessage: direct, content: [] },
      'Pi did not finish a response (error): Google AI Ultra monthly allowance in third-party apps reached.',
      { target: 'antigravity', reason: 'google-ai-ultra-allowance' },
    ],
    [
      { role: 'assistant', provider: 'google-ai-ultra', stopReason: 'error', errorMessage: directWithWait, content: [] },
      'Pi did not finish a response (error): Google AI Ultra monthly allowance in third-party apps reached; provider reported a wait of 3d 2h.',
      { target: 'antigravity', reason: 'google-ai-ultra-allowance' },
    ],
    [
      { role: 'assistant', provider: 'google-ai-ultra', stopReason: 'error', errorMessage: directUnsafeWait, content: [] },
      'Pi did not finish a response (error): Google AI Ultra monthly allowance in third-party apps reached.',
      { target: 'antigravity', reason: 'google-ai-ultra-allowance' },
    ],
    [
      { role: 'assistant', provider: 'google-ai-ultra', stopReason: 'error', errorMessage: synthesized, content: [] },
      'Pi did not finish a response (error): Google AI Ultra monthly allowance in third-party apps reached; provider reported a wait of 2h 15m.',
      { target: 'antigravity', reason: 'google-ai-ultra-allowance' },
    ],
    [
      { role: 'assistant', provider: 'openai-codex', stopReason: 'error', errorMessage: direct, content: [] },
      'Pi did not finish a response (error).',
      undefined,
    ],
    [
      { role: 'assistant', provider: 'google-ai-ultra', stopReason: 'error', errorMessage: `{"secret":"tok","message":${JSON.stringify(direct)}}`, content: [] },
      'Pi did not finish a response (error).',
      undefined,
    ],
  ]) {
    const result = await runHarness(request(t), { spawnProcess: fake(rpc(`
      send({ type: 'message_end', message: ${JSON.stringify(message)} });
      send({ type: 'agent_settled' });
    `)) });
    assert.equal(result.status, 'failed');
    assert.equal(result.error, expectedError);
    assert.deepEqual(result.handoff, expectedHandoff);
    assert.doesNotMatch(result.error, /aistudio|apikey|secret-token|tok/i);
  }

  const routine = await runHarness({ ...request(t), quietCheck: true }, { spawnProcess: fake(rpc(`
    send({ type: 'message_end', message: ${JSON.stringify({ role: 'assistant', provider: 'google-ai-ultra', stopReason: 'error', errorMessage: direct, content: [] })} });
    send({ type: 'agent_settled' });
  `)) });
  assert.deepEqual(routine.routineFailure, { stage: 'model_request', cause: 'usage_limit' });
});

test('routine failures retain only proven stage, terminal cause and tool receipts, without relaunching', async t => {
  const end = (stopReason, errorMessage, content = []) => ({ type: 'message_end', message: { role: 'assistant', stopReason, errorMessage, content } });
  const call = { type: 'toolCall', name: 'write', id: 'one' };
  const start = id => ({ type: 'tool_execution_start', toolCallId: id, toolName: 'write', args: { private: 'private-argument' } });
  const returned = { type: 'tool_execution_end', toolName: 'write', toolCallId: 'one', isError: false };
  const delta = { type: 'message_update', assistantMessageEvent: { type: 'text_delta', delta: 'partial' } };
  for (const [events, expected] of [
    [[end('error', 'fetch failed: getaddrinfo ENOTFOUND private-host')], { stage: 'model_request', cause: 'connectivity' }],
    [[end('error', 'fetch failed: Connect Timeout Error (attempted address: private-host:443, timeout: 10000ms) (UND_ERR_CONNECT_TIMEOUT)')], { stage: 'model_request', cause: 'connectivity' }],
    [[end('error', 'Codex error: The usage limit has been reached')], { stage: 'model_request', cause: 'usage_limit' }],
    [[end('error', 'Quota reached. Please wait 37m13s. Private provider advice.')], { stage: 'model_request', cause: 'usage_limit', wait: '37m13s' }],
    [[end('error', 'Unexpected 429 from a service')], { stage: 'model_request', cause: 'unknown' }],
    [[], { stage: 'prompt_accepted', cause: 'unknown' }],
    [[delta], { stage: 'model_response', cause: 'unknown', responseUnfinished: true }],
    [[{ ...returned, isError: true }, end('error')], { stage: 'after_tools', cause: 'unknown', tools: { succeeded: 0, failed: 1, unconfirmed: 0 } }],
    [[delta, end('aborted')], { stage: 'model_response', cause: 'unknown', responseInterrupted: true }],
    [[end('toolUse', undefined, [call])], { stage: 'model_response', cause: 'unknown' }],
    [[start('one'), returned, start('two'), end('error', 'Codex error: The usage limit has been reached')], { stage: 'after_tools', cause: 'usage_limit', tools: { succeeded: 1, failed: 0, unconfirmed: 1 } }],
    [[end('error', 'Codex error: The usage limit has been reached'), { type: 'auto_retry_start' }, end('error', 'unknown')], { stage: 'model_request', cause: 'unknown' }],
  ]) {
    const calls = [];
    const result = await runHarness({ ...request(t), quietCheck: true }, { spawnProcess: fake(rpc(`for (const event of ${JSON.stringify(events)}) send(event); send({type:'agent_settled'});`), calls) });
    assert.deepEqual(result.routineFailure, expected);
    assert.equal(calls.length, 1);
    assert.doesNotMatch(JSON.stringify(result.routineFailure), /private|provider advice/i);
  }
});

test('a quiet checkpoint is returned only if the routine finishes cleanly', async t => {
  const quiet = { op: 'quiet', summary: 'Both searches completed.', cursor: { checkedThrough: '09:00' } };
  const ask = `send({ type:'extension_ui_request', method:'input', title:'hobkin/bridge', id:'quiet', placeholder:${JSON.stringify(JSON.stringify(quiet))} });`;
  for (const [stopReason, stats, status, stage] of [
    ['stop', undefined, 'no_change'], ['stop', "reply({sessionId:'wrong'})", 'failed', 'finalizing'], ['error', undefined, 'failed', 'model_request'],
    [null, undefined, 'failed', 'prompt_accepted'], ['toolUse', undefined, 'failed', 'model_request'],
  ]) {
    const receipt = `if (!JSON.parse(cmd.value).ok) process.exit(2);
      ${stopReason ? `send({type:'message_end',message:{role:'assistant',stopReason:'${stopReason}',content:[]}});` : ''}send({type:'agent_settled'});`;
    const result = await runHarness({ ...request(t), quietCheck: true, extensions: [quietExtension] }, { spawnProcess: fake(rpc(ask, undefined, undefined, stats, receipt)) });
    assert.equal(result.status, status);
    if (status === 'no_change') assert.deepEqual(result.quiet.cursor, quiet.cursor);
    else { assert.equal(result.quiet, undefined); assert.equal(result.routineFailure.stage, stage); }
  }
});

test('a successful Pi retry does not retain the earlier quota diagnostic', async t => {
  const result = await runHarness({ ...request(t), quietCheck: true }, { spawnProcess: fake(rpc(`
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'error', errorMessage: 'Quota reached. Please wait 36m56s.', content: [] } });
    send({ type: 'agent_end', messages: [] });
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Recovered' }] } });
    send({ type: 'agent_settled' });
  `)) });
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Recovered');
  assert.equal(result.error, undefined);
  assert.equal(result.routineFailure, undefined);
});

test('cancellation terminates the owned child and leaves unknown cost, without retry', async t => {
  const aborted = new AbortController();
  const calls = [];
  const result = await runHarness({ ...request(t), signal: aborted.signal }, {
    spawnProcess: fake("console.log(JSON.stringify({type:'system'}));setInterval(()=>{},1000)", calls),
    onEvent: () => aborted.abort(),
  });
  assert.equal(result.status, 'interrupted');
  assert.equal(result.cost, null);
  assert.equal(calls.length, 1);
});

test('a Pi job slower than an inherited saved timeout finishes naturally', async t => {
  const result = await runHarness({ ...request(t), timeoutMs: 20 }, { spawnProcess: fake(rpc(`
    setTimeout(() => {
      send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Slow report' }] } });
      send({ type: 'agent_settled' });
    }, 200);
  `)) });
  assert.equal(result.status, 'completed');
  assert.equal(result.text, 'Slow report');
});

test('a job with tools loads exactly the extensions it was given', t => {
  const { args } = buildInvocation({ ...request(t), extensions: ['/chrome/index.ts', 'builtin:mcp'] });

  assert.ok(args.includes('--no-extensions'));
  assert.deepEqual(args.filter((_arg, index) => args[index - 1] === '--extension'), ['/chrome/index.ts', 'builtin:mcp']);
  assert.ok(args.includes('--approve'), 'it keeps its permissions');
});

test('a job given no list leaves extensions to Pi', t => {
  assert.ok(!buildInvocation(request(t)).args.includes('--no-extensions'));
});

test('every job that loads tools leaves pi-emote behind, and the user\'s Pi settings are only read', async t => {
  const agentDir = mkdtempSync(join(tmpdir(), 'hobkin-agent-'));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = agentDir;
  t.after(() => {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(agentDir, { recursive: true, force: true });
  });
  mkdirSync(join(agentDir, 'extensions/pi-emote'), { recursive: true });
  writeFileSync(join(agentDir, 'extensions/pi-emote/index.ts'), 'export default function () {}\n');
  writeFileSync(join(agentDir, 'extensions/own.ts'), 'export default function () {}\n');
  const started = [], given = [];
  const run = namingExtensions(async (job, options) => { started.push(job); given.push(options); });

  await run(request(t));
  await run({ ...request(t), purpose: 'work-do' }, { metricsRoot: '/kept', turn: { since: 5, origin: 'window', marks: { host: 6 } } });
  await run({ ...request(t), purpose: 'reflection' });

  // Naming them takes time before the process starts, so the turn is told when it was done.
  const [alone, timed, untouched] = given;
  assert.equal(alone.turn.origin, 'run');
  assert.ok(alone.turn.marks.resolved >= alone.turn.since);
  assert.deepEqual([timed.metricsRoot, timed.turn.since, timed.turn.origin, timed.turn.marks.host], ['/kept', 5, 'window', 6]);
  assert.ok(timed.turn.marks.resolved > 6);
  assert.equal(untouched, undefined);

  const [check, work, toolFree] = started;
  for (const job of [check, work]) {
    assert.ok(job.extensions.includes(join(agentDir, 'extensions/own.ts')));
    assert.deepEqual(job.extensions.filter(path => path.includes('pi-emote')), []);
    assert.ok(job.extensions.includes(codeToolGuardExtension), "it loads Hobkin's guard against Pi's code tool crash");
    assert.ok(job.extensions.includes(handshakeRetryExtension), "it loads Hobkin's TLS handshake retry guard");
    assert.equal(job.extensions.filter(path => path === folderChangesExtension).length, 1);
  }
  assert.equal(toolFree.extensions, undefined, 'a tool-free job already loads no extensions');
});

test('the main chat leaves out the packages that would stop its compaction, keep a second memory or speak as the user, and other runs keep them', async t => {
  const agentDir = mkdtempSync(join(tmpdir(), 'hobkin-agent-'));
  t.after(() => rmSync(agentDir, { recursive: true, force: true }));
  for (const name of ['pi-memory', 'pi-cache-compact-preserved-messages', 'pi-scheduler', 'pi-other']) {
    mkdirSync(join(agentDir, 'extensions', name), { recursive: true });
    writeFileSync(join(agentDir, 'extensions', name, 'index.ts'), 'export default function () {}\n');
  }
  const named = paths => paths.map(path => path.split('/').at(-2)).toSorted();

  const mainChat = await extensionPaths(agentDir, { agentDir, builtIns: [], leaveOut: LEFT_OUT_OF_THE_MAIN_CHAT });
  const otherRun = await extensionPaths(agentDir, { agentDir, builtIns: [] });

  assert.deepEqual(named(mainChat), ['pi-other']);
  assert.deepEqual(named(otherRun), ['pi-cache-compact-preserved-messages', 'pi-memory', 'pi-other', 'pi-scheduler']);
});

// A Pi that stays up for every prompt it is sent and reports the model and thinking it was started with. It answers
// each prompt at once, except one that says "Hold on.", and a prompt that says "Fail." ends without a stop.
const keptPi = `
const args = process.argv.slice(1);
const flag = name => args[args.indexOf(name) + 1];
const [provider, model] = (args.includes('--model') ? flag('--model') : 'test/model').split('/');
const send = event => process.stdout.write(JSON.stringify(event) + '\\n');
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  input += chunk;
  let end;
  while ((end = input.indexOf('\\n')) >= 0) {
    const cmd = JSON.parse(input.slice(0, end));
    input = input.slice(end + 1);
    const reply = data => send({ type: 'response', id: cmd.id, command: cmd.type, success: true, data });
    if (cmd.type === 'get_state') reply({ sessionId: 'pi-kept', thinkingLevel: flag('--thinking'), model: { provider, id: model } });
    else if (cmd.type === 'get_session_stats') reply({ sessionId: 'pi-kept', cost: 0.1 });
    else if (cmd.type === 'prompt') {
      reply({ disposition: 'started' });
      if (cmd.message === 'Hold on.') continue;
      send({ type: 'message_end', message: { role: 'assistant', provider: 'test', model: 'model', timestamp: Date.now(),
        stopReason: cmd.message === 'Fail.' ? 'error' : 'stop', content: [{ type: 'text', text: 'Took: ' + cmd.message }] } });
      send({ type: 'agent_settled' });
    }
  }
});
`;

/** Every Pi process the runs start, each with the commands Hobkin sent it, in order. */
function keptPis() {
  const processes = [];
  const spawnProcess = (command, args, options) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', keptPi, '--', ...args], options);
    processes.push({ child, commands: [] });
    return child;
  };
  const startProcess = options => {
    const rpc = startRpcProcess(options);
    const { commands } = processes.at(-1);
    return Object.assign(Object.create(rpc), { request: (type, ...rest) => { commands.push(type); return rpc.request(type, ...rest); } });
  };
  return { processes, options: { spawnProcess, startProcess } };
}

// A run reads Pi's stats as often as its context meter needs them (083-context-meter), so reads in a row count as one.
const asked = commands => commands.filter((type, index) => type !== 'get_session_stats' || commands[index - 1] !== type);
const gone = child => child.exitCode !== null || child.signalCode !== null;
const ended = child => new Promise(resolve => (gone(child) ? resolve() : child.once('exit', resolve)));
const turnId = n => `f094b0ba-036c-4abc-9198-${String(n).padStart(12, '0')}`;
const durableTurn = (t, extra = {}) => {
  const input = { ...request(t), purpose: 'durable', ...extra };
  t.after(() => closeKept(input.sessionFile));
  return input;
};
const texts = events => events.filter(event => event.type === 'message_end').map(event => event.message.content[0].text);

test("a durable turn leaves its process up, and the conversation's next turn only prompts it", { timeout: 5000 }, async t => {
  const { processes, options } = keptPis();
  const input = durableTurn(t);
  const seen = [[], []];
  const first = await runHarness({ ...input, id: turnId(1), prompt: 'First.' }, { ...options, onEvent: event => seen[0].push(event), turn: { since: Date.now(), marks: {} } });
  assert.equal(first.status, 'completed');
  assert.equal(gone(processes[0].child), false, 'the process waits for the next turn');

  const second = await runHarness({ ...input, id: turnId(2), prompt: 'Second.' }, { ...options, onEvent: event => seen[1].push(event), turn: { since: Date.now(), marks: {} } });
  assert.equal(second.status, 'completed');
  assert.equal(processes.length, 1);
  assert.deepEqual(asked(processes[0].commands), ['get_state', 'get_session_stats', 'prompt', 'get_session_stats', 'prompt', 'get_session_stats']);
  assert.deepEqual([second.text, second.sessionId, second.model, second.cost.usd], ['Took: Second.', 'pi-kept', 'test/model', 0.1]);
  assert.deepEqual(Object.keys(second).toSorted(), Object.keys(first).toSorted());
  // With no process to start, the turn has no stage for one.
  assert.ok(first.performance.stages.spawned >= 0 && first.performance.stages.ready >= 0);
  assert.deepEqual(['spawned', 'ready'].filter(stage => stage in second.performance.stages), []);
  assert.ok(second.performance.stages.prompted >= 0);
  assert.deepEqual(texts(seen[0]), ['Took: First.'], "the second turn's records reach only its own handlers");
  assert.deepEqual(texts(seen[1]), ['Took: Second.']);
});

test('a durable turn started any other way closes the kept process and starts its own', { timeout: 10000 }, async t => {
  const otherCwd = mkdtempSync(join(tmpdir(), 'hobkin-harness-'));
  t.after(() => rmSync(otherCwd, { recursive: true, force: true }));
  const changes = { model: { model: 'test/other' }, effort: { effort: 'high' }, directions: { directions: 'Be thorough.' },
    extensions: { extensions: ['/fixture/b.ts'] }, environment: { env: { HOBKIN_TURN: 'b'.repeat(32) } }, folder: { cwd: otherCwd } };
  for (const [name, change] of Object.entries(changes)) {
    const { processes, options } = keptPis();
    const input = durableTurn(t, { model: 'test/model', directions: 'Be brief.', extensions: ['/fixture/a.ts'], env: { HOBKIN_TURN: 'a'.repeat(32) } });
    assert.equal((await runHarness({ ...input, id: turnId(1) }, options)).status, 'completed', name);
    const changed = await runHarness({ ...input, ...change, id: turnId(2) }, options);
    assert.equal(changed.status, 'completed', name);
    assert.equal(processes.length, 2, `a changed ${name} starts a new process`);
    assert.ok(gone(processes[0].child), `and the one kept with the old ${name} is closed`);
    assert.deepEqual(asked(processes[1].commands), ['get_state', 'get_session_stats', 'prompt', 'get_session_stats']);
  }
});

test('a kept process that is replaced says which of the things it was started with differed, by name and never by value', { timeout: 10000 }, async t => {
  const { options } = keptPis();
  const input = durableTurn(t, { model: 'test/model', directions: 'PRIVATE directions.', extensions: ['/fixture/a.ts'], env: { HOBKIN_TURN: 'a'.repeat(32) } });
  const replaced = () => readEvents(input.cwd).filter(event => event.type === 'kept_process_replaced');
  await runHarness({ ...input, id: turnId(1) }, { ...options, metricsRoot: input.cwd });
  await runHarness({ ...input, id: turnId(2) }, { ...options, metricsRoot: input.cwd });
  assert.deepEqual(replaced(), [], 'a turn that reuses the process says nothing');
  await runHarness({ ...input, id: turnId(3), effort: 'high', directions: 'PRIVATE other directions.', env: { HOBKIN_TURN: 'b'.repeat(32), HOBKIN_NEW: '1' } }, { ...options, metricsRoot: input.cwd });
  const [{ at, type, ...facts }] = replaced();
  assert.deepEqual(facts, { id: turnId(3), command: false, cwd: false, args: ['--thinking', '--append-system-prompt'], env: ['HOBKIN_NEW', 'HOBKIN_TURN'] });
  assert.doesNotMatch(JSON.stringify(facts), /PRIVATE|bbbb|aaaa|fixture/);
  await closeKept(input.sessionFile);
});

test('a kept process goes after its idle time, and past four kept the one idle longest goes', { timeout: 10000 }, async t => {
  const idle = keptPis();
  const input = durableTurn(t);
  await runHarness({ ...input, id: turnId(1) }, { ...idle.options, keepIdleMs: 50 });
  await ended(idle.processes[0].child);
  assert.equal((await runHarness({ ...input, id: turnId(2) }, idle.options)).status, 'completed');
  assert.equal(idle.processes.length, 2, 'the next turn starts a process of its own');

  const many = keptPis();
  const inputs = Array.from({ length: 5 }, () => durableTurn(t));
  for (const [n, input] of inputs.entries()) await runHarness({ ...input, id: turnId(10 + n) }, many.options);
  // The first one kept goes, and a new process for its conversation starts only once that one has exited.
  const oldGone = [];
  const watching = { ...many.options, spawnProcess: (...args) => { oldGone.push(gone(many.processes[0].child)); return many.options.spawnProcess(...args); } };
  assert.equal((await runHarness({ ...inputs[0], id: turnId(20) }, watching)).status, 'completed');
  assert.deepEqual(oldGone, [true]);
  // Keeping that one makes five again, so the one now idle longest goes.
  await ended(many.processes[1].child);
  assert.deepEqual(many.processes.map(({ child }) => gone(child)), [true, true, false, false, false, false]);
});

test('a failed or stopped turn closes its process, and one that exits between turns is replaced', { timeout: 10000 }, async t => {
  for (const ending of ['failed', 'stopped', 'forced']) {
    const { processes, options } = keptPis();
    const input = durableTurn(t);
    await runHarness({ ...input, id: turnId(1) }, options);
    const controller = new AbortController();
    const result = await runHarness({ ...input, id: turnId(2), prompt: ending === 'failed' ? 'Fail.' : 'Hold on.', signal: controller.signal }, {
      ...options,
      onControl: handle => { if (ending === 'forced') queueMicrotask(() => handle.force()); },
      onReady: () => { if (ending === 'stopped') controller.abort(); },
    });
    assert.equal(result.status, ending === 'failed' ? 'failed' : 'interrupted', ending);
    assert.equal(processes.length, 1, `the ${ending} turn ran on the kept process`);
    assert.ok(gone(processes[0].child), `and a ${ending} turn closes it`);
    assert.equal((await runHarness({ ...input, id: turnId(3) }, options)).status, 'completed');
    assert.equal(processes.length, 2);
  }

  const { processes, options } = keptPis();
  const input = durableTurn(t);
  await runHarness({ ...input, id: turnId(1) }, options);
  processes[0].child.kill('SIGKILL');
  await ended(processes[0].child);
  const replaced = await runHarness({ ...input, id: turnId(2), prompt: 'Again.' }, options);
  assert.deepEqual([replaced.status, replaced.text, processes.length], ['completed', 'Took: Again.', 2]);
});

test("Stop and Force reach only the turn in flight, and a turn never takes a process another turn holds", { timeout: 5000 }, async t => {
  const { processes, options } = keptPis();
  const input = durableTurn(t);
  const handles = [];
  const onControl = handle => handles.push(handle);
  await runHarness({ ...input, id: turnId(1) }, { ...options, onControl });
  // The first turn's handle says it is closed once that turn ends, and forcing it then reaches nothing.
  await handles[0].closed;
  handles[0].force();

  const holding = runHarness({ ...input, id: turnId(2), prompt: 'Hold on.' }, { ...options, onControl });
  await new Promise(resolve => setTimeout(resolve, 100));
  const alongside = await runHarness({ ...input, id: turnId(3), prompt: 'Meanwhile.' }, { ...options, onControl });
  assert.equal(alongside.status, 'completed');
  assert.equal(processes.length, 2, 'the held process was not handed to another turn');

  handles[1].force();
  assert.equal((await holding).status, 'interrupted');
  assert.ok(gone(processes[0].child));
  assert.equal(gone(processes[1].child), false, "Force on the second turn left the third turn's process alone");
});

test('a conversation closes its kept process on request, and other runs end theirs each time', { timeout: 5000 }, async t => {
  const durable = keptPis();
  const input = durableTurn(t);
  await runHarness({ ...input, id: turnId(1) }, durable.options);
  await closeKept(input.sessionFile);
  assert.ok(gone(durable.processes[0].child));
  await runHarness({ ...input, id: turnId(2) }, durable.options);
  assert.equal(durable.processes.length, 2);

  for (const purpose of [undefined, 'work-do']) {
    const other = keptPis();
    const job = { ...request(t), ...(purpose ? { purpose } : {}) };
    await runHarness({ ...job, id: turnId(1) }, other.options);
    assert.ok(gone(other.processes[0].child), `a ${purpose ?? 'check'} run ends its process`);
    await runHarness({ ...job, id: turnId(2) }, other.options);
    assert.equal(other.processes.length, 2);
  }
});

/** A request to start a conversation's process ahead of its turn: what a turn sends, with no words. */
const ahead = ({ prompt: _words, ...input }, n) => ({ ...input, id: turnId(n), warm: true });
const warmed = root => readEvents(root).filter(event => event.type === 'kept_process_warmed');

test("a durable conversation's process can be started ahead of its turn, which then only prompts it", { timeout: 5000 }, async t => {
  const { processes, options } = keptPis();
  const input = durableTurn(t, { model: 'test/model', directions: 'Be brief.', env: { HOBKIN_TURN: 'a'.repeat(32) } });
  const start = await runHarness(ahead(input, 1), { ...options, metricsRoot: input.cwd });
  assert.deepEqual([start.status, start.sessionId, start.model, start.text], ['warmed', 'pi-kept', 'test/model', '']);
  assert.deepEqual(processes[0].commands, ['get_state'], 'nothing is asked of the model');
  assert.equal(gone(processes[0].child), false, 'the process waits for the first turn');
  const [{ at, type, ...facts }] = warmed(input.cwd);
  assert.deepEqual(Object.keys(facts).toSorted(), ['id', 'ms']);
  assert.ok(facts.id === turnId(1) && facts.ms >= 0);

  const seen = [];
  const first = await runHarness({ ...input, id: turnId(2), prompt: 'First.' }, { ...options, onEvent: event => seen.push(event), turn: { since: Date.now(), marks: {} } });
  assert.deepEqual([first.status, first.text, processes.length], ['completed', 'Took: First.', 1]);
  assert.deepEqual(asked(processes[0].commands), ['get_state', 'get_session_stats', 'prompt', 'get_session_stats']);
  assert.deepEqual(['spawned', 'ready'].filter(stage => stage in first.performance.stages), [], 'the turn has no process start');
  assert.deepEqual(texts(seen), ['Took: First.']);

  // Asked again while one is kept with the same start, it leaves that one alone.
  assert.equal((await runHarness(ahead(input, 3), options)).status, 'warmed');
  assert.equal(processes.length, 1);
});

test('a kept process asked for again ahead of a turn is kept again, and its idle time starts over', { timeout: 5000 }, async t => {
  const { processes, options } = keptPis();
  const input = durableTurn(t);
  const idle = { ...options, keepIdleMs: 400 };
  assert.equal((await runHarness({ ...input, id: turnId(1), prompt: 'First.' }, idle)).status, 'completed');
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal((await runHarness(ahead(input, 2), idle)).status, 'warmed');
  await new Promise(resolve => setTimeout(resolve, 250));
  assert.equal(gone(processes[0].child), false, 'past its first idle time, it is still kept');
  assert.deepEqual(asked(processes[0].commands), ['get_state', 'get_session_stats', 'prompt', 'get_session_stats'], 'keeping it again asked it nothing');
  await ended(processes[0].child);
  assert.equal(processes.length, 1);
});

test('a turn that comes while its process is still starting ahead waits for it and takes it', { timeout: 5000 }, async t => {
  const { processes, options } = keptPis();
  const input = durableTurn(t);
  const starting = runHarness(ahead(input, 1), options);
  const again = runHarness(ahead(input, 2), options);
  const first = await runHarness({ ...input, id: turnId(3), prompt: 'First.' }, options);
  assert.deepEqual([first.status, first.text], ['completed', 'Took: First.']);
  assert.deepEqual([(await starting).status, (await again).status], ['warmed', 'warmed']);
  assert.equal(processes.length, 1, 'one process for the conversation, however the requests arrive');
  assert.deepEqual(asked(processes[0].commands), ['get_state', 'get_session_stats', 'prompt', 'get_session_stats']);
});

test('a process started ahead with anything else than the turn starts with is replaced, and one that fails its check is not kept', { timeout: 10000 }, async t => {
  const changed = keptPis();
  const input = durableTurn(t, { model: 'test/model' });
  assert.equal((await runHarness(ahead(input, 1), changed.options)).status, 'warmed');
  const turn = await runHarness({ ...input, id: turnId(2), effort: 'high' }, changed.options);
  assert.deepEqual([turn.status, changed.processes.length, gone(changed.processes[0].child)], ['completed', 2, true]);

  // This Pi is on another model than the one asked for.
  const wrong = keptPis();
  const other = durableTurn(t, { model: 'test/model' });
  const spawnOther = (command, args, options) => wrong.options.spawnProcess(command, args.map(arg => (arg === 'test/model' ? 'test/other' : arg)), options);
  const failed = await runHarness(ahead(other, 3), { ...wrong.options, spawnProcess: spawnOther });
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /did not retain the requested model/);
  await ended(wrong.processes[0].child);
  assert.equal((await runHarness({ ...other, id: turnId(4) }, wrong.options)).status, 'completed');
  assert.equal(wrong.processes.length, 2, 'the turn starts its own');

  // A Pi that cannot start says so, and nothing is kept.
  const missing = durableTurn(t);
  const none = await runHarness(ahead(missing, 5), { spawnProcess: (command, args, options) => spawn(join(missing.cwd, 'no-such-pi'), args, options) });
  assert.equal(none.status, 'failed');
});

test('closing a conversation stops a process that is still starting ahead, and only a durable conversation starts one', { timeout: 5000 }, async t => {
  const { processes, options } = keptPis();
  const input = durableTurn(t);
  const starting = runHarness(ahead(input, 1), options);
  await closeKept(input.sessionFile);
  assert.equal((await starting).status, 'failed');
  assert.ok(processes.every(({ child }) => gone(child)), 'nothing is left running');
  assert.equal((await runHarness({ ...input, id: turnId(2) }, options)).status, 'completed');

  const job = request(t);
  assert.throws(() => buildInvocation({ ...ahead(job, 3) }), /Only a durable conversation/);
  assert.throws(() => buildInvocation({ ...ahead(job, 3), purpose: 'work-do' }), /Only a durable conversation/);
  assert.throws(() => buildInvocation({ ...input, prompt: undefined }), /Invalid harness request/);
});

test("a tool-using run records what its first model request was made of, as hashes and sizes and never the text", { timeout: 3000 }, async t => {
  const input = { ...request(t), purpose: 'work-do' };
  const status = statusText => ({ type: 'extension_ui_request', id: 'status', method: 'setStatus', statusKey: 'hobkin/prompt', statusText });
  const first = { parts: { instructions: '0123456789ab', tools: 'ba9876543210' }, sizes: { instructions: 41250, tools: 98000, toolCount: 31 } };
  const records = [
    status(JSON.stringify({ parts: { instructions: 'You are Hobkin, PRIVATE', tools: 'x' }, sizes: { instructions: 1, tools: 1, toolCount: 1 } })),
    status(JSON.stringify(first)),
    status(JSON.stringify({ parts: { instructions: 'ffffffffffff', tools: 'eeeeeeeeeeee' }, sizes: { instructions: 1, tools: 1, toolCount: 1 } })),
    // It uses a tool, so a Work item that ran none is not sent back to work (`work-unstarted`).
    { type: 'tool_execution_end', toolCallId: 'call-1', toolName: 'read', result: { content: [] } },
    { type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Useful: Done.' }] } },
    { type: 'agent_settled' },
  ];
  const result = await runHarness(input, { metricsRoot: input.cwd, spawnProcess: fake(rpc(records.map(record => `send(${JSON.stringify(record)});`).join('\n'))) });
  assert.equal(result.status, 'completed');
  const saved = readEvents(input.cwd).filter(event => event.type === 'turn_prompt');
  assert.deepEqual(saved.map(({ at, ...facts }) => facts), [{ type: 'turn_prompt', id, ...first }]);
  assert.doesNotMatch(JSON.stringify(readEvents(input.cwd)), /PRIVATE/);
});

test('Pi harness exposes requested vs effective effort on success, runtime clamp rejection, and pre-state failure', { timeout: 3000 }, async t => {
  // 1. Confirmed requested === effective effort.
  const observed = [];
  const okInput = { ...request(t), model: 'google-ai-ultra/gemini-4-neon', effort: 'high', effortOverride: 'high' };
  const okProgram = rpc(`
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Done at high.' }] } });
    send({ type: 'agent_settled' });
  `, 'high', { provider: 'google-ai-ultra', id: 'gemini-4-neon' });
  const ok = await runHarness(okInput, { spawnProcess: fake(okProgram), onBinding: info => observed.push(info) });
  assert.equal(ok.status, 'completed');
  assert.equal(ok.requestedEffort, 'high');
  assert.equal(ok.effectiveEffort, 'high');
  assert.equal(ok.effort, 'high');
  assert.equal(ok.performance.requestedEffort, 'high');
  assert.equal(ok.performance.effort, 'high');
  assert.deepEqual(observed, [{ model: 'google-ai-ultra/gemini-4-neon', requestedEffort: 'high', effectiveEffort: 'high' }]);

  // 2. Runtime clamp mismatch (requested max, Pi reports xhigh): fails before prompt submission with honest evidence.
  let prompted = false;
  const clampedInput = { ...request(t), model: 'google-ai-ultra/gemini-4-neon', effort: 'max', effortOverride: 'max' };
  const clampedProgram = rpc(`process.exit(99);`, 'xhigh', { provider: 'google-ai-ultra', id: 'gemini-4-neon' });
  const clamped = await runHarness(clampedInput, {
    spawnProcess: fake(clampedProgram),
    onEvent: event => { if (event.type === 'agent_start') prompted = true; },
  });
  assert.equal(prompted, false, 'no prompt may be submitted when Pi clamps effort');
  assert.equal(clamped.status, 'failed');
  assert.equal(clamped.requestedEffort, 'max');
  assert.equal(clamped.effectiveEffort, 'xhigh');
  assert.equal(clamped.effort, 'xhigh');
  assert.match(clamped.error, /requested effort \(max; effective: xhigh\)/);

  // 3. Cancellation before dispatch leaves requestedEffort recorded and effectiveEffort null.
  const controller = new AbortController();
  controller.abort();
  const cancelled = await runHarness({ ...request(t), effort: 'high', signal: controller.signal });
  assert.equal(cancelled.status, 'interrupted');
  assert.equal(cancelled.requestedEffort, 'high');
  assert.equal(cancelled.effectiveEffort, null);
  assert.equal(cancelled.effort, undefined);
});

test('Pi harness redacts credentials from child stderr and extension_error records', { timeout: 5000 }, async t => {
  // 1. Secret leaked in child stderr on crash is redacted before reaching result.error.
  const crashInput = request(t);
  const crashProgram = `
    process.stderr.write('fatal: Authorization: Bearer sk-live-secret9876543210987654 token=mysecret123\\n');
    process.exit(2);
  `;
  const crashed = await runHarness(crashInput, { spawnProcess: fake(crashProgram) });
  assert.equal(crashed.status, 'failed');
  assert.equal(crashed.error.includes('sk-live-secret9876543210987654'), false, 'API key in stderr must be redacted');
  assert.equal(crashed.error.includes('mysecret123'), false, 'token= in stderr must be redacted');

  // 2. Secret leaked in extension_error is redacted before appending to result.text.
  const extInput = request(t);
  const extProgram = rpc(`
    send({ type: 'extension_error', extensionPath: 'ext.mjs', event: 'turn', error: '401 https://user:pw123@api.example.invalid/?api_key=abc999 ghp_1234567890123456789012345' });
    send({ type: 'message_end', message: { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Finished.' }] } });
    send({ type: 'agent_settled' });
  `);
  const extRes = await runHarness(extInput, { spawnProcess: fake(extProgram) });
  assert.equal(extRes.status, 'completed');
  assert.match(extRes.text, /Extension errors during this run/);
  assert.equal(extRes.text.includes('pw123'), false, 'URL password in extension_error must be redacted');
  assert.equal(extRes.text.includes('abc999'), false, 'query api_key in extension_error must be redacted');
  assert.equal(extRes.text.includes('ghp_1234567890123456789012345'), false, 'GitHub PAT in extension_error must be redacted');
});
