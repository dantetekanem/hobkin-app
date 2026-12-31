import { createHash } from 'node:crypto';
import { lstatSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { apply } from '@earendil-works/chord/delta';
import { checkHold } from './checks.mjs';
import { loadConfig } from './config.mjs';
import { assertRuntimeAdmission } from './migration/admission.mjs';
import { nextOccurrence } from './runner.mjs';
import { loadSchedules, routinesFolder } from './schedules.mjs';
import { readLocalReportInventory } from './view.mjs';
import { validOutlineReportId } from './report-outline-client.mjs';

const unavailable = () => ({ status: 'unavailable', routines: [] });
const present = path => lstatSync(path, { throwIfNoEntry: false });
const validDate = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const controls = /[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g;
const title = (value, fallback) => typeof value === 'string' && value.trim() ? value.replace(controls, ' ').trim().slice(0, 200) : fallback;

// The durable store's runtime document is the admission ledger. Opening HobkinRuntime would recover interrupted attempts and write.
// Read its base and deltas using the same delta implementation as pi-durable, in a single read transaction. Unknown storage layouts
// or unreadable receipts are unavailable, not an empty ledger. Never create a database or SQLite sidecar for an offline home.
function readReceipts(root, { clock = () => performance.now(), warn = line => console.warn(line) } = {}) {
  const directory = present(join(root, 'runtime'));
  if (directory && !directory.isDirectory()) throw Error('Runtime receipt directory is unavailable.');
  const path = join(root, 'runtime', 'hobkin.sqlite');
  const before = present(path);
  if (!before) return [];
  if (!before.isFile()) throw Error('Runtime receipt source is unavailable.');
  const wal = present(`${path}-wal`);
  const shm = present(`${path}-shm`);
  if ((wal && !wal.isFile()) || (shm && !shm.isFile()) || Boolean(wal) !== Boolean(shm)) throw Error('Runtime receipt snapshot is unavailable.');
  // SQLite's ordinary WAL reader requires shared-memory files. For an already checkpointed, offline DB, use immutable read-only mode.
  const uri = pathToFileURL(path);
  if (!wal) uri.searchParams.set('immutable', '1');
  const db = new DatabaseSync(uri, { readOnly: true });
  const timings = new Map();
  let queries = 0;
  const query = (label, sql, use) => {
    const start = clock();
    queries++;
    try { return use(db.prepare(sql)); }
    finally { timings.set(label, Math.max(timings.get(label) ?? 0, clock() - start)); }
  };
  try {
    db.exec('BEGIN');
    const docs = query('documents', "SELECT id FROM documents WHERE kind = 'companion.v2.runtime' AND retired_at IS NULL AND scope_kind = 'conversation'", statement => statement.all());
    if (docs.length !== 1) throw Error('Unknown runtime receipt document.');
    const base = query('base', "SELECT seq, version, content FROM document_revisions WHERE document_id = ? AND kind = 'base' ORDER BY seq DESC LIMIT 1", statement => statement.get(docs[0].id));
    if (base?.version !== 1) throw Error('Unknown runtime receipt version.');
    let state = JSON.parse(base.content);
    // The streaming query's elapsed time includes decoding deltas. Do not add a clock read for each row.
    query('deltas', 'SELECT kind, version, content FROM document_revisions WHERE document_id = ? AND seq > ? ORDER BY seq', statement => {
      for (const delta of statement.iterate(docs[0].id, base.seq)) {
        if (delta.kind !== 'delta' || delta.version !== base.version) throw Error('Incomplete runtime receipt chain.');
        state = apply(state, JSON.parse(delta.content));
      }
    });
    if (!state?.runs || typeof state.runs !== 'object' || Array.isArray(state.runs)) throw Error('Missing runtime receipts.');
    db.exec('COMMIT');
    // If the DB began changing while being read without WAL locks, the snapshot cannot be trusted.
    const after = present(path);
    if (!wal && (!after || after.ino !== before.ino || after.size !== before.size || after.mtimeMs !== before.mtimeMs || present(`${path}-wal`))) throw Error('Runtime receipt source changed.');
    return Object.values(state.runs);
  } finally {
    db.close();
    if (queries > 3 || [...timings.values()].some(ms => ms >= 100)) {
      const elapsed = [...timings].map(([label, ms]) => `${label}=${Math.round(ms)}ms`).join(', ');
      try { warn(`Hobkin SQLite routine receipts: ${queries} queries; ${elapsed}`); } catch { /* diagnostics cannot change inventory */ }
    }
  }
}

function nativeState(schedule, runsBySchedule, config, now) {
  if (!schedule.enabled) return { state: 'disabled', nextOccurrence: null };
  if (!runsBySchedule || schedule.cadence === 'compatibility') return { state: 'unavailable', nextOccurrence: null };
  const related = runsBySchedule.get(schedule.id) ?? [];
  const notBefore = [config.initializedAt, schedule.enabledAt].filter(Boolean)
    .reduce((latest, value) => Date.parse(value) > Date.parse(latest) ? value : latest);
  const hold = related.some(run => run.status === 'running') ? null : checkHold(schedule, related, now.getTime());
  const next = nextOccurrence(schedule, hold?.until ?? now, { runs: related, notBefore });
  if (hold) return { state: 'held', nextOccurrence: next ? new Date(Math.max(Date.parse(next.scheduledAt), Date.parse(hold.until))).toISOString() : null };
  return { state: next ? 'scheduled' : 'unavailable', nextOccurrence: next?.scheduledAt ?? null };
}

function brokenRow(error, folder) {
  // A broken file has no validated schedule ID. Use a diagnostic identifier, never assign an arbitrary raw path or malformed metadata as its identity.
  const digest = createHash('sha256').update(relative(folder, error.path)).digest('hex');
  return { id: `broken:${digest}`, title: 'Invalid routine definition', state: 'broken', nextOccurrence: null, reports: [] };
}

/** Read only user routines in the selected, admitted home. No scheduler or job is started, and no private content leaves this projection. */
export async function readRoutineInventory(requestedRoot, { now = new Date(), id: targetId = undefined, includeReports = true, receiptDiagnostics = undefined } = {}) {
  try {
    const root = assertRuntimeAdmission(requestedRoot);
    const config = loadConfig(root);
    const folder = routinesFolder(root);
    if (!present(folder)?.isDirectory()) return unavailable();
    const loaded = loadSchedules(root);
    now = new Date(now);
    if (!Number.isFinite(now.getTime())) return unavailable();
    // A recurrence directory read failure leaves the inventory incomplete.
    if (loaded.errors.some(error => dirname(error.path) === folder)) return unavailable();
    let runs = null;
    try { runs = readReceipts(root, receiptDiagnostics); } catch { /* unavailable, not a guessed empty admission ledger */ }
    let runsBySchedule = null;
    if (runs !== null) {
      runsBySchedule = new Map();
      for (const run of runs) {
        const sid = run?.scheduleId;
        if (!sid) continue;
        if (targetId !== undefined && sid !== targetId) continue;
        let list = runsBySchedule.get(sid);
        if (!list) { list = []; runsBySchedule.set(sid, list); }
        list.push(run);
      }
    }
    let reports = null;
    let reportsBySchedule = null;
    if (includeReports) {
      try { reports = readLocalReportInventory(root); } catch { /* keep metadata-only routine list available */ }
      if (reports !== null) {
        reportsBySchedule = new Map();
        for (const row of reports) {
          if (!row?.scheduleId || (targetId !== undefined && row.scheduleId !== targetId)) continue;
          if (!validOutlineReportId(row.id)) continue;
          const atMs = typeof row.at === 'string' ? Date.parse(row.at) : NaN;
          if (!Number.isFinite(atMs)) continue;
          let list = reportsBySchedule.get(row.scheduleId);
          if (!list) { list = []; reportsBySchedule.set(row.scheduleId, list); }
          list.push({ atMs, entry: { id: row.id, title: title(row.title, row.id), date: row.at, showCommand: `reports show ${row.id}` } });
        }
      }
    }
    const reportsFor = id => {
      const list = reportsBySchedule?.get(id);
      if (!list?.length) return [];
      list.sort((a, b) => b.atMs - a.atMs || compare(a.entry.id, b.entry.id));
      return list.map(item => item.entry);
    };
    const schedules = targetId === undefined ? loaded.schedules : loaded.schedules.filter(schedule => schedule.id === targetId);
    const routines = schedules.map(schedule => {
      let state;
      try { state = nativeState(schedule, runsBySchedule, config, now); }
      catch { state = { state: 'unavailable', nextOccurrence: null }; }
      return { id: schedule.id, title: title(schedule.title, schedule.id), enabled: Boolean(schedule.enabled), cadence: schedule.cadence, ...state, reports: reportsFor(schedule.id), ...(includeReports && reports === null ? { reportsAvailable: false } : {}) };
    });
    const duplicates = new Set();
    for (const error of loaded.errors) {
      const duplicate = /^duplicate routine id: ([a-z0-9][a-z0-9._-]{0,79})$/.exec(error.message);
      if (duplicate) {
        if (targetId === undefined || duplicate[1] === targetId) duplicates.add(duplicate[1]);
      } else if (targetId === undefined) {
        routines.push(brokenRow(error, folder));
      }
    }
    for (const id of duplicates) routines.push({ id, title: 'Ambiguous routine ID', state: 'ambiguous', nextOccurrence: null, reports: [] });
    return { status: 'available', routines: routines.sort((a, b) => compare(a.id, b.id)) };
  } catch { return unavailable(); }
}
