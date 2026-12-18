import fs, { closeSync, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { cadences, routinesFolder, validateBinding } from './schedules.mjs';
import { validateLauncher } from './launcher.mjs';
import { validateLauncherExcludeTools } from './launcher-profile.mjs';
import { validateProviderExtensions } from './provider-extensions.mjs';
import { resolveDataRoot } from './migration/admission.mjs';
import { copyJson, readVersioned } from './file-version.mjs';
import { enrollment } from './remote/credentials.mjs';
import { validatePersona } from './persona.mjs';
import { validateReview, validateSlots, validateTiers } from './tiers.mjs';
import { changeSelection, normalizeSelection, validateResourceSelection, resolveResourcePolicy } from './resource-policy.mjs';

export const defaultRoot = () => process.env.HOBKIN_HOME || join(homedir(), '.hobkin');
export const legacySources = (home = homedir()) => [
  join(home, '.hobkin-schedules.md'),
  join(home, '.hobkin-notes'),
  join(home, '.hobkin-reports-updates.md'),
  join(home, '.pi', 'agent', 'hobkin'),
];

export function atomicJson(file, value, { exclusive = false } = {}) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    const fd = openSync(temporary, 'wx', 0o600);
    try {
      writeFileSync(fd, `${JSON.stringify(value, null, 2)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }

    if (exclusive) linkSync(temporary, file);
    else fs.renameSync(temporary, file);
  } finally {
    rmSync(temporary, { force: true });
  }
}

// All supported native config writers cooperate on this short synchronous edit. SQLite's write
// transaction holds an OS lock until close (or process death). The database holds no config data;
// keep its inode stable, never unlink it. This is not a filesystem-wide CAS against other editors.
export function updateConfig(root, edit) {
  const home = resolveDataRoot(root);
  const directory = join(home, 'config-write');
  try { mkdirSync(directory, { mode: 0o700 }); }
  catch (error) { if (error.code !== 'EEXIST') throw error; }
  const stat = lstatSync(directory);
  if (!stat.isDirectory() || stat.mode & 0o077) throw Error('Hobkin configuration lock directory must be private.');
  const lock = join(directory, 'lock.sqlite');
  const existing = lstatSync(lock, { throwIfNoEntry: false });
  if (existing && !existing.isFile()) throw Error('Hobkin configuration lock must be a regular file.');
  const db = new DatabaseSync(lock);
  try {
    try { db.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE'); }
    catch (error) {
      if (error.errcode === 5 || error.errcode === 6) throw Error('Hobkin configuration is busy; read again before changing it.');
      throw error;
    }
    const next = edit(loadConfig(home));
    atomicJson(join(home, 'config.json'), next);
    return next;
  } finally {
    db.close();
  }
}

const cachedConfigs = new Map();

function readCachedConfig(home) {
  const file = join(home, 'config.json');
  return readVersioned(cachedConfigs, file, () => {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > 65536) throw Error('Hobkin configuration must be a bounded regular file.');
    return validateConfig(JSON.parse(readFileSync(file, 'utf8')), { allowLegacyHarness: true });
  }, 32);
}

export function loadConfig(root) {
  return copyJson(readCachedConfig(resolveDataRoot(root)));
}

// The settings as saved, read again whenever the file's version changes, so `hobkin learning` in another terminal reaches a running
// dashboard on its next look. Null when the file cannot be read, which is not worth failing a refresh. Only the switches below read this.
function savedConfigWithHome(root) {
  let home;
  try {
    home = resolveDataRoot(root);
  } catch {
    return { home: null, config: null };
  }
  try {
    return { home, config: readCachedConfig(home) };
  } catch {
    return { home, config: null };
  }
}

function savedConfig(root) {
  return savedConfigWithHome(root).config;
}

function settingOn(root, name) {
  return savedConfig(root)?.[name]?.enabled === true;
}

function setSetting(root, name, enabled) {
  updateConfig(root, config => ({ ...config, [name]: { enabled } }));
  return { enabled };
}

export const learningEnabled = root => settingOn(root, 'learning');

export const setLearning = (root, enabled) => setSetting(root, 'learning', enabled);

/** Whether agents use Hobkin's built-in native Canvas browser. Off until opted in from Settings. */
export const nativeBrowserEnabled = root => settingOn(root, 'nativeBrowser');

export function setNativeBrowser(root, enabled) {
  if (typeof enabled !== 'boolean') throw Error('Native Hobkin browser must be on or off.');
  return setSetting(root, 'nativeBrowser', enabled);
}

/** On unless the user turned it off. A configuration hobkin cannot read sends nothing. */
function settingNotOff(root, name) {
  const config = savedConfig(root);
  return config ? config[name]?.enabled !== false : false;
}

/** Feedback goes only on the user's yes to each report. Off stops what waits in the outbox too. */
export const feedbackEnabled = root => settingNotOff(root, 'feedback');

export const setFeedback = (root, enabled) => setSetting(root, 'feedback', enabled);

/**
 * Usage events go only once the user said yes, in the first-run setup or with `hobkin telemetry upload on`. A home
 * never asked sends and enrolls nothing, unless it was enrolled with hobkin's server before hobkin asked: that one
 * keeps sending, as it did, until the user says no. A configuration hobkin cannot read sends nothing.
 */
export function telemetryUploadEnabled(root) {
  const { home, config } = savedConfigWithHome(root);
  if (!config) return false;
  const said = config.telemetryUpload?.enabled;
  if (typeof said === 'boolean') return said;
  return enrollment(home).enrolled;
}

export const setTelemetryUpload = (root, enabled) => setSetting(root, 'telemetryUpload', enabled);

export function readPersona(root) {
  const home = resolveDataRoot(root);
  try {
    return validatePersona(readCachedConfig(home).persona);
  } catch (error) {
    if (error.code === 'ENOENT' && error.path === join(home, 'config.json')) return 'Normal';
    throw error;
  }
}

export function setPersona(root, persona) {
  persona = validatePersona(persona);
  updateConfig(root, config => ({ ...config, persona }));
  return persona;
}

export function readResourceSelection(root, candidates) {
  const selection = validateResourceSelection(readCachedConfig(resolveDataRoot(root)).resourceSelection);
  resolveResourcePolicy(selection, 'main', candidates);
  return copyJson(selection);
}

export function setResourceSelection(root, selection, candidates) {
  selection = validateResourceSelection(selection);
  resolveResourcePolicy(selection, 'main', candidates);
  updateConfig(root, current => {
    const config = { ...current, resourceSelection: selection };
    if (Buffer.byteLength(`${JSON.stringify(config, null, 2)}\n`) > 65536) throw Error('Resource selection exceeds bounded configuration size.');
    return config;
  });
  return selection;
}

/** What each kind of agent loads of Pi's, as version 2 (`_specs/038-resources`). Version 1 or none reads as nothing chosen. */
export const readSelection = root => normalizeSelection(readCachedConfig(resolveDataRoot(root)).resourceSelection);

/** Turns ids on or off for one kind, checked against a catalog, and keeps the result in config.json within its bound. */
export function applySelection(root, change, catalog) {
  return updateConfig(root, current => {
    const resourceSelection = changeSelection(normalizeSelection(current.resourceSelection), change, catalog);
    const config = { ...current, resourceSelection };
    if (Buffer.byteLength(`${JSON.stringify(config, null, 2)}\n`) > 65536) throw Error('Resource selection exceeds bounded configuration size.');
    return config;
  }).resourceSelection;
}

/**
 * The most `concurrency` may say. It is how many runs may be working when one that was asked for starts: a
 * `hobkin session` job, a routine run by hand, a workflow its integration starts. Those wait, or are refused, at the
 * limit. A routine or a reminder at its own time never waits for a place. A new home starts at 2 (`initialize`).
 */
export const MOST_CONCURRENCY = 16;

export function validateConfig(config, { allowLegacyHarness = false } = {}) {
  if (
    config.version !== 2
    || !Number.isFinite(Date.parse(config.initializedAt))
    || !isAbsolute(config.main?.cwd ?? '')
  ) {
    throw Error('Invalid Hobkin configuration.');
  }
  validateBinding({ harness: 'pi', ...config.main }, { allowLegacyHarness });
  validateBinding(config.background, { allowLegacyHarness });
  validateLauncher(config.launcher);
  // What each kind of agent leaves out of a launcher's tools. Only a run through a launcher reads it.
  validateLauncherExcludeTools(config.launcherExcludeTools);
  validateProviderExtensions(config.providerExtensions);
  validatePersona(config.persona);
  // A version 2 selection is checked as one; every other value is checked as before.
  if (config.resourceSelection?.version === 2) normalizeSelection(config.resourceSelection);
  else validateResourceSelection(config.resourceSelection);
  validateTiers(config.tiers);
  validateSlots(config.slots);
  validateReview(config.review);
  // Jobs have no automatic deadline; a timeoutMs left in older configs is ignored.
  if (!Number.isInteger(config.concurrency) || config.concurrency < 1 || config.concurrency > MOST_CONCURRENCY) {
    throw Error('Invalid execution limits.');
  }
  return config;
}

export function initialize(root, { cwd = process.cwd(), now = new Date().toISOString(), legacySources: sources = [] } = {}) {
  root = resolveDataRoot(root);
  if (existsSync(join(root, 'config.json'))) return loadConfig(root);
  if (sources.some(path => existsSync(path))) {
    throw Error('Legacy Hobkin data detected. A verified migration is required before initialization; nothing was changed.');
  }
  if (!isAbsolute(cwd) || !Number.isFinite(Date.parse(now))) throw Error('Initialization requires an absolute cwd and a valid date.');
  mkdirSync(root, { recursive: true, mode: 0o700 });
  if (!lstatSync(root).isDirectory()) throw Error('Hobkin home must be a real directory.');
  const routines = routinesFolder(root);
  for (const cadence of cadences) {
    mkdirSync(join(routines, cadence), { recursive: true, mode: 0o700 });
  }

  const guide = join(routines, 'README.md');
  try {
    writeFileSync(guide, readFileSync(new URL('../prompts/routine-setup.md', import.meta.url)), { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }

  const config = {
    version: 2,
    initializedAt: now,
    main: { cwd, model: null, effort: 'medium' },
    background: { harness: 'pi', model: null, effort: 'medium' },
    concurrency: 2,
  };
  try {
    atomicJson(join(root, 'config.json'), config, { exclusive: true });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  return loadConfig(root);
}
