import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { delimiter, isAbsolute, join, relative } from 'node:path';
import { isDeepStrictEqual, stripVTControlCharacters } from 'node:util';
import { atomicJson } from '../config.mjs';
import { canRun } from '../priority.mjs';
import { checksMode } from './build-settings.mjs';
import { aloneArgs, linkInstalls, packageOf, testEnv, toolIn, treeAt, withFoldersAbove } from './clean-tree.mjs';
import { endProgram, isolated } from './end-program.mjs';
import { commitOf, known, recordEvidence, treeOf } from './evidence.mjs';
import { paths, readJson } from './store.mjs';
import { gitWithin, realPlace, withRepository } from './tree.mjs';

/**
 * A project's own whole test suite and its type check, run by Hobkin itself on one commit, in a clean checkout, with a home of its own
 * (106-self-improvement). It answers passed, failed or unknown. A pass says that every test the script runs was counted and none failed. A
 * failure is the content's own. Everything else, such as a tool that is not installed here or a run cut short, is unknown, and never a failure.
 *
 * What to run comes from the `package.json` at the project's top as the commit has it. A test file that fails gets one more try, alone: a suite
 * under load can fail a sound test. One that passes then is named as unsteady, and whatever its failure kept from running runs before the suite
 * passes. Results are kept by content in the project's ledger (098-check-evidence), so what is known is not run again.
 */

const TREE = 'suite';
const BY = 'suite';
const TEST_SCRIPTS = ['test:ci:all', 'test:ci', 'test'];
const NPM_PLACEHOLDER = /no test specified/;
// A project with one of these beside its package.json has code, and likely tests, that its scripts say nothing of.
const OTHER_STACKS = [
  'Gemfile', 'Cargo.toml', 'go.mod', 'pyproject.toml', 'setup.py', 'mix.exs', 'composer.json', 'Package.swift', 'pom.xml',
  'build.gradle', 'build.gradle.kts',
];
const MANAGERS = ['bun', 'pnpm', 'yarn', 'npm'];
const LOCKFILES = {
  'bun.lock': 'bun', 'bun.lockb': 'bun', 'pnpm-lock.yaml': 'pnpm', 'yarn.lock': 'yarn', 'package-lock.json': 'npm', 'npm-shrinkwrap.json': 'npm',
};
// The suite of hobkin-app takes a quarter of an hour on a quiet machine, and took 44 minutes on one with other agents at work.
const LIMIT_MS = 90 * 60000;
// What a program's last words get to arrive once it ended, or was ended.
const GRACE_MS = 2000;
const RETRY_FAILED_MS = 24 * 3600000;
const GIT_TIMEOUT_MS = 120000;
// Eight of its files ran out of time at once on that machine, and each passed alone. A wrong failure stands for a day.
const MOST_TRIED_ALONE = 20;
const MOST_NAMED = 5;
const MOST_KEPT = 40;
const LONGEST_NAME = 200;
const LONGEST_LINE = 2000;
const SHORT_SHA = 7;
// Each step and retry gets a fresh signal boundary. Even a broken copy of the suite cannot signal outside it.
// A sandbox starts no setuid program, and tests ask `ps` about their own processes. It only reads, so it runs outside.
const RUNNER = join(import.meta.dirname, 'suite-runner.mjs');
const SIGNAL_BOUNDARY = '(version 1)(allow default)(deny signal (require-not (target same-sandbox)))(allow process-exec (with no-sandbox) (literal "/bin/ps"))';
// How a shell ends when a command is not there, or is no program.
const NOT_RUNNABLE = [126, 127];

const git = gitWithin(GIT_TIMEOUT_MS);
const gitText = (repo, ...args) => execFileSync('git', ['-C', repo, ...args], {
  encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: GIT_TIMEOUT_MS, maxBuffer: 16 * 1024 * 1024,
});
const short = commit => String(commit).slice(0, SHORT_SHA);
const clip = text => (text.length > LONGEST_NAME ? `${text.slice(0, LONGEST_NAME - 3)}...` : text);
const sum = counts => counts.reduce((total, count) => total + count, 0);

/** The package manager whose words run a project's scripts: the one its manifest names, else its lockfile's, else one its engines ask for. */
function managerOf(manifest, files) {
  const named = /^(\w+)@/.exec(manifest.packageManager ?? '')?.[1];
  const locked = Object.entries(LOCKFILES).find(([file]) => files.includes(file))?.[1];
  const asked = MANAGERS.find(name => manifest.engines?.[name]);
  return [named, locked, asked].find(name => MANAGERS.includes(name)) ?? 'npm';
}

/** What a commit says of its project's own checks: each suite with the scripts and the package manager behind it, or why there is none. */
function planAt(repo, commit) {
  const none = why => ({ suites: [], why });
  let files;
  let manifest;
  try {
    files = gitText(repo, 'ls-tree', '--name-only', commit).split('\n');
    if (!files.includes('package.json')) return none('There is no package.json at its top, so Hobkin knows no tests to run.');
    manifest = JSON.parse(gitText(repo, 'show', `${commit}:package.json`)) ?? {};
  } catch {
    return { ...none(`package.json could not be read at ${short(commit)}.`), unread: true };
  }
  const beside = OTHER_STACKS.find(name => files.includes(name));
  if (beside) return none(`There is a ${beside} beside package.json, so its scripts do not speak for the whole project.`);

  const scripts = Object.fromEntries(Object.entries(manifest.scripts ?? {}).filter(([, text]) => typeof text === 'string' && text.trim()));
  const tests = TEST_SCRIPTS.find(name => scripts[name]);
  if (!tests || NPM_PLACEHOLDER.test(scripts[tests])) return none('Its package.json has no script that runs tests.');

  const manager = managerOf(manifest, files);
  const suiteOf = (kind, script) => ({ check: `suite:${kind}`, script, command: `${manager} run ${script}` });
  const suites = [...(scripts.typecheck ? [suiteOf('typecheck', 'typecheck')] : []), suiteOf('test', tests)];
  return { suites, why: null, scripts, manager };
}

