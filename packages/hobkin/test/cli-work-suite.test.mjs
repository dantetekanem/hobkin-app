import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { setChecks } from '../src/cli/work/build-settings.mjs';
import { evidenceAt, recordEvidence, treeOf } from '../src/cli/work/evidence.mjs';
import { paths } from '../src/cli/work/store.mjs';
import { changedChecks, checkSuites, suitesAt } from '../src/cli/work/suite.mjs';
import { git } from './helpers/work-fixture.mjs';
import { NOW, workspace } from './helpers/yolo-fixture.mjs';

const HOUR_MS = 3600000;
const BREAKS = 'throw Error("it does not");';

const manifest = (scripts, more = {}) => JSON.stringify({ name: 'app', type: 'module', packageManager: 'bun@1.4.5', scripts, ...more });
// Each file of a project says that it ran, in a file no run can reset. `project` writes that file's own path in place of this word: nothing in the
// environment a suite gets could tell it.
const RUNS = '{{runs}}';
const marks = name => `import { appendFileSync, readFileSync } from 'node:fs';\nappendFileSync('${RUNS}', '${name}\\n');\n`;
const testFile = (name, body = '', runner = 'bun:test') => (
  `${marks(name)}import { test } from '${runner}';\ntest('${name} works', async () => { ${body} });\n`
);
/** What fails the first time its file runs, and passes from then on. */
const onceMore = name => (
  `if (readFileSync('${RUNS}', 'utf8').split('\\n').filter(line => line === '${name}').length < 2) throw Error('not yet');`
);

// A test script that goes on for a while and then ends by itself, since no test in this file signals anything.
const LASTING = {
  'package.json': manifest({ test: 'sh lasts.sh' }),
  'lasts.sh': `echo start >> "${RUNS}"\nsleep 8\n`,
};

/** Puts these words into the environment Hobkin itself runs in, until the test ends. */
function startedWith(t, words) {
  const before = { ...process.env };
  t.after(() => {
    for (const name of Object.keys(words)) {
      if (name in before) process.env[name] = before[name];
      else delete process.env[name];
    }
  });
  Object.assign(process.env, words);
}

/** A project Hobkin works on, with these files on its default branch, and its suite as Hobkin runs it. */
function project(t, files) {
  const h = workspace(t);
  const repo = h.checkouts.api;
  const runs = join(h.base, 'runs.txt');
  writeFileSync(runs, '');

  const write = changes => {
    for (const [path, text] of Object.entries(changes)) {
      mkdirSync(dirname(join(repo, path)), { recursive: true });
      writeFileSync(join(repo, path), text.replaceAll(RUNS, runs));
    }
  };
  const save = changes => {
    write(changes);
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'Change');
    return git(repo, 'rev-parse', 'HEAD');
  };
  save({ '.gitignore': 'node_modules\n', ...files });

  const head = () => git(repo, 'rev-parse', 'HEAD');
  // What Hobkin would end is only written down. The real thing never runs here.
  const ended = [];
  const end = child => ended.push(child.pid);
  const check = options => checkSuites(h.root, { slug: 'api', repo, commit: head(), now: NOW, end, ...options });
  const ran = () => readFileSync(runs, 'utf8').split('\n').filter(Boolean);
  return { ...h, repo, runs, write, save, head, check, ran, ended, at: () => head().slice(0, 7) };
}

async function until(holds, most = 10000) {
  for (const end = Date.now() + most; Date.now() < end;) {
    if (holds()) return true;
    await new Promise(next => setTimeout(next, 20));
  }
  return holds();
}

test('a suite that passes says how many tests passed, and the same content is answered from then on with no run', async t => {
  const app = project(t, {
    'package.json': manifest({ test: 'bun test', typecheck: 'bun typecheck.mjs' }),
    'typecheck.mjs': marks('typecheck'),
    'test/one.test.js': testFile('one'),
    'test/two.test.js': `${testFile('two')}test.skip('later', () => {});\n`,
  });
  const commit = app.head();
  const tree = treeOf(app.repo, commit);

  const first = await app.check();

  assert.deepEqual({ ...first, suites: first.suites.map(({ durationMs, ...suite }) => suite) }, {
    outcome: 'passed',
    commit,
    tree,
    at: new Date(NOW).toISOString(),
    suites: [
      { check: 'suite:typecheck', command: 'bun run typecheck', outcome: 'passed', passed: null, failed: null, skipped: null, from: 'run' },
      { check: 'suite:test', command: 'bun run test', outcome: 'passed', passed: 2, failed: 0, skipped: 1, from: 'run' },
    ],
    failing: [],
    failingCount: 0,
    unsteady: [],
    why: null,
    line: `2 tests and the type check pass at ${app.at()}.`,
  });
  assert.deepEqual(app.ended, [], 'a normal exit never asks for cleanup');
  assert.ok(first.suites.every(({ durationMs }) => durationMs > 0));
  assert.deepEqual(app.ran().slice(0, 1), ['typecheck'], 'the type check is the quick one, so it goes first');
  assert.deepEqual(app.ran().toSorted(), ['one', 'two', 'typecheck']);
  assert.deepEqual(evidenceAt(app.root, 'api', tree).map(({ check, source, by, outcome, head, command }) => ({ check, source, by, outcome, head, command })), [
    { check: 'suite:test', source: 'lane', by: 'suite', outcome: 'passed', head: commit, command: 'bun run test' },
    { check: 'suite:typecheck', source: 'lane', by: 'suite', outcome: 'passed', head: commit, command: 'bun run typecheck' },
  ]);

  // Another commit of the very same content, months later: a pass stands for that content.
  git(app.repo, 'commit', '-q', '--allow-empty', '-m', 'Nothing changes');
  const second = await app.check({ now: NOW + 90 * 24 * HOUR_MS });
  assert.equal(second.outcome, 'passed');
  assert.equal(second.commit, app.head());
  assert.equal(second.line, `2 tests and the type check pass at ${app.at()}.`);
  assert.deepEqual(second.suites.map(({ from }) => from), ['ledger', 'ledger']);
  assert.equal(app.ran().length, 3, 'nothing ran again');
});

