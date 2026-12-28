import { keepBar, readBar, testsRun } from './bar.mjs';
import { mergeItem } from './controls.mjs';
import { RAISE_KEY } from './improvement-keys.mjs';
import { paths, readProject, updateItem } from './store.mjs';
import { changedChecks } from './suite.mjs';
import { defaultBranch, isMerged, mergeCommit, reviewBranchGap } from './tree.mjs';
import { landingTip } from './unmerged.mjs';

/**
 * What lands by itself is the commit that was checked (106-self-improvement). A review rates a change on its own branch, and a project is ready by
 * what its default branch held when it was last checked, so nothing had run the project's tests on the two together. Before a local branch lands,
 * Hobkin builds the commit that would land, this branch merged into the default branch as it stands now, runs the project's own whole suite there
 * (`suite.mjs`), and lands that very commit or nothing. It is one merge commit even where the branch could have moved the default branch forward
 * by itself, so whatever landed is taken back by reverting one commit.
 *
 * A change is judged by the default branch's own checks, since one that weakened them would pass whatever it broke. One that changes what they run
 * by, or leaves fewer tests running than ran there, is the user's to decide, as one that deletes a test file is.
 *
 * What the suite said of a change stays on its item as `yoloCheck`, and why its last landing was refused as `yoloRefused`. Only this writes them, so
 * the same content is not run again and its report says why it waits. Where Hobkin has no way to run the project's suite, a change lands by its
 * review and the readiness record, as it always did.
 */

const DAY_MS = 24 * 3600000;
const firstLine = error => String(error.stderr || error.message).trim().split('\n', 1)[0];
const SUITE_RAISE = `${RAISE_KEY}suite:`;

/** Whether a change was filed to make the default branch's own tests pass, so it goes first and its failures are its own to fix. */
export const fixesTheSuite = item => Boolean(item?.key?.startsWith(SUITE_RAISE));

// Whether the default branch's own suite says nothing to hold a change to: it could not run there. One whose script ends well there says that much.
const saysNothing = tests => tests?.state === 'unknown' && !tests.endedWell;

/**
 * What Hobkin's last run of the suite on the commit that would land holds a change for, or null when it may be tried: it never ran, the branch
 * moved since, a day went by, or the default branch, which failed its tests as well then, passes them now. `raise` says its own agent can take the
 * reason away. A change that failed where the default branch fails too is not told to fix what it did not break. One the suite could not run on,
 * where it runs on the default branch, may have met this machine on a bad day, so it is its agent's only when a second try ends the same. A try
 * counts only while the suite runs there, and it runs again as soon as it does. One that weakens the checks waits for as long as it does, or until
 * the user's rule on deleted tests lets it through (`mayLoseTests`).
 */
export function suiteHold(item, unit, { tests, mayLoseTests, now = Date.now() }) {
  const check = item.yoloCheck;
  if (!check || check.head !== unit?.sha) return null;
  if (check.outcome === 'weaker') return mayLoseTests ? null : { why: check.line, setting: 'deletedTestsMayMerge' };
  if (!(now - Date.parse(check.at) < DAY_MS)) return null;
  if (check.outcome === 'unknown') {
    if (!check.tries || saysNothing(tests)) return null;
    return { why: `Hobkin could not run its project's tests on the commit that would land: ${check.line}`, [check.tries > 1 ? 'raise' : 'hobkin']: true };
  }
  if (!check.mainFailed || fixesTheSuite(item)) return { why: `its project's tests fail on the commit that would land: ${check.line}`, raise: true };
  if (tests?.state === 'passed') return null;
  return { why: `its project's tests fail on the default branch too, so it waits until they pass there: ${check.line}`, hobkin: true };
}

/**
 * Why the last landing of this very commit was refused, such as the user's own edits in its way, or null. Whatever refused it can be gone at any
 * moment, so it holds nothing: each pass tries again.
 */
export const landingRefused = ({ yoloRefused }, unit) => (yoloRefused && yoloRefused.head === unit?.sha ? `its last landing was refused: ${yoloRefused.why}` : null);

/**
 * What the suite could not say less than a day ago on this very commit, nor on the default branch, or null when it has to run. It would say no more
 * now, and may take an hour not to.
 */
function stillUnknown({ yoloCheck: last }, { head, tip, tests, now }) {
  const same = last?.outcome === 'unknown' && last.head === head && last.tip === tip && now - Date.parse(last.at) < DAY_MS;
  return same && tests?.state === 'unknown' ? { ...last, suites: [] } : null;
}

/**
 * Whether Hobkin has no word to give on this project's tests: its suite could not run on the default branch either, or there is none it knows.
 * A suite that runs there and not on this change is no such case, and neither is a script that ends well there and badly here, though no test in it
 * can be counted. That change took the tests away or kept them from ending, so it waits.
 */
