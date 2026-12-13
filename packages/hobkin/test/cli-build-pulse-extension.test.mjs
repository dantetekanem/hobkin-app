import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import buildPulse, { BUILD_PULSE_ENV, buildPulseExtension } from '../src/cli/build-pulse-extension.mjs';
import { SIZE_AT } from '../src/cli/work/build-pulse.mjs';
import { openPulse, pulseFile, pulseRecords, readPulseRecord, renderLines, signalTemplates, writePulseRecord } from '../src/cli/work/build-pulse-run.mjs';
import { evidenceAt, evidencePath, known, treeOf } from '../src/cli/work/evidence.mjs';
import { git, repository } from './helpers/work-fixture.mjs';

const RUN = '5d0c9a3e-6f1b-4c2a-9d7e-2b8f4a1c6e90';
const SAID_BY = '[hobkin pulse] ';
const SKILLS = ['tla-plus', 'typescript-bun-engineer'];
const HOBKIN = "'/opt/bun/bin/bun' '/opt/hobkin/src/cli/main.mjs'";
const CODE = 'src/app.mjs';
const TEST = 'test/app.test.mjs';

function put(checkout, path, text) {
  mkdirSync(dirname(join(checkout, path)), { recursive: true });
  writeFileSync(join(checkout, path), text);
}

function commitAll(checkout, message) {
  git(checkout, 'add', '.');
  git(checkout, 'commit', '-qm', message);
}

/** A hobkin home, a real repository on an item's branch, and the record the director writes before the run starts. */
function workspace(t, more = {}) {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-pulse-')));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const home = join(base, 'home');
  const checkout = repository(base, 'api');
  put(checkout, 'package.json', JSON.stringify({ packageManager: 'bun@1.4.5' }));
  put(checkout, CODE, 'export const one = 1;\n');
  put(checkout, TEST, "import { one } from '../src/app.mjs';\n");
  commitAll(checkout, 'the app');
  git(checkout, 'switch', '-qc', 'hobkin/a1-change');
  const file = pulseFile(home, 'api', RUN);
  writePulseRecord(file, {
    version: 1,
    arm: 'pulse',
    speaks: true,
    home,
    slug: 'api',
    run: RUN,
    item: { id: 'a1', kind: 'fix', title: 'Change the app' },
    branch: 'hobkin/a1-change',
    defaultBranch: 'main',
    startedAt: '2026-12-11T12:00:00.000Z',
    skills: SKILLS,
    specs: true,
    hosted: true,
    specOnBranch: false,
    inflight: [],
    machines: [],
    commands: { evidence: `${HOBKIN} work evidence api --home '${home}'`, howto: `${HOBKIN} guide` },
    ...more,
  });
  return { base, home, checkout, file };
}

/** The extension as Pi loads it, with the calls of a run handed to it one at a time. */
function started(file, cwd) {
  const handlers = {};
  buildPulse({ on: (name, handler) => { handlers[name] = handler; } }, { env: { [BUILD_PULSE_ENV]: file } });
  let calls = 0;
  const call = event => handlers.tool_result?.({ type: 'tool_result', toolCallId: `call-${calls += 1}`, isError: false, details: undefined, ...event }, { cwd });
  // What the pulse added to a call's result, as its lines.
  const said = event => (call(event)?.content ?? []).slice(event.content.length).flatMap(block => block.text.split('\n'));
  return { handlers, call, said };
}

const text = value => [{ type: 'text', text: value }];
const bash = (command, { exit = 0, output = '' } = {}) => ({
  toolName: 'bash',
  input: { command },
  content: text(exit ? `${output}\n\nCommand exited with code ${exit}` : output),
  structuredContent: { output, truncated: false, exit_code: exit, wall_time_seconds: 0.4 },
  isError: exit !== 0,
});
const edit = (path, oldText = 'one', newText = 'two') => ({
  toolName: 'edit',
  input: { path, edits: [{ oldText, newText }] },
  content: text(`Edited ${path}`),
  details: { diff: '', patch: `--- a/${path}\n+++ b/${path}\n@@ -1 +1 @@\n-${oldText}\n+${newText}\n` },
});
const write = (path, content) => ({ toolName: 'write', input: { path, content }, content: text(`Wrote ${path}`) });
const read = path => ({ toolName: 'read', input: { path }, content: text('What the file holds.') });
const loadSkill = name => ({ toolName: 'load_skill', input: { name }, content: text(`Skill: ${name}`), details: { name, folder: `/skills/${name}` } });
const record = (home, state) => bash(`${HOBKIN} work item api --home '${home}' <<'JSON'\n{ "id": "a1", "state": "${state}", "summary": "Everything was seen, tested and proved.", "proof": "All of it." }\nJSON`, { output: 'Recorded.' });
const RED = { exit: 1, output: ' 0 pass\n 1 fail' };
const GREEN = { output: ' 1 pass\n 0 fail' };
const ledgerLines = home => readFileSync(evidencePath(home, 'api'), 'utf8').trim().split('\n').length;

