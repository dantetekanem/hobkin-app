import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { initialize } from '../src/cli/config.mjs';
import { runWorkCommand } from '../src/cli/work/commands.mjs';
import { acceptanceCriteria, passedCriteria } from '../src/cli/work/controls.mjs';
import { chooseProject, fileItem, readItems } from '../src/cli/work/store.mjs';
import { branched, git, repository } from './helpers/work-fixture.mjs';

function setup(t, brief = 'Fix the issue', kind, issue) {
  const base = mkdtempSync(join(tmpdir(), 'hobkin-acceptance-'));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'home');
  initialize(root, { cwd: base });
  const checkout = repository(base, 'api');
  chooseProject(root, checkout, 'important', Date.now(), { kind });
  const id = fileItem(root, 'api', { key: 'fix', kind: 'fix', title: 'Fix', brief, issue }).id;
  const report = change => runWorkCommand(root, ['item', 'api'], Readable.from([JSON.stringify({ id, ...change })]));
  return { report, checkout, root, id };
}

test('a review handoff needs a committed pending change, not a missing branch, a bare PR claim or an empty commit', async t => {
  const { report, checkout } = setup(t);
  const branch = 'hobkin/fix';
  assert.equal((await report({ state: 'branch' })).state, 'open');
  assert.equal((await report({ state: 'branch', branch })).state, 'open');
  git(checkout, 'switch', '-qc', branch);
  git(checkout, 'commit', '-qm', 'Placeholder', '--allow-empty');
  assert.equal((await report({ state: 'branch', branch })).state, 'open');
  writeFileSync(join(checkout, 'app.txt'), 'the fix\n');
  git(checkout, 'commit', '-qam', 'The fix');
  assert.equal((await report({ state: 'pr', branch })).state, 'open');
  assert.equal((await report({ state: 'branch', branch })).state, 'branch');
});

test('handoff looks only at the candidate worktree and preserves unfinished changes for a retry', async t => {
  const { report, checkout } = setup(t);
  const branch = 'hobkin/fix';
  branched(checkout, branch, 'app.txt');
  const tree = join(checkout, '..', 'work with spaces');
  git(checkout, 'worktree', 'add', '-q', tree, branch);
  writeFileSync(join(checkout, 'mine.txt'), 'unrelated\n');
  writeFileSync(join(tree, 'app.txt'), 'still working\n');
  const handoff = state => report({ state, branch, proof: 'Ran the fix test.', ...(state === 'pr' ? { pr: 'https://github.com/org/api/pull/9' } : {}) });
  for (const state of ['branch', 'pr', 'done']) {
    const before = git(tree, 'status', '--porcelain');
    const result = await handoff(state);
    assert.equal(result.state, 'open');
    assert.match(result.left, /uncommitted/);
    assert.equal(git(tree, 'status', '--porcelain'), before);
    git(tree, 'add', 'app.txt');
  }
  git(tree, 'commit', '-qm', 'Updated fix');
  writeFileSync(join(tree, 'test.txt'), 'new test\n');
  assert.equal((await handoff('branch')).state, 'open');
  git(tree, 'add', 'test.txt');
  git(tree, 'commit', '-qm', 'Add test');
  const final = await handoff('branch');
  assert.deepEqual([final.state, final.left], ['branch', null]);
  assert.equal(git(checkout, 'status', '--porcelain'), '?? mine.txt');
});

test('a terminal claim with assigned work left stays open', async t => {
  const { report } = setup(t);
  for (const state of ['branch', 'pr', 'done']) {
    const result = await report({ state, left: 'The required check still fails.', proof: 'One check passed.' });
    assert.equal(result.state, 'open');
    assert.equal(result.left, 'The required check still fails.');
  }
  assert.equal((await report({ state: 'done', proof: 'No new result yet.' })).state, 'open');
  assert.equal((await report({ state: 'done', proof: 'The required check passes now.', left: null })).state, 'done');
});

