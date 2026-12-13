import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BUILD_PULSE_ENV, buildPulseExtension } from '../src/cli/build-pulse-extension.mjs';
import { initialize } from '../src/cli/config.mjs';
import { namingExtensions } from '../src/cli/harnesses.mjs';
import { BUILD_GUIDES } from '../src/cli/work/build-directions.mjs';
import { openPulse, pulseFile, readPulseRecord, writePulseRecord } from '../src/cli/work/build-pulse-run.mjs';
import { armOf } from '../src/cli/work/build-settings.mjs';
import { buildGuides, startBuild } from '../src/cli/work/build-start.mjs';
import { runWorkCommand } from '../src/cli/work/commands.mjs';
import { recordMachines } from '../src/cli/work/machines.mjs';
import { chooseProject, fileItem, readProject, updateItem } from '../src/cli/work/store.mjs';
import { commit, git, repository } from './helpers/work-fixture.mjs';
import { director, studied, waitFor } from './helpers/work-director.mjs';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const RUNS = ['11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222', '33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'];

function workspace(t) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-build-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const root = join(base, 'home');
  initialize(root, { cwd: base });
  const checkout = repository(base, 'api');
  chooseProject(root, checkout, 'important', NOW);
  return { base, root, checkout, project: readProject(root, 'api') };
}

const fix = (id, more = {}) => ({ id, kind: 'fix', title: `Fix ${id}`, brief: 'What is wrong.', branch: `hobkin/${id}`, ...more });
const started = (run, cwd) => ({ run, startedAt: new Date(NOW).toISOString(), cwd });

/** Two item ids the split puts in different arms. */
function oneOfEach(root) {
  const ids = Array.from({ length: 16 }, (_, index) => `item-${index}`);
  return { quiet: ids.find(id => armOf(root, 'api', id) === 'classic'), spoken: ids.find(id => armOf(root, 'api', id) === 'pulse') };
}

test('split keeps an item in one arm, and the silent arm still records', async t => {
  const { root, checkout, project } = workspace(t);
  await runWorkCommand(root, ['build', 'split'], null);
  const { quiet, spoken } = oneOfEach(root);
  assert.ok(quiet && spoken, 'the split uses both arms');

  // Every run of an item is in the arm its first run was in.
  for (const [first, second] of [[RUNS[0], RUNS[1]], [RUNS[2], RUNS[3]]]) {
    const classic = await startBuild(root, project, fix(quiet), started(first, checkout));
    assert.deepEqual(Object.keys(classic), ['buildPulse'], 'the classic arm reads the two prompts it always has');
    assert.equal(classic.buildPulse, pulseFile(root, 'api', first));
    const silent = readPulseRecord(classic.buildPulse);
    assert.deepEqual([silent.arm, silent.speaks, silent.run, silent.item.id], ['classic', false, first, quiet]);

    const pulse = await startBuild(root, project, fix(spoken), started(second, checkout));
    assert.deepEqual(pulse.buildParts, ['order', 'item']);
    const speaking = readPulseRecord(pulse.buildPulse);
    assert.deepEqual([speaking.arm, speaking.speaks, speaking.run, speaking.item.id], ['pulse', true, second, spoken]);
  }

  // All of Work in one arm, and one project in another.
  await runWorkCommand(root, ['build', 'pulse'], null);
  assert.equal((await startBuild(root, project, fix(quiet), started(RUNS[0], checkout))).buildParts?.length, 2);
  await runWorkCommand(root, ['build', 'classic', '--project', 'api'], null);
  assert.equal((await startBuild(root, project, fix(spoken), started(RUNS[1], checkout))).buildParts, undefined);
});

test('only an ordinary build is spoken to, and every kind is still watched', async t => {
  const { root, checkout, project } = workspace(t);
  await runWorkCommand(root, ['build', 'pulse'], null);

  const kinds = [
    [fix('a'), ['order', 'item'], true],
    [fix('b', { reviewAsked: true }), ['item', 'review'], false],
    [fix('c', { kind: 'pr-fix' }), ['pr-fix'], false],
    [fix('d', { key: 'yolo:ready', kind: 'feature' }), ['yolo-ready'], false],
    [fix('e', { key: 'safety:tests', kind: 'improvement' }), ['order', 'item', 'proofs'], true],
    [fix('f', { brief: 'Do it.\n\nAcceptance:\n- [ ] It works.\n' }), ['order', 'item', 'acceptance'], true],
  ];
  for (const [index, [item, parts, speaks]] of kinds.entries()) {
    const built = await startBuild(root, project, item, started(RUNS[index % RUNS.length], checkout));
    assert.deepEqual(built.buildParts, parts, item.id);
    const record = readPulseRecord(built.buildPulse);
    assert.equal(record.speaks, speaks, item.id);
    assert.deepEqual(record.parts, parts);
  }
});

