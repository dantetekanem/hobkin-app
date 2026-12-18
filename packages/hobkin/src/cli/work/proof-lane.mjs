import { execFile, spawn as spawnProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync } from 'node:fs';
import { basename, dirname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { postClientNotice } from '../client-notices.mjs';
import { atomicJson } from '../config.mjs';
import { readVersioned } from '../file-version.mjs';
import { newRunId, readRun } from '../proof/record.mjs';
import { hasProof, readCfg } from '../proof/spec.mjs';
import { checksMode, safetyOn } from './build-settings.mjs';
import { assertLandsFirst, mergeItem, whyWorkModeWaits } from './controls.mjs';
import { known, recordEvidence, treeOf } from './evidence.mjs';
import { nameOf } from './names.mjs';
import { lineOf, specName, whyNotVerified } from './proofs.mjs';
import { chosenProjects, isGoal, ownerView, paths, readItems, readJson, readKeptJson, readMode } from './store.mjs';
import { defaultBranch, gitOrNothing, gitWithin, isMerged, mergeCandidate, realPlace } from './tree.mjs';
import { landingTip, readUnmerged, SHIP_KIND } from './unmerged.mjs';
import { defaultPullGh, mergeOwnPull, signedInUser } from './yolo-pulls.mjs';

/**
 * The verified proof lane (_specs/050-tla-proofs). Proof work lands by itself once hobkin's own checks pass on the very commit that lands,
 * whatever YOLO mode's switches, its rates or a project's readiness say, and with no rating asked. The user, 2026-11-29: "this is a bypass
 * authorization for TLA on the whole system", "this goes over yolo", "TLA work (models and proof) tasks, that work and pass, to be automerged".
 *
 * Proof work is a change that holds only TLA+ models and their cfgs under `_specs/tla/`, spec notes under `_specs/`, and test files, with at
 * least one model, cfg or test: since 099-safety-work a change of tests alone is proof work too, so a project that is not ready can pin what
 * it does today and land it. None of it runs in the product, so what can go wrong is a model that does not hold or a test that fails, and those
 * are what hobkin checks itself: it builds the commit that would land (the branch merged into the default branch as it stands now), checks
 * each changed model there with `hobkin proof check` (SANY, TLC with every action fired, and strict TLAPS when the spec has a proof), runs each
 * changed test file there with its package's own runner, Node's or Bun's, and only then moves the default branch to that commit. Where the
 * user said checks run once (098-check-evidence), a test file or a type check a clean checkout already passed for that very content is read
 * from the project's ledger and not run again, and what the lane runs is kept there for the next reader. A change that touches anything
 * else is not proof work and goes the usual way. A change lands in the form it has: a local branch here, as the user's own merge of one does
 * whatever the project's pull request setting, and a change waiting on its pull request on its host, checked at its head, once the host says
 * it may.
 *
 * The lane only adds. It lands new models, notes and tests, and edits to a model, and anything that takes something away waits for the user:
 * a deleted file, words taken out of a spec or a test, a rule taken out of a model's cfg, and a file that is a link or an executable.
 *
 * It also ends work that was checked and then left: a branch whose item is still in the queue lands the same way, as a part of that work,
 * and the item carries on from the default branch for what is left. Like YOLO mode's pass it runs after the owner's survey and only while
 * work mode runs, and `hobkin work proofs land` runs it on the user's word.
 */

const MODEL = /^_specs\/tla\/(?:[\w.-]+\/)*[\w.-]+\.tla$/;
const CONFIG = /^_specs\/tla\/(?:[\w.-]+\/)*[\w.-]+\.cfg$/;
const NOTE = /^_specs\/(?:[\w.-]+\/)*(?:[\w.-]+\.md|proof-coverage\.json)$/;
// One test file of Node's own shape. A helper other tests load could break tests this change never names, so it is not one.
const TEST = /^(?:[\w.-]+\/)*(?:test|tests|__tests__)\/(?:[\w.-]+\/)*[\w.-]+\.(?:test|spec)\.[cm]?[jt]sx?$/;
// Work a run left unfinished, whose checked part lands while the item carries on, and finished work waiting to merge.
const LANDS = ['open', 'doing', 'stuck', 'waiting', 'branch', 'pr'];
const NEXT_PASS = 'hobkin checks it on its next pass';
const NOT_PROOF_WORK = 'it changes more than models, their cfgs, spec notes and tests, so it goes the usual way';
const GIT_TIMEOUT_MS = 120000;
// A test file that takes longer than this is not a conformance check.
const TEST_TIMEOUT_MS = 10 * 60000;
const TYPECHECK_TIMEOUT_MS = 10 * 60000;
const TYPED_TEST = /\.[cm]?tsx?$/;
const MOST_TYPECHECKS_KEPT = 20;
const LONGEST_ERROR = 200;
// A model or a test that failed at a commit fails there again, so it is tried again only once its branch moves, or a day later.
const RETRY_FAILED_MS = 24 * 3600000;
const MOST_LEDGER_SHOWN = 20;
const MOST_NAMED = 5;
const MOST_FAILURES_SAID = 3;
const SHORT_SHA = 7;
// A file as git keeps a plain one: not a link, a submodule or an executable.
const PLAIN_FILE = '100644';

const run = promisify(execFile);
const git = gitWithin(GIT_TIMEOUT_MS);
const mainScript = fileURLToPath(new URL('../main.mjs', import.meta.url));
const ledgerPath = root => join(root, 'work', 'proof-lane.jsonl');
const waitsPath = root => join(root, 'work', 'proof-lane.json');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const short = sha => String(sha).slice(0, SHORT_SHA);
const firstLine = text => String(text ?? '').trim().split('\n', 1)[0].trim();
const cfgOf = spec => spec.replace(/\.tla$/, '.cfg');
const modelName = spec => specName(spec).replace(/\.tla$/, '');
const pathsOf = changed => changed.map(({ path }) => path);

/** What a change holds, read as proof work: the models it changes (a changed cfg changes its model), its tests, and whatever is neither. */
export function proofParts(changed = []) {
  const ofAModel = changed.filter(path => MODEL.test(path) || CONFIG.test(path));
  const models = [...new Set(ofAModel.map(path => path.replace(/\.cfg$/, '.tla')))];
  const tests = changed.filter(path => TEST.test(path));
  const other = changed.filter(path => !MODEL.test(path) && !CONFIG.test(path) && !NOTE.test(path) && !TEST.test(path));
  return { models, tests, other };
}

/**
 * Whether a change is proof work: models, their cfgs, spec notes and tests alone, with at least one model or cfg. With `tests`, where
 * the user turned safety work on, one test is enough too (099-safety-work).
 */
export function isProofWork(changed = [], { tests = false } = {}) {
  const { models, tests: changedTests, other } = proofParts(changed);
  return (models.length > 0 || (tests && changedTests.length > 0)) && other.length === 0;
}

/** Whether a change is proof work on a project: tests alone count only where its safety work is on. */
export const isProofWorkOn = (root, slug, changed = []) => isProofWork(changed, { tests: safetyOn(root, slug) });

// Work status asks for each waiting change's word, so the file is parsed once per version.
const readWaits = root => readKeptJson(waitsPath(root), null)?.changes ?? {};
const waitKey = (slug, branch) => `${slug}:${branch}`;

/** Why the lane's last pass left a branch waiting, or null when no pass has read it at this state. */
export const proofWaits = (root, slug, branch) => readWaits(root)[waitKey(slug, branch)]?.why ?? null;

/** For YOLO mode's own pass and report: the lane's word on a change that is proof work, or null for any other change. */
export function proofWaitOf(root, slug, item, unit = {}) {
  if (!isProofWorkOn(root, slug, unit.paths ?? [])) return null;
  return proofWaits(root, slug, item.branch) ?? NEXT_PASS;
}

const proofLaneLedgerCache = new Map();

function readLedger(root) {
  const file = ledgerPath(root);
  return readVersioned(proofLaneLedgerCache, file, () => {
    if (!existsSync(file)) return [];

    const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    return lines.flatMap(line => {
      try {
        return [JSON.parse(line)];
      } catch {
        // A line cut short by a crash costs that line and nothing else.
        return [];
      }
    });
  }, 32);
}

/** Each branch that holds proof work, with the item whose work it is and what the last survey read of it. One branch is one change. */
function candidatesOn(root, project, units) {
  const seen = new Set();
  return readItems(root, project.slug).flatMap(item => {
    const itsWork = item.branch && item.kind !== SHIP_KIND && LANDS.includes(item.state);
    if (!itsWork || seen.has(item.branch)) return [];

    // An item that waits on its pull request is read as that pull request, and any other as its local branch.
    const asPull = item.state === 'pr';
    const unit = units.find(open => open.branch === item.branch && (open.kind === 'pr') === asPull);
    if (!unit || !isProofWorkOn(root, project.slug, unit.paths ?? [])) return [];

    seen.add(item.branch);
    return [{ project, item, unit }];
  });
}

/** Why a change waits before anything is checked, from what the survey read and what work mode is doing, or null. */
function surveyHold(root, { project, item, unit }, running) {
  if (running.some(job => job.slug === project.slug && job.item === item.id)) return 'an agent is still working on it';
  if (unit.readFailed) return 'the last survey could not read its branch in full, and the next one reads it again';
  if (unit.conflict === true) return 'it conflicts with the default branch';
  if (unit.kind === 'pr' && unit.headHere === false) return 'its pull request\'s head is not in this repository, so hobkin cannot check it there';

  try {
    assertLandsFirst(root, project, item);
  } catch {
    return 'it lands after the layer under it';
  }
  return null;
}

/** What landing `target` changes on `tip`, read from git: each path with how it changes and the kind of file it becomes. */
async function changeAt(repo, tip, target) {
  const listed = await git(repo, '-c', 'core.quotePath=false', 'diff', '--no-renames', '--raw', '--abbrev=40', '-z', tip, target);
  // Each change is two fields: `:<old mode> <new mode> <old blob> <new blob> <status>`, then its path.
  const fields = listed.split('\0').filter(Boolean);
  const changed = [];
  for (let at = 0; at + 1 < fields.length; at += 2) {
    const [, mode, , , status] = fields[at].split(' ');
    changed.push({
      path: fields[at + 1],
      deleted: status === 'D',
      added: status === 'A',
      plain: mode === PLAIN_FILE,
    });
  }
  return changed;
}

/** A file's bytes as a commit has it, or null when it is not there. */
async function blobAt(repo, commit, path) {
  try {
    const { stdout } = await run('git', ['-C', repo, 'show', `${commit}:${path}`], { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 });
    return stdout;
  } catch {
    return null;
  }
}

/** The first line a change takes out of a file whose words no added line still holds, or null when it only adds to it. */
async function takenOut(repo, from, to, path) {
  const diff = await git(repo, 'diff', '--no-color', '-U0', from, to, '--', path);
  const header = sign => sign.repeat(3);
  const linesWith = sign => diff.split('\n')
    .filter(line => line.startsWith(sign) && !line.startsWith(header(sign)))
    .map(line => line.slice(1).trim())
    .filter(Boolean);

  const added = linesWith('+');
  const stillSaid = gone => added.some(line => line.includes(gone));
  return linesWith('-').find(gone => !stillSaid(gone)) ?? null;
}

/** The first rule the change takes out of a cfg that was there before, as the default branch checks it now, or null. */
async function ruleDropped(repo, from, to, path) {
  const [before, after] = await Promise.all([blobAt(repo, from, path), blobAt(repo, to, path)]);
  if (!before || !after) return null;

  const old = readCfg(before.toString('utf8'));
  const next = readCfg(after.toString('utf8'));
  const kept = [...next.invariants, ...next.properties];
  const gone = [...old.invariants, ...old.properties].find(rule => !kept.includes(rule));
  if (gone) return gone;
  return old.checkDeadlock && !next.checkDeadlock ? 'the deadlock check' : null;
}

/**
 * Why a change is not the lane's to land though hobkin could check it, or null: it holds something that is not proof work, or it takes
 * something away. The lane adds models, notes and tests and edits models. What a spec or a test already says, and what a model already
 * checks, is only ever taken out on the user's yes.
 */
async function whyNotTheLanes(repo, from, to, changed, { tests = false } = {}) {
  if (!isProofWork(pathsOf(changed), { tests })) return NOT_PROOF_WORK;

  const gone = changed.find(({ deleted }) => deleted);
  if (gone) return `it deletes ${gone.path}, and a deletion waits for your yes`;

  const odd = changed.find(({ plain }) => !plain);
  if (odd) return `it adds ${odd.path} as a link or an executable file, which waits for your yes`;

  for (const { path } of changed.filter(({ added }) => !added)) {
    if (CONFIG.test(path)) {
      const rule = await ruleDropped(repo, from, to, path);
      if (rule) return `it takes ${rule} out of ${path}, and a rule taken out of a model waits for your yes`;
      continue;
    }
    // A model may be edited, and a JSON note has no lines of its own to keep. A spec's words and a test's lines are only added to.
    const keepsItsWords = !MODEL.test(path) && !path.endsWith('.json');
    if (keepsItsWords && await takenOut(repo, from, to, path)) return `it rewrites ${path}, and words taken out of a spec or a test wait for your yes`;
  }
  return null;
}

/** hobkin's own tree for the lane, detached at `commit` with nothing else in it. No run and no other check works here. */
async function treeAt(root, slug, repo, commit) {
  const tree = join(paths(root, slug).trees, 'proof-lane');
  await gitOrNothing(repo, 'worktree', 'prune');

  if (!existsSync(join(tree, '.git'))) {
    mkdirSync(paths(root, slug).trees, { recursive: true, mode: 0o700 });
    await git(repo, 'worktree', 'add', '--quiet', '--detach', tree, commit);
    return tree;
  }

  await git(tree, 'reset', '--quiet', '--hard');
  // Ignored files go too: the installs linked for a test must not be there when a model is checked on a clean commit.
  await git(tree, 'clean', '-ffdqx');
  await git(tree, 'switch', '--quiet', '--detach', commit);
  return tree;
}

/**
 * `hobkin proof check` on one spec in the lane's tree, as a process of its own, since only that process writes a run (`proof/record.mjs`).
 * It answers the run it recorded, or null when it recorded none.
 */
async function runProofCheck({ root, slug, item, tree, spec, head }, spawn = spawnProcess) {
  const id = newRunId(spec);
  const args = [mainScript, 'proof', 'check', spec, '--project', slug, '--item', item, '--head', head, '--home', root, '--id', id];

  await new Promise(ended => {
    const child = spawn(process.execPath, args, { cwd: tree, stdio: 'ignore' });
    child.on('error', ended);
    child.on('exit', ended);
  });
  return readRun(root, id);
}

/** A folder of the project and each one above it, nearest first, ending at the project's own, which is ''. */
function withFoldersAbove(folder) {
  const parts = folder ? folder.split('/') : [];
  const above = parts.map((_part, index) => parts.slice(0, parts.length - index).join('/'));
  return [...above, ''];
}

/** The folder of the package a file belongs to, as the candidate has it: the nearest one up with a `package.json`, or null. */
function packageOf(tree, path) {
  const folder = dirname(path) === '.' ? '' : dirname(path);
  return withFoldersAbove(folder).find(at => existsSync(join(tree, at, 'package.json'))) ?? null;
}

const runsOnNode = manifest => Object.values(manifest?.scripts ?? {}).some(script => /\bnode\b[^|&;\n]*\s--test\b/.test(String(script)));
// The script of a package that runs Bun's own test runner, its `test` script first, which hobkin uses where no script runs Node's.
function bunScript(manifest) {
  const scripts = Object.entries(manifest?.scripts ?? {}).filter(([, script]) => /\bbun\s+test\b/.test(String(script)));
  return String((scripts.find(([name]) => name === 'test') ?? scripts[0])?.[1] ?? '') || null;
}
// The time that script gives each test, since Bun's own default of five seconds would fail a test the project lets run longer.
const bunTimeout = script => /\s--timeout[=\s]+(\d+)\b/.exec(script)?.[1] ?? null;

// What hobkin gives its own runs says nothing to a project's tests, and a home named there must never be theirs to write. A test runner that
// believes it runs inside another one runs nothing and ends well, so that mark never reaches it either.
const testEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('HOBKIN_') && name !== 'NODE_TEST_CONTEXT'));

