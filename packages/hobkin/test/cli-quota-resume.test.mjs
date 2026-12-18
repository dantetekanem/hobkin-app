import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { HobkinApplication } from '../src/cli/application.mjs';
import { initialize, atomicJson } from '../src/cli/config.mjs';
import { fakePi } from './helpers/pi-session.mjs';
import { filePutOff } from '../src/cli/decisions.mjs';
import { removeAfterTests } from './helpers/fixture-home.mjs';

const warning = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 7m11s.';
const start = Date.parse('2026-12-17T13:38:56Z');
const reset = Date.parse('2026-12-17T13:46:07Z');
const original = 'Check the receipt before making the change';
const failed = { role: 'assistant', content: [], stopReason: 'error', errorMessage: warning, timestamp: start };
const done = { role: 'assistant', content: [{ type: 'text', text: warning }], stopReason: 'stop', timestamp: reset };

async function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'quota-resume-')));
  removeAfterTests(root);
  const config = initialize(root, { cwd: root, now: new Date(start).toISOString() });
  config.main.model = 'fixture/local';
  config.background.model = 'fixture/check';
  atomicJson(join(root, 'config.json'), config);
  const pi = fakePi(root);
  const h = { root, now: start, main: [], calls: [], replies: [failed, done], occupied: false };
  const create = pi.dependencies.createSession;
  pi.dependencies.createSession = async options => {
    const result = await create(options);
    const { sessionManager } = options;
    result.session.prompt = async (text, { preflightResult }) => {
      h.main.push(text);
      sessionManager.appendMessage({ role: 'user', content: text, timestamp: h.now });
      preflightResult(true);
      if (h.retry) sessionManager.appendMessage(failed);
      sessionManager.appendMessage(h.replies.shift() ?? done);
    };
    return result;
  };
  const runHarness = async (request, options) => {
    assert.equal(request.purpose, 'durable');
    for (const event of h.events ?? []) options.onEvent(event);
    h.calls.push(request);
    appendFileSync(request.sessionFile, `${JSON.stringify({ prompt: request.prompt })}\n`);
    const sessionId = request.resume ?? request.quotaSession ?? randomUUID();
    const model = { claude: 'claude-code/claude-sonnet-4-6', antigravity: 'antigravity/gemini-4-neon' }[request.harness] ?? request.model;
    const result = h.result ?? (h.calls.length === 1 ? { status: 'failed', quota: { resetAt: reset }, error: warning } : { status: 'completed', text: warning });
    return { sessionId, model, cost: null, ...result };
  };
  h.open = async () => h.app = await HobkinApplication.open(root, {
    createMain: pi.createMain, now: () => h.now, intervalMs: 60000, runHarness,
    presence: () => ({ occupied: h.occupied, away: false, seenAt: h.now }),
  });
  h.waits = async () => (await h.app.refresh()).quotaWaits ?? [];
  h.tick = async () => { await h.app.tickQuota(); await h.app.runtime.idle(); await h.app.hobkins.idle(); };
  h.begin = async (engine = { kind: 'tier', tier: 'mid' }) => {
    const { id } = await h.app.hobkins.start({ cwd: root, text: original, engine });
    await h.app.hobkins.idle();
    return id;
  };
  await h.open();
  t.after(() => h.app.close());
  return h;
}

test('main: exact warning arms one absolute deadline, not a second provider retry; sleep, approval and relaunch', async t => {
  const h = await fixture(t);
  await h.app.send(original);
  await h.app.runtime.idle();
  const [ticket] = await h.waits();
  assert.deepEqual(ticket, { id: ticket.id, conversation: 'main', run: ticket.run, resetAt: reset, status: 'waiting' });
  h.now = reset - 1;
  await h.tick();
  assert.equal(h.main.length, 1);
  await h.app.close();
  h.occupied = true;
  h.now += 3600000;
  await h.open();
  await h.tick();
  assert.equal((await h.waits())[0].status, 'blocked');
  assert.equal(h.main.length, 1);
  h.occupied = false;
  await Promise.all([h.tick(), h.tick()]);
  assert.equal(h.main.length, 2);
  assert.ok(!h.main[1].includes(original));
  assert.match(h.main[1], /do not repeat/i);
  assert.deepEqual(await h.waits(), []);
  await h.app.close();
  await h.open();
  await h.tick();
  assert.equal(h.main.length, 2);
});

