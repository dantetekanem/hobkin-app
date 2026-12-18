import { admitProfile, finalOwnerGuard, forgetParent, needsSource, profileCall, profileProblem, waitingForParent } from './profile-coordinator.mjs';
import { CHILD, PACKET, fingerprint, wireJob } from './profile-wire.mjs';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import lockfile from 'proper-lockfile';
import { HOLDS_SLOT, MACHINE_NAME, MOST_BRIEF_BYTES, MOST_PATCH_BYTES, MOST_RESULT_CHARS, PROTOCOL, REVISION, TOOL, WORKER_ENDED, UUID, newJobId, sha256, validProfile } from './protocol.mjs';
import { allowedProject, emptyScope, emptyWorkspace, occupiedCountsOf, place, windowChatJob } from './placement.mjs';
import { windowWorkspaceSpec } from './chat.mjs';
import { makeBundle, projectOf } from './source.mjs';
import { askCancel, askedCancel, askedCancels, forgetCancel, hasPendingPoolWork, isEnded, patchFile, poolFolder, readJob, stamp, storedJob, storedJobs, writeJob, writePrivate } from './jobs.mjs';
import { coordinatorIdentity, factsOf, poolMachines, readContact, readMachines, writeContact } from './machines.mjs';
import { createLink, linkWords } from './link.mjs';

/**
 * The compute pool's coordinator on the Mac (085-compute-pool). `submitJob` records a job with its id before anything is
 * sent. `tickPool`, which the running hobkin calls on its tick and `hobkin pool tick` calls by hand, does the rest under the
 * pool's lock, in this order: it takes the cancels asked for, asks each machine that holds a job how that job is, places
 * the queued jobs, sends them, and tells whoever asked about each job that ended. A machine is asked who it is before any
 * job goes to it in the same tick, so a brief only ever leaves for the worker that was paired, and only for a project that
 * machine is allowed.
 */

/** How often a machine is asked about its jobs while the running hobkin ticks every second. */
export const POLL_MS = 15000;
// Refusals that are about the machine, not the job: the machine waits until it answers as it should.
const MACHINE_REFUSALS = new Set(['unpaired', 'not-initialized', 'root', 'version']);
const MOST_PATCH_FILES = 10000;
const ticking = new Set();

const holdsSlot = job => HOLDS_SLOT.includes(job.state);
const sentence = message => String(message).trim().replace(/[.!]?$/, '.');

function briefOf(file) {
  const size = statSync(file).size;
  if (!size) throw Error(`${file} is empty.`);
  if (size > MOST_BRIEF_BYTES) throw Error(`${file} is larger than a pool job's brief may be (${MOST_BRIEF_BYTES} bytes).`);
  return readFileSync(file, 'utf8');
}

/**
 * Records a job for the pool and decides at once whether it can ever go: a job for a machine that is not paired or was
 * revoked, or that no machine it may use is allowed to work on, is refused here, before anything leaves this Mac, and
 * `onEnd` hears of it. Otherwise it waits for the tick, with the reason when it cannot go yet. Nothing is sent here.
 */
