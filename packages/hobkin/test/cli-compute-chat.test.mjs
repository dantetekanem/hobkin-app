import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { initialize } from '../src/cli/config.mjs';
import { HobkinRuntime } from '../src/cli/runtime.mjs';
import { Hobkins } from '../src/cli/hobkins.mjs';
import { poolFolder, readJob, readJobs, writeJob, writePrivate } from '../src/cli/pool/jobs.mjs';
import { submitJob, tickPool } from '../src/cli/pool/coordinator.mjs';
import { tokenHash } from '../src/cli/pool/protocol.mjs';
import { authenticatedRequest, signReply } from '../src/cli/pool/profile-wire.mjs';
import { poolMachines } from '../src/cli/pool/machines.mjs';
import { removeAfterTests } from './helpers/fixture-home.mjs';

async function fixture(t, { checkout = true } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-chat-route-')));
  removeAfterTests(base);
  const root = join(base, 'home'), project = join(base, 'repo'), cwd = join(project, 'src');
  const metadataHome = join(base, 'no-such-Mac-home'); // Empty mode must work without even a directory to inspect.
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, 'readme'), 'committed');
  const git = (...args) => execFileSync('git', args, { cwd: project });
  if (checkout) {
    git('init', '-q'); git('add', 'src'); git('-c', 'user.name=fixture', '-c', 'user.email=test@invalid', 'commit', '-qm', 'fixture');
  }
  const config = initialize(root, { cwd });
  const target = { name: 'test', workerId: randomUUID(), pairedAt: new Date().toISOString() };
  const machine = { ...target, link: { kind: 'local', home: join(base, 'worker') }, token: 'ab'.repeat(32), projects: [project], slots: 1 };
  const pair = (changes = {}) => writePrivate(join(poolFolder(root), 'machines.json'), JSON.stringify({ test: { ...machine, ...changes } }));
  pair();
  target.pairingId = poolMachines(root).test.pairingId;
  const advertise = (...capabilities) => writePrivate(join(poolFolder(root), 'contact.json'), JSON.stringify({ test: { reachable: true, facts: { capabilities } } }));
  advertise('durable-chat-v1', 'owned-subagent-v1');
  const engine = { kind: 'pi', model: 'fixture/test', effort: 'low' };
  let runtime;
  const localCalls = [];
  const runner = { runHarness(request) { localCalls.push(request); throw Error('unexpected local model'); } };
  const open = async () => {
    await runtime?.close();
    runtime = await HobkinRuntime.open(root, config, {});
    const h = new Hobkins({ root, runtime, config: () => config, runner, warms: true, ...(!checkout && { home: metadataHome }) });
    await h.open();
    return h;
  };
  t.after(() => runtime?.close());
  return { root, project, target, metadataHome, localCalls, args:{cwd, engine, machine:target}, advertise, pair, open, h: await open() };
}

function finish(root, job, text) {
  writeJob(root, { ...job, state: 'finished', machine: job.pin, workerId: job.expectedWorkerId, profileReceipt: { workerId:job.expectedWorkerId, fingerprint:job.fingerprint, sessionId:job.profile.thread }, result: { outcome:'finished', text }, toldAt:new Date().toISOString() });
}

// A simulated authenticated peer. It keeps a transcript by worker thread, not by Mac conversation/id,
// so the second answer depends on which thread and words actually crossed the pool boundary.
function chatWorker(f, kind = 'durable-chat-v1', onProbe) {
  const calls = [], threads = new Map(), jobs = new Map();
  const key = tokenHash('ab'.repeat(32));
  const worker = { id: f.target.workerId };
  const link = { async call(machine, request, source) {
    const { op } = request;
    if (op === 'hello') return { ok: true, reply: { ok: true, paired:true, worker, capabilities:[kind] } };
    assert.ok(authenticatedRequest(key, request));
    let body = { ok:true };
    if (op === 'accept-profile') {
      const { id, brief, profile } = request.job;
      assert.equal(profile.kind, kind);
      assert.equal(request.job.title, kind);
      if (profile.source === 'empty') {
        assert.equal(request.job.revision, null);
        assert.equal(request.source, undefined);
        assert.equal(source, null);
        assert.ok(!JSON.stringify(request).includes(f.metadataHome));
      }
      assert.ok(!JSON.stringify(request.job).includes(f.root));
      calls.push({ brief, source: Boolean(source), profile });
      const turns = threads.get(profile.thread) ?? [];
      turns.push(brief);
      threads.set(profile.thread, turns);
      const job = { id, fingerprint: request.fingerprint, state:'finished', executions:1, sessionId:profile.thread };
      jobs.set(id,{ job, result:{outcome:'finished', text:turns.join(' then ')} });
      body.receipt = { jobId:id, fingerprint:request.fingerprint, state:'accepted' };
    } else if (op === 'status-profile' || op === 'result-profile') Object.assign(body, jobs.get(request.jobId));
    else { assert.equal(op,'profile-probe'); await onProbe?.(); }
    return { ok:true, reply:{ ...signReply(key, request, body), worker } };
  }};
  return { calls, tick: () => tickPool({ root:f.root, link, pollMs:0 }) };
}

