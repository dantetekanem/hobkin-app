import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { Hobkins } from '../src/cli/hobkins.mjs';
import { createExternalChildAdapter, currentChildGrant } from '../src/cli/owned-agent-external.mjs';
import { chatJob } from '../src/cli/pool/chat.mjs';
import { tickPool } from '../src/cli/pool/coordinator.mjs';
import { poolFolder, readJobs, writePrivate } from '../src/cli/pool/jobs.mjs';
import { launchPlacementPin } from '../src/cli/pool/launch-placement.mjs';
import { coordinatorIdentity, poolMachines } from '../src/cli/pool/machines.mjs';
import { authenticatedRequest, signReply } from '../src/cli/pool/profile-wire.mjs';
import { CHAT, CHILD, TEST_CHAT, WORKSPACE_CHAT, tokenHash } from '../src/cli/pool/protocol.mjs';

// Only the Git object store of this temporary fixture is touched. No real home, harness, ssh, worker or scheduler.
async function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-placement-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'data'), home = join(base, 'user'), project = join(base, 'checkout'), cwd = join(project, 'src');
  for (const dir of [root, home, cwd]) mkdirSync(dir, { recursive: true });
  const env = { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid' };
  const git = (args, input) => execFileSync('git', ['-C', project, ...args], { env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  git(['init', '-q']);
  const blob = git(['hash-object', '-w', '--stdin'], 'committed fixture source\n');
  const tree = git(['mktree'], `100644 blob ${blob}\tfixture.txt\n`);
  const revision = git(['commit-tree', tree, '-m', 'approved']);
  const next = git(['commit-tree', tree, '-p', revision, '-m', 'replacement']);
  const head = (sha = revision) => git(['update-ref', 'HEAD', sha]);
  head();
  const target = { name: 'fixture', workerId: randomUUID(), pairedAt: '2025-01-01T00:00:00.000Z' };
  const token = 'ab'.repeat(32);
  const machine = { ...target, link: { kind: 'local', home: join(base, 'not-a-worker') }, token, slots: 1, revokedAt: null };
  const pair = (fields = {}) => writePrivate(join(poolFolder(root), 'machines.json'), JSON.stringify({ fixture: { ...machine, ...fields } }));
  const facts = (capabilities = [CHAT, CHILD, TEST_CHAT, WORKSPACE_CHAT], reachable = true) => writePrivate(join(poolFolder(root), 'contact.json'), JSON.stringify({ fixture: { reachable, facts: { capabilities } } }));
  coordinatorIdentity(root); pair(); facts();
  target.pairingId = poolMachines(root).fixture.pairingId;
  const engine = { kind: 'pi', model: 'fixture/model', effort: 'low' };
  const state = { runs: {}, hobkins: {} }, models = [], accepts = [], probes = [], dispatches = [], hooks = {};
  let epoch = 1;
  const take = key => { const fn = hooks[key]; delete hooks[key]; return fn?.(); };
  const runtime = {
    async change(update) {
      await take('admission'); // models an unrelated serial transaction already holding the document
      const draft = structuredClone(state), result = update(draft);
      Object.assign(state, draft);
      return result;
    },
    async state() { return structuredClone(state); },
    async document() { return structuredClone(state); },
  };
  const runner = {
    inboxes: new Map(),
    startTracked(request, work) {
      state.runs[request.id] = { ...request, status: 'running' };
      dispatches.push(request);
      const task = Promise.resolve().then(() => take('beforeModel')).then(() => work(new AbortController().signal)).catch(error => ({ status: 'failed', error: error.message }));
      return { work: task.then(result => Object.assign(state.runs[request.id], { result, status: result.status })) };
    },
    async runHarness(request) { models.push(request); return { status: 'completed', text: 'fixture response' }; },
  };
  const windowOwner = { installed: true };
  const canDispatchWindowGrant = () => windowOwner.installed;
  const open = async () => {
    const h = new Hobkins({ runtime, runner, root, home, config: () => ({ main: engine }), warms: true, canDispatchWindowGrant });
    await h.open();
    return h;
  };
  const h = await open();
  const prepare = (fields = {}) => {
    const args = { cwd, engine, machine: target, text: 'Exact first message', ...fields };
    const remote = args.machine ?? args.subagentMachine;
    const seeded = remote && args.workspace?.source !== 'empty';
    const plan = { cwd: args.cwd === '~' ? home : args.cwd, engine, firstMessage: args.text === undefined ? 'wait' : 'send', grant: seeded ? 'project' : 'none', transfer: [],
      ...(args.machine ? { machine: { ...args.machine } } : {}), ...(args.subagentMachine ? { subagentMachine: { ...args.subagentMachine } } : {}),
      ...(args.workspace ? { workspace: { ...args.workspace } } : {}), ...(seeded ? { project, revision } : {}) };
    const expected = epoch;
    const assertCurrent = () => { if (epoch !== expected) throw Error('Changed home epoch'); };
    return { args, guard: { plan, assertCurrent, assertDispatchable: assertCurrent, ...(remote ? { placementPin: launchPlacementPin(root, remote) } : {}) } };
  };
  const link = { async call(machine, request, source) {
    const worker = { id: target.workerId };
    if (request.op === 'hello') return { ok: true, reply: { ok: true, paired: true, worker, capabilities: [CHAT, CHILD, TEST_CHAT, WORKSPACE_CHAT] } };
    const key = tokenHash(token);
    assert.ok(authenticatedRequest(key, request));
    let reply;
    if (request.op === 'profile-probe') { probes.push(request); await take('probe'); reply = { ok: true }; }
    else {
      assert.equal(request.op, 'accept-profile');
      accepts.push({ machine: machine.name, job: request.job, source: Boolean(source) });
      reply = { ok: true, receipt: { jobId: request.job.id, fingerprint: request.fingerprint, state: 'accepted' } };
    }
    return { ok: true, reply: { ...signReply(key, request, reply), worker } };
  } };
  return { root, home, project, cwd, h, open, runtime, runner, windowOwner, state, models, dispatches, accepts, probes, pair, facts, target, prepare, revision, next, head, hooks,
    changeEpoch: () => { epoch++; }, tick: () => tickPool({ root, link, pollMs: 0, onEnd() {} }) };
}

test('private placement pin is read-only, opaque, and tied to the exact pairing/coordinator/endpoint', async t => {
  const f = await fixture(t);
  const pin = launchPlacementPin(f.root, f.target);
  assert.match(pin, /^[a-f0-9]{64}$/);
  assert.equal(launchPlacementPin(f.root, { ...f.target, workerId: randomUUID() }), null);
  assert.equal(launchPlacementPin(f.home, f.target), null);
  assert.ok(!existsSync(poolFolder(f.home)), 'preview must not initialize a home');
  f.pair({ link: { kind: 'local', home: 'a different private endpoint' } });
  assert.notEqual(launchPlacementPin(f.root, f.target), pin);
  f.pair();
  writePrivate(join(poolFolder(f.root), 'coordinator.json'), JSON.stringify({ id: randomUUID() }));
  assert.notEqual(launchPlacementPin(f.root, f.target), pin);
});

test('mutations during native admission leave zero durable agents, pool jobs, model starts or worker sends', async t => {
  const f = await fixture(t);
  for (const change of [
    () => f.changeEpoch(), () => f.head(f.next), () => f.pair({ revokedAt: 'now' }), () => f.pair({ token: 'cd'.repeat(32) }),
    () => f.pair({ workerId: randomUUID() }), () => f.pair({ pairedAt: '2025-01-02T00:00:00.000Z' }),
    () => writePrivate(join(poolFolder(f.root), 'coordinator.json'), JSON.stringify({ id: randomUUID() })),
    () => f.pair({ link: { kind: 'local', home: 'replacement' } }), () => f.facts([CHILD]), () => f.facts([CHAT], false), () => f.pair({ slots: 0 }),
  ]) {
    const { args, guard } = f.prepare();
    f.hooks.admission = change;
    await assert.rejects(f.h.startBound(args, guard));
    f.pair(); f.facts(); f.head();
  }
  const { args, guard } = f.prepare({ workspace: { name: 'scratch', source: 'project', testing: false } });
  for (const diff of [{ grant: 'none' }, { project: f.home }, { revision: f.next }, { machine: undefined, subagentMachine: f.target },
    { workspace: { ...args.workspace, source: 'empty' } }, { workspace: { ...args.workspace, testing: true } }, { engine: { ...args.engine, model: 'fixture/other' } }]) {
    await assert.rejects(f.h.startBound(args, { ...guard, plan: { ...guard.plan, ...diff } }));
  }
  await assert.rejects(f.h.startBound(args, { ...guard, placementPin: undefined }));
  await assert.rejects(f.h.startBound(args, { plan: guard.plan, approved: true }));
  await f.tick();
  assert.deepEqual(f.state, { runs: {}, hobkins: {} });
  for (const calls of [f.models, f.accepts, f.dispatches, f.probes, readJobs(f.root)]) assert.deepEqual(calls, []);
});

test('create-and-wait enrolls exactly the approved local/remote placements without warming or sending', async t => {
  const f = await fixture(t);
  for (const fields of [{ machine: undefined }, { machine: f.target }, { machine: undefined, subagentMachine: f.target }]) {
    const { args, guard } = f.prepare({ ...fields, text: undefined });
    const { id, run } = await f.h.startBound(args, guard);
    const record = f.state.hobkins[id];
    assert.equal(run, null);
    assert.equal(record.state, 'waiting');
    assert.equal(record.compute?.machine?.name, fields.machine?.name);
    assert.equal(record.compute?.subagentMachine?.name, fields.subagentMachine?.name);
  }
  await f.h.reconcileCompute(); await f.tick();
  for (const calls of [f.models, f.accepts, f.dispatches, f.probes, readJobs(f.root)]) assert.deepEqual(calls, []);
});

for (const [label, empty, testing] of [['plain chat', false], ['seeded workspace', false, false], ['empty testing workspace', true, true]]) {
  test(`approved ${label} recovers only the original destination, scope and committed input`, async t => {
    const f = await fixture(t);
    const { args, guard } = f.prepare({ ...(empty ? { cwd: '~' } : {}),
      ...(testing !== undefined ? { workspace: { name: 'trial', source: empty ? 'empty' : 'project', testing } } : {}) });
    const receipt = await f.h.startBound(args, guard);
    assert.equal(receipt.run, `hobkin:${receipt.id}:1`);
    assert.deepEqual(f.accepts, []); // durable admission is not itself a transfer
    await f.h.reconcileCompute();
    f.changeEpoch();
    await f.open(); // recovery resumes this exact admission, not ambient approval for another one
    const result = await f.tick();
    assert.equal(result.sent.length, 1);
    const [accepted] = f.accepts;
    assert.equal(accepted.machine, f.target.name);
    assert.equal(accepted.source, !empty);
    assert.equal(accepted.job.revision, empty ? null : f.revision);
    assert.equal(accepted.job.profile.kind, testing === undefined ? CHAT : testing ? TEST_CHAT : WORKSPACE_CHAT);
    assert.equal(accepted.job.brief, args.text);
    assert.ok(!JSON.stringify(accepted.job).includes(f.root));
    assert.ok(!JSON.stringify(accepted.job).includes(f.project));
    assert.deepEqual(f.models, []);
  });
}

test('a sealed plain chat grant cannot be spent for another start, even before its first pool submission', async t => {
  const f = await fixture(t), { args, guard } = f.prepare();
  const first = await f.h.startBound(args, guard);
  const waiting = f.prepare({ text: undefined });
  const other = await f.h.startBound(waiting.args, waiting.guard);
  const second = await f.h.sayOnCompute(other.id, { text: 'Different first message' }, f.target);
  const record = f.state.hobkins[first.id], run = f.state.runs[first.run], replacement = f.state.hobkins[other.id];
  assert.match(record.workspaceGrant, /^[a-f0-9]{64}$/);
  assert.notEqual(record.workspaceGrant, replacement.workspaceGrant);
  assert.equal(f.state.runs[second.run].workspaceGrant, replacement.workspaceGrant);
  record.compute = replacement.compute;
  assert.throws(() => chatJob(f.root, record, run), /window|grant/);
  record.workspaceGrant = replacement.workspaceGrant;
  assert.throws(() => chatJob(f.root, record, run), /window|grant/);
  assert.deepEqual(readJobs(f.root), []);
  assert.deepEqual(f.accepts, []);
});

test('losing the durable grant after the ordinary chat probe owner snapshot still fences the actual wire call', async t => {
  const f = await fixture(t), { args, guard } = f.prepare();
  const { run } = await f.h.startBound(args, guard);
  await f.h.reconcileCompute();
  f.hooks.probe = () => {
    const document = f.runtime.document;
    f.runtime.document = async () => {
      f.runtime.document = document;
      const lastGood = await document();
      delete f.state.runs[run].workspaceGrant;
      return lastGood; // the preliminary asynchronous grant check still sees its original snapshot
    };
  };
  assert.deepEqual((await f.tick()).sent, []);
  assert.equal(readJobs(f.root)[0].state, 'refused');
  assert.deepEqual(f.accepts, []); assert.deepEqual(f.models, []);
});

test('a closed home holds a bound ordinary turn until its exact grant reopens', async t => {
  const f = await fixture(t), { args, guard } = f.prepare();
  await f.h.startBound(args, guard); await f.h.reconcileCompute();
  f.hooks.probe = () => { f.runtime.closing = true; };
  assert.deepEqual((await f.tick()).sent, []);
  const [held] = readJobs(f.root);
  assert.equal(held.state, 'queued'); assert.match(held.reason, /window/); assert.deepEqual(f.accepts, []);
  f.runtime.closing = false; f.changeEpoch(); await f.open();
  assert.deepEqual((await f.tick()).sent, [held.id]);
  assert.equal(f.accepts[0].job.brief, args.text);
});

test('a recovering store waits for window installation and rechecks an early close before the runner stops', async t => {
  const f = await fixture(t), { args, guard } = f.prepare();
  await f.h.startBound(args, guard); await f.h.reconcileCompute();
  f.windowOwner.installed = false; await f.open();
  assert.deepEqual((await f.tick()).sent, []);
  const [held] = readJobs(f.root);
  assert.equal(held.state, 'queued'); assert.deepEqual(f.probes, []);
  f.windowOwner.installed = true;
  f.hooks.probe = () => { f.hooks.admission = () => { f.windowOwner.installed = false; }; };
  assert.deepEqual((await f.tick()).sent, []);
  assert.equal(f.probes.length, 1); assert.equal(readJobs(f.root)[0].state, 'queued'); assert.deepEqual(f.accepts, []);
  f.windowOwner.installed = true; await f.open();
  assert.deepEqual((await f.tick()).sent, [held.id]);
  assert.equal(f.accepts[0].job.revision, f.revision);
});

for (const transition of ['runner-stop', 'owner-fault', 'owner-replaced']) {
  test(`an ordinary chat cannot transfer when ${transition} crosses its final owner check`, async t => {
    const f = await fixture(t), { args, guard } = f.prepare();
    await f.h.startBound(args, guard); await f.h.reconcileCompute();
    f.hooks.probe = () => {
      // The preliminary snapshot is good. While the final check is queued on the store's serialized line,
      // teardown begins (or even another window looking at this same fixture store replaces the old one).
      f.hooks.admission = async () => {
        if (transition === 'runner-stop') f.runner.stopped = true;
        else if (transition === 'owner-fault') f.runtime.fault = Error('fixture owner lost its lock');
        else await f.open();
      };
    };
    const tick = await f.tick();
    assert.equal(f.probes.length, 1);
    assert.deepEqual(tick.sent, []);
    assert.deepEqual(f.accepts, []);
    assert.equal(readJobs(f.root)[0].state, 'queued');
  });
}

test('pre-existing unsealed ordinary chat still sends its pinned revision without reopening a window', async t => {
  const f = await fixture(t), { args } = f.prepare();
  const { id, run } = await f.h.startOnCompute(args);
  assert.equal(f.state.hobkins[id].workspaceGrant, undefined); assert.equal(f.state.runs[run].workspaceGrant, undefined);
  await f.h.reconcileCompute(); f.runtime.closing = true; f.head(f.next);
  assert.equal((await f.tick()).sent.length, 1);
  assert.equal(f.accepts[0].job.revision, f.revision);
});

for (const drift of ['revision', 'endpoint']) test(`a changed ${drift} during the authenticated model probe never receives source or a first turn`, async t => {
  const f = await fixture(t), { args, guard } = f.prepare();
  await f.h.startBound(args, guard);
  await f.h.reconcileCompute();
  f.hooks.probe = () => drift === 'revision' ? f.head(f.next) : f.pair({ link: { kind: 'local', home: 'replacement' } });
  assert.deepEqual((await f.tick()).sent, []);
  assert.equal(f.probes.length, 1);
  assert.deepEqual(f.accepts, []);
  assert.deepEqual(f.models, []);
});

test('a parent cannot start a model on a changed first-turn placement or select a new helper endpoint later', async t => {
  const f = await fixture(t), { args, guard } = f.prepare({ machine: undefined, subagentMachine: f.target });
  const parentChecks = [];
  f.hooks.beforeModel = () => {
    const [request] = f.dispatches, grant = request.subagentCompute;
    const authorizes = () => currentChildGrant(f.state, request.id, request.harnessId, request.cwd, grant);
    parentChecks.push(authorizes());
    const parent = f.state.hobkins[request.hobkin.id];
    parent.compute.subagentMachine.endpointId = '0'.repeat(64);
    parentChecks.push(authorizes());
    parent.compute.subagentMachine.endpointId = grant.endpointId;
    f.head(f.next);
  };
  const { id, run } = await f.h.startBound(args, guard);
  await f.h.idle();
  assert.deepEqual(parentChecks, [true, false]);
  assert.equal(f.state.runs[run].status, 'failed');
  assert.equal(f.state.hobkins[id].run, null);
  assert.deepEqual(f.models, []);
  assert.deepEqual(readJobs(f.root), []);
  f.head();
  const grant = f.dispatches[0].subagentCompute;
  assert.match(grant.endpointId, /^[a-f0-9]{64}$/);
  f.pair({ link: { kind: 'local', home: 'replacement' } });
  const child = createExternalChildAdapter({ root: f.root, runId: run, grant, authorize: () => true,
    cwd: f.cwd, model: args.engine.model, effort: args.engine.effort });
  const identity = { id: randomUUID(), depth: 1, parentId: run, rootId: run, allowHelpers: false };
  await assert.rejects(child.start(identity, 'Fixture instructions', () => true).result, /endpoint/);
  assert.deepEqual(readJobs(f.root), []);
  assert.deepEqual(f.accepts, []);
});
