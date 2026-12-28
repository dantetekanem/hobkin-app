import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { checkBar, readBar } from '../src/cli/work/bar.mjs';
import { setSafety } from '../src/cli/work/build-settings.mjs';
import { pauseWork } from '../src/cli/work/controls.mjs';
import { WorkDirector } from '../src/cli/work/director.mjs';
import { fileImprovements, leftToTheUser } from '../src/cli/work/improve.mjs';
import { recordMachines } from '../src/cli/work/machines.mjs';
import { closingItems } from '../src/cli/work/reads.mjs';
import { recordGrades } from '../src/cli/work/review-grades.mjs';
import { fileSafetyWork } from '../src/cli/work/safety.mjs';
import { readItems, readMode, setProjectPaused, setProjectPrMode, updateItem, writeMode } from '../src/cli/work/store.mjs';
import { openReadinessPulls } from '../src/cli/work/yolo-parts.mjs';
import { yoloPass } from '../src/cli/work/yolo-pass.mjs';
import { yoloReports, yoloStatus } from '../src/cli/work/yolo-report.mjs';
import { setYoloRules } from '../src/cli/work/yolo-rules.mjs';
import { prepareProjects, readinessOf, recordReadiness, setYolo, setYoloProject, yoloProjects } from '../src/cli/work/yolo.mjs';
import { commit, git, withOrigin } from './helpers/work-fixture.mjs';
import {
  allReady, brokenRun, describe, finished, itemsOf, makeReady, modeledChange, NOW, readinessItem, reworked, scored, stateOf, suiteSaying, survey, withSpec, workspace, writeRun,
} from './helpers/yolo-fixture.mjs';

const HOUR = 3600000;
const DAY = 24 * HOUR;
const COVERAGE = 'yolo:raise:coverage:2026-06-01';
const itemOf = (h, { id }, slug = 'api') => itemsOf(h, slug).find(item => item.id === id);
const raisesOn = (h, slug = 'api') => itemsOf(h, slug).filter(({ key }) => key?.startsWith('yolo:raise:'));
const mainOf = (h, slug = 'api') => git(h.checkouts[slug], 'rev-parse', 'main');
const raise = (h, title, change = {}) => finished(h, title, { ...change, item: { key: COVERAGE, ...change.item } });
/** The commit the window asks a rating of for a change that waits, or undefined when it asks for none. */
const ratingAskedOf = (h, { id }) => yoloStatus(h.root, NOW).projects.find(({ slug }) => slug === 'api').changes.find(({ item }) => item === id)?.reviewHead;

/** A project YOLO mode is on for that is not ready, as every one starts. */
function gettingReady(t, projects) {
  const h = workspace(t, projects);
  setYolo(h.root, { on: true }, NOW);
  return h;
}

/* What is left to the user. */

test('improvement work is left to the user once it is rated and what holds it is theirs, and nothing else of it is', async t => {
  const kept = async (change, before = () => {}) => {
    const h = gettingReady(t);
    mkdirSync(join(h.checkouts.api, 'test'));
    const item = raise(h, 'Pin the totals', change);
    before(h, item);
    await survey(h);
    return leftToTheUser(h.root, NOW).has(`api:${item.id}`);
  };
  assert.equal(await kept({}), false, 'nothing holds it, so it lands on the next pass');
  assert.equal(await kept({ kind: 'feature' }), true, 'its review calls it a feature, a kind the user keeps');
  assert.equal(await kept({}, (h, { id }) => updateItem(h.root, 'api', id, { review: null }, NOW)), false, 'it is still to be rated');
  assert.equal(await kept({ numbers: { coverage: 2 } }), false, 'its own agent can raise it');
  const raises = { count: 2, head: 'a'.repeat(40), rate: 5 };
  assert.equal(await kept({ numbers: { coverage: 2 } }, (h, { id }) => updateItem(h.root, 'api', id, { raises }, NOW)), true, 'it went back twice');
  assert.equal(await kept({ kind: 'feature' }, h => setYoloProject(h.root, 'api', false, NOW)), false, 'YOLO mode is off there');
  // Tests alone are the proof lane's to land, whatever a review calls them.
  assert.equal(await kept({ kind: 'feature', file: 'totals.test.js', text: 'pinned\n' }), true, 'not a test the lane knows');
  assert.equal(await kept({ kind: 'feature', file: 'test/totals.test.js', text: 'pinned\n' }), false, 'the lane checks it on its next pass');
  assert.equal(await kept({ kind: 'feature' }, h => pauseWork(h.root, 'api')), false, 'the project is paused');

  // Any other change is the user's as it always was, and is not improvement work.
  const h = gettingReady(t);
  finished(h, 'Fix login', { kind: 'feature' });
  await survey(h);
  assert.equal(leftToTheUser(h.root, NOW).size, 0);
});

