import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { noteOutcome } from './autonomy.mjs';
import { copyJson, readVersioned } from './file-version.mjs';
import { readReport, reportNoticeId, reportTriage, runReport, saveReport, saysNothingNew } from './reports.mjs';

const LOG = 'sessions.jsonl';
const MOST_READ_BYTES = 1048576;
const LONGEST_LINE = 280;
const LINES_SAID = 2;
// Well under what a message can carry, and the rest go with the next one.
const MOST_IN_A_NOTE = 10;

const folderOf = root => join(root, 'runtime', 'handoffs');
const reportId = name => `session:${name}`;

function append(folder, event) {
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  appendFileSync(join(folder, LOG), `${JSON.stringify(event)}\n`, { mode: 0o600 });
}

function appendMany(folder, events) {
  if (!events.length) return;
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  appendFileSync(join(folder, LOG), events.map(event => `${JSON.stringify(event)}\n`).join(''), { mode: 0o600 });
}

/**
 * The title has to outlive the command that started the session, and the job that runs it only knows the name. So do the folder it
 * works in, which everything the main agent hears of it names, so two projects' sessions never pass for one, its brief, to start
 * the same job again when the user stops it and asks for it back, and the task class its brief named, which its end counts in
 * (`autonomy.mjs`).
 */
export const recordSessionStart = (root, { name, title, report, brief, cwd, wake, taskClass, tier, selection, requestedEffort }, now = Date.now()) => append(folderOf(root), {
  name, title, report, ...(brief ? { brief } : {}), ...(cwd ? { cwd } : {}), ...(wake ? { wake } : {}), ...(taskClass ? { taskClass } : {}),
  ...(tier ? { tier } : {}), ...(selection ? { selection } : {}), ...(requestedEffort ? { requestedEffort } : {}), startedAt: new Date(now).toISOString(),
});

/** Written when a session's job ends (`session-jobs.mjs`). A session's report sits beside this log. */
export const recordSessionEnd = ({ name, report, reportRef, userStop, outcome, requestedEffort, effectiveEffort }, now = Date.now()) => append(dirname(report), {
  name, report, ...(reportRef ? { reportRef } : {}), ...(userStop ? { userStop } : {}), ...(outcome ? { outcome } : {}),
  ...(requestedEffort !== undefined ? { requestedEffort } : {}),
  ...(effectiveEffort !== undefined ? { effectiveEffort } : {}),
  endedAt: new Date(now).toISOString(),
});

/**
 * What a job's report says when hobkin closed or died while the job lived (072-jobs-live-until-done): that it was cut
 * off and not started again, then what its agent last said, if anything.
 */
export function cutOffReport(said) {
  const cutOff = 'This job was cut off when hobkin closed or restarted, before its agent said it was done. Nothing started it again.';
  const last = said?.trim();
  return last ? `${cutOff}\n\nWhat it said last:\n\n${last}` : cutOff;
}

/**
 * What a session's end leaves: its failed run report or last reply when it wrote none, and its end in the session log. The run
 * posts its own notice and report, so the session log's would say it twice. A session whose brief named a task class counts in it:
 * clean once it completed, and an override when the user stopped it. One cut off when hobkin closed or restarted counts nothing,
 * since the work was not judged.
 */
export function endSessionJob(root, session, run) {
  const report = run?.result?.status === 'failed' ? runReport(run.result) : run?.result?.text;
  if (!existsSync(session.report) && report) writeFileSync(session.report, report, { mode: 0o600 });
  const userStop = run?.userStop && run.status === 'interrupted'
    ? { runId: run.id, reason: run.userStop.reason } : undefined;
  const reportRef = run && reportTriage(run)?.level === 'useful' ? reportNoticeId(run.id) : undefined;
  const requestedEffort = run?.requestedEffort ?? run?.result?.requestedEffort ?? session.effort;
  const effectiveEffort = run?.result?.effectiveEffort !== undefined ? run.result.effectiveEffort : run?.effectiveEffort;
  recordSessionEnd({
    ...session,
    reportRef,
    userStop,
    outcome: run?.status,
    ...(requestedEffort !== undefined ? { requestedEffort } : {}),
    ...(effectiveEffort !== undefined ? { effectiveEffort } : {}),
  });
  const { taskClass } = readLogData(root).byName.get(session.name) ?? {};
  const outcome = judged(run, userStop);
  if (taskClass && outcome) noteOutcome(root, taskClass, outcome);
  markPosted(root, [session]);
}

/** The outcome a session's end counts in its task class, or null when nobody judged the work. */
function judged(run, userStop) {
  if (userStop) return { clean: false, override: true };
  if (run?.status === 'interrupted') return null;
  return { clean: run?.status === 'completed' };
}

