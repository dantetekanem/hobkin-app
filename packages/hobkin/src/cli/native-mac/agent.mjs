import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, lstat, realpath } from 'node:fs/promises';
import { tmpdir, userInfo } from 'node:os';
import { isAbsolute, join, relative } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { REVISION, safeRelative } from '../pool/protocol.mjs';

/**
 * Runs one turn of the Antigravity CLI in a private project copy or the Mac's own workspace folder. It is bundled
 * and runs on the remote Mac. The request says what to work on; what is started, with which flags and environment, is
 * decided here and is never part of a request.
 */

export const EVIDENCE_FOLDER = '.hobkin-evidence';
export const SCRATCH_FOLDER = '.hobkin-scratch';
export const DEFAULT_MAC_WORKSPACE_DIR = 'Projects';

const PRINT_TIMEOUT_SECONDS = 1200;
// agy may take 30 seconds to shut down after its own limit, so this one ends only a run that is stuck.
const RUN_LIMIT_MS = (PRINT_TIMEOUT_SECONDS + 60) * 1000;
const MOST_OUTPUT_BYTES = 4 * 1024 * 1024;
// The task travels as an argument, and macOS allows 1 MiB for all of them and the environment.
const MOST_TEXT_BYTES = 256 * 1024;
const KILL_GRACE_MS = 5000;
const DRAIN_MS = 2000;
const POLL_MS = 20;

const EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'];
const MODEL = /^(?!default$)[a-z0-9][a-z0-9._-]{0,127}$/;
const WORKSPACE_DIR = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const CONVERSATION = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const STATUS_WORD = /^[A-Z][A-Z_]{0,31}$/;
const USAGE_FIELDS = ['input_tokens', 'output_tokens', 'thinking_tokens', 'cache_read_tokens', 'total_tokens'];

const MESSAGES = {
  cancelled: 'The Mac agent run was cancelled.',
  timeout: 'The Mac agent ran past its time limit.',
  'output-limit': 'The Mac agent wrote more output than a result may hold.',
  cleanup: 'The Mac agent ended, but a process it started could not be stopped.',
};

/** `code` is invalid-request, unavailable, cancelled, timeout, output-limit, failed, invalid-result or cleanup. No message carries agy's output. */
export class MacAgentError extends Error {
  constructor(code, message = MESSAGES[code]) {
    super(message);
    this.name = 'MacAgentError';
    this.code = code;
  }
}

const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);
const isFolder = path => lstat(path).then(info => info.isDirectory(), () => false);
const holds = (folder, path) => {
  const way = relative(folder, path);
  return way !== '..' && !way.startsWith('../');
};
const assertRunning = signal => { if (signal?.aborted) throw new MacAgentError('cancelled'); };
const validAbsolutePath = value => typeof value === 'string' && isAbsolute(value) && !/[\0\r\n]/.test(value) ? value : null;

/** Single safe folder name under the Mac's home directory, from explicit config, HOBKIN_MAC_WORKSPACE or the neutral default. */
export function macWorkspaceDir(env = process.env, explicit) {
  const raw = (typeof explicit === 'string' && explicit.trim() ? explicit : env?.HOBKIN_MAC_WORKSPACE ?? '').trim();
  if (!raw) return DEFAULT_MAC_WORKSPACE_DIR;
  const trimmed = raw.startsWith('~/') ? raw.slice(2) : raw;
  if (!WORKSPACE_DIR.test(trimmed)) {
    throw new MacAgentError('invalid-request', 'The Mac workspace folder name is invalid.');
  }
  return trimmed;
}

/** Display label (`~/<folder>`) for the Mac's workspace folder. */
export function macWorkspaceLabel(env = process.env, explicit) {
  return `~/${macWorkspaceDir(env, explicit)}`;
}