export function submitJob(root, spec, { now = Date.now(), onEnd, authorizeDispatch } = {}) {
  const { title = 'pool job', briefFile, pin = null, tools = [], cwd = process.cwd(), revision = null, tier, model, effort, caller = { kind: 'cli' } } = spec;
  if (pin !== null && !MACHINE_NAME.test(pin)) throw Error('A pool job goes to a paired machine by its name, or to any machine.');
  if (!Array.isArray(tools) || !tools.every(tool => typeof tool === 'string' && TOOL.test(tool))) throw Error('A pool job names its tools such as git or cargo.');
  if (revision !== null && !REVISION.test(revision)) throw Error('A pool job names its revision by the whole name of a commit.');
  if (!spec.profile && (spec.id !== undefined || spec.expectedWorkerId !== undefined)) throw Error('A reserved external job needs an explicit execution profile.');
  if (spec.profile !== undefined && !validProfile(spec.profile, spec.id)) throw Error('Invalid external worker profile.');
  if (spec.workspace !== undefined || (windowChatJob(spec) && !windowWorkspaceSpec(root, spec))) throw Error('Only the window that owns a granted conversation turn can submit it.');
  const blank = emptyWorkspace(spec.profile);
  if (blank && (cwd !== null || revision !== null)) throw Error('An empty workspace takes no checkout or revision.');
  const brief = briefOf(briefFile);
  const project = blank ? { key: emptyScope(spec.profile.thread), top: null } : projectOf(cwd);
  if (spec.profile && project.key !== spec.expectedProject) throw Error('The authorized project no longer matches this checkout.');
  if (revision && !project.git) throw Error(`A revision needs a git checkout, and ${cwd} is not in one.`);
  const job = {
    id: newJobId(), title: String(title).slice(0, 200), createdAt: stamp(now), state: 'queued', reason: null,
    pin, machine: null, workerId: null, project: project.key, top: project.top, cwd: blank ? null : resolve(cwd), revision, tools: [...new Set(tools)],
    ...(tier ? { tier } : {}), ...(model ? { model } : {}), ...(effort ? { effort } : {}),
    briefFile: resolve(briefFile), caller, executions: 0, contact: null, cancel: null, result: null, patch: null,
  };
  function create() {
    const machines = poolMachines(root);
    const machine = machines[job.pin];
    const problem = job.profile && profileProblem(job, machine, machine?.contact?.facts, coordinatorIdentity(root).id);
    const decision = problem ? { kind: 'refuse', reason: problem } : place(job, machines, storedJobs(root));
    if (decision.kind === 'refuse') Object.assign(job, { state: 'refused', reason: decision.reason, endedAt: stamp(now) });
    else if (decision.kind === 'wait') job.reason = decision.reason;
    writeJob(root, job);
    if (job.state === 'refused' && onEnd) tell({ root, now, onEnd }, job);
    return { job };
  }
  return spec.profile ? admitProfile(root, spec, job, brief, authorizeDispatch, create) : create();
}

/**
 * Asks for a job to stop. The tick does it: a job still queued here ends at once, since nothing was sent, and one a
 * machine has stays pending until that machine's worker says it stopped or that it had already ended. Asking twice is
 * asking once.
 */
export function requestCancel(root, id, { now = Date.now() } = {}) {
  const job = readJob(root, id);
  if (!job) throw Error(`No pool job ${id}. hobkin pool jobs lists them.`);
  if (!job.cancel) askCancel(root, id, now);
  return readJob(root, id);
}

/**
 * One turn of the pool, a no-op until the first job exists. Returns null when another driver holds the pool, otherwise
 * what the turn did. `pollMs` is how long a machine's last answer stands before it is asked again; 0 asks every turn.
 */
export async function tickPool({ root, link = createLink(), now = Date.now(), onEnd, pollMs = POLL_MS } = {}) {
  const folder = poolFolder(root);
  if (!existsSync(join(folder, 'jobs')) || ticking.has(folder)) return null;
  if (!existsSync(join(folder, 'tick.lock')) && !hasPendingPoolWork(root)) {
    return { visited: [], sent: [], ended: [] };
  }
  ticking.add(folder);
  let release = null;
  try {
    try {
      release = await lockfile.lock(folder, { lockfilePath: join(folder, 'tick.lock'), realpath: false, retries: 0, stale: 120000, update: 20000, onCompromised: () => {} });
    } catch (error) {
      if (error.code === 'ELOCKED') return null;
      throw error;
    }
    const told = onEnd ?? (await import('./sessions.mjs')).endPoolSession.bind(null, root);
    return await runTick({ root, link, now, onEnd: told, pollMs });
  } finally {
    await release?.().catch(() => {});
    ticking.delete(folder);
  }
}

/** Asks each named machine, or every paired one, who it is now, and keeps what it said. */
export async function refreshMachines(root, { link = createLink(), now = Date.now(), names } = {}) {
  const paired = readMachines(root);
  const chosen = names ?? Object.keys(paired);
  for (const name of chosen) if (!Object.hasOwn(paired, name)) throw Error(`No machine named ${name} is paired with this hobkin.`);
  if (!chosen.length) return [];
  const tick = startTick({ root, link, now, pollMs: 0 });
  await Promise.all(chosen.map(name => check(tick, tick.settings[name])));
  keepContact(tick);
  return chosen.map(name => ({ name, ...tick.contact[name] }));
}

function startTick({ root, link, now, onEnd = () => {}, pollMs }) {
  return {
    root, link, now, onEnd, pollMs, coordinator: coordinatorIdentity(root), settings: readMachines(root), contact: readContact(root),
    jobs: storedJobs(root), verified: new Set(), touched: new Set(), sent: [], ended: [], faults: [],
  };
}

/** One machine's part of a turn: what goes wrong there is kept for the turn's answer and never stops the other machines. */
const apart = (tick, name, work) => work().catch(error => { tick.faults.push({ machine: name, message: error?.message ?? String(error) }); });

