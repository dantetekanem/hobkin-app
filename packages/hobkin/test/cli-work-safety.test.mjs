import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { safetyOn, setSafety } from '../src/cli/work/build-settings.mjs';
import { pauseWork } from '../src/cli/work/controls.mjs';
import { itemGrade } from '../src/cli/work/plan.mjs';
import { fileSafetyWork, safetyCommand } from '../src/cli/work/safety.mjs';
import { chooseProject, fileItem, grades, priorityOf, readItems, readProject, updateItem } from '../src/cli/work/store.mjs';
import { repository } from './helpers/work-fixture.mjs';
import { makeReady, NOW, workspace } from './helpers/yolo-fixture.mjs';
import { director, studied } from './helpers/work-director.mjs';

const MINUTE = 60000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const safetyItems = (h, slug = 'api') => readItems(h.root, slug).filter(({ key }) => key.startsWith('safety:'));
const brief = readFileSync(new URL('../src/prompts/safety-brief.md', import.meta.url), 'utf8').trim();

test('a project that is not ready gets one safety item, once, and only with safety on', t => {
  const h = workspace(t);
  assert.deepEqual(fileSafetyWork(h.root, { now: NOW }), []);
  assert.deepEqual(safetyItems(h), [], 'nothing is filed while safety work is off');

  setSafety(h.root, 'on');
  const filed = fileSafetyWork(h.root, { now: NOW });
  assert.deepEqual(filed.map(({ slug }) => slug), ['api']);
  const [item] = safetyItems(h);
  assert.equal(item.id, filed[0].id);
  assert.match(item.key, /^safety:tests:/);
  assert.equal(item.state, 'open');
  assert.equal(item.brief, brief);
  assert.equal(item.grade, undefined, 'its grade stays the user\'s to set');

  // It goes after the user's own work: a chore of low impact and large effort, two grades under its project's, where the user's fix is at it.
  assert.deepEqual([item.kind, item.impact, item.effort], ['chore', 'low', 'large']);
  const project = readProject(h.root, 'api');
  const fix = fileItem(h.root, 'api', { key: 'broken-total', kind: 'fix', title: 'Fix the total', brief: 'It is wrong.' }, NOW);
  const twoUnder = grades[Math.min(grades.indexOf(priorityOf(project)) + 2, grades.length - 1)];
  assert.equal(itemGrade(project, item), twoUnder);
  assert.equal(itemGrade(project, fix), priorityOf(project));

  // Another survey files nothing more.
  assert.deepEqual(fileSafetyWork(h.root, { now: NOW + HOUR }), []);
  assert.equal(safetyItems(h).length, 1);
});

test('a ready, paused or goal project gets none', t => {
  const h = workspace(t, ['api', 'web', 'site']);
  makeReady(h, 'api');
  pauseWork(h.root, 'web');
  chooseProject(h.root, repository(h.base, 'plans'), 'important', NOW, { kind: 'goal' });
  setSafety(h.root, 'on');

  assert.deepEqual(fileSafetyWork(h.root, { now: NOW }).map(({ slug }) => slug), ['site']);
  for (const slug of ['api', 'web', 'plans']) assert.deepEqual(safetyItems(h, slug), [], slug);
});

test('safety is off until the user says on, for all of Work or one project', t => {
  const h = workspace(t, ['api', 'web']);
  assert.equal(safetyOn(h.root, 'api'), false);
  const asked = safetyCommand(h.root, []);
  assert.equal(asked.safety, 'off');
  assert.match(asked.message, /^Safety work is off for all of Work/);

  // Turning it on files the work at once.
  const on = safetyCommand(h.root, ['on'], { now: NOW });
  assert.equal(on.safety, 'on');
  assert.deepEqual([safetyOn(h.root, 'api'), safetyOn(h.root, 'web')], [true, true]);
  assert.deepEqual(on.filed.map(({ slug }) => slug), ['api', 'web']);
  assert.match(on.message, /^Safety work is now on for all of Work: .+ Filed it on api and web\.$/);

  // A project's own choice wins, and going back to what all of Work does takes it away.
  const off = safetyCommand(h.root, ['off', '--project', 'api'], { now: NOW });
  assert.deepEqual([off.safety, off.project], ['off', 'api']);
  assert.match(off.message, /^Safety work is now off on api: /);
  assert.deepEqual([safetyOn(h.root, 'api'), safetyOn(h.root, 'web')], [false, true]);
  setSafety(h.root, null, { slug: 'api' });
  assert.equal(safetyOn(h.root, 'api'), true);

  // Off files and opens nothing more, and what is in the queue stays for the user to say no to.
  safetyCommand(h.root, ['off']);
  assert.deepEqual(fileSafetyWork(h.root, { now: NOW + 2 * DAY }), []);
  assert.equal(safetyItems(h, 'web')[0].state, 'open');

  assert.throws(() => safetyCommand(h.root, ['sometimes']), /off, on/);
  assert.throws(() => safetyCommand(h.root, ['on', 'now']), /Usage/);
  assert.throws(() => safetyCommand(h.root, ['on', '--project', 'nope']), /nope/);
});

test('the next area comes a day after the last, and none while one is unfinished, finished for good or refused', t => {
  const h = workspace(t);
  setSafety(h.root, 'on');
  const [first] = fileSafetyWork(h.root, { now: NOW });

  // One area at a time: one that waits on its branch, as the lane says why, holds the next.
  updateItem(h.root, 'api', first.id, { state: 'branch', branch: 'hobkin/pin-one-area' }, NOW + HOUR);
  assert.deepEqual(fileSafetyWork(h.root, { now: NOW + 2 * DAY }), []);

  // Once it landed, the next one comes a day after the last was filed, on a fresh branch of its own.
  updateItem(h.root, 'api', first.id, { state: 'merged' }, NOW + 2 * HOUR);
  assert.deepEqual(fileSafetyWork(h.root, { now: NOW + DAY - MINUTE }), []);
  const [second] = fileSafetyWork(h.root, { now: NOW + DAY });
  assert.notEqual(second.id, first.id);
  assert.equal(readItems(h.root, 'api').find(({ id }) => id === second.id).branch, undefined);

  // A run that found nothing left worth a test ends it.
  updateItem(h.root, 'api', second.id, { state: 'done' }, NOW + DAY + HOUR);
  assert.deepEqual(fileSafetyWork(h.root, { now: NOW + 9 * DAY }), []);

  // So does the user's no, and an item a run dropped.
  for (const state of ['declined', 'dropped']) {
    const other = workspace(t);
    setSafety(other.root, 'on');
    const [one] = fileSafetyWork(other.root, { now: NOW });
    updateItem(other.root, 'api', one.id, { state }, NOW + HOUR);
    assert.deepEqual(fileSafetyWork(other.root, { now: NOW + 9 * DAY }), [], state);
  }
});

test('the owner\'s survey files safety work where the user turned it on, and none where it is off', async t => {
  const h = director(t);
  studied(h, 'api');

  await h.tick();
  assert.deepEqual(safetyItems(h), [], 'nothing is filed while safety work is off');

  setSafety(h.root, 'on');
  h.clock += DAY;
  await h.tick();
  const filed = safetyItems(h);
  assert.equal(filed.length, 1, 'the survey files the next area once the user says on');
  assert.match(filed[0].key, /^safety:tests:/);
});
