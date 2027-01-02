import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { atomicJson } from './config.mjs';
import { copyJson, readVersioned } from './file-version.mjs';
import { executeShell } from './shell.mjs';
import { bodyFromValue, bodyOf, checkBoard, checkWidget, commandKey, ID, MOST_WIDGETS, OWN_BOARD, SECTIONS_ONLY } from './widget-shapes.mjs';

/**
 * Home's widgets (078-home-widgets): the board in `widgets/board.json`, and each command widget's last result in
 * `widgets/values/<id>.json`, written by whoever ran it. The `hobkin widgets` command changes the board, and the host
 * follows both files, runs command widgets on their schedules and tells the window.
 */

export const BOARD = join('widgets', 'board.json');
export const VALUES = join('widgets', 'values');
export const RUN_TIMEOUT_MS = 30_000;
export const OUTPUT_MOST_BYTES = 256 * 1024;
const INPUT_MOST_BYTES = 64 * 1024;
const ERROR_LENGTH = 300;

const valueFile = (root, id) => join(root, VALUES, `${id}.json`);
const ownBoard = (commands = true) => (commands ? OWN_BOARD : SECTIONS_ONLY).map(widget => ({ ...widget }));

const boardCache = new Map();
const valueCache = new Map();

/**
 * The board as the home holds it: Hobkin's own sections when there is no file, and when the file can't be read, with
 * what is wrong. A widget that is not right is left out and named. `broken` says the file itself can't be read, and
 * `saved` is its list as written, what a removal keeps of the widgets it leaves.
 */
export function readBoard(root, { defaultCommands = true } = {}) {
  const file = join(root, BOARD);
  const cached = readVersioned(boardCache, file, () => {
    let saved;
    try {
      saved = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      const why = error instanceof SyntaxError ? 'it is not JSON' : error.message;
      return { widgets: ownBoard(false), problem: `The widgets file can't be read: ${why}.`, broken: true, file };
    }
    if (!Array.isArray(saved?.widgets)) {
      return { widgets: ownBoard(false), problem: 'The widgets file has no list of widgets.', broken: true, file };
    }
    return { ...checkBoard(saved.widgets), broken: false, file, saved: saved.widgets };
  }, 64);
  if (cached === null) return { widgets: ownBoard(defaultCommands), problem: null, broken: false, file };
  return copyJson(cached);
}

export function writeBoard(root, widgets) {
  atomicJson(join(root, BOARD), { version: 1, widgets });
}

const clipped = words => {
  const line = String(words).replace(/\s+/g, ' ').trim();
  return line.length > ERROR_LENGTH ? `${line.slice(0, ERROR_LENGTH - 1)}…` : line;
};

/** A kept result as the window may draw it, or null when the file is not one. Its body is checked again, as it is a file. */
function checkedValue(saved, id) {
  const kept = saved && typeof saved === 'object' && saved.id === id && typeof saved.key === 'string' && typeof saved.at === 'string';
  if (!kept) return null;
  let body = null;
  try {
    body = saved.body ? bodyFromValue(saved.body) : null;
  } catch {
    body = null;
  }
  return {
    id,
    key: saved.key,
    at: saved.at,
    ms: Number.isFinite(saved.ms) ? saved.ms : 0,
    error: typeof saved.error === 'string' ? clipped(saved.error) : null,
    body,
    bodyAt: body && typeof saved.bodyAt === 'string' ? saved.bodyAt : null,
  };
}

export function readValue(root, id) {
  const file = valueFile(root, id);
  const cached = readVersioned(valueCache, file, () => {
    try {
      return checkedValue(JSON.parse(readFileSync(file, 'utf8')), id);
    } catch {
      return null;
    }
  }, 256);
  return copyJson(cached);
}

/** Every kept result, by its widget's id. A file that is not one is left out. */
export function readValues(root) {
  const values = {};
  let names = [];
  try {
    names = readdirSync(join(root, VALUES));
  } catch {
    return values;
  }
  for (const name of names) {
    const id = name.endsWith('.json') ? name.slice(0, -5) : '';
    if (!ID.test(id)) continue;
    const value = readValue(root, id);
    if (value) values[id] = value;
  }
  return values;
}

/** When each kept result's file last changed, by id: what a follower compares before it reads them. */
export function valueStamps(root) {
  const folder = join(root, VALUES);
  const stamps = {};
  try {
    for (const name of readdirSync(folder)) {
      if (!name.endsWith('.json')) continue;
      const { mtimeMs, size } = statSync(join(folder, name));
      stamps[name.slice(0, -5)] = `${mtimeMs}:${size}`;
    }
  } catch {
    // No folder yet: nothing ran.
  }
  return stamps;
}

