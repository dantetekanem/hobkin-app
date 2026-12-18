import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { atomicJson } from './config.mjs';
import { copyJson, fileVersion, readVersioned } from './file-version.mjs';
import { parseSchedule } from './schedules.mjs';

/**
 * Workflows (065-integration-drops): each integration's folder of `<name>.md` files, a second source of routines that
 * hobkin only reads. A file is a routine's: JSON front matter between --- lines and the directions as its body, with
 * these differences. Its id is `<integration id>/<file name>`, so it says none or that name. Its schedule (`at` or
 * `window`, with `timezone` and a `weekday`, `day` or `date`) may be left out, and its cadence follows from what it gives:
 * weekly with `weekday`, monthly with `day`, once with `date`, daily otherwise. `on` lists what else starts it:
 * `press`, `start` and `after:<command>`. `model`, `effort` and `cwd` default to the home's background ones, and
 * `context` to none. Whether it is on is the home's (`runtime/workflows.json`), never the file's, and so is when it was
 * first seen in its folder (`runtime/workflows-seen.json`): a time that passed before then never runs.
 */

const INTEGRATION_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const NAME = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const STARTS = /^(press|start|after:[A-Za-z0-9][A-Za-z0-9_.:-]{0,119})$/;
const MOST_BYTES = 65536;
const fields = new Set(['id', 'title', 'at', 'window', 'timezone', 'harness', 'model', 'effort', 'cwd', 'context', 'weekday', 'day', 'date', 'on']);
const frontMatter = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/;
const switchesFile = root => join(root, 'runtime', 'workflows.json');
const seenFile = root => join(root, 'runtime', 'workflows-seen.json');
/** Whether a workflow keeps a schedule of its own. One with none starts only by what its `on` lists. */
export const hasSchedule = schedule => schedule.at !== undefined || schedule.window !== undefined;

/** The folders the host's integrations give, `[{ id, folder, tools }]`. One that is not well formed is left out. */
export function workflowFoldersOf(integrations) {
  let folders;
  try {
    folders = integrations?.workflowFolders?.();
  } catch {
    return [];
  }
  const seen = new Set();
  return (Array.isArray(folders) ? folders : []).filter(item => {
    if (!item || typeof item.id !== 'string' || !INTEGRATION_ID.test(item.id) || seen.has(item.id) || typeof item.folder !== 'string' || !isAbsolute(item.folder)) return false;
    seen.add(item.id);
    return true;
  }).map(({ id, folder, tools }) => ({ id, folder, tools: Array.isArray(tools) ? tools.filter(name => typeof name === 'string') : [] }));
}

/** One workflow file, checked as a routine is, as the runner keeps it. */
export function parseWorkflow(source, { integration, name, path }, defaults) {
  try {
    if (Buffer.byteLength(source) > MOST_BYTES) throw Error('workflow is too large');
    const match = source.match(frontMatter);
    if (!match) throw Error('expected JSON metadata between --- lines');
    const value = JSON.parse(match[1]);
    if (!value || Array.isArray(value) || typeof value !== 'object') throw Error('metadata must be an object');
    for (const key of Object.keys(value)) if (!fields.has(key)) throw Error(`unknown setting: ${key}`);
    if (value.id !== undefined && value.id !== name) throw Error('id must be the file name, or left out');
    const on = value.on ?? [];
    if (!Array.isArray(on) || on.length > 20 || new Set(on).size !== on.length || on.some(start => typeof start !== 'string' || !STARTS.test(start))) {
      throw Error('on must list distinct starts: press, start or after:<command>');
    }
    const { on: _on, id: _id, ...routine } = value;
    const scheduled = hasSchedule(routine);
    if (!scheduled && !on.length) throw Error('a workflow needs a schedule or something in on that starts it');
    if (!scheduled && ['timezone', 'weekday', 'day', 'date'].some(key => routine[key] !== undefined)) throw Error('timezone, weekday, day and date go with a schedule');
    const cadence = routine.weekday !== undefined ? 'weekly' : routine.day !== undefined ? 'monthly' : routine.date !== undefined ? 'once' : 'daily';
    // Checked as a routine is: one with no schedule is checked with a stand-in time that it does not keep.
    const checked = { harness: 'pi', model: defaults.model ?? null, effort: defaults.effort, cwd: defaults.cwd, context: [], ...routine,
      id: name, enabled: true, ...(scheduled ? {} : { at: '00:00', timezone: 'UTC' }) };
    const parsed = parseSchedule(`---\n${JSON.stringify(checked)}\n---\n${match[2]}`, cadence, path);
    const { at, timezone, enabled: _enabled, ...kept } = parsed;
    const times = scheduled ? { ...(at === undefined ? {} : { at }), timezone, cadence } : { cadence: null };
    return { ...kept, ...times, id: `${integration}/${name}`, integration, on };
  } catch (error) {
    throw Error(error.message.startsWith(`${path}: `) ? error.message : `${path}: ${error.message}`, { cause: error });
  }
}

