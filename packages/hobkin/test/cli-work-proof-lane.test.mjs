import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setChecks, setSafety } from '../src/cli/work/build-settings.mjs';
import { runWorkCommand } from '../src/cli/work/commands.mjs';
import { evidenceAt, recordEvidence, treeOf } from '../src/cli/work/evidence.mjs';
import { isProofWork, proofPass, proofWaitOf, proofWaits, runTestFile } from '../src/cli/work/proof-lane.mjs';
import { pauseWork, setPrMode } from '../src/cli/work/controls.mjs';
import { fileItem, pickNext, readItems, updateItem, writeMode, writeOwnerView } from '../src/cli/work/store.mjs';
import { landBranch, mergeCandidate } from '../src/cli/work/tree.mjs';
import { surveyUnmerged } from '../src/cli/work/unmerged.mjs';
import { holdsOf } from '../src/cli/work/yolo-pass.mjs';
import { readYolo, readinessOf, setYolo, setYoloProject, setYoloRules } from '../src/cli/work/yolo.mjs';
import { codeHost } from './helpers/code-host.mjs';
import { director, studied } from './helpers/work-director.mjs';
import { commit, git } from './helpers/work-fixture.mjs';
import { NOW, survey, workspace } from './helpers/yolo-fixture.mjs';

const MODEL = '_specs/tla/routines/RoutineSchedule.tla';
const CONFIG = MODEL.replace(/\.tla$/, '.cfg');
const NOTE = '_specs/010-routines/spec.md';
const TEST = 'host/test/routine-conformance.test.mjs';

const modelText = (proof = true) => [
  '---- MODULE RoutineSchedule ----',
  '\\* models: app.txt',
  'VARIABLE due',
  'Init == due = FALSE',
  '\\* code: app.txt:1',
  'Fire == due\' = TRUE',
  'Next == Fire',
  'Safe == due \\in BOOLEAN',
  ...(proof ? ['THEOREM Safety == Safe', 'BY DEF Safe'] : []),
  '====',
  '',
].join('\n');
const proofFiles = (proof = true) => ({ [MODEL]: modelText(proof), [CONFIG]: 'INIT Init\nNEXT Next\nINVARIANT Safe\n', [NOTE]: 'Model: RoutineSchedule.\n' });

const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');

/** A script that writes one word to a file as it runs, named in it by its path, since its environment would not say. */
const writes = (file, word) => `import { appendFileSync } from "node:fs";\nappendFileSync(${JSON.stringify(file)}, "${word}\\n");\n`;

/** A branch from `main` holding these files in one commit, with the checkout back on `main`. A file with no text is one it deletes. */
function branchWith(checkout, branch, files) {
  git(checkout, 'switch', '-qc', branch);
  for (const [path, text] of Object.entries(files)) {
    if (text === null) {
      rmSync(join(checkout, path));
      continue;
    }
    mkdirSync(dirname(join(checkout, path)), { recursive: true });
    writeFileSync(join(checkout, path), text);
  }
  git(checkout, 'add', '.');
  git(checkout, 'commit', '-qm', `Model ${branch}`);
  git(checkout, 'switch', '-q', 'main');
  return git(checkout, 'rev-parse', branch);
}

/** Work on a branch as a run left it: finished, or still open with what is left, as a proof run that modeled one criterion leaves it. */
function proofWork(h, title, { files = proofFiles(), state = 'branch', left = null } = {}) {
  const branch = `hobkin/${title.toLowerCase().replaceAll(' ', '-')}`;
  const head = branchWith(h.checkouts.api, branch, files);
  const { id } = fileItem(h.root, 'api', { key: title, kind: 'improvement', title, brief: 'Prove the spec.' }, NOW);
  updateItem(h.root, 'api', id, { state, branch, proof: 'The model holds.', left, attempts: state === 'open' ? 1 : 0 }, NOW);
  return { id, branch, head };
}

/** The run `hobkin proof check` records when everything passes on the clean commit it was given, read from the tree it ran in. */
const passingRun = ({ tree, spec, head, slug, item }, change = {}) => ({
  id: `20260601-120000-${spec.split('/').at(-1).replace('.tla', '').toLowerCase()}-ab12`,
  project: slug,
  item,
  spec,
  cfg: spec.replace(/\.tla$/, '.cfg'),
  head,
  checkedHead: head,
  specHash: sha256(join(tree, spec)),
  cfgHash: sha256(join(tree, spec.replace(/\.tla$/, '.cfg'))),
  outcome: 'holds',
  finished: new Date(NOW).toISOString(),
  tlcExitCode: 0,
  steps: ['parse', 'check', 'prove'].map(id => ({ id, state: 'done' })),
  stats: { distinct: 2, generated: 3, queue: 0, depth: 2 },
  actions: [{ name: 'Fire', count: 2 }],
  rules: [{ name: 'Safe', kind: 'invariant', status: 'holds' }],
  proof: { strict: true, proved: true, exitCode: 0, obligations: [{ status: 'proved' }] },
  ...change,
});

/** Hobkin's checker and test runner, standing in for TLC, TLAPS and Node: each call is kept, and `change` alters what a check found. */
function tools(change = {}, tests = {}) {
  const checked = [];
  const tested = [];
  const check = async asked => {
    checked.push(asked);
    return passingRun(asked, typeof change === 'function' ? change(asked) : change);
  };
  const runTest = async asked => {
    tested.push(asked);
    return tests[asked.path] ? { why: tests[asked.path] } : null;
  };
  return { check, test: runTest, checked, tested };
}

const itemOf = (h, { id }) => readItems(h.root, 'api').find(item => item.id === id);
const onMain = (h, path) => existsSync(join(h.checkouts.api, path));
const pass = (h, options) => proofPass(h.root, { now: NOW, ...options });
function enableYolo(h, { slug = 'api', mergePulls = false, mergeWhenChecksUnlisted = false } = {}) {
  setYolo(h.root, { on: true }, NOW);
  setYoloProject(h.root, slug, true, NOW);
  if (mergePulls || mergeWhenChecksUnlisted) {
    setYoloRules(h.root, slug, { ...(mergePulls ? { mergePulls: true } : {}), ...(mergeWhenChecksUnlisted ? { mergeWhenChecksUnlisted: true } : {}) });
  }
}

test('proof work is models, their configs, spec notes and tests, with at least one model, or one test where safety work is on', () => {
  assert.equal(isProofWork([MODEL, CONFIG, NOTE]), true);
  assert.equal(isProofWork([CONFIG]), true, 'a config alone changes what its model checks');
  assert.equal(isProofWork([MODEL, CONFIG, NOTE, TEST]), true);
  assert.equal(isProofWork([TEST]), false, 'tests alone wait for the user, until the user turns safety work on');
  assert.equal(isProofWork([TEST], { tests: true }), true, 'with safety work on, a test alone pins what the code does, and runs nowhere in the product');
  assert.equal(isProofWork([TEST, NOTE], { tests: true }), true);
  assert.equal(isProofWork([NOTE], { tests: true }), false, 'a note alone proves nothing');
  assert.equal(isProofWork([TEST, 'host/src/routines.ts'], { tests: true }), false, 'code with its test is a change like any other');
  assert.equal(isProofWork([NOTE]), false, 'a note alone proves nothing');
  assert.equal(isProofWork([MODEL, 'host/src/routines.ts']), false, 'code with its model is a change like any other');
  assert.equal(isProofWork([TEST, 'host/src/routines.ts']), false, 'code with its test is a change like any other');
  assert.equal(isProofWork([MODEL, 'host/test/helpers/fixture.mjs']), false, 'a helper other tests load is not one test');
  assert.equal(isProofWork(['host/test/helpers/fixture.mjs']), false);
  assert.equal(isProofWork([]), false);
});

