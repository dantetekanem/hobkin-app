import { resolveDataRoot } from './migration/admission.mjs';
import { readLocalReportInventory } from './view.mjs';
import { readReport, readShortReport } from './reports.mjs';
import { reportReadStates } from './telemetry.mjs';

export const REPORT_READER_HELP = 'reports list [--unread] [--json] | reports show ID [--short|--full] [--json] | reports latest [--unread] [--short|--full] [--json]';
export const reportReaderAction = action => ['list', 'show', 'latest'].includes(action);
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
  const allowed = ['--json', ...(action !== 'show' ? ['--unread'] : []), ...(action !== 'list' ? ['--short', '--full'] : [])];
  const usage = () => Error(`Usage: hobkin ${REPORT_READER_HELP}`);
  for (const arg of rest) {
    if (!arg.startsWith('-')) words.push(arg);
    else if (!allowed.includes(arg) || flags.has(arg)) throw usage();
    else flags.add(arg);
  }
  if (words.length !== (action === 'show' ? 1 : 0) || (flags.has('--short') && flags.has('--full'))) throw usage();
  return { action, id: words[0], unread: flags.has('--unread'), json: flags.has('--json'), format: flags.has('--short') ? 'short' : 'full' };
}

const metadata = ({ id, title, at, read, outcome }) => ({ id, title, at, read, outcome });
const compareReports = (a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export function readReportCommand(requestedRoot, args, output) {
  const { action, id, unread, json, format } = parseReader(args);
  const root = resolveDataRoot(requestedRoot);
  const states = reportReadStates(root);
  const reports = readLocalReportInventory(root).map(({ readState, ...report }) => ({ ...report, read: states.get(report.id) ?? 'unread' }))
    .filter(report => !unread || report.read === 'unread').sort(compareReports);
  const empty = unread ? 'No unread reports.' : 'No reports.';
  if (action === 'list') {
    output.write(json ? asJson(reports.map(metadata)) : reports.length
      ? `${reports.map(report => `${oneLine(report.at)}  [${report.read}]  ${oneLine(report.title)}  (${oneLine(report.id)})`).join('\n')}\n`
      : `${empty}\n`);
    return 0;
  }

  const report = action === 'show' ? reports.find(report => report.id === id) : reports[0];
  if (!report) {
    if (action === 'show') throw Error(`Unknown report ID: ${oneLine(id)}`);
    output.write(json ? asJson(null) : `${empty}\n`);
    return 0;
  }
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
