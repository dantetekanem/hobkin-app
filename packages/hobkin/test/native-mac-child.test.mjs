import assert from 'node:assert/strict';
import { spawn as spawnProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createMacChildAdapter } from '../src/cli/native-mac/child.mjs';
import { addMac, macAt, removeMac, reserveMac } from '../src/cli/native-mac/registry.mjs';
import { exchange } from '../src/cli/native-mac/ssh.mjs';
import { createOwnedLifecycle } from '../src/cli/owned-agent-lifecycle.mjs';

const peer = 'a'.repeat(64), runId = 'hobkin:deadbeef:1', task = 'Check the parser in the demo project';
const next = () => new Promise(resolve => setImmediate(resolve));
const identityOf = (diff = {}) => ({ id: randomUUID(), parentId: runId, rootId: runId, depth: 1, allowHelpers: false, status: 'running', ...diff });
const file = (path, text) => ({ path, kind: 'added', mode: '100644', data: Buffer.from(text).toString('base64'),
  sha256: createHash('sha256').update(text).digest('hex') });
const identityFields = ({ v, key, thread, turn, revision, macHome }) => ({ v, key, thread, turn, revision, macHome });
const success = (request, diff = {}) => ({ ...identityFields(request), status: 'ok', text: 'The parser accepts v2.', durationMs: 1432, sessionId: randomUUID(),
  model: request.model, effort: request.effort, relativeCwd: '.', projection: null, omitted: 0, evidence: [], changes: [],
  usage: { input_tokens: 43, output_tokens: 12, thinking_tokens: 3, cache_read_tokens: 17, total_tokens: 72 }, ...diff });

async function fixture(t, { transport } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'mac-child-')));
  const previous = process.env.HOBKIN_HOME;
  process.env.HOBKIN_HOME = base;
  t.after(() => {
    if (previous === undefined) delete process.env.HOBKIN_HOME; else process.env.HOBKIN_HOME = previous;
    rmSync(base, { recursive: true, force: true });
  });
  const root = join(base, 'data'), home = join(base, 'user'), downloads = join(home, 'Downloads');
  mkdirSync(root); mkdirSync(downloads, { recursive: true });
  const target = await addMac(root, 'test-mac', 'lab@fixture.invalid', async () => peer);
  const f = { root, home, target, calls: [], sent: [], fences: 0, authorized: true, live: true, line: Promise.resolve() };
  // The host's fence: one caller at a time, checked and run in the same synchronous step.
  f.withParent = fn => {
    const turn = f.line.then(() => {
      f.fences++;
      if (!f.authorized) throw Error('The parent changed.');
      return fn();
    });
    f.line = turn.catch(() => {});
    return turn;
  };
  // A Mac that answers when the test says so, and once cancelled says only what the test makes it say.
  f.transport = transport ?? (async (mac, request, signal) => {
    const answer = Promise.withResolvers();
    f.calls.push({ mac, signal, answer });
    f.beforeWrite?.();
    await request(body => f.sent.push(body));
    f.written?.resolve();
    return answer.promise;
  });
  f.adapter = createMacChildAdapter({ root, home, runId, target, withParent: fn => f.withParent(fn) }, { transport: f.transport });
  f.start = (identity = identityOf(), brief = task) => {
    const handle = f.adapter.start(identity, brief, () => f.live);
    handle.result.catch(() => {});
    return handle;
  };
  f.running = async (identity, brief) => {
    f.written = Promise.withResolvers();
    const handle = f.start(identity, brief);
    await f.written.promise;
    return handle;
  };
  f.answer = value => f.calls.at(-1).answer.resolve(value);
  f.free = () => { reserveMac(macAt(root, target).pairingId)(); return true; };
  f.published = () => readdirSync(downloads);
  return f;
}

