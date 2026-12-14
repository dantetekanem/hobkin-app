import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { appendFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initialize } from '../src/cli/config.mjs';
import { runWorkCommand } from '../src/cli/work/commands.mjs';
import { checksMode, setChecks } from '../src/cli/work/build-settings.mjs';
import { evidenceAt, evidencePath, isFilteredCommand, known, outcomeOfCheckRun, recordEvidence, treeOf, workingTree } from '../src/cli/work/evidence.mjs';
import { chooseProject, fileItem } from '../src/cli/work/store.mjs';
import { director, studied } from './helpers/work-director.mjs';
import { commit, git, repository } from './helpers/work-fixture.mjs';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const MINUTE = 60000;

function workspace(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-evidence-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'home');
  initialize(root, { cwd: base });
  const checkout = repository(base, 'api');
  chooseProject(root, checkout, 'important', NOW);
  return { base, root, checkout };
}

const passed = (tree, more = {}) => ({ check: 'test:app.test.mjs', tree, outcome: 'passed', source: 'ci', ...more });

test('a result is read back for its tree and for no other', t => {
  const { root, checkout } = workspace(t);
  const first = git(checkout, 'rev-parse', 'HEAD');
  const tree = treeOf(checkout, first);
  recordEvidence(root, 'api', passed(tree, { head: first }), NOW);

  // The same content under another commit: only the message differs.
  git(checkout, 'commit', '-q', '--amend', '-m', 'first, said another way');
  const amended = git(checkout, 'rev-parse', 'HEAD');
  assert.notEqual(amended, first);
  assert.equal(treeOf(checkout, amended), tree);
  assert.equal(known(root, 'api', { tree: treeOf(checkout, amended), check: 'test:app.test.mjs' }).outcome, 'passed');

  // Other content is another tree, and nothing is known there.
  commit(checkout, 'app.txt', 'two\n');
  const changed = treeOf(checkout, 'HEAD');
  assert.notEqual(changed, tree);
  assert.equal(known(root, 'api', { tree: changed, check: 'test:app.test.mjs' }).outcome, 'unknown');
  // Going back to the earlier content finds what was known for it.
  commit(checkout, 'app.txt', 'one\n', 'back to one');
  assert.equal(known(root, 'api', { tree: treeOf(checkout, 'HEAD'), check: 'test:app.test.mjs' }).outcome, 'passed');
  // Another check on the same tree is its own question.
  assert.equal(known(root, 'api', { tree, check: 'typecheck:.' }).outcome, 'unknown');
});

test('a skipped, cancelled, neutral or unfinished check is unknown', t => {
  const { root, checkout } = workspace(t);
  const tree = treeOf(checkout, 'HEAD');
  assert.equal(outcomeOfCheckRun({ status: 'completed', conclusion: 'success' }), 'passed');
  assert.equal(outcomeOfCheckRun({ status: 'completed', conclusion: 'failure' }), 'failed');
  assert.equal(outcomeOfCheckRun({ status: 'completed', conclusion: 'timed_out' }), 'failed');
  for (const conclusion of ['skipped', 'neutral', 'cancelled', 'stale', 'action_required', 'startup_failure', null]) {
    assert.equal(outcomeOfCheckRun({ status: 'completed', conclusion }), null, String(conclusion));
  }
  for (const status of ['queued', 'in_progress', 'waiting', 'pending']) assert.equal(outcomeOfCheckRun({ status, conclusion: null }), null, status);
  assert.equal(outcomeOfCheckRun({ status: 'in_progress', conclusion: 'success' }), null);

  // Whatever is not a pass or a failure writes nothing, so it reads as unknown.
  for (const outcome of ['skipped', 'cancelled', 'neutral', 'pending', undefined, null]) {
    assert.equal(recordEvidence(root, 'api', { check: 'ci:test', tree, outcome, source: 'ci' }, NOW), null);
  }
  assert.equal(known(root, 'api', { tree, check: 'ci:test' }).outcome, 'unknown');
  assert.deepEqual(evidenceAt(root, 'api', tree), []);
});