test('what runs is the first of test:ci:all, test:ci and test, then typecheck where there is one, as the commit has them', t => {
  const app = project(t, { 'package.json': manifest({ test: 'bun test', build: 'bun build.mjs' }) });
  const first = app.head();
  const second = app.save({ 'package.json': manifest({ test: 'bun test', 'test:ci': 'bun test --timeout 9000', typecheck: 'tsc' }) });
  const third = app.save({ 'package.json': manifest({ test: 'bun test', 'test:ci': 'bun test', 'test:ci:all': 'bun run test:ci', typecheck: 'tsc' }) });
  const suitesOf = commit => suitesAt(app.repo, commit);

  assert.deepEqual(suitesOf(first), { suites: [{ check: 'suite:test', script: 'test', command: 'bun run test' }], why: null });
  assert.deepEqual(suitesOf(second).suites, [
    { check: 'suite:typecheck', script: 'typecheck', command: 'bun run typecheck' },
    { check: 'suite:test', script: 'test:ci', command: 'bun run test:ci' },
  ]);
  assert.equal(suitesOf(third).suites[1].script, 'test:ci:all');

  // The package manager the project says, by its manifest, its lockfile or its engines, runs them.
  const plain = more => JSON.stringify({ scripts: { test: 'vitest run' }, ...more });
  const commandAt = files => suitesOf(app.save(files)).suites[0].command;
  assert.equal(commandAt({ 'package.json': plain({}) }), 'npm run test');
  assert.equal(commandAt({ 'package.json': plain({ engines: { node: '22', bun: '1.4.5' } }) }), 'bun run test');
  assert.equal(commandAt({ 'package.json': plain({ engines: { bun: '1.4.5' } }), 'yarn.lock': '' }), 'yarn run test');
  assert.equal(commandAt({ 'package.json': plain({ packageManager: 'pnpm@9.1.0' }) }), 'pnpm run test');
});

test('what a change makes of its project\'s checks is told: a script behind one or a settings file changed, or the checks taken away', t => {
  const scripts = { test: 'bun run test:unit && bun run test:app', 'test:unit': 'bun test unit', 'test:app': 'bun test app', build: 'bun build.mjs' };
  const app = project(t, { 'package.json': manifest(scripts), 'packages/app/tsconfig.json': '{}\n', 'app.txt': 'one\n' });
  const before = app.head();
  const saysOf = files => {
    git(app.repo, 'reset', '-q', '--hard', before);
    return changedChecks(app.repo, before, app.save(files));
  };
  const withScripts = more => ({ 'package.json': manifest({ ...scripts, ...more }) });
  const runsBy = what => `changes what its project's checks run by: ${what}`;

  // What a check calls by name, and what the package manager runs around it, is part of it.
  assert.equal(saysOf(withScripts({ 'test:unit': 'bun test unit/one.test.js' })), runsBy('the test script'));
  assert.equal(saysOf(withScripts({ pretest: 'rm -r app/test' })), runsBy('the test script'));
  assert.equal(saysOf(withScripts({ 'test:ci': 'bun test unit' })), runsBy('the test:ci script'));
  assert.equal(saysOf({ 'packages/app/tsconfig.json': '{"exclude":["app"]}\n' }), runsBy('packages/app/tsconfig.json'));
  assert.equal(saysOf({ Gemfile: 'source "https://rubygems.org"\n' }),
    'takes its project\'s checks away: There is a Gemfile beside package.json, so its scripts do not speak for the whole project.');

  // One it adds takes nothing away, and neither does a script no check runs by.
  for (const files of [withScripts({ typecheck: 'tsc' }), withScripts({ build: 'bun build2.mjs' }), { 'bunfig.toml': '' }, { 'app.txt': 'two\n' }]) {
    assert.equal(saysOf(files), null);
  }
  // A project Hobkin knows no checks of has none to lose.
  const plain = project(t, { 'tsconfig.json': '{}\n' });
  assert.equal(changedChecks(plain.repo, plain.head(), plain.save({ 'tsconfig.json': '{"strict":false}\n' })), null);
});

