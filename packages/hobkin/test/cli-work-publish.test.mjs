import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialize } from '../src/cli/config.mjs';
import { runWorkCommand } from '../src/cli/work/commands.mjs';
import { publishItem } from '../src/cli/work/controls.mjs';
import { chooseProject, fileItem, paths, prFile, readItems, setProjectPrMode, updateItem, writeOwnerView } from '../src/cli/work/store.mjs';
import { branched, git, repository, withOrigin } from './helpers/work-fixture.mjs';

const NOW = Date.parse('2026-06-01T12:00:00Z');
const BRANCH = 'hobkin/9-fix';

/** A project with a finished branch, and an origin of its own on disk, so a push goes nowhere but this test's folder. */
function workspace(t, { origin = true } = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-publish-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'home');
  initialize(root, { cwd: base });
  const checkout = repository(base, 'api');
  const remote = origin ? withOrigin(base, checkout) : null;
  chooseProject(root, checkout, 'important', NOW);
  branched(checkout, BRANCH, 'nine.txt', 'nine\n');
  const { id } = fileItem(root, 'api', { key: 'charge once', kind: 'fix', title: 'Charge once', brief: 'Retries charged twice.' }, NOW);
  const item = updateItem(root, 'api', id, { state: 'branch', branch: BRANCH }, NOW);
  return { root, checkout, remote, item, tip: git(checkout, 'rev-parse', BRANCH) };
}

/** gh as the test plays it: the open PRs it lists for the branch, and the address a new PR gets. */
function fakeGh(open = []) {
  const calls = [];
  const gh = async (args, cwd) => {
    calls.push({ args, cwd });
    if (args[1] === 'list') return JSON.stringify(open);
    if (args[1] === 'create') return 'Creating pull request...\nhttps://example.com/pull/9\n';
    throw Error(`unexpected gh ${args.join(' ')}`);
  };
  return { gh, calls };
}

const itemOf = (h) => readItems(h.root, 'api').find(({ id }) => id === h.item.id);
/** Where the origin's copy of the branch points, or nothing when it has none. */
function remoteTip(h) {
  try {
    return git(h.remote, 'rev-parse', '--verify', '--quiet', `refs/heads/${BRANCH}`);
  } catch {
    return '';
  }
}

test('an approved branch is pushed at the commit the user approved and gets its PR, and its item then waits on that PR', async t => {
  const h = workspace(t);
  mkdirSync(paths(h.root, 'api').prs, { recursive: true });
  writeFileSync(prFile(h.root, 'api', h.item.id), '# Charge once\n\nRetries no longer charge twice.\n');
  const { gh, calls } = fakeGh();

  const { message, told } = await publishItem(h.root, 'api', h.item.id, { head: h.tip, gh, now: NOW });

  assert.equal(remoteTip(h), h.tip);
  assert.deepEqual(calls.map(({ args }) => args.slice(0, 2)), [['pr', 'list'], ['pr', 'create']]);
  assert.deepEqual(calls[1].args, ['pr', 'create', '--repo', h.remote, '--head', BRANCH, '--base', 'main', '--title', 'Charge once', '--body-file', prFile(h.root, 'api', h.item.id)]);
  assert.equal(calls[1].cwd, h.checkout);
  assert.deepEqual([itemOf(h).state, itemOf(h).pr], ['pr', 'https://example.com/pull/9']);
  assert.match(message, /^Opened a PR for "Charge once" on api\.$/);
  assert.equal(told.did, 'opened its PR');
  assert.match(told.line, /https:\/\/example\.com\/pull\/9/);
});

test('a dirty candidate never reaches the remote or the code host', async t => {
  const h = workspace(t);
  const { gh, calls } = fakeGh();
  git(h.checkout, 'switch', '-q', BRANCH);
  writeFileSync(join(h.checkout, 'nine.txt'), 'uncommitted fix\n');
  await assert.rejects(publishItem(h.root, 'api', h.item.id, { head: h.tip, gh, now: NOW }), /uncommitted/);
  assert.equal(remoteTip(h), '');
  assert.deepEqual(calls, []);
  assert.equal(git(h.checkout, 'status', '--porcelain'), 'M nine.txt');
});

test('a branch that already has an open PR keeps that one, and its item waits on it', async t => {
  const h = workspace(t);
  const { gh, calls } = fakeGh([{ url: 'https://example.com/pull/78', headRefOid: 'whatever' }]);

  const { message } = await publishItem(h.root, 'api', h.item.id, { head: h.tip, gh, now: NOW });

  assert.deepEqual(calls.map(({ args }) => args[1]), ['list'], 'no second PR is opened');
  assert.deepEqual([itemOf(h).state, itemOf(h).pr], ['pr', 'https://example.com/pull/78']);
  assert.match(message, /already had a PR open/);
});

test('a project that opens draft PRs gets a draft', async t => {
  const h = workspace(t);
  setProjectPrMode(h.root, 'api', 'draft');
  const { gh, calls } = fakeGh();

  await publishItem(h.root, 'api', h.item.id, { head: h.tip, gh, now: NOW });

  assert.ok(calls[1].args.includes('--draft'));
});

