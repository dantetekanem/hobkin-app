import { spawn } from 'node:child_process';
import { closeSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { PACKET, TEST_CHAT, isChatKind, validProfile, pairingGeneration } from './profile-wire.mjs';
import { MOST_RESULT_CHARS, sha256 } from './protocol.mjs';
import { INTERRUPTED, JOB_FILES, capabilitiesOf, checkDigest, checkOf, readyTestImage, isEnded, jobFolder, modelAllowed, readConfig, readHead, readPairing, readTail, stamp, withJobStore, writePrivate } from './worker-home.mjs';
import { advanceLine } from './worker-ops.mjs';

/**
 * A job's runner (085-compute-pool): `hobkin worker run <job>`, started detached by the accept that took the job, so it
 * leads a process group of its own, and its agent runs in that group. It runs the job once: marks it running, checks
 * out its code, runs the agent there and records the end, the report and the patch. It holds the home's lock only for
 * those records, never while the agent works.
 *
 * A cancel reaches it as SIGTERM, sent by the op that recorded the cancel. The runner passes SIGTERM to its group, which
 * holds the agent and whatever the agent started, kills the agent if it is still there after `STOP_GRACE_MS`, and
 * records the stop only once the agent has exited.
 */

export const STOP_GRACE_MS = 5000;
// The end of the agent's stderr that a failure quotes.
const MOST_ERROR_BYTES = 2000;
// Inherited from a hook or a shell, these would point git at another repository than the job's workspace, or slip it
// settings of someone else's.
const INHERITED_GIT = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR',
  'GIT_NAMESPACE', 'GIT_QUARANTINE_PATH', 'GIT_CONFIG', 'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT'];

/** What the agent is told before the brief: where it works, what it must never do, and that its last reply comes back. */
function preamble(workspace, revision) {
  const where = revision
    ? `It holds the project at commit ${revision}, checked out detached. Leave your changes there uncommitted: they go back to the user as a patch against that commit.`
    : 'It starts empty.';
  return [
    'You are running one job on this machine, a hobkin pool worker. The user sent it from hobkin on their Mac, and nobody watches this machine while you work.',
    `Work only in ${workspace}. ${where}`,
    'Never push, publish or deploy anything, and change nothing outside that folder.',
    'Your last reply is your report. It goes back to the conversation that asked for this job, so start it with the point.',
  ].join('\n\n');
}

export const promptOf = (workspace, revision, brief) => `${preamble(workspace, revision)}\n\n## Task\n\n${brief}`;

const withoutInheritedGit = env => Object.fromEntries(Object.entries(env).filter(([name]) => !INHERITED_GIT.includes(name)));

/** Git as the runner runs it in a workspace: none of the user's settings or hooks, and never a prompt. */
const gitEnv = env => ({ ...withoutInheritedGit(env), GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_TERMINAL_PROMPT: '0' });

/** One git command in `cwd`: what it printed, or into `toFile`. Fails with the last line git wrote to stderr. */
function git(cwd, args, env, toFile = null) {
  return new Promise((resolve, reject) => {
    const out = toFile ? openSync(toFile, 'w', 0o600) : 'pipe';
    let child;
    try {
      child = spawn('git', args, { cwd, env: gitEnv(env), stdio: ['ignore', out, 'pipe'] });
    } finally {
      if (toFile) closeSync(out);
    }
    const printed = [];
    const said = [];
    child.stdout?.on('data', chunk => printed.push(chunk));
    child.stderr.on('data', chunk => said.push(chunk));
    child.once('error', reject);
    child.once('close', (code, signal) => {
      if (code === 0) return resolve(Buffer.concat(printed).toString('utf8'));
      const last = Buffer.concat(said).toString('utf8').trim().split('\n').at(-1);
      reject(Error(last || `git ${args[0]} ended with ${signal ?? `code ${code}`}.`));
    });
  });
}

/**
 * The job's code in its workspace: the one commit its bundle holds, checked out detached. The bundle has none of the
 * commit's parents, so the commit is marked shallow before it is fetched. The bundle goes once its commit is in.
 */
async function checkOut(folder, workspace, revision, env) {
  await git(workspace, ['init', '-q', '--template=', ...(revision.length === 64 ? ['--object-format=sha256'] : [])], env);
  writePrivate(join(workspace, '.git', 'shallow'), `${revision}\n`);
  const bundle = join(folder, JOB_FILES.source);
  await git(workspace, ['fetch', '-q', '--no-tags', bundle, 'refs/heads/job:refs/heads/job'], env);
  await git(workspace, ['checkout', '-q', '--detach', revision], env);
  rmSync(bundle, { force: true });
}

