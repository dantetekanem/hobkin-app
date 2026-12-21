import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { main } from '../src/cli/main.mjs';
import { initialize } from '../src/cli/config.mjs';
import { fillGaps, restoreWaitingWork, surveyAndClose } from '../src/cli/work/closing.mjs';
import { runWorkCommand } from '../src/cli/work/commands.mjs';
import { readPending, readWaiting } from '../src/cli/pending-read.mjs';
import { askAgent, declineItem, markDone, mergeItem, mergePullRequest, openPullRequest, requestReview } from '../src/cli/work/controls.mjs';
import { readReviewGrades } from '../src/cli/work/grades.mjs';
import { closingItems, landingList, pullRequestRows, readyItems } from '../src/cli/work/reads.mjs';
import { chooseProject, fileItem, prFile, readItems, readMode, updateItem, writeMode } from '../src/cli/work/store.mjs';
import { readUnmerged, reconcileCompletedItem, surveyUnmerged } from '../src/cli/work/unmerged.mjs';
import { branchComparison, localEditsPlan } from '../src/cli/work/tree.mjs';
import { branched, commit, git, pull, repository, withOrigin } from './helpers/work-fixture.mjs';

const NOW = Date.parse('2026-06-01T12:00:00Z');
const proved = { proof: 'It failed, then it passed.' };

function workspace(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-done-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'home');
  initialize(root, { cwd: base });
  const checkout = repository(base, 'api');
  chooseProject(root, checkout, 'important', NOW);
  return { base, root, checkout, reviews: join(base, 'auto-review') };
}

function finished(h, branch, change = {}) {
  const key = `work ${readItems(h.root, 'api').length}`;
  const { id } = fileItem(h.root, 'api', { key, kind: 'fix', title: key, brief: 'Evidence and first change.' }, NOW);
  return updateItem(h.root, 'api', id, { state: 'branch', branch, ...change }, NOW);
}

function reviewed(h, head, grade = 'safe', rating = 'A', status = 'complete') {
  const folder = join(h.reviews, 'session');
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `${head.slice(0, 8)}.review.json`);
  writeFileSync(file, JSON.stringify({ status, preflight: { head }, grades: { merge: { grade, rating, reason: 'It reads well.' }, deploy: null } }));
  return file;
}

const tipOf = (h, name) => git(h.checkout, 'rev-parse', name);
const survey = h => surveyUnmerged(h.root, { now: NOW, gh: async () => '[]', reviews: h.reviews });
const unit = (h, name) => readUnmerged(h.root).projects.api.open.find(({ branch }) => branch === name);
const row = (h, { id }) => readyItems(h.root).find(({ item }) => item === id);
const read = (h, { id }) => readItems(h.root, 'api').find(item => item.id === id);
const agentSays = (h, change) => runWorkCommand(h.root, ['item', 'api'], Readable.from([JSON.stringify(change)]));

test('Home eligibility distinguishes exact PR evidence, landed changes and genuine local branches', async t => {
  const h = workspace(t);
  const branch = 'hobkin/pr';
  branched(h.checkout, branch, 'pr.txt', 'change\n');
  const head = tipOf(h, branch);
  const hosted = pull(7, { headRefName: branch, headRefOid: head, baseRefName: 'main', baseRefOid: tipOf(h, 'main') });
  const item = finished(h, branch, { state: 'pr', pr: hosted.url });
  branched(h.checkout, 'hobkin/local');
  const local = finished(h, 'hobkin/local');
  const surveyPull = () => surveyUnmerged(h.root, { now: NOW, gh: async () => JSON.stringify([hosted]), reviews: h.reviews });
  const prRow = () => pullRequestRows(h.root).find(({ item: id }) => id === item.id);

  await surveyPull();
  assert.equal(prRow().homeActionable, true);
  assert.equal(row(h, local).homeActionable, true);
  updateItem(h.root, 'api', item.id, { pr: pull(8).url }, NOW);
  assert.equal(prRow().homeActionable, false);
  updateItem(h.root, 'api', item.id, { pr: hosted.url }, NOW);
  hosted.headRefOid = null;
  await surveyPull();
  assert.equal(prRow().homeActionable, false);
  hosted.headRefOid = head;
  await surveyUnmerged(h.root, { now: NOW, gh: async () => { throw Error('offline'); }, reviews: h.reviews });
  assert.equal(prRow().homeActionable, false);
  commit(h.checkout, 'pr.txt', 'change\n', 'Independent commit of the same patch');
  await surveyPull();
  assert.equal(prRow().homeActionable, true, 'an unpushed local merge does not settle the PR on GitHub');
  hosted.baseRefOid = tipOf(h, 'main');
  await surveyPull();
  assert.equal(prRow().homeActionable, false);
  assert.equal(read(h, item).state, 'pr');
  updateItem(h.root, 'api', local.id, { closedPr: pull(9).url }, NOW);
  assert.equal(row(h, local).homeActionable, false);
});

test('Home eligibility hides an open PR whose exact tree was independently landed', async t => {
  const h = workspace(t);
  const branch = 'hobkin/pr';
  branched(h.checkout, branch, 'first.txt', 'first\n');
  git(h.checkout, 'switch', '-q', branch);
  commit(h.checkout, 'second.txt', 'second\n');
  git(h.checkout, 'switch', '-q', 'main');
  const hosted = pull(7, { headRefName: branch, headRefOid: tipOf(h, branch) });
  const item = finished(h, branch, { state: 'pr', pr: hosted.url });
  git(h.checkout, 'branch', 'hobkin/local', branch);
  const local = finished(h, 'hobkin/local');
  git(h.checkout, 'merge', '--squash', branch);
  git(h.checkout, 'commit', '-qm', 'Squashed outside the PR');
  hosted.baseRefOid = tipOf(h, 'main');
  await surveyUnmerged(h.root, { now: NOW, gh: async () => JSON.stringify([hosted]), reviews: h.reviews });
  assert.equal(pullRequestRows(h.root)[0].homeActionable, false);
  assert.equal(row(h, local).homeActionable, false);
  assert.equal(read(h, item).state, 'pr');
});

test('only a finished review with a merge grade counts, and the newest for a commit wins', t => {
  const h = workspace(t);
  const older = reviewed(h, 'aaa111', 'risky', 'D');
  utimesSync(older, new Date(NOW - 3600000), new Date(NOW - 3600000));
  writeFileSync(join(h.reviews, 'session', 'newer.review.json'), JSON.stringify({ status: 'complete', preflight: { head: 'aaa111' }, grades: { merge: { grade: 'safe', rating: 'B', reason: 'Fixed.' } } }));
  reviewed(h, 'bbb222', 'safe', 'A', 'prepared');
  writeFileSync(join(h.reviews, 'session', 'broken.review.json'), '{ not json');

  const grades = readReviewGrades({ folder: h.reviews, now: NOW + 3600000 * 24 });

  assert.equal(grades.get('aaa111').grade, 'safe');
  assert.equal(grades.has('bbb222'), false);
});

test('a folder with no reviews has no grades', t => {
  const h = workspace(t);

  assert.equal(readReviewGrades({ folder: h.reviews }).size, 0);
});

test('a grade belongs to the exact commit it read, and a newer commit marks it out of date', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'app.txt');
  const item = finished(h, 'hobkin/abc');
  reviewed(h, tipOf(h, 'hobkin/abc'));

  await survey(h);
  assert.deepEqual({ ...row(h, item).safety, modified: undefined }, { grade: 'safe', rating: 'A', reason: 'It reads well.', modified: undefined });

  git(h.checkout, 'switch', '-q', 'hobkin/abc');
  commit(h.checkout, 'more.txt', 'more\n');
  git(h.checkout, 'switch', '-q', 'main');
  await survey(h);

  assert.equal(row(h, item).safety.stale, true);
});

test('a rebase that changes nothing keeps the grade', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'feature.txt', 'feature\n');
  const item = finished(h, 'hobkin/abc');
  reviewed(h, tipOf(h, 'hobkin/abc'));
  await survey(h);

  commit(h.checkout, 'other.txt', 'other\n');
  git(h.checkout, 'switch', '-q', 'hobkin/abc');
  git(h.checkout, 'rebase', '-q', 'main');
  git(h.checkout, 'switch', '-q', 'main');
  await survey(h);

  const { safety } = row(h, item);
  assert.equal(safety.grade, 'safe');
  assert.equal(safety.stale, undefined);
});

test('a branch of markdown alone says so, and one touching code does not', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/docs', 'GUIDE.md', '# Guide\n');
  branched(h.checkout, 'hobkin/code', 'app.txt');
  finished(h, 'hobkin/docs');
  finished(h, 'hobkin/code');

  await survey(h);

  assert.equal(unit(h, 'hobkin/docs').onlyDocs, true);
  assert.equal(unit(h, 'hobkin/code').onlyDocs, false);
});

