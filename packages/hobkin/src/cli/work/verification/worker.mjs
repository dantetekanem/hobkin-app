import { lstatSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { atomicJson } from '../../config.mjs';
import { readKeptJson } from '../store.mjs';
import { readApprovals } from './catalog.mjs';
import { checkpoint, directory, inspectBatch, validTrace, writeVerification } from './evidence.mjs';
import { estimate, planBatch, PLAN_MS, summarize } from './planner.mjs';
import { DEFAULT_SANDBOX_TIMEOUT_MS } from './sandbox.mjs';

export { inspectBatch };

// One worker across all projects, the CLI and the owner. A slow check never loses its lock to a timer.
// The OS releases the transaction on process death. Checkpoints live separately and survive it.
async function exclusively(root, run) {
  const work = join(root, 'work');
  mkdirSync(work, { recursive: true, mode: 0o700 });
  const file = join(work, 'verification-lock.sqlite');
  const existing = lstatSync(file, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) throw Error('Invalid verification lock.');
  const db = new DatabaseSync(file);
  try {
    try { db.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE'); }
    catch (error) {
      if ([5, 6].includes(error.errcode) || error.code === 'SQLITE_BUSY') return { busy: true };
      throw error;
    }
    return await run();
  } finally { db.close(); }
}

const timingsPath = (root, slug) => join(directory(root, slug), 'timings.json');
const timings = (root, slug) => readKeptJson(timingsPath(root, slug), null) ?? { estimates: {}, samples: [] };
export const performanceOf = (root, slug) => summarize(timings(root, slug).samples.map(row => row.ms));
const conclusive = state => state === 'passed' || state === 'violated';

// Local history is advisory, never evidence. Measure the entire change, including prior slices after a yield.
function learn(root, slug, head, rows, completed) {
  const data = timings(root, slug);
  for (const { digest, durationMs } of completed) {
    const old = data.estimates[digest] ?? durationMs;
    data.estimates[digest] = Math.max(1, Math.round((old + durationMs) / 2));
  }
  if (rows.length && rows.every(row => conclusive(row.state))) {
    data.samples = [...data.samples.filter(row => row.head !== head).slice(-99), {
      head, ms: rows.reduce((sum, row) => sum + row.durationMs, 0),
    }];
  }
  atomicJson(timingsPath(root, slug), data);
}

const execute = async ({ signal, ...args }) => (await import('./engine.mjs')).runProperty(args, { ...(signal ? { signal } : {}) });
const interrupted = { state: 'interrupted', reason: 'No verified outcome. Retry this rule explicitly.' };

async function runOne({ repo, head, check = execute, signal, timeoutMs = DEFAULT_SANDBOX_TIMEOUT_MS }, rule, replay) {
  if (signal?.aborted) return { state: 'interrupted', reason: 'Property check interrupted.' };
  const effectiveTimeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : DEFAULT_SANDBOX_TIMEOUT_MS;
  const controller = new AbortController();
  const onCallerAbort = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', onCallerAbort, { once: true });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new Error(`Property check timed out after ${effectiveTimeoutMs}ms.`));
  }, effectiveTimeoutMs);
  timer.unref?.();
  try {
    // Only runBatch and replayFinding call this, after rechecking the exact local approval.
    const browserConsent = rule.engine === 'bombadil' ? { granted: true, ruleId: rule.id, digest: rule.digest } : undefined;
    const result = await check({ repo, head, rule, replay, browserConsent, signal: controller.signal, timeoutMs: effectiveTimeoutMs });
    if (timedOut) return { state: 'interrupted', reason: `Property check timed out after ${effectiveTimeoutMs}ms.` };
    if (signal?.aborted) return { state: 'interrupted', reason: 'Property check interrupted.' };
    const { state, trace, cases, reason } = result;
    if (state === 'violated' && validTrace(trace)) return { state, trace };
    if (state === 'passed') return { state, ...(Number.isSafeInteger(cases) ? { cases } : {}) };
    if (state === 'interrupted' || state === 'unavailable') return { state, reason: reason?.slice(0, 300) };
  } catch {
    if (timedOut) return { state: 'interrupted', reason: `Property check timed out after ${effectiveTimeoutMs}ms.` };
    if (signal?.aborted) return { state: 'interrupted', reason: 'Property check interrupted.' };
    /* A runner error is not a counterexample. Never persist arbitrary stderr. */
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onCallerAbort);
  }
  return interrupted;
}

