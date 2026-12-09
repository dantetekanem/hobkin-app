import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { PREFERENCE_SCHEMA, PREFERENCE_SCHEMA_VERSION, PREFERENCE_UNSUPPORTED, getPreferenceSchema, isWritablePreference, isPreferenceVersion, isSavedPreference, parsePreference } from './ui-preferences-contract.mjs';
import { feedbackEnabled, loadConfig, telemetryUploadEnabled } from './config.mjs';
import { dailyLimit, MAX_AGENTS, readMode } from './work/store.mjs';
import { resolveDataRoot } from './migration/admission.mjs';
import { readUiSettingsFile } from './ui-settings-reader.mjs';
import { projectLaunchDefault } from './launch-defaults-projection.mjs';
import { isLivePreferenceKey, projectSettingsWindowView } from './settings-window-client.mjs';
import { runUiDrive } from './ui-drive.mjs';
import { projectStructured, isStructuredChange } from './structured-preferences.mjs';

// The package is distributed independently of shared/protocol/ui-settings.ts. The contract test
// checks the entire durable-key list against that protocol, including keys we cannot safely project.
export const WINDOW_SETTINGS_KEYS = Object.freeze([
  'movement', 'animationIdleSeconds', 'sound', 'soundStyle', 'soundQuietHours', 'messageReveal', 'typeFace', 'fontSize', 'pet', 'customPets',
  'agents', 'dailyTokens', 'usageEvents', 'feedback', 'screensOutOfMenu', 'backgroundOpacity',
  'openByDefault', 'reviewView', 'reviewGraphFlow', 'workingVerbs', 'toolColors',
  'themeChoice', 'reviewOrder', 'conversationWidth', 'routines', 'reviewPanel', 'newHobkin', 'lastCompute',
]);

const HELP = `Usage: hobkin settings list [--json] | get KEY [--live] [--json] | revision [--json]
       hobkin settings set KEY VALUE --if-version REV [--json]
       hobkin settings reset KEY --if-version REV [--json] [--home directory]
       hobkin settings close|back [--json] | sound preview [--json]
List publishes the typed allowlist and defaults; get reports saved values and separately identified policy/status.
The --live option reads reviewed window preferences from the running window, not downstream runtime effects.
Use a fresh revision from this home; it is opaque (including missing). Set/reset need the running host.
Reset removes only the named preference, restoring its default or automatic behavior.
A saved receipt is distinct from a window refresh acknowledgment; downstream effects remain unobserved. Local mirrors are not runtime settings.
For runtime policy use hobkin work agents, hobkin work tokens, hobkin telemetry upload, or hobkin feedback.
`;

const own = (object, key) => Object.hasOwn(object, key);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
function savedValue(values, key, path) {
  if (values === null) return { status: 'unset' };
  let value = values;
  for (const part of path) {
    if (!record(value)) return { status: 'invalid' };
    if (!own(value, part)) return { status: 'unset' };
    value = value[part];
  }
  return isSavedPreference(key, value) ? { status: 'saved', value } : { status: 'invalid' };
}

function canonicalStatus(data, key) {
  try {
    if (key === 'agents') {
      const mode = readMode(data);
      return Number.isSafeInteger(mode.agents) && mode.agents >= 1 && mode.agents <= MAX_AGENTS
        ? { source: 'work mode configured limit', value: mode.agents, command: 'hobkin work agents' } : { source: 'work mode configured limit', status: 'not observed', command: 'hobkin work agents' };
    }
    if (key === 'dailyTokens') {
      const mode = readMode(data);
      const value = dailyLimit(mode);
      return Number.isSafeInteger(value) && value > 0 && Number.isSafeInteger(mode.dailyTokens) && mode.dailyTokens > 0
        ? { source: 'work mode configured budget', value: mode.dailyTokens, today: value, command: 'hobkin work tokens' } : { source: 'work mode configured budget', status: 'not observed', command: 'hobkin work tokens' };
    }
    if (key === 'usageEvents') return { source: 'telemetry upload policy', value: telemetryUploadEnabled(data), command: 'hobkin telemetry upload status', note: 'The local window fallback does not change upload consent.' };
    if (key === 'feedback') return { source: 'feedback outbox policy', value: feedbackEnabled(data), command: 'hobkin feedback list', note: 'The window checkbox does not change outbox policy or send feedback.' };
  } catch { return { status: 'not observed' }; }
}