test('with this machine\'s main and origin\'s parted, a finished change holds only its own commits', async t => {
  const h = workspace(t);
  mkdirSync(join(h.checkout, '_specs', 'tla'), { recursive: true });
  commit(h.checkout, '_specs/tla/Queue.tla', '---- MODULE Queue ----\n\\* models: queue.txt\n====\n');
  commit(h.checkout, '_specs/tla/WorkItem.tla', '---- MODULE WorkItem ----\n\\* models: app.txt\n====\n');
  withOrigin(h.base, h.checkout);
  // Merged on origin since, to a file a model names, and missing from this machine's main, which went its own way.
  git(h.checkout, 'switch', '-q', '--detach');
  commit(h.checkout, 'queue.txt', 'merged on origin\n');
  git(h.checkout, 'push', '-q', 'origin', 'HEAD:main');
  git(h.checkout, 'switch', '-q', 'main');
  commit(h.checkout, 'local.txt', 'merged here\n');
  git(h.checkout, 'fetch', '-q', 'origin');
  // A run starts its branch from origin's main.
  const fromOrigin = (name, file, text) => {
    git(h.checkout, 'switch', '-q', '-c', name, 'origin/main');
    commit(h.checkout, file, text);
    git(h.checkout, 'switch', '-q', 'main');
  };
  fromOrigin('hobkin/fix', 'app.txt', 'fixed\n');
  fromOrigin('hobkin/model', '_specs/tla/Door.tla', '---- MODULE Door ----\n\\* models: door.txt\n====\n');
  fromOrigin('hobkin/guide', 'GUIDE.md', '# Guide\n');
  fromOrigin('hobkin/7-fix', 'seven.txt', 'seven\n');
  const fix = finished(h, 'hobkin/fix');
  for (const name of ['hobkin/model', 'hobkin/guide']) finished(h, name);
  finished(h, 'hobkin/7-fix', { state: 'pr', pr: 'https://example.com/pull/7' });

  await surveyUnmerged(h.root, { now: NOW, gh: async () => JSON.stringify([pull(7, { headRefOid: tipOf(h, 'hobkin/7-fix'), baseRefOid: tipOf(h, 'origin/main') })]), reviews: h.reviews });

  const own = name => {
    const { paths, size, models = [], sameCode = [] } = unit(h, name);
    return { paths, files: size.files, models: models.map(({ spec }) => spec), sameCode };
  };
  assert.deepEqual(own('hobkin/fix'), { paths: ['app.txt'], files: 1, models: ['_specs/tla/WorkItem.tla'], sameCode: [] });
  assert.deepEqual(own('hobkin/model'), { paths: ['_specs/tla/Door.tla'], files: 1, models: ['_specs/tla/Door.tla'], sameCode: [] }, 'a change that only wrote a model has no code of its own');
  assert.equal(unit(h, 'hobkin/guide').onlyDocs, true);
  assert.deepEqual(unit(h, 'hobkin/7-fix').paths, ['seven.txt'], 'a PR is measured the same way');

  await mergeItem(h.root, 'api', fix.id);
  assert.deepEqual(read(h, fix).landed.size, { additions: 1, deletions: 1, files: 1 }, 'what a merge records is the change alone');
});

test('a branch built on another finished branch waits for the one under it', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/first', 'first.txt', 'first\n');
  git(h.checkout, 'switch', '-q', 'hobkin/first');
  git(h.checkout, 'switch', '-q', '-c', 'hobkin/second');
  commit(h.checkout, 'second.txt', 'second\n');
  git(h.checkout, 'switch', '-q', 'main');
  const first = finished(h, 'hobkin/first');
  const second = finished(h, 'hobkin/second');

  await survey(h);

  assert.equal(row(h, first).gap, 'land');
  assert.equal(row(h, second).gap, 'stacked');
  assert.equal(row(h, second).holds, 1);
});

test('work already on another branch of the user says where, whether copied or merged', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/copied', 'copied.txt', 'copied\n');
  branched(h.checkout, 'hobkin/merged', 'merged.txt', 'merged\n');
  git(h.checkout, 'switch', '-q', '-c', 'release/now');
  git(h.checkout, 'cherry-pick', 'hobkin/copied');
  git(h.checkout, 'merge', '-q', '--no-ff', '--no-edit', 'hobkin/merged');
  git(h.checkout, 'switch', '-q', 'main');
  const copied = finished(h, 'hobkin/copied');
  const merged = finished(h, 'hobkin/merged');

  await survey(h);

  assert.equal(row(h, copied).gap, 'elsewhere');
  assert.equal(row(h, copied).landedOn, 'release/now');
  assert.equal(row(h, merged).landedOn, 'release/now');
  assert.match(landingList(h.root).leftOut.find(({ item }) => item === merged.id).why, /already on release\/now/);
});

test('a bulk landing takes work with proof whatever its grade, leaves out what a review rated below safe at this commit, and says why', async t => {
  const h = workspace(t);
  for (const name of ['good', 'medium', 'risky', 'changed', 'never', 'unproved']) branched(h.checkout, `hobkin/${name}`, `${name}.txt`, `${name}\n`);
  const good = finished(h, 'hobkin/good', proved);
  finished(h, 'hobkin/medium', proved);
  finished(h, 'hobkin/risky', proved);
  const changed = finished(h, 'hobkin/changed', proved);
  const never = finished(h, 'hobkin/never', { ...proved, summary: 'Rated safe A by the author.' });
  finished(h, 'hobkin/unproved');
  reviewed(h, tipOf(h, 'hobkin/good'));
  reviewed(h, tipOf(h, 'hobkin/medium'), 'medium', 'B');
  reviewed(h, tipOf(h, 'hobkin/risky'), 'risky', 'D');
  reviewed(h, tipOf(h, 'hobkin/changed'));
  git(h.checkout, 'switch', '-q', 'hobkin/changed');
  commit(h.checkout, 'more.txt', 'more\n');
  git(h.checkout, 'switch', '-q', 'main');

  await survey(h);
  const { landable, leftOut } = landingList(h.root);

  assert.deepEqual(landable.map(({ item, head, grade }) => [item, head, grade]), [
    [good.id, tipOf(h, 'hobkin/good'), 'safe A'],
    [never.id, tipOf(h, 'hobkin/never'), null],
    [changed.id, tipOf(h, 'hobkin/changed'), 'safe A on an older commit'],
  ]);
  const why = Object.fromEntries(leftOut.map(({ title, why: reason }) => [title, reason]));
  assert.match(why['work 1'], /rated medium B/);
  assert.match(why['work 2'], /rated risky D/);
  assert.match(why['work 5'], /no proof/);

  let output = '';
  await main(['work', 'ready', 'explicit', '--home', h.root], { write: chunk => { output += chunk; } });
  const explicit = JSON.parse(output);
  assert.deepEqual(explicit.landable.map(row => row.title).sort(), ['work 0', 'work 1', 'work 2', 'work 3', 'work 4']);
  assert.deepEqual(explicit.leftOut.map(row => row.title), ['work 5']);
});

for (const state of ['branch', 'pr']) test(`a ${state} with work left stays out of ready and keeps its restriction`, async t => {
  const h = workspace(t);
  const left = 'Remote delivery remains unperformed because landing is off.';
  for (const number of [1, 2]) branched(h.checkout, `hobkin/${number}-fix`);
  const held = finished(h, 'hobkin/1-fix', { ...proved, state, left });
  const ready = finished(h, 'hobkin/2-fix', { ...proved, state, left: '' });
  for (const number of [1, 2]) reviewed(h, tipOf(h, `hobkin/${number}-fix`));
  const pulls = state === 'pr' ? [1, 2].map(number => pull(number, { headRefOid: tipOf(h, `hobkin/${number}-fix`) })) : [];
  await surveyUnmerged(h.root, { now: NOW, gh: async () => JSON.stringify(pulls), reviews: h.reviews });
  const before = read(h, held);

  const { landable, leftOut } = landingList(h.root);
  const waiting = readWaiting(h.root, { now: NOW, reports: [] });
  const pending = readPending(h.root, { now: NOW, reports: [] });

  assert.deepEqual(landable.map(({ item }) => item), [ready.id]);
  assert.deepEqual(leftOut.map(({ item }) => item), [held.id]);
  assert.ok(leftOut[0].why.includes(left));
  assert.deepEqual(waiting.branches.map(({ item }) => item), [ready.id]);
  assert.deepEqual(waiting.yours.map(({ item, left }) => [item, left]), [[held.id, left]]);
  assert.deepEqual(pending.groups.map(({ name, count }) => [name, count]), [['ready', 1], ['yours', 1]]);
  assert.deepEqual(read(h, held), before);
});

test('work with a step left for the user still merges from its own card, at the commit its row shows', async t => {
  const h = workspace(t);
  const left = 'Push main and deploy the site.';
  branched(h.checkout, 'hobkin/abc', 'feature.txt', 'feature\n');
  const item = finished(h, 'hobkin/abc', { ...proved, left });
  await survey(h);

  const { gap, left: stillYours, head, proof, conflict } = row(h, item);
  await mergeItem(h.root, 'api', item.id, { head });

  assert.deepEqual({ gap, stillYours, head, proof, conflict }, {
    gap: 'land',
    stillYours: left,
    head: tipOf(h, 'hobkin/abc'),
    proof: proved.proof,
    conflict: false,
  });
  assert.equal(read(h, item).state, 'merged');
});

test('work the last survey did not read stays out, because nothing pins it to a commit', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'abc.txt', 'abc\n');
  const item = finished(h, 'hobkin/abc', proved);

  const { why } = landingList(h.root).leftOut.find(row => row.item === item.id);
  assert.match(why, /survey did not read/);

  await survey(h);

  assert.deepEqual(landingList(h.root).landable.map(row => row.item), [item.id]);
});

