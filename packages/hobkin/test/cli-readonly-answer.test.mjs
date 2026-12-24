import assert from 'node:assert/strict';
import { test } from 'node:test';
import { userInfo } from 'node:os';
import { readonlyAnswer } from '../src/cli/readonly-answer.mjs';

const GEMINI = 'google/gemini-4-neon';
const ULTRA = 'google-ai-ultra/gemini-4-neon';
const ASTRA = 'openai-codex/gpt-6.3-astra';
const OPUS = 'claude-opus-5-6';
const request = (overrides = {}) => ({
  engine: 'pi', model: ASTRA, effort: 'medium', system: 'Only summarize.',
  prompt: 'private\n/command @file --model other', signal: new AbortController().signal, ...overrides,
});
const claude = overrides => request({ engine: 'claude', model: OPUS, ...overrides });
const answered = model => ({ text: 'Answer', model, effort: 'medium' });
const unexpected = () => assert.fail('Unexpected provider call');
const reply = (model, changes) => ({
  role: 'assistant', provider: model.provider, model: model.id, stopReason: 'stop',
  content: [{ type: 'thinking', thinking: 'private' }, { type: 'text', text: ' Answer ' }], ...changes,
});
function pi(completeSimple, modelChanges) {
  return {
    spawn: unexpected,
    createRuntime(options) {
      return {
        getPhysicalModel: (provider, id) => ({ provider, id, reasoning: true, thinkingLevelMap: { medium: 'medium' }, ...modelChanges }),
        completeSimple: (...args) => completeSimple(...args, options),
      };
    },
  };
}

for (const model of [GEMINI, ULTRA, ASTRA]) {
  test(`${model}: one authenticated physical Pi completion, no tools or agent`, async () => {
    const turn = request({ model });
    const calls = [];
    const actual = await readonlyAnswer(turn, pi((target, context, options, setup) => {
      calls.push({ target, context, options, setup });
      return reply(target);
    }));
    assert.deepEqual(actual, answered(model));
    assert.equal(calls.length, 1);
    const [{ target, context, options, setup }] = calls;
    assert.equal(`${target.provider}/${target.id}`, model);
    assert.equal(setup.modelsPath, null);
    assert.equal(setup.allowModelNetwork, false);
    assert.equal(setup.signal, options.signal);
    assert.equal(options.signal.aborted, false);
    assert.equal(options.reasoning, 'medium');
    assert.equal(options.maxRetries, 0);
    assert.equal(options.toolChoice, 'none');
    assert.deepEqual(context, {
      systemPrompt: turn.system, tools: [], messages: [{ role: 'user', content: turn.prompt, timestamp: context.messages[0].timestamp }],
    });
  });
}

test('invalid routes, invalid text and pre-abort never start a provider', async () => {
  let calls = 0;
  const touched = () => { calls++; throw Error('private'); };
  for (const turn of [
    request({ engine: 'antigravity' }), request({ model: 'openai/gpt-6.3-astra' }), request({ effort: 'unsupported' }),
    request({ prompt: ' ' }), request({ system: '' }), request({ signal: AbortSignal.abort('private') }),
    claude({ model: 'sonnet' }), claude({ effort: 'unbounded' }), claude({ signal: AbortSignal.abort() }),
  ]) await assert.rejects(readonlyAnswer(turn, { createRuntime: touched, spawn: touched }), safeFailure);
  assert.equal(calls, 0);
});

function safeFailure(error) {
  assert.doesNotMatch(String(error), /private/);
  assert.equal(error.cause, undefined);
  return true;
}

test('Pi refuses substitutions, non-text replies and unsupported effort without retry or handoff', async () => {
  let calls = 0;
  const failures = [
    { provider: 'antigravity' }, { model: 'other' }, { responseModel: 'other' }, { providerThinkingLevel: 'low' },
    { stopReason: 'length' }, { stopReason: 'error', errorMessage: 'private' }, { content: [] },
    { content: [{ type: 'text', text: 'partial' }, { type: 'toolCall' }] },
  ];
  for (const change of failures) {
    await assert.rejects(readonlyAnswer(request(), pi(model => { calls++; return reply(model, change); })), safeFailure);
  }
  await assert.rejects(readonlyAnswer(request(), pi(() => { calls++; }, { thinkingLevelMap: { medium: null } })), safeFailure);
  await assert.rejects(readonlyAnswer(request(), pi(() => { throw Error('private'); })), safeFailure);
  assert.equal(calls, failures.length);
});

test('Pi refuses a wire model substitution even when Pi echoes the requested name', async () => {
  for (const model of [ASTRA, GEMINI]) {
    const event = model === ASTRA ? { response: { model: 'other' } } : { interaction: { model: 'other' } };
    await assert.rejects(readonlyAnswer(request({ model }), pi((target, _, options) => {
      options.onProviderStreamEvent?.(event);
      return reply(target);
    })), safeFailure);
  }
});

function records() {
  return [
    { type: 'system', subtype: 'init', tools: [], mcp_servers: [], skills: [], plugins: [] },
    { type: 'assistant', perTurnEffort: 'medium', message: { role: 'assistant', model: OPUS, content: [{ type: 'text', text: 'Answer' }] } },
    { type: 'result', subtype: 'success', is_error: false, num_turns: 1, result: 'Answer', stop_reason: 'end_turn' },
  ];
}
const lines = entries => entries.map(entry => JSON.stringify(entry)).join('\n') + '\n';
const processResult = (output, code = 0) => ({ stdout: new Blob([output]).stream(), exited: Promise.resolve(code) });