const cannotSpeak = (result, tests) => result.outcome === 'unknown' && tests.state === 'unknown' && (result.endedWell || !tests.endedWell);

/** Whether fewer tests ran on the commit that would land than on the default branch. Where either count is not known, nothing says so. */
const ranFewer = (result, { ran }) => Number.isInteger(ran) && (testsRun(result) ?? ran) < ran;

/**
 * Whether the default branch's own tests have to run before a change is judged by them: they never did, or that branch moved since and a failure,
 * a script that ends worse or fewer tests may be its own doing. Of any other suite that could not run, each check of that branch says enough.
 */
function needsDefaultBranch(result, tests, tip) {
  if (!tests) return true;
  const endsWorse = result.outcome === 'unknown' && tests.endedWell && !result.endedWell;
  return tests.head !== tip && (result.outcome === 'failed' || endsWorse || ranFewer(result, tests));
}

/**
 * Lands one change's local branch, pinned to the head its review rated, as the commit the suite passed on. It answers what `mergeItem` answers, or
 * `landed: null` when nothing merged, with `ran` when a suite ran for it. A branch or a default branch that moved meanwhile lands nothing, and so
 * does a no from `mayStart`, which is asked before each run after the first and right before the branch moves: a suite takes minutes. A landing
 * that is refused leaves why on the item. `mayLoseTests` is the user's rule on deleted tests, and `signal` ends the run as Hobkin closes.
 */
export async function landChecked(root, { slug, item, head, suite, mayStart, mayLoseTests, signal = null, now }) {
  const repo = readProject(root, slug)?.path ?? paths(root, slug).clone;
  const nothing = { landed: null, ran: false };
  const refuse = why => {
    const known = item.yoloRefused;
    if (known?.head !== head || known.why !== why) updateItem(root, slug, item.id, { yoloRefused: { head, why } }, now);
    return null;
  };
  const tip = await landingTip(repo, await defaultBranch(repo));
  if (!tip || await isMerged(repo, head, tip)) return nothing;
  const gap = await reviewBranchGap(repo, item.branch, head);
  if (gap) {
    refuse(gap);
    return nothing;
  }
  const target = await mergeCommit({ repo, tip, head, message: `Merge: ${item.title}` }).catch(error => {
    // One that conflicts with the default branch waits for its rebase, as before.
    return error.message === 'conflict' ? null : refuse(firstLine(error));
  });
  if (!target) return nothing;

  const keep = said => updateItem(root, slug, item.id, { yoloCheck: { at: new Date(now).toISOString(), head, tip, target, ...said } }, now);
  const weakened = mayLoseTests ? null : changedChecks(repo, tip, target);
  if (weakened) {
    keep({ outcome: 'weaker', line: `it ${weakened}` });
    return nothing;
  }

  let tests = readBar(root, slug)?.tests ?? null;
  const known = stillUnknown(item, { head, tip, tests, now });
  const result = known ?? await suite(root, { slug, repo, commit: target, now, signal });
  if (signal?.aborted) return nothing;
  const ran = result.suites.some(({ from }) => from === 'run');
  const waits = { landed: null, ran };
  if (needsDefaultBranch(result, tests, tip)) {
    if (!mayStart()) return waits;
    const main = await suite(root, { slug, repo, commit: tip, now, signal });
    if (signal?.aborted) return nothing;
    ({ tests } = keepBar(root, slug, { tests: main }, now));
  }
  const land = () => mergeItem(root, slug, item.id, { route: 'yolo', head, checked: { tip, target }, mayStart, now })
    .catch(error => refuse(error.message.replace(`"${item.title}" did not merge: `, '')));
  const { outcome, line, failing = [], failingCount = failing.length } = result;
  if (cannotSpeak(result, tests)) {
    const landed = await land();
    // It counts as no try of its own, since the default branch's suite said nothing either.
    if (!landed && !known) keep({ outcome, tries: 0, line, failing, failingCount, ...(result.endedWell ? { endedWell: true } : {}) });
    return { landed, ran };
  }

  if (outcome !== 'passed') {
    const mainFailed = tests.state === 'failed' ? { mainFailed: true } : {};
    const last = item.yoloCheck;
    const tries = last?.head === head && last.outcome === outcome ? last.tries + 1 : 1;
    keep({ outcome, tries, line, failing, failingCount, ...mainFailed });
    return waits;
  }
  if (!mayLoseTests && ranFewer(result, tests)) {
    const [here, there] = [testsRun(result), tests.ran].map(count => count.toLocaleString('en-US'));
    keep({ outcome: 'weaker', line: `it leaves fewer of its project's tests running: ${here}, where ${there} ran on the default branch` });
    return waits;
  }
  const landed = await land();
  // The commit the default branch is at now is the one that passed, so what is known of it is known at once.
  if (landed) keepBar(root, slug, { tests: result }, now);
  return { landed, ran };
}