test('a branch a session made outside hobkin/ is read from its item, so it lands at the commit it holds and closes once merged', async t => {
  const h = workspace(t);
  branched(h.checkout, 'local/ruby-4-0-10', 'Gemfile', 'ruby "4.0.10"\n');
  branched(h.checkout, 'local/someone-else', 'other.txt', 'other\n');
  const item = finished(h, 'local/ruby-4-0-10', proved);

  await survey(h);

  assert.equal(unit(h, 'local/someone-else'), undefined, 'a branch no item names stays the user\'s');
  assert.deepEqual(landingList(h.root).landable.map(({ item: id, head }) => [id, head]), [[item.id, tipOf(h, 'local/ruby-4-0-10')]]);

  git(h.checkout, 'merge', '-q', '--no-ff', '--no-edit', 'local/ruby-4-0-10');
  await survey(h);

  assert.equal(read(h, item).state, 'merged');
});

test('a note that only says the work waits for the user\'s yes to ship keeps nothing off ready, and any other note still does', async t => {
  const h = workspace(t);
  const notes = {
    yes: { left: 'Merging and deploying ruby 4.0.10 wait for the user\'s yes on the exact list.' },
    marked: { left: 'Ship it to production.', leftKind: 'approval' },
    receipt: { left: 'Publication and deployment of the approved revision remain outside this local-only run; landing is off, so nothing was pushed or deployed.' },
    work: { left: 'The migration test still fails.' },
    mixed: { left: 'The migration test still fails. Deploying needs the user\'s approval.' },
    personal: { left: 'Approve the new payment account before it can deploy.', leftKind: 'personal' },
  };
  const items = Object.fromEntries(Object.entries(notes).map(([name, note]) => {
    branched(h.checkout, `hobkin/${name}`, `${name}.txt`, `${name}\n`);
    return [name, finished(h, `hobkin/${name}`, { ...proved, ...note })];
  }));

  await survey(h);
  const { landable, leftOut } = landingList(h.root);

  const named = rows => rows.map(({ item }) => Object.keys(items).find(name => items[name].id === item)).toSorted();
  assert.deepEqual(named(landable), ['marked', 'receipt', 'yes']);
  assert.deepEqual(named(leftOut), ['mixed', 'personal', 'work']);
});

test('a layer over one a review rated below safe waits for it, and the one under stays out on its own rating', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/under', 'under.txt', 'under\n');
  git(h.checkout, 'switch', '-q', 'hobkin/under');
  git(h.checkout, 'switch', '-q', '-c', 'hobkin/over');
  commit(h.checkout, 'over.txt', 'over\n');
  git(h.checkout, 'switch', '-q', 'main');
  const under = finished(h, 'hobkin/under', proved);
  const over = finished(h, 'hobkin/over', proved);
  reviewed(h, tipOf(h, 'hobkin/under'), 'medium', 'C');
  reviewed(h, tipOf(h, 'hobkin/over'));

  await survey(h);
  const { landable, leftOut } = landingList(h.root);

  assert.deepEqual(landable, []);
  assert.match(leftOut.find(({ item }) => item === under.id).why, /medium C/);
  assert.equal(leftOut.find(({ item }) => item === over.id).why, 'it lands after the layer under it');
});

test('the bottom layer can land on its proof, and a review that held it back keeps it out', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/under', 'under.txt', 'under\n');
  git(h.checkout, 'switch', '-q', 'hobkin/under');
  git(h.checkout, 'switch', '-q', '-c', 'hobkin/left');
  commit(h.checkout, 'left.txt', 'left\n');
  git(h.checkout, 'switch', '-q', 'hobkin/under');
  git(h.checkout, 'switch', '-q', '-c', 'hobkin/right');
  commit(h.checkout, 'right.txt', 'right\n');
  git(h.checkout, 'switch', '-q', 'main');
  const under = finished(h, 'hobkin/under', proved);
  finished(h, 'hobkin/left', proved);
  finished(h, 'hobkin/right', proved);
  reviewed(h, tipOf(h, 'hobkin/left'));
  reviewed(h, tipOf(h, 'hobkin/right'));
  const landable = () => landingList(h.root).landable.map(row => row.item).toSorted();

  await survey(h);
  assert.deepEqual(landable(), [under.id], 'the layers over it wait');

  reviewed(h, tipOf(h, 'hobkin/under'), 'risky', 'D');
  await survey(h);

  assert.deepEqual(landable(), []);
});

test('an open PR is on the landing list at the head its host reports, with that commit\'s grade and the same protections', async t => {
  const h = workspace(t);
  for (const number of [1, 2, 3, 4]) branched(h.checkout, `hobkin/${number}-fix`, `${number}.txt`, `${number}\n`);
  branched(h.checkout, 'hobkin/base', 'base.txt', 'base\n');
  git(h.checkout, 'switch', '-q', 'hobkin/base');
  git(h.checkout, 'switch', '-q', '-c', 'hobkin/5-fix');
  commit(h.checkout, 'five.txt', 'five\n');
  git(h.checkout, 'switch', '-q', 'main');
  const published = number => finished(h, `hobkin/${number}-fix`, { ...proved, state: 'pr', pr: `https://example.com/pull/${number}` });
  const [good, moved, conflicted, unseen, stacked] = [1, 2, 3, 4, 5].map(published);
  const sameBranch = finished(h, 'hobkin/1-fix');
  finished(h, 'hobkin/base');
  for (const number of [1, 2, 3, 5]) reviewed(h, tipOf(h, `hobkin/${number}-fix`));
  reviewed(h, tipOf(h, 'hobkin/base'), 'risky', 'D');
  git(h.checkout, 'switch', '-q', 'hobkin/2-fix');
  commit(h.checkout, 'more.txt', 'more\n');
  git(h.checkout, 'switch', '-q', 'main');
  const opened = number => pull(number, { headRefOid: tipOf(h, `hobkin/${number}-fix`) });
  const pulls = [opened(1), opened(2), { ...opened(3), mergeable: 'CONFLICTING' }, opened(5)];

  await surveyUnmerged(h.root, { now: NOW, gh: async () => JSON.stringify(pulls), reviews: h.reviews });
  const { landable, leftOut } = landingList(h.root);

  assert.deepEqual(landable.map(({ item, head, grade, pr }) => [item, head, grade, pr]), [
    [good.id, tipOf(h, 'hobkin/1-fix'), 'safe A', 'https://example.com/pull/1'],
    [moved.id, tipOf(h, 'hobkin/2-fix'), 'safe A on an older commit', 'https://example.com/pull/2'],
  ]);
  const why = Object.fromEntries(leftOut.map(({ item, why: reason }) => [item, reason]));
  assert.equal(unit(h, 'hobkin/3-fix').conflict, true);
  assert.match(why[conflicted.id], /agent is still working on it/, 'a conflict gets its rebase, and stays out until then');
  assert.match(why[unseen.id], /no open PR/);
  assert.match(why[stacked.id], /lands after the layer under it/);
  assert.equal(why[sameBranch.id], undefined, 'one branch is one row, and the PR speaks for it');
  assert.equal(read(h, good).state, 'pr', 'nothing is relabelled');
  assert.equal(readyItems(h.root).some(({ item }) => item === good.id), false, 'a PR merges on its host, so the walk stays local work');
});

test('a local branch that prepares a release on top of a PR is not where the PR shipped', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/8-fix', 'eight.txt', 'eight\n');
  git(h.checkout, 'switch', '-q', 'hobkin/8-fix');
  git(h.checkout, 'switch', '-q', '-c', 'release-prep/1.0.0-ab12');
  commit(h.checkout, 'VERSION', '1.0.0\n');
  git(h.checkout, 'switch', '-q', 'main');
  const published = finished(h, 'hobkin/8-fix', { ...proved, state: 'pr', pr: 'https://example.com/pull/8' });
  reviewed(h, tipOf(h, 'hobkin/8-fix'));

  await surveyUnmerged(h.root, { now: NOW, gh: async () => JSON.stringify([pull(8, { headRefOid: tipOf(h, 'hobkin/8-fix') })]), reviews: h.reviews });
  const { landable } = landingList(h.root);

  assert.deepEqual(landable.map(({ item, head, grade }) => [item, head, grade]), [[published.id, tipOf(h, 'hobkin/8-fix'), 'safe A']]);
  assert.equal(unit(h, 'hobkin/8-fix').landedOn, null);
});

test('a PR the survey cannot grade says why instead of a grade', async t => {
  const h = workspace(t);
  branched(h.checkout, 'fix/links', 'links.txt', 'links\n');
  branched(h.checkout, 'hobkin/7-fix', 'seven.txt', 'seven\n');
  const theirs = finished(h, 'fix/links', { state: 'pr', pr: 'https://example.com/pull/6' });
  const unread = finished(h, 'hobkin/7-fix', { state: 'pr', pr: 'https://example.com/pull/7' });
  reviewed(h, tipOf(h, 'hobkin/7-fix'));
  const pulls = [pull(6, { headRefName: 'fix/links', headRefOid: tipOf(h, 'fix/links') }), pull(7)];

  await surveyUnmerged(h.root, { now: NOW, gh: async () => JSON.stringify(pulls), reviews: h.reviews });
  const { landable, leftOut } = landingList(h.root);

  assert.deepEqual(landable, []);
  const why = Object.fromEntries(leftOut.map(({ item, why: reason }) => [item, reason]));
  assert.match(why[theirs.id], /fix\/links, which is not a hobkin branch/);
  assert.match(why[unread.id], /did not read its head/);
});

