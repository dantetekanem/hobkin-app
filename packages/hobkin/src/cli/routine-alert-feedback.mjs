import { currentRoutineAlerts } from './routine-alerts.mjs';

export function answerRoutineAlert(runs, schedules, deleted, { scheduleId, runId, blockId, driftId, action }, now) {
  const alert = currentRoutineAlerts(Object.values(runs), schedules, deleted).find(signal => signal.routineId === scheduleId);
  if (!alert || alert.runId !== runId || alert.kind === 'routine' || alert.blockId !== blockId || alert.driftId !== driftId || !['end', 'still'].includes(action)) {
    throw Error('This routine alert is no longer current.');
  }
  const latest = runs[runId];
  if (latest.routineAlertAnswer?.action === action) return;
  if (latest.routineAlertAnswer) throw Error('This routine alert has already been answered.');
  latest.routineAlertAnswer = { action, answeredAt: new Date(now).toISOString() };
}

/** A bounded summary of user answers, never agent-authored results alone. */
export function routineAlertDispositions(orderedRuns) {
  const dispositions = [];
  const seen = new Set();
  for (const run of orderedRuns) {
    if (!run.result?.routineAlert || run.result.routineAlert.kind === 'routine' || !run.routineAlertAnswer) continue;
    const { blockId, driftId } = run.result.routineAlert;
    const { action, answeredAt } = run.routineAlertAnswer;
    const key = JSON.stringify([blockId, driftId]);
    if (seen.has(key)) continue;
    seen.add(key);
    dispositions.push({ blockId, driftId, action, answeredAt });
    if (dispositions.length === 20) break;
  }
  return dispositions;
}
