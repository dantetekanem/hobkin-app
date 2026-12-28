import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJson, loadConfig, updateConfig } from './config.mjs';
import { isInQuietWindow } from './dream/recalibration.mjs';
import { resolveDataRoot } from './migration/admission.mjs';
import { reportText, reportTriage, saysNothingNew } from './reports.mjs';
import { reportCategory } from './routine-categories.mjs';
import { readDreamCompile } from './routine-memory.mjs';
import { loadSchedules } from './schedules.mjs';
import { fastBinding } from './short-reports.mjs';
import { reportReadStates, trackingSince } from './telemetry.mjs';
import { readLocalView } from './view.mjs';
import { askedPath, readRequestFile, saveRequestStatus, statusPath } from './catch-up-request.mjs';
import { liveHomeLock } from './home-lock.mjs';

/**
 * The reports catch-up (069-report-catch-up). When unread reports pile up, and once a day, Hobkin writes one short
 * report over the unread reports no catch-up has covered yet: what happened, what is worth opening and what can
 * be skipped. The reports it covered count as caught up, which is not read. Both triggers are on by default
 * and kept in config.json under `catchUp`.
 */

/** The source of a catch-up's own reports, which no catch-up covers. */
export const CATCH_UP = 'catch-up';
const DREAM = 'dream';
// Automatic pile-up catch-ups cool down for an hour so a busy burst never loops back-to-back (`×2`).
const MIN_PILEUP_GAP_MS = 60 * 60000;
// Keep at most the latest 2 runs per routine in the prompt; older runs of the same routine fold into `earlierRuns` and still mark caught-up.
const MAX_PER_ROUTINE = 2;
const MOST_DREAM_HINT = 180;

const DEFAULTS = { daily: '08:00', pileUp: 8 };
const CLOCK_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
const BAD_TIME = 'The daily catch-up time is HH:MM on a 24-hour clock, such as 08:00.';
const BAD_COUNT = 'A pile-up is a whole number of reports, from 1 to 1000.';

const TITLE = 'Catch-up';
// What a catch-up reads of a report with no short version.
const EXCERPT_CHARACTERS = 600;
// A prompt this size still fits the model with room to spare. A pile too big for it is covered newest first, over several catch-ups.
const MOST_MATERIAL_BYTES = 65536;
// Current news and historical unread reports belong to separate catch-ups. Older reports stay in Reports.
const RECENT_MS = 7 * 86400000;
// Keep the deterministic failure section short; further failures wait for the next catch-up.
const MOST_FAILURES = 3;
// A catch-up nobody waits for still should not hold a model for long.
const TIME_LIMIT_MS = 180000;
const NOTHING = 'Nothing to catch up on: every report is read or already in a catch-up.';
const NOTHING_RECENT = 'No recent unread reports. Older unread reports remain in Reports.';
const ALREADY = 'Hobkin is already writing a catch-up. Reports that came in since go in the next one.';
const NO_MODEL = 'Hobkin has no fast model to write a catch-up with. Choose one for the fast tier in Settings.';

// The catch-up being written for each home, one at a time, until it has ended.
const writing = new Map();
// What each home's tick last saw: the settings by config.json's version, the local day the daily catch-up last came
// due, and the listed reports, so it knows when one finished.
const ticks = new Map();

const isClockTime = value => typeof value === 'string' && CLOCK_TIME.test(value);
const isCount = value => Number.isInteger(value) && value >= 1 && value <= 1000;
const statePath = home => join(home, 'runtime', 'catch-up.json');
// `hobkin reports catch-up` runs in another process and leaves this for the running Hobkin's next tick.

const plural = (count, word) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** A saved setting: null when it is off, and its default when it is missing or not one Hobkin can use. */
function savedSetting(value, isValid, fallback) {
  if (value === null) return null;
  return isValid(value) ? value : fallback;
}

/** The two triggers as saved on `config`. One left out has its default, and one set to null is off. */
function settingsFrom(config) {
  const saved = config?.catchUp ?? {};
  return {
    daily: savedSetting(saved.daily, isClockTime, DEFAULTS.daily),
    pileUp: savedSetting(saved.pileUp, isCount, DEFAULTS.pileUp),
  };
}