test('a registered stack PR is surveyed at its hosted head without admitting unrelated PRs', async t => {
  const h = workspace(t);
  const branch = 'stack/turn/1';
  branched(h.checkout, branch, 'turn.txt', 'turn\n');
  const { id } = await agentSays(h, { title: 'Turn layer', branch, state: 'branch', summary: 'Remove an unused planner.', ...proved });
  await agentSays(h, { id, state: 'pr', pr: pull(6).url });
  const head = tipOf(h, branch);
  reviewed(h, head);
  const pulls = [
    pull(6, { headRefName: branch, headRefOid: head }),
    pull(7, { headRefName: 'feature/theirs', headRefOid: head }),
    pull(8, { headRefName: branch, headRefOid: head }),
  ];

  await surveyUnmerged(h.root, { now: NOW, gh: async () => JSON.stringify(pulls), reviews: h.reviews });

  assert.deepEqual(landingList(h.root).landable.map(({ item, head, grade, pr }) => [item, head, grade, pr]), [[id, head, 'safe A', pull(6).url]]);
  assert.deepEqual(readUnmerged(h.root).projects.api.open.map(({ branch, url }) => [branch, url]), [[branch, pull(6).url]]);
});

test('an open PR waits in Action Items as one card with its PR, its head, what it did and its proof, and its branch row stays out', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/8-fix', 'eight.txt', 'eight\n');
  const published = finished(h, 'hobkin/8-fix', { state: 'pr', pr: 'https://example.com/pull/8', proof: 'The retry spec failed, then passed.' });
  const sameBranch = finished(h, 'hobkin/8-fix');
  mkdirSync(join(h.root, 'work', 'api', 'prs'), { recursive: true });
  writeFileSync(prFile(h.root, 'api', published.id), '# Charge once\n\nIssue id: 8\n\nRetries no longer charge twice.\n');
  reviewed(h, tipOf(h, 'hobkin/8-fix'));
  await surveyUnmerged(h.root, { now: NOW, gh: async () => JSON.stringify([pull(8, { headRefOid: tipOf(h, 'hobkin/8-fix') })]), reviews: h.reviews });

  const { branches } = readWaiting(h.root, { now: NOW, reports: [] });

  assert.deepEqual(branches.map(({ item }) => item), [published.id], 'one branch is one card, and the PR speaks for it');
  const [card] = branches;
  assert.deepEqual([card.pr, card.head, card.about, card.proof], ['https://example.com/pull/8', tipOf(h, 'hobkin/8-fix'), 'Retries no longer charge twice.', 'The retry spec failed, then passed.']);
  assert.match(card.grade, /^P[0-3]$/);
  assert.notEqual(sameBranch.id, card.item);
});

test('a card gets the whole proof up to 2000 characters, and a longer one ends at its last whole word with an ellipsis', t => {
  const h = workspace(t);
  const sentence = 'The retry spec failed before the change and passes after it, with 14 cases in 3 files. ';
  const whole = sentence.repeat(20).trim();
  const long = sentence.repeat(40).trim();
  const kept = finished(h, 'hobkin/1-fix', { proof: whole.replace(' and passes', '\n\nand passes') });
  const cut = finished(h, 'hobkin/2-fix', { proof: long });

  assert.ok(whole.length > 1500 && whole.length <= 2000);
  assert.equal(row(h, kept).proof, whole, 'all of it, on one line');
  const shown = row(h, cut).proof;
  assert.ok(shown.length <= 2000 && shown.length > 1900, `${shown.length} characters`);
  assert.ok(shown.endsWith('…'));
  const before = shown.slice(0, -1);
  assert.ok(long.startsWith(before), 'the start of the proof');
  assert.match(long.slice(before.length), /^\W/, 'it ends at a whole word');
});

test('a PR merged from its card closes at once, as the survey closes one its host reports merged, and leaves Decisions', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/7-fix', 'feature.txt', 'feature\n');
  const item = finished(h, 'hobkin/7-fix', { state: 'pr', pr: 'https://example.com/pull/7' });
  const opened = pull(7, { additions: 12, deletions: 3, changedFiles: 2, headRefOid: tipOf(h, 'hobkin/7-fix'), baseRefOid: tipOf(h, 'main') });
  await surveyUnmerged(h.root, { now: NOW, gh: async () => JSON.stringify([opened]), reviews: h.reviews });
  const merged = { ...opened, state: 'MERGED', mergedAt: '2026-06-02T00:00:00Z', mergeCommit: { oid: 'abc123' } };
  const calls = [];
  const gh = async (args, cwd) => {
    calls.push([args, cwd]);
    if (args[1] === 'list') return JSON.stringify([{ url: 'https://example.com/pull/7' }]);
    return args[1] === 'view' ? JSON.stringify(merged) : '';
  };

  const { message, told } = await mergePullRequest(h.root, 'api', item.id, { head: 'abc1234', gh });

  assert.deepEqual(calls[0][0].slice(0, 2), ['pr', 'list'], 'its address is checked against the PR open on its branch first');
  assert.deepEqual(calls[1], [['pr', 'merge', 'https://example.com/pull/7', '--merge', '--match-head-commit', 'abc1234'], h.checkout]);
  const { state, mergedAt, landed } = read(h, item);
  assert.deepEqual([state, mergedAt], ['merged', '2026-06-02T00:00:00Z']);
  assert.deepEqual([landed.sha, landed.at, landed.route, landed.area], ['abc123', '2026-06-02T00:00:00Z', 'remote', 'root']);
  assert.deepEqual(landed.size, { additions: 12, deletions: 3, files: 2 });
  assert.deepEqual(readWaiting(h.root, { now: NOW, reports: [] }).branches, []);
  assert.match(message, /^Merged the PR for "work 0" on api\.$/);
  assert.match(told.line, /^Merged the PR for "work 0" on api: https:\/\/example\.com\/pull\/7\.$/);
});

test('a PR is recorded merged only once its host says it merged, with a merge commit: one it queued, set to merge later or cannot read back stays waiting', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/7-fix', 'feature.txt', 'feature\n');
  const item = finished(h, 'hobkin/7-fix', { state: 'pr', pr: 'https://example.com/pull/7' });
  const head = tipOf(h, 'hobkin/7-fix');
  const opened = pull(7, { additions: 5, headRefOid: head });
  await surveyUnmerged(h.root, { now: NOW, gh: async () => JSON.stringify([opened]), reviews: h.reviews });
  const answers = {
    queued: () => JSON.stringify(opened),
    'set to merge later': () => JSON.stringify({ ...opened, autoMergeRequest: { enabledAt: '2026-06-01T12:00:00Z' } }),
    'merged with no merge commit': () => JSON.stringify({ ...opened, state: 'MERGED', mergedAt: '2026-06-02T00:00:00Z' }),
    unreadable: () => { throw Error('HTTP 502'); },
  };

  for (const [what, view] of Object.entries(answers)) {
    // The merge call itself ends well each time, as gh does when it queues a pull request or turns auto-merge on.
    const gh = async args => {
      if (args[1] === 'list') return JSON.stringify([{ url: 'https://example.com/pull/7' }]);
      return args[1] === 'view' ? view() : '';
    };

    await assert.rejects(mergePullRequest(h.root, 'api', item.id, { head, gh, now: NOW + 1000 }), /has not said it merged/, what);

    assert.equal(read(h, item).state, 'pr', what);
  }
});

test('Merge PR asks to merge only the pull request open on the item\'s own branch in the project\'s own repository', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/9-fix', 'feature.txt', 'feature\n');
  const item = finished(h, 'hobkin/9-fix', { state: 'pr', pr: 'https://example.com/other-repo/pull/9' });
  const calls = [];
  const gh = async args => {
    calls.push(args);
    return args[1] === 'list' ? JSON.stringify([{ url: 'https://example.com/pull/9' }]) : '';
  };

  await assert.rejects(mergePullRequest(h.root, 'api', item.id, { gh }), /https:\/\/example\.com\/other-repo\/pull\/9 is not the pull request open on its branch hobkin\/9-fix in this repository \(that is https:\/\/example\.com\/pull\/9\), so nothing was asked/);

  assert.ok(calls.every(args => args[1] !== 'merge'));
  assert.equal(read(h, item).state, 'pr');
});

test('a PR that does not merge says why and changes nothing', async t => {
  const h = workspace(t);
  const item = finished(h, 'hobkin/8-fix', { state: 'pr', pr: 'https://example.com/pull/8' });
  const gh = async args => {
    if (args[1] === 'list') return JSON.stringify([{ url: 'https://example.com/pull/8' }]);
    throw Object.assign(Error('failed'), { stderr: 'Head branch was modified.\nmore' });
  };

  await assert.rejects(mergePullRequest(h.root, 'api', item.id, { head: 'abc1234', gh }), /did not merge: Head branch was modified\.$/);

  assert.equal(read(h, item).state, 'pr');
});