test('one that waits for a model of a state machine is the user\'s once its agent was asked for that model and left none', async t => {
  const kept = async (change, before = () => {}) => {
    const h = gettingReady(t);
    recordMachines(h.root, 'api', { machines: [{ name: 'Checkout', files: ['app.txt'] }] }, { tlc: true, now: NOW });
    const item = raise(h, 'Pin the totals', { file: 'app.txt', text: 'two\n', ...change });
    before(h, item);
    await survey(h);
    return leftToTheUser(h.root, NOW).has(`api:${item.id}`);
  };
  const asked = (h, { id, head }) => updateItem(h.root, 'api', id, { modelAsked: null, modelAskedFor: head }, NOW);
  assert.equal(await kept({}), false, 'the next pass sends it back for the model');
  assert.equal(await kept({}, asked), true, 'it went back for the model at this review');
  assert.equal(await kept({ file: 'other.txt' }, asked), false, 'it left the model, so nothing holds it and it lands on the next pass');
  // A model is asked for only once nothing else holds the change, so what else holds it says whose it is.
  assert.equal(await kept({ numbers: { coverage: 2 } }), false, 'its own agent can raise it first');
  const raises = { count: 2, head: 'a'.repeat(40), rate: 5 };
  assert.equal(await kept({ numbers: { coverage: 2 } }, (h, { id }) => updateItem(h.root, 'api', id, { raises }, NOW)), true, 'nobody is going to ask for it');
});

test('one nobody rated is the user\'s at once where their own rules hold it, and no rating is spent on it', async t => {
  const h = gettingReady(t);
  setYoloRules(h.root, null, { mostLines: 2 });
  const large = raise(h, 'Pin the totals', { file: 'totals.txt', text: 'one\ntwo\nthree\n' });
  const small = finished(h, 'Pin the refunds', { item: { key: 'yolo:raise:proof:2026-06-01' } });
  for (const { id } of [large, small]) updateItem(h.root, 'api', id, { review: null }, NOW);
  await survey(h);
  assert.deepEqual([...leftToTheUser(h.root, NOW)], [`api:${large.id}`]);
  assert.deepEqual([ratingAskedOf(h, large), ratingAskedOf(h, small)], [undefined, small.head]);
});

test('one that conflicts with the default branch is not the user\'s yet: Hobkin files its rebase', async t => {
  const h = gettingReady(t);
  const item = raise(h, 'Pin the totals', { kind: 'feature', file: 'app.txt', text: 'two\n' });
  commit(h.checkouts.api, 'app.txt', 'three\n');
  await survey(h);
  assert.equal(leftToTheUser(h.root, NOW).has(`api:${item.id}`), false);
  assert.ok(itemsOf(h).some(({ kind, branch }) => kind === 'pr-fix' && branch === item.branch));
});