test('a branch of tests with no model is proof work where safety work is on, and waits for the user where it is off', async t => {
  const manifest = '{ "type": "module", "scripts": { "test": "node --test" } }\n';
  const pins = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\ntest("the app says one", () => assert.equal(1, 1));\ntest("and never two", () => assert.notEqual(1, 2));\n';

  const h = workspace(t);
  enableYolo(h);
  commit(h.checkouts.api, 'package.json', manifest);
  const work = proofWork(h, 'Pin the app', { files: { [TEST]: pins } });
  // The default branch moves on meanwhile, so what lands is the branch's merge, named for what it holds.
  commit(h.checkouts.api, 'notes.txt', 'Meanwhile.\n');
  await survey(h);
  const lane = tools();

  // Safety work explicitly off: the lane takes no branch of tests alone, which goes the usual way.
  setSafety(h.root, 'off', { slug: 'api' });
  const off = await pass(h, { check: lane.check });
  assert.deepEqual(off, { merged: [], waiting: [] });
  assert.equal(itemOf(h, work).state, 'branch');
  assert.equal(onMain(h, TEST), false);

  setSafety(h.root, 'on', { slug: 'api' });
  const { merged, waiting } = await pass(h, { check: lane.check });

  assert.deepEqual(waiting, []);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].tests, [TEST]);
  assert.deepEqual(merged[0].runs, []);
  assert.equal(lane.checked.length, 0, 'with no model there is no model to check');
  assert.ok(onMain(h, TEST));
  assert.equal(git(h.checkouts.api, 'log', '-1', '--format=%s', 'main'), 'Merge verified proof: routine-conformance.test.mjs');
  const item = itemOf(h, work);
  assert.equal(item.state, 'merged');
  assert.equal(item.landed.route, 'proof', 'the route that asks for no deploy');

  // The lane still only adds: tests alone that take a test out wait for the user.
  const rewrites = workspace(t);
  enableYolo(rewrites);
  setSafety(rewrites.root, 'on');
  commit(rewrites.checkouts.api, 'package.json', manifest);
  mkdirSync(dirname(join(rewrites.checkouts.api, TEST)), { recursive: true });
  commit(rewrites.checkouts.api, TEST, pins);
  proofWork(rewrites, 'Pin the app', { files: { [TEST]: 'import { test } from "node:test";\ntest("the app says one", () => {});\n' } });
  await survey(rewrites);
  const held = await pass(rewrites, { check: tools().check });
  assert.deepEqual(held.merged, []);
  assert.equal(held.waiting[0].why, `it rewrites ${TEST}, and words taken out of a spec or a test wait for your yes`);
});

test('automatic proof landing requires YOLO mode enabled globally and for the project; with YOLO off nothing merges', async t => {
  const h = workspace(t);
  const change = proofWork(h, 'Model the schedule');
  await survey(h);
  assert.equal(readYolo(h.root).on, false);
  assert.equal(readinessOf(h.root, 'api').ready, false);

  // YOLO off: automatic pass does nothing and never merges into main.
  const offLane = tools();
  const off = await pass(h, offLane);
  assert.deepEqual(off, { merged: [], waiting: [] });
  assert.deepEqual(offLane.checked, []);
  assert.equal(onMain(h, MODEL), false);
  assert.equal(itemOf(h, change).state, 'branch');

  // YOLO on globally, but off on this project: automatic pass still does nothing.
  setYolo(h.root, { on: true }, NOW);
  setYoloProject(h.root, 'api', false, NOW);
  const projectOffLane = tools();
  const projectOff = await pass(h, projectOffLane);
  assert.deepEqual(projectOff, { merged: [], waiting: [] });
  assert.deepEqual(projectOffLane.checked, []);
  assert.equal(onMain(h, MODEL), false);

  // YOLO on globally and on this project: verified finished proof work lands at the checked commit.
  setYoloProject(h.root, 'api', true, NOW);
  const lane = tools();
  const { merged, waiting } = await pass(h, lane);

  assert.deepEqual(waiting, []);
  assert.equal(merged.length, 1);
  const main = git(h.checkouts.api, 'rev-parse', 'main');
  assert.equal(merged[0].target, main);
  assert.equal(lane.checked.length, 1);
  assert.equal(lane.checked[0].head, main, 'the commit that landed is the one that was checked');
  assert.equal(lane.checked[0].spec, MODEL);
  assert.ok(onMain(h, MODEL) && onMain(h, CONFIG) && onMain(h, NOTE));
  const item = itemOf(h, change);
  assert.equal(item.state, 'merged');
  assert.equal(item.landed.route, 'proof');
});

test('a local branch of unfinished proof work is not auto-merged on automatic pass, but lands explicitly on user demand', async t => {
  const h = workspace(t);
  enableYolo(h);
  setPrMode(h.root, 'api', 'published');
  const open = proofWork(h, 'Prove the routines', { state: 'open', left: 'Model the remaining criteria.' });
  await survey(h);

  const auto = await pass(h, tools());
  assert.deepEqual(auto, { merged: [], waiting: [] });
  assert.equal(onMain(h, MODEL), false);

  const { merged, waiting } = await pass(h, { ...tools(), explicit: true });

  assert.deepEqual(waiting, []);
  assert.equal(merged.length, 1);
  assert.ok(onMain(h, MODEL));
  assert.equal(itemOf(h, open).landedParts.length, 1);
});

test('a branch behind the default branch is checked and landed as its merge, never as it stood before', async t => {
  const h = workspace(t);
  enableYolo(h);
  const change = proofWork(h, 'Model the schedule');
  commit(h.checkouts.api, 'app.txt', 'two\n');
  await survey(h);

  const lane = tools();
  const { merged } = await pass(h, lane);

  const main = git(h.checkouts.api, 'rev-parse', 'main');
  assert.equal(merged[0].target, main);
  assert.notEqual(main, change.head, 'the merge is its own commit');
  assert.equal(lane.checked[0].head, main);
  assert.equal(readFileSync(join(lane.checked[0].tree, 'app.txt'), 'utf8'), 'two\n', 'the tree checked holds what the default branch gained');
  assert.equal(git(h.checkouts.api, 'log', '-1', '--format=%s', 'main'), 'Merge verified proof: RoutineSchedule');
});

test('a model that fails any of Hobkin\'s own checks never lands, and says which', async t => {
  const failures = {
    'breaks': [{ outcome: 'broken', broken: 'Safe' }, /RoutineSchedule\.tla breaks: Safe/],
    'never finished': [{ outcome: 'stopped', message: 'Stopped at the time limit of 20 minutes.' }, /did not hold: Stopped at the time limit/],
    'an action never fired': [{ actions: [{ name: 'Fire', count: 0 }] }, /Fire never fired/],
    'no rule checked': [{ rules: [] }, /checks no invariant or property/],
    'another commit': [{ checkedHead: 'f'.repeat(40) }, /not checked on the clean commit that lands/],
    'an uncommitted edit': [{ specHash: 'e'.repeat(64) }, /not checked as committed/],
    'TLC ended badly': [{ tlcExitCode: 1 }, /TLC did not end cleanly/],
    'the proof failed': [{ proof: { strict: true, proved: false, exitCode: 1, obligations: [{ status: 'failed' }] } }, /proof that is not proved under strict TLAPS/],
    'the proof never ran': [{ proof: undefined, steps: [{ id: 'parse', state: 'done' }, { id: 'check', state: 'done' }, { id: 'prove', state: 'skipped' }] }, /proof that is not proved under strict TLAPS/],
  };
  for (const [name, [change, why]] of Object.entries(failures)) {
    const h = workspace(t);
    enableYolo(h);
    const work = proofWork(h, 'Model the schedule');
    await survey(h);
    const tip = git(h.checkouts.api, 'rev-parse', 'main');

    const { merged, waiting } = await pass(h, tools(change));

    assert.deepEqual(merged, [], name);
    assert.match(waiting[0].why, why, name);
    assert.equal(git(h.checkouts.api, 'rev-parse', 'main'), tip, name);
    assert.equal(itemOf(h, work).state, 'branch', name);
  }
});

test('a check that Hobkin could not run at all leaves the change waiting', async t => {
  const h = workspace(t);
  enableYolo(h);
  proofWork(h, 'Model the schedule');
  await survey(h);
  const { merged, waiting } = await pass(h, { check: async () => null, test: async () => null });
  assert.deepEqual(merged, []);
  assert.match(waiting[0].why, /did not finish/);
});

test('a model with no proof lands on its model check, and one with a proof only once strict TLAPS proved it', async t => {
  const h = workspace(t);
  enableYolo(h);
  proofWork(h, 'Model the schedule', { files: proofFiles(false) });
  await survey(h);
  const unproved = { proof: undefined, steps: [{ id: 'parse', state: 'done' }, { id: 'check', state: 'done' }, { id: 'prove', state: 'skipped' }] };
  const { merged } = await pass(h, tools(unproved));
  assert.equal(merged.length, 1);
});

