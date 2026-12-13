import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkOutcome, commandFacts, fileKind, languageLabel, languageOf, modelsIndex, skillFor, skillRead, versionsFor } from '../src/cli/work/build-facts.mjs';

const SKILLS = ['tla-plus', 'hegel', 'copywriting', 'react-engineer', 'rust-engineer', 'swift-ios-engineer', 'typescript-bun-engineer', 'web-platform-html-css'];

test('a file\'s language comes from its ending, and prose and data have none', () => {
  assert.equal(languageOf('packages/hobkin/src/cli/work/store.mjs'), 'javascript');
  assert.equal(languageOf('host/src/review/seat.ts'), 'typescript');
  assert.equal(languageOf('client/src/Home.tsx'), 'tsx');
  assert.equal(languageOf('app/models/user.rb'), 'ruby');
  assert.equal(languageOf('Gemfile'), 'ruby');
  assert.equal(languageOf('src-tauri/src/main.rs'), 'rust');
  assert.equal(languageOf('_specs/tla/work/ProofLane.tla'), 'tla');
  assert.equal(languageOf('Sources/App/View.swift'), 'swift');
  assert.equal(languageOf('cmd/main.go'), 'go');
  assert.equal(languageOf('tools/run.py'), 'python');
  assert.equal(languageOf('client/src/app.css'), 'css');
  for (const path of ['README.md', 'package.json', 'bun.lock', '.github/workflows/ci.yml', 'logo.png', '_specs/097-build-pulse/spec.md']) assert.equal(languageOf(path), null, path);
});

test('a file is a spec, a model, a test, code, or something else', () => {
  assert.equal(fileKind('_specs/097-build-pulse/spec.md'), 'spec');
  assert.equal(fileKind('_specs/097-build-pulse/notes.md'), 'spec');
  assert.equal(fileKind('_specs/tla/work/BuildPulse.tla'), 'model');
  assert.equal(fileKind('_specs/tla/work/BuildPulse.cfg'), 'model');
  assert.equal(fileKind('packages/hobkin/test/cli-build-pulse.test.mjs'), 'test');
  assert.equal(fileKind('test/models/user_test.rb'), 'test');
  assert.equal(fileKind('spec/models/user_spec.rb'), 'test');
  assert.equal(fileKind('pkg/store/store_test.go'), 'test');
  assert.equal(fileKind('tests/test_store.py'), 'test');
  assert.equal(fileKind('client/src/__tests__/Home.tsx'), 'test');
  assert.equal(fileKind('packages/hobkin/src/cli/work/store.mjs'), 'code');
  assert.equal(fileKind('client/src/Home.tsx'), 'code');
  assert.equal(fileKind('packages/hobkin/src/prompts/work-do.md'), 'other');
  assert.equal(fileKind('package.json'), 'other');
  // A test helper is still test code, and a README inside a test folder is not.
  assert.equal(fileKind('packages/hobkin/test/helpers/work-fixture.mjs'), 'test');
  assert.equal(fileKind('packages/hobkin/test/README.md'), 'other');
});

test('versions come from the project\'s own files, the nearest first', () => {
  const files = {
    'package.json': JSON.stringify({ packageManager: 'bun@1.4.5', devDependencies: { typescript: '7.0.2' } }),
    'client/package.json': JSON.stringify({ dependencies: { react: '^19.2.0' }, devDependencies: { typescript: '~6.1.0' } }),
    '.tool-versions': 'ruby 3.4.1\nnodejs 24.1.0\n',
    'Gemfile.lock': 'GEM\n  specs:\n    rails (8.0.1)\n      actioncable (= 8.0.1)\n\nRUBY VERSION\n   ruby 3.4.1p0\n',
    'src-tauri/Cargo.toml': '[package]\nname = "app"\nedition = "2024"\nrust-version = "1.91"\n',
    'go.mod': 'module example.com/x\n\ngo 1.25.1\n',
    'Package.swift': '// swift-tools-version: 6.2\nimport PackageDescription\n',
    'pyproject.toml': '[project]\nrequires-python = ">=3.13"\n',
  };
  const read = path => files[path] ?? null;
  assert.equal(languageLabel('typescript', versionsFor('host/src/review/seat.ts', read)), 'TypeScript 7.0.2 on Bun 1.4.5');
  // The nearer package.json names its own TypeScript and React; the runtime still comes from the root.
  assert.equal(languageLabel('tsx', versionsFor('client/src/Home.tsx', read)), 'TypeScript 6.1.0 with React 19.2.0 on Bun 1.4.5');
  assert.equal(languageLabel('javascript', versionsFor('packages/hobkin/src/cli/main.mjs', read)), 'JavaScript on Bun 1.4.5');
  assert.equal(languageLabel('ruby', versionsFor('app/models/user.rb', read)), 'Ruby 3.4.1 with Rails 8.0.1');
  assert.equal(languageLabel('rust', versionsFor('src-tauri/src/main.rs', read)), 'Rust 1.91, edition 2024');
  assert.equal(languageLabel('go', versionsFor('cmd/main.go', read)), 'Go 1.25.1');
  assert.equal(languageLabel('swift', versionsFor('Sources/App/View.swift', read)), 'Swift 6.2');
  assert.equal(languageLabel('python', versionsFor('tools/run.py', read)), 'Python 3.13 or later');
  assert.equal(languageLabel('tla', versionsFor('_specs/tla/A.tla', read)), 'TLA+');
  // A project that names no version gets the language alone, never a guess.
  assert.equal(languageLabel('typescript', versionsFor('a.ts', () => null)), 'TypeScript');
  assert.equal(languageLabel('ruby', versionsFor('a.rb', () => { throw Error('unreadable'); })), 'Ruby');
});