test('a branch Hobkin made to raise a project is offered as a pull request only once it is left to the user', async t => {
  const h = gettingReady(t);
  setProjectPrMode(h.root, 'api', 'published');
  withOrigin(h.base, h.checkouts.api);
  const lands = raise(h, 'Pin the totals');
  const theirs = finished(h, 'Pin the refunds', { kind: 'feature', item: { key: 'yolo:raise:proof:2026-06-01' } });
  await survey(h);
  const calls = [];
  const gh = async args => {
    calls.push(args.slice(0, 2).join(' '));
    return args[1] === 'create' ? 'https://github.invalid/the-user/api/pull/9\n' : '[]';
  };
  const opened = await openReadinessPulls(h.root, { gh, waits: leftToTheUser(h.root, NOW), now: NOW });

  assert.deepEqual(opened, [{ slug: 'api', id: theirs.id }]);
  assert.deepEqual([stateOf(h, theirs), stateOf(h, lands)], ['pr', 'branch']);
  assert.equal(calls.filter(call => call === 'pr create').length, 1);
});

/* The next improvement. */

test('the next improvement is filed from what Hobkin found on the default branch, only while Work mode runs and YOLO mode is on', async t => {
  const h = gettingReady(t, ['api', 'web']);
  const { suite } = suiteSaying(({ slug }) => (slug === 'api' ? 'failed' : 'passed'));
  for (const now of [NOW, NOW]) await checkBar(h.root, { projects: yoloProjects(h.root), suite, now });

  writeMode(h.root, { enabled: false });
  assert.deepEqual(fileImprovements(h.root, { left: new Set(), now: NOW }), [], 'Work mode is off');
  writeMode(h.root, { enabled: true });
  setYolo(h.root, { on: false }, NOW);
  assert.deepEqual(fileImprovements(h.root, { left: new Set(), now: NOW }), [], 'YOLO mode is off');
  setYolo(h.root, { on: true }, NOW);

  setYoloRules(h.root, null, { deletedTestsMayMerge: true });
  const [filed, ...rest] = fileImprovements(h.root, { left: new Set(), now: NOW });
  assert.deepEqual([filed.slug, rest], ['api', []]);
  const item = itemOf(h, filed);
  assert.equal(item.key, `yolo:raise:suite:${mainOf(h).slice(0, 12)}:${new Date(NOW).toISOString().slice(0, 10)}`);
  assert.match(item.brief, /2 tests fail: refunds, totals\./);
  assert.match(item.brief, /at most 300 lines added or deleted, tests included, and at most 2 areas of the code/, 'the size that lands by itself is the user\'s');
  assert.doesNotMatch(item.brief, /It waits for the user/, 'and so is whether it may change the checks');
});

test('a model is raised only where it breaks on the default branch', async t => {
  const h = gettingReady(t);
  withSpec(h);
  await survey(h);
  const filed = () => fileImprovements(h.root, { left: new Set(), now: NOW }).map(each => itemOf(h, each).key);
  writeRun(h, 'main-holds', { head: mainOf(h) });
  assert.deepEqual(filed(), []);
  writeRun(h, 'main-broke', { head: mainOf(h), ...brokenRun, finished: new Date(NOW + HOUR).toISOString() });
  assert.deepEqual(filed(), ['yolo:raise:model:WorkItem.tla:2026-06-01']);
});

test('one left to the user does not hold the next, and the scores its reviews keep missing say what it is', async t => {
  const h = gettingReady(t);
  const low = title => finished(h, title, { numbers: { visibility: 2 } });
  for (const title of ['Fix login', 'Fix logout', 'Fix totals']) low(title);
  const theirs = raise(h, 'Pin the totals', { kind: 'feature' });
  await survey(h);
  assert.deepEqual(fileImprovements(h.root, { left: new Set(), now: NOW }), [], 'one is under way');
  const left = leftToTheUser(h.root, NOW);
  assert.deepEqual([...left], [`api:${theirs.id}`]);
  const [filed] = fileImprovements(h.root, { left, now: NOW });
  assert.match(itemOf(h, filed).key, /^yolo:raise:visibility:/);
});

