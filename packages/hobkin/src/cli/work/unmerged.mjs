import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { promisify } from 'node:util';
import lockfile from 'proper-lockfile';
import { codeBranchClass, noteOutcome } from '../autonomy.mjs';
import { atomicJson } from '../config.mjs';
import { retireClosedIssues } from './closed-issues.mjs';
import { readReviewGrades, reviewsFolder } from './grades.mjs';
import { areaOf, isTestPath } from './patterns.mjs';
import { offerRiskChecks } from './risk-check.mjs';
import { readOnce } from './one-read.mjs';
import { modelsAt, sameCodeAs, specsAt } from './proofs.mjs';
import { BRANCH_PREFIX, branchComparison, changesOnlyDocs, currentBranch, knownDefaultBranch, gitOrNothing, gitWithin, isMerged, readsNoting, realPlace } from './tree.mjs';
import { chosenProjects, fileItem, isGoal, paths, readFrozenJson, readItems, readKeptJson, readModeFrozen, readProject, reopenedCompletionHead, runnableStates, updateItem, workloadOf, yoloWorksOn } from './store.mjs';

export const SHIP_KIND = 'pr-fix';
const SHORT_SHA = 7;
const MOST_PRS = 200;
const DAY_MS = 24 * 3600000;
// One survey runs at a time, so a `gh` that never answers would stop every survey after it until Hobkin restarts.
const GH_TIMEOUT_MS = 2 * 60000;
// The line Hobkin's own commits start with, which says who made them and is never what the change is.
const ATTRIBUTION = /^\W*\[?\s*made by hobkin\b/i;

/** A commit's summary as a title: its first line that says something, past the attribution line, blank lines and markup. */
export function commitTitle(message) {
  for (const raw of String(message ?? '').split('\n')) {
    const line = raw.trim().replace(/^#+\s*/, '').replace(/^(\*\*|__)(.*)\1$/, '$2').trim();
    if (!line || ATTRIBUTION.test(line) || line.startsWith('<')) continue;
    return line;
  }
  return '';
}

const PR_FIELDS = 'number,title,url,state,isDraft,createdAt,mergedAt,mergeCommit,additions,deletions,changedFiles,reviewDecision,statusCheckRollup,mergeable,headRefName,headRefOid,baseRefName,baseRefOid';
// A branch proves a merge only for these: a new branch with no commits also counts as merged into the default branch.
export const finishedOnBranch = ['pr', 'branch'];
const closableStates = [...finishedOnBranch, ...runnableStates];
const conflictOf = { CONFLICTING: true, MERGEABLE: false };
// A local-review branch only keeps an old PR, so holding work says nothing about that work having shipped.
const notTheUsers = [BRANCH_PREFIX, 'local-review/'];
const MOST_BRANCHES_CHECKED = 8;
const MOST_COMMITS_BACK = 40;
// Past the 300 changed lines an offer allows, so a list this long gets no offer whatever it names.
const MOST_PATHS = 400;
// What a run left uncommitted, saved beside its own branch. It is that item's, for its next run to use, and no change of its own.
const KEPT_BRANCH = /-kept-\d{8}-\d{6}$/;
// A copy a run saved before rewriting a branch: `-before-`, `-before-rebase-` or `-before-refresh-`, then an id, commit or date.
// Its work is on the branch it copies, or has landed from there, so a backup is no unit and gets no item or fix, and holding work says nothing about where that work went.
const BACKUP_BRANCH = /-before-(?:(?:rebase|refresh)-)?[0-9a-f]{6,40}$/;
// The survey's own items: one for a branch nothing named, and work to get a branch merged.
const SURVEY_KEY = /^(?:branch|ship):/;
const BACKUP_REASON = 'Its branch is only a backup of another branch, so there is no work of its own here.';

const PATCH_CHECK_TIMEOUT_MS = 60000;
// How many branches or PRs a survey reads at a time. On 2026-11-25 one project's 105 branches all at once took 22 s and 306 CPU seconds, most
// of it the system juggling up to 88 git processes, and two at a time 28 s and 48 CPU seconds.
const AT_ONCE = 2;
// Which reading of a branch `readAt` is. A change to what `branchFacts` reads or how raises it, so nothing an older reading saved is kept.
const READ_VERSION = 3;
// A survey asked for while another runs waits up to five minutes, asking again every 200 ms.
const SURVEY_LOCK = { realpath: false, stale: 30000, update: 5000, retries: { retries: 1500, factor: 1, minTimeout: 200, maxTimeout: 200 } };

const run = promisify(execFile);
export const ghWithin = timeout => async (args, cwd) => (await run('gh', args, { cwd, timeout, maxBuffer: 16 * 1024 * 1024 })).stdout;
// A patch check that fails must say so, because an empty answer would read as a branch with nothing left to land.
const gitOrFail = gitWithin(PATCH_CHECK_TIMEOUT_MS);
const defaultGh = ghWithin(GH_TIMEOUT_MS);
const surveyPath = root => join(root, 'work', 'unmerged.json');

export const readUnmerged = root => readOnce(`unmerged:${root}`, () => readKeptJson(surveyPath(root), { at: null, projects: {} }));
export const readUnmergedAt = root => readFrozenJson(surveyPath(root), null)?.at ?? null;

const latest = times => times.filter(Boolean).toSorted().at(-1) ?? null;

// A fix on a branch says nothing about the work there, so only what made the branch counts.
const makersOf = ({ branch }, items) => items.filter(item => item.branch === branch && item.kind !== SHIP_KIND);

/** Only an item says its branch is finished. One still being worked on or given up on waits for no merge, and neither does a branch with no item, such as one a reset forgot. */
const waitsOnMerge = (unit, items) => makersOf(unit, items).some(item => finishedOnBranch.includes(item.state));

/** Branches that have at least one finished non-ship item waiting on a merge. */
function finishedBranchesOf(items) {
  const set = new Set();
  for (const item of items) {
    if (item.branch && item.kind !== SHIP_KIND && finishedOnBranch.includes(item.state)) set.add(item.branch);
  }
  return set;
}

function pendingIn(open, items) {
  if (!open?.length) return [];
  const waiting = finishedBranchesOf(items);
  return open.filter(unit => waiting.has(unit.branch));
}

/** What is finished and waiting for the user's merge on one project, as of the last survey. This only ever reorders work: nothing waits on it. */
export function pendingMerges(root, slug) {
  const open = readUnmerged(root).projects[slug]?.open;
  if (!open?.length) return [];
  return pendingIn(open, readItems(root, slug));
}

/** How much is open, as of the last survey, and how much of that is `pending`, waiting on a merge. Only counts: nothing waits on them. */
export function unmergedNow(root) {
  const { at, projects } = readUnmerged(root);
  const perProject = {};
  const pending = {};
  let open = 0;
  for (const [slug, project] of Object.entries(projects)) {
    perProject[slug] = project.open.length;
    open += project.open.length;
    pending[slug] = project.open.length ? pendingIn(project.open, readItems(root, slug)).length : 0;
  }
  return { at, open, perProject, pending };
}

export function ciState(checks = []) {
  const results = checks.map(check => check.conclusion || check.state || check.status);
  if (!results.length) return 'none';
  if (results.some(result => /FAIL|ERROR|CANCEL|TIMED_OUT/i.test(result))) return 'failing';
  return results.every(result => /SUCCESS|NEUTRAL|SKIPPED/i.test(result)) ? 'passing' : 'pending';
}

const pullUnit = pr => ({
  kind: 'pr',
  branch: pr.headRefName,
  title: pr.title,
  url: pr.url,
  openedAt: pr.createdAt,
  draft: pr.isDraft,
  size: { additions: pr.additions, deletions: pr.deletions, files: pr.changedFiles },
  review: pr.reviewDecision || 'none',
  ci: ciState(pr.statusCheckRollup),
  mergeable: pr.mergeable ?? 'UNKNOWN',
  conflict: conflictOf[pr.mergeable] ?? null,
});

/**
 * A repository with no remote, or a `gh` that is missing or signed out, simply has no PRs to count: its branches still do.
 * Left to itself `gh` lists the PRs of a fork's `upstream`, so it is told which repository to ask.
 */
async function pullRequests(repo, gh) {
  const origin = await gitOrNothing(repo, 'remote', 'get-url', 'origin');
  const hosted = /^(?:https?:\/\/|ssh:\/\/|git:\/\/|[^/\s]+@[^:]+:)/i.test(origin);
  try {
    const list = JSON.parse(await gh(['pr', 'list', ...(origin ? ['--repo', origin] : []), '--state', 'all', '--limit', String(MOST_PRS), '--json', PR_FIELDS], repo));
    return Array.isArray(list)
      ? { pulls: list, unknown: hosted && list.length >= MOST_PRS }
      : { pulls: [], unknown: hosted };
  } catch {
    return { pulls: [], unknown: hosted };
  }
}

function sizeOf(shortstat) {
  const number = word => Number(new RegExp(`(\\d+) ${word}`).exec(shortstat)?.[1] ?? 0);
  return { additions: number('insertion'), deletions: number('deletion'), files: number('file') };
}

/**
 * Hobkin's own branches, and any other branch a finished item names, such as one a session made, so that work is read and pinned to a commit like the rest.
 * Only names a real local branch came back with reach `git branch`, so nothing an item says can pass for an option.
 * A branch is merged once any live copy of the default branch (`targets`, e.g. local default or `origin/<base>`) holds its commit.
 */
async function localBranches(repo, base, named = new Set(), targets = base ? [base] : []) {
  const itemBranches = [...named].filter(name => name !== base && !name.startsWith(BRANCH_PREFIX));
  const refs = await gitOrNothing(repo, 'for-each-ref', '--format=%(refname:short)%09%(committerdate:iso-strict)%09%(objectname)', `refs/heads/${BRANCH_PREFIX}`,
    ...itemBranches.map(name => `refs/heads/${name}`));
  const found = refs.split('\n').filter(Boolean).map(line => line.split('\t'))
    .filter(([name]) => name.startsWith(BRANCH_PREFIX) || itemBranches.includes(name));
  if (!found.length) return [];
  const others = found.map(([name]) => name).filter(name => !name.startsWith(BRANCH_PREFIX));
  const merged = new Set();
  for (const target of targets) {
    if (!target) continue;
    const listed = await gitOrNothing(repo, 'branch', '--merged', target, '--format=%(refname:short)', '--list', `${BRANCH_PREFIX}*`, ...others);
    for (const name of listed.split('\n')) {
      if (name) merged.add(name);
    }
  }
  return found.map(([name, at, sha]) => {
    // With no default branch known, `base` is whatever is checked out, and a branch holding itself proves nothing.
    return { name, at, sha, merged: merged.has(name) && name !== base };
  });
}

/**
 * The commit a branch has to land on, as last fetched, because a survey fetches nothing. A run starts from the remote's default branch, and
 * a checkout or Hobkin's own clone can lag far behind it, so the remote speaks first. A checkout holding what the remote lacks has merges not pushed yet.
 */
export async function landingTip(repo, base) {
  // With no default branch known, `base` is whatever is checked out, and a run's own branch says nothing about another one.
  if (!base || base.startsWith(BRANCH_PREFIX)) return null;
  const tipOf = ref => gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', ref);
  const [local, remote] = await Promise.all([tipOf(`refs/heads/${base}`), tipOf(`refs/remotes/origin/${base}`)]);
  if (local && remote && !await isMerged(repo, local, remote)) return local;
  return remote || local || null;
}

/**
 * The commits on `tip` that carry a branch's own commits as patches, newest first, when the tip already holds every one of them: as work landed
 * through another branch with the same change, a cherry-pick or a group merge leaves it. Empty when the tip holds the branch itself. Null while
 * even one commit is still only the branch's. A merge commit is never matched, so a branch holding one stays its own.
 */
async function samePatchesOn(repo, tip, sha) {
  const own = lines(await gitOrFail(repo, 'rev-list', '--right-only', '--cherry-mark', `${tip}...${sha}`));
  if (own.some(line => !line.startsWith('='))) return null;
  if (!own.length) return [];
  const theirs = lines(await gitOrFail(repo, 'rev-list', '--left-only', '--cherry-mark', `${tip}...${sha}`));
  return theirs.filter(line => line.startsWith('=')).map(line => line.slice(1));
}

// Each answer of `samePatchesOn` by branch, with the two commits it was asked at. It holds until one of them moves, so a survey asks git again only then.
const patchChecks = new Map();

async function landedByPatch(repo, tip, { name, sha }, slot = '') {
  const key = slot ? `${repo}\0${slot}\0${name}` : `${repo}\0${name}`;
  const known = patchChecks.get(key);
  if (known?.tip === tip && known.sha === sha) return known.commits;
  // A check git could not finish answers nothing, and is asked again next time.
  const commits = await samePatchesOn(repo, tip, sha).catch(() => undefined);
  if (commits !== undefined) patchChecks.set(key, { tip, sha, commits });
  return commits ?? null;
}

/**
 * The branches an item waits on whose every commit has landed on any live default copy by patch, though not by ancestry, each with the commits that carry it.
 * Only those can close work, so no other branch costs a check, and one at a time, so many waiting branches never ask git for many checks at once.
 */
async function patchLandings({ repo, targets, branches, settling }) {
  const found = new Map();
  if (!targets.length) return found;
  for (const branch of branches.filter(({ name, merged }) => !merged && settling.has(name) && !BACKUP_BRANCH.test(name))) {
    for (let index = 0; index < targets.length; index++) {
      const commits = await landedByPatch(repo, targets[index], branch, index ? String(index) : '');
      if (commits) {
        found.set(branch.name, commits);
        break;
      }
    }
  }
  return found;
}

async function commitsBehind(repo, tip, name) {
  const count = tip && await gitOrNothing(repo, 'rev-list', '--count', `${name}..${tip}`);
  return count ? Number(count) : null;
}

/**
 * `merge-tree` writes the merge it works out, so its objects go to a folder of our own and the repository is only read. `--quiet` is no answer:
 * it promises to skip only most objects, and git 2.50.1 crashes on it when two branches have two merge bases.
 */
async function conflictsWith(repo, tip, name, objects = null) {
  if (!tip) return null;
  const objectsDir = objects ?? await gitOrNothing(repo, 'rev-parse', '--path-format=absolute', '--git-path', 'objects');
  const scratch = await mkdtemp(join(tmpdir(), 'hobkin-merge-'));
  const env = { ...process.env, GIT_OBJECT_DIRECTORY: scratch, GIT_ALTERNATE_OBJECT_DIRECTORIES: objectsDir };
  try {
    await run('git', ['-C', repo, 'merge-tree', '--write-tree', tip, name], { env, maxBuffer: 16 * 1024 * 1024 });
    return false;
  } catch ({ code, stderr }) {
    // Status 1 alone is no conflict: a name git cannot read exits the same way, and only that one says why.
    return code === 1 && !stderr ? true : null;
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

const lines = text => text.split('\n').filter(Boolean);

/** `work` for each of `list`, AT_ONCE at a time, with the answers in the order of `list`. Once one fails, no more start. */
async function inTurns(list, work) {
  const answers = new Array(list.length);
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < list.length) {
      const index = next++;
      try {
        answers[index] = await work(list[index]);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, list.length) }, worker));
  return answers;
}

/** The copies of the default branch a change can have left: this machine's, and origin's when origin has one. Asked once a project. */
async function defaultCopies(repo, base) {
  const onOrigin = `refs/remotes/origin/${base}`;
  const originHasIt = Boolean(base) && Boolean(await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', onOrigin));
  return originHasIt ? [base, onOrigin] : [base];
}

/**
 * Match Review's intended default: the fetched remote when available, otherwise the local default. A head already
 * integrated has no pending diff. Missing ancestry is not permission to widen the comparison.
 */
async function startOfChange(repo, copies, head) {
  const forked = head ? await gitOrNothing(repo, 'merge-base', head, copies.at(-1)) : '';
  return forked || null;
}

/** What the branch changes, whatever it sits on, so a rebase that changed nothing has the same answer. */
async function changeOf(repo, start, name) {
  const diff = await gitOrNothing(repo, 'diff', '-U0', '--no-color', `${start}...${name}`);
  const changed = lines(diff).filter(line => !/^(@@|index )/.test(line)).join('\n');
  return createHash('sha256').update(changed).digest('hex').slice(0, 16);
}

async function nearestGrade(repo, name, grades) {
  if (!grades.size) return undefined;
  const history = lines(await gitOrNothing(repo, 'rev-list', `--max-count=${MOST_COMMITS_BACK}`, name));
  return history.map(sha => grades.get(sha)).find(Boolean);
}

/**
 * A grade belongs to one commit, or to one whose code the head still has (`sameCode`). One from further back says so, and a rebase that changed
 * nothing keeps what it had. With no change to compare, nothing is kept.
 */
async function safetyOf({ repo, name, sha, change, grades, before, sameCode = [] }) {
  const { modified, ...exact } = [sha, ...sameCode].map(commit => grades.get(commit)).find(grade => grade?.grade) ?? {};
  if (exact.grade) return exact;
  if (before?.safety && change && before.change === change) return before.safety;

  const older = await nearestGrade(repo, name, grades);
  if (!older) return null;
  const { modified: _older, ...grade } = older;
  return { ...grade, stale: true };
}

async function holdersOf(repo, sha) {
  return lines(await gitOrNothing(repo, 'for-each-ref', '--contains', sha, '--format=%(refname:short)%09%(objectname)', 'refs/heads'))
    .map(line => line.split('\t'));
}

// A branch a finished item names is that item's work, read like a Hobkin branch, so it is no place for other work to have landed.
async function usersBranches(repo, base, named = new Set()) {
  const listed = await gitOrNothing(repo, 'for-each-ref', '--sort=-committerdate', '--format=%(refname:short)%09%(objectname)', 'refs/heads');
  const newestFirst = lines(listed).map(line => {
    const [name, sha] = line.split('\t');
    return { name, sha };
  });
  const theirs = newestFirst.filter(({ name }) => name !== base
    && !notTheUsers.some(prefix => name.startsWith(prefix))
    && !BACKUP_BRANCH.test(name)
    && !named.has(name));
  return theirs.slice(0, MOST_BRANCHES_CHECKED);
}

/** Whether `other` holds every commit of `name` as a patch, or undefined when git cannot say. */
async function holdsAllOf(repo, other, name) {
  const answer = await gitOrFail(repo, 'cherry', other, name).catch(() => undefined);
  if (answer === undefined) return undefined;
  const commits = lines(answer);
  return commits.length > 0 && commits.every(line => line.startsWith('-'));
}

/**
 * Where else this work sits. The newest branches of the user's are enough, because work lands on what is being worked on. `kept` is the last
 * survey's unit at this same head: each of its `checked` answers holds while that branch is at the commit it was asked at, and the one that held is its `landedOn`.
 */
async function placesOf({ repo, name, sha, others, kept = null }) {
  const holders = (await holdersOf(repo, sha)).filter(([holder]) => holder !== name);
  // Landing any branch that holds this one brings it along, and this list says which. Which of them are finished layers of a stack is read from it (`stacks.mjs`).
  const heldBy = holders.filter(([, tip]) => tip !== sha).map(([holder]) => holder);
  const merged = others.find(other => holders.some(([holder]) => holder === other.name));
  if (merged) return { heldBy, landedOn: merged.name };

  // One at a time, because a survey already runs one of these for other branches of the project.
  const checked = {};
  let landedOn = null;
  for (const other of others) {
    const askedAtThisHead = kept?.checked?.[other.name] === other.sha;
    const holds = askedAtThisHead ? kept.landedOn === other.name : await holdsAllOf(repo, other.name, name);
    if (holds !== undefined) checked[other.name] = other.sha;
    if (holds) {
      landedOn = other.name;
      break;
    }
  }
  return { heldBy, landedOn, ...(Object.keys(checked).length ? { checked } : {}) };
}

const plainPaths = ['-c', 'core.quotePath=false', 'diff', '--no-renames'];

function fileLine(line) {
  const [added, removed, path] = line.split('\t');
  return { path, lines: (Number(added) || 0) + (Number(removed) || 0) };
}

/** What a change touches, reading only. A rename is a delete and an add here, because a test moved away is a test that no longer runs where it did. */
async function pathsOf(repo, start, name) {
  const range = `${start}...${name}`;
  const files = lines(await gitOrNothing(repo, ...plainPaths, '--numstat', range)).map(fileLine);
  const deleted = lines(await gitOrNothing(repo, ...plainPaths, '--name-only', '--diff-filter=D', range));
  return { area: areaOf(files), paths: files.map(({ path }) => path).slice(0, MOST_PATHS), deletedTests: deleted.filter(isTestPath) };
}

const sizeOfRange = async (repo, start, name) => sizeOf(await gitOrNothing(repo, 'diff', '--shortstat', `${start}...${name}`));

/** What a merge records about the branch it is about to land, because once it lands the two have nothing left to compare. */
export async function changeFacts(repo, base, name) {
  const head = await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${name}`);
  const start = await startOfChange(repo, await defaultCopies(repo, base), head);
  const { area } = await pathsOf(repo, start, name);
  return { area, size: await sizeOfRange(repo, start, name) };
}

/** What git says of a branch. What it holds is measured from where it left its default branch. How far behind it is, and whether it conflicts, from where it lands. */
async function branchFacts({ repo, copies, tip, name, sha, objectsDir }) {
  const start = await startOfChange(repo, copies, sha);
  const touched = await pathsOf(repo, start, sha);
  // The TLA+ models at its head that cover what it touches, whose runs at that head speak for it (`proofs.mjs`).
  const models = await modelsAt(repo, sha, touched.paths);
  // The commits whose code this head still has, since only models changed after them, so a review of one still counts.
  const sameCode = await sameCodeAs(repo, start, name);
  return {
    title: commitTitle(await gitOrNothing(repo, 'log', '-1', '--format=%B', name)),
    size: await sizeOfRange(repo, start, name),
    ...touched,
    diffBase: start && touched.paths.length ? start : null,
    ...(models.length ? { models } : {}),
    ...(sameCode.length ? { sameCode } : {}),
    behind: await commitsBehind(repo, tip, sha),
    // Not knowing is an answer, so nothing here can cost a project its survey.
    conflict: await conflictsWith(repo, tip, name, tip ? await objectsDir() : null).catch(() => null),
    onlyDocs: await changesOnlyDocs(repo, start, name),
    change: await changeOf(repo, start, name),
  };
}

/** The facts of `branchFacts` as the last survey wrote them, with a conflict git could not answer then asked again. */
async function factsKept(repo, tip, name, kept, objectsDir) {
  const { title, size, area, paths, deletedTests, models, sameCode, behind, conflict, onlyDocs, change, diffBase } = kept;
  return {
    title,
    size,
    diffBase,
    area,
    paths,
    deletedTests,
    ...(models ? { models } : {}),
    ...(sameCode ? { sameCode } : {}),
    behind,
    conflict: conflict ?? await conflictsWith(repo, tip, name, tip ? await objectsDir() : null).catch(() => null),
    onlyDocs,
    change,
  };
}

/** `branchFacts`, marked `readFailed` when git failed one of its reads, so the next survey reads the branch again rather than keep a wrong answer. */
async function freshFacts(read) {
  const { answer, failed } = await readsNoting(() => branchFacts(read));
  return failed ? { ...answer, readFailed: true } : answer;
}

async function sameTree(repo, head, tip) {
  if (!head || !tip) return false;
  const [headTree, tipTree] = lines(await gitOrNothing(repo, 'rev-parse', `${head}^{tree}`, `${tip}^{tree}`));
  return Boolean(headTree && headTree === tipTree);
}

async function branchUnit({ repo, copies, tip, branch: { name, at, sha }, grades, others, previousByBranch, sameDefaults, pullsUnknown, objectsDir }) {
  const before = previousByBranch.get(name);
  const kept = before?.kind === 'branch' && before.sha === sha ? before : null;
  // With the branch at the same head, read in full last time, and the default branch where it was (`sameDefaults`), what git said of it still holds.
  const readBefore = Boolean(kept) && !kept.readFailed && sameDefaults;
  const { title, ...facts } = readBefore ? await factsKept(repo, tip, name, kept, objectsDir) : await freshFacts({ repo, copies, tip, name, sha, objectsDir });

  return {
    kind: 'branch',
    branch: name,
    sha,
    title,
    openedAt: new Date(at).toISOString(),
    ...facts,
    homeActionable: Boolean(facts.diffBase) && !await sameTree(repo, sha, tip),
    ...(pullsUnknown ? { pullsUnknown: true } : {}),
    safety: await safetyOf({ repo, name, sha, change: facts.change, grades, before, sameCode: facts.sameCode ?? [] }),
    ...await placesOf({ repo, name, sha, others, kept }),
  };
}

/**
 * A PR merges on its host at the head the host reports, so that commit is the one graded, the way a branch is. A head this repository does not have
 * can still match a review of it, but there is nothing to compare with an older grade or to stack, so it gets no more than that. A PR ships on its
 * host, so a local branch of the user's that holds its head, such as one preparing a release on top of it, is not where it went.
 */
async function pullHead({ repo, start, pr, grades, previousByBranch, headHere }) {
  const sha = pr.headRefOid ?? null;
  if (!sha) return { sha, safety: null };
  const here = headHere !== undefined ? headHere : Boolean(await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', `${sha}^{commit}`));
  const change = here && start ? await changeOf(repo, start, sha) : null;
  const before = previousByBranch.get(pr.headRefName);
  return {
    sha,
    change,
    safety: await safetyOf({ repo, name: sha, sha, change, grades, before }),
    ...(here ? await placesOf({ repo, name: pr.headRefName, sha, others: [] }) : {}),
  };
}

/** Branches open last time that any live default copy holds now. Only the last survey knows them once a merged branch is deleted. */
async function mergedHere({ repo, targets, units, previous, mergedShas = null }) {
  if (!targets.length) return [];
  const stillOpen = new Set(units.map(unit => unit.branch));
  const gone = (previous.open ?? []).filter(unit => unit.kind === 'branch' && unit.sha && !stillOpen.has(unit.branch));
  const landed = await inTurns(gone, async unit => {
    if (mergedShas?.get(unit.branch) === unit.sha) return true;
    for (const target of targets) {
      if (await isMerged(repo, unit.sha, target)) return true;
    }
    return false;
  });
  return gone.filter((_unit, index) => landed[index]).map(unit => unit.branch);
}

/** Every tree in the project's trees folder that git still counts as one, whoever made it. */
async function treesHeld(repo, trees) {
  const inside = `worktree ${realPlace(trees)}${sep}`;
  const listed = (await gitOrNothing(repo, 'worktree', 'list', '--porcelain')).split('\n');
  return listed.filter(line => line.startsWith(inside)).length;
}

function indexUnitsByBranch(units = []) {
  const map = new Map();
  for (const unit of units) {
    if (!map.has(unit.branch)) map.set(unit.branch, unit);
  }
  return map;
}

/** Read-only `git` and `gh`, and no model. A PR and its branch are one piece of work, and so is a worktree holding that branch. */
async function surveyProject({ repo, trees, previous = {}, now, gh, grades, finished, adoptedPulls, settling }) {
  // `gitOrNothing` hears a missing folder as an empty repository, which would pass for a project with nothing open.
  if (!await gitOrNothing(repo, 'rev-parse', '--git-dir')) throw Error(`Cannot read ${repo}.`);
  const knownBase = await knownDefaultBranch(repo);
  const base = knownBase || await currentBranch(repo);
  let localRef = '';
  let remoteRef = '';
  if (base) {
    const localRefName = `refs/heads/${base}`;
    const remoteRefName = `refs/remotes/origin/${base}`;
    for (const line of lines(await gitOrNothing(repo, 'for-each-ref', '--format=%(refname)%09%(objectname)', localRefName, remoteRefName))) {
      const [refName, sha] = line.split('\t');
      if (refName === localRefName) localRef = sha;
      else if (refName === remoteRefName) remoteRef = sha;
    }
  }
  let tip = null;
  let defaultTips = [];
  if (base && !base.startsWith(BRANCH_PREFIX)) {
    if (localRef && remoteRef && localRef !== remoteRef) {
      if (await isMerged(repo, localRef, remoteRef)) {
        tip = remoteRef;
        defaultTips = [remoteRef];
      } else {
        tip = localRef;
        defaultTips = [localRef, remoteRef];
      }
    } else {
      tip = remoteRef || localRef || null;
      if (tip) defaultTips = [tip];
    }
  }
  const copies = base && remoteRef
    ? (localRef ? [base, `refs/remotes/origin/${base}`] : [`refs/remotes/origin/${base}`])
    : [base];
  const copyShas = localRef || remoteRef
    ? [localRef, remoteRef].filter(Boolean)
    : lines(await gitOrNothing(repo, 'rev-parse', ...copies));
  const previousByBranch = indexUnitsByBranch(previous.open);
  let objectsPromise = null;
  const objectsDir = () => (objectsPromise ??= gitOrNothing(repo, 'rev-parse', '--path-format=absolute', '--git-path', 'objects'));

  const listed = await localBranches(repo, base, finished, defaultTips);
  const mergedShas = new Map(listed.filter(branch => branch.merged).map(branch => [branch.name, branch.sha]));
  // A branch whose change landed by another commit has landed as surely as one merged, so it is no open work either.
  const samePatch = await patchLandings({ repo, targets: defaultTips, branches: listed, settling });
  const branches = listed.map(branch => (samePatch.has(branch.name) ? { ...branch, merged: true } : branch));
  const { pulls, unknown: pullsUnknown } = await pullRequests(repo, gh);
  // Count Hobkin heads and explicitly adopted branches whose recorded PR matches the host's URL and head name.
  const ownPulls = pulls.filter(pr => pr.headRefName?.startsWith(BRANCH_PREFIX)
    || adoptedPulls.some(item => item.branch === pr.headRefName && item.pr === pr.url));
  // A closed PR leaves its branch as the record of the work, so only an open or merged one speaks for that branch.
  const withPull = new Set(ownPulls.filter(pr => pr.state !== 'CLOSED').map(pr => pr.headRefName));
  const bare = branches.filter(branch => !branch.merged && !withPull.has(branch.name) && !BACKUP_BRANCH.test(branch.name));
  const others = await usersBranches(repo, base, finished);
  // Where the default branch was when its branches were read, so the next survey reads again only a branch that moved, or all of them once this does.
  const readAt = { version: READ_VERSION, tip, copies: copyShas };
  const sameDefaults = JSON.stringify(previous.readAt) === JSON.stringify(readAt);
  const units = await inTurns(bare, branch => branchUnit({ repo, copies, tip, branch, grades, others, previousByBranch, sameDefaults, pullsUnknown, objectsDir }));
  const landed = await mergedHere({ repo, targets: defaultTips, units, previous, mergedShas });
  // Git keeps no date for a local merge, so one seen now is dated now.
  const merges = [previous.lastMergeAt, landed.length ? new Date(now).toISOString() : null, ...ownPulls.map(pr => pr.mergedAt)];
  // A PR's head is known locally when a run made it, and a merge from elsewhere leaves nothing else to tell what it touched. What it touches is
  // read at the head its host merges, never at a local branch of the same name, which can point elsewhere. A head not here is fetched by nobody,
  // and the unit says so (`headHere`). With no head from its host, the branch is all there is to record, and nothing lands on it unread.
  // A local, unpushed merge does not settle a PR. Use its host base or a newer fetched copy of that base.
  const needsReview = async (pr, head, headHere) => {
    if (!headHere || !pr.url || !/^[0-9a-f]{40}$/.test(pr.baseRefOid)) return false;
    const hostBase = await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', `${pr.baseRefOid}^{commit}`);
    if (!hostBase) return false;
    const fetched = pr.baseRefName === base && remoteRef;
    const target = fetched && await isMerged(repo, hostBase, fetched) ? fetched : hostBase;
    if (await sameTree(repo, head, target)) return false;
    return !await landedByPatch(repo, target, { name: `pr:${pr.url}`, sha: head });
  };
  const surveyPull = async pr => {
    const head = pr.headRefOid ?? null;
    const headHere = Boolean(head) && Boolean(await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', `${head}^{commit}`));
    const start = headHere && /^[0-9a-f]{40}$/.test(pr.baseRefOid) ? await gitOrNothing(repo, 'merge-base', head, pr.baseRefOid) : null;
    const read = start ? await pathsOf(repo, start, head) : {};
    return {
      ...pullUnit(pr),
      ...read,
      diffBase: read.paths?.length ? start : null,
      headHere,
      homeActionable: await needsReview(pr, head, headHere),
      ...(headHere ? { models: await modelsAt(repo, head, read.paths) } : {}),
      ...await pullHead({ repo, start, pr, grades, previousByBranch, headHere }),
    };
  };
  const openPulls = await inTurns(ownPulls.filter(pr => pr.state === 'OPEN'), surveyPull);
  // The TLA+ models on the default branch with the files each models, which its readiness and the weekly recheck read.
  const specs = (await specsAt(repo, tip)).map(({ spec, sha256, models }) => ({ spec, sha256, models }));
  return {
    survey: {
      open: [...openPulls, ...units.map(unit => knownBase ? unit : { ...unit, diffBase: null })],
      lastMergeAt: latest(merges),
      trees: await treesHeld(repo, trees),
      readAt,
      ...(specs.length ? { models: { head: tip, specs } } : {}),
    },
    pulls,
    held: new Set([...branches.filter(branch => branch.merged).map(branch => branch.name), ...landed]),
    tips: new Map(branches.map(branch => [branch.name, branch.sha])),
    samePatch,
    before: previous.open ?? [],
    beforeByBranch: previousByBranch,
    base,
    tip,
  };
}

/** The PR that speaks for an item. The one it names settles it by merging. Otherwise an open PR on its head outranks the rest there, and merged beats closed. */
function pullOf(item, pulls) {
  const own = pulls.find(pr => pr.url === item.pr);
  if (own?.state === 'MERGED') return own;
  const heads = [item.branch, own?.headRefName].filter(Boolean);
  const inState = state => pulls.find(pr => pr.state === state && heads.includes(pr.headRefName));
  return inState('OPEN') ?? inState('MERGED') ?? own ?? inState('CLOSED');
}

// A fix is filed for a branch with commits of its own, so that branch landing proves the merge, and no run should go on work that already landed.
const branchProvesMerge = item => finishedOnBranch.includes(item.state) || item.kind === SHIP_KIND;

const pullSize = ({ additions, deletions, changedFiles }) => ({ additions, deletions, files: changedFiles });

/** The record of a change `facts` says landed, one way or another. `size` is what git counted, and `area` is null when nothing read the branch before it went. */
export const landedRecord = (item, { safety = null, ...facts }) => ({
  ...facts,
  safety: safety && { grade: safety.grade, rating: safety.rating, stale: Boolean(safety.stale) },
  quality: item.quality ? { rating: item.quality.rating } : null,
});

/**
 * What carried a change that landed by patch (`samePatch`), for the issue it closes to name. The first of those commits that heads other work's
 * branch names that work, and the merge that work landed as. With none, it is the newest of those commits.
 */
function sameChangeOf(item, { samePatch, tips, before }, items) {
  const commits = samePatch?.get(item.branch);
  if (!commits?.length) return null;
  const heads = [...tips, ...before.map(unit => [unit.branch, unit.sha])].filter(([branch]) => branch !== item.branch);
  for (const commit of commits) {
    const other = heads.filter(([, sha]) => sha === commit).flatMap(([branch]) => makersOf({ branch }, items)).find(maker => maker.id !== item.id);
    if (other) return { sha: other.landed?.sha ?? commit, sameChange: { commit, item: other.id } };
  }
  return { sha: commits[0], sameChange: { commit: commits[0], item: null } };
}

/** A merge on the remote, so all Hobkin can say of it is what its host and the last survey know. A fix on a branch is no change of its own. */
function landedElsewhere(item, pull, found, at, items) {
  if (item.kind === SHIP_KIND) return {};
  const { tips, before, beforeByBranch } = found;
  const branch = pull?.headRefName ?? item.branch;
  const unit = beforeByBranch ? beforeByBranch.get(branch) : before.find(known => known.branch === branch);
  const same = pull?.state === 'MERGED' ? null : sameChangeOf(item, found, items);
  const landed = landedRecord(item, {
    sha: pull?.mergeCommit?.oid ?? same?.sha ?? tips.get(branch) ?? unit?.sha ?? null,
    ...(same ? { sameChange: same.sameChange } : {}),
    at: pull?.mergedAt ?? at,
    route: 'remote',
    read: 'none',
    readMs: 0,
    safety: unit?.safety,
    size: pull ? pullSize(pull) : unit?.size ?? null,
    area: unit?.area ?? null,
    spot: false,
  });
  return { landed };
}

/**
 * What every merge writes on each item it closes, whatever way it merged. The item is done, and the pass after a merge (`after-merge.mjs`) finds
 * it by this to tell once what its run left for the user and to close the GitHub issue it came from.
 */
export const AFTER_MERGE = { afterMerge: 'due' };

const mergedOutcome = (item, pull, found, at, items = []) => ({
  state: 'merged',
  mergedAt: pull?.mergedAt ?? at,
  ...AFTER_MERGE,
  ...landedElsewhere(item, pull, found, at, items),
});

/** One PR as its host reports it now, with the fields the survey reads, or null when the host cannot say. */
export async function pullNow(url, repo, gh = defaultGh) {
  try {
    const text = await gh(['pr', 'view', url, '--json', PR_FIELDS], repo);
    const pull = JSON.parse(text);
    return pull?.state ? pull : null;
  } catch {
    return null;
  }
}

/** A PR the user merged from its card closes its item at once, the way the survey closes one its host reports merged. With no `pull`, the last survey's facts stand in. */
export function closeMergedPull(root, slug, item, pull, now = Date.now()) {
  const before = readUnmerged(root).projects[slug]?.open ?? [];
  // A PR merges at its host's head, which the last survey read, so no local branch tip is read for it.
  const found = { tips: new Map(), before };
  const outcome = mergedOutcome(item, pull, found, new Date(now).toISOString());
  const closed = updateItem(root, slug, item.id, outcome, now);
  noteOutcome(root, codeBranchClass(slug), { clean: true }, now);
  return closed;
}

function outcomeOf(item, found, at, items) {
  const { pulls, held } = found;
  const pull = pullOf(item, pulls);
  if (pull?.state === 'OPEN') return null;

  const landed = pull?.state === 'MERGED' || (branchProvesMerge(item) && held.has(item.branch));
  if (landed) return mergedOutcome(item, pull, found, at, items);

  // The user closes a PR to keep its work as a local branch for review, so this declines nothing: the branch stays the record.
  if (item.state !== 'pr' || !pull) return null;
  return { state: 'branch', pr: null, closedPr: pull.url, branch: item.branch ?? pull.headRefName };
}

/** Repair only a legacy bare reopen of this exact, already integrated completion. Never invent merge or user-closure records. */
export async function reconcileCompletedItem(root, slug, id, now = Date.now()) {
  const item = readItems(root, slug).find(row => row.id === id);
  if (item?.state !== 'branch' || !item.branch || !(item.completedHead || item.acceptance?.head)) return null;
  const completed = reopenedCompletionHead(root, slug, id);
  if (!completed) return null;
  const repo = readProject(root, slug)?.path ?? paths(root, slug).clone;
  const { head, status } = await branchComparison(repo, item.branch);
  if (status !== 'integrated' || head !== completed) return null;
  const current = readItems(root, slug).find(row => row.id === id);
  if (current?.updatedAt !== item.updatedAt || current?.state !== 'branch' || current.branch !== item.branch) return null;
  return updateItem(root, slug, id, { state: 'done', completedHead: head }, now);
}

// Read after the survey's waits, with none before the writes, so an item changed during a slow `gh` is judged as it stands now.
function settleItems(root, slug, found, now) {
  const at = new Date(now).toISOString();
  const items = readItems(root, slug);
  const closable = items.filter(item => closableStates.includes(item.state));
  return closable.flatMap(item => {
    const outcome = outcomeOf(item, found, at, items);
    if (!outcome) return [];
    updateItem(root, slug, item.id, outcome, now);
    return [{ slug, id: item.id, title: item.title, state: outcome.state }];
  });
}

/** What stops a unit merging, and the work that would clear it. A rebase runs CI again, so a conflict comes first and one item covers both. */
function shipWork({ branch, conflict, ci, url }, base) {
  if (conflict) {
    return {
      need: 'rebase',
      title: `Rebase ${branch} onto ${base}`,
      brief: `${branch} conflicts with ${base}, so it cannot merge. Rebase it onto ${base} so both sides' intent survives, and add nothing else.`,
    };
  }
  if (ci !== 'failing') return null;
  return {
    need: 'ci',
    title: `Fix CI on ${branch}`,
    brief: `CI is failing on ${branch}: ${url}. Make it pass on that branch, and add nothing else.`,
  };
}