test('a change that touches code is not proof work: the lane leaves it to the usual yes', async t => {
  const h = workspace(t);
  enableYolo(h);
  const mixed = proofWork(h, 'Model and change', { files: { ...proofFiles(), 'app.txt': 'changed\n' } });
  await survey(h);
  const lane = tools();
  const { merged, waiting } = await pass(h, lane);
  assert.deepEqual([merged, waiting], [[], []]);
  assert.deepEqual(lane.checked, []);
  assert.equal(itemOf(h, mixed).state, 'branch');
});

test('unfinished open/doing/stuck items never auto-merge automatically, while explicit land can still land their checked part', async t => {
  for (const unfinished of ['open', 'doing', 'stuck']) {
    const h = workspace(t);
    enableYolo(h);
    proofWork(h, `Unfinished ${unfinished}`, { state: unfinished, left: 'Still in progress.' });
    await survey(h);
    const lane = tools();
    const auto = await pass(h, lane);
    assert.deepEqual(auto, { merged: [], waiting: [] }, unfinished);
    assert.deepEqual(lane.checked, [], unfinished);
    assert.equal(onMain(h, MODEL), false, unfinished);
  }

  const h = workspace(t);
  const work = proofWork(h, 'Prove the routines', { state: 'open', left: 'Model the remaining criteria.' });
  await survey(h);

  const { merged } = await pass(h, { ...tools(), explicit: true });

  assert.equal(merged.length, 1);
  assert.equal(merged[0].part, true);
  assert.ok(onMain(h, MODEL));
  const item = itemOf(h, work);
  assert.equal(item.state, 'open', 'what is left is still the item\'s work');
  assert.equal(item.branch, null, 'its next run starts from the default branch');
  assert.equal(item.attempts, 0);
  assert.equal(item.left, 'Model the remaining criteria.');
  assert.equal(item.landedParts.length, 1);
  assert.equal(item.landedParts[0].sha, git(h.checkouts.api, 'rev-parse', 'main'));
});

test('a conformance test rides along only when Hobkin ran it at that commit and it passed', async t => {
  const files = { ...proofFiles(), [TEST]: 'import { test } from "node:test";\ntest("conforms", () => {});\n' };
  const passed = workspace(t);
  enableYolo(passed);
  proofWork(passed, 'Model the schedule', { files });
  await survey(passed);
  const lane = tools();
  const landed = await pass(passed, lane);
  assert.equal(landed.merged.length, 1);
  assert.deepEqual(lane.tested.map(({ path }) => path), [TEST]);
  assert.equal(lane.tested[0].head, git(passed.checkouts.api, 'rev-parse', 'main'));
  assert.ok(onMain(passed, TEST));

  const failed = workspace(t);
  enableYolo(failed);
  proofWork(failed, 'Model the schedule', { files });
  await survey(failed);
  const held = await pass(failed, tools({}, { [TEST]: 'its test host/test/routine-conformance.test.mjs fails at this commit: 1 of 1 failed' }));
  assert.deepEqual(held.merged, []);
  assert.match(held.waiting[0].why, /routine-conformance\.test\.mjs fails at this commit/);
  assert.ok(!onMain(failed, TEST));
});

test('Hobkin runs a changed test itself with Node\'s own runner at the commit that would land, and one it cannot run waits', async t => {
  const manifest = { 'package.json': '{ "type": "module", "scripts": { "test": "node --test" } }\n' };
  const passing = 'import { test } from "node:test";\ntest("fires once", () => {});\n';
  const failing = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\ntest("fires once", () => assert.equal(1, 2));\n';
  const withTest = (h, text, packaged = true) => {
    enableYolo(h);
    if (packaged) commit(h.checkouts.api, 'package.json', manifest['package.json']);
    proofWork(h, 'Model the schedule', { files: { ...proofFiles(), [TEST]: text } });
  };
  const real = () => ({ check: tools().check });

  const passes = workspace(t);
  withTest(passes, passing);
  await survey(passes);
  assert.equal((await pass(passes, real())).merged.length, 1);
  assert.ok(onMain(passes, TEST));

  const fails = workspace(t);
  withTest(fails, failing);
  await survey(fails);
  const held = await pass(fails, real());
  assert.deepEqual(held.merged, []);
  assert.equal(held.waiting[0].why, `its test ${TEST} fails at this commit: fires once`);

  const empty = workspace(t);
  withTest(empty, 'import { test } from "node:test";\ntest.skip("fires once", () => {});\n');
  await survey(empty);
  const ranNothing = await pass(empty, real());
  assert.deepEqual(ranNothing.merged, []);
  assert.equal(ranNothing.waiting[0].why, `its test ${TEST} ran no test that passed at this commit`);

  const unknown = workspace(t);
  withTest(unknown, passing, false);
  await survey(unknown);
  const waits = await pass(unknown, real());
  assert.deepEqual(waits.merged, []);
  assert.match(waits.waiting[0].why, /Hobkin cannot run its test host\/test\/routine-conformance\.test\.mjs itself/);
});

test('a changed test and its type check are told of no key, database or SSH agent of the user\'s', async t => {
  const theirs = { MADE_UP_API_KEY: 'spends-money', DATABASE_URL: 'postgres://nowhere/app', SSH_AUTH_SOCK: '/nowhere/agent' };
  const before = { ...process.env };
  t.after(() => {
    for (const name of Object.keys(theirs)) {
      if (name in before) process.env[name] = before[name];
      else delete process.env[name];
    }
  });
  Object.assign(process.env, theirs);

  const asks = `const told = ${JSON.stringify(Object.keys(theirs))}.filter(name => name in process.env);\nif (told.length) throw Error(told.join(' and '));\n`;
  const typed = TEST.replace(/\.mjs$/, '.ts');
  for (const [script, runner] of [['node --test', 'node:test'], ['bun test', 'bun:test']]) {
    const h = workspace(t);
    enableYolo(h);
    setSafety(h.root, 'on');
    branchWith(h.checkouts.api, 'base', {
      'package.json': JSON.stringify({ type: 'module', scripts: { test: script, typecheck: 'node typecheck.mjs' } }),
      'typecheck.mjs': asks,
    });
    git(h.checkouts.api, 'merge', '-q', '--ff-only', 'base');
    proofWork(h, 'Pin the app', { files: { [typed]: `import { test } from "${runner}";\ntest("is told of none", () => {\n${asks}});\n` } });
    await survey(h);

    const { merged, waiting } = await pass(h, { check: tools().check });
    assert.deepEqual([merged.length, waiting.map(({ why }) => why)], [1, []], script);
  }
});

test('a changed Bun test runs with its package\'s own runner', async t => {
  const manifest = '{ "type": "module", "scripts": { "test": "bun test --timeout 20000" } }\n';
  const bunTest = body => `import { expect, test } from "bun:test";\n${body}\n`;
  const withBunTest = async (text, { packaged = manifest, test } = {}) => {
    const h = workspace(t);
    enableYolo(h);
    setSafety(h.root, 'on');
    if (packaged) commit(h.checkouts.api, 'package.json', packaged);
    proofWork(h, 'Pin the app', { files: { [TEST]: text } });
    await survey(h);
    return { h, ...(await pass(h, { check: tools().check, ...(test ? { test } : {}) })) };
  };

  // Bun gives a test five seconds unless told otherwise, and this one needs more, which its package's script gives it.
  const passes = await withBunTest(bunTest('test("waits", async () => {\n  await Bun.sleep(5200);\n  expect(1).toBe(1);\n});'));
  assert.deepEqual(passes.waiting.map(({ why }) => why), []);
  assert.equal(passes.merged.length, 1);
  assert.ok(onMain(passes.h, TEST));

  const fails = await withBunTest(bunTest('test("fires once", () => expect(1).toBe(2));'));
  assert.deepEqual(fails.merged, []);
  assert.equal(fails.waiting[0].why, `its test ${TEST} fails at this commit: fires once`);

  const empty = await withBunTest(bunTest('test.skip("fires once", () => {});'));
  assert.deepEqual(empty.merged, []);
  assert.equal(empty.waiting[0].why, `its test ${TEST} ran no test that passed at this commit`);

  // Bun is used only where the package runs it, and a machine with no Bun says so, never that the test failed.
  const other = await withBunTest(bunTest('test("fires once", () => expect(1).toBe(1));'), { packaged: '{ "scripts": { "test": "vitest run" } }\n' });
  assert.deepEqual(other.merged, []);
  assert.equal(other.waiting[0].why, `Hobkin cannot run its test ${TEST} itself, since its package runs neither Node's test runner nor Bun's`);

  const noBun = await withBunTest(bunTest('test("fires once", () => expect(1).toBe(1));'), { test: asked => runTestFile({ ...asked, bun: join(asked.tree, 'no-bun-here') }) });
  assert.deepEqual(noBun.merged, []);
  assert.equal(noBun.waiting[0].why, `Hobkin cannot run its test ${TEST} itself, since Bun is not installed where Hobkin runs`);
});

