import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';
import { exchange, workerProgram } from '../src/cli/native-mac/ssh.mjs';
import { existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Hobkins } from '../src/cli/hobkins.mjs';
import { HobkinRuntime } from '../src/cli/runtime.mjs';
import { dispatchMac } from '../src/cli/native-mac/dispatch.mjs';
import { launchPlacementPin } from '../src/cli/pool/launch-placement.mjs';
import { listMachines } from '../src/cli/pool/machines.mjs';
import { addMac, macTargets, removeMac, targetOfMac } from '../src/cli/native-mac/registry.mjs';

const peer = 'a'.repeat(64);
const engine = { kind: 'antigravity', model: 'gemini-4-neon-high' };
async function fixture(t, { durable = false } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'mac-grant-')));
  let store;
  t.after(async () => {
    try { await store?.close(); } finally { rmSync(base, { recursive: true, force: true }); }
  });
  const [root, home, cwd] = ['data', 'user', 'project'].map(part => join(base, part));
  for (const path of [root, home, cwd]) mkdirSync(path);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args],
    { cwd, encoding: 'utf8', env: { HOME: home, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1' } }).trim();
  git('init', '-q');
  writeFileSync(join(cwd, 'hello.txt'), 'original');
  git('add', '.'); git('commit', '-qm', 'fixture');
  const revision = git('rev-parse', 'HEAD');
  const target = await addMac(root, 'test-mac', 'lab@fixture.local', async () => peer);
  const state = { runs: {}, hobkins: {} };
  if (durable) store = await HobkinRuntime.open(root, {}, { createMain() { throw Error('no local session'); } });
  const runtime = store ?? {
    change(fn) { const next = structuredClone(state); const out = fn(next); Object.assign(state, next); return Promise.resolve(out); },
    state: async () => structuredClone(state), document: async () => structuredClone(state),
    finish(id, result) { return this.change(doc => Object.assign(doc.runs[id], { result, status: result.status })); },
  };
  const h = new Hobkins({ root, home, runtime, runner: { startTracked() { throw Error('unexpected local fallback'); } },
    config: () => ({ main: { model: 'not/this', effort: 'low' } }), canDispatchWindowGrant: () => true });
  await h.open();
  const args = { machine: target, engine, cwd, text: 'Check the project' };
  const guard = { plan: { machine: target, engine, cwd, grant: 'project', firstMessage: 'send', project: cwd, revision },
    placementPin: launchPlacementPin(root, target), assertCurrent() {} };
  return { root, home, cwd, git, state, h, target, args, guard, revision };
}

test('Mac registration is explicit, strict and separate from legacy pool placement', async t => {
  const { root, target } = await fixture(t);
  assert.deepEqual(listMachines(root), []);
  assert.deepEqual(macTargets(root).map(targetOfMac), [target]);
  assert.ok(!JSON.stringify(target).includes('fixture.local'));
  for (const bad of ['-ProxyCommand=x', 'root@host', 'user@host;exit', 'bob@host\n']) {
    await assert.rejects(addMac(root, 'other', bad, () => assert.fail('must not connect')), /address/);
  }
  await assert.rejects(addMac(root, 'test-mac', 'lab@other.local', () => peer));
  assert.ok(launchPlacementPin(root, target));
  removeMac(root, target.name);
  assert.equal(launchPlacementPin(root, target), null);
  const replaced = await addMac(root, 'test-mac', 'lab@fixture.local', () => peer);
  assert.notEqual(target.pairingId, replaced.pairingId);
  assert.equal(launchPlacementPin(root, target), null);
});

test('only the external MAC grant admits an explicit Gemini project agent, without Pi fallback', async t => {
  const { h, args, state, revision, guard, home } = await fixture(t);
  await assert.rejects(h.start(args));
  for (const diff of [{ cwd: home }, { engine: { kind: 'antigravity' } }, { engine: { kind: 'pi', model: 'test/m', effort: 'low' } },
    { mode: 'autoresearch' }, { text: '/extension' }, { subagentMachine: args.machine }, { machine: { ...args.machine, workerId: 'other' } }]) {
    await assert.rejects(h.startOnCompute({ ...args, ...diff }));
  }
  assert.equal(Object.keys(state.runs).length, 0);
  const admitted = await h.startBound(args, guard);
  const record = state.hobkins[admitted.id];
  assert.equal(record.compute.revision, revision);
  assert.equal(record.compute.nativeMac, true);
  assert.equal(state.runs[admitted.run].model, engine.model);
  assert.ok(record.workspaceGrant);
  await assert.rejects(h.startOnCompute(args), /busy/);
  await h.stopOnCompute(admitted.id, admitted.run);
  await h.reconcileCompute(); await h.idle();
  assert.equal(state.runs[admitted.run].status, 'interrupted');
});

test('a waiting native conversation starts only on its displayed Mac and does not re-read the store on each running tick', async t => {
  const { h, args, state, target } = await fixture(t);
  const { id, run } = await h.startOnCompute({ ...args, text: undefined });
  assert.equal(run, null);
  await assert.rejects(h.changeEngine(id, { model: 'gemini-other' }), /chosen at launch/);
  await assert.rejects(h.say(id, { text: 'Send here' }), /user window/);
  await assert.rejects(h.sayOnCompute(id, { text: 'Send here' }, { ...target, pairingId: '0'.repeat(64) }), /pairing/);
  const first = await h.sayOnCompute(id, { text: 'Send here' }, target);
  assert.equal(state.runs[first.run].model, engine.model);
  let reads = 0;
  h.runtime.document = async () => { reads++; return structuredClone(state); };
  h.macTurns.set(first.run, { controller: new AbortController(), work: Promise.resolve() });
  await h.reconcileCompute(); await h.reconcileCompute();
  assert.equal(reads, 0);
});

test('dispatch rechecks HEAD and exact turn on the final write, never resubmits across restart', async t => {
  const { h, state, args, git } = await fixture(t);
  const { id, run } = await h.startOnCompute(args);
  const record = state.hobkins[id];
  const controller = new AbortController();
  const sent = [];
  const changed = await dispatchMac(h, record, state.runs[run], controller, async (_mac, write) => {
    assert.equal(state.runs[run].poolChatSubmitted, true);
    git('commit', '--allow-empty', '-qm', 'drift');
    await write(body => sent.push(body));
  });
  assert.equal(changed.status, 'failed');
  assert.equal(sent.length, 0);
  const resumed = await dispatchMac(h, record, state.runs[run], controller, async (_mac, write) => {
    await write(body => sent.push(body));
    return { ...sent[0], status: 'failed', phase: 'execution' };
  });
  assert.equal(resumed.status, 'failed');
  assert.deepEqual(Object.keys(sent[0]).sort(), ['key', 'op', 'revision', 'thread', 'turn', 'v']);
  assert.equal(sent[0].op, 'receipt');
});

test('losing the live owner or replacing a message during the handshake sends no source', async t => {
  for (const mutate of [f => { f.h.canDispatchWindowGrant = () => false; }, f => { f.state.runs[f.run].hobkin.asked = 'tampered'; },
    f => { removeMac(f.root, f.target.name); }]) {
    const f = await fixture(t);
    const { id, run } = await f.h.startOnCompute(f.args);
    let writes = 0, attempts = 0;
    const result = await dispatchMac(f.h, f.state.hobkins[id], f.state.runs[run], new AbortController(), async (_mac, write) => {
      attempts++; mutate({ ...f, run });
      await write(() => writes++);
    });
    assert.equal(attempts, 1);
    assert.equal(writes, 0);
    assert.equal(result.status, 'failed');
  }
});

test('after sending, a requested stop needs an authenticated matching acknowledgement', async t => {
  for (const receipt of ['stopped', 'failed', 'dropped']) {
    const { h, state, args } = await fixture(t);
    const { id, run } = await h.startOnCompute(args);
    const result = await dispatchMac(h, state.hobkins[id], state.runs[run], new AbortController(), async (_mac, write) => {
      let frame;
      await write(body => { frame = body; });
      assert.equal(frame.op, 'start');
      assert.equal(frame.source.revision, frame.revision);
      await h.stopOnCompute(id, run);
      if (receipt === 'dropped') throw Error('untrusted stderr');
      return { ...frame, status: receipt };
    });
    assert.equal(result.status, receipt === 'stopped' ? 'interrupted' : 'failed');
    assert.doesNotMatch(JSON.stringify(result), /untrusted stderr/);
  }
});

async function stubWorker(home, body) {
  const bin = join(home, '.local', 'bin');
  mkdirSync(bin, { recursive: true }); mkdirSync(join(home, 'Downloads'));
  const session = 'abababab-aaaa-bbbb-cccc-ddddeeeeffff';
  writeFileSync(join(bin, 'agy'), `#!${process.execPath}
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const continued = process.argv.includes('--conversation');
if (continued && !process.argv.includes('${session}')) process.exit(7);
${body}
console.log(JSON.stringify({status: 'SUCCESS', response:'Ran fixture', conversation_id:'${session}',duration_seconds:0.5,
 usage:{input_tokens:4,output_tokens:3,thinking_tokens:2,cache_read_tokens:1,total_tokens:8}}));`, { mode: 0o700 });
  const remote = createHash('sha256').update(JSON.stringify([hostname(), process.arch, process.getuid(), home])).digest('hex');
  const code = await workerProgram();
  function execute(send, signal, extraEnv = {}) {
    // Guard the subprocess too: no test may ever invoke an installed agent.
    const guard = `if (require('node:os').userInfo().homedir !== ${JSON.stringify(home)} || require('node:os').homedir() !== ${JSON.stringify(home)}) process.exit(9);`;
    return exchange(spawn(process.execPath, ['-e', guard + code], { env: { PATH: '/usr/bin:/bin', HOME: home, USER: 'fixture', ...extraEnv }, stdio: ['pipe', 'pipe', 'ignore'] }), remote, send, signal);
  }
  return { execute, session };
}

test('the worker guards the Mac slot for live turns and reclaims dead-PID or expired corrupt slots', async t => {
  const { home } = await fixture(t);
  const base = join(home, 'Hobkin-Lab'), slot = join(base, '.agent-slot');
  mkdirSync(base, { mode: 0o700 });
  mkdirSync(join(home, 'Projects'));
  const { execute } = await stubWorker(home, `
const owner = readFileSync(join(process.env.HOME, 'Hobkin-Lab', '.agent-slot'), 'utf8');
writeFileSync(join(process.env.HOME, 'ran'), owner);
`);
  const ask = () => ({ v: 1, thread: randomUUID(), turn: 1, key: peer, op: 'start', revision: null, macHome: true,
    relativeCwd: '.', model: engine.model, effort: 'default', text: 'Check', sessionId: null });

  // A fresh corrupt/legacy slot within the grace window stays protected as busy.
  writeFileSync(slot, 'another agent', { mode: 0o600 });
  const refusedCorrupt = await execute(ask);
  assert.equal(refusedCorrupt.status, 'failed');
  assert.equal(refusedCorrupt.code, 'busy');
  assert.equal(readFileSync(slot, 'utf8'), 'another agent');
  assert.ok(!existsSync(join(home, 'ran')));

  // A slot owned by a live PID is refused and never overwritten.
  const liveClaim = JSON.stringify({ pid: process.pid, thread: randomUUID(), turn: 1, at: Date.now() });
  writeFileSync(slot, liveClaim, { mode: 0o600 });
  const refusedLive = await execute(ask);
  assert.equal(refusedLive.status, 'failed');
  assert.equal(refusedLive.code, 'busy');
  assert.equal(readFileSync(slot, 'utf8'), liveClaim);
  assert.ok(!existsSync(join(home, 'ran')));

  // A slot owned by a dead PID (after crash/SIGKILL) is reclaimed automatically.
  const exited = spawnSync(process.execPath, ['-e', '']);
  assert.ok(Number.isSafeInteger(exited.pid) && exited.pid > 0);
  writeFileSync(slot, JSON.stringify({ pid: exited.pid, thread: randomUUID(), turn: 1, at: Date.now() }), { mode: 0o600 });
  const reclaimed = ask();
  assert.equal((await execute(() => reclaimed)).status, 'ok');
  const recorded = JSON.parse(readFileSync(join(home, 'ran'), 'utf8'));
  assert.ok(Number.isSafeInteger(recorded.pid) && recorded.pid > 0);
  assert.equal(recorded.thread, reclaimed.thread);
  assert.equal(recorded.turn, 1);
  assert.ok(Number.isSafeInteger(recorded.at) && recorded.at > 0);
  assert.ok(!existsSync(slot));

  // An empty/corrupt slot past the grace window is also reclaimed automatically.
  writeFileSync(slot, '', { mode: 0o600 });
  const past = new Date(Date.now() - 60_000);
  utimesSync(slot, past, past);
  const reclaimedCorrupt = ask();
  assert.equal((await execute(() => reclaimedCorrupt)).status, 'ok');
  assert.equal(JSON.parse(readFileSync(join(home, 'ran'), 'utf8')).thread, reclaimedCorrupt.thread);
  assert.ok(!existsSync(slot));
});

test('bundled Mac worker: isolated source, same-session follow-up, committed receipt and no duplicate execution', async t => {
  const { h, args, home } = await fixture(t, { durable: true });
  const { execute, session } = await stubWorker(home, `
if (readFileSync('hello.txt', 'utf8') !== (continued ? 'change 1' : 'original')) process.exit(8);
writeFileSync('hello.txt', continued ? 'change 2' : 'change 1');
`);
  let original;
  const { id, run } = await h.startOnCompute(args);
  let state = await h.runtime.state();
  const first = await dispatchMac(h, state.hobkins[id], state.runs[run], new AbortController(), (_, write, signal) => execute(send => write(body => { original = body; send(body); }), signal));
  assert.equal(first.status, 'completed', first.error);
  assert.equal(first.sessionId, session);
  await assert.rejects(execute(() => original));
  const recovered = await execute(() => ({ ...original, source: undefined, text: undefined, op: 'receipt' }));
  assert.equal(recovered.key, original.key);
  assert.equal(recovered.sessionId, session);
  assert.equal(recovered.projection, original.source.sha256);
  state = await h.runtime.state();
  assert.equal(state.hobkins[id].macProjection.sha256, recovered.projection);
  const resumed = await dispatchMac(h, state.hobkins[id], state.runs[run], new AbortController(), async (_, write) => {
    await write(body => assert.equal(body.op, 'receipt'));
    return { ...recovered, projection: '0'.repeat(64) };
  });
  assert.equal(resumed.status, 'failed');
  await h.finishTurn(id, run, await h.runtime.finish(run, first));
  const next = await h.sayOnCompute(id, { text: 'Check again' }, args.machine);
  state = await h.runtime.state();
  const second = await dispatchMac(h, state.hobkins[id], state.runs[next.run], new AbortController(), (_, write, signal) => execute(write, signal));
  assert.equal(second.status, 'completed', second.error);
  assert.equal(second.sessionId, first.sessionId);
  assert.equal(readFileSync(join(second.nativeMac.folder, 'changes/hello.txt'), 'utf8'), 'change 2');
});

test('Home is an explicit native destination, not a fallback from a bad checkout or a project approval', async t => {
  const { h, home, args, guard, target, state } = await fixture(t);
  const request = { ...args, cwd: '~' };
  const approved = { ...guard, plan: { engine, machine: target, cwd: home, grant: 'none', firstMessage: 'send' } };
  await assert.rejects(h.startBound(request, guard));
  await assert.rejects(h.startBound(args, approved));
  await assert.rejects(h.startBound(request, { ...approved, plan: { ...approved.plan, revision: guard.plan.revision } }));
  await assert.rejects(h.startOnCompute({ ...request, cwd: join(home, 'missing') }));
  await assert.rejects(h.startOnCompute({ ...request, cwd: home }));
  await assert.rejects(h.startOnCompute({ ...request, machine: { ...target, pairingId: 'c'.repeat(64) } }));
  assert.equal(Object.keys(state.runs).length, 0);
  const { id, run } = await h.startBound(request, approved);
  assert.equal(state.hobkins[id].cwd, home);
  assert.equal(state.hobkins[id].compute.macHome, true);
  assert.equal(state.hobkins[id].compute.revision, null);
  await assert.rejects(h.startOnCompute(args), /busy/);
  const result = await dispatchMac(h, state.hobkins[id], state.runs[run], new AbortController(), async (_, write) => {
    state.hobkins[id].compute.macHome = false;
    await write(() => assert.fail('changed approval sent'));
  });
  assert.equal(result.status, 'failed');
});

test('Home on a Mac: no source, agent chooses from workspace, only private outputs return, same session after recovery', async t => {
  const { h, home, args, cwd } = await fixture(t, { durable: true });
  const projects = join(home, 'Projects');
  mkdirSync(join(projects, 'right-project'), { recursive: true });
  writeFileSync(join(projects, 'right-project/original.txt'), 'shared');
  writeFileSync(join(projects, 'unrelated.txt'), 'not a result');
  const { execute, session } = await stubWorker(home, `
if (process.cwd() !== join(process.env.HOME, 'Projects') || !process.argv.includes('--sandbox')) process.exit(10);
const out = process.argv[process.argv.indexOf('--add-dir') + 1];
if (!out.startsWith(join(process.env.HOME, 'Hobkin-Lab') + '/') || !process.argv.at(-1).includes(out)) process.exit(11);
if (readFileSync('right-project/original.txt', 'utf8') !== 'shared') process.exit(12);
if (continued && readFileSync(join(out, 'answer.txt'), 'utf8') !== 'selected') process.exit(13);
writeFileSync(join(out, 'answer.txt'), continued ? 'again' : 'selected');
writeFileSync(join(out, '.hobkin-scratch/temp.txt'), 'not for return');
writeFileSync(join(out, '.env'), 'not for return');
writeFileSync(join(out, '.hobkin-evidence/result.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+iVzcAAAAASUVORK5CYII=', 'base64'));
`);
  const { id } = await h.startOnCompute({ ...args, cwd: '~', text: undefined });
  const send = h.bindChat(id);
  assert.equal(JSON.parse(send.description).project, '~/Projects');
  const { run } = await send('Choose the right project', undefined, () => {});
  const calls = [];
  const transport = (_, write, signal) => execute(send => write(body => { calls.push(body); send(body); }), signal);
  async function dispatch(run, via = transport) {
    const state = await h.runtime.state();
    assert.equal(state.hobkins[id].macProjection, undefined);
    return dispatchMac(h, state.hobkins[id], state.runs[run], new AbortController(), via);
  }
  const result = await dispatch(run);
  assert.equal(result.status, 'completed', result.error);
  assert.equal(calls[0].macHome, true);
  assert.equal(calls[0].revision, null);
  assert.equal(Object.hasOwn(calls[0], 'source'), false);
  assert.ok(!JSON.stringify(calls[0]).includes(cwd));
  assert.equal(result.sessionId, session);
  assert.match(result.text, /~\/Projects/);
  const folder = result.nativeMac.folder;
  const saved = JSON.parse(readFileSync(join(folder, 'receipt.json')));
  assert.equal(saved.revision, null);
  assert.equal(saved.projection, null);
  assert.deepEqual(saved.changes.map(x => x.path), ['answer.txt']);
  assert.deepEqual(saved.evidence.map(x => x.name), ['result.png']);
  assert.equal(existsSync(join(home, 'Hobkin-Lab', calls[0].thread, 'source.json')), false);
  assert.deepEqual(readdirSync(projects).sort(), ['right-project', 'unrelated.txt']);
  await assert.rejects(execute(() => calls[0]));
  const recovered = await dispatch(run);
  assert.equal(calls[1].op, 'receipt');
  assert.equal(recovered.status, 'completed', recovered.error);
  assert.equal(recovered.sessionId, session);
  await h.finishTurn(id, run, await h.runtime.finish(run, recovered));
  const next = await h.sayOnCompute(id, { text: 'Again' }, args.machine);
  const second = await dispatch(next.run);
  assert.equal(second.status, 'completed', second.error);
  assert.equal(second.sessionId, session);
  assert.equal(readFileSync(join(second.nativeMac.folder, 'changes/answer.txt'), 'utf8'), 'again');
  await h.finishTurn(id, next.run, await h.runtime.finish(next.run, second));
  renameSync(projects, join(home, 'old'));
  mkdirSync(projects);
  const third = await h.sayOnCompute(id, { text: 'Check one more time' }, args.machine);
  const refused = await dispatch(third.run);
  assert.equal(refused.status, 'failed');
  assert.match(refused.error, /preparation/);
});

test('the Mac refuses a missing or symlinked workspace directory and mixed source grants before execution', async t => {
  const { h, home, args, state, cwd } = await fixture(t);
  const { execute } = await stubWorker(home, `writeFileSync(join(process.env.HOME, 'started'), 'not allowed');`);
  const { id, run } = await h.startOnCompute({ ...args, cwd: '~' });
  let frame;
  const failed = await dispatchMac(h, state.hobkins[id], state.runs[run], new AbortController(),
    (_, write, signal) => execute(send => write(body => { frame = body; send(body); }), signal));
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /preparation/);
  symlinkSync(cwd, join(home, 'Projects'));
  const replaced = await execute(() => ({ ...frame, thread: randomUUID() }));
  assert.equal(replaced.status, 'failed');
  assert.equal(replaced.phase, 'preparation');
  for (const change of [{ revision: 'a'.repeat(40) }, { macHome: undefined }, { source: {} }, { relativeCwd: 'right-project' }]) {
    await assert.rejects(execute(() => ({ ...frame, ...change, thread: randomUUID() })));
  }
  assert.equal(existsSync(join(home, 'started')), false);
});

test('replaced target, changed approval or new HEAD is refused rather than sent elsewhere', async t => {
  const { h, args, guard, root, git } = await fixture(t);
  await assert.rejects(h.startBound(args, { ...guard, placementPin: 'b'.repeat(64) }));
  git('commit', '--allow-empty', '-qm', 'next');
  await assert.rejects(h.startBound(args, guard));
  removeMac(root, args.machine.name);
  await assert.rejects(h.startOnCompute(args));
});