test('a project its package.json cannot speak for whole has no suite, says why, and runs nothing', async t => {
  const app = project(t, { 'app.txt': 'two\n' });
  const cases = [
    [{}, 'There is no package.json at its top, so Hobkin knows no tests to run.'],
    [{ 'package.json': manifest({ build: 'bun build.mjs' }) }, 'Its package.json has no script that runs tests.'],
    [{ 'package.json': manifest({ test: 'echo "Error: no test specified" && exit 1', typecheck: 'tsc' }) },
      'Its package.json has no script that runs tests.'],
    [{ 'package.json': manifest({ test: 'bun test' }), 'test/one.test.js': testFile('one'), Gemfile: 'source "https://rubygems.org"\n' },
      'There is a Gemfile beside package.json, so its scripts do not speak for the whole project.'],
  ];
  for (const [files, why] of cases) {
    const commit = Object.keys(files).length ? app.save(files) : app.head();
    assert.deepEqual(suitesAt(app.repo, commit), { suites: [], why });
    const { outcome, suites, line, why: said, failing } = await app.check();
    assert.deepEqual({ outcome, suites, line, said, failing }, { outcome: 'unknown', suites: [], line: why, said: why, failing: [] });
  }
  assert.deepEqual(app.ran(), []);
  assert.equal(existsSync(join(paths(app.root, 'api').trees, 'suite')), false, 'no checkout is made for a suite there is not');
});

test('a commit that cannot be read is no project without a suite: one is listed, and nothing is known of it', async t => {
  const app = project(t, { 'package.json': manifest({ test: 'bun test' }) });

  const gone = await app.check({ commit: 'f'.repeat(40) });
  assert.equal(gone.outcome, 'unknown');
  assert.deepEqual(gone.suites.map(({ check, outcome }) => [check, outcome]), [['suite:test', 'unknown']]);
  assert.equal(gone.line, 'Commit fffffff could not be read.');

  app.save({ 'package.json': '{ "scripts": ' });
  const broken = await app.check();
  assert.equal(broken.suites.length, 1);
  assert.equal(broken.line, `package.json could not be read at ${app.at()}.`);
});

test('a test that fails again alone fails the suite by its name, and is not tried again for a day', async t => {
  const app = project(t, {
    'package.json': manifest({ test: 'bun test' }),
    'test/fine.test.js': testFile('fine'),
    'test/broken.test.js': `${testFile('broken', BREAKS)}test('and never two', () => { ${BREAKS} });\ntest('one of three', () => {});\n`,
  });

  const failed = await app.check();

  assert.equal(failed.outcome, 'failed');
  assert.deepEqual(failed.failing, ['broken works', 'and never two']);
  assert.equal(failed.failingCount, 2);
  assert.equal(failed.line, `2 tests fail at ${app.at()}: broken works, and never two.`);
  assert.equal(failed.why, null);
  const { passed, failed: count, from } = failed.suites[0];
  assert.deepEqual({ passed, count, from }, { passed: 2, count: 2, from: 'run' });
  assert.deepEqual(app.ran().toSorted(), ['broken', 'broken', 'fine'], 'only the file that failed ran a second time');
  assert.equal(evidenceAt(app.root, 'api', failed.tree)[0].outcome, 'failed');

  const known = await app.check({ now: NOW + 23 * HOUR_MS });
  assert.deepEqual([known.outcome, known.line, known.failing, known.failingCount], ['failed', failed.line, failed.failing, 2]);
  assert.equal(known.suites[0].from, 'ledger');
  assert.equal(known.at, failed.at, 'it says when it was found');
  assert.equal(app.ran().length, 3);

  const later = await app.check({ now: NOW + 24 * HOUR_MS });
  assert.equal(later.suites[0].from, 'run', 'a day later the cause may be gone');
  assert.equal(app.ran().length, 6);
});

test('a type error fails the suite before a test runs, and says the first error', async t => {
  const errors = [
    "app.ts(4,8): error TS2540: Cannot assign to 'picks' because it is a read-only property.",
    "app.ts(9,1): error TS2304: Cannot find name 'pick'.",
  ];
  const app = project(t, {
    'package.json': manifest({ test: 'bun test', typecheck: 'bun typecheck.mjs' }),
    'typecheck.mjs': `console.log(${JSON.stringify(['Checked shared: no error in it.', ...errors].join('\n'))});\nprocess.exit(2);\n`,
    'test/one.test.js': testFile('one'),
  });

  const { outcome, failing, failingCount, line, suites } = await app.check();

  assert.equal(outcome, 'failed');
  assert.deepEqual(failing, errors);
  assert.equal(failingCount, 2);
  assert.equal(line, `The type check fails at ${app.at()}: ${errors[0]}`);
  assert.deepEqual(suites.map(({ check, outcome: ended }) => [check, ended]), [['suite:typecheck', 'failed']]);
  assert.deepEqual(app.ran(), []);
});

test('every summary of a chained run counts, not only the last one', async t => {
  const app = project(t, {
    'package.json': manifest({ test: 'bun test test/broken.test.js; bun test test/fine.test.js' }),
    'test/broken.test.js': testFile('broken', BREAKS),
    'test/fine.test.js': testFile('fine'),
  });

  const { outcome, line, suites } = await app.check();

  assert.equal(outcome, 'failed', 'the command itself ended well');
  assert.equal(line, `1 test fails at ${app.at()}: broken works.`);
  assert.equal(suites[0].passed, 1);
});