/**
 * A project that is ready with nothing recorded of its monitoring, and changes with a low visibility, from a rule that scored them so for that
 * unless `byRule` is off, with how long after the readiness work ended.
 */
function ratedBlind(t, { count = 3, parts, days = 1, byRule = true } = {}) {
  const h = gettingReady(t);
  const { tests, rollback, deploy } = allReady();
  makeReady(h, 'api', parts ?? { tests, rollback, deploy });
  const at = new Date(NOW + days * DAY).toISOString();
  for (const title of ['Fix login', 'Fix logout', 'Fix totals'].slice(0, count)) {
    const { id } = finished(h, title);
    const { review } = itemOf(h, { id });
    updateItem(h.root, 'api', id, { review: { ...review, at, scores: { ...review.scores, visibility: { score: 3, evidence: 'Nothing is known of its monitoring.', ...(byRule ? { byRule } : {}) } } } }, NOW);
  }
  h.look = (now = NOW + 8 * DAY) => fileImprovements(h.root, { left: new Set(), now }).map(({ title }) => title);
  return h;
}

test('a ready project whose monitoring nobody looked at gets its readiness work once more, since no change there could ever meet the bar', t => {
  const h = ratedBlind(t);
  const before = readinessItem(h);
  assert.equal(readinessOf(h.root, 'api').ready, true);
  assert.deepEqual(h.look(NOW + 6 * DAY), [], 'it ended less than a week ago');
  assert.deepEqual(h.look(), ['Get api ready for YOLO mode']);
  const { state, branch, attempts } = readinessItem(h);
  assert.deepEqual([state, attempts], ['open', 0]);
  assert.notEqual(branch, before.branch ?? null);
  assert.deepEqual(h.look(), [], 'once');

  // It ended again with nothing found, so what was rated before that says nothing new.
  updateItem(h.root, 'api', before.id, { state: 'done' }, NOW + 9 * DAY);
  assert.deepEqual(h.look(NOW + 20 * DAY), []);
});

test('readiness work is not started once more for fewer than three such ratings, for a project whose monitoring is known, or against the user\'s word', t => {
  const { tests, rollback, deploy, logs } = allReady();
  assert.deepEqual(ratedBlind(t, { count: 2 }).look(), []);
  assert.deepEqual(ratedBlind(t, { parts: { tests, rollback, deploy, logs } }).look(), []);
  assert.deepEqual(ratedBlind(t, { byRule: false }).look(), ['Make a regression on api show sooner'], 'a score its reviews gave is raised as one');
  const after = change => {
    const h = ratedBlind(t);
    updateItem(h.root, 'api', readinessItem(h).id, change, NOW);
    writeMode(h.root, { queueSkipped: [`item:api:${readinessItem(h).id}`] });
    return h;
  };
  assert.deepEqual(after({ state: 'declined' }).look(), []);
  assert.deepEqual(after({ state: 'open' }).look(), [], 'the user set it aside in the queue');

  // Hobkin itself set aside one whose runs got nowhere.
  const stopped = { held: true, record: 'unchanged', misses: 2, notices: ['hold:no-progress'] };
  assert.deepEqual(after({ state: 'open', workCheckpoint: { ...stopped, record: 'waiting' } }).look(), [], 'it waits for the user\'s answer');
  const h = after({ state: 'open', workCheckpoint: stopped });
  assert.deepEqual(h.look(), ['Get api ready for YOLO mode']);
  assert.deepEqual([readinessItem(h).workCheckpoint, readMode(h.root).queueSkipped], [null, []]);
});

/* The owner's survey. */

