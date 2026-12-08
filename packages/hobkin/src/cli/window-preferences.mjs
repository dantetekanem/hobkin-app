import { realpathSync } from 'node:fs';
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

const HELP = 'Usage: hobkin settings list [--json] | get KEY [--json] [--home directory]\nLists durable window keys and reads supported saved preferences only, never live values or defaults.\n';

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