test('a file that fails once and passes alone is unsteady and does not fail the suite', async t => {
  const app = project(t, {
    'package.json': manifest({ test: 'bun test' }),
    'test/fine.test.js': testFile('fine'),
    'test/shaky.test.js': testFile('shaky', onceMore('shaky')),
  });

  const { outcome, line, unsteady, suites, failing } = await app.check();

  assert.equal(outcome, 'passed');
  assert.deepEqual(unsteady, ['test/shaky.test.js']);
  assert.deepEqual(failing, []);
  assert.deepEqual([suites[0].passed, suites[0].failed], [2, 0]);
  assert.equal(line, `2 tests pass at ${app.at()}, though test/shaky.test.js passed only when it ran again alone.`);
  assert.deepEqual(app.ran().toSorted(), ['fine', 'shaky', 'shaky'], 'Bun tries every file, so the rest had run');
  assert.deepEqual((await app.check()).unsteady, ['test/shaky.test.js'], 'and the ledger says so too');
});

test('what a failure kept from running runs before the suite passes', async t => {
  const files = {
    'test/shaky.test.js': testFile('shaky', onceMore('shaky')),
    'test/broken.test.js': testFile('broken', BREAKS),
    'test/fine.test.js': testFile('fine'),
  };
  const steps = { one: 'bun test test/shaky.test.js', two: 'bun test test/broken.test.js', three: 'bun test test/fine.test.js' };
  const run = async scripts => {
    const app = project(t, { 'package.json': manifest({ ...steps, ...scripts }), ...files });
    const { outcome, unsteady, failing, suites } = await app.check();
    return { outcome, unsteady, failing, passed: suites[0].passed, ran: app.ran() };
  };

  assert.deepEqual(await run({ test: 'bun run one && bun run two && bun run three' }), {
    outcome: 'failed', unsteady: ['test/shaky.test.js'], failing: ['broken works'], passed: 1, ran: ['shaky', 'shaky', 'broken', 'broken'],
  });
  assert.deepEqual(await run({ test: 'bun run one && bun run three' }), {
    outcome: 'passed', unsteady: ['test/shaky.test.js'], failing: [], passed: 2, ran: ['shaky', 'shaky', 'fine'],
  });
  // A script Hobkin cannot take step by step runs whole once more, and has to pass.
  assert.deepEqual(await run({ test: 'bun test test/shaky.test.js && bun test test/broken.test.js' }), {
    outcome: 'failed', unsteady: ['test/shaky.test.js'], failing: ['broken works'], passed: 1, ran: ['shaky', 'shaky', 'shaky', 'broken', 'broken'],
  });
  assert.deepEqual(await run({ test: 'bun test test/shaky.test.js && bun test test/fine.test.js' }), {
    outcome: 'passed', unsteady: ['test/shaky.test.js'], failing: [], passed: 2, ran: ['shaky', 'shaky', 'shaky', 'fine'],
  });
});

test('twenty failing files each get their second try, and more than that, or a failure of no known file, is a failure with none', async t => {
  const names = 'abcdefghijklmnopqrstu'.split('');
  const failingOnce = each => project(t, {
    'package.json': manifest({ test: 'bun test' }),
    ...Object.fromEntries(each.map(name => [`test/${name}.test.js`, testFile(name, onceMore(name))])),
  });
  const busy = await failingOnce(names.slice(1)).check();
  assert.deepEqual([busy.outcome, busy.unsteady.length], ['passed', 20]);

  const many = failingOnce(names);
  const failed = await many.check();
  assert.equal(failed.outcome, 'failed');
  assert.equal(failed.failing.length, 5);
  assert.equal(failed.failingCount, 21);
  assert.match(failed.line, /^21 tests fail at [0-9a-f]{7}: \w works, \w works, \w works, \w works, \w works and 16 more\.$/);
  assert.deepEqual(many.ran().toSorted(), names);

  const said = 'bun test v1.4.5 (a7733435c)\n\n 3 pass\n 1 fail\nRan 4 tests across 2 files. [3.00ms]';
  const untold = project(t, {
    'package.json': manifest({ test: 'bun says.mjs' }),
    'says.mjs': `${marks('says')}console.error(${JSON.stringify(said)});\nprocess.exit(1);\n`,
  });
  const { outcome, failing, failingCount, line } = await untold.check();
  assert.deepEqual({ outcome, failing, failingCount, line }, { outcome: 'failed', failing: [], failingCount: 1, line: `1 test fails at ${untold.at()}.` });
  assert.deepEqual(untold.ran(), ['says']);
});

test('a run a test starts and prints is that test\'s own business', async t => {
  const inner = '\nother.test.js:\nerror: no\n(fail) inner works [1.00ms]\n\n 0 pass\n 1 fail\nRan 1 test across 1 file. [1.00ms]';
  const prints = text => `console.error(${JSON.stringify(text)});`;
  const app = project(t, {
    'package.json': manifest({ test: 'bun test' }),
    'test/whole.test.js': testFile('whole', prints(`bun test v1.4.5 (a7733435c)\n${inner}`)),
    'test/tail.test.js': testFile('tail', `${prints(inner)} ${onceMore('tail')}`),
  });

  const { outcome, unsteady, suites } = await app.check();

  assert.equal(outcome, 'passed');
  assert.deepEqual(unsteady, ['test/tail.test.js']);
  assert.deepEqual([suites[0].passed, suites[0].failed], [2, 0]);
});