test('the record says what the pulse needs to know of the project and its other work', async t => {
  const { root, checkout, project } = workspace(t);
  await runWorkCommand(root, ['build', 'pulse'], null);
  const item = fileItem(root, 'api', { key: 'total', kind: 'fix', title: 'Fix the total', brief: 'It is wrong.' }, NOW);
  const other = fileItem(root, 'api', { key: 'discount', kind: 'feature', title: 'Add a discount', brief: 'A new thing.' }, NOW);
  const waiting = fileItem(root, 'api', { key: 'later', kind: 'chore', title: 'Not started', brief: 'Later.' }, NOW);
  updateItem(root, 'api', other.id, { state: 'branch', branch: 'hobkin/add-a-discount' }, NOW);

  // No specs folder, no pull requests and no machines yet.
  const bare = readPulseRecord((await startBuild(root, project, { ...item, branch: 'hobkin/fix-the-total' }, started(RUNS[0], checkout))).buildPulse);
  assert.deepEqual([bare.specs, bare.specOnBranch, bare.hosted, bare.machines], [false, false, false, []]);
  assert.deepEqual(bare.inflight, [{ id: other.id, title: 'Add a discount', branch: 'hobkin/add-a-discount' }], `${waiting.id} has no branch, so it is not in flight`);
  assert.ok(bare.skills.includes('tla-plus'), 'the skills a run can read are listed by name');
  assert.equal(bare.home, root);
  assert.equal(bare.defaultBranch, 'main');
  assert.match(bare.commands.evidence, /work evidence api "\$\(git rev-parse HEAD\)" --home /);
  assert.match(bare.commands.howto, / guide --home /);

  // The project keeps specs, opens pull requests, and a look found a machine.
  mkdirSync(join(checkout, '_specs/001-totals'), { recursive: true });
  commit(checkout, '_specs/README.md', 'How specs are written here.\n');
  await runWorkCommand(root, ['prs', 'api', 'published'], null);
  recordMachines(root, 'api', { machines: [{ name: 'Checkout', files: ['checkout.mjs'] }] }, { tlc: true, now: NOW });
  const kept = readPulseRecord((await startBuild(root, readProject(root, 'api'), { ...item, branch: 'hobkin/fix-the-total' }, started(RUNS[1], checkout))).buildPulse);
  assert.deepEqual([kept.specs, kept.specOnBranch, kept.hosted], [true, false, true]);
  assert.deepEqual(kept.machines, [{ name: 'Checkout', files: ['checkout.mjs'] }]);

  // A run that carries on a branch whose spec is already written is not told to write one.
  git(checkout, 'switch', '-q', '-c', 'hobkin/fix-the-total');
  commit(checkout, '_specs/001-totals/spec.md', '# Totals\n');
  const resumed = readPulseRecord((await startBuild(root, readProject(root, 'api'), { ...item, branch: 'hobkin/fix-the-total' }, started(RUNS[2], checkout))).buildPulse);
  assert.equal(resumed.specOnBranch, true);

  // A chore is no change of behaviour, so no spec is asked of it.
  const chore = readPulseRecord((await startBuild(root, readProject(root, 'api'), { ...waiting, branch: 'hobkin/not-started' }, started(RUNS[3], checkout))).buildPulse);
  assert.equal(chore.specs, false);
});

test("a build's request names each guide its directions do", t => {
  const { root } = workspace(t);
  const guides = buildGuides(root);
  assert.deepEqual(Object.keys(guides).sort(), [...BUILD_GUIDES].sort());
  for (const [topic, command] of Object.entries(guides)) assert.match(command, new RegExp(` guide ${topic} --home `));
});

