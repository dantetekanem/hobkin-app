import { CAPABILITIES, pairingGeneration } from './profile-wire.mjs';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HOLDS_SLOT, MACHINE_NAME, MOST_LINE, PAIRING_CODE, PROTOCOL, REFUSALS, UUID, newId, newToken, tokenHash } from './protocol.mjs';
import { poolFolder, readJson, stamp, storedJobs, writePrivate } from './jobs.mjs';
import { WORKER_BIN, WORKER_OP, checkLinkSpec, createLink, linkWords } from './link.mjs';

/**
 * The machines the user paired with this hobkin (085-compute-pool). `machines.json` holds what the user decided: each
 * machine's link, the worker id it answered with when paired, the token it knows by its hash, the slots the user allows,
 * the projects it may work on and whether it was revoked. Only the user's own commands write it. `contact.json` holds what
 * the coordinator last heard from each, which only the tick writes, so neither can undo the other's change. The tokens stay
 * in this Mac's hobkin home, readable by the user alone, and are never printed.
 */

const MACHINES = 'machines.json';
const CONTACT = 'contact.json';
const COORDINATOR = 'coordinator.json';
const MOST_SLOTS = 64;

const machinesFile = root => join(poolFolder(root), MACHINES);
const contactFile = root => join(poolFolder(root), CONTACT);

/** Read-only: inspecting a worker destination must never create a coordinator identity. */
export function pairedCoordinatorId(root) {
  const id = readJson(join(poolFolder(root), COORDINATOR))?.id;
  return UUID.test(id ?? '') ? id : null;
}