async function runTick(options) {
  const tick = startTick(options);
  takeCancels(tick);
  await Promise.all(machinesToVisit(tick).map(name => apart(tick, name, () => visit(tick, tick.settings[name]))));
  const sends = placeQueued(tick);
  const byMachine = Map.groupBy(sends, job => job.machine);
  await Promise.all([...byMachine].map(([name, jobs]) => apart(tick, name, () => sendAll(tick, tick.settings[name], jobs))));
  keepContact(tick);
  for (const job of tick.jobs) if (isEnded(job) && !job.toldAt) tell(tick, job);
  return { visited: [...tick.touched].sort(), sent: tick.sent, ended: tick.ended, ...(tick.faults.length ? { faults: tick.faults } : {}) };
}

const save = (tick, job) => writeJob(tick.root, job);

/** Only the machines this turn heard from are written, so a pairing made meanwhile is kept. */
function keepContact(tick) {
  if (!tick.touched.size) return;
  const latest = readContact(tick.root);
  for (const name of tick.touched) latest[name] = tick.contact[name];
  writeContact(tick.root, latest);
}

/** Whoever asked hears of an ended job once; when that fails the next turn tries again. */
function tell(tick, job) {
  try {
    if (job.profile) forgetParent(tick.root, job.id); // Its owner reads the archived job, not a generic pool session report.
    else tick.onEnd(job);
  } catch {
    return;
  }
  job.toldAt = stamp(tick.now);
  writeJob(tick.root, job);
}

function takeCancels(tick) {
  const entries = Object.entries(askedCancels(tick.root));
  if (!entries.length) return;
  const jobsById = new Map(tick.jobs.map(each => [each.id, each]));
  for (const [id, asked] of entries) {
    // A job that ended and was told is no longer among the tick's, and its cancel came too late.
    const job = jobsById.get(id) ?? storedJob(tick.root, id);
    if (job && !job.cancel) {
      if (isEnded(job)) job.cancel = { state: 'too-late', requestedAt: asked.requestedAt, settledAt: stamp(tick.now) };
      else if (job.state === 'queued') stopUnsent(tick, job, asked.requestedAt, 'Cancelled before it was sent. Nothing left this Mac.');
      else job.cancel = { state: 'pending', requestedAt: asked.requestedAt };
      save(tick, job);
    }
    forgetCancel(tick.root, id);
  }
}

function stopUnsent(tick, job, requestedAt, reason) {
  Object.assign(job, { state: 'cancelled', reason, endedAt: stamp(tick.now) });
  job.cancel = { state: 'confirmed', requestedAt, settledAt: stamp(tick.now), by: 'coordinator' };
  tick.ended.push(job.id);
}

const due = (tick, name) => {
  const checkedAt = tick.contact[name]?.checkedAt;
  return !Number.isFinite(checkedAt) || tick.now - checkedAt >= tick.pollMs;
};

/** Machines with a job to follow, or that a queued job may go to, whose last answer is old enough to ask again. */
function machinesToVisit(tick) {
  const followingMachines = new Set();
  const pinnedQueued = new Set();
  let hasUnpinnedQueued = false;
  for (const job of tick.jobs) {
    if (job.machine && holdsSlot(job)) followingMachines.add(job.machine);
    if (job.state === 'queued') {
      if (job.pin) pinnedQueued.add(job.pin);
      else hasUnpinnedQueued = true;
    }
  }
  return Object.values(tick.settings).filter(machine => {
    const following = followingMachines.has(machine.name);
    const wanted = !machine.revokedAt && (hasUnpinnedQueued || pinnedQueued.has(machine.name));
    return (following || wanted) && due(tick, machine.name);
  }).map(machine => machine.name);
}

async function ask(tick, machine, header, source = null) {
  try {
    return await tick.link.call(machine, { v: PROTOCOL, ...header }, source);
  } catch (error) {
    return { ok: false, unreachable: true, message: error.message };
  }
}

const otherWorker = (machine, id) => `a different worker answers at ${linkWords(machine.link)} (${id ?? 'with no id'}), not the one paired as ${machine.name}; if it was reinstalled, remove it and pair it again`;
const forgotUs = 'its worker no longer knows this hobkin, since it was reset or unpaired; remove it and pair it again';

