import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';
import { loadConfig } from './config.mjs';
import { readShortReports, setShortReports, shortReportsFrom } from './short-reports.mjs';
import { readCatchUp, keptCatchUp, effectiveCatchUp, setCatchUp } from './catch-up.mjs';

export const REPORT_SETTINGS_HELP = `reports settings get | set --short-reports on|off --if-version VERSION
  reports catch-up config [--daily HH:MM|off|restore] [--pile-up 1..1000|off|restore] [--if-version VERSION]
  Changes require an independent native confirmation. Config without flags reads only.
  Short reports controls generation for new reports; the native reader shows an already saved short first regardless.`;
export const reportSettingsAction = words => words[0] === 'settings' || words[0] === 'catch-up' && words[1] === 'config';
const revision = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const clock = value => typeof value === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
const pile = value => Number.isInteger(value) && value >= 1 && value <= 1000;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const trigger = (value, validate) => value === null || value === 'restore' || validate(value);

export function validReportSettingsRequest(body) {
  if (!record(body) || !['short', 'catch-up'].includes(body.kind)) return false;
  if (Object.keys(body).length === 1) return true;
  if (!revision(body.version)) return false;
  if (body.kind === 'short') return Object.keys(body).length === 3 && typeof body.on === 'boolean';
  return Object.keys(body).length >= 3 && Object.keys(body).every(key => ['kind', 'version', 'daily', 'pileUp'].includes(key))
    && (!Object.hasOwn(body, 'daily') || trigger(body.daily, clock)) && (!Object.hasOwn(body, 'pileUp') || trigger(body.pileUp, pile));
}

export function parseReportSettings(words) {
  const [section, action, ...flags] = words;
  const invalid = () => { throw Error(`Usage: hobkin ${REPORT_SETTINGS_HELP}`); };
  const kind = section === 'settings' ? 'short' : 'catch-up';
  if (kind === 'short' && action === 'get' && !flags.length || kind === 'catch-up' && action === 'config' && !flags.length) return { kind };
  if (kind === 'short' ? action !== 'set' : action !== 'config') invalid();
  const body = { kind }, seen = new Set();
  while (flags.length) {
    const flag = flags.shift(), value = flags.shift();
    if (seen.has(flag) || value === undefined) invalid();
    seen.add(flag);
    if (flag === '--if-version') body.version = value;
    else if (kind === 'short' && flag === '--short-reports' && ['on', 'off'].includes(value)) body.on = value === 'on';
    else if (kind === 'catch-up' && flag === '--daily') body.daily = value === 'off' ? null : value;
    else if (kind === 'catch-up' && flag === '--pile-up') body.pileUp = value === 'off' ? null : value === 'restore' ? value : /^\d+$/.test(value) ? Number(value) : NaN;
    else invalid();
  }
  if (!validReportSettingsRequest(body) || Object.keys(body).length === 1) invalid();
  return body;
}

// Hash the entire native configuration revision, including its inode, so a concurrent or replacement save
// (even of a sibling setting) invalidates the intent. Do not project configuration contents.
function versionOf(root) {
  const file = join(root, 'config.json'), info = lstatSync(file, { bigint: true });
  if (!info.isFile() || info.uid !== BigInt(process.getuid()) || info.nlink !== 1n || info.size > 65536n) throw Error('Configuration unavailable.');
  return createHash('sha256').update(`${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}:${info.ctimeNs}:`).update(readFileSync(file)).digest('hex');
}
export function inspectReportSettings(root, kind) {
  const fileRoot = resolveDataRoot(root), version = versionOf(fileRoot);
  const config = loadConfig(fileRoot); // Native validation, not silently defaulting on a bad config.
  const settings = kind === 'short' ? shortReportsFrom(config) : { ...readCatchUp(fileRoot, config), kept: keptCatchUp(fileRoot, config) };
  const active = kind === 'catch-up' ? effectiveCatchUp(fileRoot) : null;
  const effective = kind === 'short' ? { status: 'read-on-next-report', shortFirst: 'when-saved' }
    : { status: active && active.daily === settings.daily && active.pileUp === settings.pileUp ? 'applied' : 'pending-next-tick', triggers: active };
  if (versionOf(fileRoot) !== version) throw Error('Configuration changed.');
  return { kind, version, settings, effective };
}
export function reportSettingsIntent(root, body) {
  const before = inspectReportSettings(root, body.kind);
  if (body.version !== before.version) return null;
  if (body.kind === 'short') return { before, change: { on: body.on } };
  const change = {};
  for (const key of ['daily', 'pileUp']) if (Object.hasOwn(body, key)) {
    change[key] = body[key] === 'restore' ? before.settings.kept[key] : body[key];
    if (!trigger(change[key], key === 'daily' ? clock : pile) || change[key] === 'restore') return null;
  }
  return { before, change };
}
export function applyReportSettings(root, kind, change, version) {
  const guard = () => { if (versionOf(root) !== version) throw Error('Configuration changed.'); };
  if (kind === 'short') setShortReports(root, change.on, Date.now(), guard);
  else setCatchUp(root, change, guard);
  return inspectReportSettings(root, kind);
}

