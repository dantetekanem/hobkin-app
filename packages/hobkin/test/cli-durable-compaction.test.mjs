import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
import { createAgentSession, DefaultResourceLoader, ModelRuntime, SessionManager, SettingsManager } from '@earendil-works/pi-coding-agent';
import { closeKept, namingExtensions, runHarness } from '../src/cli/harnesses.mjs';
import { readEvents } from '../src/cli/events.mjs';
import { isolatePiHome } from './helpers/pi-session.mjs';

const model = { provider: 'test', id: 'model', contextWindow: 272000 };
const settings = { enabled: true, reserveTokens: 16384, keepRecentTokens: 20000 };
const full = 268125;
const checkpoint = { summary: 'Prior work', firstKeptEntryId: 'tail', tokensBefore: full, estimatedTokensAfter: 21000 };
const truncated = { role: 'assistant', stopReason: 'length', usage: { input: 109, cacheRead: 268000, output: 16 },
  content: [{ type: 'toolCall', id: 'partial', name: 'write', arguments: {} }] };
const done = { role: 'assistant', stopReason: 'stop', content: [{ type: 'text', text: 'Done.' }] };

function fixture(t) {
  const cwd = mkdtempSync(join(tmpdir(), 'durable-compaction-'));
  const sessionFile = join(cwd, 'session.jsonl');
  t.after(async () => { await closeKept(sessionFile); rmSync(cwd, { recursive: true, force: true }); });
  return { id: 'f094b0ba-036c-4abc-9198-745fd1226765', harness: 'pi', purpose: 'durable', cwd, sessionFile,
    model: 'test/model', effort: 'medium', prompt: 'Only the new message.' };
}

test('durable Pi and its warm start leave native compaction in charge without changing ordinary jobs', async t => {
  const input = fixture(t);
  isolatePiHome(t, input.cwd);
  const name = 'pi-cache-compact-preserved-messages';
  for (const pkg of [name, 'other']) {
    const folder = join(input.cwd, 'extensions', pkg);
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(folder, 'index.ts'), 'export default function () {}');
  }
  const discover = namingExtensions(async job => job.extensions.map(path => path.split('/').at(-2)));
  assert.ok((await discover({ ...input, purpose: undefined })).includes(name));
  for (const warm of [true, false]) {
    const names = await discover({ ...input, warm });
    assert.ok(names.includes('other'));
    assert.ok(!names.includes(name));
  }
});

// The saved projection survives a process exit; a compact reply can be lost on either side of the append.
function transport({ tokens = full, state = {}, compact, replies = [done] } = {}) {
  const commands = [], prompts = [];
  const startProcess = ({ onRecord, onFail }) => {
    const closed = Promise.withResolvers();
    const child = {
      closed: closed.promise,
      terminate() { closed.resolve({ error: Error('closed') }); },
      fail(error) { child.failure = error; onFail(error); child.terminate(); },
      async request(type, data) {
        commands.push(type);
        if (type === 'get_state') return { sessionId: 'same', model, thinkingLevel: 'medium', autoCompactionEnabled: true,
          isStreaming: false, isCompacting: false, pendingMessageCount: 0, ...state };
        if (type === 'get_session_stats') return { sessionId: 'same', contextUsage: { tokens, contextWindow: model.contextWindow } };
        if (type === 'compact') {
          onRecord({ type: 'compaction_start', reason: 'manual' });
          const commit = () => { tokens = null; };
          const result = compact ? await compact(commit, child) : checkpoint;
          commit();
          onRecord({ type: 'compaction_end', reason: 'manual', result });
          return result;
        }
        assert.equal(type, 'prompt');
        prompts.push(data.message);
        onRecord({ type: 'agent_start' });
        for (const message of replies) {
          onRecord({ type: 'message_end', message });
          onRecord({ type: 'turn_end', message });
          if (child.failure) break;
        }
        if (!child.failure) onRecord({ type: 'agent_settled' });
        return { disposition: 'started' };
      },
    };
    return child;
  };
  return { commands, prompts, options: { startProcess, readCompaction: () => settings } };
}

test('a full durable session compacts before dispatch, once, including after a warm start', async t => {
  const input = fixture(t);
  const { commands, prompts, options } = transport();
  assert.equal((await runHarness({ ...input, warm: true }, options)).status, 'warmed');
  assert.deepEqual(commands, ['get_state']);
  assert.equal((await runHarness(input, options)).status, 'completed');
  assert.deepEqual(commands.filter(type => type !== 'get_state' && type !== 'get_session_stats'), ['compact', 'prompt']);
  assert.deepEqual(prompts, [input.prompt]);
});

