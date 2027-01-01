import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDataRoot } from '../migration/admission.mjs';
import { readOperatorDream, applyOperatorDream, requiresDreamConsent } from './operator-config.mjs';
import { loadConfig } from '../config.mjs';
import { deletedReportIds } from '../reports.mjs';
import { isReportWindowId } from '../report-window-contract.mjs';
import { parseUiDrive, runUiDrive } from '../ui-drive.mjs';
import { readDreamState, validateDreamPatch } from './config.mjs';

export const DREAM_CONFIG_HELP = `Usage: hobkin dream config [--on-reports on|off] [--schedule quiet|daily|manual] [--daily-at HH:MM] [--tier fast|mid|high] [--auto-apply on|off] [--recalibration on|off] [--recalibration-threshold 1..20] [--source routines|telemetry|projects|privateMemories on|off]
  Explicit source enable requests require independent native human approval; CLI options cannot grant it.
  dream now queues an incremental pass (the first becomes a foundation pass); --foundation requests full foundation explicitly, --history supports the native 30/90/all-day choices and positive custom day spans (up to 3650).
  hobkin open dream report|recalibration [--json] opens the existing Dream report or recalibration agent.
`;

const boolean = value => {
  if (value === 'on') return true;
  if (value === 'off') return false;
  throw Error('Expected on or off.');
};

export function parseDreamConfig(args) {
  const patch = {};
  const fields = { '--on-reports': ['onReports', boolean], '--schedule': ['schedule', String], '--daily-at': ['dailyAt', String], '--tier': ['tier', String], '--auto-apply': ['autoApply', boolean], '--recalibration': ['recalibration', boolean], '--recalibration-threshold': ['recalibrationThreshold', Number] };
  for (let i = 0; i < args.length;) {
    const flag = args[i++], value = args[i++];
    if (value === undefined) throw Error(DREAM_CONFIG_HELP);
    if (flag === '--source') {
      patch.sources ??= {};
      if (!['routines', 'telemetry', 'projects', 'privateMemories'].includes(value) || Object.hasOwn(patch.sources, value)) throw Error(DREAM_CONFIG_HELP);
      patch.sources[value] = boolean(args[i++]);
    } else {
      const field = Object.hasOwn(fields, flag) && fields[flag];
      if (!field || Object.hasOwn(patch, field[0])) throw Error(DREAM_CONFIG_HELP);
      patch[field[0]] = field[1](value);
    }
  }
  validateDreamPatch(patch);
  return patch;
}

export async function dreamConfig(requested, args) {
  if (args.filter(value => value === '--json').length > 1) throw Error(DREAM_CONFIG_HELP);
  const patch = parseDreamConfig(args.filter(value => value !== '--json'));
  const home = realpathSync(requested), root = resolveDataRoot(home);
  const { revision, settings } = readOperatorDream(root);
  if (!Object.keys(patch).length) return settings;
  if (!requiresDreamConsent(patch)) return applyOperatorDream(root, patch, revision);
  // Explicit source enable always goes to the independent native confirmation.
  // The host owns the mutation, and must attest the exact home/config revision.
  let address;
  try { address = JSON.parse(readFileSync(join(home, 'client', 'host.json'), 'utf8')); }
  catch { throw Error('Native approval is unavailable; use Settings → Dreaming in Hobkin. No settings changed.'); }
  const { port, token } = address ?? {};
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw Error('Invalid Hobkin host address.');
  let response, body;
  try {
    response = await fetch(`http://127.0.0.1:${port}/dream/config`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(75000), headers: {'content-type': 'application/json', 'authorization': `Bearer ${token}`, 'X-Hobkin-Home': encodeURIComponent(home), 'X-Hobkin-Data-Root': encodeURIComponent(root)}, body: JSON.stringify({ patch, revision }) });
    body = await response.json();
  } catch { throw Error('Dream config approval unknown; no retry was made.'); }
  if ((response.status === 503 && body?.code === 'unsupported') || response.status === 404) {
    try { await runUiDrive(home, parseUiDrive('open', ['settings', '--section', 'dream'])); }
    catch { throw Error('Native approval is unavailable; use Settings → Dreaming in Hobkin. No settings changed.'); }
    throw Error('Awaiting user in Settings → Dreaming; no settings changed.');
  }
  if (!response.ok || body?.ok !== true || body.home !== home || body.revision !== revision) throw Error('Dream config approval refused or unknown; no retry was made.');
  const observed = readOperatorDream(root).settings;
  if (JSON.stringify(body.settings) !== JSON.stringify(observed) || Object.entries(patch).some(([key,value]) => key === 'sources' ? Object.entries(value).some(([source, enabled]) => observed.sources[source] !== enabled) : observed[key] !== value)) throw Error('Dream settings effect is unknown; no retry was made.');
  return observed;
}

export async function openDreamDestination(root, args) {
  const [target, ...rest] = args;
  if (['help', '--help', '-h'].includes(target) && !rest.length) return DREAM_CONFIG_HELP;
  if (!['report', 'recalibration'].includes(target) || rest.length > 1 || rest.some(flag => flag !== '--json')) throw Error(DREAM_CONFIG_HELP);
  loadConfig(root);
  const state = readDreamState(root);
  if (target === 'recalibration') {
    const id = state.openRecalibrationHobkinId;
    if (typeof id !== 'string' || !/^[a-f0-9]{8}$/.test(id)) throw Error('No existing Dream recalibration agent is available.');
    return runUiDrive(root, parseUiDrive('open', ['agent', `durable:${id}`, ...rest]));
  }
  // This is the Dream-specific published inbox inventory as the Settings tile, not
  // the latest report across all routines. The native reader verifies the ID.
  const data = resolveDataRoot(root);
  const file = join(data, 'runtime', 'view.json');
  const stat = lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.size > 16777216) throw Error('No existing Dream report is available.');
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  if (saved.version !== 1 || !Array.isArray(saved.reports)) throw Error('Saved Dream report inventory unavailable.');
  const deleted = deletedReportIds(data);
  const idCounts = new Map();
  const reports = [];
  for (const report of saved.reports) {
    if (report && report.id !== undefined) idCounts.set(report.id, (idCounts.get(report.id) ?? 0) + 1);
    if (report?.scheduleId === 'dream' && !deleted.has(report.id)) {
      reports.push({ report, atMs: Date.parse(report.at) });
    }
  }
  if (reports.some(({ report, atMs }) => !isReportWindowId(report.id) || !Number.isFinite(atMs) || idCounts.get(report.id) !== 1)) {
    throw Error('Saved Dream report identity unavailable.');
  }
  reports.sort((a, b) => b.atMs - a.atMs);
  if (!reports.length || (reports.length > 1 && reports[0].atMs === reports[1].atMs)) throw Error('No unambiguous existing Dream report is available.');
  return runUiDrive(root, parseUiDrive('open', ['report', reports[0].report.id, ...rest]));
}