export function runBatch(options) {
  const { root, slug, head, rules, now = Date.now, idle = () => true, retry = false, scope, signal,
    approvals = () => readApprovals(root, slug) } = options;
  if (signal?.aborted) return Promise.resolve({ ...inspectBatch(options), started: 0 });
  return exclusively(root, async () => {
    const clock = options.now ?? (() => performance.now());
    const allowed = approvals();
    const { rows } = checkpoint(root, slug, head);
    const queue = [];
    for (const rule of rules) {
      if (!rule.engine || allowed[rule.id] !== rule.digest) continue;
      const index = rows.findIndex(row => row.id === rule.id);
      const prior = rows[index];
      if (prior?.digest === rule.digest && (conclusive(prior.state) || (!retry && ['unavailable', 'interrupted'].includes(prior.state)))) continue;
      // A persisted 'running' row under our exclusive lock belonged to a previous owner.
      const pending = { id: rule.id, digest: rule.digest, state: 'pending' };
      if (index < 0) rows.push(pending);
      else rows[index] = pending;
      queue.push(rule);
    }
    const { estimates } = timings(root, slug);
    // Carry the cost across visits and restarts; time waiting for Work to be idle does not count.
    const used = rows.reduce((ms, row) => ms + (row.durationMs ?? 0), 0);
    const manual = options.explicitRule && rules.length === 1 && rules[0].id === options.explicitRule;
    let remaining = manual ? Infinity : Math.max(0, PLAN_MS - used);
    const batch = planBatch(queue, estimates, remaining);
    const save = () => {
      for (const rule of queue) {
        const row = rows.find(item => item.id === rule.id);
        if (row.state !== 'pending' || estimate(rule, estimates) <= remaining) continue;
        row.manual = true;
        row.reason = 'Above the remaining planning ceiling for this change. Request this rule by name.';
      }
      writeVerification(root, slug, head, rows, scope);
    };
    save();
    let started = 0;
    const completed = [];
    for (const rule of batch) {
      if (signal?.aborted || !idle() || rule.estimateMs > remaining) break;
      if (approvals()[rule.id] !== rule.digest) continue;
      const index = rows.findIndex(row => row.id === rule.id);
      const identity = { id: rule.id, digest: rule.digest };
      const start = clock();
      rows[index] = { ...identity, state: 'running', startedAt: now(), pid: process.pid, estimateMs: rule.estimateMs };
      save();
      started++;
      const outcome = await runOne(options, rule);
      const durationMs = Math.max(0, Math.ceil(clock() - start));
      remaining -= durationMs;
      rows[index] = { ...identity, ...outcome, durationMs };
      save();
      if (conclusive(outcome.state)) completed.push(rows[index]);
    }
    if (completed.length) learn(root, slug, head, rows, completed);
    return { ...inspectBatch(options), started };
  });
}

/** Replay is an observation, never an amendment of the original finding. */
export function replayFinding(options) {
  return exclusively(options.root, async () => {
    const { id, head, rules } = options;
    const finding = inspectBatch(options).rows.find(row => row.id === id && row.state === 'violated');
    const rule = rules.find(row => row.id === id && row.digest === finding?.digest);
    if (!finding || !rule) throw Error('There is no approved counterexample at that revision.');
    const result = await runOne(options, rule, finding.trace);
    return { id, head, result, reproduced: result.state === 'violated' && JSON.stringify(result.trace) === JSON.stringify(finding.trace) };
  });
}