test('a run that counted no test, or ended before one was counted, is unknown', async t => {
  const app = project(t, {
    'package.json': manifest({ test: 'echo fine' }),
    'test/one.test.js': "import { test } from 'bun:test';\ntest.skip('later', () => {});\n",
  });
  const saying = async scripts => {
    app.save({ 'package.json': manifest(scripts) });
    const { outcome, endedWell, suites, why, line } = await app.check();
    assert.equal(line, why);
    return [outcome, suites[0].outcome, Boolean(endedWell), why];
  };

  assert.deepEqual(await saying({ test: 'echo done' }), ['unknown', 'unknown', true, 'The test script ended well but counted no test that passed.']);
  assert.deepEqual(await saying({ test: 'bun test' }), ['unknown', 'unknown', true, 'The test script ended well but counted no test that passed.']);
  assert.deepEqual(await saying({ test: 'echo "error: the build broke"; exit 1' }), [
    'unknown', 'unknown', false, 'The test script ended before its tests were counted: error: the build broke.',
  ]);
  // Bun's runner ends well when a test ends it, with the rest never run, and what comes after it counts for itself alone.
  app.save({
    'test/quits.test.js': "import { test } from 'bun:test';\ntest('quits', () => { process.exit(0); });\n",
    'test/fine.test.js': testFile('fine'),
  });
  assert.deepEqual(await saying({ test: 'bun test test/quits.test.js && bun test test/fine.test.js' }), [
    'unknown', 'unknown', false, 'The test script ended before its tests were counted.',
  ]);
  assert.deepEqual(evidenceAt(app.root, 'api', treeOf(app.repo)), [], 'nothing is kept of it');
});

test('a line that never ends costs no more than what is read of it, and what comes after it counts', async t => {
  const app = project(t, {
    'package.json': manifest({ test: 'bun dots.mjs && bun test' }),
    'dots.mjs': "const dots = '.'.repeat(4e6);\nfor (let times = 0; times < 100; times += 1) await Bun.write(Bun.stdout, dots);\nconsole.log();\n",
    'one.test.js': testFile('one'),
  });
  const { outcome, line } = await app.check({ limitMs: 15000 });
  assert.deepEqual([outcome, line], ['passed', `1 test passes at ${app.at()}.`]);
});

test('a command or a package that is not here is unknown, never a failure', async t => {
  const app = project(t, { 'package.json': manifest({ test: 'no-such-tool --run' }) });
  const missing = 'so Hobkin could not run the tests.';
  assert.deepEqual([(await app.check()).outcome, (await app.check()).why], ['unknown', `no-such-tool is not installed here, ${missing}`]);

  const pads = path => `import '${path}';\nimport { test } from 'bun:test';\ntest('pads', () => {});\n`;
  app.save({ 'package.json': manifest({ test: 'bun test' }), 'test/pad.test.js': pads('left-pad-nope/deep') });
  const { outcome, why } = await app.check();
  assert.deepEqual([outcome, why], ['unknown', `The package left-pad-nope is not installed here, ${missing}`]);

  // A file of the project's own that is not there is the commit's own mistake.
  app.save({ 'test/pad.test.js': pads('../src/pad.js') });
  const broken = await app.check();
  assert.deepEqual([broken.outcome, broken.failing], ['failed', ['test/pad.test.js']]);

  const says = "app.ts(1,8): error TS2307: Cannot find module 'left-pad-nope' or its corresponding type declarations.";
  app.save({
    'package.json': manifest({ test: 'bun test', typecheck: 'bun typecheck.mjs' }),
    'typecheck.mjs': `console.log(${JSON.stringify(says)});\nprocess.exit(2);\n`,
    'test/pad.test.js': testFile('pad'),
  });
  const typed = await app.check();
  assert.deepEqual([typed.outcome, typed.why], ['unknown', 'The package left-pad-nope is not installed here, so Hobkin could not run the type check.']);
  assert.deepEqual(typed.suites.map(suite => suite.outcome), ['unknown', 'passed'], 'the tests ran still, since a failure there would settle it');
});

test('a package manager that is not on this machine is told by its name, with nothing started', async t => {
  const app = project(t, { 'package.json': manifest({ test: 'vitest run' }, { packageManager: 'pnpm@9.1.0' }) });
  startedWith(t, { PATH: '/usr/bin:/bin' });

  const { why, suites } = await app.check();

  assert.equal(why, 'pnpm is not installed here, so Hobkin could not run the tests.');
  assert.deepEqual(suites.map(({ outcome, durationMs }) => [outcome, durationMs]), [['unknown', null]], 'what never started took no time');
});

test('installs made for another lockfile say nothing of the commit', async t => {
  const app = project(t, { 'package.json': manifest({ test: 'bun test' }), 'bun.lock': 'one\n', 'test/one.test.js': testFile('one') });
  app.write({ 'node_modules/dep/index.js': '', 'bun.lock': 'two\n' });

  const { outcome, why } = await app.check();

  assert.deepEqual([outcome, why], ['unknown', 'This commit needs other packages than the ones installed here.']);
  assert.deepEqual(app.ran(), []);

  app.write({ 'bun.lock': 'one\n' });
  assert.equal((await app.check()).outcome, 'passed');
});

