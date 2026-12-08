import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { isPreferenceVersion, parseVisualPreference } from './ui-preferences-contract.mjs';
import { loadConfig } from './config.mjs';
import { resolveDataRoot } from './migration/admission.mjs';
import { readUiSettingsFile } from './ui-settings-reader.mjs';

// The package is distributed independently of shared/protocol/ui-settings.ts. The contract test
// checks the entire durable-key list against that protocol, including keys we cannot safely project.
export const WINDOW_SETTINGS_KEYS = Object.freeze([
  'movement', 'animationIdleSeconds', 'sound', 'soundStyle', 'soundQuietHours', 'messageReveal', 'typeFace', 'fontSize', 'pet', 'customPets',
  'agents', 'dailyTokens', 'usageEvents', 'feedback', 'screensOutOfMenu', 'backgroundOpacity',
  'openByDefault', 'reviewView', 'reviewGraphFlow', 'workingVerbs', 'toolColors',
  'themeChoice', 'reviewOrder', 'conversationWidth', 'routines', 'reviewPanel', 'newHobkin', 'lastCompute',
]);

const choice = (...values) => value => values.includes(value) ? value : undefined;
const clock = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const quietHours = value => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 3
    || typeof value.enabled !== 'boolean' || !clock(value.start) || !clock(value.end)) return undefined;
  return { enabled: value.enabled, start: value.start, end: value.end };
};
const project = Object.freeze({
  movement: choice('system', 'lively', 'still'),
  animationIdleSeconds: value => Number.isInteger(value) && value >= 1 && value <= 300 ? value : undefined,
  sound: value => typeof value === 'boolean' ? value : undefined,
  soundStyle: choice('basic', 'lively'),
  soundQuietHours: quietHours,
  messageReveal: choice('natural', 'blocks'),
  typeFace: choice('space-grotesk', 'inter', 'geist', 'dm-sans', 'figtree'),
  fontSize: choice('default', 'small', 'large', 'extra-large'),
  backgroundOpacity: value => Number.isFinite(value) && value >= 0.1 && value <= 1 ? value : undefined,
});

const HELP = `Usage: hobkin settings list [--json] | get KEY [--json] | revision [--json] | set KEY VALUE --if-version REV [--json] [--home directory]
Reads saved preferences only, never live values or defaults. Revision is opaque (including missing).
Set requires the running host for the selected home and saves one visual scalar only:
  movement system|lively|still; animationIdleSeconds 1..300; messageReveal natural|blocks;
  typeFace space-grotesk|inter|geist|dm-sans|figtree; fontSize default|small|large|extra-large;
  backgroundOpacity 0.1..1. A saved receipt does not mean the window has refreshed.
`;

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

async function savePreference(root, key, value, version) {
  const selected = admitted(root);
  const { port, token } = hostAddress(selected.home);
  const indeterminate = () => Error('Settings save indeterminate after dispatch. Read a fresh revision and inspect the saved value; no retry was attempted.');
  let response, receipt;
  try {
    response = await fetch(`http://127.0.0.1:${port}/settings/set`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(selected.home), 'x-hobkin-data-root': encodeURIComponent(selected.data) },
      body: JSON.stringify({ key, value, version }),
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
  if (response.status === 200 && receipt.status === 'saved' && Object.keys(receipt).length === 2 && isPreferenceVersion(receipt.version) && receipt.version !== 'missing' && !receipt.version.includes(token)) {
    return { source: 'saved window preferences', status: 'saved', key, value, version: receipt.version };
  }
  if (Object.keys(receipt).length !== 1) throw indeterminate();
  if (response.status === 409 && receipt.status === 'conflict') throw Error('Settings version conflict: stale revision; no change made. Read a fresh revision.');
  if (response.status === 409 && receipt.status === 'wrong-home-or-unavailable') throw Error('Selected Hobkin home or runtime does not match the running host; no change made.');
  if (response.status === 503 && receipt.status === 'unavailable') throw Error('Cannot verify the saved window settings; no change made.');
  if ([400, 401, 403, 405, 408, 413, 415].includes(response.status) && ['invalid', 'unauthorized', 'forbidden'].includes(receipt.status)) throw Error('Running Hobkin host refused the settings request; no change made.');
  throw indeterminate();
}

export async function runWindowPreferences(root, args) {
  if (!args.length || (args.length === 1 && ['help', '--help', '-h'].includes(args[0]))) return HELP;
  const json = args.at(-1) === '--json';
  const words = json ? args.slice(0, -1) : args;
  const jsonText = value => `${JSON.stringify(value, null, 2)}\n`;
  if (words.length === 1 && words[0] === 'list') {
    const settings = WINDOW_SETTINGS_KEYS.map(key => ({ key, supported: Object.hasOwn(project, key) }));
    return json ? jsonText({ source: 'saved window preferences', settings })
      : `Saved window preferences (not live):\n${settings.map(({ key, supported }) => `${key}\t${supported ? 'supported' : 'unsupported'}`).join('\n')}\n`;
  }
  if (words.length === 1 && words[0] === 'revision') {
    const { data } = admitted(root);
    let version;
    try { ({ version } = readUiSettingsFile(data)); }
    catch { throw Error('Cannot verify the saved window settings in this Hobkin home.'); }
    return json ? jsonText({ source: 'saved window preferences', version }) : `${version}\n`;
  }
  if (words[0] === 'set') {
    if (words.length !== 5 || words[3] !== '--if-version' || !isPreferenceVersion(words[4])) throw Error('Invalid settings set arguments. Use hobkin settings --help.');
    const [, key, input, , version] = words;
    const value = parseVisualPreference(key, input);
    if (value === undefined) throw Error('Unsupported or invalid visual preference. Use hobkin settings --help.');
    const result = await savePreference(root, key, value, version);
    return json ? jsonText(result) : `${key}: saved ${JSON.stringify(value)} (version ${result.version}; window refresh not confirmed)\n`;
  }
  if (words.length !== 2 || words[0] !== 'get') throw Error(HELP.trim());
  const key = words[1];
  if (!WINDOW_SETTINGS_KEYS.includes(key)) throw Error('Unknown durable window setting. Use hobkin settings list.');
  let result = { source: 'saved window preferences', key, status: 'unsupported' };
  if (Object.hasOwn(project, key)) {
    let values;
    try {
      // Require an existing, admitted Hobkin home, resolving a canonical alias before migration admission.
      const home = realpathSync(root);
      const data = resolveDataRoot(home);
      loadConfig(home);
      ({ values } = readUiSettingsFile(data));
    } catch {
      // Do not return user-supplied paths or parser contents from the underlying errors.
      throw Error('Cannot verify the saved window settings in this Hobkin home.');
    }
    if (!values || !Object.hasOwn(values, key)) result.status = 'unset';
    else {
      const value = project[key](values[key]);
      if (value === undefined) result.status = 'invalid';
      else result = { ...result, status: 'saved', value };
    }
  }
  return json ? jsonText(result) : `${key} (saved window preference): ${result.status}${result.status === 'saved' ? ` ${JSON.stringify(result.value)}` : ''}\n`;
}