test('a change of tests alone that the lane does not land or cannot run goes the usual rated way, and any other still waits for the lane', async t => {
  const bun = '{ "type": "module", "scripts": { "test": "bun test" } }\n';
  const vitest = '{ "type": "module", "scripts": { "test": "vitest run" } }\n';
  const pins = body => `import { expect, test } from "bun:test";\ntest("fires once", () => ${body});\n`;
  const [passes, fails] = [pins('expect(1).toBe(1)'), pins('expect(1).toBe(2)')];
  const other = 'web/test/pins.test.mjs';
  const later = { why: 'Hobkin checks it on its next pass', whose: 'hobkin' };

  // What YOLO mode's pass hears of a change with these files, before the lane read it, after, and once its branch moved.
  const heard = async (files, { has = {}, lane = {} } = {}) => {
    const h = workspace(t);
    enableYolo(h);
    setSafety(h.root, 'on');
    branchWith(h.checkouts.api, 'base', { 'package.json': bun, ...has });
    git(h.checkouts.api, 'merge', '-q', '--ff-only', 'base');
    const work = proofWork(h, 'Pin the app', { files });
    await survey(h);
    const word = (sha = work.head) => proofWaitOf(h.root, 'api', itemOf(h, work), { sha, paths: Object.keys(files) });
    const before = word();
    const read = () => pass(h, { check: tools().check, ...lane });
    const { merged, waiting } = await read();
    assert.deepEqual(merged, [], 'the lane never lands it');
    const after = word();
    await read();
    assert.deepEqual(word(), after, 'and says the same on its next pass');
    return { why: waiting[0].why, before, after, moved: word('f'.repeat(40)) };
  };

  const usual = {
    'a test rewritten': [await heard({ [TEST]: passes }, { has: { [TEST]: fails } }), /rewrites host\/test/],
    'a test deleted': [await heard({ [TEST]: null }, { has: { [TEST]: passes } }), /deletes host\/test/],
    'no runner Hobkin knows': [await heard({ [TEST]: passes }, { has: { 'host/package.json': vitest } }), /runs neither Node's test runner nor Bun's/],
    'no Bun here': [await heard({ [TEST]: passes }, { lane: { test: asked => runTestFile({ ...asked, bun: join(asked.tree, 'no-bun-here') }) } }), /Bun is not installed/],
  };
  for (const [name, [{ why, before, after, moved }, said]] of Object.entries(usual)) {
    assert.match(why, said, name);
    assert.deepEqual([before, after, moved], [later, null, later], name);
  }

  // What fails is its own agent's to put right, and what the lane does not land is the user's.
  const waits = {
    'a test that fails': [await heard({ [TEST]: fails }), 'raise'],
    'a test that fails beside one Hobkin cannot run': [await heard({ [TEST]: passes, [other]: fails }, { has: { 'host/package.json': vitest } }), 'raise'],
    'a test rewritten beside a model': [await heard({ ...proofFiles(), [TEST]: passes }, { has: { [TEST]: fails } }), null],
    'a test Hobkin cannot run beside a model': [await heard({ ...proofFiles(), [TEST]: passes }, { has: { 'host/package.json': vitest } }), null],
  };
  for (const [name, [{ why, before, after }, whose]] of Object.entries(waits)) assert.deepEqual([before, after], [later, { why, whose }], name);
  assert.match(waits['a test that fails beside one Hobkin cannot run'][0].why, /its test web\/test\/pins\.test\.mjs fails at this commit: fires once/);
});

test('a candidate tree already answered is not checked again', async t => {
  const typed = TEST.replace(/\.mjs$/, '.ts');
  const twice = async mode => {
    const h = workspace(t);
    enableYolo(h);
    // The type check and the test each write a word as they run, so the runs can be counted.
    const counted = join(h.base, 'runs.txt');
    setChecks(h.root, mode);
    setSafety(h.root, 'on');
    branchWith(h.checkouts.api, 'base', {
      'package.json': '{ "type": "module", "scripts": { "test": "node --test", "typecheck": "node typecheck.mjs" } }\n',
      'typecheck.mjs': writes(counted, 'typecheck'),
    });
    git(h.checkouts.api, 'merge', '-q', '--ff-only', 'base');
    proofWork(h, 'Pin the app', { files: { [typed]: `${writes(counted, 'test')}import { test } from "node:test";\ntest("pins", () => {});\n` } });
    await survey(h);
    // The default branch moves while the first pass checks, by a commit that changes nothing: the next commit that would land is
    // another commit, made again after a restart, with the very same content.
    let moved = false;
    const test = async asked => {
      const held = await runTestFile(asked);
      if (!moved) git(h.checkouts.api, 'commit', '-q', '--allow-empty', '-m', 'Nothing changes');
      moved = true;
      return held;
    };

    const first = await pass(h, { check: tools().check, test });
    assert.deepEqual(first.merged, []);
    assert.match(first.waiting[0].why, /moved while "Pin the app" was checked/);
    const second = await pass(h, { check: tools().check, test });
    assert.equal(second.merged.length, 1);
    return { h, runs: readFileSync(counted, 'utf8').trim().split('\n') };
  };

  const once = await twice('once');
  assert.deepEqual(once.runs, ['test', 'typecheck'], 'the second pass read what the first one found for the same content');
  const landed = treeOf(once.h.checkouts.api, 'main');
  assert.deepEqual(evidenceAt(once.h.root, 'api', landed).map(({ check, source, outcome }) => [check, source, outcome]).sort(), [
    ['suite:typecheck', 'lane', 'passed'],
    [`test:${typed}`, 'lane', 'passed'],
  ]);

  const again = await twice('again');
  assert.deepEqual(again.runs, ['test', 'typecheck', 'test', 'typecheck'], 'with again every pass runs its own');
});

test('a whole suite that passed for the candidate, such as a paired machine\'s, does not spare a changed test file its own run', async t => {
  const h = workspace(t);
  enableYolo(h);
  const counted = join(h.base, 'runs.txt');
  setChecks(h.root, 'once');
  commit(h.checkouts.api, 'package.json', '{ "type": "module", "scripts": { "test": "node --test" } }\n');
  const pins = `${writes(counted, 'test')}import { test } from "node:test";\ntest("pins", () => {});\n`;
  proofWork(h, 'Model the schedule', { files: { ...proofFiles(), [TEST]: pins } });
  await survey(h);
  // The whole suite passed for this very content: it names no file, and a suite can leave a folder out.
  const test = async asked => {
    recordEvidence(h.root, 'api', { check: 'suite:test', tree: treeOf(asked.repo, asked.head), outcome: 'passed', source: 'pool', head: asked.head });
    return runTestFile(asked);
  };

  assert.equal((await pass(h, { check: tools().check, test })).merged.length, 1);
  assert.deepEqual(readFileSync(counted, 'utf8').trim().split('\n'), ['test'], 'the file ran itself');
});

