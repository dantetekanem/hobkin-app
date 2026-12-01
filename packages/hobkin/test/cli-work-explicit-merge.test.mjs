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

test('no checks reported needs matching branch, plan and queue evidence before the confirmed PR merges', async t => {
  const { host, head, merge } = fixture(t);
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
  for (const [branch, rules] of [[summary, { ...denied, message: 'Resource not accessible' }], [{ ...summary, protected: true }, denied], [{ ...summary, name: 'old' }, denied], [{ ...summary, protection: {} }, denied]]) {
    await assert.rejects(merge(head, probe(branch, rules)), /could not be read/);
  }
  host.graphqlError = true;
  await assert.rejects(merge(head, probe(summary, denied)), /could not be read/);
  host.graphqlError = false;
  assert.deepEqual(host.merges(), []);
  await merge(head, probe(summary, denied));
  assert.deepEqual(host.merges(), [['pr', 'merge', host.url, '--merge', '--match-head-commit', head]]);
});

test('unrecognized branch rules and unreadable check app pins hold even a green PR', async t => {
  const { host, head, merge } = fixture(t);
  for (const rule of [{ type: 'new_required_gate' }, { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'test', integration_id: 'unreadable' }] } }]) {
    const gh = args => args.at(-1).endsWith('/rules/branches/main') ? Promise.resolve(JSON.stringify([[rule]])) : host.gh(args);
    await assert.rejects(merge(head, gh), /could not be read/);
    assert.deepEqual(host.merges(), []);
  }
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
