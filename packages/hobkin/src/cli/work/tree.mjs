import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

export const BRANCH_PREFIX = 'hobkin/';
const GIT_TIMEOUT_MS = 300000;
// An install is not work and a secret must never reach a commit. A name alone would miss a link to an install, and `name/**` the files inside a folder.
const NEVER_KEPT = ['node_modules', '.env*'].flatMap(name => [`:(exclude,glob)**/${name}`, `:(exclude,glob)**/${name}/**`]);

const run = promisify(execFile);
// Disable repository-controlled hooks, fsmonitor, external diff helpers, and ext protocol handlers on all git calls.
const SAFE_GIT_CONFIG = [
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'core.untrackedCache=false',
  '-c', 'diff.external=',
  '-c', 'protocol.ext.allow=never',
];

function safeGitArgs(args) {
  let index = 0;
  while (index < args.length) {
    const arg = args[index];
    if (arg === '-c' || arg === '-C' || arg === '--git-dir' || arg === '--work-tree') {
      index += 2;
      continue;
    }
    if (arg.startsWith('-')) {
      index += 1;
      continue;
    }
    break;
  }
  if (args[index] === 'diff' && !args.includes('--no-ext-diff')) {
    return [...args.slice(0, index + 1), '--no-ext-diff', ...args.slice(index + 1)];
  }
  return args;
}

const isSafeBranch = branch => typeof branch === 'string' && branch.length > 0 && !branch.startsWith('-') && !/[\0\r\n]/.test(branch);

function assertSafeBranch(branch, label = 'Branch name') {
  if (!isSafeBranch(branch)) throw Error(`${label} is invalid: ${String(branch)}`);
  return branch;
}

// A remote that wants a password, or never answers, must not hold a run. Nobody is here to type one, so git fails instead of asking.
const runGit = async (timeout, cwd, args) => (await run('git', ['-C', cwd, ...SAFE_GIT_CONFIG, ...safeGitArgs(args)], {
  maxBuffer: 16 * 1024 * 1024,
  timeout,
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
})).stdout;
export const gitWithin = timeout => async (cwd, ...args) => (await runGit(timeout, cwd, args)).trim();
const git = gitWithin(GIT_TIMEOUT_MS);
// The reads inside `readsNoting` that git failed and that answered as if it had said nothing, so what they answered is not kept.
const failedReads = new AsyncLocalStorage();

/** A read that answers without what git would have said marks it for `readsNoting`. Outside one, it changes nothing. */
export function noteReadFailed() {
  const reads = failedReads.getStore();
  if (reads) reads.failed = true;
}

/** What `read` answers, and whether any git read inside it failed and answered nothing in its place. */
export async function readsNoting(read) {
  const reads = { failed: false };
  const answer = await failedReads.run(reads, read);
  return { answer, failed: reads.failed };
}

export const gitOrNothing = (cwd, ...args) => git(cwd, ...args).catch(() => {
  noteReadFailed();
  return '';
});
const firstLine = error => String(error.stderr || error.message || error).trim().split('\n', 1)[0];
const heldElsewhere = error => /already (used by worktree|checked out)/.test(error.stderr || error.message);
const inProgressMarks = ['MERGE_HEAD', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'BISECT_LOG'];