/** The machine could not be reached, or did not answer as the worker that was paired: its jobs' outcomes are unknown. */
function noContact(tick, machine, message) {
  const before = tick.contact[machine.name];
  tick.contact[machine.name] = {
    reachable: false, since: before?.reachable === false ? before.since : tick.now, checkedAt: tick.now, message, facts: before?.facts ?? null,
  };
  tick.touched.add(machine.name);
  tick.verified.delete(machine.name);
  for (const job of tick.jobs.filter(job => job.machine === machine.name && holdsSlot(job))) {
    if (job.contact?.lost && job.contact.message === message) continue;
    job.contact = { lost: true, since: job.contact?.since ?? stamp(tick.now), message };
    save(tick, job);
  }
  return false;
}

function heard(tick, machine, facts) {
  const before = tick.contact[machine.name];
  tick.contact[machine.name] = { reachable: true, since: before?.reachable === true ? before.since : tick.now, checkedAt: tick.now, message: null, facts };
  tick.touched.add(machine.name);
  tick.verified.add(machine.name);
}

/** Asks a machine who it is: true when it answers as the worker that was paired, and still knows this hobkin. */
async function check(tick, machine) {
  const answer = await ask(tick, machine, { op: 'hello', coordinator: { id: tick.coordinator.id } });
  if (!answer.ok) return noContact(tick, machine, answer.message);
  const { reply } = answer;
  if (!reply.ok) return noContact(tick, machine, `its worker refused: ${reply.message}`);
  if (reply.worker?.id !== machine.workerId) return noContact(tick, machine, otherWorker(machine, reply.worker?.id));
  if (!reply.paired) return noContact(tick, machine, forgotUs);
  heard(tick, machine, factsOf(reply));
  return true;
}

/**
 * One request about a job, with this hobkin's token: the worker's reply, or null when the machine was not reached or did
 * not answer as the paired worker, which is recorded on the machine and its jobs.
 */
async function workerCall(tick, machine, body, source = null, job = null, prechecked = null) {
  if (job?.profile) return profileCall(tick, machine, job, { ...body, op: body.op === 'profile-probe' ? body.op : `${body.op}-profile` }, source, message => noContact(tick, machine, message) || null, prechecked);
  const answer = await ask(tick, machine, { ...body, coordinator: { id: tick.coordinator.id, token: machine.token } }, source);
  if (!answer.ok) return noContact(tick, machine, answer.message) || null;
  const { reply } = answer;
  if (reply.worker && reply.worker.id !== machine.workerId) return noContact(tick, machine, otherWorker(machine, reply.worker.id)) || null;
  if (!reply.ok && MACHINE_REFUSALS.has(reply.code)) return noContact(tick, machine, reply.code === 'unpaired' ? forgotUs : `its worker refused: ${reply.message}`) || null;
  return reply;
}

async function visit(tick, machine) {
  if (!(await check(tick, machine))) return;
  for (const job of tick.jobs.filter(job => job.machine === machine.name && holdsSlot(job))) {
    if (!(await follow(tick, machine, job))) return;
  }
}

/**
 * What became of a job a machine has, or may have: its state, a cancel waiting for the worker, and its result once it
 * ended. A job whose sending was never answered is asked about first, and sent again, under its id and to this machine
 * only, when the worker never got it. False when contact was lost on the way.
 */
async function follow(tick, machine, job) {
  const stopping = job.cancel?.state === 'pending';
  // A withdraw ends only a job still in the line, so one that started meanwhile carries on, as after any revoke.
  const takeBack = !stopping && job.line ? takeBackReason(tick, machine) : null;
  const cancelling = stopping && job.state !== 'sending';
  const op = cancelling ? 'cancel' : takeBack ? 'withdraw' : 'status';
  let reply = await workerCall(tick, machine, { op, jobId: job.id }, null, job);
  if (!reply) return false;
  if (!reply.ok && reply.code === 'unknown-job') {
    if (job.state !== 'sending') return vanished(tick, machine, job);
    if (stopping) {
      stopUnsent(tick, job, job.cancel.requestedAt, `Cancelled before ${machine.name} had it. Nothing ran there.`);
      save(tick, job);
      return true;
    }
    return send(tick, machine, job);
  }
  if (!reply.ok) {
    if (job.profile && ['id-conflict', 'lost-receipt'].includes(reply.code)) return noContact(tick, machine, 'The original worker no longer has a matching job receipt.');
    return true;
  }
  if (stopping && job.state === 'sending' && !WORKER_ENDED.includes(reply.job?.state)) {
    reply = await workerCall(tick, machine, { op: 'cancel', jobId: job.id }, null, job);
    if (!reply) return false;
    if (!reply.ok) return true;
  }
  if (takeBack && reply.job?.state === 'cancelled' && reply.job.executions === 0) return takenBack(tick, job, reply.job, takeBack);
  adopt(tick, machine, job, reply.job ?? {});
  if (!WORKER_ENDED.includes(reply.job?.state)) return true;
  const problem = currentProfileProblem(tick, job, tick._lastProfileSnapshot);
  // Status and stop on the original pairing remain possible after revocation. Do not fetch content from a revoked role.
  if (problem) return withhold(tick, job, reply.job, problem);
  return collect(tick, machine, job);
}

