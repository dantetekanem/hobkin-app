import { lstatSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { sha256 } from './inventory.mjs';
import { MAX_SESSION_BYTES } from './ownership.mjs';

function statOf(path) {
  try {
    return lstatSync(path, { bigint: true });
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}
const stampOf = stat => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.mode}`;
function privateBytes(path, limit = 67108864, preStat = null) {
  const stat = preStat ?? lstatSync(path, { bigint: true });
  if (!stat.isFile() || (stat.mode & 0o077n) || stat.size > BigInt(limit)) throw Error('Migration record must be a private bounded regular file.');
  return readFileSync(path);
}
function privateJson(path, preStat = null) {
  const bytes = privateBytes(path, 67108864, preStat);
  try {
    return JSON.parse(bytes.toString('utf8'));
  } catch {
    throw Error('Invalid migration record; inspect it privately.');
  }
}
function privateDirectory(path, preStat = null) {
  const stat = preStat ?? lstatSync(path, { bigint: true });
  if (!stat.isDirectory() || (stat.mode & 0o077n)) throw Error('Activated migration data must use private real directories.');
  return stat;
}

const MAX_ACTIVATION_CACHE = 32;
const activationCache = new Map();

function matchesCached(entry, dirStat, fileStat, pointerStat) {
  if (stampOf(dirStat) !== entry.dirStamp || stampOf(fileStat) !== entry.fileStamp || stampOf(pointerStat) !== entry.pointerStamp) return false;
  const stageStat = statOf(entry.stageRoot);
  const rootStat = statOf(entry.root);
  const controlStat = statOf(entry.controlRoot);
  const fenceStat = statOf(entry.fence);
  return Boolean(stageStat && rootStat && controlStat && fenceStat)
    && stampOf(stageStat) === entry.stageStamp
    && stampOf(rootStat) === entry.rootStamp
    && stampOf(controlStat) === entry.controlStamp
    && stampOf(fenceStat) === entry.fenceStamp;
}

function activation(requested) {
  requested = resolve(requested);
  const nested = basename(requested) === 'data' && basename(dirname(dirname(requested))) === 'migration';
  const home = nested ? dirname(dirname(dirname(requested))) : requested;
  const directory = join(home, 'migration');
  const file = join(directory, 'journal.json');
  const pointer = join(home, 'active.json');
  const dirStat = statOf(directory);
  const pointerStat = statOf(pointer);
  if (!dirStat && !pointerStat) {
    activationCache.delete(requested);
    if (nested) throw Error('Migration data has no verified owner.');
    return { home, root: home, record: null };
  }
  const fileStat = statOf(file);
  if (!fileStat || !pointerStat) {
    activationCache.delete(requested);
    throw Error('Migration is incomplete; verified activation is required before startup.');
  }
  const cached = activationCache.get(requested);
  if (cached && matchesCached(cached, dirStat, fileStat, pointerStat)) {
    activationCache.delete(requested);
    activationCache.set(requested, cached);
    return cached.result;
  }
  activationCache.delete(requested);
  privateDirectory(directory, dirStat);
  const record = privateJson(file, fileStat);
  const active = privateJson(pointer, pointerStat);
  if (record.version !== 1 || record.phase !== 'verified') throw Error('Migration has not completed verification.');
  const relative = `migration/${record.id}/data`;
  if (!/^[a-f0-9-]{36}$/.test(record.id) || active.version !== 2 || active.directory !== relative || active.migrationId !== record.id
    || JSON.stringify(active) !== JSON.stringify(record.activation) || active.fingerprint !== record.manifest?.fingerprint
    || !record.validation || active.validationId !== record.validation.id) throw Error('Activation pointer identity does not match its migration.');
  const { id, ...validation } = record.validation;
  if (id !== sha256(JSON.stringify(validation)) || validation.errors?.length || !validation.ownership?.shutdownReceipt
    || !Array.isArray(validation.artifacts) || !record.fence || record.fence.validationId !== id
    || record.fence.shutdownReceipt !== validation.ownership.shutdownReceipt) throw Error('Migration validation identity changed.');
  const root = join(home, relative);
  if (nested && requested !== root) throw Error('Activation points at a different data root.');
  const stageRoot = dirname(root);
  const stageStat = privateDirectory(stageRoot);
  const rootStat = privateDirectory(root);
  const legacy = validation.legacyFence;
  if (!legacy?.controlRoot || !legacy.migration || legacy.migration.id !== record.id || legacy.migration.destination !== home
    || legacy.migration.fingerprint !== active.fingerprint) throw Error('Missing exact legacy fence provenance.');
  const fence = join(legacy.controlRoot, 'fence.json');
  const fenceStat = statOf(fence);
  if (!fenceStat) throw Error('Legacy migration fence is missing; startup is blocked.');
  const controlStat = privateDirectory(legacy.controlRoot);
  if (JSON.stringify(privateJson(fence, fenceStat)) !== JSON.stringify({ version: 1, ...legacy.migration })) throw Error('Legacy migration fence changed.');
  const result = { home, root, record };
  activationCache.set(requested, {
    result,
    stageRoot,
    root,
    controlRoot: legacy.controlRoot,
    fence,
    dirStamp: stampOf(dirStat),
    fileStamp: stampOf(fileStat),
    pointerStamp: stampOf(pointerStat),
    stageStamp: stampOf(stageStat),
    rootStamp: stampOf(rootStat),
    controlStamp: stampOf(controlStat),
    fenceStamp: stampOf(fenceStat),
  });
  if (activationCache.size > MAX_ACTIVATION_CACHE) activationCache.delete(activationCache.keys().next().value);
  return result;
}

/** Finite, read-only pointer resolution; it never completes an upgrade as a side effect. */
export const resolveDataRoot = root => activation(root).root;

/** The verified record of an upgrade in place, or null for a home that never had one. */
export const migrationRecord = root => {
  const { record } = activation(root);
  return record ? structuredClone(record) : null;
};

/** Working config/session files evolve; imported history remains pinned and distinct. */
export function assertRuntimeAdmission(root) {
  const admitted = activation(root);
  if (admitted.record) {
    for (const artifact of admitted.record.validation.artifacts) {
      if (!artifact.path.startsWith('imported/')) continue;
      if (artifact.path.split('/').some(part => !part || part === '..' || part === '.') || artifact.path.includes('\\')) throw Error('Invalid imported history path.');
      if (sha256(privateBytes(join(admitted.root, artifact.path), MAX_SESSION_BYTES)) !== artifact.sha256) throw Error('Immutable imported history changed.');
    }
  }
  return admitted.root;
}

export function adoptedSession(root) {
  const admitted = activation(root);
  if (!admitted.record) return null;
  const indexPath = 'imported/sessions/index.json';
  const artifact = admitted.record.validation.artifacts.find(item => item.path === indexPath);
  if (!artifact) throw Error('Imported session identity changed.');
  const bytes = privateBytes(join(admitted.root, indexPath));
  if (sha256(bytes) !== artifact.sha256) throw Error('Imported session identity changed.');
  let index;
  try {
    index = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw Error('Invalid migration record; inspect it privately.');
  }
  const expected = admitted.record.validation.ownership.main;
  if (index.main?.sessionId !== expected?.sessionId || index.main?.sha256 !== expected?.sha256 || index.main?.path !== 'sessions/main.jsonl')
    throw Error('Adopted main identity is missing or changed.');
  return { sessionId: expected.sessionId, sessionFile: join(admitted.root, 'sessions/main.jsonl') };
}
