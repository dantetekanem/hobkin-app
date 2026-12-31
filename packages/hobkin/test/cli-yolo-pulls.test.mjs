import assert from 'node:assert/strict';
import { test } from 'node:test';
import { yoloPass } from '../src/cli/work/yolo-pass.mjs';
import { yoloStatus } from '../src/cli/work/yolo-report.mjs';
import { pullRequirements } from '../src/cli/work/yolo-pulls.mjs';
import { recordGrades } from '../src/cli/work/review-grades.mjs';
import { fileItem, readItems, updateItem } from '../src/cli/work/store.mjs';
import { surveyUnmerged } from '../src/cli/work/unmerged.mjs';
import { setYoloRules } from '../src/cli/work/yolo-rules.mjs';
import { branched, git } from './helpers/work-fixture.mjs';
import { codeHost, MERGE_COMMIT } from './helpers/code-host.mjs';
import { makeReady, NOW, scored, workspace } from './helpers/yolo-fixture.mjs';

/** Finished work Hobkin opened a pull request for, rated by Change Review at its head. */
function openedAsPull(h, title) {
  const branch = `hobkin/${title.toLowerCase().replaceAll(' ', '-')}`;
  branched(h.checkouts.api, branch);
  const head = git(h.checkouts.api, 'rev-parse', branch);
  const base = git(h.checkouts.api, 'merge-base', 'main', head);
  const host = codeHost({ number: 7, branch, head, baseRefOid: git(h.checkouts.api, 'rev-parse', 'main') });
  const { id } = fileItem(h.root, 'api', { key: title, kind: 'fix', title, brief: 'Evidence and first change.' }, NOW);
  updateItem(h.root, 'api', id, { state: 'pr', pr: host.url, branch, proof: 'The spec passes.', review: { kind: 'bug-fix', scores: scored(), head, base, by: 'change-review' } }, NOW);
  return { id, head, host };
}
const whyOf = (h, { id }) => yoloStatus(h.root, NOW).projects[0].changes.find(change => change.item === id);

test('pull requests ask while the switch is off, and with it on the unmet GitHub condition is named and keeps asking, and required checks that cannot be listed ask unless the user allowed it', async t => {
  const h = workspace(t);
  makeReady(h);
  const change = openedAsPull(h, 'Fix login');
  const { host } = change;
  await surveyUnmerged(h.root, { now: NOW, gh: host.gh, reviews: `${h.base}/no-reviews` });
  const pass = () => yoloPass(h.root, { now: NOW, gh: host.gh, handOff: () => {} });

  // Off, as shipped: it asks and says the switch is off, and nothing reaches the host for a merge.
  assert.deepEqual(await pass(), []);
  assert.deepEqual(whyOf(h, change), { item: change.id, title: 'Fix login', kind: 'a bug fix', rate: 10, why: 'automatic PR merges are off', setting: 'mergePulls' });
  assert.equal(host.merges().length, 0);

  // On for this project, with GitHub unable to list what its branch requires: it asks, and names the setting.
  setYoloRules(h.root, 'api', { mergePulls: true });
  host.protection = null;
  assert.deepEqual(await pass(), []);
  assert.equal(whyOf(h, change).why, 'Hobkin cannot list this branch\'s required checks, and merging on GitHub\'s own state alone is turned off');
  assert.deepEqual(await pass(), [], 'a second pass does not merge on the host\'s state alone');
  assert.equal(host.merges().length, 0);

  // An unmet condition on GitHub keeps it asking and names itself.
  host.protection = ['test'];
  host.mergeQueue = true;
  assert.deepEqual(await pass(), []);
  assert.match(whyOf(h, change).why, /merges through a queue/);
  host.mergeQueue = false;

  // Allowed: the host's own clean state is enough, after the one pass that says so.
  setYoloRules(h.root, null, { mergeWhenChecksUnlisted: true });
  host.protection = null;
  assert.deepEqual(await pass(), []);
  const [merged] = await pass();
  assert.equal(merged.checks, 'not listed');
  assert.equal(host.merges().length, 1);
});

