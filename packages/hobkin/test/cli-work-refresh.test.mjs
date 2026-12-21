import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { initialize } from '../src/cli/config.mjs';
import { runWorkCommand } from '../src/cli/work/commands.mjs';
import { mergeRefreshed, REFRESH_HANDED_OFF, refreshThenMerge } from '../src/cli/work/refresh.mjs';
import { chooseProject, fileItem, readItems, updateItem, writeMode, writeOwnerView } from '../src/cli/work/store.mjs';
import { closingItems, readyItems } from '../src/cli/work/reads.mjs';
import { codeHost } from './helpers/code-host.mjs';
import { branched, commit, git, repository } from './helpers/work-fixture.mjs';

const NOW = Date.parse('2026-06-01T12:00:00Z');

function workspace(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-refresh-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'home');
  initialize(root, { cwd: base });
  const checkout = repository(base, 'api');
  chooseProject(root, checkout, 'important', NOW);
  writeMode(root, { enabled: true });
  return { root, checkout };
}

function finished(h, branch, change = {}) {
  const { id } = fileItem(h.root, 'api', { key: branch, kind: 'fix', title: 'Fix the job spec', brief: 'Evidence and first change.' }, NOW);
  return updateItem(h.root, 'api', id, { state: 'branch', branch, proof: 'The spec passes.', ...change }, NOW);
}

const read = (h, { id }) => readItems(h.root, 'api').find(item => item.id === id);
// What a run that brought the branch up to date leaves behind: the branch finished again, with its proof.
const refreshEnds = (h, item, change = {}) => updateItem(h.root, 'api', item.id, { state: 'branch', workNote: null, proof: 'The spec passes on main.', ...change }, NOW + 2000);

const legacy = { at: new Date(NOW).toISOString(), read: 'page', readMs: 900 };

function checkJob(note) {
  assert.match(note, /rebase/i);
  assert.match(note, /resolve conflicts/i);
  assert.match(note, /checks/);
  assert.match(note, /proof/);
  assert.match(note, /fresh review and approval/i);
  assert.match(note, /do not merge/i);
  assert.doesNotMatch(note, /hobkin work merge/);
}

test('refresh queues only an update against the shown commit; it never carries over approval', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'job.txt');
  const head = git(h.checkout, 'rev-parse', 'hobkin/abc');
  const item = finished(h, 'hobkin/abc', { explicitMergeHead: head });
  const said = await refreshThenMerge(h.root, 'api', item.id, { head, read: 'page', readMs: 900, now: NOW + 1000 });

  const asked = read(h, item);
  assert.equal(asked.state, 'open');
  checkJob(asked.workNote);
  assert.ok(asked.workNote.includes(head));
  assert.deepEqual(asked.refreshForReview, { at: new Date(NOW + 1000).toISOString() });
  assert.ok(!asked.mergeWhenFresh && !asked.explicitMergeHead);
  assert.match(said.message, /Queued "Fix the job spec" on api for refresh/);
  assert.match(said.message, /fresh review and approval/);
  assert.equal(said.told.line, said.message);
  await assert.rejects(refreshThenMerge(h.root, 'api', item.id, { now: NOW + 1500 }), /No second refresh/);
});

test('two confirmations racing the head check cannot both claim a refresh', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/job');
  const item = finished(h, 'hobkin/job');
  const head = git(h.checkout, 'rev-parse', item.branch);
  const ask = () => refreshThenMerge(h.root, 'api', item.id, { head, now: NOW });
  const results = await Promise.allSettled([ask(), ask()]);
  assert.deepEqual(results.map(({ status }) => status).sort(), ['fulfilled', 'rejected']);
  assert.match(results.find(({ reason }) => reason).reason.message, /No second refresh/);
});

test('a worker cannot create or erase a refresh claim via an item report', async t => {
  const h = workspace(t);
  const item = finished(h, 'hobkin/abc');
  const report = fields => runWorkCommand(h.root, ['item', 'api'], Readable.from([JSON.stringify({ id: item.id, ...fields })]));
  await report({ mergeWhenFresh: legacy, refreshForReview: legacy });
  assert.ok(!read(h, item).mergeWhenFresh && !read(h, item).refreshForReview);
  await refreshThenMerge(h.root, 'api', item.id, { now: NOW });
  await report({ refreshForReview: null });
  assert.ok(read(h, item).refreshForReview);
});

