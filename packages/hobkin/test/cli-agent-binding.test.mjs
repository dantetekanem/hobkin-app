import { removeAfterTests } from './helpers/fixture-home.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { atomicJson, initialize } from '../src/cli/config.mjs';
import { HobkinApplication } from '../src/cli/application.mjs';
import { buildInvocation, closeKept, runHarness } from '../src/cli/harnesses.mjs';
import { HobkinRuntime } from '../src/cli/runtime.mjs';
import { fakePi } from './helpers/pi-session.mjs';

const tick = () => new Promise(resolve => setImmediate(resolve));
async function until(check, ms = 5000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw Error('Timed out waiting.');
    await wait(5);
  }
}
const folder = t => {
  const path = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-binding-')));
  removeAfterTests(path);
  return path;
};

/** A Pi process in memory: it holds a model and a thinking level, takes Pi's setters, and runs a prompt until `finish`. */
function memoryPi(virtualId) {
  const pi = { held: { provider: 'test', id: 'model' }, level: 'medium', sent: [] };
  pi.startProcess = ({ onRecord }) => {
    const closed = Promise.withResolvers();
    pi.finish = (text, errorMessage) => {
      onRecord({ type: 'message_end', message: { role: 'assistant', stopReason: errorMessage ? 'error' : 'stop', errorMessage, content: [{ type: 'text', text }] } });
      onRecord({ type: 'agent_settled' });
    };
    pi.child = {
      failure: null,
      exited: false,
      closed: closed.promise,
      request(type, data = {}) {
        pi.sent.push(type);
        if (type === 'get_state') return Promise.resolve({ sessionId: 'pi-job', model: { ...pi.held }, thinkingLevel: pi.level });
        if (type === 'set_model') {
          pi.held = { provider: data.provider, id: data.modelId };
          if (data.modelId === virtualId) Object.assign(pi.held, { api: 'pi-virtual' });
          return Promise.resolve(pi.held);
        }
        if (type === 'set_thinking_level') { pi.level = data.level; return Promise.resolve(); }
        if (type === 'prompt') return Promise.resolve({ disposition: 'started' });
        if (type === 'get_session_stats') return Promise.resolve({ sessionId: 'pi-job', cost: 0 });
        return Promise.reject(Error(`Unknown command: ${type}`));
      },
      send() {},
      terminate() { pi.child.exited = true; closed.resolve({}); },
      force() { pi.child.exited = true; closed.resolve({}); },
    };
    return pi.child;
  };
  return pi;
}

function job(t, extra = {}) {
  const cwd = folder(t);
  return { id: 'f094b0ba-036c-4abc-9198-745fd1226765', harness: 'pi', cwd, model: 'test/model', effort: 'medium',
    prompt: 'Read the logs.', sessionFile: join(cwd, 'job.jsonl'), ...extra };
}

test("a working agent's process takes only what changed, and answers with what Pi holds", async t => {
  const pi = memoryPi();
  let handle;
  const run = runHarness(job(t), { startProcess: pi.startProcess, onControl: control => { handle = control; } });
  await until(() => pi.sent.includes('prompt'));
  pi.sent.length = 0;

  assert.deepEqual(await handle.changeBinding({ effort: 'high' }), { model: 'test/model', effort: 'high' });
  assert.deepEqual(pi.sent, ['set_thinking_level', 'get_state'], 'only the level was sent');
  pi.sent.length = 0;
  assert.deepEqual(await handle.changeBinding({ model: 'test/other' }), { model: 'test/other', effort: 'high' });
  assert.deepEqual(pi.sent, ['set_model', 'get_state']);
  pi.sent.length = 0;

  await assert.rejects(handle.changeBinding({ model: 'other' }), /provider\/model/);
  await assert.rejects(handle.changeBinding({ effort: 'extreme' }), /thinking level is one of/);
  await assert.rejects(handle.changeBinding({}), /model, a thinking level or both/);
  assert.deepEqual(pi.sent, [], 'a refused change reaches nothing');

  pi.finish('Done.');
  assert.equal((await run).status, 'completed');
});