test('the page can read what GitHub must have for each project, each met or not', async t => {
  const h = workspace(t);
  makeReady(h);
  const change = openedAsPull(h, 'Fix login');
  const { host } = change;
  await surveyUnmerged(h.root, { now: NOW, gh: host.gh, reviews: `${h.base}/no-reviews` });
  const met = async () => Object.fromEntries((await pullRequirements(h.root, 'api', { gh: host.gh })).requirements.map(({ key, met: value }) => [key, value]));

  assert.deepEqual(await met(), { requiredChecks: true, noMergeQueue: true, noApproval: true, checksAtCommit: true });
  host.protection = [];
  host.rules = [];
  host.mergeQueue = true;
  host.view.reviewDecision = 'REVIEW_REQUIRED';
  host.view.statusCheckRollup = [];
  assert.deepEqual(await met(), { requiredChecks: false, noMergeQueue: false, noApproval: false, checksAtCommit: false });
  host.protection = null;
  assert.equal((await met()).requiredChecks, null, 'what cannot be read is not called met');
  assert.ok(host.calls.every(args => !(args[0] === 'pr' && args[1] === 'merge')), 'nothing is written to GitHub');
  assert.deepEqual(await pullRequirements(h.root, 'nowhere', { gh: host.gh }), { pull: null, requirements: [] });
});

test('A1 regression through recordGrades -> yoloPass with mergePulls: true produces 0 merges when untested/CI-only/missing-test and 1 merge when demonstrated', async t => {
  const h = workspace(t);
  makeReady(h);
  setYoloRules(h.root, 'api', { mergePulls: true });

  const branch = 'hobkin/fix-a1';
  branched(h.checkouts.api, branch);
  const head = git(h.checkouts.api, 'rev-parse', branch);
  const base = git(h.checkouts.api, 'merge-base', 'main', head);
  const host = codeHost({ number: 42, branch, head, baseRefOid: git(h.checkouts.api, 'rev-parse', 'main') });
  const { id } = fileItem(h.root, 'api', { key: 'fix-a1', kind: 'fix', title: 'Fix A1 empty input', brief: 'A1. Empty input returns zero.' }, NOW);
  updateItem(h.root, 'api', id, { state: 'pr', pr: host.url, branch, proof: 'CI lint passed.' }, NOW);
  await surveyUnmerged(h.root, { now: NOW, gh: host.gh, reviews: `${h.base}/no-reviews` });
  const pass = () => yoloPass(h.root, { now: NOW, gh: host.gh, handOff: () => {} });

  // Case 1: Untested / CI-only / missing-test A1 with high numeric scores + missing proof + held decision -> 0 merge requests.
  recordGrades(h.root, 'api', id, {
    base,
    kind: 'bug-fix',
    head,
    scores: {
      ...scored({ coverage: 9, proof: 9, safety: 9, visibility: 9, rollback: 9 }),
      proof: { score: 9, evidence: 'CI lint passed; A1 not exercised.', facts: ['ci:lint-only'] },
    },
    missing: 'Test empty input for A1.',
    decision: {
      policyVersion: 1,
      candidate: { base, head },
      risk: 'safe',
      proof: 'missing',
      eligibility: 'held',
      requirements: [{ id: 'A1', summary: 'Empty input returns zero.', mandatory: true, state: 'missing', evidenceIds: [] }],
      evidenceIds: [],
      blockingReasons: ['A1 is untested (CI-only evidence does not demonstrate empty input)'],
      nextAction: 'Add and run a test for empty input.',
    },
  }, NOW);

  assert.match(whyOf(h, { id }).why, /A1 is untested/);
  assert.deepEqual(await pass(), []);
  assert.equal(host.merges().length, 0, 'untested/missing-test A1 produces 0 merge requests');
  // It went back to its agent for the missing test, and here it comes back at the same commit.
  const backAgain = () => {
    assert.equal(readItems(h.root, 'api').find(item => item.id === id).state, 'open');
    updateItem(h.root, 'api', id, { state: 'pr', raiseAsked: null, raises: null }, NOW);
  };
  backAgain();

  // Case 2: Even without a decision object, non-empty `missing` alone with 10/10 scores still produces 0 merge requests.
  recordGrades(h.root, 'api', id, {
    base,
    kind: 'bug-fix',
    head,
    scores: scored(),
    missing: 'Test empty input for A1.',
  }, NOW + 1000);
  assert.match(whyOf(h, { id }).why, /proof is still missing: Test empty input for A1\./);
  assert.deepEqual(await pass(), []);
  assert.equal(host.merges().length, 0, 'missing proof without decision still produces 0 merge requests');
  backAgain();

  // Case 3: Repaired demonstrated case -> exactly 1 merge request.
  recordGrades(h.root, 'api', id, {
    base,
    kind: 'bug-fix',
    head,
    scores: {
      ...scored({ coverage: 9, proof: 9, safety: 9, visibility: 9, rollback: 9 }),
      proof: { score: 9, evidence: 'test/empty.test.mjs passed for A1.', facts: ['test:empty.test.mjs'] },
    },
    decision: {
      policyVersion: 1,
      candidate: { base, head },
      risk: 'safe',
      proof: 'demonstrated',
      eligibility: 'eligible',
      requirements: [{ id: 'A1', summary: 'Empty input returns zero.', mandatory: true, state: 'proven', evidenceIds: ['test:empty.test.mjs'] }],
      evidenceIds: ['test:empty.test.mjs'],
      blockingReasons: [],
      nextAction: null,
    },
  }, NOW + 2000);

  const merged = await pass();
  assert.equal(merged.length, 1);
  assert.equal(host.merges().length, 1, 'demonstrated A1 produces exactly 1 merge request');
  assert.equal(readItems(h.root, 'api').find(item => item.id === id).state, 'merged');
});