test('a skill is named only from the skills the run can load', () => {
  assert.equal(skillFor('typescript', SKILLS), 'typescript-bun-engineer');
  assert.equal(skillFor('javascript', SKILLS), 'typescript-bun-engineer');
  assert.equal(skillFor('tsx', SKILLS), 'react-engineer');
  assert.equal(skillFor('tsx', SKILLS.filter(name => name !== 'react-engineer')), 'typescript-bun-engineer');
  assert.equal(skillFor('rust', SKILLS), 'rust-engineer');
  assert.equal(skillFor('swift', SKILLS), 'swift-ios-engineer');
  assert.equal(skillFor('tla', SKILLS), 'tla-plus');
  assert.equal(skillFor('css', SKILLS), 'web-platform-html-css');
  assert.equal(skillFor('ruby', SKILLS), null);
  assert.equal(skillFor('go', ['django-engineer', 'go-engineer']), 'go-engineer');
  assert.equal(skillFor('go', ['django-engineer']), null);
  assert.equal(skillFor('typescript', []), null);
  // A Node skill covers JavaScript after the language's own words, so a Bun project still gets its own skill named.
  assert.equal(skillFor('javascript', ['node-vanilla-web']), 'node-vanilla-web');
  assert.equal(skillFor('javascript', [...SKILLS, 'node-vanilla-web']), 'typescript-bun-engineer');
  assert.equal(skillFor('typescript', ['node-vanilla-web']), null);
});

test('a skill the run already read for the language is the one named', () => {
  assert.equal(skillFor('javascript', [...SKILLS, 'node-vanilla-web'], ['eli5', 'node-vanilla-web']), 'node-vanilla-web');
  assert.equal(skillFor('tsx', SKILLS, ['typescript-bun-engineer']), 'typescript-bun-engineer');
  assert.equal(skillFor('tsx', SKILLS, ['rust-engineer']), 'react-engineer');
});

test('reading a skill by its tool or its file is the same fact', () => {
  assert.equal(skillRead({ tool: 'load_skill', input: { name: 'typescript-bun-engineer' } }), 'typescript-bun-engineer');
  assert.equal(skillRead({ tool: 'load_skill', input: { name: '/Users/x/.hobkin/skills/rust-engineer/SKILL.md' } }), 'rust-engineer');
  assert.equal(skillRead({ tool: 'read', input: { path: '/Users/x/.hobkin/skills/rust-engineer/SKILL.md' } }), 'rust-engineer');
  assert.equal(skillRead({ tool: 'read', input: { path: 'packages/hobkin/src/skills/tla-plus/proofs.md' } }), null);
  assert.equal(skillRead({ tool: 'read', input: { path: 'README.md' } }), null);
  assert.equal(skillRead({ tool: 'bash', input: { command: 'cat x/SKILL.md' } }), null);
});

