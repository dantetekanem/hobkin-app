import { accessSync, chmodSync, closeSync, constants, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { delimiter, join, resolve, sep } from 'node:path';
import lockfile from 'proper-lockfile';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createRegistry, defineDoc, Harness } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { CAPABILITIES, TEST_CHAT } from './profile-wire.mjs';
import { CHECK_NAME, CHECK_OUTPUT_BYTES, CHECK_PROJECT, CHECK_WALL_MS, MACHINE_NAME, MOST_CHECK_OUTPUT_BYTES, MOST_CHECK_WALL_MS, REFUSALS, SHA256, TOOL, UUID,
  newId, newPairingCode, safeRelative, sha256, tokenHash, validTestImage, WORKER_ENDED } from './protocol.mjs';

/**
 * A worker's home (085-compute-pool), `~/.hobkin-worker` by default: who the machine is and what it runs
 * (`worker.json`), which coordinator it answers to (`pairing.json`, hashes only), and its jobs, each with a folder in
 * `jobs/` and a record in one Pi Durable document (`worker.sqlite`). It is never a hobkin home: the Mac's hobkin
 * database stays on the Mac. Folders are 0700 and files 0600, and every change happens under the home's lock.
 */

export const DEFAULT_AGENT = Object.freeze(['pi', '--print', '--mode', 'text', '--no-approve']);
// Check the SDK this worker will import, not the name of a binary on PATH. Missing peers or a mismatched SDK never advertise roles.
let cachedPinnedSdk = null;
function pinnedSdkInstalled() {
  if (cachedPinnedSdk !== null) return cachedPinnedSdk;
  const name = '@earendil-works/pi-coding-agent';
  try {
    const expected = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).peerDependencies[name];
    const installed = JSON.parse(readFileSync(new URL('../package.json', import.meta.resolve(name)), 'utf8'));
    cachedPinnedSdk = installed.name === name && installed.version === expected;
  } catch { cachedPinnedSdk = false; }
  return cachedPinnedSdk;
}
export function capabilitiesOf(config, readyImage = null) {
  const enabled = config?.profiles === 'sdk' || (config?.profiles === undefined && !config?.agent?.model && JSON.stringify(config?.agent?.command) === JSON.stringify(DEFAULT_AGENT));
  if (!enabled || !['darwin', 'linux'].includes(process.platform) || !pinnedSdkInstalled()) return [];
  const testsReady = readyImage && readyImage === config.testImage && SHA256.test(config.testImageProof);
  return CAPABILITIES.filter(kind => kind !== TEST_CHAT || testsReady);
}
export async function readyTestImage(config, probe) {
  if (!validTestImage(config?.testImage) || !SHA256.test(config.testImageProof) || !capabilitiesOf(config).length) return null;
  try {
    const ready = probe ?? (await import('./project-runner.mjs')).testImageReady;
    return await ready(config.testImage, config.testImageProof) ? config.testImage : null;
  } catch { return null; } // A missing sandbox does not take the worker's ordinary roles offline.
}
export const modelAllowed = (config, model) => !config?.agent?.model || config.agent.model === model;

/** What `--tools detect` looks for on the PATH. A machine with other tools names them with `--tools`. */
export const KNOWN_TOOLS = Object.freeze(['git', 'bun', 'node', 'npm', 'pnpm', 'python3', 'cargo', 'go', 'docker', 'make', 'gcc', 'pi', 'rg', 'jq', 'ruby', 'bundle', 'xcodebuild']);
export const INTERRUPTED = 'The worker stopped before the job ended. It was not run again.';