test("a build's record reaches the pulse of its own run, and a run with none loads no pulse", async t => {
  const { base, root } = workspace(t);
  const cwd = join(base, 'api');
  const file = pulseFile(root, 'api', RUNS[0]);
  const request = { id: RUNS[0], harness: 'pi', purpose: 'work-do', cwd, model: null, effort: 'medium', prompt: 'The request.', sessionFile: join(base, 'job.jsonl') };
  const jobs = [];
  const run = namingExtensions(async job => { jobs.push(job); });

  await run({ ...request, buildPulse: file });
  await run(request);

  assert.equal(jobs[0].extensions.includes(buildPulseExtension), true);
  assert.equal(jobs[0].env[BUILD_PULSE_ENV], file);
  assert.equal(jobs[1].extensions.includes(buildPulseExtension), false);
  assert.equal(Object.hasOwn(jobs[1].env, BUILD_PULSE_ENV), false);
});

test('work pulse compares the arms', async t => {
  const { root } = workspace(t);
  const items = Object.fromEntries(RUNS.map((run, at) => [run, fileItem(root, 'api', { key: `item-${at}`, kind: 'fix', title: `Fix ${at}`, brief: 'What is wrong.' }, NOW).id]));
  const record = (run, arm, measures, signals = [], more = {}) => writePulseRecord(pulseFile(root, 'api', run), {
    version: 1, arm, speaks: arm === 'pulse', home: root, slug: 'api', run, item: { id: items[run], kind: 'fix', title: 'A fix' }, parts: ['order', 'item'],
    startedAt: new Date(NOW).toISOString(), measures, signals, ...more,
  });
  // A run finished when hobkin settled it as the run that made its item's work, whatever its own record says.
  const settled = run => updateItem(root, 'api', items[run], { state: 'branch', producingRunId: `work:api:do:${run}` }, NOW);
  record(RUNS[0], 'classic', { finished: false, skillBeforeEdit: false, redBeforeCode: false, redThenGreen: true, specBeforeCode: null, coldStretches: 2 });
  settled(RUNS[0]);
  record(RUNS[1], 'classic', { finished: true, skillBeforeEdit: false, redBeforeCode: true, redThenGreen: false, specBeforeCode: null, coldStretches: 0 });
  record(RUNS[2], 'pulse', { finished: false, skillBeforeEdit: true, redBeforeCode: true, redThenGreen: true, specBeforeCode: true, coldStretches: 0 },
    [{ key: 'know:typescript', signal: 'know', followed: true }, { key: 'red', signal: 'red', followed: false }, { key: 'whole:a1', signal: 'whole' }]);
  settled(RUNS[2]);
  // Its item started again later, for another run: the run that finished it stays finished.
  updateItem(root, 'api', items[RUNS[2]], { state: 'doing', producingRunId: null }, NOW);
  // A run the pulse never watched, such as one on another engine, is counted apart.
  writePulseRecord(pulseFile(root, 'api', '55555555-5555-4555-8555-555555555555'), { version: 1, arm: 'classic', speaks: false, home: root, slug: 'api', run: '55555555-5555-4555-8555-555555555555', item: { id: 'item-5', kind: 'fix', title: 'A fix' }, parts: ['order', 'item'], startedAt: new Date(NOW).toISOString() });
  // A review is watched too, and it is not a build to compare.
  record(RUNS[3], 'pulse', { finished: true }, [], { parts: ['item', 'review'] });

  const { message, arms } = await runWorkCommand(root, ['pulse'], null);
  assert.deepEqual(Object.keys(arms).sort(), ['classic', 'pulse']);
  assert.deepEqual([arms.classic.runs, arms.classic.finished, arms.classic.unwatched], [2, 1, 1]);
  assert.equal(arms.pulse.unwatched, undefined);
  assert.deepEqual([arms.pulse.runs, arms.pulse.finished], [1, 1]);
  // Each fact: in how many of the runs it applied to it was seen.
  assert.deepEqual(arms.classic.facts.redBeforeCode, { seen: 1, of: 2 });
  assert.deepEqual(arms.classic.facts.skillBeforeEdit, { seen: 0, of: 2 });
  assert.deepEqual(arms.pulse.facts.redBeforeCode, { seen: 1, of: 1 });
  assert.equal(arms.classic.facts.specBeforeCode, undefined, 'a fact that applied to no run is left out');
  assert.equal(arms.classic.coldStretches, 2);
  // Each signal: how often it was said, and how often what it asked for followed.
  assert.deepEqual(arms.pulse.signals, { know: { said: 1, followed: 1, of: 1 }, red: { said: 1, followed: 0, of: 1 }, whole: { said: 1, followed: 0, of: 0 } });
  assert.deepEqual(arms.classic.signals, {});
  assert.match(message, /classic: 2 runs, 1 finished, and 1 not watched/);
  assert.match(message, /pulse: 1 run, 1 finished/);

  // One project, and a window of days.
  assert.equal((await runWorkCommand(root, ['pulse', '--project', 'api'], null)).arms.pulse.runs, 1);
  await assert.rejects(runWorkCommand(root, ['pulse', '--project', 'nope'], null), /nope/);
  await assert.rejects(runWorkCommand(root, ['pulse', '--days', 'soon'], null), /days/);
});