test('a TypeScript test also has to pass its package\'s own typecheck, which Node\'s runner never asks', async t => {
  const typed = TEST.replace(/\.mjs$/, '.ts');
  // A stand-in for the project's type checker: it refuses a test that writes into a read-only record, as tsc would.
  const checker = [
    'import { readFileSync } from "node:fs";',
    `const text = readFileSync(${JSON.stringify(typed)}, "utf8");`,
    'if (text.includes("frozen.picks =")) {',
    `  console.log(${JSON.stringify(`${typed}(4,8): error TS2540: Cannot assign to 'picks' because it is a read-only property.`)});`,
    '  process.exit(2);',
    '}',
    '',
  ].join('\n');
  const tracked = {
    'package.json': '{ "type": "module", "scripts": { "test": "node --test", "typecheck": "node typecheck.mjs" } }\n',
    'typecheck.mjs': checker,
  };
  const sound = 'import { test } from "node:test";\nconst picks: readonly number[] = [1];\ntest("picks", () => { if (picks.length !== 1) throw Error("no pick"); });\n';
  const refused = 'import { test } from "node:test";\nconst frozen: { readonly picks: number } = { picks: 1 };\ntest("picks", () => {\n  (frozen as { picks: number }).picks = 2; // frozen.picks = 2\n});\n';
  const withTypedTest = async text => {
    const h = workspace(t);
    enableYolo(h);
    branchWith(h.checkouts.api, 'base', tracked);
    git(h.checkouts.api, 'merge', '-q', '--ff-only', 'base');
    proofWork(h, 'Model the schedule', { files: { ...proofFiles(), [typed]: text } });
    await survey(h);
    return pass(h, { check: tools().check });
  };

  assert.equal((await withTypedTest(sound)).merged.length, 1);

  const held = await withTypedTest(refused);
  assert.deepEqual(held.merged, []);
  assert.equal(held.waiting[0].why, `its package's typecheck fails at this commit: ${typed}(4,8): error TS2540: Cannot assign to 'picks' because it is a read-only property.`);
});

test('a test that loads one of the project\'s own packages runs that package as the commit has it, with the installs that package needs', async t => {
  const h = workspace(t);
  enableYolo(h);
  const repo = h.checkouts.api;
  // A workspace: the project's own package `own`, linked into the root's installs, needs `dep`, which only its own folder has installed.
  const tracked = {
    '.gitignore': 'node_modules\n',
    'package.json': '{ "type": "module", "scripts": { "test": "node --test" } }\n',
    'packages/own/package.json': '{ "name": "own", "type": "module", "exports": "./index.js" }\n',
    'packages/own/index.js': 'import { word } from "dep";\nexport const said = `main says ${word}`;\n',
  };
  branchWith(repo, 'base', tracked);
  git(repo, 'merge', '-q', '--ff-only', 'base');
  mkdirSync(join(repo, 'packages/own/node_modules/dep'), { recursive: true });
  writeFileSync(join(repo, 'packages/own/node_modules/dep/package.json'), '{ "name": "dep", "type": "module", "exports": "./index.js" }\n');
  writeFileSync(join(repo, 'packages/own/node_modules/dep/index.js'), 'export const word = "hello";\n');
  mkdirSync(join(repo, 'node_modules'), { recursive: true });
  symlinkSync('../packages/own', join(repo, 'node_modules/own'));
  // The folder's own copy of the package moved on, uncommitted. The commit that would land still says "main".
  writeFileSync(join(repo, 'packages/own/index.js'), 'import { word } from "dep";\nexport const said = `the folder says ${word}`;\n');
  const conformance = 'import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport { said } from "own";\ntest("says", () => assert.equal(said, "main says hello"));\n';
  git(repo, 'stash', '-q');
  proofWork(h, 'Model the schedule', { files: { ...proofFiles(), [TEST]: conformance } });
  git(repo, 'stash', 'pop', '-q');
  await survey(h);

  const { merged, waiting } = await pass(h, { check: tools().check });

  assert.deepEqual(waiting.map(({ why }) => why), []);
  assert.equal(merged.length, 1);
});

test('a change that deletes a model or a test, or conflicts with the default branch, waits and says so', async t => {
  const h = workspace(t);
  enableYolo(h);
  mkdirSync(join(h.checkouts.api, '_specs', 'tla', 'routines'), { recursive: true });
  commit(h.checkouts.api, MODEL, modelText());
  commit(h.checkouts.api, CONFIG, 'INIT Init\nNEXT Next\nINVARIANT Safe\n');
  git(h.checkouts.api, 'switch', '-qc', 'hobkin/drop-the-config');
  git(h.checkouts.api, 'rm', '-q', CONFIG);
  git(h.checkouts.api, 'commit', '-qm', 'Drop the config');
  git(h.checkouts.api, 'switch', '-q', 'main');
  const { id } = fileItem(h.root, 'api', { key: 'drop', kind: 'improvement', title: 'Drop the config', brief: 'Remove it.' }, NOW);
  updateItem(h.root, 'api', id, { state: 'branch', branch: 'hobkin/drop-the-config', proof: 'None.' }, NOW);
  const clash = proofWork(h, 'Edit the model', { files: { [MODEL]: modelText().replace('due = FALSE', 'due = TRUE') } });
  commit(h.checkouts.api, MODEL, modelText().replace('due = FALSE', 'due \\in BOOLEAN'));
  await survey(h);

  const { merged, waiting } = await pass(h, tools());

  assert.deepEqual(merged, []);
  const why = Object.fromEntries(waiting.map(each => [each.item, each.why]));
  assert.match(why[id], /deletes _specs\/tla\/routines\/RoutineSchedule\.cfg/);
  assert.match(why[clash.id], /conflicts with the default branch/);
});

test('the lane only adds: words taken out of a spec or a test, a rule taken out of a model and a link each wait for the user', async t => {
  const note = 'Routines.\n\n- A1. Runs on time.\n- A2. Never twice.\n';
  const conformance = 'import { test } from "node:test";\ntest("fires once", () => {});\n';
  const cfg = 'INIT Init\nNEXT Next\nINVARIANT Safe\nINVARIANT Typed\n';
  const model = modelText().replace('Safe == due \\in BOOLEAN', 'Safe == due \\in BOOLEAN\nTyped == due \\in BOOLEAN');
  const cases = {
    'a line taken out of a spec': [{ [NOTE]: 'Routines.\n\n- A1. Runs on time.\n', [CONFIG]: `${cfg}\n` }, /rewrites _specs\/010-routines\/spec\.md/],
    'a spec\'s words changed': [{ [NOTE]: note.replace('Never twice', 'Sometimes twice'), [CONFIG]: `${cfg}\n` }, /rewrites _specs\/010-routines\/spec\.md/],
    'an assertion taken out of a test': [{ [TEST]: 'import { test } from "node:test";\n', [CONFIG]: `${cfg}\n` }, /rewrites host\/test\/routine-conformance\.test\.mjs/],
    'a rule taken out of a model': [{ [CONFIG]: 'INIT Init\nNEXT Next\nINVARIANT Safe\n' }, /takes Typed out of _specs\/tla\/routines\/RoutineSchedule\.cfg/],
    'the deadlock check turned off': [{ [CONFIG]: `${cfg}CHECK_DEADLOCK FALSE\n` }, /takes the deadlock check out of/],
  };
  for (const [name, [files, why]] of Object.entries(cases)) {
    const h = workspace(t);
    enableYolo(h);
    branchWith(h.checkouts.api, 'base', { [MODEL]: model, [CONFIG]: cfg, [NOTE]: note, [TEST]: conformance });
    git(h.checkouts.api, 'merge', '-q', '--ff-only', 'base');
    proofWork(h, 'Change the routines', { files });
    await survey(h);
    const lane = tools();
    const { merged, waiting } = await pass(h, lane);
    assert.deepEqual(merged, [], name);
    assert.match(waiting[0].why, why, name);
    assert.deepEqual(lane.checked, [], `${name}: nothing is checked for a change that is not the lane's`);
  }

  const adds = workspace(t);
  enableYolo(adds);
  branchWith(adds.checkouts.api, 'base', { [MODEL]: model, [CONFIG]: cfg, [NOTE]: note, [TEST]: conformance });
  git(adds.checkouts.api, 'merge', '-q', '--ff-only', 'base');
  proofWork(adds, 'Extend the routines', { files: {
    [NOTE]: note.replace('- A2. Never twice.', '- A2. Never twice. Model: RoutineSchedule.tla.').concat('- A3. Skips a holiday.\n'),
    [TEST]: `${conformance}test("skips a holiday", () => {});\n`,
    [CONFIG]: `${cfg}INVARIANT Safe\n`,
    [MODEL]: model.replace('Fire == due\' = TRUE', 'Fire == due\' = ~due'),
  } });
  await survey(adds);
  const landed = await pass(adds, tools());
  assert.equal(landed.merged.length, 1, 'a line extended, lines added and a model edited all land');

  const linked = workspace(t);
  enableYolo(linked);
  git(linked.checkouts.api, 'switch', '-qc', 'hobkin/link-a-model');
  for (const [path, text] of Object.entries(proofFiles())) {
    mkdirSync(dirname(join(linked.checkouts.api, path)), { recursive: true });
    writeFileSync(join(linked.checkouts.api, path), text);
  }
  symlinkSync('../../../app.txt', join(linked.checkouts.api, '_specs/tla/routines/Linked.tla'));
  git(linked.checkouts.api, 'add', '.');
  git(linked.checkouts.api, 'commit', '-qm', 'Link a model');
  git(linked.checkouts.api, 'switch', '-q', 'main');
  const { id } = fileItem(linked.root, 'api', { key: 'link', kind: 'improvement', title: 'Link a model', brief: 'Prove the spec.' }, NOW);
  updateItem(linked.root, 'api', id, { state: 'branch', branch: 'hobkin/link-a-model', proof: 'The model holds.' }, NOW);
  await survey(linked);
  const held = await pass(linked, tools());
  assert.deepEqual(held.merged, []);
  assert.match(held.waiting[0].why, /adds _specs\/tla\/routines\/Linked\.tla as a link or an executable file/);
});

