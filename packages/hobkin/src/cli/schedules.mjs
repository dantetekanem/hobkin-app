import fs, { existsSync, lstatSync, readdirSync, renameSync, symlinkSync, unlinkSync } from 'node:fs';
import { isIP } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { parseCompatibility } from './legacy-schedules.mjs';
import { writePrivate } from './reports.mjs';
import { fileVersion, readVersioned } from './file-version.mjs';
import { scheduleDefinition } from './checks.mjs';

import { validateAnnual, stampEvents } from './annual.mjs';
import { autoFitCategory, validCategory } from './routine-categories.mjs';

const OLD_FOLDER = 'schedules';

export const cadences = ['daily', 'weekly', 'monthly', 'once', 'annual'];
export const efforts = {
  pi: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'],
};
const legacyClaudeEfforts = ['low', 'medium', 'high', 'xhigh', 'max'];
const MEMORY_FOCUSES = ['delta', 'threads', 'trend', 'ledger'];
const fields = new Set(['id', 'title', 'at', 'window', 'timezone', 'enabled', 'enabledAt', 'harness', 'model', 'effort', 'cwd', 'context', 'weekday', 'day', 'date', 'template', 'events', 'confirm', 'category', 'memoryPolicy', 'browserOrigins']);
// The template a routine came from, by its file name and version, such as `job-openings@1`, so setup can tell which cards were written.
const TEMPLATE_NAMED = /^[a-z0-9]+(?:-[a-z0-9]+)*@[1-9]\d*$/;
const controls = /[\x00-\x08\x0b-\x1f\x7f-\x9f]/;
const text = value => typeof value === 'string' && value.trim().length > 0 && !controls.test(value);
const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/;
const changeable = ['enabled', 'at', 'window', 'category', 'memoryPolicy'];
const commitGuard = Symbol('routine-timing-guard');

/** The authenticated timing seat pins the current home until the native runner writes the definition. */
export function guardedTimingChange(change, guard) {
  if (typeof guard !== 'function' || typeof change.expectedDefinition !== 'string') throw Error('Timing save requires a pinned definition.');
  return { ...change, [commitGuard]: guard };
}

export function validateMemoryPolicy(policy) {
  if (policy === undefined) return;
  if (!policy || Array.isArray(policy) || typeof policy !== 'object') throw Error('memoryPolicy must be an object');
  for (const key of Object.keys(policy)) {
    if (!['hot', 'warm', 'focus'].includes(key)) throw Error(`unknown memoryPolicy setting: ${key}`);
  }
  if (policy.focus !== undefined && !MEMORY_FOCUSES.includes(policy.focus)) {
    throw Error(`memoryPolicy.focus must be one of ${MEMORY_FOCUSES.join(', ')}`);
  }
  if (policy.hot !== undefined) {
    if (!policy.hot || Array.isArray(policy.hot) || typeof policy.hot !== 'object') throw Error('memoryPolicy.hot must be an object');
    for (const key of Object.keys(policy.hot)) if (!['runs', 'hours'].includes(key)) throw Error(`unknown memoryPolicy.hot setting: ${key}`);
    if (policy.hot.runs !== undefined && (!Number.isInteger(policy.hot.runs) || policy.hot.runs < 1 || policy.hot.runs > 50)) throw Error('memoryPolicy.hot.runs must be an integer 1..50');
    if (policy.hot.hours !== undefined && (!Number.isInteger(policy.hot.hours) || policy.hot.hours < 1 || policy.hot.hours > 720)) throw Error('memoryPolicy.hot.hours must be an integer 1..720');
  }
  if (policy.warm !== undefined) {
    if (!policy.warm || Array.isArray(policy.warm) || typeof policy.warm !== 'object') throw Error('memoryPolicy.warm must be an object');
    for (const key of Object.keys(policy.warm)) if (!['days', 'runs'].includes(key)) throw Error(`unknown memoryPolicy.warm setting: ${key}`);
    if (policy.warm.days !== undefined && (!Number.isInteger(policy.warm.days) || policy.warm.days < 1 || policy.warm.days > 365)) throw Error('memoryPolicy.warm.days must be an integer 1..365');
    if (policy.warm.runs !== undefined && (!Number.isInteger(policy.warm.runs) || policy.warm.runs < 1 || policy.warm.runs > 200)) throw Error('memoryPolicy.warm.runs must be an integer 1..200');
  }
}

