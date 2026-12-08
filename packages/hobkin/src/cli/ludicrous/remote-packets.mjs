import { randomUUID } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { atomicJson } from '../config.mjs';
import { requestCancel, submitJob } from '../pool/coordinator.mjs';
import { isEnded, patchFile, readJob, writePrivate } from '../pool/jobs.mjs';
import { poolMachines } from '../pool/machines.mjs';
import { MACHINE_NAME, MOST_BRIEF_BYTES, SHA256, UUID, newJobId, sha256 } from '../pool/protocol.mjs';
import { assertControlRun } from './control-checkout.mjs';
import { fingerprint } from '../pool/profile-wire.mjs';
import { projectOf } from '../pool/source.mjs';
import { readJson, readProject } from '../work/store.mjs';
import { usageLimitIn } from '../work/usage.mjs';
import { areasNow, queueOf, readPlan } from './areas.mjs';
import { changeRun, readRun, runDirectory } from './run.mjs';
import { abandonLanding, landPacket, recoveryPatch } from './packet-land.mjs';
import { PACKET_PROFILE, assertAttempt, check, gitAt, headOf, onBranch, overlaps, packetAt, packetHash } from './packet-scope.mjs';

const directory = (root, run) => runDirectory(root, run.id);
const ledger = (root, run) => join(directory(root, run), 'packets.json');
const records = (root, run) => readJson(ledger(root, run), {});
const active = (root, run) => Object.values(records(root, run)).filter(record => record.state === 'remote');
const briefFor = (root, run, id) => join(directory(root, run), 'packet-briefs', `${id}.md`);
const note = (root, run, message) => {
  const current = readRun(root, run.id);
  if (current.lines?.at(-1) !== message) changeRun(root, current, { lines: [...(current.lines ?? []).slice(-4), message] });
};
function keep(root, run, id, entry) {
  atomicJson(ledger(root, run), { ...records(root, run), [id]: entry });
}

export function assertPacketCheckout(root, run, { clean = false } = {}) {
  check(run.workerGrant?.project === checkout(root, run), 'The approved packet checkout is no longer current.');
  if (clean) check(!gitAt(run.folder, ['status', '--porcelain', '--untracked-files=normal']), 'The Mac checkout still has local edits. Leave them safe; commit or put them aside before the run checks or publishes.');
}