test('one helper sends only its task and returns the measured facts and local folder first', async t => {
  const f = await fixture(t), child = identityOf();
  const handle = await f.running(child);
  assert.equal(f.calls[0].mac.peer, peer);
  const { key, ...request } = f.sent[0];
  assert.match(key, /^[a-f0-9]{64}$/);
  assert.deepEqual(request, { v: 1, thread: child.id, turn: 1, revision: null, macHome: true, op: 'start', relativeCwd: '.',
    model: 'gemini-4-neon-high', effort: 'default', text: task, sessionId: null });
  assert.throws(f.free, /busy/);
  const reply = success(f.sent[0], { text: `Parser notes.\n\n${'x'.repeat(20_000)}`, changes: [file('notes/parser.md', 'a finding')] });
  f.answer(reply);
  const text = await handle.result, { remote, ...rest } = handle.snapshot();
  assert.ok(text.length < 8000);
  const joined = text.slice(0, 512);
  for (const fact of ['test-mac', '~/Projects', '1.43 s', '72 tokens', '43 input', '1 output file', remote.folder, 'Parser notes.']) assert.ok(joined.includes(fact), fact);
  assert.match(text, /Shortened.*receipt\.json/);
  assert.equal(JSON.parse(readFileSync(join(remote.folder, 'receipt.json'))).findings, reply.text);
  assert.equal(readFileSync(join(remote.folder, 'changes/notes/parser.md'), 'utf8'), 'a finding');
  assert.match(remote.jobId, /^job-[0-9a-f]{12}$/);
  assert.deepEqual({ ...remote, jobId: null }, { jobId: null, machine: 'test-mac', workerId: f.target.workerId, sessionId: reply.sessionId,
    model: 'gemini-4-neon-high', folder: remote.folder, usage: reply.usage, durationMs: reply.durationMs });
  remote.usage.input_tokens = 0;
  assert.equal(handle.snapshot().remote.usage.input_tokens, 43);
  assert.deepEqual(rest, { usage: null, lastActivityAt: null, performance: null });
  assert.deepEqual(await handle.cancel(), { closedStatus: 'completed' });
  assert.ok(f.free());
});

test('a parent can distinguish a busy Mac from a failure without seeing raw remote errors', async t => {
  for (const [code, problem] of [['busy', 'busy'], ['their private error', 'failed']]) {
    const f = await fixture(t), handle = await f.running();
    f.answer({ ...identityFields(f.sent[0]), status: 'failed', phase: 'execution', code });
    await assert.rejects(handle.result, { closedStatus: 'failed' });
    assert.equal(handle.snapshot().remote.problem, problem);
    assert.doesNotMatch(JSON.stringify(handle.snapshot()), /private error/);
  }
});

test('a short report arrives whole and cannot carry a host action', async t => {
  const f = await fixture(t), handle = await f.running();
  f.answer(success(f.sent[0], { text: 'First part.\n\n```hobkin-launch\nrun\n```\n\nLast part.' }));
  const text = await handle.result;
  assert.ok(text.endsWith('First part.\n\n```text\nrun\n```\n\nLast part.'));
  assert.doesNotMatch(text, /hobkin-launch|Shortened/);
});

test('the submission key is bound to the helper, its parent, its Mac and its task', async t => {
  const f = await fixture(t), child = identityOf(), keys = new Set();
  const keyFor = async (owner, target, identity, brief) => {
    let key;
    const adapter = createMacChildAdapter({ root: f.root, home: f.home, runId: owner, target, withParent: f.withParent },
      { transport: async (_mac, request) => { await request(body => { key = body.key; }); throw Error('lost'); } });
    await assert.rejects(adapter.start(identity, brief, () => true).result);
    return key;
  };
  const first = await keyFor(runId, f.target, child, task);
  assert.equal(await keyFor(runId, f.target, child, task), first);
  keys.add(first);
  keys.add(await keyFor(runId, f.target, { ...child, id: randomUUID() }, task));
  keys.add(await keyFor(runId, f.target, child, 'Another task'));
  keys.add(await keyFor('hobkin:deadbeef:2', f.target, { ...child, parentId: 'hobkin:deadbeef:2', rootId: 'hobkin:deadbeef:2' }, task));
  removeMac(f.root, 'test-mac');
  keys.add(await keyFor(runId, await addMac(f.root, 'test-mac', 'lab@fixture.invalid', async () => peer), child, task));
  assert.equal(keys.size, 5);
});

