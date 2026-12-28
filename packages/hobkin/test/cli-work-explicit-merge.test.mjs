import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialize } from '../src/cli/config.mjs';
import { runWorkCommand } from '../src/cli/work/commands.mjs';
import { chooseProject, fileItem, readItems, updateItem } from '../src/cli/work/store.mjs';
import { codeHost, NOW } from './helpers/code-host.mjs';
import { branched, git, repository } from './helpers/work-fixture.mjs';

function fixture(t) {
  const base = mkdtempSync(join(tmpdir(), 'explicit-merge-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'home');
  initialize(root, { cwd: base });
  const checkout = repository(base, 'api');
  chooseProject(root, checkout, 'important', NOW);
  const branch = 'hobkin/7-fix';
  branched(checkout, branch);
  const head = git(checkout, 'rev-parse', branch);
  const host = codeHost({ number: 7, branch, head });
  const { id } = fileItem(root, 'api', { key: 'fix', kind: 'fix', title: 'Fix login', brief: 'Fix login failure.' }, NOW);
  updateItem(root, 'api', id, { state: 'pr', branch, pr: host.url }, NOW);
  const merge = (pin = head, gh = host.gh) => runWorkCommand(root, ['merge', 'api', id, pin], null, { gh });
  return { root, id, host, head, merge, change: () => readItems(root, 'api').find(item => item.id === id), state: () => readItems(root, 'api').find(item => item.id === id).state };
}

test('explicit CLI merge lands an ungraded PR on its host at the named commit', async t => {
  const { host, head, merge, state } = fixture(t);
  await merge();
  assert.deepEqual(host.merges(), [['pr', 'merge', host.url, '--merge', '--match-head-commit', head]]);
  assert.equal(state(), 'merged');
});

// What Hobkin could not read of its host is Hobkin's problem, not the user's: an explicit order goes on the host's own
// clean state, which the host enforces at the merge, and the reply says what Hobkin could not read.
const unreadRules = host => {
  host.view.statusCheckRollup = [];
  host.checksError = Object.assign(Error('gh'), { code: 1, stdout: '', stderr: `no checks reported on the '${host.view.headRefName}' branch` });
  const summary = { name: 'main', protected: false, protection: { enabled: false, required_status_checks: { enforcement_level: 'off', contexts: [], checks: [] } } };
  const denied = { message: 'Upgrade to GitHub Pro or make this repository public to enable this feature.', status: '403' };
  const probe = (branch, rules) => async args => {
    if (args.at(-1).endsWith('/branches/main')) {
      if (!args.includes('--slurp')) return JSON.stringify(branch);
      throw Object.assign(Error('gh'), { code: 1, stdout: JSON.stringify([rules]), stderr: `gh: ${rules.message} (HTTP 403)` });
    }
    return host.gh(args);
  };
  return [[summary, { ...denied, message: 'Resource not accessible' }], [{ ...summary, protected: true }, denied], [{ ...summary, name: 'old' }, denied], [{ ...summary, protection: {} }, denied]]
    .map(([branch, rules]) => probe(branch, rules));
};

test('an explicit merge Hobkin cannot read the branch rules of goes on its host\'s clean state, and says so', async t => {
  for (const index of [0, 1, 2, 3]) {
    const { host, head, merge, state } = fixture(t);
    const done = await merge(head, unreadRules(host)[index]);
    assert.deepEqual(host.merges(), [['pr', 'merge', host.url, '--merge', '--match-head-commit', head]]);
    assert.equal(state(), 'merged');
    assert.match(done.message, /Hobkin could not read its required checks or branch protection, so its host's own state decided the merge\./);
  }
});

test('unrecognized branch rules and unreadable check app pins leave a green PR to its host\'s clean state', async t => {
  for (const rule of [{ type: 'new_required_gate' }, { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'test', integration_id: 'unreadable' }] } }]) {
    const { host, head, merge, state } = fixture(t);
    const gh = args => args.at(-1).endsWith('/rules/branches/main') ? Promise.resolve(JSON.stringify([[rule]])) : host.gh(args);
    const done = await merge(head, gh);
    assert.deepEqual(host.merges(), [['pr', 'merge', host.url, '--merge', '--match-head-commit', head]]);
    assert.equal(state(), 'merged');
    assert.match(done.message, /Hobkin could not read/);
  }
});