test('YOLO off, project YOLO off, work mode off or paused, a paused project, a running agent and a no each keep the lane from landing anything', async t => {
  const holds = {
    'YOLO off': h => setYolo(h.root, { on: false }, NOW),
    'project YOLO off': h => setYoloProject(h.root, 'api', false, NOW),
    'its project paused': h => pauseWork(h.root, 'api'),
    'work mode off': h => writeMode(h.root, { enabled: false }),
    'work mode paused': h => writeMode(h.root, { pausedAt: new Date(NOW).toISOString() }),
    'an agent on it': (h, work) => {
      writeOwnerView(h.root, { running: [{ id: 'work:api:do:1', slug: 'api', lane: 'do', item: work.id }] });
      writeFileSync(join(h.root, 'runtime.lock'), '');
    },
    'declined': (h, work) => updateItem(h.root, 'api', work.id, { state: 'declined' }, NOW),
  };
  for (const [name, hold] of Object.entries(holds)) {
    const h = workspace(t);
    enableYolo(h);
    const work = proofWork(h, 'Model the schedule');
    await survey(h);
    hold(h, work);
    const lane = tools();
    const { merged } = await pass(h, lane);
    assert.deepEqual(merged, [], name);
    assert.deepEqual(lane.checked, [], name);
    assert.ok(!onMain(h, MODEL), name);
  }
});

test('only the commit that was checked lands: a branch that moved since, or a commit that is not this branch on the default branch, is refused', async t => {
  const h = workspace(t);
  const work = proofWork(h, 'Model the schedule');
  const repo = h.checkouts.api;
  const tip = git(repo, 'rev-parse', 'main');
  const landing = { repo, base: 'main', tip, branch: work.branch, message: 'never merged' };

  await assert.rejects(landBranch({ ...landing, expectedHead: tip }), /moved/);
  await assert.rejects(landBranch({ ...landing, checked: tip }), /was checked is not this branch/);
  assert.equal(git(repo, 'rev-parse', 'main'), tip);

  const checked = await mergeCandidate({ repo, tip, head: work.head, message: 'Merge verified proof' });
  assert.equal(await landBranch({ ...landing, expectedHead: work.head, checked }), checked);
  assert.equal(git(repo, 'rev-parse', 'main'), checked);
});

test('the user\'s own order lands verified proof work while work mode is off', async t => {
  const h = workspace(t);
  proofWork(h, 'Model the schedule');
  await survey(h);
  writeMode(h.root, { enabled: false });
  const { merged } = await pass(h, { ...tools(), explicit: true });
  assert.equal(merged.length, 1);
  assert.ok(onMain(h, MODEL));
});

test('a model that failed is not checked again at the same commit for a day, and is once its branch moves', async t => {
  const h = workspace(t);
  enableYolo(h);
  const work = proofWork(h, 'Model the schedule');
  await survey(h);
  const broken = tools({ outcome: 'broken', broken: 'Safe' });
  await pass(h, broken);
  const again = await pass(h, broken);
  assert.equal(broken.checked.length, 1, 'one try for one commit');
  assert.match(again.waiting[0].why, /breaks: Safe/);
  assert.match(proofWaits(h.root, 'api', work.branch), /breaks: Safe/);

  git(h.checkouts.api, 'switch', '-q', work.branch);
  commit(h.checkouts.api, NOTE, 'Model: RoutineSchedule, fixed.\n');
  git(h.checkouts.api, 'switch', '-q', 'main');
  await survey(h);
  const fixed = tools();
  const { merged } = await pass(h, fixed);
  assert.equal(merged.length, 1);
  assert.equal(proofWaits(h.root, 'api', work.branch), null);
});

test('several verified changes land one after another, each checked on top of the one before', async t => {
  const h = workspace(t);
  enableYolo(h);
  const other = '_specs/tla/routines/Other.tla';
  proofWork(h, 'Model the schedule');
  proofWork(h, 'Model the other', { files: { [other]: modelText().replace('RoutineSchedule', 'Other'), [other.replace('.tla', '.cfg')]: 'INIT Init\nNEXT Next\nINVARIANT Safe\n' } });
  await survey(h);
  const lane = tools();
  const { merged } = await pass(h, lane);
  assert.equal(merged.length, 2);
  assert.ok(onMain(h, MODEL) && onMain(h, other));
  const [first, second] = lane.checked;
  assert.notEqual(first.head, second.head);
  assert.equal(git(h.checkouts.api, 'merge-base', first.head, second.head), first.head, 'the second was checked on top of the first');
  assert.equal(git(h.checkouts.api, 'rev-parse', 'main'), second.head);
});

test('YOLO mode asks no rating of proof work and never merges it by one: it is the lane\'s', () => {
  const scores = Object.fromEntries(['proof', 'safety', 'rollback', 'coverage', 'visibility'].map(name => [name, { score: 10, evidence: name }]));
  const head = 'a'.repeat(40);
  const asked = {
    yolo: { on: true, rate: 8 }, on: true, readiness: { ready: true }, landable: true, row: {},
    proof: { why: 'Hobkin checks it on its next pass', whose: 'hobkin' },
    unit: { kind: 'branch', sha: head, diffBase: 'b'.repeat(40), paths: [MODEL, CONFIG, NOTE], size: { files: 3, additions: 30 }, area: '_specs/tla' },
    item: { state: 'branch', kind: 'improvement', review: { by: 'change-review', head, base: 'b'.repeat(40), kind: 'state-machine', scores } },
  };
  const holds = [...holdsOf(asked)];
  assert.deepEqual(holds.map(({ why }) => why), ['it is proof work, which lands once Hobkin\'s own checks pass: Hobkin checks it on its next pass']);
  assert.ok(holds.every(hold => !hold.needsReview));
  const flags = whose => [...holdsOf({ ...asked, proof: { why: 'as the lane says', whose } })].map(({ why, setting, ...flag }) => flag);
  assert.deepEqual([flags('hobkin'), flags('raise'), flags(null)], [[{ hobkin: true }], [{ raise: true }], [{}]], 'and it says whose it is');
});

test('hobkin work proofs says what waits and why, and with land it lands what passes on the user\'s word', async t => {
  const h = workspace(t);
  const work = proofWork(h, 'Model the schedule');
  await survey(h);
  writeMode(h.root, { enabled: false });

  const before = await runWorkCommand(h.root, ['proofs'], null);
  assert.deepEqual(before.waiting.map(({ item, why }) => [item, why]), [[work.id, 'Hobkin checks it on its next pass']]);

  const lane = tools();
  const landed = await runWorkCommand(h.root, ['proofs', 'land'], null, { proofTools: lane });
  assert.equal(landed.ok, true);
  assert.match(landed.message, /Landed 1 verified proof change/);
  assert.ok(onMain(h, MODEL));
  assert.deepEqual((await runWorkCommand(h.root, ['proofs'], null)).waiting, []);
});

