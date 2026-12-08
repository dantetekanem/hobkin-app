import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { carryOutAnswer } from '../src/cli/answer.mjs';
import { noteOutcome, readAutonomy } from '../src/cli/autonomy.mjs';
import { initialize } from '../src/cli/config.mjs';
import { fileDecision, openDecisions, recordedDecision } from '../src/cli/decisions.mjs';
import { cutOffReport, endSessionJob } from '../src/cli/session-log.mjs';
import { startSession } from '../src/cli/session.mjs';
import { answerOffer, askAgent, declineItem, declineStopped, mergeItem, mergePullRequest } from '../src/cli/work/controls.mjs';
import { pulseLaunches } from '../src/cli/work/launches.mjs';
import { chooseProject, fileItem, readItems, updateItem, writeMode } from '../src/cli/work/store.mjs';
import { branched, git, repository } from './helpers/work-fixture.mjs';

const NOW = Date.parse('2026-11-26T20:00:00Z');
const HOUR = 3600000;
const BRANCH_WORK = 'code-branch:api';

function home(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-autonomy-outcomes-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

/** A home with one code project, `api`, on a real repository. */
function workspace(t) {
  const base = home(t);
  const root = join(base, 'home');
  initialize(root, { cwd: base });
  const checkout = repository(base, 'api');
  chooseProject(root, checkout, 'important', NOW);
  return { base, root, checkout };
}

function finished(h, branch, change = {}) {
  const { id } = fileItem(h.root, 'api', { key: branch, kind: 'fix', title: branch, brief: 'Evidence and first change.' }, NOW);
  return updateItem(h.root, 'api', id, { state: 'branch', branch, ...change }, NOW);
}

const cleanRuns = (root, taskClass, count) => {
  for (let run = 0; run < count; run += 1) noteOutcome(root, taskClass, { clean: true }, NOW + run);
};
const promotionCards = root => openDecisions(root).filter(({ answerTo }) => answerTo?.kind === 'autonomy');

test('repeated clean streaks retain levels and do not file promotion questions across classes', t => {
  const root = home(t);
  for (const taskClass of ['code-fix:api', 'code-fix:web', 'code-branch:finances', 'code-branch:hobkin-app']) {
    cleanRuns(root, taskClass, 15);
    cleanRuns(root, taskClass, 15);
    assert.equal(readAutonomy(root)[taskClass].cleanStreak, 30);
  }
  const moduleUrl = new URL('../src/cli/autonomy.mjs', import.meta.url).href;
  execFileSync(process.execPath, ['-e', `import { noteOutcome } from ${JSON.stringify(moduleUrl)}; for (let i = 0; i < 15; i++) noteOutcome(${JSON.stringify(root)}, 'code-fix:api', { clean: true });`]);
  assert.equal(readAutonomy(root)['code-fix:api'].cleanStreak, 45);
  assert.equal(existsSync(join(root, 'decisions.jsonl')), false);
  assert.deepEqual(promotionCards(root), []);
  assert.equal(readAutonomy(root)['code-fix:api'].level, 'recommend');
  assert.equal(readAutonomy(root)['code-branch:hobkin-app'].level, 'report');
});

test('legacy promotion cards are retired without answers or level changes; other approvals stay open', async t => {
  const root = home(t);
  const choices = [{ value: 'yes', label: 'Yes' }, { value: 'no', label: 'No' }];
  const legacy = fileDecision(root, { from: 'hobkin', question: 'Promote?', choices, kind: 'autonomy', answerTo: { kind: 'autonomy', taskClass: 'code-fix:api' } }, NOW);
  const otherLegacy = fileDecision(root, { from: 'hobkin', question: 'Promote another?', choices, kind: 'autonomy', answerTo: { kind: 'autonomy', taskClass: 'code-branch:web' } }, NOW);
  const approval = fileDecision(root, { from: 'hobkin', question: 'Merge?', choices, answerTo: { kind: 'merge', slug: 'api' } }, NOW);
  cleanRuns(root, 'code-fix:api', 1);
  const before = readAutonomy(root);

  assert.deepEqual(openDecisions(root).map(({ id }) => id), [approval.id]);
  for (const { id } of [legacy, otherLegacy]) {
    const retired = recordedDecision(root, id);
    assert.ok(retired.retiredAt);
    assert.equal(retired.answer, undefined);
    await assert.rejects(carryOutAnswer(root, id, { value: 'yes' }, NOW), /already answered/);
  }
  assert.deepEqual(readAutonomy(root), before);
  assert.deepEqual(openDecisions(root).map(({ id }) => id), [approval.id]);
});

test('an outcome the ledger cannot take never stops the work it records', t => {
  const root = home(t);

  assert.equal(noteOutcome(root, 'Not A Class', { clean: true }, NOW), null);
});

test('a local merge is a clean run of the project\'s branch work, with the minutes the user took to read it', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/1-fix', 'fix.txt', 'fix\n');
  const item = finished(h, 'hobkin/1-fix');

  await mergeItem(h.root, 'api', item.id, { read: 'diff', readMs: 3 * 60000, now: NOW });

  const row = readAutonomy(h.root)[BRANCH_WORK];
  assert.deepEqual([row.level, row.runs, row.cleanStreak, row.reviewMinutes.recent], ['report', 1, 1, [3]]);
});

