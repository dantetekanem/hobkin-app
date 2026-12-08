export const LIST_USAGE = 'hobkin proof list [--project P] [--item I] [--json]';
export const SHOW_USAGE = 'hobkin proof show RUN [--view summary|trace|graph|math] [--json]';

const VIEWS = new Set(['summary', 'trace', 'graph', 'math']);
const isValue = value => typeof value === 'string' && value.length > 0 && !value.startsWith('-');

/** Inspection options describe a query only; they cannot be passed into the check/stop runner. */
export function parseInspectArgs(command, args) {
  const show = command === 'show';
  if (!show && command !== 'list') throw Error(`${LIST_USAGE}\n${SHOW_USAGE}`);
  const usage = show ? SHOW_USAGE : LIST_USAGE;
  const options = show ? { id: args[0], view: 'summary', json: false } : { json: false };
  if (show && !isValue(options.id)) throw Error(usage);
  const seen = new Set();
  for (let at = show ? 1 : 0; at < args.length; at++) {
    const flag = args[at];
    if (seen.has(flag)) throw Error(usage);
    seen.add(flag);
    if (flag === '--json') {
      options.json = true;
      continue;
    }
    const allowed = show ? flag === '--view' : flag === '--project' || flag === '--item';
    if (!allowed || !isValue(args[at + 1])) throw Error(usage);
    const value = args[++at];
    if (flag === '--view' && !VIEWS.has(value)) throw Error(usage);
    options[flag.slice(2)] = value;
  }
  return options;
}

// Escape terminal controls (including C1, bidi and Unicode line separators). JSON uses valid JSON
// escapes, preserving the original values for machine readers instead of deleting characters.
const escapeControls = text => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, char => char.split('').map(unit => `\\u${unit.charCodeAt(0).toString(16).padStart(4, '0')}`).join(''));
const safeText = value => escapeControls(String(value));
const safeJson = value => escapeControls(JSON.stringify(value));

function summaryLine(run) {
  const fields = [run.id, run.status, run.outcome, run.spec];
  if (run.project != null) fields.push(`project=${run.project}`);
  if (run.item != null) fields.push(`item=${run.item}`);
  if (run.truncated) fields.push('(some saved details truncated)');
  return fields.filter(value => value != null).map(safeText).join('  ');
}

/** Format projections rather than displaying unknown fields or raw artifact content. */
export function renderInspection(result, { json = false, view = 'summary' }) {
  if (json) return `${safeJson(result)}\n`;
  if (Array.isArray(result)) return result.length ? `${result.map(summaryLine).join('\n')}\n` : 'No matching proof runs.\n';

  const lines = [summaryLine(result)];
  if (result.status !== 'saved') lines.push('No complete saved result is available.');
  if (result.stats != null) lines.push(`Stats: ${safeJson(result.stats)}`);
  if (result.counts != null) lines.push(`Counts: ${safeJson(result.counts)}`);
  const measures = [['Trace states', result.traceLength], ['Graph nodes', result.graphNodes], ['Graph edges', result.graphEdges], ['Graph total', result.graphTotal], ['Definitions', result.definitionCount], ['Obligations', result.obligationCount]];
  for (const [label, value] of measures) if (value != null) lines.push(`${label}: ${safeText(value)}`);
  if (view !== 'summary') {
    const detail = result[view];
    lines.push(detail == null ? `${view} view unavailable in the saved result.` : `${view}: ${safeJson(detail)}`);
  }
  return `${lines.join('\n')}\n`;
}

export async function runInspectCommand(home, command, args, output) {
  const options = parseInspectArgs(command, args);
  const { listProofRecords, readProofRecord } = await import('./inspect-store.mjs');
  const { projectProofRecord } = await import('./inspect-views.mjs');
  let result;
  try {
    if (command === 'list') {
      const records = await listProofRecords(home);
      const matching = records.filter(record => (options.project === undefined || record.result?.project === options.project) && (options.item === undefined || record.result?.item === options.item));
      result = await Promise.all(matching.map(record => projectProofRecord(record, 'summary')));
    } else {
      const record = await readProofRecord(home, options.id);
      result = await projectProofRecord(record, options.view);
    }
  } catch (error) {
    throw Error(safeText(error instanceof Error ? error.message : error));
  }
  output.write(renderInspection(result, options));
  return 0;
}
