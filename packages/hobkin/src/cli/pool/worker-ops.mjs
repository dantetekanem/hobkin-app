import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HOBKIN_VERSION } from '../version.mjs';
import { TEST_CHAT, WORKSPACE_CHAT, isChatKind, authenticatedRequest, fingerprint, pairingGeneration, signReply, validProfile } from './profile-wire.mjs';
import { PROFILE_OPS, MOST_PATCH_BYTES, SHA256, refusal, sameDigest, tokenHash, validTestImage } from './protocol.mjs';
import { INTERRUPTED, JOB_FILES, capabilitiesOf, checkDigest, checkNames, checkOf, readyTestImage, isEnded, jobFolder, modelAllowed, readConfig, readHead, readPairing, stamp, toolsOf, withJobStore, withWorkerLock, writePairing, writePrivate } from './worker-home.mjs';

/**
 * A worker's answer to each op of the pool protocol (085-compute-pool), one function per op. `hello` and `pair` answer
 * anyone; every other op answers only the paired coordinator, by its id and the token whose hash pairing kept. A
 * coordinator sees only the jobs it sent. No reply carries a brief, and only `result` carries a report or a patch.
 */

const WORKER_MAIN = fileURLToPath(new URL('./worker-main.mjs', import.meta.url));
// A job in one of these holds one of the worker's slots.
const HOLDING = ['accepted', 'running'];
// A job in the worker's line (086-work-while-asleep): accepted beyond the slots, with no runner until a slot frees.
const WAITING = 'waiting';
const NEVER_RAN = 'This worker was reset or paired again before the job started. It never ran.';
// A cancel waits this long for the runner to record the stop, then answers with whatever the record says.
const CANCEL_WAIT_MS = 3000;
const CANCEL_POLL_MS = 50;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * What a coordinator reads of a job: never its brief, report or patch. A job in the line says how many wait ahead of it.
 * A named check says which check it is, and never the command it runs.
 */
export const publicJob = ({ id, title, state, acceptedAt, startedAt, endedAt, executions, revision, tools, error, cancel, fingerprint, sessionId, ahead, check }) =>
  ({ id, title, state, acceptedAt, startedAt, endedAt, executions, revision, tools, error, cancel, ...(fingerprint ? { fingerprint, sessionId: sessionId ?? null } : {}),
    ...(state === WAITING ? { ahead: ahead ?? 0 } : {}), ...(check ? { check: { project: check.project, name: check.name } } : {}) });

const receiptOf = job => ({ jobId: job.id, state: job.state, acceptedAt: job.acceptedAt, ...(job.fingerprint ? { fingerprint: job.fingerprint } : {}),
  ...(job.state === WAITING ? { ahead: job.ahead ?? 0 } : {}),
  ...(job.check ? { check: { project: job.check.project, name: job.check.name, timeoutMs: job.check.timeoutMs, outputBytes: job.check.outputBytes } } : {}) });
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

/** The jobs in the line, in the order they were accepted. */
const lineOf = jobs => Object.values(jobs).filter(job => job.state === WAITING).sort((a, b) => a.line.order - b.line.order);

/**
 * Moves the line along (086-work-while-asleep): while fewer jobs hold a slot than the first waiting job may share, by
 * this worker's slots and by the slots its coordinator named, that job gets its runner and becomes `accepted`, once. A
 * job behind it never starts first. A job whose coordinator no longer holds the worker under the pairing that sent it
 * ends without running. Nothing happens on a worker with no line.
 */
async function advance(store, jobs, { home, env, now, launchRunner = startRunner }) {
  const line = lineOf(jobs);
  if (!line.length) return jobs;
  const { slots } = readConfig(home);
  const pairing = readPairing(home).coordinator;
  const currentPairing = pairing ? pairingGeneration(pairing.tokenHash) : null;
  let busy = 0;
  for (const job of Object.values(jobs)) if (HOLDING.includes(job.state)) busy += 1;
  let changed = false;
  let staleIds = [];
  const flushStale = async () => {
    if (!staleIds.length) return;
    const ids = staleIds;
    staleIds = [];
    const neverRan = { state: 'interrupted', endedAt: stamp(now), error: NEVER_RAN };
    await store.change(doc => {
      for (const staleId of ids) Object.assign(doc.jobs[staleId], neverRan);
    });
    changed = true;
  };
  for (const { id, coordinator, line: place } of line) {
    const stillPaired = pairing?.id === coordinator && currentPairing === place.pairing;
    if (!stillPaired) {
      staleIds.push(id);
      continue;
    }

    const slotsForJob = Math.min(slots, place.slots);
    if (busy >= slotsForJob) break;

    await flushStale();
    // The runner waits for this lock, so it reads the record with its pid in it.
    const pid = launchRunner(home, id, env);
    try {
      await store.change(doc => { Object.assign(doc.jobs[id], { state: 'accepted', runner: { pid } }); });
    } catch (error) {
      stopGroup(pid);
      throw error;
    }
    changed = true;
    busy += 1;
  }
  await flushStale();
  return changed ? store.jobs() : jobs;
}