test('a rewritten branch goes back for review once its run ends, with the note and base intact', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'job.txt');
  commit(h.checkout, 'other.txt', 'main moved on\n');
  const base = git(h.checkout, 'rev-parse', 'main');
  const item = finished(h, 'hobkin/abc');
  await refreshThenMerge(h.root, 'api', item.id, { now: NOW + 1000 });
  assert.deepEqual(await mergeRefreshed(h.root, { now: NOW + 1500 }), []);
  git(h.checkout, 'switch', '-q', item.branch);
  commit(h.checkout, 'extra.txt', 'new head\n');
  git(h.checkout, 'switch', '-q', 'main');
  refreshEnds(h, item, { left: 'Check the migration.' });
  writeOwnerView(h.root, { running: [{ id: 'work:api:do:1', slug: 'api', item: item.id, lane: 'do', title: 'api: Fix the job spec' }] });
  writeFileSync(join(h.root, 'runtime.lock'), '');
  assert.deepEqual(await mergeRefreshed(h.root, { now: NOW + 3000 }), [], 'it may report back before the run ends');
  assert.ok(read(h, item).refreshForReview);
  writeOwnerView(h.root, { running: [] });

  const [report] = await mergeRefreshed(h.root, { now: NOW + 4000 });
  assert.match(report.told.line, /fresh review and approval/);
  assert.doesNotMatch(report.told.line, /checks passed|refreshed successfully|merged "/i);
  assert.equal(read(h, item).state, 'branch');
  assert.equal(read(h, item).left, 'Check the migration.');
  assert.equal(read(h, item).refreshForReview, null);
  assert.equal(git(h.checkout, 'rev-parse', 'main'), base);
  assert.deepEqual(await mergeRefreshed(h.root, { now: NOW + 5000 }), []);
});

test('legacy flags on finished branches, PRs, pending runs and cancelled work never authorize a merge', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'job.txt');
  const base = git(h.checkout, 'rev-parse', 'main');
  const branch = finished(h, 'hobkin/abc', { mergeWhenFresh: legacy });
  const pull = finished(h, 'hobkin/8', { state: 'pr', pr: 'https://example.com/pull/8', mergeWhenFresh: legacy });
  const queued = finished(h, 'hobkin/def', { state: 'open', mergeWhenFresh: legacy });
  const cancelled = finished(h, 'hobkin/ghi', { state: 'declined', mergeWhenFresh: legacy });
  const calls = [];
  const gh = async args => { calls.push(args); return '[]'; };
  await mergeRefreshed(h.root, { now: NOW + 1000, gh });
  for (const item of [branch, pull, queued, cancelled]) {
    assert.equal(read(h, item).state, item.state);
    assert.equal(read(h, item).mergeWhenFresh, null);
  }
  assert.ok(read(h, queued).refreshForReview);
  refreshEnds(h, queued, { state: 'pr', pr: 'https://example.com/pull/9' });
  await mergeRefreshed(h.root, { now: NOW + 3000, gh });
  assert.equal(read(h, queued).refreshForReview, null);
  assert.equal(git(h.checkout, 'rev-parse', 'main'), base);
  assert.deepEqual(calls, []);
});

test('cancelled refresh loses its claim without reporting success', async t => {
  const h = workspace(t);
  const item = finished(h, 'hobkin/abc');
  await refreshThenMerge(h.root, 'api', item.id, { now: NOW });
  refreshEnds(h, item, { state: 'declined' });
  assert.deepEqual(await mergeRefreshed(h.root, { now: NOW + 3000 }), []);
  assert.equal(read(h, item).refreshForReview, null);
});

test('a PR refresh checks the host and refuses a moved head or a late response after closure', async t => {
  const h = workspace(t);
  const branch = 'hobkin/8';
  branched(h.checkout, branch);
  const head = git(h.checkout, 'rev-parse', branch);
  const host = codeHost({ number: 8, branch, head });
  const item = finished(h, branch, { state: 'pr', pr: host.url });
  host.view.headRefOid = 'f'.repeat(40);
  await assert.rejects(refreshThenMerge(h.root, 'api', item.id, { head, gh: host.gh }), /moved/);
  assert.deepEqual(read(h, item), item);
  host.view.headRefOid = head;
  const gh = async args => {
    updateItem(h.root, 'api', item.id, { state: 'declined' });
    return host.gh(args);
  };
  await assert.rejects(refreshThenMerge(h.root, 'api', item.id, { head, gh }));
  assert.equal(read(h, item).state, 'declined');
  assert.deepEqual(host.merges(), []);
});