test('the owner\'s survey checks the tests, lands what passed them, and files the next improvement, in that order', async t => {
  const h = gettingReady(t);
  const fix = finished(h, 'Zero the total', { item: { key: 'yolo:raise:suite:000000000000' } });
  const mends = `${fix.branch.replaceAll('/', '-')}.txt`;
  describe(h, fix);
  const { suite, runs } = suiteSaying(({ commit: sha }) => (git(h.checkouts.api, 'ls-tree', '--name-only', sha).includes(mends) ? 'passed' : 'failed'));
  const seen = [];
  const director = new WorkDirector({ root: h.root, now: () => NOW, gh: async () => '[]', onChange: () => seen.push(raisesOn(h).length), suite });
  const before = mainOf(h);
  director.surveyWork();
  await director.surveying;

  assert.equal(runs[0], before, 'the default branch first');
  assert.equal(stateOf(h, fix), 'merged');
  assert.deepEqual([runs[1], readBar(h.root, 'api').tests.state], [mainOf(h), 'passed']);
  assert.equal(readinessOf(h.root, 'api').parts.tests.state, 'done');
  assert.deepEqual(raisesOn(h).map(({ id }) => id), [fix.id], 'what it was filed for is done, so nothing follows it');
  assert.ok(seen.length > 0, 'the window hears of it');
});

test('the report of a survey names the improvement that very survey filed', async t => {
  const h = gettingReady(t);
  const { suite } = suiteSaying(() => 'failed');
  const director = new WorkDirector({ root: h.root, now: () => NOW, gh: async () => '[]', suite });
  director.surveyWork();
  await director.surveying;
  const { body } = yoloReports(h.root, new Set()).find(({ scheduleId }) => scheduleId === 'work.api.yolo');
  assert.match(body, /- "Fix the failing tests on api": queued to be built\./);
});

test('with Work mode off or YOLO mode off the survey runs no suite, files nothing and lands nothing', async t => {
  for (const off of [h => writeMode(h.root, { enabled: false }), h => setYolo(h.root, { on: false }, NOW), h => setYoloProject(h.root, 'api', false, NOW)]) {
    const h = gettingReady(t);
    makeReady(h);
    const change = finished(h, 'Fix login');
    describe(h, change);
    off(h);
    const { suite, runs } = suiteSaying(() => 'failed');
    const before = [mainOf(h), itemsOf(h).length];
    const director = new WorkDirector({ root: h.root, now: () => NOW, gh: async () => '[]', suite });
    director.surveyWork();
    await director.surveying;
    assert.deepEqual([runs, mainOf(h), itemsOf(h).length, stateOf(h, change)], [[], ...before, 'branch']);
  }
});

test('Hobkin closing ends the tests a survey runs, and nothing lands or is filed for them', async t => {
  const h = gettingReady(t);
  const change = raise(h, 'Pin the totals');
  describe(h, change);
  let director;
  const { suite, runs } = suiteSaying(({ signal }) => {
    director.close();
    assert.equal(signal.aborted, true);
    return 'unknown';
  });
  director = new WorkDirector({ root: h.root, now: () => NOW, gh: async () => '[]', suite });
  director.surveyWork();
  await director.surveying;
  assert.deepEqual([runs.length, readBar(h.root, 'api'), stateOf(h, change)], [1, null, 'branch']);
});

test('proof work a run left may start again before the tests of the survey end', async t => {
  const h = gettingReady(t);
  const director = new WorkDirector({ root: h.root, now: () => NOW, gh: async () => '[]' });
  director.proofItems.add('api:1');
  let held = null;
  director.suite = suiteSaying(() => {
    held = director.proofItems.has('api:1');
    return 'passed';
  }).suite;
  director.surveyWork();
  await director.surveying;
  assert.equal(held, false);
});

/* A low rating goes back to its agent. */

