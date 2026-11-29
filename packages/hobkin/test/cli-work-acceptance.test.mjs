import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { initialize } from '../src/cli/config.mjs';
import { runWorkCommand } from '../src/cli/work/commands.mjs';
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