const CONFIG = 'worker.json';
const PAIRING = 'pairing.json';
const STORE = 'worker.sqlite';
// A request holds the lock for milliseconds. One that waits this long finds another stuck, and a holder that died
// frees it once it is `stale`, well within the wait.
const LOCK = { realpath: false, stale: 10000, retries: { retries: 60, factor: 1.3, minTimeout: 10, maxTimeout: 300, randomize: true } };
const context = BACKGROUND_CONTEXT;
const WorkerDoc = defineDoc({
  kind: 'hobkin.worker.v1',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  // Every request opens the store, so a full copy every 50 changes keeps that open short however many jobs ran.
  checkpointWhen: (value, ops, { deltasSinceBase }) => deltasSinceBase >= 50,
  initial: () => ({ jobs: {} }),
});
// The store runs no model: a job's agent is a process of its own, with its own login.
const NO_MODELS = () => {
  throw Error('The worker store runs no model.');
};

/** What a job's folder holds: what came with it, where its agent works, what the agent printed and what it left. */
export const JOB_FILES = Object.freeze({
  brief: 'brief.md',
  source: 'input.bundle',
  workspace: 'workspace',
  session: 'agent-session.jsonl',
  stdout: 'agent.out',
  stderr: 'agent.err',
  report: 'report.txt',
  patch: 'result.patch',
  // A named check's answer (098-check-evidence): its exit code, the end of its output and the tree it ran on.
  check: 'check.json',
});

export const isEnded = job => WORKER_ENDED.includes(job?.state);
export const stamp = now => new Date(now()).toISOString();
export const jobFolder = (home, jobId) => join(home, 'jobs', jobId);

/**
 * The home `--home` names, else `HOBKIN_WORKER_HOME`, else `~/.hobkin-worker`. A hobkin home, or a folder inside one,
 * is refused before anything reads or writes there.
 */
export function workerHomeOf(flag, env = process.env) {
  const home = resolve(flag || env.HOBKIN_WORKER_HOME || join(homedir(), '.hobkin-worker'));
  const hobkins = [join(homedir(), '.hobkin'), env.HOBKIN_HOME].filter(Boolean).map(folder => resolve(folder));
  if (hobkins.some(folder => home === folder || home.startsWith(`${folder}${sep}`))) {
    throw Error(`${home} is a hobkin home or inside one. A worker keeps a home of its own, ~/.hobkin-worker by default.`);
  }
  return home;
}

/** The machine's name as a pool shows it: its hostname, lowercased, up to the first dot. */
export function defaultName(host = hostname()) {
  const name = String(host).toLowerCase().split('.')[0].replace(/[^a-z0-9-]+/g, '-').replace(/^-+/, '').slice(0, 32).replace(/-+$/, '');
  return MACHINE_NAME.test(name) ? name : 'worker';
}

const runnable = file => {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
};

/** The known tools this PATH runs. */
export function detectTools(env = process.env) {
  const folders = [...new Set(String(env.PATH ?? '').split(delimiter).filter(Boolean))];
  return KNOWN_TOOLS.filter(tool => folders.some(folder => runnable(join(folder, tool))));
}

export const toolsOf = (config, env = process.env) => (config.tools === 'detect' ? detectTools(env) : [...config.tools]);

/** Whole or not at all: a reader never sees half a file. */
export function writePrivate(file, data) {
  writeFileSync(`${file}.tmp`, data, { mode: 0o600 });
  renameSync(`${file}.tmp`, file);
}

const readJson = file => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null);
const writeJson = (file, value) => writePrivate(file, `${JSON.stringify(value, null, 2)}\n`);

/** The start of a file, at most `most` bytes of it. */
export function readHead(file, most) {
  const fd = openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(Math.min(fstatSync(fd).size, most));
    let read = 0;
    while (read < buffer.length) {
      const count = readSync(fd, buffer, read, buffer.length - read, read);
      if (!count) break;
      read += count;
    }
    return buffer.subarray(0, read);
  } finally {
    closeSync(fd);
  }
}

/** The end of a file, at most `most` bytes of it. */
export function readTail(file, most) {
  const fd = openSync(file, 'r');
  try {
    const size = fstatSync(fd).size;
    const buffer = Buffer.alloc(Math.min(size, most));
    const count = readSync(fd, buffer, 0, buffer.length, size - buffer.length);
    return buffer.subarray(0, count);
  } finally {
    closeSync(fd);
  }
}