test("a durable turn's handle changes its process only while the turn runs", async t => {
  const pi = memoryPi();
  const input = job(t, { purpose: 'durable' });
  t.after(() => closeKept(input.sessionFile));
  let handle;
  const run = runHarness(input, { startProcess: pi.startProcess, onControl: control => { handle = control; } });
  await until(() => pi.sent.includes('prompt'));
  assert.deepEqual(await handle.changeBinding({ effort: 'low' }), { model: 'test/model', effort: 'low' });
  pi.finish('Done.');
  assert.equal((await run).status, 'completed');
  pi.sent.length = 0;
  await assert.rejects(handle.changeBinding({ effort: 'high' }), /turn has ended/);
  assert.deepEqual(pi.sent, [], 'the process kept for the next turn is not touched');
});

test('a durable Astra turn verifies the Pi route before dispatch and switches either way without sending an unknown thinking level', async t => {
  const model = 'openai-codex/gpt-6.3-astra';
  const input = job(t, { purpose: 'durable', model, effort: 'persistent' });
  t.after(() => closeKept(input.sessionFile));
  const { args } = buildInvocation(input);
  const virtualId = args[args.indexOf('--model') + 1].split('/')[1];
  const level = args[args.indexOf('--thinking') + 1];
  assert.notEqual(level, 'persistent');
  assert.notEqual(virtualId, 'gpt-6.3-astra');
  assert.throws(() => buildInvocation({ ...input, model: 'other/gpt-6.3-astra' }), /Astra/);
  assert.throws(() => buildInvocation({ ...input, purpose: undefined }), /effort|durable/);
  assert.throws(() => buildInvocation({ ...input, launcher: { command: ['other-pi'] } }), /local durable/);

  const pi = memoryPi(virtualId);
  pi.held = { provider: 'openai-codex', id: 'gpt-6.3-astra' };
  pi.level = level;
  const refused = await runHarness(input, { startProcess: pi.startProcess });
  assert.equal(refused.status, 'failed');
  assert.equal(pi.sent.includes('prompt'), false);

  pi.held = { provider: 'openai-codex', id: virtualId, api: 'pi-virtual' };
  const warmed = await runHarness({ ...input, warm: true }, { startProcess: pi.startProcess });
  assert.deepEqual([warmed.status, warmed.model, warmed.effectiveEffort], ['warmed', model, 'persistent']);
  let handle, observed;
  const run = runHarness(input, { startProcess: pi.startProcess, onControl: control => { handle = control; }, onBinding: binding => { observed = binding; } });
  await until(() => pi.sent.includes('prompt'));
  assert.deepEqual(observed, { model, requestedEffort: 'persistent', effectiveEffort: 'persistent' });
  assert.deepEqual(await handle.changeBinding({ effort: 'high' }), { model, effort: 'high' });
  assert.equal(pi.held.id, 'gpt-6.3-astra');
  assert.deepEqual(await handle.changeBinding({ effort: 'persistent' }), { model, effort: 'persistent' });
  assert.deepEqual([pi.held.id, pi.level], [virtualId, level]);
  pi.finish('Done.');
  assert.equal((await run).effectiveEffort, 'persistent');
  await assert.rejects(handle.changeBinding({ effort: 'high' }), /turn has ended/);
});