test('what the user does from a card names the work and its project, and the line for Chat adds a PR\'s link', async t => {
  const h = workspace(t);
  writeMode(h.root, { enabled: true });
  branched(h.checkout, 'hobkin/abc', 'feature.txt', 'feature\n');
  const merged = finished(h, 'hobkin/abc');
  const declined = finished(h, 'hobkin/no');
  const sentBack = finished(h, 'hobkin/back');
  const closed = finished(h, 'hobkin/old');
  const published = finished(h, 'hobkin/8-fix', { state: 'pr', pr: 'https://example.com/pull/8' });

  const mergeReply = await mergeItem(h.root, 'api', merged.id);
  const declineReply = declineItem(h.root, 'api', declined.id);
  const askReply = askAgent(h.root, 'api', sentBack.id, 'Rename it.');
  const doneReply = markDone(h.root, 'api', closed.id);
  const reviewReply = requestReview(h.root, 'api', published.id);

  const answered = [[merged, mergeReply], [declined, declineReply], [sentBack, askReply], [closed, doneReply], [published, reviewReply]];
  for (const [item, { message, told }] of answered) {
    assert.match(message, new RegExp(`"${item.title}"`));
    assert.match(message, / on api\b/);
    assert.equal(told.title, item.title);
  }
  assert.match(reviewReply.message, /leaves the list while it is reviewed, and comes back to approve with its grade\.$/);
  assert.doesNotMatch(reviewReply.message, /example\.com/, 'the reply stays short');
  assert.match(reviewReply.told.line, /"work 4" on api \(https:\/\/example\.com\/pull\/8\)/);
  assert.equal(declineReply.told.line, declineReply.message, 'with no PR, Chat says what the reply says');
});

test('only an item with an open PR merges or opens on its host', async t => {
  const h = workspace(t);
  const local = finished(h, 'hobkin/abc');
  const published = finished(h, 'hobkin/8-fix', { state: 'pr', pr: 'https://example.com/pull/8' });
  const opened = [];

  await assert.rejects(mergePullRequest(h.root, 'api', local.id, { gh: async () => {} }), /is branch, so it has no open PR/);
  const answer = await openPullRequest(h.root, 'api', published.id, { open: async url => { opened.push(url); } });

  assert.deepEqual(opened, ['https://example.com/pull/8']);
  assert.match(answer.message, /Opened https:\/\/example\.com\/pull\/8/);
});

test('asking for changes on a PR sends an agent back to its branch with the user\'s words', t => {
  const h = workspace(t);
  writeMode(h.root, { enabled: true });
  const item = finished(h, 'hobkin/8-fix', { state: 'pr', pr: 'https://example.com/pull/8' });

  askAgent(h.root, 'api', item.id, 'Rename the flag.');

  assert.equal(read(h, item).state, 'open');
  assert.equal(read(h, item).branch, 'hobkin/8-fix');
  assert.equal(read(h, item).workNote, 'Rename the flag.');
});

test('with work mode off or paused, a note, a rebase or a review asked on a card goes to the main agent, and nothing is queued', t => {
  const h = workspace(t);
  const published = finished(h, 'hobkin/8-fix', { state: 'pr', pr: 'https://example.com/pull/8' });
  const stuck = finished(h, 'hobkin/abc');
  const unreviewed = finished(h, 'hobkin/def');

  const noteReply = askAgent(h.root, 'api', published.id, ' Rename the flag. ');
  writeMode(h.root, { enabled: true, pausedAt: new Date().toISOString() });
  const rebaseReply = askAgent(h.root, 'api', stuck.id, '');
  const reviewReply = requestReview(h.root, 'api', unreviewed.id);

  assert.deepEqual(noteReply.handOff, {
    project: 'api',
    item: published.id,
    title: 'work 0',
    branch: 'hobkin/8-fix',
    pr: 'https://example.com/pull/8',
    asked: 'The user\'s note: "Rename the flag." Make the change the user asked for on this branch, run its proof again and record it.',
    why: 'work mode is off',
  });
  assert.equal(noteReply.message, 'Work mode is off, so the request is queued for the main agent to make the requested change on "work 0" on api, run its proof again and record it in a session.');
  assert.equal(rebaseReply.handOff.why, 'work mode is paused');
  assert.equal(rebaseReply.handOff.asked, 'Close whatever stops this branch merging, run its proof again and record it.');
  assert.match(reviewReply.handOff.asked, /^Review this branch/);
  assert.deepEqual([noteReply, rebaseReply, reviewReply].map(({ told }) => told.did), ['sent it back with a note', 'sent it back with a note', 'asked for a review']);

  assert.deepEqual([published, stuck, unreviewed].map(item => read(h, item).state), ['pr', 'branch', 'branch']);
  assert.deepEqual(readMode(h.root).queueNext, []);
  assert.deepEqual(closingItems(h.root).map(({ doing }) => doing), ['working on your note', 'getting it ready to merge', 'reviewing it'], 'each card waits with its session');
  assert.equal(read(h, published).pushbacks.length, 1, 'a branch sent back still counts against its pattern');
});

test('a command queues a note whatever the mode, because no main agent hears it, and says nothing starts yet', async t => {
  const h = workspace(t);
  const item = finished(h, 'hobkin/abc');

  const asked = await runWorkCommand(h.root, ['ask', 'api', item.id, 'Rename', 'it.']);

  const queued = read(h, item);
  assert.equal(asked.handOff, undefined);
  assert.deepEqual([queued.state, queued.workNote], ['open', 'Rename it.']);
  assert.deepEqual(readMode(h.root).queueNext, [`item:api:${item.id}`]);
  assert.match(asked.message, /next\. Nothing starts while work mode is off\.$/);
});

test('the landing list is never cut short', async t => {
  const h = workspace(t);
  for (let index = 0; index < 52; index += 1) finished(h, `hobkin/many-${index}`);

  assert.equal(landingList(h.root).leftOut.length, 52);
});

test('the list starts with what is safest and smallest, and what cannot merge goes last', async t => {
  const h = workspace(t);
  const big = 'one\ntwo\nthree\nfour\nfive\nsix\n';
  branched(h.checkout, 'hobkin/risky', 'risky.txt', 'x\n');
  branched(h.checkout, 'hobkin/plain', 'plain.txt', 'x\n');
  branched(h.checkout, 'hobkin/large', 'large.txt', big);
  branched(h.checkout, 'hobkin/small', 'small.txt', 'x\n');
  branched(h.checkout, 'hobkin/stuck', 'app.txt');
  commit(h.checkout, 'app.txt', 'main moved\n');
  const names = ['risky', 'plain', 'large', 'small', 'stuck'];
  for (const name of names) finished(h, `hobkin/${name}`);
  reviewed(h, tipOf(h, 'hobkin/risky'), 'risky', 'D');
  reviewed(h, tipOf(h, 'hobkin/large'));
  reviewed(h, tipOf(h, 'hobkin/small'));

  await survey(h);

  assert.deepEqual(readyItems(h.root).map(({ branch }) => branch.slice(7)), ['small', 'large', 'plain', 'risky', 'stuck']);
});

test('a branch an agent is already fixing moves from the list to what agents are closing', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'app.txt');
  commit(h.checkout, 'app.txt', 'main moved\n');
  const item = finished(h, 'hobkin/abc');

  await survey(h);

  assert.equal(row(h, item).gap, 'closing');
  assert.deepEqual(closingItems(h.root).map(({ branch, doing }) => [branch, doing]), [['hobkin/abc', 'getting it ready to merge']]);
});

test('merging fast-forwards when it can, moves the checked-out folder, and pushes nothing', async t => {
  const h = workspace(t);
  const origin = withOrigin(h.base, h.checkout);
  branched(h.checkout, 'hobkin/abc', 'feature.txt', 'feature\n');
  const item = finished(h, 'hobkin/abc');
  const pushed = git(origin, 'rev-parse', 'main');

  const { message } = await mergeItem(h.root, 'api', item.id);

  assert.equal(tipOf(h, 'main'), tipOf(h, 'hobkin/abc'));
  assert.equal(git(origin, 'rev-parse', 'main'), pushed);
  assert.equal(read(h, item).state, 'merged');
  assert.match(message, /into main/);
  assert.match(message, /Nothing was pushed/);
});

test('merging makes a merge commit when main has moved, even with the folder on another branch', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'feature.txt', 'feature\n');
  commit(h.checkout, 'other.txt', 'other\n');
  git(h.checkout, 'switch', '-q', '-c', 'mine');
  const item = finished(h, 'hobkin/abc');

  await mergeItem(h.root, 'api', item.id);

  assert.equal(git(h.checkout, 'branch', '--show-current'), 'mine');
  assert.equal(git(h.checkout, 'rev-parse', 'main^2'), tipOf(h, 'hobkin/abc'));
  assert.match(git(h.checkout, 'show', 'main:feature.txt'), /feature/);
  assert.match(git(h.checkout, 'log', '-1', '--format=%s', 'main'), /work 0/);
});