test('a command is read for the checks it ran, the commit, the look and the record', () => {
  const kinds = command => commandFacts(command).map(fact => fact.kind);
  assert.deepEqual(kinds('bun test test/cli-work-evidence.test.mjs'), ['test']);
  assert.deepEqual(kinds('cd packages/hobkin && bun test --timeout 30000 test/a.test.mjs 2>&1 | tail -5'), ['test']);
  assert.deepEqual(kinds('bun run test'), ['test']);
  assert.deepEqual(kinds('bin/rails test test/models/user_test.rb'), ['test']);
  assert.deepEqual(kinds('bundle exec rspec spec/models'), ['test']);
  assert.deepEqual(kinds('cargo test -p core'), ['test']);
  assert.deepEqual(kinds('go test ./...'), ['test']);
  assert.deepEqual(kinds('python -m pytest tests/'), ['test']);
  assert.deepEqual(kinds('swift test'), ['test']);
  assert.deepEqual(kinds('bun run typecheck'), ['typecheck']);
  assert.deepEqual(kinds('npx tsc --noEmit'), ['typecheck']);
  assert.deepEqual(kinds('cargo clippy -- -D warnings'), ['typecheck']);
  assert.deepEqual(kinds('bundle exec rubocop app'), ['lint']);
  assert.deepEqual(kinds('bun run lint && bun run typecheck && bun test'), ['lint', 'typecheck', 'test']);
  assert.deepEqual(kinds('git add -A && git commit -m "S2: the pulse"'), ['commit']);
  assert.deepEqual(kinds('git -C /tmp/x commit -qm one'), ['commit']);
  assert.deepEqual(kinds('git push -u origin hobkin/abc'), ['push']);
  assert.deepEqual(kinds('gh pr create --fill'), ['push']);
  assert.deepEqual(kinds('bun run dev'), ['look']);
  assert.deepEqual(kinds('curl -s http://localhost:3000/health'), ['look']);
  assert.deepEqual(kinds('xcrun simctl io booted screenshot /tmp/a.png'), ['look']);
  // Words inside another word, a path or a message are no command.
  assert.deepEqual(kinds('ls test && cat latest.txt'), []);
  assert.deepEqual(kinds('echo "run bun test later"'), []);
  assert.deepEqual(kinds('grep -rn "cargo test" docs'), []);
  assert.deepEqual(kinds('git log --oneline -3'), []);
  assert.deepEqual(kinds(''), []);

  // A whole suite names no file, folder or filter. One file is its own check.
  assert.deepEqual(commandFacts('bun test'), [{ kind: 'test', whole: true, files: [] }]);
  assert.deepEqual(commandFacts('bun run test'), [{ kind: 'test', whole: true, files: [] }]);
  assert.deepEqual(commandFacts('bun test test/a.test.mjs test/b.test.mjs'), [{ kind: 'test', whole: false, files: ['test/a.test.mjs', 'test/b.test.mjs'] }]);
  assert.deepEqual(commandFacts('bin/rails test'), [{ kind: 'test', whole: true, files: [] }]);
  // Some of a file is not the file: a line of it, or the tests a name picks, is said to be filtered.
  assert.deepEqual(commandFacts('bin/rails test test/models/user_test.rb:14'), [{ kind: 'test', whole: false, files: ['test/models/user_test.rb'], filtered: true }]);
  assert.deepEqual(commandFacts('bun test -t "one case"'), [{ kind: 'test', whole: false, files: [], filtered: true }]);
  assert.deepEqual(commandFacts('bun test test/a.test.mjs -t "one case"'), [{ kind: 'test', whole: false, files: ['test/a.test.mjs'], filtered: true }]);
  assert.deepEqual(commandFacts('bun test test/a.test.mjs --test-name-pattern=one'), [{ kind: 'test', whole: false, files: ['test/a.test.mjs'], filtered: true }]);

  // hobkin's own commands, as the request gives them: a model check, the outcome, a look, a run of the guide, a read of what is known.
  const hobkin = '\'/Applications/hobkin.app/bun\' \'/x/main.mjs\'';
  assert.deepEqual(commandFacts(`${hobkin} proof check _specs/tla/work/BuildPulse.tla --head abc123 --home '/h'`), [{ kind: 'model', spec: '_specs/tla/work/BuildPulse.tla' }]);
  assert.deepEqual(commandFacts(`${hobkin} work item api --home '/h' <<'JSON'\n{"id":"ab12cd","state":"pr","proof":"..."}\nJSON`), [{ kind: 'record', state: 'pr' }]);
  assert.deepEqual(commandFacts(`echo '{"id":"ab12cd","state": "branch"}' | ${hobkin} work item api --home '/h'`), [{ kind: 'record', state: 'branch' }]);
  assert.deepEqual(commandFacts(`${hobkin} work item api --home '/h' <<'JSON'\n{"id":"ab12cd","state":"open","lastError":"blocked"}\nJSON`), [{ kind: 'record', state: 'open' }]);
  assert.deepEqual(commandFacts(`${hobkin} work try api ab12cd --home '/h'`), [{ kind: 'look' }]);
  assert.deepEqual(commandFacts(`echo '{"worked":true,"reached":"the page","item":"ab12cd"}' | ${hobkin} work guide api run --home '/h'`), [{ kind: 'guide', worked: true }]);
  assert.deepEqual(commandFacts(`echo '{"worked": false,"note":"no port"}' | ${hobkin} work guide api run --home '/h'`), [{ kind: 'guide', worked: false }]);
  assert.deepEqual(commandFacts(`${hobkin} work guide api --home '/h'`), []);
  assert.deepEqual(commandFacts(`${hobkin} work evidence api HEAD --home '/h'`), [{ kind: 'evidence' }]);
});