// One more commit on the default branch does not help a run that just finished or gave up on this branch, and each try is a whole run.
const lastShipActivityAt = ({ at, updatedAt }) => Math.max(Date.parse(at) || 0, Date.parse(updatedAt) || 0);

/**
 * Finished work that cannot merge goes in the queue, on its own branch. The key holds the default branch's commit, so a repeat survey files nothing,
 * and the same trouble after a newer default branch is new work, once a day at most (measured from the latest activity on any prior fix for that
 * branch). When ship-first is on and YOLO mode is off on a project already at its waiting bar, automatic rebases are skipped so an unmerged pile
 * does not churn. It reads as `settleItems` does, after the survey's waits and with none before the writes.
 */
function fileShipWork(root, slug, { survey, base, tip }, now) {
  if (!tip) return [];
  let loaded = false;
  let waitingBranches = null;
  let workingBranches = null;
  let fixedTodayBranches = null;
  let itemKeys = null;
  let skipRebase = false;
  const loadIndex = () => {
    const items = readItems(root, slug);
    waitingBranches = new Map();
    workingBranches = new Set();
    fixedTodayBranches = new Set();
    itemKeys = new Set();
    for (const item of items) {
      if (item.key) itemKeys.add(item.key);
      if (!item.branch) continue;
      if (item.kind !== SHIP_KIND && finishedOnBranch.includes(item.state) && !waitingBranches.has(item.branch)) {
        waitingBranches.set(item.branch, item);
      }
      if (runnableStates.includes(item.state)) workingBranches.add(item.branch);
      if (item.kind === SHIP_KIND) {
        const activity = lastShipActivityAt(item);
        if (activity > 0 && now - activity < DAY_MS) fixedTodayBranches.add(item.branch);
      }
    }
    const mode = readModeFrozen(root);
    const { shipFirst, shipFirstAt } = workloadOf(mode);
    if (shipFirst && !yoloWorksOn(mode, slug)) {
      let waitingCount = 0;
      for (const unit of survey.open) {
        if (!unit.landedOn && waitingBranches.has(unit.branch)) waitingCount += 1;
      }
      skipRebase = waitingCount >= shipFirstAt;
    }
    loaded = true;
  };
  const filed = [];
  for (const unit of survey.open) {
    const work = shipWork(unit, base);
    if (!work) continue;
    if (!loaded) loadIndex();
    if (work.need === 'rebase' && skipRebase) continue;
    const shipped = waitingBranches.get(unit.branch);
    if (!shipped || workingBranches.has(unit.branch) || fixedTodayBranches.has(unit.branch)) continue;
    const key = `ship:${work.need}:${unit.branch}:${tip.slice(0, SHORT_SHA)}`;
    if (itemKeys.has(key)) continue;

    const { id } = fileItem(root, slug, { ...work, key, kind: SHIP_KIND, impact: 'high', effort: 'small' }, now);
    updateItem(root, slug, id, { branch: unit.branch, ships: shipped.id }, now);
    itemKeys.add(key);
    workingBranches.add(unit.branch);
    fixedTodayBranches.add(unit.branch);
    filed.push({ slug, id, title: work.title, branch: unit.branch });
  }
  return filed;
}

