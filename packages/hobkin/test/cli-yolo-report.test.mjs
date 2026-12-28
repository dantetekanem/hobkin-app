import assert from 'node:assert/strict';
import { test } from 'node:test';
import { join } from 'node:path';
import { atomicJson } from '../src/cli/config.mjs';
import { handDecision, openDecisions } from '../src/cli/decisions.mjs';
import { writeYoloReports, yoloReports, yoloStatus } from '../src/cli/work/yolo-report.mjs';
import { recordReadiness, setYolo, setYoloProject } from '../src/cli/work/yolo.mjs';
import { setYoloRules } from '../src/cli/work/yolo-rules.mjs';
import { fileItem, skipInQueue, updateItem, writeMode } from '../src/cli/work/store.mjs';
import { readUnmerged, surveyUnmerged } from '../src/cli/work/unmerged.mjs';
import { keepBar } from '../src/cli/work/bar.mjs';
import { yoloPass } from '../src/cli/work/yolo-pass.mjs';
import { git } from './helpers/work-fixture.mjs';
import { codeHost } from './helpers/code-host.mjs';
import { allReady, finished, itemsOf, makeReady, NOW, readinessItem, scored, survey, workspace } from './helpers/yolo-fixture.mjs';

const report = h => yoloReports(h.root, new Set()).find(({ scheduleId }) => scheduleId === 'work.api.yolo');
const write = (h, now = NOW) => writeYoloReports(h.root, { now });
/** One section of the report, without its heading, or null when it has none. */
const section = (h, heading) => {
  write(h);
  const found = report(h).body.split(/^## /m).find(block => block.startsWith(`${heading}\n`));
  return found ? found.slice(heading.length).trim() : null;
};

test('reports distinguish enabled and ready from active; unchanged reports are not repeated', t => {
  const h = workspace(t);
  assert.deepEqual(write(h), []);
  setYolo(h.root, { on: true }, NOW);
  write(h);
  assert.match(report(h).body, /YOLO mode is on.*not ready/);
  assert.deepEqual(write(h, NOW + 1), []);

  makeReady(h);
  write(h, NOW + 2);
  assert.match(report(h).body, /YOLO mode is active.*ready/);
  writeMode(h.root, { pausedAt: new Date(NOW).toISOString() });
  write(h, NOW + 3);
  assert.match(report(h).body, /YOLO mode is on.*ready.*work mode is paused/);
  setYoloProject(h.root, 'api', false, NOW + 4);
  write(h, NOW + 4);
  assert.match(report(h).body, /YOLO mode is off on api.*ready/);
  setYolo(h.root, { on: false }, NOW + 5);
  write(h, NOW + 5);
  assert.match(report(h).body, /YOLO mode is off globally.*ready/);
  assert.deepEqual(write(h, NOW + 6), []);
});

test('home opt-out suppresses publication even when status changes', t => {
  const h = workspace(t);
  writeMode(h.root, { automaticYoloReports: false });
  setYolo(h.root, { on: true }, NOW);
  assert.deepEqual(write(h), []);
  makeReady(h);
  assert.deepEqual(write(h, NOW + 1), []);
  assert.deepEqual(yoloReports(h.root, new Set()), []);
  assert.ok(yoloStatus(h.root, NOW + 1).projects.some(project => project.slug === 'api'));
});

test('a low-rated draft PR is ineligible for more than the PR switch', async t => {
  const h = workspace(t);
  makeReady(h);
  const change = finished(h, 'Cleanup worker', { kind: 'performance', numbers: { coverage: 2, proof: 3, safety: 7, visibility: 4, rollback: 9 } });
  const host = codeHost({ number: 7, branch: change.branch, head: change.head, baseRefOid: git(h.checkouts.api, 'rev-parse', 'main') });
  host.view.isDraft = true;
  updateItem(h.root, 'api', change.id, { state: 'pr', pr: host.url }, NOW);
  await surveyUnmerged(h.root, { now: NOW, gh: host.gh, reviews: `${h.base}/no-reviews` });

  // Replay a surveyed non-Hobkin branch, as in the Nov 26 report. Its draft status is still known.
  const branch = 'feature/cleanup-worker';
  const surveyed = readUnmerged(h.root);
  surveyed.projects.api.open.find(unit => unit.kind === 'pr' && unit.branch === change.branch).branch = branch;
  atomicJson(join(h.root, 'work', 'unmerged.json'), surveyed);
  updateItem(h.root, 'api', change.id, { branch }, NOW);
  write(h);
  const body = report(h).body;
  assert.match(body, /Cleanup worker.*rated 5/);
  assert.match(body, /automatic PR merges are off/);
  for (const reason of [
    'its pull request is not on a branch of Hobkin\'s own',
    'its pull request is a draft',
    'its general rate is 5, under 8',
    'coverage scored 2, under 5',
    'proof scored 3, under 5',
    'safety scored 7, under 8',
    'visibility scored 4, under 7',
  ]) {
    assert.ok(body.includes(reason), reason);
  }
  assert.doesNotMatch(body, /merges by itself once that is turned on/);
  setYoloRules(h.root, 'api', { mergePulls: true });
  write(h, NOW + 1);
  assert.doesNotMatch(report(h).body, /automatic PR merges are off/);
  assert.match(report(h).body, /its pull request is a draft/);
  assert.match(report(h).body, /its general rate is 5, under 8/);
  assert.equal(host.merges().length, 0, 'reporting never merges a PR');
});

test('an otherwise eligible own PR still needs fresh host checks and the project pass limit', async t => {
  const h = workspace(t);
  makeReady(h);
  const change = finished(h, 'Fix login');
  const host = codeHost({ number: 7, branch: change.branch, head: change.head, baseRefOid: git(h.checkouts.api, 'rev-parse', 'main') });
  updateItem(h.root, 'api', change.id, { state: 'pr', pr: host.url }, NOW);
  await surveyUnmerged(h.root, { now: NOW, gh: host.gh, reviews: `${h.base}/no-reviews` });
  write(h);
  assert.match(report(h).body, /Fix login.*Not eligible for automatic merge: automatic PR merges are off/);

  setYoloRules(h.root, 'api', { mergePulls: true });
  write(h, NOW + 1);
  assert.match(report(h).body, /Fix login.*Eligible subject to fresh code-host checks and the pass limit/);
  assert.equal(host.merges().length, 0);
});

test('status projects the exact surveyed head only while a native grade is the sole change hold', async t => {
  const h = workspace(t);
  makeReady(h);
  const change = finished(h, 'Fix login');
  const host = codeHost({ number: 7, branch: change.branch, head: change.head, baseRefOid: git(h.checkouts.api, 'rev-parse', 'main') });
  const status = () => yoloStatus(h.root, NOW).projects.find(project => project.slug === 'api').changes.find(item => item.item === change.id);
  const survey = () => surveyUnmerged(h.root, { now: NOW, gh: host.gh, reviews: `${h.base}/no-reviews` });
  await survey();
  assert.equal(status().reviewHead, undefined, 'a current native grade needs no review');
  updateItem(h.root, 'api', change.id, { review: { by: 'change-review', kind: 'bug-fix', scores: scored({ safety: 2 }), head: change.head, base: git(h.checkouts.api, 'merge-base', 'main', change.head) } }, NOW);
  assert.equal(status().reviewHead, undefined, 'a low current grade is not replaced');
  updateItem(h.root, 'api', change.id, { review: { by: 'change-review', kind: 'bug-fix', scores: scored(), head: '0'.repeat(40), base: git(h.checkouts.api, 'merge-base', 'main', change.head) } }, NOW);
  assert.equal(status().reviewHead, change.head, 'stale grades need the surveyed head');
  updateItem(h.root, 'api', change.id, { review: null }, NOW);
  assert.equal(status().reviewHead, change.head);
  updateItem(h.root, 'api', change.id, { state: 'pr', pr: host.url }, NOW);
  await survey();
  assert.equal(status().reviewHead, undefined, 'PR merges are off');
  setYoloRules(h.root, 'api', { mergePulls: true });
  assert.equal(status().reviewHead, change.head);
  updateItem(h.root, 'api', change.id, { yoloPull: { head: change.head, why: 'the code host blocked this merge' } }, NOW);
  assert.equal(status().reviewHead, undefined, 'the last pass recorded a host hold at this head');
  updateItem(h.root, 'api', change.id, { yoloPull: null }, NOW);
  host.view.isDraft = true;
  await survey();
  assert.equal(status().reviewHead, undefined, 'draft PRs cannot merge');
});

test('a visibility a rule set is asked for again once something of the monitoring is known, whatever else is low, and one the review gave is not', async t => {
  const h = workspace(t, ['api', 'web']);
  makeReady(h);
  // Nobody has looked at the monitoring of this one.
  const { tests, rollback, deploy } = allReady();
  makeReady(h, 'web', { tests, rollback, deploy });
  const changes = { api: finished(h, 'Fix login'), web: finished(h, 'Fix logout', { slug: 'web' }) };
  await survey(h);
  const asked = (visibility, { slug = 'api', numbers } = {}) => {
    const { id, head } = changes[slug];
    const scores = { ...scored(numbers), visibility: { evidence: 'Set by a rule, or not.', ...visibility } };
    updateItem(h.root, slug, id, { review: { by: 'change-review', kind: 'bug-fix', scores, head, base: git(h.checkouts[slug], 'merge-base', 'main', head) } }, NOW);
    const { reviewHead } = yoloStatus(h.root, NOW).projects.find(project => project.slug === slug).changes.find(({ item }) => item === id);
    return reviewHead === undefined ? false : reviewHead === head;
  };

  assert.equal(asked({ score: 3, byRule: true }), true);
  assert.equal(asked({ score: 3, byRule: true }, { numbers: { coverage: 3 } }), true, 'it goes back to its agent for the rest only once this is known');
  assert.equal(asked({ score: 3, byRule: true }, { slug: 'web' }), false, 'nothing of its monitoring is known yet');
  assert.equal(asked({ score: 10, byRule: true }), false, 'nothing that runs changed');
  assert.equal(asked({ score: 3 }), false, 'the review saw the monitoring');
});

test('a shared optional setup action appears once and independent gaps are still reported', t => {
  const h = workspace(t);
  const shared = { user: { title: 'Set up error mail', step: 'Set up the email rule.' } };
  makeReady(h, 'api', allReady({ errors: shared, alerts: shared, performance: { user: { title: 'Set up metrics', step: 'Record a latency baseline.' } } }));
  write(h);
  const body = report(h).body;
  assert.match(body, /holding nothing back/);
  assert.match(body, /Error tracking, Alerts: waits on you: Set up error mail/);
  assert.equal(body.split('Set up error mail').length, 2);
  assert.match(body, /Performance metrics: waits on you: Set up metrics/);
  assert.deepEqual(write(h, NOW + 1), []);

  const action = openDecisions(h.root).find(decision => decision.tldr === 'Set up error mail');
  handDecision(h.root, action.id, NOW + 2);
  write(h, NOW + 3);
  const handed = report(h).body;
  assert.match(handed, /Error tracking, Alerts: Set up error mail — handed to Hobkin; no resolution recorded/);
  assert.doesNotMatch(handed, /waits on you: Set up error mail/);
  assert.match(handed, /Performance metrics: waits on you: Set up metrics/);
  assert.deepEqual(write(h, NOW + 4), []);
});

/* What pulls the ratings down, and what is being built to raise them (106-self-improvement). */

test('the report and Work status say which scores miss their floor, how often, and what the reviews asked for most', t => {
  const h = workspace(t);
  makeReady(h);
  assert.equal(section(h, 'What pulls its ratings down'), 'No change was rated here yet.');

  const items = [{ at: 'src/total.mjs:12', do: 'Log a wrong total.', why: 'Nothing would show it.', gain: 3, effort: 'small' }];
  const low = (title, numbers, more = {}) => {
    const change = finished(h, title, { numbers });
    const { review } = itemsOf(h).find(({ id }) => id === change.id);
    const asked = { visibility: items, ...more };
    const scores = Object.fromEntries(Object.entries(review.scores).map(([name, score]) => [name, asked[name] ? { ...score, items: asked[name] } : score]));
    updateItem(h.root, 'api', change.id, { review: { ...review, scores } }, NOW);
  };
  low('Fix login', { visibility: 2 });
  low('Fix logout', { visibility: 3, coverage: 4 }, { coverage: [{ ...items[0], do: 'Test the empty cart' }] });
  finished(h, 'Fix totals');

  assert.equal(section(h, 'What pulls its ratings down'), `1 of the last 3 changes rated met your rate and every floor.

- Visibility missed its floor of 7 in 2 of 3, averaging 5. What would raise 2 of them: Log a wrong total.
- Coverage missed its floor of 5 in 1 of 3, averaging 8. What would raise it: Test the empty cart.`);
  const { ratings } = yoloStatus(h.root, NOW).projects[0];
  assert.deepEqual([ratings.rated, ratings.clear, ratings.criteria.map(({ name, missed }) => [name, missed])], [3, 1, [['visibility', 2], ['coverage', 1]]]);
  assert.deepEqual(ratings.criteria[0].asks, [{ do: 'Log a wrong total.', why: 'Nothing would show it.', at: 'src/total.mjs:12', times: 2 }]);
});

test('the report and Work status name the work under way to raise a project, where it stands, and with none what comes next', t => {
  const h = workspace(t);
  makeReady(h);
  const building = () => section(h, 'What Hobkin is building to raise it');
  assert.match(building(), /^Nothing right now\. Hobkin files the next one from /);
  assert.deepEqual(yoloStatus(h.root, NOW).projects[0].improving, []);

  const raise = (key, title, change = {}) => {
    const { id } = fileItem(h.root, 'api', { key, kind: 'fix', title, brief: 'What to raise.' }, NOW);
    updateItem(h.root, 'api', id, change, NOW);
    return id;
  };
  const suite = raise('yolo:raise:suite:1e451a3c7000', 'Fix the failing tests on api', { state: 'doing' });
  const skipped = raise('yolo:raise:coverage:2026-06-01', 'Cover more of api with tests');
  raise('yolo:raise:rollback:2026-06-01', 'Guard api', { state: 'stuck' });
  raise('safety:tests:orders', 'Pin down orders', { state: 'branch', branch: 'hobkin/orders' });
  raise('yolo:raise:proof:2026-05-30', 'Add the tests that prove api works', { state: 'merged' });
  assert.equal(building(), `- "Fix the failing tests on api": an agent is building it now.
- "Cover more of api with tests": queued to be built.
- "Guard api": queued to be built.
- "Pin down orders": finished, and Changes waiting to merge says what it waits for.`);
  assert.deepEqual(yoloStatus(h.root, NOW).projects[0].improving[0], { item: suite, title: 'Fix the failing tests on api', state: 'doing', key: 'yolo:raise:suite:1e451a3c7000' });

  skipInQueue(h.root, `item:api:${skipped}`);
  assert.match(building(), /- "Cover more of api with tests": set aside in the queue, so nobody is on it\./);

  writeMode(h.root, { pausedAt: new Date(NOW).toISOString() });
  updateItem(h.root, 'api', suite, { state: 'merged' }, NOW);
  for (const { id, key } of itemsOf(h)) if (/^(yolo:raise|safety):/.test(key)) updateItem(h.root, 'api', id, { state: 'declined' }, NOW);
  assert.equal(building(), 'Nothing right now, and Hobkin files nothing new while work mode is paused.');
});

test('a change back with its agent is named with why, and one that went back and still waits says so', async t => {
  const h = workspace(t);
  makeReady(h);
  const low = finished(h, 'Fix login', { numbers: { coverage: 3 } });
  await survey(h);
  await yoloPass(h.root, { now: NOW });
  assert.match(section(h, 'Changes waiting to merge'), /Back with its agent to be raised:\n\n- "Fix login": coverage scored 3, under 5\.$/);

  // Its run left it as it was, so it does not go back a second time.
  updateItem(h.root, 'api', low.id, { state: 'branch', raiseAsked: null }, NOW);
  await survey(h);
  const waiting = section(h, 'Changes waiting to merge');
  assert.match(waiting, /- "Fix login": a bug fix rated 8\.6\. Not eligible for automatic merge: coverage scored 3, under 5\. Hobkin sent it back once to raise it/);
  assert.doesNotMatch(waiting, /Back with its agent/);
});

test('a change that went back says whose it is now: its reviewer\'s, its agent\'s once more, or yours', async t => {
  const h = workspace(t);
  makeReady(h);
  const change = finished(h, 'Fix login', { numbers: { coverage: 3 } });
  await survey(h);
  const line = update => {
    updateItem(h.root, 'api', change.id, update, NOW);
    return /- "Fix login": .*/.exec(section(h, 'Changes waiting to merge'))[0];
  };
  const { review } = itemsOf(h).find(({ id }) => id === change.id);
  const once = { count: 1, head: 'c'.repeat(40), rate: 5 };
  assert.match(line({ raises: once }), /coverage scored 3, under 5\. Hobkin sent it back once to raise it, and it goes back once more when its turn comes\.$/);
  assert.match(line({ raises: { ...once, count: 2 } }), /coverage scored 3, under 5\. Hobkin sent it back twice to raise it, and it still waits for you\.$/);
  assert.match(line({ raises: once, review: null }), /its review has not rated it\. Hobkin sent it back once to raise it, and the next step is Hobkin's\.$/);
  assert.match(line({ review: { ...review, scores: scored() } }), /Eligible subject to the final merge checks and pass limit\. Hobkin sent it back once to raise it\.$/);
});

test('readiness work that is held is not said to be queued, and only what a run recorded counts as optional setup', t => {
  const h = workspace(t);
  setYolo(h.root, { on: true }, NOW);
  write(h);
  assert.match(report(h).body, /Its readiness work is queued to run\./);
  const { id } = readinessItem(h);
  updateItem(h.root, 'api', id, { workCheckpoint: { held: true, misses: 2 } }, NOW);
  skipInQueue(h.root, `item:api:${id}`);
  write(h);
  assert.match(report(h).body, /Its readiness work is held, since its runs made no progress\. Check again on the YOLO page starts it once more\./);

  // Hobkin's own check of the tests is no look at the monitoring.
  const at = new Date(NOW).toISOString();
  keepBar(h.root, 'api', { tests: { commit: 'a'.repeat(40), outcome: 'passed', line: '40 tests pass.', suites: [] }, rollback: { at, head: 'a'.repeat(40), line: 'Rehearsed.' } }, NOW);
  write(h);
  assert.doesNotMatch(report(h).body, /Optional setup/);
  updateItem(h.root, 'api', id, { state: 'doing' }, NOW);
  recordReadiness(h.root, 'api', { logs: { user: { title: 'Turn on log search', step: 'Turn it on.' } } }, NOW);
  write(h);
  assert.match(report(h).body, /Optional setup as last recorded, holding nothing back:\n\n- Searchable logs: waits on you: Turn on log search\.\n\n/);
});

test('the plan says what Hobkin checks before a change lands, and what goes back to its agent', t => {
  const h = workspace(t);
  makeReady(h);
  const kept = (outcome, line) => keepBar(h.root, 'api', { tests: { commit: 'a'.repeat(40), outcome, line, suites: [] } }, NOW);
  assert.match(section(h, 'The plan'), /- Before one lands, Hobkin runs the project's own tests on the very commit that would land, and one that fails lands nothing\.\n/);
  assert.match(section(h, 'The plan'), /- One that waits only for what its own agent can put right, such as a low score or a failing test, goes back to it, twice at most\.\n/);
  kept('unknown', 'It has no package.json at its top.');
  assert.match(section(h, 'The plan'), /- Hobkin could not run its tests itself, so one lands by its rating and the readiness record\. It has no package\.json at its top\.\n/);

  assert.match(section(h, 'The plan'), /- After a deploy that shows a regression, only Hobkin's own work to improve api merges until its readiness is checked again\.\n/);
  setYolo(h.root, { rules: { holdAfterRegression: false } }, NOW);
  assert.match(section(h, 'The plan'), /- A deploy that shows a regression holds nothing back, since you turned that hold off\.\n/);
});
