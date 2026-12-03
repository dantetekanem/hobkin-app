// Spec 086 (work while the Mac sleeps), the worker's side: real `hobkin worker` processes in temporary homes, with the
// stub agent in place of Pi. A job's progress is read straight from the worker's store, so no request from a coordinator
// is what moves the line along.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeRequest, newId, newJobId, newToken, parseReply } from '../src/cli/pool/protocol.mjs';
import { readJobs } from '../src/cli/pool/worker-home.mjs';

const WORKER = fileURLToPath(new URL('../src/cli/pool/worker-main.mjs', import.meta.url));
const AGENT = fileURLToPath(new URL('./fixtures/pool-agent.mjs', import.meta.url));
const ENV = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
const ENDED = ['finished', 'failed', 'cancelled', 'interrupted'];
const LONG = { timeout: 120000 };
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const groupAlive = pgid => {
  try {
    process.kill(-pgid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
};

async function stopRunners(home) {
  if (!existsSync(join(home, 'worker.sqlite'))) return;
  try {
    for (const job of Object.values(await readJobs(home))) {
      if (!ENDED.includes(job.state) && job.runner?.pid && groupAlive(job.runner.pid)) process.kill(-job.runner.pid, 'SIGKILL');
    }
  } catch {
    // The folder goes anyway.
  }
}

function worker(args, input = '') {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [WORKER, ...args], { env: ENV, stdio: ['pipe', 'pipe', 'pipe'] });
    const out = [];
    const err = [];
    child.stdout.on('data', chunk => out.push(chunk));
    child.stderr.on('data', chunk => err.push(chunk));
    child.on('error', reject);
    child.on('close', code => resolve({ code, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() }));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function ask(home, bytes) {
  const { code, stdout, stderr } = await worker(['op', '--home', home], bytes);
  assert.equal(code, 0, stderr);
  const reply = parseReply(stdout);
  assert.ok(reply, `No reply in ${JSON.stringify(stdout)} ${stderr}`);
  return reply;
}

const op = (home, header) => ask(home, encodeRequest({ v: 1, ...header }));
// A request the protocol's own encoder refuses to build, as a stranger could still send it.
const raw = (home, header) => ask(home, `${JSON.stringify({ v: 1, ...header })}\n`);
const LINE = { slots: 1, limit: 2 };
const accept = (home, coordinator, job, line = LINE) => op(home, { op: 'accept', coordinator, job, ...(line ? { line } : {}) });

async function init(home, ...flags) {
  const { code, stdout, stderr } = await worker(['init', '--home', home, ...flags]);
  assert.equal(code, 0, stderr);
  return JSON.parse(stdout);
}

async function pairedWorker(t, flags = []) {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-pool-line-'));
  const home = join(root, 'worker');
  t.after(async () => {
    await stopRunners(home);
    rmSync(root, { recursive: true, force: true });
  });
  const { pairingCode } = await init(home, '--agent', JSON.stringify([process.execPath, AGENT]), '--tools', 'git,bun', ...flags);
  const coordinator = { id: newId(), token: newToken() };
  const paired = await op(home, { op: 'pair', coordinator, code: pairingCode });
  assert.equal(paired.ok, true, JSON.stringify(paired));
  return { root, home, coordinator, hello: paired };
}

async function until(check, what, ms = 20000) {
  const deadline = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > deadline) throw Error(`Timed out waiting for ${what}.`);
    await sleep(25);
  }
}