function browserOrigin(value) {
  const url = typeof value === 'string' && URL.parse(value);
  // Compare the original spelling: even a trailing slash or an explicit :443 is not an origin here.
  if (!url || url.protocol !== 'https:' || url.port || url.origin !== value) return false;
  const host = url.hostname;
  return host.length <= 253 && host.includes('.') && !isIP(host) && !host.endsWith('.localhost') && !host.endsWith('.local')
    && host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
}

export function validateBinding(binding, { allowLegacyHarness = false } = {}) {
  let supportedEfforts;
  if (binding?.harness === 'pi') {
    supportedEfforts = efforts.pi;
  } else if (allowLegacyHarness && binding?.harness === 'claude') {
    supportedEfforts = legacyClaudeEfforts;
  } else {
    throw Error('harness must be pi');
  }
  if (!supportedEfforts.includes(binding.effort)) throw Error(`unsupported ${binding.harness} effort`);
  if (binding.model != null && (!text(binding.model) || binding.model.startsWith('-') || binding.model.length > 200)) {
    throw Error('invalid model');
  }
}

export function scheduleTimes({ at, window }) {
  const validTime = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
  if (window !== undefined) {
    if (at !== undefined) throw Error('choose at or window, not both');
    if (!window || Array.isArray(window) || typeof window !== 'object'
      || Object.keys(window).some(key => !['start', 'end', 'everyMinutes'].includes(key))
      || !validTime(window.start) || !validTime(window.end)
      || window.start > window.end || !Number.isInteger(window.everyMinutes)
      || window.everyMinutes < 1 || window.everyMinutes > 1440) {
      throw Error('window needs same-day HH:mm start/end and everyMinutes from 1 to 1440');
    }
    const minutes = time => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
    const start = minutes(window.start);
    const count = Math.floor((minutes(window.end) - start) / window.everyMinutes) + 1;
    if (count > 48) throw Error('window may contain at most 48 checks per day');
    return Array.from({ length: count }, (_, index) => {
      const minute = start + index * window.everyMinutes;
      return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
    });
  }
  const times = Array.isArray(at) ? at : [at];
  if (!times.length || times.length > 48 || new Set(times).size !== times.length || times.some(time => !validTime(time))) {
    throw Error('at must be HH:mm or a list of 1–48 unique HH:mm times');
  }
  return [...times].sort();
}

const dayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** When a check runs in a few words, so a list of them reads as the whole calendar. */
export function whenItRuns({ cadence, at, window, weekday, day, date, events }) {
  const days = {
    weekly: [weekday].flat().map(value => dayNames[value]).join(', '),
    monthly: `day ${day}`,
    once: date,
    annual: `${events?.length ?? 0} annual occasions`,
  }[cadence];
  const times = window ? `${window.start}-${window.end} every ${window.everyMinutes}m` : [at].flat().join(', ');
  return [days, times].filter(Boolean).join(' ');
}

export function scheduleDate(date) {
  const match = typeof date === 'string' && date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const [year, month, day] = match ? match.slice(1).map(Number) : [];
  const value = match && new Date(Date.UTC(year, month - 1, day));
  if (!match || year < 1 || value.getUTCFullYear() !== year || value.getUTCMonth() !== month - 1 || value.getUTCDate() !== day) {
    throw Error('date must be a real YYYY-MM-DD calendar date');
  }
  return { year, month, day };
}

const confirmFields = new Set(['question', 'yes', 'no', 'whenPresent', 'readyCommand', 'runCommand']);

function validateConfirm(confirm) {
  if (!confirm || Array.isArray(confirm) || typeof confirm !== 'object') {
    throw Error('confirm must be an object');
  }
  for (const key of Object.keys(confirm)) {
    if (!confirmFields.has(key)) throw Error(`unknown confirm setting: ${key}`);
  }
  if (!text(confirm.question) || confirm.question.length > 200 || /[\r\n]/.test(confirm.question)) {
    throw Error('confirm.question must be one nonempty line up to 200 characters');
  }
  for (const label of ['yes', 'no']) {
    if (confirm[label] !== undefined && (!text(confirm[label]) || confirm[label].length > 80 || /[\r\n]/.test(confirm[label]))) {
      throw Error(`confirm.${label} must be one nonempty line up to 80 characters`);
    }
  }
  if (confirm.whenPresent !== undefined && typeof confirm.whenPresent !== 'boolean') {
    throw Error('confirm.whenPresent must be true or false');
  }
  for (const command of ['readyCommand', 'runCommand']) {
    if (confirm[command] !== undefined && (!text(confirm[command]) || confirm[command].length > 500 || /[\r\n]/.test(confirm[command]))) {
      throw Error(`confirm.${command} must be one nonempty command up to 500 characters`);
    }
  }
}

