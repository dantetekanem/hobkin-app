import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkBar, keepBar, readBar, testsDue } from '../src/cli/work/bar.mjs';
import { chosenProjects, readProject, updateItem } from '../src/cli/work/store.mjs';
import { yoloPass } from '../src/cli/work/yolo-pass.mjs';
import { yoloStatus } from '../src/cli/work/yolo-report.mjs';
import { readinessOf, recordReadiness, setYolo, setYoloProject, yoloProjects } from '../src/cli/work/yolo.mjs';
import { branched, commit, git } from './helpers/work-fixture.mjs';
import { allReady, brokenRun, finished, makeReady, NOW, readinessItem, stateOf, suiteSaying, survey, withSpec, workspace, writeRun } from './helpers/yolo-fixture.mjs';

const HOUR = 3600000;
const DAY = 24 * HOUR;
const mainOf = (h, slug = 'api') => git(h.checkouts[slug], 'rev-parse', 'main');
const check = (h, suite, now = NOW) => checkBar(h.root, { projects: yoloProjects(h.root), suite, now });
const partsOf = (h, slug = 'api') => readinessOf(h.root, slug).parts;

/** The last merge of a real history, which is what the way back is rehearsed on. */
function merged(h, name, slug = 'api') {
  branched(h.checkouts[slug], name);
  git(h.checkouts[slug], 'merge', '-q', '--no-ff', '-m', `Merge ${name}`, name);
  return mainOf(h, slug);
}

test('a project whose tests pass on its default branch and that deploys nothing is ready with no readiness run at all', async t => {
  const h = workspace(t);
  setYolo(h.root, { on: true }, NOW);
  const merge = merged(h, 'one');
  commit(h.checkouts.api, 'later.txt', 'later\n');
  assert.deepEqual(readinessOf(h.root, 'api').needs, ['Its readiness has not been checked yet.']);

  const { suite, runs } = suiteSaying(() => 'passed');
  const checked = await check(h, suite);

  assert.deepEqual([checked.slug, checked.tests.state, runs], ['api', 'passed', [mainOf(h)]]);
  const { ready, needs, parts, at } = readinessOf(h.root, 'api');
  assert.deepEqual([ready, needs, at], [true, [], new Date(NOW).toISOString()]);
  assert.deepEqual(parts.tests, { state: 'done', line: '40 tests pass.', needed: true, by: 'hobkin', blocks: false });
  assert.deepEqual([parts.rollback.state, parts.rollback.by, parts.rollback.blocks], ['done', 'hobkin', false]);
  assert.equal(parts.rollback.line, `YOLO mode deploys nothing here, so a change is taken back by reverting it. Hobkin rehearsed that on the last merge, ${merge.slice(0, 7)}, in no checkout.`);
  // It says nothing of the monitoring, which nobody looked for.
  assert.equal(parts.errors.recorded, undefined);
  assert.equal(git(h.checkouts.api, 'status', '--porcelain'), '', 'the rehearsal touches no folder');

  // Nobody's yes was needed for a rated change to merge there.
  const change = finished(h, 'Fix login');
  await survey(h);
  assert.equal((await yoloPass(h.root, { now: NOW, suite })).length, 1);
  assert.equal(stateOf(h, change), 'merged');
});

test('a project whose tests fail on its default branch is not ready, whatever a readiness run recorded, and says which fail', async t => {
  const h = workspace(t);
  makeReady(h);
  assert.equal(readinessOf(h.root, 'api').ready, true);
  await check(h, suiteSaying(() => 'failed').suite);

  const { ready, needs, holds, parts } = readinessOf(h.root, 'api');
  assert.deepEqual([ready, needs, holds], [false, ['Tests: 2 tests fail: refunds, totals.'], ['testsPass']]);
  assert.deepEqual([parts.tests.state, parts.tests.by, parts.tests.blocks], ['todo', 'hobkin', true]);
  const change = finished(h, 'Fix login');
  await survey(h);
  assert.deepEqual(await yoloPass(h.root, { now: NOW, suite: suiteSaying(() => 'failed').suite }), []);
  assert.equal(stateOf(h, change), 'branch');
});

test('where Hobkin cannot run the tests the readiness run\'s record stands, and with no record the reason is said', async t => {
  const h = workspace(t, ['api', 'web']);
  makeReady(h);
  setYoloProject(h.root, 'web', true, NOW);
  const none = suiteSaying(() => 'none');
  assert.equal(await check(h, none.suite), null, 'nothing ran');

  assert.deepEqual([partsOf(h).tests.state, partsOf(h).tests.line, partsOf(h).tests.by], ['done', 'node --test runs 40 tests in 3 s.', undefined]);
  assert.equal(readinessOf(h.root, 'api').ready, true);
  assert.deepEqual([partsOf(h, 'web').tests.state, partsOf(h, 'web').tests.line, partsOf(h, 'web').tests.blocks], ['doing', 'It has no package.json at its top.', true]);
  assert.equal(readinessOf(h.root, 'web').ready, false, 'an unknown is never a pass');
});