function readSettings(root) {
  try {
    const selected = admitted(root);
    return { ...selected, ...readUiSettingsFile(selected.data) };
  } catch { throw Error('Cannot verify the saved window settings in this Hobkin home.'); }
}

function projectSetting(key, schema, saved) {
  const state = savedValue(saved.values, key, schema.path);
  const canonical = canonicalStatus(saved.data, key);
  return {
    key, supported: true, writable: isWritablePreference(key), schema, ...state,
    configured: state.status === 'saved' ? { source: schema.source, value: state.value }
      : state.status === 'unset' ? { source: 'default', value: schema.default } : { status: 'invalid' },
    effective: { status: 'not observed' },
    ...(canonical && { canonical }),
  };
}

function settingText(result) {
  if (result.source === 'launch-default') return `${result.key}: ${result.status}; saved launch default (read-only)${result.summary ? `; summary ${JSON.stringify(result.summary)}` : ''}; effective not observed. ${result.reason}`;
  if (!result.supported) return `${result.key}: ${result.status}${result.reason ? ` (${result.reason})` : ''}`;
  const s = result.schema;
  const range = s.values ? s.values.join('|') : s.min !== undefined ? `${s.min}..${s.max}${s.step ? ` step ${s.step}` : ''}` : s.type === 'boolean' ? 'true|false' : s.type === 'time' ? 'HH:MM (24-hour)' : s.type;
  return `${result.key}: ${result.status}${result.status === 'saved' ? ` ${JSON.stringify(result.value)}` : ''}; ${s.source}${result.writable ? '' : ' (read-only; use canonical command)'}; ${range}; default ${JSON.stringify(s.default)}${result.window ? `; window observed: ${result.window.status}${own(result.window, 'value') ? ` ${JSON.stringify(result.window.value)}` : ''}` : ''}; effective not observed${result.canonical ? `; ${result.canonical.source ?? 'canonical policy'}: ${Object.hasOwn(result.canonical, 'value') ? JSON.stringify(result.canonical.value) : 'not observed'} (${result.canonical.command ?? 'not available'})${result.canonical.today !== undefined ? `, today ${result.canonical.today}` : ''}${result.canonical.note ? `. ${result.canonical.note}` : ''}` : ''}`;
}

function admitted(root) {
  try {
    const canonical = realpathSync(root);
    const data = realpathSync(resolveDataRoot(canonical));
    loadConfig(canonical);
    const home = basename(canonical) === 'data' && basename(dirname(dirname(canonical))) === 'migration' ? dirname(dirname(dirname(canonical))) : canonical;
    return { home, data };
  } catch { throw Error('Cannot verify the saved window settings in this Hobkin home.'); }
}

function hostAddress(home) {
  let fd;
  try {
    fd = openSync(join(home, 'client', 'host.json'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.uid !== process.getuid?.() || stat.nlink !== 1 || stat.mode & 0o077 || stat.size > 1024) throw Error();
    const bytes = Buffer.alloc(1025);
    let size = 0;
    while (size < bytes.length) {
      const n = readSync(fd, bytes, size, bytes.length - size, null);
      if (!n) break;
      size += n;
    }
    if (size > 1024) throw Error();
    const { port, token, pid } = JSON.parse(bytes.subarray(0, size).toString('utf8'));
    if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token) || !Number.isInteger(pid) || pid <= 0) throw Error();
    process.kill(pid, 0);
    return { port, token };
  } catch { throw Error('No verified running Hobkin host in the selected home.'); }
  finally { if (fd !== undefined) closeSync(fd); }
}

async function readWindow(home, key) {
  const action = { kind: 'read-setting', key };
  const result = JSON.parse(await runUiDrive(home, { action, json: true }));
  const { settings } = projectSettingsWindowView(action, result.view);
  return { status: settings.status, ...(settings.status === 'applied' && { value: settings.value }) };
}