/** git as the pulse finds it on the path, with each call it makes written down: its words, one call to a line. */
function watchedGit(t) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-git-')));
  const real = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  const log = join(folder, 'calls');
  writeFileSync(join(folder, 'git'), `#!/bin/sh\nprintf '%s\\n' "$*" >> '${log}'\nexec '${real}' "$@"\n`, { mode: 0o755 });
  const path = process.env.PATH;
  process.env.PATH = `${folder}:${path}`;
  t.after(() => {
    process.env.PATH = path;
    rmSync(folder, { recursive: true, force: true });
  });
  return {
    calls: () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []),
    forget: () => rmSync(log, { force: true }),
  };
}

test('a tool call is never blocked and a broken pulse leaves the result alone', t => {
  const { base, checkout, file } = workspace(t);
  const change = edit(CODE);
  const failing = bash(`bun test ${TEST}`, RED);

  // No pulse named, a record that is not there, one that does not parse and one of another version: nothing is added.
  const broken = join(base, 'broken.json');
  writeFileSync(broken, '{ "version": 1, ');
  const another = join(base, 'another.json');
  writeFileSync(another, JSON.stringify({ ...readPulseRecord(file), version: 2 }));
  for (const named of [undefined, '', join(base, 'missing.json'), broken, another]) {
    const { call } = started(named, checkout);
    assert.equal(call(change), undefined, String(named));
    assert.equal(call(failing), undefined, String(named));
  }

  // It listens to results only, so there is no call it could stop.
  const { handlers, call } = started(file, checkout);
  assert.deepEqual(Object.keys(handlers), ['tool_result']);

  // What it adds comes after the tool's own result, which stays as the tool gave it.
  const result = call(change);
  assert.deepEqual(Object.keys(result).sort(), ['content', 'structuredContent']);
  assert.deepEqual(result.content.slice(0, change.content.length), change.content);
  assert.ok(result.content.length > change.content.length);
  for (const block of result.content.slice(change.content.length)) {
    assert.equal(block.type, 'text');
    assert.ok(block.text.startsWith(SAID_BY), block.text);
  }
  // A failing command stays the tool's own failure, with its machine-readable result as it was.
  const failed = call(failing);
  assert.deepEqual(Object.keys(failed).sort(), ['content', 'structuredContent']);
  assert.equal(failed.structuredContent, failing.structuredContent);
  assert.deepEqual(failed.content.slice(0, failing.content.length), failing.content);

  // A call it cannot read, and a folder that is no checkout, leave the result alone, and nothing throws.
  for (const odd of [{}, { toolName: 'bash' }, { toolName: 'bash', input: null, content: null }, { toolName: 'edit', input: { path: 42 }, content: text('x') }, { toolName: 'write', input: { path: '\0', content: 7 }, content: text('x') }, { toolName: 'bash', input: { command: 'bun test' }, content: text('x'), structuredContent: 'not an object' }]) {
    assert.equal(call(odd), undefined, JSON.stringify(odd));
  }
  assert.equal(started(file, base).call(edit(CODE)), undefined);

  // The record's path is read once and taken out of the environment, so no command the run starts is told where it is.
  assert.ok(buildPulseExtension.endsWith('build-pulse-extension.mjs'));
  process.env[BUILD_PULSE_ENV] = file;
  t.after(() => { delete process.env[BUILD_PULSE_ENV]; });
  buildPulse({ on() {} });
  assert.equal(process.env[BUILD_PULSE_ENV], undefined);
});

test('the card file holds the arm and only what was observed', t => {
  const { home, checkout, file } = workspace(t, { arm: 'classic', speaks: false });
  const { call } = started(file, checkout);
  const blank = {
    seen: { filled: false, why: 'nothing-looked-at' },
    tested: { filled: false, why: 'no-check' },
    proved: { filled: false, why: 'nothing-governed' },
    felt: { filled: false, why: 'no-guide-run' },
    understood: { filled: false, why: 'no-spec' },
  };

  // What a run says about itself fills nothing, in a command or in the outcome it records.
  call(bash('echo "I looked at the page, ran every test and proved the model"', { output: 'I looked at the page, ran every test and proved the model' }));
  call(record(home, 'open'));
  assert.deepEqual(readPulseRecord(file).card, blank);

  // What it was seen to do fills the slot for it, and no other.
  put(checkout, '_specs/012-change/spec.md', '# Change the app\n');
  commitAll(checkout, 'the spec');
  call(read('_specs/012-change/spec.md'));
  call(bash(`API_TOKEN=sk-live-0123456789abcdefghij bun test ${TEST}`, { exit: 1, output: ' 0 pass\n 1 fail\nPRINTED-BY-THE-TEST' }));
  put(checkout, CODE, 'export const one = 2;\n');
  call(edit(CODE));
  commitAll(checkout, 'two');
  call(bash(`bun test ${TEST} --token abcdef0123456789`, GREEN));
  call(bash('curl -s -H "Authorization: Bearer abcdefghijklmnop" http://localhost:3000/health', { output: 'ok' }));
  call(record(home, 'branch'));

  const kept = readPulseRecord(file);
  assert.equal(kept.arm, 'classic');
  assert.equal(kept.run, RUN);
  assert.deepEqual(kept.item, { id: 'a1', kind: 'fix', title: 'Change the app' });
  assert.equal(kept.card.tested.filled, true);
  assert.match(kept.card.tested.red, /bun test test\/app\.test\.mjs$/);
  assert.match(kept.card.tested.green, /^bun test test\/app\.test\.mjs/);
  assert.equal(kept.card.seen.filled, true);
  assert.match(kept.card.seen.by, /localhost:3000\/health/);
  assert.deepEqual(kept.card.understood, { filled: true, spec: '_specs/012-change/spec.md', skills: [] });
  assert.deepEqual(kept.card.proved, blank.proved);
  assert.deepEqual(kept.card.felt, blank.felt);
  assert.equal(kept.measures.redThenGreen, true);
  assert.equal(kept.measures.finished, true);
  assert.equal(kept.state.outcome.state, 'branch');
  assert.equal(Number.isNaN(Date.parse(kept.updatedAt)), false);
  // The silent arm said nothing, so there is nothing it was followed on.
  assert.deepEqual(kept.signals, []);

  // Neither what a command printed, nor a secret in one, nor the words of the outcome are kept, in the card or the ledger.
  for (const where of [readFileSync(file, 'utf8'), readFileSync(evidencePath(home, 'api'), 'utf8')]) {
    assert.doesNotMatch(where, /PRINTED-BY-THE-TEST/);
    assert.doesNotMatch(where, /sk-live-0123456789abcdefghij|abcdef0123456789|abcdefghijklmnop/);
    assert.doesNotMatch(where, /Everything was seen, tested and proved/);
  }
});