test('acceptance checks come from the stored brief and must be passed at the branch head', async t => {
  const { report, checkout } = setup(t, 'Fix the issue.\n\nAcceptance criteria:\n- [ ] Request succeeds\n- [ ] Regression test passes');
  const branch = 'hobkin/fix';
  branched(checkout, branch, 'app.txt');
  const head = git(checkout, 'rev-parse', branch);
  const first = { criterion: 'Request succeeds', status: 'passed', evidence: 'HTTP returned 200' };
  const second = { criterion: 'Regression test passes', status: 'passed', evidence: 'node test passed 1 test' };
  await report({ state: 'open', brief: 'Fix the issue.' });
  assert.equal((await report({ state: 'branch', branch, brief: 'Fix the issue.', acceptance: { head, checks: [first] } })).state, 'open');
  assert.equal((await report({ state: 'branch', branch, acceptance: { head, checks: [first, { ...second, status: 'failed' }] } })).state, 'open');
  assert.equal((await report({ state: 'branch', branch, acceptance: { head: 'stale', checks: [first, second] } })).state, 'open');
  assert.equal((await report({ state: 'branch', branch, acceptance: { head, checks: [first, second] } })).state, 'branch');
});

test('goal steps with a numbered acceptance checklist must prove every point without a git head', async t => {
  const { report } = setup(t, 'Read the source.\n\n**Acceptance checks:**\n1. Document agrees with source\n2. All files read', 'goal');
  const checks = [{ criterion: 'Document agrees with source', status: 'passed', evidence: 'Compared both sections' }, { criterion: 'All files read', status: 'passed', evidence: 'Read two files' }];
  assert.equal((await report({ state: 'done', acceptance: { checks: checks.slice(0, 1) } })).state, 'open');
  assert.equal((await report({ state: 'done', acceptance: { checks } })).state, 'done');
});

test('a passing checklist cannot override a failed strict proof on the candidate', async t => {
  const criterion = 'Record a reproducible hobkin proof check: strict TLAPS passes.';
  const { report, checkout, root, id } = setup(t, `Acceptance criteria:\n- [ ] ${criterion}`);
  const branch = 'hobkin/proof';
  const spec = '_specs/tla/Model.tla';
  const cfg = '_specs/tla/Model.cfg';
  mkdirSync(join(checkout, '_specs/tla'), { recursive: true });
  writeFileSync(join(checkout, cfg), 'config');
  branched(checkout, branch, spec, 'model');
  const head = git(checkout, 'rev-parse', branch);
  const hash = text => createHash('sha256').update(text).digest('hex');
  const receipt = { id: 'check-one', project: 'api', item: id, spec, cfg, head, checkedHead: head, finished: 'today',
    specHash: hash('model'), cfgHash: hash('config'), tlcExitCode: 0, outcome: 'holds', steps: ['parse', 'check', 'prove'].map(id => ({ id, state: 'done' })),
    stats: { distinct: 2, generated: 3, queue: 0 }, actions: [{ count: 1 }], rules: [{ kind: 'invariant', status: 'holds' }],
    proof: { proved: true, strict: true, exitCode: 0, obligations: [{ status: 'failed' }] } };
  const folder = join(root, 'proofs', 'check-one');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'result.json'), JSON.stringify(receipt));
  const acceptance = { head, checks: [{ criterion, status: 'passed', evidence: 'check-one' }] };
  assert.equal((await report({ state: 'branch', branch, acceptance })).state, 'open');
  receipt.proof.obligations[0].status = 'proved';
  writeFileSync(join(folder, 'result.json'), JSON.stringify(receipt, null, 2));
  assert.equal((await report({ state: 'branch', branch, acceptance })).state, 'branch');
});

test('adopting a branch for a stored issue cannot bypass its acceptance checklist', async t => {
  const issue = { repo: 'owner/repo', number: 12 };
  const { root, checkout, id } = setup(t, 'Fix the issue.\n- [ ] Regression test passes', undefined, issue);
  branched(checkout, 'fix/issue', 'app.txt');
  const outcome = { title: 'Fix', branch: 'fix/issue', summary: 'Changed the code.', proof: 'Reviewed code.', issue };
  await runWorkCommand(root, ['item', 'api'], Readable.from([JSON.stringify(outcome)]));
  const item = readItems(root, 'api').find(item => item.id === id);
  assert.equal(item.state, 'open');
  assert.match(item.left, /Acceptance/);
});

