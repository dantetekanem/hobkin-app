import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync, closeSync, constants, copyFileSync, existsSync, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readdirSync,
  readFileSync, readSync, realpathSync, renameSync, rmSync, statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { atomicJson } from './config.mjs';
import { efforts } from './schedules.mjs';

/**
 * The subagents each leading agent spawned, kept so the user can be offered them again as durable hobkins. Only a real
 * session file on this Mac makes one restorable, and that is checked again each time it is asked: nothing here ever
 * makes up a session, or guesses between two.
 *
 * `runtime/swarm-history/<parent>.json` holds what each agent was asked and did, with private pointers to its session
 * that never leave this module's records. `runtime/swarm-sessions/` holds the Pi sessions, since pi-extended-teams
 * deletes its own as soon as an agent is done. A Claude Code session stays where Claude Code keeps it.
 */

export const MOST_SWARM_AGENTS = 48;
export const MOST_SESSION_BYTES = 32 * 1024 * 1024;
const MOST_CHANGED_PATHS = 200;
const HEAD_BYTES = 256 * 1024;
const HEAD_LINES = 12;
const BEFORE_MS = 5000;
const AFTER_MS = 15000;

const PARENT = /^(?:main|[a-f0-9]{8})$/;
const UUID = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const PI_MODEL = /^[^/\s-][^/\s]*\/\S+$/;
const ENGINES = new Set(['pi', 'claude', 'antigravity']);
const STATUSES = new Set(['completed', 'failed', 'running', 'unknown']);
const ENDED = new Set(['completed', 'failed']);
const PUBLIC = ['key', 'parentId', 'name', 'role', 'cwd', 'engine', 'model', 'effort', 'status', 'task', 'summary', 'changedPaths', 'completedAt'];

const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const words = (value, most) => typeof value === 'string' ? value.trim().slice(0, most) : '';
const defined = row => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined && value !== ''));

/** Where Claude Code keeps its conversations. */
export const defaultClaudeProjectsDir = () => join(process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), '.claude'), 'projects');

/** The folder Claude Code names after a project's: every character but an ASCII letter or digit becomes `-`. */
export const encodeClaudeProjectDir = cwd => cwd.replace(/[^A-Za-z0-9]/g, '-');

export function checkSwarmParent(parentId) {
  if (typeof parentId !== 'string' || !PARENT.test(parentId)) throw Error('A leading agent is main or the id of a durable hobkin.');
  return parentId;
}

const historyFile = (root, parentId) => join(root, 'runtime', 'swarm-history', `${checkSwarmParent(parentId)}.json`);
const sessionsDir = root => join(root, 'runtime', 'swarm-sessions');

function snapshotFile(root, parentId, key) {
  const hash = createHash('sha256').update(`${parentId}\0${key}`).digest('hex').slice(0, 16);
  return join(sessionsDir(root), `${key.replace(/[^A-Za-z0-9_-]/g, '-').slice(-100)}-${hash}.jsonl`);
}

function readHistory(root, parentId) {
  const file = historyFile(root, parentId);
  try {
    const { agents } = JSON.parse(readFileSync(file, 'utf8'));
    return Array.isArray(agents) ? agents.filter(row => isRecord(row) && typeof row.key === 'string' && row.parentId === parentId) : [];
  } catch {
    return [];
  }
}