test('failed wins across sources, and the newest wins within one', t => {
  const { root, checkout } = workspace(t);
  const tree = treeOf(checkout, 'HEAD');
  recordEvidence(root, 'api', passed(tree, { source: 'ci' }), NOW);
  recordEvidence(root, 'api', passed(tree, { source: 'pool', outcome: 'failed' }), NOW + MINUTE);
  const split = known(root, 'api', { tree, check: 'test:app.test.mjs' });
  assert.equal(split.outcome, 'failed');
  assert.deepEqual(split.results.map(({ source, outcome }) => [source, outcome]).sort(), [['ci', 'passed'], ['pool', 'failed']]);

  // The paired machine runs it again and it passes: its newer result replaces its older one.
  recordEvidence(root, 'api', passed(tree, { source: 'pool' }), NOW + 2 * MINUTE);
  assert.equal(known(root, 'api', { tree, check: 'test:app.test.mjs' }).outcome, 'passed');
  // A newer failure of a source that passed before takes its pass away.
  recordEvidence(root, 'api', passed(tree, { source: 'ci', outcome: 'failed' }), NOW + 3 * MINUTE);
  assert.equal(known(root, 'api', { tree, check: 'test:app.test.mjs' }).outcome, 'failed');
});

test('a clean reader does not take the agent\'s own run', t => {
  const { root, checkout } = workspace(t);
  const tree = treeOf(checkout, 'HEAD');
  recordEvidence(root, 'api', passed(tree, { source: 'run', command: 'bun test app.test.mjs' }), NOW);
  assert.equal(known(root, 'api', { tree, check: 'test:app.test.mjs' }).outcome, 'passed');
  assert.equal(known(root, 'api', { tree, check: 'test:app.test.mjs', clean: true }).outcome, 'unknown');
  // Its own failure does not stop a clean reader's pass either: a clean checkout answers for itself.
  recordEvidence(root, 'api', passed(tree, { source: 'lane' }), NOW + MINUTE);
  recordEvidence(root, 'api', passed(tree, { source: 'run', outcome: 'failed' }), NOW + 2 * MINUTE);
  assert.equal(known(root, 'api', { tree, check: 'test:app.test.mjs', clean: true }).outcome, 'passed');
  assert.equal(known(root, 'api', { tree, check: 'test:app.test.mjs' }).outcome, 'failed');
});

test('any of the checks a reader names answers it, and a whole suite speaks for one file', t => {
  const { root, checkout } = workspace(t);
  const tree = treeOf(checkout, 'HEAD');
  recordEvidence(root, 'api', { check: 'suite:test', tree, outcome: 'passed', source: 'pool' }, NOW);
  assert.equal(known(root, 'api', { tree, check: 'test:app.test.mjs', clean: true }).outcome, 'unknown');
  assert.equal(known(root, 'api', { tree, check: ['test:app.test.mjs', 'suite:test'], clean: true }).outcome, 'passed');
  recordEvidence(root, 'api', { check: 'test:app.test.mjs', tree, outcome: 'failed', source: 'lane' }, NOW + MINUTE);
  assert.equal(known(root, 'api', { tree, check: ['test:app.test.mjs', 'suite:test'], clean: true }).outcome, 'failed');
});

test('a result needs a tree, a check, a source it knows, and keeps only what it is given', t => {
  const { root, checkout } = workspace(t);
  const tree = treeOf(checkout, 'HEAD');
  assert.throws(() => recordEvidence(root, 'api', { check: 'test:a', tree: 'main', outcome: 'passed', source: 'ci' }, NOW), /tree/);
  assert.throws(() => recordEvidence(root, 'api', { check: '', tree, outcome: 'passed', source: 'ci' }, NOW), /check/);
  assert.throws(() => recordEvidence(root, 'api', { check: 'test:a', tree, outcome: 'passed', source: 'agent' }, NOW), /source/);
  const kept = recordEvidence(root, 'api', { check: 'test:a', tree, outcome: 'passed', source: 'run', command: `bun test ${'x'.repeat(900)}`, durationMs: 1200, by: 'run-1', head: git(checkout, 'rev-parse', 'HEAD'), output: 'never kept' }, NOW);
  assert.equal(kept.at, '2026-12-11T12:00:00.000Z');
  assert.equal(kept.command.length, 300);
  assert.equal('output' in kept, false);
  assert.deepEqual(JSON.parse(readFileSync(evidencePath(root, 'api'), 'utf8').trim()), kept);
});

