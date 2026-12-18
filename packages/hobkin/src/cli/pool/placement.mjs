import { isTurnRunId } from '../hobkin-ids.mjs';
import { pairingGeneration } from './profile-wire.mjs';
import { HOLDS_SLOT, TEST_CHAT, WORKSPACE_CHAT, sha256, tokenHash, validProfile } from './protocol.mjs';

export const namedWorkspace = profile => profile?.kind === WORKSPACE_CHAT || profile?.kind === TEST_CHAT;
// A bound ordinary chat (unlike an older, unsealed chat) must consult its committed grant before sending.
export const BOUND_CHAT_CALLER = 'bound-chat';
export const windowChatJob = job => namedWorkspace(job.profile) || job.caller?.kind === BOUND_CHAT_CALLER;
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
// Any paired machine takes any project's job: the user chose the machine and what it gets at launch. The only scope that is no
// Mac path, an empty workspace, cannot carry a revision, select another worker, or go unpinned. The coordinator separately
// checks the window's persisted turn before it can send a named workspace job.
export function allowedProject(machine, job) {
  if (!emptyWorkspace(job.profile)) return true;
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
  let count = 0;
  for (const job of jobs) if (job.machine === name && HOLDS_SLOT.includes(job.state)) count += 1;
  return count;
}

/** Precomputed count of slot-holding jobs per machine name. */
export function occupiedCountsOf(jobs) {
  const counts = new Map();
  for (const job of jobs) {
    if (job.machine && HOLDS_SLOT.includes(job.state)) {
      counts.set(job.machine, (counts.get(job.machine) ?? 0) + 1);
    }
  }
  return counts;
}

const heldOf = (name, jobs, counts) => (counts ? (counts.get(name) ?? 0) : occupied(name, jobs));

function offlineWords(machine) {
  const since = at(machine.contact?.since);
  const message = machine.contact?.message ? ` (${machine.contact.message})` : '';
  return `offline${since ? ` since ${since}` : ''}${message}`;
}

/** The line the user set for a machine (086-work-while-asleep), and the part of it this job may use on the worker as it is. */
const lineSet = machine => (Number.isSafeInteger(machine.line) && machine.line > 0 ? machine.line : 0);
const holdsLine = machine => machine.contact?.facts?.line === true;
// Only an ordinary job waits in a line, and only on a worker that said it holds one.
const lineFor = (machine, job) => (job.profile || !holdsLine(machine) ? 0 : lineSet(machine));
const full = (machine, job, jobs, counts) => heldOf(machine.name, jobs, counts) >= limitOf(machine) + lineFor(machine, job);

/** Why a full machine takes no more, after "every slot is busy": its slots, then its line, or why its line goes unused. */
function slotWords(machine, jobs, job, counts) {
  const held = heldOf(machine.name, jobs, counts);
  const slots = limitOf(machine);
  const line = lineFor(machine, job);
  if (line) return `(${Math.min(held, slots)}/${slots}) and its line is full (${Math.max(0, held - slots)}/${line})`;
  const busySlots = `(${held}/${slots})`;
  const lineUnused = !job.profile && lineSet(machine) && machine.contact?.facts && !holdsLine(machine);
  if (!lineUnused) return busySlots;
  return `${busySlots}; its worker cannot hold waiting jobs yet, so update hobkin on ${machine.name} to use its line of ${lineSet(machine)}`;
}

function placePinned(job, machines, jobs, counts) {
  const machine = Object.hasOwn(machines, job.pin) ? machines[job.pin] : null;
  if (!machine) return { kind: 'refuse', reason: `No machine named ${job.pin} is paired with this hobkin.` };
  if (machine.revokedAt) return { kind: 'refuse', reason: `${machine.name} was revoked on ${at(machine.revokedAt)} and takes no new jobs.` };
  if (!allowedProject(machine, job)) return { kind: 'refuse', reason: `${machine.name} cannot take this empty workspace: its window did not grant it.` };
  const why = [];
  if (!online(machine)) why.push(offlineWords(machine));
  const missing = missingOn(machine, job);
  if (missing.length) why.push(`it lacks ${missing.join(', ')} (${hasWords(machine)})`);
  if (full(machine, job, jobs, counts)) why.push(`every slot is busy ${slotWords(machine, jobs, job, counts)}`);
  return why.length ? { kind: 'wait', reason: `Waiting for ${machine.name}: ${why.join('; ')}.` } : { kind: 'send', machine: machine.name };
}

function placeAnywhere(job, machines, jobs, counts, sortedMachines) {
  const byName = sortedMachines ?? Object.values(machines).sort((a, b) => a.name.localeCompare(b.name));
  const candidates = byName.filter(machine => !machine.revokedAt && allowedProject(machine, job));
  if (!candidates.length) {
    return { kind: 'refuse', reason: 'No paired machine takes new jobs. Pair one with hobkin pool pair --ssh <address>.' };
  }
  const equipped = [];
  const missingByCandidate = [];
  for (const machine of candidates) {
    const missing = missingOn(machine, job);
    if (!missing.length) equipped.push(machine);
    else missingByCandidate.push([machine, missing]);
  }
  if (!equipped.length) {
    const each = missingByCandidate.map(([machine, missing]) => `${machine.name} lacks ${missing.join(', ')} (${hasWords(machine)})`);
    return { kind: 'wait', reason: `Waiting: no machine has ${job.tools.join(', ')}. ${each.join('; ')}.` };
  }
  const free = equipped.filter(machine => online(machine) && !full(machine, job, jobs, counts));
  if (!free.length) {
    const each = equipped.map(machine => (online(machine) ? `${machine.name} has every slot busy ${slotWords(machine, jobs, job, counts)}`
      : `${machine.name} is ${offlineWords(machine)}`));
    return { kind: 'wait', reason: `Waiting for a free machine: ${each.join('; ')}.` };
  }
  // A free slot comes before a place in a line. Then the least busy, or the shortest line. Sorted by name already, so the
  // first of those is the tie's winner.
  const open = free.filter(machine => heldOf(machine.name, jobs, counts) < limitOf(machine));
  const choices = open.length ? open : free;
  const usingLine = !open.length;
  let winner = choices[0];
  let least = heldOf(winner.name, jobs, counts) - (usingLine ? limitOf(winner) : 0);
  for (let i = 1; i < choices.length; i += 1) {
    const machine = choices[i];
    const current = heldOf(machine.name, jobs, counts) - (usingLine ? limitOf(machine) : 0);
    if (current < least) {
      least = current;
      winner = machine;
    }
  }
  return { kind: 'send', machine: winner.name };
}

/**
 * `{ kind: 'send', machine }` with the machine's name, `{ kind: 'wait', reason }` or `{ kind: 'refuse', reason }` for a
 * job, given the machines by name and every job, whose occupied slots count against their machines.
 */
export function place(job, machines, jobs, options) {
  if (namedWorkspace(job.profile) && (!job.pin || !advertises(machines[job.pin]?.contact?.facts, job.profile.kind))) {
    return { kind: 'refuse', reason: `The selected worker must advertise ${job.profile.kind} for this workspace.` };
  }
  const counts = options?.occupiedCounts ?? occupiedCountsOf(jobs);
  return job.pin ? placePinned(job, machines, jobs, counts) : placeAnywhere(job, machines, jobs, counts, options?.sortedMachines);
}