/** A regular file with something in it, never a link to one. */
function regularFile(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return null;
  const stat = lstatSync(path, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size > 0 ? stat : null;
}

/** The whole JSON lines a session opens with, or none when its first line is not one. */
function openingRecords(path) {
  let handle;
  try {
    handle = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const { size } = fstatSync(handle);
    const buffer = Buffer.alloc(Math.min(size, HEAD_BYTES));
    const text = buffer.toString('utf8', 0, readSync(handle, buffer, 0, buffer.length, 0));
    const lines = text.split('\n');
    // A last line cut short by the limit is not a whole record.
    if (size > buffer.length) lines.pop();
    const records = [];
    for (const line of lines.slice(0, HEAD_LINES)) {
      try { records.push(JSON.parse(line)); } catch { break; }
    }
    return records.filter(isRecord);
  } catch {
    return [];
  } finally {
    if (handle !== undefined) closeSync(handle);
  }
}

/** What a Pi session file says of itself, or null when it is not one that can be opened again. */
export function piSession(path) {
  const stat = regularFile(path);
  if (!stat || stat.size > MOST_SESSION_BYTES) return null;
  const [header, ...rest] = openingRecords(path);
  if (header?.type !== 'session') return null;
  const model = rest.find(row => row.type === 'model_change');
  return {
    id: typeof header.id === 'string' ? header.id : undefined,
    cwd: typeof header.cwd === 'string' ? header.cwd : undefined,
    model: model?.provider && model.modelId ? `${model.provider}/${model.modelId}` : undefined,
    effort: rest.find(row => row.type === 'thinking_level_change')?.thinkingLevel,
  };
}

/** The folders Claude Code may keep a project's conversations in: it goes by the real path of the project. */
function claudeFolders(cwd, projectsDir) {
  let real = cwd;
  try { real = realpathSync(cwd); } catch { /* The caller says the folder is gone. */ }
  return [...new Set([real, cwd])].map(path => join(projectsDir, encodeClaudeProjectDir(path)));
}

/** The file of a Claude Code session of this project, or null when it is not there to resume. */
export function claudeSessionFile(cwd, sessionId, projectsDir = defaultClaudeProjectsDir()) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || typeof sessionId !== 'string' || !UUID.test(sessionId)) return null;
  for (const folder of claudeFolders(cwd, projectsDir)) {
    const path = join(folder, `${sessionId}.jsonl`);
    if (!regularFile(path)) continue;
    const records = openingRecords(path);
    const others = records.some(row => typeof row.sessionId === 'string' && row.sessionId.toLowerCase() !== sessionId.toLowerCase());
    if (records.length && !others) return path;
  }
  return null;
}

/**
 * The Claude Code session of a subagent whose report did not name it: the one conversation of its project that began
 * while it ran and opens with its own run id, which teams puts in the prompt that starts it. None or several is null.
 */
export function findClaudeSession({ cwd, runId, startedAt, endedAt }, projectsDir = defaultClaudeProjectsDir()) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd) || typeof runId !== 'string' || !UUID.test(runId)
    || !Number.isFinite(startedAt) || !Number.isFinite(endedAt)) return null;
  const inWindow = at => at >= startedAt - BEFORE_MS && at <= endedAt + AFTER_MS;
  const found = new Set();
  for (const folder of claudeFolders(cwd, projectsDir)) {
    let names = [];
    try { names = readdirSync(folder); } catch { /* No conversation was kept for this path. */ }
    for (const name of names) {
      const id = name.endsWith('.jsonl') ? name.slice(0, -'.jsonl'.length) : '';
      if (!UUID.test(id)) continue;
      const stat = regularFile(join(folder, name));
      // A file system that keeps no birth time leaves only the last write to go by.
      if (!stat || !inWindow(stat.birthtimeMs || stat.mtimeMs)) continue;
      const asked = openingRecords(join(folder, name)).filter(row => row.type === 'user' || row.type === 'queue-operation');
      if (asked.some(row => JSON.stringify(row).includes(runId)) && claudeSessionFile(cwd, id, projectsDir)) found.add(id);
    }
  }
  return found.size === 1 ? [...found][0] : null;
}

