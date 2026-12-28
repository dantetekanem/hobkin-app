import { join } from 'node:path';
import { atomicJson } from '../config.mjs';
import { paths, readKeptJson } from './store.mjs';
import { checkSuites } from './suite.mjs';
import { defaultBranch, gitOrNothing } from './tree.mjs';
import { landingTip } from './unmerged.mjs';

/**
 * The bar a project meets before its changes merge by themselves, as Hobkin checks it on the default branch (106-self-improvement). A readiness
 * run's word was all that said the tests pass there, and one run that would not vouch for what it saw kept a project from ever becoming ready.
 * So Hobkin runs the project's own whole suite itself (`suite.mjs`), and rehearses the way back where YOLO mode deploys nothing.
 *
 * What it found is kept in the project's folder, `bar.json`, with the commit it is of. A pass or a failure stands over a readiness run's record.
 * A suite Hobkin could not run says nothing either way, so that record stands. This file reads and writes that, and says when a check is due;
 * `yolo.mjs` makes the readiness of a project from it, and only the owner's survey runs a check.
 */

const DAY_MS = 24 * 3600000;
const SHORT_SHA = 7;
const barPath = (root, slug) => join(paths(root, slug).directory, 'bar.json');

/** What Hobkin last found on the project's default branch: `tests` and `rollback`, each null until it looked, or null for a project never checked. */
export const readBar = (root, slug) => readKeptJson(barPath(root, slug), null);

/** How many tests a run of the suite ran, or null where that is not known: it could not run, its type check failed first, or it came without its counts. */
export function testsRun({ outcome, suites }) {
  const { passed, failed } = suites.find(({ check }) => check === 'suite:test') ?? {};
  return outcome === 'unknown' || !Number.isInteger(passed) ? null : passed + (failed ?? 0);
}

// `since` is when the tests began to stand as they do, so a failure that came back after a pass is told from one that never went away.
const testsFrom = (result, at, known) => ({
  at,
  since: known?.state === result.outcome ? known.since ?? known.at : at,
  head: result.commit,
  state: result.outcome,
  // Their script itself ended well, though no test in it could be counted.
  ...(result.endedWell ? { endedWell: true } : {}),
  ran: testsRun(result),
  line: result.line,
  failing: result.failing ?? [],
  failingCount: result.failingCount ?? 0,
  unsteady: result.unsteady ?? [],
});

/** Keeps what a run of the suite found at a commit of the default branch: the survey's own check, or the check of the commit that just landed. */
export function keepBar(root, slug, { tests = null, rollback = null }, now = Date.now()) {
  const known = readBar(root, slug) ?? {};
  const at = new Date(now).toISOString();
  const next = { tests: tests ? testsFrom(tests, at, known.tests) : known.tests ?? null, rollback: rollback ?? known.rollback ?? null };
  atomicJson(barPath(root, slug), next);
  return next;
}

/**
 * Whether the suite runs on the default branch again. A pass stands until the branch moved and a day went by, since the commit that lands is run
 * whole anyway. After a failure any new commit may be the fix, so it runs as soon as the branch moves. What failed or could not run is tried
 * again after a day even at the same commit, since the cause may be this machine's.
 */
export function testsDue(known, tip, now = Date.now()) {
  if (!known) return true;
  const moved = known.head !== tip;
  const old = !(now - Date.parse(known.at) < DAY_MS);
  if (known.state === 'passed') return moved && old;
  return old || (moved && known.state === 'failed');
}

/**
 * The way back where YOLO mode deploys nothing: what landed is taken back by reverting it on the default branch. It is rehearsed there on the
 * last merge, or on the last commit where that merge no longer comes out clean, and in no checkout: git only works the tree out.
 */
async function rehearseWayBack(repo, tip) {
  const takeBack = async commit => {
    const before = commit && await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', `${commit}^1`);
    return before ? gitOrNothing(repo, 'merge-tree', '--write-tree', `--merge-base=${commit}`, tip, before) : '';
  };
  const merge = await gitOrNothing(repo, 'rev-list', '--first-parent', '--merges', '--max-count=1', tip);
  if (await takeBack(merge)) return { commit: merge, of: 'last merge' };
  return await takeBack(tip) ? { commit: tip, of: 'last commit' } : null;
}

async function wayBack(repo, tip, now) {
  const rehearsed = await rehearseWayBack(repo, tip);
  if (!rehearsed) return null;
  const { commit, of } = rehearsed;
  const line = `YOLO mode deploys nothing here, so a change is taken back by reverting it. Hobkin rehearsed that on the ${of}, ${commit.slice(0, SHORT_SHA)}, in no checkout.`;
  return { at: new Date(now).toISOString(), head: tip, line };
}

/**
 * Checks the bar of the projects given, the one checked longest ago first, and answers the one whose suite it ran, or null. One suite runs a
 * survey, since each takes minutes. A project Hobkin has no suite for costs one read of git, so it holds up no other. `suite` runs it, and
 * `signal` stops it as Hobkin closes: a run cut short says nothing, so nothing is kept of it.
 */
export async function checkBar(root, { projects, suite = checkSuites, now = Date.now(), signal = null }) {
  const checkedAt = ({ slug }) => Date.parse(readBar(root, slug)?.tests?.at ?? '') || 0;
  for (const project of projects.toSorted((first, second) => checkedAt(first) - checkedAt(second))) {
    const { slug } = project;
    const repo = project.path ?? paths(root, slug).clone;
    const tip = await landingTip(repo, await defaultBranch(repo));
    if (!tip) continue;

    const known = readBar(root, slug);
    const rollback = known?.rollback?.head === tip ? null : await wayBack(repo, tip, now);
    if (!testsDue(known?.tests, tip, now)) {
      if (rollback) keepBar(root, slug, { rollback }, now);
      continue;
    }
    const result = await suite(root, { slug, repo, commit: tip, now, signal });
    if (signal?.aborted) return null;
    keepBar(root, slug, { tests: result, rollback }, now);
    if (result.suites.some(({ from }) => from === 'run')) return { slug, tests: readBar(root, slug).tests };
  }
  return null;
}

/** A project whose tests or way back Hobkin itself found in place says so on its part, over what a readiness run recorded, and one it found failing too. */
export function withBar(parts, bar) {
  const { tests, rollback } = bar ?? {};
  const own = { needed: true, by: 'hobkin' };
  const next = { ...parts };
  if (tests?.state === 'passed') next.tests = { state: 'done', line: tests.line, ...own, blocks: false };
  else if (tests?.state === 'failed') next.tests = { state: 'todo', line: tests.line, ...own, blocks: true };
  // What kept Hobkin from running them is said only where no run recorded them, which is all that would say anything.
  else if (tests && !parts.tests.recorded) next.tests = { ...parts.tests, line: tests.line };

  const deploys = parts.deploy.state === 'done' && parts.deploy.deploys !== false;
  if (rollback && !deploys && parts.rollback.state !== 'done') next.rollback = { state: 'done', line: rollback.line, ...own, blocks: false };
  return next;
}