/**
 * A job its worker holds in its line says so, with how many wait ahead of it there (086-work-while-asleep). It is
 * accepted, not running, until the worker starts it. Any other job carries no such mark.
 */
function markLine(job, machine, record) {
  if (job.profile || record.state !== 'waiting') {
    delete job.line;
    return;
  }
  const ahead = Number.isSafeInteger(record.ahead) && record.ahead > 0 ? record.ahead : 0;
  job.line = { ahead };
  job.reason = `Waiting in line on ${machine.name}, ${ahead ? `${ahead} ahead of it` : 'next to start'}. It starts there by itself when a slot frees.`;
}

/**
 * Why a job waiting in a machine's line must come back before it starts: the user revoked the machine since the job was
 * sent. Any paired machine takes any project, so that is the only reason. Null while the machine may still run it. The
 * user's settings are read now, as before a send.
 */
function takeBackReason(tick, machine) {
  const current = readMachines(tick.root)[machine.name];
  if (current?.revokedAt) return `${machine.name} was revoked before this job started there, so it was taken back. It never ran.`;
  return null;
}

/** A job its worker confirmed it ended in the line, before any run: it ends here with the reason, and its caller hears it. */
function takenBack(tick, job, record, reason) {
  Object.assign(job, {
    state: 'cancelled',
    reason,
    endedAt: record.endedAt ?? stamp(tick.now),
    contact: null,
    result: { outcome: 'cancelled', text: '', error: reason },
  });
  delete job.line;
  save(tick, job);
  tick.ended.push(job.id);
  return true;
}

/** What the worker's record says, kept on the Mac's job, short of its end, which `collect` records with the result. */
function adopt(tick, machine, job, record) {
  let changed = false;
  const nextWorkerId = job.workerId ?? machine.workerId;
  if (job.workerId !== nextWorkerId) { job.workerId = nextWorkerId; changed = true; }
  const nextAcceptedAt = record.acceptedAt ?? job.acceptedAt ?? null;
  if (job.acceptedAt !== nextAcceptedAt) { job.acceptedAt = nextAcceptedAt; changed = true; }
  const nextStartedAt = record.startedAt ?? job.startedAt ?? null;
  if (job.startedAt !== nextStartedAt) { job.startedAt = nextStartedAt; changed = true; }
  if (Number.isSafeInteger(record.executions) && job.executions !== record.executions) {
    job.executions = record.executions;
    changed = true;
  }
  const nextState = !WORKER_ENDED.includes(record.state)
    ? (record.state === 'running' ? 'running' : 'accepted')
    : (job.state === 'sending' ? 'accepted' : job.state);
  if (job.state !== nextState) { job.state = nextState; changed = true; }
  if (job.contact !== null) { job.contact = null; changed = true; }
  const prevLine = job.line;
  const prevReason = job.reason;
  job.reason = null;
  markLine(job, machine, record);
  if (job.reason !== prevReason) changed = true;
  if (prevLine !== undefined || job.line !== undefined) {
    if (!prevLine || !job.line || prevLine.ahead !== job.line.ahead || Object.keys(prevLine).length !== 1) changed = true;
  }
  if (job.cancel?.state === 'pending') {
    if (record.cancel?.stoppedAt) {
      job.cancel = { ...job.cancel, state: 'confirmed', settledAt: record.cancel.stoppedAt };
      changed = true;
    } else if (record.cancel?.outcome === 'already-ended') {
      job.cancel = { ...job.cancel, state: 'too-late', settledAt: stamp(tick.now) };
      changed = true;
    }
  }
  if (changed) save(tick, job);
}

const text = (value, most) => (typeof value === 'string' ? value.slice(0, most) : '');