test('a check the run made is written with its tree', t => {
  const { home, checkout, file } = workspace(t);
  const { call } = started(file, checkout);
  const check = `test:${TEST}`;

  // Nothing changed since the commit, so the commit's tree is what the test ran on.
  const tree = treeOf(checkout, 'HEAD');
  call(bash(`bun test ${TEST}`, RED));
  const failed = known(home, 'api', { tree, check });
  assert.equal(failed.outcome, 'failed');
  assert.deepEqual(failed.results.map(result => [result.source, result.tree, result.command, result.head]), [['run', tree, `bun test ${TEST}`, git(checkout, 'rev-parse', 'HEAD')]]);
  // A reader that lands or grades does not take it: it ran in the agent's own tree.
  assert.equal(known(home, 'api', { tree, check, clean: true }).outcome, 'unknown');

  // Changed, committed and run again from another folder: the new content has its own answer, and the old content keeps its failure.
  put(checkout, CODE, 'export const one = 1;\nexport const two = 2;\n');
  commitAll(checkout, 'two');
  const fixed = treeOf(checkout, 'HEAD');
  call(bash('cd test && bun test app.test.mjs', GREEN));
  assert.equal(known(home, 'api', { tree: fixed, check }).outcome, 'passed');
  assert.equal(known(home, 'api', { tree, check }).outcome, 'failed');

  // A whole run, a type check and a lint are named for what they are, and a folder's own suite for its folder.
  call(bash('bun test', { output: ' 9 pass\n 0 fail' }));
  call(bash('cd test && bun test', { output: ' 4 pass\n 0 fail' }));
  call(bash('bun run typecheck'));
  call(bash('bun run lint', { exit: 1, output: 'src/app.mjs: 1 error' }));
  assert.deepEqual(evidenceAt(home, 'api', fixed).map(result => `${result.check} ${result.outcome} ${result.source}`).sort(), [
    'suite:lint failed run',
    'suite:test passed run',
    'suite:test:test passed run',
    'suite:typecheck passed run',
    `${check} passed run`,
  ]);

  // What cannot be named or told is not written.
  const written = ledgerLines(home);
  call(bash(`bun test ${TEST} -t "one case"`, GREEN));
  call(bash(`bun test ${TEST}:3`, GREEN));
  call(bash(`bun test ${TEST} && bun run typecheck`, { exit: 1, output: ' 1 pass\n 0 fail\nsrc/app.mjs(1,1): error TS2304: Cannot find name' }));
  call(bash(`bun test ${TEST}`, { exit: 127, output: 'bun: command not found' }));
  call(bash('bun test test/missing.test.mjs', RED));
  call(bash(`bun test ${TEST} | tail -1`, { output: 'Done in 3s' }));
  call(bash(`cd ${tmpdir()} && bun test`, GREEN));
  call({ ...bash(`bun test ${TEST}`), structuredContent: undefined, isError: true, content: text('Command timed out after 120 seconds') });
  assert.equal(ledgerLines(home), written);

  // Several files in one run: a failure cannot be placed on one of them, and a pass speaks for each.
  put(checkout, 'test/other.test.mjs', "import '../src/app.mjs';\n");
  commitAll(checkout, 'other');
  call(bash(`bun test ${TEST} test/other.test.mjs`, RED));
  assert.equal(ledgerLines(home), written);
  call(bash(`bun test ${TEST} test/other.test.mjs`, { output: ' 2 pass\n 0 fail' }));
  assert.deepEqual(evidenceAt(home, 'api', treeOf(checkout, 'HEAD')).map(result => `${result.check} ${result.outcome}`), [`${check} passed`, 'test:test/other.test.mjs passed']);
});