/**
 * The installs one folder of the project has, linked into the same folder of the lane's tree, entry by entry. An entry that is a link to one
 * of the project's own packages, as a workspace makes them, points at the tree's copy of that package, so a test runs the code of the commit
 * that would land and never the folder's own. That package's own installs are linked the same way, since its code loads them from there.
 */
function linkInstalls(repo, tree, folder) {
  const installed = join(repo, folder, 'node_modules');
  const linked = join(tree, folder, 'node_modules');
  if (!existsSync(installed) || existsSync(linked)) return;

  const inside = `${realPlace(repo)}${sep}`;
  const link = (from, to) => {
    const real = realPlace(from);
    const ownPackage = lstatSync(from).isSymbolicLink() && real.startsWith(inside) && !real.includes(`${sep}node_modules${sep}`);
    if (!ownPackage) {
      symlinkSync(from, to);
      return;
    }
    const itsFolder = real.slice(inside.length);
    symlinkSync(join(tree, itsFolder), to);
    linkInstalls(repo, tree, itsFolder);
  };

  mkdirSync(linked, { recursive: true });
  for (const entry of readdirSync(installed)) {
    if (!entry.startsWith('@')) {
      link(join(installed, entry), join(linked, entry));
      continue;
    }
    // A scope is a folder of packages, each linked by itself.
    mkdirSync(join(linked, entry));
    for (const scoped of readdirSync(join(installed, entry))) link(join(installed, entry, scoped), join(linked, entry, scoped));
  }
}