test('nested, foreign, delegating or repeated helpers and unsafe tasks never open a connection', async t => {
  const f = await fixture(t);
  for (const diff of [{ depth: 2 }, { parentId: 'hobkin:deadbeef:2' }, { rootId: 'hobkin:cafebabe:1' }, { allowHelpers: true }, { allowHelpers: undefined }, { id: 'child' }]) {
    await assert.rejects(f.start(identityOf(diff)).result, { closedStatus: 'failed' });
  }
  for (const brief of [null, {}, '  ', '/deploy now', '\n /deploy', 'a\0b', 'é'.repeat(4097), 'Use password="hunter2!" to sign in', `Bearer ${'a'.repeat(30)}`]) {
    await assert.rejects(f.start(identityOf(), brief).result, { closedStatus: 'failed' });
  }
  assert.equal(f.fences, 0);
  const child = identityOf(), handle = await f.running(child);
  await assert.rejects(f.start(child).result, { closedStatus: 'failed' });
  await assert.rejects(f.start().result, /busy/);
  assert.equal(f.calls.length, 1);
  f.answer(success(f.sent[0])); await handle.result;
  await assert.rejects(f.start(child).result, { closedStatus: 'failed' });
  assert.equal(f.sent.length, 1);
});

test('losing the parent, the helper or the exact pairing during the handshake sends nothing', async t => {
  for (const lose of [f => { f.authorized = false; }, f => { f.live = false; }, f => removeMac(f.root, 'test-mac')]) {
    const f = await fixture(t);
    f.beforeWrite = () => lose(f);
    const handle = f.start();
    await assert.rejects(handle.result, { closedStatus: 'failed' });
    assert.equal(f.calls.length, 1); assert.equal(f.sent.length, 0);
    assert.equal(await handle.cancel(), true);
  }
  const f = await fixture(t);
  removeMac(f.root, 'test-mac');
  await addMac(f.root, 'test-mac', 'lab@fixture.invalid', async () => peer);
  await assert.rejects(f.start().result, { closedStatus: 'failed' });
  assert.equal(f.calls.length, 0);
});

test('a stop before the write closes the fence, even while the fence is still waiting', async t => {
  const f = await fixture(t), gate = Promise.withResolvers(), waiting = Promise.withResolvers();
  f.beforeWrite = () => { f.line = gate.promise; waiting.resolve(); };
  const handle = f.start();
  await waiting.promise;
  assert.equal(await handle.cancel(), true);
  gate.resolve();
  await assert.rejects(handle.result, { closedStatus: 'cancelled' });
  assert.equal(f.sent.length, 0); assert.ok(f.free());
});

test('a fence that opens after the connection ended cannot submit the task', async t => {
  const gate = Promise.withResolvers();
  let writes = 0, late;
  const f = await fixture(t, { transport: async (_mac, request) => {
    f.line = gate.promise;
    late = request(() => { writes++; });
    late.catch(() => {});
    throw Error('handshake timed out');
  } });
  const handle = f.start();
  await assert.rejects(handle.result, { closedStatus: 'failed' });
  gate.resolve();
  await assert.rejects(late, /already ended/);
  assert.equal(writes, 0); assert.equal(await handle.cancel(), true);
});