test('a check is kept only for a checkout with nothing changed since its commit, and nothing is written into the repository', t => {
  const { home, checkout, file } = workspace(t);
  const { call } = started(file, checkout);
  const check = `test:${TEST}`;

  // A file changed and not committed: the content the test ran on has no tree, so nothing is kept, and none is made to find out.
  put(checkout, CODE, 'export const one = 2;\n');
  const changed = git(checkout, 'hash-object', CODE);
  call(bash(`bun test ${TEST}`, RED));
  assert.ok(readPulseRecord(file).state.facts.red, 'what the run was seen to do is still seen');
  assert.equal(existsSync(evidencePath(home, 'api')), false);
  assert.throws(() => git(checkout, 'cat-file', '-e', changed), 'no object was written for the changed file');

  // A new file nobody added yet is a change too.
  commitAll(checkout, 'two');
  put(checkout, 'test/new.test.mjs', "import '../src/app.mjs';\n");
  call(bash('bun test test/new.test.mjs', GREEN));
  call(bash(`bun test ${TEST}`, GREEN));
  assert.equal(existsSync(evidencePath(home, 'api')), false);

  // With nothing changed since the commit, the result is kept for the commit's tree.
  rmSync(join(checkout, 'test/new.test.mjs'));
  call(bash(`bun test ${TEST}`, GREEN));
  assert.deepEqual(known(home, 'api', { tree: treeOf(checkout, 'HEAD'), check }).results.map(result => [result.source, result.outcome, result.head]), [['run', 'passed', git(checkout, 'rev-parse', 'HEAD')]]);
});

test('a tool call costs a few git reads at most, however many other items are in flight', t => {
  const inflight = Array.from({ length: 30 }, (_, at) => ({ id: `o${at}`, title: `Other ${at}`, branch: `hobkin/o${at}` }));
  const { home, checkout, file } = workspace(t, { inflight });
  for (const { branch } of inflight) git(checkout, 'branch', branch, 'main');
  const seen = watchedGit(t);
  const { call } = started(file, checkout);

  const costs = [];
  for (const event of [edit(CODE), bash(`bun test ${TEST}`, RED), edit(CODE), bash('git commit -qm "S1: change"'), bash(`bun test ${TEST}`, GREEN), bash('git push -u origin hobkin/a1-change'), record(home, 'branch')]) {
    seen.forget();
    call(event);
    const calls = seen.calls();
    costs.push(calls.length);
    for (const line of calls) {
      // Only reads, and none that refreshes the index behind the run's back.
      assert.match(line, /^--no-optional-locks /, line);
      assert.doesNotMatch(line, / (?:add|write-tree|hash-object|update-index|commit-tree|update-ref|gc|repack)(?: |$)/, line);
    }
  }
  assert.ok(Math.max(...costs) <= 5, `git calls for each tool call: ${costs.join(', ')}`);
  // The check still counted, on the commit it ran on.
  assert.equal(known(home, 'api', { tree: treeOf(checkout, 'HEAD'), check: `test:${TEST}` }).outcome, 'passed');
});

test('a long command is read in about the time of a short one', t => {
  const { checkout, file } = workspace(t);
  const { call } = started(file, checkout);
  for (const word of ['a'.repeat(40000), '-'.repeat(40000), `--token=${'token'.repeat(8000)}`, `${'x '.repeat(500000)}`]) {
    const from = performance.now();
    call(bash(`bun test ${TEST} ${word}`, GREEN));
    const took = performance.now() - from;
    assert.ok(took < 300, `${word.slice(0, 12)}…: ${Math.round(took)} ms`);
  }
});

test('the silent arm is told nothing, and is measured and kept the same', t => {
  const run = more => {
    const { home, checkout, file } = workspace(t, more);
    const { call } = started(file, checkout);
    const results = [edit(CODE), bash(`bun test ${TEST}`, RED), edit(CODE), bash(`bun test ${TEST}`, GREEN), bash('git push -u origin hobkin/a1-change'), record(home, 'branch')].map(call);
    return { results, kept: readPulseRecord(file), known: known(home, 'api', { tree: treeOf(checkout, 'HEAD'), check: `test:${TEST}` }).outcome };
  };
  const speaking = run({});
  const silent = run({ arm: 'classic', speaks: false });

  assert.ok(speaking.results.filter(Boolean).length >= 4);
  assert.deepEqual(silent.results, [undefined, undefined, undefined, undefined, undefined, undefined]);
  assert.deepEqual(silent.kept.measures, speaking.kept.measures);
  assert.deepEqual(silent.kept.card, speaking.kept.card);
  assert.equal(silent.known, 'passed');
  assert.equal(speaking.known, 'passed');
  // Only the arm that speaks has lines to have been followed on.
  assert.deepEqual(silent.kept.signals, []);
  const followed = Object.fromEntries(speaking.kept.signals.map(line => [line.signal, line.followed]));
  assert.equal(followed.red, true);
  assert.equal(followed.know, false);
  assert.equal(followed.checks, false);
  assert.equal('followed' in speaking.kept.signals.find(line => line.signal === 'green-seen'), false);
});

test('a line is said once, with what hobkin saw in it', t => {
  const { checkout, file } = workspace(t);
  const { said } = started(file, checkout);

  // The first edit of code: the language as the project's files name it, its skill, and the two things not yet seen.
  const first = said(edit(CODE));
  assert.equal(first.length, 3);
  for (const line of first) assert.ok(line.startsWith(SAID_BY), line);
  assert.ok(first[0].includes('JavaScript on Bun 1.4.5') && first[0].includes('typescript-bun-engineer') && first[0].includes(CODE), first[0]);
  assert.ok(first.every(line => line.includes(CODE)));
  // None of them is said again.
  assert.deepEqual(said(edit(CODE)), []);
  assert.deepEqual(said(write('src/other.mjs', 'export const other = 1;\n')), []);

  // A push says where the suite's run is now read, with the command that reads it.
  const pushed = said(bash('git push -u origin hobkin/a1-change'));
  assert.equal(pushed.length, 1);
  assert.ok(pushed[0].includes(`${HOBKIN} work evidence api`), pushed[0]);
  assert.deepEqual(said(bash('git push')), []);
});