/** The tests a failed run names, as Node's TAP reporter prints them (`not ok 1 - name`) or Bun's runner does (`(fail) name [2.00ms]`). */
function failuresIn(output) {
  const named = String(output).split('\n')
    .map(line => /^\s*not ok \d+ - (.+)$/.exec(line)?.[1] ?? /^\(fail\) (.+?)(?: \[[\d.]+m?s\])?$/.exec(line.trim())?.[1])
    .filter(Boolean);
  return [...new Set(named)].slice(0, MOST_FAILURES_SAID).join(', ');
}

/** How many tests a run counted under a word of its closing summary, such as `# pass 3`, or 0 when it gave no such line. */
const counted = (output, word) => Number(new RegExp(`^# ${word} (\\d+)\\s*$`, 'm').exec(String(output))?.[1] ?? 0);
/** The same count as Bun's runner closes with it, such as ` 3 pass`: its last such line, since its summary comes after anything a test says. */
const countedByBun = (output, word) => Number([...String(output).matchAll(new RegExp(`^\\s*(\\d+) ${word}\\s*$`, 'gm'))].at(-1)?.[1] ?? 0);

/**
 * A result the lane ran, kept in the project's ledger under the name every reader asks it by, for the content it ran on (098-check-evidence).
 * The ledger is a saving and never a gate, so a result it cannot keep only means the next reader runs it again.
 */