test('what Hobkin could not read never lets through a PR its host does not call clean', async t => {
  const { host, head, merge, state } = fixture(t);
  host.view.mergeStateStatus = 'BLOCKED';
  await assert.rejects(merge(head, unreadRules(host)[0]), /has not confirmed it is ready and clean to merge \(BLOCKED\)/);
  host.view.mergeStateStatus = 'CLEAN';
  host.view.mergeable = 'CONFLICTING';
  await assert.rejects(merge(head, unreadRules(host)[0]), /conflicts with its base branch/);
  assert.deepEqual(host.merges(), []);
  assert.equal(state(), 'pr');
});

test('explicit CLI merge refuses a moved head or unfinished checks', async t => {
  const { host, merge, state } = fixture(t);
  await assert.rejects(merge('a'.repeat(40)), /moved/);
  host.view.statusCheckRollup = [{ name: 'test', status: 'IN_PROGRESS' }];
  await assert.rejects(merge(), /checks/);
  assert.deepEqual(host.merges(), []);
  assert.equal(state(), 'pr');
});

test('explicit merge clears a queued review of its named head even if a check fails', async t => {
  const { root, id, host, head, merge, change } = fixture(t);
  updateItem(root, 'api', id, { state: 'open', reviewAsked: true });
  host.view.statusCheckRollup = [{ name: 'test', conclusion: 'FAILURE' }];
  await assert.rejects(merge(), /checks/);
  assert.equal(change().explicitMergeHead, head);
  assert.equal(change().state, 'pr');
  assert.equal(change().reviewAsked, false);
  assert.deepEqual(host.merges(), []);
});

test('the user\'s own order merges a change Hobkin sent back by itself, on its host or here, while nobody is on it', async t => {
  const raiseAsked = { rate: 6, scores: ['coverage'], needs: ['coverage scored 3, under 5'], items: [], failing: [], limits: null };
  const modelAsked = { machines: [{ name: 'Login', files: ['login.js'] }] };
  for (const asked of [{ raiseAsked }, { modelAsked }, { raiseAsked, reviewAsked: true }]) {
    for (const own of [{}, { pr: null }]) {
      const { root, id, host, head, merge, change } = fixture(t);
      updateItem(root, 'api', id, { state: 'open', ...own, ...asked });
      await merge(head);
      const { state, reviewAsked = false, ...now } = change();
      assert.deepEqual([state, reviewAsked, now.raiseAsked ?? null, now.modelAsked ?? null], ['merged', false, null, null]);
      assert.equal(host.merges().length, own.pr === null ? 0 : 1);
    }
  }

  // What the user themselves asked of it first is still to be done.
  const { root, id, head, merge, state } = fixture(t);
  updateItem(root, 'api', id, { state: 'open', pr: null, workNote: 'Name it better.', raiseAsked });
  await assert.rejects(merge(head), /is open/);
  assert.equal(state(), 'open');
});

test('checks can start when a draft becomes ready, but the new head still needs its own merge order', async t => {
  const { host, head, merge } = fixture(t);
  host.view.isDraft = true;
  host.view.statusCheckRollup = [{ name: 'test', status: 'IN_PROGRESS' }];
  const gh = async args => {
    if (args[0] === 'pr' && args[1] === 'ready') {
      Object.assign(host.view, { isDraft: false, headRefOid: 'b'.repeat(40), statusCheckRollup: [] });
      return '';
    }
    return host.gh(args);
  };
  await assert.rejects(merge(head, gh), /moved/);
  assert.equal(host.view.isDraft, false);
  assert.deepEqual(host.merges(), []);
});

test('a merged host response for a different head cannot close the work item', async t => {
  const { host, head, merge, state } = fixture(t);
  const gh = async args => {
    const reply = await host.gh(args);
    return args[1] === 'view' && host.merged ? JSON.stringify({ ...JSON.parse(reply), headRefOid: 'b'.repeat(40) }) : reply;
  };
  await assert.rejects(merge(head, gh), /different head/);
  assert.equal(state(), 'pr');
});

test('explicit merge makes a draft ready, rereads its head, and never queues a merge', async t => {
  const { host, head, merge, state } = fixture(t);
  host.view.isDraft = true;
  host.view.mergeStateStatus = 'DRAFT';
  const gh = async args => {
    if (args[0] === 'pr' && args[1] === 'ready') {
      host.calls.push(args);
      host.view.isDraft = false;
      host.view.mergeStateStatus = 'CLEAN';
      return '';
    }
    return host.gh(args);
  };
  host.queueRule = true;
  await assert.rejects(merge(head, gh), /queue/);
  assert.deepEqual(host.merges(), []);
  host.queueRule = false;
  await merge(head, gh);
  assert.equal(host.view.isDraft, false);
  assert.deepEqual(host.merges(), [['pr', 'merge', host.url, '--merge', '--match-head-commit', head]]);
  assert.equal(state(), 'merged');
});