/** Copies a Pi session whole, or not at all. The copy is what is checked, so a file that changes meanwhile cannot pass. */
export function copyPiSession(source, target) {
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  const temporary = `${target}.${randomUUID()}.tmp`;
  try {
    if (!piSession(source)) throw Error('The saved Pi session is unavailable.');
    copyFileSync(source, temporary, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
    chmodSync(temporary, 0o600);
    if (!piSession(temporary)) throw Error('The saved Pi session is unavailable.');
    renameSync(temporary, target);
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** teams' own private folder for one run of an agent, which it deletes once the agent is done. */
const isPrivate = path => basename(dirname(dirname(dirname(path)))) === 'agent-sessions';

/**
 * Keeps a subagent's Pi session past teams' cleanup, and says where. A session in teams' private folder is kept by a
 * second name for the same file from the first time it is seen: Pi appends to it, so it stays whole to the agent's last
 * word, and teams then removes only its own name. Any other file belongs to somebody else, so it is copied, once ended.
 */
function keepPiSession(source, target, ended) {
  const stat = regularFile(source);
  if (!stat) return regularFile(target) ? target : null;
  const kept = regularFile(target);
  if (kept && kept.ino === stat.ino && kept.dev === stat.dev) return target;
  try {
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    if (isPrivate(source)) {
      const temporary = `${target}.${randomUUID()}.tmp`;
      try {
        linkSync(source, temporary);
        chmodSync(temporary, 0o600);
        renameSync(temporary, target);
        return target;
      } catch {
        // Another disk takes no second name. A copy made before the agent ends would be cut short, so it waits.
      } finally {
        rmSync(temporary, { force: true });
      }
    }
    if (ended) {
      copyPiSession(source, target);
      return target;
    }
  } catch {
    /* It stays unrestorable, and the list says so. */
  }
  return regularFile(target) ? target : null;
}

function processIsAlive(pid) {
  if (pid === process.pid) return true;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
}

/** A running agent whose watcher is gone was cut off or finished unseen, so how it ended is not known. */
const settled = row => row.status === 'running' && !processIsAlive(row.watcher) ? { ...row, status: 'unknown' } : row;

/**
 * Saves what is known of a subagent `parentId` spawned, over what was known before. `entry` may name its Pi session
 * (`piSessionFile`), its Claude Code one (`claudeSessionId`), or for Claude Code only its `runId`, `startedAt` and
 * `completedAt`, from which its session is found if exactly one fits.
 */
export function recordSwarmAgent(root, parentId, entry, { claudeProjectsDir = defaultClaudeProjectsDir() } = {}) {
  const history = readHistory(root, parentId);
  const key = words(entry?.key, 400), name = words(entry?.name, 120);
  if (!key || !name) throw Error('A subagent needs its key and its name.');
  const before = history.find(row => row.key === key);
  const heard = STATUSES.has(entry.status) ? entry.status : undefined;
  // A late read never takes an end back.
  const status = ENDED.has(before?.status) && !ENDED.has(heard) ? before.status : heard ?? before?.status ?? 'unknown';
  const row = {
    role: 'agent', cwd: '', engine: 'unknown', model: '', effort: '', task: '', summary: '', piSessionFile: null, claudeSessionId: null,
    ...before,
    ...defined({
      role: words(entry.role, 80),
      cwd: words(entry.cwd, 4096),
      engine: ENGINES.has(entry.engine) ? entry.engine : undefined,
      model: words(entry.model, 200),
      effort: words(entry.effort, 20),
      task: words(entry.task, 2000),
      summary: words(entry.summary, 2000),
      changedPaths: Array.isArray(entry.changedPaths)
        ? entry.changedPaths.filter(path => typeof path === 'string').slice(0, MOST_CHANGED_PATHS) : undefined,
      startedAt: Number.isFinite(entry.startedAt) ? entry.startedAt : undefined,
      completedAt: Number.isFinite(entry.completedAt) ? entry.completedAt : undefined,
    }),
    key, parentId, name, status, watcher: process.pid,
  };
  const ended = ENDED.has(status);

  if (row.engine === 'pi') {
    row.piSessionFile = keepPiSession(entry.piSessionFile, snapshotFile(root, parentId, key), ended);
    // teams may have dropped its own record of the agent by now. The session still says where and on what it ran.
    const own = ended && row.piSessionFile ? piSession(row.piSessionFile) : null;
    row.cwd ||= own?.cwd ?? '';
    row.model ||= own?.model ?? '';
    row.effort ||= own?.effort ?? '';
  }
  if (row.engine === 'claude') {
    if (typeof entry.claudeSessionId === 'string' && UUID.test(entry.claudeSessionId)) row.claudeSessionId = entry.claudeSessionId;
    else if (ended) {
      row.claudeSessionId ??= findClaudeSession({ cwd: row.cwd, runId: entry.runId, startedAt: row.startedAt, endedAt: row.completedAt }, claudeProjectsDir);
    }
    row.claudeProjectDir = row.claudeSessionId && row.cwd ? encodeClaudeProjectDir(row.cwd) : null;
  }

  // Newest first by its last news.
  const agents = [row, ...history.filter(other => other.key !== key)];
  atomicJson(historyFile(root, parentId), { version: 1, agents: agents.slice(0, MOST_SWARM_AGENTS) });
  for (const gone of agents.slice(MOST_SWARM_AGENTS)) rmSync(snapshotFile(root, parentId, gone.key), { force: true });
  return row;
}

function isFolder(cwd) {
  try { return isAbsolute(cwd) && statSync(cwd).isDirectory(); } catch { return false; }
}

/** Whether a kept agent can be restored right now, from what is on disk right now, and if not, why. */
export function verifyRestorable(record, { claudeProjectsDir = defaultClaudeProjectsDir() } = {}) {
  const no = unrestorableReason => ({ restorable: false, unrestorableReason });
  const { engine, status, cwd } = settled(record);
  if (engine === 'antigravity') return no('Antigravity sessions cannot be restored for a conference.');
  if (engine !== 'pi' && engine !== 'claude') return no("This agent's engine keeps no session that can be restored.");
  if (status === 'running') return no('Agent is still running.');
  if (!ENDED.has(status)) return no('How this agent ended is not known, so its session may be incomplete.');
  if (!isFolder(cwd)) return no('The folder it worked in no longer exists.');
  if (engine === 'claude') {
    if (!record.claudeSessionId) return no('Its Claude Code session could not be identified.');
    if (!claudeSessionFile(cwd, record.claudeSessionId, claudeProjectsDir)) return no('Its Claude Code session is no longer on this Mac.');
    return { restorable: true };
  }
  if (!record.piSessionFile || !existsSync(record.piSessionFile)) return no('Its Pi session was not saved before it was cleaned up.');
  const stat = regularFile(record.piSessionFile);
  if (stat?.size > MOST_SESSION_BYTES) return no('Its Pi session is too large to restore.');
  if (!piSession(record.piSessionFile)) return no('Its Pi session file is not valid.');
  if (!PI_MODEL.test(record.model)) return no('The Pi model it ran on is not known.');
  return { restorable: true };
}

/** What the window and agents may read of the subagents a leading agent spawned, newest first. No path or session id is in it. */
export function listSwarmCandidates(root, parentId, options) {
  return readHistory(root, parentId).map(record => {
    const row = settled(record);
    return {
      ...Object.fromEntries(PUBLIC.filter(field => row[field] !== undefined).map(field => [field, row[field]])),
      ...verifyRestorable(record, options),
      ...(row.engine === 'pi' || row.engine === 'claude' ? { sessionKind: row.engine } : {}),
    };
  });
}

/** The private records of exactly these agents, in the order asked. Throws, naming them, unless every one can be restored now. */
export function resolveRestorableSwarm(root, parentId, keys, options) {
  if (!Array.isArray(keys) || !keys.length || keys.some(key => typeof key !== 'string' || !key)) throw Error('Name the agents to restore.');
  if (new Set(keys).size !== keys.length) throw Error('Each agent can be restored only once.');
  const history = new Map(readHistory(root, parentId).map(row => [row.key, row]));
  const problems = [];
  const records = keys.map(key => {
    const record = history.get(key);
    if (!record) {
      problems.push(`${JSON.stringify(key.slice(0, 120))} is not an agent this one spawned.`);
      return null;
    }
    const { restorable, unrestorableReason } = verifyRestorable(record, options);
    if (!restorable) problems.push(`${record.name}: ${unrestorableReason}`);
    return record;
  });
  if (problems.length) throw Error(`Nothing was restored. ${problems.join(' ')}`);
  return records;
}

/** The engine a restored agent goes on with, as a durable hobkin names it (`engineOf` in `hobkins.mjs`). */
export function restoredEngine({ engine, model, effort }) {
  if (engine === 'pi') return { kind: 'pi', model, effort: efforts.pi.includes(effort) ? effort : 'medium' };
  // Claude Code takes full model names too, but a hobkin keeps only the family, and leaves any other to its settings.
  const family = /^(?:claude-)?(opus|sonnet|haiku|fable)(?![a-z])/.exec(model ?? '')?.[1];
  return {
    kind: 'claude',
    ...(family ? { model: family } : {}),
    ...(['low', 'medium', 'high', 'xhigh', 'max'].includes(effort) ? { effort } : {}),
  };
}
