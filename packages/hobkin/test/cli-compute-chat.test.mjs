import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { initialize } from '../src/cli/config.mjs';
import { HobkinRuntime } from '../src/cli/runtime.mjs';
import { Hobkins } from '../src/cli/hobkins.mjs';
import { currentChildGrant } from '../src/cli/owned-agent-external.mjs';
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
    mkdirSync(metadataHome);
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
    const h = new Hobkins({ root, runtime, config: () => config, runner, warms: true, home: metadataHome });
    await h.open();
    return h;
  };
  t.after(() => runtime?.close());
  return { root, project, target, metadataHome, localCalls, args:{cwd, engine, machine:target}, revision:checkout && git('rev-parse', 'HEAD').toString().trim(), advertise, pair, open, h: await open() };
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

const task = 'Check the project parser';
const proposal = `That needs the repo.\n\n\`\`\`hobkin-project\n${JSON.stringify({ project: 'repo', task })}\n\`\`\``;
const move = (f, fromRun) => ({ fromRun, cwd: f.project, revision: f.revision, task });

async function remoteProposal(f) {
  f.advertise('workspace-chat-v1', 'test-chat-v1', 'owned-subagent-v1');
  const { id, run } = await f.h.startWorkspaceOnCompute({ ...f.args, cwd: f.metadataHome,
    workspace: { name: 'initial', source: 'empty', testing: false }, text: 'Private first conversation' });
  await f.h.tick();
  const [job] = readJobs(f.root);
  finish(f.root, job, proposal);
  await f.h.tick();
  return { id, job, args: { ...move(f, run), expectedWorker: f.target, testing: true } };
}

test('confirming in the same worker chat starts exactly one fresh pinned project thread and resumes that thread after restart', async t => {
  const f = await fixture(t);
  const { id, job, args } = await remoteProposal(f);
  const first = await Promise.all([f.h.continueInProject(id, args), f.h.continueInProject(id, args)]);
  assert.deepEqual(first, [{ id, run: `hobkin:${id}:2` }, { id, run: `hobkin:${id}:2` }]);
  await assert.rejects(f.h.continueInProject(id, { ...args, task: 'Different task' }));
  const h = await f.open();
  assert.deepEqual(await h.continueInProject(id, args), first[0]);
  await h.tick();
  const seeded = readJobs(f.root).find(j => j.id !== job.id);
  assert.ok(seeded, (await h.read(id)).turns.at(-1).error ?? 'No project job was submitted.');
  assert.deepEqual([seeded.caller.run, seeded.profile.turn, seeded.profile.source, seeded.profile.kind], [first[0].run, 1, 'project', 'test-chat-v1']);
  assert.notEqual(seeded.profile.thread, job.profile.thread);
  assert.deepEqual([seeded.cwd, seeded.revision, seeded.pin, seeded.pairingId, seeded.endpointId], [f.project, f.revision, job.pin, job.pairingId, job.endpointId]);
  assert.equal(readFileSync(seeded.briefFile, 'utf8'), task);
  const worker = chatWorker(f, 'test-chat-v1');
  assert.deepEqual((await worker.tick()).sent, [seeded.id]);
  const reopened = await f.open();
  assert.deepEqual((await worker.tick()).ended, [seeded.id]);
  await reopened.tick();
  await reopened.sayOnCompute(id, { text: 'Next project question' }, f.target);
  await reopened.tick(); await worker.tick(); await worker.tick(); await reopened.tick();
  assert.deepEqual(worker.calls.map(c => [c.profile.thread, c.profile.turn, c.source, c.brief]), [
    [seeded.profile.thread, 1, true, task], [seeded.profile.thread, 2, false, 'Next project question'],
  ]);
  const { hobkin, turns } = await reopened.read(id);
  assert.deepEqual([hobkin.id, hobkin.cwd, hobkin.machine, hobkin.engine], [id, f.project, f.target, f.args.engine]);
  assert.deepEqual(turns.map(turn => turn.reply), [proposal, task, `${task} then Next project question`]);
  assert.equal(readFileSync(job.briefFile, 'utf8'), 'Private first conversation');
  assert.deepEqual(f.localCalls, []);
});