// A worktree is a project key of its own. Even another checkout of the same repository needs its own explicit grant.
function checkout(root, run) {
  const registered = readProject(root, run.slug);
  check(registered?.state === 'chosen' && registered.ludicrous?.run === run.id, 'Work no longer holds this project for the approved run.');
  const project = projectOf(run.folder);
  check(project.git && realpathSync(run.folder) === project.top, 'The run must use its own Git checkout root.');
  const source = projectOf(registered.path);
  if (source.key !== project.key) {
    const common = folder => realpathSync(gitAt(folder, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim());
    check(source.git && common(source.top) === common(project.top), 'This run no longer belongs to its registered project.');
  }
  onBranch(project.top, run.branch);
  return project.key;
}

function allowedMachine(root, selected, { available = false } = {}) {
  const machines = poolMachines(root);
  const machine = Object.hasOwn(machines, selected?.name) && machines[selected.name];
  check(machine && !machine.revokedAt && UUID.test(selected.workerId ?? '') && machine.workerId === selected.workerId
    && typeof selected.pairedAt === 'string' && machine.pairedAt === selected.pairedAt && SHA256.test(selected.pairingId ?? '')
    && machine.pairingId === selected.pairingId, 'The displayed packet worker is no longer the same approved pairing.');
  if (available) check(machine.contact?.reachable === true && machine.contact.facts?.capabilities?.includes(PACKET_PROFILE),
    'The selected worker is unavailable or does not advertise packet execution.');
  return fingerprint(machine.link);
}

/** Advisory only: a named worker must resolve to a single available packet pairing, without contacting it or granting any job. */
export function packetDestination(root, name) {
  check(typeof name === 'string' && MACHINE_NAME.test(name), 'Unknown packet worker.');
  const machines = poolMachines(root), machine = Object.hasOwn(machines, name) && machines[name];
  check(machine?.name === name, 'Unknown packet worker.');
  const { workerId, pairedAt, pairingId } = machine;
  const target = { name, workerId, pairedAt, pairingId };
  return { target, endpointId: allowedMachine(root, target, { available: true }) };
}

export function inspectPacketGrant(root, runId, selected) {
  const run = readRun(root);
  check(run?.id === runId && run.planned && ['plan-ready', 'stopped'].includes(run.phase), 'Go needs the exact ready or stopped run displayed in the window.');
  check(!active(root, run).length, 'Another packet attempt still has an unknown outcome.');
  const plan = readPlan(run.folder);
  check(plan && !plan.mcpServers?.length, 'This plan cannot use the file-only external packet profile.');
  const project = checkout(root, run);
  const endpointId = allowedMachine(root, selected, { available: true });
  const { name, workerId, pairedAt, pairingId } = selected;
  return { runId, project, branch: run.branch, name, workerId, pairedAt, pairingId, endpointId };
}

export function grantPacketWorker(root, runId, selected) {
  return { id: randomUUID(), ...inspectPacketGrant(root, runId, selected) };
}

export function assertGrant(root, run) {
  assertControlRun(root, run);
  const grant = run.workerGrant;
  check(run.approved && grant?.runId === run.id && grant.branch === run.branch && grant.project === checkout(root, run), 'The packet grant no longer matches the run.');
  check(allowedMachine(root, grant) === grant.endpointId, 'The approved worker endpoint changed.');
  return grant;
}

/** A committed packet and its currently open area. Its working queue can grow, but cannot withdraw/rewrite the packet. */
function currentPacket(root, run, remote) {
  const { revision, profile } = remote;
  const { area, packet: id } = profile;
  const { packet, plan } = packetAt(run.folder, revision, area, id);
  check(packetHash(packet) === profile.packetHash && JSON.stringify(packet.paths) === JSON.stringify(remote.paths), 'The committed packet fingerprint or reserved paths changed.');
  const head = headOf(run.folder);
  if (head !== revision) {
    gitAt(run.folder, ['merge-base', '--is-ancestor', revision, head]);
    check(packetHash(packetAt(run.folder, head, area, id).packet) === profile.packetHash, 'The leader replaced the committed packet.');
  }
  // Specs, contracts and the plan are inputs: never send uncommitted work in place of the approved snapshot.
  const own = plan.areas.find(each => each.id === area);
  const inputs = ['_specs/ludicrous/plan.json', `_specs/${area}/spec.md`, ...(own.depends ?? []).flatMap(dep => [`_specs/${dep}`, ...(plan.areas.find(each => each.id === dep)?.leaderPaths ?? [])])];
  check(!gitAt(run.folder, ['diff', '--no-ext-diff', '--name-only', revision, '--', ...inputs]) && !gitAt(run.folder, ['ls-files', '--others', '--exclude-standard', '--', ...inputs]), 'Wait for the leader to commit this packet’s plan, spec and contracts.');
  const packets = records(root, run);
  for (const other of Object.values(packets).filter(record => record.state === 'remote' && record.remote.profile.packet !== id)) {
    check(!other.remote.paths.some(theirs => packet.paths.some(ours => overlaps(ours, theirs))), 'Another reserved attempt owns these paths.');
  }
  const areas = areasNow(run.folder, plan, { ...packets, [id]: { state: 'back' } });
  const ready = areas.find(each => each.id === area && each.open)?.ready.find(each => each.id === id);
  check(ready && packetHash(ready) === profile.packetHash, 'The current queue no longer authorizes this packet.');
  for (const other of areas.filter(each => each.open)) {
    for (const claim of queueOf(run.folder, other.id)) {
      if ((claim.id === id && other.id === area) || claim.cancelled || ['done', 'failed'].includes(packets[claim.id]?.state)) continue;
      check(claim.id !== id && !packet.paths.some(path => claim.paths.some(theirs => overlaps(path, theirs))), 'Another open packet claims these paths.');
    }
  }
  return packet;
}

function assertBinding(root, run, job, record) {
  const grant = assertGrant(root, run);
  const remote = record?.remote;
  assertAttempt(job.profile, job.id);
  check(record?.state === 'remote' && job.profile.runId === run.id && job.profile.grantId === grant.id
    && remote?.id === job.id && packetHash(job.profile) === packetHash(remote.profile) && remote.revision === job.revision
    && job.project === grant.project && job.pin === grant.name && job.expectedWorkerId === grant.workerId
    && job.expectedPairedAt === grant.pairedAt && job.pairingId === grant.pairingId && job.endpointId === grant.endpointId, 'This is not the reserved packet, checkout or worker.');
  return remote;
}

/** The pool calls this again, after bundling, immediately before transmitting this exact job. */
export function assertPacketDispatch(root, job) {
  const run = readRun(root);
  check(run?.phase === 'building' && !job.cancel, 'The run is not accepting packet dispatch.');
  const record = records(root, run)[job.profile?.packet];
  const remote = assertBinding(root, run, job, record);
  check(job.briefFile === briefFor(root, run, job.id) && sha256(readFileSync(job.briefFile)) === remote.briefHash, 'The reserved packet brief changed.');
  const packet = currentPacket(root, run, remote);
  check(!gitAt(run.folder, ['diff', '--no-ext-diff', '--name-only', remote.revision, 'HEAD', '--', ...packet.paths]), 'The packet paths changed before dispatch.');
}

function publish(root, run, entry) {
  const grant = run.workerGrant;
  const remote = entry.remote;
  const spec = { id: remote.id, title: `Packet ${remote.profile.packet}`, profile: remote.profile, pin: grant.name, expectedWorkerId: grant.workerId,
    expectedProject: grant.project, expectedPairedAt: grant.pairedAt, expectedPairingId: grant.pairingId, briefFile: briefFor(root, run, remote.id),
    cwd: run.folder, revision: remote.revision, model: remote.model, effort: remote.effort, tier: remote.tier,
    caller: { kind: 'ludicrous-packet', runId: run.id, packet: remote.profile.packet } };
  assertPacketDispatch(root, { ...spec, project: grant.project, pairingId: grant.pairingId, endpointId: grant.endpointId });
  return submitJob(root, spec).job;
}

/** Reserve before publishing; a restart between those writes uses the same brief, revision, identity and job ID. */
export function reservePacket(root, run, packet, { tier, model, effort, prompt, now }) {
  const grant = assertGrant(root, run);
  const before = records(root, run)[packet.id];
  check(!before || before.state === 'back', 'The packet already has an attempt.');
  const id = newJobId();
  const profile = { kind: PACKET_PROFILE, runId: run.id, grantId: grant.id, area: packet.area, packet: packet.id, attempt: id, packetHash: packetHash(packet) };
  const revision = headOf(run.folder);
  const remote = { id, profile, revision, paths: packet.paths, tier, model, effort };
  currentPacket(root, run, remote);
  if (before?.patch) {
    const expected = join(directory(root, run), 'unfinished', `${before.recovery?.attempt ?? packet.id}.patch`);
    check(before.patch === expected && realpathSync(dirname(expected)) === realpathSync(directory(root, run)) + '/unfinished'
      && (!before.recovery || before.recovery.packetHash === profile.packetHash), 'The unfinished work does not belong to this packet.');
    const patch = { file: expected, bytes: statSync(expected).size, base: revision, sha256: before.recovery?.sha256 };
    check(patch.bytes < MOST_BRIEF_BYTES, 'This unfinished patch is too large to send with its packet. It stays on the Mac.');
    const body = recoveryPatch({ folder: run.folder, revision, area: packet.area, packet: packet.id, attempt: id, paths: packet.paths }, patch);
    prompt += `\n\nUnfinished diff from the previous attempt (contents, not a file on this machine):\n${body}`;
  }
  check(Buffer.byteLength(prompt) <= MOST_BRIEF_BYTES, 'The packet brief exceeds the worker limit. Nothing was sent.');
  writePrivate(briefFor(root, run, id), prompt);
  const entry = { area: packet.area, state: 'remote', agent: id, tries: (before?.tries ?? 0) + 1, patch: before?.patch ?? null, recovery: before?.recovery ?? null,
    startedAt: new Date(now).toISOString(), remote: { ...remote, briefHash: sha256(prompt) } };
  keep(root, run, packet.id, entry);
  publish(root, run, entry);
  keep(root, run, packet.id, { ...entry, published: true });
  return { id, startedAt: entry.startedAt };
}

export function packetWorkers(root, run) {
  if (!run.workerGrant) return [];
  return active(root, run).map(entry => {
    const job = readJob(root, entry.remote.id);
    const unknown = entry.unknown || entry.landing || job?.contact?.lost || ['sending', 'interrupted'].includes(job?.state) || (!job && entry.published);
    return { role: 'worker', area: entry.area, id: entry.agent, status: unknown ? 'unknown' : job?.state === 'running' ? 'running' : 'queued' };
  });
}

function verifyResult(root, job, remote, run) {
  const grant = run.workerGrant;
  check(job.machine === grant.name && job.workerId === grant.workerId && job.profileReceipt?.workerId === grant.workerId
    && SHA256.test(job.fingerprint ?? '') && job.profileReceipt.fingerprint === job.fingerprint
    && (job.state !== 'finished' || UUID.test(job.profileReceipt.sessionId ?? '')) && job.result?.outcome === job.state && SHA256.test(job.patch?.sha256 ?? '') && job.patch.file === patchFile(root, remote.id), 'No verified result from the approved packet worker.');
}

async function settle(root, run, entry, { now, onLimit, mostTries }) {
  const remote = entry.remote;
  const id = remote.profile.packet;
  const stopping = run.phase === 'compiling' && run.compile?.reason === 'stop';
  const finish = (state, more = {}) => keep(root, run, id, { ...entry, state, ...more });
  const unknown = () => {
    if (!entry.unknown) finish('remote', { unknown: true });
    note(root, run, `The outcome of ${id} on ${run.workerGrant.name} is unknown. It has not been run again.`);
  };
  let job = readJob(root, remote.id);
  if (!job && !entry.published) {
    if (stopping) return finish('back'); // The reservation never made a pool job, so could not have travelled.
    if (run.phase !== 'building') return;
    job = publish(root, run, entry);
    keep(root, run, id, { ...entry, published: true });
  }
  if (!job || job.state === 'interrupted') return unknown();
  if (run.probing && run.probe?.id === job.id) {
    const current = readRun(root, run.id);
    if (isEnded(job)) {
      const succeeded = job.state === 'finished' && job.profileReceipt?.workerId === run.workerGrant.workerId && job.profileReceipt?.fingerprint === job.fingerprint;
      changeRun(root, current, { probe: null, probing: !succeeded });
    } else if (job.state === 'running' && !job.contact?.lost && !run.probe.confirmedAt) {
      changeRun(root, current, { probe: { ...run.probe, confirmedAt: new Date(now).toISOString() } });
    }
  }
  if (job.executions > 0) {
    const current = readRun(root, run.id);
    if (!(current.countedPackets ?? []).includes(job.id)) changeRun(root, current, { spawned: current.spawned + 1, countedPackets: [...(current.countedPackets ?? []), job.id] });
  }
  if (!isEnded(job)) {
    if (stopping && !job.cancel) {
      requestCancel(root, job.id);
      note(root, run, `Cancellation requested for ${id} on ${run.workerGrant.name}; waiting for its receipt.`);
    }
    return;
  }
  if (job.cancel?.state === 'pending') return unknown();
  if (!stopping && job.state === 'finished' && !job.cancel && run.phase === 'waiting') return; // Conservatively land only while building.
  const spec = { folder: run.folder, branch: run.branch, revision: remote.revision, area: entry.area, packet: id, paths: remote.paths, attempt: remote.id };
  if (stopping || job.state === 'cancelled' || job.cancel) {
    if (job.patch) {
      assertBinding(root, run, job, entry);
      verifyResult(root, job, remote, run);
      if (entry.landing) {
        const landed = await abandonLanding({ ...spec, patch: job.patch, receipt: entry.landing });
        if (landed) return finish('done', { commit: landed, patch: null, recovery: null });
      }
      const body = recoveryPatch(spec, job.patch);
      const path = join(directory(root, run), 'unfinished', `${remote.id}.patch`);
      writePrivate(path, body);
      const how = job.state === 'finished' ? 'ended before cancellation' : 'stopped';
      note(root, run, `${id} ${how} on ${run.workerGrant.name}. Its unfinished work was saved, not committed.`);
      return finish('back', { patch: path, landing: null, recovery: { attempt: remote.id, packetHash: remote.profile.packetHash, sha256: sha256(body) } });
    }
    return finish('back');
  }
  if (job.state !== 'finished') {
    const reason = job.reason || job.result?.error || `The packet job ${job.state}.`;
    const limit = usageLimitIn(reason, now);
    if (limit) onLimit(limit);
    note(root, run, `${id}: ${reason}`);
    const paused = run.phase === 'waiting' && job.state === 'refused' && !job.executions;
    return finish(limit || paused || entry.tries < mostTries ? 'back' : 'failed', { tries: entry.tries - (limit || paused ? 1 : 0), reason });
  }
  const authorize = () => {
    const current = readRun(root);
    check(current.id === run.id && current.phase === 'building', 'The packet run is no longer active.');
    const latest = readJob(root, remote.id);
    check(latest?.state === 'finished' && !latest.cancel, 'The packet was cancelled or its result changed.');
    assertBinding(root, current, latest, records(root, current)[id]);
    verifyResult(root, latest, remote, current);
    currentPacket(root, current, remote);
  };
  assertBinding(root, run, job, entry);
  verifyResult(root, job, remote, run);
  const commit = await landPacket({ ...spec, patch: job.patch, receipt: entry.landing, authorize,
    remember: landing => keep(root, run, id, { ...entry, landing }) });
  finish('done', { commit, patch: null, recovery: null });
}

/** Follow even archived results from this run's own ledger. Never deliver an ordinary pool patch to the landing path. */
export async function settlePackets(root, run, options) {
  if (!run?.workerGrant) return;
  for (const entry of active(root, run)) {
    try { await settle(root, readRun(root), entry, options); }
    catch (error) {
      const current = records(root, run)[entry.remote.profile.packet];
      const job = readJob(root, entry.remote.id);
      const uncertain = job && !isEnded(job);
      // A prepared commit is recoverable: never abandon the checkout/ref transaction or start a different attempt.
      const state = uncertain || current.landing ? 'remote' : 'failed';
      keep(root, run, entry.remote.profile.packet, { ...current, state, reason: error.message });
      note(root, run, `${entry.remote.profile.packet} on ${run.workerGrant.name}: ${error.message}`);
    }
  }
}