/**
 * The named checks a worker runs (098-check-evidence), kept in its own settings by its own user and never sent to it: by
 * project, then by name, each a command as words, never a shell line, the folder it starts in, and its time and output
 * limits up to the ceiling. A setting at its default is left out, so the file says only what was chosen.
 */
const CHECK_FIELDS = ['command', 'cwd', 'timeoutMs', 'outputBytes'];
const MOST_CHECKS = 64;
const isPlain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
/** A command as the isolated runner takes one: up to 128 words and 16 KiB, its program first and never an option. */
export const commandOk = command => Array.isArray(command) && command.length > 0 && command.length <= 128
  && command.every(word => typeof word === 'string' && word.length <= 4096 && !word.includes('\0'))
  && Boolean(command[0]) && !command[0].startsWith('-') && Buffer.byteLength(command.join('\0')) <= 16_384;
const checkOk = check => isPlain(check) && Object.keys(check).every(key => CHECK_FIELDS.includes(key)) && commandOk(check.command)
  && (check.cwd === undefined || safeRelative(check.cwd))
  && (check.timeoutMs === undefined || (Number.isSafeInteger(check.timeoutMs) && check.timeoutMs >= 1000 && check.timeoutMs <= MOST_CHECK_WALL_MS))
  && (check.outputBytes === undefined || (Number.isSafeInteger(check.outputBytes) && check.outputBytes >= 1024 && check.outputBytes <= MOST_CHECK_OUTPUT_BYTES));

function checksProblem(checks) {
  if (!isPlain(checks) || Object.keys(checks).length > MOST_CHECKS) return 'checks';
  for (const [project, named] of Object.entries(checks)) {
    if (!CHECK_PROJECT.test(project) || !isPlain(named) || Object.keys(named).length > MOST_CHECKS) return `checks.${project}`;
    for (const [name, check] of Object.entries(named)) if (!CHECK_NAME.test(name) || !checkOk(check)) return `checks.${project}.${name}`;
  }
  return null;
}

/** A check with every setting filled in, as it runs. */
const fullCheck = ({ command, cwd = '.', timeoutMs = CHECK_WALL_MS, outputBytes = CHECK_OUTPUT_BYTES }) => ({ command: [...command], cwd, timeoutMs, outputBytes });

/** The names a worker keeps checks under for one project, as its own settings hold them: never anything a plain object inherits. */
const namedOf = (checks, project) => (isPlain(checks) && Object.hasOwn(checks, project) ? checks[project] : {});
export const checkNames = (config, project) => Object.keys(namedOf(config?.checks, project)).sort();

/** One of the worker's checks as it runs, or null when the worker keeps none by that name for that project. */
export function checkOf(config, project, name) {
  const named = namedOf(config?.checks, project);
  return Object.hasOwn(named, name) ? fullCheck(named[name]) : null;
}

/** What a check is, as one digest: a check whose command, folder or limits changed after a job took it is another check. */
export const checkDigest = check => sha256(JSON.stringify(Object.values(fullCheck(check))));

/** Every check the worker keeps, each in full, by project and then by name. */
export function checksView(config) {
  const sorted = object => Object.keys(object ?? {}).sort();
  return Object.fromEntries(sorted(config?.checks).map(project => [project,
    Object.fromEntries(sorted(config.checks[project]).map(name => [name, fullCheck(config.checks[project][name])]))]));
}

/** A check as the settings keep it: only what differs from the defaults. */
function storedCheck(check) {
  const { command, cwd, timeoutMs, outputBytes } = fullCheck(check);
  return { command, ...(cwd !== '.' ? { cwd } : {}), ...(timeoutMs !== CHECK_WALL_MS ? { timeoutMs } : {}),
    ...(outputBytes !== CHECK_OUTPUT_BYTES ? { outputBytes } : {}) };
}