test('a project move refuses stale turns, source, pairing, extra capabilities and lost window grants without another dispatch', async t => {
  const f = await fixture(t);
  const { id, args } = await remoteProposal(f);
  for (const change of [{ fromRun: `hobkin:${id}:8` }, { cwd: f.args.cwd }, { cwd: f.root }, { revision: 'a'.repeat(40) },
    { expectedWorker: undefined }, { expectedWorker: { ...f.target, workerId: randomUUID() } }, { subagentMachine: f.target }, { task: '/run something' }]) {
    await assert.rejects(f.h.continueInProject(id, { ...args, ...change }));
  }
  for (const change of [{ token: 'cd'.repeat(32) }, { link: { kind: 'local', home: join(f.project, 'other') } }, { projects: [] }, { revokedAt: Date.now() }]) {
    f.pair(change);
    await assert.rejects(f.h.continueInProject(id, args));
  }
  f.pair();
  f.advertise('workspace-chat-v1');
  await assert.rejects(f.h.continueInProject(id, args));
  f.advertise('workspace-chat-v1', 'test-chat-v1');
  await f.h.runtime.change(state => { delete state.runs[args.fromRun].workspaceGrant; });
  await assert.rejects(f.h.continueInProject(id, args));
  assert.equal((await f.h.read(id)).hobkin.turns, 1);
  assert.equal(readJobs(f.root).length, 1);
  assert.deepEqual(f.localCalls, []);
});

for (const interrupt of ['stop', 'new HEAD', 'lost approval']) {
  test(`a confirmed move rechecks ${interrupt} after the worker probe and transfers nothing`, async t => {
    const f = await fixture(t), { id, args } = await remoteProposal(f);
    const { run } = await f.h.continueInProject(id, args);
    await f.h.tick();
    const worker = chatWorker(f, 'test-chat-v1', () => {
      if (interrupt === 'stop') return f.h.stopOnCompute(id, run);
      if (interrupt === 'lost approval') return f.h.runtime.change(state => { delete state.hobkins[id].handoff; });
      execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=test@invalid', 'commit', '--allow-empty', '-qm', 'new HEAD'], { cwd: f.project });
    });
    assert.deepEqual((await worker.tick()).sent, []);
    await f.h.tick();
    assert.equal((await f.h.read(id)).turns.at(-1).status, interrupt === 'stop' ? 'interrupted' : 'failed');
    assert.deepEqual(worker.calls, []);
    assert.deepEqual(f.localCalls, []);
  });
}

function localTurns(h, reply) {
  const calls = [];
  h.warms = false;
  h.runner.inboxes = new Map();
  h.runner.startTracked = (request, effect) => ({ work: h.runtime.dispatch(request, effect) });
  h.runner.runHarness = async request => {
    calls.push(request);
    return { status: 'completed', text: await reply(request), sessionId: request.resume ?? randomUUID() };
  };
  return calls;
}

for (const engine of [{ kind: 'claude', model: 'opus', effort: 'high' }, { kind: 'tier', tier: 'mid' }]) {
  test(`a ${engine.kind} project move resets the engine context, keeps all turns, and rejects stale and duplicate approvals`, async t => {
    const f = await fixture(t);
    const h = f.h, calls = localTurns(h, () => proposal);
    const { id } = await h.start({ cwd: f.metadataHome, engine, text: 'First home context' });
    await h.idle();
    const { run } = await h.say(id, { text: 'Another home question' });
    await h.idle();
    await assert.rejects(h.continueInProject(id, move(f, `hobkin:${id}:1`)));
    const args = move(f, run);
    await Promise.all([h.continueInProject(id, args), h.continueInProject(id, args)]);
    await h.idle();
    const { turns, hobkin } = await h.read(id);
    assert.deepEqual(turns.map(turn => turn.asked), ['First home context', 'Another home question', task]);
    assert.deepEqual([hobkin.id, hobkin.engine, hobkin.cwd, hobkin.projectSessionTurn], [id, engine, f.project, 3]);
    const [first, second, moved] = calls;
    assert.equal(calls.length, 3);
    assert.equal(first.sessionFile, second.sessionFile);
    assert.notEqual(moved.sessionFile, second.sessionFile);
    assert.deepEqual([moved.cwd, moved.prompt, moved.resume, moved.harness, moved.claude, moved.model, moved.effort],
      [f.project, task, undefined, first.harness, first.claude, first.model, first.effort]);
    assert.deepEqual(await h.continueInProject(id, args), { id, run: `hobkin:${id}:3` });
    await assert.rejects(h.continueInProject(id, { ...args, task: 'Different task' }));
    await h.say(id, { text: 'Stay here' }); await h.idle();
    assert.equal(calls[3].sessionFile, join(f.root, 'hobkins', `${id}-3.jsonl`));
    assert.equal(calls[3].sessionFile, moved.sessionFile);
    assert.equal(calls[3].cwd, f.project);
    const state = await h.runtime.state();
    assert.deepEqual([1, 2, 3, 4].map(n => state.runs[`hobkin:${id}:${n}`].hobkin.projectSessionTurn), [undefined, undefined, 3, 3]);
    assert.equal(second.env.HOBKIN_TURN, first.env.HOBKIN_TURN);
    assert.notEqual(moved.env.HOBKIN_TURN, first.env.HOBKIN_TURN);
    assert.equal(calls[3].env.HOBKIN_TURN, moved.env.HOBKIN_TURN);
    if (engine.kind === 'claude') assert.notEqual(calls[3].resume, second.resume);
    await h.end(id);
    await assert.rejects(h.continueInProject(id, args), /ended/i);
  });
}

