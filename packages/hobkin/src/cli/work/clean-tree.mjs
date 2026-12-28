import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { dirname, join, sep } from 'node:path';
import { paths } from './store.mjs';
import { gitOrNothing, gitWithin, realPlace } from './tree.mjs';

/**
 * A clean checkout of one commit, for the tests Hobkin runs itself: the proof lane's changed files (`proof-lane.mjs`) and a project's whole
 * suite (`suite.mjs`). It holds what the commit holds and nothing else, borrows the installs the user's folder already has, and gives a
 * test nothing of Hobkin's own. The user's folder and their repository are only ever read.
 */

const GIT_TIMEOUT_MS = 120000;
// What tools keep for themselves inside an install is no install: linked, a test would write into the user's own.
const CACHES = new Set(['.cache', '.vite', '.vite-temp', '.vitest']);

const git = gitWithin(GIT_TIMEOUT_MS);

/**
 * Hobkin's own copy of the project at `commit`, for one of its checks. No run and no other check works here. It is made anew each time, so nothing
 * the check before did to it is left, and it is a repository of its own, which only borrows the objects of the user's. A linked worktree would
 * share its settings, branches, tags and hooks with their repository: a script that names itself there would sign their next commit, and a hook
 * the commit brings would run with all that Hobkin is told.
 */
export async function treeAt(root, slug, repo, commit, { name = 'proof-lane' } = {}) {
  const { trees } = paths(root, slug);
  const tree = join(trees, name);
  // Hobkin once made it as a worktree of the user's repository, which goes on listing one whose folder is gone.
  const wasLinked = lstatSync(join(tree, '.git'), { throwIfNoEntry: false })?.isFile();
  if (wasLinked) await gitOrNothing(repo, 'worktree', 'remove', '--force', tree);
  await rm(tree, { recursive: true, force: true, maxRetries: 3 });

  const [common, format] = (await git(repo, 'rev-parse', '--path-format=absolute', '--git-common-dir', '--show-object-format')).split('\n');
  mkdirSync(trees, { recursive: true, mode: 0o700 });
  await git(trees, 'init', '--quiet', '--template=', `--object-format=${format}`, tree);
  const own = join(tree, '.git');
  mkdirSync(join(own, 'objects', 'info'), { recursive: true });
  writeFileSync(join(own, 'objects', 'info', 'alternates'), `${join(common, 'objects')}\n`);
  // A clone that was cut short says here where its history ends.
  if (existsSync(join(common, 'shallow'))) copyFileSync(join(common, 'shallow'), join(own, 'shallow'));
  await git(tree, 'config', 'core.hooksPath', '/dev/null');
  await git(tree, 'checkout', '--quiet', '--detach', commit);
  return tree;
}

/** A folder of the project and each one above it, nearest first, ending at the project's own, which is ''. */
export function withFoldersAbove(folder) {
  const parts = folder ? folder.split('/') : [];
  const above = parts.map((_part, index) => parts.slice(0, parts.length - index).join('/'));
  return [...above, ''];
}

/** The folder of the package a file belongs to, as the candidate has it: the nearest one up with a `package.json`, or null. */
export function packageOf(tree, path) {
  const folder = dirname(path) === '.' ? '' : dirname(path);
  return withFoldersAbove(folder).find(at => existsSync(join(tree, at, 'package.json'))) ?? null;
}

export const runsOnNode = manifest => Object.values(manifest?.scripts ?? {}).some(script => /\bnode\b[^|&;\n]*\s--test\b/.test(String(script)));
// The script of a package that runs Bun's own test runner, its `test` script first, which Hobkin uses where no script runs Node's.
export function bunScript(manifest) {
  const scripts = Object.entries(manifest?.scripts ?? {}).filter(([, script]) => /\bbun\s+test\b/.test(String(script)));
  return String((scripts.find(([name]) => name === 'test') ?? scripts[0])?.[1] ?? '') || null;
}
// The time that script gives each test, since Bun's own default of five seconds would fail a test the project lets run longer.
const bunTimeout = script => /\s--timeout[=\s]+(\d+)\b/.exec(script)?.[1] ?? null;

