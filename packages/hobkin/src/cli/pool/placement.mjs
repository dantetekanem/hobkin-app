import { isTurnRunId } from '../hobkin-ids.mjs';
import { pairingGeneration } from './profile-wire.mjs';
import { HOLDS_SLOT, TEST_CHAT, WORKSPACE_CHAT, sha256, tokenHash, validProfile } from './protocol.mjs';

export const namedWorkspace = profile => profile?.kind === WORKSPACE_CHAT || profile?.kind === TEST_CHAT;
export const advertises = (facts, kind) => Array.isArray(facts?.capabilities) && facts.capabilities.includes(kind);
export const emptyWorkspace = profile => namedWorkspace(profile) && profile.source === 'empty';
export const emptyScope = thread => `worker-workspace:${thread}`;
export const chatTurnJobId = (thread, turn) => `job-${sha256(`${thread}:${turn}`).slice(0, 12)}`;

/**
 * Where a pool job goes (085-compute-pool), worked out from the job, the paired machines and the jobs alone, so the same
 * inputs always give the same answer and nothing is read or sent here. A pinned job only ever goes to its machine. An
 * unpinned job goes to the least busy machine that may take it. Neither ever changes the destination or the tools the
 * job asked for: when it cannot go, it waits or is refused, with the reason in words a person reads.
 */

/** A moment as a person reads it in a reason, to the minute. */
const at = time => (Number.isFinite(time) ? `${new Date(time).toISOString().slice(0, 16).replace('T', ' ')} UTC` : '');

const limitOf = machine => (Number.isSafeInteger(machine.slots) && machine.slots > 0 ? machine.slots : 1);
const toolsOf = machine => (Array.isArray(machine.tools) ? machine.tools : []);
// The only grant-free scope is not a Mac path. It cannot carry a revision, select another worker, or go unpinned.
// The coordinator separately checks the window's persisted turn before it can send a named workspace job.
export function allowedProject(machine, job) {
  if (!emptyWorkspace(job.profile)) return Array.isArray(machine.projects) && machine.projects.includes(job.project);
  const { thread, turn } = job.profile;
  return validProfile(job.profile, job.id) && job.project === emptyScope(thread) && job.revision === null && job.top === null && job.cwd === null
    && job.id === chatTurnJobId(thread, turn) && job.caller?.kind === 'chat' && typeof job.caller.run === 'string' && isTurnRunId(job.caller.run) && job.caller.run.endsWith(`:${turn}`)
    && job.pin === machine.name && job.expectedWorkerId === machine.workerId && job.expectedPairedAt === machine.pairedAt
    && !!machine.token && job.pairingId === pairingGeneration(tokenHash(machine.token));
}
// A machine nobody has heard from yet counts as reachable: the hello that comes first finds out.
const online = machine => machine.contact?.reachable !== false;
const missingOn = (machine, job) => (job.tools ?? []).filter(tool => !toolsOf(machine).includes(tool));
const hasWords = machine => (toolsOf(machine).length ? `it has ${toolsOf(machine).join(', ')}` : 'it has no tools');

/** A job holds its machine's slot from sending until it ends, also while contact is lost: it may be running there. */
export function occupied(name, jobs) {
  return jobs.filter(job => job.machine === name && HOLDS_SLOT.includes(job.state)).length;
}

function offlineWords(machine) {
  const since = at(machine.contact?.since);
  const message = machine.contact?.message ? ` (${machine.contact.message})` : '';
  return `offline${since ? ` since ${since}` : ''}${message}`;
}

const slotWords = (machine, jobs) => `(${occupied(machine.name, jobs)}/${limitOf(machine)})`;

function placePinned(job, machines, jobs) {
  const machine = Object.hasOwn(machines, job.pin) ? machines[job.pin] : null;
  if (!machine) return { kind: 'refuse', reason: `No machine named ${job.pin} is paired with this hobkin.` };
  if (machine.revokedAt) return { kind: 'refuse', reason: `${machine.name} was revoked on ${at(machine.revokedAt)} and takes no new jobs.` };
  if (!allowedProject(machine, job)) {
    return { kind: 'refuse', reason: `${machine.name} is not allowed to work on ${job.project}. Allow it with hobkin pool allow ${machine.name} ${job.project}.` };
  }
  const why = [];
  if (!online(machine)) why.push(offlineWords(machine));
  const missing = missingOn(machine, job);
  if (missing.length) why.push(`it lacks ${missing.join(', ')} (${hasWords(machine)})`);
  if (occupied(machine.name, jobs) >= limitOf(machine)) why.push(`every slot is busy ${slotWords(machine, jobs)}`);
  return why.length ? { kind: 'wait', reason: `Waiting for ${machine.name}: ${why.join('; ')}.` } : { kind: 'send', machine: machine.name };
}

function placeAnywhere(job, machines, jobs) {
  const byName = Object.values(machines).sort((a, b) => a.name.localeCompare(b.name));
  const candidates = byName.filter(machine => !machine.revokedAt && allowedProject(machine, job));
  if (!candidates.length) {
    return { kind: 'refuse', reason: `No paired machine is allowed to work on ${job.project}. Allow one with hobkin pool allow <machine> ${job.project}.` };
  }
  const equipped = candidates.filter(machine => !missingOn(machine, job).length);
  if (!equipped.length) {
    const each = candidates.map(machine => `${machine.name} lacks ${missingOn(machine, job).join(', ')} (${hasWords(machine)})`);
    return { kind: 'wait', reason: `Waiting: no machine allowed to work on ${job.project} has ${job.tools.join(', ')}. ${each.join('; ')}.` };
  }
  const free = equipped.filter(machine => online(machine) && occupied(machine.name, jobs) < limitOf(machine));
  if (!free.length) {
    const each = equipped.map(machine => (online(machine) ? `${machine.name} has every slot busy ${slotWords(machine, jobs)}`
      : `${machine.name} is ${offlineWords(machine)}`));
    return { kind: 'wait', reason: `Waiting for a free machine: ${each.join('; ')}.` };
  }
  // Sorted by name already, so the first of the least busy is the tie's winner.
  const least = Math.min(...free.map(machine => occupied(machine.name, jobs)));
  return { kind: 'send', machine: free.find(machine => occupied(machine.name, jobs) === least).name };
}

/**
 * `{ kind: 'send', machine }` with the machine's name, `{ kind: 'wait', reason }` or `{ kind: 'refuse', reason }` for a
 * job, given the machines by name and every job, whose occupied slots count against their machines.
 */
export function place(job, machines, jobs) {
  if (namedWorkspace(job.profile) && (!job.pin || !advertises(machines[job.pin]?.contact?.facts, job.profile.kind))) {
    return { kind: 'refuse', reason: `The selected worker must advertise ${job.profile.kind} for this workspace.` };
  }
  return job.pin ? placePinned(job, machines, jobs) : placeAnywhere(job, machines, jobs);
}