test('the tests run again once the branch moved and a day went by, at once after a failure, and after a day where they could not run', () => {
  const at = new Date(NOW).toISOString();
  const cases = [
    [null, 'a', 0, true],
    [{ at, head: 'a', state: 'passed' }, 'a', 9 * DAY, false],
    [{ at, head: 'a', state: 'passed' }, 'b', HOUR, false],
    [{ at, head: 'a', state: 'passed' }, 'b', DAY, true],
    [{ at, head: 'a', state: 'failed' }, 'a', HOUR, false],
    [{ at, head: 'a', state: 'failed' }, 'b', HOUR, true],
    [{ at, head: 'a', state: 'failed' }, 'a', DAY, true],
    [{ at, head: 'a', state: 'unknown' }, 'b', HOUR, false],
    [{ at, head: 'a', state: 'unknown' }, 'a', DAY, true],
  ];
  for (const [known, tip, later, due] of cases) assert.equal(testsDue(known, tip, NOW + later), due, JSON.stringify([known, tip, later]));
});

test('one project is checked on a survey, the one checked longest ago first, and one with no suite holds up no other', async t => {
  const h = workspace(t, ['plain', 'api', 'web']);
  setYolo(h.root, { on: true }, NOW);
  const { suite } = suiteSaying(({ slug }) => (slug === 'plain' ? 'none' : 'passed'));
  assert.equal((await check(h, suite, NOW)).slug, 'api');
  assert.equal((await check(h, suite, NOW + HOUR)).slug, 'web');
  assert.equal(await check(h, suite, NOW + 2 * HOUR), null, 'nothing is due');

  for (const slug of ['api', 'web']) commit(h.checkouts[slug], 'more.txt', 'more\n');
  assert.equal((await check(h, suite, NOW + 2 * DAY)).slug, 'api');
  assert.equal((await check(h, suite, NOW + 2 * DAY)).slug, 'web');
});

test('only a project YOLO mode works on is checked: on, not paused and with something to merge', async t => {
  const h = workspace(t, ['api', 'web']);
  assert.deepEqual(yoloProjects(h.root), [], 'YOLO mode is off');
  setYolo(h.root, { on: true }, NOW);
  setYoloProject(h.root, 'web', false, NOW);
  assert.deepEqual(yoloProjects(h.root).map(({ slug }) => slug), ['api']);
  assert.deepEqual(chosenProjects(h.root).length, 2);
});

test('a check cut short as Hobkin closes is no answer', async t => {
  const h = workspace(t);
  setYolo(h.root, { on: true }, NOW);
  const closing = new AbortController();
  const { suite } = suiteSaying(() => {
    closing.abort();
    return 'unknown';
  });
  assert.equal(await checkBar(h.root, { projects: yoloProjects(h.root), suite, now: NOW, signal: closing.signal }), null);
  assert.equal(readBar(h.root, 'api'), null);
});

test('where YOLO mode deploys, the way back is the readiness run\'s to say, and a merge that no longer comes out clean is not the one rehearsed', async t => {
  const h = workspace(t);
  const parts = allReady({ rollback: { user: { title: 'Keep two releases', step: 'Set retain_containers: 2 in config/deploy.yml.' } } });
  makeReady(h, 'api', parts);
  merged(h, 'one');
  const { suite } = suiteSaying(() => 'passed');
  await check(h, suite);
  assert.deepEqual([partsOf(h).rollback.state, partsOf(h).rollback.by], ['user', undefined], 'a revert takes no release back');

  // With nothing deployed there, reverting is the whole way back.
  updateItem(h.root, 'api', readinessItem(h).id, { state: 'doing' }, NOW);
  recordReadiness(h.root, 'api', { deploy: { ready: true, how: 'Nothing deploys.', deploys: false } }, NOW);
  updateItem(h.root, 'api', readinessItem(h).id, { state: 'done' }, NOW);
  assert.deepEqual([partsOf(h).rollback.state, partsOf(h).rollback.by], ['done', 'hobkin']);

  // What the last merge added is changed since, so taking that merge back would conflict, and the last commit is what comes out clean.
  commit(h.checkouts.api, 'one.txt', 'changed since\n');
  await check(h, suite, NOW + DAY);
  assert.match(partsOf(h).rollback.line, new RegExp(`rehearsed that on the last commit, ${mainOf(h).slice(0, 7)}, in no checkout`));
});