test('what was read before the edit is not asked for', t => {
  const { base, checkout, file } = workspace(t);
  const { said } = started(file, checkout);
  put(checkout, '_specs/012-change/spec.md', '# Change the app\n');

  // A skill is read by its tool or as its file, which is kept outside the repository.
  assert.deepEqual(said(loadSkill('typescript-bun-engineer')), []);
  assert.deepEqual(said(read(join(checkout, '_specs/012-change/spec.md'))), []);
  assert.deepEqual(said(bash(`bun test ${TEST}`, RED)).length, 1);
  assert.deepEqual(said(edit(CODE)), []);

  const other = workspace(t);
  const again = started(other.file, other.checkout);
  again.said(read(join(base, 'skills', 'typescript-bun-engineer', 'SKILL.md')));
  assert.equal(again.said(edit(CODE)).some(line => line.includes('typescript-bun-engineer')), false);
});

test('a file outside the repository is not the run\'s, and a failed edit is not an edit', t => {
  const { base, checkout, file } = workspace(t);
  const { call, said } = started(file, checkout);
  put(base, 'elsewhere/app.mjs', 'export const one = 1;\n');

  assert.equal(call(edit(join(base, 'elsewhere', 'app.mjs'))), undefined);
  assert.equal(call(edit('../elsewhere/app.mjs')), undefined);
  assert.equal(call(write(join(base, 'elsewhere', 'new.mjs'), 'export {};\n')), undefined);
  assert.equal(call({ ...edit(CODE), isError: true, content: text('Could not find the exact text.') }), undefined);
  assert.equal(readPulseRecord(file).state?.edits ?? 0, 0);

  // The same file by its whole path is the run's.
  assert.equal(said(edit(join(checkout, CODE))).length, 3);
  assert.equal(readPulseRecord(file).state.edits, 1);
});

test('a command that never started or never ended is not a check', t => {
  const { checkout, file } = workspace(t);
  const { call, said } = started(file, checkout);

  call(bash(`bun test ${TEST}`, { exit: 127, output: 'zsh: command not found: bun' }));
  call(bash(`bun test ${TEST}`, { exit: 126, output: 'permission denied' }));
  call({ ...bash(`bun test ${TEST}`), structuredContent: undefined, isError: true, content: text('Command timed out after 120 seconds') });
  const kept = readPulseRecord(file);
  assert.equal(kept.state?.checks ?? 0, 0);
  assert.equal(kept.state?.facts?.red, undefined);

  // The one that ran and failed is the red.
  assert.equal(said(bash(`bun test ${TEST}`, RED)).length, 1);
  assert.equal(readPulseRecord(file).state.checks, 1);
});

test('a failed line of several commands is not taken for a failing test', t => {
  const { checkout, file } = workspace(t);
  const { call } = started(file, checkout);

  // The test passed and the push after it failed: nothing was seen failing.
  call(bash(`bun test ${TEST} && git push`, { exit: 1, output: ' 1 pass\n 0 fail\nfatal: no upstream branch' }));
  assert.equal(readPulseRecord(file).state.facts.red, undefined);
  assert.equal(readPulseRecord(file).state.facts.pushed, undefined);
  // The test or the commit after it failed: the line's exit code cannot say which, so neither is taken for a failure.
  call(bash(`bun test ${TEST} && git commit -m "S1: change"`, RED));
  assert.equal(readPulseRecord(file).state.facts.red, undefined);
  // Two checks in a line that failed: which one cannot be told, so neither is red or green.
  const other = workspace(t);
  const two = started(other.file, other.checkout);
  two.call(bash(`bun run typecheck && bun test ${TEST}`, { exit: 1, output: 'error TS2304: Cannot find name\n 1 fail' }));
  assert.equal(readPulseRecord(other.file).state.facts.red, undefined);
  assert.equal(readPulseRecord(other.file).state.checks, 2);
});