function keep(root, slug, result) {
  if (!root || !slug || !result.tree || !result.outcome) return;
  try {
    recordEvidence(root, slug, { ...result, source: 'lane', by: 'proof-lane' });
  } catch {
    // Nothing is lost but the saving.
  }
}

/** Whether a clean checkout already passed one of these checks for this content, and the user said a check that passed is not run again. */
function answered({ root, slug, at, mode }, names) {
  if (!at || mode === 'again') return false;
  return known(root, slug, { tree: at, check: names, clean: true }).outcome === 'passed';
}

/** A whole package's check as every reader names it: `suite:<kind>` at the project's top, `suite:<kind>:<folder>` in a package. */
const suiteOf = (kind, folder) => `suite:${kind}${folder ? `:${folder}` : ''}`;

// What each package's own `typecheck` script said at a commit, so several tests of one package cost one check.
const typechecks = new Map();

/**
 * What a package's own `typecheck` script says of the commit in the lane's tree: the first error it names, or null when it passes or the
 * package has no such script. Node runs a TypeScript test with its types stripped, so a test can pass there and still be one the project's
 * own check refuses. The script is the default branch's own, since a change that edits a manifest is not proof work.
 */
async function typecheckError({ ledger, repo, tree, folder, manifest, head }) {
  const script = manifest?.scripts?.typecheck;
  if (typeof script !== 'string' || !script.trim()) return null;
  const name = suiteOf('typecheck', folder);
  if (answered(ledger, [name])) return null;

  const key = `${tree}\0${head}\0${folder}`;
  if (typechecks.has(key)) return typechecks.get(key);
  if (typechecks.size >= MOST_TYPECHECKS_KEPT) typechecks.clear();

  for (const at of withFoldersAbove(folder)) linkInstalls(repo, tree, at);
  const cwd = join(tree, folder);
  // As a package manager runs a script: with the installs' own commands on the path.
  const commands = [join(cwd, 'node_modules', '.bin'), join(tree, 'node_modules', '.bin'), process.env.PATH].join(':');
  const started = Date.now();
  let found = null;
  try {
    await run('/bin/sh', ['-c', script], { cwd, timeout: TYPECHECK_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, env: { ...testEnv(), PATH: commands } });
  } catch (error) {
    const said = String(error.stdout || error.stderr || error.message).split('\n').map(line => line.trim()).filter(Boolean);
    found = (said.find(line => /\berror\b/i.test(line)) ?? said[0] ?? 'it did not end well').slice(0, LONGEST_ERROR);
  }
  const outcome = found ? 'failed' : 'passed';
  keep(ledger.root, ledger.slug, { check: name, tree: ledger.at, outcome, head, command: script, durationMs: Date.now() - started });
  typechecks.set(key, found);
  return found;
}