/** `git diff --name-status -z`, as the files a patch changes. */
function filesOf(listed) {
  const words = listed.split('\0');
  const files = [];
  for (let index = 0; index + 1 < words.length; index += 2) files.push({ status: words[index].slice(0, 1), path: words[index + 1] });
  return files;
}

/** Everything the agent changed in the workspace, staged and diffed against the revision: the patch's base and files, or null when it changed nothing. */
async function patchOf(folder, workspace, revision, env) {
  await git(workspace, ['add', '-A'], env);
  const files = filesOf(await git(workspace, ['diff', '--cached', '--name-status', '-z', '--no-renames', revision], env));
  if (!files.length) return null;
  await git(workspace, ['diff', '--cached', '--binary', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', revision], env, join(folder, JOB_FILES.patch));
  return { base: revision, files };
}

/** The agent's report: what it printed on stdout, at most `MOST_RESULT_CHARS` of it, without the line break it ends with. */
const reportOf = file => readHead(file, MOST_RESULT_CHARS * 4).toString('utf8').slice(0, MOST_RESULT_CHARS).trimEnd();

/** Why an agent that was not stopped failed, or null when it exited well. */
function failureOf(exit, command, folder) {
  if (exit.error) return `The agent's command, ${command}, could not start: ${exit.error.code ?? exit.error.message}.`;
  if (exit.code === 0) return null;
  const said = readTail(join(folder, JOB_FILES.stderr), MOST_ERROR_BYTES).toString('utf8').trim();
  const how = exit.signal ? `was stopped by ${exit.signal}` : `exited with code ${exit.code}`;
  return `The agent ${how}.${said ? ` The end of what it wrote to stderr:\n${said}` : ''}`;
}

const signal = (target, name) => {
  if (!target) return false;
  try {
    process.kill(target, name);
    return true;
  } catch {
    return false;
  }
};

/**
 * The runner's side of a cancel. SIGTERM before the agent's end stops the job: the runner passes it to its own group,
 * where it only listens, so a git step of the checkout stops, or the agent and what it started; an agent still there
 * after the grace is killed. Once the agent has exited a stop comes too late, and the job keeps its own end.
 */
function listenForStop(graceMs) {
  let agent = null;
  let timer = null;
  let over = false;
  const controller = new AbortController();
  const stopAgent = () => {
    // A runner that leads no group, as one started by hand can, signals its agent alone.
    if (!signal(-process.pid, 'SIGTERM')) signal(agent?.pid, 'SIGTERM');
    timer = setTimeout(() => signal(agent?.pid, 'SIGKILL'), graceMs);
  };
  const onStop = () => {
    // The runner's own SIGTERM to its group comes back to it.
    if (stop.requested || over) return;
    stop.requested = true;
    controller.abort();
    if (agent) stopAgent();
    else signal(-process.pid, 'SIGTERM');
  };
  const stop = {
    requested: false,
    signal: controller.signal,
    watch(child) {
      agent = child;
      if (stop.requested) stopAgent();
    },
    ended() {
      over = true;
      clearTimeout(timer);
      agent = null;
    },
    close() {
      clearTimeout(timer);
      process.off('SIGTERM', onStop);
    },
  };
  process.on('SIGTERM', onStop);
  return stop;
}

/**
 * The agent from the worker's own configuration, in the workspace, with its session beside it, the worker's model or
 * else the job's, the job's effort, and the prompt last. What it prints goes to files, so nothing it leaves running can
 * hold the runner. Resolves with how it exited and whether a stop came first.
 */
function runAgent(folder, workspace, job, config, env, stop) {
  const { command, model: own } = config.agent;
  const model = own ?? job.model;
  const brief = readFileSync(join(folder, JOB_FILES.brief), 'utf8');
  const args = [...command.slice(1), '--session', join(folder, JOB_FILES.session),
    ...(model ? ['--model', model] : []), ...(job.effort ? ['--thinking', job.effort] : []), promptOf(workspace, job.revision, brief)];
  const out = openSync(join(folder, JOB_FILES.stdout), 'w', 0o600);
  const err = openSync(join(folder, JOB_FILES.stderr), 'w', 0o600);
  let agent;
  try {
    agent = spawn(command[0], args, {
      cwd: workspace,
      env: { ...withoutInheritedGit(env), HOBKIN_POOL_JOB: job.id, HOBKIN_POOL_REVISION: job.revision ?? '' },
      stdio: ['ignore', out, err],
    });
  } finally {
    closeSync(out);
    closeSync(err);
  }
  return new Promise(resolve => {
    const end = exit => {
      const stopped = stop.requested;
      stop.ended();
      resolve({ ...exit, stopped });
    };
    agent.once('error', error => end({ error }));
    agent.once('exit', (code, signalName) => end({ code, signal: signalName }));
    stop.watch(agent);
  });
}

/** The job's work, from its workspace to its patch: what its end records. */
async function work(home, job, env, stop) {
  const folder = jobFolder(home, job.id);
  const workspace = join(folder, JOB_FILES.workspace);
  const config = readConfig(home);
  mkdirSync(workspace, { mode: 0o700 });
  if (job.revision) {
    try {
      await checkOut(folder, workspace, job.revision, env);
    } catch (error) {
      if (stop.requested) return { stopped: true };
      return { error: `The job's code could not be checked out at ${job.revision}: ${error.message}` };
    }
  }
  if (stop.requested) return { stopped: true };
  const exit = await runAgent(folder, workspace, job, config, env, stop);
  writePrivate(join(folder, JOB_FILES.report), reportOf(join(folder, JOB_FILES.stdout)));
  if (exit.stopped) return { stopped: true, reported: true };
  const error = failureOf(exit, config.agent.command[0], folder);
  if (!job.revision || exit.error) return { error, reported: true, patch: null };
  try {
    return { error, reported: true, patch: await patchOf(folder, workspace, job.revision, env) };
  } catch (failure) {
    return { error: error ?? `The agent ended, but its changes could not be read: ${failure.message}`, reported: true, patch: null };
  }
}

/** The isolated runner's named check, loaded only by a runner that runs one. */
const projectCheck = async (request, limits) => (await import('./project-runner.mjs')).runProjectCheck(request, limits);
const secondsOf = ms => `${Math.round(ms / 1000)} second${Math.round(ms / 1000) === 1 ? '' : 's'}`;

/**
 * A named check's work (098-check-evidence): the worker's own command for that name, run once in its isolated runner on
 * the commit the job brought, and its answer written beside the job. The settings are read again first, and a check whose
 * command, folder, limits or runner changed after the job was taken does not run. Whatever ends it, its checkout and its
 * bundle go before the end is recorded.
 */
async function checkWork(home, job, env, stop, runCheck) {
  const { project, name } = job.check;
  const folder = jobFolder(home, job.id);
  const workspace = join(folder, JOB_FILES.workspace);
  const nothing = words => ({ error: `${words} Nothing ran.` });
  try {
    const config = readConfig(home);
    const check = checkOf(config, project, name);
    if (!check) return nothing(`This worker no longer keeps the check ${name} for ${project}, so it did not run it.`);
    if (checkDigest(check) !== job.check.digest) return nothing(`This worker changed the check ${name} for ${project} after it took this job, so it did not run it.`);
    if (config.testImage !== job.check.testImage || config.testImageProof !== job.check.testImageProof) {
      return nothing('This worker\'s isolated runner changed after it took this job, so the check did not run.');
    }
    mkdirSync(workspace, { mode: 0o700 });
    try {
      await checkOut(folder, workspace, job.revision, env);
    } catch (error) {
      if (stop.requested) return { stopped: true };
      return nothing(`The check's code could not be checked out at ${job.revision}: ${error.message}`);
    }
    if (stop.requested) return { stopped: true };
    const commit = (await git(workspace, ['rev-parse', '--verify', 'HEAD^{commit}'], env)).trim();
    if (commit !== job.revision) return nothing(`The check's code was checked out at ${commit}, not at ${job.revision}.`);
    const tree = (await git(workspace, ['rev-parse', '--verify', 'HEAD^{tree}'], env)).trim();
    let ran;
    try {
      ran = await runCheck({ workspace: realpathSync(workspace), image: config.testImage, proof: config.testImageProof, argv: check.command, cwd: check.cwd, signal: stop.signal },
        { timeoutMs: check.timeoutMs, outputBytes: check.outputBytes });
    } catch (error) {
      if (stop.requested) return { stopped: true };
      return error.nothingRan ? nothing(error.message.trim()) : { error: `The check did not finish in the isolated runner: ${error.message}` };
    } finally {
      stop.ended();
    }
    const { exitCode, timedOut, cut, output, durationMs } = ran;
    writePrivate(join(folder, JOB_FILES.check), JSON.stringify({ project, name, commit, tree, exitCode, timedOut, cut, output, durationMs }));
    if (timedOut) return { checked: true, error: `The check ran out of its ${secondsOf(check.timeoutMs)} and was stopped, so it has no exit code and no result.` };
    return { checked: true };
  } finally {
    rmSync(workspace, { recursive: true, force: true });
    rmSync(join(folder, JOB_FILES.source), { force: true });
  }
}

// Walk one component at a time; recursive mkdir would follow an existing link in the private tree.
function threadFolder(home, job, continuing) {
  let folder = realpathSync(home);
  for (const part of ['threads', job.coordinator, job.pairingId]) {
    folder = join(folder, part);
    if (!continuing) mkdirSync(folder, { recursive: true, mode: 0o700 });
    if (!lstatSync(folder).isDirectory()) throw Error('The worker thread parent is not a directory.');
  }
  const thread = join(folder, job.profile.thread);
  if (!continuing) mkdirSync(thread, { mode: 0o700 }); // Never adopt a pre-existing thread.
  if (!lstatSync(thread).isDirectory()) throw Error('The worker thread folder changed.');
  return thread;
}

/** A profile never executes the generic agent. Chat owns one checkout and Pi history outside the per-job folder. */
async function profileWork(home, job, env, stop, modelRuntime) {
  if (!validProfile(job.profile, job.id)) throw Error('Invalid saved execution profile.');
  const readyImage = job.profile.kind === TEST_CHAT ? await readyTestImage(readConfig(home)) : null;
  const authorizePrompt = () => {
    const config = readConfig(home), pairing = readPairing(home).coordinator;
    if (!capabilitiesOf(config, readyImage).includes(job.profile.kind) || (job.profile.kind === TEST_CHAT && job.testImage !== readyImage) || !modelAllowed(config, job.model) || config.workerId !== job.expectedWorkerId || !pairing
      || pairing.id !== job.coordinator || pairingGeneration(pairing.tokenHash) !== job.pairingId) throw Error('The worker profile or pairing changed before execution.');
  };
  authorizePrompt();
  const folder = jobFolder(home, job.id);
  const chat = isChatKind(job.profile.kind), continuing = chat && job.profile.turn > 1;
  const sessionFolder = chat ? threadFolder(home, job, continuing) : folder;
  let workspace = join(sessionFolder, JOB_FILES.workspace);
  if (job.profile.workspaceName) {
    if (!continuing) mkdirSync(workspace, { mode: 0o700 });
    if (!lstatSync(workspace).isDirectory()) throw Error('The worker workspace parent changed.');
    workspace = join(workspace, job.profile.workspaceName);
  }
  const sessionFile = join(sessionFolder, JOB_FILES.session);
  if (continuing) {
    const info = lstatSync(sessionFile);
    if (!info.isFile() || info.nlink !== 1) throw Error('The preceding worker session has changed.');
  }
  if (!continuing) {
    mkdirSync(workspace, { mode: 0o700 });
    if (job.revision) await checkOut(folder, workspace, job.revision, env);
  }
  const stat = lstatSync(workspace);
  const workspaceIdentity = `${stat.dev}:${stat.ino}`;
  if (!stat.isDirectory() || (continuing && (job.previousWorkspace !== workspaceIdentity || sha256(readFileSync(sessionFile)) !== job.previousSessionDigest
    || (job.revision && (await git(workspace, ['rev-parse', '--verify', 'HEAD'], env)).trim() !== job.revision)))) throw Error('The preceding session or checkout is unavailable or changed.');
  workspace = realpathSync(workspace);
  const { workspacePath } = await import('./profile-tools.mjs');
  const cwd = workspacePath(workspace, workspace, job.profile.relativeCwd ?? '.');
  if (!lstatSync(cwd).isDirectory()) throw Error('The requested working directory was not in the snapshot.');
  const { runProfileSession } = await import('./profile-session.mjs');
  const brief = readFileSync(join(folder, JOB_FILES.brief), 'utf8');
  let answer;
  try {
    answer = await runProfileSession({ workspace, cwd, job, brief, sessionFile, previousSessionId: job.previousSessionId, modelRuntime, signal: stop.signal, authorizePrompt });
  } catch (error) {
    if (!stop.requested) throw error;
  }
  stop.ended();
  writePrivate(join(folder, JOB_FILES.report), answer?.text ?? '');
  const end = { stopped: stop.requested, reported: true, sessionId: answer?.sessionId ?? null, workspaceIdentity,
    sessionDigest: chat && answer ? sha256(readFileSync(sessionFile)) : null };
  if (!chat && job.revision && (!end.stopped || job.profile.kind === PACKET)) end.patch = await patchOf(folder, workspace, job.revision, env);
  return end;
}

/** The move to running, once: what the runner needs, or null for a job not this runner's to run, or one a cancel stopped first. */
function begin(job, now) {
  if (job?.state !== 'accepted' || job.runner?.pid !== process.pid) return null;
  const at = stamp(now);
  if (job.cancel?.requestedAt) {
    Object.assign(job, { state: 'cancelled', endedAt: at });
    job.cancel.stoppedAt = at;
    job.cancel.outcome = 'stopped';
    return null;
  }
  Object.assign(job, { state: 'running', startedAt: at, executions: 1 });
  return { id: job.id, revision: job.revision, model: job.model, effort: job.effort, ...(job.check ? { check: { ...job.check } } : {}),
    ...(job.profile ? { profile: { ...job.profile }, coordinator: job.coordinator, pairingId: job.pairingId, expectedWorkerId: job.expectedWorkerId,
      testImage: job.testImage ?? null, previousWorkspace: job.previousWorkspace ?? null, previousSessionId: job.previousSessionId ?? null, previousSessionDigest: job.previousSessionDigest ?? null } : {}) };
}

/**
 * The end, once. A stop the agent obeyed is a cancel when one was asked for, whatever the agent's exit code, and an
 * interruption when not. A cancel that came after the agent's own end was too late, and says so.
 */
function finish(job, end, now) {
  if (!job || isEnded(job)) return;
  const at = stamp(now);
  job.endedAt = at;
  if (job.profile) Object.assign(job, { sessionId: end.sessionId ?? null, sessionDigest: end.sessionDigest ?? null, workspaceIdentity: end.workspaceIdentity ?? null });
  if (end.stopped && job.cancel?.requestedAt) {
    Object.assign(job, { state: 'cancelled', result: end.reported ? { patch: end.patch ?? null } : null, ...(job.profile && end.error ? { error: end.error } : {}) });
    job.cancel.stoppedAt = at;
    job.cancel.outcome = 'stopped';
  } else if (end.stopped) {
    Object.assign(job, { state: 'interrupted', error: INTERRUPTED });
  } else {
    // A named check that ran to its answer keeps it, also one that ran out of its time.
    const result = end.checked ? { check: true } : end.reported ? { patch: end.patch ?? null } : null;
    Object.assign(job, { state: end.error ? 'failed' : 'finished', error: end.error ?? null, result });
    if (job.cancel && !job.cancel.outcome) job.cancel.outcome = 'already-ended';
  }
}

/** Runs one accepted job to its end, once. */
async function runOnce(home, jobId, { env, now, graceMs, modelRuntime, runCheck }) {
  const stop = listenForStop(graceMs);
  try {
    const job = await withJobStore(home, store => store.change(doc => begin(doc.jobs[jobId], now)));
    if (!job) return;
    let end;
    try {
      end = job.profile ? await profileWork(home, job, env, stop, modelRuntime)
        : job.check ? await checkWork(home, job, env, stop, runCheck) : await work(home, job, env, stop);
    } catch (error) {
      const detail = job.profile && typeof error.code === 'string' ? `The private session or checkout was unavailable (${error.code}).` : error.message;
      end = { stopped: stop.requested, error: `The worker failed while running the job: ${detail}` };
    }
    await withJobStore(home, store => store.change(doc => finish(doc.jobs[jobId], end, now)));
  } finally {
    stop.close();
  }
}

/**
 * `hobkin worker run <job>`: runs one accepted job to its end, once. Its slot is free then, so before it exits it starts
 * the next job waiting in the worker's line (086-work-while-asleep), which is how the line moves with no word from the
 * Mac. A line it could not move stays as it is, and the next request moves it. A named check runs with `runCheck`: the
 * isolated runner's own, unless a test gives a stand-in.
 */
export async function runJob(home, jobId, { env = process.env, now = Date.now, graceMs = STOP_GRACE_MS, modelRuntime, runCheck = projectCheck } = {}) {
  try {
    await runOnce(home, jobId, { env, now, graceMs, modelRuntime, runCheck });
  } finally {
    await advanceLine(home, { env, now }).catch(() => {});
  }
}