/** What each runner is told to run one test file alone. `script` is the one the project runs its tests with, which gives Bun its time per test. */
const ALONE = {
  bun: (file, script) => ['test', ...(bunTimeout(script) ? ['--timeout', bunTimeout(script)] : []), `./${file}`],
  node: file => ['--test', '--test-reporter=tap', file],
  vitest: file => ['run', file],
  jest: file => ['--runTestsByPath', file],
};
export const aloneArgs = (runner, file, script = null) => ALONE[runner](file, script);

/** The tool of this name a checkout's installs pin, from this folder up, or its bare name, for the one on the path. */
export function toolIn(checkout, name, folder = '') {
  const pinned = withFoldersAbove(folder).map(at => join(checkout, at, 'node_modules', '.bin', name));
  return pinned.find(existsSync) ?? name;
}

// The only names a project's tests are told of the environment Hobkin runs in, each known to be plain. Any other could be a key that spends the
// user's money, a password, or the address of a real database. So what Hobkin gives its own runs stays out too, and so does the mark of a test
// runner: one that believes it runs inside another runs nothing and ends well.
const PLAIN = /^(?:PATH|HOME|TMPDIR|USER|LOGNAME|SHELL|LANG|LANGUAGE|LC_\w+|TZ|TERM|SDKROOT|DEVELOPER_DIR|JAVA_HOME|__CF_USER_TEXT_ENCODING)$/;
export const testEnv = () => Object.fromEntries(Object.entries(process.env).filter(([name]) => PLAIN.test(name)));

/** The entries of a folder of installs, or null for one that cannot be read, such as a link to nothing. */
function entriesOf(folder) {
  try {
    return readdirSync(folder);
  } catch {
    return null;
  }
}

/**
 * The installs one folder of the project has, linked into the same folder of the tree, entry by entry. An entry that is a link to one of the
 * project's own packages, as a workspace makes them, points at the tree's copy of that package, so a test runs the code of the commit that
 * would land and never the folder's own. That package's own installs are linked the same way, since its code loads them from there. So does
 * a command in `.bin` that belongs to one of them.
 */
export function linkInstalls(repo, tree, folder) {
  const installed = join(repo, folder, 'node_modules');
  const linked = join(tree, folder, 'node_modules');
  if (!existsSync(installed) || existsSync(linked)) return;

  const inside = `${realPlace(repo)}${sep}`;
  const link = (from, to) => {
    const isLink = lstatSync(from).isSymbolicLink();
    if (isLink && !existsSync(from)) {
      // It leads nowhere in the user's folder. The commit may hold what it names, so it is linked with the same words.
      symlinkSync(readlinkSync(from), to);
      return;
    }
    const real = realPlace(from);
    const ownPackage = isLink && real.startsWith(inside) && !real.includes(`${sep}node_modules${sep}`);
    if (!ownPackage) {
      symlinkSync(from, to);
      return;
    }
    const its = real.slice(inside.length);
    symlinkSync(join(tree, its), to);
    for (const at of withFoldersAbove(its)) linkInstalls(repo, tree, at);
  };

  mkdirSync(linked, { recursive: true });
  for (const entry of readdirSync(installed)) {
    if (CACHES.has(entry)) continue;
    // A scope is a folder of packages, and `.bin` one of commands, each linked by itself.
    const each = entry.startsWith('@') || entry === '.bin' ? entriesOf(join(installed, entry)) : null;
    if (!each) {
      link(join(installed, entry), join(linked, entry));
      continue;
    }
    mkdirSync(join(linked, entry));
    for (const one of each) link(join(installed, entry, one), join(linked, entry, one));
  }
}
