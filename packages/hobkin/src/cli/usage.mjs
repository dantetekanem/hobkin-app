import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { atomicJson } from './config.mjs';
import { WAITING } from './run-waits.mjs';

const validCost = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const keyFor = (harness, sessionId) => createHash('sha256').update(JSON.stringify([harness, sessionId])).digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));
const totalCost = segments => Object.values(segments).reduce((sum, segment) => sum + segment.usd, 0);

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

function setBaseline(data, harness, sessionId, usd) {
  if (!['pi', 'claude', 'antigravity'].includes(harness) || typeof sessionId !== 'string' || !sessionId) throw Error('Invalid accounting identity.');
  const key = keyFor(harness, sessionId);
  const baseline = validCost(usd) ? usd : null;
  if (data.segments[key]) {
    if (data.segments[key].baseline !== baseline) throw Error('A session baseline cannot change after accounting begins.');
    return;
  }
  data.segments[key] = { harness, sessionId, baseline, last: baseline, usd: 0 };
}

function addReceipt(data, receipt, executionCompleted = false) {
  if (typeof receipt.id !== 'string' || !receipt.id) throw Error('A cost receipt needs a stable ID.');
  const key = keyFor('receipt', receipt.id);
  const signature = JSON.stringify(receipt);
  const existing = data.receipts[key];
  if (existing) {
    if (existing.signature !== signature) throw Error('A conflicting cost receipt cannot replace a saved observation.');
    if (existing.reason === 'incomplete_coverage'
      && receipt.status === 'incomplete'
      && executionCompleted) {
      existing.reason = null;
    }
    return;
  }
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
    if (!data.segments[segmentKey]) setBaseline(data, harness, sessionId, receipt.freshSession === true ? 0 : null);
    const segment = data.segments[segmentKey];
    if (segment.last === null) reason = 'unknown_session_baseline';
    else if (cost.usd < segment.last) reason = 'cumulative_cost_decreased';
    else {
      delta = cost.usd - segment.last;
      segment.usd += delta;
      segment.last = cost.usd;
    }
  }
  if (receipt.status === 'interrupted'
    || (receipt.status === 'incomplete' && !executionCompleted)) reason ??= 'incomplete_coverage';
  data.receipts[key] = { id: receipt.id, signature, delta, reason };
}

/** Single-writer projection of persisted final receipts, never of streaming token events. */
export class UsageLedger {
  static read(root) {
    const file = join(root, 'runtime', 'usage.json');
    if (!existsSync(file)) return null;
    const stat = lstatSync(file);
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
      return saved && JSON.parse(saved.signature);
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
    const next = clone(this.data);
    update(next);
    if (JSON.stringify(next) === JSON.stringify(this.data)) return;
    atomicJson(this.file, next);
    this.data = next;
  }

  baseline(harness, sessionId, usd) {
    this.commit(data => setBaseline(data, harness, sessionId, usd));
  }

  resetEstimate() {
    this.commit(data => { data.estimateBaselineUsd = totalCost(data.segments); });
    return this.snapshot();
  }

  record(receipt) {
    this.commit(data => addReceipt(data, receipt));
  }

  sync(state) {
    this.commit(data => {
      if (state.main) setBaseline(data, 'pi', state.main.sessionId, state.main.baseline?.usd);
      for (const [sessionId, observation] of Object.entries(state.sessionBaselines ?? {})) {
        setBaseline(data, 'pi', sessionId, observation.baseline?.usd);
      }
      const runs = Object.values(state.runs).sort((a, b) =>
        (a.finishedAt ?? '').localeCompare(b.finishedAt ?? '') || a.id.localeCompare(b.id));
      // A run that waits has not ended, and its cost so far would be a receipt its end could not replace (053-run-waits).
      const open = run => run.status === 'running' || run.status === WAITING;
      data.pending = runs.filter(open).length;
      for (const run of runs) {
        if (open(run) || run.imported || run.result?.noModel === true) continue;
        const cost = run.result?.cost ?? run.cost ?? null;
        const executionCompleted = run.result?.executionCompleted === true
          || hasLegacyNotRunReport(run.result);
        addReceipt(data, {
          id: run.id,
          harness: run.harness,
          sessionId: run.result?.sessionId ?? run.sessionId ?? cost?.sessionId ?? null,
          status: run.status,
          freshSession: run.result?.freshSession === true,
          cost,
        }, executionCompleted);
      }
    });
    return this.snapshot();
  }

  snapshot() {
    const issues = {};
    for (const receipt of Object.values(this.data.receipts)) {
      if (!receipt.reason) continue;
      const reason = receipt.reason === 'unknown_session_baseline' ? 'missing_session_baseline'
        : receipt.reason === 'incomplete_coverage' ? 'missing_final_receipt' : receipt.reason;
      issues[reason] = (issues[reason] ?? 0) + 1;
    }
    const coverage = Object.entries(issues).map(([reason, count]) => `${count} ${reason.replaceAll('_', ' ')}`);
    return {
      usd: Math.max(0, totalCost(this.data.segments) - (this.data.estimateBaselineUsd ?? 0)),
      initializedAt: this.data.initializedAt,
      issues,
      pending: this.data.pending,
      kind: 'estimate',
      coverage: `${coverage.join(', ') || 'recorded receipts'}${this.data.pending ? `, ${this.data.pending} pending` : ''}; not an invoice or subscription bill`,
    };
  }
}
