import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { atomicJson } from './config.mjs';
import { WAITING } from './run-waits.mjs';

const validCost = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const KEY_CACHE_MAX = 8192;
const keyCache = new Map();
const keyFor = (harness, sessionId) => {
  const cacheable = (typeof harness === 'string' || harness == null)
    && (typeof sessionId === 'string' || sessionId == null);
  if (cacheable) {
    const cacheKey = `${typeof harness}:${String(harness)}\0${typeof sessionId}:${String(sessionId)}`;
    const cached = keyCache.get(cacheKey);
    if (cached !== undefined) return cached;
    const digest = createHash('sha256').update(JSON.stringify([harness, sessionId])).digest('hex');
    if (keyCache.size >= KEY_CACHE_MAX) keyCache.clear();
    keyCache.set(cacheKey, digest);
    return digest;
  }
  return createHash('sha256').update(JSON.stringify([harness, sessionId])).digest('hex');
};
const totalCost = segments => Object.values(segments).reduce((sum, segment) => sum + segment.usd, 0);

const parsedSignatures = new WeakMap();
function parsedSignatureOf(saved) {
  let entry = parsedSignatures.get(saved);
  if (entry && entry.signature === saved.signature) return entry;
  const parsed = JSON.parse(saved.signature);
  entry = { signature: saved.signature, parsed, canonical: JSON.stringify(parsed) === saved.signature };
  parsedSignatures.set(saved, entry);
  return entry;
}

function matchesJsonValue(parsed, candidate) {
  if (parsed === null) return candidate === null;
  const type = typeof parsed;
  if (type === 'string' || type === 'boolean') return candidate === parsed;
  if (type === 'number') return typeof candidate === 'number' && candidate === parsed;
  if (Array.isArray(parsed)) return false;
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate) || typeof candidate.toJSON === 'function') return false;
  const parsedKeys = Object.keys(parsed);
  let index = 0;
  for (const key of Object.keys(candidate)) {
    const value = candidate[key];
    if (value === undefined || typeof value === 'function' || typeof value === 'symbol') continue;
    if (index >= parsedKeys.length || parsedKeys[index] !== key) return false;
    if (!matchesJsonValue(parsed[key], value)) return false;
    index += 1;
  }
  return index === parsedKeys.length;
}

function receiptMatchesExisting(existing, receipt) {
  try {
    const entry = parsedSignatureOf(existing);
    if (entry.canonical && matchesJsonValue(entry.parsed, receipt)) return true;
  } catch {
    // Fall back to exact string comparison below.
  }
  return existing.signature === JSON.stringify(receipt);
}

function createDraft(data) {
  let next = null;
  let segmentsCloned = false;
  let receiptsCloned = false;
  const clonedSegments = new Set();
  const clonedReceipts = new Set();
  const ensureNext = () => {
    if (!next) next = { ...data };
    return next;
  };
  return {
    get dirty() { return next !== null; },
    get result() { return next ?? data; },
    segment(key) { return (next ?? data).segments[key]; },
    receipt(key) { return (next ?? data).receipts[key]; },
    setSegment(key, value) {
      const target = ensureNext();
      if (!segmentsCloned) { target.segments = { ...data.segments }; segmentsCloned = true; }
      target.segments[key] = value;
      clonedSegments.add(key);
    },
    mutateSegment(key) {
      const target = ensureNext();
      if (!segmentsCloned) { target.segments = { ...data.segments }; segmentsCloned = true; }
      if (!clonedSegments.has(key)) {
        target.segments[key] = { ...target.segments[key] };
        clonedSegments.add(key);
      }
      return target.segments[key];
    },
    setReceipt(key, value) {
      const target = ensureNext();
      if (!receiptsCloned) { target.receipts = { ...data.receipts }; receiptsCloned = true; }
      target.receipts[key] = value;
      clonedReceipts.add(key);
    },
    mutateReceipt(key) {
      const target = ensureNext();
      if (!receiptsCloned) { target.receipts = { ...data.receipts }; receiptsCloned = true; }
      if (!clonedReceipts.has(key)) {
        target.receipts[key] = { ...target.receipts[key] };
        clonedReceipts.add(key);
      }
      return target.receipts[key];
    },
    setField(key, value) {
      const current = next ?? data;
      if (Object.hasOwn(current, key) && current[key] === value) return;
      ensureNext()[key] = value;
    },
  };
}