export function parseSchedule(source, cadence, path) {
  try {
    if (Buffer.byteLength(source) > 65536) throw Error('routine is too large');
    if (!cadences.includes(cadence)) throw Error('unknown recurrence folder');
    const match = source.match(frontMatter);
    if (!match) throw Error('expected JSON metadata between --- lines');
    const value = JSON.parse(match[1]);
    if (!value || Array.isArray(value) || typeof value !== 'object') throw Error('metadata must be an object');
    for (const key of Object.keys(value)) if (!fields.has(key)) throw Error(`unknown setting: ${key}`);
    if (!/^[a-z0-9][a-z0-9._-]{0,79}$/.test(value.id ?? '')) throw Error('invalid id');
    if (!text(value.title) || value.title.length > 160 || /[\r\n]/.test(value.title)) throw Error('invalid title');
    scheduleTimes(value);
    if (cadence === 'annual') validateAnnual(value);
    else if (value.events !== undefined) throw Error('events are for annual routines only');
    if (!text(value.timezone)) throw Error('timezone is required');
    new Intl.DateTimeFormat('en', { timeZone: value.timezone }).format();
    if (typeof value.enabled !== 'boolean') throw Error('enabled must be true or false');
    if (value.enabledAt !== undefined && !Number.isFinite(Date.parse(value.enabledAt))) throw Error('enabledAt must be a timestamp');
    validateBinding(value);
    if (!text(value.cwd) || !isAbsolute(value.cwd)) throw Error('cwd must be an absolute path');
    if (
      !Array.isArray(value.context)
      || value.context.length > 20
      || value.context.some(item => !text(item) || isAbsolute(item) || item.split(/[\\/]/).includes('..'))
    ) {
      throw Error('context must contain relative paths within cwd');
    }
    const weekdays = [value.weekday].flat();
    if (cadence === 'weekly'
      ? !weekdays.length || new Set(weekdays).size !== weekdays.length
        || weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)
      : value.weekday !== undefined) {
      throw Error('weekday must be 0–6 or a list of distinct 0–6 days, for weekly routines only');
    }
    if (cadence === 'monthly'
      ? !Number.isInteger(value.day) || value.day < 1 || value.day > 31
      : value.day !== undefined) {
      throw Error('day must be 1–31 for monthly routines only');
    }
    if (value.template !== undefined && !(typeof value.template === 'string' && TEMPLATE_NAMED.test(value.template))) {
      throw Error('template must name a template and its version, such as job-openings@1');
    }
    if (value.category !== undefined && !validCategory(value.category)) {
      throw Error('category must be a lowercase slug (letters, digits, hyphens, up to 32 chars)');
    }
    validateMemoryPolicy(value.memoryPolicy);
    const origins = value.browserOrigins;
    if (origins !== undefined && (!Array.isArray(origins) || origins.length < 1 || origins.length > 8
      || new Set(origins).size !== origins.length || !origins.every(browserOrigin))) {
      throw Error('browserOrigins must list 1–8 distinct exact HTTPS origins like https://example.org');
    }
    if (cadence === 'once') scheduleDate(value.date);
    else if (value.date !== undefined) throw Error('date is for once routines only');
    if (value.confirm !== undefined) validateConfirm(value.confirm);

    const prompt = match[2].trim();
    if (!text(prompt)) throw Error('instructions must be nonempty and contain no terminal controls');
    const parsed = { ...value, model: value.model ?? null, cadence, path, prompt };
    const fit = autoFitCategory(parsed);
    return { ...parsed, category: fit.category, categorySource: fit.source };
  } catch (error) {
    throw Error(`${path}: ${error.message}`, { cause: error });
  }
}

