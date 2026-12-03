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
import { tickPool } from '../src/cli/pool/coordinator.mjs';
import { tokenHash } from '../src/cli/pool/protocol.mjs';
import { authenticatedRequest, signReply } from '../src/cli/pool/profile-wire.mjs';
import { poolMachines } from '../src/cli/pool/machines.mjs';
import { removeAfterTests } from './helpers/fixture-home.mjs';

async function fixture(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-chat-route-')));
  removeAfterTests(base);
  const root = join(base, 'home'), project = join(base, 'repo'), cwd = join(project, 'src');
  mkdirSync(cwd, { recursive: true });
  writeFileSync(join(cwd, 'readme'), 'committed');
  const git = (...args) => execFileSync('git', args, { cwd: project });
  git('init', '-q'); git('add', 'src'); git('-c', 'user.name=fixture', '-c', 'user.email=test@invalid', 'commit', '-qm', 'fixture');
  const config = initialize(root, { cwd });
  const target = { name: 'test', workerId: randomUUID(), pairedAt: new Date().toISOString() };
  const machine = { ...target, link: { kind: 'local', home: join(base, 'worker') }, token: 'ab'.repeat(32), projects: [project], slots: 1 };
  const pair = (changes = {}) => writePrivate(join(poolFolder(root), 'machines.json'), JSON.stringify({ test: { ...machine, ...changes } }));
  pair();
  target.pairingId = poolMachines(root).test.pairingId;
  writePrivate(join(poolFolder(root), 'contact.json'), JSON.stringify({test:{reachable:true, facts:{capabilities:['durable-chat-v1','owned-subagent-v1']}}}));
  const engine = { kind: 'pi', model: 'fixture/test', effort: 'low' };
  let runtime;
  const localCalls = [];
  const runner = { runHarness(request) { localCalls.push(request); throw Error('unexpected local model'); } };
  const open = async () => {
    await runtime?.close();
    runtime = await HobkinRuntime.open(root, config, {});
    const h = new Hobkins({ root, runtime, config: () => config, runner, warms: true });
    await h.open();
    return h;
  };
  t.after(() => runtime?.close());
  return { root, project, target, localCalls, args:{cwd, engine, machine:target}, pair, open, h: await open() };
}

function finish(root, job, text) {
  writeJob(root, { ...job, state: 'finished', machine: job.pin, workerId: job.expectedWorkerId, profileReceipt: { workerId:job.expectedWorkerId, fingerprint:job.fingerprint, sessionId:job.profile.thread }, result: { outcome:'finished', text }, toldAt:new Date().toISOString() });
}

// A simulated authenticated peer. It keeps a transcript by worker thread, not by Mac conversation/id,
// so the second answer depends on which thread and words actually crossed the pool boundary.
function chatWorker(f) {
  const calls = [], threads = new Map(), jobs = new Map();
  const key = tokenHash('ab'.repeat(32));
  const worker = { id: f.target.workerId };
  const link = { async call(machine, request, source) {
    const { op } = request;
    if (op === 'hello') return { ok: true, reply: { ok: true, paired:true, worker, capabilities:['durable-chat-v1'] } };
    assert.ok(authenticatedRequest(key, request));
    let body = { ok:true };
    if (op === 'accept-profile') {
      const { id, brief, profile } = request.job;
      assert.equal(profile.kind,'durable-chat-v1');
      assert.equal(request.job.title, 'durable-chat-v1');
      assert.ok(!JSON.stringify(request.job).includes(f.root));
      calls.push({ brief, source: Boolean(source), profile });
      const turns = threads.get(profile.thread) ?? [];
      turns.push(brief);
      threads.set(profile.thread, turns);
      const job = { id, fingerprint: request.fingerprint, state:'finished', executions:1, sessionId:profile.thread };
      jobs.set(id,{ job, result:{outcome:'finished', text:turns.join(' then ')} });
      body.receipt = { jobId:id, fingerprint:request.fingerprint, state:'accepted' };
    } else if (op === 'status-profile' || op === 'result-profile') Object.assign(body, jobs.get(request.jobId));
    else assert.equal(op,'profile-probe');
    return { ok:true, reply:{ ...signReply(key, request, body), worker } };
  }};
  return { calls, tick: () => tickPool({ root:f.root, link, pollMs:0 }) };
}

test('two external turns share one worker thread; archived results survive restart without locally dispatching', async t => {
  const f = await fixture(t);
  const worker = chatWorker(f);
  const { id } = await f.h.startOnCompute(f.args);
  await f.h.pageShown(id);
  assert.deepEqual(readJobs(f.root), []);
  assert.deepEqual((await f.h.read(id)).hobkin.machine, f.target);
  await assert.rejects(f.h.tell(id, {text:'private directions'}), /user|window/i);
  await assert.rejects(f.h.say(id,{text:'unauthorized'}), /window/i);
  await assert.rejects(f.h.sayOnCompute(id,{text:'stale destination'}, { ...f.target, pairingId: '0'.repeat(64) }), /pair|destination/i);
  await assert.rejects(f.h.sayOnCompute(id,{text:'/run'},f.target), /slash/i);
  const words = { text:'Only these first words', noteId:randomUUID() };
  const first = await f.h.sayOnCompute(id, words, f.target);
  await f.h.tick();
  const [job] = readJobs(f.root);
  assert.ok(job, (await f.h.read(id)).turns[0]?.error ?? 'The first worker turn must create a pool job.');
  assert.equal(readFileSync(job.briefFile,'utf8'),words.text);
  assert.equal(job.profile.relativeCwd, 'src');
  assert.equal(job.profile.turn,1);
  assert.equal(job.expectedWorkerId,f.target.workerId);
  assert.equal(job.expectedPairedAt,f.target.pairedAt);
  await assert.rejects(f.h.sayOnCompute(id,{text:'do not steer'},f.target), /working|wait/i);
  assert.deepEqual((await worker.tick()).sent,[job.id]);
  const reopened = await f.open();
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
  assert.deepEqual(worker.calls.map(({ brief,source }) => [brief,source]),[[words.text,true],['Second words',false]]);
  assert.deepEqual(f.localCalls, []);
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