test('each model names the files it governs', () => {
  const index = modelsIndex([
    { path: '_specs/tla/work/ProofLane.tla', text: '---- MODULE ProofLane ----\n\\* models: packages/hobkin/src/cli/work/proof-lane.mjs, packages/hobkin/src/cli/work/controls.mjs\n====\n' },
    { path: '_specs/tla/work/StackLanding.tla', text: '\\* models: packages/hobkin/src/cli/work/controls.mjs\n' },
    { path: '_specs/tla/Empty.tla', text: '---- MODULE Empty ----\n====\n' },
  ]);
  assert.deepEqual(index['packages/hobkin/src/cli/work/proof-lane.mjs'], ['_specs/tla/work/ProofLane.tla']);
  assert.deepEqual(index['packages/hobkin/src/cli/work/controls.mjs'], ['_specs/tla/work/ProofLane.tla', '_specs/tla/work/StackLanding.tla']);
  assert.equal(index['packages/hobkin/src/cli/work/store.mjs'], undefined);
});

test('a check that was piped on is read from what it printed, not from the pipe\'s exit code', () => {
  assert.deepEqual(commandFacts('bun test test/a.test.mjs 2>&1 | tail -5'), [{ kind: 'test', whole: false, files: ['test/a.test.mjs'], piped: true }]);
  assert.deepEqual(commandFacts('cd packages/hobkin && bun test test/a.test.mjs'), [{ kind: 'test', whole: false, files: ['test/a.test.mjs'], dir: 'packages/hobkin' }]);
  // A type check or a lint run from a folder is that folder's, as a test is.
  assert.deepEqual(commandFacts('cd packages/hobkin && bun run typecheck'), [{ kind: 'typecheck', whole: true, dir: 'packages/hobkin' }]);
  assert.deepEqual(commandFacts('cd host; bun run lint'), [{ kind: 'lint', whole: true, dir: 'host' }]);
  assert.deepEqual(commandFacts('bun run typecheck | tail -3'), [{ kind: 'typecheck', whole: true, piped: true }]);

  assert.equal(checkOutcome({ exitCode: 0 }), 'passed');
  assert.equal(checkOutcome({ exitCode: 1 }), 'failed');
  assert.equal(checkOutcome({ exitCode: 1, piped: true, output: ' 3 pass\n 0 fail' }), 'failed');
  // The command was not found, or could not start: no check ran.
  assert.equal(checkOutcome({ exitCode: 127 }), null);
  assert.equal(checkOutcome({ exitCode: 126 }), null);
  // tail ended with 0, and the output says how the check went.
  assert.equal(checkOutcome({ exitCode: 0, piped: true, output: ' 7 pass\n 0 fail\nRan 7 tests across 1 file.' }), 'passed');
  assert.equal(checkOutcome({ exitCode: 0, piped: true, output: ' 6 pass\n 1 fail\nRan 7 tests across 1 file.' }), 'failed');
  assert.equal(checkOutcome({ exitCode: 0, piped: true, output: '12 runs, 30 assertions, 2 failures, 0 errors, 0 skips' }), 'failed');
  assert.equal(checkOutcome({ exitCode: 0, piped: true, output: 'test result: FAILED. 3 passed; 1 failed' }), 'failed');
  assert.equal(checkOutcome({ exitCode: 0, piped: true, output: 'test result: ok. 4 passed; 0 failed' }), 'passed');
  assert.equal(checkOutcome({ exitCode: 0, piped: true, output: 'src/a.ts(3,1): error TS2304: Cannot find name' }), 'failed');
  assert.equal(checkOutcome({ exitCode: 0, piped: true, output: '(pass) one\n(fail) two' }), 'failed');
  // Output that says neither is not a result.
  assert.equal(checkOutcome({ exitCode: 0, piped: true, output: 'Done in 3s' }), null);
  assert.equal(checkOutcome({ exitCode: 0, piped: true, output: '' }), null);
});