// The existing survey checks dependencies without starting an agent or fetching anything. Only
// a change to the reported file on a newer base is evidence to try that check again.
async function releaseBaseBlockers(root, slug, repo, tip, now) {
  if (!tip) return;
  const ancestorCache = new Map();
  const diffCache = new Map();
  const isAncestor = async head => {
    if (head === tip) return false;
    if (ancestorCache.has(head)) return ancestorCache.get(head);
    const same = await gitOrNothing(repo, 'merge-base', head, tip) === head;
    ancestorCache.set(head, same);
    return same;
  };
  const changedSince = async (path, head) => {
    const key = `${head}\0${path}`;
    if (diffCache.has(key)) return diffCache.get(key);
    const changed = await isAncestor(head)
      && Boolean(await gitOrNothing(repo, '--literal-pathspecs', 'diff', '--name-only', '--no-renames', head, tip, '--', path));
    diffCache.set(key, changed);
    return changed;
  };
  for (const item of readItems(root, slug)) {
    const checkpoint = item.workCheckpoint;
    const blocker = checkpoint?.blockedOn;
    if (item.state !== 'open' || !blocker?.path) continue;
    const { path, baseHead } = blocker;
    if (!await changedSince(path, baseHead)) continue;
    const last = checkpoint.lastBaseCheck;
    if (last?.path === path && last.head !== baseHead && !await changedSince(path, last.head)) continue;
    // A note, cancellation or new report during the git reads wins.
    const current = readItems(root, slug).find(row => row.id === item.id);
    if (current?.state !== 'open' || current.updatedAt !== item.updatedAt || current.workCheckpoint?.blockedOn?.baseHead !== baseHead) continue;
    updateItem(root, slug, item.id, { blockedOn: null, attempts: 0, workCheckpoint: {
      ...checkpoint, blockedOn: null, held: false, resume: true, misses: 0, lastBaseCheck: { path, head: tip },
    } }, now);
  }
}