test('uncommitted work in the way of a merge stops it, and nothing moves', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'feature.txt', 'feature\n');
  writeFileSync(join(h.checkout, 'feature.txt'), 'mine, not committed\n');
  const before = tipOf(h, 'main');
  const item = finished(h, 'hobkin/abc');

  await assert.rejects(mergeItem(h.root, 'api', item.id), /uncommitted/);

  assert.equal(tipOf(h, 'main'), before);
  assert.equal(read(h, item).state, 'branch');
});

test('a candidate edited after handoff and a moved destination both need a new check before landing', async t => {
  const h = workspace(t);
  const branch = 'hobkin/abc';
  branched(h.checkout, branch, 'feature.txt', 'feature\n');
  const { id } = finished(h, branch);
  const head = tipOf(h, branch);
  const expectedTip = tipOf(h, 'main');
  git(h.checkout, 'checkout', '-q', branch);
  writeFileSync(join(h.checkout, 'app.txt'), 'unfinished\n');
  await assert.rejects(mergeItem(h.root, 'api', id, { head, expectedTip }), /uncommitted/);
  assert.equal(git(h.checkout, 'status', '--porcelain'), 'M app.txt');
  assert.equal(tipOf(h, 'main'), expectedTip);
  git(h.checkout, 'checkout', '-q', 'main');
  git(h.checkout, 'commit', '-qam', 'Other work');
  const newer = tipOf(h, 'main');
  await assert.rejects(mergeItem(h.root, 'api', id, { head, expectedTip }), /moved/);
  assert.equal(tipOf(h, 'main'), newer);
});

test('a confirmed local edit plan keeps the index and working files intact while the approved commit lands', async t => {
  const h = workspace(t);
  const branch = 'hobkin/abc';
  branched(h.checkout, branch, 'app.txt', 'the fix\n');
  const { id } = finished(h, branch);
  const head = tipOf(h, branch);
  const tip = tipOf(h, 'main');
  const plan = () => localEditsPlan(h.checkout, 'main', tip, head, head);
  assert.equal(await plan(), null);
  writeFileSync(join(h.checkout, 'my-notes.txt'), 'mine\n');
  assert.equal(await plan(), null, 'unrelated edits need no special action');
  writeFileSync(join(h.checkout, 'app.txt'), 'staged\n');
  git(h.checkout, 'add', 'app.txt');
  writeFileSync(join(h.checkout, 'app.txt'), 'still editing\n');
  const edits = () => [git(h.checkout, 'status', '--porcelain'), git(h.checkout, 'diff'), git(h.checkout, 'diff', '--cached')];
  const before = edits();
  const keepEdits = await plan();
  assert.match(keepEdits.branch, /^local-edits\//);
  assert.equal(git(h.checkout, 'branch', '--show-current'), 'main', 'preview never changes the checkout');
  assert.deepEqual(edits(), before);
  const result = await mergeItem(h.root, 'api', id, { head, keepEdits });
  assert.match(result.message, /local-edits\//);
  assert.equal(git(h.checkout, 'branch', '--show-current'), keepEdits.branch);
  assert.equal(tipOf(h, 'HEAD'), tip);
  assert.equal(tipOf(h, 'main'), head);
  assert.deepEqual(edits(), before);
  assert.equal(readItems(h.root, 'api')[0].state, 'merged');
});

test('a stale or substituted local edit plan never switches the checkout or moves main', async t => {
  const h = workspace(t);
  const branch = 'hobkin/abc';
  branched(h.checkout, branch, 'feature.txt', 'the fix\n');
  const { id } = finished(h, branch);
  const head = tipOf(h, branch);
  const tip = tipOf(h, 'main');
  writeFileSync(join(h.checkout, 'feature.txt'), 'mine\n');
  const plan = await localEditsPlan(h.checkout, 'main', tip, head, head);
  assert.ok(plan);
  const land = keepEdits => mergeItem(h.root, 'api', id, { head, keepEdits });
  await assert.rejects(land({ ...plan, branch: 'unrelated' }), /changed/);
  git(h.checkout, 'branch', plan.branch, tip);
  await assert.rejects(land(plan), /changed/);
  assert.equal(tipOf(h, 'main'), tip);
  assert.equal(git(h.checkout, 'branch', '--show-current'), 'main');
  assert.equal(git(h.checkout, 'status', '--porcelain'), '?? feature.txt');
});

test('uncommitted work elsewhere in the folder does not get in the way', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'feature.txt', 'feature\n');
  writeFileSync(join(h.checkout, 'app.txt'), 'mine, not committed\n');
  const item = finished(h, 'hobkin/abc');

  await mergeItem(h.root, 'api', item.id);

  assert.equal(read(h, item).state, 'merged');
});

test('a conflict stops a merge and says what to do', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'app.txt');
  commit(h.checkout, 'app.txt', 'main moved\n');
  const before = tipOf(h, 'main');
  const item = finished(h, 'hobkin/abc');

  await assert.rejects(mergeItem(h.root, 'api', item.id), /conflicts with main/);

  assert.equal(tipOf(h, 'main'), before);
});

test('merging a branch also closes the finished branches it holds', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/first', 'first.txt', 'first\n');
  git(h.checkout, 'switch', '-q', 'hobkin/first');
  git(h.checkout, 'switch', '-q', '-c', 'hobkin/second');
  commit(h.checkout, 'second.txt', 'second\n');
  git(h.checkout, 'switch', '-q', 'main');
  const first = finished(h, 'hobkin/first');
  const second = finished(h, 'hobkin/second');

  await mergeItem(h.root, 'api', second.id);

  assert.equal(read(h, first).state, 'merged');
});

test('declining keeps the branch and takes the item off the list', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'feature.txt', 'feature\n');
  const item = finished(h, 'hobkin/abc');
  await survey(h);

  declineItem(h.root, 'api', item.id);

  assert.equal(read(h, item).state, 'declined');
  assert.ok(tipOf(h, 'hobkin/abc'));
  assert.equal(row(h, item), undefined);
});

test('sending an agent back keeps the branch and carries the user\'s words', t => {
  const h = workspace(t);
  writeMode(h.root, { enabled: true });
  const item = finished(h, 'hobkin/abc');

  askAgent(h.root, 'api', item.id, 'Keep the old flag working.');

  assert.equal(read(h, item).state, 'open');
  assert.equal(read(h, item).branch, 'hobkin/abc');
  assert.equal(read(h, item).workNote, 'Keep the old flag working.');
  assert.equal(closingItems(h.root)[0].doing, 'working on your note');
});

test('a row knows whether it has a description and recorded proof', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'feature.txt', 'feature\n');
  const bare = finished(h, 'hobkin/abc');
  const told = finished(h, 'hobkin/abc', { proof: 'It failed, then it passed.' });
  mkdirSync(join(h.root, 'work', 'api', 'prs'), { recursive: true });
  writeFileSync(prFile(h.root, 'api', told.id), 'Title\n');

  await survey(h);

  assert.deepEqual([row(h, bare).described, row(h, bare).proved], [false, false]);
  assert.deepEqual([row(h, told).described, row(h, told).proved], [true, true]);
});

test('the next five rows without a description or proof get an agent, once, and the sixth waits for one of them to finish', async t => {
  const h = workspace(t);
  const names = ['one', 'two', 'three', 'four', 'five', 'six'];
  for (const name of names) {
    branched(h.checkout, `hobkin/${name}`, `${name}.txt`, 'x\n');
    finished(h, `hobkin/${name}`);
  }
  await survey(h);

  const filled = fillGaps(h.root, NOW);
  const fixes = readItems(h.root, 'api').filter(item => item.kind === 'pr-fix');

  assert.equal(filled.length, 5);
  assert.equal(fixes.length, 5);
  assert.ok(fixes.every(({ branch, ships }) => branch && ships));

  await survey(h);
  assert.deepEqual(fillGaps(h.root, NOW), [], 'a row being closed keeps its place, so nothing new is filed');

  const [{ id }] = readItems(h.root, 'api').filter(item => item.kind === 'pr-fix');
  updateItem(h.root, 'api', id, { state: 'done' }, NOW);
  for (const { id: maker } of readItems(h.root, 'api').filter(item => item.kind === 'fix').slice(0, 1)) updateItem(h.root, 'api', maker, { proof: 'It passed.' }, NOW);
  fillGaps(h.root, NOW);
});

test('a quality grade belongs to its commit too, and sorts within a safety grade', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/weak', 'weak.txt', 'x\n');
  branched(h.checkout, 'hobkin/good', 'good.txt', 'x\n');
  branched(h.checkout, 'hobkin/moved', 'moved.txt', 'x\n');
  const weak = finished(h, 'hobkin/weak', { quality: { rating: 'D', reason: 'No test covers it.', head: tipOf(h, 'hobkin/weak') } });
  const good = finished(h, 'hobkin/good', { quality: { rating: 'A', reason: 'Well covered.', head: tipOf(h, 'hobkin/good') }, notices: 'Authors see a failed save.' });
  const moved = finished(h, 'hobkin/moved', { quality: { rating: 'A', reason: 'Well covered.', head: 'older' } });

  await survey(h);

  assert.deepEqual(readyItems(h.root).map(({ item }) => item), [good.id, moved.id, weak.id]);
  assert.equal(row(h, good).notices, 'Authors see a failed save.');
  assert.equal(row(h, good).quality.stale, false);
  assert.equal(row(h, moved).quality.stale, true);
});