test('ambiguous host merge failure reconciles authoritative PR state once so a merged PR is never double-merged or misclassified', async t => {
  const h = workspace(t);
  makeReady(h);
  setYoloRules(h.root, 'api', { mergePulls: true });

  // Case 1: Host actually merges the PR, then returns an ambiguous HTTP 502 / ETIMEDOUT error (not cutShort/killed).
  const first = openedAsPull(h, 'Fix timeout merge');
  const originalGh = first.host.gh;
  first.host.gh = async args => {
    if (args[0] === 'pr' && args[1] === 'merge' && !args.includes('--disable-auto')) {
      first.host.calls.push(args);
      first.host.merged = true;
      throw Object.assign(Error('HTTP 502 Bad Gateway'), { code: 'ETIMEDOUT', stderr: 'HTTP 502: Bad Gateway' });
    }
    return originalGh(args);
  };
  await surveyUnmerged(h.root, { now: NOW, gh: first.host.gh, reviews: `${h.base}/no-reviews` });

  const reports = await yoloPass(h.root, { now: NOW, gh: first.host.gh, handOff: () => {} });
  assert.equal(reports.length, 1);
  assert.equal(reports[0].target, MERGE_COMMIT);
  assert.equal(first.host.merges().length, 1);
  const item1 = readItems(h.root, 'api').find(item => item.id === first.id);
  assert.deepEqual([item1.state, item1.landed.route, item1.landed.sha], ['merged', 'yolo', MERGE_COMMIT]);
  // Subsequent pass must never double-merge.
  assert.deepEqual(await yoloPass(h.root, { now: NOW + 60000, gh: first.host.gh, handOff: () => {} }), []);
  assert.equal(first.host.merges().length, 1);

  // Case 2: Ambiguous error when host did NOT merge (PR still OPEN) records clean failure and does not misclassify as merged.
  const second = openedAsPull(h, 'Fix open 504');
  second.host.mergeError = Object.assign(Error('HTTP 504 Gateway Timeout'), { code: 'ETIMEDOUT', stderr: 'HTTP 504: Gateway Timeout' });
  await surveyUnmerged(h.root, { now: NOW, gh: second.host.gh, reviews: `${h.base}/no-reviews` });

  assert.deepEqual(await yoloPass(h.root, { now: NOW, gh: second.host.gh, handOff: () => {} }), []);
  const item2 = readItems(h.root, 'api').find(item => item.id === second.id);
  assert.equal(item2.state, 'pr');
  assert.match(item2.yoloPull.why, /HTTP 504: Gateway Timeout/);
  // Confirmed open -> no retry within same day.
  assert.deepEqual(await yoloPass(h.root, { now: NOW + 60000, gh: second.host.gh, handOff: () => {} }), []);
  assert.equal(second.host.merges().length, 1);
});