test('Astra failures explain expiry and rejected modes without leaking provider detail or retrying at a fixed level', async t => {
  for (const [error, explanation] of [['Response incomplete: reasoning_deadline_exceeded', /24-hour deadline/],
    ["Unsupported value: 'disabled' for reasoning.effort", /Persistent.*fixed/i], ['Unknown parameter: reasoning.experimental', /Persistent.*fixed/i]]) {
    const input = job(t, { purpose: 'durable', model: 'openai-codex/gpt-6.3-astra', effort: 'persistent' });
    const { args } = buildInvocation(input);
    const pi = memoryPi();
    pi.held = { provider: 'openai-codex', id: args.at(-1).split('/')[1], api: 'pi-virtual' };
    pi.level = args[args.indexOf('--thinking') + 1];
    const run = runHarness(input, { startProcess: pi.startProcess });
    await until(() => pi.sent.includes('prompt'));
    pi.finish('', `${error}: PRIVATE`);
    const failed = await run;
    assert.equal(failed.status, 'failed');
    assert.match(failed.error, explanation);
    assert.doesNotMatch(failed.error, /PRIVATE/);
    assert.equal(pi.sent.filter(type => type === 'prompt').length, 1);
  }
});

/** A runtime whose state is a plain object, with one background run whose process takes changes as Pi would. */
function runtimeFixture(t) {
  const root = folder(t);
  const state = { runs: {} };
  const runtime = new HobkinRuntime(root, { main: { cwd: root } }, {});
  runtime.state = async () => structuredClone(state);
  runtime.change = async change => change(state);
  const asked = [];
  const closed = Promise.withResolvers();
  const transport = {
    closed: closed.promise, force() {}, terminate() {},
    changeBinding: async change => { asked.push(change); return { model: change.model ?? 'test/model', effort: change.effort ?? null }; },
  };
  const gate = Promise.withResolvers();
  t.after(() => { gate.resolve({ status: 'completed', text: 'Done.', cost: null }); closed.resolve({}); });
  const harnessId = '11111111-1111-4111-8111-111111111111';
  const start = (id = 'check-1', kind = 'background') => runtime.dispatch({ id, kind, title: 'Check', harness: 'pi', model: 'test/model', effort: 'medium', harnessId }, async () => {
    if (kind !== 'main') runtime.bindHarness(id, harnessId, transport);
    return gate.promise;
  });
  return { runtime, state, asked, transport, closed, gate, start };
}

test("a working agent's run changes and records what Pi holds, leaving what Pi did not say", async t => {
  const h = runtimeFixture(t);
  const work = h.start();
  await until(() => h.runtime.active.get('check-1')?.transport);

  assert.deepEqual(await h.runtime.changeRun('check-1', { model: 'test/other' }), { model: 'test/other', effort: 'medium' });
  assert.deepEqual(h.asked, [{ model: 'test/other' }]);
  assert.deepEqual([h.state.runs['check-1'].model, h.state.runs['check-1'].effort], ['test/other', 'medium']);

  h.gate.resolve({ status: 'completed', text: 'Done.', cost: null });
  await work;
  await assert.rejects(h.runtime.changeRun('check-1', { effort: 'high' }), /not working/);
  assert.equal(h.asked.length, 1);
});

test('every run that is not working changes nothing', async t => {
  const h = runtimeFixture(t);
  await assert.rejects(h.runtime.changeRun('nobody', { effort: 'high' }), /not working/);

  const admission = Promise.withResolvers();
  const admit = h.runtime.admit.bind(h.runtime);
  h.runtime.admit = async request => { await admission.promise; return admit(request); };
  const work = h.start();
  await tick();
  await assert.rejects(h.runtime.changeRun('check-1', { effort: 'high' }), /not started yet/);
  admission.resolve();
  await until(() => h.runtime.active.get('check-1')?.transport);
  h.closed.resolve({});
  await until(() => h.runtime.active.get('check-1')?.transportClosed);
  await assert.rejects(h.runtime.changeRun('check-1', { effort: 'high' }), /process has closed/);
  h.gate.resolve({ status: 'completed', text: 'Done.', cost: null });
  await work;

  const main = new HobkinRuntime(folder(t), { main: { cwd: '/' } }, {});
  const state = { runs: {} };
  main.state = async () => structuredClone(state);
  main.change = async change => change(state);
  const held = Promise.withResolvers();
  t.after(() => held.resolve({ status: 'completed', text: '', cost: null }));
  void main.dispatch({ id: 'conversation', kind: 'main', title: 'Conversation' }, () => held.promise);
  await until(() => main.active.get('conversation')?.admitted);
  await assert.rejects(main.changeRun('conversation', { effort: 'high' }), /own conversation/);
  assert.deepEqual(h.asked, []);
});