export async function runReportSettings(root, words) {
  const args = [...words], json = args.at(-1) === '--json';
  if (json) args.pop();
  if (args.length === 2 && ['help', '--help', '-h'].includes(args[1]) && args[0] === 'settings') return `${REPORT_SETTINGS_HELP}\n`;
  const body = parseReportSettings(args);
  const home = realpathSync(root), dataRoot = resolveDataRoot(home);
  const addressPath = join(home, 'client', 'host.json');
  let address;
  try {
    const stat = lstatSync(addressPath);
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 || stat.mode & 0o077 || stat.size > 1024) throw Error();
    address = JSON.parse(readFileSync(addressPath, 'utf8'));
    if (!Number.isInteger(address.port) || address.port < 1 || address.port > 65535 || !/^[A-Za-z0-9_-]{43}$/.test(address.token) || !Number.isInteger(address.pid) || address.pid < 1) throw Error();
    process.kill(address.pid, 0);
  } catch { throw Error('No verified live Hobkin host in the selected home.'); }
  let response, result;
  try {
    response = await fetch(`http://127.0.0.1:${address.port}/reports/settings`, { method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(70000), headers: { authorization: `Bearer ${address.token}`, 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(home), 'x-hobkin-data-root': encodeURIComponent(dataRoot) }, body: JSON.stringify(body) });
    let size = 0; const chunks = [];
    for await (const chunk of response.body) { size += chunk.length; if (size > 4096) throw Error(); chunks.push(chunk); }
    result = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { throw Error('Report settings result unavailable or indeterminate. Read again before any mutation.'); }
  if (!response.ok && result?.ok === false && ['invalid','forbidden','unauthorized','unavailable','stale','busy','declined','unsupported','indeterminate'].includes(result.code)) throw Error(`Report settings: ${result.code}.`);
  const setting = result?.settings;
  const stateValid = record(setting) && (body.kind === 'short'
    ? Object.keys(setting).length === 2 && typeof setting.on === 'boolean' && (setting.on ? typeof setting.since === 'string' && Number.isFinite(Date.parse(setting.since)) : setting.since === null)
    : Object.keys(setting).length === 6 && (setting.daily === null || clock(setting.daily)) && (setting.pileUp === null || pile(setting.pileUp)) && typeof setting.running === 'boolean' && Number.isSafeInteger(setting.uncovered) && setting.uncovered >= 0 && (setting.lastAt === null || typeof setting.lastAt === 'string' && Number.isFinite(Date.parse(setting.lastAt))) && record(setting.kept) && Object.keys(setting.kept).length === 2 && clock(setting.kept.daily) && pile(setting.kept.pileUp));
  const reading = body.version === undefined;
  const matches = reading || (body.kind === 'short' ? setting?.on === body.on : ['daily', 'pileUp'].every(key => !Object.hasOwn(body, key) || setting?.[key] === (body[key] === 'restore' ? setting?.kept?.[key] : body[key])));
  const effective = result?.effective;
  const active = effective?.triggers;
  const effectiveValid = record(effective) && Object.keys(effective).length === 2 && (body.kind === 'short' ? effective.status === 'read-on-next-report' && effective.shortFirst === 'when-saved' : ['applied', 'pending-next-tick'].includes(effective.status) && (active === null || record(active) && Object.keys(active).length === 2 && (active.daily === null || clock(active.daily)) && (active.pileUp === null || pile(active.pileUp))) && (effective.status !== 'applied' || active !== null && active.daily === setting?.daily && active.pileUp === setting?.pileUp));
  if (!response.ok || result?.ok !== true || Object.keys(result).length !== 6 || result.kind !== body.kind || !revision(result.version) || result.status !== (reading ? 'read' : 'saved') || !effectiveValid || !stateValid || !matches || JSON.stringify(result).includes(address.token)) throw Error('Invalid report settings receipt. Read again before any mutation.');
  return `${JSON.stringify(result, null, json ? 0 : 2)}\n`;
}