/**
 * Runs one test file with the runner its package's scripts use: Node's, with the Node the project pins, or Bun's, with the Bun the project
 * pins or the one on the path, and the time per test its script gives. It answers how the file ended, with why it holds the change: `passed`
 * only when the runner's own summary counted a test that passed and none that failed, since a run that ran nothing ends well too, `failed`
 * when a test failed, and no outcome when it ran nothing or could not run at all, which is no result to keep.
 */
async function runWith({ runner, repo, tree, folder, path, bun }) {
  for (const at of withFoldersAbove(folder)) linkInstalls(repo, tree, at);
  const file = folder ? path.slice(folder.length + 1) : path;
  const pinned = join(repo, 'node_modules', '.bin', runner.name);
  const command = runner.name === 'bun' ? bun ?? (existsSync(pinned) ? pinned : 'bun') : existsSync(pinned) ? pinned : 'node';
  const timeout = runner.name === 'bun' ? bunTimeout(runner.script) : null;
  const args = runner.name === 'bun'
    ? ['test', ...(timeout ? ['--timeout', timeout] : []), `./${file}`]
    : ['--test', '--test-reporter=tap', file];
  const shown = [runner.name, ...args].join(' ');
  const started = Date.now();
  try {
    const options = { cwd: join(tree, folder), timeout: TEST_TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024, env: testEnv() };
    const { stdout, stderr } = await run(command, args, options);
    // Bun closes with its summary, on stderr as it stands, and Node's TAP reporter on stdout.
    const said = `${stdout}\n${stderr}`;
    const passCount = runner.name === 'bun' ? countedByBun(said, 'pass') : counted(stdout, 'pass');
    const failCount = runner.name === 'bun'
      ? countedByBun(said, 'fail') + countedByBun(said, 'errors?')
      : counted(stdout, 'fail') + counted(stdout, 'cancelled');
    const skipCount = runner.name === 'bun'
      ? countedByBun(said, 'skip') + countedByBun(said, 'todo')
      : counted(stdout, 'skipped') + counted(stdout, 'todo');
    const durationMs = Date.now() - started;
    if (passCount <= 0) return { why: `its test ${path} ran no test that passed at this commit` };
    if (skipCount > 0) return { why: `its test ${path} skipped or left todo cases at this commit, so every case must pass` };
    if (failCount > 0) return { outcome: 'failed', command: shown, durationMs, why: `its test ${path} fails at this commit` };
    return { outcome: 'passed', command: shown, durationMs };
  } catch (error) {
    if (error.code === 'ENOENT') {
      const missing = runner.name === 'bun' ? 'Bun' : 'Node';
      return { why: `hobkin cannot run its test ${path} itself, since ${missing} is not installed where hobkin runs` };
    }
    const failed = failuresIn(`${error.stdout ?? ''}\n${error.stderr ?? ''}`.trim() || error.message);
    const why = `its test ${path} fails at this commit${failed ? `: ${failed}` : ''}`;
    return { outcome: 'failed', command: shown, durationMs: Date.now() - started, why };
  }
}

