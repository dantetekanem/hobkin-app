import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { HobkinApplication } from '../src/cli/application.mjs';
import { Hobkins } from '../src/cli/hobkins.mjs';
import { readCanvases, showPage } from '../src/cli/canvas.mjs';
import { HobkinRuntime } from '../src/cli/runtime.mjs';
import { WorkDirector } from '../src/cli/work/director.mjs';

const id = 'a1b2c3d4';
const durable = `durable:${id}`;
const scopes = { rename: 'identity', 'change-effort': 'future-turns', 'change-model': 'future-turns', end: 'durable-conversation', reopen: 'reopen-conversation', stop: 'current-run' };
const intent = (agent, action, value) => ({ agent, action, scope: scopes[action], ...(value === undefined ? {} : { value }) });

// No application startup, model, worker, home lock, persistent user data or audit reader. The committed
// document and published cache are intentionally separate: a queued operation must compare the former.
async function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-native-lifecycle-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const at = '2026-01-01T00:00:00.000Z';
  let doc = { hobkins: { [id]: { id, title: 'Same name', titleBy: 'user', createdAt: at,
    cwd: root, sessionFile: join(root, 'saved.jsonl'), engine: { kind: 'pi', model: 'test/before', effort: 'low' },
    state: 'waiting', turns: 0, run: null, waiting: { since: at, seen: true } } }, runs: {} };
  const api = { beforeChange: null, insideChange: false };
  const runtime = new HobkinRuntime(root, {}, {});
  runtime.state = async () => structuredClone(doc);
  runtime.change = async update => {
    const before = api.beforeChange;
    api.beforeChange = null;
    before?.(doc);
    const draft = structuredClone(doc);
    api.insideChange = true;
    try { const result = update(draft); doc = draft; return result; } finally { api.insideChange = false; }
  };
  const runner = { jobs: new Map(), idle: new Map(), kill() { throw Error('Unpinned legacy kill must not be used.'); } };
  const hobkins = new Hobkins({ root, home: root, runtime, runner, config: () => ({}), now: () => at });
  await hobkins.open();
  const app = Object.assign(new HobkinApplication(), { runtime, runner, hobkins, requestRefresh() {} });
  const capture = (handle = durable) => app.lifecycleAgents().find(agent => agent.id === handle);
  const apply = (request, guard = () => assert.equal(api.insideChange, true, 'guard at serialized mutation')) => app.applyLifecycle(request, guard);
  return Object.assign(api, { root, app, capture, apply, doc: () => doc, runtime, runner, hobkins });
}

test('local durable lifecycle changes only the selected identity and its future binding without starting a turn', async t => {
  const h = await fixture(t);
  h.doc().hobkins.deadbeef = { ...h.doc().hobkins[id], id: 'deadbeef' };
  await h.hobkins.open();
  const before = h.capture();
  assert.equal(before.run, undefined);
  for (const [action, value] of [['rename', 'Renamed'], ['change-model', 'test/after'], ['change-effort', 'high']]) {
    const change = intent(h.capture(), action, value);
    assert.equal(h.app.supportsLifecycle(change), true);
    let guarded = false;
    await h.apply(change, () => { assert.equal(h.insideChange, true); guarded = true; });
    assert.equal(guarded, true);
  }
  assert.equal(h.capture().name, 'Renamed');
  assert.equal(h.capture('durable:deadbeef').name, 'Same name');
  assert.deepEqual(h.doc().hobkins[id].engine, { kind: 'pi', model: 'test/after', effort: 'high' });
  assert.equal(h.doc().hobkins[id].turns, 0);
  assert.deepEqual(h.doc().runs, {});
  await assert.rejects(h.apply(intent(before, 'rename', 'Stale')));
  assert.equal(h.capture().name, 'Renamed');
});

test('stale queued future binding, revoked owner guard and a forged scope have no effect', async t => {
  const h = await fixture(t);
  const change = intent(h.capture(), 'change-effort', 'max');
  await assert.rejects(h.apply(change, () => { throw Error('Owner closed'); }));
  assert.equal(h.doc().hobkins[id].engine.effort, 'low');
  assert.equal(h.app.supportsLifecycle({ ...change, scope: 'current-run' }), false);
  h.beforeChange = d => Object.assign(d.hobkins[id], { state: 'working', turns: 1, run: `hobkin:${id}:1` });
  let guardCalls = 0;
  await assert.rejects(h.apply(change, () => { guardCalls++; }));
  assert.equal(guardCalls, 0, 'canonical run/generation rejected before effect');
  assert.equal(h.doc().hobkins[id].engine.effort, 'low');
});

