import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import { initialize } from '../src/cli/config.mjs';
import { fileDecision } from '../src/cli/decisions.mjs';
import { runWorkCommand } from '../src/cli/work/commands.mjs';
import { askAgent } from '../src/cli/work/controls.mjs';
import { recordMachines } from '../src/cli/work/machines.mjs';
import { readMode, updateItem } from '../src/cli/work/store.mjs';
import { yoloStatus } from '../src/cli/work/yolo-report.mjs';
import { director, HOUR, studied } from './helpers/work-director.mjs';
import { commit, git } from './helpers/work-fixture.mjs';
import { describe, finished, itemsOf, makeReady, suiteSaying } from './helpers/yolo-fixture.mjs';

/**
 * What becomes of a change Hobkin sent back when its agent gets nowhere with it (106-self-improvement), with a real director on a real repository.
 * An item that is merely open again is no finished change any more: nothing lists it to merge, and the user cannot say yes to it.
 */

const BLOCKED = { state: 'open', proof: 'The import needs a key.', left: 'Test the import once the key is there.', blockedOn: { condition: 'The key is there.' } };

/** A ready project with these finished changes, each with a score so low it goes back, and what an agent does there. */
function factory(t, titles, agent = async () => {}) {
  const h = director(t, { drain: true });
  initialize(h.root, { cwd: h.base });
  h.checkouts = { api: studied(h, 'api') };
  recordMachines(h.root, 'api', { machines: [] }, { tlc: true, now: h.clock });
  makeReady(h);
  h.director.suite = suiteSaying(() => 'passed').suite;
  h.gh = async () => '[]';
  h.changes = titles.map(title => finished(h, title, { numbers: { coverage: 3 } }));
  for (const change of h.changes) describe(h, change);
  h.runsOf = {};
  h.agent = async request => {
    const { item } = h.work(request);
    if (!item) return;
    h.runsOf[item.title] = (h.runsOf[item.title] ?? 0) + 1;
    await agent({ h, request, item });
  };
  h.item = title => itemsOf(h).find(item => item.title === title);
  h.record = (item, change) => runWorkCommand(h.root, ['item', 'api'], Readable.from([JSON.stringify({ id: item.id, ...change })]));
  /** An hour of the open app: a survey, then what it lets start. */
  h.hours = async count => {
    for (let hour = 0; hour < count; hour += 1) {
      h.clock += HOUR;
      await h.ticks(2);
    }
  };
  h.waiting = title => yoloStatus(h.root, h.clock).projects.find(({ slug }) => slug === 'api').changes.find(change => change.title === title);
  return h;
}

const isFinishedAgain = ({ state, raiseAsked, modelAsked, workCheckpoint, attempts, lastError }) => (
  state === 'branch' && !raiseAsked && !modelAsked && !workCheckpoint && attempts === 0 && !lastError);

test('a change whose runs make no progress is the finished change it was again, waits for the user, and the next one takes its turn', async t => {
  const h = factory(t, ['Fix login', 'Fix logout']);
  await h.hours(4);
  assert.ok(isFinishedAgain(h.item('Fix login')), JSON.stringify(h.item('Fix login')));
  assert.deepEqual([h.runsOf['Fix login'], h.item('Fix login').raises.count, readMode(h.root).queueSkipped], [2, 1, []]);
  assert.equal(h.waiting('Fix login').why, 'coverage scored 3, under 5');
  await h.hours(4);
  assert.deepEqual([h.runsOf, isFinishedAgain(h.item('Fix logout'))], [{ 'Fix login': 2, 'Fix logout': 2 }, true], 'each went back once');
});

test('a change whose runs fail three times over is tried no more', async t => {
  const h = factory(t, ['Fix login']);
  h.result = { status: 'failed', error: 'The model gave no answer in time.' };
  await h.hours(12);
  assert.deepEqual([h.runsOf['Fix login'], isFinishedAgain(h.item('Fix login'))], [3, true]);
});

test('a change whose run says it is blocked, by nothing Hobkin can see change, waits for the user with what is left to do', async t => {
  const h = factory(t, ['Fix login'], ({ h: home, item }) => home.record(item, BLOCKED));
  await h.hours(3);
  assert.deepEqual([h.runsOf['Fix login'], isFinishedAgain(h.item('Fix login')), h.item('Fix login').blockedOn], [1, true, null]);
  assert.match(h.waiting('Fix login').why, /^it still has work left: Test the import once the key is there/);
});