test('a check is told by the exit code only as the last command of a line joined by && alone', t => {
  const { home, checkout, file } = workspace(t);
  const { call } = started(file, checkout);
  const tree = treeOf(checkout, 'HEAD');
  const kept = () => evidenceAt(home, 'api', tree).map(result => `${result.check} ${result.outcome}`).sort();
  const facts = () => readPulseRecord(file)?.state?.facts ?? {};

  // A failing test the line hides: it ended 0 for what came after the test, beside it or around it, or past what is read.
  for (const hidden of [
    `bun test ${TEST} || true`,
    `bun test ${TEST} -t "say \\"hi" || true`,
    `bun test ${TEST} -t "$(echo "adds")" || true`,
    `bun test ${TEST}; echo "exit=$?"`,
    `bun test ${TEST} 2>&1 | tail -5 && echo done`,
    `bun test ${TEST} &`,
    `bun test ${TEST}\necho done`,
    `echo start\nbun test ${TEST}`,
    '(cd test && bun test app.test.mjs)',
    'cd test; bun test app.test.mjs',
    `bun test ${TEST} ${' '.repeat(70 * 1024)}|| true`,
  ]) call(bash(hidden, { output: ' 0 pass\n 1 fail' }));
  assert.deepEqual(kept(), []);
  assert.deepEqual([facts().passed, facts().green, facts().red], [undefined, undefined, undefined]);
  // Nor is a failure placed on a test when another command before it may be what failed.
  call(bash(`bun install && bun test ${TEST}`, { exit: 1, output: 'error: lockfile had changes' }));
  assert.equal(facts().red, undefined);

  // Last, joined by && alone, after a cd and with its output sent to a file: the exit code is the test's own.
  call(bash('cd test && bun test app.test.mjs > /dev/null 2>&1', { exit: 1 }));
  assert.ok(facts().red);
  assert.deepEqual(kept(), [`test:${TEST} failed`]);
  call(bash(`bun run typecheck && bun test ${TEST}`, GREEN));
  assert.ok(facts().green);
  assert.deepEqual(kept(), [`test:${TEST} passed`]);

  // Only the test script itself is the whole suite. A script named for some of the tests, or of the lint, is not.
  call(bash('npm run test:unit', GREEN));
  call(bash('bun run lint:fix'));
  assert.deepEqual(kept(), [`test:${TEST} passed`]);
  for (const suite of ['npm test', 'bun run test', 'pnpm test', 'yarn test']) call(bash(suite, GREEN));
  assert.deepEqual(kept(), ['suite:test passed', `test:${TEST} passed`]);
});

test('a check piped into tail or tee alone tells the pulse what it printed, and is never kept', t => {
  const { home, checkout, file } = workspace(t);
  const { call } = started(file, checkout);
  const tree = treeOf(checkout, 'HEAD');
  const kept = () => evidenceAt(home, 'api', tree).map(result => `${result.check} ${result.outcome}`).sort();
  const facts = () => readPulseRecord(file)?.state?.facts ?? {};

  // A reader that can cut the summary off, or leave a line out, says nothing the pulse takes.
  for (const cut of [`bun test ${TEST} 2>&1 | head -5`, `bun test ${TEST} | grep pass`, `bun test ${TEST} | tail -5 | grep pass`]) call(bash(cut, { output: ' 1 pass\n 0 fail' }));
  assert.deepEqual([facts().passed, facts().green, facts().red], [undefined, undefined, undefined]);

  // The exit code is the reader's, and the end of what the test printed is there to read.
  call(bash(`bun test ${TEST} 2>&1 | tail -5`, { output: '(fail) app > adds\n 0 pass\n 1 fail\nRan 1 test across 1 file.' }));
  assert.ok(facts().red, 'the red it printed is seen');
  call(bash(`cd test && bun test app.test.mjs | tee ../test.log`, { output: ' 1 pass\n 0 fail\nRan 1 test across 1 file.' }));
  assert.ok(facts().green, 'and so is the green');
  assert.deepEqual(kept(), [], 'only an exit code that is the check\'s own is kept');
});

test('a governed file names its model, and the model is proved when its check counts', t => {
  const { checkout, file } = workspace(t);
  put(checkout, '_specs/tla/work/Lane.tla', '---- MODULE Lane ----\n\\* words: The lane.\n\\* models: src/lane.mjs, src/app.mjs\n====\n');
  put(checkout, 'src/lane.mjs', 'export const lane = 1;\n');
  commitAll(checkout, 'the lane');
  const { call, said } = started(file, checkout);

  const lines = said(edit('src/lane.mjs'));
  assert.ok(lines.some(line => line.includes('_specs/tla/work/Lane.tla') && line.includes('src/lane.mjs')), lines.join('\n'));
  assert.deepEqual(readPulseRecord(file).card.proved, { filled: false, why: 'model-not-checked', models: ['_specs/tla/work/Lane.tla'] });

  // A model written in this run governs what it names from then on.
  put(checkout, '_specs/tla/work/New.tla', '---- MODULE New ----\n\\* models: src/new.mjs\n====\n');
  call(write('_specs/tla/work/New.tla', '---- MODULE New ----\n\\* models: src/new.mjs\n====\n'));
  assert.equal(said(write('src/new.mjs', 'export const fresh = 1;\n')).some(line => line.includes('New.tla')), false);
  assert.deepEqual(readPulseRecord(file).card.proved.models, ['_specs/tla/work/Lane.tla', '_specs/tla/work/New.tla']);

  // A check that holds but does not count proves nothing yet. One that counts does, however the model was named.
  const proof = (spec, counts) => bash(`./node_modules/.bin/hobkin proof check ${spec} --head "$(git rev-parse HEAD)"`, { output: `{"outcome":"holds","counts":${counts},"result":"/tmp/result.json"}` });
  assert.deepEqual(said(proof('_specs/tla/work/Lane.tla', false)), []);
  assert.equal(said(proof(join(checkout, '_specs/tla/work/Lane.tla'), true)).length, 1);
  assert.deepEqual(said(proof('./_specs/tla/work/New.tla', true)).length, 1);
  assert.deepEqual(readPulseRecord(file).card.proved, { filled: true, models: ['_specs/tla/work/Lane.tla', '_specs/tla/work/New.tla'] });
  assert.equal(readPulseRecord(file).measures.modelChecked, true);
});