for (const [kind, source, testing] of [
  ['durable-chat-v1', null, false], ['workspace-chat-v1', 'project', false], ['test-chat-v1', 'empty', true],
]) test(`${kind}: two external turns share one worker thread across restart, without local dispatch`, async t => {
  const empty = source === 'empty';
  const f = await fixture(t, { checkout: !empty });
  if (empty) f.pair({ projects: [] });
  f.advertise(kind);
  const worker = chatWorker(f, kind);
  const workspace = { name: 'Sandbox_1', source, testing };
  const { id } = source ? await f.h.startWorkspaceOnCompute({ ...f.args, cwd: empty ? f.metadataHome : f.args.cwd, workspace }) : await f.h.startOnCompute(f.args);
  await f.h.pageShown(id);
  assert.deepEqual(readJobs(f.root), []);
  assert.deepEqual((await f.h.read(id)).hobkin.machine, f.target);
  await assert.rejects(f.h.tell(id, {text:'private directions'}), /user|window/i);
  await assert.rejects(f.h.say(id,{text:'unauthorized'}), /window/i);
  await assert.rejects(f.h.sayOnCompute(id,{text:'stale destination'}, { ...f.target, pairingId: '0'.repeat(64) }), /pair|destination/i);
  await assert.rejects(f.h.sayOnCompute(id,{text:'/run'},f.target), /slash/i);
  await assert.rejects(f.h.sayOnCompute(id, { text: 'upgrade this turn', workspace: { ...workspace, testing: true } }, f.target), /chosen only/i);
  const words = { text:'Only these first words', noteId:randomUUID() };
  const first = await f.h.sayOnCompute(id, words, f.target);
  await f.h.tick();
  const [job] = readJobs(f.root);
  assert.ok(job, (await f.h.read(id)).turns[0]?.error ?? 'The first worker turn must create a pool job.');
  assert.equal(readFileSync(job.briefFile,'utf8'),words.text);
  assert.equal(job.profile.kind, kind);
  assert.equal(job.profile.relativeCwd, empty ? '.' : 'src');
  if (source) assert.deepEqual([job.profile.workspaceName, job.profile.source], [workspace.name, source]);
  if (empty) {
    assert.equal(job.cwd, null);
    assert.equal(job.top, null);
    assert.equal(job.revision, null);
    assert.equal(job.project, `worker-workspace:${job.profile.thread}`);
  }
  assert.equal(job.profile.turn,1);
  assert.equal(job.expectedWorkerId,f.target.workerId);
  assert.equal(job.expectedPairedAt,f.target.pairedAt);
  await assert.rejects(f.h.sayOnCompute(id,{text:'do not steer'},f.target), /working|wait/i);
  if (source) {
    await f.h.runtime.close();
    assert.deepEqual((await worker.tick()).sent, []);
    assert.match(readJob(f.root, job.id).reason, /window/i);
    await f.open(); // Restore the window's original grant for the still-queued job.
  }
  assert.deepEqual((await worker.tick()).sent,[job.id]);
  const reopened = await f.open(); // Recover the accepted job from its receipt, without another execution.
  assert.equal((await reopened.read(id)).turns[0].status, 'running');
  const receipt = await worker.tick();
  assert.deepEqual(receipt.ended,[job.id], readJob(f.root,job.id).contact?.message);
  await reopened.tick();
  assert.equal((await reopened.read(id)).turns[0].reply,words.text);
  assert.deepEqual(await reopened.sayOnCompute(id, words, f.target),first);
  await reopened.end(id); await reopened.reopen(id);
  await reopened.sayOnCompute(id,{text:'Second words'},f.target);
  await reopened.tick();
  const next = readJobs(f.root).find(each => each.id !== job.id);
  assert.deepEqual(next.profile, {...job.profile, turn:2});
  assert.equal(next.revision,job.revision);
  assert.equal(readFileSync(next.briefFile,'utf8'),'Second words');
  assert.deepEqual((await worker.tick()).sent,[next.id]);
  assert.deepEqual((await worker.tick()).ended,[next.id]);
  await reopened.tick();
  assert.equal((await reopened.read(id)).turns[1].reply,`${words.text} then Second words`);
  assert.deepEqual(worker.calls.map(({ brief,source }) => [brief,source]),[[words.text,!empty],['Second words',false]]);
  assert.deepEqual(f.localCalls, []);
});