// The runner reads every workflow each second, so a file is parsed again only when it, or the defaults it takes, change.
const parsedWorkflows = new Map();
function readWorkflow(path, place, defaults, defaultsKey = JSON.stringify(defaults)) {
  const key = `${path}\0${defaultsKey}`;
  const version = fileVersion(path);
  const known = parsedWorkflows.get(key);
  if (known && version !== null && known.version === version) return known.value;
  let value;
  try {
    const stat = lstatSync(path);
    if (!stat.isFile()) throw Error('workflow must be a regular file, not a symlink');
    if (stat.size > MOST_BYTES) throw Error('workflow is too large');
    value = { schedule: parseWorkflow(readFileSync(path, 'utf8'), { ...place, path }, defaults) };
  } catch (error) {
    value = { error: { path, message: error.message } };
  }
  if (parsedWorkflows.size > 1024) parsedWorkflows.clear();
  if (version !== null) parsedWorkflows.set(key, { version, value });
  return value;
}

const switchesCache = new Map();
function readWorkflowSwitchesFrozen(root) {
  const file = switchesFile(root);
  return readVersioned(switchesCache, file, () => {
    try {
      const saved = JSON.parse(readFileSync(file, 'utf8'));
      if (!saved || typeof saved.switches !== 'object' || Array.isArray(saved.switches)) throw Error('workflow switches must be an object');
      return { switches: saved.switches };
    } catch (error) {
      if (error.code === 'ENOENT') return { switches: {} };
      return { switches: {}, error: { path: file, message: `${error.message}; every workflow stays off until it is fixed` } };
    }
  }, 64);
}

/** Whether the user turned each workflow on or off, by its id, as `{ enabled, at }`. A file that cannot be read turns every one off. */
export function readWorkflowSwitches(root) {
  return copyJson(readWorkflowSwitchesFrozen(root));
}

/** Turns one workflow on or off in the home. Turning one on again stamps when, so the times it missed meanwhile never run. */
export function switchWorkflow(root, id, enabled, now = new Date()) {
  const { switches, error } = readWorkflowSwitchesFrozen(root);
  if (error) throw Error(error.message);
  atomicJson(switchesFile(root), { version: 1, switches: { ...switches, [id]: { enabled, at: new Date(now).toISOString() } } });
}

const seenCache = new Map();
function readSavedSeen(root) {
  const file = seenFile(root);
  return readVersioned(seenCache, file, () => {
    try {
      const read = JSON.parse(readFileSync(file, 'utf8'))?.seen;
      if (read && typeof read === 'object' && !Array.isArray(read)) {
        const keys = Object.keys(read);
        const valid = {};
        let allValid = true;
        for (const key of keys) {
          const value = read[key];
          if (typeof value === 'string' && Number.isFinite(Date.parse(value))) valid[key] = value;
          else allValid = false;
        }
        return { saved: read, keys, valid, allValid };
      }
    } catch {
      // Nothing kept yet, or nothing readable: every workflow here is seen now.
    }
    return { saved: {}, keys: [], valid: {}, allValid: true };
  }, 64);
}

/**
 * When each of these workflows was first seen, by its id, kept in the home. One not kept yet is seen now, and one that
 * is gone is forgotten, so a workflow that comes back counts from its return. The record is written only when it changes;
 * one that cannot be read starts again from now, which runs nothing twice.
 */
function firstSeen(root, ids, now) {
  const { saved, keys, valid, allValid } = readSavedSeen(root);
  if (allValid && ids.length === keys.length) {
    let same = true;
    for (let i = 0; i < ids.length; i += 1) {
      if (ids[i] !== keys[i]) { same = false; break; }
    }
    if (same) return { ...valid };
  }
  const at = new Date(now).toISOString();
  const seen = Object.fromEntries(ids.map(id => [id, Object.hasOwn(valid, id) ? valid[id] : at]));
  if (JSON.stringify(seen) !== JSON.stringify(saved)) {
    try {
      atomicJson(seenFile(root), { version: 1, seen });
    } catch {
      // The times hold for this read, and the next read tries to keep them again.
    }
  }
  return seen;
}

const later = (one, other) => (other && Date.parse(other) > Date.parse(one) ? other : one);