/** Every job's record, after settling the ones whose runner died and starting the waiting ones a free slot can take. */
async function settledJobs(store, context) {
  let jobs = await store.jobs();
  const orphans = Object.values(jobs).filter(orphaned).map(job => job.id);
  if (orphans.length) {
    await store.change(doc => {
      for (const id of orphans) if (orphaned(doc.jobs[id])) settle(doc.jobs[id], context.now);
    });
    jobs = await store.jobs();
  }
  return advance(store, jobs, context);
}

/** The line's next move with no request behind it, as a runner makes it once its own job is over. */
export const advanceLine = (home, { env = process.env, now = Date.now } = {}) => withJobStore(home, store => settledJobs(store, { home, env, now }));

const mine = (jobs, coordinator, jobId) => {
  const job = jobs[jobId];
  return job?.coordinator === coordinator.id && (job.pairingId ?? null) === (coordinator.pairingId ?? null) ? job : null;
};
/** A coordinator's job as its record stands, with its place when it waits in the line. */
function placed(jobs, coordinator, jobId) {
  const job = mine(jobs, coordinator, jobId);
  return job?.state === WAITING ? { ...job, ahead: lineOf(jobs).findIndex(other => other.id === job.id) } : job;
}
const readJob = (context, coordinator, jobId) => withJobStore(context.home, async store => placed(await settledJobs(store, context), coordinator, jobId));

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
async function hello({ config, env, uid, checkImage }, pairing, coordinatorId) {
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
    capabilities: capabilitiesOf(config, await readyTestImage(config, checkImage)),
    // It holds a line of accepted jobs beyond its slots (086-work-while-asleep). A worker from before says nothing here.
    line: true,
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

/**
 * The job's folder, private, with its brief and the source that came with it. One an earlier failed accept left goes
 * first. A named check has no brief: the worker's own settings say what it runs.
 */
function makeFolder(home, job, source) {
  const folder = jobFolder(home, job.id);
  mkdirSync(join(home, 'jobs'), { recursive: true, mode: 0o700 });
  if (!job.profile) rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { mode: 0o700 });
  if (job.brief !== undefined) writePrivate(join(folder, JOB_FILES.brief), job.brief);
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

function stopGroup(pid) {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // It is gone already.
  }
}

/**
 * Takes a job by its id. The same id again, as a coordinator sends it when an answer was lost, gets its receipt and
 * nothing new is kept or run. A new job is refused when it lacks its source, needs a tool this worker lacks, or finds
 * every slot busy; otherwise its folder is made, its runner started and its record kept, all under the home's lock.
 */