export function formatSchedule(schedule) {
  const { cadence, path, prompt, categorySource: _source, ...metadata } = schedule;
  if (_source && _source !== 'explicit') delete metadata.category;
  return `---\n${JSON.stringify(metadata, null, 2)}\n---\n${prompt}\n`;
}

/**
 * Turns one routine on or off, or gives it new times, in its own file. The change is checked as any routine file is
 * before it is written, and the rest of the file stays as it was. A routine from the old scheduler is not changed here.
 * Turning a routine on stamps `enabledAt`, so the slots that had already passed are never run; it waits for its next one.
 */
export function changeSchedule(root, id, change, now = new Date()) {
  const deleting = Object.hasOwn(change, 'delete');
  if (deleting && Object.keys(change).length !== 1) throw Error('Only deletion may be requested with a definition.');
  const editingEvents = Object.hasOwn(change, 'events');
  if (editingEvents && Object.keys(change).some(key => !['at', 'events', 'expectedDefinition'].includes(key))) throw Error('Invalid occasion edit.');
  const timing = Object.hasOwn(change, 'at') || Object.hasOwn(change, 'window');
  const versionedSwitch = Object.hasOwn(change, 'enabled') && Object.hasOwn(change, 'expectedDefinition');
  if (versionedSwitch && (Object.keys(change).length !== 2 || typeof change.enabled !== 'boolean')) throw Error('Invalid versioned switch.');
  const versionedTiming = !editingEvents && timing && Object.hasOwn(change, 'expectedDefinition');
  if (versionedTiming && Object.keys(change).some(key => !['at', 'window', 'expectedDefinition'].includes(key))) throw Error('Invalid timing edit.');
  if (!deleting && !editingEvents && !versionedTiming && !versionedSwitch && (!Object.keys(change).length || Object.keys(change).some(key => !changeable.includes(key)))) throw Error('Only enabled, at, window, category or memoryPolicy change here.');
  if ('at' in change && 'window' in change) throw Error('Choose at or window, not both.');
  const schedule = loadSchedules(root).schedules.find(item => item.id === id && item.cadence !== 'compatibility');
  if (!schedule) throw Error('Unknown exact native routine ID; list candidates first.');

  if (deleting) {
    const version = fileVersion(schedule.path);
    if (version === null || change.delete !== scheduleDefinition(schedule)) throw Error('Routine definition changed; confirm the current routine before deleting.');
    const current = parseSchedule(fs.readFileSync(schedule.path, 'utf8'), schedule.cadence, schedule.path);
    if (change.delete !== scheduleDefinition(current) || fileVersion(schedule.path) !== version) throw Error('Routine definition changed; confirm the current routine before deleting.');
    unlinkSync(schedule.path);
    return { id: schedule.id, deleted: true };
  }
  const version = fileVersion(schedule.path);
  if (version === null) throw Error('Routine definition changed; reopen it before saving.');
  const original = fs.readFileSync(schedule.path, 'utf8');
  const current = parseSchedule(original, schedule.cadence, schedule.path);
  if (current.id !== id) throw Error('Routine definition changed; reopen it before saving.');
  if ((editingEvents || versionedTiming || versionedSwitch) && (scheduleDefinition(current) !== change.expectedDefinition || scheduleDefinition(schedule) !== change.expectedDefinition)) {
    throw Error('Routine definition changed; reopen the current routine before saving.');
  }
  const [, front, body] = original.match(frontMatter);
  const metadata = JSON.parse(front);
  if ('at' in change) delete metadata.window;
  if ('window' in change) delete metadata.at;
  if ('category' in change && change.category === null) delete metadata.category;
  if ('memoryPolicy' in change && change.memoryPolicy === null) delete metadata.memoryPolicy;
  if (editingEvents) {
    if (current.cadence !== 'annual') throw Error('Routine changed; reopen the current occasions before saving.');
    metadata.at = change.at ?? current.at;
    metadata.events = stampEvents(current, change.events, metadata.at, now);
  } else {
    const applied = Object.fromEntries(Object.entries(change).filter(([key, v]) => key !== 'expectedDefinition' && v !== null));
    Object.assign(metadata, applied);
    if (current.cadence === 'annual' && 'at' in change) metadata.events = stampEvents(current, current.events, change.at, now);
  }
  if (change.enabled === true && !current.enabled) metadata.enabledAt = new Date(now).toISOString();
  scheduleTimes(metadata);
  const source = `---\n${JSON.stringify(metadata, null, 2)}\n---\n${body}`;
  const changed = parseSchedule(source, schedule.cadence, schedule.path);
  writePrivate(schedule.path, source, () => {
    change[commitGuard]?.();
    if (fileVersion(schedule.path) !== version) throw Error('Routine definition changed; reopen it before saving.');
  });
  return versionedSwitch && current.enabled !== changed.enabled
    ? { id, enabled: changed.enabled, previousEnabled: current.enabled, previousDefinition: scheduleDefinition(current), definition: scheduleDefinition(changed) }
    : changed;
}