test('a PR update ends with a fresh approval required and no further host call', async t => {
  const h = workspace(t);
  const branch = 'hobkin/8';
  branched(h.checkout, branch);
  const head = git(h.checkout, 'rev-parse', branch);
  const host = codeHost({ number: 8, branch, head });
  const item = finished(h, branch, { state: 'pr', pr: host.url });
  await refreshThenMerge(h.root, 'api', item.id, { head, gh: host.gh, now: NOW });
  assert.ok(host.calls.length);
  const calls = host.calls.length;
  host.view.headRefOid = 'a'.repeat(40);
  refreshEnds(h, item, { state: 'pr' });
  const [report] = await mergeRefreshed(h.root, { now: NOW + 3000, gh: host.gh });
  assert.match(report.told.line, /fresh review and approval/);
  assert.equal(host.calls.length, calls);
  assert.deepEqual(host.merges(), []);
  assert.equal(read(h, item).state, 'pr');
});

test('off or paused, the main agent gets only a pinned update for fresh review', async t => {
  const h = workspace(t);
  branched(h.checkout, 'hobkin/abc', 'job.txt');
  const item = finished(h, 'hobkin/abc');
  const head = git(h.checkout, 'rev-parse', item.branch);
  writeMode(h.root, { enabled: false });
  await assert.rejects(refreshThenMerge(h.root, 'api', item.id, { head: 'f'.repeat(40) }), /moved/);
  assert.deepEqual(read(h, item), item);
  const off = await refreshThenMerge(h.root, 'api', item.id, { head, now: NOW + 1000 });
  writeMode(h.root, { enabled: true, pausedAt: new Date(NOW).toISOString() });
  await assert.rejects(refreshThenMerge(h.root, 'api', item.id, { now: NOW + 1000 }), /No second refresh/);
  const second = finished(h, 'hobkin/def');
  const paused = await refreshThenMerge(h.root, 'api', second.id, { now: NOW + 1000 });

  assert.equal(read(h, item).state, 'branch');
  assert.ok(!read(h, item).mergeWhenFresh);
  assert.equal(read(h, item).withMainAgent.doing, REFRESH_HANDED_OFF);
  assert.equal(off.handOff.branch, item.branch);
  assert.equal(off.handOff.why, 'work mode is off');
  assert.ok(off.handOff.asked.includes(head));
  checkJob(off.handOff.asked);
  checkJob(paused.handOff.asked);
  assert.equal(paused.handOff.why, 'work mode is paused');
  assert.match(off.message, /fresh review and approval/);
});

test('only finished work can be refreshed, including a waiting branch once called done but not one closed by the user', async t => {
  const h = workspace(t);
  const { id } = fileItem(h.root, 'api', { key: 'new', kind: 'fix', title: 'Not started', brief: 'Evidence.' }, NOW);
  await assert.rejects(refreshThenMerge(h.root, 'api', id, { now: NOW }), /"Not started" is open, so there is no branch to refresh\./);
  branched(h.checkout, 'hobkin/said', 'said.txt', 'said\n');
  const said = finished(h, 'hobkin/said', { state: 'done' });
  const closed = finished(h, 'hobkin/closed', { state: 'done', closedByUser: true });
  await refreshThenMerge(h.root, 'api', said.id, { now: NOW });
  assert.equal(read(h, said).state, 'open');
  assert.ok(read(h, said).refreshForReview);
  await assert.rejects(refreshThenMerge(h.root, 'api', closed.id, { now: NOW }), /is done, so there is no branch to refresh/);
});

test('a closed handoff loses its stale claim without touching other session jobs', async t => {
  const h = workspace(t);
  const until = new Date(NOW + 10000).toISOString();
  const closed = finished(h, 'hobkin/closed', { state: 'dropped', withMainAgent: { until, doing: REFRESH_HANDED_OFF } });
  const other = finished(h, 'hobkin/other', { withMainAgent: { until, doing: 'reviewing it' } });
  assert.deepEqual(await mergeRefreshed(h.root, { now: NOW }), []);
  assert.equal(read(h, closed).withMainAgent, null);
  assert.deepEqual(read(h, other), other);
});

test('an older handoff keeps only its update claim, and expiry releases the card', async t => {
  const h = workspace(t);
  const now = Date.now();
  branched(h.checkout, 'hobkin/fix', 'fix.txt', 'fix\n');
  const withMainAgent = { until: new Date(now + 10000).toISOString(), doing: 'refreshing it, then merging it' };
  const item = finished(h, 'hobkin/fix', { withMainAgent });
  assert.equal(readyItems(h.root)[0].gap, 'closing');
  assert.deepEqual(closingItems(h.root).map(({ doing }) => doing), [REFRESH_HANDED_OFF]);
  assert.doesNotMatch(REFRESH_HANDED_OFF, /merg/i);
  await mergeRefreshed(h.root, { now });
  assert.equal(read(h, item).withMainAgent.doing, REFRESH_HANDED_OFF);
  await mergeRefreshed(h.root, { now: now + 10001 });
  assert.equal(read(h, item).withMainAgent, null);
  assert.equal(readyItems(h.root)[0].gap, 'land');
});