/**
 * Runs one changed test file itself, in the lane's tree at the commit that would land, and answers why it holds the change, or null when it
 * passed. hobkin runs only what it knows how to: a test file of a package whose own scripts run Node's test runner or Bun's, with the
 * installs the project's folder already has. A TypeScript test also has to pass its package's own `typecheck` script, when it has one.
 * Anything else is said, and waits for the usual yes. Where the user said a check that passed is not run again, a test file or a type check
 * that a clean checkout already passed for this very content is read from the ledger, and what runs here is kept there (098-check-evidence).
 * `bun` names the Bun to run, for a test of a machine without one.
 */
export async function runTestFile({ root, slug, repo, tree, path, head, bun = null, treeSha = undefined }) {
  const folder = packageOf(tree, path);
  const manifest = folder === null ? null : readJson(join(tree, folder, 'package.json'), null);
  const script = bunScript(manifest);
  const runner = runsOnNode(manifest) ? { name: 'node' } : script ? { name: 'bun', script } : null;
  if (!runner) return `hobkin cannot run its test ${path} itself, since its package runs neither Node's test runner nor Bun's`;

  const at = treeSha !== undefined ? treeSha : (root && slug ? treeOf(repo, head) : null);
  const ledger = { root, slug, at, mode: at ? checksMode(root, slug) : 'again' };
  const name = `test:${path}`;
  // Only the file's own result answers: a whole suite that passed names no file, and can leave a folder out (098).
  if (!answered(ledger, [name])) {
    const ran = await runWith({ runner, repo, tree, folder, path, bun });
    keep(root, slug, { check: name, tree: at, outcome: ran.outcome, head, command: ran.command, durationMs: ran.durationMs });
    if (ran.why) return ran.why;
  }

  if (!TYPED_TEST.test(path)) return null;
  const refused = await typecheckError({ ledger, repo, tree, folder, manifest, head });
  return refused ? `its package's typecheck fails at this commit: ${refused}` : null;
}

/** Each model the candidate changes as it is committed there, or `{ why }` when one has no model or no cfg beside it. */
async function modelsAt(repo, candidate, models) {
  const facts = [];
  for (const spec of models) {
    const [text, cfg] = await Promise.all([blobAt(repo, candidate, spec), blobAt(repo, candidate, cfgOf(spec))]);
    if (!text) return { why: `${specName(spec)} has no model beside its cfg, so TLC cannot check it` };
    if (!cfg) return { why: `${specName(spec)} has no cfg beside it, so TLC cannot check it` };
    facts.push({ spec, specHash: sha256(text), cfgHash: sha256(cfg), proves: hasProof(text.toString('utf8')) });
  }
  return { facts };
}

/** Why hobkin's own run of one model does not verify it at the candidate, or null when it does. */
function whyModelFails(found, { spec, specHash, cfgHash, proves }, candidate) {
  if (!found) return `hobkin's check of ${specName(spec)} did not finish`;
  if (found.outcome === 'holds' && found.specHash !== specHash) return `${specName(spec)} was not checked as committed`;

  const why = whyNotVerified(found, { head: candidate, spec, cfgHash, proves });
  return why ? `${specName(spec)} ${why}` : null;
}

/**
 * Checks everything the candidate changes, in the lane's tree at that commit: each model first, on the clean checkout, then each test. It
 * answers `{ why }` for the first thing that does not pass, with `failed` when a check ran and found it, or the runs and tests that passed.
 */
async function verify({ root, project, item, repo, candidate, changed, check, test }) {
  const { models, tests } = proofParts(pathsOf(changed));
  const committed = await modelsAt(repo, candidate, models);
  if (committed.why) return committed;

  const tree = await treeAt(root, project.slug, repo, candidate);
  const runs = [];
  for (const model of committed.facts) {
    const found = await check({ root, slug: project.slug, item: item.id, tree, spec: model.spec, head: candidate });
    const why = whyModelFails(found, model, candidate);
    if (why) return { why, failed: true };
    runs.push({ spec: model.spec, run: found.id, line: lineOf(found) });
  }

  const treeSha = tests.length && root && project.slug ? treeOf(repo, candidate) : null;
  for (const path of tests) {
    const why = await test({ root, slug: project.slug, repo, tree, path, head: candidate, treeSha });
    if (why) return { why, failed: true };
  }
  return { runs, tests };
}