test('a change that rates too low goes back to its agent, comes back rated higher, and lands', async t => {
  const h = gettingReady(t);
  makeReady(h);
  const change = finished(h, 'Fix login', { numbers: { coverage: 3 } });
  await survey(h);
  const { suite, runs } = suiteSaying(() => 'passed');
  assert.deepEqual(await yoloPass(h.root, { now: NOW, suite }), []);
  assert.deepEqual([stateOf(h, change), itemOf(h, change).raiseAsked.needs, runs], ['open', ['coverage scored 3, under 5'], []]);
  assert.deepEqual(itemOf(h, change).raiseAsked.limits, { mostLines: 300, mostAreas: 2, checksStay: true }, 'it is told what would keep it from landing');
  assert.deepEqual(readMode(h.root).queueNext, [`item:api:${change.id}`]);
  assert.deepEqual(closingItems(h.root).map(({ item, doing }) => [item, doing]), [[change.id, 'putting right what holds it back']], 'the user sees it is not forgotten');

  // Its agent adds the test, and Change Review rates the new commit.
  git(h.checkouts.api, 'switch', '-q', change.branch);
  commit(h.checkouts.api, 'login.test.txt', 'covered\n');
  git(h.checkouts.api, 'switch', '-q', 'main');
  const head = git(h.checkouts.api, 'rev-parse', change.branch);
  updateItem(h.root, 'api', change.id, { state: 'branch' }, NOW);
  await new WorkDirector({ root: h.root, now: () => NOW, gh: async () => '[]' }).itemFinished('api', itemOf(h, change));
  assert.deepEqual([itemOf(h, change).raiseAsked, itemOf(h, change).raises.count], [null, 1], 'its run did what it was asked, and the try is counted');
  await survey(h);
  recordGrades(h.root, 'api', change.id, { kind: 'bug-fix', head, base: git(h.checkouts.api, 'merge-base', 'main', head), scores: scored() }, NOW);

  assert.equal((await yoloPass(h.root, { now: NOW, suite })).length, 1);
  assert.equal(stateOf(h, change), 'merged');
});

test('a change whose model breaks goes back before anyone rates it, once, and is then the user\'s', async t => {
  const h = gettingReady(t);
  makeReady(h);
  withSpec(h);
  const change = modeledChange(h, 'Fix the item');
  updateItem(h.root, 'api', change.id, { review: null }, NOW);
  const breaks = head => writeRun(h, `broke-${head.slice(0, 7)}`, { ...brokenRun, head, item: change.id });
  const pass = () => yoloPass(h.root, { now: NOW, suite: suiteSaying(() => 'passed').suite });
  await survey(h);
  breaks(change.head);
  assert.equal(ratingAskedOf(h, change), undefined, 'a rating would say nothing its agent does not have to put right first');
  await pass();
  const { state, raiseAsked } = itemOf(h, change);
  assert.deepEqual([state, raiseAsked.rate, raiseAsked.items], ['open', null, []]);
  assert.match(raiseAsked.needs.join(), /^its model WorkItem\.tla breaks at this commit/);

  // Its run changed something else, so the model breaks at the new commit too, and still nobody rated it.
  reworked(h, change, 'other.txt');
  updateItem(h.root, 'api', change.id, { review: null }, NOW);
  await survey(h);
  breaks(git(h.checkouts.api, 'rev-parse', change.branch));
  await pass();
  assert.deepEqual([stateOf(h, change), itemOf(h, change).raises.count, ratingAskedOf(h, change)], ['branch', 1, undefined]);
});

test('a machine no model covers yet keeps no rating away from a change: its model is asked for once it is rated', async t => {
  const h = gettingReady(t);
  makeReady(h);
  recordMachines(h.root, 'api', { machines: [{ name: 'Checkout', files: ['app.txt'] }] }, { tlc: true, now: NOW });
  const change = finished(h, 'Fix checkout', { file: 'app.txt', text: 'two\n' });
  updateItem(h.root, 'api', change.id, { review: null }, NOW);
  await survey(h);
  await yoloPass(h.root, { now: NOW, suite: suiteSaying(() => 'passed').suite });
  assert.deepEqual([stateOf(h, change), ratingAskedOf(h, change)], ['branch', change.head]);
});

