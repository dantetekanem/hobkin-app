import { appendFileSync, lstatSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runEstimate } from './usage.mjs';
import { atomicJson } from './config.mjs';
import { readVersioned } from './file-version.mjs';
import { reportTriage, writePrivate } from './reports.mjs';

const MAX_LOG_BYTES = 1048576;
const MIN_READ_MS = 3000;
const RECENT_REPORTS = 10;
const MIN_REPORTS = 5;
const MIN_TRACKED_DAYS = 7;
const MAX_IGNORED_READ_SHARE = 0.2;
const DAY_MS = 86400000;

const logPath = root => join(root, 'runtime', 'telemetry.jsonl');
const receiptsPath = root => join(root, 'runtime', 'report-receipts.json');
const attentionPath = root => join(root, 'runtime', 'report-attention.json');

const eventsCache = new Map();
function parseEvents(file) {
  return readVersioned(eventsCache, file, () => {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) return [];
    const events = [];
    for (const entry of readFileSync(file, 'utf8').split('\n')) {
      if (!entry) continue;
      try {
        const event = JSON.parse(entry);
        if (event?.type) events.push(event);
      } catch {
        // Ignore corrupt or truncated lines.
      }
    }
    return events;
  }, 64);
}

function writeEvent(file, event) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  appendFileSync(file, `${JSON.stringify(event)}\n`, { mode: 0o600 });
}

const isStart = event => event.type === 'tracking_started';
const isRealRead = event => event.type === 'report_discussed'
  || (event.type === 'report_read' && event.dwellMs >= MIN_READ_MS);

// A report from before tracking began was never watched, so it says nothing about being ignored.
const isTrackedReport = (run, since) => run.kind === 'background'
  && run.scheduleId
  && !run.work
  && run.status === 'completed'
  && Date.parse(run.finishedAt) >= since;

function scheduleAttention(scheduleId, reports, readTimes, trackedLongEnough, ledger) {
  const recent = reports
    .toSorted((a, b) => a.finishedAt.localeCompare(b.finishedAt))
    .slice(-RECENT_REPORTS);
  const triage = recent.map(run => reportTriage(run)?.level);
  const reads = recent.flatMap(run => readTimes.get(run.id) ?? []).sort();

  const enoughEvidence = trackedLongEnough && recent.length >= MIN_REPORTS;
  const rarelyRead = reads.length / recent.length <= MAX_IGNORED_READ_SHARE;
  const stillWanted = triage.includes('critical') || recent.some(run => run.trigger === 'manual');

  return {
    scheduleId,
    title: recent.at(-1).title ?? scheduleId,
    reports: recent.length,
    read: reads.length,
    critical: triage.filter(level => level === 'critical').length,
    nothingNew: triage.filter(level => level === 'nothing').length,
    usd: recent.reduce((sum, run) => sum + (runEstimate(run) ?? ledger?.runCost(run.id)?.usd ?? 0), 0),
    lastReadAt: reads.at(-1) ?? null,
    ignored: enoughEvidence && rarelyRead && !stillWanted,
  };
}

const receiptsCache = new Map();
function savedReceiptEntries(file) {
  return readVersioned(receiptsCache, file, () => {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return [];
    if (!stat.isFile() || (stat.mode & 0o077)) throw Error('Expected a private report receipt file.');
    const { version, states } = JSON.parse(readFileSync(file, 'utf8'));
    if (version !== 1 || !states || typeof states !== 'object' || Array.isArray(states)) throw Error('Invalid report receipts.');
    const entries = Object.entries(states);
    if (entries.some(([id, state]) => !id || (state !== 'read' && state !== 'caught-up'))) throw Error('Invalid report receipt.');
    return entries;
  }, 64);
}

/** Only report IDs and their status outlive log rotation. Never overwrite an unreadable checkpoint. */
function savedReceipts(file) {
  return new Map(savedReceiptEntries(file));
}

function applyReceipts(states, events) {
  for (const event of events) {
    if (typeof event.id !== 'string' || !event.id) continue;
    if (isRealRead(event)) states.set(event.id, 'read');
    else if (event.type === 'report_caught_up' && !states.has(event.id)) states.set(event.id, 'caught-up');
  }
  return states;
}

const readStatesCache = new Map();
function reportReadStateEntries(root) {
  const events = parseEvents(logPath(root));
  let entries;
  let cacheable = true;
  try {
    entries = savedReceiptEntries(receiptsPath(root));
  } catch {
    // A damaged checkpoint must not hide the receipts still in the log.
    entries = [];
    cacheable = false;
  }
  if (cacheable) {
    const hit = readStatesCache.get(root);
    if (hit && hit.events === events && hit.entries === entries) return hit.states;
  }
  const states = [...applyReceipts(new Map(entries), events).entries()];
  if (cacheable) {
    if (readStatesCache.size >= 64) readStatesCache.clear();
    readStatesCache.set(root, { events, entries, states });
  }
  return states;
}

/** Which reports someone opened or asked about, never those only covered by a catch-up. */
export function readReportIds(root) {
  const read = new Set();
  for (const [id, state] of reportReadStateEntries(root)) if (state === 'read') read.add(id);
  return read;
}