test('a repository with no hosted CI and a local test runner admits and merges a clean zero-check PR safely, and blocks again once workflows or required checks appear', async t => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const h = workspace(t);
  makeReady(h);
  setYoloRules(h.root, 'api', { mergePulls: true });

  // Give the repo a local test runner (Rails layout) committed on main and NO .github/workflows.
  mkdirSync(join(h.checkouts.api, 'bin'), { recursive: true });
  mkdirSync(join(h.checkouts.api, 'test'), { recursive: true });
  writeFileSync(join(h.checkouts.api, 'bin', 'rails'), '#!/bin/sh\n');
  writeFileSync(join(h.checkouts.api, 'test', 'test_helper.rb'), '');
  git(h.checkouts.api, 'add', 'bin/rails', 'test/test_helper.rb');
  git(h.checkouts.api, 'commit', '-q', '-m', 'Add local rails test runner');

  const branch = 'hobkin/fix-no-ci-pr';
  branched(h.checkouts.api, branch);
  const head = git(h.checkouts.api, 'rev-parse', branch);
  const base = git(h.checkouts.api, 'merge-base', 'main', head);
  const host = codeHost({ number: 226, branch, head, baseRefOid: git(h.checkouts.api, 'rev-parse', 'main') });
  host.view.statusCheckRollup = [];
  host.protection = [];
  host.rules = [];
  host.required = [];
  host.checksError = Object.assign(Error('Command failed'), { code: 1, stdout: '', stderr: `no checks reported on the '${branch}' branch` });

  const { id } = fileItem(h.root, 'api', { key: 'fix-no-ci-pr', kind: 'fix', title: 'Fix no-CI PR', brief: 'Small fix.' }, NOW);
  updateItem(h.root, 'api', id, { state: 'pr', pr: host.url, branch, proof: 'Rails tests pass.' }, NOW);
  await surveyUnmerged(h.root, { now: NOW, gh: host.gh, reviews: `${h.base}/no-reviews` });

  // Before rating, YOLO admits reviewHead instead of blocking on "has no checks at this commit".
  const unrated = whyOf(h, { id });
  assert.equal(unrated.reviewHead, head);
  assert.equal(unrated.turn, 'hobkin');

  // Once rated cleanly, YOLO merges the PR after confirming rules.names === [] and CLEAN.
  recordGrades(h.root, 'api', id, { base, kind: 'bug-fix', head, scores: scored() }, NOW);
  const reports = await yoloPass(h.root, { now: NOW, gh: host.gh, handOff: () => {} });
  assert.equal(reports.length, 1);
  assert.equal(host.merges().length, 1);
  assert.equal(readItems(h.root, 'api').find(item => item.id === id).state, 'merged');

  // Adding a GitHub workflow on main immediately re-enables the hosted CI requirement.
  mkdirSync(join(h.checkouts.api, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(h.checkouts.api, '.github', 'workflows', 'ci.yml'), 'name: CI\n');
  git(h.checkouts.api, 'add', '.github/workflows/ci.yml');
  git(h.checkouts.api, 'commit', '-q', '-m', 'Add CI workflow');
  const branch2 = 'hobkin/fix-with-ci-pr';
  branched(h.checkouts.api, branch2);
  const head2 = git(h.checkouts.api, 'rev-parse', branch2);
  const base2 = git(h.checkouts.api, 'merge-base', 'main', head2);
  const host2 = codeHost({ number: 227, branch: branch2, head: head2, baseRefOid: git(h.checkouts.api, 'rev-parse', 'main') });
  host2.view.statusCheckRollup = [];
  host2.protection = [];
  host2.rules = [];
  const second = fileItem(h.root, 'api', { key: 'fix-with-ci-pr', kind: 'fix', title: 'Fix with CI', brief: 'Small fix.' }, NOW);
  updateItem(h.root, 'api', second.id, { state: 'pr', pr: host2.url, branch: branch2, proof: 'Rails tests pass.', review: { kind: 'bug-fix', scores: scored(), head: head2, base: base2, by: 'change-review' } }, NOW);
  await surveyUnmerged(h.root, { now: NOW, gh: host2.gh, reviews: `${h.base}/no-reviews` });
  assert.deepEqual(await yoloPass(h.root, { now: NOW, gh: host2.gh, handOff: () => {} }), []);
  assert.equal(whyOf(h, { id: second.id }).why, 'its pull request has no checks at this commit');
});