test('tests alone that fail in the lane that would land them go back to their agent once, and are then the user\'s', async t => {
  const h = gettingReady(t);
  setSafety(h.root, 'on');
  mkdirSync(join(h.checkouts.api, 'test'));
  const change = raise(h, 'Pin the totals', { file: 'test/totals.test.js', text: 'pinned\n' });
  updateItem(h.root, 'api', change.id, { review: null }, NOW);
  describe(h, change);
  const why = 'its test test/totals.test.js fails at this commit: pins the total';
  const proofTools = { check: async () => null, test: async () => ({ why }) };
  let clock = NOW;
  const director = new WorkDirector({ root: h.root, now: () => clock, gh: async () => '[]', suite: suiteSaying(() => 'passed').suite, proofTools });
  const surveyed = async () => {
    clock += HOUR;
    director.surveyWork();
    await director.surveying;
    return itemOf(h, change);
  };
  // What that lane found holds it alone, so a switch that is off and a pause are asked for by themselves.
  setYoloProject(h.root, 'api', false, NOW);
  assert.equal((await surveyed()).state, 'branch');
  setYoloProject(h.root, 'api', true, NOW);
  setProjectPaused(h.root, 'api', true);
  assert.equal((await surveyed()).state, 'branch');
  setProjectPaused(h.root, 'api', false);

  const sent = await surveyed();
  assert.deepEqual([sent.state, sent.raiseAsked?.needs], ['open', [`it is proof work, which lands once Hobkin's own checks pass: ${why}`]]);

  reworked(h, change, 'test/more.test.js');
  updateItem(h.root, 'api', change.id, { review: null }, NOW);
  const { state, raises } = await surveyed();
  assert.deepEqual([state, raises.count, leftToTheUser(h.root, NOW).has(`api:${change.id}`)], ['branch', 1, true]);
});

test('a change held by anything the user keeps is not sent back, whatever else its agent could raise', async t => {
  const cases = {
    'a kind': { kind: 'feature' },
    'a path': { file: 'deploy.txt', text: 'now\n' },
    'a size': { rules: { mostLines: 1 }, text: 'one\ntwo\nthree\n', file: 'long.txt' },
  };
  for (const [what, { rules, ...change }] of Object.entries(cases)) {
    const h = gettingReady(t);
    makeReady(h);
    if (rules) setYoloRules(h.root, null, rules);
    const item = finished(h, 'Fix login', { ...change, numbers: { coverage: 3 } });
    await survey(h);
    await yoloPass(h.root, { now: NOW, suite: suiteSaying(() => 'passed').suite });
    assert.deepEqual([stateOf(h, item), itemOf(h, item).raiseAsked], ['branch', undefined], what);
  }
});

test('one change goes back on a project at a time', async t => {
  const h = gettingReady(t);
  makeReady(h);
  const low = ['Fix login', 'Fix logout', 'Fix totals'].map(title => finished(h, title, { numbers: { coverage: 3 } }));
  await survey(h);
  const pass = () => yoloPass(h.root, { now: NOW, suite: suiteSaying(() => 'passed').suite });
  const back = () => low.filter(change => stateOf(h, change) === 'open');
  await pass();
  await pass();
  assert.equal(back().length, 1);
  updateItem(h.root, 'api', back()[0].id, { state: 'declined', raiseAsked: null }, NOW);
  await pass();
  assert.equal(back().length, 1, 'the next one takes its turn');
});

/* The readiness run. */