/** The worker's own record of a job, read from its store: no request is made, so nothing here moves the line. */
const recordOf = async (home, id) => (await readJobs(home))[id];
const stateOf = async (home, id) => (await recordOf(home, id)).state;
const lines = file => (existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n').filter(Boolean) : []);

/** Three jobs that each count their start, wait for their own release file and note their times. */
function threeJobs(root) {
  const count = join(root, 'count');
  const times = join(root, 'times.jsonl');
  const release = name => join(root, `release-${name}`);
  const job = name => ({ id: newJobId(), title: name, tools: [],
    brief: `POOL-TEST: count ${count}\nPOOL-TEST: wait ${release(name)}\nPOOL-TEST: times ${times}\nPOOL-TEST: report\n` });
  return { count, times, release, a: job('a'), b: job('b'), c: job('c') };
}

test('a worker holds a line: jobs beyond its slot wait, and each starts by itself, in order, when the one before it ends', LONG, async t => {
  const { root, home, coordinator, hello } = await pairedWorker(t);
  assert.equal(hello.line, true, 'its hello says it holds a line');
  const { count, times, release, a, b, c } = threeJobs(root);

  const first = await accept(home, coordinator, a);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.notEqual(first.receipt.state, 'waiting');
  assert.equal(first.receipt.ahead, undefined);
  await until(() => lines(count).length === 1, 'the first job to start');
  const second = await accept(home, coordinator, b);
  const third = await accept(home, coordinator, c);
  assert.deepEqual([second.receipt.state, second.receipt.ahead], ['waiting', 0]);
  assert.deepEqual([third.receipt.state, third.receipt.ahead], ['waiting', 1]);
  const waiting = await recordOf(home, c.id);
  assert.equal(waiting.executions, 0);
  assert.equal(waiting.runner, null, 'a waiting job has no process');
  assert.equal(readFileSync(join(home, 'jobs', c.id, 'brief.md'), 'utf8'), c.brief);

  const fourth = await accept(home, coordinator, { ...a, id: newJobId() });
  assert.equal(fourth.code, 'no-slot');
  assert.match(fourth.message, /line is full/);
  assert.equal(Object.keys(await readJobs(home)).length, 3, 'a job refused beyond the line leaves nothing behind');
  const again = await accept(home, coordinator, c);
  assert.deepEqual([again.duplicate, again.receipt.state, again.receipt.ahead], [true, 'waiting', 1], 'the same id again is the same place in line');
  const shown = (await op(home, { op: 'status', coordinator, jobId: c.id })).job;
  assert.deepEqual([shown.state, shown.ahead, shown.executions], ['waiting', 1, 0]);
  assert.equal((await op(home, { op: 'result', coordinator, jobId: c.id })).code, 'not-ended');

  // From here no request is made: the worker moves its line alone.
  await sleep(300);
  assert.deepEqual(lines(count), [a.id], 'nothing starts while the slot is busy');
  writeFileSync(release('a'), '');
  await until(() => lines(count).length === 2, 'the second job to start by itself');
  assert.equal(await stateOf(home, a.id), 'finished');
  assert.equal(await stateOf(home, c.id), 'waiting');
  writeFileSync(release('b'), '');
  await until(() => lines(count).length === 3, 'the third job to start by itself');
  writeFileSync(release('c'), '');
  await until(async () => (await stateOf(home, c.id)) === 'finished', 'the third job to end');

  assert.deepEqual(lines(count), [a.id, b.id, c.id], 'each ran once, in the order it was accepted');
  const spans = lines(times).map(line => JSON.parse(line));
  assert.deepEqual(spans.map(span => span.job), [a.id, b.id, c.id]);
  for (let index = 1; index < spans.length; index++) assert.ok(spans[index].startedAt >= spans[index - 1].endedAt, 'one at a time');
  for (const job of [a, b, c]) assert.equal((await recordOf(home, job.id)).executions, 1);
});

test('a waiting job that is cancelled or withdrawn never starts, and a withdraw leaves a started job alone', LONG, async t => {
  const { root, home, coordinator } = await pairedWorker(t);
  const { count, release, a, b, c } = threeJobs(root);
  for (const job of [a, b, c]) assert.equal((await accept(home, coordinator, job)).ok, true);
  await until(() => lines(count).length === 1, 'the first job to start');

  const cancelled = (await op(home, { op: 'cancel', coordinator, jobId: b.id })).job;
  assert.equal(cancelled.state, 'cancelled');
  assert.ok(cancelled.cancel.stoppedAt, 'the stop is in its record');
  assert.equal(cancelled.executions, 0);
  assert.equal(cancelled.ahead, undefined);
  assert.equal((await op(home, { op: 'status', coordinator, jobId: c.id })).job.ahead, 0, 'the job behind it moves up');

  const kept = await op(home, { op: 'withdraw', coordinator, jobId: a.id });
  assert.equal(kept.ok, true, JSON.stringify(kept));
  assert.equal(kept.job.state, 'running');
  assert.equal(kept.job.cancel, null, 'a withdraw asks nothing of a job that started');
  const withdrawn = (await op(home, { op: 'withdraw', coordinator, jobId: c.id })).job;
  assert.deepEqual([withdrawn.state, withdrawn.executions], ['cancelled', 0]);
  assert.ok(withdrawn.cancel.stoppedAt);
  assert.equal((await op(home, { op: 'withdraw', coordinator, jobId: newJobId() })).code, 'unknown-job');

  const { result } = await op(home, { op: 'result', coordinator, jobId: b.id });
  assert.deepEqual([result.outcome, result.text, result.patch], ['cancelled', '', null]);
  writeFileSync(release('a'), '');
  await until(async () => (await stateOf(home, a.id)) === 'finished', 'the first job to end');
  for (const name of ['b', 'c']) writeFileSync(release(name), '');
  await sleep(400);
  assert.deepEqual(lines(count), [a.id], 'neither waiting job ever started');
  assert.equal(existsSync(join(home, 'jobs', b.id, 'workspace')), false);
});

test('a job that asks for no line is refused beyond the slots as before, and a line request is checked before anything is kept', LONG, async t => {
  const { root, home, coordinator } = await pairedWorker(t);
  const { count, a, b } = threeJobs(root);
  assert.equal((await accept(home, coordinator, a, null)).ok, true);
  await until(() => lines(count).length === 1, 'the first job to start');

  const refused = await accept(home, coordinator, b, null);
  assert.equal(refused.code, 'no-slot');
  assert.equal(refused.message, 'Every slot on this worker is busy: 1 of 1.');
  for (const line of [{ slots: 0, limit: 1 }, { slots: 1, limit: 0 }, { slots: 1, limit: 65 }, { slots: 1 }, 2, { slots: 1.5, limit: 1 }]) {
    const bad = await raw(home, { op: 'accept', coordinator, job: b, line });
    assert.equal(bad.code, 'bad-request', JSON.stringify(line));
  }
  assert.equal((await raw(home, { op: 'status', coordinator, jobId: a.id, line: LINE })).code, 'bad-request');
  assert.deepEqual(Object.keys(await readJobs(home)), [a.id]);
  assert.equal(existsSync(join(home, 'jobs', b.id)), false);
});

test('a line never runs more at once than the slot limit its coordinator named, on a worker with more slots of its own', LONG, async t => {
  const { root, home, coordinator } = await pairedWorker(t, ['--slots', '2']);
  const { count, release, a, b } = threeJobs(root);
  assert.equal((await accept(home, coordinator, a)).receipt.ahead, undefined);
  await until(() => lines(count).length === 1, 'the first job to start');
  assert.equal((await accept(home, coordinator, b)).receipt.state, 'waiting', 'the Mac allowed one at a time');
  await op(home, { op: 'list', coordinator });
  await sleep(300);
  assert.deepEqual(lines(count), [a.id]);
  writeFileSync(release('a'), '');
  await until(() => lines(count).length === 2, 'the second job to start');
  writeFileSync(release('b'), '');
  await until(async () => (await stateOf(home, b.id)) === 'finished', 'the second job to end');
});

test('a runner killed outright leaves the waiting jobs where they are, and the next request starts the next one, once', LONG, async t => {
  const { root, home, coordinator } = await pairedWorker(t);
  const { count, release, a, b, c } = threeJobs(root);
  for (const job of [a, b, c]) assert.equal((await accept(home, coordinator, job)).ok, true);
  await until(() => lines(count).length === 1, 'the first job to start');
  const { runner } = await recordOf(home, a.id);

  process.kill(-runner.pid, 'SIGKILL');
  await until(() => !groupAlive(runner.pid), 'the runner and its agent to go');
  await sleep(300);
  assert.deepEqual([await stateOf(home, b.id), await stateOf(home, c.id)], ['waiting', 'waiting'], 'nothing is lost, and nothing starts unasked');

  const status = (await op(home, { op: 'status', coordinator, jobId: a.id })).job;
  assert.deepEqual([status.state, status.executions], ['interrupted', 1]);
  await until(() => lines(count).length === 2, 'the next job to start after the request');
  for (const name of ['a', 'b', 'c']) writeFileSync(release(name), '');
  await until(async () => (await stateOf(home, c.id)) === 'finished', 'the line to run out');
  assert.deepEqual(lines(count), [a.id, b.id, c.id], 'the killed job was not run again, and the others ran once each');
});

test('a worker reset before a waiting job starts ends that job without running it', LONG, async t => {
  const { root, home, coordinator } = await pairedWorker(t);
  const { count, release, a, b } = threeJobs(root);
  for (const job of [a, b]) assert.equal((await accept(home, coordinator, job)).ok, true);
  await until(() => lines(count).length === 1, 'the first job to start');

  await init(home, '--reset');
  writeFileSync(release('a'), '');
  await until(async () => ENDED.includes(await stateOf(home, b.id)), 'the waiting job to end');
  const record = await recordOf(home, b.id);
  assert.deepEqual([record.state, record.executions], ['interrupted', 0]);
  assert.match(record.error, /never ran/);
  writeFileSync(release('b'), '');
  await sleep(300);
  assert.deepEqual(lines(count), [a.id]);
});