/** hobkin with durable hobkins whose turns run in a stand-in that hands the runtime a process handle, as the real one does. */
async function hobkinsFixture(t, tierModel) {
  const root = folder(t);
  const config = initialize(root, { cwd: root, now: '2026-01-01T00:00:00Z' });
  config.main.model = 'fixture/local';
  if (tierModel) config.tiers = { mid: { model: tierModel, effort: 'high' } };
  atomicJson(join(root, 'config.json'), config);
  const project = join(root, 'project');
  mkdirSync(project);
  const calls = [];
  const asked = [];
  const runHarness = async (request, options) => {
    if (request.purpose !== 'durable' || request.warm) return { status: 'completed', text: request.prompt ?? '', cost: null };
    const call = { request, end: Promise.withResolvers(), took: true };
    calls.push(call);
    const closed = Promise.withResolvers();
    options?.onControl?.({ closed: closed.promise, force() {}, terminate() {},
      changeBinding: async change => {
        if (!call.took) throw Error('Its turn has ended.');
        asked.push(change);
        return { model: change.model ?? request.model, effort: change.effort ?? request.effort };
      } });
    request.signal?.addEventListener('abort', () => call.end.resolve({ status: 'interrupted', text: '', cost: null }), { once: true });
    const result = await call.end.promise;
    closed.resolve({});
    return result;
  };
  const app = await HobkinApplication.open(root, { createMain: fakePi(root).createMain, intervalMs: 60000, runHarness });
  t.after(() => app.close());
  return { root, project, app, calls, asked };
}
const engineOf = async (app, id) => (await app.hobkins.read(id)).hobkin.engine;

test('a waiting hobkin saves the change, and its next turn starts with it', async t => {
  const h = await hobkinsFixture(t);
  const { id } = await h.app.hobkins.start({ cwd: h.project, engine: { kind: 'pi', model: 'test/model', effort: 'medium' } });
  assert.deepEqual(await h.app.hobkins.changeEngine(id, { effort: 'high' }), { engine: { kind: 'pi', model: 'test/model', effort: 'high' }, turn: null });
  assert.deepEqual(await engineOf(h.app, id), { kind: 'pi', model: 'test/model', effort: 'high' });

  await h.app.hobkins.say(id, { text: 'Go.' });
  const call = await until(() => h.calls[0]);
  assert.deepEqual([call.request.model, call.request.effort], ['test/model', 'high']);
  call.end.resolve({ status: 'completed', text: 'Done.', cost: null });

  // A tier becomes the Pi model it is on, with the new level.
  const tier = await h.app.hobkins.start({ cwd: h.project, engine: { kind: 'tier', tier: 'mid' } });
  assert.deepEqual((await h.app.hobkins.changeEngine(tier.id, { effort: 'low' })).engine, { kind: 'pi', model: 'fixture/local', effort: 'low' });
  assert.deepEqual(h.asked, [], 'no turn was running to take it');
});

