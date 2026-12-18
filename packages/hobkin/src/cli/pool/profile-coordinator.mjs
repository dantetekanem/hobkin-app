import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import lockfile from 'proper-lockfile';
import { JOB_ID, SHA256, UUID, tokenHash } from './protocol.mjs';
import { CHILD, PACKET, authenticatedReply, fingerprint, isChatKind, pairingGeneration, projectIdentity, signRequest, validModel, wireJob } from './profile-wire.mjs';
import { advertises, allowedProject, emptyWorkspace, windowChatJob } from './placement.mjs';
import { coordinatorIdentity, readMachines } from './machines.mjs';
import { askedCancel, poolFolder, storedJob } from './jobs.mjs';
import { projectOf, resolveRevision } from './source.mjs';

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
    if (found && (found.intent !== intent || (spec.expectedEndpointId !== undefined && found.endpointId !== spec.expectedEndpointId)
      || (spec.expectedCoordinatorId !== undefined && found.coordinatorId !== spec.expectedCoordinatorId))) throw Error('This reserved job id already has a different caller, destination or immutable input.');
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
    const endpointId = machine ? fingerprint(machine.link) : null;
    if (spec.expectedEndpointId !== undefined && (!SHA256.test(spec.expectedEndpointId) || spec.expectedEndpointId !== endpointId)) throw Error('The approved worker endpoint changed before submission.');
    const coordinatorId = coordinatorIdentity(root).id;
    if (spec.expectedCoordinatorId !== undefined && coordinatorId !== spec.expectedCoordinatorId) throw Error('The approved coordinator changed before submission.');
    Object.assign(job, { intent, coordinatorId, pairingId: expectedPairingId, endpointId, projectId: key ? projectIdentity(key, job.project) : null });
    job.fingerprint = fingerprint(wireJob(job, brief));
    return use(create().job);
  } finally {
    release();
  }
}

export function profileProblem(job, machine, facts, coordinatorId, { existing = false, key } = {}) {
  if (!job.profile) return null;
  if (!machine || machine.name !== job.pin || machine.workerId !== job.expectedWorkerId || machine.pairedAt !== job.expectedPairedAt || coordinatorId !== job.coordinatorId
    || fingerprint(machine.link) !== job.endpointId || pairingGeneration(key !== undefined ? key : tokenHash(machine.token)) !== job.pairingId) return 'The selected worker or its pairing has changed.';
  if (existing) return null; // The original identity may still answer control-only requests for work already in flight.
  if (machine.revokedAt || !allowedProject(machine, job)) return 'The worker is no longer allowed to receive this project.';
  if (!advertises(facts, job.profile.kind)) return `The worker does not advertise ${job.profile.kind}. Update or configure its Pi worker before starting this role.`;
  return null;
}

export async function finalOwnerGuard(root, job) {
  if (windowChatJob(job)) {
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
export async function profileCall(tick, machine, job, body, source, lost, prechecked) {
  if (body.op !== 'accept-profile' || !windowChatJob(job)) return checkedCall(tick, machine, job, body, source, lost, prechecked);
  // Begin the transfer in the final owner callback, not after awaiting an earlier authorization. A closed home waits;
  // a replaced grant cannot spend the old approval. Unsealed ordinary chat jobs keep their original dispatch semantics.
  const { workspaceDispatch } = await import('../hobkins.mjs');
  let transfer;
  try {
    await workspaceDispatch(tick.root, job, () => {
      transfer = checkedCall(tick, machine, job, body, source, lost).catch(() => lost('The worker outcome is unconfirmed.'));
    });
  } catch {
    // Once the actual call began, only its receipt can say what the worker took, even if the local store closed.
    if (!transfer) return { ok: false, code: 'local-denial', message: 'The window no longer authorizes this conversation turn.' };
  }
  return transfer ?? { ok: false, code: 'local-owner-wait', message: 'Waiting for the window that owns this conversation turn.' };
}

async function checkedCall(tick, machine, job, body, source, lost, prechecked) {
  tick._lastProfileSnapshot = null;
  const current = prechecked ? prechecked.current : readMachines(tick.root)[machine.name];
  const coordinatorId = prechecked ? prechecked.coordinatorId : coordinatorIdentity(tick.root).id;
  const key = current ? tokenHash(current.token) : null;
  const problem = profileProblem(job, current, null, coordinatorId, { existing: true, key });
  if (problem) return lost(problem);
  if (body.op === 'accept-profile') {
    if (current.revokedAt || !allowedProject(current, job)) return { ok: false, code: 'local-denial', message: 'The worker is no longer allowed to receive this project.' };
    if (!advertises(tick.contact[machine.name]?.facts, job.profile.kind)) {
      return { ok: false, code: 'local-denial', message: `The worker does not advertise ${job.profile.kind}. Update or configure its Pi worker before starting this role.` };
    }
    const cancel = askedCancel(tick.root, job.id);
    if (cancel) return { ok: false, code: 'unsent-cancel', requestedAt: cancel.requestedAt };
    // The model probe, bundling and parent/window checks all awaited. First transfer still needs the approved
    // checkout/HEAD. Later chat turns reuse their already-seeded worker thread; they do not transfer source.
    if (needsSource(job) && (windowChatJob(job) || job.caller?.kind === 'owned-agent')) {
      try {
        if (projectOf(job.cwd).key !== job.project || resolveRevision(job.project, 'HEAD') !== job.revision) throw Error();
      } catch { return { ok: false, code: 'local-denial', message: 'The approved checkout or revision changed before transfer. Nothing was sent.' }; }
    }
  }
  const request = signRequest(key, { ...body, coordinator: { id: job.coordinatorId }, workerId: job.expectedWorkerId,
    ...(body.op === 'profile-probe' ? {} : { fingerprint: job.fingerprint }) });
  let answer;
  try { answer = await tick.link.call(current, request, source); } catch (error) { return lost(error.message); }
  if (!answer.ok) return lost(answer.message);
  const reply = answer.reply;
  if (!reply || !authenticatedReply(key, request, reply)) return lost('The worker did not authenticate its response.');
  const latestMachine = readMachines(tick.root)[machine.name];
  const latestCoordinatorId = coordinatorIdentity(tick.root).id;
  const after = profileProblem(job, latestMachine, null, latestCoordinatorId, { existing: true });
  if (after) return lost(after);
  tick._lastProfileSnapshot = { pin: machine.name, machine: latestMachine, coordinatorId: latestCoordinatorId };
  if (reply.ok && body.op !== 'profile-probe') {
    const record = reply.receipt ?? reply.job;
    if ((record?.jobId ?? record?.id) !== job.id || record.fingerprint !== job.fingerprint) return lost('The receipt does not match this job or its input.');
  }
  return reply;
}

export const needsSource = job => !emptyWorkspace(job.profile) && job.revision && !(isChatKind(job.profile?.kind) && job.profile.turn > 1);