test('a PR merged from its card or by YOLO mode is a clean run', async t => {
  const h = workspace(t);
  const item = finished(h, 'hobkin/7-fix', { state: 'pr', pr: 'https://example.invalid/pull/7' });
  const merged = { state: 'MERGED', mergedAt: '2026-11-26T21:00:00Z', mergeCommit: { oid: 'abc123' }, headRefName: 'hobkin/7-fix' };
  const gh = async args => {
    if (args[1] === 'list') return JSON.stringify([{ url: 'https://example.invalid/pull/7' }]);
    return args[1] === 'view' ? JSON.stringify(merged) : '';
  };

  await mergePullRequest(h.root, 'api', item.id, { gh, now: NOW });

  const row = readAutonomy(h.root)[BRANCH_WORK];
  assert.deepEqual([row.runs, row.cleanStreak, row.overrides], [1, 1, 0]);
});

test('the user\'s no, from a card or a stopped run, and a branch sent back are overrides that move the class back a level at once', t => {
  const h = workspace(t);
  writeMode(h.root, { enabled: true });
  const declined = finished(h, 'hobkin/no');
  const stopped = finished(h, 'hobkin/stopped');
  const sentBack = finished(h, 'hobkin/back');

  declineItem(h.root, 'api', declined.id, NOW);
  const afterTheNo = readAutonomy(h.root)[BRANCH_WORK];
  assert.deepEqual([afterTheNo.level, afterTheNo.overrides], ['deadline', 1]);

  declineStopped(h.root, 'api', stopped.id, NOW);
  askAgent(h.root, 'api', sentBack.id, 'Rename it.', { now: NOW });

  const row = readAutonomy(h.root)[BRANCH_WORK];
  assert.deepEqual([row.level, row.runs, row.overrides, row.cleanStreak], ['draft', 3, 3, 0]);
});

test('the user\'s no to an offer of several branches is one override, however many branches it named', async t => {
  const h = workspace(t);
  const [one, two, three] = ['one', 'two', 'three'].map(name => finished(h, `hobkin/${name}`));
  const offered = { slug: 'api', item: one.id, head: 'tip', also: [{ item: two.id, head: 'tip' }, { item: three.id, head: 'tip' }] };

  await answerOffer(h.root, offered, 'no', NOW);

  assert.deepEqual(readItems(h.root, 'api').map(({ state }) => state), ['declined', 'declined', 'declined']);
  const row = readAutonomy(h.root)[BRANCH_WORK];
  assert.deepEqual([row.level, row.runs, row.overrides], ['deadline', 1, 1]);
});

test('a run\'s own question answered sends the agent on and says nothing against the work', t => {
  const h = workspace(t);
  writeMode(h.root, { enabled: true });
  const item = finished(h, 'hobkin/asked');

  askAgent(h.root, 'api', item.id, 'Yes, go on.', { answering: true, now: NOW });

  assert.equal(readAutonomy(h.root)[BRANCH_WORK], undefined);
});