test('Claude: Opus is pinned, project and tools disabled, prompt only on stdin, output identifies actual model', async () => {
  for (const model of ['opus', OPUS]) {
    const turn = claude({ model });
    let invoked;
    const result = await readonlyAnswer(turn, {
      createRuntime: unexpected,
      spawn(options) { invoked = options; return processResult(lines(records())); },
    });
    assert.deepEqual(result, answered(OPUS));
    const { cmd, env, stdin, cwd, signal, killSignal, maxBuffer } = invoked;
    const option = flag => cmd[cmd.indexOf(flag) + 1];
    assert.equal(cmd[0], 'claude');
    assert.equal(option('--model'), OPUS);
    assert.equal(option('--effort'), 'medium');
    assert.equal(option('--tools'), '');
    assert.equal(option('--permission-mode'), 'dontAsk');
    assert.equal(option('--max-turns'), '1');
    assert.equal(JSON.parse(option('--settings')).disableAllHooks, true);
    for (const flag of ['-p', '--safe-mode', '--restricted', '--disable-slash-commands', '--no-session-persistence', '--strict-mcp-config']) {
      assert.ok(cmd.includes(flag), flag);
    }
    assert.ok(!cmd.includes('--fallback-model'));
    assert.equal(cwd, '/var/empty');
    assert.equal(signal.aborted, false);
    assert.equal(killSignal, 'SIGKILL');
    assert.ok(maxBuffer > 0 && maxBuffer <= 4 * 1024 * 1024);
    assert.equal(env.CLAUDE_CODE_NO_MODEL_FALLBACK, '1');
    assert.equal(env.CLAUDE_CODE_DISABLE_FILE_MENTIONS, '1');
    assert.equal(env.USER, userInfo().username);
    assert.equal(env.LOGNAME, userInfo().username);
    assert.equal(env.ANTHROPIC_BASE_URL, undefined);
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.doesNotMatch(cmd.join(' '), /private/);
    const [init, user] = (await stdin.text()).trim().split('\n').map(line => JSON.parse(line));
    assert.equal(init.request.systemPrompt, turn.system);
    assert.deepEqual(user.message, { role: 'user', content: turn.prompt });
  }
});

test('Claude accepts its safe-mode built-ins only, not installed plugins or impersonators', async () => {
  const [init, assistant, result] = records();
  const builtins = ['agents-md', 'privacy', 'plugin-authoring', 'flag-gate', 'flag', 'verbs']
    .map(name => ({ name: `cc-plugin-${name}`, path: 'builtin' }));
  const run = plugins => readonlyAnswer(claude(), { spawn: () => processResult(lines([{ ...init, plugins }, assistant, result])) });
  assert.deepEqual(await run(builtins), answered(OPUS));
  await assert.rejects(run([{ ...builtins[0], path: '/installed' }]), safeFailure);
  await assert.rejects(run([{ name: 'unknown', path: 'builtin' }]), safeFailure);
});

test('Claude refuses ambiguous, failed, truncated, tool-enabled and substituted results, without leaking diagnostics', async () => {
  const [init, assistant, result] = records();
  for (const bad of [
    [init, result], [init, assistant], [init, assistant, result, result],
    [init, init, assistant, result], [{ type: 'control_response', response: { subtype: 'error' } }, init, assistant, result],
    [init, { ...assistant, message: { ...assistant.message, model: 'claude-opus-5-5' } }, result],
    [init, { ...assistant, perTurnEffort: 'high' }, result], [init, assistant, { ...result, is_error: true, result: 'private' }],
    [init, assistant, { ...result, stop_reason: 'max_tokens' }], [init, assistant, { ...result, result: ' ' }],
    [{ ...init, tools: ['Write'] }, assistant, result], [{ ...init, plugins: ['private'] }, assistant, result],
    [init, { ...assistant, message: { ...assistant.message, content: [{ type: 'tool_use' }] } }, result],
  ]) await assert.rejects(readonlyAnswer(claude(), { spawn: () => processResult(lines(bad)) }), safeFailure);
  for (const spawn of [() => processResult('private'), () => processResult(lines(records()), 1), () => { throw Error('private'); }]) {
    await assert.rejects(readonlyAnswer(claude(), { spawn }), safeFailure);
  }
});

test('Claude stops on unreadable output even when the process has not exited', async () => {
  let stopped;
  const spawn = () => ({
    stdout: new ReadableStream({ start(controller) { controller.error(Error('private')); } }),
    exited: new Promise(() => {}),
    kill(signal) { stopped = signal; },
  });
  await assert.rejects(readonlyAnswer(claude(), { spawn }), safeFailure);
  assert.equal(stopped, 'SIGKILL');
});

test('deadline aborts both transports without waiting for a wall clock', async () => {
  for (const turn of [request, claude]) {
    const deadline = new AbortController();
    let stopped;
    function expire(signal) {
      deadline.abort();
      stopped = signal.aborted;
    }
    await assert.rejects(readonlyAnswer(turn(), {
      ...pi((model, _, options) => { expire(options.signal); return reply(model); }),
      spawn(options) { expire(options.signal); return processResult(lines(records())); },
      deadline: deadline.signal,
    }), { name: 'TimeoutError' });
    assert.equal(stopped, true);
  }
});

test('cancellation reaches the running provider and discards even a successful late answer', async () => {
  for (const turn of [request, claude]) {
    const controller = new AbortController();
    let stopped;
    function abort(signal) {
      controller.abort(Error('private'));
      stopped = signal.aborted;
    }
    await assert.rejects(readonlyAnswer(turn({ signal: controller.signal }), {
      ...pi((model, _, options) => { abort(options.signal); return reply(model); }),
      spawn(options) { abort(options.signal); return processResult(lines(records())); },
    }), safeFailure);
    assert.equal(stopped, true);
  }
});