test('a folderless Autoresearch chat discusses goals in Home and starts its loop only in the approved checkout', async t => {
  const f = await fixture(t), h = f.h;
  const calls = localTurns(h, () => proposal);
  const alias = join(f.root, 'home-alias');
  symlinkSync(f.metadataHome, alias, 'dir');
  const { id } = await h.start({ cwd: alias, engine: f.args.engine, mode: 'autoresearch' });
  await h.say(id, { text: 'Optimize this parser' }); await h.idle();
  const { run } = await h.say(id, { text: '/autoresearch optimize the parser' }); await h.idle();
  for (const call of calls) {
    assert.equal(realpathSync(call.cwd), f.metadataHome);
    assert.doesNotMatch(call.prompt.trimStart(), /^\//);
    assert.match(call.prompt, /project/i);
  }
  await h.continueInProject(id, move(f, run)); await h.idle();
  assert.deepEqual([calls[2].cwd, calls[2].prompt, (await h.read(id)).hobkin.mode], [f.project, `/autoresearch ${task}`, 'autoresearch']);
});

test('a Home message racing with project approval is not admitted to the project session', async t => {
  const f = await fixture(t), h = f.h;
  const calls = localTurns(h, () => proposal);
  const { id, run } = await h.start({ cwd: f.metadataHome, engine: f.args.engine, text: 'First question' }); await h.idle();
  const state = h.runtime.state.bind(h.runtime), old = await state(), release = Promise.withResolvers();
  h.runtime.state = () => { h.runtime.state = state; return release.promise; };
  const pending = h.say(id, { text: 'This was meant for Home' });
  await h.continueInProject(id, move(f, run)); await h.idle();
  release.resolve(old);
  await assert.rejects(pending, /changed|project/i);
  assert.deepEqual(calls.map(c => c.prompt), ['First question', task]);
});

test('neither changing the proposing engine nor an agent-origin turn can authorize a project continuation', async t => {
  const f = await fixture(t), h = f.h;
  const calls = localTurns(h, () => proposal);
  const { id, run } = await h.start({ cwd: f.metadataHome, engine: f.args.engine, text: 'Propose a project' }); await h.idle();
  await h.changeEngine(id, { effort: 'high' });
  await assert.rejects(h.continueInProject(id, move(f, run)), /engine/i);
  const told = await h.tell(id, { text: 'Suggest a project' }); await h.idle();
  await assert.rejects(h.continueInProject(id, move(f, told.run)), /user turn/i);
  assert.deepEqual(calls.map(c => c.cwd), [f.metadataHome, f.metadataHome]);
});

test('only the approved project turn can use its optional child grant; worker capability failures never start a local continuation', async t => {
  const f = await fixture(t), h = f.h, started = Promise.withResolvers(), release = Promise.withResolvers();
  const calls = localTurns(h, request => { if (request.cwd !== f.project) return proposal; started.resolve(request); return release.promise; });
  const { id, run } = await h.start({ cwd: f.metadataHome, engine: f.args.engine, text: 'This needs the repo' }); await h.idle();
  const args = { ...move(f, run), subagentMachine: f.target };
  f.pair({ projects: [] });
  await assert.rejects(h.continueInProject(id, args));
  assert.equal(calls.length, 1);
  f.pair();
  const accepted = await h.continueInProject(id, args);
  const request = await started.promise;
  const doc = await h.runtime.state(), grant = doc.runs[accepted.run].subagentCompute;
  assert.equal(currentChildGrant(doc, accepted.run, request.id, request.cwd, grant), true);
  release.resolve('Done'); await h.idle();
  assert.equal((await h.read(id)).hobkin.subagentMachine, undefined);
  const next = await h.say(id, { text: 'No child this time' }); await h.idle();
  assert.equal((await h.runtime.state()).runs[next.run].subagentCompute, undefined);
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