test('the tree of the files as they are is the commit\'s tree once they are committed', t => {
  const { checkout } = workspace(t);
  const head = treeOf(checkout, 'HEAD');
  assert.equal(workingTree(checkout), head);
  writeFileSync(join(checkout, 'app.txt'), 'changed and not committed\n');
  writeFileSync(join(checkout, 'new.txt'), 'not added\n');
  const dirty = workingTree(checkout);
  assert.match(dirty, /^[0-9a-f]{40}$/);
  assert.notEqual(dirty, head);
  // Reading it stages nothing and leaves the files alone.
  assert.equal(git(checkout, 'status', '--porcelain'), 'M app.txt\n?? new.txt'.trim());
  git(checkout, 'add', '.');
  git(checkout, 'commit', '-qm', 'now committed');
  assert.equal(treeOf(checkout, 'HEAD'), dirty);
  assert.equal(treeOf(checkout, 'no-such-branch'), null);
  assert.equal(workingTree(join(checkout, 'missing')), null);
});

test('work evidence prints what is known at a commit and keeps the host\'s results', async t => {
  const { root, checkout } = workspace(t);
  const head = git(checkout, 'rev-parse', 'HEAD');
  const tree = treeOf(checkout, head);
  recordEvidence(root, 'api', { check: 'test:app.test.mjs', tree, outcome: 'passed', source: 'run', command: 'bun test app.test.mjs' }, NOW);
  const run = (name, status, conclusion, more = {}) => ({ name, status, conclusion, head_sha: head, html_url: `https://example.com/runs/${name}`, ...more });
  const asked = [];
  const gh = async (args, cwd) => {
    asked.push({ args, cwd });
    return JSON.stringify({ total_count: 5, check_runs: [
      run('test', 'completed', 'success'),
      run('typecheck', 'completed', 'failure'),
      run('lint', 'completed', 'skipped'),
      run('deploy-preview', 'in_progress', null),
      run('other-commit', 'completed', 'success', { head_sha: 'f'.repeat(40) }),
    ] });
  };

  const view = await runWorkCommand(root, ['evidence', 'api', head], null, { gh });
  assert.equal(view.ok, true);
  assert.equal(view.commit, head);
  assert.equal(view.tree, tree);
  assert.deepEqual(view.checks.map(({ check, outcome, source }) => [check, outcome, source]), [
    ['ci:test', 'passed', 'ci'],
    ['ci:typecheck', 'failed', 'ci'],
    ['test:app.test.mjs', 'passed', 'run'],
  ]);
  assert.equal(view.checks[0].url, 'https://example.com/runs/test');
  // What says nothing is named as that, and is never a result.
  assert.deepEqual(view.unknown, ['lint (skipped)', 'deploy-preview (in_progress)']);
  assert.equal(asked.length, 1);
  assert.equal(asked[0].cwd, checkout);
  assert.ok(asked[0].args.join(' ').includes(`commits/${head}/check-runs`));
  // The host's finished results are kept under the tree, so the next reader needs no call.
  assert.equal(known(root, 'api', { tree, check: 'ci:test', clean: true }).outcome, 'passed');
  assert.equal(known(root, 'api', { tree, check: 'ci:typecheck', clean: true }).outcome, 'failed');
  assert.equal(known(root, 'api', { tree, check: 'ci:lint', clean: true }).outcome, 'unknown');

  // A host that cannot be read costs nothing that was known.
  const offline = await runWorkCommand(root, ['evidence', 'api', head], null, { gh: async () => { throw Error('no network'); } });
  assert.equal(offline.ok, true);
  assert.equal(offline.checks.length, 3);
  assert.match(offline.host, /could not be read/);
  await assert.rejects(runWorkCommand(root, ['evidence', 'api', 'no-such-commit'], null, { gh }), /commit/);
});