async function dispatchPreference(root, action, body) {
  const selected = admitted(root);
  const { port, token } = hostAddress(selected.home);
  const indeterminate = () => Error('Settings save indeterminate after dispatch. Read a fresh revision and inspect the saved value; no retry was attempted.');
  let response, receipt;
  try {
    response = await fetch(`http://127.0.0.1:${port}/settings/${action}`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(selected.home), 'x-hobkin-data-root': encodeURIComponent(selected.data) },
      body: JSON.stringify(body),
    });
    const reader = response.body?.getReader();
    if (!reader) throw Error();
    let size = 0;
    const chunks = [];
    for (;;) {
      const { done, value: chunk } = await reader.read();
      if (done) break;
      if ((size += chunk.byteLength) > 512) { await reader.cancel(); throw Error(); }
      chunks.push(chunk);
    }
    receipt = JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
  } catch { throw indeterminate(); }
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) throw indeterminate();
  return {response,receipt,token,indeterminate};
}

async function savePreference(root, action, key, value, version) {
  const {response,receipt,token,indeterminate} = await dispatchPreference(root,action,action === 'reset' ? {key,version} : {key,value,version});
  const windowReceipt = own(receipt, 'window') && ['applied', 'pending', 'stale', 'unavailable'].includes(receipt.window);
  const validSavedShape = (Object.keys(receipt).length === 2 && !own(receipt, 'window')) || (Object.keys(receipt).length === 3 && windowReceipt);
  if (response.status === 200 && receipt.status === 'saved' && validSavedShape && isPreferenceVersion(receipt.version) && (receipt.version !== 'missing' || (action === 'reset' && version === 'missing')) && !receipt.version.includes(token)) {
    const schema = getPreferenceSchema(key);
    return { source: 'saved window preferences', status: 'saved', action, key, ...(action === 'set' && { value }), schemaVersion: PREFERENCE_SCHEMA_VERSION, version: receipt.version,
      preferenceSource: schema.source, ...(schema.source === 'local-mirror' && { note: 'Local fallback only; runtime policy was not changed.', canonical: schema.canonical }),
      window: { status: windowReceipt ? receipt.window : 'not observed', ...(receipt.window === 'applied' && { version: receipt.version }) }, effective: { status: 'not observed' } };
  }
  if (Object.keys(receipt).length !== 1) throw indeterminate();
  if (response.status === 409 && receipt.status === 'conflict') throw Error('Settings version conflict: stale revision; no change made. Read a fresh revision.');
  if (response.status === 409 && receipt.status === 'wrong-home-or-unavailable') throw Error('Selected Hobkin home or runtime does not match the running host; no change made.');
  if (response.status === 503 && receipt.status === 'unavailable') throw Error('Cannot verify the saved window settings; no change made.');
  if ([400, 401, 403, 405, 408, 413, 415].includes(response.status) && ['invalid', 'unauthorized', 'forbidden'].includes(receipt.status)) throw Error('Running Hobkin host refused the settings request; no change made.');
  throw indeterminate();
}

export async function runStructuredPreferences(root, parsed) {
  const format = result => `${JSON.stringify(result,null,parsed.json ? 2 : 0)}\n`;
  if ('group' in parsed) {
    const {values,version} = readSettings(root);
    const projection = projectStructured(values,parsed.group);
    const named = parsed.name !== undefined;
    const scoped = named ? Object.fromEntries(Object.entries(projection.values).filter(([key]) => key === parsed.name)) : projection.values;
    const status = named && parsed.group === 'toolColors' && projection.status === 'saved' && !own(scoped,parsed.name) ? 'unset' : projection.status;
    return format({source:'saved window preferences',group:parsed.group,...(named && {name:parsed.name}),version,status,values:scoped,window:{status:'not observed'},effective:{status:'not observed'}});
  }
  const {change} = parsed;
  if (!isStructuredChange(change)) throw Error('Unsupported or invalid structured preference change.');
  const {response,receipt,token,indeterminate} = await dispatchPreference(root,'structured',change);
  if (response.status === 200 && receipt.status === 'saved' && Object.keys(receipt).length === 2 && isPreferenceVersion(receipt.version) && !receipt.version.includes(token) && (receipt.version !== 'missing' || (!change.action.kind.endsWith('-set') && change.version === 'missing'))) {
    return format({source:'saved window preferences',status:'saved',action:change.action,version:receipt.version,window:{status:'not observed'},effective:{status:'not observed'}});
  }
  if (Object.keys(receipt).length === 1) {
    if (response.status === 409 && receipt.status === 'conflict') throw Error('Settings version conflict: stale revision; no change made. Read a fresh revision.');
    if (response.status === 409 && receipt.status === 'wrong-home-or-unavailable') throw Error('Selected Hobkin home or runtime does not match the running host; no change made.');
    if (response.status === 503 && receipt.status === 'unavailable') throw Error('Cannot verify the saved structured preference; no change made.');
    if ([400,401,403,405,408,413,415].includes(response.status) && ['invalid','unauthorized','forbidden'].includes(receipt.status)) throw Error('Running Hobkin host refused the settings request; no change made.');
  }
  throw indeterminate();
}

