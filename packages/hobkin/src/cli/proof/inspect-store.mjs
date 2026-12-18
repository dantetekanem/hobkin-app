import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDataRoot } from '../migration/admission.mjs';
import { isRunId, proofsFolder, runFolder } from './record.mjs';

const MAX_DIRECTORY_ENTRIES = 4096;
const MAX_RESULT_BYTES = 8 * 1024 * 1024;
const MAX_LIST_BYTES = 32 * 1024 * 1024;
const validId = id => isRunId(id) && id.length <= 255 && id.trim() === id;
const stat = path => lstatSync(path, { throwIfNoEntry: false });
const sameEntry = (expected, actual) => actual && expected.dev === actual.dev && expected.ino === actual.ino;
const regular = entry => entry?.isFile() && entry.nlink === 1;
const realDirectory = path => {
  const entry = stat(path);
  return entry?.isDirectory() && realpathSync(path) === path ? entry : null;
};

function inspectionRoot(home) {
  try {
    // A configured home may be an alias. Resolve the selected home before migration
    // admission, never an alias discovered inside it while following a proof record.
    const root = resolveDataRoot(realpathSync(home));
    if (!realDirectory(root)) throw Error();
    return root;
  } catch {
    throw Error('The selected proof home could not be verified for inspection.');
  }
}

function proofDirectory(home) {
  const root = inspectionRoot(home);
  const directory = proofsFolder(root);
  try {
    const entry = stat(directory);
    if (!entry) return null;
    if (!realDirectory(directory)) throw Error();
    return { root, directory, entry };
  } catch {
    throw Error('The selected home proof directory could not be inspected.');
  }
}

const unavailable = id => ({ id, status: 'unavailable', result: null });

function inspectRun(proofs, id, budget, exact) {
  const folder = runFolder(proofs.root, id);
  let entry;
  const inDirectory = () => sameEntry(proofs.entry, realDirectory(proofs.directory)) && sameEntry(entry, realDirectory(folder));
  try {
    entry = realDirectory(folder);
    if (!entry || !sameEntry(proofs.entry, realDirectory(proofs.directory))) throw Error();
  } catch {
    if (exact) throw Error('No inspectable proof run record with that id.');
    return unavailable(id);
  }

  const path = join(folder, 'result.json');
  let fd;
  try {
    const expected = stat(path);
    if (!expected) {
      // Do not fold events or inspect the pid. An unfinished record is just a
      // recognizable folder with a regular event log and no saved final result.
      const events = stat(join(folder, 'events.jsonl'));
      return regular(events) && inDirectory() && !stat(path)
        ? { id, status: 'unfinished', result: null }
        : unavailable(id);
    }
    if (!regular(expected) || expected.size > MAX_RESULT_BYTES) return unavailable(id);
    if (expected.size + 1 > budget.remaining) { budget.exhausted = true; return unavailable(id); }
    budget.remaining -= expected.size + 1;
    // Refuse final-component symlinks; NONBLOCK avoids blocking if a FIFO
    // appears during an open race. Compare the opened file's identity with the
    // lstat and recheck both parent directories before reading any bytes.
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const opened = fstatSync(fd);
    if (!regular(opened) || !sameEntry(expected, opened) || opened.size !== expected.size || !inDirectory()) return unavailable(id);
    const bytes = Buffer.alloc(expected.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const count = readSync(fd, bytes, length, bytes.length - length, null);
      if (!count) break;
      length += count;
    }
    const after = fstatSync(fd);
    if (length !== expected.size || !regular(after) || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs
      || after.ctimeMs !== opened.ctimeMs || !sameEntry(opened, stat(path)) || !inDirectory()) return unavailable(id);
    const result = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, length)));
    if (!result || typeof result !== 'object' || Array.isArray(result) || result.id !== id) return unavailable(id);
    return { id, status: 'saved', result };
  } catch {
    // Native paths, bytes and JSON parse details must not be included in errors.
    return unavailable(id);
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Read exactly one saved record. Full data remains internal to the inspector. */
export async function readProofRecord(home, id) {
  if (!validId(id)) throw Error('Invalid proof run id.');
  const proofs = proofDirectory(home);
  if (!proofs) throw Error('No inspectable proof run record with that id.');
  return inspectRun(proofs, id, { remaining: MAX_RESULT_BYTES + 1 }, true);
}

/** List newest run ids first. Never quietly return a partial inventory on resource exhaustion. */
export async function listProofRecords(home) {
  const proofs = proofDirectory(home);
  if (!proofs) return [];
  const ids = [];
  let tooMany = false;
  let directory;
  try {
    directory = opendirSync(proofs.directory);
    let count = 0;
    for (let entry = directory.readSync(); entry; entry = directory.readSync()) {
      if (++count > MAX_DIRECTORY_ENTRIES) { tooMany = true; break; }
      if (validId(entry.name)) ids.push(entry.name);
    }
    if (!sameEntry(proofs.entry, realDirectory(proofs.directory))) throw Error();
  } catch {
    throw Error('The selected home proof directory could not be inspected.');
  } finally {
    if (directory) directory.closeSync();
  }
  if (tooMany) throw Error('Proof inventory directory entry limit exceeded; use proof show with a run id.');
  const budget = { remaining: MAX_LIST_BYTES };
  const records = [];
  for (const id of ids.sort().reverse()) {
    records.push(inspectRun(proofs, id, budget, false));
    if (budget.exhausted) throw Error('Proof inventory result byte limit exceeded; use proof show with a run id.');
  }
  try {
    if (!sameEntry(proofs.entry, realDirectory(proofs.directory))) throw Error();
  } catch {
    throw Error('The selected home proof directory could not be inspected.');
  }
  return records;
}