test('a row with no branch holds nothing, even beside an open PR', async t => {
  const h = workspace(t);
  const { id } = fileItem(h.root, 'api', { key: 'setting:dns', kind: 'yours', title: 'Point the domain', brief: 'At the registrar.' }, NOW);
  await surveyUnmerged(h.root, { now: NOW, reviews: h.reviews, gh: async () => JSON.stringify([{ number: 1, title: 'x', url: 'u', state: 'OPEN', headRefName: 'hobkin/pr', statusCheckRollup: [] }]) });

  assert.equal(readyItems(h.root).find(({ item }) => item === id).holds, 0);
});

test('a step only a person can take waits in the list and no agent runs it', async t => {
  const h = workspace(t);
  const { id } = fileItem(h.root, 'api', { key: 'setting:https', kind: 'yours', title: 'Turn on HTTPS enforcement', brief: 'Settings, Pages, Enforce HTTPS.' }, NOW);

  await survey(h);

  assert.equal(readyItems(h.root).find(({ item }) => item === id).gap, 'yours');
});

test('an agent saying done on a branch with commits of its own is recorded as finished on that branch', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'feature.txt', 'feature\n');
  const item = finished(h, 'hobkin/abc', { state: 'doing' });

  await agentSays(h, { id: item.id, state: 'done', summary: 'All done.' });

  assert.equal(read(h, item).state, 'branch');
  assert.equal(read(h, item).summary, 'All done.');
});

test('done stays done when the branch holds nothing new, or is a fix on another item\'s branch', async t => {
  const h = workspace(t);
  git(h.checkout, 'branch', 'hobkin/empty');
  branched(h.checkout, 'hobkin/made', 'feature.txt', 'feature\n');
  const nothing = finished(h, 'hobkin/empty', { state: 'doing' });
  const fix = finished(h, 'hobkin/made', { state: 'doing', kind: 'pr-fix' });
  const noBranch = fileItem(h.root, 'api', { key: 'look', kind: 'chore', title: 'Look', brief: 'Check it.' }, NOW);

  for (const { id } of [nothing, fix, noBranch]) await agentSays(h, { id, state: 'done' });

  assert.deepEqual([read(h, nothing).state, read(h, fix).state, read(h, noBranch).state], ['done', 'done', 'done']);
});

test('only code writes what landed, what the user closed, what an offer holds and which commit a review was asked for', async t => {
  const h = workspace(t);
  const item = finished(h, 'hobkin/abc');

  await agentSays(h, { id: item.id, landed: { route: 'key' }, closedByUser: true, offerHeldUntil: 'x', pushbacks: [], reviewAskedFor: 'abc1234' });

  const { landed, closedByUser, offerHeldUntil, pushbacks, reviewAskedFor } = read(h, item);
  assert.deepEqual([landed, closedByUser, offerHeldUntil, pushbacks, reviewAskedFor], [undefined, undefined, undefined, undefined, undefined]);
});

test('a finished branch whose item says done shows as not landed, and merges', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'feature.txt', 'feature\n');
  const item = finished(h, 'hobkin/abc', { state: 'done' });
  await survey(h);

  assert.equal(row(h, item).gap, 'unlanded');

  await mergeItem(h.root, 'api', item.id);

  assert.equal(read(h, item).state, 'merged');
  assert.equal(tipOf(h, 'main'), tipOf(h, 'hobkin/abc'));
});

test('a closing pass gives an item that says done its finished state back while its branch waits to merge, and one the user closed stays closed', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'feature.txt', 'feature\n');
  branched(h.checkout, 'hobkin/closed', 'other.txt', 'other\n');
  const said = finished(h, 'hobkin/abc', { state: 'done' });
  const closed = finished(h, 'hobkin/closed', { state: 'done', closedByUser: true });

  await surveyAndClose(h.root, { now: NOW, gh: async () => '[]', reviews: h.reviews, launchReviews: false });

  assert.equal(read(h, said).state, 'branch', 'it is finished work again, which every card action takes');
  assert.equal(read(h, closed).state, 'done');
  assert.equal(row(h, closed), undefined);
});

test('a scoped closing pass changes only the named item', async t => {
  const h = workspace(t);
  const waiting = ['hobkin/first', 'hobkin/second'].map(branch => {
    branched(h.checkout, branch, `${branch.split('/')[1]}.txt`);
    return finished(h, branch, { state: 'done' });
  });
  await survey(h);
  await restoreWaitingWork(h.root, { only: 'api', itemId: waiting[0].id, now: NOW });
  assert.deepEqual(waiting.map(item => read(h, item).state), ['branch', 'done']);
});

test('a done branch stays done when its patch is integrated into the local default', async t => {
  const h = workspace(t);
  const branch = 'hobkin/local-landed';
  git(h.checkout, 'update-ref', 'refs/remotes/origin/main', tipOf(h, 'main'));
  branched(h.checkout, branch, 'feature.txt', 'feature\n');
  const head = tipOf(h, branch);
  git(h.checkout, 'switch', '-q', 'main');
  git(h.checkout, 'merge', '--squash', '--quiet', branch);
  git(h.checkout, 'commit', '-qm', 'Squash feature');
  const item = finished(h, branch, { state: 'done', acceptance: { head } });

  await agentSays(h, { id: item.id, state: 'done' });

  assert.equal(read(h, item).state, 'done');
  assert.equal((await branchComparison(h.checkout, branch)).status, 'integrated');
});

test('closing does not reopen a done branch already integrated into the local default', async t => {
  const h = workspace(t);
  const branch = 'hobkin/closing-landed';
  branched(h.checkout, branch, 'feature.txt', 'feature\n');
  git(h.checkout, 'switch', '-q', 'main');
  git(h.checkout, 'merge', '--squash', '--quiet', branch);
  git(h.checkout, 'commit', '-qm', 'Squash feature');
  const item = finished(h, branch, { state: 'done' });

  await survey(h);
  await restoreWaitingWork(h.root, { only: 'api', itemId: item.id, now: NOW });

  assert.equal(read(h, item).state, 'done');
});

test('a done branch stays done when its patch was cherry-picked onto the local default', async t => {
  const h = workspace(t);
  const branch = 'hobkin/cherry-landed';
  branched(h.checkout, branch, 'feature.txt', 'feature\n');
  const head = tipOf(h, branch);
  git(h.checkout, 'switch', '-q', 'main');
  commit(h.checkout, 'other.txt', 'already on main\n');
  git(h.checkout, 'cherry-pick', head);
  const item = finished(h, branch, { state: 'done', acceptance: { head } });

  await agentSays(h, { id: item.id, state: 'done' });

  assert.equal(read(h, item).state, 'done');
  assert.equal((await branchComparison(h.checkout, branch)).status, 'integrated');
});

test('a done branch already on the fetched default stays done until its head has a pending change', async t => {
  const h = workspace(t);
  const branch = 'hobkin/readiness';
  branched(h.checkout, branch);
  git(h.checkout, 'update-ref', 'refs/remotes/origin/main', tipOf(h, branch));
  commit(h.checkout, 'local.txt', 'local only\n');
  const head = tipOf(h, branch);
  const item = finished(h, branch, { state: 'done', acceptance: { head } });
  const sync = () => surveyAndClose(h.root, { only: 'api', now: NOW, gh: async () => '[]', reviews: h.reviews });

  await sync();
  assert.equal(read(h, item).state, 'done');
  updateItem(h.root, 'api', item.id, { state: 'branch' }, NOW); // already reopened by an older sync
  const repair = () => reconcileCompletedItem(h.root, 'api', item.id);
  assert.equal((await repair()).state, 'done');
  assert.equal(read(h, item).completedHead, head);
  assert.equal(await repair(), null, 'repeated reconciliation writes nothing');
  assert.equal(row(h, item), undefined);
  updateItem(h.root, 'api', item.id, { state: 'branch' }, NOW);
  await sync();
  assert.equal(read(h, item).state, 'done', 'normal sync repairs a legacy reopen before treating it as a merge');
  assert.equal(read(h, item).landed, undefined);

  git(h.checkout, 'switch', '-q', branch);
  commit(h.checkout, 'next.txt', 'new work\n');
  git(h.checkout, 'switch', '-q', 'main');
  await sync();
  assert.equal(read(h, item).state, 'branch');
  assert.equal(await repair(), null, 'the old completion does not close a new head');
});

test('a done item does not reopen when the default shares no known ancestor with its branch', async t => {
  const h = workspace(t);
  const branch = 'hobkin/no-common-base';
  git(h.checkout, 'switch', '--orphan', branch);
  commit(h.checkout, 'other.txt', 'unrelated\n');
  git(h.checkout, 'switch', '-q', 'main');
  const item = finished(h, branch, { state: 'done', acceptance: { head: tipOf(h, 'main') } });

  await agentSays(h, { id: item.id, state: 'done' });
  assert.equal(read(h, item).state, 'done');
  await surveyAndClose(h.root, { now: NOW, gh: async () => '[]', reviews: h.reviews });
  assert.equal(read(h, item).state, 'done');
  assert.equal(row(h, item), undefined);
});

test('a user closing it keeps it closed, and the branch stays', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'feature.txt', 'feature\n');
  const item = finished(h, 'hobkin/abc', { state: 'done' });
  await survey(h);

  markDone(h.root, 'api', item.id);
  await survey(h);

  assert.equal(read(h, item).closedByUser, true);
  assert.equal(row(h, item), undefined);
  assert.ok(tipOf(h, 'hobkin/abc'));
});