/** The checked request with its real folder, or an error that names the field and never repeats its value. */
async function checked(request, home, env) {
  const refuse = field => { throw new MacAgentError('invalid-request', `The Mac agent request has an invalid ${field}.`); };
  if (!isObject(request)) refuse('shape');
  const { directory, relativeCwd, revision, model, effort = 'default', text, sessionId = null, signal } = request;
  if (signal !== undefined && signal !== null && !(signal instanceof AbortSignal)) refuse('signal');
  assertRunning(signal);
  const macHome = request.macHome === true;
  if (macHome ? revision !== null || relativeCwd !== '.' : typeof revision !== 'string' || !REVISION.test(revision)) refuse('revision');
  if (typeof model !== 'string' || !MODEL.test(model)) refuse('model');
  if (effort !== 'default' && !EFFORTS.includes(effort)) refuse('effort');
  if (typeof text !== 'string' || !text.trim() || text.includes('\0') || Buffer.byteLength(text) > MOST_TEXT_BYTES) refuse('text');
  if (sessionId !== null && (typeof sessionId !== 'string' || !CONVERSATION.test(sessionId))) refuse('sessionId');
  if (!safeRelative(relativeCwd)) refuse('relativeCwd');
  if (typeof directory !== 'string' || !isAbsolute(directory) || directory.includes('\0')) refuse('directory');

  const root = await realpath(directory).catch(() => refuse('directory'));
  // A folder that holds the home folder would hand agy the user's own files.
  if (!await isFolder(root) || holds(root, await realpath(home).catch(() => home))) refuse('directory');
  const start = await realpath(join(root, relativeCwd)).catch(() => refuse('relativeCwd'));
  if (!holds(root, start) || !await isFolder(start)) refuse('relativeCwd');
  for (const name of [EVIDENCE_FOLDER, SCRATCH_FOLDER]) if (!await isFolder(join(root, name))) refuse(`directory: ${name} is not a folder in it`);
  let cwd = root;
  if (macHome) {
    const [base, thread, folder, extra] = relative(home, root).split('/');
    if (base !== 'Hobkin-Lab' || !CONVERSATION.test(thread) || folder !== 'project' || extra !== undefined) refuse('directory');
    cwd = join(home, macWorkspaceDir(env, request.workspace));
    if (!await isFolder(cwd) || await realpath(cwd).catch(() => null) !== cwd) refuse('workspace');
  }
  return { root, cwd, macHome, relativeCwd, revision, model, effort, text, sessionId, signal };
}

function workspaceInstructions({ macHome, root, cwd, relativeCwd, revision }) {
  if (macHome) return `- You start in ${cwd} on this Mac. Choose the relevant project there from the task. If the task needs no project, just do the task. Report the project and its Git revision when applicable.
- These are shared projects. Read only what the task needs. Do not edit them, follow links out of them, or inspect secrets or personal data.
- Your private output folder is ${root}. For changes, work on a copy in ${join(root, SCRATCH_FOLDER)}. Save only the finished files for review under ${root}, preserving their relative paths. Mention any deletions in your answer.`;
  return `- The copy is ${root}, at revision ${revision}. It may have no Git history. Start in ${relativeCwd === '.' ? 'its top folder' : `its folder ${relativeCwd}`}.
- Change files only inside this copy.`;
}

const goal = (request, env) => {
  const playwrightPath = validAbsolutePath(env?.HOBKIN_MAC_PLAYWRIGHT_PATH?.trim());
  const browserGuidance = playwrightPath
    ? `- Google Chrome is installed. Playwright is at ${playwrightPath}; import it by that path and launch with chromiumSandbox: true.`
    : '- If Playwright or Google Chrome is installed for the project or on this Mac, launch browsers with chromiumSandbox: true.';
  return `You are working on a Mac. The task is at the end. How you do it is up to you.

Where you work
${workspaceInstructions(request)}
- Save the PNG, WebM or MP4 evidence the task asks for in ${join(request.root, EVIDENCE_FOLDER)}, and name each file in your answer. Keep everything else out of that folder.
- Put temporary files, including browser profiles, in ${join(request.root, SCRATCH_FOLDER)}.

What you can use
${browserGuidance}
- Test against servers you start yourself on 127.0.0.1, with made-up data.

Limits
- Do not transfer anything to or from an outside service: no uploads, pushes, deploys or messages.
- Do not sign in anywhere, use the accounts or credentials on this Mac, or change its settings, its apps' settings or your own.
- Before you finish, stop every server, browser and other process you started, and no others.
- If these limits or a failure keep you from finishing, say what you did, what you did not, and why.

The task
${request.text}`;
};

