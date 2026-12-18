import { readEvents } from './events.mjs';
import { DAYS_MAX } from './work/metrics.mjs';

export const REPORT_USAGE = 'Usage: hobkin models report [--days n] [--explain]\nDispatches and responses cannot be attributed to finished runs.';
export const UNUSED_HELP = 'unused: completed runs with no landing, decision or abandonment in the window.';
const dayMs = 86400000;
const decisions = { done_merged: 'landed', done_sent_back: 'sent_back', done_declined: 'declined', turn_abandoned: 'abandoned' };
const columns = ['landed', 'sent_back', 'declined', 'abandoned', 'failed', 'unused'];
const median = values => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted.length ? (sorted[Math.floor((sorted.length - 1) / 2)] + sorted[Math.floor(sorted.length / 2)]) / 2 : null;
};

export function modelsReport(root, { days = 30, now = Date.now() } = {}) {
  days = Math.min(days, DAYS_MAX);
  const since = now - days * dayMs;
  // A performance runId names a dispatch, not a finished work run. Only a finished receipt can establish this population.
  const runs = new Map();
  const windowEvents = [];
  for (const event of readEvents(root)) {
    const atMs = Date.parse(event.at);
    if (!(atMs <= now)) continue;
    const active = atMs >= since;
    if (event.type === 'run_finished' && event.id) {
      runs.set(event.id, { event, active, outcomes: new Set() });
    }
    if (active) windowEvents.push(event);
  }
  const uncredited = [];
  let named = 0;
  for (const event of windowEvents) {
    const outcome = decisions[event.type];
    if (!outcome) continue;
    const id = event.type === 'turn_abandoned' ? event.id : event.runId;
    if (id) named++;
    const run = runs.get(id);
    if (!run) { uncredited.push({ id, outcome, project: event.project, item: event.item, at: event.at }); continue; }
    run.active = true;
    run.outcomes.add(outcome);
  }
  const groups = new Map();
  for (const run of runs.values()) {
    if (!run.active) continue;
    const { model, effort, engine } = run.event;
    const key = JSON.stringify(model ? [engine ?? 'unknown', model, effort ?? 'unknown'] : ['unknown', 'unknown', 'unknown']);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(run);
  }
  const rows = [...groups].map(([key, own]) => {
    const [engine, model, effort] = JSON.parse(key);
    const behind = Object.fromEntries(columns.map(column => [column, []]));
    const fresh = [];
    let decided = 0;
    for (const { event, outcomes } of own) {
      const { id, status, tokens, tokenBasis } = event;
      const wasDecided = outcomes.size > 0;
      if (wasDecided) decided++;
      if (status === 'failed') outcomes.add('failed');
      if (status === 'completed' && !wasDecided) outcomes.add('unused');
      for (const outcome of outcomes) behind[outcome].push(id);
      // runTokenCount records fresh tokens; missing or unscoped receipts do not mean zero.
      if (outcomes.has('landed') && tokenBasis === 'run' && Number.isFinite(tokens) && tokens >= 0) fresh.push({ id, value: tokens });
    }
    const counts = Object.fromEntries(columns.map(column => [column, behind[column].length]));
    const denominator = counts.landed + counts.sent_back + counts.declined + counts.abandoned;
    return { engine, model, effort, runs: own.map(run => run.event.id), ...counts, decided,
      rate: decided >= 20 ? counts.landed / denominator : null,
      medianFresh: median(fresh.map(run => run.value)), behind, fresh };
  });
  return { days, since: new Date(since).toISOString(), until: new Date(now).toISOString(), rows, uncredited, named };
}

export function formatModelsReport(report, { explain = false } = {}) {
  const header = ['engine', 'model', 'effort', 'runs', ...columns, 'median fresh', 'rate'];
  const table = [header, ...report.rows.map(row => [row.engine, row.model, row.effort, row.runs.length,
    ...columns.map(column => row[column]), row.medianFresh ?? '-',
    row.rate === null ? 'too few to rate' : `${(row.rate * 100).toFixed(1)}%`])].map(row => row.map(String));
  const widths = header.map((_, index) => Math.max(...table.map(row => row[index].length)));
  const text = [`Models report, ${report.days} days: ${report.since} to ${report.until} (local events only)`];
  if (!report.named) text.push('Nothing in this window names the run that produced it, so nothing is credited yet');
  text.push(...table.map(row => row.map((value, index) => value.padEnd(widths[index])).join('  ').trimEnd()));
  if (report.rows.some(row => row.model === 'unknown')) text.push('unknown: finished runs with no recorded model; no model credit is inferred.');
  text.push(UNUSED_HELP, 'Rate: landed / (landed + sent_back + declined + abandoned); at least 20 decided runs. Medians use measured landed runs only.',
    `Uncredited decisions (missing run id or finished receipt): ${report.uncredited.length}`);
  if (explain) {
    for (const row of report.rows) {
      text.push(`\n${row.engine} / ${row.model} / ${row.effort}: ${row.decided} decided runs`, `  runs: ${row.runs.join(', ')}`);
      for (const column of columns) text.push(`  ${column}: ${row.behind[column].join(', ') || '-'}`);
      text.push(`  fresh: ${row.fresh.map(({ id, value }) => `${id}=${value}`).join(', ') || '-'}`);
    }
    for (const event of report.uncredited) text.push(`  ${event.outcome}: ${event.id ?? '-'} ${event.project ?? '-'}/${event.item ?? '-'} (${event.at})`);
  }
  return `${text.join('\n')}\n`;
}