const logCache = new Map();
function readLogData(root) {
  const file = join(folderOf(root), LOG);
  return readVersioned(logCache, file, () => {
    const byName = new Map();
    let raw;
    try {
      raw = readFileSync(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return { byName: new Map(), ended: [] };
      throw error;
    }
    for (const line of raw.split('\n')) {
      if (!line) continue;
      try {
        const event = JSON.parse(line);
        byName.set(event.name, { ...byName.get(event.name), ...event });
      } catch {
        // A line cut short by a crash costs that line and nothing else.
      }
    }
    const ended = [];
    for (const session of byName.values()) {
      if (session.endedAt) ended.push(session);
    }
    return { byName, ended };
  }, 64);
}

const endedSessions = root => readLogData(root).ended;

// A report is the agent's own file, so only the start of it is read, and one that cannot be read counts as none.
function reportBody({ report }) {
  try {
    const descriptor = openSync(report, 'r');
    try {
      const stat = fstatSync(descriptor);
      if (stat.isFile() && stat.size === 0) return '';
      const target = stat.isFile() ? Math.min(stat.size, MOST_READ_BYTES) : MOST_READ_BYTES;
      const bytes = Buffer.allocUnsafe(target);
      let total = 0;
      while (total < target) {
        const read = readSync(descriptor, bytes, total, target - total, total);
        if (read <= 0) break;
        total += read;
      }
      return bytes.subarray(0, total).toString('utf8');
    } finally {
      closeSync(descriptor);
    }
  } catch {
    return '';
  }
}

/** What happened, from the first line or two of the report, with its Markdown left out. An empty string means the session wrote none. */
function firstLines(body) {
  const lines = body.split('\n').map(line => line.replace(/^[#>*\s-]+/, '').replaceAll('**', '').trim()).filter(Boolean);
  return lines.slice(0, LINES_SAID).join(' ').slice(0, LONGEST_LINE);
}

const withWhatItSaid = session => {
  const body = reportBody(session);
  return { ...copyJson(session), body, said: firstLines(body) };
};

/**
 * What Chat has yet to hear. Each report is kept with the others now, so it stays readable whatever becomes of the session's folder.
 * One that found nothing new is no report, so none is kept for it.
 */
export function sessionsToPost(root) {
  const sessions = endedSessions(root).filter(({ posted }) => !posted).map(withWhatItSaid);
  for (const session of sessions) {
    if (session.said && !saysNothingNew(session)) saveReport(root, reportId(session.name), session.body);
  }
  return sessions;
}

export const sessionNotice = ({ name, title, said, endedAt }) => ({
  id: `notice:session:${name}`,
  role: 'notice',
  content: said ? `${title ?? name}: ${said}` : `${title ?? name} stopped without a report.`,
  tone: said ? 'useful' : 'critical',
  at: endedAt,
});

/** Marked only once the view holding the notice is saved, so a crash in between posts it again rather than never. Its id stops a second copy. */
export const markPosted = (root, sessions) => appendMany(folderOf(root), sessions.map(({ name }) => ({ name, posted: true })));

const reportOf = ({ name, title, endedAt, outcome = 'completed' }, body) => ({
  id: reportId(name),
  title: title ?? name,
  // Read as work done, which is what the Reports tab sorts by.
  scheduleId: 'work.session',
  at: endedAt,
  body,
  outcome,
});

/** Sessions join Reports like any other run. Only one that wrote a report has anything to open. */
export function sessionReports(root, deleted) {
  const reports = [];
  for (const session of endedSessions(root)) {
    const id = reportId(session.name);
    if (deleted.has(id)) continue;
    const body = readReport(root, id, null);
    if (body !== null) reports.push(reportOf(session, body));
  }
  return reports;
}

/**
 * A session the user stopped is over, whatever its report says: the report holds its words from before the stop, and its schedules
 * end with it (`agent-schedule-runner.mjs`).
 */
const stopped = ({ runId, reason }, title, reported) => [
  `The user stopped run ${runId} (${title}). ${reason}`,
  ...(reported ? ['Its report was written before the stop, so what it says about owning, waiting or watching no longer holds.'] : []),
  'Its schedules ended with it. Do not retry or restart this stopped work unless the user explicitly asks. Partial results are retained.',
].join(' ');

// A failed session is told with its outcome, its brief and its tier, so its starter can start it again from the same brief.
const toldToMainAgent = ({ name, title, cwd, brief, said, report, reportRef, endedAt, userStop, outcome, tier, selection, requestedEffort, effectiveEffort }) => ({
  ...(reportRef ? { reportRef } : {}),
  name,
  title: title ?? name,
  ...(cwd ? { cwd } : {}),
  endedAt,
  said: userStop ? stopped(userStop, title ?? name, Boolean(said)) : said || 'It stopped without a report.',
  ...(userStop ? { stopRunId: userStop.runId, ...(brief ? { brief } : {}) } : {}),
  ...(outcome === 'failed' ? { outcome, ...(brief ? { brief } : {}), ...(tier ? { tier } : {}) } : {}),
  ...(selection ? { selection } : {}),
  ...(requestedEffort !== undefined ? { requestedEffort } : {}),
  ...(effectiveEffort !== undefined ? { effectiveEffort } : {}),
  report: said ? report : null,
});

/** What the main agent has yet to hear. `said` is what it can repeat, and `report` the file to open for the rest. */
export function sessionsToTell(root) {
  const unheard = endedSessions(root).filter(({ heard }) => !heard).slice(0, MOST_IN_A_NOTE);
  return unheard.map(withWhatItSaid).map(toldToMainAgent);
}

export const markHeard = (root, sessions) => appendMany(folderOf(root), sessions.map(({ name }) => ({ name, heard: true })));

/** Sessions started with `--wake` that have ended, whose starter has not had its turn about them yet. */
export function sessionsToWake(root) {
  const due = endedSessions(root).filter(({ wake, woken }) => wake && !woken).slice(0, MOST_IN_A_NOTE);
  return due.map(withWhatItSaid).map(toldToMainAgent);
}

export const markWoken = (root, sessions) => appendMany(folderOf(root), sessions.map(({ name }) => ({ name, woken: true })));