test('blank workspace authority cannot be inferred from old capabilities, a generic submission, or an arbitrary cwd', async t => {
  const f = await fixture(t, { checkout: false });
  f.pair({ projects: [] });
  const workspace = { name: 'scratch', source: 'empty', testing: false };
  const args = { ...f.args, cwd: f.metadataHome, workspace };
  await assert.rejects(f.h.start({ ...args, machine: undefined }), /window|workspace/i);
  await assert.rejects(f.h.startOnCompute(args), /workspace/i);
  await assert.rejects(f.h.startWorkspaceOnCompute(args), /support|advertise/i);
  f.advertise('workspace-chat-v1');
  for (const change of [
    { machine: undefined }, { subagentMachine: f.target }, { cwd: f.args.cwd },
    { workspace: { ...workspace, name: '../else' } }, { workspace: { ...workspace, testing: null } },
    { workspace: { ...workspace, testing: true } }, { workspace: { ...workspace, extra: true } },
  ]) await assert.rejects(f.h.startWorkspaceOnCompute({ ...args, ...change }));
  const { id } = await f.h.startWorkspaceOnCompute({ ...args, text: 'Start here' });
  await f.h.tick();
  const [job] = readJobs(f.root);
  assert.ok(job);
  assert.throws(() => submitJob(f.root, { ...job, expectedPairingId: job.pairingId, expectedProject: job.project }, { authorizeDispatch: () => true }), /window|owner|authoriz/i);
  assert.throws(() => submitJob(f.root, { workspace, briefFile: job.briefFile, cwd: f.metadataHome }), /workspace|window/i);
  assert.throws(() => submitJob(f.root, { ...job, profile: { ...job.profile, kind: 'durable-chat-v1' }, cwd: f.metadataHome }), /invalid.*profile/i);
  f.pair({ revokedAt: Date.now() });
  const worker = chatWorker(f, 'workspace-chat-v1');
  assert.deepEqual((await worker.tick()).sent, []);
  await f.h.tick();
  assert.match((await f.h.read(id)).turns[0].error, /revok|allow/i);
  assert.deepEqual(worker.calls, []);
  assert.deepEqual(f.localCalls, []);
});

test('a window grant pins the worker endpoint and cannot authorize a turn that lost its original window ownership', async t => {
  const f = await fixture(t, { checkout: false });
  f.advertise('workspace-chat-v1'); f.pair({ projects: [] });
  const args = { ...f.args, cwd: f.metadataHome, workspace: { name: 'private', source: 'empty', testing: false } };
  const { id } = await f.h.startWorkspaceOnCompute(args);
  f.pair({ projects: [], link: { kind: 'local', home: join(f.root, 'different-worker-home') } });
  await assert.rejects(f.h.sayOnCompute(id, { text: 'do not send elsewhere' }, f.target), /pair|endpoint/i);
  f.pair({ projects: [] });
  const { run } = await f.h.sayOnCompute(id, { text: 'original words' }, f.target);
  await f.h.tick();
  const worker = chatWorker(f, 'workspace-chat-v1', () => f.h.runtime.change(state => { delete state.runs[run].workspaceGrant; }));
  assert.deepEqual((await worker.tick()).sent, []);
  assert.deepEqual(worker.calls, []);
  const [refused] = readJobs(f.root);
  assert.equal(refused.state, 'refused');
  assert.match(refused.reason, /window|own/i);
});

test('stopping an empty workspace while the worker proves its capability confirms cancellation without sending the turn', async t => {
  const f = await fixture(t, { checkout: false });
  f.advertise('test-chat-v1'); f.pair({ projects: [] });
  const workspace = { name: 'test', source: 'empty', testing: true };
  const { id, run } = await f.h.startWorkspaceOnCompute({ ...f.args, cwd: f.metadataHome, workspace, text: 'Never sent' });
  await f.h.tick();
  const worker = chatWorker(f, 'test-chat-v1', () => f.h.stopOnCompute(id, run));
  assert.deepEqual((await worker.tick()).sent, []);
  await f.h.tick();
  assert.equal((await f.h.read(id)).turns[0].status, 'interrupted');
  assert.equal(readJobs(f.root)[0].cancel.state, 'confirmed');
  assert.deepEqual(worker.calls, []);
});

