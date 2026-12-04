import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { runWorkCommand, workStatus } from '../src/cli/work/commands.mjs';
import { addGoal, changeGoal, goalRows, linkGoal, readGoals } from '../src/cli/work/goals.mjs';
import { planWork } from '../src/cli/work/plan.mjs';
import { chooseProject, fileItem, paths, readItems, setProjectPaused, updateItem, writeMode, writeState } from '../src/cli/work/store.mjs';
import { writeJson } from './helpers/work-fixture.mjs';

// 080-project-goals: goals the user writes for a project, planned with them and built as its items.
const HOUR = 3600000;
const now = new Date(2026, 10, 28, 12).getTime();
const brief = 'What finished looks like, and the proof.';
const task = (key, goal) => ({ key, kind: 'feature', title: key, brief, ...(goal ? { goal } : {}) });

function dataRoot(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-goals-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeMode(root, { enabled: true });
  writeJson(join(root, 'work', 'subscription.json'), { secondary: { usedPercent: 10, windowMinutes: 10080, resetAt: now + 3 * 24 * HOUR } });
  return root;
}

/** A project past its study, with nothing due but what a test files. */
function project(root, slug = 'api') {
  chooseProject(root, `/repos/${slug}`, 'important', now);
  mkdirSync(paths(root, slug).directory, { recursive: true });
  writeFileSync(paths(root, slug).project, '# What it is\n');
  const looked = new Date(now).toISOString();
  writeState(root, slug, { lastLensAt: looked, lastIdeasAt: looked, lastSignalsAt: looked, lastMachinesAt: looked });
  return slug;
}

/** What an agent files from its shell: `hobkin work item <project>` with the item's JSON on stdin. */
const fileFromShell = (root, slug, item) => runWorkCommand(root, ['item', slug], Readable.from([JSON.stringify(item)]));
const goalsOf = (root, slug) => workStatus(root, { now }).projects.find(each => each.slug === slug).goals ?? [];
const queued = (root, title) => planWork(root, { now }).entries.find(entry => entry.title === title);

test('tasks filed for a goal count toward it, and an unknown or removed goal takes none', async t => {
  const root = dataRoot(t);
  const slug = project(root);
  const goal = addGoal(root, slug, 'Plan a paid option to monetize the application.', now);
  linkGoal(root, slug, goal.id, 'a1b2c3d4', now);

  assert.deepEqual(goalsOf(root, slug), [{
    id: goal.id,
    words: 'Plan a paid option to monetize the application.',
    state: 'active',
    phase: 'planning',
    hobkin: 'a1b2c3d4',
    tasks: { total: 0, finished: 0, working: 0 },
    at: new Date(now).toISOString(),
  }]);

  // Its hobkin files the plan's tasks from its shell, each naming the goal.
  const pricing = await fileFromShell(root, slug, task('pricing page', goal.id));
  const billing = await fileFromShell(root, slug, task('billing provider', goal.id));
  await fileFromShell(root, slug, task('plans in the settings', goal.id));
  fileItem(root, slug, task('unrelated fix'), now);
  assert.equal(pricing.goal, goal.id);
  updateItem(root, slug, pricing.id, { state: 'merged' }, now);
  updateItem(root, slug, billing.id, { state: 'doing' }, now);

  const [building] = goalsOf(root, slug);
  assert.equal(building.phase, 'building');
  assert.deepEqual(building.tasks, { total: 3, finished: 1, working: 1 });

  // A dropped task does not count, and once every other one is finished the goal is done.
  const settings = readItems(root, slug).find(item => item.title === 'plans in the settings');
  updateItem(root, slug, settings.id, { state: 'dropped' }, now);
  updateItem(root, slug, billing.id, { state: 'done' }, now);
  const [done] = goalsOf(root, slug);
  assert.equal(done.phase, 'done');
  assert.deepEqual(done.tasks, { total: 2, finished: 2, working: 0 });

  // A goal its project does not have, or one removed, takes no task.
  await assert.rejects(fileFromShell(root, slug, task('stray', 'ffffff')), /has no goal ffffff/);
  changeGoal(root, slug, goal.id, 'removed', now);
  await assert.rejects(fileFromShell(root, slug, task('late', goal.id)), /was removed/);
  assert.deepEqual(goalsOf(root, slug), [], 'a removed goal leaves the page');
  assert.equal(readItems(root, slug).filter(item => ['stray', 'late'].includes(item.title)).length, 0);
});

test("a paused goal's tasks wait in the queue, and start again once resumed", t => {
  const root = dataRoot(t);
  const slug = project(root);
  const goal = addGoal(root, slug, 'Monetize it.', now);
  fileItem(root, slug, task('pricing page', goal.id), now);
  fileItem(root, slug, task('unrelated fix'), now);

  changeGoal(root, slug, goal.id, 'paused', now);
  assert.equal(queued(root, 'pricing page').paused, true);
  assert.equal(queued(root, 'unrelated fix').paused, false, "the project's other work goes on");
  assert.equal(goalsOf(root, slug)[0].phase, 'paused');

  changeGoal(root, slug, goal.id, 'active', now);
  assert.equal(queued(root, 'pricing page').paused, false);
  assert.equal(goalsOf(root, slug)[0].phase, 'building');
});

