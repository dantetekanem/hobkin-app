import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runWorkCommand } from '../src/cli/work/commands.mjs';
import { recordGrades } from '../src/cli/work/review-grades.mjs';
import { updateItem } from '../src/cli/work/store.mjs';
import { yoloPass } from '../src/cli/work/yolo-pass.mjs';
import { yoloStatus } from '../src/cli/work/yolo-report.mjs';
import { isImprovementWork, readinessOf, recordReadiness, setYolo } from '../src/cli/work/yolo.mjs';
import { branched, git } from './helpers/work-fixture.mjs';
import { allReady, finished, itemsOf, NOW, readinessItem, scored, stateOf, survey, workspace } from './helpers/yolo-fixture.mjs';

const BRANCH = 'hobkin/ready-tests';

/** A project whose readiness run set its tests up on a branch of their own, so the project waits on that branch to be ready. */
function gettingReady(t) {
  const h = workspace(t);
  setYolo(h.root, { on: true }, NOW);
  const own = readinessItem(h);
  branched(h.checkouts.api, BRANCH);
  updateItem(h.root, 'api', own.id, { state: 'doing' }, NOW);
  recordReadiness(h.root, 'api', allReady({ tests: { branch: BRANCH, how: 'bin/test runs 40 tests in 3 s.', proof: 'bin/test printed 40 passed.' } }), NOW);
  updateItem(h.root, 'api', own.id, { state: 'done' }, NOW);
  const tests = itemsOf(h).find(({ key }) => key === `yolo:pr:${BRANCH}`);
  return { h, own, tests };
}

const rate = (h, { id }, branch, numbers) => recordGrades(h.root, 'api', id, { kind: 'small-change', head: git(h.checkouts.api, 'rev-parse', branch), base: git(h.checkouts.api, 'merge-base', 'main', branch), scores: scored(numbers) }, NOW);
const changeOf = (h, { id }) => yoloStatus(h.root, NOW).projects.find(({ slug }) => slug === 'api').changes.find(change => change.item === id);

test('the branch a readiness run set tests up on merges by its rating while its project is still getting ready, and then the project is ready', async t => {
  const { h, tests } = gettingReady(t);
  await survey(h);
  assert.deepEqual(readinessOf(h.root, 'api').needs, ['Tests: its branch waits to merge.']);
  assert.equal(isImprovementWork(h.root, 'api', tests), true);

  // Until it is rated it asks for its rating, at the commit the survey read, and says it is the project's own readiness work.
  const unrated = changeOf(h, tests);
  assert.equal(unrated.why, 'its review has not rated it');
  assert.equal(unrated.readiness, true);
  assert.equal(unrated.reviewHead, git(h.checkouts.api, 'rev-parse', BRANCH));
  assert.deepEqual(await yoloPass(h.root, { now: NOW }), []);

  rate(h, tests, BRANCH);
  const merged = await yoloPass(h.root, { now: NOW });

  assert.equal(merged.length, 1);
  assert.equal(stateOf(h, tests), 'merged');
  assert.equal(itemsOf(h).find(({ id }) => id === tests.id).landed.route, 'yolo');
  assert.deepEqual([readinessOf(h.root, 'api').ready, readinessOf(h.root, 'api').parts.tests.state], [true, 'done']);
});

test('readiness work under the user\'s rate or a floor does not merge, like any change', async t => {
  const { h, tests } = gettingReady(t);
  await survey(h);
  rate(h, tests, BRANCH, { safety: 7 });
  assert.equal(changeOf(h, tests).why, 'safety scored 7, under 8');
  assert.deepEqual(await yoloPass(h.root, { now: NOW }), []);

  // Its own agent can raise that, so it goes back to it, and its project still waits for it.
  const { state, raiseAsked } = itemsOf(h).find(({ id }) => id === tests.id);
  assert.deepEqual([state, raiseAsked.needs], ['open', ['safety scored 7, under 8']]);
  assert.equal(readinessOf(h.root, 'api').ready, false);
});

test('any other change waits for the project to be ready, and no key a run gives an item makes it readiness work', async t => {
  const { h } = gettingReady(t);
  const fix = finished(h, 'Fix the total');
  const forged = finished(h, 'Forged readiness', { item: { key: 'yolo:pr:hobkin/forged-readiness' } });
  await survey(h);

  assert.equal(isImprovementWork(h.root, 'api', itemsOf(h).find(({ id }) => id === forged.id)), false);
  assert.deepEqual(await yoloPass(h.root, { now: NOW }), []);
  assert.deepEqual([stateOf(h, fix), stateOf(h, forged)], ['branch', 'branch']);
  assert.equal(changeOf(h, forged).readiness, undefined);
});

test('a run cannot give its item another key, so it cannot name itself the readiness work', async t => {
  const { h, own } = gettingReady(t);
  const fix = finished(h, 'Fix the total');
  const piped = async function* () { yield JSON.stringify({ id: fix.id, key: 'yolo:ready', summary: 'Fixed the total.' }); };

  await runWorkCommand(h.root, ['item', 'api'], piped());

  const item = itemsOf(h).find(({ id }) => id === fix.id);
  assert.equal(item.key, 'Fix the total');
  assert.equal(item.summary, 'Fixed the total.');
  assert.equal(readinessItem(h).id, own.id);
});