test('a caller that already left starts and ends nothing', async t => {
  const app = project(t, { 'package.json': manifest({ test: 'bun test' }), 'test/one.test.js': testFile('one') });
  const result = await app.check({ signal: AbortSignal.abort() });
  assert.equal(result.outcome, 'unknown');
  assert.deepEqual(app.ran(), []);
  assert.deepEqual(app.ended, []);
});

test('a run out of time is ended, and is unknown', async t => {
  const app = project(t, LASTING);

  const { outcome, why } = await app.check({ limitMs: 3000 });

  assert.deepEqual([outcome, why], ['unknown', 'Hobkin stopped the tests after 3 seconds.']);
  assert.deepEqual(app.ran(), ['start']);
  assert.equal(app.ended.length, 1);
  assert.deepEqual(evidenceAt(app.root, 'api', treeOf(app.repo)), []);
});

test('a run the caller stops is ended the same way, and the next call runs again', async t => {
  const app = project(t, LASTING);
  const caller = new AbortController();

  const asked = app.check({ signal: caller.signal });
  assert.ok(await until(() => app.ran().length > 0));
  assert.deepEqual(app.ended, []);
  caller.abort();

  const { outcome, why } = await asked;
  assert.deepEqual([outcome, why], ['unknown', 'The run was stopped before the tests ended.']);
  assert.equal(app.ended.length, 1);

  app.save({ 'package.json': manifest({ test: 'bun test' }), 'test/one.test.js': testFile('one') });
  assert.equal((await app.check()).outcome, 'passed');
  assert.equal((await app.check({ signal: caller.signal })).outcome, 'passed', 'what is known needs no run to stop');
});

test('a run still going when its process ends is ended with it', async t => {
  const app = project(t, LASTING);
  const suite = fileURLToPath(new URL('../src/cli/work/suite.mjs', import.meta.url));
  const host = join(app.base, 'host.mjs');
  const asked = JSON.stringify({ slug: 'api', repo: app.repo, commit: app.head() });
  writeFileSync(host, [
    "import { appendFileSync, readFileSync } from 'node:fs';",
    `import { checkSuites } from ${JSON.stringify(suite)};`,
    `const runs = ${JSON.stringify(app.runs)};`,
    'const end = child => appendFileSync(runs, `ended ${child.pid}\\n`);',
    `checkSuites(${JSON.stringify(app.root)}, { ...${asked}, end });`,
    "setInterval(() => { if (readFileSync(runs, 'utf8').includes('start')) process.exit(0); }, 20);",
    '',
  ].join('\n'));

  execFileSync(process.execPath, [host], { env: process.env, timeout: 30000 });

  assert.equal(app.ran().filter(line => /^ended \d+$/.test(line)).length, 1);
});

test('a suite gets a home and a temp folder of its own, gone afterwards, and only the plain words of Hobkin\'s own environment', async t => {
  const says = [
    "import { writeFileSync } from 'node:fs';",
    "import { homedir, tmpdir } from 'node:os';",
    "import { test } from 'bun:test';",
    `test('says', () => writeFileSync('${RUNS}', JSON.stringify({ home: homedir(), temp: tmpdir(), env: process.env })));`,
    '',
  ].join('\n');
  const app = project(t, { 'package.json': manifest({ test: 'bun test' }), 'test/says.test.js': says });
  const theirs = {
    // What a stranger's tests must never hold: a key that spends money, a real database, the user's own SSH keys.
    MADE_UP_API_KEY: 'spends-money', DATABASE_URL: 'postgres://nowhere/app', SSH_AUTH_SOCK: '/nowhere/agent',
    // A name nobody knows, what Hobkin, a test runner, an agent and a package manager say of themselves, and a tool in the user's home.
    MADE_UP_WORD: 'word', HOBKIN_HOME: '/nowhere', NODE_TEST_CONTEXT: 'child-v8', NODE_ENV: 'production', CLAUDECODE: '1', XDG_CONFIG_HOME: '/nowhere',
    npm_config_prefix: '/nowhere', JAVA_HOME: join(homedir(), '.java'),
  };
  startedWith(t, { ...theirs, LC_TIME: 'fr_CA.UTF-8' });

  assert.equal((await app.check()).outcome, 'passed');

  const { home, temp, env } = JSON.parse(app.ran()[0]);
  // Bun gives a test a NODE_ENV and some of npm's words itself, so what counts is that none of them is the one above.
  for (const [name, value] of Object.entries(theirs)) assert.notEqual(env[name], value, name);
  assert.equal(env.LC_TIME, 'fr_CA.UTF-8');
  assert.ok(env.PATH.endsWith(process.env.PATH), 'the commands on the path stay');
  assert.equal(env.CI, '1');
  assert.notEqual(home, homedir());
  assert.deepEqual([env.HOME, env.TMPDIR], [home, temp]);
  assert.equal(existsSync(home), false);
  assert.equal(existsSync(temp), false);
});