/** This hobkin's id as its workers know it, made once and kept. */
export function coordinatorIdentity(root) {
  const file = join(poolFolder(root), COORDINATOR);
  const known = pairedCoordinatorId(root);
  if (known) return { id: known };
  mkdirSync(poolFolder(root), { recursive: true, mode: 0o700 });
  try {
    // Made at most once, even by two commands at the same moment: the second reads what the first wrote.
    writeFileSync(file, `${JSON.stringify({ id: newId(), createdAt: stamp(Date.now()) })}\n`, { mode: 0o600, flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return { id: readJson(file).id };
}

/** The paired machines by name, as the user set them, tokens included. */
export const readMachines = root => readJson(machinesFile(root)) ?? {};
const writeMachines = (root, machines) => writePrivate(machinesFile(root), `${JSON.stringify(machines, null, 2)}\n`);

/** What the tick last heard from each machine, by name. */
export const readContact = root => readJson(contactFile(root)) ?? {};
export const writeContact = (root, contact) => writePrivate(contactFile(root), `${JSON.stringify(contact, null, 2)}\n`);

function machineOf(machines, name) {
  if (!Object.hasOwn(machines, name)) throw Error(`No machine named ${name} is paired with this hobkin. hobkin pool lists them.`);
  return machines[name];
}

/** A machine's facts from a worker's hello or pairing reply. */
export const factsOf = reply => ({
  hostname: reply.hostname ?? null, user: reply.user ?? null, uid: reply.uid ?? null, platform: reply.platform ?? null,
  arch: reply.arch ?? null, hobkin: reply.hobkin ?? null, tools: Array.isArray(reply.tools) ? reply.tools : [],
  capabilities: CAPABILITIES.filter(kind => Array.isArray(reply.capabilities) && reply.capabilities.includes(kind)),
  slots: Number.isSafeInteger(reply.slots) ? reply.slots : null,
  // Whether its worker holds a line of jobs beyond its slots (086-work-while-asleep). One from before never says so.
  ...(reply.line === true ? { line: true } : {}),
});

/**
 * Each machine as placement reads it: the user's settings, with the tools its worker last said it has and whether the tick
 * could reach it. A machine the tick has not heard from yet counts as reachable, and the next tick finds out.
 */
export function poolMachines(root) {
  const machines = readMachines(root);
  const contact = readContact(root);
  return Object.fromEntries(Object.entries(machines).map(([name, machine]) => {
    const seen = contact[name];
    return [name, { ...machine, pairingId: pairingGeneration(tokenHash(machine.token)), tools: seen?.facts?.tools ?? machine.tools ?? [], ...(seen ? { contact: seen } : {}) }];
  }));
}

/** One paired machine as placement reads it, computing only its own pairingId. */
export function poolMachine(root, name) {
  if (typeof name !== 'string') return null;
  const machines = readMachines(root);
  if (!Object.hasOwn(machines, name)) return null;
  const machine = machines[name];
  const seen = readContact(root)[name];
  return { ...machine, pairingId: pairingGeneration(tokenHash(machine.token)), tools: seen?.facts?.tools ?? machine.tools ?? [], ...(seen ? { contact: seen } : {}) };
}

/** A machine as the user reads it, with no token. Jobs waiting in its line are counted apart from the slots in use. */
export function machineView(machine, { contact, jobs = [] } = {}) {
  // A machine paired before any machine could take any project kept a project list; nothing reads it now.
  const { token, projects: _projects, ...shown } = machine;
  const held = jobs.filter(job => job.machine === machine.name && HOLDS_SLOT.includes(job.state));
  const waiting = held.filter(job => job.line).length;
  const occupied = held.length - waiting;
  return {
    ...shown,
    pairingId: pairingGeneration(tokenHash(token)),
    reachable: contact ? contact.reachable : null,
    ...(contact?.message ? { contactMessage: contact.message } : {}),
    ...(contact?.since ? { contactSince: stamp(contact.since) } : {}),
    ...(contact?.facts ? { facts: contact.facts, tools: contact.facts.tools } : {}),
    occupied,
    ...(waiting ? { waiting } : {}),
    free: machine.revokedAt ? 0 : Math.max(0, machine.slots - occupied),
  };
}

/** Every machine as the user reads it. */
export function listMachines(root, { jobs } = {}) {
  const machines = readMachines(root);
  const contact = readContact(root);
  const jobsByMachine = new Map();
  for (const job of jobs ?? storedJobs(root)) {
    if (!job.machine || !HOLDS_SLOT.includes(job.state)) continue;
    const list = jobsByMachine.get(job.machine);
    if (list) list.push(job);
    else jobsByMachine.set(job.machine, [job]);
  }
  return Object.values(machines).sort((a, b) => a.name.localeCompare(b.name))
    .map(machine => machineView(machine, { contact: contact[machine.name], jobs: jobsByMachine.get(machine.name) ?? [] }));
}

const answerOf = (answer, machine) => {
  if (!answer.ok) throw Error(`${machine.name} could not be reached at ${linkWords(machine.link)}: ${answer.message}`);
  return answer.reply;
};

/**
 * Pairs a machine on the user's word: asks its worker who it is, then hands it a fresh token with the code its `hobkin
 * worker init` printed. The machine may work on no project until the user allows one. Fails, changing nothing, when the
 * worker cannot be reached, is held by another coordinator or refuses the code.
 */
/** The name a machine gets from its address: its host as a machine name reads, so `hobkin@Box-1.lan` is `box-1-lan`. */
export function nameOfAddress(destination) {
  const host = String(destination ?? '').split('@').at(-1).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '');
  return host.slice(0, 32).replace(/-+$/, '') || 'machine';
}

/**
 * Pairs a machine by its SSH address alone. Its installed worker makes a fresh pairing code over SSH, which pairs it once
 * and is neither kept nor shown: whoever can log in there could read the code anyway. The machine is named after its host
 * unless `name` says otherwise.
 */
export async function pairByAddress(root, { destination, name, slots }, { link = createLink(), now = Date.now() } = {}) {
  checkLinkSpec({ kind: 'ssh', destination });
  const fresh = await link.newCode(destination);
  if (!fresh.ok) {
    if (fresh.reason === 'no-worker') throw Error(`No worker is installed at ${WORKER_BIN} on ${destination}.`);
    if (fresh.reason === 'paired') throw Error(`The worker on ${destination} is already paired. If not with this Mac, run ${WORKER_BIN} init --reset there first.`);
    throw Error(`${destination} could not be reached over SSH. ${fresh.message ?? ''}`.trim());
  }
  const spec = { kind: 'ssh', destination, remoteCommand: WORKER_OP };
  return pairMachine(root, { name: name || nameOfAddress(destination), link: spec, code: fresh.code, ...(slots === undefined ? {} : { slots }) }, { link, now });
}

export async function pairMachine(root, { name, link: spec, code, slots }, { link = createLink(), now = Date.now() } = {}) {
  if (!MACHINE_NAME.test(name ?? '')) throw Error('A machine name is lowercase letters, digits and dashes, at most 32, such as proxmox-1.');
  if (!PAIRING_CODE.test(code ?? '')) throw Error('--code takes the pairing code hobkin worker init printed on that machine, such as ABCD-EFGH.');
  if (slots !== undefined && (!Number.isSafeInteger(slots) || slots < 1 || slots > MOST_SLOTS)) throw Error(`--slots takes a whole number from 1 to ${MOST_SLOTS}.`);
  const probe = { name, link: checkLinkSpec(spec) };
  if (Object.hasOwn(readMachines(root), name)) throw Error(`${name} is already paired. Remove it first with hobkin pool remove ${name}.`);
  const coordinator = coordinatorIdentity(root);
  const hello = answerOf(await link.call(probe, { v: PROTOCOL, op: 'hello', coordinator: { id: coordinator.id } }), probe);
  if (!hello.ok) throw Error(`${name} refused: ${hello.message}`);
  if (!UUID.test(hello.worker?.id ?? '')) throw Error(`${name} did not say which worker it is.`);
  if (!hello.open) throw Error(`${name} is not waiting to be paired. ${REFUSALS['already-paired']}`);
  const token = newToken();
  const paired = answerOf(await link.call(probe, { v: PROTOCOL, op: 'pair', coordinator: { id: coordinator.id, token }, code }), probe);
  if (!paired.ok) throw Error(`${name} refused the pairing: ${paired.message}`);
  if (paired.worker?.id !== hello.worker.id) throw Error(`A different worker answered the pairing than the one that said hello at ${linkWords(probe.link)}.`);
  const machines = readMachines(root);
  if (Object.hasOwn(machines, name)) throw Error(`${name} was paired by another command meanwhile.`);
  const facts = factsOf(paired);
  const machine = {
    name, link: probe.link, workerId: paired.worker.id, token, slots: slots ?? facts.slots ?? 1, tools: facts.tools,
    pairedAt: stamp(now), revokedAt: null,
  };
  writeMachines(root, { ...machines, [name]: machine });
  writeContact(root, { ...readContact(root), [name]: { reachable: true, since: now, checkedAt: now, message: null, facts } });
  return machineView(machine, { contact: { reachable: true, since: now, facts } });
}

function change(root, name, update) {
  const machines = readMachines(root);
  const machine = machineOf(machines, name);
  update(machine);
  writeMachines(root, machines);
  return machineView(machine, { contact: readContact(root)[name], jobs: storedJobs(root) });
}

/** The number of jobs the user lets this machine run at once, shared by everyone who sends it work. */
export const setSlots = (root, name, slots) => change(root, name, machine => {
  if (!Number.isSafeInteger(slots) || slots < 1 || slots > MOST_SLOTS) throw Error(`A machine takes from 1 to ${MOST_SLOTS} slots.`);
  machine.slots = slots;
});

/**
 * How many jobs the machine may hold waiting beyond its slots, each starting there by itself when a slot frees, also while
 * this Mac sleeps (086-work-while-asleep). 0, as before a line is set, keeps every waiting job on this Mac. Jobs already in
 * the line stay there when the limit is lowered.
 */
export const setLine = (root, name, line) => change(root, name, machine => {
  if (!Number.isSafeInteger(line) || line < 0 || line > MOST_LINE) throw Error(`A machine's line takes from 0 to ${MOST_LINE} waiting jobs.`);
  machine.line = line;
});

/** Stops every new job going to a machine. Jobs it already has are still followed to their end, so nothing is lost. */
export const revokeMachine = (root, name, now = Date.now()) => change(root, name, machine => {
  machine.revokedAt ??= stamp(now);
});

/**
 * Forgets a machine: its worker is asked to forget this hobkin, then its record goes. Refused while a job may still run
 * there, since its outcome would be lost; cancel it or let it end first. A worker that cannot be reached is forgotten here
 * anyway, and says so, so the user can reset it with `hobkin worker init --reset`.
 */
export async function removeMachine(root, name, { link = createLink() } = {}) {
  const machine = machineOf(readMachines(root), name);
  const holding = storedJobs(root).filter(job => job.machine === name && HOLDS_SLOT.includes(job.state));
  if (holding.length) throw Error(`${name} may still be running ${holding.map(job => job.id).join(', ')}. Cancel them with hobkin pool cancel <id>, or wait for them to end, then remove it.`);
  const coordinator = coordinatorIdentity(root);
  let unpaired = false;
  let message = null;
  try {
    const answer = await link.call(machine, { v: PROTOCOL, op: 'unpair', coordinator: { id: coordinator.id, token: machine.token } });
    unpaired = answer.ok && answer.reply.ok && answer.reply.worker?.id === machine.workerId;
    if (!unpaired) message = answer.ok ? answer.reply.message ?? 'It answered as another worker.' : answer.message;
  } catch (error) {
    message = error.message;
  }
  const machines = readMachines(root);
  delete machines[name];
  writeMachines(root, machines);
  const contact = readContact(root);
  delete contact[name];
  writeContact(root, contact);
  return {
    removed: name, unpaired,
    ...(unpaired ? {} : { note: `Its worker was not told (${message}). Run hobkin worker init --reset on it before pairing it again.` }),
  };
}