const strayBrief = branch => `${branch} holds work no item names, so the survey filed this to keep it in sight.`;

/** Nothing waiting stays out of sight, so a Hobkin branch no item names gets one, once. An item keeps its branch whatever becomes of it. */
function adoptStrayBranches(root, slug, { survey }, now) {
  const items = readItems(root, slug);
  const knownBranches = new Set(items.map(item => item.branch).filter(Boolean));
  const strays = survey.open.filter(({ kind, branch }) => kind === 'branch' && !KEPT_BRANCH.test(branch) && !knownBranches.has(branch));
  return strays.map(({ branch, title }) => {
    const { id } = fileItem(root, slug, { key: `branch:${branch}`, kind: 'chore', title: title || branch, brief: strayBrief(branch) }, now);
    updateItem(root, slug, id, { state: 'branch', branch }, now);
    return { slug, id, title: title || branch, branch };
  });
}

const filedForABackup = ({ key, state, branch }) => SURVEY_KEY.test(key) && closableStates.includes(state) && BACKUP_BRANCH.test(branch ?? '');

/** What the survey filed for a backup before it knew one, closed with its branch kept. What the user or an agent filed stays theirs, whatever its branch. */
function retireBackupWork(root, slug, now) {
  const forBackups = readItems(root, slug).filter(filedForABackup);
  return forBackups.map(({ id, title, branch }) => {
    updateItem(root, slug, id, { state: 'dropped', reason: BACKUP_REASON }, now);
    return { slug, id, title, branch };
  });
}