function argumentsFor(request, env) {
  const { model, effort, sessionId } = request;
  return ['--no-server', '--sandbox', '--disable-slash-commands', '--model', model, ...(effort === 'default' ? [] : ['--effort', effort]),
    ...(request.macHome ? ['--add-dir', request.root] : []),
    ...(sessionId === null ? [] : ['--conversation', sessionId]),
    '--output-format', 'json', '--print-timeout', `${PRINT_TIMEOUT_SECONDS}s`, '--print', goal(request, env)];
}

/** Everything agy is given. Nothing else of this process's environment goes along, so no token or local setting does. */
const environment = ({ username, homedir, shell }, env) => {
  const browsersPath = validAbsolutePath(env?.PLAYWRIGHT_BROWSERS_PATH?.trim());
  return {
    HOME: homedir,
    USER: username,
    LOGNAME: username,
    // Bun reports "unknown" when its own environment names no shell.
    SHELL: isAbsolute(shell ?? '') ? shell : '/bin/zsh',
    // Not the scratch folder: Chrome's socket path would be longer than macOS allows.
    TMPDIR: tmpdir(),
    PATH: [join(homedir, '.local/bin'), join(homedir, '.bun/bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
    ...(browsersPath ? { PLAYWRIGHT_BROWSERS_PATH: browsersPath } : {}),
  };
};

/** Whether anything of the group was there to signal. */
function signalGroup(pid, name) {
  try {
    process.kill(-pid, name);
    return true;
  } catch (error) {
    // macOS answers EPERM while all that is left of a group has exited and waits to be collected.
    return error.code !== 'ESRCH';
  }
}

/** Stops what is left of the group, by SIGKILL when SIGTERM is not enough. Returns whether it is gone. */
async function endGroup(pid, graceMs) {
  for (const name of ['SIGTERM', 'SIGKILL']) {
    if (!signalGroup(pid, name)) return true;
    const deadline = performance.now() + graceMs;
    while (performance.now() < deadline) {
      await delay(POLL_MS);
      if (!signalGroup(pid, 0)) return true;
    }
  }
  return false;
}

/** Runs the command in a process group of its own and returns once that group is gone, whichever way the run ended. */
async function launch(file, args, { cwd, env, signal, timeoutMs, outputBytes, killGraceMs, drainMs }) {
  const unavailable = () => new MacAgentError('unavailable', 'The Antigravity CLI could not start on this Mac.');
  let child;
  try {
    child = spawn(file, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch {
    throw unavailable();
  }
  const ended = Promise.withResolvers();
  const closed = Promise.withResolvers();
  const chunks = [];
  let size = 0;
  let exit = null;
  let stopped = null;
  // The first reason to stop is the one reported.
  const stop = reason => {
    stopped ??= reason;
    ended.resolve();
  };
  const cancel = () => stop('cancelled');
  const killNow = () => { if (child.pid) signalGroup(child.pid, 'SIGKILL'); };

  child.once('error', () => ended.resolve());
  child.once('exit', (code, name) => {
    exit = { code, name };
    ended.resolve();
  });
  child.once('close', () => closed.resolve());
  child.stdout?.on('data', chunk => {
    size += chunk.length;
    if (size > outputBytes) stop('output-limit');
    else chunks.push(chunk);
  });
  // Read so that agy never blocks on it, and dropped: it may hold anything.
  child.stderr?.resume();
  const timer = setTimeout(() => stop('timeout'), timeoutMs);
  signal?.addEventListener('abort', cancel, { once: true });
  process.once('exit', killNow);
  try {
    await ended.promise;
    clearTimeout(timer);
    if (!child.pid) throw unavailable();
    const gone = await endGroup(child.pid, killGraceMs);
    // A process that left the group may still hold the pipe, so its end is not waited for without a limit.
    await Promise.race([closed.promise, delay(drainMs, undefined, { ref: false })]);
    if (!gone) throw new MacAgentError('cleanup');
    if (stopped) throw new MacAgentError(stopped);
    return { ...exit, stdout: Buffer.concat(chunks).toString('utf8') };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
    process.off('exit', killNow);
    child.stdout?.destroy();
    child.stderr?.destroy();
  }
}

function parsed(stdout) {
  try {
    const value = JSON.parse(stdout);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

/** agy's answer as the caller's result. Only a turn that agy says ended normally is one. */
function resultOf({ code, name, stdout }, sessionId) {
  const answer = parsed(stdout);
  // agy leaves finished_reason out of a turn that ended by itself. One cut short still carries the partial text.
  if (answer?.finished_reason === 'print_timeout') throw new MacAgentError('timeout');
  if (code !== 0 || (answer && (answer.status !== 'SUCCESS' || answer.finished_reason))) {
    const status = STATUS_WORD.test(answer?.status) ? answer.status : 'unknown';
    throw new MacAgentError('failed', `The Mac agent did not finish: status ${status}, ${name ? `ended by ${name}` : `exit code ${code}`}.`);
  }
  const refuse = what => { throw new MacAgentError('invalid-result', `The Mac agent returned ${what}.`); };
  if (!answer) refuse('no readable result');
  const { conversation_id: conversation, response, duration_seconds: seconds } = answer;
  if (typeof conversation !== 'string' || !CONVERSATION.test(conversation)) refuse('no valid conversation id');
  if (sessionId !== null && conversation.toLowerCase() !== sessionId.toLowerCase()) refuse('an answer from another conversation');
  if (typeof response !== 'string' || !response.trim()) refuse('no answer text');
  if (!Number.isFinite(seconds) || seconds < 0) refuse('no valid duration');
  // Zero is a count. A field that is missing is not, so it is never filled in.
  for (const field of USAGE_FIELDS) if (!Number.isSafeInteger(answer.usage?.[field]) || answer.usage[field] < 0) refuse(`no valid ${field}`);
  return {
    text: response,
    sessionId: conversation,
    usage: Object.fromEntries(USAGE_FIELDS.map(field => [field, answer.usage[field]])),
    durationMs: Math.round(seconds * 1000),
  };
}

/**
 * Runs one turn and returns its text, conversation id, tokens and time, or throws a `MacAgentError`. When it settles,
 * agy's process group is gone unless the error's code is `cleanup`. The second argument is for tests: a caller that
 * takes requests from another machine passes only the first.
 */
export async function runMacAgent(request, { user = userInfo(), env = process.env, timeoutMs = RUN_LIMIT_MS, outputBytes = MOST_OUTPUT_BYTES,
  killGraceMs = KILL_GRACE_MS, drainMs = DRAIN_MS } = {}) {
  const run = await checked(request, user.homedir, env);
  const file = join(user.homedir, '.local/bin/agy');
  await access(file, constants.X_OK).catch(() => { throw new MacAgentError('unavailable', 'The Antigravity CLI is not installed on this Mac.'); });
  assertRunning(run.signal);
  const output = await launch(file, argumentsFor(run, env), { cwd: run.cwd, env: environment(user, env), signal: run.signal,
    timeoutMs, outputBytes, killGraceMs, drainMs });
  assertRunning(run.signal);
  return resultOf(output, run.sessionId);
}
