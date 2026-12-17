// The window's durable settings contract, not a generic JSON or object-path editor.
// Keep defaults and bounds aligned with file-preferences.ts, extra-preferences.ts,
// settings/rules.ts, and shared/protocol/ui-settings.ts.
export const PREFERENCE_SCHEMA_VERSION = 1;
const windowPreference = 'window-preference';
const localMirror = 'local-mirror';
const bool = (initial, source = windowPreference, canonical) => ({ type: 'boolean', default: initial, source, ...(canonical && { canonical }) });
const choice = (initial, ...values) => ({ type: 'enum', default: initial, values: Object.freeze(values), source: windowPreference });
const integer = (initial, min, max, step = 1, source = windowPreference, canonical) => ({ type: 'integer', default: initial, min, max, step, source, ...(canonical && { canonical }) });
const integerChoices = (initial, ...values) => ({ type: 'integer', default: initial, min: Math.min(...values), max: Math.max(...values), values: Object.freeze(values), source: windowPreference });
const number = (initial, min, max, step) => ({ type: 'number', default: initial, min, max, ...(step && { step }), source: windowPreference });
const clock = initial => ({ type: 'time', default: initial, source: windowPreference });
const entries = {
  movement: choice('system', 'system', 'lively', 'still'),
  animationIdleSeconds: integer(30, 1, 300),
  messageReveal: choice('natural', 'natural', 'blocks'),
  typeFace: choice('space-grotesk', 'space-grotesk', 'inter', 'geist', 'dm-sans', 'figtree'),
  fontSize: choice('default', 'default', 'small', 'large', 'extra-large'),
  backgroundOpacity: number(1, .1, 1, .05),
  backgroundBlur: integerChoices(20, 0, 6, 12, 20),
  sound: bool(false),
  soundStyle: choice('basic', 'basic', 'lively'),
  'soundQuietHours.enabled': bool(false),
  'soundQuietHours.start': clock('22:00'),
  'soundQuietHours.end': clock('08:00'),
  'dictationScreenCapture.fps': number(1, .5, 2, .5),
  'dictationScreenCapture.cleanupMinutes': integer(60, 15, 240, 15),
  'openByDefault.change': bool(false),
  'openByDefault.shell': bool(false),
  'openByDefault.looks': bool(false),
  'openByDefault.other': bool(false),
  reviewView: choice('graph', 'graph', 'code'),
  reviewGraphFlow: choice('left-to-right', 'left-to-right', 'top-to-bottom'),
  reviewOrder: choice('easiest', 'easiest', 'priority', 'newest', 'oldest', 'smallest'),
  // Null is the store's automatic panel size, not a fraction the setter accepts.
  'reviewPanel.panelShare': number(null, .2, .7),
  'reviewPanel.splitDiff': bool(false),
  'reviewPanel.panelPinned': bool(false),
  'reviewPanel.reviewMode': choice('story', 'story', 'roam'),
  conversationWidth: integer(460, 360, 720),
  'routines.view': choice('all', 'all', 'week'),
  // Missing group choices follow activity in the current view, not a fixed open/closed setting.
  'routines.groups.daily': bool(null),
  'routines.groups.weekly': bool(null),
  'routines.groups.monthly': bool(null),
  'routines.groups.once': bool(null),
  'routines.groups.annual': bool(null),
  themeChoice: choice('system', 'system', 'light', 'dark'),
  agents: integer(2, 1, 100, 1, localMirror, 'work agents N; work status'),
  dailyTokens: integer(100_000_000, 10_000_000, 200_000_000, 10_000_000, localMirror, 'work tokens N; work status'),
  usageEvents: { ...bool(true, localMirror, 'telemetry upload status|on|off'), note: 'Local window fallback only; live host upload consent is independently controlled.' },
  feedback: { ...bool(true, localMirror, 'feedback on|off|list|delete (outbox only; app sending is not implemented)'), note: 'Local window checkbox only; does not change the feedback outbox or send feedback.' },
};
export const PREFERENCE_SCHEMA = Object.freeze(Object.fromEntries(Object.entries(entries).map(([key, schema]) => [key, Object.freeze({ ...schema, writable: key !== 'agents' && key !== 'dailyTokens', path: Object.freeze(key.split('.')) })])));

