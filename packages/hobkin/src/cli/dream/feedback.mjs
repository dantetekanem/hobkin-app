import { lstatSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { scheduleDefinition } from '../checks.mjs';
import { learningEnabled } from '../config.mjs';
import { clearedLookup, readActions } from '../learning/store.mjs';
import { reportTriage } from '../reports.mjs';
import { runSteps } from '../run-steps.mjs';
import { runTokenCount } from '../usage.mjs';
import { readDreamJournal } from './apply.mjs';
import { dreamPaths } from './config.mjs';
import { isPrivateCategory } from './gather.mjs';

const JOURNALS = 14;
const ROUTINES = 12;
const SAMPLE = 5;
const MAX_RUNS = 10000;
const WINDOW = 30 * 86400000;
const JOB = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

// A lesson is one routine's note revision in a completed Deep Dream, not each file or batch.
// Use the newest revision only. Neither a partial write nor an undo revives an older comparison.
function recentLessons(root, schedules, now, lastDreamId) {
  const { dir } = dreamPaths(root);
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return { lessons: [] };
  const names = readdirSync(dir).filter(name => /^dream-\d{4}-\d{2}-\d{2}-[a-f0-9]{8}\.json$/.test(name));
  const journals = [];
  let unreadable = 0;
  // The random suffix doesn't order two journals from the same day. Always include the last one.
  const last = `${lastDreamId}.json`;
  const recent = names.filter(name => name !== last).sort();
  if (names.includes(last)) recent.push(last);
  for (const name of recent.slice(-JOURNALS)) {
    const id = name.slice(0, -5);
    const journal = readDreamJournal(root, id);
    const start = Date.parse(journal?.startedAt);
    const end = Date.parse(journal?.finishedAt);
    if (journal?.id !== id || !Array.isArray(journal.routineFiles) || !(start <= end)) {
      unreadable++;
      continue;
    }
    if (end < now && end >= now - WINDOW) journals.push({ journal, start, end });
  }
  const shared = new Map(schedules.filter(s => !isPrivateCategory(s.category)).map(s => [s.id, s]));
  const lessons = [];
  for (const { journal, start, end } of journals.sort((a, b) => b.end - a.end)) {
    for (const file of journal.routineFiles) {
      const id = file?.routineId;
      const schedule = shared.get(id);
      if (!schedule || !['dream.md', 'warm.md'].includes(file.file) || typeof file.after !== 'string' || file.before === file.after) continue;
      shared.delete(id);
      if (journal.partial || journal.undoneAt) continue;
      lessons.push({ id, dreamId: journal.id, start, end, definition: scheduleDefinition(schedule) });
    }
  }
  const previous = journals.find(entry => entry.journal.id === lastDreamId)?.journal.feedback;
  return { lessons: lessons.slice(0, ROUTINES), omitted: Math.max(0, lessons.length - ROUTINES), unreadable, previous };
}

// Only completed, identical direct search calls in one saved routine session. Never retain
// queries or results. A missing, oversized or unusable trace is not a zero-search run.
function searchCounter(root) {
  const jobs = join(root, 'jobs');
  const available = lstatSync(jobs, { throwIfNoEntry: false })?.isDirectory();
  let remaining = 8 * 1024 * 1024;
  return run => {
    if (!available || run.legacy || run.harness !== 'pi' || !JOB.test(run.harnessId)) return null;
    try {
      const path = join(jobs, `${run.harnessId}.jsonl`);
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.nlink !== 1 || stat.size > Math.min(remaining, 512 * 1024)) return null;
      remaining -= stat.size;
      const steps = runSteps(path);
      if (!steps.length) return null;
      const seen = new Set();
      let repeats = 0;
      for (const step of steps) {
        if (step.kind !== 'tool' || !['web_search', 'agentic_search'].includes(step.name)) continue;
        if (step.state !== 'completed' || !step.input) return null;
        const key = `${step.name}:${step.input}`;
        if (seen.has(key)) repeats++;
        seen.add(key);
      }
      return repeats;
    } catch {
      return null;
    }
  };
}

function missingCoverage({ status, result }) {
  if (!['completed', 'no_change', 'failed'].includes(status)) return true;
  const { omissions, coverage, outcome } = result ?? {};
  return outcome === 'not_run' || coverage === 'partial' || coverage?.complete === false
    || Boolean(omissions && Object.keys(omissions).length);
}