/**
 * The checks Hobkin would run at a commit, read through git with no checkout: the type check first, since it is the quick one, then the tests. No
 * suites, with why, for a project its `package.json` does not speak for whole.
 */
export function suitesAt(repo, commit) {
  const { suites, why } = planAt(repo, commit);
  return { suites, why };
}

// The settings a test runner or a type checker reads, in any folder.
const CHECK_SETTINGS = /(?:^|\/)(?:tsconfig[\w.-]*\.json|bunfig\.toml|(?:vitest|jest|playwright)\.(?:config|workspace|setup)\.\w+)$/;

/** Each script a check runs by, with its text: its own, every one it calls by name, and those a package manager runs around one. */
function scriptsBehind(scripts, name, behind = {}) {
  if (!scripts[name] || behind[name]) return behind;
  behind[name] = scripts[name];
  const called = [...scripts[name].matchAll(/\brun ([\w.:/-]+)/g)].map(([, next]) => next);
  for (const next of [`pre${name}`, ...called, `post${name}`]) scriptsBehind(scripts, next, behind);
  return behind;
}

/**
 * What a commit makes of the checks another one has, in words that follow what made it, or null while each still runs by the same: a script behind
 * one of them or a settings file changed, or the checks taken away. A check or a settings file it adds takes nothing away. What git cannot read is
 * left to the run of the suite, which says so.
 */
export function changedChecks(repo, commit, next) {
  const [had, has] = [commit, next].map(each => planAt(repo, each));
  if (!had.suites.length || has.unread) return null;
  if (has.why) return `takes its project's checks away: ${has.why}`;

  const sameAs = ({ check, script }) => has.suites.find(suite => suite.check === check && suite.script === script
    && isDeepStrictEqual(scriptsBehind(had.scripts, script), scriptsBehind(has.scripts, script)));
  const lost = had.suites.find(suite => !sameAs(suite));
  if (lost) {
    const { script } = has.suites.find(({ check }) => check === lost.check) ?? lost;
    return `changes what its project's checks run by: the ${script} script`;
  }
  try {
    const paths = gitText(repo, 'diff', '-z', '--name-only', '--no-renames', '--diff-filter=MD', commit, next).split('\0');
    const settings = paths.find(path => CHECK_SETTINGS.test(path));
    return settings ? `changes what its project's checks run by: ${settings}` : null;
  } catch {
    return null;
  }
}

// One call of Bun's or Node's own runner. It goes on to every other file after a failure, so what failed is all there is to try again.
const ONE_RUNNER = /^(?:cd [\w./-]+ && )?(?:env )?(?:-u \w+ |\w+=[\w./:-]* )*(?:bun test|node (?:-\S+ )*--test)(?:\s[^&|;\n]*)?$/;

/**
 * The steps of a script made only of the project's own scripts, one after another, each read by itself: a failure in one that passes on its second
 * try must not stand for the ones after it, which never ran. Any other script is one step, and `triesAll` says that a failure in it stops nothing.
 */
function stepsOf({ scripts, manager }, name, above = []) {
  const text = scripts[name].trim();
  const hooked = scripts[`pre${name}`] || scripts[`post${name}`];
  const called = text.split('&&').map(part => new RegExp(`^${manager} run ([\\w.:/-]+)$`).exec(part.trim())?.[1]);
  const isChain = !hooked && called.every(next => scripts[next] && ![...above, name].includes(next));
  if (isChain) return called.flatMap(next => stepsOf({ scripts, manager }, next, [...above, name]));
  return [{ name, text, triesAll: !hooked && ONE_RUNNER.test(text) && !text.includes('bail') }];
}

const FILE_LINE = /^(\S.*\.[cm]?[jt]sx?):$/;
const BUN_COUNT = /^\s*(\d+) (pass|fail|skip|todo|error)s?$/;
const BUN_END = /^Ran \d+ tests? across (\d+) files?\./;
const BUN_TEST = /^\((pass|fail|skip|todo)\) (.+?)(?: \[[\d.]+m?s\])?$/;

/**
 * Bun's runner says where a run starts and closes it with its counts. A test that itself runs Bun's runner may print that run's words among these.
 * So a run that starts while one is open is a test's own and is passed over, and a closing line that more of the run comes after was one too,
 * printed without its start. `line` answers whether the words are inside a run, so no other reader takes what a test in it prints.
 */