test('owner shutdown while a mutation is queued invalidates native support before a durable write', async t => {
  const h = await fixture(t);
  const change = intent(h.capture(), 'rename', 'Too late');
  h.beforeChange = () => { h.runner.stopped = true; };
  await assert.rejects(h.apply(change));
  assert.equal(h.app.supportsLifecycle(change), false);
  assert.equal(h.doc().hobkins[id].title, 'Same name');
});

test('same-clock ended → reopened → ended ABA, including native window transitions, cannot replay old consent', async t => {
  const h = await fixture(t);
  await h.apply(intent(h.capture(), 'end'));
  const old = h.capture();
  assert.equal(old.state, 'ended');
  assert.equal(h.app.supportsLifecycle(intent(old, 'rename', 'dead')), false);
  await h.hobkins.reopen(id);
  await h.hobkins.end(id);
  assert.notEqual(h.capture().generation, old.generation);
  await assert.rejects(h.apply(intent(old, 'reopen')));
  await h.apply(intent(h.capture(), 'reopen'));
  assert.equal(h.capture().state, 'waiting');
  assert.deepEqual(h.doc().runs, {});
  assert.equal(h.doc().hobkins[id].turns, 0);
});

test('missing saved session, external placement and unsupported live model scope fail closed', async t => {
  const h = await fixture(t);
  await h.hobkins.change(records => { records[id].turns = 1; });
  await h.hobkins.end(id);
  assert.equal(h.app.supportsLifecycle(intent(h.capture(), 'reopen')), false);
  await assert.rejects(h.apply(intent(h.capture(), 'reopen')));
  mkdirSync(h.doc().hobkins[id].sessionFile); // A folder is not a saved session.
  assert.equal(h.app.supportsLifecycle(intent(h.capture(), 'reopen')), false);
  assert.equal(h.capture().state, 'ended');
  await h.hobkins.change(records => Object.assign(records[id], { state: 'working', run: `hobkin:${id}:1`, compute: { machine: { name: 'not-local' } } }));
  const external = h.capture();
  for (const request of [intent(external, 'end'), intent(external, 'stop', 'for-now'),
    { ...intent(external, 'change-model', 'test/new'), scope: 'current-and-future-turns' }]) {
    assert.equal(h.app.supportsLifecycle(request), false);
    await assert.rejects(h.apply(request));
  }
  assert.equal(h.capture().run, `hobkin:${id}:1`);
});

function installJob(h, status = 'interrupted', extra = {}) {
  const request = { id, kind: 'background', title: 'Same name', harnessId: 'same-after-resume', model: 'test/job', effort: 'low', ...extra };
  const controller = new AbortController();
  const complete = Promise.withResolvers();
  controller.signal.addEventListener('abort', () => complete.resolve({ id: request.id, status }), { once: true });
  const active = { admitted: true, request, controller, completion: complete.promise };
  h.runtime.active.set(request.id, active);
  h.runner.jobs.set(request.id, complete.promise);
  h.doc().runs[request.id] = { ...request, status: 'running' };
  return active;
}

test('stop binds an admitted running job/controller, never a waiting run, resumed incarnation or same-name durable', async t => {
  const h = await fixture(t);
  const first = installJob(h);
  const old = intent(h.capture(`job:${id}`), 'stop', 'for-now');
  assert.equal(h.app.supportsLifecycle(old), true);
  h.beforeChange = doc => { doc.runs[id].status = 'waiting'; };
  await assert.rejects(h.apply(old));
  assert.equal(first.controller.signal.aborted, false);
  assert.equal(h.doc().runs[id].userStop, undefined);
  const resumed = installJob(h);
  assert.notEqual(h.capture(`job:${id}`).generation, old.agent.generation);
  await assert.rejects(h.apply(old));
  const newer = intent(h.capture(`job:${id}`), 'stop', 'for-now');
  let successor;
  h.beforeChange = () => { successor = installJob(h); };
  await assert.rejects(h.apply(newer));
  assert.equal(resumed.controller.signal.aborted, false);
  assert.equal(successor.controller.signal.aborted, false);
  assert.equal(h.doc().runs[id].userStop, undefined);
  const current = h.capture(`job:${id}`);
  await assert.rejects(h.apply(intent(current, 'stop', 'not-approved')));
  await assert.rejects(h.apply(intent(current, 'stop', 'for-now'), () => { throw Error('Owner lost'); }));
  assert.equal(successor.controller.signal.aborted, false);
  let guarded = false;
  await h.apply(intent(current, 'stop', 'for-now'), () => { assert.equal(h.insideChange, true); guarded = true; });
  assert.equal(guarded, true);
  assert.equal(successor.controller.signal.aborted, true);
  assert.equal(h.capture().state, 'waiting');
});