function knownCause(run) {
  const cause = run.result?.routineFailure?.cause;
  return run.status === 'failed' && typeof cause === 'string' && cause !== 'unknown' ? cause : null;
}

function sample(runs, searches, rejected) {
  let failures = 0, gaps = 0, tokens = 0, metered = 0, repeats = 0, traces = 0, signals = 0;
  const causes = new Map();
  for (const run of runs) {
    const { status } = run;
    if (status === 'failed' || reportTriage(run)?.level === 'blocked') failures++;
    if (missingCoverage(run)) gaps++;
    const cause = knownCause(run);
    if (cause) causes.set(cause, (causes.get(cause) ?? 0) + 1);
    const count = runTokenCount(run);
    if (count !== undefined) { tokens += count; metered++; }
    const repeated = searches(run);
    if (repeated !== null) { repeats += repeated; traces++; }
    if (rejected?.has(run.id)) signals++;
  }
  const counts = [...causes.values()];
  const diagnosed = counts.reduce((a, b) => a + b, 0);
  const repeatedCause = failures && !diagnosed ? null : counts.filter(n => n > 1).reduce((a, b) => a + b, 0);
  return {
    runs: runs.length, runIds: runs.map(run => run.id), failures, gaps, repeatedCause, diagnosed,
    tokens: metered ? Math.round(tokens / metered) : null, metered,
    repeats: traces ? repeats : null, traces, signals: rejected && runs.length ? signals : null,
  };
}

// One immutable runtime snapshot includes quiet runs as well as reports. Do not add reports,
// hot episodes or telemetry copies of those same runs to either denominator.
function compare(root, lessons, runs, now) {
  const byRoutine = new Map(lessons.map(lesson => [lesson.id, {
    ...lesson, baseline: [], followUp: [], excluded: 0, skipped: 0,
  }]));
  const seen = new Set();
  const keys = Object.keys(runs);
  for (const key of keys.slice(-MAX_RUNS)) {
    const run = runs[key];
    const row = byRoutine.get(run?.scheduleId);
    if (!row || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,199}$/.test(run.id ?? '') || seen.has(run.id)
      || run.kind !== 'background' || run.work || run.hobkin || run.parentRunId) continue;
    const start = Date.parse(run.startedAt);
    const end = Date.parse(run.finishedAt);
    if (!(end >= row.start - WINDOW && end <= now)) continue;
    seen.add(run.id);
    if (run.definition !== row.definition || (run.trigger ?? 'scheduled') !== 'scheduled' || !(start <= end)) row.excluded++;
    else if (run.result?.noModel) row.skipped++;
    else if (end < row.start) row.baseline.push(run);
    else if (start > row.end) row.followUp.push(run);
    else row.excluded++;
  }
  const actions = learningEnabled(root) ? readActions(root) : null;
  const cleared = clearedLookup(actions?.clears ?? []);
  const searches = searchCounter(root);
  const newest = (a, b) => b.finishedAt.localeCompare(a.finishedAt);
  const rows = [...byRoutine.values()].map(({ id, dreamId, baseline, followUp, excluded, skipped }) => {
    const before = baseline.sort(newest).slice(0, SAMPLE);
    const after = followUp.sort(newest).slice(0, SAMPLE);
    const selected = [...before, ...after];
    const since = cleared(id);
    const rejected = actions && selected.some(run => actions.rejected.has(run.id))
      && selected.every(run => Date.parse(run.finishedAt) > since) ? actions.rejected : null;
    const bindings = new Set(selected.map(run => JSON.stringify([
      run.result?.performance?.engine ?? run.harness, run.result?.performance?.model ?? run.model,
      run.result?.effectiveEffort ?? run.effectiveEffort ?? run.effort,
    ])));
    const causes = new Set(before.map(knownCause).filter(Boolean));
    const recurring = after.filter(run => causes.has(knownCause(run))).length;
    return {
      id, dreamId, recurring, excluded, skipped, mixed: bindings.size > 1, outside: baseline.length + followUp.length - selected.length,
      baseline: sample(before, searches, rejected), followUp: sample(after, searches, rejected),
    };
  });
  return { rows, limited: keys.length > MAX_RUNS };
}