test('a state machine with no model, and another item in the same file, are each named', t => {
  const { checkout, file } = workspace(t, {
    machines: [{ name: 'Checkout flow', files: ['src/flow.mjs', 'src/lane.mjs'] }],
    inflight: [{ id: 'a1', title: 'Change the app', branch: 'hobkin/a1-change' }, { id: 'b2', title: 'Rename one', branch: 'hobkin/b2-rename' }, { id: 'c3', title: 'Gone', branch: 'hobkin/c3-gone' }],
  });
  put(checkout, '_specs/tla/work/Lane.tla', '---- MODULE Lane ----\n\\* models: src/lane.mjs\n====\n');
  put(checkout, 'src/flow.mjs', 'export const flow = 1;\n');
  put(checkout, 'src/lane.mjs', 'export const lane = 1;\n');
  commitAll(checkout, 'the flow');
  // Another item changed the app on a branch of its own, from the default branch.
  git(checkout, 'switch', '-q', 'main');
  git(checkout, 'switch', '-qc', 'hobkin/b2-rename');
  put(checkout, CODE, 'export const uno = 1;\n');
  commitAll(checkout, 'rename one');
  git(checkout, 'switch', '-q', 'hobkin/a1-change');
  const { said } = started(file, checkout);

  const flow = said(edit('src/flow.mjs'));
  assert.ok(flow.some(line => line.includes('Checkout flow') && line.includes('src/flow.mjs')), flow.join('\n'));
  // A machine's file that a model already names is the model's to speak for.
  const lane = said(edit('src/lane.mjs'));
  assert.equal(lane.some(line => line.includes('Checkout flow')), false);
  assert.ok(lane.some(line => line.includes('_specs/tla/work/Lane.tla')));
  // The other item is named once, by its id and title. This run's own branch is not another item, whatever it changed.
  const app = said(edit(CODE));
  assert.deepEqual(app.filter(line => line.includes('b2') && line.includes('Rename one')).length, 1);
  assert.equal([...flow, ...lane, ...app].some(line => line.includes('Change the app')), false);
  assert.deepEqual(said(edit(CODE)), []);
});

test('a commit is sized by what the branch changed outside its tests', t => {
  const { checkout, file } = workspace(t);
  const { said } = started(file, checkout);
  const lines = count => `${Array.from({ length: count }, (_, at) => `export const n${at} = ${at};`).join('\n')}\n`;

  // Made by a command and not by an edit the pulse saw, so only the branch itself can say how large it is.
  put(checkout, 'src/made.mjs', lines(SIZE_AT + 50));
  put(checkout, 'test/made.test.mjs', lines(400));
  commitAll(checkout, 'S1: made');
  const sized = said(bash('git commit -m "S1: made"', { output: '[hobkin/a1-change 1a2b3c4] S1: made' }));
  assert.equal(sized.length, 1);
  assert.ok(sized[0].includes(String(SIZE_AT + 50)) && sized[0].includes(`${HOBKIN} guide stack`), sized[0]);

  // A small change gets no such line.
  const small = workspace(t);
  put(small.checkout, 'src/made.mjs', lines(20));
  commitAll(small.checkout, 'S1: made');
  assert.deepEqual(started(small.file, small.checkout).said(bash('git commit -m "S1: made"')), []);
});

test('a run goes on from its record when its process starts again', t => {
  const { checkout, file } = workspace(t);
  assert.equal(started(file, checkout).said(edit(CODE)).length, 3);
  // A new process for the same run: what was said stays said, and what was counted stays counted.
  const again = started(file, checkout);
  assert.deepEqual(again.said(edit(CODE)), []);
  assert.equal(readPulseRecord(file).state.edits, 2);
  assert.equal(again.said(bash(`bun test ${TEST}`, RED)).length, 1);

  // Called as the director and the comparison call it, with a clock of their own.
  const pulse = openPulse(file, { now: () => Date.parse('2026-12-11T13:00:00Z') });
  assert.equal(pulse.result({ type: 'tool_result', toolCallId: 'x', ...edit(CODE) }, checkout), null);
  assert.equal(readPulseRecord(file).updatedAt, '2026-12-11T13:00:00.000Z');
});

test('the card is shown when the outcome is recorded, with each blank said', t => {
  const { home, checkout, file } = workspace(t);
  const { said } = started(file, checkout);
  said(edit(CODE));
  said(bash(`bun test ${TEST}`, RED));
  said(bash(`bun test ${TEST}`, GREEN));

  // An outcome that leaves work open shows no card. A finished one does: one line for each of the five, after its first.
  assert.deepEqual(said(record(home, 'open')), []);
  const card = said(record(home, 'branch'));
  assert.ok(card[0].startsWith(SAID_BY));
  assert.equal(card.length, 7);
  assert.equal(card.filter(line => line.includes(`bun test ${TEST}`)).length, 1);
});

