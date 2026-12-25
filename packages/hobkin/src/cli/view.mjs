import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJson, loadConfig, readPersona } from './config.mjs';
import { resolveDataRoot } from './migration/admission.mjs';
import { loadSchedules } from './schedules.mjs';
import { loadImportedHistory } from './history.mjs';
import { UsageLedger } from './usage.mjs';
import { deletedReportIds, readReport } from './reports.mjs';
import { memoryBytes } from './memory.mjs';
import { readActionDecisions } from './pending-read.mjs';
import { callName, readProfile } from './profile.mjs';
import { workStatus } from './work/commands.mjs';
import { PERFORMANCE_TAIL_BYTES, recentPerformanceEvents } from './events.mjs';
import { safeTurnFacts } from './turn-metrics.mjs';

const metricId = value => typeof value === 'string' && /^[a-zA-Z0-9._:-]{1,200}$/.test(value);
const metricNumber = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const metricTime = value => typeof value === 'string' && value.length <= 64 && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const metricFields = ['input', 'output', 'cacheRead', 'cacheWrite', 'estimatedUsd', 'responseDurationMs'];
export const safePerformance = (facts, runId, sessionId) => {
  if (facts?.schemaVersion !== 1 || facts.runId !== runId || facts.sessionId !== sessionId || !metricId(sessionId)) return null;
  const result = { schemaVersion: 1, runId, sessionId, responses: metricNumber(facts.responses) ? facts.responses : null,
    incomplete: facts.incomplete !== false,
    firstObservedOutputMs: metricNumber(facts.firstObservedOutputMs) ? facts.firstObservedOutputMs : null,
    dispatchElapsedMs: metricNumber(facts.dispatchElapsedMs) ? facts.dispatchElapsedMs : null,
    ...safeTurnFacts(facts) };
  for (const field of metricFields) {
    const scalar = facts[field];
    result[field] = metricNumber(scalar?.value) && ['complete', 'partial'].includes(scalar.state)
      ? { value: scalar.value, state: scalar.state } : { value: null, state: 'unavailable' };
  }
  return result;
};

const helperStatuses = ['queued', 'running', 'cancelling', 'unknown', 'completed', 'failed', 'cancelled'];
const terminalHelper = status => ['completed', 'failed', 'cancelled'].includes(status);
function projectHelpers(rootId, live, events, saved) {
  const candidates = new Map();
  for (const [source, rows] of [['live', live], ['event', events], ['saved', saved]]) {
    for (const row of Array.isArray(rows) ? rows : []) {
      if (!row || !metricId(row.id) || row.id === rootId || row.rootId !== rootId || !metricId(row.parentId)
        || !Number.isInteger(row.depth) || row.depth < 1 || row.depth > 3 || !helperStatuses.includes(row.status)) continue;
      const sessionId = row.sessionId === undefined ? row.performance?.sessionId ?? null : row.sessionId;
      if (sessionId !== null && !metricId(sessionId)) continue;
      const performance = safePerformance(row.performance, row.id, sessionId);
      if (row.performance != null && !performance) continue;
      if (!candidates.has(row.id)) {
        candidates.set(row.id, {
          id: row.id,
          parentId: row.parentId,
          rootId,
          depth: row.depth,
          sessionId,
          status: source === 'saved' && !terminalHelper(row.status) ? 'unknown' : row.status,
          source,
          performance,
        });
      }
    }
  }
  const hasAncestry = row => row.depth === 1 ? row.parentId === rootId
    : candidates.get(row.parentId)?.depth === row.depth - 1 && hasAncestry(candidates.get(row.parentId));
  const retained = [];
  const retainedIds = new Set();
  for (const row of [...candidates.values()].sort((a, b) => a.depth - b.depth)) {
    if (hasAncestry(row) && (row.depth === 1 || retainedIds.has(row.parentId))) {
      retained.push(row);
      retainedIds.add(row.id);
    }
    if (retained.length === 32) break;
  }
  return retained;
}