/** What a proof change is named for: its models, or its tests when it has none. */
const namedFor = ({ models, tests }) => (models.length ? models.map(modelName) : tests.map(path => basename(path)));

function mergeMessage({ item, unit }, parts) {
  return [
    `Merge verified proof: ${namedFor(parts).join(', ')}`,
    '',
    `From ${unit.branch}, for "${item.title}" (${item.id}).`,
    'hobkin checked this commit itself before it landed: each model with SANY and TLC, its proof with strict TLAPS, and each changed test,'
      + ' run on this content here or by a clean checkout.',
  ].join('\n');
}

/** One local branch: the commit that would land is built, checked as it is, and landed, or the change waits with why. */
async function landBranchWork(root, { project, item, unit }, { check, test, now }) {
  const repo = project.path ?? paths(root, project.slug).clone;
  const base = await defaultBranch(repo);
  const tip = await landingTip(repo, base);
  const head = await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${unit.branch}`);
  if (!tip || !head) return { why: 'its branch or the default branch could not be read' };
  if (head !== unit.sha) return { why: 'its branch moved since the last survey, and the next one reads it again' };
  if (await isMerged(repo, head, tip)) return { why: 'the default branch already holds it, and the next survey closes it' };

  const message = mergeMessage({ item, unit }, proofParts(unit.paths));
  const candidate = await mergeCandidate({ repo, tip, head, message }).catch(error => {
    if (error.message === 'conflict') return null;
    throw error;
  });
  if (!candidate) return { why: 'it conflicts with the default branch' };

  const changed = await changeAt(repo, tip, candidate);
  const notOurs = await whyNotTheLanes(repo, tip, candidate, changed, { tests: safetyOn(root, project.slug) });
  if (notOurs) return { why: notOurs };

  const checked = await verify({ root, project, item, repo, candidate, changed, check, test });
  if (checked.why) return checked;

  try {
    const landed = await mergeItem(root, project.slug, item.id, { route: 'proof', head, checked: { tip, target: candidate }, now });
    return { landed: { target: landed.target, part: landed.part === true, ...checked } };
  } catch (error) {
    return { why: firstLine(error.message) };
  }
}

/**
 * A change waiting on its own pull request: its models are checked at its head, or its tests run there when it has no model, and its host,
 * read again, merges it once every check passed.
 */
async function landPullWork(root, { project, item, unit }, { check, test, gh, user, now }) {
  const repo = project.path ?? paths(root, project.slug).clone;
  const base = await defaultBranch(repo);
  const start = await gitOrNothing(repo, 'merge-base', unit.sha, base);
  if (!start) return { why: 'its pull request\'s start on the default branch could not be read' };

  const changed = await changeAt(repo, start, unit.sha);
  const notOurs = await whyNotTheLanes(repo, start, unit.sha, changed, { tests: safetyOn(root, project.slug) });
  if (notOurs) return { why: notOurs };

  // Every changed model and every changed test file is verified at the pull request's head, via clean full-scope ledger receipt or local execution:
  // host CI checks alone are never assumed to cover every changed test file.
  const checked = await verify({ root, project, item, repo, candidate: unit.sha, changed, check, test });
  if (checked.why) return checked;

  // A draft is its run's word that more was to come. Its models passed hobkin's own check, so it is made ready, as the user's own merge
  // order makes one, and its host still has the last word on its checks.
  if (unit.draft) {
    const refused = await gh(['pr', 'ready', unit.url], repo).then(() => null, error => firstLine(error.stderr || error.message));
    if (refused) return { why: `its pull request is a draft, and its host would not make it ready: ${refused}` };
  }

  const row = { slug: project.slug, item: item.id };
  // Where the checks its branch requires cannot be listed, the host's own state is enough here: every check at the commit passed, the
  // host calls it clean, and hobkin checked the change itself. That is no setting of YOLO mode's.
  const merged = await mergeOwnPull(root, { row, item, unit, gh, user, route: 'proof', mayRely: true, now });
  if (!merged) {
    const noted = readItems(root, project.slug).find(({ id }) => id === item.id)?.yoloPull?.why;
    return { why: noted ?? 'its host did not merge its pull request' };
  }
  return { landed: { target: merged.target ?? unit.sha, part: false, pr: unit.url, ...checked } };
}

/** What the last pass found wrong with this very commit, while it is too soon to check it again, or null. */
function knownFailure(known, unit, now) {
  const failedHere = known?.failed && known.head === unit.sha;
  const tooSoon = failedHere && now - Date.parse(known.at) < RETRY_FAILED_MS;
  return tooSoon ? { why: known.why, failed: true, at: known.at } : null;
}

/** What becomes of one change this pass: what landed, or why it waits. It never throws, so one change cannot cost the rest their pass. */
async function passOne(root, change, { known, explicit, running, check, test, gh, user, now }) {
  // The user's own order checks everything again.
  const remembered = explicit ? null : knownFailure(known, change.unit, now);
  if (remembered) return remembered;

  const held = surveyHold(root, change, running);
  if (held) return { why: held };

  const land = change.unit.kind === 'pr' ? landPullWork : landBranchWork;
  try {
    return await land(root, change, { check, test, gh, user, now });
  } catch (error) {
    return { why: `hobkin could not check it: ${firstLine(error.stderr || error.message)}` };
  }
}

function recordLanded(root, entry) {
  mkdirSync(join(root, 'work'), { recursive: true, mode: 0o700 });
  appendFileSync(ledgerPath(root), `${JSON.stringify(entry)}\n`, { mode: 0o600 });
}

/** One line in Chat for what landed on a project in a pass, however many changes that was. */
function tell(root, project, landed, now) {
  const named = landed.slice(0, MOST_NAMED)
    .map(({ runs = [], tests = [] }) => namedFor({ models: runs.map(({ spec }) => spec), tests }).join(', '))
    .join(', ');
  const more = landed.length > MOST_NAMED ? ` and ${landed.length - MOST_NAMED} more` : '';
  const count = landed.length === 1 ? '1 verified proof change' : `${landed.length} verified proof changes`;
  const line = `Landed ${count} on ${nameOf(project)} by itself, each checked by hobkin on the commit that landed: ${named}${more}. Nothing was pushed.`;
  postClientNotice(root, { key: `proof-lane:${project.slug}:${landed.at(-1).target}`, line, tone: 'useful' }, now);
}

/**
 * Lands every proof change that passes hobkin's own checks, one after another, each checked on top of the one before, and answers what merged
 * and what waits with why. It runs after the owner's survey, while work mode runs, and with `explicit` on the user's own word, work mode on
 * or off. `only` names one project. `check` and `test` stand in for the checker and the test runner, `gh` reaches the code host, and
 * `running` is what the owner has going, which it knows before any file says so.
 */
export async function proofPass(root, { now = Date.now(), explicit = false, only = null, check = runProofCheck, test = runTestFile, gh = defaultPullGh, running = ownerView(root).running } = {}) {
  if (!explicit && whyWorkModeWaits(readMode(root), now)) return { merged: [], waiting: [] };

  const surveyed = readUnmerged(root).projects;
  const before = readWaits(root);
  // A pass of one project leaves what the others wait for as it was.
  const ofOtherProjects = ([key]) => Boolean(only) && !key.startsWith(`${only}:`);
  const waits = Object.fromEntries(Object.entries(before).filter(ofOtherProjects));
  const merged = [];
  const waiting = [];
  let signedIn = null;
  const user = () => (signedIn ??= signedInUser(gh));
  const at = new Date(now).toISOString();

  for (const project of chosenProjects(root)) {
    if (isGoal(project) || project.paused || (only && project.slug !== only)) continue;

    const landed = [];
    for (const change of candidatesOn(root, project, surveyed[project.slug]?.open ?? [])) {
      const { item, unit } = change;
      const key = waitKey(project.slug, unit.branch);
      const outcome = await passOne(root, change, { known: before[key], explicit, running, check, test, gh, user, now });
      const facts = { slug: project.slug, item: item.id, title: item.title, branch: unit.branch, head: unit.sha };

      if (!outcome.landed) {
        const failed = outcome.failed ? { failed: true } : {};
        waits[key] = { item: item.id, title: item.title, head: unit.sha, why: outcome.why, at: outcome.at ?? at, ...failed };
        waiting.push({ ...facts, why: outcome.why });
        continue;
      }

      const entry = { at, ...facts, ...outcome.landed };
      recordLanded(root, entry);
      landed.push(entry);
      merged.push(entry);
    }
    if (landed.length) tell(root, project, landed, now);
  }

  atomicJson(waitsPath(root), { at, changes: waits });
  return { merged, waiting };
}

/** What the lane has landed lately, newest first, and each proof change that waits with why, for `hobkin work proofs`. */
export function proofLaneView(root) {
  const surveyed = readUnmerged(root).projects;
  const waitingOn = project => candidatesOn(root, project, surveyed[project.slug]?.open ?? []).map(({ item, unit }) => ({
    project: nameOf(project),
    slug: project.slug,
    item: item.id,
    title: item.title,
    branch: unit.branch,
    head: short(unit.sha),
    why: project.paused ? 'its project is paused' : proofWaits(root, project.slug, unit.branch) ?? NEXT_PASS,
  }));
  const landedRow = ({ at, slug, item, title, target, part, runs = [], tests = [] }) => ({
    at,
    slug,
    item,
    title,
    target: short(target),
    part,
    models: runs.map(({ spec, line }) => `${specName(spec)}: ${line}`),
    tests,
  });

  return {
    waits: whyWorkModeWaits(readMode(root), Date.now()),
    waiting: chosenProjects(root).filter(project => !isGoal(project)).flatMap(waitingOn),
    landed: readLedger(root).slice(-MOST_LEDGER_SHOWN).toReversed().map(landedRow),
  };
}