test('persistent belongs to one Astra conversation, not a tier, another provider or a different model', async t => {
  const h = await hobkinsFixture(t);
  const engine = { kind: 'pi', model: 'openai/gpt-6.3-astra', effort: 'persistent' };
  const { id } = await h.app.hobkins.start({ cwd: h.project, engine });
  assert.deepEqual(await engineOf(h.app, id), engine);
  await h.app.hobkins.say(id, { text: 'Go.' });
  const call = await until(() => h.calls[0]);
  assert.equal(call.request.effort, 'persistent');
  await h.app.hobkins.changeEngine(id, { effort: 'max' });
  assert.deepEqual((await h.app.hobkins.changeEngine(id, { effort: 'persistent' })).engine, engine);
  call.end.resolve({ status: 'completed', text: 'Done.', cost: null });
  for (const model of ['openai/gpt-6.2-astra', 'other/gpt-6.3-astra', 'openai/gpt-6.3-astra-test']) {
    await assert.rejects(h.app.hobkins.start({ cwd: h.project, engine: { ...engine, model } }), /Astra/);
  }
  await assert.rejects(h.app.hobkins.start({ cwd: h.project, engine: { kind: 'tier', tier: 'mid', effort: 'persistent' } }), /thinking level/);
  await assert.rejects(h.app.hobkins.startOnCompute({ cwd: h.project, engine, machine: 'remote' }), /local Astra chat/);
  await assert.rejects(h.app.hobkins.start({ cwd: h.project, engine, mode: 'autoresearch' }), /local Astra chat/);
  await assert.rejects(h.app.hobkins.start({ cwd: h.project, engine, origin: 'dream' }), /local Astra chat/);
  const ordinary = await h.app.hobkins.start({ cwd: h.project, engine: { ...engine, model: 'other/test', effort: 'high' } });
  await assert.rejects(h.app.hobkins.changeEngine(ordinary.id, { effort: 'persistent' }), /Astra/);
  assert.equal((await engineOf(h.app, ordinary.id)).effort, 'high');
});

test('a chat on an Astra tier can opt in without changing that tier for the next chat', async t => {
  const model = 'openai-codex/gpt-6.3-astra';
  const h = await hobkinsFixture(t, model);
  const start = () => h.app.hobkins.start({ cwd: h.project, engine: { kind: 'tier', tier: 'mid' } });
  const { id } = await start();
  const changed = await h.app.hobkins.changeEngine(id, { effort: 'persistent' });
  assert.deepEqual(changed.engine, { kind: 'pi', model, effort: 'persistent' });
  const other = await start();
  const binding = h.app.hobkins.binding(await engineOf(h.app, other.id));
  assert.equal(binding.model, model);
  assert.notEqual(binding.effort, 'persistent');
});

test("a working hobkin's turn takes only what changed, and keeps the change for later turns", async t => {
  const h = await hobkinsFixture(t);
  const { id, run } = await h.app.hobkins.start({ text: 'Review it.', cwd: h.project, engine: { kind: 'pi', model: 'test/model', effort: 'medium' } });
  const call = await until(() => h.calls[0]);
  await until(() => h.app.runtime.active.get(run)?.transport);

  const changed = await h.app.hobkins.changeEngine(id, { model: 'test/other', effort: 'medium' });
  assert.deepEqual(changed, { engine: { kind: 'pi', model: 'test/other', effort: 'medium' }, turn: { run, took: true, model: 'test/other', effort: 'medium' } });
  assert.deepEqual(h.asked, [{ model: 'test/other' }], 'the level it already had was not passed');
  assert.equal((await h.app.runtime.state()).runs[run].model, 'test/other');

  // The turn ends while the next change is on its way: it is kept for the next turn, and says why the turn did not take it.
  call.took = false;
  const late = await h.app.hobkins.changeEngine(id, { effort: 'high' });
  assert.deepEqual(late.engine, { kind: 'pi', model: 'test/other', effort: 'high' });
  assert.deepEqual([late.turn.run, late.turn.took], [run, false]);
  assert.match(late.turn.reason, /turn has ended/);
  call.end.resolve({ status: 'completed', text: 'Done.', cost: null });
  await until(async () => (await h.app.hobkins.read(id)).hobkin.state === 'waiting');
  await h.app.hobkins.say(id, { text: 'Again.' });
  const next = await until(() => h.calls[1]);
  assert.deepEqual([next.request.model, next.request.effort], ['test/other', 'high']);
  next.end.resolve({ status: 'completed', text: 'Done.', cost: null });
});