const WIDGET_ENV_ALLOWLIST = ['PATH', 'HOME', 'TMPDIR', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LC_ALL', 'TZ', 'TERM'];
const MUTATING_ACTIONS = new Set(['add', 'change', 'move', 'remove', 'reset']);

/** The environment a widget's command gets: an explicit minimal allowlist without ambient secrets or Hobkin tokens, plus Hobkin's home. */
export function widgetEnv(root, env = process.env, { fresh = false } = {}) {
  const allowed = {};
  for (const key of WIDGET_ENV_ALLOWLIST) {
    if (typeof env?.[key] === 'string') allowed[key] = env[key];
  }
  return { ...allowed, HOBKIN_HOME: root, ...(fresh ? { HOBKIN_WIDGET_REFRESH: '1' } : {}) };
}

const shellWord = value => `'${String(value).replaceAll("'", "'\\''")}'`;

/**
 * A widget's command as bash runs it: with the Bun Hobkin runs on, first on the PATH, so `hobkin` and
 * `bun` in a widget never run on an older Bun a version manager put first. It is set in the command because a login
 * shell's profile puts its own folders first.
 */
const onHobkinRuntime = run => `export PATH=${shellWord(dirname(process.execPath))}:"$PATH"\n${run}`;

const lastLine = output => String(output ?? '').split('\n').map(line => line.trim()).filter(Boolean).at(-1);

/** Why a command's run failed, in words, or null when it ended well. */
function failureOf(result, { timedOut, timeoutMs }) {
  if (timedOut) return `It ran longer than ${timeoutMs / 1000} seconds, so it was stopped.`;
  if (result.truncated) return `It printed more than ${OUTPUT_MOST_BYTES / 1024} KiB, so it was stopped.`;
  if (result.code === 0) return null;
  const said = lastLine(result.stderr) ?? result.error;
  if (said) return clipped(said);
  return result.signal ? `It was stopped by ${result.signal}.` : `It ended with code ${result.code}.`;
}

/**
 * Runs a command widget once with `bash -lc`, in Hobkin's home or its own folder, and gives what Home would show:
 * the body its output draws, or why it failed. Never throws for a command that fails.
 */
export async function runWidget(root, widget, options = {}) {
  const {
    shell = executeShell,
    env = process.env,
    home = homedir(),
    timeoutMs = RUN_TIMEOUT_MS,
    now = Date.now,
    fresh = false,
  } = options;
  if (widget.kind !== 'command') throw Error(`A ${widget.kind} widget draws in the window. Only a command widget runs.`);

  const cwd = widget.cwd?.startsWith('~/') ? join(home, widget.cwd.slice(2)) : widget.cwd ?? root;
  const started = now();
  const ran = {
    id: widget.id,
    key: commandKey(widget.run, widget.cwd),
    at: new Date(started).toISOString(),
  };
  const ended = fields => ({ ...ran, ms: Math.max(0, now() - started), body: null, error: null, ...fields });
  if (!existsSync(cwd)) return ended({ error: `Its folder ${cwd} is not there.` });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let result;
  try {
    const command = { command: onHobkinRuntime(widget.run), cwd, signal: controller.signal, env: widgetEnv(root, env, { fresh }) };
    result = await shell(command, { maxOutputBytes: OUTPUT_MOST_BYTES });
  } catch (error) {
    return ended({ error: clipped(error?.message ?? error) });
  } finally {
    clearTimeout(timer);
  }

  const failure = failureOf(result, { timedOut: controller.signal.aborted, timeoutMs });
  if (failure) return ended({ error: failure });
  try {
    return ended({ body: bodyOf(result.stdout) });
  } catch (error) {
    return ended({ error: clipped(error.message) });
  }
}

/**
 * Keeps a run's result for its widget, so Home shows it and a restart starts from it. A run that failed keeps the
 * last good body of the same command under its error.
 */
export function keepResult(root, result) {
  const before = readValue(root, result.id);
  const same = before?.key === result.key ? before : null;
  const value = result.error
    ? { ...result, body: same?.body ?? null, bodyAt: same?.bodyAt ?? null }
    : { ...result, bodyAt: result.at };
  atomicJson(valueFile(root, result.id), { version: 1, ...value });
  return value;
}

/** Each widget of the board with how a command widget last ran, as an agent reads the board. */
function listing(root) {
  const board = readBoard(root);
  const widgets = board.widgets.map(widget => {
    if (widget.kind !== 'command') return widget;
    const value = readValue(root, widget.id);
    if (value?.key !== commandKey(widget.run, widget.cwd)) return { ...widget, last: null };
    const last = {
      at: value.at,
      ms: value.ms,
      error: value.error,
      shows: value.body,
      shownSince: value.bodyAt,
    };
    return { ...widget, last };
  });
  return { file: board.file, problem: board.problem, widgets };
}

/** The JSON on standard input, read only as far as a widget may go. */
async function readJson(input) {
  const chunks = [];
  let size = 0;
  for await (const chunk of input) {
    size += chunk.length;
    if (size > INPUT_MOST_BYTES) throw Error('A widget is at most 64 KiB of JSON.');
    chunks.push(Buffer.from(chunk));
  }
  const words = Buffer.concat(chunks).toString('utf8').trim();
  if (!words) throw Error('Give the widget as JSON on standard input, such as {"id": "clock", "kind": "clock"}.');
  try {
    return JSON.parse(words);
  } catch {
    throw Error('What came on standard input is not JSON. Give the widget as one JSON object.');
  }
}

const PLACES = ['--first', '--last', '--before', '--after'];

/** The action, its id and where to put a widget, from the words after `hobkin widgets`. */
function parse(args) {
  const words = [...args];
  const action = words.shift() ?? 'list';
  let place = null;
  const rest = [];
  while (words.length) {
    const word = words.shift();
    if (!PLACES.includes(word)) {
      rest.push(word);
      continue;
    }
    if (place) throw Error('Say one place: --first, --last, --before <id> or --after <id>.');
    if (word === '--before' || word === '--after') {
      const next = words.shift();
      if (!next || next.startsWith('-')) throw Error(`${word} takes the id of the widget to put it next to.`);
      place = { [word.slice(2)]: next };
    } else {
      place = { [word.slice(2)]: true };
    }
  }
  return { action, id: rest[0], place, extra: rest.slice(1) };
}

/** The board with `widget` where `place` says: first, before or after another widget, or last. */
function placed(widgets, widget, place) {
  const others = widgets.filter(other => other.id !== widget.id);
  if (place?.first) return [widget, ...others];
  const next = place?.before ?? place?.after;
  if (next === undefined) return [...others, widget];
  const at = others.findIndex(other => other.id === next);
  if (at < 0) throw Error(`There is no widget "${next}" on the board. List them with hobkin widgets.`);
  others.splice(place.before !== undefined ? at : at + 1, 0, widget);
  return others;
}

/** The board to change, or the refusal when the file has a problem that a write would lose. */
function changeable(root) {
  const board = readBoard(root);
  if (!board.problem) return board.widgets;
  throw Error(`${board.problem} Fix the file at ${board.file}, take the widget out with hobkin widgets remove <id>, or start again with hobkin widgets reset.`);
}

function onBoard(widgets, id) {
  const widget = widgets.find(other => other.id === id);
  if (!widget) throw Error(`There is no widget "${id ?? ''}" on the board. List them with hobkin widgets.`);
  return widget;
}

/** What a run shows an agent: the widget, then what Home would draw or why it failed. */
const shown = (widget, value) => ({ widget, at: value.at, ms: value.ms, error: value.error, shows: value.body });

async function addWidget({ root, place, input }) {
  const widgets = changeable(root);
  const widget = checkWidget(await readJson(input));
  if (widgets.some(other => other.id === widget.id)) {
    throw Error(`The board already has a widget "${widget.id}". Change it with hobkin widgets change ${widget.id}, or give this one another id.`);
  }
  if (widgets.length >= MOST_WIDGETS) throw Error(`A board holds at most ${MOST_WIDGETS} widgets.`);
  const next = placed(widgets, widget, place);
  writeBoard(root, next);
  return { added: widget, board: next.map(other => other.id) };
}

/** Merges the fields on standard input over the widget, a `null` one taking its field away, and checks the result. */
async function changeWidget({ root, id, input }) {
  const widgets = changeable(root);
  const current = onBoard(widgets, id);
  const patch = await readJson(input);
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('Give the fields to change as one JSON object, such as {"size": "half"}.');
  if (patch.id !== undefined && patch.id !== id) throw Error('A widget keeps its id. Remove it and add one with the new id instead.');
  const merged = { ...current, ...patch };
  for (const [field, value] of Object.entries(patch)) {
    if (value === null) delete merged[field];
  }
  const widget = checkWidget(merged);
  writeBoard(root, widgets.map(other => (other.id === id ? widget : other)));
  return { changed: widget };
}

async function moveWidget({ root, id, place }) {
  if (!place) throw Error('Say where: --first, --last, --before <id> or --after <id>.');
  const widgets = changeable(root);
  const next = placed(widgets, onBoard(widgets, id), place);
  writeBoard(root, next);
  return { board: next.map(other => other.id) };
}

/** Takes a widget off the board as the file holds it, so the widgets it leaves stay as they were written. */
async function removeWidget({ root, id }) {
  const board = readBoard(root);
  if (board.broken) throw Error(`${board.problem} Fix the file at ${board.file}, or start again with hobkin widgets reset.`);
  const listed = board.saved ?? board.widgets;
  if (!listed.some(other => other?.id === id)) onBoard(board.widgets, id);
  const next = listed.filter(other => other?.id !== id);
  writeBoard(root, next);
  // Only a widget's own id names a result file: one written into the board by hand may name any path.
  if (ID.test(id)) rmSync(valueFile(root, id), { force: true });
  return { removed: id, board: checkBoard(next).widgets.map(other => other.id) };
}

/** Runs a widget on the board, or the one on standard input, and keeps nothing. */
async function tryWidget({ root, id, input, running }) {
  const widget = id ? onBoard(readBoard(root).widgets, id) : checkWidget(await readJson(input));
  if (widget.kind !== 'command') return { widget, shows: `A ${widget.kind} widget draws in the window and runs no command.` };
  return shown(widget, await runWidget(root, widget, running));
}

async function refreshWidget({ root, id, running }) {
  const widget = onBoard(readBoard(root).widgets, id);
  if (widget.kind !== 'command') throw Error(`A ${widget.kind} widget draws in the window and keeps itself fresh. Only a command widget runs.`);
  const value = keepResult(root, await runWidget(root, widget, { ...running, fresh: true }));
  return { ...shown(widget, value), kept: true };
}

async function resetBoard({ root }) {
  rmSync(join(root, BOARD), { force: true });
  rmSync(join(root, VALUES), { recursive: true, force: true });
  return { board: ownBoard().map(widget => widget.id) };
}

/** Each action, whether it takes a widget's id, and whether it takes a place on the board. */
const ACTIONS = {
  list: { perform: ({ root }) => listing(root) },
  guide: { perform: () => ({ text: widgetsGuide() }) },
  add: { perform: addWidget, place: true },
  change: { perform: changeWidget, id: 'needed' },
  move: { perform: moveWidget, id: 'needed', place: true },
  remove: { perform: removeWidget, id: 'needed' },
  try: { perform: tryWidget, id: 'maybe' },
  refresh: { perform: refreshWidget, id: 'needed' },
  reset: { perform: resetBoard },
};

export const WIDGETS_USAGE = 'Usage: hobkin widgets [list | guide | add | change <id> | move <id> | remove <id> | try [<id>] | refresh <id> | reset]. add, change and try take the widget as JSON on stdin; add and move take --first, --last, --before <id> or --after <id>.';

/** `hobkin widgets`: reads and changes Home's board. Prints JSON, and the guide as text. */
export async function runWidgetsCommand(root, args, { input = process.stdin, env = process.env, home, shell } = {}) {
  const { action, id, place, extra } = parse(args);
  const known = Object.hasOwn(ACTIONS, action) ? ACTIONS[action] : null;
  const idFits = known?.id === 'needed' ? Boolean(id) : known?.id === 'maybe' || !id;
  if (!known || extra.length || !idFits || (place && !known.place)) throw Error(WIDGETS_USAGE);
  const effectiveEnv = env ?? process.env;
  if (MUTATING_ACTIONS.has(action) && String(effectiveEnv?.HOBKIN_RUN ?? '').trim()) {
    throw Error('Background runs cannot change Home widgets.');
  }
  const running = { env: effectiveEnv, ...(home ? { home } : {}), ...(shell ? { shell } : {}) };
  return known.perform({ root, id, place, input, running });
}

const promptCache = new Map();
const prompt = name => {
  const file = fileURLToPath(new URL(`../prompts/${name}.md`, import.meta.url));
  return readVersioned(promptCache, file, () => readFileSync(file, 'utf8'), 16);
};

/** What every main and durable Hobkin is told about Home's widgets. */
export const widgetsPrompt = () => prompt('widgets');

/** The whole guide `hobkin widgets guide` prints. */
export const widgetsGuide = () => prompt('widgets-guide');
