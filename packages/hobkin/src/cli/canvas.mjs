import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync, copyFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, extname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_CANVAS_OWNER, sessionCanvasOwner } from './canvas-owner.mjs';
import { readVersioned } from './file-version.mjs';

export const DRAWING_MAX_BYTES = 2 * 1024 * 1024;
const TITLE_MAX = 120;

const folder = root => join(root, 'canvas');
const stateFile = root => join(folder(root), 'state.json');

const isOwner = owner => owner === 'main' || (typeof owner === 'string' && AGENT_CANVAS_OWNER.test(owner));

function owned(owner) {
  if (!isOwner(owner)) throw Error('A canvas belongs to main, a durable Hobkin or a temporary session.');
  return owner;
}

/** The drawing file of an owner, whether or not it exists. */
export function drawingFile(root, owner) {
  return join(folder(root), `${owned(owner)}.html`);
}

function atomicWrite(file, content) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  try {
    writeFileSync(temp, content, { mode: 0o600 });
    renameSync(temp, file);
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // The temporary file may never have been written.
    }
    throw error;
  }
}

function validEntry(entry) {
  return entry && typeof entry === 'object' && typeof entry.open === 'boolean' && Number.isInteger(entry.revision);
}

/** Every canvas as it was written. A missing or unreadable file gives none, and one bad entry never hides the others. */
export function readCanvases(root) {
  let parsed;
  try {
    parsed = JSON.parse(readFileSync(stateFile(root), 'utf8'));
  } catch {
    return {};
  }
  const canvases = {};
  for (const [owner, entry] of Object.entries(parsed?.canvases ?? {})) {
    if (!isOwner(owner) || !validEntry(entry)) continue;
    canvases[owner] = {
      open: entry.open,
      kind: entry.kind === 'page' || entry.kind === 'drawing' ? entry.kind : null,
      url: typeof entry.url === 'string' ? entry.url : null,
      title: typeof entry.title === 'string' ? entry.title : null,
      revision: entry.revision,
      key: typeof entry.key === 'string' ? entry.key : null,
      updatedAt: typeof entry.updatedAt === 'string' ? entry.updatedAt : '',
    };
  }
  return canvases;
}

function saveCanvases(root, canvases) {
  atomicWrite(stateFile(root), `${JSON.stringify({ version: 1, canvases }, null, 2)}\n`);
}

function write(root, owner, entry, existing = readCanvases(root)) {
  const canvases = { ...existing, [owner]: { ...entry, updatedAt: new Date().toISOString() } };
  saveCanvases(root, canvases);
  return canvases[owner];
}

/** One snapshot and at most one replacement, even when a crash left many browsers behind. */
export function closeBrowserPages(root, shouldClose) {
  const canvases = readCanvases(root);
  let closed = 0;
  for (const [owner, page] of Object.entries(canvases)) {
    if (!page.open || page.kind !== 'page' || !shouldClose(owner, page)) continue;
    page.open = false;
    page.updatedAt = new Date().toISOString();
    closed++;
  }
  if (closed) saveCanvases(root, canvases);
  return closed;
}

function cleanTitle(title) {
  if (title === undefined || title === null) return null;
  if (typeof title !== 'string') throw Error('The title must be text.');
  const text = title.trim();
  if (text.length > TITLE_MAX) throw Error(`The title is at most ${TITLE_MAX} characters.`);
  return text || null;
}