const validTokens = value => Number.isSafeInteger(value) && value >= 0;

function dispatchMetric(run) {
  const metric = run.result?.performance;
  const sessionId = run.result?.sessionId ?? run.sessionId;
  if (!run.wait && sessionId && metric?.sessionId === sessionId && metric.runId === (run.harnessId ?? run.id)
    && !metric.incomplete) return metric;
}

/** Fresh input, cache writes and output. Cache reads are counted separately. */
export function runTokenCount(run) {
  const result = run.result;
  if (result?.noModel === true) return 0;
  const metric = dispatchMetric(run);
  const fields = [metric?.input, metric?.cacheWrite, metric?.output];
  if (fields.every(field => field?.state === 'complete' && validTokens(field.value))) return fields.reduce((sum, field) => sum + field.value, 0);
  if (result?.freshSession === true && result.sessionId && validTokens(result.tokens)) return result.tokens;
}

/** A finished run's own estimate, never the running total of a resumed session. */
export function runEstimate(run) {
  const { result, cost } = run;
  if (result?.noModel === true) return 0;
  const sessionId = result?.sessionId ?? run.sessionId;
  const metric = dispatchMetric(run);
  if (metric?.estimatedUsd?.state === 'complete' && validCost(metric.estimatedUsd.value)) return metric.estimatedUsd.value;
  if (validCost(cost?.usd) && (!cost.cumulative || (result?.freshSession === true && sessionId && cost.sessionId === sessionId))) return cost.usd;
  return undefined;
}

function hasLegacyNotRunReport(result) {
  return result?.status === 'incomplete'
    && result.outcome === 'not_run'
    && typeof result.text === 'string'
    && Array.isArray(result.checks)
    && result.checks.length > 0
    && result.checks.length <= 30
    && result.checks.every(check => check
      && typeof check.source === 'string'
      && check.source.trim()
      && check.outcome === 'not_run'
      && typeof check.detail === 'string'
      && check.detail.trim())
    && result.error === undefined
    && result.rawText === undefined;
}

function setBaseline(draft, harness, sessionId, usd) {
  if (!['pi', 'claude', 'antigravity'].includes(harness) || typeof sessionId !== 'string' || !sessionId) throw Error('Invalid accounting identity.');
  const key = keyFor(harness, sessionId);
  const baseline = validCost(usd) ? usd : null;
  const existing = draft.segment(key);
  if (existing) {
    if (existing.baseline !== baseline) throw Error('A session baseline cannot change after accounting begins.');
    return;
  }
  draft.setSegment(key, { harness, sessionId, baseline, last: baseline, usd: 0 });
}