for (const engine of [{ kind: 'antigravity' }, { kind: 'claude', model: 'sonnet' }, { kind: 'tier', tier: 'mid' }]) {
  test(`${engine.kind}: durable retry keeps the original binding and session, never the original prompt`, async t => {
    const h = await fixture(t);
    const id = await h.begin(engine);
    const [ticket] = await h.waits();
    assert.equal(ticket.conversation, id);
    const session = (await h.app.runtime.state()).hobkins[id].engineSession;
    await h.app.close();
    await h.open();
    h.now = reset;
    await Promise.all([h.tick(), h.tick()]);
    assert.equal(h.calls.length, 2);
    const [first, next] = h.calls;
    assert.equal(next.harness, first.harness);
    assert.equal(next.sessionFile, first.sessionFile);
    assert.equal(next.quotaSession, session);
    if (engine.kind !== 'tier') assert.equal(next.resume, session);
    if (engine.kind === 'claude') assert.equal(next.quotaModel, 'claude-sonnet-4-6');
    if (engine.kind === 'antigravity') assert.equal(next.antigravity.model, 'gemini-4-neon');
    if (engine.kind === 'tier') assert.equal(next.model, first.model);
    assert.ok(!next.prompt.includes(original));
    assert.match(next.prompt, /do not repeat/i);
    assert.deepEqual(await h.waits(), []);
  });
}

test('manual replies, cancel and stop suppress stale timers even after relaunch', async t => {
  const h = await fixture(t);
  const id = await h.begin();
  await h.app.send(original);
  await h.app.runtime.idle();
  const waits = await h.waits();
  assert.equal(waits.length, 2);
  const main = waits.find(ticket => ticket.conversation === 'main');
  assert.equal(await h.app.cancelQuota(main.id), true);
  assert.equal(await h.app.cancelQuota(main.id), false);
  await h.app.hobkins.say(id, { text: 'Continue now.' });
  await h.app.hobkins.idle();
  await h.app.close();
  await h.open();
  h.now = reset;
  await h.tick();
  assert.deepEqual(await h.waits(), []);
  assert.equal(h.main.length, 1);
  assert.equal(h.calls.length, 2);
});

test('manual main send wins a due tick, and a successful Pi retry is never rearmed', async t => {
  const h = await fixture(t);
  await h.app.send(original);
  await h.app.runtime.idle();
  h.retry = true;
  h.now = reset;
  await Promise.all([h.app.send('Continue manually.'), h.tick()]);
  await h.app.runtime.idle();
  await h.tick();
  assert.equal(h.main.length, 2);
  assert.match(h.main[1], /Continue manually/);
  assert.deepEqual(await h.waits(), []);
});

test('a simultaneous manual durable resume cannot also get an automatic continuation', async t => {
  const h = await fixture(t);
  const id = await h.begin();
  h.now = reset;
  await Promise.all([h.app.tickQuota(), h.app.hobkins.say(id, { text: 'Continue' })]);
  await h.app.hobkins.idle();
  assert.equal(h.calls.length, 2);
  assert.equal(h.calls[1].prompt, 'Continue');
  assert.deepEqual(await h.waits(), []);
});

test('a scheduled wake takes the agent turn once; a model change and Stop invalidate the other waits', async t => {
  const h = await fixture(t);
  h.result = { status: 'failed', quota: { resetAt: reset } };
  const id = await h.begin();
  const changed = await h.begin();
  await h.app.hobkins.changeEngine(changed, { model: 'fixture/other' });
  await h.app.send(original);
  await h.app.runtime.idle();
  assert.deepEqual(await h.app.interrupt(), []);
  assert.deepEqual((await h.waits()).map(wait => wait.conversation), [id]);
  h.app.agentSchedules.make({ kind: 'hobkin', id }, h.root, { in: '2m', note: 'Check the saved result.' });
  h.result = { status: 'completed', text: 'Done' };
  h.now = reset;
  const wake = h.app.wakeHobkin.bind(h.app);
  let delivery;
  h.app.wakeHobkin = (...args) => delivery = wake(...args);
  await h.app.tickAgentSchedules();
  assert.ok(delivery, h.app.agentSchedulesError ?? 'expected a scheduled wake');
  await Promise.all([delivery, h.tick()]);
  await h.app.hobkins.idle();
  await h.tick();
  assert.equal(h.calls.length, 3);
  assert.match(h.calls.at(-1).prompt, /Check the saved result/);
  assert.equal(h.main.length, 1);
  assert.deepEqual(await h.waits(), []);
});

