import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdDecompressSync } from 'node:zlib';
import test from 'node:test';
import { streamSimple } from '@earendil-works/pi-ai/compat';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { buildInvocation } from '../src/cli/harnesses.mjs';
import { isolatePiHome } from './helpers/pi-session.mjs';
import { startRpcProcess } from '../src/cli/rpc-process.mjs';
import astraPersistent, { observedBinding } from '../src/cli/astra-persistent-extension.mjs';

const astra = 'gpt-6.3-astra';
const catalogModel = provider => ({ id: astra, provider, api: `${provider}-responses`,
  baseUrl: provider === 'openai' ? 'https://api.openai.com/v1' : 'https://chatgpt.com/backend-api' });
const timing = [
  { type: 'reasoning_deadline', id: 'rd_1', deadline: '2030-01-02T00:00:00Z', reason: 'activated' },
  { type: 'current_time_reminder', id: 'tm_1', current_time: '2030-01-01T00:00:00Z' },
  { type: 'clock_call', id: 'cc_1', call_id: 'call_clock' },
  { type: 'clock_call_output', id: 'co_1', call_id: 'call_clock', output: '2030-01-01T00:00:01Z' },
];
const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque-fixture' };
const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'check', arguments: '{}', status: 'completed' };
const answer = { type: 'message', id: 'msg_1', role: 'assistant', phase: 'final_answer', status: 'completed', content: [{ type: 'output_text', text: 'Checked.' }] };

function streamed(id, output) {
  const events = [{ type: 'response.created', response: { id } }];
  for (const [output_index, item] of output.entries()) {
    events.push({ type: 'response.output_item.added', output_index, item }, { type: 'response.output_item.done', output_index, item });
  }
  events.push({ type: 'response.completed', response: { id, status: 'completed', output } });
  return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
}

// Exercise the extension path passed to Pi, the real agent loop, and both real Responses encoders/decoders.
// Override only the transport destination and credentials. No account, model request or user settings are needed.
async function conversation(t, provider) {
  const dir = mkdtempSync(join(tmpdir(), 'hobkin-astra-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  isolatePiHome(t, dir);
  const { args } = buildInvocation({ harness: 'pi', id: 'f094b0ba-036c-4abc-9198-745fd1226765', purpose: 'durable',
    model: `${provider}/${astra}`, effort: 'persistent', cwd: dir, sessionFile: join(dir, 'chat.jsonl'), prompt: 'Check.' });
  const settingsManager = SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: false } });
  const resourceLoader = new DefaultResourceLoader({ cwd: dir, agentDir: dir, settingsManager,
    noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true, noExtensions: true,
    additionalExtensionPaths: args.flatMap((flag, i) => flag === '--extension' ? [args[i + 1]] : []) });
  await resourceLoader.reload();
  assert.deepEqual(resourceLoader.getExtensions().errors, []);
  const modelRuntime = await ModelRuntime.create({ authPath: join(dir, 'auth.json'), modelsPath: null,
    modelsStorePath: join(dir, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
  modelRuntime.hasConfiguredAuth = () => true;
  modelRuntime.checkAuth = async () => ({ available: true });
  modelRuntime.streamSimple = () => { throw Error('Only loopback calls allowed'); };
  const physical = modelRuntime.getModel(provider, astra);
  const { session } = await createAgentSession({ cwd: dir, agentDir: dir, model: physical, modelRuntime, settingsManager, resourceLoader,
    sessionManager: SessionManager.inMemory(dir), tools: ['check'], customTools: [{ name: 'check', label: 'Check', description: 'Check it.',
      parameters: { type: 'object', properties: {} }, execute: async () => ({ content: [{ type: 'text', text: 'OK' }] }) }] });
  t.after(() => session.dispose());
  await session.bindExtensions({ mode: 'rpc' });
  const selected = modelRuntime.getModel(provider, args[args.indexOf('--model') + 1].split('/')[1]);
  assert.equal(selected?.api, 'pi-virtual');
  await session.setModel(selected, { persist: false });
  session.setThinkingLevel(args[args.indexOf('--thinking') + 1], { persist: false });
  const requests = [];
  const output = provider === 'openai' ? [timing[0], timing[1], reasoning, timing[2], timing[3], call] : [reasoning, call];
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
    requests.push(request.headers.get('content-encoding') === 'zstd'
      ? JSON.parse(zstdDecompressSync(await request.bytes()).toString()) : await request.json());
    return streamed(`resp_${requests.length}`, requests.length === 1 ? output : [answer]);
  } });
  t.after(() => server.stop(true));
  const claims = Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'fixture' } })).toString('base64url');
  session.agent.streamFunction = (model, context, options) => streamSimple({ ...model, baseUrl: server.url.origin }, context, {
    ...options, apiKey: provider === 'openai' ? 'sk-fixture' : `fixture.${claims}.fixture`, transport: 'sse', maxRetries: 0,
  });
  await session.prompt('Check.');
  assert.equal(session.getLastAssistantText(), 'Checked.', session.messages.at(-1)?.errorMessage);
  assert.equal(requests.length, 2);
  return { requests, output, physical, session };
}

