import { createHash } from 'node:crypto';
import { appendFileSync, closeSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { bookkeepingFileTarget } from './bookkeeping-files.mjs';
import { readDirections } from './directions.mjs';
import { injectedLessons } from './learning/store.mjs';
import { completedQuietReceipt, reportText, reportTriage, runOutcomeText, writePrivate } from './reports.mjs';
import { readRoutineMemoryBundle } from './routine-memory.mjs';

const MAX_MEMORY_BYTES = 8192;
const MAX_LOG_BYTES = 65536;
const MAX_SUMMARY_LENGTH = 240;
const LOG_LINES = 12;
const HOLD_AFTER_STALLED_RUNS = 2;
const MAX_HOLD_DAYS = 7;
const DAY_MS = 86400000;

const checkDirectory = (root, id) => join(root, 'checks', id);
const memoryPath = (root, id) => join(checkDirectory(root, id), 'memory.md');
const logPath = (root, id) => join(checkDirectory(root, id), 'log.md');

/** A native routine must not claim a memory slot reserved for Work. */
export const isWorkCheckId = id => /^work\.(?:discover|[a-z0-9-]+\.(?:look|do))$/.test(id);

/** The exact file a live check may update. The home and id come from the runtime, never the tool request. */
export function checkMemoryTarget(root, id) {
  // Workflow checks use an integration id followed by one routine id.
  if (!isAbsolute(root) || typeof id !== 'string' || !/^(?:[a-z0-9][a-z0-9-]{0,63}\/)?[a-z0-9][a-z0-9._-]{0,79}$/.test(id)) return undefined;
  return bookkeepingFileTarget(root, memoryPath(root, id));
}

function runSummary(run) {
  const summary = completedQuietReceipt(run)?.summary;
  if (typeof summary === 'string' && summary.trim()) {
    return summary.replace(/\s+/g, ' ').trim().slice(0, MAX_SUMMARY_LENGTH);
  }
  const [firstLine] = reportText(runOutcomeText(run) || 'No result text.').split('\n', 1);
  return firstLine.trim().slice(0, MAX_SUMMARY_LENGTH);
}

function logLine(run) {
  const seconds = Math.round((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000);
  const fields = [run.finishedAt, run.trigger ?? 'scheduled', run.status, `${seconds}s`];
  if (Number.isFinite(run.cost?.usd)) fields.push(`$${run.cost.usd.toFixed(2)}`);
  fields.push(runSummary(run));
  return `- ${fields.join(' | ')}\n`;
}

function keepNewestLogLines(file) {
  const text = readFileSync(file, 'utf8');
  const keepFrom = text.indexOf('\n', text.length - MAX_LOG_BYTES / 2) + 1;
  writePrivate(file, text.slice(keepFrom));
}

function readCheckMemory(path, newest = false) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return { path, text: '', truncated: false };
  if (!stat.isFile()) throw Error('Check memory must be a regular file.');

  const file = openSync(path, 'r');
  try {
    const buffer = Buffer.alloc(MAX_MEMORY_BYTES);
    // Command receipts are appended immediately before the verifier starts.
    const offset = newest ? Math.max(0, stat.size - MAX_MEMORY_BYTES) : 0;
    const bytes = readSync(file, buffer, 0, MAX_MEMORY_BYTES, offset);
    return {
      path,
      text: buffer.subarray(0, bytes).toString('utf8'),
      truncated: stat.size > MAX_MEMORY_BYTES,
    };
  } finally {
    closeSync(file);
  }
}

function readCheckLog(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return [];
  if (!stat.isFile()) throw Error('Check log must be a regular file.');
  return readFileSync(path, 'utf8').trim().split('\n').slice(-LOG_LINES);
}

/** A once file that has run stays with its check, as the record of what was asked. */
export function keepOnceFile(root, schedule) {
  const directory = checkDirectory(root, schedule.id);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  renameSync(schedule.path, join(directory, `once-${schedule.date}.md`));
}

/** Something the next run has to know, such as the user's answer. Every run reads this file first. */
export function noteForCheck(root, id, note) {
  mkdirSync(checkDirectory(root, id), { recursive: true, mode: 0o700 });
  appendFileSync(memoryPath(root, id), `\n${note}\n`, { mode: 0o600 });
}

/** What earlier runs left for this one. Every run is a fresh process, so this is all it inherits. */
export function openCheck(root, id, schedule = null, now = Date.now()) {
  mkdirSync(checkDirectory(root, id), { recursive: true, mode: 0o700 });
  const bundle = readRoutineMemoryBundle(root, schedule ?? id, now);
  return {
    directions: readDirections(root),
    memory: readCheckMemory(memoryPath(root, id), Boolean(schedule?.confirm?.runCommand)),
    log: readCheckLog(logPath(root, id)),
    learning: injectedLessons(root, id),
    routineExperience: bundle.dream?.text ?? null,
    routineExperienceMeta: bundle.dream?.meta ?? null,
    memoryContext: {
      policy: bundle.policy,
      ...(bundle.cursor ? { cursor: bundle.cursor } : {}),
      ...(bundle.hot.length ? { hot: bundle.hot } : {}),
      ...(bundle.warm?.text ? { warm: bundle.warm.text } : {}),
    },
  };
}

/** Bounded read-only detail of one routine's run log, working memory, and stratified dream/warm/hot memory for the UI. */
export function readCheckDetail(root, schedule, now = Date.now()) {
  const id = typeof schedule === 'string' ? schedule : schedule?.id;
  if (!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(id ?? '')) {
    throw Error('Unknown routine ID.');
  }
  const log = (() => {
    const stat = lstatSync(logPath(root, id), { throwIfNoEntry: false });
    if (!stat?.isFile()) return [];
    return readFileSync(logPath(root, id), 'utf8').trim().split('\n').filter(Boolean).slice(-20);
  })();
  const memory = readCheckMemory(memoryPath(root, id));
  const bundle = readRoutineMemoryBundle(root, schedule, now);
  return {
    id,
    log,
    memory: memory.text,
    memoryTruncated: memory.truncated,
    policy: bundle.policy,
    dream: bundle.dream ? { text: bundle.dream.text, dreamtAt: bundle.dream.meta?.dreamtAt ?? null, basedOnRuns: bundle.dream.meta?.basedOnRuns ?? null } : null,
    warm: bundle.warm ? { text: bundle.warm.text, updatedAt: bundle.warm.meta?.updatedAt ?? null } : null,
    hot: bundle.hot,
    cursor: bundle.cursor,
  };
}

/** Hobkin writes the log so no agent has to reconstruct run history from transcripts or the database. */
export function logRun(root, run) {
  if (!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(run.scheduleId ?? '')) return;
  try {
    mkdirSync(checkDirectory(root, run.scheduleId), { recursive: true, mode: 0o700 });
    const file = logPath(root, run.scheduleId);
    appendFileSync(file, logLine(run), { mode: 0o600 });
    if (statSync(file).size > MAX_LOG_BYTES) keepNewestLogLines(file);
  } catch {
    // The receipt is already committed; a log problem cannot change the outcome.
  }
}

// Runs keep this fingerprint and it covers the path, so the path stays under the folder's old name: moving the folder changes no routine.
// Derived presentation fields (`categorySource`, auto-fitted `category`, `lastRun`, `nextRun`) are stripped so hashing stays identical to the routine file.
const beforeTheMove = path => path.replace(/([/\\])routines(?=[/\\][^/\\]+[/\\][^/\\]+$)/, '$1schedules');
export const scheduleDefinition = schedule => {
  const { categorySource, lastRun: _lastRun, nextRun: _nextRun, ...rest } = schedule ?? {};
  if (categorySource && categorySource !== 'explicit') delete rest.category;
  const fingerprinted = typeof rest.path === 'string' ? { ...rest, path: beforeTheMove(rest.path) } : rest;
  return createHash('sha256').update(JSON.stringify(fingerprinted)).digest('hex');
};

export const stalled = run => ['failed', 'incomplete'].includes(run.status) || reportTriage(run)?.level === 'blocked';
// A cancelled, skipped or unfinished attempt says nothing about whether the check works.
export const inconclusive = run => !run.finishedAt || run.status === 'interrupted' || run.result?.noModel;

function stalledStreak(attempts, definition) {
  const cleared = attempts.findIndex(run => !stalled(run) || (run.definition && run.definition !== definition));
  return cleared === -1 ? attempts.length : cleared;
}

/** Repeating a blocked check costs money and tells the user nothing new, so waits double from a day up to a week. */
export function checkHold(schedule, runs, now) {
  const filtered = runs.filter(run => run.scheduleId === schedule.id && !inconclusive(run));
  if (filtered.length < HOLD_AFTER_STALLED_RUNS) return null;
  const attempts = filtered.toSorted((a, b) => b.finishedAt.localeCompare(a.finishedAt));
  const definition = scheduleDefinition(schedule);
  let latestTriage;
  let streak = 0;
  for (let i = 0; i < attempts.length; i += 1) {
    const run = attempts[i];
    if (run.definition && run.definition !== definition) break;
    const failedStatus = run.status === 'failed' || run.status === 'incomplete';
    const triage = failedStatus ? (i === 0 ? reportTriage(run) : undefined) : reportTriage(run);
    if (i === 0) latestTriage = triage;
    if (!failedStatus && triage?.level !== 'blocked') break;
    streak += 1;
  }
  if (streak < HOLD_AFTER_STALLED_RUNS) return null;

  const [latest] = attempts;
  const days = Math.min(2 ** (streak - HOLD_AFTER_STALLED_RUNS), MAX_HOLD_DAYS);
  const until = Date.parse(latest.finishedAt) + days * DAY_MS;
  if (until <= now) return null;

  return {
    until: new Date(until).toISOString(),
    reason: latestTriage?.message ?? runSummary(latest),
  };
}