for (const appended of [false, true]) test(`restart after interruption, checkpoint appended=${appended}`, async t => {
  const input = fixture(t);
  let interrupted = false;
  const { commands, prompts, options } = transport({ compact(commit, child) {
    if (interrupted) return checkpoint;
    interrupted = true;
    if (appended) commit();
    child.fail(Object.assign(Error('process interrupted'), { interrupted: true }));
    throw child.failure;
  } });
  assert.equal((await runHarness(input, options)).status, 'interrupted');
  assert.deepEqual(prompts, []);
  assert.equal((await runHarness({ ...input, prompt: 'New after restart.' }, options)).status, 'completed');
  assert.equal(commands.filter(type => type === 'compact').length, appended ? 1 : 2);
  assert.deepEqual(prompts, ['New after restart.']);
});

test('unconfirmed, ineffective or refused compaction never submits the prompt or retries in place', async t => {
  for (const compact of [() => undefined, () => ({ ...checkpoint, summary: {} }), () => ({ ...checkpoint, estimatedTokensAfter: full }),
    () => { throw Error('private provider error'); }]) {
    const { options, commands, prompts } = transport({ compact });
    const result = await runHarness(fixture(t), options);
    assert.equal(result.status, 'failed');
    assert.match(result.error, /compact/i);
    assert.doesNotMatch(result.error, /private/);
    assert.deepEqual(prompts, []);
    assert.equal(commands.filter(type => type === 'compact').length, 1);
  }
});

test('cancellation at checkpoint commit prevents dispatch even if the reply arrives', async t => {
  const controller = new AbortController();
  const { options, prompts } = transport({ compact(commit) { commit(); controller.abort(); return checkpoint; } });
  const result = await runHarness({ ...fixture(t), signal: controller.signal }, options);
  assert.equal(result.status, 'interrupted');
  assert.deepEqual(prompts, []);
});

test('already busy Pi is never manually compacted or prompted over', async t => {
  for (const state of [{ isStreaming: true }, { isCompacting: true }, { pendingMessageCount: 1 }]) {
    const { options, commands, prompts } = transport({ state });
    assert.equal((await runHarness(fixture(t), options)).status, 'failed');
    assert.ok(!commands.includes('compact'));
    assert.deepEqual(prompts, []);
  }
});

test('healthy, already compacted, opted-out and non-durable sessions skip manual recovery', async t => {
  for (const params of [{ tokens: 1000 }, { tokens: 255616 }, { tokens: null }, { state: { autoCompactionEnabled: false } }, { job: true }]) {
    const input = fixture(t);
    const { options, commands } = transport(params);
    if (params.job) input.purpose = undefined;
    assert.equal((await runHarness(input, options)).status, 'completed');
    assert.ok(!commands.includes('compact'));
    assert.equal(commands.filter(type => type === 'get_session_stats').length, 3);
  }
});