/** Read-only report projection. No model inputs, feedback store, cursor or changes to old journals. */
export async function lessonFeedback(root, { runner, schedules, sources, now, lastDreamId }) {
  if (!sources.routines || !sources.telemetry) return { feedback: { gap: 'Routine or telemetry sources are off.' } };
  try {
    const { lessons, omitted, unreadable, previous } = recentLessons(root, schedules, now, lastDreamId);
    if (!lessons.length) return { feedback: { gap: unreadable ? 'Incomplete journal history.' : 'No recent shared note revisions to compare.' } };
    const runs = (await runner?.readDoc?.())?.runs;
    if (!runs) return { feedback: { gap: 'Run records unavailable.' } };
    const feedback = { ...compare(root, lessons, runs, now), omitted, unreadable };
    return { feedback, changed: JSON.stringify(previous) !== JSON.stringify(feedback) };
  } catch {
    return { feedback: { gap: 'Local evidence unavailable.' } };
  }
}

const pair = (a, b) => a === null && b === null ? 'unavailable' : `${a ?? 'unavailable'} → ${b ?? 'unavailable'}`;
const covered = (value, n, total) => n === total && total ? value : `${value ?? 'unavailable'} (${n}/${total})`;

function formatRow({ id, dreamId, baseline: a, followUp: b, excluded, skipped, mixed, outside, recurring }, incomplete) {
  const enough = a.runs >= 2 && b.runs >= 2;
  const delta = b.failures * a.runs - a.failures * b.runs;
  const rate = !enough ? 'insufficient runs' : incomplete || skipped || a.gaps || b.gaps ? 'incomplete coverage' : mixed ? 'settings differ'
    : delta === 0 ? 'same rate' : delta < 0 ? 'lower rate' : 'higher rate';
  const metric = (key, coverage) => a[key] === null && b[key] === null ? 'unavailable'
    : pair(covered(a[key], a[coverage], a.runs), covered(b[key], b[coverage], b.runs));
  const limits = [
    excluded && `${excluded} excluded`, skipped && `${skipped} not dispatched`,
    outside && `${outside} outside sample`, mixed && 'model settings varied',
  ].filter(Boolean);
  const facts = [
    `baseline ${a.runs}, follow-up ${b.runs}${limits.length ? ` (${limits.join(', ')})` : ''}`,
    `failed or blocked ${pair(a.runs ? a.failures : null, b.runs ? b.failures : null)} (${rate})`,
  ];
  if (a.failures || b.failures) {
    const diagnosed = a.diagnosed < a.failures || b.diagnosed < b.failures
      ? ` (${a.diagnosed + b.diagnosed}/${a.failures + b.failures} diagnosed)` : '';
    facts.push(`runs with a repeated cause ${pair(a.runs ? a.repeatedCause : null, b.runs ? b.repeatedCause : null)}${diagnosed}`);
    if (recurring) facts.push(`${recurring} follow-up${recurring === 1 ? '' : 's'} matched a baseline error cause`);
  }
  facts.push(
    `recorded coverage gaps ${pair(a.runs ? a.gaps : null, b.runs ? b.gaps : null)}`,
    `tokens per run ${metric('tokens', 'metered')}`,
    `repeat searches ${metric('repeats', 'traces')}`,
    `rejection signals ${pair(a.signals, b.signals)}`,
  );
  return `- **${id}** (\`${dreamId}\`): ${facts.join('; ')}.`;
}

export function formatFeedback({ gap, rows, omitted, unreadable, limited }) {
  if (gap) return ['', `Lesson follow-up: ${gap}`];
  const lines = [
    '', '### Lesson follow-up', '',
    `Before → after the latest note per routine in up to ${JOURNALS} recent Deep Dreams. Each side shows up to ${SAMPLE} recent scheduled runs within 30 days of the note, with the same routine definition. A change does not prove the note was used or caused it.`,
    '', ...rows.map(row => formatRow(row, unreadable || limited)), '',
    'Fractions show available records. Tokens exclude cache reads. Repeat searches are identical direct web or code searches within a run, not necessarily waste. Recorded rejections signal possible report corrections, not verified mistakes. Missing evidence is not success.',
  ];
  if (limited) lines.push(`Run history limited to ${MAX_RUNS} records.`);
  if (omitted || unreadable) lines.push(`${omitted} routines over the limit; ${unreadable} unreadable journals.`);
  return lines;
}
