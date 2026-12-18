import { join } from 'node:path';
import { atomicJson } from '../../config.mjs';
import { readOnce } from '../one-read.mjs';
import { paths, readKeptJson } from '../store.mjs';
import { readApprovals } from './catalog.mjs';

// Separate from test-file receipts. A property never satisfies a test, a model proof or a release check.
export const fullHead = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
export const directory = (root, slug) => join(paths(root, slug).directory, 'verification');
const file = (root, slug, head) => join(directory(root, slug), `${head}.json`);
const outcomes = new Set(['pending', 'running', 'passed', 'violated', 'interrupted', 'unavailable']);
export const validTrace = trace => Array.isArray(trace) && trace.length <= 256 && trace.every(step => typeof step === 'string' && step.length <= 512);
const valid = row => typeof row?.id === 'string' && typeof row.digest === 'string' && /^[a-f0-9]{64}$/.test(row.digest)
  && outcomes.has(row.state) && (row.state !== 'violated' || validTrace(row.trace));

export function writeVerification(root, slug, head, rows, scope = null) {
  if (!fullHead(head) || !rows.every(valid)) throw Error('Invalid verification checkpoint.');
  atomicJson(file(root, slug, head), { version: 1, head, scope, rows });
}

export function checkpoint(root, slug, head) {
  const record = fullHead(head) && readKeptJson(file(root, slug, head), null);
  if (record?.version !== 1 || record.head !== head || !Array.isArray(record.rows) || !record.rows.every(valid)) return { rows: [] };
  return record;
}

function observed(row, now) {
  if (row.state !== 'running') return row;
  try {
    if (!(Number.isInteger(row.pid) && row.pid > 0)) return { ...row, state: 'interrupted' };
    process.kill(row.pid, 0);
  } catch (error) {
    if (error.code !== 'EPERM') return { ...row, state: 'interrupted' };
  }
  // Observational only. Never interrupt or start a competing job because a slow machine crossed this mark.
  return now - row.startedAt > Math.max(30000, 3 * (row.estimateMs ?? 0)) ? { ...row, state: 'stalled' } : row;
}

export function inspectBatch({ root, slug, head, approvals = () => readApprovals(root, slug), now = Date.now }) {
  const { rows } = checkpoint(root, slug, head);
  if (!rows.length) return { head, rows: [] };
  const allowed = approvals();
  return { head, rows: rows.filter(row => allowed[row.id] === row.digest).map(row => observed(row, now())) };
}

/** Cheap and read-only: Review and YOLO never invoke the engine, read an adapter or receive its trace. */
export function readVerification(root, slug, head) {
  return inspectBatch({
    root,
    slug,
    head,
    approvals: () => readOnce(`verificationApprovals:${root}:${slug}`, () => readApprovals(root, slug)),
  }).rows.map(({ id, state, durationMs }) => ({ id, state, ...(durationMs == null ? {} : { durationMs }) }));
}