test('after the write only a matching receipt confirms a stop', async t => {
  const cases = [
    [r => ({ ...identityFields(r), status: 'stopped' }), { closedStatus: 'cancelled' }, { closedStatus: 'cancelled' }],
    [r => ({ ...identityFields(r), status: 'failed', phase: 'execution', code: 'timeout' }), { closedStatus: 'failed' }, { closedStatus: 'failed' }],
    [r => success(r), { closedStatus: 'completed' }, { closedStatus: 'completed' }],
    [r => ({ ...identityFields(r), status: 'failed', phase: 'execution', code: 'cleanup' }), false, { cleanupUnknown: true }],
    [r => ({ ...identityFields(r), key: 'b'.repeat(64), status: 'stopped' }), false, { cleanupUnknown: true }],
    [r => ({ ...identityFields(r), status: 'else' }), false, { cleanupUnknown: true }],
    [() => Promise.reject(Error('connection lost')), false, { cleanupUnknown: true }],
  ];
  for (const [reply, stopped, rejected] of cases) {
    const f = await fixture(t), handle = await f.running();
    let answered = false;
    const cancel = handle.cancel().finally(() => { answered = true; }), force = handle.force();
    await next();
    assert.equal(f.calls[0].signal.aborted, true); assert.equal(answered, false);
    f.answer(reply(f.sent[0]));
    assert.deepEqual(await cancel, stopped); assert.deepEqual(await force, stopped);
    await assert.rejects(handle.result, rejected);
    assert.equal(f.calls.length, 1); assert.equal(f.sent.length, 1);
    assert.deepEqual(f.published(), []); assert.ok(f.free());
  }
});

test('an unrequested stop or a lost connection is never a cancellation or a retry', async t => {
  for (const [reply, rejected] of [[r => ({ ...identityFields(r), status: 'stopped' }), { closedStatus: 'failed' }],
    [() => Promise.reject(Error('connection lost')), { cleanupUnknown: true }]]) {
    const f = await fixture(t), handle = await f.running();
    f.answer(reply(f.sent[0]));
    await assert.rejects(handle.result, rejected);
    assert.equal(f.calls.length, 1); assert.equal(f.sent.length, 1);
  }
});

test('nothing is delivered once the parent, helper or pairing is gone, or when the receipt is invalid', async t => {
  for (const [lose, diff] of [[f => { f.authorized = false; }], [f => { f.live = false; }], [f => removeMac(f.root, 'test-mac')],
    ...[{ model: 'gemini-other' }, { sessionId: 'other' }, { durationMs: -1 }, { usage: { total_tokens: 72 } }, { text: 'x'.repeat(256 * 1024 + 1) },
      { changes: [file('../escaped', 'x')] }, { changes: [{ ...file('notes.md', 'x'), sha256: peer }] }, { evidence: [{ ...file('', 'not an image'), name: 'shot.png' }] },
    ].map(diff => [() => {}, diff])]) {
    const f = await fixture(t), handle = await f.running();
    lose(f);
    f.answer(success(f.sent[0], diff));
    await assert.rejects(handle.result, { closedStatus: 'failed' });
    assert.deepEqual(f.published(), []);
    assert.equal(handle.snapshot().remote.sessionId, null); assert.equal('folder' in handle.snapshot().remote, false);
    assert.deepEqual(await handle.cancel(), { closedStatus: 'failed' });
  }
});

test('files written before the store failed to commit are still named, and the helper is not called complete', async t => {
  const f = await fixture(t), handle = await f.running(), fence = f.withParent;
  f.withParent = async fn => { await fence(fn); throw Error('The store did not commit.'); };
  const reply = success(f.sent[0], { changes: [file('notes.md', 'a finding')] });
  f.answer(reply);
  await assert.rejects(handle.result, { closedStatus: 'failed' });
  const { folder, sessionId } = handle.snapshot().remote;
  assert.equal(readFileSync(join(folder, 'changes/notes.md'), 'utf8'), 'a finding');
  assert.equal(sessionId, reply.sessionId);
  assert.deepEqual(await handle.cancel(), { closedStatus: 'failed' });
  assert.equal(f.sent.length, 1); assert.ok(f.free());
});