test('a test can ask ps about its own processes, which a sandbox would not start', async t => {
  const asks = [
    "import { execFileSync } from 'node:child_process';",
    "import { expect, test } from 'bun:test';",
    "const own = String(process.pid);",
    "test('asks', () => expect(execFileSync('ps', ['-o', 'pid=', '-p', own], { encoding: 'utf8' }).trim()).toBe(own));",
    '',
  ].join('\n');
  const app = project(t, { 'package.json': manifest({ test: 'bun test' }), 'test/asks.test.js': asks });
  assert.equal((await app.check()).outcome, 'passed');
});

test('the project\'s own packages and commands run as the commit has them, and nothing is written into the user\'s installs', async t => {
  const says = word => `#!/usr/bin/env bun\nconsole.log('${word}');\n`;
  const asks = [
    marks('asks'),
    "import { execFileSync } from 'node:child_process';",
    "import { mkdirSync, writeFileSync } from 'node:fs';",
    "import { expect, test } from 'bun:test';",
    "import { word } from 'own';",
    "import { dep } from 'dep';",
    "test('asks', () => {",
    "  expect([execFileSync('say', { encoding: 'utf8' }).trim(), word, dep]).toEqual(['the commit', 'the commit', 'installed']);",
    "  mkdirSync('node_modules/.cache', { recursive: true });",
    "  writeFileSync('node_modules/.cache/mark', 'x');",
    '});',
    '',
  ].join('\n');
  const app = project(t, {
    'package.json': manifest({ test: 'bun test' }),
    'packages/own/package.json': JSON.stringify({ name: 'own', type: 'module', exports: './index.js', bin: { say: './say.mjs' } }),
    'packages/own/index.js': "export const word = 'the commit';\n",
    'packages/own/say.mjs': says('the commit'),
    'test/asks.test.js': asks,
  });
  chmodSync(join(app.repo, 'packages/own/say.mjs'), 0o755);
  git(app.repo, 'commit', '-qam', 'Runs');
  // The user's folder: its installs, its own package moved on and not committed, a tool's cache, and links left over from what is gone.
  app.write({
    'packages/own/index.js': "export const word = 'the folder';\n",
    'packages/own/say.mjs': says('the folder'),
    'node_modules/dep/package.json': JSON.stringify({ name: 'dep', type: 'module', exports: './index.js' }),
    'node_modules/dep/index.js': "export const dep = 'installed';\n",
    'node_modules/.cache/theirs': 'x',
    'node_modules/.bin/.keep': '',
  });
  const link = (to, at) => symlinkSync(to, join(app.repo, 'node_modules', at));
  link('../packages/own', 'own');
  link('../own/say.mjs', '.bin/say');
  link('../gone/cli.mjs', '.bin/gone');
  link('../packages/gone', 'gone');

  const { outcome, line } = await app.check();

  assert.equal(outcome, 'passed', line);
  assert.deepEqual(readdirSync(join(app.repo, 'node_modules/.cache')), ['theirs']);
});

test('where checks run once, another clean checkout\'s result answers, and with again only Hobkin\'s own does', async t => {
  const files = { 'package.json': manifest({ test: 'bun test' }), 'test/one.test.js': testFile('one') };
  const known = async (mode, outcome, now = NOW) => {
    const app = project(t, files);
    setChecks(app.root, mode);
    recordEvidence(app.root, 'api', { check: 'suite:test', tree: treeOf(app.repo), outcome, source: 'pool', by: 'studio' }, NOW);
    const said = await app.check({ now });
    return { app, said, facts: [said.outcome, said.suites[0].from, app.ran()] };
  };

  const once = await known('once', 'passed');
  assert.deepEqual(once.facts, ['passed', 'ledger', []]);
  assert.equal(once.said.line, `The tests pass at ${once.app.at()}.`, 'that result came with no count');
  assert.equal(once.said.suites[0].passed, null);
  const failed = await known('once', 'failed');
  assert.deepEqual(failed.facts, ['failed', 'ledger', []]);
  assert.equal(failed.said.line, `The tests fail at ${failed.app.at()}.`);
  assert.deepEqual((await known('once', 'failed', NOW + 24 * HOUR_MS)).facts.slice(1), ['run', ['one']], 'a failure answers for a day');
  assert.deepEqual((await known('again', 'passed')).facts, ['passed', 'run', ['one']]);

  // A check an agent ran in its own folder is no clean checkout's word.
  const own = project(t, files);
  setChecks(own.root, 'once');
  recordEvidence(own.root, 'api', { check: 'suite:test', tree: treeOf(own.repo), outcome: 'passed', source: 'run' }, NOW);
  assert.equal((await own.check()).suites[0].from, 'run');
});

test('one suite runs at a time, and callers that ask for the same commit share its run', async t => {
  const lasts = `await new Promise(next => setTimeout(next, 300)); appendFileSync('${RUNS}', 'end\\n');`;
  const app = project(t, { 'package.json': manifest({ test: 'bun test' }), 'test/slow.test.js': testFile('start', lasts) });
  const older = app.head();
  app.save({ 'app.txt': 'two\n' });
  const leaves = new AbortController();

  const asked = [app.check(), app.check(), app.check({ signal: leaves.signal }), app.check({ commit: older })];
  assert.ok(await until(() => app.ran().length > 0));
  leaves.abort();

  const [first, second, left, other] = await Promise.all(asked);
  assert.deepEqual(app.ran(), ['start', 'end', 'start', 'end'], 'two commits, one after the other');
  assert.deepEqual(second, first);
  assert.equal(first.outcome, 'passed');
  assert.equal(other.commit, older);
  assert.equal(other.outcome, 'passed');
  assert.equal(left.outcome, 'unknown', 'a caller that leaves knows nothing, and stops nobody else\'s run');
});