/** A home keeps its old folder until a dashboard opens it, so a CLI call can never pull the folder out from under a running one. */
export function routinesFolder(root) {
  const folder = join(root, 'routines');
  const old = join(root, OLD_FOLDER);
  return !existsSync(folder) && existsSync(old) ? old : folder;
}

/**
 * Only the dashboard calls this, holding the lock, so nothing is reading the folder. The old path stays as a link because routines,
 * notes and memories can have it written out in full, and changing their text would count as changing them.
 */
export function moveRoutinesFolder(root) {
  const folder = join(root, 'routines');
  const old = join(root, OLD_FOLDER);
  if (existsSync(folder) || !lstatSync(old, { throwIfNoEntry: false })?.isDirectory()) return;

  renameSync(old, folder);
  symlinkSync('routines', old);
}

/** Runs keep their stored names. What a person or an agent reads says routine, and JSON escapes any quote inside a value, so this only ever matches a key. */
export const inRoutineWords = json => json.replaceAll('"scheduleId":', '"routineId":').replaceAll('"schedules":', '"routines":');

// The scheduler loads every routine each second, so a file is read and checked again only when its version changes. The parse is frozen,
// since every caller gets the same one, and so is what was wrong with a file that does not parse.
const parsedRoutines = new Map();
function parseRoutine(path, cadence) {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile()) throw Error('routine must be a regular file, not a symlink');
    if (stat.size > (cadence === 'compatibility' ? 1048576 : 65536)) throw Error('routine is too large');
    const source = fs.readFileSync(path, 'utf8');
    const schedule = cadence === 'compatibility' ? parseCompatibility(source, path) : parseSchedule(source, cadence, path);
    return { schedule };
  } catch (error) {
    return { error: { path, message: error.message } };
  }
}

export function loadSchedules(root) {
  const schedules = [];
  const errors = [];
  const base = routinesFolder(root);
  for (const cadence of [...cadences, 'compatibility']) {
    const directory = join(base, cadence);
    let entries;
    try {
      if (!lstatSync(directory).isDirectory()) throw Error('recurrence path must be a real directory');
      entries = readdirSync(directory).sort();
    } catch (error) {
      if (error.code !== 'ENOENT') errors.push({ path: directory, message: error.message });
      continue;
    }
    const extension = cadence === 'compatibility' ? '.json' : '.md';
    const files = entries.filter(name => name.endsWith(extension) && name !== 'README.md');
    for (const name of files) {
      const path = join(directory, name);
      const { schedule, error } = readVersioned(parsedRoutines, path, () => parseRoutine(path, cadence), 1024);
      if (schedule) schedules.push(schedule);
      else errors.push({ ...error });
    }
  }
  const ids = new Map();
  for (const schedule of schedules) {
    ids.set(schedule.id, (ids.get(schedule.id) ?? 0) + 1);
  }
  const valid = schedules.filter(schedule => {
    if (ids.get(schedule.id) === 1) return true;
    errors.push({ path: schedule.path, message: `duplicate routine id: ${schedule.id}` });
    return false;
  });
  const tally = { daily: 0, weekly: 0, monthly: 0, once: 0, annual: 0, compatibility: 0 };
  for (const item of valid) tally[item.cadence] += 1;
  const counts = {};
  for (const cadence of cadences) {
    if (cadence === 'annual' && tally.annual === 0) continue;
    counts[cadence] = tally[cadence];
  }
  if (tally.compatibility > 0) counts.compatibility = tally.compatibility;
  return {
    schedules: valid,
    errors,
    counts,
  };
}
