// Spec 086 (work while the Mac sleeps), A1–A7, A9 and A11, end to end on this Mac: real `hobkin worker` processes in
// temporary homes, reached over the local link, running the stub agent in place of Pi. The Mac's sleep is the coordinator
// not being ticked: while it "sleeps" this file makes no request at all and reads the worker's files and store directly.
// This is simulated evidence, as for 085. It proves the coordinator, the protocol and the worker; it does not prove SSH,
// a Linux VM, Pi on another machine or a real sleep.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startSession } from '../src/cli/session.mjs';
import { sessionsToTell } from '../src/cli/session-log.mjs';
import { endPoolSession } from '../src/cli/pool/sessions.mjs';
import { runWorkerCommand } from '../src/cli/pool/worker-command.mjs';
import { readJobs as workerJobs } from '../src/cli/pool/worker-home.mjs';
import { allowProject, coordinatorIdentity, denyProject, listMachines, pairMachine, readMachines, revokeMachine, setLine } from '../src/cli/pool/machines.mjs';
import { createLink } from '../src/cli/pool/link.mjs';
import { readJob } from '../src/cli/pool/jobs.mjs';
import { requestCancel, submitJob, tickPool } from '../src/cli/pool/coordinator.mjs';
import { runPoolCommand } from '../src/cli/pool/pool-command.mjs';
import { newJobId } from '../src/cli/pool/protocol.mjs';
import { projectOf } from '../src/cli/pool/source.mjs';

const AGENT = fileURLToPath(new URL('./fixtures/pool-agent.mjs', import.meta.url));
const LONG = { timeout: 120000 };
const ENDED = ['finished', 'failed', 'cancelled', 'interrupted'];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// The fixtures' own git reads none of the user's settings, so their hooks never run on these repositories.
const GIT_ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const git = (cwd, ...args) => execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const groupAlive = pgid => {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
};

/** Kills what a test left running in a worker home, as a failed test can, before its folder goes. */
async function stopRunners(home) {
  if (!existsSync(join(home, 'worker.sqlite'))) return;
  try {
    for (const job of Object.values(await workerJobs(home))) {
      if (!ENDED.includes(job.state) && job.runner?.pid && groupAlive(job.runner.pid)) process.kill(-job.runner.pid, 'SIGKILL');
    }
  } catch {
    // The folder goes anyway.
  }
}

/** A hobkin home, a project with one commit, and the files the jobs count, wait and note their times in. */
function scratch(t) {
  const base = mkdtempSync(join(tmpdir(), 'hobkin-pool-line-'));
  const homes = [];
  t.after(async () => {
    for (const home of homes) await stopRunners(home);
    rmSync(base, { recursive: true, force: true });
  });
  const root = join(base, 'home');
  const repo = join(base, 'project');
  mkdirSync(root, { recursive: true });
  git(base, 'init', '-q', '-b', 'main', repo);
  git(repo, 'config', 'user.email', 'pool@test.invalid');
  git(repo, 'config', 'user.name', 'Pool test');
  writeFileSync(join(repo, 'notes.txt'), 'first\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-qm', 'one');
  return { base, root, repo, homes, key: projectOf(repo).key, count: join(base, 'count'), times: join(base, 'times.jsonl'), release: name => join(base, `release-${name}`) };
}

const captured = () => {
  const chunks = [];
  return { write: chunk => { chunks.push(String(chunk)); return true; }, get text() { return chunks.join(''); } };
};

async function worker(s, name, { slots = 1 } = {}) {
  const home = join(s.base, `worker-${name}`);
  s.homes.push(home);
  const output = captured();
  const code = await runWorkerCommand(['init', '--home', home, '--name', name, '--slots', String(slots), '--tools', 'git,pi',
    '--agent', JSON.stringify([process.execPath, AGENT])], { output, env: process.env });
  assert.equal(code, 0, output.text);
  const { pairingCode, workerId } = JSON.parse(output.text);
  return { name, home, code: pairingCode, workerId };
}

