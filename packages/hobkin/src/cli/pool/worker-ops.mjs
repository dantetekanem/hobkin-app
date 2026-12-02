import { spawn } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOBKIN_VERSION } from '../version.mjs';
import { MOST_PATCH_BYTES, refusal, sameDigest, tokenHash } from './protocol.mjs';
import { INTERRUPTED, JOB_FILES, isEnded, jobFolder, readHead, readPairing, stamp, toolsOf, withJobStore, withWorkerLock, writePairing, writePrivate } from './worker-home.mjs';

/**
 * A worker's answer to each op of the pool protocol (085-compute-pool), one function per op. `hello` and `pair` answer
 * anyone; every other op answers only the paired coordinator, by its id and the token whose hash pairing kept. A
 * coordinator sees only the jobs it sent. No reply carries a brief, and only `result` carries a report or a patch.
 */

const WORKER_MAIN = fileURLToPath(new URL('./worker-main.mjs', import.meta.url));
// A job in one of these holds one of the worker's slots.
const HOLDING = ['accepted', 'running'];
// A cancel waits this long for the runner to record the stop, then answers with whatever the record says.
const CANCEL_WAIT_MS = 3000;
const CANCEL_POLL_MS = 50;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** What a coordinator reads of a job: never its brief, report or patch. */
export const publicJob = ({ id, title, state, acceptedAt, startedAt, endedAt, executions, revision, tools, error, cancel }) =>
  ({ id, title, state, acceptedAt, startedAt, endedAt, executions, revision, tools, error, cancel });

const receiptOf = job => ({ jobId: job.id, state: job.state, acceptedAt: job.acceptedAt });
const byAcceptance = (a, b) => a.acceptedAt.localeCompare(b.acceptedAt) || a.id.localeCompare(b.id);

/** Whether anything is left of a runner's process group: the runner, its agent or what the agent started. */
export function runnerAlive(pid) {
  for (const target of [-pid, pid]) {
    try {
      process.kill(target, 0);
      return true;
    } catch (error) {
      if (error.code === 'EPERM') return true;
    }
  }
  return false;
}

const orphaned = job => !isEnded(job) && Boolean(job.runner?.pid) && !runnerAlive(job.runner.pid);

/**
 * A job whose runner's group is gone without an end can never end by itself, so it ends here: cancelled when a cancel
 * was asked for, since nothing of it runs any more, and interrupted otherwise. It is never run again.
 */
function settle(job, now) {
  const at = stamp(now);
  job.endedAt = at;
  if (job.cancel?.requestedAt) {
    job.state = 'cancelled';
    job.cancel.stoppedAt = at;
    job.cancel.outcome = 'stopped';
  } else Object.assign(job, { state: 'interrupted', error: INTERRUPTED });
}

/** Every job's record, after settling the ones whose runner died. */
async function settledJobs(store, now) {
  const jobs = await store.jobs();
  const orphans = Object.values(jobs).filter(orphaned).map(job => job.id);
  if (!orphans.length) return jobs;
  await store.change(doc => {
    for (const id of orphans) if (orphaned(doc.jobs[id])) settle(doc.jobs[id], now);
  });
  return store.jobs();
}

const mine = (jobs, coordinator, jobId) => (jobs[jobId]?.coordinator === coordinator.id ? jobs[jobId] : null);
const readJob = (home, coordinator, jobId, now) => withJobStore(home, async store => mine(await settledJobs(store, now), coordinator, jobId));

const holds = (pairing, coordinator) => Boolean(pairing.coordinator) && pairing.coordinator.id === coordinator?.id
  && sameDigest(tokenHash(coordinator.token), pairing.coordinator.tokenHash);

function userOf(env, uid) {
  try {
    return userInfo().username;
  } catch {
    return env.USER ?? env.LOGNAME ?? String(uid);
  }
}