function bunReader(runs) {
  let run = null;
  let inner = 0;
  let files = [];
  let counts = {};
  let recap = false;

  const start = () => {
    if (run && !run.closed) {
      inner += 1;
      return;
    }
    run = { runner: 'bun', counts: {}, failures: [], passes: [], closed: false };
    runs.push(run);
    [inner, files, counts, recap] = [0, [], {}, false];
  };
  const goOn = across => {
    run.closed = false;
    // A failed run of one file named that file. Of any other, how many files were named is not known, so neither is the file this one is at.
    if (across === 1 && run.counts.fail) files.pop();
    else files.push(null);
    run.failures = run.failures.filter(({ depth }) => depth <= files.length);
  };
  const failed = name => run.failures.push({ file: files.at(-1) ?? null, name: name ?? files.at(-1), depth: files.length });

  return text => {
    if (/^bun test v\d/.test(text)) {
      start();
      return true;
    }
    if (!run) return false;

    const end = BUN_END.exec(text);
    const count = BUN_COUNT.exec(text);
    if (count) counts[count[2]] = Number(count[1]);
    if (end) {
      Object.assign(run, { counts, across: Number(end[1]), closed: inner === 0 });
      inner = Math.max(0, inner - 1);
      counts = {};
      recap = false;
      return true;
    }
    const [, file] = FILE_LINE.exec(text) ?? [];
    const [, how, name] = BUN_TEST.exec(text) ?? [];
    const thrown = text === '# Unhandled error between tests';
    const told = file || how || thrown;
    if (run.closed && (told || count)) goOn(run.across);
    if (told) counts = {};
    // After a long run it says every failure over again, without its file.
    if (/^\d+ tests? (?:skipped|todo|failed):$/.test(text)) recap = true;
    if (inner || recap) return true;

    if (file) files.push(file);
    if (how === 'pass') run.passes.push(name);
    if (how === 'fail' || thrown) failed(name);
    return !run.closed;
  };
}

