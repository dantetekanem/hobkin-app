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

/** A read uses the selected branch and each turn's recorded bounds. Never returns another turn's or a tool's images. */
export function durableImages(root, runs) {
  const sessions = new Map();
  const rows = new Map();
  for (const run of runs) {
    const name = sessionName(run);
    if (!name) continue;
    if (!sessions.has(name)) sessions.set(name, originals(root, name));
    const start = Date.parse(run.startedAt), end = Date.parse(run.finishedAt ?? '');
    // If two runs touch at the exact same millisecond, do not guess which one owns a boundary message.
    const otherRuns = runs.filter(other => other !== run && sessionName(other) === name);
    const messages = sessions.get(name).filter(message => {
      const at = Number(message.timestamp);
      if (!(at >= start && (!Number.isFinite(end) || at <= end))) return false;
      return !otherRuns.some(other => {
        const otherStart = Date.parse(other.startedAt), otherEnd = Date.parse(other.finishedAt ?? '');
        return at >= otherStart && (!Number.isFinite(otherEnd) || at <= otherEnd);
      });
    });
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