test('check runs of one name are one check: a failure in any is its result, and one unfinished leaves a pass unknown', async t => {
  for (const order of ['as listed', 'reversed']) {
    const { root, checkout } = workspace(t);
    const head = git(checkout, 'rev-parse', 'HEAD');
    const run = (name, status, conclusion) => ({ name, status, conclusion, head_sha: head, html_url: `https://example.com/runs/${name}/${conclusion}` });
    const runs = [
      run('test', 'completed', 'failure'),
      run('test', 'completed', 'success'),
      run('build', 'completed', 'success'),
      run('build', 'in_progress', null),
      run('lint', 'completed', 'success'),
      run('lint', 'completed', 'success'),
    ];
    const listed = order === 'reversed' ? [...runs].reverse() : runs;
    const view = await runWorkCommand(root, ['evidence', 'api', head], null, { gh: async () => JSON.stringify({ total_count: 6, check_runs: listed }) });

    assert.deepEqual(view.checks.map(({ check, outcome }) => [check, outcome]), [['ci:lint', 'passed'], ['ci:test', 'failed']], order);
    assert.equal(view.checks.find(({ check }) => check === 'ci:test').url, 'https://example.com/runs/test/failure', order);
    assert.deepEqual(view.unknown, ['build (in_progress)'], order);
  }
});

test("a pull request's workflow run tested a merge with a base GitHub does not name, so its result is never the commit's", async t => {
  const { root, checkout } = workspace(t);
  const base = git(checkout, 'rev-parse', 'HEAD');
  commit(checkout, 'more.mjs', 'export const more = 1;\n', 'More');
  const head = git(checkout, 'rev-parse', 'HEAD');
  const tree = treeOf(checkout, head);
  const actions = (name, suite, conclusion = 'success') => ({ name, status: 'completed', conclusion, head_sha: head, html_url: `https://example.com/runs/${name}`, app: { slug: 'github-actions' }, check_suite: { id: suite } });
  // The base a run lists is the pull request's own, which can be older than the one GitHub merged it with.
  const flow = (suite, event, bases = []) => ({ id: suite * 10, check_suite_id: suite, event, head_sha: head, pull_requests: bases.map((sha, index) => ({ number: index + 1, base: { ref: 'main', sha } })) });
  const asked = [];
  const gh = async args => {
    const path = args.join(' ');
    asked.push(path);
    if (path.includes('/check-runs')) return JSON.stringify({ total_count: 6, check_runs: [
      actions('merged', 11),
      actions('reviewed', 12),
      actions('pushed', 13, 'failure'),
      actions('target', 14),
      actions('lost', 16),
      { name: 'external', status: 'completed', conclusion: 'success', head_sha: head, html_url: 'https://example.com/runs/external', app: { slug: 'circleci-checks' } },
    ] });
    if (path.includes('/actions/runs')) return JSON.stringify({ total_count: 4, workflow_runs: [
      flow(11, 'pull_request', [base]),
      flow(12, 'pull_request_review', [base]),
      flow(13, 'push'),
      flow(14, 'pull_request_target', [base]),
    ] });
    throw Error(`not asked for: ${path}`);
  };

  const view = await runWorkCommand(root, ['evidence', 'api', head], null, { gh });

  assert.deepEqual(view.checks.map(({ check, outcome }) => [check, outcome]), [['ci:external', 'passed'], ['ci:pushed', 'failed']]);
  assert.deepEqual(view.unknown, [
    'merged (success: a pull request merged with its base, which GitHub does not name)',
    'reviewed (success: a pull request merged with its base, which GitHub does not name)',
    'target (success: pull_request_target runs on its base)',
    'lost (success: its workflow run could not be read)',
  ]);
  assert.equal(known(root, 'api', { tree, check: 'ci:merged', clean: true }).outcome, 'unknown', 'nothing of it is kept under this tree');
  assert.ok(asked.some(path => path.includes(`actions/runs?head_sha=${head}`)), 'the workflow runs are read at the commit');
});