/** The patch a job brought back, saved beside it. Its base is the revision this Mac sent, whatever the worker says. */
function keepPatch(tick, job, patch) {
  if (!job.revision || !patch || typeof patch.text !== 'string') return null;
  const file = patchFile(tick.root, job.id);
  const body = patch.text.slice(0, MOST_PATCH_BYTES);
  writePrivate(file, body);
  const files = Array.isArray(patch.files) ? patch.files.slice(0, MOST_PATCH_FILES)
    .filter(entry => typeof entry?.path === 'string').map(({ status, path }) => ({ status: String(status ?? '?').slice(0, 8), path })) : [];
  const cut = Boolean(patch.cut) || body.length < patch.text.length;
  return { file, base: job.revision, files, bytes: Buffer.byteLength(body), ...(job.profile ? { sha256: sha256(body) } : {}), ...(cut ? { cut: true } : {}) };
}

function currentProfileProblem(tick, job, snapshot = null) {
  if (!job.profile) return false;
  const machine = snapshot?.pin === job.pin ? snapshot.machine : readMachines(tick.root)[job.pin];
  const coordinatorId = snapshot?.pin === job.pin ? snapshot.coordinatorId : coordinatorIdentity(tick.root).id;
  return profileProblem(job, machine, tick.contact[job.pin]?.facts, coordinatorId);
}

function withhold(tick, job, record, problem) {
  const reason = `${problem} The worker's result was withheld.`;
  if (record.state !== 'cancelled') fail(tick, job, reason);
  else {
    Object.assign(job, { state: 'cancelled', reason, endedAt: record.endedAt, result: { outcome: 'cancelled', text: '', error: reason } });
    save(tick, job);
    tick.ended.push(job.id);
  }
  return true;
}

/** An ended job's result, kept with its patch beside it. The patch is only saved: nothing applies it. */
async function collect(tick, machine, job) {
  const reply = await workerCall(tick, machine, { op: 'result', jobId: job.id }, null, job);
  if (!reply) return false;
  if (!reply.ok || !WORKER_ENDED.includes(reply.result?.outcome)) return true;
  const { result } = reply;
  const record = reply.job ?? {};
  if (job.profile) {
    const problem = currentProfileProblem(tick, job, tick._lastProfileSnapshot);
    if (record.state !== result.outcome || (result.outcome === 'finished' && !UUID.test(record.sessionId))) {
      noContact(tick, machine, 'The protected result did not match its job state or session.');
      return false;
    }
    job.profileReceipt = { workerId: job.expectedWorkerId, fingerprint: job.fingerprint, sessionId: record.sessionId ?? null };
    if (problem) return withhold(tick, job, record, problem);
    if (result.patch && (result.patch.base !== job.revision || typeof result.patch.text !== 'string' || result.patch.bytes !== Buffer.byteLength(result.patch.text)
      || result.patch.bytes > MOST_PATCH_BYTES || result.patch.cut || (job.profile.kind !== PACKET && job.profile.kind !== CHILD))) {
      fail(tick, job, 'The protected result had an unexpected, incomplete or mismatched patch.'); return true;
    }
  }
  job.result = { outcome: result.outcome, text: text(result.text, MOST_RESULT_CHARS), error: typeof result.error === 'string' ? text(result.error, MOST_RESULT_CHARS) : null };
  job.patch = keepPatch(tick, job, result.patch);
  job.state = result.outcome;
  if (Number.isSafeInteger(record.executions)) job.executions = record.executions;
  job.startedAt = record.startedAt ?? job.startedAt ?? null;
  job.endedAt = record.endedAt ?? stamp(tick.now);
  if (job.cancel?.state === 'pending') {
    // It ended before the cancel reached it, or with the stop the cancel asked for.
    job.cancel = result.outcome === 'cancelled' && record.cancel?.stoppedAt
      ? { ...job.cancel, state: 'confirmed', settledAt: record.cancel.stoppedAt }
      : { ...job.cancel, state: 'too-late', settledAt: stamp(tick.now) };
  }
  save(tick, job);
  tick.ended.push(job.id);
  return true;
}

/** The worker no longer has a job it took, as after its home was reset: what became of it cannot be known now. */
function vanished(tick, machine, job) {
  Object.assign(job, {
    state: 'interrupted', endedAt: stamp(tick.now),
    reason: `${machine.name} no longer has this job, as if its worker had been reset. What became of it is unknown, and it was not run again.`,
  });
  save(tick, job);
  tick.ended.push(job.id);
  return true;
}