for (const provider of ['openai', 'openai-codex']) test(`${provider} sends Persistent through a tool round trip, then returns to fixed effort`, async t => {
  const { requests, output, physical, session } = await conversation(t, provider);
  for (const request of requests) {
    assert.equal(request.model, astra);
    assert.equal(request.store, false);
    assert.ok(request.include.includes('reasoning.encrypted_content'));
    const tools = [...(request.tools ?? []), ...request.input.flatMap(item => item.type === 'additional_tools' ? item.tools : [])];
    assert.ok(tools.some(tool => tool.name === 'check'));
    assert.ok(!request.input.some(item => item.type === 'configuration_update' && item.reasoning?.effort));
    if (provider === 'openai') {
      assert.equal(request.reasoning.effort, undefined);
      assert.equal(request.reasoning.experimental.persistent.deadline, '24h');
      assert.deepEqual(request.tools.filter(tool => tool.type === 'clock'), [{ type: 'clock' }]);
    } else {
      assert.equal(request.reasoning.effort, 'disabled');
      assert.equal(request.reasoning.experimental, undefined);
      assert.ok(!tools.some(tool => tool.type === 'clock'));
      assert.match(request.input.at(-1).content, /deadline/i);
    }
  }
  const [first, second] = requests;
  assert.deepEqual(second.input.slice(0, first.input.length), first.input);
  assert.deepEqual(second.input.slice(first.input.length, first.input.length + output.length), output);
  assert.equal(second.input[first.input.length + output.length].type, 'function_call_output');
  await session.setModel(physical, { persist: false });
  session.setThinkingLevel('high', { persist: false });
  await session.prompt('Another check.');
  const fixed = requests[2];
  assert.equal(fixed.reasoning.experimental, undefined);
  assert.equal(fixed.input.filter(item => item.type === 'configuration_update').at(-1)?.reasoning.effort ?? fixed.reasoning.effort, 'high');
  assert.ok(!fixed.tools?.some(tool => tool.type === 'clock'));
  assert.ok(!fixed.input.some(item => timing.some(t => t.type === item.type) || item.content === first.input.at(-1).content && provider === 'openai-codex'));
});

