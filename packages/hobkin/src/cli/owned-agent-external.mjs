import { realpathSync, rmSync } from 'node:fs';
import { isAbsolute, join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { isTurnRunId, turnRunId } from './hobkin-ids.mjs';
import { requestCancel, submitJob } from './pool/coordinator.mjs';
import { coordinatorIdentity } from './pool/machines.mjs';
import { CHILD, fingerprint } from './pool/profile-wire.mjs';
import { readJob, poolFolder, writePrivate } from './pool/jobs.mjs';
import { MACHINE_NAME, REVISION, UUID, SHA256, newJobId } from './pool/protocol.mjs';

// Both records belong to this coordinator's durable store. A model request, preference, or pairing alone never qualifies.
export function currentChildGrant(doc, runId, harnessId, cwd, grant) {
  if (!isTurnRunId(runId) || !grant || !MACHINE_NAME.test(grant.name) || !UUID.test(grant.workerId)
    || typeof grant.pairedAt !== 'string' || !Number.isFinite(Date.parse(grant.pairedAt)) || !REVISION.test(grant.revision)
    || !SHA256.test(grant.pairingId) || !isAbsolute(grant.project ?? '')) return false;
  const run = doc?.runs?.[runId], parent = doc?.hobkins?.[runId.split(':')[1]], compute = parent?.compute;
  // Old admissions may have no endpoint pin. A pinned parent must match it on both records and the live grant.
  const fields = ['name', 'workerId', 'pairedAt', 'pairingId', 'endpointId'];
  const turn = run?.hobkin?.turn;
  const approvedMove = parent?.handoff?.run === runId && compute?.subagentMachine && parent.handoff.childGrant === fingerprint(compute);
  if (run?.status !== 'running' || run.harnessId !== harnessId || run.hobkin?.from || (turn !== 1 && !approvedMove) || runId !== turnRunId(parent?.id, turn) || run.hobkin?.id !== parent?.id
    || parent?.state !== 'working' || parent.run !== runId || compute?.machine || !compute?.subagentMachine
    || ![...fields, 'project', 'relativeCwd', 'revision'].every(key => run.subagentCompute?.[key] === grant[key])
    || !fields.every(key => compute.subagentMachine[key] === grant[key])
    || !['project', 'relativeCwd', 'revision'].every(key => compute[key] === grant[key])) return false;
  try {
    const canonical = realpathSync(cwd), subdir = relative(grant.project, canonical) || '.';
    return realpathSync(parent.cwd) === canonical && realpathSync(grant.project) === grant.project
      && subdir === grant.relativeCwd && subdir !== '..' && !subdir.startsWith('../');
  } catch { return false; }
}

/** Bind a grant from the admitted window turn, never from the harness request or a model's tool call. */
export async function externalChildrenForTurn(runtime, runId, request) {
  const active = runtime.active.get(runId), grant = active?.request?.subagentCompute;
  if (!grant) return;
  const root = runtime.directory, { cwd, model, effort } = request;
  const coordinator = coordinatorIdentity(root).id;
  const authorize = async () => {
    const doc = await runtime.document(), parent = doc.hobkins?.[runId.split(':')[1]];
    return request.purpose === 'durable' && request.harness === 'pi' && !runtime.closing
      && runtime.active.get(runId) === active && active.admitted && !active.finished && !active.cancelling
      && !active.controller.signal.aborted && request.signal === active.controller.signal
      && currentChildGrant(doc, runId, request.id, cwd, grant)
      && parent.compute.coordinator === coordinator && coordinatorIdentity(root).id === coordinator
      && parent.compute.binding?.model === model && parent.compute.binding?.effort === effort;
  };
  if (!await authorize()) throw Error('This turn no longer has permission to start external helpers.');
  return createExternalChildAdapter({ root, runId, grant, authorize, coordinator, cwd, model, effort });
}

/** One host-owned remote leaf. The coordinator tick does I/O; this handle observes its exact job, even after archival. */
export function createExternalChildAdapter({ root, runId, grant, authorize, coordinator, cwd, model, effort }, {
  submit = submitJob, read = readJob, cancel = requestCancel, pollMs = 500, stopMs = 2000,
} = {}) {
  return { start(identity, brief, live) {
    const id = newJobId(), briefFile = join(poolFolder(root), 'owned-briefs', `${id}.txt`);
    let submitted = false, stopping = false, sessionId = null, settled = false, fingerprint;
    const permitted = async () => await authorize() === true && !stopping && live();
    const ours = job => job?.id === id && job.caller?.runId === runId && job.caller.childId === identity.id
      && job.project === grant.project && job.pin === grant.name && job.expectedWorkerId === grant.workerId
      && job.profile?.kind === CHILD && SHA256.test(fingerprint) && job.fingerprint === fingerprint;
    const authorizeDispatch = async (home, job) => home === root && ours(job) && await permitted();
    const remote = () => ({ jobId: id, machine: grant.name, workerId: grant.workerId, sessionId });
    function observed(job) {
      if (!ours(job)) return 'unknown';
      if (job.state === 'refused' || (job.state === 'failed' && !job.workerId && !job.acceptedAt)) return 'failed';
      if (job.state === 'cancelled' && job.cancel?.by === 'coordinator' && job.cancel.state === 'confirmed') return 'cancelled';
      if (!['finished', 'failed', 'interrupted', 'cancelled'].includes(job.state)) return 'pending';
      const receipt = job.profileReceipt;
      if (receipt?.workerId !== grant.workerId || job.workerId !== grant.workerId || !SHA256.test(receipt.fingerprint) || receipt.fingerprint !== job.fingerprint
        || job.result?.outcome !== job.state) return 'unknown';
      sessionId = UUID.test(receipt.sessionId) ? receipt.sessionId : null;
      if (job.state === 'finished') return sessionId && job.result.text?.trim() ? 'finished' : 'unknown';
      return job.state;
    }
    const result = (async () => {
      if (identity.depth !== 1 || identity.parentId !== runId || identity.rootId !== runId || identity.allowHelpers || !await permitted() || stopping || !live()) throw Error('Inactive external child grant');
      writePrivate(briefFile, brief);
      try {
        const admission = submit(root, { id, pin: grant.name, expectedWorkerId: grant.workerId, expectedPairedAt: grant.pairedAt,
          expectedPairingId: grant.pairingId, expectedEndpointId: grant.endpointId, expectedCoordinatorId: coordinator, expectedProject: grant.project,
          profile: { kind: CHILD, relativeCwd: grant.relativeCwd },
          briefFile, cwd, revision: grant.revision, model, effort, caller: { kind: 'owned-agent', runId, childId: identity.id } }, { authorizeDispatch });
        fingerprint = admission.job.fingerprint;
        submitted = true;
        for (;;) {
          let job;
          try { job = read(root, id); } catch { /* Cannot confirm execution or release custody. */ }
          const state = observed(job);
          if (state === 'finished') {
            if (!await permitted()) throw Object.assign(Error('The parent grant ended before delivery'), { closedStatus: stopping ? 'completed' : 'failed' });
            return job.result.text;
          }
          if (state === 'unknown') throw Object.assign(Error('External child cleanup is unconfirmed'), { cleanupUnknown: true });
          if (state !== 'pending') throw Object.assign(Error(`External child ${state}`), { closedStatus: state === 'cancelled' ? state : 'failed' });
          await delay(pollMs, undefined, { ref: !stopping });
        }
      } finally { settled = true; rmSync(briefFile, { force: true }); }
    })();
    async function stop() {
      stopping = true;
      if (!submitted) return true;
      const receipt = (job = read(root, id)) => {
        const state = observed(job);
        if (state === 'finished') return { closedStatus: 'completed' };
        if (['failed', 'interrupted'].includes(state)) return { closedStatus: 'failed' };
        return state === 'cancelled';
      };
      const current = read(root, id);
      if (!ours(current)) return false;
      const already = receipt(current);
      if (already) return already;
      cancel(root, id);
      const deadline = Date.now() + stopMs;
      while (!settled && Date.now() < deadline) {
        await delay(Math.min(pollMs, Math.max(1, deadline - Date.now())));
        const ended = receipt();
        if (ended) return ended;
      }
      return receipt();
    }
    return { result, cancel: stop, force: stop, snapshot: () => ({ remote: remote(), usage: null, lastActivityAt: null, performance: null }) };
  } };
}