test('Node\'s own runner is read by its summary and tries a failed file alone', async t => {
  const node = files => project(t, { 'package.json': manifest({ test: 'node --test' }, { packageManager: 'npm@10.0.0' }), ...files });
  const shaky = node({
    'test/fine.test.mjs': testFile('fine', '', 'node:test'),
    'test/shaky.test.mjs': testFile('shaky', onceMore('shaky'), 'node:test'),
  });
  const passed = await shaky.check();
  assert.equal(passed.line, `2 tests pass at ${shaky.at()}, though test/shaky.test.mjs passed only when it ran again alone.`);
  assert.equal(passed.suites[0].command, 'npm run test');

  const broken = node({
    'test/broken.test.mjs': [
      "import { describe, test } from 'node:test';",
      `describe('a group', () => { test('breaks', () => { ${BREAKS} }); });`,
      // Node counts this one as failed too, only for the one in it, and says so nowhere.
      `test('outer', async t => { await t.test('inner breaks', () => { ${BREAKS} }); });`,
      "test('fine', () => {});",
      '',
    ].join('\n'),
  });
  const failed = await broken.check();
  assert.deepEqual([failed.outcome, failed.failing, failed.failingCount], ['failed', ['breaks', 'inner breaks'], 2]);
  assert.deepEqual([failed.suites[0].passed, failed.suites[0].failed], [1, 2]);
});

test('Vitest and Jest are read by their closing lines, colours and all', async t => {
  const colour = (code, text) => `\u001b[${code}m${text}\u001b[39m`;
  const vitest = {
    fails: [
      '\n RUN  v4.1.10 /tree\n', ' ✓ test/b.test.js (1 test) 1ms', ' ❯ test/a.test.js (3 tests | 1 failed | 1 skipped) 4ms',
      `${colour(31, ' FAIL ')} test/a.test.js > group > a adds`, 'AssertionError: expected 1 to be 2', '',
      `${colour(2, ' Test Files ')} ${colour(31, '1 failed')}${colour(2, ' | ')}${colour(32, '1 passed')}${colour(90, ' (2)')}`,
      `${colour(2, '      Tests ')} ${colour(31, '1 failed')}${colour(2, ' | ')}${colour(32, '2 passed')}${colour(2, ' | ')}`
        + `${colour(33, '1 skipped')}${colour(90, ' (4)')}`,
      '   Duration  140ms', '',
    ],
    alone: [' Test Files  1 passed (1)', '      Tests  2 passed | 1 skipped (3)', '   Duration  90ms'],
    whole: [' Test Files  2 passed (2)', '      Tests  3 passed | 1 skipped (4)', '   Duration  90ms'],
  };
  const jest = {
    fails: [
      'PASS src/b.test.js', 'FAIL src/a.test.js', '  group', '    ✕ adds (3 ms)', '', '  ● group › adds', '', '    expect(received).toBe(expected)', '',
      'Test Suites: 1 failed, 1 passed, 2 total', 'Tests:       1 failed, 1 skipped, 2 passed, 4 total', 'Snapshots:   0 total', 'Time:        0.4 s',
    ],
  };
  // Stands in for the runner: the whole suite fails the first time it runs, or every time, and its file alone does what is asked.
  const runner = said => [
    '#!/usr/bin/env bun',
    marks('ran'),
    `const said = ${JSON.stringify(said)};`,
    "const alone = process.argv.slice(2).some(word => word.endsWith('a.test.js'));",
    `const first = readFileSync('${RUNS}', 'utf8').split('\\n').filter(line => line === 'ran').length === 1;`,
    "const how = alone ? said.alone ?? said.fails : first ? said.fails : said.whole ?? said.fails;",
    "console.log(how.join('\\n'));",
    'process.exit(how === said.fails ? 1 : 0);',
    '',
  ].join('\n');
  const withRunner = (name, script, said) => {
    const app = project(t, { 'package.json': manifest({ test: script }), 'test/a.test.js': '', 'src/a.test.js': '' });
    app.write({ [`node_modules/.bin/${name}`]: runner(said) });
    chmodSync(join(app.repo, 'node_modules/.bin', name), 0o755);
    return app;
  };

  const shaky = withRunner('vitest', 'vitest run', vitest);
  const passed = await shaky.check();
  assert.equal(passed.line, `3 tests pass at ${shaky.at()}, though test/a.test.js passed only when it ran again alone.`);
  assert.equal(passed.suites[0].skipped, 1);
  assert.equal(shaky.ran().length, 3, 'whole, alone, and whole once more, since Vitest can be told to stop at a failure');

  const failed = await withRunner('jest', 'jest', jest).check();
  assert.deepEqual([failed.outcome, failed.failing, failed.failingCount, failed.suites[0].passed], ['failed', ['group › adds'], 1, 2]);
});