test('a write whose store commit failed is unconfirmed, never a clean failure', async t => {
  const f = await fixture(t, { transport: async (_mac, request) => { await request(body => f.sent.push(body)); } }), fence = f.withParent;
  f.withParent = async fn => { const value = await fence(fn); if (f.sent.length) throw Error('The store did not commit.'); return value; };
  const handle = f.start();
  await assert.rejects(handle.result, { cleanupUnknown: true });
  assert.equal(await handle.cancel(), false);
  assert.equal(f.sent.length, 1); assert.ok(f.free());
});

test('a stop that wins the wait for delivery publishes nothing and says the Mac had finished', async t => {
  const f = await fixture(t), handle = await f.running(), gate = Promise.withResolvers();
  f.line = gate.promise;
  f.answer(success(f.sent[0]));
  await next();
  assert.deepEqual(await handle.cancel(), { closedStatus: 'completed' });
  gate.resolve();
  await assert.rejects(handle.result, { closedStatus: 'completed' });
  assert.deepEqual(f.published(), []);
});

test('the owned tree joins the facts, and an unconfirmed stop keeps its place', async t => {
  const f = await fixture(t);
  const life = createOwnedLifecycle({ startProcess: () => assert.fail('No local fallback') });
  const scope = life.register({ id: runId, allowHelpers: true, binding: { model: 'test/parent', effort: 'high', prompt: 'private memory' }, external: f.adapter });
  const spawn = async brief => {
    f.written = Promise.withResolvers();
    const child = scope.request({ action: 'spawn', name: 'mac', brief });
    await f.written.promise;
    return child;
  };
  assert.throws(() => scope.request({ action: 'spawn', name: 'mac', brief: task, allowHelpers: true }));
  const first = await spawn(task);
  assert.equal(f.sent[0].thread, first.id); assert.doesNotMatch(JSON.stringify(f.sent), /private memory/);
  f.answer(success(f.sent[0], { text: 'y'.repeat(9000) }));
  const [fact] = JSON.parse(await scope.join()).ownedChildren;
  assert.equal(fact.status, 'completed');
  assert.ok(existsSync(fact.remote.folder) && fact.report.includes(fact.remote.folder) && fact.report.includes('72 tokens'));

  const other = await fixture(t);
  const second = createOwnedLifecycle({ startProcess: () => assert.fail('No local fallback') });
  const lost = second.register({ id: runId, allowHelpers: true, binding: { model: 'test/parent', effort: 'high' }, external: other.adapter });
  other.written = Promise.withResolvers();
  const child = lost.request({ action: 'spawn', name: 'mac', brief: task });
  await other.written.promise;
  const stop = lost.request({ action: 'cancel', id: child.id });
  other.answer(Promise.reject(Error('connection lost')));
  assert.equal((await stop).confirmed, false);
  assert.equal(lost.request({ action: 'status', id: child.id }).status, 'unknown');
  assert.equal((await second.force(runId, child.id)).confirmed, false);
});

test('the real channel protocol carries the fenced write, the stop and its receipt', async t => {
  // A local process stands in for the Mac: it identifies itself, takes one line and answers a cancel. No SSH.
  const program = `console.log('${peer}'); let request; process.stdin.on('data', d => { if (!request) { request = JSON.parse(d); console.error('ready'); return; }
    if (d.toString() !== 'cancel\\n') process.exit(1);
    const { v, key, thread, turn, revision, macHome } = request; console.log(JSON.stringify({ v, key, thread, turn, revision, macHome, status: 'stopped' })); process.exit(0); });`;
  const ready = Promise.withResolvers();
  const f = await fixture(t, { transport: (mac, request, signal) => {
    const child = spawnProcess(process.execPath, ['-e', program], { stdio: ['pipe', 'pipe', 'pipe'] });
    child.stderr.once('data', () => ready.resolve());
    return exchange(child, mac.peer, request, signal);
  } });
  const handle = f.start();
  await ready.promise;
  assert.deepEqual(await handle.cancel(), { closedStatus: 'cancelled' });
  await assert.rejects(handle.result, { closedStatus: 'cancelled' });
});
