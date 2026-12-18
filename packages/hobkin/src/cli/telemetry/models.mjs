import { spanOf } from '../work/metrics.mjs';

export function modelRows(events) {
  const dispatches = new Map();
  for (const event of events) {
    if (event.type !== 'run_performance') continue;
    const key = JSON.stringify([event.runId, event.sessionId]);
    if (!dispatches.has(key)) dispatches.set(key, event);
  }
  const groups = Map.groupBy(dispatches.values(), event => JSON.stringify([event.model ?? null, event.effort ?? null]));
  return Array.from(groups, ([, rows]) => {
    const first = rows[0];
    const responses = rows.map(row => row.responses).filter(Number.isFinite);
    return { model: first.model ?? null, effort: first.effort ?? null, dispatches: rows.length,
      observedResponses: responses.length ? responses.reduce((sum, value) => sum + value, 0) : null,
      incompleteDispatches: rows.filter(row => row.incomplete || !Number.isFinite(row.responses)).length,
      elapsedMs: spanOf(rows.map(row => row.dispatchElapsedMs)), firstOutputMs: spanOf(rows.map(row => row.firstObservedOutputMs)) };
  });
}

export function modelsView(events) {
  const messages = events.filter(event => event.type === 'user_message_sent');
  return { models: modelRows(events), windowMessages: Object.fromEntries(Array.from(Map.groupBy(messages, event => event.source), ([source, rows]) => [source, rows.length])) };
}

// Only an explicit run or report link attributes a message. A simultaneous chat might be about another task.
export function taskActivities(events) {
  const runs = new Map();
  const byTask = new Map();
  for (const event of events) {
    if (!['run_started', 'run_finished'].includes(event.type) || !event.project || !event.item) continue;
    const key = JSON.stringify([event.project, event.item]);
    runs.set(event.id, key);
    // The director's outer run and its model dispatch have different ids. Older normal runs embedded the dispatch UUID.
    const harnessId = event.harnessId ?? /^work:[^:]+:[^:]+:([a-f0-9-]{36})$/.exec(event.id)?.[1];
    if (harnessId) runs.set(harnessId, key);
    if (!byTask.has(key)) byTask.set(key, []);
    byTask.get(key).push(event);
  }
  for (const event of events) {
    const run = event.type === 'user_message_sent' ? event.report ?? event.id
      : event.type === 'run_performance' ? event.ownedHelper?.rootId ?? event.runId : null;
    if (runs.has(run)) byTask.get(runs.get(run)).push(event);
  }
  return ({ project, item, filedAt }) => {
    const filedMs = Date.parse(filedAt);
    const rows = (byTask.get(JSON.stringify([project, item])) ?? []).filter(row => Date.parse(row.at) >= filedMs);
    return { runs: new Set(rows.filter(row => ['run_started', 'run_finished'].includes(row.type)).map(row => row.id)).size,
      windowMessages: rows.filter(row => row.type === 'user_message_sent').length, models: modelRows(rows) };
  };
}
