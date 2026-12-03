import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import { EXISTING_WORKSPACE, JOB_ID, SHA256, UUID, tokenHash } from './protocol.mjs';
import { CHILD, PACKET, authenticatedReply, fingerprint, isChatKind, pairingGeneration, projectIdentity, signRequest, validModel, wireJob } from './profile-wire.mjs';
import { advertises, allowedProject, emptyWorkspace, namedWorkspace } from './placement.mjs';
import { coordinatorIdentity, readMachines } from './machines.mjs';
import { askedCancel, poolFolder, storedJob } from './jobs.mjs';

// A child is authorized by its live parent session, not by a static record or an unattended CLI tick.
const parentGuards = new Map();
const guardKey = (root, id) => join(poolFolder(root), id);
export const waitingForParent = (root, job) => job.profile?.kind === CHILD && !parentGuards.has(guardKey(root, job.id));
export const forgetParent = (root, id) => parentGuards.delete(guardKey(root, id));

/** Independent processes submitting the same preallocated ID must never overwrite the tick's advancing record. */
export function admitProfile(root, spec, job, brief, guard, create) {
  if (typeof spec.id !== 'string' || !JOB_ID.test(spec.id) || !job.pin || typeof spec.expectedWorkerId !== 'string' || !UUID.test(spec.expectedWorkerId)
    || typeof spec.expectedPairedAt !== 'string' || !spec.expectedPairedAt || typeof spec.expectedPairingId !== 'string' || !SHA256.test(spec.expectedPairingId)) {
    throw Error('A protected job needs its reserved job id, named worker, worker identity and pairing generation.');
  }
  if (!validModel(job.model, job.effort) || (spec.profile.kind === PACKET && !job.revision)) throw Error('Invalid external worker profile, model, effort or revision.');
  const { id, expectedWorkerId, expectedPairedAt, expectedPairingId, profile } = spec;
  Object.assign(job, { id, profile, expectedWorkerId, expectedPairedAt });
  const intent = fingerprint({ id, profile, expectedWorkerId, expectedPairedAt, expectedPairingId, model: job.model, effort: job.effort,
    pin: job.pin, project: job.project, cwd: job.cwd, revision: job.revision, brief, tools: job.tools, caller: job.caller, title: job.title });
  const known = () => {
    const found = storedJob(root, id);
    if (found && found.intent !== intent) throw Error('This reserved job id already has a different caller, destination or immutable input.');
    return found;
  };
  const use = found => {
    if (guard && profile.kind === CHILD && !found.endedAt) parentGuards.set(guardKey(root, id), guard);
    return { job: found };
  };
  const before = known();
  if (before) return use(before);
  const folder = poolFolder(root);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const release = lockfile.lockSync(folder, { lockfilePath: join(folder, `${id}.admit.lock`), realpath: false, retries: 0 });
  try {
    const found = known();
    if (found) return use(found);
    const machine = readMachines(root)[job.pin];
    const key = machine?.token && tokenHash(machine.token);
    Object.assign(job, { intent, coordinatorId: coordinatorIdentity(root).id, pairingId: expectedPairingId,
      endpointId: machine ? fingerprint(machine.link) : null, projectId: key ? projectIdentity(key, job.project) : null });
    job.fingerprint = fingerprint(wireJob(job, brief));
    return use(create().job);
  } finally {
    release();
  }
}

export function profileProblem(job, machine, facts, coordinatorId, { existing = false } = {}) {
  if (!job.profile) return null;
  if (!machine || machine.name !== job.pin || machine.workerId !== job.expectedWorkerId || machine.pairedAt !== job.expectedPairedAt || coordinatorId !== job.coordinatorId
    || fingerprint(machine.link) !== job.endpointId || pairingGeneration(tokenHash(machine.token)) !== job.pairingId) return 'The selected worker or its pairing has changed.';
  if (existing) return null; // The original identity may still answer control-only requests for work already in flight.
  if (machine.revokedAt || !allowedProject(machine, job)) return 'The worker is no longer allowed to receive this project.';
  if (job.profile.source === 'existing' && !advertises(facts, EXISTING_WORKSPACE)) return 'The selected worker does not advertise project snapshot reuse.';
  if (!advertises(facts, job.profile.kind)) return `The worker does not advertise ${job.profile.kind}. Update or configure its Pi worker before starting this role.`;
  return null;
}

export async function finalOwnerGuard(root, job) {
  if (namedWorkspace(job.profile)) {
    const { workspaceDispatch } = await import('../hobkins.mjs');
    return workspaceDispatch(root, job);
  }
  if (job.profile.kind === CHILD) {
    const guard = parentGuards.get(guardKey(root, job.id));
    if (!guard) return 'wait';
    if (await guard(root, job) !== true) throw Error('The parent no longer authorizes this external child.');
  } else if (job.profile.kind === PACKET) {
    const { assertPacketDispatch } = await import('../ludicrous/remote-packets.mjs');
    assertPacketDispatch(root, job);
  }
  return 'allow';
}

/** Read a protected receipt only on the original pairing, authenticated and bound to this exact request. */
export async function profileCall(tick, machine, job, body, source, lost) {
  const current = readMachines(tick.root)[machine.name];
  const problem = profileProblem(job, current, null, coordinatorIdentity(tick.root).id, { existing: true });
  if (problem) return lost(problem);
  if (body.op === 'accept-profile') {
    const denied = profileProblem(job, current, tick.contact[machine.name]?.facts, job.coordinatorId);
    if (denied) return { ok: false, code: 'local-denial', message: denied };
    const cancel = askedCancel(tick.root, job.id);
    if (cancel) return { ok: false, code: 'unsent-cancel', requestedAt: cancel.requestedAt };
  }
  const key = tokenHash(current.token);
  const request = signRequest(key, { ...body, coordinator: { id: job.coordinatorId }, workerId: job.expectedWorkerId,
    ...(body.op === 'profile-probe' ? {} : { fingerprint: job.fingerprint }) });
  let answer;
  try { answer = await tick.link.call(current, request, source); } catch (error) { return lost(error.message); }
  if (!answer.ok) return lost(answer.message);
  const reply = answer.reply;
  if (!reply || !authenticatedReply(key, request, reply)) return lost('The worker did not authenticate its response.');
  const after = profileProblem(job, readMachines(tick.root)[machine.name], null, coordinatorIdentity(tick.root).id, { existing: true });
  if (after) return lost(after);
  if (reply.ok && body.op !== 'profile-probe') {
    const record = reply.receipt ?? reply.job;
    if ((record?.jobId ?? record?.id) !== job.id || record.fingerprint !== job.fingerprint) return lost('The receipt does not match this job or its input.');
  }
  return reply;
}

export const needsSource = job => !emptyWorkspace(job.profile) && job.profile?.source !== 'existing' && job.revision && !(isChatKind(job.profile?.kind) && job.profile.turn > 1);