test('a replacement AbortController on the same live entry is not targeted', async t => {
  const h = await fixture(t);
  const active = installJob(h);
  const first = active.controller;
  const request = intent(h.capture(`job:${id}`), 'stop', 'for-now');
  h.beforeChange = () => { active.controller = new AbortController(); };
  await assert.rejects(h.apply(request));
  assert.notEqual(h.capture(`job:${id}`)?.generation, request.agent.generation);
  assert.equal(first.signal.aborted, false);
  assert.equal(active.controller.signal.aborted, false);
  assert.equal(h.doc().runs[id].userStop, undefined);
});

for (const [choice, decline] of [['for-now', false], ['not-approved', true]]) {
  test(`Work's ${choice} disposition belongs to the same captured Work owner and stop transaction`, async t => {
    const h = await fixture(t);
    const work = { slug: 'project', item: 'item-1', lane: 'do', planKey: 'plan' };
    const active = installJob(h, 'interrupted', { work });
    let owner = { ...work, id, harnessId: active.request.harnessId, title: 'Synthetic work' };
    const history = [];
    active.controller.signal.addEventListener('abort', () => { history.push({ inside: h.insideChange, decline: Boolean(owner.declined) }); }, { once: true });
    h.app.director = Object.assign(Object.create(WorkDirector.prototype), { root: h.root, running: () => [owner] });
    const old = intent(h.capture(`job:${id}`), 'stop', choice);
    h.beforeChange = () => { owner = { ...owner }; };
    await assert.rejects(h.apply(old));
    assert.deepEqual(history, []);
    assert.equal(active.controller.signal.aborted, false);
    const current = intent(h.capture(`job:${id}`), 'stop', choice);
    await h.apply(current);
    assert.deepEqual(history, [{ inside: true, decline }]);
    assert.equal(Boolean(owner.declined), decline);
    assert.equal(h.doc().runs[id].userStop.reason, decline ? 'Not approved.' : 'Stopped for now.');
  });
}

for (const action of ['stop', 'end']) test(`working local durable ${action} never reaches the next turn or replays a prompt`, async t => {
  const h = await fixture(t);
  const run = `hobkin:${id}:1`;
  await h.hobkins.change(records => Object.assign(records[id], { state: 'working', run, turns: 1, waiting: null }));
  writeFileSync(h.doc().hobkins[id].sessionFile, 'fixture conversation\n');
  const active = installJob(h, 'interrupted', { id: run, hobkin: { id, turn: 1 } });
  const ending = active.completion.then(outcome => { active.turnEnded = true; return h.hobkins.finishTurn(id, run, outcome); });
  h.hobkins.ending.set(id, ending);
  const request = intent(h.capture(), action, action === 'stop' ? 'for-now' : undefined);
  assert.equal(h.app.supportsLifecycle(request), true);
  assert.equal(h.capture(`job:${run}`), undefined);
  assert.equal(h.app.supportsLifecycle({ ...intent(request.agent, 'change-model', 'test/new'), scope: 'current-and-future-turns' }), false);
  await h.apply(request);
  await ending;
  assert.equal(active.controller.signal.aborted, true);
  assert.equal(h.capture().state, action === 'end' ? 'ended' : 'waiting');
  assert.equal(h.capture().run, undefined);
  assert.equal(h.doc().hobkins[id].turns, 1);
});

test('working End cleanup cannot stop a replacement or allow reopen while its transport is still held', async t => {
  const h = await fixture(t);
  const run = `hobkin:${id}:1`;
  await h.hobkins.change(records => Object.assign(records[id], { state: 'working', run, turns: 1, waiting: null }));
  writeFileSync(h.doc().hobkins[id].sessionFile, 'synthetic saved session');
  const request = { id: run, hobkin: { id, turn: 1 } };
  const first = installJob(h, 'interrupted', request);
  let next;
  h.beforeChange = () => { h.beforeChange = () => { first.finished = true; next = installJob(h, 'interrupted', request); }; };
  await assert.rejects(h.apply(intent(h.capture(), 'end')));
  assert.equal(h.capture().state, 'ended', 'already committed End is not rolled back');
  assert.equal(first.controller.signal.aborted, false);
  assert.equal(next.controller.signal.aborted, false);
  next.finished = true; // Native runtime retains a finished handle until the transport actually closes.
  await assert.rejects(h.apply(intent(h.capture(), 'reopen')));
  await assert.rejects(h.hobkins.reopen(id)); // Neither entry point may resume that file yet.
  h.runtime.active.delete(run);
  await assert.rejects(h.apply(intent(h.capture(), 'reopen')), 'A vanished handle does not confirm the failed cleanup.');
  assert.equal(h.capture().state, 'ended');
});