/** The real local link, with every call recorded and a switch per machine that makes it unreachable. */
function spyLink(real = createLink({})) {
  const calls = [];
  const offline = new Set();
  return {
    calls, offline,
    async call(machine, header, source = null) {
      calls.push({ machine: machine.name, op: header.op, job: header.job?.id ?? header.jobId ?? null, line: header.line ?? null });
      if (offline.has(machine.name)) return { ok: false, unreachable: true, message: 'offline in this test' };
      return real.call(machine, header, source);
    },
  };
}

/**
 * A worker from before the line, as the Mac meets it: its hello and its pairing say nothing of a line, it reads no line in
 * an accept, and it does not know `withdraw`. Everything else is the real worker.
 */
function fromBeforeTheLine(real = createLink({})) {
  return {
    async call(machine, header, source = null) {
      if (header.op === 'withdraw') return { ok: true, reply: { v: 1, ok: false, code: 'bad-request', message: 'Unknown op: withdraw.' } };
      const { line: _ignored, ...known } = header;
      const answer = await real.call(machine, known, source);
      if (answer.ok) delete answer.reply.line;
      return answer;
    },
  };
}

/** One paired worker allowed the project, with the line limit the test names. */
async function paired(s, link, name, { slots = 1, line } = {}) {
  const made = await worker(s, name, { slots });
  await pairMachine(s.root, { name, link: { kind: 'local', home: made.home }, code: made.code }, { link, now: Date.now() });
  allowProject(s.root, name, s.key);
  if (line !== undefined) setLine(s.root, name, line);
  return made;
}

/** A tick as the running hobkin makes it, with every caller told through `told`, by job id. */
function ticker(s, link) {
  const told = {};
  const onEnd = job => {
    told[job.id] = (told[job.id] ?? 0) + 1;
    endPoolSession(s.root, job);
  };
  const tick = () => tickPool({ root: s.root, link, now: Date.now(), onEnd, pollMs: 0 });
  const until = async (done, what, timeoutMs = 60000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      await tick();
      if (await done()) return;
      if (Date.now() > deadline) throw Error(`Timed out waiting for ${what}.`);
      await sleep(40);
    }
  };
  return { tick, until, told };
}

async function untilQuiet(check, what, ms = 30000) {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw Error(`Timed out waiting for ${what}.`);
    await sleep(25);
  }
}

const lines = file => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : []);
const job = (s, id) => readJob(s.root, id);
const state = (s, id) => job(s, id).state;
const inLine = (s, id) => state(s, id) === 'accepted' && Boolean(job(s, id).line);
const accepts = (link, id) => link.calls.filter(call => call.op === 'accept' && call.job === id);
let order = 0;

/** A job that counts its start, waits for its own release file, notes its times and reports. */
function submit(s, name, { pin = 'vm1', more = '' } = {}) {
  const file = join(s.base, `${name}.md`);
  writeFileSync(file, `POOL-TEST: count ${s.count}\nPOOL-TEST: wait ${s.release(name)}\n${more}POOL-TEST: times ${s.times}\nPOOL-TEST: report\n`);
  return submitJob(s.root, { title: name, briefFile: file, pin, cwd: s.repo, caller: { kind: 'cli' } }, { now: Date.now() + ++order }).job;
}
const releaseAll = (s, names) => names.forEach(name => writeFileSync(s.release(name), ''));

/** Three jobs handed to vm1: the first running, the other two in its line. */
async function threeHandedOver(s, link, { until }) {
  const jobs = ['one', 'two', 'three'].map(name => submit(s, name));
  await until(() => state(s, jobs[0].id) === 'running' && inLine(s, jobs[1].id) && inLine(s, jobs[2].id), 'one job to run and two to wait in line');
  return jobs;
}