test('real Pi reopens cache-heavy history, appends a checkpoint and recovers a refused tool batch without executing it', async t => {
  const input = fixture(t);
  const { cwd } = input;
  isolatePiHome(t, cwd);
  const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  const physical = { ...model, api: 'openai-completions', baseUrl: 'https://invalid.test', name: 'Fixture', reasoning: false,
    input: ['text'], maxTokens: 2048, cost };
  const assistant = (reply, cacheRead = 0) => ({ ...reply, api: physical.api, provider: model.provider, model: model.id,
    timestamp: Date.now(), usage: { input: 109, output: 16, cacheRead, cacheWrite: 0, totalTokens: cacheRead + 125, cost: { ...cost, total: 0 } } });
  const original = SessionManager.create(cwd, cwd);
  original.appendMessage({ role: 'user', content: 'Old request', timestamp: Date.now() });
  original.appendMessage(assistant(done));
  original.appendMessage({ role: 'user', content: 'Earlier work. '.repeat(8000), timestamp: Date.now() });
  original.appendMessage(assistant({ role: 'assistant', stopReason: 'length', content: [] }, 268000));
  input.sessionFile = original.getSessionFile();
  const before = original.getEntries();
  const sessionManager = SessionManager.open(input.sessionFile);
  const settingsManager = SettingsManager.inMemory({ compaction: settings, retry: { enabled: false } });
  const resourceLoader = new DefaultResourceLoader({ cwd, agentDir: cwd, settingsManager, noExtensions: true,
    noSkills: true, noPromptTemplates: true, noThemes: true, noContextFiles: true });
  await resourceLoader.reload();
  const modelRuntime = await ModelRuntime.create({ authPath: join(cwd, 'auth.json'), modelsPath: null,
    modelsStorePath: join(cwd, 'models.json'), allowModelNetwork: false, refreshOnCreate: false });
  modelRuntime.getModel = () => physical;
  modelRuntime.checkAuth = async () => ({ available: true });
  const { session } = await createAgentSession({ cwd, agentDir: cwd, model: physical, modelRuntime, sessionManager, settingsManager, resourceLoader });
  t.after(() => session.dispose());
  await session.bindExtensions({});
  const events = [];
  session.subscribe(event => events.push(event));
  const calls = [];
  session.agent.streamFunction = (_, context) => {
    const stream = createAssistantMessageEventStream();
    const summary = context.messages.some(m => m.role === 'user' && JSON.stringify(m.content).includes('<conversation>'));
    const partial = !summary && !calls.includes('reply');
    calls.push(summary ? 'summary' : 'reply');
    const message = partial ? assistant(truncated, 268000) : assistant(done);
    queueMicrotask(() => { stream.push({ type: 'done', reason: message.stopReason, message }); stream.end(); });
    return stream;
  };
  assert.equal(session.getSessionStats().contextUsage.tokens, full);
  const result = await session.compact();
  assert.ok(result.estimatedTokensAfter < full * 0.95);
  assert.equal(session.getSessionStats().contextUsage.tokens, null);
  // Leave enough new material for Pi to move the keep-recent boundary again in this run.
  await session.prompt(input.prompt.repeat(4000));
  const saved = SessionManager.open(input.sessionFile).getEntries();
  assert.deepEqual(saved.slice(0, before.length), before);
  assert.equal(saved.filter(e => e.type === 'compaction').length, 2);
  assert.equal(saved.slice(before.length).filter(e => e.message?.role === 'user').length, 1);
  assert.equal(saved.filter(e => e.message?.toolCallId === 'partial' && e.message.isError).length, 1);
  assert.deepEqual(events.filter(e => e.type === 'compaction_start').map(e => e.reason), ['manual', 'threshold']);
  assert.equal(events.filter(e => e.type === 'turn_end' && e.message.stopReason === 'length').length, 1);
  assert.equal(calls.filter(kind => kind === 'reply').length, 2);
  assert.equal(saved.at(-1).message.stopReason, 'stop');
});