function addReceipt(draft, receipt, executionCompleted = false) {
  if (typeof receipt.id !== 'string' || !receipt.id) throw Error('A cost receipt needs a stable ID.');
  const key = keyFor('receipt', receipt.id);
  const existing = draft.receipt(key);
  if (existing) {
    if (!receiptMatchesExisting(existing, receipt)) throw Error('A conflicting cost receipt cannot replace a saved observation.');
    if (existing.reason === 'incomplete_coverage'
      && receipt.status === 'incomplete'
      && executionCompleted) {
      draft.mutateReceipt(key).reason = null;
    }
    return;
  }
  const signature = JSON.stringify(receipt);
  const { harness, sessionId, cost } = receipt;
  let reason = null;
  let delta = 0;
  const segmentKey = keyFor(harness, sessionId);
  if (!['pi', 'claude', 'antigravity'].includes(harness)
    || typeof sessionId !== 'string'
    || !sessionId
    || !validCost(cost?.usd)
    || !cost.cumulative
    || cost.kind !== 'estimate'
    || cost.sessionId !== sessionId) {
    reason = 'missing_or_mismatched_cost';
  } else {
    if (!draft.segment(segmentKey)) setBaseline(draft, harness, sessionId, receipt.freshSession === true ? 0 : null);
    const segment = draft.segment(segmentKey);
    if (segment.last === null) reason = 'unknown_session_baseline';
    else if (cost.usd < segment.last) reason = 'cumulative_cost_decreased';
    else {
      delta = cost.usd - segment.last;
      const target = draft.mutateSegment(segmentKey);
      target.usd += delta;
      target.last = cost.usd;
    }
  }
  if (receipt.status === 'interrupted'
    || (receipt.status === 'incomplete' && !executionCompleted)) reason ??= 'incomplete_coverage';
  const entry = { id: receipt.id, signature, delta, reason };
  draft.setReceipt(key, entry);
  try {
    const parsed = JSON.parse(signature);
    parsedSignatures.set(entry, { signature, parsed, canonical: true });
  } catch { /* ignore */ }
}

function receiptFromRun(run) {
  const cost = run.result?.cost ?? run.cost ?? null;
  const executionCompleted = run.result?.executionCompleted === true
    || hasLegacyNotRunReport(run.result);
  return {
    receipt: {
      id: run.id,
      harness: run.harness,
      sessionId: run.result?.sessionId ?? run.sessionId ?? cost?.sessionId ?? null,
      status: run.status,
      freshSession: run.result?.freshSession === true,
      cost,
    },
    executionCompleted,
  };
}