async function baseRef(repo) {
  const hasOrigin = (await git(repo, 'remote')).split('\n').includes('origin');
  if (hasOrigin) {
    // Losing the network is no reason to stop a run: what was last fetched is already here.
    await gitOrNothing(repo, '-c', 'gc.auto=0', 'fetch', '--quiet', '--', 'origin');
    const head = await gitOrNothing(repo, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD');
    if (isSafeBranch(head)) return head;
  }
  const candidates = hasOrigin ? ['origin/main', 'origin/master'] : ['main', 'master'];
  for (const candidate of candidates) {
    if (await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', candidate)) return candidate;
  }
  return assertSafeBranch(await git(repo, 'rev-parse', '--abbrev-ref', 'HEAD'), 'Default branch');
}

const HOBKIN_IDENTITY = ['-c', 'user.name=Hobkin', '-c', 'user.email=hobkin@localhost'];
const OWN_COMMIT = [...HOBKIN_IDENTITY, 'commit', '--quiet', '--no-verify', '--no-gpg-sign'];

/**
 * A project's folder always has a repository of its own, whatever sits above it. A folder with a `.git` is left as it is. Otherwise git starts
 * one there with no remote, and one commit holds what the folder has, as Hobkin. If git fails, the `.git` made here goes too, so nothing stays.
 */
export async function startRepository(folder, name) {
  if (existsSync(join(folder, '.git'))) return false;
  try {
    await git(folder, 'init', '--quiet');
    await git(folder, 'add', '--all', '--', '.', ...NEVER_KEPT);
    await git(folder, ...OWN_COMMIT, '--allow-empty', '-m', `Start tracking ${name} with Hobkin`);
  } catch (error) {
    rmSync(join(folder, '.git'), { recursive: true, force: true });
    throw Error(`Hobkin could not start a git repository in ${folder}: ${firstLine(error)}`);
  }
  return true;
}

/** Every path that is changed or untracked in a project's own repository, one by one, with a rename's old path too. */
export async function changedPaths(folder) {
  const entries = (await runGit(GIT_TIMEOUT_MS, folder, ['status', '--porcelain', '-z', '--untracked-files=all'])).split('\0').filter(Boolean);
  const changed = [];
  while (entries.length) {
    const entry = entries.shift();
    changed.push(entry.slice(3));
    if (/[RC]/.test(entry.slice(0, 2))) changed.push(entries.shift());
  }
  return changed;
}

/** One commit of exactly these paths, whatever else is staged, as Hobkin. It returns the commit, or nothing when the paths hold no change. */
export async function commitPaths(folder, paths, title, body) {
  if (!paths.length) return null;
  // Two steps of one folder may end together, and git lets one commit at a time hold the index.
  return withRepository(folder, async () => {
    await git(folder, '--literal-pathspecs', 'add', '--all', '--', ...paths);
    const message = ['-m', title, ...(body ? ['-m', body] : [])];
    await git(folder, '--literal-pathspecs', ...OWN_COMMIT, ...message, '--only', '--', ...paths);
    return git(folder, 'rev-parse', 'HEAD');
  });
}

const nothingStaged = tree => git(tree, 'diff', '--cached', '--quiet').then(() => true, () => false);
const keptStamp = () => new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');

/**
 * What an earlier run left uncommitted goes on a side branch of its own, because the reset that follows would take it, and the run's
 * own branch may be a finished local PR. The side branch is Hobkin's, so no hook, signing key or missing identity of the project's
 * gets a say. Any other branch is not ours to branch from. With nothing worth keeping there is no branch and no commit.
 */
const abortMarks = [
  ['rebase', ['rebase-merge', 'rebase-apply']],
  ['merge', ['MERGE_HEAD']],
  ['cherry-pick', ['CHERRY_PICK_HEAD']],
  ['revert', ['REVERT_HEAD']],
];
const allAbortMarkNames = abortMarks.flatMap(([, marks]) => marks);

async function gitPaths(repo, marks) {
  const args = marks.flatMap(mark => ['--git-path', mark]);
  const out = await git(repo, 'rev-parse', ...args);
  return out.split('\n').map(path => resolve(repo, path));
}

async function keepWork(tree) {
  // A tree stopped in one of these refuses to switch, and nothing could ever start here again. Any conflict markers go with it, so none is committed.
  const resolved = await gitPaths(tree, allAbortMarkNames).catch(() => null);
  if (resolved && resolved.length === allAbortMarkNames.length) {
    let offset = 0;
    for (const [stopped, marks] of abortMarks) {
      let active = false;
      for (let i = 0; i < marks.length; i += 1) {
        if (existsSync(resolved[offset + i])) active = true;
      }
      offset += marks.length;
      if (active) await gitOrNothing(tree, stopped, '--abort');
    }
  } else {
    for (const [stopped] of abortMarks) await gitOrNothing(tree, stopped, '--abort');
  }
  const current = await currentBranch(tree);
  if (!current.startsWith(BRANCH_PREFIX) || !await git(tree, 'status', '--porcelain', '--untracked-files=all')) return;
  // The index starts empty because a run may have staged what is never kept. Files the project tracks are its own, whatever they are called.
  await git(tree, 'reset', '--quiet');
  await git(tree, 'add', '--update');
  await git(tree, 'add', '--all', '--', '.', ...NEVER_KEPT);
  if (await nothingStaged(tree)) return;
  await git(tree, 'switch', '--quiet', '-c', `${current}-kept-${keptStamp()}`);
  await git(tree, ...OWN_COMMIT, '-m', 'Work in progress kept by Hobkin');
}

async function readyTree({ repo, tree, branch, resume, base }) {
  if (branch !== undefined && branch !== null) assertSafeBranch(branch);
  assertSafeBranch(base, 'Base branch');
  // A worktree deleted by hand holds its branch until git is told, and nothing else here would tell it now that a healthy tree stays where it is.
  await gitOrNothing(repo, 'worktree', 'prune');
  if (!existsSync(join(tree, '.git'))) {
    mkdirSync(dirname(tree), { recursive: true, mode: 0o700 });
    await git(repo, 'worktree', 'add', '--quiet', '--detach', '--', tree, base);
  }
  if (resume && branch && await currentBranch(tree) === branch) return;

  await keepWork(tree);
  await git(tree, 'reset', '--quiet', '--hard');
  await git(tree, 'clean', '-fdq');
  const kept = resume && branch && await gitOrNothing(tree, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
  if (kept) await git(tree, 'switch', '--quiet', '--', branch);
  else if (branch) await git(tree, 'switch', '--quiet', '-C', branch, '--', base);
  else await git(tree, 'switch', '--quiet', '--detach', '--', base);
}

/**
 * Readies a linked worktree of the user's repository without touching their checkout.
 * With `branch`, the tree moves to it from the latest default branch it can reach; without one it sits detached there.
 * `resume` keeps a branch and its uncommitted work, for an item that was interrupted.
 * The resets here throw away whatever is in `tree`, so it is never the project's own folder. That has its own path below.
 * A tree that cannot be readied would fail the same way every time, so it moves aside for a new one. A failure of that new one is
 * not caught: the run fails and its item goes back in the queue. So does a branch checked out somewhere else, because no new tree could take it either.
 */
export async function prepareTree(request) {
  if (request.branch !== undefined && request.branch !== null) assertSafeBranch(request.branch);
  if (resolve(request.tree) === resolve(request.repo)) throw Error('A tree is never the project\'s own folder.');
  return withRepository(request.repo, () => readiedTree(request));
}

async function readiedTree({ repo, tree, branch, resume = false }) {
  const base = await baseRef(repo);
  const ready = () => readyTree({ repo, tree, branch, resume, base });
  if (existsSync(tree)) {
    try {
      await ready();
      return { base };
    } catch (error) {
      if (heldElsewhere(error)) throw error;
      // It may hold work, so it is never deleted. Git drops its entry as the new tree is made, and any lock left in there goes with it.
      renameSync(tree, `${tree}-moved-${new Date().toISOString().replace(/[:.]/g, '-')}`);
    }
  }
  // A tree made here holds nothing yet. Left behind by a failure, it would be moved aside by every attempt that comes round after this one.
  await ready().catch(async error => {
    await removeTree({ repo, tree });
    throw error;
  });
  return { base };
}

/** Takes a tree back out of the user's repository, so it keeps no entry for a folder that is gone. */
async function removeTree({ repo, tree }) {
  await gitOrNothing(repo, 'worktree', 'remove', '--force', '--', tree);
  await gitOrNothing(repo, 'worktree', 'prune');
}

/**
 * Lets go of the branch a run leaves here, because git refuses to switch to or delete a branch another worktree holds, and that stops
 * the user reviewing a local PR. A `finished` run recorded its outcome, so what it left uncommitted goes on a side branch. Any other run
 * keeps uncommitted work where it is, on its branch, for the next run to resume. Only a linked worktree has a `.git` file, so the
 * project's own folder is never touched.
 */
export async function releaseTree(tree, { finished = false } = {}) {
  if (!statSync(join(tree, '.git'), { throwIfNoEntry: false })?.isFile()) return;
  if (finished) await keepWork(tree);
  else if (await gitOrNothing(tree, 'status', '--porcelain', '--untracked-files=all')) return;
  if (await currentBranch(tree)) await gitOrNothing(tree, 'switch', '--quiet', '--detach');
}

/** Whether git already holds everything in a tree: nothing uncommitted or untracked, nothing stopped half way, and its commit on a branch, here or on a remote. */
async function nothingToLose(tree) {
  // Every untracked file counts, also where the project's own git config hides them from a plain status.
  if (await git(tree, 'status', '--porcelain', '--untracked-files=all')) return false;
  if (await inProgress(tree)) return false;
  const holder = await git(tree, 'for-each-ref', '--count=1', '--contains', 'HEAD', '--format=%(refname)', 'refs/heads', 'refs/remotes');
  return holder !== '';
}

/**
 * Takes a tree away for good once nothing in it could be lost. Ignored files, such as an install, go with it. Something to lose, a question git
 * cannot answer or a refusal from git, such as for a locked tree, leaves it exactly as it is. Only a linked worktree has a `.git` file, so the
 * project's own folder is never taken. Returns whether it went.
 */
export async function retireTree({ repo, tree }) {
  if (!statSync(join(tree, '.git'), { throwIfNoEntry: false })?.isFile()) return false;
  return withRepository(repo, () => retiredTree({ repo, tree }));
}

async function retiredTree({ repo, tree }) {
  try {
    if (!await nothingToLose(tree)) return false;
    await git(repo, 'worktree', 'remove', '--', tree);
    return true;
  } catch {
    return false;
  }
}

export const currentBranch = repo => gitOrNothing(repo, 'branch', '--show-current');

/** Where a checkout keeps its git data: its `.git` folder, or for a worktree, the folder its `.git` file names. */
function gitFolder(repo) {
  const dotGit = join(repo, '.git');
  if (statSync(dotGit).isDirectory()) return dotGit;
  const named = /^gitdir: (.+)$/m.exec(readFileSync(dotGit, 'utf8'));
  return resolve(repo, named[1].trim());
}

// A repository that keeps its refs in reftable leaves this placeholder in its HEAD file, and the real HEAD in the reftable.
const REFTABLE_PLACEHOLDER = '.invalid';

/**
 * The branch a checkout is on, read from the HEAD file git keeps, so a look every second starts no git. Empty on a detached HEAD, as during
 * a rebase, as `git branch --show-current` says. Only a HEAD file kept the way the files backend keeps it is read: a repository with a
 * reftable folder, the reftable placeholder, or anything else asks git.
 */
export async function headBranch(repo) {
  try {
    const folder = gitFolder(repo);
    if (existsSync(join(folder, 'reftable'))) return currentBranch(repo);
    const head = readFileSync(join(folder, 'HEAD'), 'utf8').trim();
    const branch = /^ref: refs\/heads\/(.+)$/.exec(head)?.[1];
    if (branch && branch !== REFTABLE_PLACEHOLDER) return branch;
    if (!branch && /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(head)) return '';
  } catch {
    // Not the top of a checkout, or not one git keeps this way: git itself answers.
  }
  return currentBranch(repo);
}

/** A folder by its real path, the way git names it, so two names for one folder compare as one. A folder that is gone keeps the name it was given. */
export function realPlace(folder) {
  try {
    return realpathSync(folder);
  } catch {
    return folder;
  }
}

const lines = new Map();

/**
 * Git steps on one repository take turns, so two runs of one project never fight over its locks. A line is held only for the git steps, never for a run.
 * Two names for one folder are one line, and a step that throws lets the next go on.
 */
export function withRepository(repo, step) {
  const key = realPlace(repo);
  const turn = (lines.get(key) ?? Promise.resolve()).then(step);
  const tail = turn.catch(() => {}).finally(() => { if (lines.get(key) === tail) lines.delete(key); });
  lines.set(key, tail);
  return turn;
}

/** The branch everything starts from, read from what is already here, with no network. */
export async function knownDefaultBranch(repo) {
  const head = await gitOrNothing(repo, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD');
  if (head) return head.replace(/^origin\//, '');
  for (const candidate of ['main', 'master']) {
    if (await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${candidate}`)) return candidate;
  }
  return '';
}

/** Compare one observed branch head to both known copies of the default. Missing history is not evidence of pending work or a landing. */
export async function branchComparison(repo, branch) {
  if (!isSafeBranch(branch)) return { head: null, base: null, status: 'unknown' };
  const into = await knownDefaultBranch(repo);
  const resolveRef = ref => gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', `${ref}^{commit}`);
  const head = branch && await resolveRef(`refs/heads/${branch}`) || null;
  if (!head || !into) return { head, base: null, status: 'unknown' };
  const [remote, local] = await Promise.all([resolveRef(`refs/remotes/origin/${into}`), resolveRef(`refs/heads/${into}`)]);
  const tips = remote ? [remote] : [];
  // A lagging local default is historical. Its tree can match a new revert that is still pending on the remote.
  if (local && (!remote || (local !== remote && !await isMerged(repo, local, remote)))) tips.push(local);

  const headTree = await gitOrNothing(repo, 'rev-parse', `${head}^{tree}`);
  let base = null;
  for (const tip of tips) {
    const fork = await gitOrNothing(repo, 'merge-base', '--', head, tip);
    if (!fork) continue;
    if (tip === tips[0]) base = fork;
    if (fork === head || (headTree && headTree === await gitOrNothing(repo, 'rev-parse', `${tip}^{tree}`))) {
      return { head, base: fork, status: 'integrated' };
    }
    const own = await gitOrNothing(repo, 'rev-list', '--right-only', '--cherry-mark', `${tip}...${head}`, '--');
    if (!own) continue;
    const commits = own.split('\n').filter(Boolean);
    if (commits.length && commits.every(commit => commit.startsWith('='))) return { head, base: fork, status: 'integrated' };
  }

  if (!base) return { head, base, status: 'unknown' };
  const status = await git(repo, 'diff', '--quiet', '--no-ext-diff', base, head, '--').then(() => 'empty', error => error.code === 1 ? 'pending' : 'unknown');
  return { head, base, status };
}

export async function defaultBranch(repo) {
  return await knownDefaultBranch(repo) || currentBranch(repo);
}

async function inProgress(repo) {
  const paths = await gitPaths(repo, inProgressMarks);
  return paths.some(path => existsSync(path));
}

/**
 * Run once at handoff, not when drawing a row. Inspect only the checkout that holds the proposed branch:
 * a different agent or the user can be editing the destination. No checkout means only the commit can be offered.
 */
export async function reviewBranchGap(repo, branch, head) {
  if (!head || !isSafeBranch(branch)) return 'The review needs a local branch with a committed change. Check the branch and finish the commit first.';
  const ref = `refs/heads/${branch}`;
  try {
    const record = await git(repo, 'for-each-ref', '--format=%(objectname)%00%(worktreepath)%00%(refname)', '--', ref);
    const [tip, holder, name] = record.split('\0');
    if (name !== ref || head !== tip) return 'The branch moved before handoff. Check the latest commit and report it again.';
    if (!holder) return null;
    const [busy, status] = await Promise.all([
      inProgress(holder),
      git(holder, '--no-optional-locks', 'status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--ignore-submodules=none'),
    ]);
    const rows = status.split('\0');
    if (busy || !rows.includes(`# branch.oid ${head}`) || !rows.includes(`# branch.head ${branch}`)) {
      return 'The checkout changed or has a Git operation in progress. Finish it and verify the branch before review.';
    }
    if (rows.some(row => row && !row.startsWith('# '))) {
      return 'The review branch still has uncommitted changes. Commit only this item’s files, rerun its checks on that commit and report again. Leave unrelated edits intact.';
    }
    return null;
  } catch {
    return 'Git could not verify the review checkout. Check its branch and working files before reporting it again.';
  }
}

async function checkFolder(repo, { branch } = {}) {
  const current = await currentBranch(repo);
  if (branch && current === branch) return { refused: null, current, base: null };
  if (!current) return { refused: 'it is not on a branch', current, base: null };
  const base = await defaultBranch(repo);
  if (current !== base) return { refused: `it is on ${current}`, current, base };
  if (await inProgress(repo)) return { refused: 'a merge or rebase is in progress', current, base };
  const refused = await git(repo, 'status', '--porcelain', '--untracked-files=all') ? 'it has uncommitted changes' : null;
  return { refused, current, base };
}

/**
 * Why a run may not work in the project's own folder, or nothing when it may. It is asked as the run starts, because the
 * user may be in that folder at any moment. A folder already on the run's branch is one an earlier run was stopped in.
 */
export async function folderRefusal(repo, { branch } = {}) {
  return (await checkFolder(repo, { branch })).refused;
}

/** Fast-forward only, so the default branch stays the source of truth. Returns why the folder cannot be used, or nothing. */
async function fastForward(repo, base) {
  assertSafeBranch(base, 'Base branch');
  if (!(await git(repo, 'remote')).split('\n').includes('origin')) return null;
  const fetched = await git(repo, '-c', 'gc.auto=0', 'fetch', '--quiet', '--', 'origin').then(() => true, () => false);
  if (!fetched) return `could not fetch ${base}`;
  const upstream = `origin/${base}`;
  if (!await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', upstream)) return null;

  const [ahead, behind] = (await git(repo, 'rev-list', '--left-right', '--count', `${base}...${upstream}`, '--')).split(/\s+/).map(Number);
  if (ahead && behind) return `${base} has diverged from origin`;
  if (ahead) return `${base} has commits not pushed`;
  if (!behind) return null;
  const moved = await git(repo, 'merge', '--quiet', '--ff-only', '--no-overwrite-ignore', '--', upstream).then(() => true, () => false);
  return moved ? null : `could not fast-forward ${base}`;
}

/**
 * Takes the project's own folder for a run: up to date by fast-forward, then on the run's branch, or on the default branch for
 * a look. It holds no reset, clean or force, so nothing here can lose a change. `refused` says why a worktree is needed instead,
 * and anything git cannot do here is such a reason: a folder that cannot be used never stops a run.
 */
export async function enterFolder({ repo, branch }) {
  if (branch !== undefined && branch !== null) assertSafeBranch(branch);
  try {
    const { refused, current, base: checkedBase } = await checkFolder(repo, { branch });
    if (refused) return { refused };
    const base = checkedBase ?? await defaultBranch(repo);
    if (branch && current === branch) return { base };

    const outOfStep = await fastForward(repo, base);
    if (outOfStep) return { refused: outOfStep };
    if (!branch) return { base };
    const exists = await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`);
    await git(repo, 'switch', '--quiet', '--no-overwrite-ignore', ...(exists ? ['--', branch] : ['-c', branch]));
    return { base };
  } catch (error) {
    return { refused: firstLine(error) };
  }
}

/** A branch of markdown alone changes no behaviour, so no review could grade it. */
export async function changesOnlyDocs(repo, base, branch) {
  if (!isSafeBranch(base) || !isSafeBranch(branch)) return false;
  const files = (await gitOrNothing(repo, 'diff', '--name-only', `${base}...${branch}`, '--')).split('\n').filter(Boolean);
  return files.length > 0 && files.every(file => /\.md$/i.test(file));
}

/** Whether the default branch already holds `sha`, for a branch that is gone. */
export const isMerged = (repo, sha, base) => git(repo, 'merge-base', '--is-ancestor', '--', sha, base).then(() => true, () => false);

/** Each checkout of a repository, the project's own and its linked worktrees, as git names its folder, with what git says of it, line by line. */
async function checkoutsOf(repo) {
  const records = (await git(repo, 'worktree', 'list', '--porcelain')).split('\n\n');
  return records.map(record => {
    const [first, ...said] = record.split('\n');
    return { folder: first.replace(/^worktree /, ''), said };
  });
}

const holderOf = (checkouts, base) => checkouts.find(({ said }) => said.includes(`branch refs/heads/${base}`))?.folder ?? null;

/** The folder that has a branch checked out, the project's own or a linked worktree, as git names it, or null when none has. */
export const worktreeOn = async (repo, base) => holderOf(await checkoutsOf(repo), base);

// Where a rebase that stopped names each branch it writes once it ends: the one it is of, and with `--update-refs` those along the way.
const REBASED_BRANCHES = ['rebase-merge/head-name', 'rebase-apply/head-name', 'rebase-merge/update-refs'];

function isRebasing(folder, branch) {
  try {
    const kept = gitFolder(folder);
    const files = REBASED_BRANCHES.map(name => join(kept, name)).filter(file => existsSync(file));
    return files.some(file => readFileSync(file, 'utf8').split('\n').includes(`refs/heads/${branch}`));
  } catch {
    // A checkout that is gone, and a repository with none, has no rebase in it.
    return false;
  }
}

/** One commit that merges `head` into `tip`, on no branch yet and in no folder, even where `head` already holds the tip. A conflict throws. */
export async function mergeCommit({ repo, tip, head, message }) {
  const tree = await git(repo, 'merge-tree', '--write-tree', '--', tip, head).catch(error => {
    if (error.code === 1) throw Error('conflict');
    throw error;
  });
  return git(repo, 'commit-tree', tree.split('\n')[0], '-p', tip, '-p', head, '-m', message);
}

/**
 * The commit that would land `head` on `tip`: the head itself when it already holds the tip, or else their merge, worked out away from any
 * folder and on no branch yet. It can be checked as it is before anything moves (`proof-lane.mjs`), and `landBranch` lands that very commit.
 */
export const mergeCandidate = async ({ repo, tip, head, message }) => (await isMerged(repo, tip, head) ? head : mergeCommit({ repo, tip, head, message }));

/**
 * What would prevent Git from moving a checked-out destination to the proposed tree? Use Git's own
 * two-tree checkout rules, not a blanket ban on dirty repos. No index, ref or working file is written.
 * The alternative keeps *all* edits in place on a new local branch. Never offer to switch another tree.
 */
export async function localEditsPlan(repo, base, tip, head, target, knownHolder) {
  const holder = knownHolder === undefined ? await worktreeOn(repo, base) : knownHolder;
  if (!holder) return null;
  try {
    await git(holder, 'read-tree', '--dry-run', '-m', '-u', 'HEAD', target);
    return null;
  } catch (error) {
    if (!/not uptodate|would be overwritten|would be removed|not up.to.date|would be lost/i.test(error.stderr ?? '')) throw error;
  }
  if (realPlace(holder) !== realPlace(repo) || await inProgress(holder)) {
    throw Error(`Local changes block ${base} in another checkout or an unfinished Git operation. Resolve those edits there, then check again.`);
  }
  const status = await git(holder, '--no-optional-locks', 'status', '--branch', '--porcelain=v2', '-z', '--untracked-files=all');
  const rows = status.split('\0');
  const local = rows[0]?.match(/^# branch\.oid ([0-9a-f]{40,64})$/)?.[1];
  if (!local || !rows.includes(`# branch.head ${base}`) || rows.some(row => row.startsWith('u '))) {
    throw Error('The destination checkout changed or has unresolved conflicts. Check it again.');
  }
  const stem = `local-edits/${local.slice(0, 8)}-before-${head.slice(0, 8)}`;
  const names = new Set((await git(repo, 'for-each-ref', '--format=%(refname:strip=2)', 'refs/heads/local-edits')).split('\n'));
  let branch = stem;
  for (let n = 2; names.has(branch); n++) branch = `${stem}-${n}`;
  // Pin the checkout, destination, candidate and list of affected paths without storing the user's files.
  const key = createHash('sha256').update(JSON.stringify([realPlace(holder), base, local, tip, head, status])).digest('hex');
  return { branch, key };
}

async function keepLocalEdits({ repo, holder, base, head, tip, target, keepEdits }) {
  const plan = await localEditsPlan(repo, base, tip, head, target, holder);
  if (!plan || plan.branch !== keepEdits.branch || plan.key !== keepEdits.key) {
    throw Error('The local edits or branch changed. Check the merge again before keeping the edits.');
  }
  // No start point: stay on the very same commit with the same index and working files. Never stash,
  // stage, reset, force, or repurpose an existing branch. Even a later compare-and-swap failure keeps them.
  await git(holder, 'switch', '--quiet', '--no-track', '--no-overwrite-ignore', '-c', plan.branch);
  if (await currentBranch(holder) !== plan.branch || await worktreeOn(repo, base) || await git(repo, 'rev-parse', `refs/heads/${base}`) !== await git(holder, 'rev-parse', 'HEAD')) {
    throw Error(`The checkout changed after creating ${plan.branch}. Your edits stay in place. Check ${base} before retrying.`);
  }
}

const movedRef = error => /cannot lock ref|but expected|not possible to fast-forward/i.test(`${error.stderr ?? ''} ${error.message ?? ''}`);

/**
 * Lands a branch on the default branch, on the user's word. It works the merge out away from any folder, because the folder may be busy, then
 * moves the default branch forward only. A folder holding that branch moves with it by fast-forward, so git refuses rather than touch uncommitted work.
 * `tip` is where the default branch really stands, and nothing here pushes. `checked` is a commit `mergeCandidate` already made of this branch on
 * this tip, landed as it is, so what was checked is what lands. When no worktree holds `base`, `update-ref` compare-and-swaps against the
 * observed local ref OID so concurrent commits on an unheld default branch are never clobbered. A folder in the middle of a rebase of `base` holds
 * no branch, and the end of that rebase puts `base` where the rebase leaves it, without what landed meanwhile, so nothing lands until then.
 * `mayStart` is asked last, once every read is done and right before the branch moves: when it says no, nothing moves and the answer is null.
 */
export async function landBranch({ repo, base, branch, tip, message, expectedHead = null, expectedBase = null, checked = null, keepEdits = null, mayStart = null }) {
  assertSafeBranch(base, 'Base branch');
  assertSafeBranch(branch);
  const head = await git(repo, 'rev-parse', '--verify', `refs/heads/${branch}`);
  if (expectedHead && head !== expectedHead) throw Error('The branch moved since it was offered, so nothing merged.');
  const localBase = await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${base}`);
  if (expectedBase !== null && localBase !== expectedBase) throw Error(`${base} moved since it was read, so nothing merged.`);
  if (localBase && !await isMerged(repo, localBase, tip)) throw Error(`${base} moved since it was read, so nothing merged.`);
  if (checked && !(await isMerged(repo, tip, checked) && await isMerged(repo, head, checked))) throw Error('The commit that was checked is not this branch on the default branch, so nothing merged.');
  const target = checked ?? await mergeCandidate({ repo, tip, head, message });
  if (localBase && !await isMerged(repo, localBase, target)) throw Error(`${base} moved since it was read, so nothing merged.`);
  const checkouts = await checkoutsOf(repo);
  const holder = holderOf(checkouts, base);
  const rebasing = checkouts.find(({ folder }) => isRebasing(folder, base));
  if (rebasing) throw Error(`${base} is in the middle of a rebase in ${rebasing.folder}, so nothing merged. Finish or abort that rebase first.`);
  if (mayStart && !mayStart()) return null;
  if (keepEdits) {
    if (!expectedHead || !localBase || !holder || checked) throw Error('The local merge changed. Check it again.');
    await keepLocalEdits({ repo, holder, base, head, tip, target, keepEdits });
  }
  try {
    if (holder && !keepEdits) await git(holder, 'merge', '--quiet', '--ff-only', '--no-overwrite-ignore', '--', target);
    else await git(repo, 'update-ref', `refs/heads/${base}`, target, localBase || '0'.repeat(target.length));
  } catch (error) {
    if (keepEdits) throw Error(`Your edits are still in the checkout on ${keepEdits.branch}, but ${base} did not advance. Check the merge again.`);
    if (movedRef(error)) throw Error(`${base} moved since it was read, so nothing merged.`);
    throw error;
  }
  return target;
}

/** Files the default branch tracks and this branch does not, sitting in the folder. Only ignored ones get past a clean status. */
async function inTheWayOf(repo, base) {
  assertSafeBranch(base, 'Base branch');
  const added = await git(repo, 'diff', '--name-only', '-z', '--diff-filter=A', 'HEAD', base, '--');
  return added.split('\0').filter(path => path && existsSync(join(repo, path)));
}

const sameAs = async (repo, base, path) => await git(repo, 'hash-object', '--', path) === await gitOrNothing(repo, 'rev-parse', `${base}:${path}`);

/**
 * Puts the folder back on its default branch, unless someone has changed it since. A file the run stopped tracking, such as a secret,
 * stays in the folder ignored, and git will not write the default branch's copy over it. One that is the same as that copy loses
 * nothing, so it does not hold the folder back. Returns where the user `moved` it, why it `stays` on the run's branch, or nothing.
 */
export async function leaveFolder({ repo, branch, base }) {
  assertSafeBranch(branch);
  assertSafeBranch(base, 'Base branch');
  const current = await currentBranch(repo);
  if (current !== branch) return { moved: current || 'no branch' };
  if (await git(repo, 'status', '--porcelain', '--untracked-files=all')) return { stays: 'it has uncommitted changes' };

  const inTheWay = await inTheWayOf(repo, base);
  const changed = [];
  for (const path of inTheWay) {
    if (!await sameAs(repo, base, path)) changed.push(path);
  }
  if (changed.length) {
    const which = changed.length === 1 ? `${changed[0]}, which is not the same as ${base}'s copy` : `${changed.join(', ')}, which are not the same as ${base}'s copies`;
    return { stays: `going back to ${base} would replace ${which}` };
  }
  try {
    await git(repo, 'switch', '--quiet', ...(inTheWay.length ? ['--overwrite-ignore'] : ['--no-overwrite-ignore']), '--', base);
    return null;
  } catch (error) {
    // Git checks a branch out in one place at a time, so another copy holding the default branch keeps this folder where it is.
    const elsewhere = /already used by worktree at '(.+)'/.exec(error.stderr ?? '')?.[1];
    return { stays: elsewhere ? `${base} is checked out in another copy of it, at ${elsewhere}` : `git would not switch it back to ${base}` };
  }
}