test('the way back is rehearsed once at each commit, also while no tests are due', async t => {
  const h = workspace(t);
  setYolo(h.root, { on: true }, NOW);
  merged(h, 'one');
  const failing = suiteSaying(() => 'failed').suite;
  await check(h, failing);
  const { rollback } = readBar(h.root, 'api');
  await check(h, failing, NOW + DAY);
  assert.deepEqual([readBar(h.root, 'api').rollback, readBar(h.root, 'api').tests.at], [rollback, new Date(NOW + DAY).toISOString()], 'the tests ran again, and it did not');

  // A pass a few hours old stands for a while, but the way back is of the commit the branch is at.
  const { suite, runs } = suiteSaying(() => 'passed');
  await check(h, suite, NOW + 2 * DAY);
  const merge = merged(h, 'two');
  assert.equal(await check(h, suite, NOW + 2 * DAY + HOUR), null);
  const bar = readBar(h.root, 'api');
  assert.deepEqual([runs.length, bar.rollback.head, bar.tests.state], [1, merge, 'passed'], 'and what is known of the tests stays');
});

test('a way back a readiness run recorded stays as it said, and Hobkin\'s own rehearsal only fills one nobody knew', async t => {
  const h = workspace(t);
  merged(h, 'one');
  makeReady(h, 'api', allReady({ deploy: { ready: true, how: 'Nothing deploys.', deploys: false } }));
  await check(h, suiteSaying(() => 'passed').suite);
  assert.deepEqual([partsOf(h).rollback.line, partsOf(h).rollback.by], ['bin/deploy rollback takes the last release back.', undefined]);
});

test('a repository with one commit has nothing to take back, so its way back is not known', async t => {
  const h = workspace(t);
  setYolo(h.root, { on: true }, NOW);
  await check(h, suiteSaying(() => 'passed').suite);
  assert.equal(partsOf(h).rollback.state, 'doing');
  assert.equal(readinessOf(h.root, 'api').ready, false);
});

test('a model that breaks on the default branch holds the project before anyone looked for its state machines', async t => {
  const h = workspace(t);
  merged(h, 'one');
  withSpec(h);
  setYolo(h.root, { on: true }, NOW);
  await survey(h);
  await check(h, suiteSaying(() => 'passed').suite);
  assert.equal(readinessOf(h.root, 'api').ready, true);

  writeRun(h, 'main-broke', { head: mainOf(h), ...brokenRun });
  const { ready, needs, brokenModels } = readinessOf(h.root, 'api');
  assert.deepEqual([ready, needs, brokenModels], [false, ['Models: WorkItem.tla breaks on the default branch: MergedAtReviewedHead.'], ['_specs/tla/WorkItem.tla']]);
});

test('Work status says which parts Hobkin checked itself, and when', async t => {
  const h = workspace(t);
  setYolo(h.root, { on: true }, NOW);
  merged(h, 'one');
  await check(h, suiteSaying(() => 'passed').suite);
  const [{ parts, checkedAt, ready }] = yoloStatus(h.root, NOW).projects;
  assert.deepEqual(parts.filter(({ by }) => by === 'hobkin').map(({ name }) => name), ['tests', 'rollback']);
  assert.deepEqual([ready, checkedAt], [true, new Date(NOW).toISOString()]);
});

test('what landed is known at once, and keeping one part leaves the other', t => {
  const h = workspace(t);
  const head = mainOf(h);
  keepBar(h.root, 'api', { rollback: { at: new Date(NOW).toISOString(), head, line: 'Rehearsed.' } }, NOW);
  const suites = [{ check: 'suite:typecheck', outcome: 'passed', passed: null }, { check: 'suite:test', outcome: 'failed', passed: 34, failed: 6 }];
  const found = { outcome: 'failed', line: '6 tests fail.', failing: ['a'], failingCount: 6, unsteady: ['b'], suites };
  keepBar(h.root, 'api', { tests: { commit: head, ...found } }, NOW);
  assert.deepEqual(readBar(h.root, 'api'), {
    tests: { at: new Date(NOW).toISOString(), since: new Date(NOW).toISOString(), head, state: 'failed', ran: 40, line: '6 tests fail.', failing: ['a'], failingCount: 6, unsteady: ['b'] },
    rollback: { at: new Date(NOW).toISOString(), head, line: 'Rehearsed.' },
  });
  assert.equal(readProject(h.root, 'api').slug, 'api');
  // How long they fail counts from when they began to, and a pass between starts it over.
  const since = (outcome, now) => keepBar(h.root, 'api', { tests: { commit: head, ...found, outcome } }, now).tests.since;
  const at = hours => new Date(NOW + hours * HOUR).toISOString();
  assert.deepEqual([since('failed', NOW + HOUR), since('passed', NOW + 2 * HOUR), since('failed', NOW + 3 * HOUR), since('failed', NOW + 4 * HOUR)], [at(0), at(2), at(3), at(3)]);
  // A type check that fails keeps the tests from running, and a suite that could not run counted none.
  for (const unknown of [{ ...found, suites: suites.slice(0, 1) }, { ...found, outcome: 'unknown' }]) {
    keepBar(h.root, 'api', { tests: { commit: head, ...unknown } }, NOW);
    assert.equal(readBar(h.root, 'api').tests.ran, null);
  }
});