function address(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw Error('That is not a web address.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw Error('The canvas shows only http and https pages.');
  if (!url.hostname) throw Error('That address has no host.');
  if (url.username || url.password) throw Error('The canvas does not take an address with a sign-in in it.');
  return url.href;
}

const blank = { open: false, kind: null, url: null, title: null, revision: 0, key: null };

export function showPage(root, owner, { url, title } = {}) {
  owned(owner);
  const page = address(url);
  const all = readCanvases(root);
  const old = all[owner] ?? blank;
  return write(root, owner, {
    ...old,
    open: true,
    kind: 'page',
    url: page,
    title: cleanTitle(title),
    revision: old.revision + 1,
  }, all);
}

export function drawCanvas(root, owner, { html, title } = {}) {
  owned(owner);
  if (typeof html !== 'string' || !html.trim()) throw Error('The drawing is empty.');
  if (html.includes('\0')) throw Error('The drawing is not text.');
  if (Buffer.byteLength(html, 'utf8') > DRAWING_MAX_BYTES) throw Error('The drawing is over 2 MiB.');
  const name = cleanTitle(title);
  atomicWrite(drawingFile(root, owner), html);
  const all = readCanvases(root);
  const old = all[owner] ?? blank;
  return write(root, owner, {
    ...old,
    open: true,
    kind: 'drawing',
    url: null,
    title: name,
    revision: old.revision + 1,
    key: old.key ?? randomBytes(16).toString('hex'),
  }, all);
}

export function closeCanvas(root, owner, { ifOpen = false } = {}) {
  owned(owner);
  const all = readCanvases(root);
  const old = all[owner] ?? blank;
  if (ifOpen && !old.open) return old;
  return write(root, owner, { ...old, open: false }, all);
}

/** The state and the absolute path of the drawing, or null when there is none. */
export function readCanvas(root, owner) {
  owned(owner);
  const file = drawingFile(root, owner);
  return { state: readCanvases(root)[owner] ?? { ...blank, updatedAt: '' }, file: existsSync(file) ? file : null };
}

function slug(title) {
  const text = (title ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return text || 'canvas';
}

function copyNew(from, to) {
  mkdirSync(dirname(to), { recursive: true });
  try {
    copyFileSync(from, to, 1);
  } catch (error) {
    if (error.code === 'EEXIST') return false;
    throw error;
  }
  return true;
}

export function saveCanvas(root, owner, { path, downloads, home = homedir() } = {}) {
  const { state, file } = readCanvas(root, owner);
  if (!file) throw Error('There is no drawing to save.');
  if (path) {
    const full = path.startsWith('~/') ? join(home, path.slice(2)) : path;
    if (!isAbsolute(full)) throw Error('Give the path in full, or starting with ~/.');
    const target = extname(full) ? full : `${full}.html`;
    if (!copyNew(file, target)) throw Error('That file already exists. Saving never replaces a file.');
    return { path: target };
  }
  const base = join(downloads ?? join(home, 'Downloads'), slug(state.title));
  for (let n = 1; ; n += 1) {
    const target = `${base}${n === 1 ? '' : `-${n}`}.html`;
    if (copyNew(file, target)) return { path: target };
  }
}

const promptCache = new Map();
const canvasSkillFile = fileURLToPath(new URL('../prompts/canvas.md', import.meta.url));
const canvasGuideFile = fileURLToPath(new URL('../prompts/canvas-guide.md', import.meta.url));

/** The canvas skill as the model reads it on every turn: when to draw, and where the rest is. */
export function canvasSkill() {
  return readVersioned(promptCache, canvasSkillFile, () => readFileSync(canvasSkillFile, 'utf8'), 4);
}

/** The whole guide `hobkin canvas guide` prints: the commands, the kit and the rules. */
export function canvasGuide() {
  return readVersioned(promptCache, canvasGuideFile, () => readFileSync(canvasGuideFile, 'utf8'), 4);
}

function summaryFrom(state, file) {
  return {
    open: state.open,
    kind: state.kind,
    ...(state.url ? { url: state.url } : {}),
    title: state.title,
    revision: state.revision,
    file,
  };
}

/** What the `hobkin canvas` command prints: one line a model can read. */
export function summary(root, owner) {
  const { state, file } = readCanvas(root, owner);
  return summaryFrom(state, file);
}

const TOO_BIG = 'The drawing is over 2 MiB.';

/** Standard input, read only as far as a drawing may go, so input that never ends is refused instead of filling memory. */
async function readText(input) {
  const chunks = [];
  let size = 0;
  for await (const chunk of input) {
    const bytes = Buffer.from(chunk);
    size += bytes.length;
    if (size > DRAWING_MAX_BYTES) throw Error(TOO_BIG);
    chunks.push(bytes);
  }
  return Buffer.concat(chunks);
}

/** A drawing's file: a regular file of at most a drawing's size. A device or a pipe has no size to check, so it is refused. */
function readDrawingFile(file) {
  let stat;
  try {
    stat = statSync(file);
  } catch {
    throw Error(`There is no file at ${file}.`);
  }
  if (!stat.isFile()) throw Error('Give the drawing as a file, or - for standard input.');
  if (stat.size > DRAWING_MAX_BYTES) throw Error(TOO_BIG);
  return readFileSync(file);
}

/** `hobkin canvas show|draw|read|save|close|guide`. Writes the store files only; the running app follows them. */
export async function runCanvasCommand(root, args, { hobkin, title, input, downloads, home, env = process.env } = {}) {
  const [action, argument, ...extra] = args;
  // The guide is the same for every canvas and every home, so it needs neither.
  if (action === 'guide' && args.length === 1) return { text: canvasGuide() };
  const session = sessionCanvasOwner(env.HOBKIN_CANVAS_RUN);
  if (env.HOBKIN_CANVAS_RUN !== undefined && (!session || (hobkin !== undefined && hobkin !== session))) {
    throw Error('A session can only use its own canvas.');
  }
  if (env.HOBKIN_RUN && !session && !hobkin) throw Error('This run has no canvas assigned.');
  const owner = session ?? hobkin ?? 'main';
  if (extra.length) throw Error('Too many arguments for hobkin canvas.');
  if (action === 'show') {
    if (!argument) throw Error('Usage: hobkin canvas show <url> [--title text] [--hobkin id]');
    const state = showPage(root, owner, { url: argument, title });
    const file = drawingFile(root, owner);
    return summaryFrom(state, existsSync(file) ? file : null);
  }
  if (action === 'draw') {
    if (!argument) throw Error('Usage: hobkin canvas draw <file|-> [--title text] [--hobkin id]');
    const bytes = argument === '-' ? await readText(input ?? process.stdin) : readDrawingFile(argument);
    if (bytes.length > DRAWING_MAX_BYTES) throw Error(TOO_BIG);
    let html;
    try {
      html = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      throw Error('The drawing is not text.');
    }
    const state = drawCanvas(root, owner, { html, title });
    const file = drawingFile(root, owner);
    return summaryFrom(state, existsSync(file) ? file : null);
  }
  if (action === 'read' && !argument) return summary(root, owner);
  if (action === 'save') return saveCanvas(root, owner, { path: argument, downloads, home });
  if (action === 'close' && !argument) {
    const state = closeCanvas(root, owner);
    const file = drawingFile(root, owner);
    return summaryFrom(state, existsSync(file) ? file : null);
  }
  throw Error('Usage: hobkin canvas show <url> | draw <file|-> | read | save [path] | close | guide  [--title text] [--hobkin id]');
}