/** Single-writer projection of persisted final receipts, never of streaming token events. */
export class UsageLedger {
  static read(root) {
    const file = join(root, 'runtime', 'usage.json');
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat || (stat.isSymbolicLink() && !existsSync(file))) return null;
    if (!stat.isFile() || stat.size > 16777216) throw Error('Usage ledger must be a bounded regular file.');
    const data = JSON.parse(readFileSync(file, 'utf8'));
    if (data.version !== 1 || !data.segments || !data.receipts) throw Error('Usage ledger schema or initialization epoch changed.');
    return Object.assign(new UsageLedger(), { file, data });
  }

  static open(root, initializedAt) {
    if (!Number.isFinite(Date.parse(initializedAt))) throw Error('Invalid accounting epoch.');
    const saved = UsageLedger.read(root);
    if (saved && saved.data.initializedAt !== initializedAt) throw Error('Usage ledger schema or initialization epoch changed.');
    return saved ?? Object.assign(new UsageLedger(), { file: join(root, 'runtime', 'usage.json'),
      data: { version: 1, initializedAt, segments: {}, receipts: {}, pending: 0 } });
  }

  // A cumulative counter can be subtracted only when both observations belong
  // to consecutive turns of the same session.
  legacyTokens(run, finishes) {
    if (!validTokens(run.tokens)) return undefined;
    const receiptFor = id => {
      const saved = this.data.receipts[keyFor('receipt', id)];
      return saved && parsedSignatureOf(saved).parsed;
    };
    const receipt = receiptFor(run.id);
    if (receipt?.harness !== 'pi' || !receipt.sessionId) return undefined;
    if (receipt.freshSession === true) return run.tokens;
    const turn = /^(hobkin:[^:]+:)(\d+)$/.exec(run.id);
    if (!turn) return undefined;
    const previous = finishes.get(turn[1] + (Number(turn[2]) - 1));
    if (!previous || previous.tokenBasis || !validTokens(previous.tokens) || previous.tokens > run.tokens) return undefined;
    const baseline = receiptFor(previous.id);
    if (baseline?.harness === receipt.harness && baseline.sessionId === receipt.sessionId) return run.tokens - previous.tokens;
  }

  runCost(id) {
    const receipt = this.data.receipts[keyFor('receipt', id)];
    if (!validCost(receipt?.delta)) return null;
    if (receipt.reason === null) return { usd: receipt.delta, partial: false };
    // Interrupted runs can still have a valid measured delta up to their last observation.
    if (receipt.reason === 'incomplete_coverage') return { usd: receipt.delta, partial: true };
    return null;
  }

  commit(update) {
    const draft = createDraft(this.data);
    update(draft);
    if (!draft.dirty) return;
    const next = draft.result;
    atomicJson(this.file, next);
    this.data = next;
  }

  baseline(harness, sessionId, usd) {
    this.commit(draft => setBaseline(draft, harness, sessionId, usd));
  }

  resetEstimate() {
    this.commit(draft => { draft.setField('estimateBaselineUsd', totalCost(draft.result.segments)); });
    return this.snapshot();
  }

  record(receipt) {
    this.commit(draft => addReceipt(draft, receipt));
  }

  sync(state) {
    this.commit(draft => {
      if (state.main) setBaseline(draft, 'pi', state.main.sessionId, state.main.baseline?.usd);
      for (const [sessionId, observation] of Object.entries(state.sessionBaselines ?? {})) {
        setBaseline(draft, 'pi', sessionId, observation.baseline?.usd);
      }
      const rawRuns = Object.values(state.runs);
      // A run that waits has not ended, and its cost so far would be a receipt its end could not replace (053-run-waits).
      const open = run => run.status === 'running' || run.status === WAITING;
      let pending = 0;
      let needsSortedPass = false;
      for (const run of rawRuns) {
        if (open(run)) { pending += 1; continue; }
        if (run.imported || run.result?.noModel === true) continue;
        if (typeof run.id !== 'string' || !run.id || !draft.receipt(keyFor('receipt', run.id))) {
          needsSortedPass = true;
          break;
        }
      }
      if (!needsSortedPass) {
        draft.setField('pending', pending);
        try {
          for (const run of rawRuns) {
            if (open(run) || run.imported || run.result?.noModel === true) continue;
            const { receipt, executionCompleted } = receiptFromRun(run);
            addReceipt(draft, receipt, executionCompleted);
          }
          return;
        } catch {
          // Fall through to canonical sorted order so error precedence matches sorted execution.
          needsSortedPass = true;
        }
      }
      const runs = rawRuns.toSorted((a, b) =>
        (a.finishedAt ?? '').localeCompare(b.finishedAt ?? '') || a.id.localeCompare(b.id));
      let sortedPending = 0;
      for (const run of runs) if (open(run)) sortedPending += 1;
      draft.setField('pending', sortedPending);
      for (const run of runs) {
        if (open(run) || run.imported || run.result?.noModel === true) continue;
        const { receipt, executionCompleted } = receiptFromRun(run);
        addReceipt(draft, receipt, executionCompleted);
      }
    });
    return this.snapshot();
  }

  snapshot() {
    if (this._snapshotData === this.data) {
      return { ...this._snapshotValue, issues: { ...this._snapshotValue.issues } };
    }
    const issues = {};
    for (const receipt of Object.values(this.data.receipts)) {
      if (!receipt.reason) continue;
      const reason = receipt.reason === 'unknown_session_baseline' ? 'missing_session_baseline'
        : receipt.reason === 'incomplete_coverage' ? 'missing_final_receipt' : receipt.reason;
      issues[reason] = (issues[reason] ?? 0) + 1;
    }
    const coverage = Object.entries(issues).map(([reason, count]) => `${count} ${reason.replaceAll('_', ' ')}`);
    const value = {
      usd: Math.max(0, totalCost(this.data.segments) - (this.data.estimateBaselineUsd ?? 0)),
      initializedAt: this.data.initializedAt,
      issues,
      pending: this.data.pending,
      kind: 'estimate',
      coverage: `${coverage.join(', ') || 'recorded receipts'}${this.data.pending ? `, ${this.data.pending} pending` : ''}; not an invoice or subscription bill`,
    };
    this._snapshotData = this.data;
    this._snapshotValue = value;
    return { ...value, issues: { ...issues } };
  }
}