test('a change that waits for a file of the default branch stays with its agent, and goes on once that file changes', async t => {
  const h = factory(t, ['Fix login'], ({ h: home, item }) => {
    const baseHead = git(home.checkouts.api, 'rev-parse', 'main');
    return home.runsOf['Fix login'] === 1 ? home.record(item, { ...BLOCKED, blockedOn: { condition: 'It is fixed there.', path: 'app.txt', baseHead } }) : undefined;
  });
  await h.hours(3);
  assert.deepEqual([h.runsOf['Fix login'], h.item('Fix login').state, Boolean(h.item('Fix login').raiseAsked)], [1, 'open', true]);
  commit(h.checkouts.api, 'app.txt', 'fixed there\n');
  await h.hours(2);
  assert.ok(h.runsOf['Fix login'] > 1);
});

test('a change whose run asked the user something stays with its agent until they answer', async t => {
  const h = factory(t, ['Fix login'], ({ h: home, item }) => fileDecision(home.root, {
    question: 'Which totals count?', choices: [{ value: 'all', label: 'All' }, { value: 'paid', label: 'Paid' }], answerTo: { kind: 'work', slug: 'api', item: item.id },
  }));
  await h.hours(5);
  const { state, raiseAsked, workCheckpoint } = h.item('Fix login');
  assert.deepEqual([state, Boolean(raiseAsked), workCheckpoint.record, h.runsOf['Fix login']], ['open', true, 'waiting', 1]);
});

test('what its runs left uncommitted is kept on a branch of its own, and what they committed is rated anew', async t => {
  const h = factory(t, ['Fix login'], ({ h: home, request }) => {
    if (home.runsOf['Fix login'] === 1) commit(request.cwd, 'half.txt', 'half of it\n');
    else writeFileSync(join(request.cwd, 'notes.txt'), 'what I tried\n');
  });
  const { branch, head } = h.changes[0];
  const repo = h.checkouts.api;
  // The user is at work in the folder, so the runs get a tree of their own.
  writeFileSync(join(repo, 'mine.txt'), 'the user\'s own\n');
  await h.hours(4);
  assert.ok(isFinishedAgain(h.item('Fix login')));
  assert.notEqual(git(repo, 'rev-parse', branch), head);
  assert.equal(h.waiting('Fix login').reviewHead, git(repo, 'rev-parse', branch), 'its reviewer has the new commit next');
  const [kept] = git(repo, 'for-each-ref', '--format=%(refname:short)', `refs/heads/${branch}-kept-*`).split('\n');
  assert.equal(git(repo, 'show', `${kept}:notes.txt`), 'what I tried');
  assert.equal(git(repo, 'worktree', 'list', '--porcelain').includes(`refs/heads/${branch}\n`), false, 'no tree holds its branch, so the user can look at it');
});

test('a change that went back for a model and got none is the finished change it was too', async t => {
  const h = factory(t, []);
  recordMachines(h.root, 'api', { machines: [{ name: 'Checkout', files: ['app.txt'] }] }, { tlc: true, now: h.clock });
  const change = finished(h, 'Fix checkout', { file: 'app.txt', text: 'two\n' });
  describe(h, change);
  await h.hours(5);
  assert.deepEqual([isFinishedAgain(h.item('Fix checkout')), h.item('Fix checkout').modelAsks, h.runsOf['Fix checkout']], [true, 1, 2]);
});

test('a change the user asked more of while it was back is held in the queue as before, and is not called finished', async t => {
  const h = factory(t, ['Fix login']);
  const { id } = h.changes[0];
  await h.hours(1);
  assert.deepEqual([h.item('Fix login').state, Boolean(h.item('Fix login').raiseAsked), h.runsOf['Fix login']], ['open', true, 1]);
  askAgent(h.root, 'api', id, 'Cover the refund path too.', { now: h.clock });
  await h.hours(4);
  const { state, workNote, workCheckpoint } = h.item('Fix login');
  assert.deepEqual([state, workNote, workCheckpoint.held, readMode(h.root).queueSkipped], ['open', 'Cover the refund path too.', true, [`item:api:${id}`]]);
});

test('any other open item that makes no progress is held in the queue as before', async t => {
  const h = factory(t, ['Fix login']);
  updateItem(h.root, 'api', h.changes[0].id, { state: 'open' }, h.clock);
  await h.hours(4);
  const { state, workCheckpoint } = h.item('Fix login');
  assert.deepEqual([state, workCheckpoint.held, readMode(h.root).queueSkipped], ['open', true, [`item:api:${h.changes[0].id}`]]);
});