/** Own-session measurements only. Observer delay is not provider-wire TTFT; USD remains an estimate. */
export function projectPerformance(root, runs, { connection = 'connected', asOf = null, liveHelpers = [], savedTelemetry = null } = {}) {
  const tail = recentPerformanceEvents(root);
  const events = new Map(tail.events.map(event => [JSON.stringify([event.runId, event.sessionId]), event]));
  const parents = runs.filter(run => metricId(run.id) && !run.parentRunId);
  const selected = [...parents.filter(run => run.status === 'running'), ...parents.filter(run => run.status !== 'running')].slice(0, 100);
  const savedByKey = new Map();
  if (Array.isArray(savedTelemetry?.runs)) {
    const limit = Math.min(savedTelemetry.runs.length, 100);
    for (let i = 0; i < limit; i += 1) {
      const row = savedTelemetry.runs[i];
      if (!row) continue;
      const key = JSON.stringify([row.runId, row.sessionId]);
      if (!savedByKey.has(key)) savedByKey.set(key, row);
    }
  }
  const liveByRoot = new Map();
  if (connection !== 'offline' && Array.isArray(liveHelpers)) {
    for (const row of liveHelpers) {
      if (!row?.rootId) continue;
      let group = liveByRoot.get(row.rootId);
      if (!group) { group = []; liveByRoot.set(row.rootId, group); }
      group.push(row);
    }
  }
  let helperEventsByRoot;
  const helperEventsFor = rootId => {
    if (!helperEventsByRoot) {
      helperEventsByRoot = new Map();
      for (const item of tail.events) {
        if (item.ownedHelper?.id !== item.runId || !terminalHelper(item.ownedHelper.status)) continue;
        const helper = { ...item.ownedHelper, sessionId: item.sessionId, performance: item.schemaVersion === 1 ? item : null };
        if (!helper.rootId) continue;
        let group = helperEventsByRoot.get(helper.rootId);
        if (!group) { group = []; helperEventsByRoot.set(helper.rootId, group); }
        group.push(helper);
      }
    }
    return helperEventsByRoot.get(rootId) ?? [];
  };
  return { schemaVersion: 1, connection, stale: connection !== 'connected', asOf: metricTime(asOf),
    scope: 'own-parent-and-helpers', helpers: 'owned',
    retention: { maxRuns: 100, maxHelpersPerRun: 32, maxEventKeys: 100, eventMonthFiles: 2, eventTailBytesPerFile: PERFORMANCE_TAIL_BYTES,
      eventReadState: tail.state, eventTailTruncated: tail.truncated, history: 'bounded' },
    runs: selected.map(run => {
      const sessionId = run.result?.sessionId ?? run.sessionId ?? run.performance?.sessionId ?? run.result?.performance?.sessionId ?? null;
      const metricRunId = run.harnessId ?? run.id;
      const validIdentity = metricId(metricRunId) && (run.result?.id === undefined || run.result.id === metricRunId);
      const receipt = validIdentity
        ? safePerformance(run.performance, metricRunId, sessionId) ?? safePerformance(run.result?.performance, metricRunId, sessionId)
        : null;
      const matchingEvent = events.get(JSON.stringify([metricRunId, sessionId]));
      const event = validIdentity && !matchingEvent?.ownedHelper ? safePerformance(matchingEvent, metricRunId, sessionId) : null;
      const previous = savedByKey.get(JSON.stringify([run.id, sessionId])) ?? null;
      return { runId: run.id, sessionId: metricId(sessionId) ? sessionId : null,
        kind: ['main', 'background'].includes(run.kind) ? run.kind : 'unknown',
        status: ['running', 'completed', 'failed', 'interrupted', 'no_change', 'incomplete'].includes(run.status) ? run.status : 'unknown',
        startedAt: metricTime(run.startedAt), finishedAt: metricTime(run.finishedAt),
        source: receipt ? (connection === 'offline' ? 'saved' : 'receipt') : event ? 'event' : 'unavailable', performance: receipt ?? event,
        helpers: projectHelpers(run.id, connection === 'offline' ? [] : (liveByRoot.get(run.id) ?? []), helperEventsFor(run.id), previous?.helpers),
      };
    }),
  };
}

const presentationPath = requestedRoot => join(resolveDataRoot(requestedRoot), 'runtime', 'presentation.json');
const normalizeMessageIds = value => {
  if (!Array.isArray(value) || value.length > 100000
    || value.some(id => typeof id !== 'string' || !id || id.length > 256)) {
    throw Error('Saved presentation state has invalid message IDs.');
  }
  return [...new Set(value)];
};
const normalizeClearedAt = value => {
  if (value === undefined) return undefined;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw Error('Invalid saved presentation state.');
    return new Date(value).toISOString();
  }
  if (typeof value !== 'string' || !value || value.length > 64 || !Number.isFinite(Date.parse(value))) {
    throw Error('Invalid saved presentation state.');
  }
  return value;
};
const laterTimestamp = (left, right) => {
  if (!left) return right;
  if (!right) return left;
  return Date.parse(right) >= Date.parse(left) ? right : left;
};

export function readPresentationState(requestedRoot) {
  const file = presentationPath(requestedRoot);
  if (!existsSync(file)) return { version: 1, hiddenMessageIds: [] };
  const stat = lstatSync(file);
  if (!stat.isFile() || (stat.mode & 0o077) || stat.size > 1048576) {
    throw Error('Saved presentation state must be a private bounded regular file.');
  }
  let saved;
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    throw Error('Invalid saved presentation state.');
  }
  if (saved?.version !== 1) throw Error('Unsupported saved presentation state.');
  const clearedAt = normalizeClearedAt(saved.clearedAt);
  return { version: 1, hiddenMessageIds: normalizeMessageIds(saved.hiddenMessageIds), ...(clearedAt ? { clearedAt } : {}) };
}