test('a run hobkin cannot place keeps a pass of its name from being kept, and so does a list of runs longer than was read', async t => {
  const { root, checkout } = workspace(t);
  const head = git(checkout, 'rev-parse', 'HEAD');
  const run = (name, conclusion, more = {}) => ({ name, status: 'completed', conclusion, head_sha: head, html_url: `https://example.com/runs/${name}/${conclusion}`, ...more });
  // Two runs named test: another app's pass, and an Actions failure whose workflow run is not among those read.
  const placed = async args => args.join(' ').includes('/check-runs')
    ? JSON.stringify({ total_count: 2, check_runs: [run('test', 'success'), run('test', 'failure', { app: { slug: 'github-actions' }, check_suite: { id: 99 } })] })
    : JSON.stringify({ total_count: 0, workflow_runs: [] });
  const view = await runWorkCommand(root, ['evidence', 'api', head], null, { gh: placed });
  assert.deepEqual(view.checks, []);
  assert.deepEqual(view.unknown, ['test (failure: its workflow run could not be read)']);

  // The host lists more runs than one read holds: a failure among those read is kept, and a pass is not.
  const longer = async () => JSON.stringify({ total_count: 150, check_runs: [run('lint', 'success'), run('build', 'failure')] });
  const partial = await runWorkCommand(root, ['evidence', 'api', head], null, { gh: longer });
  assert.deepEqual(partial.checks.map(({ check, outcome }) => [check, outcome]), [['ci:build', 'failed']]);
  assert.match(partial.host, /more check runs than were read/);
});

test("a workflow on push and on pull_request names one check twice: the push's run answers for the commit, whatever the merge said", async t => {
  const { root, checkout } = workspace(t);
  const head = git(checkout, 'rev-parse', 'HEAD');
  const actions = (suite, conclusion) => ({ name: 'test', status: 'completed', conclusion, head_sha: head, html_url: `https://example.com/runs/${suite}`, app: { slug: 'github-actions' }, check_suite: { id: suite } });
  const gh = async args => args.join(' ').includes('/check-runs')
    ? JSON.stringify({ total_count: 2, check_runs: [actions(21, 'success'), actions(22, 'failure')] })
    : JSON.stringify({ total_count: 2, workflow_runs: [
      { id: 210, check_suite_id: 21, event: 'push', head_sha: head, pull_requests: [] },
      { id: 220, check_suite_id: 22, event: 'pull_request', head_sha: head, pull_requests: [{ number: 1, base: { ref: 'main', sha: 'f'.repeat(40) } }] },
    ] });

  const view = await runWorkCommand(root, ['evidence', 'api', head], null, { gh });

  assert.deepEqual(view.checks.map(({ check, outcome, url }) => [check, outcome, url]), [['ci:test', 'passed', 'https://example.com/runs/21']]);
  assert.deepEqual(view.unknown, ['test (failure: a pull request merged with its base, which GitHub does not name)'], 'the merge that failed is still named');
});

test('checks are run again until the user says once, for all of Work or one project', async t => {
  const { root } = workspace(t);
  assert.equal(checksMode(root, 'api'), 'again');
  assert.match((await runWorkCommand(root, ['checks'], null)).message, /again/);
  await runWorkCommand(root, ['checks', 'once'], null);
  assert.equal(checksMode(root, 'api'), 'once');
  await runWorkCommand(root, ['checks', 'hosted', '--project', 'api'], null);
  assert.equal(checksMode(root, 'api'), 'hosted');
  assert.equal(checksMode(root, 'another'), 'once');
  // A project goes back to what all of Work does.
  setChecks(root, null, { slug: 'api' });
  assert.equal(checksMode(root, 'api'), 'once');
  await assert.rejects(runWorkCommand(root, ['checks', 'sometimes'], null), /again, once, hosted/);
  await assert.rejects(runWorkCommand(root, ['checks', 'once', '--project', 'nope'], null), /nope/);
});