// Real durable RPC child, isolated local provider. Its first summary stream drops after the
// tool, with a user message in flight. Neither the message nor the tool should replay.
for (const recover of [true, false]) test(`a stalled summary takes one retry, delivers steering and logs only facts; recovery=${recover}`, { timeout: 15000 }, async t => {
  const input = fixture(t);
  const { cwd } = input;
  // A completed earlier exchange plus the new tool turn makes Pi prepare two spans.
  const history = SessionManager.create(cwd, cwd);
  history.setSessionFile(input.sessionFile);
  history.appendMessage({ role: 'user', content: 'Previous request.', timestamp: Date.now() });
  history.appendMessage({ ...done, api: 'openai-codex-responses', provider: 'openai-codex', model: 'local', timestamp: Date.now(),
    usage: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 11, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
  const extension = join(cwd, 'provider.mjs');
  const agentDir = join(cwd, 'agent');
  mkdirSync(agentDir);
  writeFileSync(join(agentDir, 'settings.json'), JSON.stringify({ compaction: { keepRecentTokens: 1 }, retry: { baseDelayMs: 1 } }));
  writeFileSync(join(cwd, 'sample.txt'), 'Fixture data.');
  writeFileSync(extension, `
    import { createAssistantMessageEventStream } from '@earendil-works/pi-ai';
    export default function(pi) {
      let replies = 0, summaries = 0, split;
      pi.on('session_before_compact', ({ preparation }) => {
        split = preparation.isSplitTurn && preparation.messagesToSummarize.length && preparation.turnPrefixMessages.length;
      });
      const steering = Promise.withResolvers();
      pi.on('input', event => { if (event.text === 'Correction') steering.resolve(); });
      pi.registerProvider('openai-codex', {
        api: 'openai-codex-responses', apiKey: 'fixture', baseUrl: 'http://127.0.0.1:1',
        models: [{ id: 'local', name: 'Local', reasoning: false, input: ['text'],
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 272000, maxTokens: 4096 }],
        streamSimple(model, context, options) {
          const stream = createAssistantMessageEventStream();
          const summary = options.cacheRetention === 'none';
          if (summary) {
            const request = JSON.stringify(context.messages);
            if (!split || !request.includes('Previous request.')) throw Error('Missing split history');
            if (!request.includes('Only the new message.')) throw Error('Missing current request');
            summaries++;
            options.onProviderStreamEvent({ type: 'response.output_text.delta' }, model);
          } else replies++;
          const fail = summary && (!${recover} || options.transport !== 'sse');
          const tool = !summary && replies <= 2;
          const part = tool ? { type: 'toolCall', id: 'call-' + replies, name: 'read', arguments: { path: 'sample.txt' } }
            : { type: 'text', text: summary ? 'Private checkpoint' : replies + ':' + summaries };
          const tokens = tool && replies === 1 ? 256173 : tool && !${recover} ? 258350 : 100;
          const message = { role: 'assistant', api: model.api, provider: model.provider, model: model.id,
            timestamp: Date.now(), content: [part], stopReason: fail ? 'error' : tool ? 'toolUse' : 'stop',
            ...(fail && { errorMessage: 'WebSocket idle timeout: private provider payload' }),
            usage: { input: tokens - 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: tokens,
              cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } };
          const finish = () => {
            stream.push(fail ? { type: 'error', reason: 'error', error: message } : { type: 'done', reason: message.stopReason, message });
            stream.end();
          };
          if (summary && summaries === 1) steering.promise.then(finish); else finish();
          return stream;
        },
      });
    }`);
  const ready = Promise.withResolvers();
  const indicator = [];
  let queued;
  const result = await runHarness({ ...input, model: 'openai-codex/local', effort: 'off', extensions: [extension],
    signal: AbortSignal.timeout(12000), env: { HOME: cwd, PI_CODING_AGENT_DIR: agentDir, TMPDIR: cwd } }, {
    metricsRoot: cwd, onReady: ready.resolve,
    onEvent(event) {
      if (event.type === 'compaction_start') queued ??= ready.promise.then(send => send('Correction'));
      if (event.type === 'hobkin_context' && Boolean(event.context.compacting) !== indicator.at(-1)) indicator.push(Boolean(event.context.compacting));
    },
  });
  assert.equal(result.status, 'completed', result.error);
  assert.equal((await queued).disposition, 'queued');
  assert.equal(result.text, '3:2');
  assert.deepEqual(indicator, [false, true, false]);
  const entries = SessionManager.open(input.sessionFile).getEntries();
  assert.equal(entries.filter(e => e.type === 'compaction').length, recover ? 1 : 0);
  assert.deepEqual(entries.filter(e => e.message?.role === 'toolResult').map(e => e.message.toolCallId), ['call-1', 'call-2']);
  assert.equal(entries.filter(e => e.message?.role === 'user' && JSON.stringify(e.message.content).includes('Correction')).length, 1);
  const log = readEvents(cwd).filter(e => e.type.startsWith('durable_compaction_'));
  assert.deepEqual(log.map(e => e.type), ['durable_compaction_started', 'durable_compaction_retry', 'durable_compaction_finished']);
  assert.ok(log.every(e => e.id === input.id && e.reason === 'threshold' && e.attempt === 1));
  assert.equal(log[1].cause, 'timeout');
  assert.equal(log[2].status, recover ? 'completed' : 'failed');
  if (!recover) assert.equal(log[2].cause, 'timeout');
  assert.ok(log[2].ms >= 0);
  assert.doesNotMatch(JSON.stringify(log), /private|sample|payload|only the new/i);
});

test('one truncated tool batch can recover naturally, two in succession stop without replay', async t => {
  for (const repeat of [false, true]) {
    const input = fixture(t);
    const { options, prompts, commands } = transport({ tokens: 1000, replies: repeat ? [truncated, truncated, done] : [truncated, done] });
    const result = await runHarness(input, options);
    assert.equal(result.status, repeat ? 'failed' : 'completed');
    if (repeat) assert.match(result.error, /truncated/i);
    assert.deepEqual(prompts, [input.prompt]);
    assert.ok(!commands.includes('compact'));
  }
});