export function savePresentationState(requestedRoot, messageIds, options = {}) {
  if (!Array.isArray(messageIds)) throw Error('Presentation clear state requires message IDs.');
  const root = resolveDataRoot(requestedRoot);
  const previous = readPresentationState(root);
  const hiddenMessageIds = normalizeMessageIds([...previous.hiddenMessageIds, ...messageIds]);
  const clearedAt = laterTimestamp(previous.clearedAt, normalizeClearedAt(options?.clearedAt));
  const saved = { version: 1, hiddenMessageIds, ...(clearedAt ? { clearedAt } : {}) };
  if (Buffer.byteLength(`${JSON.stringify(saved, null, 2)}\n`) > 1048576) {
    throw Error('Saved presentation state exceeds its byte limit.');
  }
  atomicJson(join(root, 'runtime', 'presentation.json'), saved);
  return saved;
}

function savedDashboard(root) {
  const file = join(root, 'runtime/view.json');
  if (!existsSync(file)) return {};
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.size > 16777216) throw Error('Saved dashboard must be a bounded regular file.');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  if (saved.version !== 1) throw Error('Unsupported saved dashboard.');
  return saved;
}

function reportInventory(root, saved, history, withBodies = false) {
  const deleted = deletedReportIds(root);
  const unique = new Map();
  for (const report of saved.reports ?? []) {
    if (report.id !== 'patterns-offer' && !deleted.has(report.id)) unique.set(report.id, report);
  }
  for (const report of history.reports) {
    if (report.id !== 'patterns-offer' && !deleted.has(report.id)) unique.set(report.id, report);
  }
  const dated = [];
  for (const report of unique.values()) {
    const resolved = withBodies ? { ...report, body: readReport(root, report.id, report.body) } : report;
    dated.push([resolved, Date.parse(resolved.at)]);
  }
  dated.sort((a, b) => b[1] - a[1]);
  return dated.map(entry => entry[0]);
}

/** The retained conversation for digest lookup, excluding presentation-cleared messages. Keep other roles for duplicate identity checks. */
export function readLocalDigestMessages(requestedRoot) {
  const root = resolveDataRoot(requestedRoot);
  loadConfig(root);
  const hidden = new Set(readPresentationState(root).hiddenMessageIds);
  const messages = savedDashboard(root).messages;
  return Array.isArray(messages) ? messages.filter(row => row && !hidden.has(row.id)) : [];
}

/** The same visible report IDs as the local view, without opening each report's private Markdown file. */
export function readLocalReportInventory(requestedRoot) {
  const root = resolveDataRoot(requestedRoot);
  loadConfig(root);
  return reportInventory(root, savedDashboard(root), loadImportedHistory(root, { fullReports: true }));
}

/** Finite, read-only snapshot. A saved run is not evidence of a live process. */
export function readLocalView(requestedRoot) {
  const root = resolveDataRoot(requestedRoot);
  const config = loadConfig(root);
  const loaded = loadSchedules(root);
  const history = loadImportedHistory(root);
  const saved = savedDashboard(root);
  const reports = reportInventory(root, saved, history, true);
  const presentation = readPresentationState(root);
  const performanceRuns = Array.isArray(saved.telemetry?.runs) ? saved.telemetry.runs : saved.runs ?? [];
  const savedRunsById = new Map();
  for (const metadata of saved.runs ?? []) {
    if (!savedRunsById.has(metadata.id)) savedRunsById.set(metadata.id, metadata);
  }
  return {
    ...saved,
    // Current saved selection overrides the cached dashboard, not any running turn.
    persona: readPersona(root),
    config,
    ...loaded,
    history,
    reports,
    presentation,
    messages: saved.messages ?? [],
    runs: saved.runs ?? [],
    connection: 'offline',
    telemetry: projectPerformance(root, performanceRuns.slice(0, 100).filter(run => run && typeof run === 'object')
      .map(run => ({ ...savedRunsById.get(run.runId ?? run.id),
        ...run, id: run.runId ?? run.id, status: run.status ?? run.state })),
    { connection: 'offline', asOf: saved.savedAt, savedTelemetry: saved.telemetry }),
    usage: UsageLedger.open(root, config.initializedAt).snapshot(),
    memoryBytes: memoryBytes(root),
    work: workStatus(root),
    decisions: readActionDecisions(root),
    learning: config.learning?.enabled === true,
    userName: callName(readProfile(root)),
  };
}