test('a readiness run records the parts it finished, and the ones it does not send stay as they were', t => {
  const h = gettingReady(t);
  const { id } = readinessItem(h);
  updateItem(h.root, 'api', id, { state: 'doing' }, NOW);
  const states = () => Object.fromEntries(Object.entries(readinessOf(h.root, 'api').parts).map(([name, { state, recorded = false }]) => [name, recorded ? state : null]));

  recordReadiness(h.root, 'api', { logs: allReady().logs }, NOW);
  assert.deepEqual([states().logs, states().errors, states().tests], ['done', null, null]);
  recordReadiness(h.root, 'api', { errors: { notApplicable: 'It is a library.' }, tests: allReady().tests }, NOW + HOUR);
  assert.deepEqual([states().logs, states().errors, states().tests], ['done', 'done', 'done']);

  assert.throws(() => recordReadiness(h.root, 'api', {}, NOW), /Send one or more of these parts/);
  assert.throws(() => recordReadiness(h.root, 'api', { models: { ready: true, how: 'They hold.' } }, NOW), /Not a part: models/);
  assert.throws(() => recordReadiness(h.root, 'api', { logs: allReady().logs, errors: { ready: false } }, NOW), /errors/);
  assert.equal(states().logs, 'done', 'a refused record changes nothing');
});

test('a readiness item held for no progress starts afresh once for new directions, and one that waits on the user does not', t => {
  const stopped = { held: true, record: 'unchanged', misses: 2, notices: ['hold:no-progress'] };
  const after = (workCheckpoint, brief = 'What it was asked before.') => {
    const h = gettingReady(t);
    const { id } = readinessItem(h);
    writeMode(h.root, { queueSkipped: [`item:api:${id}`] });
    updateItem(h.root, 'api', id, { brief, attempts: 2, workCheckpoint }, NOW);
    prepareProjects(h.root, NOW + HOUR);
    return { h, item: readinessItem(h), skipped: readMode(h.root).queueSkipped.length };
  };
  const { h, item, skipped } = after(stopped);
  assert.deepEqual([item.workCheckpoint, item.attempts, item.state, skipped], [null, 0, 'open', 0]);
  assert.match(item.brief, /Hobkin runs the project's own tests/);

  // Held again on the same words, it stays held.
  updateItem(h.root, 'api', item.id, { workCheckpoint: stopped }, NOW + 2 * HOUR);
  prepareProjects(h.root, NOW + 3 * HOUR);
  assert.deepEqual(readinessItem(h).workCheckpoint, stopped);

  for (const waiting of [{ ...stopped, record: 'waiting' }, { ...stopped, blockedOn: { condition: 'The key is there.' } }]) {
    const { item: asked, skipped: still } = after(waiting);
    assert.deepEqual([asked.workCheckpoint, still], [waiting, 1]);
  }
});

/* The safety net. */

test('safety work follows YOLO mode until the user says otherwise by name', t => {
  const h = workspace(t, ['api', 'web']);
  const filed = (now = NOW) => fileSafetyWork(h.root, { now }).map(({ slug }) => slug);
  assert.deepEqual(filed(), [], 'YOLO mode is off');

  setYolo(h.root, { on: true }, NOW);
  setYoloProject(h.root, 'web', false, NOW);
  writeMode(h.root, { enabled: false });
  assert.deepEqual(filed(), [], 'Work mode is off');
  writeMode(h.root, { enabled: true });
  assert.deepEqual(filed(), ['api']);
  assert.equal(readItems(h.root, 'web').some(({ key }) => key?.startsWith('safety:')), false);

  // The user's own word stands over the switch, both ways, and taking it back follows the switch again.
  for (const { id } of readItems(h.root, 'api').filter(({ key }) => key?.startsWith('safety:'))) updateItem(h.root, 'api', id, { state: 'merged' }, NOW);
  setSafety(h.root, 'off');
  assert.deepEqual(filed(NOW + DAY), []);
  setSafety(h.root, 'on', { slug: 'web' });
  assert.deepEqual(filed(NOW + DAY), ['web']);
  setSafety(h.root, null);
  assert.deepEqual(filed(NOW + DAY), ['api']);
});