/**
 * One survey of a home at a time, so surveys asked for together never read the same branches at once. One that waits starts when the other
 * ends, and finds most branches as that one left them. A lock whose holder stopped refreshing it, as a killed process does, is free after `stale`.
 */
async function lockSurvey(root) {
  const work = join(root, 'work');
  mkdirSync(work, { recursive: true, mode: 0o700 });
  try {
    const release = await lockfile.lock(work, { ...SURVEY_LOCK, lockfilePath: join(work, 'survey.lock'), onCompromised: () => {} });
    return () => release().catch(() => {});
  } catch (error) {
    if (error.code === 'ELOCKED') throw Error('Another survey has run for over five minutes, so this one did not start.');
    throw error;
  }
}

/**
 * Only projects still being worked on count, and with `only`, that one project, while the others keep what the last survey said and when. Work that
 * has landed closes its item here, and `settled` names them. Work that cannot merge gets an item, and `filed` names those. A branch nothing named
 * gets an item, and `adopted` names those. What was filed for a backup is dropped, and `retired` names those.
 * This writes only Hobkin's own records, and it never writes to a repository.
 */
export async function surveyUnmerged(root, options = {}) {
  const release = await lockSurvey(root);
  try {
    return await surveyHeld(root, options);
  } finally {
    await release();
  }
}