/**
 * Every workflow in these folders, in folder and then name order, with whether it is on and, as `enabledAt`, the time
 * before which nothing of its schedule runs: when it was first seen, or turned on again after that. `defaults` are the
 * home's background `{ model, effort, cwd }`. A missing folder has none; a file that does not parse is an error, as a
 * routine's is, and counts as gone.
 */
export function loadWorkflows(root, folders, defaults, now = Date.now()) {
  const schedules = [];
  const errors = [];
  const { switches, error } = readWorkflowSwitchesFrozen(root);
  if (error) errors.push({ ...error });
  const defaultsKey = JSON.stringify(defaults);
  for (const { id: integration, folder } of folders) {
    let names;
    try {
      if (!lstatSync(folder).isDirectory()) throw Error('workflows must be a real directory');
      names = readdirSync(folder).filter(file => file.endsWith('.md') && file !== 'README.md').sort();
    } catch (failure) {
      if (failure.code !== 'ENOENT') errors.push({ path: folder, message: failure.message });
      continue;
    }
    for (const file of names) {
      const path = join(folder, file);
      const name = file.slice(0, -3);
      if (!NAME.test(name)) {
        errors.push({ path, message: 'a workflow is named in lowercase letters, digits, dots, dashes and underscores' });
        continue;
      }
      const { schedule, error: failed } = readWorkflow(path, { integration, name }, defaults, defaultsKey);
      if (failed) {
        errors.push({ ...failed });
        continue;
      }
      schedules.push(schedule);
    }
  }
  const seen = firstSeen(root, schedules.map(schedule => schedule.id), now);
  return {
    schedules: schedules.map(schedule => {
      const turned = switches[schedule.id];
      const enabled = !error && turned?.enabled !== false;
      return { ...schedule, enabled, ...(enabled ? { enabledAt: later(seen[schedule.id], turned?.at) } : {}) };
    }),
    errors,
  };
}

export const WORKFLOWS_HELP = `  workflows list [--json]  list workflows contributed by running integrations and paused workflow integrations
  workflows show INTEGRATION/NAME [--json]  inspect the exact contribution
  workflows run|enable|disable INTEGRATION/NAME [--json]  focus the exact native user control; nothing runs or changes until the user acts
  workflows outcome HANDOFF [--json]  read the exact native action receipt only
  Workflow commands accept --home directory. Discovery does not start workflows.
`;
const HELP = new Set(['help', '--help', '-h']);
const CLI_OPERATIONS = new Set(['list', 'show', 'run', 'enable', 'disable', 'outcome']);
const EXACT_ID = /^[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9._-]{0,79}$/;
const printable = value => typeof value === 'string' && value.length > 0 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);

export function parseWorkflows(args) {
  const [action, ...rest] = args;
  if (HELP.has(action) && rest.length === 0 || CLI_OPERATIONS.has(action) && rest.length === 1 && HELP.has(rest[0])) return { help: true };
  const invalid = () => { throw Error('Invalid workflows command. Run hobkin workflows --help.'); };
  if (!CLI_OPERATIONS.has(action)) invalid();
  const id = action === 'list' ? undefined : rest.shift();
  if (action !== 'list' && (typeof id !== 'string' || !(action==='outcome' ? /^[a-f0-9-]{36}$/.test(id) : EXACT_ID.test(id)))) invalid();
  const json = rest[0] === '--json';
  if (rest.length !== (json ? 1 : 0)) invalid();
  return { action, id, json };
}