test('a revert of a landed change is one undo, however many pulses see it', async t => {
  const h = workspace(t);
  const pulse = now => pulseLaunches(h.root, { now, gh: async () => '[]', fetch: async () => ({ ok: true }) });
  branched(h.checkout, 'hobkin/1-change', 'change.txt', 'changed\n');
  git(h.checkout, 'merge', '-q', '--no-ff', '--no-edit', '-m', 'Merge: Change', 'hobkin/1-change');
  const sha = git(h.checkout, 'rev-parse', 'HEAD');
  const { id } = fileItem(h.root, 'api', { key: 'change', kind: 'fix', title: 'Change', brief: 'Evidence and first change.' }, NOW);
  updateItem(h.root, 'api', id, { state: 'merged', branch: 'hobkin/1-change', landed: { sha, at: new Date(NOW).toISOString(), route: 'key' } }, NOW);

  await pulse(NOW + HOUR);
  assert.equal(readAutonomy(h.root)[BRANCH_WORK], undefined, 'a merge no one undid is no undo');

  git(h.checkout, 'revert', '--no-edit', '-m', '1', sha);
  await pulse(NOW + 2 * HOUR);
  await pulse(NOW + 3 * HOUR);

  const row = readAutonomy(h.root)[BRANCH_WORK];
  assert.deepEqual([row.undos, row.runs, row.level], [1, 0, 'deadline']);
});

test('a session whose brief names its task class counts its end there: clean once it completed, an override when the user stopped it', async t => {
  const root = home(t);
  const brief = 'Fix the flaky test.\n\nTask class: code-fix:hobkin\n';

  const done = await startSession({ root, cwd: root, brief, approved: true, now: NOW });
  endSessionJob(root, done, { id: 'run-1', status: 'completed', result: { text: 'Fixed it.' } });
  const afterDone = readAutonomy(root)['code-fix:hobkin'];
  assert.deepEqual([afterDone.runs, afterDone.cleanStreak, afterDone.overrides], [1, 1, 0]);

  const stopped = await startSession({ root, cwd: root, brief, approved: true, now: NOW });
  endSessionJob(root, stopped, { id: 'run-2', status: 'interrupted', userStop: { reason: 'Stopped from the agent view.' }, result: { text: '' } });
  const afterStop = readAutonomy(root)['code-fix:hobkin'];
  assert.deepEqual([afterStop.runs, afterStop.cleanStreak, afterStop.overrides], [2, 0, 1]);

  const failed = await startSession({ root, cwd: root, brief, approved: true, now: NOW });
  endSessionJob(root, failed, { id: 'run-3', status: 'failed', result: { status: 'failed', error: 'It broke.' } });
  const afterFailure = readAutonomy(root)['code-fix:hobkin'];
  assert.deepEqual([afterFailure.runs, afterFailure.overrides], [3, 1], 'a failed run is no clean one, and no override either');
});

test('a session cut off when hobkin closed or restarted counts nothing, so its class keeps its streak', async t => {
  const root = home(t);
  const brief = 'Fix the flaky test.\n\nTask class: code-fix:hobkin\n';
  const done = await startSession({ root, cwd: root, brief, approved: true, now: NOW });
  endSessionJob(root, done, { id: 'run-1', status: 'completed', result: { text: 'Fixed it.' } });

  const cutOff = await startSession({ root, cwd: root, brief, approved: true, now: NOW });
  endSessionJob(root, cutOff, { id: 'run-2', status: 'interrupted', result: { text: cutOffReport('Halfway there.') } });

  const row = readAutonomy(root)['code-fix:hobkin'];
  assert.deepEqual([row.runs, row.cleanStreak, row.overrides], [1, 1, 0]);
});

test('a session whose brief names no task class counts nowhere, and one naming a class hobkin cannot read is refused', async t => {
  const root = home(t);

  const plain = await startSession({ root, cwd: root, brief: 'Look into the slow page.', approved: true, now: NOW });
  endSessionJob(root, plain, { id: 'run-1', status: 'completed', result: { text: 'Found it.' } });

  assert.deepEqual(Object.keys(readAutonomy(root)), ['code-branch']);
  await assert.rejects(startSession({ root, cwd: root, brief: 'Fix it.\nTask class: Code Fix\n', approved: true, now: NOW }), /task class is a lowercase kind/);
});
