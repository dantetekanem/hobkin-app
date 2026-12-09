import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HobkinApplication } from '../src/cli/application.mjs';
import { HobkinRuntime } from '../src/cli/runtime.mjs';
import { Hobkins } from '../src/cli/hobkins.mjs';
import { HobkinRunner } from '../src/cli/runner.mjs';
import { parseChatSend, runChatSend } from '../src/cli/chat-send.mjs';
import { initialize } from '../src/cli/config.mjs';
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs';

const guard = () => {};
const message = 'Exact human words\n';
const stale = error => error.code === 'CHAT_STALE';

test('main checks inside outgoing queue, rejects ABA and replacement, admits precise turn', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bound-main-'));
  try {
    const config = initialize(root, { cwd: root });
    const runtime = new HobkinRuntime(root, config);
    const app = Object.assign(Object.create(HobkinApplication.prototype), { runtime, runner: {}, sending: 0, outgoing: Promise.resolve(), hobkins: { userWrote() {} }, dropUnread() {}, requestRefresh() {} });
    const calls = [], messages = [];
    let reopen = 0;
    runtime.reopenMain = () => { reopen++; throw Error('Unexpected reopening'); };
    runtime.main = {
      sessionId: 'main-session', model: { provider: 'test', id: 'test' }, thinkingLevel: 'low', messages,
      subscribe: () => () => {}, getSessionStats: () => ({ cost: 0 }),
      prompt: async (text, options) => {
        messages.push({ role: 'user', content: text }, { role: 'assistant', content: [{ type: 'text', text: 'spy' }], stopReason: 'stop' });
        options.preflightResult(true);
      },
    };
    // Dispatch spy: native reservation is real; no SDK session/model, worker or transport is started.
    runtime.dispatch = async (request, effect) => { calls.push(request); return { status: 'completed', result: await effect(new AbortController().signal) }; };
    runtime.endQueued = async () => {};
    const id = randomUUID();
    const first = app.bindChatSend('main:main');
    const gate = Promise.withResolvers(); app.outgoing = gate.promise;
    const queued = first.dispatch(message, id, guard);
    runtime.reserveSession(runtime.main.sessionId)(); // ABA: intervening reservation ended while queued
    gate.resolve();
    await assert.rejects(queued, stale); assert.equal(calls.length, 0);
    const second = app.bindChatSend('main:main');
    const old = runtime.main; runtime.main = { ...old };
    await assert.rejects(second.dispatch(message, id, guard), stale); assert.equal(reopen, 0);
    const live = app.bindChatSend('main:main');
    assert.deepEqual(await live.dispatch(message, id, guard), { run: id });
    await runtime.mainWork;
    assert.equal(calls.length, 1); assert.equal(calls[0].id, id); assert.equal(calls[0].prompt, message);
    assert.equal(messages[0].content, message); assert.equal(reopen, 0);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('durable checks within serialized change, never retries into a successor', async () => {
  const id = 'abc12345';
  const record = { id, createdAt: 'time', title: 'named', titleBy: 'user', state: 'waiting', turns: 0, run: null, sessionFile: '/unused', engine: { kind: 'pi', model: 'fixture/local', effort: 'low' } };
  const state = { hobkins: { [id]: record }, runs: {} };
  let beforeChange = () => {};
  const runtime = { state: async () => structuredClone(state), change: async update => { beforeChange(); return update(state); } };
  const durable = new Hobkins({ runtime, runner: {}, root: '/unused', memoryKeeper: () => {} });
  durable.records = structuredClone(state.hobkins);
  const calls = []; durable.startTurn = (...args) => calls.push(args);
  const held = durable.bindChat(id);
  beforeChange = () => { record.turns++; }; // finished successor returned to the same waiting state
  await assert.rejects(held(message, randomUUID(), guard), stale);
  assert.equal(calls.length, 0); assert.equal(record.turns, 1);
  durable.records = structuredClone(state.hobkins);
  beforeChange = () => {};
  const live = durable.bindChat(id), noteId = randomUUID();
  assert.deepEqual(await live(message, noteId, guard), { run: 'hobkin:abc12345:2' });
  assert.equal(calls.length, 1); assert.equal(calls[0][0].run, 'hobkin:abc12345:2'); assert.equal(calls[0][1], message); assert.equal(calls[0][6], noteId);
  assert.equal(durable.bindChat(id), null);
  const waiting = { ...record, state: 'waiting', run: null };
  for (const unsupported of [
    { engine: { kind: 'claude' } }, { engine: { kind: 'antigravity' } },
    { compute: { machine: 'fixture' } }, { workspaceGrant: {} },
    { handoff: { intent: 'project' } }, { projectSessionTurn: 1 }, { mode: 'autoresearch' },
  ]) {
    durable.records[id] = { ...waiting, ...unsupported };
    assert.equal(durable.bindChat(id), null, JSON.stringify(unsupported));
  }
  assert.equal(calls.length, 1);
});

test('job queue is tied to the captured inbox and controller, not resumed run ID', async () => {
  const runId = 'job-id', harnessId = 'harness-id', scheduleId = 'session.job';
  const active = { request: { id: runId, scheduleId, harnessId }, controller: new AbortController(), transport: {}, admitted: true };
  const run = { id: runId, harnessId, scheduleId, status: 'running' }, state = { runs: { [runId]: run } };
  const runtime = { active: new Map([[runId, active]]), state: async () => structuredClone(state), change: async update => update(state) };
  const runner = new HobkinRunner({ runtime, config: { concurrency: 1, initializedAt: '2026-01-01' } });
  const gate = Promise.withResolvers(), reachedInbox = Promise.withResolvers();
  const inbox = { get promise() { reachedInbox.resolve(); return gate.promise; } };
  runner.inboxes.set(runId, inbox); runner.jobs.set(runId, {});
  const calls = [], send = async (...args) => { calls.push(args); return { disposition: 'queued' }; };
  const held = runner.bindJobChat(runId, active), noteId = randomUUID();
  const awaiting = held(message, noteId, guard);
  await reachedInbox.promise;
  const resumed = { ...active, controller: new AbortController() }, successor = Promise.withResolvers();
  successor.resolve(send); runner.inboxes.set(runId, successor); runtime.active.set(runId, resumed); gate.resolve(send);
  await assert.rejects(awaiting, stale); assert.equal(calls.length, 0);
  const live = runner.bindJobChat(runId, resumed);
  assert.deepEqual(await live(message, noteId, guard), { run: runId });
  assert.deepEqual(calls, [[`[hobkin-note:${noteId}]\n${message}`, undefined, 'steer']]);
  assert.equal(run.notes[0].noteId, noteId); assert.equal(run.notes[0].text, message);
});

test('CLI grammar requires caller-held replay id, exact stdin and canonical home headers', async () => {
  assert.throws(() => parseChatSend(['--to', 'main:main', '--text-file', '-']));
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'chat-command-')));
  try {
    initialize(root, { cwd: root });
    mkdirSync(join(root, 'client'), { recursive: true });
    writeFileSync(join(root, 'client', 'host.json'), JSON.stringify({ token: 'fixture-token', port: 12345 }));
    const result = await runChatSend(root, ['--to', 'main:main', '--text-file', '-', '--request-id', 'req'], {
      input: [Buffer.from(message)], fetcher: async (url, options) => {
        assert.equal(url, 'http://127.0.0.1:12345/chat/send');
        assert.equal(options.headers['X-Hobkin-Home'], encodeURIComponent(root)); assert.equal(options.headers['X-Hobkin-Data-Root'], encodeURIComponent(root));
        assert.deepEqual(JSON.parse(options.body), { target: 'main:main', requestId: 'req', text: message });
        return Response.json({ status: 'accepted', messageId: '00000000-0000-0000-0000-000000000000', run: 'turn', requestId: 'req', target: 'main:main' });
      },
    });
    assert.equal(result.code, 0); assert.equal(result.result.run, 'turn');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