async function accept(context, { coordinator, job, fingerprint: hash, workerId, source: bundle, line }, source, readyImage = null) {
  let { config } = context;
  const { home, env, now, launchRunner = startRunner } = context;
  return withJobStore(home, async store => {
    if (job.profile) {
      config = readConfig(home);
      const pairing = readPairing(home).coordinator;
      if (config?.workerId !== workerId || !pairing || pairing.id !== coordinator.id || pairingGeneration(pairing.tokenHash) !== coordinator.pairingId) return refusal('unpaired');
      if (!capabilitiesOf(config, readyImage).includes(job.profile.kind)) return refusal('unsupported-profile', 'This worker is not configured to execute the requested Pi profile.');
      if (!modelAllowed(config, job.model)) return refusal('unsupported-model', 'This model does not match the model configured on this worker.');
      if (!validProfile(job.profile, job.id) || fingerprint(job) !== hash) return refusal('bad-request', 'The execution profile or immutable payload did not match.');
    }
    const jobs = await settledJobs(store, context);
    const known = jobs[job.id];
    if (known) {
      return mine(jobs, coordinator, job.id) && !known.check && (hash ?? null) === (known.fingerprint ?? null)
        && (job.profile?.kind !== TEST_CHAT || known.testImage === readyImage)
        && (![WORKSPACE_CHAT, TEST_CHAT].includes(job.profile?.kind) || known.sourceDigest === (bundle?.sha256 ?? null))
        ? { ok: true, duplicate: true, receipt: receiptOf(placed(jobs, coordinator, job.id)) }
        : refusal('bad-request', 'This job id already belongs to another coordinator, pairing or input.');
    }
    if (job.profile && existsSync(jobFolder(home, job.id))) return refusal('lost-receipt', 'An earlier attempt left a workspace without a receipt. Its outcome is unknown; it was not repeated.');
    let prior = null;
    if (isChatKind(job.profile?.kind)) {
      prior = Object.values(jobs).filter(other => isChatKind(other.profile?.kind) && other.profile.thread === job.profile.thread && other.coordinator === coordinator.id)
        .sort((a, b) => b.profile.turn - a.profile.turn)[0];
      if (prior ? prior.state !== 'finished' || prior.pairingId !== coordinator.pairingId || job.profile.turn !== prior.profile.turn + 1 || prior.projectId !== job.projectId
        || prior.revision !== (job.revision ?? null) || prior.profile.kind !== job.profile.kind || prior.profile.source !== job.profile.source
        || prior.profile.workspaceName !== job.profile.workspaceName || (job.profile.kind === TEST_CHAT && prior.testImage !== readyImage)
        || prior.profile.relativeCwd !== job.profile.relativeCwd || !prior.sessionDigest : job.profile.turn !== 1) {
        return refusal('wrong-turn', 'This worker conversation has no matching completed preceding turn, or already has this turn.');
      }
      if (prior && source) return refusal('bad-request', 'A continuing worker conversation does not take a new checkout.');
    }
    if (job.revision && !source && !prior) return refusal('bad-request', 'A job at a revision needs its source.');
    const have = toolsOf(config, env);
    const missing = [...new Set(job.tools ?? [])].filter(tool => !have.includes(tool));
    if (missing.length) return { ...refusal('missing-tools', `This worker lacks ${missing.join(', ')}.`), missing };
    const busy = Object.values(jobs).filter(other => HOLDING.includes(other.state)).length;
    // Only an ordinary job that asks for a place waits in the line; anything else needs a free slot, as before the line.
    const place = job.profile ? null : line;
    const waiting = lineOf(jobs);
    const room = place ? Math.min(config.slots, place.slots) : config.slots;
    const hold = Boolean(place) && (busy >= room || waiting.length > 0);
    if (!place && busy >= config.slots) return refusal('no-slot', `Every slot on this worker is busy: ${busy} of ${config.slots}.`);
    if (hold && waiting.length >= place.limit) {
      return refusal('no-slot', `Every slot on this worker is busy (${busy} of ${room}) and its line is full (${waiting.length} of ${place.limit}).`);
    }
    makeFolder(home, job, source);
    // A waiting job keeps what it may start under: the slots its coordinator named, its turn, and the pairing that sent it.
    const lastTurn = Math.max(0, ...Object.values(jobs).map(other => other.line?.order ?? 0));
    const placeInLine = !hold ? {} : {
      line: {
        slots: place.slots,
        order: lastTurn + 1,
        pairing: pairingGeneration(tokenHash(coordinator.token)),
      },
    };
    const record = {
      id: job.id, title: job.title, coordinator: coordinator.id, state: hold ? WAITING : 'accepted', acceptedAt: stamp(now), startedAt: null, endedAt: null,
      executions: 0, revision: job.revision ?? null, tools: [...(job.tools ?? [])], model: job.model ?? null, effort: job.effort ?? null,
      error: null, cancel: null, runner: null, result: null,
      ...(job.profile ? { profile: job.profile, projectId: job.projectId, pairingId: coordinator.pairingId, expectedWorkerId: workerId, fingerprint: hash,
        ...(job.profile.kind === TEST_CHAT ? { testImage: readyImage } : {}),
        ...([WORKSPACE_CHAT, TEST_CHAT].includes(job.profile.kind) ? { sourceDigest: bundle?.sha256 ?? null } : {}),
        ...(prior ? { previousSessionId: prior.sessionId, previousSessionDigest: prior.sessionDigest, previousWorkspace: prior.workspaceIdentity } : {}) } : {}),
      ...placeInLine,
    };
    try {
      // The runner waits for this lock, so it reads the record with its pid in it. A waiting job gets its runner later.
      if (!hold) record.runner = { pid: launchRunner(home, job.id, env) };
      await store.change(doc => { doc.jobs[job.id] = record; });
    } catch (error) {
      if (record.runner) stopGroup(record.runner.pid);
      rmSync(jobFolder(home, job.id), { recursive: true, force: true });
      throw error;
    }
    return { ok: true, duplicate: false, receipt: receiptOf({ ...record, ahead: waiting.length }) };
  });
}