test('a run asks what is known of its own last commit, in its own tree, and not of the project folder', async t => {
  const h = director(t);
  const checkout = studied(h, 'api');
  // The pulse arm's request carries the command.
  await runWorkCommand(h.root, ['build', 'pulse'], null);
  // The user's folder holds a change of their own, so the run works in a tree of its own.
  writeFileSync(join(checkout, 'notes.txt'), 'The user\'s own words.\n');
  fileItem(h.root, 'api', { key: 'thing', kind: 'improvement', title: 'Add the thing', brief: 'Add it.' }, h.clock);
  const seen = {};
  h.agent = async request => {
    if (request.purpose !== 'work-do' || seen.answer) return;
    writeFileSync(join(request.cwd, 'thing.txt'), 'The thing.\n');
    git(request.cwd, 'add', 'thing.txt');
    git(request.cwd, 'commit', '-qm', 'Add the thing');
    seen.cwd = request.cwd;
    seen.own = git(request.cwd, 'rev-parse', 'HEAD');
    recordEvidence(h.root, 'api', { check: 'suite:test', tree: treeOf(request.cwd, seen.own), outcome: 'passed', source: 'ci', head: seen.own });
    // The agent runs the command its request gives it, as written, in its own folder. No code host is reached from here.
    const command = JSON.parse(request.prompt).work.commands.evidence;
    seen.answer = JSON.parse(execFileSync('bash', ['-c', command], { cwd: request.cwd, encoding: 'utf8', env: { ...process.env, PATH: '/usr/bin:/bin' } }));
  };

  await h.tick();

  assert.ok(seen.answer, 'the run asked');
  assert.notEqual(realpathSync(seen.cwd), realpathSync(checkout), 'the run had a tree of its own');
  assert.equal(seen.answer.commit, seen.own);
  assert.deepEqual(seen.answer.checks.map(({ check, outcome }) => [check, outcome]), [['suite:test', 'passed']]);
});

