// Spec 085 (compute pool), A1–A6, end to end on this Mac: real `hobkin worker` processes in temporary homes, reached over
// the local link, running the stub agent in place of Pi. This is simulated evidence. It proves the coordinator, the
// protocol and the worker; it does not prove SSH, a Linux VM, Pi on another machine or ten real computers.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSession } from '../src/cli/session.mjs';
import { sessionsToTell } from '../src/cli/session-log.mjs';
import { endPoolSession } from '../src/cli/pool/sessions.mjs';
import { runWorkerCommand } from '../src/cli/pool/worker-command.mjs';
import { allowProject, pairMachine, revokeMachine } from '../src/cli/pool/machines.mjs';
import { createLink } from '../src/cli/pool/link.mjs';
import { readJob } from '../src/cli/pool/jobs.mjs';
import { requestCancel, submitJob, tickPool } from '../src/cli/pool/coordinator.mjs';
import { projectOf } from '../src/cli/pool/source.mjs';

const AGENT = fileURLToPath(new URL('./fixtures/pool-agent.mjs', import.meta.url));
const LONG = { timeout: 120000 };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// The fixtures' own git reads none of the user's settings, so their hooks never run on these repositories.
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function scratch(t) {
  const base = mkdtempSync(join(tmpdir(), 'hobkin-pool-accept-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'home');
  mkdirSync(root, { recursive: true });
  return { base, root };
}

/** A project with one commit, pushed to a bare upstream, as the Mac's checkout. */
function project(base, name = 'project') {
  const upstream = join(base, `${name}-upstream.git`);
  const repo = join(base, name);
  git(base, 'init', '-q', '--bare', '-b', 'main', upstream);
  git(base, 'init', '-q', '-b', 'main', repo);
  git(repo, 'config', 'user.email', 'pool@test.invalid');
  git(repo, 'config', 'user.name', 'Pool test');
  writeFileSync(join(repo, 'notes.txt'), 'first\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'one');
  git(repo, 'remote', 'add', 'origin', upstream);
  git(repo, 'push', '-q', '-u', 'origin', 'main');
  return { repo, upstream };
}

const captured = () => {
  const chunks = [];
  return { write: chunk => { chunks.push(String(chunk)); return true; }, get text() { return chunks.join(''); } };
};

async function worker(base, name, { slots = 1, tools = ['git', 'pi'] } = {}) {
  const home = join(base, `worker-${name}`);
  const output = captured();
  const code = await runWorkerCommand(['init', '--home', home, '--name', name, '--slots', String(slots), '--tools', tools.join(','),
    '--agent', JSON.stringify([process.execPath, AGENT])], { output, env: process.env });
  assert.equal(code, 0, output.text);
  const { pairingCode, workerId } = JSON.parse(output.text);
  return { name, home, code: pairingCode, workerId };
}

/**
 * The real local link, with every call recorded and a switch per machine that makes it unreachable, as a cable pulled
 * out would. `dropReply` lets one op reach the worker and then loses its answer, as a connection that dies mid-reply.
 */
function spyLink() {
  const real = createLink({});
  const calls = [];
  const offline = new Set();
  const dropReply = new Set();
  return {
    calls, offline, dropReply,
    async call(machine, header, source = null) {
      calls.push({ machine: machine.name, op: header.op, job: header.job?.id ?? header.jobId ?? null, brief: header.job?.brief ?? null, source: Boolean(source) });
      if (offline.has(machine.name)) return { ok: false, unreachable: true, message: 'offline in this test' };
      const answer = await real.call(machine, header, source);
      if (dropReply.delete(`${machine.name}:${header.op}`)) return { ok: false, unreachable: true, message: 'reply lost in this test' };
      return answer;
    },
  };
}

async function pairAll(root, link, workers, key) {
  for (const w of workers) {
    await pairMachine(root, { name: w.name, link: { kind: 'local', home: w.home }, code: w.code }, { link, now: Date.now() });
    if (key) allowProject(root, w.name, key);
  }
}

const tick = (root, link) => tickPool({ root, link, now: Date.now(), onEnd: job => endPoolSession(root, job), pollMs: 0 });

async function tickUntil(root, link, done, what, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await tick(root, link);
    if (done()) return;
    if (Date.now() > deadline) throw Error(`Timed out waiting for ${what}.`);
    await sleep(40);
  }
}

const state = (root, id) => readJob(root, id).state;
const accepts = (link, id) => link.calls.filter(call => call.op === 'accept' && call.job === id);
const briefFile = (base, name, text) => {
  const file = join(base, `${name}.md`);
  writeFileSync(file, text);
  return file;
};
const submit = (root, base, { name, text, cwd, pin = null, tools = [], revision = null, at = Date.now() }) => submitJob(root, {
  title: name, briefFile: briefFile(base, name, text), pin, tools, cwd, revision, caller: { kind: 'cli' },
}, { now: at }).job;

test('A1: with no machine paired a session stays local; paired, it reports its host and revision back to the conversation', LONG, async t => {
  const { base, root } = scratch(t);
  const { repo } = project(base);

  const local = await startSession({ root, title: 'Stay here', cwd: repo, brief: 'Report.', approved: true });
  assert.deepEqual(readdirSync(join(root, 'runtime', 'session-requests')), [`${local.name}.json`]);
  assert.equal(existsSync(join(root, 'runtime', 'pool')), false, 'local delegation never touches the pool');

  const link = spyLink();
  const vm = await worker(base, 'vm1');
  await pairAll(root, link, [vm], projectOf(repo).key);
  const sha = git(repo, 'rev-parse', 'HEAD');

  const started = await startSession({ root, title: 'Where am I', cwd: repo, brief: 'POOL-TEST: report', machine: 'vm1', revision: 'HEAD', tier: 'mid', approved: true });
  assert.equal(started.state, 'queued');
  assert.equal(started.revision, sha);
  assert.deepEqual(readdirSync(join(root, 'runtime', 'session-requests')), [`${local.name}.json`], 'a pool session is never a local request');

  await tickUntil(root, link, () => existsSync(started.report) && sessionsToTell(root).some(told => told.name === started.name), 'the session to end');
  const job = readJob(root, started.job);
  assert.equal(job.state, 'finished');
  assert.equal(job.machine, 'vm1');
  assert.equal(job.workerId, vm.workerId);
  assert.equal(job.executions, 1);
  const told = sessionsToTell(root).find(session => session.name === started.name);
  assert.match(told.said, new RegExp(`hostname=${hostname()} revision=${sha}`), 'the conversation hears the host and the exact revision');
  assert.match(readFileSync(started.report, 'utf8'), new RegExp(`Pool job ${job.id} on vm1, finished, one execution`));
});

test('A2: ten machines with one slot each run ten jobs at once, and an eleventh takes only the slot that frees', LONG, async t => {
  const { base, root } = scratch(t);
  const { repo } = project(base);
  const link = spyLink();
  const workers = [];
  for (let i = 1; i <= 10; i++) workers.push(await worker(base, `vm${i}`));
  await pairAll(root, link, workers, projectOf(repo).key);
  const release = join(base, 'release');
  mkdirSync(release);
  const times = join(base, 'times.jsonl');
  const jobs = [];
  for (let i = 1; i <= 11; i++) {
    jobs.push(submit(root, base, { name: `job-${i}`, cwd: repo, at: Date.now() + i,
      text: `POOL-TEST: report\nPOOL-TEST: wait ${join(release, `job-${i}`)}\nPOOL-TEST: times ${times}` }));
  }

  await tickUntil(root, link, () => jobs.slice(0, 10).every(job => state(root, job.id) === 'running'), 'ten jobs to run');
  const first = jobs.slice(0, 10).map(job => readJob(root, job.id));
  assert.equal(new Set(first.map(job => job.machine)).size, 10, 'ten distinct machines');
  assert.equal(new Set(first.map(job => job.workerId)).size, 10, 'ten distinct worker identities');
  const eleventh = readJob(root, jobs[10].id);
  assert.equal(eleventh.state, 'queued');
  assert.match(eleventh.reason, /busy|slot/i);
  assert.equal(accepts(link, jobs[10].id).length, 0);

  writeFileSync(join(release, 'job-4'), '');
  await tickUntil(root, link, () => state(root, jobs[3].id) === 'finished' && ['accepted', 'running'].includes(state(root, jobs[10].id)), 'the freed slot to be taken');
  assert.equal(readJob(root, jobs[10].id).machine, readJob(root, jobs[3].id).machine, 'the eleventh went to the machine whose slot freed');
  for (const index of [0, 1, 2, 4, 5, 6, 7, 8, 9]) assert.equal(state(root, jobs[index].id), 'running', `job ${index + 1} kept its machine`);

  for (let i = 1; i <= 11; i++) writeFileSync(join(release, `job-${i}`), '');
  await tickUntil(root, link, () => jobs.every(job => state(root, job.id) === 'finished'), 'every job to finish');
  const spans = readFileSync(times, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  const tenIds = new Set(jobs.slice(0, 10).map(job => job.id));
  const ten = spans.filter(span => tenIds.has(span.job));
  assert.equal(ten.length, 10);
  assert.ok(Math.max(...ten.map(span => span.startedAt)) < Math.min(...ten.map(span => span.endedAt)), 'the ten executions overlapped');
  for (const job of jobs) assert.equal(accepts(link, job.id).length, 1, `${job.id} was sent once`);
});

test('A3: a job pinned to an offline machine waits for it, and one needing a tool no machine has says so and never starts', LONG, async t => {
  const { base, root } = scratch(t);
  const { repo } = project(base);
  const link = spyLink();
  const workers = [await worker(base, 'vm1'), await worker(base, 'vm2', { tools: ['git', 'pi', 'bun'] })];
  await pairAll(root, link, workers, projectOf(repo).key);
  const release = join(base, 'release');

  link.offline.add('vm1');
  const pinned = submit(root, base, { name: 'pinned', cwd: repo, pin: 'vm1', text: `POOL-TEST: wait ${release}\nPOOL-TEST: report` });
  const missing = submit(root, base, { name: 'needs-cargo', cwd: repo, tools: ['cargo'], text: 'POOL-TEST: report' });
  for (let i = 0; i < 3; i++) await tick(root, link);

  const waitingPinned = readJob(root, pinned.id);
  assert.equal(waitingPinned.state, 'queued');
  assert.match(waitingPinned.reason, /vm1/);
  assert.match(waitingPinned.reason, /offline|reach/i);
  const waitingMissing = readJob(root, missing.id);
  assert.equal(waitingMissing.state, 'queued');
  assert.match(waitingMissing.reason, /cargo/);
  assert.equal(accepts(link, pinned.id).length + accepts(link, missing.id).length, 0, 'no machine accepted either job');
  assert.equal(link.calls.some(call => call.machine === 'vm2' && call.job === pinned.id), false, 'the pinned job never went elsewhere');

  link.offline.delete('vm1');
  writeFileSync(release, '');
  await tickUntil(root, link, () => state(root, pinned.id) === 'finished', 'the pinned job to run on vm1');
  assert.equal(readJob(root, pinned.id).machine, 'vm1');
  assert.equal(state(root, missing.id), 'queued');
  assert.equal(accepts(link, missing.id).length, 0);
});

test('A4: a job at revision R returns a patch against R, and the checkout and its upstream do not change', LONG, async t => {
  const { base, root } = scratch(t);
  const { repo, upstream } = project(base);
  const link = spyLink();
  await pairAll(root, link, [await worker(base, 'vm1')], projectOf(repo).key);
  writeFileSync(join(repo, 'scratch.txt'), 'uncommitted on the Mac\n');
  const before = { status: git(repo, 'status', '--porcelain'), head: git(repo, 'rev-parse', 'main'), upstream: git(upstream, 'rev-parse', 'main'),
    notes: readFileSync(join(repo, 'notes.txt'), 'utf8'), refs: git(repo, 'for-each-ref'), config: readFileSync(join(repo, '.git', 'config'), 'utf8') };

  const started = await startSession({ root, title: 'Edit notes', cwd: repo, brief: 'POOL-TEST: edit notes.txt second line', machine: 'vm1', revision: 'HEAD', tier: 'mid', approved: true });
  assert.match(started.stays, /1 uncommitted file stays on this Mac/);
  await tickUntil(root, link, () => state(root, started.job) === 'finished', 'the edit to finish');

  const job = readJob(root, started.job);
  assert.equal(job.patch.base, before.head);
  assert.deepEqual(job.patch.files.map(file => file.path), ['notes.txt']);
  const patch = readFileSync(job.patch.file, 'utf8');
  assert.match(patch, /^-first$/m);
  assert.match(patch, /^\+second line$/m);
  assert.doesNotMatch(patch, /scratch/);
  const clone = join(base, 'check');
  git(base, 'clone', '-q', upstream, clone);
  git(clone, 'apply', '--check', job.patch.file);

  assert.deepEqual({ status: git(repo, 'status', '--porcelain'), head: git(repo, 'rev-parse', 'main'), upstream: git(upstream, 'rev-parse', 'main'),
    notes: readFileSync(join(repo, 'notes.txt'), 'utf8'), refs: git(repo, 'for-each-ref'), config: readFileSync(join(repo, '.git', 'config'), 'utf8') }, before);
  assert.match(readFileSync(started.report, 'utf8'), /Nothing applied it/);
});

test('A5: after a lost connection the caller gets the one real outcome under the same id, and a cancel is confirmed only by the worker', LONG, async t => {
  const { base, root } = scratch(t);
  const { repo } = project(base);
  const link = spyLink();
  const vm = await worker(base, 'vm1', { slots: 2 });
  await pairAll(root, link, [vm], projectOf(repo).key);
  const count = join(base, 'executions.txt');
  const release = join(base, 'release');
  const ended = join(base, 'ended.jsonl');

  // The reply to the accept is lost: the worker has the job, the caller does not know it.
  link.dropReply.add('vm1:accept');
  const job = submit(root, base, { name: 'survives', cwd: repo, text: `POOL-TEST: count ${count}\nPOOL-TEST: wait ${release}\nPOOL-TEST: times ${ended}\nPOOL-TEST: report` });
  await tick(root, link);
  assert.equal(state(root, job.id), 'sending');
  assert.ok(readJob(root, job.id).contact?.lost, 'an unanswered accept is an unknown outcome');
  await tickUntil(root, link, () => state(root, job.id) === 'running', 'the job to be found running');
  assert.equal(accepts(link, job.id).length, 1, 'it asked before sending again, and found it there');

  link.offline.add('vm1');
  writeFileSync(release, '');
  for (let deadline = Date.now() + 20000; !existsSync(ended); await sleep(25)) assert.ok(Date.now() < deadline, 'the job ends on its worker');
  for (let i = 0; i < 3; i++) await tick(root, link);
  const unknown = readJob(root, job.id);
  assert.equal(unknown.state, 'running', 'its outcome is unknown while contact is lost');
  assert.ok(unknown.contact?.lost);

  link.offline.delete('vm1');
  await tickUntil(root, link, () => state(root, job.id) === 'finished', 'the outcome after reconnecting');
  const once = readJob(root, job.id);
  assert.equal(once.executions, 1);
  assert.equal(readFileSync(count, 'utf8').trim().split('\n').length, 1, 'one execution');
  assert.equal(accepts(link, job.id).length, 1, 'never sent a second time');
  assert.deepEqual(readJob(root, job.id).result, once.result, 'the same result every time it is read');
  const real = createLink({});
  const machine = { name: 'vm1', link: { kind: 'local', home: vm.home } };
  const { coordinatorIdentity, readMachines } = await import('../src/cli/pool/machines.mjs');
  const coordinator = { id: coordinatorIdentity(root).id, token: readMachines(root).vm1.token };
  const fetched = [];
  for (let i = 0; i < 2; i++) fetched.push((await real.call(machine, { v: 1, op: 'result', coordinator, jobId: job.id })).reply.result);
  assert.deepEqual(fetched[0], fetched[1], 'the worker returns the same result twice');

  // A cancel while contact is lost stays pending until the worker confirms the stop.
  const held = join(base, 'held');
  const stopped = submit(root, base, { name: 'stopped', cwd: repo, text: `POOL-TEST: wait ${held}\nPOOL-TEST: times ${ended}` });
  await tickUntil(root, link, () => state(root, stopped.id) === 'running', 'the second job to run');
  link.offline.add('vm1');
  requestCancel(root, stopped.id, { now: Date.now() });
  for (let i = 0; i < 3; i++) await tick(root, link);
  const pending = readJob(root, stopped.id);
  assert.equal(pending.cancel.state, 'pending');
  assert.notEqual(pending.state, 'cancelled', 'an unacknowledged cancel is never a confirmed stop');
  link.offline.delete('vm1');
  await tickUntil(root, link, () => readJob(root, stopped.id).cancel.state === 'confirmed', 'the worker to confirm the stop');
  assert.equal(state(root, stopped.id), 'cancelled');
  assert.equal(readFileSync(ended, 'utf8').includes(stopped.id), false, 'the stopped job never reached its end');

  // A cancel that comes after the end is too late, and the job keeps its real outcome.
  requestCancel(root, job.id, { now: Date.now() });
  await tick(root, link);
  assert.equal(state(root, job.id), 'finished');
});

test('A6: an unpaired, revoked or project-ineligible machine never receives the brief or the source', LONG, async t => {
  const { base, root } = scratch(t);
  const { repo } = project(base, 'private');
  const key = projectOf(repo).key;
  const link = spyLink();
  const vm = await worker(base, 'vm1');
  const leaked = () => link.calls.filter(call => call.op === 'accept' || call.brief !== null || call.source);
  const workerJobs = () => (existsSync(join(vm.home, 'jobs')) ? readdirSync(join(vm.home, 'jobs')) : []);

  const nobody = await startSession({ root, title: 'Nobody', cwd: repo, brief: 'POOL-TEST: report', machine: 'any', revision: 'HEAD', tier: 'mid', approved: true });
  assert.equal(nobody.state, 'refused');
  assert.match(readFileSync(nobody.report, 'utf8'), /^Not sent: .*Nothing left this Mac\./);
  assert.ok(sessionsToTell(root).some(told => told.name === nobody.name), 'the refusal reaches the conversation');
  const stranger = await startSession({ root, title: 'Stranger', cwd: repo, brief: 'POOL-TEST: report', machine: 'vm9', tier: 'mid', approved: true });
  assert.equal(stranger.state, 'refused');

  await pairAll(root, link, [vm], null);
  const notAllowed = await startSession({ root, title: 'Not allowed', cwd: repo, brief: 'POOL-TEST: report', machine: 'vm1', revision: 'HEAD', tier: 'mid', approved: true });
  assert.equal(notAllowed.state, 'refused');
  assert.match(notAllowed.reason, /allow/i);

  allowProject(root, 'vm1', key);
  revokeMachine(root, 'vm1', Date.now());
  const revoked = await startSession({ root, title: 'Revoked', cwd: repo, brief: 'POOL-TEST: report', machine: 'vm1', tier: 'mid', approved: true });
  assert.equal(revoked.state, 'refused');
  const anyRevoked = await startSession({ root, title: 'Any revoked', cwd: repo, brief: 'POOL-TEST: report', machine: 'any', tier: 'mid', approved: true });
  assert.equal(anyRevoked.state, 'refused');
  for (let i = 0; i < 2; i++) await tick(root, link);

  assert.deepEqual(leaked(), [], 'nothing carrying a brief or source left the coordinator');
  assert.deepEqual(workerJobs(), [], 'the worker holds no job');
});

test('A6: a machine revoked after a job was queued receives nothing, and a different worker at a paired address is not trusted', LONG, async t => {
  const { base, root } = scratch(t);
  const { repo } = project(base);
  const link = spyLink();
  const vm = await worker(base, 'vm1');
  await pairAll(root, link, [vm], projectOf(repo).key);

  link.offline.add('vm1');
  const queued = submit(root, base, { name: 'late-revoke', cwd: repo, pin: 'vm1', text: 'POOL-TEST: report' });
  await tick(root, link);
  assert.equal(state(root, queued.id), 'queued');
  revokeMachine(root, 'vm1', Date.now());
  link.offline.delete('vm1');
  await tick(root, link);
  assert.equal(state(root, queued.id), 'refused');
  assert.equal(accepts(link, queued.id).length, 0);

  // Another worker now answers where vm1 was: a reinstalled or swapped machine.
  const { base: other } = scratch(t);
  const impostor = await worker(other, 'vm1');
  const vm2 = await worker(base, 'vm2');
  await pairAll(root, link, [vm2], projectOf(repo).key);
  renameSync(vm2.home, `${vm2.home}-moved`);
  renameSync(impostor.home, vm2.home);
  const job = submit(root, base, { name: 'identity', cwd: repo, pin: 'vm2', text: 'POOL-TEST: report' });
  for (let i = 0; i < 3; i++) await tick(root, link);
  assert.equal(state(root, job.id), 'queued');
  assert.match(readJob(root, job.id).reason, /identity|different|not the machine|paired/i);
  assert.equal(accepts(link, job.id).length, 0, 'the brief never went to the other worker');
  assert.deepEqual(existsSync(join(vm2.home, 'jobs')) ? readdirSync(join(vm2.home, 'jobs')) : [], []);
});
