import { resolveDataRoot } from './migration/admission.mjs';
import { readLocalReportInventory } from './view.mjs';
import { readReport, readShortReport } from './reports.mjs';
import { reportReadStates } from './telemetry.mjs';
import { validCategory } from './routine-categories.mjs';
import { readSavedRunOutline, validOutlineReportId } from './report-outline-client.mjs';

const FILTER_HELP = '[--title TEXT] [--routine ID] [--kind all|scheduled|done] [--category SLUG] [--unread]';
export const REPORT_READER_HELP = `reports list ${FILTER_HELP} [--json] | reports show ID [--short|--full] [--json] | reports latest ${FILTER_HELP} [--short|--full] [--json] | reports saved-run REPORT_ID [--json]`;
export const reportReaderAction = action => ['list', 'show', 'latest', 'saved-run'].includes(action);
// JSON preserves these characters on parse, but does not put terminal controls or directional overrides on the wire.
const control = /[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g;
const escaped = character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`;
const oneLine = value => String(value ?? '').replace(control, escaped);
const readableBody = value => String(value ?? '').replace(control, character => character === '\n' || character === '\t' ? character : escaped(character));
const asJson = value => `${JSON.stringify(value, null, 2).replace(control, character => character === '\n' ? character : escaped(character))}\n`;

function parseReader(args) {
  const [action, ...rest] = args;
  const words = [];
  const flags = new Set();
  const filters = new Map();
  const discovery = action === 'list' || action === 'latest';
  const valueFlags = discovery ? ['--title', '--routine', '--kind', '--category'] : [];
  const allowed = ['--json', ...(discovery ? ['--unread'] : []), ...(action === 'latest' || action === 'show' ? ['--short', '--full'] : [])];
  const usage = (message = '') => Error(`${message ? `${message}\n` : ''}Usage: hobkin ${REPORT_READER_HELP}`);
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (valueFlags.includes(arg)) {
      if (filters.has(arg)) throw usage(`${arg} can only be used once.`);
      const value = rest[++i];
      if (!value?.trim() || value.startsWith('-')) throw usage(`${arg} needs a value.`);
      filters.set(arg, value);
    } else if (!arg.startsWith('-')) words.push(arg);
    else if (!allowed.includes(arg) || flags.has(arg)) throw usage();
    else flags.add(arg);
  }
  if (words.length !== (action === 'show' || action === 'saved-run' ? 1 : 0) || (flags.has('--short') && flags.has('--full'))) throw usage();
  const kind = filters.get('--kind') ?? 'all';
  const category = filters.get('--category');
  if (!['all', 'scheduled', 'done'].includes(kind)) throw usage('--kind must be all, scheduled or done.');
  if (category !== undefined && !validCategory(category)) throw usage('--category needs a category slug (e.g. code, work or catch-up).');
  return { action, id: words[0], unread: flags.has('--unread'), json: flags.has('--json'), format: flags.has('--short') ? 'short' : 'full',
    search: filters.get('--title')?.trim().toLowerCase(), routine: filters.get('--routine'), kind, category };
}

// Match Reports UI's kindOf/categoryOf (including older snapshots that had no resolved category).
const kindOf = ({ scheduleId }) => {
  if (scheduleId === 'catch-up') return 'catch-up';
  const schedule = String(scheduleId ?? '');
  return schedule.startsWith('work.') || schedule.startsWith('session.') ? 'done' : 'scheduled';
};
const categoryOf = report => {
  if (typeof report.category === 'string' && report.category.trim()) return report.category.trim();
  if (report.scheduleId === 'catch-up') return 'catch-up';
  if (report.scheduleId === 'dream' || report.scheduleId === 'daily/dream') return 'dream';
  return kindOf(report) === 'done' ? 'work' : 'general';
};
const metadata = report => {
  const { id, title, at, read, outcome, scheduleId } = report;
  return { id, title, at, read, outcome, scheduleId, kind: kindOf(report), category: categoryOf(report) };
};
const compareReports = (a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export async function readReportCommand(requestedRoot, args, output) {
  const { action, id, unread, json, format, search, routine, kind, category } = parseReader(args);
  if (action === 'saved-run') {
    if (!validOutlineReportId(id)) throw Error('Invalid report ID. Use the exact ID from hobkin reports list.');
    const outline = await readSavedRunOutline(requestedRoot, id);
    const guidance = `For the published report, use hobkin reports show ${id}. For the transcript, open Reports in the human Hobkin window for this home, choose ${id}, and open its Saved run view if available.`;
    if (!outline) {
      // Keep the offline inventory diagnostic, but never try to open a saved branch here.
      let known;
      if (outline === undefined) {
        try { known = readLocalReportInventory(requestedRoot).some(row => row.id === id); } catch { /* generic fallback */ }
      }
      throw Error(`${known === false ? 'Unknown report ID. ' : ''}Saved run outline for ${id} is unavailable in the shell. ${guidance}`);
    }
    const { total, omitted, skippedFinal, entries } = outline;
    output.write(json ? asJson(outline) : `Saved run outline for ${id} (${total} entries, ${omitted} omitted; final response ${skippedFinal ? 'skipped' : 'not skipped'}).\n${entries.map(({ kind, at, tool }) => `${at ?? '—'}  ${kind}${tool ? `  ${tool}` : ''}\n`).join('')}\n${guidance}\n`);
    return 0;
  }
  const root = resolveDataRoot(requestedRoot);
  const states = reportReadStates(root);
  const inventory = readLocalReportInventory(root);
  const narrowed = search || routine || kind !== 'all' || category;
  const empty = narrowed ? 'No reports match the filters.' : unread ? 'No unread reports.' : 'No reports.';

  if (action === 'show') {
    const found = inventory.find(entry => entry.id === id);
    if (!found) throw Error(`Unknown report ID: ${oneLine(id)}`);
    const { readState: _readState, ...rest } = found;
    const report = { ...rest, read: states.get(found.id) ?? 'unread' };
    // Use the private short file, not a potentially stale short in the saved dashboard. Never ask a model for it.
    const body = format === 'short' ? readShortReport(root, report.id) : readReport(root, report.id, report.body);
    if (format === 'short' && !body?.trim()) throw Error(`No stored short version for ${oneLine(report.id)}. Use --full to read the report.`);
    if (typeof body !== 'string') throw Error(`No stored full text for ${oneLine(report.id)}.`);
    // Preserve the selected text verbatim in structured output, with only its metadata (not another report version).
    const { short: cachedShort, ...stored } = report;
    const result = { ...stored, format, body };
    output.write(json ? asJson(result) : `${oneLine(report.title)}  [${report.read}; ${format}]\n${oneLine(report.id)}  ${oneLine(report.at)}\n\n${readableBody(body)}${body.endsWith('\n') ? '' : '\n'}`);
    return 0;
  }

  const matchesFilter = (entry, read, entryKind, entryCategory) => (!unread || read === 'unread')
    && (!search || String(entry.title ?? '').toLowerCase().includes(search))
    && (routine === undefined || entry.scheduleId === routine)
    && (kind === 'all' || entryKind === kind)
    && (category === undefined || entryCategory === category);

  if (action === 'latest') {
    let best = null;
    let bestMs = -Infinity;
    for (const entry of inventory) {
      const read = states.get(entry.id) ?? 'unread';
      const entryKind = kindOf(entry);
      const entryCategory = categoryOf(entry);
      if (!matchesFilter(entry, read, entryKind, entryCategory)) continue;
      const atMs = Date.parse(entry.at) || 0;
      if (!best || atMs > bestMs || (atMs === bestMs && entry.id < best.id)) {
        const { readState: _readState, ...rest } = entry;
        best = { ...rest, read };
        bestMs = atMs;
      }
    }
    if (!best) {
      output.write(json ? asJson(null) : `${empty}\n`);
      return 0;
    }
    // Use the private short file, not a potentially stale short in the saved dashboard. Never ask a model for it.
    const body = format === 'short' ? readShortReport(root, best.id) : readReport(root, best.id, best.body);
    if (format === 'short' && !body?.trim()) throw Error(`No stored short version for ${oneLine(best.id)}. Use --full to read the report.`);
    if (typeof body !== 'string') throw Error(`No stored full text for ${oneLine(best.id)}.`);
    // Preserve the selected text verbatim in structured output, with only its metadata (not another report version).
    const { short: cachedShort, ...stored } = best;
    const result = { ...stored, format, body };
    output.write(json ? asJson(result) : `${oneLine(best.title)}  [${best.read}; ${format}]\n${oneLine(best.id)}  ${oneLine(best.at)}\n\n${readableBody(body)}${body.endsWith('\n') ? '' : '\n'}`);
    return 0;
  }

  const matched = [];
  for (const entry of inventory) {
    const read = states.get(entry.id) ?? 'unread';
    const entryKind = kindOf(entry);
    const entryCategory = categoryOf(entry);
    if (!matchesFilter(entry, read, entryKind, entryCategory)) continue;
    const { readState: _readState, ...rest } = entry;
    matched.push({
      report: { ...rest, read },
      atMs: Date.parse(entry.at) || 0,
      kind: entryKind,
      category: entryCategory,
    });
  }
  matched.sort((a, b) => b.atMs - a.atMs || (a.report.id < b.report.id ? -1 : a.report.id > b.report.id ? 1 : 0));
  output.write(json
    ? asJson(matched.map(({ report, kind: entryKind, category: entryCategory }) => ({
      id: report.id,
      title: report.title,
      at: report.at,
      read: report.read,
      outcome: report.outcome,
      scheduleId: report.scheduleId,
      kind: entryKind,
      category: entryCategory,
    })))
    : matched.length
      ? `${matched.map(({ report, kind: entryKind, category: entryCategory }) => `${oneLine(report.at)}  [${report.read}]  ${oneLine(report.title)}  (${oneLine(report.id)})  [${oneLine(report.scheduleId ?? '—')}; ${entryKind}; ${oneLine(entryCategory)}]`).join('\n')}\n`
      : `${empty}\n`);
  return 0;
}