/** Read the log first: a concurrent rotation can then duplicate a receipt, but cannot leave a gap. */
export function reportReadStates(root) {
  return new Map(reportReadStateEntries(root));
}

/** When hobkin began to watch which reports get read, in milliseconds, or null before it ever did. */
export function trackingSince(root) {
  const start = parseEvents(logPath(root)).find(isStart);
  return start ? Date.parse(start.at) : null;
}

/** Local-only record of how reports get used. It holds run IDs and timings, never report text. */
export class Telemetry {
  constructor(root) {
    this.file = logPath(root);
    this.receiptsFile = receiptsPath(root);
    this.attentionFile = attentionPath(root);
    this.events = [...parseEvents(this.file)];
    this._rebuildIndexes();
  }

  _rebuildIndexes() {
    this.since = null;
    this.readTimes = new Map();
    this.askedIds = new Set();
    for (const event of this.events) this._indexEvent(event);
  }

  _indexEvent(event) {
    if (this.since === null && isStart(event)) this.since = Date.parse(event.at);
    if (isRealRead(event)) this.readTimes.set(event.id, event.at);
    if (event.type === 'report_discussed') this.askedIds.add(event.id);
  }

  static open(root, now = Date.now()) {
    const telemetry = new Telemetry(root);
    if (telemetry.since === null) {
      telemetry.record({ type: 'tracking_started', at: new Date(now).toISOString() });
    }
    return telemetry;
  }

  // Telemetry observes the product, so a write problem can never reach the dashboard.
  record(event) {
    this.events.push(event);
    this._indexEvent(event);
    try {
      writeEvent(this.file, event);
      if (statSync(this.file).size > MAX_LOG_BYTES) this.keepNewestEvents();
    } catch {
      /* The event still counts for this process. */
    }
  }

  keepNewestEvents() {
    // Fold only persisted events, not failed writes still in this process's attention history.
    const events = parseEvents(this.file);
    const start = events.find(isStart) ?? this.events.find(isStart);
    if (!start) return;
    const rest = events.filter(event => event !== start);
    const cut = Math.floor(rest.length / 2);
    const states = applyReceipts(savedReceipts(this.receiptsFile), rest.slice(0, cut));
    // Save before trimming. A failure leaves the log intact; replaying both after a restart is idempotent.
    if (states.size) writePrivate(this.receiptsFile, JSON.stringify({ version: 1, states: Object.fromEntries(states) }));
    const kept = [start, ...rest.slice(cut)];
    writePrivate(this.file, kept.map(event => `${JSON.stringify(event)}\n`).join(''));
    this.events = kept;
    this._rebuildIndexes();
  }

  recordReportRead({ id, dwellMs }, now = Date.now()) {
    this.record({ type: 'report_read', at: new Date(now).toISOString(), id, dwellMs });
  }

  recordReportDiscussed(id, now = Date.now()) {
    this.record({ type: 'report_discussed', at: new Date(now).toISOString(), id });
  }

  /** The reports catch-up `by` covered. None of them counts as read. */
  recordCaughtUp(ids, by, now = Date.now()) {
    if (!ids.length) return;
    const at = new Date(now).toISOString();
    const batch = ids.map(id => ({ type: 'report_caught_up', at, id, by }));
    for (const event of batch) {
      this.events.push(event);
      this._indexEvent(event);
    }
    try {
      mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
      appendFileSync(this.file, batch.map(event => `${JSON.stringify(event)}\n`).join(''), { mode: 0o600 });
      if (statSync(this.file).size > MAX_LOG_BYTES) this.keepNewestEvents();
    } catch {
      /* The events still count for this process. */
    }
  }

  /** Which reports were used and since when anyone was watching. Learning reads this, and it holds no report text. */
  signals() {
    const since = this.since ?? Date.parse(this.events.find(isStart).at);
    return {
      since,
      read: new Set(this.readTimes.keys()),
      asked: new Set(this.askedIds),
    };
  }

  /** Per-check rollup of its latest reports. `ignored` is a prompt to revisit a check, never a reason to change it. */
  attention(runs, now = Date.now(), ledger = null) {
    const since = this.since ?? Date.parse(this.events.find(isStart).at);
    const trackedLongEnough = now - since >= MIN_TRACKED_DAYS * DAY_MS;
    const tracked = runs.filter(run => isTrackedReport(run, since));

    const schedules = [...Map.groupBy(tracked, run => run.scheduleId)].map(([scheduleId, reports]) =>
      scheduleAttention(scheduleId, reports, this.readTimes, trackedLongEnough, ledger));

    this.save(schedules, since);
    return schedules;
  }

  // Agents read this file; rewriting it only on change keeps a refresh from touching the disk.
  save(schedules, since) {
    const signature = JSON.stringify(schedules);
    if (signature === this.savedSignature) return;
    try {
      atomicJson(this.attentionFile, { version: 1, trackingSince: new Date(since).toISOString(), schedules });
      this.savedSignature = signature;
    } catch {
      /* The dashboard keeps its live rollup. */
    }
  }
}
