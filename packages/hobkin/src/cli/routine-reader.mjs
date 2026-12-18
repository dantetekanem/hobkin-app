export const ROUTINE_READER_HELP = 'routines list [--json] | routines show ID [--json] | routines next [--days N] [--json]';
export const routineReaderAction = action => ['list', 'show', 'next'].includes(action);
const DAY_MS = 86_400_000;
const control = /[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g;
const escaped = character => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`;
const oneLine = value => String(value ?? '').replace(control, escaped);
const asJson = value => `${JSON.stringify(value, null, 2).replace(control, character => character === '\n' ? character : escaped(character))}\n`;

export function parseRoutineReader(args) {
  const [action, ...rest] = args;
  const usage = (detail = '') => Error(`${detail ? `${detail}\n` : ''}Usage: hobkin ${ROUTINE_READER_HELP}`);
  if (!routineReaderAction(action)) throw usage();
  let id;
  let days;
  let json = false;
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i];
    if (arg === '--json' && !json) json = true;
    else if (arg === '--days' && action === 'next' && days === undefined) {
      const value = rest[++i];
      if (!/^\d+$/.test(value ?? '') || Number(value) < 1 || Number(value) > 366) throw usage('--days must be an integer from 1 to 366.');
      days = Number(value);
    } else if (action === 'show' && id === undefined && arg.trim() && !arg.startsWith('-')) id = arg;
    else throw usage();
  }
  if (action === 'show' && id === undefined) throw usage();
  return { action, ...(action === 'show' ? { id } : {}), ...(action === 'next' ? { days: days ?? 7 } : {}), json };
}

function formatRoutine(row, now) {
  const occurrence = Date.parse(row.nextOccurrence ?? '');
  const overdue = row.state === 'scheduled' && occurrence < now;
  const label = row.nextOccurrence == null ? (row.state === 'scheduled' ? 'unknown' : 'not established') : `${row.nextOccurrence}${overdue ? ' (due or overdue)' : ''}`;
  const reports = row.reports.map(report => `    ${oneLine(report.title)}  (${oneLine(report.id)})  ${oneLine(report.date)} — hobkin ${oneLine(report.showCommand)}`);
  return [
    `${oneLine(row.title)}  (${oneLine(row.id)})`,
    `  State: ${oneLine(row.state)} · Next occurrence: ${oneLine(label)}`,
    ...(row.enabled === undefined ? [] : [`  Enabled: ${row.enabled ? 'yes' : 'no'} · Cadence: ${oneLine(row.cadence)}`]),
    row.reportsAvailable === false ? '  Report links unavailable.' : reports.length ? '  Reports:' : '  No saved reports.',
    ...reports,
  ].join('\n');
}

function upcoming(rows, days, now) {
  const end = now + days * DAY_MS;
  const matched = [];
  for (const row of rows) {
    const at = Date.parse(row.nextOccurrence ?? '');
    // The store's canonical next occurrence can be due or overdue; don't hide it.
    if (row.state !== 'scheduled' || !Number.isFinite(at) || at <= end) {
      matched.push({ row, sortKey: row.state === 'scheduled' && Number.isFinite(at) ? at : Infinity });
    }
  }
  matched.sort((a, b) => a.sortKey - b.sortKey || (a.row.id < b.row.id ? -1 : a.row.id > b.row.id ? 1 : 0));
  return matched.map(entry => entry.row);
}

/** Read the public projection only; do not start a routine or ask for a report to be generated. */
export async function runRoutineReader(requestedRoot, args) {
  const { action, id, days, json } = parseRoutineReader(args);
  const now = Date.now();
  const { readRoutineInventory } = await import('./routine-reader-store.mjs');
  const { status, routines: inventory } = await readRoutineInventory(requestedRoot, { now: new Date(now) });
  const routines = inventory.map(({ id, title, enabled, cadence, state, nextOccurrence, reports, reportsAvailable }) => ({
    id, title, enabled, cadence, state, nextOccurrence,
    reports: reports.map(({ id, title, date, showCommand }) => ({ id, title, date, showCommand })),
    ...(reportsAvailable === false ? { reportsAvailable: false } : {}),
  }));
  if (action === 'show') {
    if (status !== 'available') throw Error('Routine inventory unavailable; cannot look up this routine.');
    const matches = routines.filter(row => row.id === id);
    if (matches.length !== 1) throw Error(`${matches.length ? 'Ambiguous' : 'Unknown'} routine ID: ${oneLine(id)}. Use the exact ID from hobkin routines list.`);
    return json ? asJson({ status, routine: matches[0] }) : `Routine\n${formatRoutine(matches[0], now)}\n`;
  }
  const selected = action === 'next' ? upcoming(routines, days, now) : routines;
  const result = { status, ...(action === 'next' ? { days } : {}), routines: selected };
  if (json) return asJson(result);
  const heading = action === 'next' ? `Upcoming routines (next ${days} days)` : 'Routines';
  if (status !== 'available') return `${heading}\nRoutine inventory unavailable.\n`;
  if (!selected.length) return `${heading}\n${action === 'next' ? 'No routines in this window.' : 'No routines.'}\n`;
  return `${heading}\n${selected.map(row => formatRoutine(row, now)).join('\n\n')}\n`;
}