/**
 * A survey of one project, written into the record as it stands now, so what another survey wrote while this one ran stays. Only projects still
 * surveyed keep theirs, as in a survey of every project, and `at` stays: it is when every project was last surveyed, which the owner's half-hour survey goes by.
 */
function intoLatest(root, surveyed, projects) {
  const { at, projects: latest } = readUnmerged(root);
  const kept = Object.fromEntries(surveyed.filter(({ slug }) => latest[slug]).map(({ slug }) => [slug, latest[slug]]));
  return { at, projects: { ...kept, ...projects } };
}

async function surveyHeld(root, { now = Date.now(), gh = defaultGh, reviews = reviewsFolder(), only = null }) {
  const previous = readUnmerged(root).projects;
  const grades = readReviewGrades({ folder: reviews, now });
  const projects = {};
  const settled = [];
  const filed = [];
  const adopted = [];
  const retired = [];
  const closedIssues = [];
  const freshSurveys = [];
  // A goal has no branches, and git would read the repository around its folder.
  const surveyed = chosenProjects(root).filter(project => !isGoal(project));
  for (const { slug, path } of surveyed.filter(project => !only || project.slug === only)) {
    const { clone, trees } = paths(root, slug);
    // A name alone says a branch is a backup, so this reads nothing from the repository. It goes first, so no item for a backup counts as finished work below.
    retired.push(...retireBackupWork(root, slug, now));
    try {
      const items = readItems(root, slug);
      const finished = new Set(items.filter(item => item.state === 'branch' && item.branch).map(item => item.branch));
      const adoptedPulls = items.filter(item => item.state === 'pr' && item.branch && item.pr
        && item.key?.startsWith(`adopted:${item.branch}:`));
      // The branches whose landing would close an item, which are the only ones checked for a change landed by another commit.
      const settling = new Set(items.filter(item => closableStates.includes(item.state) && branchProvesMerge(item) && item.branch).map(item => item.branch));
      const found = await surveyProject({ repo: path ?? clone, trees, previous: previous[slug], now, gh, grades, finished, adoptedPulls, settling });
      projects[slug] = found.survey;
      for (const item of items) {
        if (item.state === 'branch' && (item.completedHead || item.acceptance?.head)) await reconcileCompletedItem(root, slug, item.id, now);
      }
      settled.push(...settleItems(root, slug, found, now));
      await releaseBaseBlockers(root, slug, path ?? clone, found.tip, now);
      filed.push(...fileShipWork(root, slug, found, now));
      adopted.push(...adoptStrayBranches(root, slug, found, now));
      freshSurveys.push({ slug, repo: path ?? clone, survey: found.survey });
    } catch {
      // A repository that cannot be read today keeps what it said last time, and closes nothing.
      if (previous[slug]) projects[slug] = {
        ...previous[slug],
        open: previous[slug].open.map(unit => ({ ...unit, homeActionable: false })),
      };
    }
    closedIssues.push(...await retireClosedIssues(root, slug, { now, gh }));
  }
  const survey = only ? intoLatest(root, surveyed, projects) : { at: new Date(now).toISOString(), projects };
  atomicJson(surveyPath(root), survey);
  for (const entry of freshSurveys) await offerRiskChecks(root, entry.slug, entry.repo, entry.survey, now);
  return { ...survey, settled, filed, adopted, retired, closedIssues };
}