// Complex/private settings must not be returned as raw JSON. In particular the set
// of integration screens is host/window-dependent, not a static enumeration here.
export const PREFERENCE_UNSUPPORTED = Object.freeze({
  screensOutOfMenu: 'Use hobkin integrations menu show|hide ID --screen SCREEN for a screen of a running integration.',
  newHobkin: 'Private launch-form defaults. Use the native New Hobkin form to choose engine and folder. A folder is remembered only after successful launch.',
  lastCompute: 'Private scoped compute defaults. Use the New Hobkin or Ludicrous mode form to select destinations and workspace; choices are remembered only after successful launch. Not a transfer or execution grant.',
  pet: 'Use the window’s pet selector; may refer to a custom pet.',
  customPets: 'Structured custom pet content is not a scalar preference.',
  workingVerbs: 'Custom working text is not a scalar preference. Use hobkin working-verbs show and versioned set/reset.',
  toolColors: 'Structured custom tool colors are not a scalar preference. Use hobkin tool-color show and versioned set/reset.',
});
export const getPreferenceSchema = key => typeof key === 'string' && Object.hasOwn(PREFERENCE_SCHEMA, key) ? PREFERENCE_SCHEMA[key] : undefined;
export const isWritablePreference = key => getPreferenceSchema(key)?.writable === true;
const clockTime = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export function isPreference(key, value) {
  const schema = getPreferenceSchema(key);
  if (!schema) return false;
  switch (schema.type) {
    case 'boolean': return typeof value === 'boolean';
    case 'enum': return schema.values.includes(value);
    case 'time': return typeof value === 'string' && value.length === 5 && clockTime.test(value);
    case 'integer':
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < schema.min || value > schema.max || (schema.type === 'integer' && !Number.isInteger(value))) return false;
      if (schema.values) return schema.values.includes(value);
      if (!schema.step) return true;
      // The opacity store represents increments exactly as rounded hundredths.
      return value === (schema.type === 'number' ? Math.round((schema.min + Math.round((value - schema.min) / schema.step) * schema.step) * 100) / 100 : schema.min + Math.round((value - schema.min) / schema.step) * schema.step);
    }
    default: return false;
  }
}
export const isSavedPreference = (key, value) => isPreference(key, value) || (key === 'reviewPanel.panelShare' && value === null);
export function parsePreference(key, input) {
  const schema = getPreferenceSchema(key);
  if (!schema || typeof input !== 'string' || input.trim() !== input || input.length > 32) return undefined;
  let value = input;
  if (schema.type === 'integer') value = /^(?:0|[1-9]\d*)$/.test(input) ? Number(input) : undefined;
  else if (schema.type === 'number') {
    // Check stepped decimals before conversion so a value just outside a valid
    // step cannot round to an accepted binary floating-point value.
    const decimal = schema.step ? /^(?:0|[1-9]\d*)(?:\.\d{1,2}0*)?$/ : /^(?:0|[1-9]\d*)(?:\.\d+)?$/;
    value = decimal.test(input) ? Number(input) : undefined;
  }
  else if (schema.type === 'boolean') value = input === 'true' ? true : input === 'false' ? false : undefined;
  return isPreference(key, value) ? value : undefined;
}

const visualKeys = new Set(['movement', 'animationIdleSeconds', 'messageReveal', 'typeFace', 'fontSize', 'backgroundOpacity', 'backgroundBlur']);
export const isVisualPreference = (key, value) => visualKeys.has(key) && isPreference(key, value);
export const isPreferenceVersion = value => value === 'missing' || typeof value === 'string' && value.length === 64 && /^[a-f0-9]{64}$/.test(value);
export function parseVisualPreference(key, input) {
  return visualKeys.has(key) ? parsePreference(key, input) : undefined;
}