function configProblem(config) {
  if (!UUID.test(config?.workerId ?? '')) return 'workerId';
  if (!MACHINE_NAME.test(config.name ?? '')) return 'name';
  if (!Number.isSafeInteger(config.slots) || config.slots < 1) return 'slots';
  const toolsOk = Array.isArray(config.tools) && config.tools.length <= 64 && config.tools.every(tool => typeof tool === 'string' && TOOL.test(tool));
  if (config.tools !== 'detect' && !toolsOk) return 'tools';
  if (config.profiles !== undefined && !['sdk', 'off'].includes(config.profiles)) return 'profiles';
  if (config.testImage !== undefined && !validTestImage(config.testImage)) return 'testImage';
  const { command, model } = config.agent ?? {};
  if (!Array.isArray(command) || !command.length || !command.every(word => typeof word === 'string' && word)) return 'agent.command';
  if (model !== undefined && (typeof model !== 'string' || !model || model.length > 200)) return 'agent.model';
  if (config.checks !== undefined) return checksProblem(config.checks);
  return null;
}

/** The worker's configuration, or null before `hobkin worker init`. */
export function readConfig(home) {
  const config = readJson(join(home, CONFIG));
  if (config === null) return null;
  const problem = configProblem(config);
  if (problem) throw Error(`${join(home, CONFIG)} does not hold up (${problem}). Fix it, or remove it and run hobkin worker init.`);
  return config;
}

/** The configuration `change` makes of `before`, the one in the home, or none yet. */
function configOf(before, change, verifiedProof) {
  const model = change.model === undefined ? before?.agent.model : change.model || undefined;
  const command = change.agent ?? before?.agent.command ?? DEFAULT_AGENT;
  const profiles = change.profiles ?? before?.profiles;
  const testImage = change.testImage === 'off' ? undefined : change.testImage ?? before?.testImage;
  return {
    ...(testImage !== undefined ? { testImage, testImageProof: change.testImage === undefined ? before?.testImageProof : verifiedProof } : {}),
    ...(profiles !== undefined ? { profiles } : {}),
    workerId: before?.workerId ?? newId(),
    name: change.name ?? before?.name ?? defaultName(),
    slots: change.slots ?? before?.slots ?? 1,
    tools: change.tools ?? before?.tools ?? 'detect',
    agent: { command: Array.isArray(command) ? [...command] : command, ...(model ? { model } : {}) },
    // Changing anything else keeps the checks the worker's user set.
    ...(before?.checks !== undefined ? { checks: before.checks } : {}),
  };
}

/** The pairing code's hash while one is out, and the paired coordinator's id and token hash, if one holds the worker. */
export const readPairing = home => readJson(join(home, PAIRING)) ?? { code: null, coordinator: null };
export const writePairing = (home, pairing) => writeJson(join(home, PAIRING), pairing);

/**
 * `hobkin worker init`. The first run gives the machine its identity and a pairing code; a later one keeps the
 * identity and changes only what it is given. `newCode` issues a fresh code while no coordinator holds the worker;
 * `reset` forgets the one that does and issues a fresh code. A code is shown once and kept only as its hash.
 */
export async function initWorker(home, change = {}, { now = Date.now, random, verifyTestImage } = {}) {
  // Do the sandbox smoke outside the configuration lock and before changing an existing worker.
  const initial = readConfig(home);
  const problem = configProblem(configOf(initial, change));
  if (problem) throw Error(`Invalid ${problem}.`);
  let proof;
  if (validTestImage(change.testImage)) {
    const verify = verifyTestImage ?? (await import('./project-runner.mjs')).verifyProjectRunner;
    proof = await verify(change.testImage);
    if (typeof proof !== 'string' || !SHA256.test(proof)) throw Error('The test environment did not pass its self-test.');
  }
  mkdirSync(home, { recursive: true, mode: 0o700 });
  chmodSync(home, 0o700);
  return withWorkerLock(home, () => {
    const before = readConfig(home);
    if (proof && (before?.workerId !== initial?.workerId || before?.testImage !== initial?.testImage || before?.testImageProof !== initial?.testImageProof)) {
      throw Error('The worker test configuration changed during its self-test. Check it and enable the image again.');
    }
    const config = configOf(before, change, proof);
    const problem = configProblem(config);
    if (problem) throw Error(`Invalid ${problem}.`);
    const pairing = before ? readPairing(home) : { code: null, coordinator: null };
    if (change.newCode && !change.reset && pairing.coordinator) {
      throw Error('This worker is paired already, and --new-code only replaces a code nobody used. Run hobkin worker init --reset to forget its coordinator and pair again.');
    }
    let pairingCode = null;
    if (!before || change.newCode || change.reset) {
      pairingCode = newPairingCode(random);
      pairing.code = { hash: tokenHash(pairingCode), issuedAt: stamp(now), usedAt: null };
      if (change.reset) pairing.coordinator = null;
    }
    writeJson(join(home, CONFIG), config);
    writePairing(home, pairing);
    return { config, pairingCode, paired: Boolean(pairing.coordinator) };
  });
}