test('a hobkin on Claude Code saves a Claude model and level, and its turn in flight takes them', async t => {
  const h = await hobkinsFixture(t);
  const claude = await h.app.hobkins.start({ cwd: h.project, engine: { kind: 'claude' } });
  assert.deepEqual(await h.app.hobkins.changeEngine(claude.id, { effort: 'high' }), { engine: { kind: 'claude', effort: 'high' }, turn: null });
  assert.deepEqual(await h.app.hobkins.changeEngine(claude.id, { model: 'opus' }), { engine: { kind: 'claude', model: 'opus', effort: 'high' }, turn: null });
  // Only Claude Code's own words: a Pi model or a level Claude Code has not saves nothing.
  await assert.rejects(h.app.hobkins.changeEngine(claude.id, { model: 'anthropic/claude-opus' }), /Claude Code model is one of/);
  await assert.rejects(h.app.hobkins.changeEngine(claude.id, { effort: 'minimal' }), /Claude Code thinking level is one of/);
  await assert.rejects(h.app.hobkins.changeEngine(claude.id, {}), /model, a thinking level or both/);
  assert.deepEqual(await engineOf(h.app, claude.id), { kind: 'claude', model: 'opus', effort: 'high' });

  // Its next turn starts with them, and the turn in flight takes only what changed.
  const { run } = await h.app.hobkins.say(claude.id, { text: 'Go.' });
  const call = await until(() => h.calls[0]);
  assert.deepEqual(call.request.claude, { model: 'opus', effort: 'high' });
  await until(() => h.app.runtime.active.get(run)?.transport);
  const changed = await h.app.hobkins.changeEngine(claude.id, { model: 'sonnet', effort: 'high' });
  assert.deepEqual(changed.engine, { kind: 'claude', model: 'sonnet', effort: 'high' });
  assert.deepEqual([changed.turn.run, changed.turn.took], [run, true]);
  assert.deepEqual(h.asked, [{ model: 'sonnet' }], 'the level it already had was not passed');

  // Claude Code's own default level is the settings', so the turn in flight is not asked to take it.
  const unset = await h.app.hobkins.changeEngine(claude.id, { effort: 'default' });
  assert.deepEqual(unset.engine, { kind: 'claude', model: 'sonnet', effort: 'default' });
  assert.deepEqual(h.asked, [{ model: 'sonnet' }]);
  call.end.resolve({ status: 'completed', text: 'Done.', cost: null });
  await until(async () => (await h.app.hobkins.read(claude.id)).hobkin.state === 'waiting');
  await h.app.hobkins.say(claude.id, { text: 'Again.' });
  assert.deepEqual((await until(() => h.calls[1])).request.claude, { model: 'sonnet', effort: 'default' });
  h.calls[1].end.resolve({ status: 'completed', text: 'Done.', cost: null });
});

test('an ended hobkin, nothing asked and an unknown level save nothing', async t => {
  const h = await hobkinsFixture(t);
  const pi = await h.app.hobkins.start({ cwd: h.project, engine: { kind: 'pi', model: 'test/model', effort: 'medium' } });
  await assert.rejects(h.app.hobkins.changeEngine(pi.id, {}), /model, a thinking level or both/);
  await assert.rejects(h.app.hobkins.changeEngine(pi.id, { effort: 'extreme' }), /thinking level is one of/);
  await assert.rejects(h.app.hobkins.changeEngine(pi.id, { model: 'no-provider' }), /provider\/model/);
  assert.deepEqual(await engineOf(h.app, pi.id), { kind: 'pi', model: 'test/model', effort: 'medium' });

  await h.app.hobkins.end(pi.id);
  await assert.rejects(h.app.hobkins.changeEngine(pi.id, { effort: 'high' }), /ended/);
  assert.deepEqual(h.asked, []);
});