test('a removed goal drops its open tasks, and none of its tasks starts again', t => {
  const root = dataRoot(t);
  const slug = project(root);
  const goal = addGoal(root, slug, 'Monetize it.', now);
  const open = fileItem(root, slug, task('pricing page', goal.id), now);
  const stuck = fileItem(root, slug, task('billing provider', goal.id), now);
  const running = fileItem(root, slug, task('plans in the settings', goal.id), now);
  const merged = fileItem(root, slug, task('the pricing copy', goal.id), now);
  updateItem(root, slug, stuck.id, { state: 'stuck' }, now);
  updateItem(root, slug, running.id, { state: 'doing' }, now);
  updateItem(root, slug, merged.id, { state: 'merged' }, now);

  const removed = changeGoal(root, slug, goal.id, 'removed', now);
  assert.deepEqual(removed.dropped.toSorted(), ['billing provider', 'pricing page']);
  const stateOf = id => readItems(root, slug).find(item => item.id === id).state;
  assert.deepEqual([open, stuck, running, merged].map(({ id }) => stateOf(id)), ['dropped', 'dropped', 'doing', 'merged']);

  // The running one finishes as it would, and if it comes back to the queue it never starts again.
  updateItem(root, slug, running.id, { state: 'open' }, now);
  assert.equal(queued(root, 'plans in the settings'), undefined);
  assert.equal(readGoals(root, slug)[0].state, 'removed');
  assert.throws(() => changeGoal(root, slug, goal.id, 'active', now), /was removed/);
  assert.throws(() => changeGoal(root, slug, 'ffffff', 'paused', now), /has no goal ffffff/);
});

test('passive goal counts exclude unrelated, declined and dropped records', t => {
  const root = dataRoot(t);
  const slug = project(root);
  const goal = addGoal(root, slug, 'A project-specific goal.', now);
  const states = ['open', 'stuck', 'doing', 'done', 'merged', 'declined', 'dropped'];
  const observations = states.flatMap(state => [
    { goal: goal.id, state },
    { goal: 'unrelated', state },
    { state },
  ]);

  for (const record of observations) {
    const [single] = goalRows(root, slug, [record]);
    const counted = record.goal === goal.id && !['declined', 'dropped'].includes(record.state);
    const finished = counted && ['done', 'merged'].includes(record.state);
    const working = counted && record.state === 'doing';
    assert.deepEqual(single.tasks, { total: Number(counted), finished: Number(finished), working: Number(working) });
    assert.equal(single.phase, !counted ? 'planning' : finished ? 'done' : 'building');
  }

  const [row] = goalRows(root, slug, observations);
  assert.equal(row.phase, 'building');
  assert.deepEqual(row.tasks, { total: 5, finished: 2, working: 1 });

  changeGoal(root, slug, goal.id, 'paused', now);
  for (const record of observations) {
    assert.equal(goalRows(root, slug, [record])[0].phase, 'paused');
  }
  const [paused] = goalRows(root, slug, observations);
  assert.equal(paused.phase, 'paused');
  assert.deepEqual(paused.tasks, row.tasks);
});

test('either pause remains a hold on a goal task in the plan', t => {
  for (const [projectPaused, goalPaused] of [[true, false], [false, true], [true, true]]) {
    const root = dataRoot(t);
    const slug = project(root);
    const goal = addGoal(root, slug, 'A project-specific goal.', now);
    const item = fileItem(root, slug, task('held task', goal.id), now);
    if (projectPaused) setProjectPaused(root, slug, true);
    if (goalPaused) changeGoal(root, slug, goal.id, 'paused', now);

    const plan = planWork(root, { now });
    const entry = plan.entries.find(each => each.item?.id === item.id);
    assert.equal(entry?.paused, true);
    assert.notEqual(plan.next?.item?.id, item.id);
    assert.equal(readItems(root, slug)[0].state, 'open');
  }
});

test('a foreign or removed goal refuses new submissions without writing an item', async t => {
  const root = dataRoot(t);
  const owner = project(root, 'owner');
  const other = project(root, 'other');
  const goal = addGoal(root, owner, 'A project-specific goal.', now);

  await assert.rejects(fileFromShell(root, other, task('foreign', goal.id)), /has no goal/);
  assert.deepEqual(readItems(root, other), []);

  changeGoal(root, owner, goal.id, 'removed', now);
  await assert.rejects(fileFromShell(root, owner, task('removed', goal.id)), /was removed/);
  assert.deepEqual(readItems(root, owner), []);
});

test("a goal's words are the user's: needed, kept as written and bounded", t => {
  const root = dataRoot(t);
  const slug = project(root);
  assert.throws(() => addGoal(root, slug, '   ', now), /needs your words/);
  assert.throws(() => addGoal(root, slug, 'x'.repeat(4001), now), /at most 4000 characters/);
  assert.throws(() => changeGoal(root, slug, addGoal(root, slug, 'Ship it.', now).id, 'archived', now), /active, paused or removed/);
  const kept = addGoal(root, slug, '  Ship the paid plan.\nKeep the free one.  ', now);
  assert.equal(kept.words, 'Ship the paid plan.\nKeep the free one.');
  assert.match(kept.id, /^[0-9a-f]{6}$/);
});