test('filtered test commands never satisfy full known() lookups, while filtered failures still count as failures', t => {
  const { root, checkout } = workspace(t);
  const tree = treeOf(checkout, 'HEAD');

  const filteredCommands = [
    'bun test -t "only one" test/app.test.mjs',
    'node --test --test-name-pattern="smoke" test/app.test.mjs',
    'npx mocha --grep "login" test/app.test.mjs',
    'npx mocha -g login test/app.test.mjs',
    'vitest run --filter auth test/app.test.ts',
    'ruby -Itest test/app_test.rb -n test_empty',
    'node --test --test-only test/app.test.mjs',
    'bun test --only test/app.test.mjs',
    'bun test test/app.test.ts:42',
    'bundle exec rspec spec/app_spec.rb:42',
  ];
  for (const [index, command] of filteredCommands.entries()) {
    assert.equal(isFilteredCommand(command), true, command);
    const check = `test:filtered-${index}`;
    const kept = recordEvidence(root, 'api', { check, tree, outcome: 'passed', source: 'lane', command }, NOW + index * 1000);
    assert.equal(kept.scope, 'filtered', command);
    assert.equal(known(root, 'api', { tree, check, clean: true }).outcome, 'unknown', `full lookup rejects filtered pass for ${command}`);
    assert.equal(known(root, 'api', { tree, check, clean: true, scope: 'filtered' }).outcome, 'passed', `filtered lookup sees filtered pass for ${command}`);
  }

  // Explicit scope: 'filtered' without a filtered command string is also excluded from full passes.
  const explicitFiltered = recordEvidence(root, 'api', { check: 'test:explicit', tree, outcome: 'passed', source: 'lane', scope: 'filtered', command: 'bun test test/app.test.mjs' }, NOW);
  assert.equal(explicitFiltered.scope, 'filtered');
  assert.equal(known(root, 'api', { tree, check: 'test:explicit', clean: true }).outcome, 'unknown');

  // Legacy JSONL records without a stored `scope` field are still detected via `command`.
  appendFileSync(evidencePath(root, 'api'), `${JSON.stringify({
    at: new Date(NOW).toISOString(), check: 'test:legacy', tree, outcome: 'passed', source: 'lane', command: 'bun test -t legacy test/legacy.test.mjs',
  })}\n`);
  assert.equal(known(root, 'api', { tree, check: 'test:legacy', clean: true }).outcome, 'unknown');

  // A filtered failure STILL counts as a failure in full lookups.
  recordEvidence(root, 'api', { check: 'test:fail-filtered', tree, outcome: 'failed', source: 'lane', command: 'bun test -t broken test/app.test.mjs' }, NOW);
  assert.equal(known(root, 'api', { tree, check: 'test:fail-filtered', clean: true }).outcome, 'failed');

  // A later filtered pass must NOT erase an earlier full failure on the same source.
  recordEvidence(root, 'api', { check: 'test:no-erase', tree, outcome: 'failed', source: 'run', command: 'bun test test/app.test.mjs' }, NOW);
  recordEvidence(root, 'api', { check: 'test:no-erase', tree, outcome: 'passed', source: 'run', command: 'bun test -t only_passing test/app.test.mjs' }, NOW + MINUTE);
  assert.equal(known(root, 'api', { tree, check: 'test:no-erase' }).outcome, 'failed');

  // Unfiltered commands stay scope: 'full' (including tsc -p tsconfig.json and bun --timeout).
  for (const command of ['bun test --timeout 20000 ./test/app.test.mjs', 'node --test --test-reporter=tap test/app.test.mjs', 'tsc -p tsconfig.json']) {
    assert.equal(isFilteredCommand(command), false, command);
    const kept = recordEvidence(root, 'api', { check: `full:${command}`, tree, outcome: 'passed', source: 'lane', command }, NOW);
    assert.equal(kept.scope, 'full', command);
    assert.equal(known(root, 'api', { tree, check: `full:${command}`, clean: true }).outcome, 'passed', command);
  }
});

test('out-of-order late passed record never overwrites a newer failed record, and failed wins on equal timestamps', t => {
  const { root, checkout } = workspace(t);
  const tree = treeOf(checkout, 'HEAD');

  // Newer failure is recorded first, then an older/late-arriving pass is appended afterwards.
  recordEvidence(root, 'api', { check: 'test:order', tree, outcome: 'failed', source: 'ci' }, NOW + 5 * MINUTE);
  recordEvidence(root, 'api', { check: 'test:order', tree, outcome: 'passed', source: 'ci' }, NOW + MINUTE);
  assert.equal(evidenceAt(root, 'api', tree).find(r => r.check === 'test:order').outcome, 'failed');
  assert.equal(known(root, 'api', { tree, check: 'test:order', clean: true }).outcome, 'failed');

  // Equal timestamps: failed wins over passed regardless of append order.
  recordEvidence(root, 'api', { check: 'test:tie-fp', tree, outcome: 'failed', source: 'pool' }, NOW + 2 * MINUTE);
  recordEvidence(root, 'api', { check: 'test:tie-fp', tree, outcome: 'passed', source: 'pool' }, NOW + 2 * MINUTE);
  assert.equal(known(root, 'api', { tree, check: 'test:tie-fp', clean: true }).outcome, 'failed');

  recordEvidence(root, 'api', { check: 'test:tie-pf', tree, outcome: 'passed', source: 'pool' }, NOW + 2 * MINUTE);
  recordEvidence(root, 'api', { check: 'test:tie-pf', tree, outcome: 'failed', source: 'pool' }, NOW + 2 * MINUTE);
  assert.equal(known(root, 'api', { tree, check: 'test:tie-pf', clean: true }).outcome, 'failed');

  // Full append-only history is retained in evidence.jsonl.
  const lines = readFileSync(evidencePath(root, 'api'), 'utf8').trim().split('\n');
  assert.equal(lines.length, 6);
});