test('native End holds the canonical session file inside the fence until host cleanup settles', async t => {
  const h = await fixture(t);
  const sessionFile = join(h.root, 'hobkins', `${id}-3.jsonl`);
  await h.hobkins.change(records => Object.assign(records[id], { sessionFile, projectSessionTurn: 3 }));
  const entered = Promise.withResolvers(), finish = Promise.withResolvers();
  const calls = [];
  const end = h.app.applyLifecycle(intent(h.capture(), 'end'), () => assert.equal(h.insideChange, true), async actual => {
    calls.push(actual);
    entered.resolve();
    await finish.promise;
  });
  assert.equal(await Promise.race([entered.promise.then(() => 'inside'), end.then(() => 'already-ended')]), 'inside');
  assert.deepEqual(calls, [sessionFile]);
  assert.equal(h.capture().state, 'ended');
  assert.equal(h.app.supportsLifecycle(intent(h.capture(), 'reopen')), false);
  await assert.rejects(h.hobkins.reopen(id)); // A normal window cannot install a successor under the same key.
  finish.resolve();
  await end;
  await h.apply(intent(h.capture(), 'reopen'));
  assert.equal(h.capture().state, 'waiting');
  assert.deepEqual(calls, [sessionFile]);
});

test('failed host cleanup is an unconfirmed cleanup, not an undone End or permission to reuse the old process', async t => {
  const h = await fixture(t);
  showPage(h.root, id, { url: 'https://example.org/' });
  await assert.rejects(h.app.applyLifecycle(intent(h.capture(), 'end'), () => {}, async () => { throw Error('stub cleanup failure'); }), error => {
    assert.equal(error.code, 'END_CLEANUP_UNCONFIRMED');
    assert.deepEqual(error.persisted, { id: durable, state: 'ended' });
    return true;
  });
  assert.equal(h.capture().state, 'ended');
  assert.equal(readCanvases(h.root)[id].open, false);
  await assert.rejects(h.hobkins.reopen(id));
  assert.equal(h.app.supportsLifecycle(intent(h.capture(), 'reopen')), false);
});

test('a legacy unpinned Work stop handler and an older runtime are unavailable, not invoked as fallbacks', async t => {
  const h = await fixture(t);
  const active = installJob(h, 'interrupted', { work: { item: 'item' } });
  let legacy = 0;
  const owner = { id, item: 'item', harnessId: active.request.harnessId };
  h.app.director = { running: () => [owner], stopFromScreen() { legacy++; } };
  const request = intent(h.capture(`job:${id}`), 'stop', 'for-now');
  assert.equal(h.app.supportsLifecycle(request), false);
  await assert.rejects(h.apply(request));
  installJob(h);
  h.runtime.cancelExactRun = undefined;
  const basic = intent(h.capture(`job:${id}`), 'stop', 'for-now');
  assert.equal(h.app.supportsLifecycle(basic), false);
  await assert.rejects(h.apply(basic));
  assert.equal(legacy, 0);
});

test('canonical durable commit confirms only the captured injected job; no main or provider is opened', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-exact-job-store-'));
  const runtime = await HobkinRuntime.open(root, {}, { createMain() { throw Error('No main session in this fixture.'); } });
  const runner = { jobs: new Map(), idle: new Map() };
  const hobkins = new Hobkins({ root, home: root, runtime, runner });
  const app = Object.assign(new HobkinApplication(), { runtime, runner, hobkins, requestRefresh() {} });
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const request = { id: 'fixture-job', kind: 'background', title: 'Injected', harnessId: 'fixture-harness' };
  const work = runtime.dispatch(request, signal => {
    signal.addEventListener('abort', () => finish.resolve({ status: 'interrupted', text: '', cost: null }), { once: true });
    started.resolve();
    return finish.promise;
  });
  runner.jobs.set(request.id, work);
  t.after(async () => {
    finish.resolve({ status: 'completed', text: '', cost: null });
    try { await work; } finally { await runtime.close(); rmSync(root, { recursive: true, force: true }); }
  });
  await started.promise;
  const row = app.lifecycleAgents().find(agent => agent.id === `job:${request.id}`);
  let checks = 0;
  await app.applyLifecycle(intent(row, 'stop', 'for-now'), () => { checks++; });
  assert.equal(checks, 1);
  assert.equal((await work).status, 'interrupted');
  assert.equal((await runtime.state()).runs[request.id].userStop.source, 'user');
});