test('a done item with nothing to land stays out of the list', async t => {
  const h = workspace(t);
  git(h.checkout, 'branch', 'hobkin/empty');
  branched(h.checkout, 'hobkin/shared', 'feature.txt', 'feature\n');
  const nothing = finished(h, 'hobkin/empty', { state: 'done' });
  finished(h, 'hobkin/shared');
  const fix = finished(h, 'hobkin/shared', { state: 'done', kind: 'pr-fix' });
  const alongside = finished(h, 'hobkin/shared', { state: 'done' });

  await survey(h);

  assert.deepEqual([row(h, nothing), row(h, fix), row(h, alongside)], [undefined, undefined, undefined]);
});

test('merging a branch with nothing the default branch lacks is refused', async t => {
  const h = workspace(t);
  git(h.checkout, 'branch', 'hobkin/empty');
  const item = finished(h, 'hobkin/empty', { state: 'done' });
  const before = tipOf(h, 'main');

  await assert.rejects(mergeItem(h.root, 'api', item.id), /nothing main lacks/);

  assert.equal(tipOf(h, 'main'), before);
});

test('a hobkin branch with no item gets one, once, titled from its last commit', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/stray', 'stray.txt', 'Add the stray thing\n');
  branched(h.checkout, 'hobkin/abc-kept-20260601-120000', 'kept.txt', 'Work in progress kept by Hobkin\n');

  await survey(h);
  await survey(h);

  const filed = readItems(h.root, 'api');
  assert.deepEqual(filed.map(({ title, state, branch }) => [title, state, branch]), [['Add the stray thing', 'branch', 'hobkin/stray']]);
  assert.equal(row(h, filed[0]).gap, 'land');
});

test('a branch the user dropped keeps its item, and no second one is filed', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/stray', 'stray.txt', 'Add the stray thing\n');
  await survey(h);
  const [item] = readItems(h.root, 'api');
  updateItem(h.root, 'api', item.id, { state: 'dropped' }, NOW);

  await survey(h);

  assert.deepEqual(readItems(h.root, 'api').map(({ state }) => state), ['dropped']);
});

test('the survey says what each branch touches, reading only', async t => {
  const h = workspace(t);
  mkdirSync(join(h.checkout, 'app', 'models'), { recursive: true });
  mkdirSync(join(h.checkout, 'test'));
  commit(h.checkout, 'test/old.test.js', 'old\n');
  commit(h.checkout, 'app/models/fee.rb', 'one\n');
  git(h.checkout, 'switch', '-qc', 'hobkin/abc');
  commit(h.checkout, 'app/models/fee.rb', 'one\ntwo\nthree\n');
  unlinkSync(join(h.checkout, 'test', 'old.test.js'));
  commit(h.checkout, 'README.md', 'Readme\n');
  git(h.checkout, 'switch', '-q', 'main');
  finished(h, 'hobkin/abc');

  await survey(h);

  const { area, paths: changed, deletedTests, title } = unit(h, 'hobkin/abc');
  assert.equal(area, 'app/models');
  assert.deepEqual(changed.toSorted(), ['README.md', 'app/models/fee.rb', 'test/old.test.js']);
  assert.deepEqual(deletedTests, ['test/old.test.js']);
  assert.equal(title, 'Readme');
});

test('a merge writes what landed, and the layer over it merges on its own once it is the bottom', async t => {
  const h = workspace(t);
  mkdirSync(join(h.checkout, 'lib', 'money'), { recursive: true });
  git(h.checkout, 'switch', '-qc', 'hobkin/first');
  commit(h.checkout, 'lib/money/first.rb', 'first\n');
  git(h.checkout, 'switch', '-qc', 'hobkin/second');
  commit(h.checkout, 'lib/money/second.rb', 'second\ntwo\n');
  git(h.checkout, 'switch', '-q', 'main');
  const first = finished(h, 'hobkin/first');
  const second = finished(h, 'hobkin/second', { quality: { rating: 'A', reason: 'Fine.', head: tipOf(h, 'hobkin/second') } });
  reviewed(h, tipOf(h, 'hobkin/second'));
  await survey(h);

  await mergeItem(h.root, 'api', first.id, { now: NOW });
  assert.equal(read(h, first).landed.area, 'lib/money');
  assert.equal(read(h, first).landed.sha, tipOf(h, 'main'));
  await survey(h);

  await mergeItem(h.root, 'api', second.id, { route: 'key', read: 'diff', readMs: 4200, now: NOW });

  const { sha, at, route, read: seen, readMs, safety, quality, size, area, spot } = read(h, second).landed;
  assert.equal(sha, tipOf(h, 'main'));
  assert.deepEqual([at, route, seen, readMs, spot], [new Date(NOW).toISOString(), 'key', 'diff', 4200, false]);
  assert.deepEqual([safety.grade, safety.rating, quality.rating, area], ['safe', 'A', 'A', 'lib/money']);
  assert.deepEqual(size, { additions: 2, deletions: 0, files: 1 }, 'what the layer merged is its own change');
});

test('a merge from the command line is the chat route, with nothing read', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'feature.txt', 'feature\n');
  const item = finished(h, 'hobkin/abc');

  await runWorkCommand(h.root, ['merge', 'api', item.id]);

  const { route, read: seen, readMs } = read(h, item).landed;
  assert.deepEqual([route, seen, readMs], ['chat', 'none', 0]);
});

test('a merge compares the commit it was asked about with the branch, and refuses if it moved', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'feature.txt', 'feature\n');
  const item = finished(h, 'hobkin/abc');
  const offered = tipOf(h, 'hobkin/abc');
  git(h.checkout, 'switch', '-q', 'hobkin/abc');
  commit(h.checkout, 'more.txt', 'more\n');
  git(h.checkout, 'switch', '-q', 'main');
  const before = tipOf(h, 'main');

  await assert.rejects(mergeItem(h.root, 'api', item.id, { head: offered }), /moved/);

  assert.equal(tipOf(h, 'main'), before);
  assert.equal(read(h, item).state, 'branch');
  assert.equal(read(h, item).landed, undefined);
});

test('a merge made elsewhere is found by the survey and recorded as remote', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'feature.txt', 'feature\n');
  const item = finished(h, 'hobkin/abc', { quality: { rating: 'B', reason: 'Fine.', head: tipOf(h, 'hobkin/abc') } });
  reviewed(h, tipOf(h, 'hobkin/abc'));
  await survey(h);

  git(h.checkout, 'merge', '-q', '--no-ff', '--no-edit', 'hobkin/abc');
  await surveyUnmerged(h.root, { now: NOW + 1000, gh: async () => '[]', reviews: h.reviews });

  const { state, landed } = read(h, item);
  assert.equal(state, 'merged');
  assert.deepEqual([landed.route, landed.read, landed.readMs], ['remote', 'none', 0]);
  assert.equal(landed.sha, tipOf(h, 'hobkin/abc'));
  assert.deepEqual([landed.safety.grade, landed.quality.rating, landed.area], ['safe', 'B', 'root']);
  assert.deepEqual(landed.size, { additions: 1, deletions: 0, files: 1 });
});

test('a PR merged on the remote keeps its merge commit and what the survey knew of it', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/7-fix', 'feature.txt', 'feature\n');
  const item = finished(h, 'hobkin/7-fix', { state: 'pr', pr: 'https://example.com/pull/7' });
  const opened = pull(7, { additions: 12, deletions: 3, changedFiles: 2, headRefOid: tipOf(h, 'hobkin/7-fix'), baseRefOid: tipOf(h, 'main') });
  await surveyUnmerged(h.root, { now: NOW, gh: async () => JSON.stringify([opened]), reviews: h.reviews });

  const merged = { ...opened, state: 'MERGED', mergedAt: '2026-06-02T00:00:00Z', mergeCommit: { oid: 'abc123' } };
  await surveyUnmerged(h.root, { now: NOW + 1000, gh: async () => JSON.stringify([merged]), reviews: h.reviews });

  const { landed } = read(h, item);
  assert.deepEqual([landed.sha, landed.at, landed.route, landed.area], ['abc123', '2026-06-02T00:00:00Z', 'remote', 'root']);
  assert.deepEqual(landed.size, { additions: 12, deletions: 3, files: 2 });
});

test('a fix on a branch is not a change of its own, so only the item that made it lands', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'feature.txt', 'feature\n');
  const maker = finished(h, 'hobkin/abc');
  const { id } = fileItem(h.root, 'api', { key: 'ship:rebase', kind: 'pr-fix', title: 'Rebase it', brief: 'Rebase it.' }, NOW);
  updateItem(h.root, 'api', id, { branch: 'hobkin/abc' }, NOW);
  await survey(h);

  git(h.checkout, 'merge', '-q', '--no-ff', '--no-edit', 'hobkin/abc');
  await surveyUnmerged(h.root, { now: NOW + 1000, gh: async () => '[]', reviews: h.reviews });

  assert.equal(read(h, { id }).state, 'merged');
  assert.equal(read(h, { id }).landed, undefined);
  assert.equal(read(h, maker).landed.route, 'remote');
});
