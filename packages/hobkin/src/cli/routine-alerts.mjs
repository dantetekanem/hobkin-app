// Only the last fenced request in a completed routine report can ask the window for attention.
// The runtime, not the agent's JSON, supplies the routine identity and timestamp. The window owns permission.
const id = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/.test(value);
const line = (value, most) => typeof value === 'string' && value.trim() && value.length <= most && !/[\x00-\x1f\x7f]/.test(value);

export function splitRoutineAlert(request, result) {
  if (request.kind !== 'background' || request.hobkin || request.work || !request.definition || !request.scheduleId || result.status !== 'completed' || typeof result.text !== 'string') return result;
  const marker = /(?:^|\r?\n)```hobkin-alert\r?\n([^\n]{1,2048})\r?\n```\s*$/.exec(result.text);
  if (!marker) return result;
  const text = result.text.slice(0, marker.index).trimEnd();
  try {
    const { type, blockId, driftId, title, body } = JSON.parse(marker[1]);
    if (text && ['focus-check', 'routine'].includes(type) && id(blockId) && id(driftId) && line(title, 80) && line(body, 240)) {
      return { ...result, text, routineAlert: { blockId, driftId, title: title.trim(), body: body.trim(), ...(type === 'routine' && { kind: 'routine' }) } };
    }
  } catch { /* An invalid request is ordinary report text. */ }
  return result;
}

/** A later finished check (including “Nothing new”) replaces its earlier signal. Never revive a deleted report. */
export function currentRoutineAlerts(runs, schedules, deleted) {
  const enabled = new Set(schedules.filter(schedule => schedule.enabled === true).map(schedule => schedule.id));
  const latest = new Map();
  for (const run of runs) {
    if (!enabled.has(run.scheduleId) || run.kind !== 'background' || run.work || run.hobkin || !run.definition || !run.finishedAt) continue;
    const prior = latest.get(run.scheduleId);
    if (!prior || run.finishedAt > prior.finishedAt) latest.set(run.scheduleId, run);
  }
  return [...latest.values()].flatMap(run => run.status === 'completed' && !deleted.has(run.id) && run.result?.routineAlert
    ? [{ ...run.result.routineAlert, routineId: run.scheduleId, runId: run.id, at: Date.parse(run.finishedAt) }] : []);
}