/** The two triggers as saved. One left out has its default, and one set to null is off. */
function settings(home) {
  return settingsFrom(loadConfig(home));
}

/** What Hobkin keeps between starts: the local day the daily catch-up last came due, and when the last one finished. */
function readState(home) {
  try {
    const stat = lstatSync(statePath(home), { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > 4096) return {};
    const saved = JSON.parse(readFileSync(statePath(home), 'utf8'));
    return saved?.version === 1 ? saved : {};
  } catch {
    return {};
  }
}

const triageOf = report => reportTriage({ status: report.outcome, result: { text: report.body } });
const saidNothingNew = report => saysNothingNew(report) || triageOf(report)?.level === 'nothing';

/**
 * The listed reports a catch-up would cover, newest first: unread, from a run that finished since Hobkin began to watch
 * reads, and neither one that said nothing new nor a catch-up or dream report of its own. Imported history never counts.
 */
export function uncoveredReports(home, reports) {
  const since = trackingSince(home);
  if (since === null) return [];

  const states = reportReadStates(home);
  const isUncovered = report => !states.has(report.id) && !report.startupFailure?.repeated
    && report.scheduleId !== CATCH_UP
    && report.scheduleId !== DREAM
    && report.outcome !== 'imported'
    && Date.parse(report.at) >= since
    && !saidNothingNew(report);
  return reports
    .filter(isUncovered)
    .toSorted((left, right) => Date.parse(right.at) - Date.parse(left.at));
}

/** The catch-up as the window shows it: both triggers, whether one is being written, when the last finished, and how many reports wait. */
export function readCatchUp(root, preloadedConfig) {
  const home = resolveDataRoot(root);
  return {
    ...(preloadedConfig ? settingsFrom(preloadedConfig) : settings(home)),
    running: writing.has(home),
    lastAt: readState(home).lastAt ?? null,
    uncovered: uncoveredReports(home, readLocalView(home).reports).length,
  };
}

/** The triggers the scheduler actually loaded on its most recent tick, if this process owns one. */
export function effectiveCatchUp(root) {
  const current = ticks.get(resolveDataRoot(root))?.settings;
  return current ? { ...current } : null;
}

/** A report's triage line as it opens the report, or null when it has none. */
function triageLine(report) {
  const triage = triageOf(report);
  if (!triage?.message) return null;

  const label = `${triage.level[0].toUpperCase()}${triage.level.slice(1)}`;
  return `${label}: ${triage.message}`;
}

function excerptFromText(text) {
  if (text.length <= EXCERPT_CHARACTERS) return text;
  return `${text.slice(0, EXCERPT_CHARACTERS).trimEnd()}…`;
}

/** What a catch-up is told about one report it covers, enriched with category and dreamt experience when available. */
function coveredEntry(report, { schedulesById, dreamHints } = {}) {
  const routine = report.scheduleId ?? null;
  const schedule = routine && schedulesById?.get(routine);
  const category = schedule ? reportCategory(report, schedulesById) : undefined;
  const dreamHint = routine ? dreamHints?.get(routine) : undefined;
  const needsBodyText = !report.startupFailure || (report.outcome === 'failed' ? !report.startupFailure?.line : !report.short);
  const bodyText = needsBodyText ? reportText(report.body) : '';
  const opening = needsBodyText ? bodyText.split('\n', 1)[0] : '';
  return {
    id: report.id,
    title: report.title,
    routine,
    at: report.at,
    outcome: report.outcome,
    triage: triageLine(report),
    // A short version may have misinterpreted a failed worker's partial reply. Use its saved failure opening instead.
    ...((report.startupFailure || isStartupOpening(opening)) && { startup: true }),
    ...(category ? { category } : {}),
    ...(dreamHint ? { dreamHint } : {}),
    text: report.outcome === 'failed' ? report.startupFailure?.line ?? failureOpeningFromLine(opening) : report.short ?? excerptFromText(bodyText),
  };
}

const isStartupOpening = line => line.includes(' could not start. ') && line.includes('Next step for the Work owner:');

function failureOpeningFromLine(opening) {
  return /^(?:The run failed:|Pi crashed in its code tool, and [Hh]obkin restarted it\. The restarted run failed:)/.test(opening)
    || isStartupOpening(opening)
    ? opening : 'The worker did not complete.';
}

const recentReports = (reports, now) => reports.filter(report => Date.parse(report.at) >= now - RECENT_MS);

/**
 * Cover the newest eligible reports whose entries fit the bound. The subject is the findings, not readership.
 * Repeated runs of the same routine beyond the newest 2 fold into `earlierRuns`, and
 * identical failed worker signatures deduplicate — while every folded/deduplicated report still counts as covered.
 * Historical reports are a separate, manual catch-up, not current news.
 */
function catchUpMaterial(home, uncovered, now, trigger) {
  const recent = recentReports(uncovered, now);
  const historical = !recent.length && trigger === 'manual' && uncovered.length > 0;
  const eligible = historical ? uncovered : recent;
  if (!eligible.length) return { reports: [], coveredIds: [], historical };
  let schedulesById = new Map();
  try {
    schedulesById = new Map(loadSchedules(home).schedules.map(schedule => [schedule.id, schedule]));
  } catch {
    // Missing or unreadable schedules folder leaves entries unenriched.
  }
  const dreamHints = new Map();
  const eligibleRoutines = new Set();
  for (const report of eligible) {
    if (report.scheduleId && schedulesById.has(report.scheduleId)) eligibleRoutines.add(report.scheduleId);
  }
  for (const routineId of eligibleRoutines) {
    const compile = readDreamCompile(home, routineId);
    if (compile?.text) {
      const compact = compile.text.replace(/\s+/g, ' ').trim();
      if (compact) dreamHints.set(routineId, compact.length > MOST_DREAM_HINT ? `${compact.slice(0, MOST_DREAM_HINT).trimEnd()}…` : compact);
    }
  }

  const reports = [];
  const coveredIds = [];
  const routineSeen = new Map();
  const failureSeen = new Map();
  let bytes = Buffer.byteLength(JSON.stringify({ reports, historical }));
  let failures = 0;

  for (const report of eligible) {
    const entry = coveredEntry(report, { schedulesById, dreamHints });

    // Deduplicate identical failure receipts (same routine/worker + same opening) so repeated crashes never loop catch-ups.
    if (entry.outcome === 'failed') {
      const sig = `${entry.routine ?? entry.title}::${entry.text}`;
      const existingFailure = failureSeen.get(sig);
      if (existingFailure) {
        existingFailure.repeats = (existingFailure.repeats ?? 1) + 1;
        coveredIds.push(entry.id);
        continue;
      }
      if (failures === MOST_FAILURES) break;
      const size = Buffer.byteLength(JSON.stringify(entry)) + 1;
      if (reports.length && bytes + size > MOST_MATERIAL_BYTES) break;
      failures++;
      failureSeen.set(sig, entry);
      reports.push(entry);
      coveredIds.push(entry.id);
      bytes += size;
      continue;
    }

    // Fold older runs of the same routine beyond MAX_PER_ROUTINE into `earlierRuns` on its newest entry.
    if (entry.routine) {
      const seen = routineSeen.get(entry.routine);
      if (seen && seen.count >= MAX_PER_ROUTINE) {
        seen.newest.earlierRuns = (seen.newest.earlierRuns ?? 0) + 1;
        coveredIds.push(entry.id);
        continue;
      }
    }

    const size = Buffer.byteLength(JSON.stringify(entry)) + 1;
    if (reports.length && bytes + size > MOST_MATERIAL_BYTES) break;

    reports.push(entry);
    coveredIds.push(entry.id);
    if (entry.routine) {
      const seen = routineSeen.get(entry.routine);
      if (seen) seen.count += 1;
      else routineSeen.set(entry.routine, { count: 1, newest: entry });
    }
    bytes += size;
  }
  return { reports, coveredIds, historical, olderUnread: historical ? 0 : uncovered.length - recent.length };
}

/** Execution failures are facts from the run receipt, never an inference about a project's tests. */
function failedRunsText(failures, summary) {
  const startups = failures.filter(report => report.startup).length;
  const workers = failures.length - startups;
  const outcomes = [];
  if (startups) outcomes.push(`${plural(startups, 'Work task')} could not start`);
  if (workers) outcomes.push(`${plural(workers, 'worker run')} failed to finish`);
  const headline = `Blocked: ${outcomes.join('; ')}.`;
  const lines = failures.map(({ title, id, text, at, repeats }) => {
    const label = title.replace(/[\\\[\]]/g, '\\$&');
    const times = repeats > 1 ? ` (×${repeats})` : '';
    return `- [${label}](hobkin-report:${id}) — ${at.slice(0, 10)}: ${text}${times}`;
  });
  const section = `## Worker runs\n\n${lines.join('\n')}\n\nRun failure is not a project test result. Open the linked reports for any independent test evidence.`;
  if (!summary) return `${headline}\n\n${section}`;
  // A genuinely critical finding in another report takes precedence. Otherwise the worker failure leads.
  const triage = reportTriage({ status: 'completed', result: { text: summary } });
  if (triage?.level === 'critical') return `${summary}\n\n${section}`;
  const firstLine = summary.split('\n', 1)[0];
  const body = triage?.message ? triage.message + summary.slice(firstLine.length) : summary;
  return `${headline}\n\n${section}\n\n${body}`;
}

function addBacklogNote(text, { historical, olderUnread }) {
  if (historical) return `${text}\n\nThese are historical reports, not verified current issues.`;
  if (!olderUnread) return text;
  const verb = olderUnread === 1 ? 'remains' : 'remain';
  return `${text}\n\n${plural(olderUnread, 'older unread report')} ${verb} in Reports, separate from current news.`;
}

/** The reports a finished catch-up covered count as caught up from now, and the window shows it. */
function coverReports(home, app, catchUpId, coveredIds) {
  const at = app.now();
  app.telemetry.recordCaughtUp(coveredIds, catchUpId, at);
  atomicJson(statePath(home), { ...readState(home), version: 1, lastAt: new Date(at).toISOString() });
  app.requestRefresh();
}

/**
 * Runs one catch-up as Hobkin's own background run. The model summarizes completed reports; failed-run receipts are
 * rendered separately, without a model. Only after a report is saved do the reports it covers count as caught up.
 */
async function writeCatchUp(home, app, material, binding, trigger, id) {
  const harnessId = randomUUID();
  const jobs = join(home, 'jobs');
  mkdirSync(jobs, { recursive: true, mode: 0o700 });

  const failures = material.reports.filter(report => report.outcome === 'failed');
  const reports = material.reports.filter(report => report.outcome !== 'failed');
  const workerText = failures.length ? failedRunsText(failures) : '';
  const wordBudget = Math.max(40, 200 - (workerText.match(/\S+/g)?.length ?? 0));
  const { work } = app.runner.startTracked({
    id,
    kind: 'background',
    scheduleId: CATCH_UP,
    title: TITLE,
    ...(trigger === 'manual' ? { trigger } : {}),
    requestedAt: new Date(app.now()).toISOString(),
    ...(reports.length ? { harness: 'pi', model: binding.model, effort: 'low', cwd: home, harnessId } : {}),
  }, async signal => {
    const answer = reports.length ? await app.runner.runHarness({
      id: harnessId,
      harness: 'pi',
      purpose: 'catch-up',
      model: binding.model,
      effort: 'low',
      cwd: home,
      prompt: JSON.stringify({ reports, historical: material.historical, wordBudget }),
      sessionFile: join(jobs, `${harnessId}.jsonl`),
      signal: AbortSignal.any([signal, AbortSignal.timeout(TIME_LIMIT_MS)]),
    }) : { status: 'completed', text: '', cost: null };
    if (answer.status !== 'completed' || (reports.length && !answer.text?.trim())) return answer;
    const text = failures.length ? failedRunsText(failures, answer.text?.trim()) : answer.text;
    return { ...answer, text: addBacklogNote(text, material) };
  });

  const ended = await work;
  const wroteReport = ended?.status === 'completed' && Boolean(ended.result?.text?.trim());
  if (wroteReport) coverReports(home, app, id, material.coveredIds ?? material.reports.map(report => report.id));
}

/** The fast tier's model, or null when there is none or config.json cannot be read. */
function fastModel(home) {
  try {
    return fastBinding(home);
  } catch {
    return null;
  }
}

/**
 * Starts a catch-up now over the reports `app` lists, and says so in Hobkin's words. With nothing to cover, with one
 * already being written, or with no fast model, it starts nothing and says why. `trigger` is `manual` for the user's or
 * an agent's ask, and `scheduled` for the daily time and a pile-up.
 */
export function startCatchUp(root, app, { trigger = 'manual', request = null } = {}) {
  const home = resolveDataRoot(root);
  const refuse = message => { saveRequestStatus(home, request, 'unavailable', {reason:message}); return {message}; };
  if (writing.has(home)) return refuse(ALREADY);

  const listed = app.snapshot?.reports ?? readLocalView(home).reports;
  const uncovered = uncoveredReports(home, listed);
  const material = catchUpMaterial(home, uncovered, app.now(), trigger);
  if (!material.reports.length) return refuse(uncovered.length ? NOTHING_RECENT : NOTHING);

  const binding = fastModel(home);
  if (!binding && material.reports.some(report => report.outcome !== 'failed')) return refuse(NO_MODEL);

  // A catch-up that fails covers nothing, and the next trigger tries again.
  const id = `${CATCH_UP}:${randomUUID()}`;
  saveRequestStatus(home, request, 'running', {runId:id, lock:liveHomeLock(home)});
  const run = writeCatchUp(home, app, material, binding, trigger, id)
    .catch(() => {})
    .finally(() => {
      writing.delete(home);
      // Persist the same run ID, never the latest report. Do not overwrite a newer claimed request.
      if (request && (readRequestFile(statusPath(home))?.requestId ?? null) === (request.requestId ?? null)) saveRequestStatus(home, request, 'ended', {runId:id});
    });
  writing.set(home, run);
  const count = plural(material.reports.length, 'unread report');
  return { message: `Hobkin is writing a catch-up of ${count}. It shows in Reports when it is done, in about a minute.` };
}

/** Resolves once no catch-up is being written for this home. */
export const catchUpIdle = root => writing.get(resolveDataRoot(root)) ?? Promise.resolve();

/** The user's change to either trigger. A setting left out stays as it was, and null turns it off. */
export function setCatchUp(root, { daily, pileUp } = {}, guard) {
  if (daily !== undefined && daily !== null && !isClockTime(daily)) throw Error(BAD_TIME);
  if (pileUp !== undefined && pileUp !== null && !isCount(pileUp)) throw Error(BAD_COUNT);
  const home = resolveDataRoot(root);
  updateConfig(home, config => {
    guard?.();
    const current = settingsFrom(config);
    const catchUp = {
      daily: daily === undefined ? current.daily : daily,
      pileUp: pileUp === undefined ? current.pileUp : pileUp,
    };
    const kept = config.catchUp?.kept ?? {};
    const retained = {
      daily: catchUp.daily ?? current.daily ?? (isClockTime(kept.daily) ? kept.daily : DEFAULTS.daily),
      pileUp: catchUp.pileUp ?? current.pileUp ?? (isCount(kept.pileUp) ? kept.pileUp : DEFAULTS.pileUp),
    };
    if (retained.daily !== DEFAULTS.daily || retained.pileUp !== DEFAULTS.pileUp) catchUp.kept = retained;
    return { ...config, catchUp };
  });
  return readCatchUp(home);
}

/** Native trigger values to restore; the previous enabled value is retained even across a restart. */
export function keptCatchUp(root, preloadedConfig) {
  const home = resolveDataRoot(root);
  const config = preloadedConfig ?? loadConfig(home);
  const current = settingsFrom(config);
  const kept = config.catchUp?.kept ?? {};
  return {
    daily: current.daily ?? (isClockTime(kept.daily) ? kept.daily : DEFAULTS.daily),
    pileUp: current.pileUp ?? (isCount(kept.pileUp) ? kept.pileUp : DEFAULTS.pileUp),
  };
}

/** An agent's or the user's ask from another process, for the running Hobkin to start on its next tick. */
export function requestCatchUp(root) {
  const home = resolveDataRoot(root);
  const uncovered = uncoveredReports(home, readLocalView(home).reports);
  const material = catchUpMaterial(home, uncovered, Date.now(), 'manual');
  if (!material.reports.length) return { message: NOTHING };

  atomicJson(askedPath(home), { version: 1, at: new Date().toISOString(), requestId:randomUUID() });
  const count = plural(material.reports.length, 'unread report');
  return { message: `Asked Hobkin for a catch-up of ${count}. It starts within a second while Hobkin runs, and shows in Reports when it is done.` };
}

/** Whether `hobkin reports catch-up` left an ask since the last look. Taking it removes it, so it is answered once. */
function takeAsk(home) {
  const file = askedPath(home);
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return false;
  let request = null;
  if (stat.isFile() && stat.size <= 4096) {
    try {
      const value = JSON.parse(readFileSync(file, 'utf8'));
      if (value?.version === 1 && typeof value.at === 'string' && Number.isFinite(Date.parse(value.at))) request = value;
    } catch {
      request = null;
    }
  }
  rmSync(file, { force: true });
  return request;
}

/** The settings, read again only once config.json has changed. */
function tickSettings(home, seen) {
  const stat = lstatSync(join(home, 'config.json'));
  const version = `${stat.ino}:${stat.size}:${stat.mtimeMs}`;
  if (seen.version !== version) Object.assign(seen, { version, settings: settings(home) });
  return seen.settings;
}

const twoDigits = number => String(number).padStart(2, '0');
const localDay = clock => `${clock.getFullYear()}-${twoDigits(clock.getMonth() + 1)}-${twoDigits(clock.getDate())}`;

/** Once its local time has come each day (outside quiet hours): a catch-up when anything is uncovered, and none when one is being written already. */
function tickDaily(home, app, daily, seen) {
  if (daily === null) return;
  const now = app.now();
  const clock = new Date(now);
  const [hours, minutes] = daily.split(':').map(Number);
  const minuteNow = clock.getHours() * 60 + clock.getMinutes();
  if (minuteNow < hours * 60 + minutes) return;

  const today = localDay(clock);
  seen.dailyOn ??= readState(home).dailyOn ?? null;
  if (seen.dailyOn === today) return;
  if (isInQuietWindow(home, now)) return;
  seen.dailyOn = today;
  atomicJson(statePath(home), { ...readState(home), version: 1, dailyOn: today });
  if (!writing.has(home)) startCatchUp(home, app, { trigger: 'scheduled' });
}

/**
 * When a report has finished since the last look (outside quiet hours, respecting a 1h cooldown), a catch-up once
 * uncovered reports reach the pile size. Catch-up and dream reports never count as triggers.
 */
function tickPileUp(home, app, pileUp, seen) {
  const reports = app.snapshot?.reports;
  if (!Array.isArray(reports) || reports === seen.reports) return;

  const before = seen.ids;
  seen.reports = reports;
  const ids = new Set();
  let finished = false;
  for (const report of reports) {
    ids.add(report.id);
    if (before && !finished && !before.has(report.id) && report.scheduleId !== CATCH_UP && report.scheduleId !== DREAM) {
      finished = true;
    }
  }
  seen.ids = ids;
  if (!before || pileUp === null || writing.has(home) || !finished) return;

  const now = app.now();
  if (isInQuietWindow(home, now)) return;
  const lastAt = Date.parse(readState(home).lastAt ?? '');
  if (Number.isFinite(lastAt) && now - lastAt < MIN_PILEUP_GAP_MS) return;

  if (recentReports(uncoveredReports(home, reports), now).length >= pileUp) startCatchUp(home, app, { trigger: 'scheduled' });
}

/**
 * The catch-up's part of Hobkin's tick, each second: an ask left by `hobkin reports catch-up`, the daily time, and a
 * pile-up once a report has finished. The first look at the list only learns what is there. It never fails the tick.
 */
export function tickCatchUp(root, app) {
  const home = resolveDataRoot(root);
  const seen = ticks.get(home) ?? {};
  ticks.set(home, seen);
  try {
    const request = takeAsk(home);
    if (request) startCatchUp(home, app, {request});
    const { daily, pileUp } = tickSettings(home, seen);
    tickDaily(home, app, daily, seen);
    tickPileUp(home, app, pileUp, seen);
  } catch {
    // The next tick looks again.
  }
}