test('an unconfirmed tool effect prevents automatic continuation; a matching receipt releases it', async t => {
  const h = await fixture(t);
  h.result = { status: 'failed', quota: { resetAt: reset } };
  h.events = [{ type: 'tool_execution_start', toolCallId: 'write-1', toolName: 'write', args: {} }];
  const unsafe = await h.begin();
  h.events.push({ type: 'tool_execution_end', toolCallId: 'write-1', toolName: 'write', result: {}, isError: false });
  const safe = await h.begin();
  h.result = { status: 'completed', text: 'Done' };
  h.now = reset;
  await h.tick();
  assert.equal(h.calls.length, 3);
  assert.equal(h.calls.at(-1).sessionFile, h.app.hobkins.records[safe].sessionFile);
  assert.deepEqual((await h.waits()).map(row => [row.conversation, row.status]), [[unsafe, 'unsafe']]);
});

test('a deferred main approval survives relaunch and blocks a due continuation', async t => {
  const h = await fixture(t);
  await h.app.send(original);
  await h.app.runtime.idle();
  filePutOff(h.root, { question: 'Approve the next step?', choices: [{ label: 'Yes', value: 'yes' }, { label: 'No', value: 'no' }] }, start);
  await h.app.close();
  h.now = reset;
  await h.open();
  await h.tick();
  assert.equal(h.main.length, 1);
  assert.equal((await h.waits())[0].status, 'blocked');
});

test('main automatic retries are bounded even at identical provider timestamps', async t => {
  const h = await fixture(t);
  h.replies = Array(5).fill(failed);
  await h.app.send(original);
  await h.app.runtime.idle();
  for (let i = 1; i <= 5; i++) { h.now = start + i * 431000; await h.tick(); }
  assert.equal(h.main.length, 4);
  assert.equal((await h.waits())[0].status, 'exhausted');
});

test('unknown deadlines, missing context and exhausted retries never spin', async t => {
  const h = await fixture(t);
  h.result = { status: 'failed', quota: { resetAt: null } };
  await h.begin();
  h.result = { status: 'failed', quota: { resetAt: reset }, sessionId: null };
  await h.begin({ kind: 'claude' });
  h.result = { status: 'failed', quota: { resetAt: reset } };
  await h.begin();
  for (let i = 0; i < 6; i++) { h.now = reset + i * 60000; await h.tick(); }
  assert.equal(h.calls.length, 6);
  assert.deepEqual((await h.waits()).map(row => row.status).sort(), ['exhausted', 'unknown', 'unsafe']);
});

test('quota owns the retry even when a failure also matches the Pi crash signature', async t => {
  const h = await fixture(t);
  h.result = { status: 'failed', quota: { resetAt: reset }, error: 'exited before completion: The operation was aborted\nabort@[native code]\nfinish@/pi/execute-code.js:44' };
  await h.begin();
  assert.equal(h.calls.length, 1);
});

test('a new main session, an ended agent and a changed transcript cannot be resumed', async t => {
  const h = await fixture(t);
  h.result = { status: 'failed', quota: { resetAt: reset } };
  const ended = await h.begin();
  await h.app.hobkins.end(ended);
  await h.begin();
  appendFileSync(h.calls.at(-1).sessionFile, 'changed\n');
  await h.app.send(original);
  await h.app.runtime.idle();
  await h.app.reset();
  h.now = reset;
  await h.tick();
  assert.equal(h.calls.length, 2);
  assert.equal(h.main.length, 1);
  assert.ok((await h.waits()).every(row => row.status === 'unsafe'));
});