function fakeGhOnPath(t, h) {
  const calls = join(h.root, 'gh-calls');
  writeFileSync(calls, '');
  writeFileSync(join(h.root, 'gh'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(calls)}, JSON.stringify(args) + '\\n');
if (args[1] === 'list') console.log('[]');
else if (args[1] === 'create') console.log('https://example.com/pull/9');
else process.exit(1);
`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${h.root}:${path}`;
  t.after(() => { process.env.PATH = path; });
  return () => readFileSync(calls, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
}

test('a worker opens its verified head in the current project mode without marking it complete', async t => {
  const h = workspace(t);
  const calls = fakeGhOnPath(t, h);
  writeFileSync(join(h.root, 'runtime.lock'), '');
  writeOwnerView(h.root, { running: [{ slug: 'api', item: h.item.id, branch: BRANCH }] });
  updateItem(h.root, 'api', h.item.id, { state: 'doing' }, NOW);
  const run = head => runWorkCommand(h.root, ['run-pr', 'api', h.item.id, head]);

  assert.equal((await run(h.tip)).pr, null, 'off keeps the branch local');
  assert.deepEqual(calls(), []);
  assert.equal(remoteTip(h), '');
  for (const mode of ['published', 'draft']) {
    setProjectPrMode(h.root, 'api', mode);
    await assert.rejects(run('wrong-head'), /moved/);
    const { pr } = await run(h.tip);
    assert.equal(pr, 'https://example.com/pull/9');
    assert.deepEqual(calls().at(-1), ['pr', 'create', '--repo', h.remote, '--head', BRANCH, '--base', 'main', '--title', 'Charge once', '--body', h.item.brief, ...(mode === 'draft' ? ['--draft'] : [])]);
    assert.equal(itemOf(h).state, 'doing', 'the run must still check CI and record its outcome');
  }
  writeOwnerView(h.root, { running: [] });
  await assert.rejects(run(h.tip), /running/);
});

test('local dependency work and repairs never auto-publish, even when the project opens PRs', async t => {
  const h = workspace(t);
  const calls = fakeGhOnPath(t, h);
  writeFileSync(join(h.root, 'runtime.lock'), '');
  const { id } = fileItem(h.root, 'api', { key: 'dependency:bundler:rack:3.3', kind: 'security', title: 'Patch rack', brief: 'Resolve the advisory.' }, NOW);
  for (const [mode, change] of [
    ['published', { kind: 'update', key: 'update:rack:3.3' }],
    ['draft', { kind: 'security', key: 'dependency:npm:motion:15' }],
    ['published', { kind: 'security', key: 'advisory:GHSA-xxxx-yyyy-zzzz' }],
    ['published', { kind: 'pr-fix', key: 'ship:rebase', ships: id }],
  ]) {
    setProjectPrMode(h.root, 'api', mode);
    updateItem(h.root, 'api', h.item.id, { ...change, state: 'doing' }, NOW);
    writeOwnerView(h.root, { running: [{ slug: 'api', item: h.item.id, branch: BRANCH }] });
    assert.deepEqual(await runWorkCommand(h.root, ['run-pr', 'api', h.item.id, h.tip]), { pr: null });
    writeOwnerView(h.root, { running: [] });
    updateItem(h.root, 'api', h.item.id, { state: 'branch' }, NOW);
    assert.equal(await publishItem(h.root, 'api', h.item.id, { automatic: true, head: h.tip }), null);
    assert.equal(itemOf(h).state, 'branch');
    assert.equal(remoteTip(h), '');
    assert.deepEqual(calls(), []);
  }
  await publishItem(h.root, 'api', h.item.id, { head: h.tip });
  assert.equal(remoteTip(h), h.tip, 'explicit publication still works');
});

test('a security fix unrelated to dependencies keeps the project publishing mode', async t => {
  const h = workspace(t);
  const { gh, calls } = fakeGh();
  setProjectPrMode(h.root, 'api', 'draft');
  updateItem(h.root, 'api', h.item.id, { kind: 'security', key: 'security:session-expiry' }, NOW);
  await publishItem(h.root, 'api', h.item.id, { automatic: true, head: h.tip, gh });
  assert.ok(calls.at(-1).args.includes('--draft'));
  assert.equal(remoteTip(h), h.tip);
});

test('an explicit CLI draft request overrides published for this PR', async t => {
  const h = workspace(t);
  const calls = fakeGhOnPath(t, h);
  setProjectPrMode(h.root, 'api', 'published');
  await runWorkCommand(h.root, ['publish', 'api', h.item.id, h.tip, 'draft']);
  assert.ok(calls().at(-1).includes('--draft'));
  assert.equal(itemOf(h).state, 'pr');
});

test('a branch that moved since it was approved, or a project with no origin, opens nothing and changes nothing', async t => {
  const moved = workspace(t);
  const { gh, calls } = fakeGh();
  await assert.rejects(publishItem(moved.root, 'api', moved.item.id, { head: 'abc1234', gh, now: NOW }), /moved since it was approved/);
  assert.equal(remoteTip(moved), '');
  assert.deepEqual(calls, []);
  assert.equal(itemOf(moved).state, 'branch');

  const local = workspace(t, { origin: false });
  await assert.rejects(publishItem(local.root, 'api', local.item.id, { head: local.tip, gh, now: NOW }), /no origin to push to/);
  assert.equal(itemOf(local).state, 'branch');
});
