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
