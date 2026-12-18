import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkHold } from './checks.mjs';
import { runOutcomeText } from './reports.mjs';

const OPENING = '<hobkin-hold>';
// Nothing sends these turns any more, and older conversations still hold them.
const WORK_STOP_OPENING = '<hobkin-work-stop>';
// A run from before the hold shows what the check could still do.
const RUNS_SHOWN = 3;
const TOOL_ERRORS_SHOWN = 6;
const MAX_REPORT_LENGTH = 2048;
const MAX_ERROR_LENGTH = 512;
// A turn that never finishes explained nothing, but it is not worth paying for without end.
const MAX_TURNS = 3;
const TURN_ID = /^hold:(.+):\d+$/;

export const isHoldBrief = text => [OPENING, WORK_STOP_OPENING].some(opening => text.startsWith(`${opening}\n`));

/** Receipts survive a restart, so a turn that finished is never repeated and one that was cut off is picked up. */
export function nextHoldTurn(holdId, runs) {
  const ids = Array.from({ length: MAX_TURNS }, (_, index) => `hold:${holdId}:${index + 1}`);
  const turns = runs.filter(run => ids.includes(run.id));
  if (turns.length === MAX_TURNS || turns.some(run => run.status === 'completed')) return null;
  return { id: ids[turns.length], resumed: turns.length > 0 };
}

/** Precomputes schedule-run and hold-turn indexes once across many `answeredUntil` calls. */
export function indexHoldRuns(runs) {
  const runsBySchedule = new Map();
  const holdTurnMaxByRun = new Map();
  for (const run of runs) {
    if (run.scheduleId !== undefined) {
      let list = runsBySchedule.get(run.scheduleId);
      if (!list) runsBySchedule.set(run.scheduleId, list = []);
      list.push(run);
    }
    const target = typeof run.id === 'string' ? run.id.match(TURN_ID)?.[1] : null;
    if (target) {
      const time = Date.parse(run.finishedAt ?? run.startedAt);
      const prev = holdTurnMaxByRun.get(target);
      if (prev === undefined) holdTurnMaxByRun.set(target, time);
      else if (Number.isNaN(prev) || Number.isNaN(time)) holdTurnMaxByRun.set(target, NaN);
      else if (time > prev) holdTurnMaxByRun.set(target, time);
    }
  }
  return { runsBySchedule, holdTurnMaxByRun };
}

/**
 * How far a check's plan speaks for it: up to the last turn about it, and for as long as its streak stands, even once a
 * wait runs out. A hold asks once, so a second question about the same runs would go behind that answer.
 */
export function answeredUntil(schedule, runs, index = null) {
  const ownRuns = index ? (index.runsBySchedule.get(schedule.id) ?? []) : null;
  // No wait has run out at time zero, so this asks only whether the streak stands.
  if (checkHold(schedule, ownRuns ?? runs, 0)) return Infinity;

  if (index) {
    let max = 0;
    for (const run of ownRuns) {
      const time = index.holdTurnMaxByRun.get(run.id);
      if (time === undefined) continue;
      if (Number.isNaN(time)) return NaN;
      if (time > max) max = time;
    }
    return max;
  }
  const own = new Set(runs.filter(run => run.scheduleId === schedule.id).map(run => run.id));
  const turns = runs.filter(run => own.has(run.id.match(TURN_ID)?.[1]));
  return Math.max(0, ...turns.map(run => Date.parse(run.finishedAt ?? run.startedAt)));
}

/** Code mode reports a failed call in its details, and its own result can still read as a success. */
function errorsIn(message) {
  const failedCalls = (message.details?.calls ?? []).filter(call => call.error);
  if (failedCalls.length) return failedCalls.map(call => ({ tool: call.name, error: String(call.error) }));
  if (!message.isError) return [];

  const text = message.content.filter(part => part.type === 'text').map(part => part.text).join('\n');
  return [{ tool: message.toolName, error: text }];
}

function errorsInLine(line) {
  try {
    const { message } = JSON.parse(line);
    return message?.role === 'toolResult' ? errorsIn(message) : [];
  } catch {
    // A crash can cut the last line short.
    return [];
  }
}

function toolErrors(transcript) {
  let text;
  try {
    text = readFileSync(transcript, 'utf8');
  } catch {
    // A run that never reached Pi left no transcript.
    return [];
  }
  return text.split('\n')
    .filter(line => line.includes('"toolResult"'))
    .flatMap(errorsInLine)
    .slice(-TOOL_ERRORS_SHOWN)
    .map(({ tool, error }) => ({ tool, error: error.slice(0, MAX_ERROR_LENGTH) }));
}

function runDetails(root, run) {
  const transcript = join(root, 'jobs', `${run.harnessId}.jsonl`);
  return {
    finishedAt: run.finishedAt,
    trigger: run.trigger ?? 'scheduled',
    status: run.status,
    report: runOutcomeText(run).slice(0, MAX_REPORT_LENGTH),
    toolErrors: toolErrors(transcript),
    transcript,
  };
}

/**
 * What the main agent gets for a turn nobody typed. It stays out of Chat, and it holds what a check's own log leaves
 * out: the failing runs' reports and tool errors. Escaping `</` means a run's text can never end the block early.
 */
export function holdBrief(root, schedule, runs, { resumed = false } = {}) {
  const { id, title, path, nextRun } = schedule;
  const folder = join(root, 'checks', id);
  const latest = runs.filter(run => run.scheduleId === id && run.finishedAt)
    .toSorted((a, b) => a.finishedAt.localeCompare(b.finishedAt))
    .slice(-RUNS_SHOWN);
  const details = {
    routineId: id,
    title,
    reason: nextRun.reason,
    retriesAt: nextRun.at,
    routineFile: path,
    log: join(folder, 'log.md'),
    memory: join(folder, 'memory.md'),
    runs: latest.map(run => runDetails(root, run)),
    ...(resumed ? { resumed } : {}),
  };
  return `${OPENING}\n${JSON.stringify(details).replaceAll('</', '<\\/')}\n</hobkin-hold>`;
}
