// Spec 085 (compute pool): the coordinator's own rules, against workers kept in memory that answer as the protocol says,
// so each case can lose a reply, swap a machine or revoke one at exactly the step it needs. pool-acceptance.test.mjs runs
// the same coordinator against real worker processes.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MOST_BRIEF_BYTES, newId } from '../src/cli/pool/protocol.mjs';
import { startSession } from '../src/cli/session.mjs';
import { pairByAddress, pairMachine, readMachines, revokeMachine } from '../src/cli/pool/machines.mjs';
import { createLink } from '../src/cli/pool/link.mjs';
import { poolFolder, readJob, readJobs } from '../src/cli/pool/jobs.mjs';
import { requestCancel, submitJob, tickPool } from '../src/cli/pool/coordinator.mjs';
import { runPoolCommand } from '../src/cli/pool/pool-command.mjs';
import { projectOf } from '../src/cli/pool/source.mjs';

const ENDED = ['finished', 'failed', 'cancelled', 'interrupted'];

function scratch(t) {
  const base = mkdtempSync(join(tmpdir(), 'hobkin-pool-coordinator-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'home');
  const project = join(base, 'project');
  mkdirSync(root);
  mkdirSync(project);
  return { base, root, project, key: projectOf(project).key };
}

/** A worker as the protocol describes it, in memory. `hooks[op]` runs before it answers that op. */
function fakeWorker(name, { tools = ['git'], slots = 1 } = {}) {
  return { id: newId(), name, tools, slots, code: 'ABCD-EFGH', paired: null, jobs: new Map(), hooks: {} };
}

function answer(worker, header) {
  const me = { worker: { id: worker.id, name: worker.name } };
  const no = (code, more = {}) => ({ ok: false, code, message: `refused: ${code}`, ...me, ...more });
  const hello = { ok: true, ...me, open: !worker.paired && Boolean(worker.code), paired: worker.paired?.id === header.coordinator?.id,
    tools: worker.tools, slots: worker.slots, hostname: `${worker.name}.test`, user: 'pool', uid: 1000, platform: 'linux', arch: 'x64', hobkin: 'test' };
  if (header.op === 'hello') return hello;
  if (header.op === 'pair') {
    if (worker.paired) return no('already-paired');
    if (header.code !== worker.code) return no('bad-code');
    worker.paired = { id: header.coordinator.id, token: header.coordinator.token };
    worker.code = null;
    return { ...hello, paired: true, open: false };
  }
  if (worker.paired?.id !== header.coordinator.id || worker.paired?.token !== header.coordinator.token) return no('unpaired');
  const job = worker.jobs.get(header.jobId ?? header.job?.id);
  const record = entry => {
    const { brief, result, ...shown } = entry;
    return shown;
  };
  switch (header.op) {
    case 'accept': {
      if (job) return { ok: true, ...me, duplicate: true, receipt: { jobId: job.id, state: job.state, acceptedAt: job.acceptedAt } };
      const missing = header.job.tools.filter(tool => !worker.tools.includes(tool));
      if (missing.length) return no('missing-tools', { missing });
      if ([...worker.jobs.values()].filter(each => ['accepted', 'running'].includes(each.state)).length >= worker.slots) return no('no-slot');
      const taken = { id: header.job.id, brief: header.job.brief, state: 'running', acceptedAt: new Date().toISOString(), startedAt: new Date().toISOString(), executions: 1, cancel: null, result: null };
      worker.jobs.set(taken.id, taken);
      return { ok: true, ...me, duplicate: false, receipt: { jobId: taken.id, state: 'accepted', acceptedAt: taken.acceptedAt } };
    }
    case 'status':
      return job ? { ok: true, ...me, job: record(job) } : no('unknown-job');
    case 'result':
      if (!job) return no('unknown-job');
      return ENDED.includes(job.state) ? { ok: true, ...me, job: record(job), result: job.result } : no('not-ended');
    case 'cancel':
      if (!job) return no('unknown-job');
      if (ENDED.includes(job.state)) job.cancel ??= { requestedAt: new Date().toISOString(), stoppedAt: null, outcome: 'already-ended' };
      else {
        const at = new Date().toISOString();
        Object.assign(job, { state: 'cancelled', endedAt: at, cancel: { requestedAt: at, stoppedAt: at, outcome: 'stopped' }, result: { outcome: 'cancelled', text: '', error: null, patch: null } });
      }
      return { ok: true, ...me, job: record(job) };
    case 'list':
      return { ok: true, ...me, jobs: [...worker.jobs.values()].map(record) };
    default:
      return no('bad-request');
  }
}

const finish = (worker, id, text = 'done') => Object.assign(worker.jobs.get(id), {
  state: 'finished', endedAt: new Date().toISOString(), result: { outcome: 'finished', text, error: null, patch: null },
});

/** A link to the fake workers by their homes. `down` cuts a machine off; `lose` takes one op's answer, the request either arriving or not. */
function fakeLink(workers) {
  const calls = [];
  const down = new Set();
  const lose = new Map();
  return {
    calls, down, lose,
    async call(machine, header, source = null) {
      calls.push({ machine: machine.name, op: header.op, job: header.job?.id ?? header.jobId ?? null, brief: header.job?.brief ?? null, source: Boolean(source) });
      if (down.has(machine.name)) return { ok: false, unreachable: true, message: 'down in this test' };
      const worker = workers[machine.link.home];
      const lost = lose.get(`${machine.name}:${header.op}`);
      if (lost) lose.delete(`${machine.name}:${header.op}`);
      if (lost === 'never-arrived') return { ok: false, unreachable: true, message: 'lost on the way in this test' };
      await worker.hooks[header.op]?.(header);
      const reply = answer(worker, header);
      return lost === 'reply-lost' ? { ok: false, unreachable: true, message: 'reply lost in this test' } : { ok: true, reply };
    },
  };
}

async function pool(t, specs) {
  const space = scratch(t);
  const workers = {};
  const byName = {};
  for (const [name, options] of Object.entries(specs)) {
    const worker = fakeWorker(name, options);
    workers[`/fake/${name}`] = worker;
    byName[name] = worker;
  }
  const link = fakeLink(workers);
  for (const name of Object.keys(specs)) {
    await pairMachine(space.root, { name, link: { kind: 'local', home: `/fake/${name}` }, code: 'ABCD-EFGH' }, { link, now: Date.now() });
  }
  return { ...space, link, workers: byName };
}

let briefs = 0;
function submit(space, { pin = null, tools = [], text = 'Do the thing.', onEnd } = {}) {
  const file = join(space.base, `brief-${++briefs}.md`);
  writeFileSync(file, text);
  return submitJob(space.root, { title: `job ${briefs}`, briefFile: file, pin, tools, cwd: space.project, caller: { kind: 'cli' } }, { now: Date.now(), onEnd }).job;
}

const told = [];
const tick = (space, more = {}) => tickPool({ root: space.root, link: space.link, now: Date.now(), pollMs: 0, onEnd: job => told.push(job.id), ...more });
const accepts = (space, id) => space.link.calls.filter(call => call.op === 'accept' && call.job === id);

test('a send that never arrived is asked about first, then sent again under its id to the same machine only', async t => {
  const space = await pool(t, { vm1: {}, vm2: {} });
  const job = submit(space);
  const first = Object.keys(space.workers).sort()[0];
  space.link.lose.set(`${first}:accept`, 'never-arrived');

  await tick(space);
  assert.equal(readJob(space.root, job.id).state, 'sending');
  assert.equal(readJob(space.root, job.id).machine, first);
  assert.ok(readJob(space.root, job.id).contact.lost);

  await tick(space);
  const sent = readJob(space.root, job.id);
  assert.equal(sent.state, 'accepted');
  assert.equal(sent.machine, first);
  const calls = space.link.calls.filter(call => call.job === job.id).map(call => `${call.machine}:${call.op}`);
  assert.deepEqual(calls, [`${first}:accept`, `${first}:status`, `${first}:accept`], 'asked before sending again, and never elsewhere');
  assert.equal(space.workers[first].jobs.size, 1);
});

test('a reply lost after the worker took the job is found there, and the job is never sent twice', async t => {
  const space = await pool(t, { vm1: {} });
  const job = submit(space);
  space.link.lose.set('vm1:accept', 'reply-lost');

  await tick(space);
  await tick(space);

  assert.equal(readJob(space.root, job.id).state, 'running');
  assert.equal(accepts(space, job.id).length, 1);
  finish(space.workers.vm1, job.id, 'all done');
  await tick(space);
  const ended = readJob(space.root, job.id);
  assert.equal(ended.state, 'finished');
  assert.equal(ended.result.text, 'all done');
  assert.ok(ended.toldAt);
  assert.ok(told.includes(job.id));
});

test('a different worker answering where a machine was paired gets no brief, and the job says why it waits', async t => {
  const space = await pool(t, { vm1: {} });
  space.workers.vm1.id = newId();
  const job = submit(space, { pin: 'vm1', text: 'PRIVATE BRIEF' });

  await tick(space);

  const waiting = readJob(space.root, job.id);
  assert.equal(waiting.state, 'queued');
  assert.match(waiting.reason, /different worker/);
  assert.equal(space.link.calls.some(call => call.brief !== null || call.op === 'accept'), false);
});

test('a machine revoked between placement and the send gets nothing, and the job is refused', async t => {
  const space = await pool(t, { vm1: {} });
  await tick(space);
  const job = submit(space, { pin: 'vm1' });
  // Asked a moment ago, so this turn places the job without asking first, and asks only right before sending.
  space.workers.vm1.hooks.hello = () => revokeMachine(space.root, 'vm1', Date.now());

  await tick(space, { pollMs: 60000 });
  assert.equal(readJob(space.root, job.id).state, 'queued');
  assert.equal(accepts(space, job.id).length, 0);

  await tick(space, { pollMs: 0 });
  const refused = readJob(space.root, job.id);
  assert.equal(refused.state, 'refused');
  assert.match(refused.reason, /revoked/);
  assert.equal(accepts(space, job.id).length, 0);
});

test('a job the worker turns away for want of a slot waits again and goes once the slot frees', async t => {
  const space = await pool(t, { vm1: { slots: 1 } });
  const machines = readMachines(space.root);
  assert.equal(machines.vm1.slots, 1, 'the limit starts as the worker says');
  await runPoolCommand(space.root, ['slots', 'vm1', '2'], { output: { write: () => true } });
  const first = submit(space);
  const second = submit(space);

  await tick(space);
  assert.equal(readJob(space.root, first.id).state, 'accepted');
  const turnedAway = readJob(space.root, second.id);
  assert.equal(turnedAway.state, 'queued');
  assert.match(turnedAway.reason, /vm1 did not take it/);

  finish(space.workers.vm1, first.id);
  await tick(space);
  assert.equal(readJob(space.root, first.id).state, 'finished');
  assert.equal(readJob(space.root, second.id).state, 'accepted');
});

test('a worker that no longer has a job it took leaves it interrupted, and nothing runs it again', async t => {
  const space = await pool(t, { vm1: {} });
  const job = submit(space);
  await tick(space);
  space.workers.vm1.jobs.clear();

  await tick(space);

  const lost = readJob(space.root, job.id);
  assert.equal(lost.state, 'interrupted');
  assert.match(lost.reason, /no longer has this job/);
  assert.equal(accepts(space, job.id).length, 1);
});

test('a machine is asked again only once its last answer is older than the poll', async t => {
  const space = await pool(t, { vm1: {} });
  const job = submit(space);
  await tick(space);
  const asked = () => space.link.calls.filter(call => call.op === 'hello' || call.op === 'status').length;
  const before = asked();

  await tick(space, { pollMs: 60000 });
  assert.equal(asked(), before, 'nothing asked while the answer is fresh');
  await tick(space, { pollMs: 0 });
  assert.ok(asked() > before);
  assert.equal(readJob(space.root, job.id).state, 'running');
});

test('a cancel before sending ends the job here, and one after the end is too late', async t => {
  const space = await pool(t, { vm1: {} });
  space.link.down.add('vm1');
  const queued = submit(space, { pin: 'vm1' });
  await tick(space);
  requestCancel(space.root, queued.id, { now: Date.now() });
  assert.equal(readJob(space.root, queued.id).cancel.state, 'pending', 'shown as asked before the tick takes it');

  await tick(space);

  const stopped = readJob(space.root, queued.id);
  assert.equal(stopped.state, 'cancelled');
  assert.equal(stopped.cancel.state, 'confirmed');
  assert.equal(accepts(space, queued.id).length, 0);
  space.link.down.delete('vm1');
  const done = submit(space);
  await tick(space);
  finish(space.workers.vm1, done.id);
  await tick(space);
  assert.ok(readJob(space.root, done.id).toldAt);
  requestCancel(space.root, done.id, { now: Date.now() });
  await tick(space);
  const late = readJob(space.root, done.id);
  assert.equal(late.state, 'finished');
  assert.equal(late.cancel.state, 'too-late');
  assert.deepEqual(readJobs(space.root).map(each => each.id), [queued.id, done.id]);
});

test('the pool command lists machines without their tokens', async t => {
  const space = await pool(t, { vm1: { tools: ['git', 'cargo'] } });
  const out = { text: '', write(chunk) { this.text += chunk; return true; } };

  await runPoolCommand(space.root, ['list'], { output: out });

  const [listed] = JSON.parse(out.text);
  assert.equal(listed.name, 'vm1');
  assert.deepEqual(listed.tools, ['git', 'cargo']);
  assert.equal(listed.free, 1);
  assert.equal('token' in listed, false);
  assert.equal(out.text.includes(readMachines(space.root).vm1.token), false);
  await assert.rejects(runPoolCommand(space.root, ['pair', 'vm2', '--code', 'ABCD-EFGH'], { output: out }), /--ssh/);
  await assert.rejects(runPoolCommand(space.root, ['pair', 'vm2', '--ssh', '-oProxyCommand=x', '--code', 'ABCD-EFGH'], { output: out }), /destination/);
});

test('a machine given by its SSH address alone pairs with a fresh code its worker makes over SSH, and the code is never kept or shown', async t => {
  const space = scratch(t);
  const workers = { 'hobkin@Box-1.lan': fakeWorker('box'), studio: fakeWorker('studio') };
  for (const worker of Object.values(workers)) worker.code = null;
  const fresh = 'WXYZ-2345';
  const calls = [];
  const link = {
    async newCode(destination) {
      calls.push(`${destination}:new-code`);
      workers[destination].code = fresh;
      return { ok: true, code: fresh };
    },
    async call(machine, header) {
      calls.push(`${machine.link.destination}:${header.op}`);
      return { ok: true, reply: answer(workers[machine.link.destination], header) };
    },
  };
  const out = { text: '', write(chunk) { this.text += chunk; return true; } };

  await runPoolCommand(space.root, ['pair', '--ssh', 'hobkin@Box-1.lan'], { output: out, link });
  const alias = await pairByAddress(space.root, { destination: 'studio', name: 'mac-mini' }, { link });

  assert.equal(JSON.parse(out.text).name, 'box-1-lan', 'named after its host');
  assert.equal(alias.name, 'mac-mini');
  const machines = readMachines(space.root);
  assert.deepEqual(machines['box-1-lan'].link, { kind: 'ssh', destination: 'hobkin@Box-1.lan', remoteCommand: '~/.local/bin/hobkin-worker op' });
  assert.deepEqual(machines['mac-mini'].link, { kind: 'ssh', destination: 'studio', remoteCommand: '~/.local/bin/hobkin-worker op' });
  assert.deepEqual(calls, ['hobkin@Box-1.lan:new-code', 'hobkin@Box-1.lan:hello', 'hobkin@Box-1.lan:pair', 'studio:new-code', 'studio:hello', 'studio:pair']);
  assert.equal(workers.studio.paired.token, machines['mac-mini'].token);
  for (const file of ['machines.json', 'contact.json']) assert.equal(readFileSync(join(poolFolder(space.root), file), 'utf8').includes(fresh), false);
  assert.equal(`${out.text}${JSON.stringify(alias)}`.includes(fresh), false);
});

test('adding a machine by its address says in one sentence when no worker is installed there or it is paired elsewhere', async t => {
  const space = scratch(t);
  const said = reason => ({ async newCode() { return { ok: false, reason, message: 'It gave no reply (exit 1).' }; }, async call() { throw Error('Nothing pairs without a code.'); } });

  await assert.rejects(pairByAddress(space.root, { destination: 'hobkin@box' }, { link: said('no-worker') }),
    { message: 'No worker is installed at ~/.local/bin/hobkin-worker on hobkin@box.' });
  await assert.rejects(pairByAddress(space.root, { destination: 'hobkin@box' }, { link: said('paired') }),
    { message: 'The worker on hobkin@box is already paired. If not with this Mac, run ~/.local/bin/hobkin-worker init --reset there first.' });
  assert.deepEqual(readMachines(space.root), {});
});

test('the link asks the installed worker over SSH for a fresh code, and tells a missing or already paired worker apart', async () => {
  const runs = [];
  const results = [
    { stdout: 'Welcome to box\n{\n  "workerId": "w",\n  "pairingCode": "WXYZ-2345",\n  "paired": false\n}\n' },
    { code: 127, stderr: 'bash: line 1: /home/hobkin/.local/bin/hobkin-worker: No such file or directory\n' },
    { code: 1, stderr: 'hobkin worker init: This worker is paired already, and --new-code only replaces a code nobody used.\n' },
    { code: 255, stderr: 'ssh: connect to host box port 22: Connection refused\n' },
  ];
  const spawn = (file, args) => {
    runs.push([file, ...args]);
    const { code = 0, stdout = '', stderr = '' } = results.shift();
    const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill() {} });
    child.stdin = { on() {}, end() {
      setImmediate(() => {
        if (stdout) child.stdout.emit('data', Buffer.from(stdout));
        if (stderr) child.stderr.emit('data', Buffer.from(stderr));
        child.emit('close', code, null);
      });
    } };
    return child;
  };
  const link = createLink({ spawn });

  assert.deepEqual(await link.newCode('hobkin@box'), { ok: true, code: 'WXYZ-2345' });
  assert.equal(runs[0][0], 'ssh');
  assert.ok(runs[0].includes('StrictHostKeyChecking=yes') && runs[0].includes('BatchMode=yes'));
  assert.deepEqual(runs[0].slice(-3), ['--', 'hobkin@box', '~/.local/bin/hobkin-worker init --new-code']);
  assert.equal((await link.newCode('hobkin@box')).reason, 'no-worker');
  assert.equal((await link.newCode('hobkin@box')).reason, 'paired');
  assert.equal((await link.newCode('hobkin@box')).reason, 'unreachable');
});

test('a brief too long to reach an agent on Linux as one argument is refused before the session starts', async t => {
  const space = await pool(t, { vm1: {} });
  // Linux takes at most 128 KB in one command-line argument, and the worker hands Pi the prompt as one.
  const brief = 'x'.repeat(130 * 1024);

  await assert.rejects(startSession({ root: space.root, title: 'Too long', cwd: space.project, brief, machine: 'vm1', tier: 'mid', approved: true }),
    /one command-line argument/);

  assert.equal(existsSync(join(space.root, 'runtime', 'handoffs', 'sessions.jsonl')), false, 'no session start was recorded');
  assert.deepEqual(readJobs(space.root), []);
  assert.ok(MOST_BRIEF_BYTES + 4096 < 128 * 1024, 'the longest brief and the worker\'s preamble fit in one argument');
});