function placeQueued(tick) {
  const machines = Object.fromEntries(Object.entries(tick.settings).map(([name, machine]) => {
    const seen = tick.contact[name];
    return [name, { ...machine, tools: seen?.facts?.tools ?? machine.tools ?? [], ...(seen ? { contact: seen } : {}) }];
  }));
  const sortedMachines = Object.values(machines).sort((a, b) => a.name.localeCompare(b.name));
  const occupiedCounts = occupiedCountsOf(tick.jobs);
  const placeOptions = { occupiedCounts, sortedMachines };
  const sends = [];
  for (const job of tick.jobs.filter(each => each.state === 'queued')) {
    if (job.notBefore > tick.now) continue;
    const machine = machines[job.pin];
    const problem = job.profile && profileProblem(job, machine, machine?.contact?.facts, tick.coordinator.id);
    const decision = problem ? { kind: 'refuse', reason: problem } : waitingForParent(tick.root, job)
      ? { kind: 'wait', reason: 'Waiting for the parent session to authorize this child.' } : place(job, machines, tick.jobs, placeOptions);
    if (decision.kind === 'refuse') {
      Object.assign(job, { state: 'refused', reason: decision.reason, endedAt: stamp(tick.now) });
      tick.ended.push(job.id);
      save(tick, job);
    } else if (decision.kind === 'wait') {
      if (job.reason !== decision.reason) {
        job.reason = decision.reason;
        save(tick, job);
      }
    } else {
      Object.assign(job, { state: 'sending', machine: decision.machine, reason: null, sentAt: stamp(tick.now), notBefore: null });
      occupiedCounts.set(decision.machine, (occupiedCounts.get(decision.machine) ?? 0) + 1);
      save(tick, job);
      sends.push(job);
    }
  }
  return sends;
}

/**
 * Back in the queue, with nothing left behind on the machine, for placement to decide again. One a worker turned away waits
 * a poll before it is offered again, so a machine that keeps refusing is not sent the brief every second.
 */
function requeue(tick, job, reason, { turnedAway = false } = {}) {
  Object.assign(job, { state: 'queued', machine: null, sentAt: null, contact: null, reason: reason ?? job.reason, notBefore: turnedAway ? tick.now + tick.pollMs : null });
  save(tick, job);
}

function refuse(tick, job, reason) {
  Object.assign(job, { state: 'refused', reason, endedAt: stamp(tick.now) });
  save(tick, job);
  tick.ended.push(job.id);
}

function fail(tick, job, reason) {
  Object.assign(job, { state: 'failed', reason, endedAt: stamp(tick.now), result: { outcome: 'failed', text: '', error: reason } });
  save(tick, job);
  tick.ended.push(job.id);
}

/** A machine's new jobs, one at a time, after it said who it is in this turn. Those not sent go back to the queue. */
async function sendAll(tick, machine, jobs) {
  if (!tick.verified.has(machine.name) && !(await check(tick, machine))) {
    for (const job of jobs) requeue(tick, job, null);
    return;
  }
  for (const [index, job] of jobs.entries()) {
    if (await send(tick, machine, job)) continue;
    for (const rest of jobs.slice(index + 1)) requeue(tick, rest, null);
    return;
  }
}

function stoppedBeforeTransfer(tick, job) {
  const cancel = askedCancel(tick.root, job.id);
  if (!cancel) return false;
  stopUnsent(tick, job, cancel.requestedAt, 'Cancelled before transfer. Nothing was sent.');
  save(tick, job);
  return true;
}

async function ownerAllows(tick, job) {
  try {
    if (await finalOwnerGuard(tick.root, job) === 'allow') return true;
    requeue(tick, job, windowChatJob(job) ? 'Waiting for the window that owns this conversation turn.' : 'Waiting for the authorizing parent session.');
  } catch (error) {
    if (!stoppedBeforeTransfer(tick, job)) refuse(tick, job, error.message);
  }
  return false;
}

/** No task bytes have left yet, even when a profile/model probe is lost. Revalidate after both bundle and asynchronous consent. */
async function transferFence(tick, machine, job, sent) {
  if (fingerprint(sent) !== job.fingerprint) { fail(tick, job, 'The immutable input changed. Nothing was sent.'); return { status: 'skip' }; }
  const beforeMachine = readMachines(tick.root)[job.pin];
  const beforeCoordinatorId = coordinatorIdentity(tick.root).id;
  const before = profileProblem(job, beforeMachine, tick.contact[job.pin]?.facts, beforeCoordinatorId);
  if (before) { refuse(tick, job, before); return { status: 'skip' }; }
  const probe = await workerCall(tick, machine, { op: 'profile-probe', kind: job.profile.kind, model: job.model, effort: job.effort }, null, job,
    { current: beforeMachine, coordinatorId: beforeCoordinatorId });
  if (!probe) { requeue(tick, job, job.contact?.message); return { status: 'offline' }; }
  if (!probe.ok) { refuse(tick, job, probe.message); return { status: 'skip' }; }
  try {
    if (!emptyWorkspace(job.profile) && projectOf(job.cwd).key !== job.project) throw Error('The authorized checkout changed before transfer.');
  } catch (error) { refuse(tick, job, error.message); return { status: 'skip' }; }
  if (!await ownerAllows(tick, job)) return { status: 'skip' };
  const afterMachine = readMachines(tick.root)[job.pin];
  const afterCoordinatorId = coordinatorIdentity(tick.root).id;
  const after = profileProblem(job, afterMachine, tick.contact[job.pin]?.facts, afterCoordinatorId);
  if (after) { refuse(tick, job, after); return { status: 'skip' }; }
  return stoppedBeforeTransfer(tick, job) ? { status: 'skip' } : { status: 'send', prechecked: { current: afterMachine, coordinatorId: afterCoordinatorId } };
}