test('a requested stop is not confirmed by normal completion', async t => {
  const h = await fixture(t);
  const active = installJob(h, 'completed');
  await assert.rejects(h.apply(intent(h.capture(`job:${id}`), 'stop', 'for-now')));
  assert.equal(active.controller.signal.aborted, true);
});

test('a native model change reaches only the captured job transport and confirms the live binding', async t => {
  const h = await fixture(t);
  const active = installJob(h);
  const calls = [];
  active.transport = { changeBinding: async change => { calls.push(change); return { model: change.model, effort: 'low' }; } };
  h.app.snapshot = { runs: [{ id, harnessId: active.request.harnessId, model: 'test/job', effort: 'low', state: 'running' }] };
  const request = { ...intent(h.capture(`job:${id}`), 'change-model', 'test/new'), scope: 'current-run' };
  assert.equal(h.app.supportsLifecycle(request), true);
  h.beforeChange = () => { active.transport = { changeBinding() { throw Error('Successor must not receive change'); } }; };
  await assert.rejects(h.apply(request));
  assert.deepEqual(calls, []);
  active.transport = { changeBinding: async change => { calls.push(change); return { model: change.model, effort: 'low' }; } };
  const current = { ...request, agent: h.capture(`job:${id}`) };
  await h.apply(current);
  assert.deepEqual(calls, [{ model: 'test/new' }]);
  assert.equal(h.doc().runs[id].model, 'test/new');
});

test('remote waiting identity can change or end locally; an unverified pairing cannot change bindings or reopen', async t => {
  const h = await fixture(t);
  await h.hobkins.change(records => Object.assign(records[id], { compute: { machine: { name: 'synthetic-unpaired' }, binding: { harness: 'pi', model: 'test/before', effort: 'low' } } }));
  const row = h.capture();
  assert.equal(h.app.supportsLifecycle(intent(row, 'rename', 'Remote waiting')), true);
  assert.equal(h.app.supportsLifecycle(intent(row, 'change-model', 'test/new')), false);
  await h.apply(intent(row, 'rename', 'Remote waiting'));
  await h.apply(intent(h.capture(), 'end'));
  assert.equal(h.capture().state, 'ended');
  assert.equal(h.app.supportsLifecycle(intent(h.capture(), 'reopen')), false);
});

test('native current-turn Stop and Force reject same-ID resumed jobs before signalling either controller', async t => {
  const h = await fixture(t);
  const signals = [];
  const withTransport = label => {
    const active = installJob(h);
    active.closed = Promise.withResolvers();
    active.transport = { force() { signals.push(`${label}:force`); active.transportClosed = true; active.closed.resolve(true); } };
    active.controller.signal.addEventListener('abort', () => signals.push(`${label}:stop`), { once: true });
    return active;
  };
  const first = withTransport('first');
  const capture = () => h.app.stopControls().targets.find(row => row.runId === id);
  const held = capture();
  const second = withTransport('second');
  const run = (target, mode) => h.app.stopExecution({ kind: target.kind, runId: target.runId, generation: target.generation, mode, attemptId: 'fixture' });
  assert.notEqual(capture().generation, held.generation);
  await assert.rejects(run(held, 'stop'), /Stale/);
  await assert.rejects(run(held, 'force'), /Stale/);
  assert.deepEqual(signals, []);
  assert.equal(first.controller.signal.aborted, false);
  assert.equal(second.controller.signal.aborted, false);
  const fresh = capture();
  assert.equal((await run(fresh, 'stop')).stop.status, 'confirmed');
  assert.deepEqual(signals, ['second:stop']);
  const third = withTransport('third');
  await assert.rejects(run(fresh, 'force'), /Stale/);
  const forced = await run(capture(), 'force');
  assert.equal(forced.stop.status, 'confirmed');
  assert.equal(forced.closure.status, 'confirmed');
  assert.deepEqual(signals, ['second:stop', 'third:force', 'third:stop']);
  assert.equal(third.controller.signal.aborted, true);
});