test('a finished proof branch lands automatically on the next tick only when YOLO mode is on, and never while YOLO is off or the item is still open', async t => {
  // With YOLO off, a finished proof branch stays on its branch and never auto-merges.
  const off = director(t);
  const offCheckout = studied(off, 'api');
  const offLane = tools();
  off.director.proofTools = offLane;
  const { id: offId } = fileItem(off.root, 'api', { key: 'prove-off', kind: 'improvement', title: 'Prove the routines', brief: 'Prove the spec.' }, off.clock);
  off.agent = async request => {
    if (request.purpose !== 'work-do') return;
    for (const [path, text] of Object.entries(proofFiles())) {
      mkdirSync(dirname(join(request.cwd, path)), { recursive: true });
      writeFileSync(join(request.cwd, path), text);
    }
    git(request.cwd, 'add', '.');
    git(request.cwd, 'commit', '-qm', 'Model the routine schedule');
    updateItem(off.root, 'api', offId, { state: 'branch', proof: 'The model holds.' }, off.clock);
  };
  await off.tick();
  await off.tick();
  assert.equal(existsSync(join(offCheckout, MODEL)), false, 'YOLO off never auto-merges proof work');
  assert.equal(offLane.checked.length, 0);

  // With YOLO on, a finished proof branch is checked and landed automatically, while an open item is not.
  const h = director(t);
  const checkout = studied(h, 'api');
  setYolo(h.root, { on: true }, h.clock);
  setYoloProject(h.root, 'api', true, h.clock);
  const lane = tools();
  h.director.proofTools = lane;
  const { id } = fileItem(h.root, 'api', { key: 'prove', kind: 'improvement', title: 'Prove the routines', brief: 'Prove the spec.' }, h.clock);
  pickNext(h.root, `item:api:${id}`);
  const runs = () => h.calls.filter(call => call.purpose === 'work-do');
  h.agent = async request => {
    if (request.purpose !== 'work-do' || runs().length > 1) return;
    for (const [path, text] of Object.entries(proofFiles())) {
      mkdirSync(dirname(join(request.cwd, path)), { recursive: true });
      writeFileSync(join(request.cwd, path), text);
    }
    git(request.cwd, 'add', '.');
    git(request.cwd, 'commit', '-qm', 'Model the routine schedule');
    updateItem(h.root, 'api', id, { state: 'branch', proof: 'The model holds.' }, h.clock);
  };

  await h.tick();
  assert.equal(runs().length, 1);
  assert.ok(!existsSync(join(checkout, MODEL)), 'the run itself merges nothing');

  await h.tick();
  assert.equal(lane.checked.length, 1);
  assert.equal(lane.checked[0].head, git(checkout, 'rev-parse', 'main'));
  assert.ok(existsSync(join(checkout, MODEL)));
  assert.equal(readItems(h.root, 'api').find(entry => entry.id === id).state, 'merged');
});

/** Proof work Hobkin opened a pull request for, as the code host a test plays has it, surveyed. */
async function proofPull(h, { draft = false } = {}) {
  const branch = 'hobkin/model-the-schedule';
  const head = branchWith(h.checkouts.api, branch, proofFiles());
  const host = codeHost({ number: 7, branch, head, baseRefOid: git(h.checkouts.api, 'rev-parse', 'main') });
  host.view.isDraft = draft;
  const { id } = fileItem(h.root, 'api', { key: 'pull', kind: 'improvement', title: 'Model the schedule', brief: 'Prove the spec.' }, NOW);
  updateItem(h.root, 'api', id, { state: 'pr', pr: host.url, branch, proof: 'The model holds.' }, NOW);
  await surveyUnmerged(h.root, { now: NOW, gh: host.gh, reviews: join(h.base, 'no-reviews') });
  return { id, branch, head, host };
}

test('proof work waiting on its own pull request merges automatically only when YOLO mode and mergePulls are enabled', async t => {
  const h = workspace(t);
  const work = await proofPull(h);

  // YOLO off: automatic pass does not merge PR.
  const off = await pass(h, { ...tools(), gh: work.host.gh });
  assert.deepEqual(off, { merged: [], waiting: [] });
  assert.deepEqual(work.host.merges(), []);

  // YOLO on, mergePulls off (default): automatic pass refuses to merge PR.
  enableYolo(h);
  const pullsOff = await pass(h, { ...tools(), gh: work.host.gh });
  assert.deepEqual(pullsOff.merged, []);
  assert.equal(pullsOff.waiting[0].why, 'automatic PR merges are off');
  assert.deepEqual(work.host.merges(), []);

  // YOLO on and mergePulls on: automatic pass verifies at head and merges pinned to commit.
  setYoloRules(h.root, 'api', { mergePulls: true });
  const lane = tools();
  const { merged } = await pass(h, { ...lane, gh: work.host.gh });

  assert.equal(merged.length, 1);
  assert.equal(merged[0].pr, work.host.url);
  assert.equal(lane.checked[0].head, work.head);
  assert.deepEqual(work.host.merges(), [['pr', 'merge', work.host.url, '--merge', '--match-head-commit', work.head]]);
  const item = itemOf(h, work);
  assert.equal(item.state, 'merged');
  assert.equal(item.landed.route, 'proof');
});

test('a pull request of tests alone is run by Hobkin at its head before its host is asked to merge it', async t => {
  const h = workspace(t);
  enableYolo(h, { mergePulls: true });
  setSafety(h.root, 'on');
  const branch = 'hobkin/pin-the-app';
  const head = branchWith(h.checkouts.api, branch, { [TEST]: 'import { test } from "node:test";\ntest("pins", () => {});\n' });
  const host = codeHost({ number: 8, branch, head, baseRefOid: git(h.checkouts.api, 'rev-parse', 'main') });
  const { id } = fileItem(h.root, 'api', { key: 'pins', kind: 'chore', title: 'Pin the app', brief: 'Pin what it does.' }, NOW);
  updateItem(h.root, 'api', id, { state: 'pr', pr: host.url, branch, proof: 'The tests pass.' }, NOW);
  await surveyUnmerged(h.root, { now: NOW, gh: host.gh, reviews: join(h.base, 'no-reviews') });
  const lane = tools();

  const { merged } = await pass(h, { ...lane, gh: host.gh });

  assert.deepEqual(lane.tested.map(({ path, head: at }) => [path, at]), [[TEST, head]], 'its host\'s checks are never the only word');
  assert.equal(lane.checked.length, 0);
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0].tests, [TEST]);
  assert.deepEqual(host.merges(), [['pr', 'merge', host.url, '--merge', '--match-head-commit', head]]);

  const failing = workspace(t);
  enableYolo(failing, { mergePulls: true });
  setSafety(failing.root, 'on');
  const failingHead = branchWith(failing.checkouts.api, branch, { [TEST]: 'import { test } from "node:test";\ntest("pins", () => {});\n' });
  const refused = codeHost({ number: 9, branch, head: failingHead, baseRefOid: git(failing.checkouts.api, 'rev-parse', 'main') });
  const other = fileItem(failing.root, 'api', { key: 'pins', kind: 'chore', title: 'Pin the app', brief: 'Pin what it does.' }, NOW);
  updateItem(failing.root, 'api', other.id, { state: 'pr', pr: refused.url, branch, proof: 'The tests pass.' }, NOW);
  await surveyUnmerged(failing.root, { now: NOW, gh: refused.gh, reviews: join(failing.base, 'no-reviews') });
  const held = await pass(failing, { ...tools({}, { [TEST]: `its test ${TEST} fails at this commit: pins` }), gh: refused.gh });
  assert.deepEqual(held.merged, []);
  assert.equal(held.waiting[0].why, `its test ${TEST} fails at this commit: pins`);
  assert.deepEqual(refused.merges(), []);
});

