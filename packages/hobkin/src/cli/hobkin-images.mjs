import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { MAX_SESSION_BYTES } from './migration/ownership.mjs';

// The run owns the file name, not a command argument or a path from the transcript.
function sessionName(run) {
  const { id, projectSessionTurn } = run.hobkin;
  if (!['pi', 'antigravity'].includes(run.harness) || !/^[0-9a-f]{8}$/.test(id)) return null;
  if (projectSessionTurn === undefined) return `${id}.jsonl`;
  return Number.isSafeInteger(projectSessionTurn) && projectSessionTurn > 0 ? `${id}-${projectSessionTurn}.jsonl` : null;
}

function originals(root, name) {
  let fd;
  try {
    const folder = join(realpathSync(root), 'hobkins');
    if (!lstatSync(folder).isDirectory() || realpathSync(folder) !== folder) return [];
    fd = openSync(join(folder, name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_SESSION_BYTES) return [];
    const bytes = Buffer.allocUnsafe(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const got = readSync(fd, bytes, offset, bytes.length - offset, offset);
      if (!got) return [];
      offset += got;
    }
    const after = fstatSync(fd);
    if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) return [];
    // A JSON string equal to "image" must be literal or contain a Unicode escape. Only skip definite misses.
    if (!bytes.includes('"image"') && !bytes.includes('\\u')) return [];
    const [header, ...lines] = bytes.toString('utf8').split('\n');
    if (JSON.parse(header).type !== 'session') return [];
    const entries = new Map();
    let leaf;
    for (const [i, line] of lines.entries()) {
      if (!line.trim()) continue;
      let entry;
      try { entry = JSON.parse(line); } catch { if (i === lines.length - 1) break; return []; }
      if (typeof entry.id !== 'string' || entries.has(entry.id)) return [];
      entries.set(entry.id, entry);
      leaf = entry;
    }
    const branch = [];
    while (leaf) {
      branch.push(leaf);
      entries.delete(leaf.id);
      if (leaf.parentId == null) break;
      leaf = entries.get(leaf.parentId);
      if (!leaf) return [];
    }
    return branch.reverse().flatMap(entry => entry.type === 'message' && entry.message?.role === 'user' ? [entry.message] : []);
  } catch { return []; } finally { if (fd !== undefined) closeSync(fd); }
}

const parts = message => Array.isArray(message?.content) ? message.content : [];
const words = message => typeof message.content === 'string' ? message.content : parts(message).filter(p => p.type === 'text').map(p => p.text).join('');
const images = message => parts(message).filter(p => p.type === 'image');

/** Walk one session's turn boundaries once. Both ends are inclusive, so a message at a shared boundary has no unique owner. */
function assignMessages(runs, messages, byRun) {
  if (!messages.length) return;
  const starts = [];
  for (const run of runs) {
    const start = Date.parse(run.startedAt), end = Date.parse(run.finishedAt ?? '');
    if (!Number.isFinite(start) || end < start) continue;
    starts.push({ run, start, end: Number.isFinite(end) ? end : Infinity });
  }
  starts.sort((a, b) => a.start - b.start);
  const ends = starts.toSorted((a, b) => a.end - b.end);
  const branch = messages.map(message => ({ message, at: Number(message.timestamp) }));
  const timed = branch.filter(entry => !Number.isNaN(entry.at)).sort((a, b) => a.at - b.at);
  const active = new Set();
  let nextStart = 0, nextEnd = 0;
  for (const entry of timed) {
    while (nextStart < starts.length && starts[nextStart].start <= entry.at) active.add(starts[nextStart++].run);
    while (nextEnd < ends.length && ends[nextEnd].end < entry.at) active.delete(ends[nextEnd++].run);
    if (active.size === 1) entry.run = active.values().next().value;
  }

  // The first user message on the branch opens the turn, even when its clock is ahead of a later message's.
  for (const { run, message } of branch) {
    if (!run) continue;
    if (!byRun.has(run)) byRun.set(run, []);
    byRun.get(run).push(message);
  }
}

/** A read uses the selected branch and each turn's recorded bounds. Never returns another turn's or a tool's images. */
export function durableImages(root, runs) {
  const byRun = new Map();
  for (const [name, turns] of Map.groupBy(runs, sessionName)) {
    if (name) assignMessages(turns, originals(root, name), byRun);
  }
  const rows = new Map();
  for (const run of runs) {
    const messages = byRun.get(run);
    if (!messages) continue;
    const opening = messages[0];
    const asked = run.hobkin.asked;
    if ((!run.hobkin.from || run.hobkin.from.kind === 'user') && opening && asked && !words(opening).startsWith('[hobkin-note:') && words(opening).endsWith(asked)) {
      if (images(opening).length) rows.set(`${run.id}:asked`, images(opening));
    }
    for (const note of run.notes ?? []) {
      if (!note.images) continue;
      const matching = messages.filter(message => words(message) === `[hobkin-note:${note.noteId}]\n${note.text}` && images(message).length === note.images);
      if (matching.length === 1) rows.set(`${run.id}:${note.noteId}`, images(matching[0]));
    }
  }
  return rows;
}
