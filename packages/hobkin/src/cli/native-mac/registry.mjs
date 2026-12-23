import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readMachines } from '../pool/machines.mjs';
import { fingerprint } from '../pool/profile-wire.mjs';
import { MACHINE_NAME, SHA256, UUID } from '../pool/protocol.mjs';

// Deliberately outside machines.json: an unpinned pool job must never land on a Mac.
const folder = root => join(root, 'runtime', 'native-mac');
const validName = name => typeof name === 'string' && MACHINE_NAME.test(name) && !['any', 'local'].includes(name);
export const validAddress = address => typeof address === 'string' && !/^root@/i.test(address)
  && /^[a-zA-Z_][a-zA-Z0-9_-]{0,31}@[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$/.test(address);
function pathOf(root, name) {
  if (!validName(name)) throw Error('Choose a short lower-case machine name.');
  return join(folder(root), `${name}.json`);
}
export const targetOfMac = ({ name, workerId, pairedAt, pairingId }) => ({ name, workerId, pairedAt, pairingId });
function readMac(root, name) {
  const file = pathOf(root, name);
  const s = lstatSync(file);
  if (!s.isFile() || s.uid !== process.getuid() || s.mode & 0o077 || s.size > 2048) throw Error('Unsafe Mac registration.');
  const entry = JSON.parse(readFileSync(file, 'utf8'));
  if (entry.name !== name || !UUID.test(entry.workerId) || new Date(entry.pairedAt).toISOString() !== entry.pairedAt
    || !validAddress(entry.destination) || !SHA256.test(entry.peer)) throw Error('Invalid Mac registration.');
  return { ...entry, pairingId: fingerprint(entry) };
}
export function macTargets(root) {
  let files;
  try { files = readdirSync(folder(root)); } catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  return files.filter(file => file.endsWith('.json')).map(file => readMac(root, file.slice(0, -5)));
}
export function macAt(root, target) {
  try {
    const mac = readMac(root, target.name);
    if (fingerprint(targetOfMac(mac)) === fingerprint(targetOfMac(target)) && !Object.hasOwn(readMachines(root), target.name)) return mac;
  } catch { /* No matching, current, owner-only grant. */ }
  return null;
}
export async function addMac(root, name, destination, probe) {
  const file = pathOf(root, name);
  if (!validAddress(destination)) throw Error('Use an unprivileged SSH address: user@hostname.');
  if (Object.hasOwn(readMachines(root), name) || macTargets(root).some(m => m.name === name)) throw Error('That name is already in use.');
  const peer = await probe(destination);
  if (!SHA256.test(peer)) throw Error('The Mac did not identify itself.');
  const entry = { name, workerId: randomUUID(), pairedAt: new Date().toISOString(), destination, peer };
  mkdirSync(folder(root), { recursive: true, mode: 0o700 });
  writeFileSync(file, JSON.stringify(entry), { mode: 0o600, flag: 'wx' });
  return targetOfMac(readMac(root, name));
}
// Pairing by itself authorizes no agent. Keep opt-in separate so changing it never invalidates saved chats.
// A new opt-in has a new id: disabling and re-enabling cannot reactivate a queued child.
const delegationFile = (root, name) => pathOf(root, name) + '.delegate';
export function macDelegationId(root, target) {
  try {
    const file = delegationFile(root, target.name), stat = lstatSync(file);
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.mode & 0o077 || stat.size > 256) return null;
    const grant = JSON.parse(readFileSync(file, 'utf8'));
    return grant.pairingId === target.pairingId && UUID.test(grant.id) ? grant.id : null;
  } catch { return null; }
}
function clearDelegation(root, name) {
  try { unlinkSync(delegationFile(root, name)); } catch (error) { if (error.code !== 'ENOENT') throw error; }
}
export function setMacDelegation(root, name, enabled) {
  const target = readMac(root, name);
  if (enabled === false) clearDelegation(root, name);
  else if (enabled !== true || !macAt(root, target)) throw Error('Choose a currently registered native Mac.');
  else if (!macDelegationId(root, target)) {
    const grant = { pairingId: target.pairingId, id: randomUUID() };
    writeFileSync(delegationFile(root, name), JSON.stringify(grant), { mode: 0o600, flag: 'wx' });
  }
  return { name, delegation: Boolean(macDelegationId(root, target)) };
}
export function removeMac(root, name) {
  readMac(root, name);
  clearDelegation(root, name);
  unlinkSync(pathOf(root, name));
  return { removed: name };
}

// In-flight reservations are also checked transactionally against durable runs at admission.
const busy = new Set();
export function reserveMac(pairingId) {
  if (busy.has(pairingId)) throw Error('That Mac is busy.');
  busy.add(pairingId);
  return () => busy.delete(pairingId);
}
export function macOverview(root) {
  return macTargets(root).map(entry => {
    const occupied = Number(busy.has(entry.pairingId));
    return { ...targetOfMac(entry), capabilities: ['native-mac-v1'], eligible: true, revoked: false,
      reachable: true, slots: 1, occupied, free: 1 - occupied };
  });
}