export async function runWindowPreferences(root, args) {
  if (!args.length || (args.length === 1 && ['help', '--help', '-h'].includes(args[0])) || (['list', 'get', 'revision', 'set', 'reset'].includes(args[0]) && ['--help', '-h'].includes(args.at(-1)))) return HELP;
  const json = args.at(-1) === '--json';
  const words = json ? args.slice(0, -1) : args;
  const jsonText = value => `${JSON.stringify(value, null, 2)}\n`;
  if (words.length === 1 && words[0] === 'revision') {
    const { version } = readSettings(root);
    return json ? jsonText({ source: 'saved window preferences', schemaVersion: PREFERENCE_SCHEMA_VERSION, version }) : `${version}\n`;
  }
  if (words[0] === 'set' || words[0] === 'reset') {
    const [action, key] = words;
    const i = action === 'set' ? 3 : 2;
    if (words.length !== i + 2 || words[i] !== '--if-version' || !isPreferenceVersion(words[i + 1])) throw Error('Invalid settings mutation arguments. Use hobkin settings --help.');
    const schema = getPreferenceSchema(key);
    if (!schema) throw Error('Unsupported or invalid window preference. Use hobkin settings list.');
    if (!isWritablePreference(key)) throw Error('This local Work fallback is read-only here. Use hobkin work agents or hobkin work tokens for Work policy.');
    const value = action === 'set' ? parsePreference(key, words[2]) : undefined;
    if (action === 'set' && value === undefined) throw Error('Unsupported or invalid window preference. Use hobkin settings list.');
    const result = await savePreference(root, action, key, value, words[i + 1]);
    return json ? jsonText(result) : `${key}: ${action === 'reset' ? 'reset saved' : `saved ${JSON.stringify(value)}`} (version ${result.version}; window refresh ${result.window.status}; effective value not observed)${schema.source === 'local-mirror' ? '; only local fallback changed, not runtime policy' : ''}\n`;
  }
  if (words.length === 1 && words[0] === 'list') {
    const saved = readSettings(root);
    const settings = Object.entries(PREFERENCE_SCHEMA).map(([key, schema]) => projectSetting(key, schema, saved));
    for (const key of WINDOW_SETTINGS_KEYS) {
      if (!getPreferenceSchema(key) && !settings.some(item => item.key.startsWith(`${key}.`))) {
        settings.push(projectLaunchDefault(key, saved.values) ?? { key, supported: false, status: 'unsupported', reason: PREFERENCE_UNSUPPORTED[key] });
      }
    }
    return json ? jsonText({ source: 'saved window preferences', schemaVersion: PREFERENCE_SCHEMA_VERSION, version: saved.version, settings }) : `Saved window preferences (version ${saved.version}; schema ${PREFERENCE_SCHEMA_VERSION}):\n${settings.map(settingText).join('\n')}\n`;
  }
  const live = words.length === 3 && words[2] === '--live';
  if (words[0] !== 'get' || (words.length !== 2 && !live)) throw Error(HELP.trim());
  const key = words[1];
  if (live && !isLivePreferenceKey(key)) throw Error('Unsupported live window preference. Use hobkin settings list.');
  const schema = getPreferenceSchema(key);
  if (!schema && !WINDOW_SETTINGS_KEYS.includes(key)) throw Error('Unknown durable window setting. Use hobkin settings list.');
  const saved = readSettings(root);
  const setting = schema ? projectSetting(key, schema, saved) : projectLaunchDefault(key, saved.values);
  const result = setting ? { ...setting, version: saved.version, ...(live && { window: await readWindow(saved.home, key) }) }
    : { key, supported: false, status: 'unsupported', reason: PREFERENCE_UNSUPPORTED[key] };
  return json ? jsonText({ source: 'saved window preferences', schemaVersion: PREFERENCE_SCHEMA_VERSION, ...result }) : `${settingText(result)}${result.version ? ` (version ${result.version}; schema ${PREFERENCE_SCHEMA_VERSION})` : ''}\n`;
}