async function status(context, { coordinator, jobId }) {
  const job = await readJob(context, coordinator, jobId);
  return job ? { ok: true, job: publicJob(job) } : refusal('unknown-job');
}

async function list(context, { coordinator }) {
  const jobs = await withJobStore(context.home, store => settledJobs(store, context));
  const lineIndex = new Map(lineOf(jobs).map((job, index) => [job.id, index]));
  const owned = Object.values(jobs).filter(job => mine(jobs, coordinator, job.id)).sort(byAcceptance);
  return { ok: true, jobs: owned.map(job => publicJob(job.state === WAITING ? { ...job, ahead: lineIndex.get(job.id) } : job)) };
}

/** The patch its runner saved, at most `MOST_PATCH_BYTES` of it. */
function patchOf(file, { base, files }, protectedJob) {
  const original = readHead(file, MOST_PATCH_BYTES), text = original.toString('utf8');
  const cut = statSync(file).size > MOST_PATCH_BYTES || (protectedJob && !Buffer.from(text).equals(original));
  return { base, files, bytes: Buffer.byteLength(text), text, ...(cut ? { cut: true } : {}) };
}

/** What an ended job left, read from the files its runner wrote before it recorded the end, so the same every time. */
function resultOf(home, job) {
  const folder = jobFolder(home, job.id);
  // A named check left its answer, or nothing when it never ran to one: never a report or a patch.
  if (job.check) return { outcome: job.state, error: job.error, check: job.result?.check ? JSON.parse(readFileSync(join(folder, JOB_FILES.check), 'utf8')) : null };
  return {
    outcome: job.state,
    text: job.result ? readFileSync(join(folder, JOB_FILES.report), 'utf8') : '',
    error: job.error,
    patch: job.result?.patch ? patchOf(join(folder, JOB_FILES.patch), job.result.patch, job.profile) : null,
  };
}

async function result(context, { coordinator, jobId }) {
  const { home } = context;
  const job = await readJob(context, coordinator, jobId);
  if (!job) return refusal('unknown-job');
  if (!isEnded(job)) return refusal('not-ended');
  return { ok: true, job: publicJob(job), result: resultOf(home, job) };
}

/** Ends a job still in the line, which has no runner to tell: the stop is in its record at once, and it never starts. */
async function stopWaiting(store, job, now) {
  const at = stamp(now);
  const stopped = {
    state: 'cancelled',
    endedAt: at,
    cancel: { requestedAt: job.cancel?.requestedAt ?? at, stoppedAt: at, outcome: 'stopped' },
  };
  Object.assign(job, stopped);
  await store.change(doc => { Object.assign(doc.jobs[job.id], stopped); });
  return job;
}

/**
 * Takes back a job that has not started (086-work-while-asleep), as its coordinator asks once the machine was revoked:
 * one still in the line ends there and never starts. A job that started, or ended, is left as it is and only reported, so
 * a withdraw never stops work under way.
 */
async function withdraw(context, { coordinator, jobId }) {
  const job = await withJobStore(context.home, async store => {
    const waiting = mine(await settledJobs(store, context), coordinator, jobId);
    return waiting?.state === WAITING ? stopWaiting(store, waiting, context.now) : waiting;
  });
  return job ? { ok: true, job: publicJob(job) } : refusal('unknown-job');
}