/** Who the worker is and what it runs. Never job data. */
function hello({ config, env, uid }, pairing, coordinatorId) {
  return {
    ok: true,
    worker: { id: config.workerId, name: config.name },
    open: !pairing.coordinator && Boolean(pairing.code && !pairing.code.usedAt),
    paired: Boolean(coordinatorId) && pairing.coordinator?.id === coordinatorId,
    hobkin: HOBKIN_VERSION,
    uid,
    platform: process.platform,
    arch: process.arch,
    hostname: hostname(),
    user: userOf(env, uid),
    tools: toolsOf(config, env),
    slots: config.slots,
  };
}

/** Binds the worker to the coordinator that brings its unused code. Only the token's hash is kept. */
function pair(context, { coordinator, code }) {
  return withWorkerLock(context.home, () => {
    const pairing = readPairing(context.home);
    // A coordinator holds the worker until hobkin worker init --reset there, even against itself.
    if (pairing.coordinator) return refusal('already-paired');
    if (!pairing.code || pairing.code.usedAt || !sameDigest(tokenHash(code), pairing.code.hash)) return refusal('bad-code');
    const at = stamp(context.now);
    const paired = { code: { ...pairing.code, usedAt: at }, coordinator: { id: coordinator.id, tokenHash: tokenHash(coordinator.token), pairedAt: at } };
    writePairing(context.home, paired);
    return hello(context, paired, coordinator.id);
  });
}

function unpair({ home }, { coordinator }) {
  return withWorkerLock(home, () => {
    const pairing = readPairing(home);
    if (!holds(pairing, coordinator)) return refusal('unpaired');
    writePairing(home, { ...pairing, coordinator: null });
    return { ok: true };
  });
}

/** The job's folder, private, with its brief and the source that came with it. One an earlier failed accept left goes first. */
function makeFolder(home, job, source) {
  const folder = jobFolder(home, job.id);
  mkdirSync(join(home, 'jobs'), { recursive: true, mode: 0o700 });
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { mode: 0o700 });
  writePrivate(join(folder, JOB_FILES.brief), job.brief);
  if (source) writePrivate(join(folder, JOB_FILES.source), source);
}

/** The job's runner, detached in a process group of its own, so the job carries on whatever happens to this request. */
function startRunner(home, jobId, env) {
  const runner = spawn(process.execPath, [WORKER_MAIN, 'run', jobId, '--home', home], { cwd: jobFolder(home, jobId), env, detached: true, stdio: 'ignore' });
  runner.on('error', () => {});
  runner.unref();
  if (!runner.pid) throw Error('The job runner could not start.');
  return runner.pid;
}

/**
 * Takes a job by its id. The same id again, as a coordinator sends it when an answer was lost, gets its receipt and
 * nothing new is kept or run. A new job is refused when it lacks its source, needs a tool this worker lacks, or finds
 * every slot busy; otherwise its folder is made, its runner started and its record kept, all under the home's lock.
 */
async function accept({ home, config, env, now }, { coordinator, job }, source) {
  return withJobStore(home, async store => {
    const jobs = await settledJobs(store, now);
    const known = jobs[job.id];
    if (known) {
      return known.coordinator === coordinator.id
        ? { ok: true, duplicate: true, receipt: receiptOf(known) }
        : refusal('bad-request', 'Another coordinator sent a job with this id.');
    }
    if (job.revision && !source) return refusal('bad-request', 'A job at a revision needs its source.');
    const have = toolsOf(config, env);
    const missing = [...new Set(job.tools ?? [])].filter(tool => !have.includes(tool));
    if (missing.length) return { ...refusal('missing-tools', `This worker lacks ${missing.join(', ')}.`), missing };
    const busy = Object.values(jobs).filter(other => HOLDING.includes(other.state)).length;
    if (busy >= config.slots) return refusal('no-slot', `Every slot on this worker is busy: ${busy} of ${config.slots}.`);
    makeFolder(home, job, source);
    const record = {
      id: job.id, title: job.title, coordinator: coordinator.id, state: 'accepted', acceptedAt: stamp(now), startedAt: null, endedAt: null,
      executions: 0, revision: job.revision ?? null, tools: [...(job.tools ?? [])], model: job.model ?? null, effort: job.effort ?? null,
      error: null, cancel: null, runner: null, result: null,
    };
    try {
      // The runner waits for this lock, so it reads the record with its pid in it.
      record.runner = { pid: startRunner(home, job.id, env) };
      await store.change(doc => { doc.jobs[job.id] = record; });
    } catch (error) {
      if (record.runner) {
        try {
          process.kill(-record.runner.pid, 'SIGKILL');
        } catch {
          // It is gone already.
        }
      }
      rmSync(jobFolder(home, job.id), { recursive: true, force: true });
      throw error;
    }
    return { ok: true, duplicate: false, receipt: receiptOf(record) };
  });
}