test('Pi RPC loads the route before resolving --model and retains the selection', async t => {
  const cwd = mkdtempSync(join(tmpdir(), 'hobkin-astra-rpc-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const binding = { model: `openai/${astra}`, effort: 'persistent' };
  const invocation = buildInvocation({ harness: 'pi', id: 'f094b0ba-036c-4abc-9198-745fd1226765', purpose: 'durable',
    ...binding, cwd, sessionFile: join(cwd, 'chat.jsonl'), warm: true, extensions: [] });
  const child = startRpcProcess({ ...invocation, cwd, utility: false, env: { PATH: process.env.PATH, HOME: cwd,
    PI_CODING_AGENT_DIR: cwd, PI_OFFLINE: '1', PI_TELEMETRY: '0', OPENAI_API_KEY: 'sk-fixture' } });
  try {
    assert.deepEqual(observedBinding(await child.request('get_state')), binding);
    await child.request('set_model', { provider: 'openai', modelId: astra });
    assert.equal((await child.request('get_state')).model.id, astra);
    await child.request('set_model', { provider: 'openai', modelId: invocation.args.at(-1).split('/')[1] });
    assert.deepEqual(observedBinding(await child.request('get_state')), binding);
  } finally {
    child.terminate();
    await child.closed;
  }
});

test('time items remain with their issuing provider even if a live change reuses an output id', () => {
  const hooks = {}, routes = {};
  astraPersistent({ on: (name, handler) => { hooks[name] = handler; }, registerVirtualModel: model => { routes[model.provider] = model; } });
  const ctx = { modelRegistry: { find: catalogModel } };
  const send = provider => {
    routes[provider].route({ reason: 'continuation' }, ctx);
    return hooks.before_provider_request({ payload: { model: astra, input: [call] } });
  };
  const complete = (provider, activation) => {
    for (const [output_index, item] of [activation, call].entries()) {
      hooks.provider_stream_event({ provider, model: astra, data: { type: 'response.output_item.done', item, output_index } });
    }
    hooks.message_end({ message: { role: 'assistant', provider, model: astra, stopReason: 'toolUse' } });
  };
  send('openai');
  complete('openai', timing[0]);
  const codex = send('openai-codex');
  assert.ok(!codex.input.some(item => item.type === 'reasoning_deadline'));
  complete('openai-codex', { ...timing[0], id: 'different' });
  assert.deepEqual(send('openai').input, [timing[0], call]);
});

test('only completed time items are replayed, in output order, and compaction preserves activation', () => {
  const hooks = {}, routes = {};
  astraPersistent({ on: (name, handler) => { hooks[name] = handler; }, registerVirtualModel: model => { routes[model.provider] = model; } });
  const ctx = { modelRegistry: { find: catalogModel } };
  const route = reason => routes.openai.route({ reason }, ctx);
  const send = input => hooks.before_provider_request({ payload: { model: astra, input } });
  const message = { role: 'assistant', provider: 'openai', model: astra };
  const item = (output_index, item, type = 'response.output_item.done') => hooks.provider_stream_event({ provider: 'openai', model: astra, data: { type, output_index, item } });
  route('user');
  send([]);
  item(0, { ...timing[0], id: 'failed' });
  hooks.message_end({ message: { ...message, stopReason: 'error' } });
  route('retry');
  assert.deepEqual(send([]).input, []);
  item(0, { ...timing[0], id: 'draft' }, 'response.output_item.added');
  item(2, timing[1]);
  item(1, reasoning);
  item(0, timing[0]);
  item(3, call);
  hooks.message_end({ message: { ...message, stopReason: 'toolUse' } });
  route('continuation');
  assert.deepEqual(send([reasoning, call]).input, [timing[0], reasoning, timing[1], call]);
  route('retry');
  assert.deepEqual(send([call]).input, [call, timing[0]]);
  hooks.before_agent_start();
  route('user');
  assert.deepEqual(send([reasoning, call]).input, [reasoning, call]);
});

for (const provider of ['openai', 'openai-codex']) test(`${provider} retries and steering share a deadline, not a fresh day`, () => {
  const hooks = {}, routes = {};
  astraPersistent({ on: (name, handler) => { hooks[name] = handler; }, registerVirtualModel: model => { routes[model.provider] = model; } });
  const ctx = { modelRegistry: { find: catalogModel } };
  const route = reason => routes[provider].route({ reason }, ctx);
  const realNow = Date.now;
  let now = 1893456000000;
  Date.now = () => now;
  try {
    hooks.before_agent_start();
    route('user');
    const payload = { model: astra, input: [{ type: 'configuration_update', reasoning: { effort: 'max' } }], reasoning: { effort: 'max' } };
    const first = hooks.before_provider_request({ payload });
    assert.ok(!first.input.some(item => item.type === 'configuration_update'));
    now += 86400000 - 1;
    route('continuation');
    route('user'); // A steering message is another user call, but not another before_agent_start.
    route('retry');
    const next = hooks.before_provider_request({ payload });
    if (provider === 'openai-codex') {
      assert.match(next.input.at(-1).content, /Deadline: 2030-01-02T00:00:00.000Z/);
      assert.notEqual(next.input.at(-1).content, first.input.at(-1).content);
    }
    now++;
    assert.throws(() => route('continuation'), /deadline/);
    const other = provider === 'openai' ? 'openai-codex' : 'openai';
    assert.throws(() => routes[other].route({ reason: 'user' }, ctx), /deadline/);
    hooks.before_agent_start();
    assert.doesNotThrow(() => route('user'));
    ctx.modelRegistry.find = () => ({ ...catalogModel(provider), baseUrl: 'https://other.example/v1' });
    assert.throws(() => route('retry'), /Persistent needs/);
    ctx.modelRegistry.find = () => ({ ...catalogModel(provider), api: 'unsupported' });
    assert.throws(() => route('retry'), /Persistent needs/);
  } finally { Date.now = realNow; }
});