/**
 * Sends a job to the machine placement chose. Right before anything leaves, the user's settings are read again, so a
 * machine revoked or a project taken back meanwhile gets nothing. False when no answer came: the job keeps the machine and
 * its slot, with its outcome unknown until the machine answers again.
 */
async function send(tick, machine, job) {
  const machines = readMachines(tick.root);
  const current = machines[machine.name];
  const roleProblem = job.profile && profileProblem(job, machines[job.pin], tick.contact[job.pin]?.facts, coordinatorIdentity(tick.root).id);
  if (roleProblem) { refuse(tick, job, roleProblem); return true; }
  if (!current || current.revokedAt || current.workerId !== machine.workerId || !allowedProject(current, job)) {
    requeue(tick, job, null);
    return true;
  }
  if (windowChatJob(job) && !await ownerAllows(tick, job)) return true;
  let brief;
  try {
    brief = briefOf(job.briefFile);
  } catch (error) {
    fail(tick, job, `Its brief could not be read: ${sentence(error.message)} Nothing was sent.`);
    return true;
  }
  let bundle = null;
  try {
    if (needsSource(job)) bundle = await makeBundle({ top: job.top, revision: job.revision });
  } catch (error) {
    fail(tick, job, `Its revision could not be bundled: ${sentence(error.message)} Nothing was sent.`);
    return true;
  }
  try {
    const sent = job.profile ? wireJob(job, brief) : { id: job.id, title: job.title, brief, tools: job.tools, revision: job.revision ?? null, ...(job.model ? { model: job.model } : {}), ...(job.effort ? { effort: job.effort } : {}) };
    const source = bundle ? (bundle.buffer ?? readFileSync(bundle.file)) : null;
    let prechecked = null;
    if (job.profile) {
      const fence = await transferFence(tick, machine, job, sent);
      if (fence.status !== 'send') return fence.status !== 'offline';
      prechecked = fence.prechecked;
    }
    // A machine with a line may hold this job beyond its slots (086-work-while-asleep), once its worker said it can.
    const workerHoldsLine = tick.contact[machine.name]?.facts?.line === true;
    const mayWaitThere = !job.profile && current.line > 0 && workerHoldsLine;
    const line = mayWaitThere ? { slots: current.slots, limit: current.line } : null;
    const reply = await workerCall(tick, machine, { op: 'accept', job: sent, ...(bundle ? { source: { bytes: bundle.bytes, sha256: bundle.sha256 } } : {}), ...(line ? { line } : {}) }, source, job, prechecked);
    if (!reply) return false;
    if (!reply.ok) {
      if (job.profile && reply.code === 'unsent-cancel') { stopUnsent(tick, job, reply.requestedAt, 'Cancelled before transfer. Nothing was sent.'); save(tick, job); return true; }
      if (job.profile && reply.code === 'local-owner-wait') { requeue(tick, job, reply.message); return true; }
      if (job.profile && !['no-slot', 'busy'].includes(reply.code)) { refuse(tick, job, reply.message); return true; }
      requeue(tick, job, `${machine.name} did not take it: ${reply.message}`, { turnedAway: true });
      return true;
    }
    const receipt = reply.receipt ?? {};
    Object.assign(job, {
      state: receipt.state === 'running' ? 'running' : 'accepted', workerId: reply.worker?.id ?? machine.workerId,
      acceptedAt: receipt.acceptedAt ?? stamp(tick.now), contact: null, reason: null,
    });
    markLine(job, machine, receipt);
    save(tick, job);
    tick.sent.push(job.id);
    return true;
  } finally {
    bundle?.cleanup();
  }
}
