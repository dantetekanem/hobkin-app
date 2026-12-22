import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { hostname } from 'node:os';
import { exchange, workerProgram } from '../src/cli/native-mac/ssh.mjs';
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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

test('bundled Mac worker: isolated source, same-session follow-up, committed receipt and no duplicate execution', async t => {
  const { h, args, home } = await fixture(t, { durable: true });
  const bin = join(home, '.local', 'bin');
  mkdirSync(bin, { recursive: true }); mkdirSync(join(home, 'Downloads'));
  const session = 'abababab-aaaa-bbbb-cccc-ddddeeeeffff';
  writeFileSync(join(bin, 'agy'), `#!${process.execPath}
import { readFileSync, writeFileSync } from 'node:fs';
const continued = process.argv.includes('--conversation');
if (continued && !process.argv.includes('${session}')) process.exit(7);
if (readFileSync('hello.txt', 'utf8') !== (continued ? 'change 1' : 'original')) process.exit(8);
writeFileSync('hello.txt', continued ? 'change 2' : 'change 1');
console.log(JSON.stringify({status: 'SUCCESS', response:'Ran fixture', conversation_id:'${session}',duration_seconds:0.5,
 usage:{input_tokens:4,output_tokens:3,thinking_tokens:2,cache_read_tokens:1,total_tokens:8}}));`, { mode: 0o700 });
  const remote = createHash('sha256').update(JSON.stringify([hostname(), process.arch, process.getuid(), home])).digest('hex');
  const code = await workerProgram();
  function execute(send, signal) {
    // Guard the subprocess too: no test may ever invoke an installed agent.
    const guard = `if (require('node:os').userInfo().homedir !== ${JSON.stringify(home)} || require('node:os').homedir() !== ${JSON.stringify(home)}) process.exit(9);`;
    return exchange(spawn(process.execPath, ['-e', guard + code], { env: { PATH: '/usr/bin:/bin', HOME: home, USER: 'fixture' }, stdio: ['pipe', 'pipe', 'ignore'] }), remote, send, signal);
  }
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
  assert.equal((await import('node:fs')).readFileSync(join(second.nativeMac.folder, 'changes/hello.txt'), 'utf8'), 'change 2');
});

test('replaced target, changed approval or new HEAD is refused rather than sent elsewhere', async t => {
  const { h, args, guard, root, git } = await fixture(t);
  await assert.rejects(h.startBound(args, { ...guard, placementPin: 'b'.repeat(64) }));
  git('commit', '--allow-empty', '-qm', 'next');
  await assert.rejects(h.startBound(args, guard));
  removeMac(root, args.machine.name);
  await assert.rejects(h.startOnCompute(args));
});