export async function runWorkflows(root, args) {
  const { action, id, json, help } = parseWorkflows(args);
  if (help) return WORKFLOWS_HELP;
  const { realpath, readFile } = await import('node:fs/promises');
  const { basename, dirname } = await import('node:path');
  const { resolveDataRoot } = await import('./migration/admission.mjs');
  let home, address;
  try {
    home = await realpath(root);
    if (basename(home) === 'data' && basename(dirname(dirname(home))) === 'migration') throw Error('Select the outer workspace.');
    resolveDataRoot(home);
    address = JSON.parse(await readFile(join(home, 'client', 'host.json'), 'utf8'));
  } catch { throw Error('Hobkin is not running in a verified selected home.'); }
  const { port, token } = address ?? {};
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw Error('Invalid Hobkin host address.');
  const text = value => printable(value) && !value.includes(token);
  const invalid = () => { throw Error('Workflow inventory or handoff receipt invalid; no execution or change was requested.'); };
  const ask = async path => {
    let response, body;
    try {
      response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(8000),
        headers: { authorization: `Bearer ${token}`, 'X-Hobkin-Home': encodeURIComponent(home) },
      });
      body = await response.json();
    } catch { invalid(); }
    if (!response.ok || body?.ok !== true) {
      if (response.status >= 300 && response.status < 400) invalid();
      throw Error(`Workflow unavailable: ${text(body?.error) ? body.error : `HTTP ${response.status}`}.`);
    }
    if (body.home !== home || JSON.stringify(body).includes(token)) invalid();
    return body;
  };
  const row = value => {
    if (!value || typeof value.id !== 'string' || !EXACT_ID.test(value.id) || value.id.split('/')[0] !== value.integration || !text(value.title) || typeof value.enabled !== 'boolean' || typeof value.presses !== 'boolean' || value.state !== (value.enabled ? 'enabled' : 'disabled') || !Array.isArray(value.starts) || !value.starts.every(text) || value.presses !== value.starts.includes('press') || !(value.cadence === null || ['daily','weekly','monthly','once'].includes(value.cadence)) || typeof value.version !== 'string' || !/^[0-9a-f]{64}$/.test(value.version)) invalid();
    const { id, integration, title, enabled, presses, starts, cadence, state, version } = value;
    return { id, integration, title, enabled, presses, starts, cadence, state, version };
  };
  const print = value => `${JSON.stringify(value)}\n`;
  const line = value => `${value.id}  ${value.title}  ${value.state}${value.presses ? ' · press' : ''}${value.cadence ? ` · ${value.cadence}` : ''}\n`;
  if (action === 'outcome') {
    const body = await ask(`/workflows/outcome/${id}`);
    if (body.handoff !== id || !['unobserved','pending','refused','run-returned','switch-saved'].includes(body.status)) invalid();
    const evidence = body.status === 'run-returned' ? {run:body.run} : body.status === 'switch-saved' ? {enabled:body.enabled} : {};
    if (body.status === 'run-returned' && !(typeof body.run === 'string' && /^once:[a-f0-9]{64}$/.test(body.run)) || body.status === 'switch-saved' && typeof body.enabled !== 'boolean') invalid();
    return json ? print({handoff:id,status:body.status,...evidence}) : `${body.status} (native workflow action only).\n`;
  }
  if (action === 'list') {
    const body = await ask('/workflows/list');
    if (!text(body.epoch) || !Array.isArray(body.workflows) || !Array.isArray(body.integrations)) invalid();
    const workflows = body.workflows.map(row);
    const integrations = body.integrations.map(value => {
      if (!value || typeof value.id !== 'string' || !INTEGRATION_ID.test(value.id) || !text(value.name) || !['running','paused','unavailable'].includes(value.state)) invalid();
      const { id, name, state } = value;
      return { id, name, state };
    });
    if (new Set(workflows.map(item => item.id)).size !== workflows.length || new Set(integrations.map(item => item.id)).size !== integrations.length || workflows.some(item => !integrations.some(entry => entry.id === item.integration && entry.state === 'running'))) invalid();
    return json ? print({ integrations, workflows }) : (workflows.map(line).join('') || 'No available workflows.\n') + integrations.filter(item => item.state !== 'running').map(item => `${item.id}: integration ${item.state}; workflows unavailable.\n`).join('');
  }
  const body = await ask(`/workflows/show/${id}`);
  const selected = row(body.workflow);
  if (!text(body.epoch) || selected.id !== id) invalid();
  if (action === 'show') return json ? print(selected) : `${line(selected)}Starts: ${selected.starts.join(', ') || 'schedule only'}\n`;
  if (action === 'run' && (!selected.enabled || !selected.presses)) throw Error('This workflow is not enabled for a user press. Nothing ran.');
  if (action !== 'run' && selected.enabled === (action === 'enable')) return json ? print({ id, state: selected.state, handedOff: false, executed: false }) : `${id}: already ${selected.state}; no change.\n`;
  const { runUiDrive } = await import('./ui-drive.mjs');
  const { matchesWorkflowTarget, isWorkflowTargetAction } = await import('./workflow-target-contract.mjs');
  const target = { kind: 'workflow-target', id, operation: action, epoch: body.epoch, version: selected.version, enabled: selected.enabled, presses: selected.presses };
  if (!isWorkflowTargetAction(target)) invalid();
  const observed = JSON.parse(await runUiDrive(home, { action: target, json: true }));
  if (observed.home !== home || !matchesWorkflowTarget(target, observed.view)) invalid();
  const receipt = observed.view.workflowTarget;
  return json ? print(receipt) : `${id}: ${action} control focused for your decision. Not run or changed by the CLI.${receipt.handoff ? ` Read outcome: hobkin workflows outcome ${receipt.handoff}` : ''}\n`;
}