test('A1: with no line allowed a second job stays on the Mac until the slot frees, and a worker refuses one sent beyond its slots', LONG, async t => {
  const s = scratch(t);
  const link = spyLink();
  const vm = await paired(s, link, 'vm1');
  const { tick, until } = ticker(s, link);
  const [first, second] = ['one', 'two'].map(name => submit(s, name));

  await until(() => state(s, first.id) === 'running', 'the first job to run');
  for (let i = 0; i < 3; i++) await tick();
  const waiting = job(s, second.id);
  assert.equal(waiting.state, 'queued');
  assert.match(waiting.reason, /every slot is busy \(1\/1\)\.$/);
  assert.equal(accepts(link, second.id).length, 0, 'nothing of it left the Mac');
  assert.equal(listMachines(s.root)[0].line, undefined, 'a machine has no line until the user gives it one');

  const coordinator = { id: coordinatorIdentity(s.root).id, token: readMachines(s.root).vm1.token };
  const stray = { id: newJobId(), title: 'stray', brief: `POOL-TEST: count ${s.count}\n`, tools: [] };
  const { reply } = await createLink({}).call({ name: 'vm1', link: { kind: 'local', home: vm.home } }, { v: 1, op: 'accept', coordinator, job: stray });
  assert.deepEqual([reply.ok, reply.code, reply.message], [false, 'no-slot', 'Every slot on this worker is busy: 1 of 1.']);

  releaseAll(s, ['one', 'two']);
  await until(() => state(s, second.id) === 'finished', 'the second job to run once the slot freed');
  assert.equal(accepts(link, second.id).length, 1);
  assert.equal(link.calls.some(call => call.line), false, 'no accept ever asked for a place in line');
  assert.deepEqual(lines(s.count), [first.id, second.id]);
});

test('A2: three jobs handed to a one-slot worker with a line run to their end there, one at a time and in order, while the Mac is silent', LONG, async t => {
  const s = scratch(t);
  const link = spyLink();
  await paired(s, link, 'vm1', { line: 2 });
  const jobs = await threeHandedOver(s, link, ticker(s, link));
  for (const each of jobs) assert.equal(accepts(link, each.id).length, 1);
  assert.deepEqual(accepts(link, jobs[2].id)[0].line, { slots: 1, limit: 2 });

  // The Mac sleeps: from here until the last job ends, the coordinator is not ticked and no request is made.
  const sent = link.calls.length;
  for (const [index, name] of ['one', 'two', 'three'].entries()) {
    await untilQuiet(() => lines(s.count).length === index + 1, `job ${name} to start by itself`);
    await sleep(150);
    assert.equal(lines(s.count).length, index + 1, 'the next job waits for the slot');
    writeFileSync(s.release(name), '');
  }
  await untilQuiet(() => lines(s.times).length === 3, 'the last job to end');

  assert.equal(link.calls.length, sent, 'the Mac sent nothing while the line ran');
  assert.deepEqual(lines(s.count), jobs.map(each => each.id), 'each ran once, in the order it was accepted');
  const spans = lines(s.times).map(line => JSON.parse(line));
  assert.deepEqual(spans.map(span => span.job), jobs.map(each => each.id));
  for (let index = 1; index < spans.length; index++) assert.ok(spans[index].startedAt >= spans[index - 1].endedAt, 'one at a time');
  assert.equal(state(s, jobs[2].id), 'accepted', 'the Mac knows nothing of it yet');
});