test('a run that finished its item stays finished, whatever it records after', async t => {
  const h = director(t, { drain: true });
  studied(h, 'api');
  await runWorkCommand(h.root, ['build', 'pulse'], null);
  fileItem(h.root, 'api', { key: 'total', kind: 'fix', title: 'Fix the total', brief: 'It adds the tax twice.' }, h.clock);
  // The agent, through the commands its request gives it. Each call to hobkin is watched by the pulse, as Pi hands it over.
  h.agent = async request => {
    if (request.purpose !== 'work-do') return;
    const pulse = openPulse(request.buildPulse);
    const { item, commands } = h.work(request);
    const ran = command => pulse.result({ type: 'tool_result', toolCallId: 'call', toolName: 'bash', input: { command }, content: [], structuredContent: { output: '', truncated: false, exit_code: 0, wall_time_seconds: 0.2 }, isError: false }, request.cwd);
    // The outcome, which the command keeps on the item.
    ran(`${commands.item} <<'JSON'\n{"id":"${item.id}","state":"branch","proof":"It adds the tax once."}\nJSON`);
    updateItem(h.root, 'api', item.id, { state: 'branch', proof: 'It adds the tax once.' }, h.clock);
    // Then a follow-up filed, and the outcome said again from a file the pulse cannot read.
    ran(`${commands.item} <<'JSON'\n{"key":"rounding","kind":"fix","title":"Round the total","brief":"It rounds down."}\nJSON`);
    fileItem(h.root, 'api', { key: 'rounding', kind: 'fix', title: 'Round the total', brief: 'It rounds down.' }, h.clock);
    ran(`${commands.item} < outcome.json`);
  };

  await h.startedRun();
  await waitFor(() => h.calls.some(call => call.purpose === 'work-do'), 'a do run');
  await h.settled();
  const run = h.calls.find(call => call.purpose === 'work-do');
  assert.equal(readPulseRecord(run.buildPulse).measures.finished, true);
  const { arms } = await runWorkCommand(h.root, ['pulse'], null);
  assert.deepEqual([arms.pulse.runs, arms.pulse.finished], [1, 1]);
});

test("a build starts with its pulse, and in the pulse arm with its parts, its evidence and its guides", async t => {
  const h = director(t, { drain: true });
  studied(h, 'api');
  await runWorkCommand(h.root, ['build', 'pulse'], null);
  fileItem(h.root, 'api', { key: 'total', kind: 'fix', title: 'Fix the total', brief: 'It adds the tax twice.' }, h.clock);

  await h.startedRun();
  await waitFor(() => h.calls.some(call => call.purpose === 'work-do'), 'a do run');
  const run = h.calls.find(call => call.purpose === 'work-do');

  assert.deepEqual(run.buildParts, ['order', 'item']);
  assert.equal(run.buildPulse, pulseFile(h.root, 'api', run.id));
  const record = readPulseRecord(run.buildPulse);
  assert.deepEqual([record.arm, record.speaks, record.item.title, record.branch], ['pulse', true, 'Fix the total', h.work(run).item.branch]);
  assert.match(h.work(run).commands.evidence, /work evidence api "\$\(git rev-parse HEAD\)" --home /);
  assert.deepEqual(Object.keys(h.work(run).guides).sort(), [...BUILD_GUIDES].sort());
});

test("with classic, a do run's request is as it was: no pulse, no evidence command and no guides", async t => {
  const h = director(t, { drain: true });
  studied(h, 'api');
  fileItem(h.root, 'api', { key: 'total', kind: 'fix', title: 'Fix the total', brief: 'It adds the tax twice.' }, h.clock);

  await h.startedRun();
  await waitFor(() => h.calls.some(call => call.purpose === 'work-do'), 'a do run');
  const run = h.calls.find(call => call.purpose === 'work-do');

  assert.deepEqual([run.buildPulse, run.buildParts], [undefined, undefined]);
  assert.equal(h.work(run).commands?.evidence, undefined);
  assert.equal(h.work(run).guides, undefined);
});