test('a draft pull request is never auto-undrafted automatically, and is made ready only on explicit user demand once verified', async t => {
  const h = workspace(t);
  enableYolo(h, { mergePulls: true });
  const work = await proofPull(h, { draft: true });
  const readied = () => work.host.calls.filter(args => args[0] === 'pr' && args[1] === 'ready');

  // Automatic pass never undrafts a draft PR, even with YOLO and mergePulls enabled.
  const auto = await pass(h, { ...tools(), gh: work.host.gh });
  assert.deepEqual(auto.merged, []);
  assert.equal(auto.waiting[0].why, 'its pull request is a draft');
  assert.deepEqual(readied(), [], 'automatic pass must never call gh pr ready');

  // Explicit pass whose model fails also leaves it as a draft.
  const failed = await pass(h, { ...tools({ outcome: 'broken', broken: 'Safe' }), gh: work.host.gh, explicit: true });
  assert.deepEqual(failed.merged, []);
  assert.deepEqual(readied(), [], 'a draft whose model fails is left as its run left it');

  // Explicit pass whose model passes marks it ready and merges it.
  const { merged } = await pass(h, { ...tools(), gh: work.host.gh, explicit: true });
  assert.deepEqual(readied(), [['pr', 'ready', work.host.url]]);
  assert.equal(merged.length, 1);
  assert.equal(itemOf(h, work).state, 'merged');
});

test('where a branch\'s required checks cannot be listed, automatic pass respects rules.mergeWhenChecksUnlisted', async t => {
  const h = workspace(t);
  enableYolo(h, { mergePulls: true });
  const work = await proofPull(h);
  work.host.protection = null;

  // With mergeWhenChecksUnlisted off (default), automatic pass refuses to rely on GitHub state alone.
  const held = await pass(h, { ...tools(), gh: work.host.gh });
  assert.deepEqual(held.merged, []);
  assert.match(held.waiting[0].why, /cannot list.*required checks/i);
  assert.equal(work.host.merges().length, 0);

  // Turning mergeWhenChecksUnlisted on allows the verified PR to merge automatically.
  setYoloRules(h.root, 'api', { mergeWhenChecksUnlisted: true });
  const { merged, waiting } = await pass(h, { ...tools(), gh: work.host.gh });

  assert.deepEqual(waiting, []);
  assert.equal(merged.length, 1);
  assert.equal(work.host.merges().length, 1);
});

test('a pull request of proof work whose host checks have not passed, or whose model fails, is never asked to merge', async t => {
  const pending = workspace(t);
  enableYolo(pending, { mergePulls: true });
  const waits = await proofPull(pending);
  waits.host.required = [{ name: 'test', bucket: 'pending' }];
  waits.host.view.statusCheckRollup = [{ name: 'test', status: 'IN_PROGRESS', conclusion: '' }];
  const held = await pass(pending, { ...tools(), gh: waits.host.gh });
  assert.deepEqual(held.merged, []);
  assert.match(held.waiting[0].why, /checks have not all passed at this commit/);
  assert.deepEqual(waits.host.merges(), []);

  const broken = workspace(t);
  enableYolo(broken, { mergePulls: true });
  const fails = await proofPull(broken);
  const failed = await pass(broken, { ...tools({ outcome: 'broken', broken: 'Safe' }), gh: fails.host.gh });
  assert.deepEqual(failed.merged, []);
  assert.match(failed.waiting[0].why, /breaks: Safe/);
  assert.deepEqual(fails.host.merges(), []);
});

test('a test file with 1 passing case and 1 skipped or todo case never lands locally and records no passing evidence', async t => {
  const nodeManifest = '{ "type": "module", "scripts": { "test": "node --test" } }\n';
  const bunManifest = '{ "type": "module", "scripts": { "test": "bun test --timeout 20000" } }\n';

  const cases = [
    ['node skip', nodeManifest, 'import { test } from "node:test";\ntest("passes", () => {});\ntest.skip("skipped case", () => {});\n'],
    ['node todo', nodeManifest, 'import { test } from "node:test";\ntest("passes", () => {});\ntest.todo("todo case", () => {});\n'],
    ['bun skip', bunManifest, 'import { expect, test } from "bun:test";\ntest("passes", () => expect(1).toBe(1));\ntest.skip("skipped case", () => {});\n'],
    ['bun todo', bunManifest, 'import { expect, test } from "bun:test";\ntest("passes", () => expect(1).toBe(1));\ntest.todo("todo case", () => {});\n'],
  ];

  for (const [label, manifest, body] of cases) {
    const h = workspace(t);
    enableYolo(h);
    setSafety(h.root, 'on');
    commit(h.checkouts.api, 'package.json', manifest);
    const work = proofWork(h, `Pin ${label}`, { files: { [TEST]: body } });
    await survey(h);

    const result = await pass(h, { check: tools().check });
    assert.deepEqual(result.merged, [], label);
    assert.equal(result.waiting[0].why, `its test ${TEST} skipped or left todo cases at this commit, so every case must pass`, label);
    assert.equal(onMain(h, TEST), false, label);
    assert.equal(itemOf(h, work).state, 'branch', label);

    // No passing outcome may be written to the evidence ledger for this tree.
    const candidateTree = treeOf(h.checkouts.api, work.head);
    const recorded = evidenceAt(h.root, 'api', candidateTree).filter(entry => entry.check === `test:${TEST}` && entry.outcome === 'passed');
    assert.deepEqual(recorded, [], `${label}: no passing outcome recorded in ledger`);
  }
});

test('a mixed model+test PR always executes/verifies changed test files at its head even when host CI reports only lint', async t => {
  // Failing test in a mixed model+test PR must NOT merge, even if model holds and host CI passes lint!
  const failing = workspace(t);
  enableYolo(failing, { mergePulls: true });
  const branch = 'hobkin/model-and-test';
  const files = { ...proofFiles(), [TEST]: 'import { test } from "node:test";\ntest("conforms", () => {});\n' };
  const head = branchWith(failing.checkouts.api, branch, files);
  const host = codeHost({ number: 11, branch, head, baseRefOid: git(failing.checkouts.api, 'rev-parse', 'main') });
  // Host CI only runs lint, not the changed test file.
  host.protection = ['lint'];
  host.required = [{ name: 'lint', bucket: 'pass' }];
  host.view.statusCheckRollup = [{ name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' }];
  const { id } = fileItem(failing.root, 'api', { key: 'mixed-pr', kind: 'improvement', title: 'Model and test PR', brief: 'Prove and test.' }, NOW);
  updateItem(failing.root, 'api', id, { state: 'pr', pr: host.url, branch, proof: 'Model and test.' }, NOW);
  await surveyUnmerged(failing.root, { now: NOW, gh: host.gh, reviews: join(failing.base, 'no-reviews') });

  const failLane = tools({}, { [TEST]: `its test ${TEST} fails at this commit: conforms` });
  const held = await pass(failing, { ...failLane, gh: host.gh });
  assert.deepEqual(failLane.tested.map(({ path, head: at }) => [path, at]), [[TEST, head]], 'changed test file must be verified at PR head');
  assert.deepEqual(held.merged, []);
  assert.equal(held.waiting[0].why, `its test ${TEST} fails at this commit: conforms`);
  assert.deepEqual(host.merges(), [], 'mixed model+test PR must never merge with failing/unverified test');

  // Passing test in the same mixed model+test PR verifies both model and test, then merges.
  const passLane = tools();
  const landed = await pass(failing, { ...passLane, gh: host.gh, explicit: true });
  assert.deepEqual(passLane.tested.map(({ path, head: at }) => [path, at]), [[TEST, head]]);
  assert.equal(passLane.checked.length, 1);
  assert.equal(landed.merged.length, 1);
  assert.deepEqual(landed.merged[0].tests, [TEST]);
  assert.equal(host.merges().length, 1);
});

test('a proof work PR on a repo with no hosted CI workflows and a local test runner merges once verified and branch protection requires zero checks', async t => {
  const h = workspace(t);
  mkdirSync(join(h.checkouts.api, 'bin'), { recursive: true });
  mkdirSync(join(h.checkouts.api, 'test'), { recursive: true });
  commit(h.checkouts.api, 'bin/rails', '#!/bin/sh\n', 'Add bin/rails');
  commit(h.checkouts.api, 'test/test_helper.rb', '# test helper\n', 'Add test helper');
  const work = await proofPull(h);
  work.host.view.statusCheckRollup = [];
  work.host.protection = [];
  work.host.rules = [];
  work.host.required = [];
  work.host.checksError = Object.assign(Error('Command failed'), { code: 1, stdout: '', stderr: `no checks reported on the '${work.branch}' branch` });

  const { merged, waiting } = await pass(h, { ...tools(), gh: work.host.gh, explicit: true });
  assert.deepEqual(waiting, []);
  assert.equal(merged.length, 1);
  assert.equal(work.host.merges().length, 1);
  assert.equal(itemOf(h, work).state, 'merged');
});