test('a seeded testing chat rechecks its exact project grant after probing, before sending any bytes', async t => {
  const f = await fixture(t);
  const args = { ...f.args, workspace: { name: 'tests', source: 'project', testing: true }, text: 'Run the tests' };
  f.advertise('test-chat-v1');
  f.pair({ projects: [] });
  await assert.rejects(f.h.startWorkspaceOnCompute(args), /allow|project/i);
  f.pair();
  await f.h.startWorkspaceOnCompute(args);
  await f.h.tick();
  const worker = chatWorker(f, 'test-chat-v1', () => f.pair({ projects: [] }));
  assert.deepEqual((await worker.tick()).sent, []);
  assert.deepEqual(worker.calls, []);
  assert.equal(readJobs(f.root)[0].state, 'refused');
});

test('granting only a child destination keeps the parent local and records the child grant on the admitted run', async t => {
  const f = await fixture(t);
  const { cwd, engine } = f.args;
  await assert.rejects(f.h.startOnCompute({cwd,engine:{kind:'claude'},machine:f.target}),/Pi/);
  await assert.rejects(f.h.startOnCompute({...f.args,subagentMachine:f.target}),/subagents/);
  await assert.rejects(f.h.startOnCompute({...f.args,cwd:f.root}),/checkout|folder/);
  f.h.runner.inboxes = new Map();
  const requests = [];
  f.h.runner.startTracked = request => { requests.push(request); return { work: Promise.resolve({...request,status:'completed',result:{text:'local answer'}}) }; };
  const { id } = await f.h.startOnCompute({cwd,engine,text:'user asks',subagentMachine:f.target});
  await f.h.idle();
  const [parent] = requests;
  assert.equal(parent.subagentCompute.workerId,f.target.workerId);
  assert.equal(parent.subagentCompute.project,f.project);
  assert.equal(parent.subagentCompute.relativeCwd,'src');
  assert.equal(parent.subagentCompute.pairedAt,f.target.pairedAt);
  assert.equal(parent.subagentCompute.pairingId,f.target.pairingId);
  assert.equal((await f.h.read(id)).hobkin.subagentMachine, undefined);
  await f.h.say(id, { text: 'next run is local' });
  await f.h.idle();
  assert.equal(requests[1].subagentCompute, undefined);
  assert.equal((await f.h.read(id)).hobkin.last.said,'local answer');
  assert.equal(readJobs(f.root).length,0);
});

test('re-pair and revoked projects cannot receive new user turns', async t => {
  const f = await fixture(t);
  const { id } = await f.h.startOnCompute(f.args);
  f.pair({token:'cd'.repeat(32)});
  await assert.rejects(f.h.sayOnCompute(id,{text:'not even the same worker with a new pairing'},f.target), /pair/i);
  f.pair({workerId:randomUUID()});
  await assert.rejects(f.h.sayOnCompute(id,{text:'not for a replacement'},f.target), /pair|worker/i);
  f.pair({projects:[]});
  await assert.rejects(f.h.sayOnCompute(id,{text:'not authorized now'},f.target), /allow|project/i);
  assert.equal((await f.h.read(id)).turns.length,0);
  assert.equal(readJobs(f.root).length,0);
});

test('Stop before the first tick cancels locally without submitting; an unknown submitted outcome is never replayed', async t => {
  const f = await fixture(t);
  const early = await f.h.startOnCompute({...f.args,text:'not sent'});
  await f.h.stopOnCompute(early.id,early.run);
  await f.h.tick();
  assert.equal(readJobs(f.root).length,0);
  assert.equal((await f.h.read(early.id)).turns[0].status,'interrupted');
  const started = await f.h.startOnCompute({...f.args,text:'submit once'});
  await f.h.tick();
  const [job] = readJobs(f.root);
  unlinkSync(join(poolFolder(f.root),'jobs',`${job.id}.json`));
  const reopened = await f.open();
  await reopened.tick();
  assert.match((await reopened.read(started.id)).turns[0].error,/unknown/i);
  assert.equal(readJobs(f.root).length,0);
});

test('ending an active chat requests cancellation without pretending it stopped', async t => {
  const f = await fixture(t);
  const {id} = await f.h.startOnCompute({...f.args,text:'first turn'});
  await f.h.tick();
  const [job] = readJobs(f.root);
  await assert.rejects(f.h.end(id), /cancel|stop/i);
  assert.equal(readJob(f.root,job.id).cancel.state,'pending');
  assert.equal((await f.h.read(id)).hobkin.state,'working');
  finish(f.root,job,'Finished before Stop');
  await f.h.tick();
  assert.equal((await f.h.read(id)).turns[0].reply,'Finished before Stop');
});