test('A3: when the Mac comes back each job\'s result and patch are collected, its caller is told once, and nothing ran twice', LONG, async t => {
  const s = scratch(t);
  const link = spyLink();
  const vm = await paired(s, link, 'vm1', { line: 2 });
  const { tick, until, told } = ticker(s, link);
  const names = ['one', 'two', 'three'];
  const sessions = [];
  for (const [index, name] of names.entries()) {
    sessions.push(await startSession({ root: s.root, title: name, cwd: s.repo, machine: 'vm1', revision: 'HEAD', tier: 'mid', approved: true, now: Date.now() + index,
      brief: `POOL-TEST: count ${s.count}\nPOOL-TEST: wait ${s.release(name)}\nPOOL-TEST: edit notes.txt from ${name}\nPOOL-TEST: times ${s.times}\nPOOL-TEST: report` }));
  }
  const ids = sessions.map(session => session.job);
  await until(() => state(s, ids[0]) === 'running' && inLine(s, ids[1]) && inLine(s, ids[2]), 'the three sessions to be handed over');

  // Asleep: the three run to their end with no request from the Mac.
  const sent = link.calls.length;
  releaseAll(s, names);
  await untilQuiet(() => lines(s.times).length === 3, 'the three jobs to end on the worker');
  assert.equal(link.calls.length, sent);
  assert.deepEqual(told, {}, 'nobody is told while the Mac sleeps');

  // Awake again.
  await until(() => ids.every(id => state(s, id) === 'finished'), 'every result to be collected');
  for (let i = 0; i < 3; i++) await tick();
  for (const [index, id] of ids.entries()) {
    const done = job(s, id);
    assert.equal(done.executions, 1);
    assert.equal(done.line, undefined);
    assert.deepEqual(done.patch.files.map(file => file.path), ['notes.txt']);
    assert.match(readFileSync(done.patch.file, 'utf8'), new RegExp(`^\\+from ${names[index]}$`, 'm'));
    assert.match(done.result.text, new RegExp(`job=${id} `));
    assert.equal(told[id], 1, 'its caller is told once');
    assert.match(readFileSync(sessions[index].report, 'utf8'), new RegExp(`Pool job ${id} on vm1, finished, one execution`));
    assert.equal(accepts(link, id).length, 1, 'it was sent once');
    assert.equal(sessionsToTell(s.root).filter(session => session.name === sessions[index].name).length, 1);
  }
  assert.deepEqual(lines(s.count), ids, 'one execution each');
  assert.deepEqual(Object.values(await workerJobs(vm.home)).map(record => record.executions), [1, 1, 1]);
  assert.equal(git(s.repo, 'status', '--porcelain'), '', 'the Mac checkout is untouched');
});

test('A4: a job cancelled while it waits in a line never starts, and only the worker\'s record confirms the cancel', LONG, async t => {
  const s = scratch(t);
  const link = spyLink();
  await paired(s, link, 'vm1', { line: 2 });
  const { tick, until, told } = ticker(s, link);
  const [first, second, third] = await threeHandedOver(s, link, { until });

  link.offline.add('vm1');
  requestCancel(s.root, second.id, { now: Date.now() });
  for (let i = 0; i < 3; i++) await tick();
  const pending = job(s, second.id);
  assert.equal(pending.cancel.state, 'pending');
  assert.equal(pending.state, 'accepted', 'an unanswered cancel is never a confirmed stop');

  link.offline.delete('vm1');
  await until(() => job(s, second.id).cancel.state === 'confirmed', 'the worker to confirm the stop');
  const stopped = job(s, second.id);
  assert.deepEqual([stopped.state, stopped.executions, told[second.id]], ['cancelled', 0, 1]);
  await until(() => job(s, third.id).line?.ahead === 0, 'the job behind it to move up');

  releaseAll(s, ['one', 'two', 'three']);
  await until(() => state(s, first.id) === 'finished' && state(s, third.id) === 'finished', 'the other two to finish');
  assert.deepEqual(lines(s.count), [first.id, third.id], 'the cancelled job never started');
});

test('A5: a runner killed with jobs waiting leaves its job interrupted, and the waiting jobs each run once', LONG, async t => {
  const s = scratch(t);
  const link = spyLink();
  const vm = await paired(s, link, 'vm1', { line: 2 });
  const { until, told } = ticker(s, link);
  const [first, second, third] = await threeHandedOver(s, link, { until });
  await untilQuiet(() => lines(s.count).length === 1, 'the first agent to start');

  // The Mac sleeps, and the worker's runner dies: as a crash, or a restart of the machine.
  const { runner } = (await workerJobs(vm.home))[first.id];
  process.kill(-runner.pid, 'SIGKILL');
  await untilQuiet(() => !groupAlive(runner.pid), 'the runner and its agent to go');
  releaseAll(s, ['one', 'two', 'three']);
  await sleep(300);
  const kept = await workerJobs(vm.home);
  assert.deepEqual([kept[second.id].state, kept[third.id].state], ['waiting', 'waiting'], 'the waiting jobs are neither lost nor started unasked');

  // Awake again.
  await until(() => [first, second, third].every(each => ENDED.includes(state(s, each.id))), 'every job to end');
  const killed = job(s, first.id);
  assert.deepEqual([killed.state, killed.executions, told[first.id]], ['interrupted', 1, 1]);
  for (const each of [second, third]) assert.deepEqual([state(s, each.id), job(s, each.id).executions, told[each.id]], ['finished', 1, 1]);
  assert.deepEqual(lines(s.count), [first.id, second.id, third.id], 'the killed job was not run again, and the others ran once');
});

