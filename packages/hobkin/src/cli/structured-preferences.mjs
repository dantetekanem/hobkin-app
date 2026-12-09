import { isPreferenceVersion } from './ui-preferences-contract.mjs';
import { isColorVerbsAction, parseColorVerbsArgs } from './color-verbs-settings-contract.mjs';

const groups = ['toolColors', 'workingVerbs'];
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (value, key) => Object.hasOwn(value,key);
const lists = ['thinking','running','working'];
const tool = name => /^[a-z0-9_][a-z0-9_.:-]{0,99}$/i.test(name);
const hex = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);

export const DEFAULT_WORKING_VERBS = {
  thinking: ['Thinking', 'Pondering', 'Reasoning', 'Mulling', 'Considering', 'Weighing', 'Musing', 'Reflecting'].join('\n'),
  running: ['Running', 'Executing', 'Crunching', 'Processing', 'Churning', 'Computing'].join('\n'),
  working: ['Working', 'Crafting', 'Shaping', 'Building', 'Tinkering', 'Assembling', 'Forging', 'Polishing'].join('\n'),
}

/** The one list an earlier build kept, by default: it gives way to the lists above. */
const EARLIER_DEFAULT = [
  'Pondering', 'Brewing', 'Cogitating', 'Mulling', 'Percolating', 'Simmering', 'Noodling', 'Ruminating', 'Conjuring', 'Tinkering',
  'Musing', 'Crafting', 'Churning', 'Marinating', 'Forging', 'Hatching', 'Wrangling', 'Puzzling', 'Whittling', 'Concocting',
].join('\n')

/** The most of a list's text that is kept, and of a verb that is said. */
const TEXT_MOST = 4_000

/**
 * The setting as storage holds it. Each action's text, cut to its most, and the default for anything else. An earlier
 * build's one list of the user's own becomes the working list.
 */
export function readWorkingVerbs(value) {
  if (typeof value === 'string') return value === EARLIER_DEFAULT ? DEFAULT_WORKING_VERBS : { ...DEFAULT_WORKING_VERBS, working: value.slice(0, TEXT_MOST) }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return DEFAULT_WORKING_VERBS
  const kept = value
  const text = (action) => {
    const said = kept[action]
    return typeof said === 'string' ? said.slice(0, TEXT_MOST) : DEFAULT_WORKING_VERBS[action]
  }
  return { thinking: text('thinking'), running: text('running'), working: text('working') }
}


export const STRUCTURED_HELP = 'tool-color show [TOOL] | working-verbs show [thinking|running|working] (saved overrides/lists and revision)\n  Append --if-version REV to set/reset/reset-all to save instead of focus; use revision from show, in the same home.\n  working-verbs reset thinking|running|working --if-version REV | working-verbs reset-all --if-version REV\n  Versioned commands confirm storage only; visibility and runtime effects are not observed.';

export function parseStructuredArgs(noun, args) {
  if (noun !== 'tool-color' && noun !== 'working-verbs') return null;
  const json = args.at(-1) === '--json';
  const words = json ? args.slice(0,-1) : args;
  if (words[0] === 'show') {
    const group = noun === 'tool-color' ? 'toolColors' : 'workingVerbs';
    if (words.length === 1) return {group,json};
    if (words.length !== 2 || typeof words[1] !== 'string') throw Error(STRUCTURED_HELP);
    const name = group === 'toolColors' ? words[1].trim().toLowerCase() : words[1];
    if (group === 'toolColors' ? !tool(name) : !lists.includes(name)) throw Error(STRUCTURED_HELP);
    return {group,name,json};
  }
  if (noun === 'working-verbs' && words.length === 3 && words[0] === 'set') return null; // literal list text may be a flag
  if (!words.includes('--if-version')) return null;
  const version = words.at(-1), base = words.slice(0,-2);
  if (words.at(-2) !== '--if-version' || !isPreferenceVersion(version)) throw Error(STRUCTURED_HELP);
  let action;
  if (noun === 'working-verbs' && base.length === 2 && base[0] === 'reset') action = { kind:'working-verbs-reset-list', action:base[1] };
  else if (noun === 'working-verbs' && base.length === 1 && base[0] === 'reset-all') action = { kind:'working-verbs-reset' };
  // Unlike focus-only reset, a durable reset-all must be explicit.
  else if (noun === 'working-verbs' && base.length === 1 && base[0] === 'reset') throw Error(STRUCTURED_HELP);
  else action = parseColorVerbsArgs(noun,base);
  const change = {version,action};
  if (!isStructuredChange(change)) throw Error(STRUCTURED_HELP);
  return {change,json};
}

export function isStructuredChange(value) {
  if (!record(value) || Object.keys(value).length !== 2 || !own(value,'action') || !own(value,'version') || !isPreferenceVersion(value.version)) return false;
  const a = value.action;
  return isColorVerbsAction(a) || (record(a) && Object.keys(a).length === 2 && own(a,'kind') && own(a,'action') && a.kind === 'working-verbs-reset-list' && lists.includes(a.action));
}

/** Project stored valid values only; absent lists/colors use native defaults. No other file group escapes. */
export function projectStructured(values, group) {
  if (!groups.includes(group)) throw Error('Invalid structured preference group.');
  const raw = values?.[group];
  if (group === 'workingVerbs') return {status:raw === undefined ? 'unset' : record(raw) || typeof raw === 'string' ? 'saved' : 'invalid',values:readWorkingVerbs(raw)};
  if (raw === undefined) return {status:'unset', values:{}};
  if (!record(raw)) return {status:'invalid', values:{}};
  const entries = Object.entries(raw).filter(([key,value]) => tool(key) && hex(value));
  return {status:'saved', values:Object.fromEntries(entries.map(([key,value]) => [key.toLowerCase(),value.toLowerCase()]))};
}

/** Narrow mutation: preserve all other groups and unrelated members, including unrecognized raw entries. */
export function patchStructured(values, action) {
  const colors = action.kind.startsWith('tool-color-');
  const group = colors ? 'toolColors' : 'workingVerbs';
  const resetAll = action.kind === 'tool-color-reset-all' || action.kind === 'working-verbs-reset';
  if (resetAll) {
    const reset = colors ? {} : DEFAULT_WORKING_VERBS;
    const previous = values[group];
    if (record(previous) && Object.keys(previous).length === Object.keys(reset).length && Object.keys(reset).every(key => own(previous,key) && previous[key] === reset[key])) return values;
    return {...values,[group]:reset};
  }
  const original = own(values,group) ? values[group] : {};
  // A recognized legacy string has the same migration semantics as the native editor.
  const raw = !colors && typeof original === 'string' ? readWorkingVerbs(original) : original;
  if (!record(raw)) return null;
  const target = colors ? action.tool : action.action;
  const next = {...raw};
  for (const key of Object.keys(raw)) if (colors ? key.toLowerCase() === target : key === target) delete next[key];
  if (action.kind === 'tool-color-set') Object.defineProperty(next,target,{value:action.color.toLowerCase(),enumerable:true});
  if (action.kind === 'working-verbs-set') Object.defineProperty(next,target,{value:action.text,enumerable:true});
  if (action.kind === 'working-verbs-reset-list') Object.defineProperty(next,target,{value:DEFAULT_WORKING_VERBS[target],enumerable:true});
  // Compare own member values, not insertion order. Explicit defaults survive first adoption.
  if (raw === original && Object.keys(raw).length === Object.keys(next).length && Object.keys(raw).every(key => own(next,key) && raw[key] === next[key])) return values;
  return {...values,[group]:next};
}
