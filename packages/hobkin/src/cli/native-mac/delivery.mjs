import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { SHA256, UUID } from '../pool/protocol.mjs';
import { macWorkspaceLabel } from './agent.mjs';
import { digest, maxReturn, media } from './evidence.mjs';
import { safeSourceBytes, safeSourcePath } from './source.mjs';

const fields = ['input_tokens', 'output_tokens', 'thinking_tokens', 'cache_read_tokens', 'total_tokens'];
function requireValid(valid) {
  if (!valid) throw Error('The Mac returned a mismatched or invalid receipt.');
}
export function checkReceipt(request, reply) {
  requireValid(reply && ['v', 'thread', 'turn', 'revision', 'macHome', 'key'].every(k => request[k] === reply[k]));
}
const count = n => Number.isSafeInteger(n) && n >= 0;

// All bytes are untrusted. Nothing here writes to the source checkout, runs a patch or interprets a remote path as an instruction.
export function deliver(home, mac, request, reply) {
  checkReceipt(request, reply);
  const homeScope = request.macHome === true;
  if (homeScope) {
    requireValid(request.revision === null && request.relativeCwd === '.' && request.projection === null && reply.projection === null && reply.omitted === 0);
  } else {
    requireValid(request.macHome === undefined && typeof reply.projection === 'string' && SHA256.test(reply.projection)
      && reply.projection === request.projection?.sha256 && reply.omitted === request.projection.omitted);
  }
  requireValid(reply.status === 'ok' && reply.model === request.model && reply.effort === request.effort && reply.relativeCwd === request.relativeCwd
    && typeof reply.text === 'string' && reply.text.trim() && Buffer.byteLength(reply.text) <= 256 * 1024
    && typeof reply.sessionId === 'string' && UUID.test(reply.sessionId) && (!request.sessionId || request.sessionId === reply.sessionId)
    && count(reply.omitted) && count(reply.durationMs) && fields.every(k => count(reply.usage?.[k]))
    && Array.isArray(reply.changes) && reply.changes.length <= 4096 && Array.isArray(reply.evidence) && reply.evidence.length <= 64);
  const usage = Object.fromEntries(fields.map(k => [k, reply.usage[k]]));
  const pending = new Map(), normalized = new Set();
  let remaining = maxReturn;
  function verify(item, key) {
    const id = key.normalize('NFD').toLowerCase();
    requireValid(!normalized.has(id) && typeof item.data === 'string' && item.data.length <= 4 * Math.ceil(remaining / 3));
    normalized.add(id);
    const bytes = Buffer.from(item.data, 'base64');
    remaining -= bytes.length;
    requireValid(remaining >= 0 && bytes.toString('base64') === item.data && digest(bytes) === item.sha256);
    return bytes;
  }
  const changes = reply.changes.map(item => {
    const { path, mode, kind, sha256 } = item;
    requireValid(typeof path === 'string' && safeSourcePath(path) && ['100644', '100755'].includes(mode) && ['added', 'modified', 'deleted'].includes(kind));
    if (homeScope) requireValid(kind === 'added');
    const name = `changes/${path}`, bytes = verify(item, name);
    requireValid(kind === 'deleted' ? !bytes.length : safeSourceBytes(bytes));
    if (kind !== 'deleted') pending.set(name, bytes);
    return { path, mode, kind, sha256 };
  });
  const evidence = reply.evidence.map(item => {
    const { name, sha256 } = item, path = `evidence/${name}`, bytes = verify(item, path);
    requireValid(media(name, bytes));
    pending.set(path, bytes);
    return { name, sha256 };
  });
  const { revision, turn, key, model } = request;
  const { durationMs, omitted, projection, relativeCwd, effort } = reply;
  const workspace = macWorkspaceLabel(process.env, mac?.workspace);
  const workspaceTag = workspace.slice(2).replace(/[^A-Za-z0-9._-]+/g, '-') || 'Workspace';
  const summary = { machine: mac.name, ...(homeScope ? { workspace } : {}), revision, projection, relativeCwd, turn, model, effort, durationMs, usage, omitted };
  const downloads = join(realpathSync(home), 'Downloads');
  const parent = lstatSync(downloads);
  requireValid(parent.isDirectory() && parent.uid === process.getuid() && realpathSync(downloads) === downloads);
  const folder = mkdtempSync(join(downloads, `Hobkin-${mac.name}-${homeScope ? workspaceTag : revision.slice(0, 8)}-`));
  try {
    for (const [name, bytes] of pending) {
      const file = join(folder, name);
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(file, bytes, { mode: 0o600, flag: 'wx' });
    }
    writeFileSync(join(folder, 'receipt.json'), JSON.stringify({ ...summary, key, findings: reply.text, changes, evidence }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  } catch (error) {
    rmSync(folder, { recursive: true, force: true });
    throw error;
  }
  // Only the host generates actionable cards. Worker prose does not authorize edits or a launch on this Mac.
  // The worker's file links point at the other Mac. Keep the filenames and point to the local copy below.
  const findings = reply.text.replace(/```[ \t]*hobkin[-\w]*/gi, '```text')
    .replace(/!?\[([^\[\]\n]+)\]\(file:\/\/[^)\n]*\)/gi, '$1');
  const details = `${mac.name} · ${homeScope ? workspace : revision.slice(0, 12)} · ${(durationMs / 1000).toFixed(2)} s · ${usage.total_tokens} tokens\n`
    + `${usage.input_tokens} input · ${usage.output_tokens} output · ${usage.cache_read_tokens} cached reads`;
  const countFiles = (n, kind) => `${n} ${kind} file${n === 1 ? '' : 's'}`;
  const source = homeScope ? 'No local project sent.' : `${countFiles(omitted, 'source')} withheld.`;
  const files = `${countFiles(changes.length, homeScope ? 'output' : 'changed')} for review, ${countFiles(evidence.length, 'media')}. ${source} No changes applied here.`;
  return { status: 'completed', cost: null, sessionId: reply.sessionId, nativeMac: { ...summary, folder },
    text: `${findings}\n\n${details}\n${files}\n\n${folder}` };
}