test('A6: revoking the machine or taking its project back takes waiting jobs back before they start, and nothing new goes there', LONG, async t => {
  const s = scratch(t);
  const link = spyLink();
  await paired(s, link, 'vm1', { line: 2 });
  await paired(s, link, 'vm2', { line: 2 });
  const { tick, until, told } = ticker(s, link);
  const [first, second, third] = await threeHandedOver(s, link, { until });
  const [fourth, fifth] = ['four', 'five'].map(name => submit(s, name, { pin: 'vm2' }));
  await until(() => state(s, fourth.id) === 'running' && inLine(s, fifth.id), 'vm2 to run one and hold one');

  // While the Mac cannot reach them, the user revokes vm1 and takes the project back from vm2.
  link.offline.add('vm1').add('vm2');
  revokeMachine(s.root, 'vm1', Date.now());
  denyProject(s.root, 'vm2', s.key);
  for (let i = 0; i < 2; i++) await tick();
  assert.equal(inLine(s, second.id) && inLine(s, fifth.id), true, 'a job is taken back only once its worker says so');
  const refused = ['vm1', 'vm2'].map(pin => submit(s, `late-${pin}`, { pin }));
  for (const late of refused) assert.equal(late.state, 'refused');

  link.offline.clear();
  await until(() => [second, third, fifth].every(each => state(s, each.id) === 'cancelled'), 'the waiting jobs to be taken back');
  for (const each of [second, third]) {
    const back = job(s, each.id);
    assert.match(back.reason, /vm1 was revoked/);
    assert.match(back.reason, /never ran/);
    assert.deepEqual([back.executions, told[each.id]], [0, 1]);
  }
  assert.match(job(s, fifth.id).reason, /vm2 is no longer allowed to work on .*never ran/);
  assert.equal(told[fifth.id], 1);
  assert.deepEqual([state(s, first.id), state(s, fourth.id)], ['running', 'running'], 'a job that had started carries on');

  releaseAll(s, ['one', 'two', 'three', 'four', 'five', 'late-vm1', 'late-vm2']);
  await until(() => state(s, first.id) === 'finished' && state(s, fourth.id) === 'finished', 'the running jobs to finish');
  for (let i = 0; i < 2; i++) await tick();
  assert.deepEqual(lines(s.count).sort(), [first.id, fourth.id].sort(), 'no job taken back ever started');
  for (const late of refused) assert.equal(accepts(link, late.id).length, 0, 'nothing new went there');
  assert.deepEqual(link.calls.filter(call => call.op === 'withdraw').map(call => call.job).sort(), [second.id, third.id, fifth.id].sort());
});

test('A7: beyond the line\'s limit a job waits on the Mac and says why, and a job in a line says where it is and how many are ahead', LONG, async t => {
  const s = scratch(t);
  const link = spyLink();
  await paired(s, link, 'vm1', { line: 2 });
  const { tick, until } = ticker(s, link);
  const [first, second, third] = await threeHandedOver(s, link, { until });
  const fourth = submit(s, 'four');
  for (let i = 0; i < 2; i++) await tick();

  const output = captured();
  assert.equal(await runPoolCommand(s.root, ['jobs'], { output }), 0);
  const listed = Object.fromEntries(JSON.parse(output.text).map(each => [each.id, each]));
  assert.deepEqual([listed[first.id].state, listed[first.id].ahead], ['running', undefined]);
  assert.deepEqual([listed[second.id].state, listed[second.id].machine, listed[second.id].ahead], ['accepted', 'vm1', 0]);
  assert.deepEqual([listed[third.id].state, listed[third.id].machine, listed[third.id].ahead], ['accepted', 'vm1', 1]);
  assert.match(listed[second.id].reason, /^Waiting in line on vm1, next to start\./);
  assert.match(listed[third.id].reason, /^Waiting in line on vm1, 1 ahead of it\./);
  assert.deepEqual([listed[fourth.id].state, listed[fourth.id].machine], ['queued', null]);
  assert.match(listed[fourth.id].reason, /^Waiting for vm1: every slot is busy \(1\/1\) and its line is full \(2\/2\)\.$/);
  assert.equal(accepts(link, fourth.id).length, 0, 'the job beyond the limit stays on the Mac');
  const [machine] = listMachines(s.root);
  assert.deepEqual([machine.occupied, machine.waiting, machine.free, machine.line], [1, 2, 0, 2]);

  releaseAll(s, ['one', 'two', 'three', 'four']);
  await until(() => [first, second, third, fourth].every(each => state(s, each.id) === 'finished'), 'every job to finish');
  assert.deepEqual(lines(s.count), [first, second, third, fourth].map(each => each.id));
});