/**
 * Asks for a job's stop. An ended job keeps its end, and the cancel says it came too late, once. A running job's runner
 * is told to stop and records the stop once its agent has exited; one still starting reads the cancel in its record and
 * never starts the agent; one waiting in the line ends at once. The answer waits a little for that record, then says
 * whatever the record says.
 */
async function cancel(context, { coordinator, jobId, stillPaired }) {
  const { home, now } = context;
  let job = await withJobStore(home, async store => {
    const found = mine(await settledJobs(store, context), coordinator, jobId);
    if (!found || (stillPaired && !stillPaired())) return null;
    if (found.state === WAITING) return stopWaiting(store, found, now);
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
    job = (await readJob(context, coordinator, jobId)) ?? job;
  }
  return { ok: true, job: publicJob(job) };
}

/**
 * Why this worker's isolated runner runs no check now, or null when it is ready (098-check-evidence). Only the runner the
 * worker verified when it was enabled counts: with none set, or one that no longer answers as it did then, a check is
 * refused and nothing runs on the machine in its place.
 */
async function runnerProblem(config, checkImage) {
  if (!validTestImage(config?.testImage) || !SHA256.test(config.testImageProof ?? '')) {
    return 'This worker has no isolated runner, so it runs no check. Its user enables one with hobkin worker init --test-image. Nothing ran.';
  }
  let ready = false;
  try {
    const probe = checkImage ?? (await import('./project-runner.mjs')).testImageReady;
    ready = await probe(config.testImage, config.testImageProof);
  } catch {
    ready = false;
  }
  return ready === true ? null
    : 'This worker\'s isolated runner is not ready: it no longer answers as it did when it was enabled, so it runs no check. Nothing ran.';
}

/**
 * Takes one of the worker's own named checks (098-check-evidence): its project, its name, one commit and that commit's
 * bundle. The command, its folder and its limits are the worker's, read from its settings now and kept with the job, so
 * the runner can tell when they changed before it began. The same request again, as after a lost answer, gets its receipt
 * and starts nothing; anything else under the same id is refused. A check needs the isolated runner and a free slot, and
 * never waits in the line.
 */
async function takeCheck(context, { coordinator, job, source: bundle, slots }, source) {
  const { home, env, now, launchRunner = startRunner } = context;
  // Asking the engine takes a while, so it happens before the lock, and what it answered for is checked again under it.
  const asked = readConfig(home);
  const unready = await runnerProblem(asked, context.checkImage);
  return withJobStore(home, async store => {
    const jobs = await settledJobs(store, context);
    const known = jobs[job.id];
    if (known) {
      const same = mine(jobs, coordinator, job.id) && known.check?.project === job.project && known.check.name === job.check
        && known.revision === job.revision && known.check.sourceDigest === bundle.sha256;
      return same ? { ok: true, duplicate: true, receipt: receiptOf(placed(jobs, coordinator, job.id)) }
        : refusal('bad-request', 'This job id already belongs to another coordinator, check or input.');
    }
    if (unready) return refusal('no-runner', unready);
    const config = readConfig(home);
    if (config.testImage !== asked.testImage || config.testImageProof !== asked.testImageProof) {
      return refusal('no-runner', 'This worker\'s isolated runner changed while it was being asked for. Nothing ran.');
    }
    const check = checkOf(config, job.project, job.check);
    if (!check) {
      const names = checkNames(config, job.project);
      const runs = names.length ? `It runs these for ${job.project}: ${names.join(', ')}.` : `It runs none for ${job.project}.`;
      return refusal('unknown-check', `This worker keeps no check named ${job.check} for ${job.project}. ${runs} Nothing ran.`);
    }
    const busy = Object.values(jobs).filter(other => HOLDING.includes(other.state)).length;
    const room = Math.min(config.slots, slots);
    const waiting = lineOf(jobs).length;
    if (busy >= room || waiting) {
      return refusal('no-slot', `Every slot on this worker is busy (${busy} of ${room})${waiting ? ` and ${waiting} job${waiting === 1 ? '' : 's'} wait in its line` : ''}, so the check was not taken. Nothing ran.`);
    }
    makeFolder(home, { id: job.id }, source);
    const record = {
      id: job.id, title: `Check ${job.check} of ${job.project}`, coordinator: coordinator.id, state: 'accepted', acceptedAt: stamp(now), startedAt: null, endedAt: null,
      executions: 0, revision: job.revision, tools: [], model: null, effort: null, error: null, cancel: null, runner: null, result: null,
      check: { project: job.project, name: job.check, timeoutMs: check.timeoutMs, outputBytes: check.outputBytes, digest: checkDigest(check),
        testImage: config.testImage, testImageProof: config.testImageProof, sourceDigest: bundle.sha256 },
    };
    try {
      // The runner waits for this lock, so it reads the record with its pid in it.
      record.runner = { pid: launchRunner(home, job.id, env) };
      await store.change(doc => { doc.jobs[job.id] = record; });
    } catch (error) {
      if (record.runner) stopGroup(record.runner.pid);
      rmSync(jobFolder(home, job.id), { recursive: true, force: true });
      throw error;
    }
    return { ok: true, duplicate: false, receipt: receiptOf(record) };
  });
}

const BY_TOKEN = { unpair, accept, status, result, cancel, list, withdraw, check: takeCheck };

async function answerProfile(context, header, source) {
  const { home, config } = context;
  const pairing = readPairing(home).coordinator;
  if (!pairing || config.workerId !== header.workerId || pairing.id !== header.coordinator.id || !authenticatedRequest(pairing.tokenHash, header)) return refusal('unpaired');
  const coordinator = { id: pairing.id, pairingId: pairingGeneration(pairing.tokenHash) };
  const stillPaired = () => sameDigest(readPairing(home).coordinator?.tokenHash, pairing.tokenHash);
  const run = async () => {
    if (header.op === 'profile-probe' || header.op === 'accept-profile') {
      const { kind, model, effort } = header.job ? { ...header.job, kind: header.job.profile.kind } : header;
      const readyImage = kind === TEST_CHAT ? await readyTestImage(config, context.checkImage) : null;
      if (!capabilitiesOf(config, readyImage).includes(kind)) return refusal('unsupported-profile', 'This worker is not configured for that protected profile.');
      if (!modelAllowed(config, model)) return refusal('unsupported-model', 'This model does not match the model configured on this worker.');
      try {
        const check = context.checkModel ?? (await import('./profile-session.mjs')).checkProfileModel;
        if (!await check(model, effort)) throw Error();
      } catch { return refusal('unsupported-model', 'The requested Pi SDK, model, login or thinking level is unavailable on this worker.'); }
      const latest = readConfig(home);
      if (!modelAllowed(latest, model) || !capabilitiesOf(latest, readyImage).includes(kind)) return refusal('unsupported-profile', 'The worker profile changed during negotiation.');
      return header.op === 'profile-probe' ? { ok: true } : accept(context, { ...header, coordinator }, source, readyImage);
    }
    const job = await readJob(context, coordinator, header.jobId);
    if (!job) return existsSync(jobFolder(home, header.jobId))
      ? refusal('lost-receipt', 'There is a workspace but no matching job receipt; it will not run again.') : refusal('unknown-job');
    if (header.fingerprint !== job.fingerprint) return refusal('id-conflict', 'The job id belongs to a different input.');
    if (header.op === 'status-profile') return { ok: true, job: publicJob(job) };
    if (header.op === 'result-profile') return isEnded(job) ? { ok: true, job: publicJob(job), result: resultOf(home, job) } : refusal('not-ended');
    return cancel(context, { ...header, coordinator, stillPaired });
  };
  const reply = await run();
  return stillPaired() ? signReply(pairing.tokenHash, header, reply) : refusal('unpaired');
}

/**
 * The reply to one request that holds up, for the worker whose home and configuration are given. `uid` is the user it
 * runs as, which `hello` reports.
 */
export function answerOp(header, source, { home, config, env = process.env, uid, now = Date.now, launchRunner, checkModel, checkImage }) {
  const context = { home, config, env, uid, now, launchRunner, checkModel, checkImage };
  if (PROFILE_OPS.includes(header.op)) return answerProfile(context, header, source);
  if (header.op === 'hello') return hello(context, readPairing(home), header.coordinator?.id);
  if (header.op === 'pair') return pair(context, header);
  if (!holds(readPairing(home), header.coordinator)) return refusal('unpaired');
  const { id, token } = header.coordinator;
  return BY_TOKEN[header.op](context, { ...header, coordinator: { id, token } }, source);
}