async function status({ home, now }, { coordinator, jobId }) {
  const job = await readJob(home, coordinator, jobId, now);
  return job ? { ok: true, job: publicJob(job) } : refusal('unknown-job');
}

async function list({ home, now }, { coordinator }) {
  const jobs = await withJobStore(home, store => settledJobs(store, now));
  return { ok: true, jobs: Object.values(jobs).filter(job => job.coordinator === coordinator.id).sort(byAcceptance).map(publicJob) };
}

/** The patch its runner saved, at most `MOST_PATCH_BYTES` of it. */
function patchOf(file, { base, files }) {
  const text = readHead(file, MOST_PATCH_BYTES).toString('utf8');
  return { base, files, bytes: Buffer.byteLength(text), text, ...(statSync(file).size > MOST_PATCH_BYTES ? { cut: true } : {}) };
}

/** What an ended job left, read from the files its runner wrote before it recorded the end, so the same every time. */
function resultOf(home, job) {
  const folder = jobFolder(home, job.id);
  return {
    outcome: job.state,
    text: job.result ? readFileSync(join(folder, JOB_FILES.report), 'utf8') : '',
    error: job.error,
    patch: job.result?.patch ? patchOf(join(folder, JOB_FILES.patch), job.result.patch) : null,
  };
}

async function result({ home, now }, { coordinator, jobId }) {
  const job = await readJob(home, coordinator, jobId, now);
  if (!job) return refusal('unknown-job');
  if (!isEnded(job)) return refusal('not-ended');
  return { ok: true, job: publicJob(job), result: resultOf(home, job) };
}

/**
 * Asks for a job's stop. An ended job keeps its end, and the cancel says it came too late, once. A running job's runner
 * is told to stop and records the stop once its agent has exited; one still starting reads the cancel in its record and
 * never starts the agent. The answer waits a little for that record, then says whatever the record says.
 */
async function cancel({ home, now }, { coordinator, jobId }) {
  let job = await withJobStore(home, async store => {
    const found = mine(await settledJobs(store, now), coordinator, jobId);
    if (!found) return null;
    if (!found.cancel) {
      found.cancel = { requestedAt: stamp(now), stoppedAt: null, outcome: isEnded(found) ? 'already-ended' : null };
      await store.change(doc => { doc.jobs[jobId].cancel = found.cancel; });
    }
    if (found.state === 'running') {
      try {
        process.kill(found.runner.pid, 'SIGTERM');
      } catch {
        // A runner that is gone leaves its job to be settled.
      }
    }
    return found;
  });
  if (!job) return refusal('unknown-job');
  for (const deadline = Date.now() + CANCEL_WAIT_MS; !isEnded(job) && Date.now() < deadline;) {
    await sleep(CANCEL_POLL_MS);
    job = (await readJob(home, coordinator, jobId, now)) ?? job;
  }
  return { ok: true, job: publicJob(job) };
}

const BY_TOKEN = { unpair, accept, status, result, cancel, list };

/**
 * The reply to one request that holds up, for the worker whose home and configuration are given. `uid` is the user it
 * runs as, which `hello` reports.
 */
export function answerOp(header, source, { home, config, env = process.env, uid, now = Date.now }) {
  const context = { home, config, env, uid, now };
  if (header.op === 'hello') return hello(context, readPairing(home), header.coordinator?.id);
  if (header.op === 'pair') return pair(context, header);
  if (!holds(readPairing(home), header.coordinator)) return refusal('unpaired');
  return BY_TOKEN[header.op](context, header, source);
}