test('A9: hobkin pool line sets a machine\'s line limit from 0 to 64 and shows it in the list', LONG, async t => {
  const s = scratch(t);
  await paired(s, spyLink(), 'vm1');
  const run = async (...args) => {
    const output = captured();
    assert.equal(await runPoolCommand(s.root, args, { output }), 0);
    return JSON.parse(output.text);
  };

  assert.equal((await run('line', 'vm1', '3')).line, 3);
  assert.equal((await run('list'))[0].line, 3);
  assert.equal(readMachines(s.root).vm1.line, 3);
  assert.equal((await run('line', 'vm1', '64')).line, 64);
  for (const wrong of ['65', '-1', '1.5', 'many', '']) {
    await assert.rejects(runPoolCommand(s.root, ['line', 'vm1', wrong], { output: captured() }), /0 to 64/);
  }
  await assert.rejects(runPoolCommand(s.root, ['line', 'vm9', '1'], { output: captured() }), /No machine named vm9/);
  assert.equal(readMachines(s.root).vm1.line, 64, 'a refused change changes nothing');
  assert.equal((await run('line', 'vm1', '0')).line, 0);
});

test('A11: a worker from before the line gets nothing beyond its slots and the job says to update it, and a coordinator from before it is refused as today', LONG, async t => {
  const s = scratch(t);
  const link = spyLink(fromBeforeTheLine());
  const vm = await paired(s, link, 'vm1', { line: 2 });
  const { tick, until } = ticker(s, link);
  const [first, second] = ['one', 'two'].map(name => submit(s, name));

  await until(() => state(s, first.id) === 'running', 'the first job to run');
  for (let i = 0; i < 3; i++) await tick();
  const waiting = job(s, second.id);
  assert.equal(waiting.state, 'queued');
  assert.match(waiting.reason, /every slot is busy \(1\/1\)/);
  assert.match(waiting.reason, /cannot hold waiting jobs.*[Uu]pdate hobkin on vm1/);
  assert.equal(accepts(link, second.id).length, 0, 'the old worker was sent nothing beyond its slot');
  assert.equal(link.calls.some(call => call.line), false);

  // A coordinator from before the line asks for no place in one: today's worker refuses its job beyond the slots.
  const coordinator = { id: coordinatorIdentity(s.root).id, token: readMachines(s.root).vm1.token };
  const old = { id: newJobId(), title: 'old coordinator', brief: `POOL-TEST: count ${s.count}\n`, tools: [] };
  const { reply } = await createLink({}).call({ name: 'vm1', link: { kind: 'local', home: vm.home } }, { v: 1, op: 'accept', coordinator, job: old });
  assert.deepEqual([reply.ok, reply.code], [false, 'no-slot']);
  assert.match(reply.message, /Every slot on this worker is busy/);
  assert.equal((await workerJobs(vm.home))[old.id], undefined, 'nothing of it is kept');

  releaseAll(s, ['one', 'two']);
  await until(() => state(s, second.id) === 'finished', 'the second job to run once the slot freed');
  assert.deepEqual(lines(s.count), [first.id, second.id], 'the refused job never ran');
});
