import { createHash, randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// The Work snapshot and the window's proof list need the record, never its graph.
// Cache only expensive records. Detail, inspection and replay still open the original.
const LARGE = 64 * 1024;
const MAX_INDEX = 64 * 1024 * 1024;
const digest = text => createHash('sha256').update(text).digest('hex');
export const resultStamp = stat => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;

function ownDirectory(directory) {
  const stat = lstatSync(directory);
  return stat.isDirectory() && stat.uid === process.getuid?.() && !(stat.mode & 0o022);
}

function load(file) {
  try {
    if (!ownDirectory(dirname(file))) return new Map();
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > MAX_INDEX || (stat.mode & 0o077) || stat.uid !== process.getuid?.()) return new Map();
    const text = readFileSync(file, 'utf8');
    const body = text.slice(65);
    if (digest(body) !== text.slice(0, 64)) return new Map();
    return new Map(JSON.parse(body));
  } catch {
    return new Map();
  }
}

export class ProofResultIndex {
  constructor(home, read = file => readFileSync(file, 'utf8')) {
    this.folder = join(home, 'proofs');
    this.file = join(home, 'cache', 'proof-results-v1');
    this.readFile = read;
    this.entries = load(this.file);
    // Bridge the initial Work snapshot to the window scan without a second trip to disk.
    this.recent = new Map();
    this.remaining = 96 * 1024 * 1024;
    this.dirty = false;
  }

  read(id, stat) {
    const stamp = resultStamp(stat);
    const held = this.entries.get(id) ?? this.recent.get(id);
    // Each consumer owns its objects, including nested rules and action counts.
    if (held?.stamp === stamp) {
      try { return JSON.parse(held.text); } catch { /* Fall through to the original. */ }
    }
    if (this.entries.delete(id)) this.dirty = true;
    this.recent.delete(id);
    const file = join(this.folder, id, 'result.json');
    const text = this.readFile(file);
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object') return parsed;
    const { graph, ...result } = parsed;
    if (graph && stat.size >= LARGE) {
      this.entries.set(id, { stamp, text: JSON.stringify(result) });
      this.dirty = true;
    } else if (stat.size <= this.remaining) {
      this.remaining -= Number(stat.size);
      this.recent.set(id, { stamp, text: 'graph' in parsed ? JSON.stringify(result) : text });
    }
    return result;
  }

  // Only the host writes, once after a whole scan. A missing or unwritable cache costs time, not a result.
  save(ids) {
    this.recent.clear();
    this.remaining = 0;
    for (const id of this.entries.keys()) {
      if (!ids.has(id)) {
        this.entries.delete(id);
        this.dirty = true;
      }
    }
    if (!this.dirty) return;
    this.dirty = false;
    const directory = dirname(this.file);
    const temporary = this.file + '.' + randomUUID();
    try {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      if (!ownDirectory(directory)) return;
      const body = JSON.stringify([...this.entries]);
      if (Buffer.byteLength(body) + 65 > MAX_INDEX) return;
      writeFileSync(temporary, digest(body) + '\n' + body, { mode: 0o600, flag: 'wx' });
      renameSync(temporary, this.file);
    } catch {
      try { unlinkSync(temporary); } catch { /* Nothing was written. */ }
    }
  }
}

// A desktop host serves one home. Changing homes cannot reuse rows by run id.
let current;
export function proofResults(home) {
  if (current?.home !== home) current = { home, index: new ProofResultIndex(home) };
  return current.index;
}