/** Node's runner closes each run with a block of counts. It names what failed after them as people read it, and before them in TAP. */
function nodeReader(runs) {
  let block = null;
  let failures = [];
  let failure = null;

  return text => {
    const [, word, count] = /^[ℹ#] (\w+) ([\d.]+)$/.exec(text) ?? [];
    if (word === 'tests') block = {};
    if (word && block) {
      block[word] = Number(count);
      if (word !== 'duration_ms') return;
      const { pass = 0, fail = 0, cancelled = 0, skipped = 0, todo = 0 } = block;
      runs.push({ runner: 'node', counts: { pass, fail: fail + cancelled, skip: skipped + todo }, failures, closed: true });
      [block, failures, failure] = [null, [], null];
      return;
    }
    block = null;

    const [, place] = /^test at (?:file:)?(.+):\d+:\d+$/.exec(text) ?? [];
    if (place) failure = { file: place };
    const [, said] = /^✖ (.+?) \([\d.]+ms\)$/.exec(text) ?? [];
    if (said && failure && !failure.tap) {
      runs.findLast(({ runner }) => runner === 'node')?.failures.push({ file: failure.file, name: said });
      failure = null;
    }

    const [, name, excused] = /^\s*not ok \d+ - (.+?)( # (?:TODO|SKIP)\b.*)?$/.exec(text) ?? [];
    if (name) failure = excused ? null : { tap: true, file: null, name };
    if (!failure?.tap) return;
    failure.file ??= /^\s*location: '(?:file:)?(.+):\d+:\d+'$/.exec(text)?.[1] ?? null;
    const [, type] = /^\s*failureType: '(\w+)'$/.exec(text) ?? [];
    // A group fails for the test in it, which is told by itself.
    if (type && type !== 'subtestsFailed') failures.push({ file: failure.file, name: failure.name });
    if (type) failure = null;
  };
}

/** Vitest and Jest name each file that failed, and close with a line of files and one of tests. */
function closingReader(runs) {
  const countsIn = text => Object.fromEntries([...text.matchAll(/(\d+) (\w+)/g)].map(([, count, word]) => [word, Number(count)]));
  let failures = [];
  let files = null;

  return text => {
    const [, file, name] = /^\s*FAIL\s+(?:\|[^|]+\|\s+)?(\S+\.[cm]?[jt]sx?)(?:\s+>\s+(.+)|\s+[[(].*)?$/.exec(text) ?? [];
    if (file) failures.push({ file, name: name ?? file });
    const last = failures.at(-1);
    const [, bullet] = /^ {2}● (.+)$/.exec(text) ?? [];
    if (bullet && last && !/^(?:Console|Test suite failed to run)$/.test(bullet)) {
      if (last.name === last.file) last.name = bullet;
      else failures.push({ file: last.file, name: bullet });
    }

    const [, kind, ofFiles] = /^\s*Test (Files|Suites:)\s+(.+)$/.exec(text) ?? [];
    if (kind) files = { runner: kind === 'Files' ? 'vitest' : 'jest', failed: countsIn(ofFiles).failed ?? 0 };
    const [, ofTests] = /^\s*Tests:?\s+(.+)$/.exec(text) ?? [];
    if (!ofTests || !files) return;

    const { passed = 0, failed = 0, skipped = 0, todo = 0 } = countsIn(ofTests);
    // Jest says each failure twice after a long run. A file that never loaded is one of no test, and the count of files has it.
    const told = failures.filter((one, at) => failures.findIndex(other => other.file === one.file && other.name === one.name) === at);
    const everyFile = new Set(told.map(one => one.file)).size >= files.failed;
    const counts = { pass: passed, fail: Math.max(failed, files.failed), skip: skipped + todo };
    runs.push({ runner: files.runner, counts, failures: everyFile ? told : [], closed: true });
    [failures, files] = [[], null];
  };
}

const MISSING = /^(?:[#\s]*(?:[\w.]*error(?: \[\w+\])?: )?|.*\berror TS\d+: )Cannot find (?:package|module|type definition file for) ['"]([^'"]+)['"]/i;
const NOT_FOUND = /(?:^|[\s:])([\w./@+-]+): (?:(?:command )?not found|No such file or directory)$|command not found: (\S+)$/;
const TYPE_ERROR = /\berror TS\d+: /;
const ERROR = /\berror\b|^No test/i;
// What a package manager says of a script it ran, and never of what went wrong in it.
const MANAGERS_OWN = /^(?:[$>] |error: script "|npm (?:error|ERR!)|\s*ELIFECYCLE|error Command failed|info Visit )/;

/** Reads what a run prints, line by line, for what each runner in it counted and which files failed. */
function outputReader() {
  const runs = [];
  const missing = new Set();
  const errors = { typed: [], any: [] };
  let notFound = null;
  let last = null;
  const [bun, node, closing] = [bunReader(runs), nodeReader(runs), closingReader(runs)];

  const line = words => {
    const text = stripVTControlCharacters(words.slice(0, LONGEST_LINE)).trimEnd();
    if (!text) return;
    const gone = MISSING.exec(text)?.[1];
    if (gone) missing.add(gone);
    const command = NOT_FOUND.exec(text);
    if (command) notFound = command[1] ?? command[2];
    if (!MANAGERS_OWN.test(text)) {
      last = text.trim();
      if (TYPE_ERROR.test(text)) errors.typed.push(last);
      else if (ERROR.test(text) && errors.any.length < MOST_NAMED) errors.any.push(last);
    }
    if (bun(text)) return;
    node(text);
    closing(text);
  };

  /**
   * What it all comes to. `told` says that every failure counted was named with its file, and `whole` that every run seen to start was seen to close:
   * a test can end its own runner, which then ends well with the rest never run.
   */
  const end = () => {
    const read = runs.map(({ runner, counts, failures }) => {
      const { pass = 0, fail = failures.length, error = 0, skip = 0, todo = 0 } = counts;
      const failed = Math.max(fail, error);
      // Node counts a test that failed only for one inside it, and names the inner one alone.
      const enough = runner === 'node' ? Math.min(failed, 1) : failed;
      const told = !failed || (failures.length >= enough && failures.every(({ file }) => file));
      const named = failed ? failures.map(({ file, name }) => ({ runner, file, name: clip(name ?? '') })) : [];
      return { pass, failed, skip: skip + todo, told, named };
    });
    return {
      passed: sum(read.map(({ pass }) => pass)),
      failed: sum(read.map(({ failed }) => failed)),
      skipped: sum(read.map(({ skip }) => skip)),
      failures: read.flatMap(({ named }) => named),
      passes: runs.flatMap(({ passes = [] }) => passes.map(clip)),
      told: read.every(({ told }) => told),
      whole: runs.every(({ closed }) => closed),
      runs: runs.length,
      missing: [...missing],
      notFound,
      errors: errors.typed.length ? errors.typed : errors.any,
      last,
    };
  };
  return { line, end };
}

// Only programs still waiting for their first stop request, and the places made for them.
const live = new Set();
const places = new Set();
let exitHook = false;

/** A private pipe also closes on host exit. Never signal from this process. */
function reapAtExit() {
  for (const stop of live) stop('stopped');
  for (const place of places) {
    try {
      rmSync(place, { recursive: true, force: true });
    } catch {
      // The system clears its temp folder too.
    }
  }
}

/**
 * Start only the sandboxed runner, from outside the checkout. The runner owns the program, and the host owns just its pipe.
 * An injected end callback substitutes for cleanup altogether, including when the test host exits.
 */
function runProgram(command, args, { cwd, env, place, endsAt, signal, end }) {
  const reader = outputReader();
  if (signal.aborted) return Promise.resolve({ code: null, cut: 'stopped', read: reader.end() });
  if (process.platform !== 'darwin' || !isolated(place.at, env)) throw Error('Suite isolation is unavailable.');

  return new Promise(resolve => {
    const mode = end === endProgram ? 'guard' : 'observe';
    const child = spawn('/usr/bin/sandbox-exec', ['-p', SIGNAL_BOUNDARY, process.execPath, '--no-env-file', RUNNER, mode, cwd, command, ...args], {
      cwd: place.at, env, detached: true, stdio: ['pipe', 'pipe', 'ignore'],
    });
    // On host exit the runner must still be able to check its private directories when its pipe closes.
    // Leave an active place to the system's temp cleanup in that case. Normal completion always calls leave().
    if (mode === 'guard') places.delete(place.at);
    child.stdin.on('error', () => {}); // The runner may have already closed its pipe.
    live.add(stop);
    if (!exitHook) {
      exitHook = true;
      process.once('exit', reapAtExit);
    }

    let finished = false;
    let cut = null;
    let rest = '';
    const timers = [];
    const onAbort = () => stop('stopped');
    const finish = code => {
      if (finished) return;
      finished = true;
      places.add(place.at);
      live.delete(stop);
      timers.forEach(clearTimeout);
      signal.removeEventListener('abort', onAbort);
      child.stdin.destroy();
      child.stdout.destroy();
      child.unref();
      reader.line(rest);
      resolve({ code: code === 125 ? null : code, cut, read: reader.end() });
    };
    // Whatever still holds its output open by then, or could not be ended, is not waited for.
    const finishSoon = code => timers.push(setTimeout(() => finish(code), GRACE_MS));
    function stop(why) {
      if (!live.delete(stop) || child.exitCode !== null || child.signalCode !== null) return;
      cut = why;
      end(child);
      finishSoon(null);
    }
    signal.addEventListener('abort', onAbort, { once: true });
    timers.push(setTimeout(() => stop('late'), Math.max(0, endsAt - Date.now())));

    child.stdout.setEncoding('utf8').on('data', chunk => {
      const lines = (rest + chunk).split('\n');
      rest = lines.pop().slice(0, LONGEST_LINE);
      lines.forEach(reader.line);
    });
    child.once('error', () => finish(null));
    child.once('exit', code => {
      live.delete(stop);
      if (!cut && !finished) finishSoon(code);
    });
    child.once('close', finish);
  });
}

/** A home and a temp folder for one run, gone once it ends. The path is short, since a socket's has to be. */
function ownPlace() {
  const at = realpathSync(mkdtempSync(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'hobkin-suite-')));
  places.add(at);
  const place = { at, home: join(at, 'home'), temp: join(at, 'tmp') };
  mkdirSync(place.home, { mode: 0o700 });
  mkdirSync(place.temp, { mode: 0o700 });
  return place;
}

async function leave({ at }) {
  await rm(at, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  places.delete(at);
}

/** What a suite's processes are told: the plain words any test is, less what lies in the user's home, with a home and a temp folder of their own. */
function suiteEnv({ home, temp }) {
  const theirs = `${homedir()}/`;
  // The commands on the path stay, wherever they are.
  const stays = ([name, value]) => name === 'PATH' || !`${value}/`.includes(theirs);
  return { ...Object.fromEntries(Object.entries(testEnv()).filter(stays)), CI: '1', HOME: home, TMPDIR: temp };
}

/** The suite's own tree at the commit. What a run that was killed left of it, such as git's lock, costs that tree and not the check. */
async function checkoutAt({ root, slug, repo, commit }) {
  const make = () => withRepository(repo, () => treeAt(root, slug, repo, commit, { name: TREE }));
  const tree = await make().catch(async () => {
    await rm(join(paths(root, slug).trees, TREE), { recursive: true, force: true });
    return make();
  });
  return realPlace(tree);
}

const sameBytes = (one, other) => existsSync(other) && readFileSync(one).equals(readFileSync(other));

/**
 * Links what the user's folder has installed into the tree, for the top and for each package. It answers false when those installs are of another
 * lockfile than the commit's: what a test says of other packages is no word on this commit.
 */
function borrowInstalls(repo, tree, folders) {
  const installed = folders.filter(folder => existsSync(join(repo, folder, 'node_modules')));
  const locks = installed.flatMap(folder => Object.keys(LOCKFILES).map(file => join(folder, file))).filter(file => existsSync(join(tree, file)));
  if (!locks.every(file => sameBytes(join(tree, file), join(repo, file)))) return false;
  for (const folder of installed) linkInstalls(repo, tree, folder);
  return true;
}

const unknown = why => ({ outcome: 'unknown', why });
const notHere = (name, what) => `${name} is not installed here, so Hobkin could not run ${what}.`;
const wasStopped = what => `The run was stopped before ${what} ended.`;
const spell = ms => (ms < 60000 ? `${Math.round(ms / 1000)} seconds` : `${Math.round(ms / 60000)} minutes`);

/** Why a run says nothing of the content it ran on, or null: it was cut short, or a command it needs is not here. */
function whyNoWord({ cut, code, read }, { what, limitMs }) {
  if (cut === 'stopped') return wasStopped(what);
  if (cut === 'late') return `Hobkin stopped ${what} after ${spell(limitMs)}.`;
  if (code === null) return `The system stopped the run before ${what} ended.`;
  return NOT_RUNNABLE.includes(code) && !read.failed ? notHere(read.notFound ?? 'A command it needs', what) : null;
}

const PACKAGE = /^(?:@[\w.~-]+\/)?[a-z0-9~][\w.~-]*(?=\/|$)/i;

/** Why a run that asked for a package the installs here do not have says nothing, or null. A file of the project's own is no such package. */
function whyNotInstalled({ tree, folders, what }, { missing }) {
  const isHere = name => existsSync(join(tree, name))
    || folders.some(folder => [name, join('@types', name)].some(entry => existsSync(join(tree, folder, 'node_modules', entry))));
  const gone = missing.map(name => PACKAGE.exec(name)?.[0]).find(name => name && !isHere(name));
  return gone ? notHere(`The package ${gone}`, what) : null;
}

const runScript = (run, name) => runProgram(run.manager, ['run', name], { ...run, cwd: run.tree });

/** Where a file its runner named is. A runner names it from the folder it ran in, which it does not say, so each package's own is looked in. */
function placesOf({ tree, folders }, file) {
  if (!isAbsolute(file)) return folders.filter(folder => existsSync(join(tree, folder, file))).map(folder => ({ folder, file }));
  const path = relative(tree, file);
  if (path.startsWith('..') || !existsSync(file)) return [];
  const folder = packageOf(tree, path) ?? '';
  return [{ folder, file: relative(join(tree, folder), file) }];
}

/** Runs one test file by itself where it ran before, with the same runner, and with the installs' own commands on the path as in a script. */
function runAlone(run, step, { runner, folder, file }) {
  const commands = withFoldersAbove(folder).map(at => join(run.tree, at, 'node_modules', '.bin'));
  const env = { ...run.env, PATH: [...commands, run.env.PATH].join(delimiter) };
  return runProgram(toolIn(run.tree, runner, folder), aloneArgs(runner, file, step.text), { ...run, env, cwd: join(run.tree, folder) });
}

/** Each file that failed, in every place it can be, with what failed in it, or null when one of them is nowhere in the project. */
function failedFiles(run, failures) {
  const files = new Map();
  for (const failure of failures) {
    const at = placesOf(run, failure.file);
    if (!at.length) return null;
    for (const { folder, file } of at) {
      const path = join(folder, file);
      const known = files.get(path)?.failures ?? [];
      files.set(path, { folder, file, path, runner: failure.runner, failures: [...known, failure] });
    }
  }
  return [...files.values()];
}

/** Whether a file passed in its try alone. Bun tells a failure's file only by where it says it, so what failed has to be among what passes now. */
function passesNow({ code, read }, { failures }) {
  const didPass = ({ file, name }) => name === file || read.passes.includes(name);
  return code === 0 && read.passed > 0 && !read.failed && (!read.passes.length || failures.every(didPass));
}

/** What a script that ended badly says went wrong, as a list: its first errors, else the last thing it said. */
const whatItSaid = ({ errors, last }) => (errors.length ? errors : [last]).filter(Boolean).map(clip);
const namesOf = failures => [...new Set(failures.map(({ name }) => name).filter(Boolean))];

/**
 * Gives each file that failed its one more try, alone. The suite failed when one of them fails again, when they are more than a few, or when what
 * failed has no known file. `tried` holds the files that had their try. It answers `passed` when every file passed, which names them as unsteady.
 */
async function tryAlone(run, step, read, tried) {
  const { passed, failed, skipped, failures } = read;
  const files = read.told ? failedFiles(run, failures) : null;
  const mayTry = files && files.length + tried.length <= MOST_TRIED_ALONE && !files.some(({ path }) => tried.includes(path));
  if (!mayTry) {
    const why = whyNotInstalled(run, read);
    return why ? unknown(why) : { outcome: 'failed', passed, failed, skipped, unsteady: tried, failing: namesOf(failures) };
  }

  const unsteady = [...tried];
  const still = [];
  for (const file of files) {
    const alone = await runAlone(run, step, file);
    if (passesNow(alone, file)) {
      unsteady.push(file.path);
      continue;
    }
    const why = whyNoWord(alone, run) ?? whyNotInstalled(run, alone.read);
    if (why) return unknown(why);
    still.push(...(alone.read.failures.length ? alone.read.failures : file.failures));
  }
  if (still.length) return { outcome: 'failed', passed, failed: still.length, skipped, unsteady, failing: namesOf(still) };
  return { outcome: 'passed', passed: passed + failed, failed: 0, skipped, unsteady };
}

/**
 * Runs one step of the tests, with a second try for what failed. A step whose failure may have kept something from running runs whole again once
 * every file passed alone. Each time round needs a file that had no try yet, so the few that get one end it. `counted` says that a test passed in
 * the steps before: a script that ends badly after that failed, and one that counted nothing yet says nothing.
 */
async function runStep(run, step, { counted, tried }) {
  const ran = await runScript(run, step.name);
  const { code, read } = ran;
  const why = whyNoWord(ran, run);
  if (why) return unknown(why);

  const { passed, failed, skipped } = read;
  if (failed) {
    const again = await tryAlone(run, step, read, tried);
    // Bun's runner and Node's end with 1 for a test that failed. Any other end says that something else went wrong too.
    const triedAll = step.triesAll && read.runs === 1 && read.whole && code === 1;
    return again.outcome !== 'passed' || triedAll ? again : runStep(run, step, { counted, tried: again.unsteady });
  }
  if (code === 0 && read.whole) return { outcome: 'passed', passed, failed, skipped, unsteady: tried };
  const missing = whyNotInstalled(run, read);
  if (missing) return unknown(missing);
  if (read.whole && (passed || counted)) return { outcome: 'failed', passed, failed, skipped, unsteady: tried, failing: whatItSaid(read) };
  return unknown(['The test script ended before its tests were counted', ...read.errors.slice(0, 1)].join(': '));
}

/** The whole test script, step by step, up to the first that does not pass. */
async function runTests(run, { script }) {
  const total = { passed: 0, failed: 0, skipped: 0, unsteady: [] };
  for (const step of stepsOf(run.plan, script)) {
    const said = await runStep(run, step, { counted: total.passed > 0, tried: total.unsteady });
    if (said.outcome === 'unknown') return said;
    for (const kind of ['passed', 'failed', 'skipped']) total[kind] += said[kind];
    total.unsteady = said.unsteady;
    if (said.outcome === 'failed') return { ...said, ...total, failingCount: said.failed || said.failing.length };
  }
  if (total.passed) return { outcome: 'passed', ...total };
  return { ...unknown('The test script ended well but counted no test that passed.'), endedWell: true };
}

async function runTypecheck(run, { script }) {
  const ran = await runScript(run, script);
  const why = whyNoWord(ran, run);
  if (why) return unknown(why);
  if (ran.code === 0) return { outcome: 'passed' };

  const missing = whyNotInstalled(run, ran.read);
  if (missing) return unknown(missing);
  const failing = whatItSaid(ran.read);
  return { outcome: 'failed', failing, failingCount: failing.length };
}

const isTypecheck = ({ check }) => check === 'suite:typecheck';
const whatIs = suite => (isTypecheck(suite) ? 'the type check' : 'the tests');

/** One suite's result, in the one shape a run, the ledger and a check that could not run all answer in. */
const resultOf = ({ check, command }, { at, tree, from, durationMs = null, outcome, ...said }) => ({
  check,
  command,
  outcome,
  passed: said.passed ?? null,
  failed: said.failed ?? null,
  skipped: said.skipped ?? null,
  durationMs,
  from,
  at,
  tree,
  failing: (said.failing ?? []).slice(0, MOST_NAMED),
  failingCount: said.failingCount ?? 0,
  unsteady: said.unsteady ?? [],
  why: said.why ?? null,
  ...(said.endedWell ? { endedWell: true } : {}),
});

const keptPath = (root, slug) => join(paths(root, slug).trees, `${TREE}.json`);
const keptResults = (root, slug) => readJson(keptPath(root, slug), {}).results ?? [];

/** Keeps a result in the project's ledger, for every reader, and with its names and counts beside the tree, so the same answer can be given again. */
function keep({ root, slug, commit, tree, now }, result) {
  if (result.outcome === 'unknown') return;
  const { check, outcome, command, durationMs } = result;
  try {
    recordEvidence(root, slug, { check, tree, outcome, source: 'lane', head: commit, by: BY, command, durationMs }, now);
    const others = keptResults(root, slug).filter(kept => kept.check !== check || kept.tree !== tree);
    atomicJson(keptPath(root, slug), { results: [...others, result].slice(-MOST_KEPT) });
  } catch {
    // Nothing is lost but the saving.
  }
}

/**
 * What is known of one suite for the commit's content, or null when it has to run. Hobkin's own result answers, and where the user said that checks
 * run once, so does any clean checkout's. A pass stands for the content. A failure answers for a day, since its cause may be this machine's.
 */
function knownResult({ root, slug, tree, now }, suite) {
  const { check } = suite;
  const own = keptResults(root, slug).find(kept => kept.check === check && kept.tree === tree);
  const takes = ({ by }) => by === BY || checksMode(root, slug) !== 'again';
  const results = own ? [own] : known(root, slug, { tree, check, clean: true }).results.filter(takes);
  const answer = results.find(({ outcome }) => outcome === 'failed') ?? results[0];
  if (!answer || (answer.outcome === 'failed' && !(now - Date.parse(answer.at) < RETRY_FAILED_MS))) return null;
  return resultOf(suite, { ...answer, from: 'ledger' });
}

/** Every suite's result up to the first failure, each from what is known, else from `run`, or null when one is not known and there is no `run`. */
async function resultsOf(about, run = null) {
  const results = [];
  for (const suite of about.plan.suites) {
    const result = knownResult(about, suite) ?? await run?.(suite);
    if (!result) return null;
    results.push(result);
    if (result.outcome === 'failed') break;
  }
  return results;
}

const numbered = (number, one, many) => `${number.toLocaleString('en-US')} ${number === 1 ? one : many}`;
const together = names => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const sentence = text => (/[.!?]$/.test(text) ? text : `${text}.`);

function failedLine({ failed, failing, failingCount, ...suite }, at) {
  if (isTypecheck(suite)) return sentence([`The type check fails at ${at}`, ...failing.slice(0, 1)].join(': '));
  if (failed === null) return `The tests fail at ${at}.`;
  if (!failed) return sentence([`The test script ends with an error at ${at}`, ...failing.slice(0, 1)].join(': '));
  const more = failingCount > failing.length ? ` and ${failingCount - failing.length} more` : '';
  return `${numbered(failingCount, 'test fails', 'tests fail')} at ${at}${failing.length ? `: ${failing.join(', ')}${more}` : ''}.`;
}

function passedLine(results, unsteady, at) {
  const { passed } = results.find(result => !isTypecheck(result));
  const typed = results.some(isTypecheck);
  const tests = passed === null ? 'The tests' : numbered(passed, 'test', 'tests');
  const pass = passed === 1 && !typed ? 'passes' : 'pass';
  const though = unsteady.length ? `, though ${together(unsteady)} passed only when ${unsteady.length === 1 ? 'it' : 'they'} ran again alone` : '';
  return `${tests}${typed ? ' and the type check' : ''} ${pass} at ${at}${though}.`;
}

/** The answer for one commit, from what each suite said. */
function answerOf({ commit, tree, now, plan }, results) {
  const failure = results.find(({ outcome }) => outcome === 'failed');
  const doubt = results.find(({ outcome }) => outcome === 'unknown');
  const outcome = failure ? 'failed' : doubt || !results.length ? 'unknown' : 'passed';
  const why = outcome === 'unknown' ? sentence(doubt?.why ?? plan.why) : null;
  const unsteady = results.flatMap(result => result.unsteady);
  const found = results.map(({ at }) => Date.parse(at));
  return {
    outcome,
    commit,
    tree,
    at: new Date(found.length ? Math.max(...found) : now).toISOString(),
    suites: results.map(({ check, command, outcome: ended, passed, failed, skipped, durationMs, from }) => ({
      check, command, outcome: ended, passed, failed, skipped, durationMs, from,
    })),
    failing: failure?.failing ?? [],
    failingCount: failure?.failingCount ?? 0,
    unsteady,
    why,
    ...(doubt?.endedWell ? { endedWell: true } : {}),
    line: why ?? (failure ? failedLine(failure, short(commit)) : passedLine(results, unsteady, short(commit))),
  };
}

/** A suite that could not give its word, with why. */
const resultWithout = ({ now, tree }, suite, why) => resultOf(suite, { ...unknown(why), from: 'run', at: new Date(now).toISOString(), tree });
const eachWithout = (about, whyOf) => about.plan.suites.map(suite => resultWithout(about, suite, whyOf(whatIs(suite))));

/** Runs what is not known yet of a commit's suites, in one checkout and one home, and keeps each result. */
async function runSuites(about, signal) {
  if (signal.aborted) return eachWithout(about, wasStopped);
  // The run before this one may have been of the same content.
  const settled = await resultsOf(about);
  if (settled) return settled;

  const { repo, plan, now, limitMs, end } = about;
  let place = null;
  try {
    place = ownPlace();
    const tree = await checkoutAt(about);
    const manifests = await git(tree, 'ls-files', '-z', '--', 'package.json', '*/package.json');
    const folders = manifests.split('\0').filter(Boolean).map(file => file.replace(/\/?package\.json$/, ''));
    if (!borrowInstalls(repo, tree, folders)) return eachWithout(about, () => 'This commit needs other packages than the ones installed here.');

    const env = suiteEnv(place);
    const manager = toolIn(tree, plan.manager);
    return await resultsOf(about, async suite => {
      const what = whatIs(suite);
      if (!canRun(manager, { cwd: tree, path: env.PATH })) return resultWithout(about, suite, notHere(plan.manager, what));
      const started = Date.now();
      const run = { plan, manager, tree, folders, env, place, signal, end, limitMs, endsAt: started + limitMs, what };
      const said = await (isTypecheck(suite) ? runTypecheck : runTests)(run, suite);
      const result = resultOf(suite, { ...said, from: 'run', at: new Date(now).toISOString(), tree: about.tree, durationMs: Date.now() - started });
      keep(about, result);
      return result;
    });
  } catch (error) {
    const said = clip(String(error.stderr || error.message).trim().split('\n', 1)[0]);
    return eachWithout(about, what => `Hobkin could not run ${what} of this commit: ${said}`);
  } finally {
    if (place) await leave(place);
  }
}

// Each run takes a machine's whole attention for minutes, so they take turns, whatever project they are of.
let lastRun = Promise.resolve();
const going = new Map();

/** The run of a commit's suites, under way or next in line. It stops once every caller that wanted it has left. */
function runOf(about) {
  const key = [about.root, about.slug, about.commit].join('\0');
  const shared = going.get(key);
  if (shared) return shared;

  const stop = new AbortController();
  const run = { callers: 0, started: false };
  const forget = () => {
    if (going.get(key) === run) going.delete(key);
  };
  run.leave = () => {
    run.callers -= 1;
    if (run.callers > 0) return;
    forget();
    stop.abort();
  };
  run.results = lastRun.then(() => {
    run.started = true;
    return runSuites(about, stop.signal);
  }).finally(forget);
  lastRun = run.results.catch(() => {});
  going.set(key, run);
  return run;
}

/** What the run says to one caller. One that leaves knows nothing, and the last to leave waits for cleanup or the grace limit. */
function waitFor(run, about, signal) {
  run.callers += 1;
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      run.leave();
      if (run.callers > 0 || !run.started) resolve(eachWithout(about, wasStopped));
    };
    run.results.then(resolve, reject).finally(() => signal?.removeEventListener('abort', onAbort));
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * What the project's own suite and type check say of one commit: `passed`, `failed` or `unknown`, with each suite's counts, the tests that fail and
 * one plain sentence in `line`. What is known already is answered at once. One run goes on at a time in this process, and a second call for the
 * same commit shares it. It never throws for a check that could not run. No `suites` at all means that Hobkin cannot speak for this project, and
 * `why` says so. One that is there and could not run is listed, as unknown, and `endedWell` says of an unknown answer that the test script itself
 * ended well, with no test in it that Hobkin could count. `limitMs` is what each script gets, second tries and all, and `end` is what ends a
 * program cut short, which a test hands in so that it signals nothing.
 */
export async function checkSuites(root, options) {
  const { slug, repo, commit, now = Date.now(), signal = null, limitMs = LIMIT_MS, end = endProgram } = options;
  const head = commitOf(repo, commit);
  const plan = head ? planAt(repo, head) : { suites: [], why: `Commit ${short(commit)} could not be read.`, unread: true };
  const about = { root, slug, repo, commit: head ?? commit, tree: head && treeOf(repo, head), plan, now, limitMs, end };
  if (plan.unread) return answerOf(about, [resultWithout(about, { check: 'suite:test', command: null }, plan.why)]);
  if (plan.why) return answerOf(about, []);

  return answerOf(about, await resultsOf(about) ?? await waitFor(runOf(about), about, signal));
}