test('a bounded report without an explicit checklist remains admissible', async t => {
  const { report } = setup(t);
  assert.equal((await report({ state: 'done', summary: 'No change needed.', proof: 'The reproduction passed.' })).state, 'done');
});

test('two equal-text criteria with IDs (A1, A2) or unnamed bullets stay distinct and both must pass', async t => {
  const identifiedBrief = 'Fix empty sums.\n\nAcceptance criteria:\n- A1. Returns zero\n- A2. Returns zero';
  assert.deepEqual(acceptanceCriteria(identifiedBrief), ['A1. Returns zero', 'A2. Returns zero']);

  const { report, checkout } = setup(t, identifiedBrief);
  const branch = 'hobkin/fix-zero';
  branched(checkout, branch, 'zero.txt');
  const head = git(checkout, 'rev-parse', branch);

  // Bare un-prefixed criterion satisfies neither A1 nor A2.
  assert.equal((await report({
    state: 'branch', branch,
    acceptance: { head, checks: [{ criterion: 'Returns zero', status: 'passed', evidence: 'bun test test/zero.test.mjs: 1 pass' }] },
  })).state, 'open');

  // Passing only A1 still leaves A2 unproved.
  const onlyA1 = await report({
    state: 'branch', branch,
    acceptance: { head, checks: [{ criterion: 'A1. Returns zero', status: 'passed', evidence: 'bun test test/zero.test.mjs: A1 passed (0)' }] },
  });
  assert.equal(onlyA1.state, 'open');
  assert.match(onlyA1.left, /A2\. Returns zero/);

  // Passing both A1 and A2 with substantive evidence completes.
  const both = await report({
    state: 'branch', branch,
    acceptance: {
      head,
      checks: [
        { criterion: 'A1. Returns zero', status: 'passed', evidence: 'bun test test/zero.test.mjs: empty array returned 0' },
        { criterion: 'A2. Returns zero', status: 'passed', evidence: 'bun test test/zero.test.mjs: whitespace string returned 0' },
      ],
    },
  });
  assert.equal(both.state, 'branch');

  // Two equal unnamed bullets are NOT collapsed either: 1 report leaves 1 unproved, 2 reports pass.
  const unnamedBrief = 'Acceptance criteria:\n- [ ] Returns zero\n- [ ] Returns zero';
  assert.deepEqual(acceptanceCriteria(unnamedBrief), ['Returns zero', 'Returns zero']);
  assert.equal(passedCriteria(['Returns zero', 'Returns zero'], {
    checks: [{ criterion: 'Returns zero', status: 'passed', evidence: 'bun test test/zero.test.mjs passed case 1' }],
  }).length, 1);
  assert.equal(passedCriteria(['Returns zero', 'Returns zero'], {
    checks: [
      { criterion: 'Returns zero', status: 'passed', evidence: 'bun test test/zero.test.mjs passed case 1' },
      { criterion: 'Returns zero', status: 'passed', evidence: 'bun test test/zero.test.mjs passed case 2' },
    ],
  }).length, 2);
});

test('vacuous or trivial acceptance evidence is rejected while substantive evidence passes', async t => {
  const { report, checkout } = setup(t, 'Fix login.\n\nAcceptance criteria:\n- [ ] Rejects invalid token');
  const branch = 'hobkin/fix-token';
  branched(checkout, branch, 'auth.txt');
  const head = git(checkout, 'rev-parse', branch);

  for (const vacuous of ['', '   ', 'ok', 'OK', 'ok.', 'yes', 'done', 'pass', 'passed', 'lgtm', 'works', 'checked', 'verified', 'all good', 'looks good', 'it works', 'tests passed', 'implemented', '✓']) {
    const res = await report({
      state: 'branch',
      branch,
      acceptance: { head, checks: [{ criterion: 'Rejects invalid token', status: 'passed', evidence: vacuous }] },
    });
    assert.equal(res.state, 'open', `vacuous evidence ${JSON.stringify(vacuous)} must be rejected`);
  }

  const substantive = await report({
    state: 'branch',
    branch,
    acceptance: { head, checks: [{ criterion: 'Rejects invalid token', status: 'passed', evidence: 'bun test test/auth.test.mjs: invalid token returned 401' }] },
  });
  assert.equal(substantive.state, 'branch');
});