/**
 * `hobkin worker check <project> <name>`: sets one of the worker's named checks, or takes it off with `check` null, under
 * the home's lock, and returns the settings it wrote. A project left with no check goes, and so does an empty list. Nothing
 * is written when the result would not hold up, or when there is no such check to take off.
 */
export async function setCheck(home, project, name, check) {
  if (!CHECK_PROJECT.test(project ?? '')) throw Error('A check belongs to a project by hobkin\'s short name for it: lowercase letters, digits and dashes, such as api.');
  if (!CHECK_NAME.test(name ?? '')) throw Error('A check\'s name is letters, digits, dots, dashes and underscores, up to 64 characters, such as test.');
  if (check !== null && !checkOk(check)) throw Error('A check needs its command as words, a folder inside the project, at most 30 minutes and at most 256 KiB of output.');
  return withWorkerLock(home, () => {
    const before = readConfig(home);
    if (!before) throw Error(REFUSALS['not-initialized']);
    const checks = structuredClone(before.checks ?? {});
    const named = { ...namedOf(checks, project) };
    if (check === null) {
      if (!Object.hasOwn(named, name)) throw Error(`This worker keeps no check named ${name} for ${project}.`);
      delete named[name];
    } else named[name] = storedCheck(check);
    if (Object.keys(named).length) checks[project] = named;
    else delete checks[project];
    const { checks: _old, ...rest } = before;
    const config = { ...rest, ...(Object.keys(checks).length ? { checks } : {}) };
    const problem = configProblem(config);
    if (problem) throw Error(`Invalid ${problem}.`);
    writeJson(join(home, CONFIG), config);
    return config;
  });
}

/** Runs `work` holding the home's lock, or fails with `busy` when another process keeps it too long. */
export async function withWorkerLock(home, work) {
  let release;
  try {
    release = await lockfile.lock(home, { ...LOCK, lockfilePath: join(home, 'worker.lock'), onCompromised: () => {} });
  } catch (error) {
    if (error.code === 'ELOCKED') throw Object.assign(Error(REFUSALS.busy), { code: 'busy' });
    throw error;
  }
  try {
    return await work();
  } finally {
    await release().catch(() => {});
  }
}

/**
 * Runs `work` with the job store open under the home's lock: `jobs()` reads a copy of every record, `change(update)`
 * commits what `update` does to the document. Opened for each request and closed before the lock is let go, so a
 * runner never holds it while its agent works.
 */
export async function withJobStore(home, work) {
  return withWorkerLock(home, async () => {
    const file = join(home, STORE);
    const storage = await openNodeSqliteStorage(file);
    let harness;
    try {
      chmodSync(file, 0o600);
      harness = await Harness.open(storage, { models: NO_MODELS, registry: createRegistry() }, context);
      const root = await harness.root(context, { init: async (tx, id) => { await tx.doc(WorkerDoc, id); } });
      return await work({
        jobs: async () => JSON.parse(JSON.stringify((await harness.snapshot(WorkerDoc, root.id, context)).jobs)),
        change: update => root.commit(async tx => update(await tx.doc(WorkerDoc, root.id)), context),
      });
    } finally {
      await (harness ?? storage).close(context);
    }
  });
}

export const readJobs = home => withJobStore(home, store => store.jobs());