test('a private free GitHub repo with branch protection off treats the GitHub Pro ruleset 403 as zero rules, while a generic 403 still fails closed', async t => {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const h = workspace(t);
  makeReady(h);
  setYoloRules(h.root, 'api', { mergePulls: true });

  mkdirSync(join(h.checkouts.api, 'bin'), { recursive: true });
  mkdirSync(join(h.checkouts.api, 'test'), { recursive: true });
  writeFileSync(join(h.checkouts.api, 'bin', 'rails'), '#!/bin/sh\n');
  writeFileSync(join(h.checkouts.api, 'test', 'test_helper.rb'), '# helper\n');
  git(h.checkouts.api, 'add', 'bin/rails', 'test/test_helper.rb');
  git(h.checkouts.api, 'commit', '-q', '-m', 'Add local rails test runner');

  const branch = 'hobkin/free-private-pr';
  branched(h.checkouts.api, branch);
  const head = git(h.checkouts.api, 'rev-parse', branch);
  const base = git(h.checkouts.api, 'merge-base', 'main', head);
  const host = codeHost({ number: 229, branch, head, baseRefOid: git(h.checkouts.api, 'rev-parse', 'main') });
  host.view.statusCheckRollup = [];
  host.required = [];
  host.checksError = Object.assign(Error('Command failed'), { code: 1, stdout: '', stderr: `no checks reported on the '${branch}' branch` });
  const baseGh = host.gh;
  let rulesError = Object.assign(Error('gh: HTTP 403'), {
    code: 1,
    stdout: JSON.stringify([{ message: 'Upgrade to GitHub Pro or make this repository public to enable this feature.', status: '403' }]),
    stderr: 'gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)\n',
  });
  let branchProtected = false;
  host.gh = async args => {
    if (args[0] === 'api' && args.at(-1) === 'repos/the-user/api/branches/main') {
      return JSON.stringify({
        name: 'main',
        protected: branchProtected,
        protection: { enabled: branchProtected, required_status_checks: { checks: [], contexts: [], enforcement_level: branchProtected ? 'everyone' : 'off' } },
      });
    }
    if (args[0] === 'api' && args.at(-1) === 'repos/the-user/api/rules/branches/main') throw rulesError;
    return baseGh(args);
  };

  // Generic 403 still fails closed (blocks zero-check PR).
  const first = fileItem(h.root, 'api', { key: 'free-private-pr', kind: 'fix', title: 'Free private PR', brief: 'Small fix.' }, NOW);
  updateItem(h.root, 'api', first.id, { state: 'pr', pr: host.url, branch, proof: 'Rails tests pass.' }, NOW);
  await surveyUnmerged(h.root, { now: NOW, gh: host.gh, reviews: `${h.base}/no-reviews` });
  recordGrades(h.root, 'api', first.id, { base, kind: 'bug-fix', head, scores: scored() }, NOW);
  const generic403 = Object.assign(Error('gh: HTTP 403'), { code: 1, stdout: JSON.stringify([{ message: 'Resource not accessible', status: '403' }]) });
  const plan403 = rulesError;
  rulesError = generic403;
  assert.deepEqual(await yoloPass(h.root, { now: NOW, gh: host.gh, handOff: () => {} }), []);
  assert.equal(host.merges().length, 0);

  // Plan 403 with branch protection off merges cleanly.
  rulesError = plan403;
  const reports = await yoloPass(h.root, { now: NOW, gh: host.gh, handOff: () => {} });
  assert.equal(reports.length, 1);
  assert.equal(host.merges().length, 1);
  assert.equal(readItems(h.root, 'api').find(item => item.id === first.id).state, 'merged');
});