test('every line the pulse can give has its words, and one with a word it cannot fill is not said', () => {
  const templates = signalTemplates();
  const kept = { commands: { evidence: 'hobkin work evidence api', howto: 'hobkin guide' } };
  const values = {
    know: { language: 'Ruby 3.4.1', skill: 'rails-engineer', path: 'app/models/user.rb' },
    spec: { path: 'src/a.mjs' },
    model: { path: 'src/a.mjs', model: '_specs/tla/work/A.tla' },
    machine: { path: 'src/a.mjs', machine: 'Checkout flow' },
    red: { path: 'src/a.mjs' },
    loop: { edits: 12 },
    whole: { path: 'src/a.mjs', item: 'Rename one', id: 'b2' },
    size: { lines: 260 },
    seen: { path: 'src/a.tsx' },
    checks: {},
    'red-seen': { command: 'bun test a' },
    'green-seen': { command: 'bun test a' },
    'model-counts': { model: '_specs/tla/work/A.tla' },
  };
  for (const [signal, given] of Object.entries(values)) {
    const [line, ...more] = renderLines([{ signal, values: given }], kept, templates);
    assert.deepEqual(more, [], signal);
    assert.ok(line?.startsWith(SAID_BY), signal);
    assert.doesNotMatch(line, /[{}]/, signal);
    for (const value of Object.values(given)) assert.ok(line.includes(String(value)), `${signal}: ${value}`);
    // Without one of its words, or without the command it names, the line is not said.
    for (const name of Object.keys(given)) assert.deepEqual(renderLines([{ signal, values: { ...given, [name]: undefined } }], kept, templates), [], `${signal} without ${name}`);
  }
  assert.deepEqual(renderLines([{ signal: 'checks', values: {} }], { commands: {} }, templates), []);
  assert.deepEqual(renderLines([{ signal: 'no-such-line', values: {} }], kept, templates), []);

  // The card, blank and full: its first line, one line for each of the five, and its last.
  const blank = { seen: { filled: false, why: 'nothing-looked-at' }, tested: { filled: false, why: 'no-check' }, proved: { filled: false, why: 'nothing-governed' }, felt: { filled: false, why: 'no-guide-run' }, understood: { filled: false, why: 'no-spec' } };
  const full = {
    seen: { filled: true, by: 'curl localhost:3000' },
    tested: { filled: true, red: 'bun test a', green: 'bun test a b' },
    proved: { filled: true, models: ['_specs/tla/work/A.tla', '_specs/tla/work/B.tla'] },
    felt: { filled: true },
    understood: { filled: true, spec: '_specs/012-change/spec.md', skills: ['rails-engineer', 'tla-plus'] },
  };
  const whys = [
    { ...blank, tested: { filled: false, why: 'no-red' } },
    { ...blank, tested: { filled: false, why: 'still-red', command: 'bun test a' } },
    { ...blank, tested: { filled: false, why: 'last-run-failed', command: 'bun test a' }, proved: { filled: false, why: 'model-not-checked', models: ['_specs/tla/work/A.tla'] } },
    // A spec that was on the branch before the run has no path of its own to name.
    { ...blank, understood: { filled: true, spec: null, skills: [] } },
  ];
  for (const card of [blank, full, ...whys]) {
    const [block, ...more] = renderLines([{ signal: 'card', values: { card } }], kept, templates);
    assert.deepEqual(more, []);
    assert.ok(block.startsWith(SAID_BY));
    assert.doesNotMatch(block, /[{}]|undefined|null/);
    assert.ok(block.split('\n').length >= 7, block);
  }
  const shown = renderLines([{ signal: 'card', values: { card: full } }], kept, templates)[0];
  for (const value of ['curl localhost:3000', 'bun test a b', '_specs/tla/work/B.tla', '_specs/012-change/spec.md', 'rails-engineer']) assert.ok(shown.includes(value), value);
});

test('the records of a home are read back for the comparison', t => {
  const { home, file } = workspace(t);
  assert.equal(file, join(home, 'work', 'api', 'pulse', `${RUN}.json`));
  assert.throws(() => pulseFile(home, 'api', '../../escape'));
  const earlier = { ...readPulseRecord(file), run: 'earlier', startedAt: '2026-12-01T09:00:00.000Z', arm: 'classic', speaks: false };
  writePulseRecord(pulseFile(home, 'api', 'earlier'), earlier);
  const elsewhere = { ...readPulseRecord(file), slug: 'web', run: 'web-run', startedAt: '2026-12-10T09:00:00.000Z' };
  assert.deepEqual(writePulseRecord(pulseFile(home, 'web', 'web-run'), elsewhere), elsewhere);
  // A file that does not parse is no record.
  writeFileSync(join(home, 'work', 'api', 'pulse', 'torn.json'), '{ "version": 1');
  assert.equal(readPulseRecord(join(home, 'work', 'api', 'pulse', 'torn.json')), null);
  assert.equal(readPulseRecord(join(home, 'work', 'api', 'pulse', 'none.json')), null);

  assert.deepEqual(pulseRecords(home).map(kept => kept.run), ['earlier', 'web-run', RUN]);
  assert.deepEqual(pulseRecords(home, { slug: 'api' }).map(kept => kept.run), ['earlier', RUN]);
  assert.deepEqual(pulseRecords(home, { since: Date.parse('2026-12-05T00:00:00Z') }).map(kept => kept.run), ['web-run', RUN]);
  assert.deepEqual(pulseRecords(home, { slug: 'none' }), []);
  assert.deepEqual(pulseRecords(join(home, 'no-such-home')), []);
});
