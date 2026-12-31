import { proofNode } from '../src/node-runtime.ts'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { CiReceipt } from '../src/ci-receipts.ts'
import { gitRepo } from '../src/git.ts'
import { bunScriptsParse, candidateTests, checkParses, couldNotStart, detectRunbook, detectRunbooks, doublesIn, failuresIn, probeNode, proofOf, revertNode, runProof, type ProofNode, type RunbookOverride, type TestCandidate } from '../src/proof.ts'
import type { FileDiff, Scan, TestRun } from '../src/types.ts'

function tempDir(t: TestContext, name: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `change-review-${name}-`)))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

/** Runs git in `dir` as a throwaway author, with no signing and no hooks, and returns its trimmed output. */
function gitIn(dir: string) {
  return (...args: string[]) =>
    execFileSync(
      'git',
      ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args],
      { encoding: 'utf8', timeout: 30_000 },
    ).trim()
}

function writeIn(dir: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
}

/** A file's text from its lines, ending in a newline. */
const fileOf = (...rows: string[]) => `${rows.join('\n')}\n`

const DOUBLES = ['stub(:sym', 'receive(:sym)', 'expects(:sym)', 'mock.method(', 'spyOn(', 'vi.mock(', 'sinon.stub(']

// ───────────────────────── Runbook ─────────────────────────

test('the runbook is how this repository runs given test files, and none when nothing fits', (t) => {
  const layout = (files: Record<string, string>) => {
    const dir = tempDir(t, 'runbook')
    writeIn(dir, files)
    return dir
  }
  const commandOf = (dir: string) => detectRunbook(dir)?.command ?? null

  assert.deepEqual(commandOf(layout({ 'package.json': JSON.stringify({ scripts: { test: 'node --test "test/**/*.test.ts"' } }) })), [proofNode()!, '--test'])
  // A fixture under test/ is not a test: run as one, a server in it would never end.
  const nodeBook = detectRunbook(layout({ 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) }))!
  const runs = (path: string) => nodeBook.accepts.some((ending) => path.endsWith(ending))
  assert.equal(runs('host/test/fixtures/mcp-server.mjs'), false)
  assert.equal(runs('ui/test/home-model.test.ts'), true)
  assert.equal(runs('test/cart.spec.js'), true)
  const vitest = layout({ 'package.json': JSON.stringify({ scripts: { test: 'vitest' } }), 'node_modules/.bin/vitest': '' })
  assert.deepEqual(commandOf(vitest), [join(vitest, 'node_modules/.bin/vitest'), 'run'])
  assert.equal(commandOf(layout({ 'package.json': JSON.stringify({ scripts: { test: 'vitest' } }) })), null, 'never installs a runner it does not find')
  const jest = layout({ 'package.json': JSON.stringify({ devDependencies: { jest: '^30.0.0' } }), 'node_modules/.bin/jest': '' })
  assert.deepEqual(commandOf(jest), [join(jest, 'node_modules/.bin/jest'), '--runTestsByPath'])
  const rails = layout({ 'bin/rails': '', 'test/test_helper.rb': '', 'package.json': JSON.stringify({ scripts: { test: 'jest' } }) })
  assert.deepEqual(commandOf(rails), [join(rails, 'bin/rails'), 'test'])
  assert.deepEqual(detectRunbook(rails)?.accepts, ['_test.rb'])
  assert.deepEqual(commandOf(layout({ Gemfile: "gem 'rspec-rails'\n", 'spec/spec_helper.rb': '' })), ['bundle', 'exec', 'rspec'])
  assert.equal(commandOf(layout({ 'spec/runner.js': '', 'README.md': '' })), null)

  const override = detectRunbook(layout({ 'package.json': '{}' }), { command: ['make', 'test', 'FILES='], env: { RAILS_ENV: 'test' }, timeoutMs: 5_000 })
  assert.deepEqual(override && { command: override.command, env: override.env, timeoutMs: override.timeoutMs, accepts: override.accepts }, { command: ['make', 'test', 'FILES='], env: { RAILS_ENV: 'test' }, timeoutMs: 5_000, accepts: [] })
  assert.throws(() => detectRunbook(tmpdir(), { command: [] }), /command/)
})

test('a repository has a test command for each kind of test file it holds, so a Rails app runs its JavaScript tests with its JavaScript command', (t) => {
  const layout = (files: Record<string, string>) => {
    const dir = tempDir(t, 'runbooks')
    writeIn(dir, files)
    return dir
  }
  const commandsOf = (dir: string, override?: RunbookOverride) => detectRunbooks(dir, override).map((book) => book.command)
  const rails = layout({ 'bin/rails': '', 'test/test_helper.rb': '', 'package.json': JSON.stringify({ scripts: { test: 'jest' } }), 'node_modules/.bin/jest': '' })
  assert.deepEqual(commandsOf(rails), [[join(rails, 'bin/rails'), 'test'], [join(rails, 'node_modules/.bin/jest'), '--runTestsByPath']])
  const both = layout({ 'bin/rails': '', 'test/test_helper.rb': '', 'spec/spec_helper.rb': '', Gemfile: "gem 'rspec-rails'\n" })
  assert.deepEqual(commandsOf(both), [[join(both, 'bin/rails'), 'test'], ['bundle', 'exec', 'rspec']])
  assert.deepEqual(commandsOf(layout({ 'spec/runner.js': '' })), [])
  // A configured runbook is the one way this repository runs its tests.
  assert.deepEqual(commandsOf(rails, { command: ['make', 'test'] }), [['make', 'test']])
  assert.deepEqual(detectRunbook(rails)?.command, [join(rails, 'bin/rails'), 'test'], 'the first is still the runbook')
})

test('a bun test script with flags and folders runs the review\'s files with the flags that shape the run, and none of its folders or filters', (t) => {
  const dir = tempDir(t, 'bun-script')
  writeIn(dir, { 'package.json': JSON.stringify({ scripts: { test: 'bun test --timeout 30000 --parallel=4 --preload ./test/setup.ts --coverage ./shared/test ./host/test ./integrations/*/test' } }) })
  const book = detectRunbook(dir)!
  // What loads first can run any script of the repository, so it is left out with the rest.
  assert.deepEqual(book.command.slice(1), ['test', '--timeout', '30000', '--parallel=4'])
  assert.equal(book.report?.runner, 'bun')
  assert.equal(book.filesAt, 'end')
})

test('JavaScript tests that import bun:test run with bun, in a Rails app with no test script too', (t) => {
  const dir = tempDir(t, 'bun-imports')
  writeIn(dir, {
    'bin/rails': '',
    'test/test_helper.rb': '',
    'package.json': JSON.stringify({ name: 'finances' }),
    'test/javascript/dialog_motion.test.js': 'import { expect, test } from "bun:test";\ntest("x", () => expect(1).toBe(1))\n',
  })
  const books = detectRunbooks(dir)
  assert.deepEqual(books.map((book) => book.command.slice(1)), [['test'], ['test']])
  const bun = books[1]!
  assert.ok(bun.accepts.some((ending) => 'test/javascript/dialog_motion.test.js'.endsWith(ending)))
  assert.ok(!bun.accepts.some((ending) => 'test/models/goal_test.rb'.endsWith(ending)))
  // With no test file that imports bun:test, nothing is guessed.
  const plain = tempDir(t, 'no-bun-imports')
  writeIn(plain, { 'bin/rails': '', 'test/test_helper.rb': '', 'package.json': '{}', 'test/javascript/a.test.js': 'test("x", () => {})\n' })
  assert.deepEqual(detectRunbooks(plain).map((book) => book.command.slice(1)), [['test']])
})

test('JavaScript tests that import node:test run with node --test even in a repository without package.json', (t) => {
  const dir = tempDir(t, 'node-imports')
  writeIn(dir, {
    'Cargo.toml': '[package]\nname = "hobkin-api"\n',
    'test/javascript/worker_shutdown_test.mjs': 'import { test } from "node:test";\ntest("x", () => {});\n',
  })
  const books = detectRunbooks(dir)
  const nodeBook = books.find((book) => book.report?.runner === 'node')
  assert.ok(nodeBook, 'detects node --test alongside any repository runbook')
  assert.deepEqual(nodeBook.command, [proofNode()!, '--test'])
  assert.ok(nodeBook.accepts.some((ending) => 'test/javascript/worker_shutdown_test.mjs'.endsWith(ending)))
  assert.ok(!nodeBook.accepts.some((ending) => 'tests/integration.rs'.endsWith(ending)))
})

// ───────────────────────── Candidates ─────────────────────────

test('changed tests importing the source are bounded candidates even when they call only its public entry', async () => {
  const files = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`test/turn-${i}.test.js`, "import { perform } from '../src/enemy.js'; perform()"]))
  files['test/unrelated.test.js'] = "import { perform } from '../src/other.js'; perform()"
  files['test/wrong-source.test.js'] = "import { perform } from '../other/enemy.js'; perform()"
  const selected = await candidateTests({
    node: { id: 'n1', symbol: 'retreatDestination', path: 'src/enemy.js' }, scan: { anchors: [] },
    changedTestPaths: ['test/wrong-source.test.js', 'test/unrelated.test.js', ...Object.keys(files)], isLifecycleTest: () => false,
    exists: (path) => path in files, read: (path) => files[path] ?? null,
  })
  assert.equal(selected.length, 8)
  assert.ok(selected.every((item) => item.path.startsWith('test/turn-') && item.changed && !item.lifecycle))
})

test('candidate tests: what the scan links, changed tests that name the symbol, and files named after the source', async () => {
  const files: Record<string, string> = {
    'test/flow/checkout.test.ts': "checkout(['a'])",
    'test/rounding.test.ts': 'assert.equal(Shop.total([0.1, 0.2]), 0.3)',
    'test/other.test.ts': 'assert.equal(subtotal(1), 1)',
    'test/shop.test.ts': '',
    'src/shop.ts': '',
    'test/models/cart_test.rb': '',
  }
  const scan = { anchors: [{ id: 'n1', tests: [{ id: 'n7', symbol: 'checkout', path: 'test/flow/checkout.test.ts', line: 1 }, { id: 'n8', symbol: 'gone', path: 'test/gone.test.ts', line: 1 }] }] } as unknown as Scan
  const args = {
    scan,
    changedTestPaths: ['test/rounding.test.ts', 'test/other.test.ts', 'test/deleted.test.ts'],
    isLifecycleTest: (path: string) => path.includes('/flow/'),
    exists: (path: string) => path in files,
    read: (path: string) => files[path] ?? null,
  }

  assert.deepEqual(await candidateTests({ ...args, node: { id: 'n1', symbol: 'Shop.total', path: 'src/shop.ts' } }), [
    { path: 'test/flow/checkout.test.ts', why: 'the scan links it to Shop.total', lifecycle: true, changed: false, found: 'scan' },
    { path: 'test/rounding.test.ts', why: 'this diff changed it and it names total', lifecycle: false, changed: true, found: 'diff' },
    { path: 'test/shop.test.ts', why: 'named after src/shop.ts', lifecycle: false, changed: false, found: 'convention' },
  ])
  assert.deepEqual(await candidateTests({ ...args, node: { id: 'n2', symbol: 'Cart#total', path: 'app/models/cart.rb' } }), [
    { path: 'test/rounding.test.ts', why: 'this diff changed it and it names total', lifecycle: false, changed: true, found: 'diff' },
    { path: 'test/models/cart_test.rb', why: 'named after app/models/cart.rb', lifecycle: false, changed: false, found: 'convention' },
  ])
})

test('of the tests the scan links, eight are candidates, as many as the scan gave before it listed every test', async () => {
  const linked = Array.from({ length: 11 }, (_, index) => ({ id: `t${index}`, symbol: 'total', path: `spec/models/cart_${index}_spec.rb`, line: 1 }))
  const scan = { anchors: [{ id: 'n1', tests: linked }] } as unknown as Scan
  const found = await candidateTests({
    node: { id: 'n1', symbol: 'Cart#total', path: 'app/models/cart.rb' },
    scan,
    changedTestPaths: [],
    isLifecycleTest: () => false,
    exists: (path) => linked.some((test) => test.path === path),
    read: () => '',
  })
  assert.deepEqual(found.map((candidate) => candidate.path), linked.slice(0, 8).map((test) => test.path))
})

test('a test the scan links only by name must import the definition’s file, unless it goes through the life cycle', async () => {
  const files: Record<string, string> = {
    'test/canvas.test.ts': "import { open } from '../src/canvas.ts'\nopen()",
    'test/home.test.ts': "import { open } from '../src/home/model.ts'\nopen()",
    'test/flow/app.test.ts': 'await app.open()',
    'test/main.test.ts': "import { open } from '../src/main-model.ts'\nopen()",
    'src/home/model.ts': '',
  }
  const linked = ['test/canvas.test.ts', 'test/home.test.ts', 'test/flow/app.test.ts', 'test/main.test.ts'].map((path, index) => ({ id: `t${index}`, symbol: 'open', path, line: 1 }))
  const scan = { anchors: [{ id: 'n1', tests: linked }] } as unknown as Scan
  const found = await candidateTests({
    node: { id: 'n1', symbol: 'open', path: 'src/home/model.ts' },
    scan,
    changedTestPaths: [],
    isLifecycleTest: (path) => path.includes('/flow/'),
    exists: (path) => path in files,
    read: (path) => files[path] ?? null,
  })
  assert.deepEqual(found.map((candidate) => candidate.path).sort(), ['test/flow/app.test.ts', 'test/home.test.ts'])
})

// ───────────────────────── Mutations ─────────────────────────

const SHOP_BASE = [
  'export function total(items: number[]): number {',
  '  return items.reduce((sum, item) => sum + item, 0)',
  '}',
  '',
  'export function checkout(items: number[]): number {',
  '  return total(items)',
  '}',
  '',
  'export function spin(): number {',
  '  while (true) {}',
  '}',
  '',
].join('\n')

const SHOP_HEAD = [
  'export function total(items: number[]): number {',
  '  const sum = items.reduce((sum, item) => sum + item, 0)',
  '  return Math.round(sum * 100) / 100',
  '}',
  '',
  'export function discount(value: number): number {',
  '  return value > 100 ? value - 10 : value',
  '}',
  '',
  'export function checkout(items: number[]): number {',
  '  return discount(total(items))',
  '}',
  '',
  'export function spin(): number {',
  '  return 1',
  '}',
  '',
].join('\n')

test('a revert puts back only the changes inside the definition, even when git aligned one across two', () => {
  // One hunk, as git writes it: every change sits within three lines of the next, and the closing brace of total
  // at base is matched with the one that closes the new discount, so one block runs from total into discount.
  const diff: FileDiff = {
    path: 'src/shop.ts',
    hunks: [
      {
        oldStart: 1,
        oldLines: 11,
        newStart: 1,
        newLines: 16,
        lines: [
          ' export function total(items: number[]): number {',
          '-  return items.reduce((sum, item) => sum + item, 0)',
          '+  const sum = items.reduce((sum, item) => sum + item, 0)',
          '+  return Math.round(sum * 100) / 100',
          '+}',
          '+',
          '+export function discount(value: number): number {',
          '+  return value > 100 ? value - 10 : value',
          ' }',
          ' ',
          ' export function checkout(items: number[]): number {',
          '-  return total(items)',
          '+  return discount(total(items))',
          ' }',
          ' ',
          ' export function spin(): number {',
          '-  while (true) {}',
          '+  return 1',
          ' }',
        ],
      },
    ],
  }
  const checkout = revertNode(SHOP_HEAD, [10, 12], diff)
  assert.deepEqual(checkout, { text: SHOP_HEAD.replace('  return discount(total(items))', '  return total(items)') })
  const total = revertNode(SHOP_HEAD, [1, 4], diff)
  assert.deepEqual(total, { text: SHOP_HEAD.replace('  const sum = items.reduce((sum, item) => sum + item, 0)\n  return Math.round(sum * 100) / 100', '  return items.reduce((sum, item) => sum + item, 0)') })

  // A changed first line with an insertion right above it: what was removed belongs to the definition.
  const header: FileDiff = { path: 'src/b.ts', hunks: [{ oldStart: 1, oldLines: 4, newStart: 1, newLines: 5, lines: [' x', '-function b(p) {', '+function a() {}', '+function b(p, q) {', '   return p', ' }'] }] }
  assert.deepEqual(revertNode('x\nfunction a() {}\nfunction b(p, q) {\n  return p\n}\n', [3, 5], header), { text: 'x\nfunction a() {}\nfunction b(p) {\n  return p\n}\n' })

  assert.deepEqual(revertNode(SHOP_HEAD, [5, 5], diff), { why: 'none of the changes in the diff sit inside lines 5 to 5.' })
  assert.deepEqual(revertNode(SHOP_HEAD.replace('return 1', 'return 2'), [14, 16], diff), { why: 'the file does not hold what the diff says it holds at line 15.' })
  assert.deepEqual(revertNode(SHOP_HEAD, [1, 4], undefined), { why: 'the diff has no changes for this file.' })
})

test('a probe replaces the body of an added definition with a failing statement, or says why it cannot', async () => {
  const probe = (text: string, path = 'src/a.ts') => probeNode(text, { id: 'n9', path, lines: [1, text.trimEnd().split('\n').length] })
  const THROW = "throw new Error('change-review probe n9')"

  assert.deepEqual(probe('export function f(a: { x: number }): { y: number } {\n  return { y: a.x }\n}\n'), { text: `export function f(a: { x: number }): { y: number } { ${THROW} }\n` })
  assert.deepEqual(probe("export const g = (x: number) => x * 2 // '}'\n"), { text: `export const g = (x: number) => { ${THROW} } // '}'\n` })
  assert.deepEqual(probe('const h = async () => {\n  const s = `${"}"}`\n  return s\n};\n'), { text: `const h = async () => { ${THROW} };\n` })
  assert.deepEqual(probe('const wrapped = memo((x) => x)\n'), { why: 'no function body to replace was found in lines 1 to 1.' })
  assert.deepEqual(probe('def total(items, rate = 1)\n  items.sum * rate\nend\n', 'app/cart.rb'), { text: "def total(items, rate = 1)\n  raise 'change-review probe n9'\nend\n" })
  assert.deepEqual(probe('def total = 1\n', 'app/cart.rb'), { why: 'no def with a body and an end was found in lines 1 to 1.' })
  assert.deepEqual(probe('export const C = () => <div />\n', 'ui/c.tsx'), { why: 'no probe is placed in .tsx files: nothing here can check that the result still parses.' })
  // A script with no file ending is read in the language the scan gave it, as its `#!` line says.
  const script = '#!/usr/bin/env ruby\ndef run(args)\n  puts args\nend\n'
  assert.deepEqual(probeNode(script, { id: 'n1', path: 'bin/report', lines: [2, 4], language: 'ruby' }), { text: "#!/usr/bin/env ruby\ndef run(args)\n  raise 'change-review probe n1'\nend\n" })
  assert.deepEqual(probeNode(script, { id: 'n1', path: 'bin/report', lines: [2, 4] }), { why: 'no probe is placed in extensionless files: nothing here can check that the result still parses.' })
  assert.equal(await checkParses('bin/tool', 'function a() { return 1 }\n', 'function a() { throw new Error("x") }\n', 'javascript'), null)
  assert.equal(await checkParses('bin/tool', 'function a() { return 1 }\n', 'function a() { return 1 }\n'), 'nothing here can check that bin/tool still parses.')
  // Bun's built-in syntax-only transpiler fallback checks JS/TS/JSX/TSX without executing code, while proofNode() stays strict.
  assert.notEqual(proofNode(), process.versions.bun ? process.execPath : undefined, 'proofNode never substitutes Bun')
  assert.deepEqual(bunScriptsParse('js', ['export function a() { return 1 }', 'export function a( {']), [true, false])
  assert.deepEqual(bunScriptsParse('ts', ['export const x: number = 1', 'export const x: number = ;']), [true, false])
  assert.deepEqual(bunScriptsParse('jsx', ['export const C = () => <div />', 'export const C = () => <div>']), [true, false])
  assert.deepEqual(bunScriptsParse('tsx', ['export const C = (p: { x: number }) => <div>{p.x}</div>', 'export const C = () => <div']), [true, false])
  assert.deepEqual(bunScriptsParse('js', ['process.exit(99); throw new Error("must not execute")']), [true], 'pure syntax check executes zero code')
})

// ───────────────────────── The value ─────────────────────────

test('a failing run says where in its test files it failed, from what the runner printed', () => {
  const files = ['test/helpers/posts_helper_test.rb', 'test/models/user_test.rb']
  const rails = [
    'Failure:',
    'PostsHelperTest#test_batches_distinct_ids [test/helpers/posts_helper_test.rb:38]:',
    'Expected: 1',
    '  Actual: 3',
    '',
    'bin/rails test test/helpers/posts_helper_test.rb:28',
    '',
    'Failure:',
    'PostsHelperTest#test_repeated_mentions [/work/shop/test/helpers/posts_helper_test.rb:18]:',
    '28 tests, 157 assertions, 2 failures, 0 errors, 0 skips',
  ].join('\n')
  assert.deepEqual(failuresIn(rails, files), [18, 28, 38].map((line) => ({ path: 'test/helpers/posts_helper_test.rb', line })))
  const node = 'test at test/a.test.js:8:1\n✖ fails (0.3ms)\n      at TestContext.<anonymous> (file:///work/shop/test/a.test.js:9:10)\n      at Test.run (node:internal/test_runner/test:1402:25)'
  assert.deepEqual(failuresIn(node, ['test/a.test.js']), [{ path: 'test/a.test.js', line: 8 }, { path: 'test/a.test.js', line: 9 }])
  assert.deepEqual(failuresIn('28 tests, 157 assertions, 0 failures', files), [])
  assert.deepEqual(failuresIn('mytest/a.test.js:4', ['test/a.test.js']), [], 'another file whose name ends the same way is not this one')
})

test('the proof value follows what failed: changed life-cycle tests first, doubles last', () => {
  const candidate = (path: string, lifecycle: boolean, changed: boolean): TestCandidate => ({ path, why: 'test', lifecycle, changed })
  const flowNew = candidate('test/flow/new.test.ts', true, true)
  const flowOld = candidate('test/flow/old.test.ts', true, false)
  const unit = candidate('test/unit.test.ts', false, false)
  const value = (observations: Parameters<typeof proofOf>[0]['observations']) => proofOf({ symbol: 'total', mutation: 'revert', observations }).value

  assert.equal(value([{ candidate: flowNew, outcome: 'failed', doubles: [] }, { candidate: unit, outcome: 'failed', doubles: [] }]), 'lifecycle-observed')
  assert.equal(value([{ candidate: flowOld, outcome: 'failed', doubles: [] }, { candidate: flowNew, outcome: 'passed', doubles: [] }]), 'lifecycle')
  assert.equal(value([{ candidate: unit, outcome: 'failed', doubles: [] }, { candidate: flowOld, outcome: 'passed', doubles: [] }]), 'isolated')
  // A direct test shows the change, and a request test that passes both ways runs through the definition: together
  // they are what a life-cycle test is asked for. Without a test that fails, running through it proves nothing.
  const direct = [{ candidate: unit, outcome: 'failed' as const, doubles: [] }, { candidate: flowOld, outcome: 'passed' as const, doubles: [] }, { candidate: flowNew, outcome: 'passed' as const, doubles: [] }]
  const through = (reached: TestCandidate[], why?: string) => proofOf({ symbol: 'total', mutation: 'revert', observations: direct, reach: { tried: [flowOld, flowNew], reached, ...(why ? { why } : {}) } })
  assert.deepEqual(through([flowOld]), {
    value: 'lifecycle',
    evidence: 'test/unit.test.ts fails when total is put back to base; test/flow/old.test.ts runs through total and passes with the change (it fails when total is made to throw): a life-cycle test this diff did not change.',
    observedBy: ['test/unit.test.ts'],
    doubles: [],
    stillPass: ['test/flow/old.test.ts', 'test/flow/new.test.ts'],
    reachedBy: ['test/flow/old.test.ts'],
  })
  assert.equal(through([flowOld, flowNew]).value, 'lifecycle-observed')
  assert.match(through([flowOld, flowNew]).evidence, /test\/flow\/new\.test\.ts runs through total .*: a life-cycle test this diff added or changed\.$/)
  assert.deepEqual([through([]).value, through([]).evidence], ['isolated', 'test/unit.test.ts fails when total is put back to base; 2 life-cycle test files were run with total made to throw, and none runs through it.'])
  assert.equal(through([], 'no function body to replace was found in lines 1 to 4.').evidence, 'test/unit.test.ts fails when total is put back to base; whether a life-cycle test runs through it could not be checked: no function body to replace was found in lines 1 to 4.')
  assert.equal(proofOf({ symbol: 'total', mutation: 'revert', observations: [{ candidate: unit, outcome: 'failed', doubles: [] }] }).evidence, 'test/unit.test.ts fails when total is put back to base; no life-cycle test was found to try.')
  const unseen = proofOf({ symbol: 'total', mutation: 'revert', observations: [{ candidate: flowOld, outcome: 'passed', doubles: [] }], reach: { tried: [flowOld], reached: [flowOld] } })
  assert.deepEqual([unseen.value, unseen.reachedBy], ['none', []], 'a test that runs through it and checks nothing proves nothing')
  assert.equal(value([{ candidate: flowNew, outcome: 'failed', doubles: ['test/flow/new.test.ts:3: mock.method(shop, "total")'] }]), 'mocked')
  assert.equal(value([{ candidate: flowNew, outcome: 'failed', doubles: ['x'] }, { candidate: unit, outcome: 'failed', doubles: [] }]), 'isolated', 'a test without the double still proves it')
  assert.equal(value([{ candidate: unit, outcome: 'passed', doubles: [] }]), 'none')
  assert.equal(value([{ candidate: unit, outcome: 'timed-out', doubles: [] }]), 'unknown', 'a run cut short proves nothing')
  assert.equal(value([{ candidate: flowOld, outcome: 'not-run', doubles: [] }, { candidate: unit, outcome: 'passed', doubles: [] }]), 'unknown', 'a file the runner did not run proves nothing')
  assert.equal(value([{ candidate: flowOld, outcome: 'unsettled', doubles: [] }, { candidate: unit, outcome: 'passed', doubles: [] }]), 'unknown', 'a failure that happens at head too proves nothing')

  // A test of a caller on the way in that fails once the definition throws runs through it; it is no life-cycle test, so the value stays.
  const caller = { ...candidate('test/services/reviews.test.ts', false, false), through: 'findReview' }
  const byCaller = proofOf({ symbol: 'total', mutation: 'revert', observations: [...direct, { candidate: caller, outcome: 'passed', doubles: [] }], reach: { tried: [flowOld, flowNew], reached: [], byCallers: [caller] } })
  assert.deepEqual([byCaller.value, byCaller.reachedByCallers], ['isolated', ['test/services/reviews.test.ts']])
  assert.equal(byCaller.evidence, 'test/unit.test.ts fails when total is put back to base; 2 life-cycle test files were run with total made to throw, and none runs through it; test/services/reviews.test.ts runs through it from findReview (it fails when total is made to throw).')
  const answer = proofOf({ symbol: 'total', mutation: 'probe', observations: [{ candidate: flowOld, outcome: 'failed', doubles: [] }, { candidate: unit, outcome: 'passed', doubles: [] }] })
  assert.deepEqual(answer, { value: 'lifecycle', evidence: 'test/flow/old.test.ts fails when total is made to throw: a life-cycle test this diff did not change.', observedBy: ['test/flow/old.test.ts'], doubles: [], stillPass: ['test/unit.test.ts'], reachedBy: [] })
})

test('a definition its direct test proves is also shown to be on a request’s way: the request tests that still pass are run with it made to throw', async (t) => {
  const dir = tempDir(t, 'reach')
  const git = gitIn(dir)
  git('init', '--quiet', '--initial-branch=main')
  const HEADER = "import assert from 'node:assert/strict'\nimport { test } from 'node:test'\n"
  writeIn(dir, {
    'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }),
    'src/shop.ts': 'export function total(items: number[]): number {\n  return items.reduce((sum, item) => sum + item, 0)\n}\n\nexport function checkout(items: number[]): number {\n  return total(items)\n}\n\nexport function ping(): string {\n  return \'pong\'\n}\n',
    // Request tests from before the change: one goes through total and never checks the cents, one never reaches it.
    'test/flow/checkout.test.ts': `${HEADER}import { checkout } from '../../src/shop.ts'\n\ntest('checkout gives a number', () => {\n  assert.equal(typeof checkout([1, 2]), 'number')\n})\n`,
    'test/flow/ping.test.ts': `${HEADER}import { ping } from '../../src/shop.ts'\n\ntest('ping answers', () => {\n  assert.equal(ping(), 'pong')\n})\n`,
  })
  git('add', '-A')
  git('commit', '--quiet', '-m', 'Start')
  const base = git('rev-parse', 'HEAD')
  writeIn(dir, {
    'src/shop.ts': 'export function total(items: number[]): number {\n  const sum = items.reduce((sum, item) => sum + item, 0)\n  return Math.round(sum * 100) / 100\n}\n\nexport function checkout(items: number[]): number {\n  return total(items)\n}\n\nexport function ping(): string {\n  return \'pong\'\n}\n',
    'test/total.test.ts': `${HEADER}import { total } from '../src/shop.ts'\n\ntest('totals are rounded to cents', () => {\n  assert.equal(total([0.1, 0.2]), 0.3)\n})\n`,
  })
  git('add', '-A')
  git('commit', '--quiet', '-m', 'Round totals')
  const head = git('rev-parse', 'HEAD')
  const flow = (path: string): TestCandidate => ({ path, why: 'a request test of the entry above', lifecycle: true, changed: false })
  const result = await runProof({
    cwd: dir,
    head,
    nodes: [{ id: 'n1', symbol: 'total', kind: 'function', path: 'src/shop.ts', lines: [1, 4], change: 'modified' }],
    candidates: { n1: [{ path: 'test/total.test.ts', why: 'named after it', lifecycle: false, changed: true }, flow('test/flow/checkout.test.ts'), flow('test/flow/ping.test.ts')] },
    runbook: detectRunbook(dir),
    diffs: await gitRepo(dir).diffs(base, head),
    doublePatterns: DOUBLES,
    timeoutMs: 20_000,
  })

  assert.deepEqual(result.nodes.n1, {
    value: 'lifecycle',
    evidence: 'test/total.test.ts fails when total is put back to base; test/flow/checkout.test.ts runs through total and passes with the change (it fails when total is made to throw): a life-cycle test this diff did not change.',
    observedBy: ['test/total.test.ts'],
    doubles: [],
    stillPass: ['test/flow/checkout.test.ts', 'test/flow/ping.test.ts'],
    reachedBy: ['test/flow/checkout.test.ts'],
  })
  const both = 'test/flow/checkout.test.ts test/flow/ping.test.ts'
  assert.deepEqual(
    result.runs.filter((run) => run.kind === 'reach').map((run) => [run.node, run.tests.join(' '), run.failed.join(' ')]),
    [['n1', both, 'test/flow/checkout.test.ts'], ['n1', 'test/flow/checkout.test.ts', 'test/flow/checkout.test.ts'], ['n1', 'test/flow/ping.test.ts', '']],
    'only the request tests that still passed with the change put back are run with it made to throw',
  )
  assert.equal(git('status', '--porcelain'), '', 'the checkout is the change again')
  assert.equal(result.clean, true)
})

test('a double counts when it names the definition or its module', () => {
  const text = ["allow(cart).to receive(:total).and_return(3)", 'Cart.stub(:total_price, 1)', "mock.method(shop, 'total')", "vi.mock('../src/shop.ts')", 'spyOn(other, "subtotal")'].join('\n')
  assert.deepEqual(doublesIn(text, 'spec/cart_spec.rb', 'Cart#total', 'src/shop.ts', DOUBLES), [
    'spec/cart_spec.rb:1: allow(cart).to receive(:total).and_return(3)',
    "spec/cart_spec.rb:3: mock.method(shop, 'total')",
    "spec/cart_spec.rb:4: vi.mock('../src/shop.ts')",
  ])
})

// ───────────────────────── Running the proof ─────────────────────────

const TEST_HEADER = "import assert from 'node:assert/strict'\nimport { test } from 'node:test'\n"

/** A node --test project with base and head commits: the change in `src/shop.ts`, its tests, and one test that fails at head. */
function shopRepo(t: TestContext) {
  const dir = tempDir(t, 'proof')
  const git = gitIn(dir)
  git('init', '--quiet', '--initial-branch=main')
  writeIn(dir, {
    'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }),
    'src/shop.ts': SHOP_BASE,
    // A life-cycle test from before the change: it calls checkout and never checks the amount.
    'test/flow/checkout.test.ts': `${TEST_HEADER}import { checkout } from '../../src/shop.ts'\n\ntest('checkout gives a number', () => {\n  assert.equal(typeof checkout([1, 2]), 'number')\n})\n`,
    'test/broken.test.ts': `${TEST_HEADER}\ntest('was already broken', () => {\n  assert.equal(1, 2)\n})\n`,
  })
  git('add', '-A')
  git('commit', '--quiet', '-m', 'Start')
  const base = git('rev-parse', 'HEAD')
  writeIn(dir, {
    'src/shop.ts': SHOP_HEAD,
    // Changed with the diff: it checks the new rounding, so it fails once total is put back.
    'test/flow/rounding.test.ts': `${TEST_HEADER}import { total } from '../../src/shop.ts'\n\ntest('totals are rounded to cents', () => {\n  assert.equal(total([0.1, 0.2]), 0.3)\n})\n`,
    'test/shop.test.ts': `${TEST_HEADER}import { discount, spin } from '../src/shop.ts'\n\ntest('discount takes ten off above a hundred', () => {\n  assert.equal(discount(150), 140)\n})\n\ntest('spin returns', () => {\n  assert.equal(spin(), 1)\n})\n`,
  })
  git('add', '-A')
  git('commit', '--quiet', '-m', 'Round totals and discount large carts')
  const head = git('rev-parse', 'HEAD')
  return { dir, git, base, head }
}

const NODES: ProofNode[] = [
  { id: 'n1', symbol: 'total', kind: 'function', path: 'src/shop.ts', lines: [1, 4], change: 'modified' },
  { id: 'n2', symbol: 'discount', kind: 'function', path: 'src/shop.ts', lines: [6, 8], change: 'added' },
  { id: 'n3', symbol: 'checkout', kind: 'function', path: 'src/shop.ts', lines: [10, 12], change: 'modified' },
  { id: 'n4', symbol: 'spin', kind: 'function', path: 'src/shop.ts', lines: [14, 16], change: 'modified' },
  { id: 'n5', symbol: 'legacy', kind: 'function', path: 'src/shop.ts', lines: [1, 1], change: 'removed' },
]

const candidate = (path: string, lifecycle: boolean, changed: boolean): TestCandidate => ({ path, why: 'chosen by the test', lifecycle, changed })
const ROUNDING = candidate('test/flow/rounding.test.ts', true, true)
const CHECKOUT = candidate('test/flow/checkout.test.ts', true, false)
const SHOP = candidate('test/shop.test.ts', false, true)
const BROKEN = candidate('test/broken.test.ts', false, false)
const CANDIDATES = { n1: [ROUNDING, SHOP], n2: [CHECKOUT, SHOP], n3: [CHECKOUT, BROKEN], n4: [SHOP] }

/** Programs still running with this folder in their command line. */
function runningIn(dir: string): string[] {
  return execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8', timeout: 10_000 })
    .split('\n')
    .filter((line) => line.includes(dir))
}

// It runs a real git and test round trip, which can take longer than the default five seconds.
test('a test that fails on revert proves the definition, one that still passes does not', { timeout: 60000 }, async (t) => {
  const { dir, git, base, head } = shopRepo(t)
  const runbook = detectRunbook(dir)
  assert.ok(runbook)
  const heard: TestRun[] = []
  const result = await runProof({
    cwd: dir,
    head,
    nodes: NODES,
    candidates: CANDIDATES,
    runbook,
    diffs: await gitRepo(dir).diffs(base, head),
    doublePatterns: DOUBLES,
    timeoutMs: 3_000,
    onRun: (run) => heard.push(run),
  })

  const answer = (id: string) => result.nodes[id]
  assert.deepEqual(answer('n1'), {
    value: 'lifecycle-observed',
    evidence: 'test/flow/rounding.test.ts fails when total is put back to base: a life-cycle test this diff added or changed.',
    observedBy: ['test/flow/rounding.test.ts'],
    doubles: [],
    stillPass: ['test/shop.test.ts'],
    reachedBy: [],
  })
  assert.deepEqual(answer('n3'), {
    value: 'none',
    evidence: 'test/flow/checkout.test.ts still passes when checkout is put back to base: nothing in it checks the change.',
    observedBy: [],
    doubles: [],
    stillPass: ['test/flow/checkout.test.ts'],
    reachedBy: [],
  })
  assert.equal(answer('n2')?.value, 'lifecycle', 'an unchanged life-cycle test reaches the added discount through checkout')
  assert.deepEqual(answer('n2')?.observedBy, ['test/flow/checkout.test.ts', 'test/shop.test.ts'])
  assert.equal(answer('n4')?.value, 'unknown')
  assert.match(answer('n4')?.evidence ?? '', /test\/shop\.test\.ts did not finish within 3 seconds when spin is put back to base/)
  assert.deepEqual(answer('n5'), { value: 'not-applicable', evidence: 'removed: there is nothing left to run.', observedBy: [], doubles: [], stillPass: [], reachedBy: [] })

  assert.deepEqual(result.findings, [{ rule: 'failing-test', text: 'test/broken.test.ts fails here with the change in place.', by: 'proof' }])
  // A run that failed says where: the places in its test files the runner named.
  const reverted = result.runs.find((run) => run.kind === 'revert' && run.node === 'n1' && run.tests.length === 1 && run.failed.length === 1)!
  assert.ok(reverted.failed_at?.length, 'the failing run names where it failed')
  assert.deepEqual([...new Set(reverted.failed_at!.map((at) => at.path))], ['test/flow/rounding.test.ts'])
  assert.equal(result.runs.find((run) => run.failed.length === 0)?.failed_at, undefined)
  assert.deepEqual(
    result.runs.map((run) => [run.kind, run.node ?? '', run.tests.join(' '), run.failed.join(' ')]),
    [
      ['baseline', '', 'test/flow/rounding.test.ts test/shop.test.ts test/flow/checkout.test.ts test/broken.test.ts', 'test/broken.test.ts'],
      ['baseline', '', 'test/flow/rounding.test.ts', ''],
      ['baseline', '', 'test/shop.test.ts', ''],
      ['baseline', '', 'test/flow/checkout.test.ts', ''],
      ['baseline', '', 'test/broken.test.ts', 'test/broken.test.ts'],
      ['revert', 'n1', 'test/flow/rounding.test.ts test/shop.test.ts', 'test/flow/rounding.test.ts'],
      ['revert', 'n1', 'test/flow/rounding.test.ts', 'test/flow/rounding.test.ts'],
      ['revert', 'n1', 'test/shop.test.ts', ''],
      // Each file that failed with the change made passes again alone at head, so its failure was the change's.
      ['baseline', 'n1', 'test/flow/rounding.test.ts', ''],
      ['probe', 'n2', 'test/flow/checkout.test.ts test/shop.test.ts', 'test/flow/checkout.test.ts test/shop.test.ts'],
      ['probe', 'n2', 'test/flow/checkout.test.ts', 'test/flow/checkout.test.ts'],
      ['probe', 'n2', 'test/shop.test.ts', 'test/shop.test.ts'],
      ['baseline', 'n2', 'test/flow/checkout.test.ts', ''],
      ['baseline', 'n2', 'test/shop.test.ts', ''],
      ['revert', 'n3', 'test/flow/checkout.test.ts', ''],
      ['revert', 'n4', 'test/shop.test.ts', ''],
    ],
  )
  const first = result.runs[0]!
  assert.equal(first.command, `${proofNode()!} --test test/flow/rounding.test.ts test/shop.test.ts test/flow/checkout.test.ts test/broken.test.ts`)
  assert.ok(first.exit_code !== 0 && first.seconds > 0 && first.output_tail?.includes('test/broken.test.ts'))
  assert.ok(result.runs.every((run) => run.condition_state === 'default'))
  assert.match(result.runs.at(-1)!.output_tail ?? '', /\(stopped after 3 seconds, the time limit\)$/, 'the run that hung was stopped and says so')
  assert.deepEqual(heard, result.runs, 'every run is reported as it is recorded')

  assert.equal(readFileSync(join(dir, 'src/shop.ts'), 'utf8'), SHOP_HEAD, 'the source is back byte for byte')
  assert.equal(git('status', '--porcelain'), '', 'the checkout is clean')
  assert.equal(result.clean, true)
  assert.deepEqual(runningIn(dir), [], 'nothing the tests started is still running')
})

// ───────────────────────── What CI already ran (spec 098) ─────────────────────────

const CI_JOB = { job: 'test', url: 'https://github.com/acme/shop/actions/runs/7/job/9' }
/** A test file CI ran and passed at the reviewed commit, as `passedAtHead` reads it from the job's log. */
const passedInCi = (path: string): CiReceipt => ({ path, outcome: 'passed', ...CI_JOB })
const told = (runs: readonly TestRun[]) => runs.map((run) => [run.kind, run.node ?? '', run.tests.join(' '), run.failed.join(' ')])
/** What the proof says of total, checkout and the added discount in the shop, whoever ran their tests at head. */
const SHOP_ANSWERS = {
  n1: { value: 'lifecycle-observed', evidence: 'test/flow/rounding.test.ts fails when total is put back to base: a life-cycle test this diff added or changed.', observedBy: ['test/flow/rounding.test.ts'], doubles: [], stillPass: ['test/shop.test.ts'], reachedBy: [] },
  n3: { value: 'none', evidence: 'test/flow/checkout.test.ts still passes when checkout is put back to base: nothing in it checks the change.', observedBy: [], doubles: [], stillPass: ['test/flow/checkout.test.ts'], reachedBy: [] },
}
/** The mutation runs of total, discount and checkout, with the run alone at head of each file that failed under one. */
const SHOP_PROBES = [
  ['revert', 'n1', 'test/flow/rounding.test.ts test/shop.test.ts', 'test/flow/rounding.test.ts'],
  ['revert', 'n1', 'test/flow/rounding.test.ts', 'test/flow/rounding.test.ts'],
  ['revert', 'n1', 'test/shop.test.ts', ''],
  ['baseline', 'n1', 'test/flow/rounding.test.ts', ''],
  ['probe', 'n2', 'test/flow/checkout.test.ts test/shop.test.ts', 'test/flow/checkout.test.ts test/shop.test.ts'],
  ['probe', 'n2', 'test/flow/checkout.test.ts', 'test/flow/checkout.test.ts'],
  ['probe', 'n2', 'test/shop.test.ts', 'test/shop.test.ts'],
  ['baseline', 'n2', 'test/flow/checkout.test.ts', ''],
  ['baseline', 'n2', 'test/shop.test.ts', ''],
  ['revert', 'n3', 'test/flow/checkout.test.ts', ''],
]

test('a test file CI passed at head is not run again, and its probes still run', { timeout: 60000 }, async (t) => {
  const { dir, git, base, head } = shopRepo(t)
  // CI ran and passed the rounding and the checkout tests at this commit. It did not run test/shop.test.ts, and it did
  // not pass test/broken.test.ts: those two are still run here.
  const result = await runProof({
    cwd: dir,
    head,
    nodes: NODES.slice(0, 3),
    candidates: CANDIDATES,
    runbook: detectRunbook(dir),
    diffs: await gitRepo(dir).diffs(base, head),
    doublePatterns: DOUBLES,
    timeoutMs: 20_000,
    checks: 'once',
    ciPassed: [passedInCi(ROUNDING.path), passedInCi(CHECKOUT.path)],
  })

  assert.deepEqual(told(result.runs), [
    ['baseline', '', 'test/shop.test.ts test/broken.test.ts', 'test/broken.test.ts'],
    ['baseline', '', 'test/shop.test.ts', ''],
    ['baseline', '', 'test/broken.test.ts', 'test/broken.test.ts'],
    // Every definition is still put back or made to throw under its tests, the ones CI passed among them. A file that
    // fails then is still run once alone at head, as part of the probe: this Mac failing it is no proof of the change.
    ...SHOP_PROBES,
  ])
  assert.deepEqual(result.runs.filter((run) => run.kind === 'baseline' && !run.node).flatMap((run) => run.tests).filter((path) => [ROUNDING.path, CHECKOUT.path].includes(path)), [], 'neither file CI passed is run at head')
  // Where each passed is said: the job and its page.
  assert.deepEqual(result.passedInCi, [{ path: ROUNDING.path, ...CI_JOB }, { path: CHECKOUT.path, ...CI_JOB }])
  // What the probes prove is what they prove when every file runs here.
  assert.deepEqual([result.nodes.n1, result.nodes.n3], [SHOP_ANSWERS.n1, SHOP_ANSWERS.n3])
  assert.deepEqual([result.nodes.n2?.value, result.nodes.n2?.observedBy], ['lifecycle', ['test/flow/checkout.test.ts', 'test/shop.test.ts']])
  assert.deepEqual(result.findings, [{ rule: 'failing-test', text: 'test/broken.test.ts fails here with the change in place.', by: 'proof' }])
  assert.equal(result.refused, undefined)
  assert.equal(readFileSync(join(dir, 'src/shop.ts'), 'utf8'), SHOP_HEAD, 'the source is back byte for byte')
  assert.equal(git('status', '--porcelain'), '', 'the checkout is clean')
  assert.equal(result.clean, true)
})

test('with every check run again, a pass in CI spares no run: each test file runs at head as before', { timeout: 60000 }, async (t) => {
  const { dir, base, head } = shopRepo(t)
  const result = await runProof({
    cwd: dir,
    head,
    nodes: NODES.slice(0, 3),
    candidates: CANDIDATES,
    runbook: detectRunbook(dir),
    diffs: await gitRepo(dir).diffs(base, head),
    doublePatterns: DOUBLES,
    timeoutMs: 20_000,
    checks: 'again',
    ciPassed: [passedInCi(ROUNDING.path), passedInCi(CHECKOUT.path), passedInCi(SHOP.path), passedInCi(BROKEN.path)],
  })

  assert.deepEqual(told(result.runs), [
    ['baseline', '', 'test/flow/rounding.test.ts test/shop.test.ts test/flow/checkout.test.ts test/broken.test.ts', 'test/broken.test.ts'],
    ['baseline', '', 'test/flow/rounding.test.ts', ''],
    ['baseline', '', 'test/shop.test.ts', ''],
    ['baseline', '', 'test/flow/checkout.test.ts', ''],
    ['baseline', '', 'test/broken.test.ts', 'test/broken.test.ts'],
    ...SHOP_PROBES,
  ])
  assert.deepEqual([result.nodes.n1, result.nodes.n3], [SHOP_ANSWERS.n1, SHOP_ANSWERS.n3])
  assert.equal('passedInCi' in result, false, 'nothing is left to CI')
})

test('a changed test file no definition picked is left to CI too when it passed there, and is run as before when it did not', async (t) => {
  const { dir, base, head } = shopRepo(t)
  const diffs = await gitRepo(dir).diffs(base, head)
  // A change of tests alone. CI passed the rounding test and a Ruby test no command here takes; it did not run the shop test.
  const RUBY = 'test/models/cart_test.rb'
  const prove = (checks?: 'once') =>
    runProof({ cwd: dir, head, nodes: [], candidates: {}, runbook: detectRunbook(dir), diffs, doublePatterns: DOUBLES, changedTests: [ROUNDING.path, SHOP.path, RUBY], timeoutMs: 20_000, ...(checks ? { checks } : {}), ciPassed: [passedInCi(ROUNDING.path), passedInCi(RUBY)] })

  const once = await prove('once')
  assert.deepEqual(told(once.runs), [['baseline', '', 'test/shop.test.ts', '']])
  assert.deepEqual(once.passedInCi, [{ path: ROUNDING.path, ...CI_JOB }, { path: RUBY, ...CI_JOB }])
  assert.equal(once.notRun, undefined, 'a file CI passed at this commit is not said to be missing')

  // With no word on checks, every reader runs its own: CI's passes are not read.
  const again = await prove()
  assert.deepEqual(told(again.runs), [['baseline', '', 'test/flow/rounding.test.ts test/shop.test.ts', ''], ['baseline', '', 'test/flow/rounding.test.ts', ''], ['baseline', '', 'test/shop.test.ts', '']])
  assert.deepEqual(again.notRun?.map((entry) => entry.path), [RUBY])
  assert.equal(again.passedInCi, undefined)
})

test('with checks left to the code host, no test runs in the checkout: what CI did not answer stays unknown, and says why', async (t) => {
  const { dir, git, base, head } = shopRepo(t)
  const heard: TestRun[] = []
  const untested: ProofNode = { id: 'n6', symbol: 'untested', kind: 'function', path: 'src/shop.ts', lines: [14, 16], change: 'modified' }
  const result = await runProof({
    cwd: dir,
    head,
    nodes: [...NODES, untested],
    candidates: CANDIDATES,
    // Nothing runs, so no test command is asked for.
    runbook: null,
    diffs: await gitRepo(dir).diffs(base, head),
    doublePatterns: DOUBLES,
    changedTests: [ROUNDING.path, SHOP.path],
    checks: 'hosted',
    ciPassed: [passedInCi(ROUNDING.path)],
    onRun: (run) => heard.push(run),
  })

  assert.deepEqual([result.runs, heard, result.findings], [[], [], []])
  assert.ok(result.refused, 'it says why no test ran')
  for (const id of ['n1', 'n2', 'n3', 'n4']) {
    assert.deepEqual(result.nodes[id], { value: 'unknown', evidence: `tests were not run: ${result.refused}`, observedBy: [], doubles: [], stillPass: [], reachedBy: [] }, id)
  }
  // What needs no run is still said: a removed definition has nothing to prove, and one no test file names has no test.
  assert.deepEqual([result.nodes.n5?.value, result.nodes.n6?.value], ['not-applicable', 'none'])
  assert.deepEqual(result.passedInCi, [{ path: ROUNDING.path, ...CI_JOB }])
  assert.deepEqual(result.notRun, [{ path: SHOP.path, why: result.refused }], 'a changed test CI did not answer for is said not to have run')
  assert.equal(readFileSync(join(dir, 'src/shop.ts'), 'utf8'), SHOP_HEAD, 'nothing was touched')
  assert.equal(git('status', '--porcelain'), '')
})

test('the proof refuses a checkout that is not exactly the change, and runs nothing', async (t) => {
  const { dir, base, head } = shopRepo(t)
  const runbook = detectRunbook(dir)!
  const diffs = await gitRepo(dir).diffs(base, head)
  const prove = (at: string) => runProof({ cwd: dir, head: at, nodes: NODES.slice(0, 2), candidates: CANDIDATES, runbook, diffs, doublePatterns: DOUBLES })

  const elsewhere = await prove(base)
  assert.match(elsewhere.refused ?? '', /not at the head of the change/)
  assert.deepEqual(elsewhere.runs, [])

  writeFileSync(join(dir, 'src/shop.ts'), `${SHOP_HEAD}// edited\n`)
  const dirty = await prove(head)
  assert.equal(dirty.refused, 'the checkout has uncommitted changes, so its tests would not run the change as committed.')
  assert.deepEqual(dirty.nodes.n1, { value: 'unknown', evidence: `tests were not run: ${dirty.refused}`, observedBy: [], doubles: [], stillPass: [], reachedBy: [] })
  assert.deepEqual(dirty.runs, [])
  assert.equal(readFileSync(join(dir, 'src/shop.ts'), 'utf8'), `${SHOP_HEAD}// edited\n`, 'nothing was touched')
})

test('a test the runner never ran, or one that also fails at head, proves nothing', async (t) => {
  const dir = tempDir(t, 'proof-unsettled')
  const count = join(tempDir(t, 'proof-count'), 'runs')
  const git = gitIn(dir)
  const shop = (a: number, b: number, c: number) => `export function a() {\n  return ${a}\n}\n\nexport function b() {\n  return ${b}\n}\n\nexport function c() {\n  return ${c}\n}\n`
  git('init', '--quiet', '--initial-branch=main')
  writeIn(dir, {
    'package.json': JSON.stringify({ type: 'module' }),
    // Like vitest: a file its configuration leaves out is not run, and a run left with no file says so and fails.
    'runner.mjs': fileOf(
      "import { spawnSync } from 'node:child_process'",
      "const files = process.argv.slice(2).filter((file) => !file.includes('.excluded.'))",
      'if (files.length === 0) {',
      "  console.log('No test files found, exiting with code 1')",
      '  process.exit(1)',
      '}',
      "process.exit(spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit' }).status ?? 1)",
    ),
    'src/shop.js': shop(0, 0, 0),
  })
  git('add', '-A')
  git('commit', '--quiet', '-m', 'Start')
  const base = git('rev-parse', 'HEAD')
  writeIn(dir, {
    'src/shop.js': shop(1, 2, 3),
    'test/flow/a.excluded.test.js': `${TEST_HEADER}import { a } from '../../src/shop.js'\n\ntest('a is one', () => {\n  assert.equal(a(), 1)\n})\n`,
    // Passes the first time it runs and fails every time after, whatever the code says.
    'test/b.test.js': fileOf(
      TEST_HEADER.trimEnd(),
      "import { readFileSync, writeFileSync } from 'node:fs'",
      "import { b } from '../src/shop.js'",
      '',
      "test('b passes once', () => {",
      '  let runs = 0',
      '  try {',
      "    runs = Number(readFileSync(process.env.CHANGE_REVIEW_COUNT, 'utf8'))",
      '  } catch {}',
      '  writeFileSync(process.env.CHANGE_REVIEW_COUNT, String(runs + 1))',
      '  assert.equal(runs, 0)',
      "  assert.equal(typeof b(), 'number')",
      '})',
    ),
    'test/c.test.js': `${TEST_HEADER}import { c } from '../src/shop.js'\n\ntest('c is three', () => {\n  assert.equal(c(), 3)\n})\n`,
  })
  git('add', '-A')
  git('commit', '--quiet', '-m', 'Change a, b and c')
  const head = git('rev-parse', 'HEAD')

  const result = await runProof({
    cwd: dir,
    head,
    nodes: [
      { id: 'n1', symbol: 'a', kind: 'function', path: 'src/shop.js', lines: [1, 3], change: 'modified' },
      { id: 'n2', symbol: 'b', kind: 'function', path: 'src/shop.js', lines: [5, 7], change: 'modified' },
      { id: 'n3', symbol: 'c', kind: 'function', path: 'src/shop.js', lines: [9, 11], change: 'modified' },
    ],
    candidates: {
      n1: [candidate('test/flow/a.excluded.test.js', true, false)],
      n2: [candidate('test/b.test.js', false, false)],
      n3: [candidate('test/c.test.js', false, false)],
    },
    runbook: detectRunbook(dir, { command: [proofNode()!, 'runner.mjs'], env: { CHANGE_REVIEW_COUNT: count } }),
    diffs: await gitRepo(dir).diffs(base, head),
    doublePatterns: DOUBLES,
    timeoutMs: 20_000,
  })

  // The passing first run named the left-out file too; run alone, it is seen not to run at all.
  assert.deepEqual(result.nodes.n1, {
    value: 'unknown',
    evidence: 'test/flow/a.excluded.test.js: the test runner found no test to run.',
    observedBy: [],
    doubles: [],
    stillPass: [],
    reachedBy: [],
  })
  assert.deepEqual(result.nodes.n2, {
    value: 'unknown',
    evidence: 'its tests fail here with the change and with it put back, so they say nothing about it: test/b.test.js.',
    observedBy: [],
    doubles: [],
    stillPass: [],
    reachedBy: [],
  })
  assert.deepEqual(result.nodes.n3?.observedBy, ['test/c.test.js'])
  assert.equal(result.nodes.n3?.value, 'isolated')
  assert.deepEqual(result.findings, [{ rule: 'failing-test', text: 'test/b.test.js fails here with the change in place.', by: 'proof' }])
  assert.deepEqual(
    result.runs.map((run) => [run.kind, run.node ?? '', run.tests.join(' '), run.failed.join(' ')]),
    [
      ['baseline', '', 'test/flow/a.excluded.test.js test/b.test.js test/c.test.js', 'test/b.test.js'],
      ['baseline', '', 'test/flow/a.excluded.test.js', ''],
      ['baseline', '', 'test/b.test.js', 'test/b.test.js'],
      ['baseline', '', 'test/c.test.js', ''],
      ['revert', 'n2', 'test/b.test.js', 'test/b.test.js'],
      ['revert', 'n3', 'test/c.test.js', 'test/c.test.js'],
      ['baseline', 'n3', 'test/c.test.js', ''],
    ],
  )
  assert.equal(git('status', '--porcelain'), '', 'the checkout is clean')
})

test('a file that is not plain UTF-8 text is never rewritten', async (t) => {
  const dir = tempDir(t, 'proof-latin')
  const git = gitIn(dir)
  const latin = (body: string) => Buffer.concat([Buffer.from('// caf'), Buffer.from([0xe9]), Buffer.from(`\nexport function f() { return ${body} }\n`)])
  git('init', '--quiet', '--initial-branch=main')
  writeIn(dir, {
    'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }),
    'test/f.test.js': fileOf(
      TEST_HEADER.trimEnd(),
      "import { f } from '../src/latin.js'",
      '',
      "test('f gives a number', () => {",
      "  assert.equal(typeof f(), 'number')",
      '})',
    ),
  })
  mkdirSync(join(dir, 'src'))
  writeFileSync(join(dir, 'src/latin.js'), latin('1'))
  git('add', '-A')
  git('commit', '--quiet', '-m', 'Start')
  const base = git('rev-parse', 'HEAD')
  writeFileSync(join(dir, 'src/latin.js'), latin('2'))
  git('commit', '--quiet', '-am', 'Change')
  const head = git('rev-parse', 'HEAD')

  const result = await runProof({
    cwd: dir,
    head,
    nodes: [{ id: 'n1', symbol: 'f', kind: 'function', path: 'src/latin.js', lines: [2, 2], change: 'modified' }],
    candidates: { n1: [candidate('test/f.test.js', false, false)] },
    runbook: detectRunbook(dir),
    diffs: await gitRepo(dir).diffs(base, head),
    doublePatterns: DOUBLES,
  })
  assert.deepEqual(result.nodes.n1, {
    value: 'unknown',
    evidence: 'could not put it back to base: src/latin.js is not plain UTF-8 text, so it is not rewritten.',
    observedBy: [],
    doubles: [],
    stillPass: [],
    reachedBy: [],
  })
  assert.deepEqual(result.runs.map((run) => run.kind), ['baseline'])
  assert.ok(readFileSync(join(dir, 'src/latin.js')).equals(latin('2')))
})

test('indirect callees require measured failure, and an unavailable revert falls back to reach only', async (t) => {
  const dir = tempDir(t, 'indirect-proof')
  const git = gitIn(dir)
  git('init', '--quiet', '--initial-branch=main')
  const source = (n: number) => fileOf('export function perform() { return retreatDestination() }', 'function retreatDestination() {', `  return ${n}`, '}', 'export function unrelated() { return 7 }')
  writeIn(dir, {
    'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }),
    'src/enemy.js': source(1),
    'test/turn.test.js': `${TEST_HEADER}import { perform } from '../src/enemy.js'\ntest('turn', () => assert.equal(perform(), 2))\n`,
    'test/unrelated.test.js': `${TEST_HEADER}import { unrelated } from '../src/enemy.js'\ntest('other entry', () => assert.equal(unrelated(), 7))\n`,
  })
  git('add', '-A'); git('commit', '--quiet', '-m', 'Base')
  const base = git('rev-parse', 'HEAD')
  writeIn(dir, { 'src/enemy.js': source(2) })
  git('commit', '--quiet', '-am', 'Change')
  const head = git('rev-parse', 'HEAD')
  const node: ProofNode = { id: 'n1', symbol: 'retreatDestination', path: 'src/enemy.js', lines: [2, 4], kind: 'function', change: 'modified' }
  const candidates = await candidateTests({ node, scan: { anchors: [] }, changedTestPaths: ['test/turn.test.js', 'test/unrelated.test.js'], isLifecycleTest: () => false, exists: (path) => existsSync(join(dir, path)), read: (path) => readFileSync(join(dir, path), 'utf8') })
  const prove = (diffs: FileDiff[], parses?: Parameters<typeof runProof>[0]['parses']) => runProof({ cwd: dir, head, nodes: [node], candidates: { n1: candidates }, runbook: detectRunbook(dir), diffs, doublePatterns: DOUBLES, parses })
  const measured = await prove(await gitRepo(dir).diffs(base, head))
  assert.deepEqual(measured.nodes.n1?.observedBy, ['test/turn.test.js'])
  assert.deepEqual(measured.nodes.n1?.stillPass, ['test/unrelated.test.js'])
  assert.equal(measured.nodes.n1?.value, 'isolated')
  const fallback = await prove([])
  assert.equal(fallback.nodes.n1?.value, 'unknown')
  assert.deepEqual(fallback.nodes.n1?.observedBy, [])
  assert.deepEqual(fallback.nodes.n1?.reachedBy, ['test/turn.test.js'])
  assert.deepEqual(fallback.nodes.n1?.stillPass, ['test/unrelated.test.js'])
  assert.match(fallback.nodes.n1!.evidence, /reach only.*does not prove the change/)
  assert.deepEqual(fallback.runs.filter((run) => run.kind !== 'baseline').map((run) => run.kind), ['reach', 'reach', 'reach'])
  const invalid = await prove(await gitRepo(dir).diffs(base, head), (path, before, after, language) =>
    after.includes('return 1') ? Promise.resolve('partial revert does not parse') : checkParses(path, before, after, language))
  assert.equal(invalid.nodes.n1?.value, 'unknown')
  assert.match(invalid.nodes.n1!.evidence, /partial revert does not parse; reach only/)
  assert.deepEqual(invalid.nodes.n1?.reachedBy, ['test/turn.test.js'])
  assert.equal(invalid.runs.some((run) => run.kind === 'revert'), false)
  assert.equal(git('status', '--porcelain'), '')
})

test('a test that fails with the change is a break only when it passes with the change undone', async (t) => {
  const dir = tempDir(t, 'proof-breaks')
  const git = gitIn(dir)
  git('init', '--quiet', '--initial-branch=main')
  const source = (factor: number, sign: string) => `export function price(n: number): number {\n  return n * ${factor}\n}\n\nexport function label(n: number): string {\n  return \`${sign}\${n}\`\n}\n`
  writeIn(dir, {
    'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }),
    'src/price.ts': source(2, '$'),
    'test/price.test.ts': `${TEST_HEADER}import { price } from '../src/price.ts'\n\ntest('doubles', () => {\n  assert.equal(price(2), 4)\n})\n`,
    'test/label.test.ts': `${TEST_HEADER}import { label } from '../src/price.ts'\n\ntest('was never right', () => {\n  assert.equal(label(2), 'two')\n})\n`,
  })
  git('add', '-A')
  git('commit', '--quiet', '-m', 'Start')
  const base = git('rev-parse', 'HEAD')
  writeIn(dir, { 'src/price.ts': source(3, 'USD ') })
  git('add', '-A')
  git('commit', '--quiet', '-m', 'Triple the price')
  const head = git('rev-parse', 'HEAD')

  const runbook = detectRunbook(dir)
  assert.ok(runbook)
  const result = await runProof({
    cwd: dir,
    head,
    nodes: [
      { id: 'n1', symbol: 'price', kind: 'function', path: 'src/price.ts', lines: [1, 3], change: 'modified' },
      { id: 'n2', symbol: 'label', kind: 'function', path: 'src/price.ts', lines: [5, 7], change: 'modified' },
    ],
    candidates: { n1: [candidate('test/price.test.ts', false, false)], n2: [candidate('test/label.test.ts', false, false)] },
    runbook,
    diffs: await gitRepo(dir).diffs(base, head),
    doublePatterns: DOUBLES,
    timeoutMs: 10_000,
  })

  // The change is why price's test fails: it passes once price is put back.
  assert.deepEqual(result.nodes.n1?.brokenTests, ['test/price.test.ts'])
  assert.equal(result.nodes.n1?.evidence, 'test/price.test.ts passes with price put back as it was, and fails with the change: the change breaks it.')
  // label's test fails either way, so it says nothing about the change, and is no break.
  assert.equal(result.nodes.n2?.brokenTests, undefined)
  assert.deepEqual([result.nodes.n2?.value, result.nodes.n2?.evidence], ['unknown', 'its tests fail here with the change and with it put back, so they say nothing about it: test/label.test.ts.'])
  assert.equal(git('status', '--porcelain'), '', 'the checkout is the change again')
})

test('every test file the change adds or edits is verified alone at its commit, picked for a definition or not', async (t) => {
  const dir = tempDir(t, 'proof-changed-tests')
  const git = gitIn(dir)
  git('init', '--quiet', '--initial-branch=main')
  const passing = (name: string) => `${TEST_HEADER}\ntest('${name}', () => {\n  assert.equal(1, 1)\n})\n`
  writeIn(dir, {
    'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }),
    'src/price.ts': 'export function price(n: number): number {\n  return n * 2\n}\n',
    'test/price.test.ts': `${TEST_HEADER}import { price } from '../src/price.ts'\n\ntest('price is a number', () => {\n  assert.equal(typeof price(2), 'number')\n})\n`,
    'test/gone.test.ts': passing('gone'),
  })
  git('add', '-A')
  git('commit', '--quiet', '-m', 'Start')
  const base = git('rev-parse', 'HEAD')
  git('rm', '--quiet', 'test/gone.test.ts')
  writeIn(dir, {
    'src/price.ts': 'export function price(n: number): number {\n  return n * 3\n}\n',
    'test/price.test.ts': `${TEST_HEADER}import { price } from '../src/price.ts'\n\ntest('price is still a number', () => {\n  assert.equal(typeof price(2), 'number')\n})\n`,
    // A test of a constant: no changed function picks it.
    'test/limits.test.ts': passing('the limit is ten'),
    // A helper beside the tests is no test: run as one, it would never end.
    'test/fixtures/server.mjs': 'setInterval(() => {}, 1000)\n',
    // A Ruby test in a repository whose only command is node's.
    'test/models/cart_test.rb': 'class CartTest\nend\n',
  })
  git('add', '-A')
  git('commit', '--quiet', '-m', 'Triple the price')
  const head = git('rev-parse', 'HEAD')
  const changedTests = ['test/price.test.ts', 'test/limits.test.ts', 'test/fixtures/server.mjs', 'test/models/cart_test.rb']
  const diffs = await gitRepo(dir).diffs(base, head)
  const prove = (nodes: ProofNode[], candidates: Record<string, TestCandidate[]>) =>
    runProof({ cwd: dir, head, nodes, candidates, runbook: detectRunbook(dir), diffs, changedTests, doublePatterns: DOUBLES, timeoutMs: 10_000 })
  const byNode = (runs: readonly TestRun[]) => runs.map((run) => [run.kind, run.node ?? '', run.tests.join(' '), run.failed.join(' ')])
  const notTaken = 'this review runs tests with the test script in package.json runs node --test, which does not take it.'

  // A change of tests alone: nothing to prove, and its tests run at its commit.
  const alone = await prove([], {})
  assert.deepEqual(byNode(alone.runs), [['baseline', '', 'test/price.test.ts test/limits.test.ts', ''], ['baseline', '', 'test/price.test.ts', ''], ['baseline', '', 'test/limits.test.ts', '']])
  assert.deepEqual(alone.notRun, [{ path: 'test/models/cart_test.rb', why: notTaken }])

  // A changed test a definition picked is checked alongside tests nobody picked, then alone.
  const node: ProofNode = { id: 'n1', symbol: 'price', kind: 'function', path: 'src/price.ts', lines: [1, 3], change: 'modified' }
  const picked = await prove([node], { n1: [candidate('test/price.test.ts', false, true)] })
  assert.deepEqual(byNode(picked.runs)[0], ['baseline', '', 'test/price.test.ts test/limits.test.ts', ''])
  assert.equal(git('status', '--porcelain'), '', 'the checkout is the change again')
})

test('a run that could not start, was stopped or ran no test fails no file and says why, so it passes none', async (t) => {
  const dir = tempDir(t, 'proof-no-test-ran')
  const mark = join(tempDir(t, 'proof-mark'), 'started')
  const git = gitIn(dir)
  git('init', '--quiet', '--initial-branch=main')
  writeIn(dir, {
    'package.json': JSON.stringify({ type: 'module' }),
    // Says what the mode asks: gems missing, no test found, nothing run by minitest, or a run that hangs once started.
    'runner.mjs': fileOf(
      "import { writeFileSync } from 'node:fs'",
      'const files = process.argv.slice(2)',
      'const mode = process.env.MODE',
      "if (mode === 'gems') { console.error('Could not find rails-8.1.3.1 in locally installed gems (Bundler::GemNotFound)'); process.exit(1) }",
      "if (mode === 'none') { console.log('No test files found, exiting with code 1'); process.exit(1) }",
      "if (mode === 'zero') { console.log('0 runs, 0 assertions, 0 failures, 0 errors, 0 skips'); process.exit(0) }",
      "if (mode === 'split' && files.length > 1) process.exit(1)",
      "if (mode === 'split' && files[0].startsWith('test/a')) { console.log('1 runs, 1 assertions, 0 failures, 0 errors, 0 skips'); process.exit(0) }",
      "if (mode === 'rack') { console.error(\"Could not find gem 'rack (= 3.2.9)' in locally installed gems. (Bundler::GemNotFound)\"); process.exit(1) }",
      "if (mode === 'skip') { console.log('1 runs, 0 assertions, 0 failures, 0 errors, 1 skips'); process.exit(0) }",
      "if (mode === 'partial') { console.log('2 runs, 1 assertions, 0 failures, 0 errors, 1 skips'); process.exit(0) }",
      "if (mode === 'unclear') process.exit(1)",
      "if (mode === 'silent') process.exit(0)",
      "if (mode === 'failure') { console.log('1 runs, 1 assertions, 1 failures, 0 errors, 0 skips'); process.exit(1) }",
      "writeFileSync(process.env.MARK, files.join(' '))",
      'setInterval(() => {}, 1000)',
    ),
  })
  git('add', '-A')
  git('commit', '--quiet', '-m', 'Start')
  writeIn(dir, { 'test/a.test.js': '// a\n', 'test/b.test.js': '// b\n', 'test/c.test.js': '// c\n' })
  git('add', '-A')
  git('commit', '--quiet', '-m', 'Add tests')
  const head = git('rev-parse', 'HEAD')
  const changedTests = ['test/a.test.js', 'test/b.test.js', 'test/c.test.js']
  const prove = (mode: string, signal?: AbortSignal) =>
    runProof({
      cwd: dir,
      head,
      nodes: [],
      candidates: {},
      runbook: detectRunbook(dir, { command: [process.execPath, 'runner.mjs'], env: { MODE: mode, MARK: mark } }),
      diffs: [],
      changedTests,
      doublePatterns: DOUBLES,
      timeoutMs: 20_000,
      ...(signal ? { signal } : {}),
    })
  const told = (runs: readonly TestRun[]) => runs.map((run) => [run.tests.join(' '), run.failed.join(' '), run.not_run ?? ''])
  const all = changedTests.join(' ')

  assert.deepEqual(told((await prove('gems')).runs), [[all, '', 'the test command could not start here (Could not find rails-8.1.3.1 in locally installed gems (Bundler::GemNotFound)).']])
  const blocked = await prove('rack')
  assert.deepEqual(blocked.runs.map(run => [run.outcome, run.failed]), [['setup-failed', []]])
  assert.match(blocked.runs[0]!.not_run!, /rack.*3\.2\.9/)
  assert.deepEqual(blocked.findings, [])
  for (const [mode, expected] of [['skip', 'skipped'], ['partial', 'passed-with-skips'], ['silent', 'inconclusive'], ['unclear', 'inconclusive'], ['failure', 'failed']]) {
    const proof = await prove(mode!)
    assert.deepEqual([...new Set(proof.runs.map(run => run.outcome))], [expected])
    assert.equal(proof.findings.filter(f => f.rule === 'failing-test').length, mode === 'failure' ? changedTests.length : 0)
  }
  // Run alone, each file is seen to hold no test the runner runs.
  const none = 'the test runner found no test to run.'
  assert.deepEqual(told((await prove('none')).runs), [[all, '', none], ['test/a.test.js', '', none], ['test/b.test.js', '', none], ['test/c.test.js', '', none]])
  assert.deepEqual(told((await prove('zero')).runs), [[all, '', none], ['test/a.test.js', '', none], ['test/b.test.js', '', none], ['test/c.test.js', '', none]])

  const stopWhenStarted = () => {
    const controller = new AbortController()
    rmSync(mark, { force: true })
    const timer = setInterval(() => {
      if (existsSync(mark)) controller.abort()
    }, 50)
    t.after(() => clearInterval(timer))
    return controller.signal
  }
  assert.deepEqual(told((await prove('hang', stopWhenStarted())).runs), [[all, '', 'the proof was stopped.']])
  // The batch failed, so each file runs alone: a passes, b is stopped, and c never runs, so the batch says nothing of it.
  assert.deepEqual(told((await prove('split', stopWhenStarted())).runs), [
    [all, '', 'the proof was stopped.'],
    ['test/a.test.js', '', ''],
    ['test/b.test.js', '', 'the proof was stopped.'],
  ])
  assert.equal(git('status', '--porcelain'), '', 'the checkout is clean')
})

test('each test file goes to the command that takes it, and a command that cannot start stops only its own files', async (t) => {
  const dir = tempDir(t, 'proof-two-commands')
  const git = gitIn(dir)
  git('init', '--quiet', '--initial-branch=main')
  // Stands in for Rails: it says it ran each file it was given, or that its gems are missing.
  const rails = (starts: boolean) =>
    starts
      ? fileOf('#!/usr/bin/env node', 'const files = process.argv.slice(3)', 'console.log(`${files.length} runs, ${files.length} assertions, 0 failures, 0 errors, 0 skips`)')
      : fileOf('#!/usr/bin/env node', "console.error('Could not find rails-8.1.3.1 in locally installed gems (Bundler::GemNotFound)')", 'process.exit(1)')
  const cart = (factor: number) => `export function total(n) {\n  return n * ${factor}\n}\n`
  writeIn(dir, {
    'bin/rails': rails(true),
    'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }),
    'app/javascript/cart.js': cart(2),
    'test/test_helper.rb': '',
  })
  chmodSync(join(dir, 'bin/rails'), 0o755)
  git('add', '-A')
  git('commit', '--quiet', '-m', 'Start')
  const base = git('rev-parse', 'HEAD')
  writeIn(dir, {
    'app/javascript/cart.js': cart(3),
    'test/javascript/cart.test.js': `${TEST_HEADER}import { total } from '../../app/javascript/cart.js'\n\ntest('triples', () => {\n  assert.equal(total(2), 6)\n})\n`,
    'test/models/cart_test.rb': 'class CartTest\nend\n',
    'test/cart_test.py': 'def test_cart(): pass\n',
  })
  git('add', '-A')
  git('commit', '--quiet', '-m', 'Triple the total')
  const head = git('rev-parse', 'HEAD')
  const node: ProofNode = { id: 'n1', symbol: 'total', kind: 'function', path: 'app/javascript/cart.js', lines: [1, 3], change: 'modified' }
  const prove = async (at: string) =>
    runProof({
      cwd: dir,
      head: at,
      nodes: [node],
      candidates: { n1: [candidate('test/javascript/cart.test.js', false, true)] },
      runbook: detectRunbooks(dir),
      diffs: await gitRepo(dir).diffs(base, at),
      changedTests: ['test/javascript/cart.test.js', 'test/models/cart_test.rb', 'test/cart_test.py'],
      doublePatterns: DOUBLES,
      timeoutMs: 10_000,
    })
  const told = (runs: readonly TestRun[]) => runs.map((run) => [run.kind, run.command.split(' ')[0] === process.execPath ? 'node' : basename(run.command.split(' ')[0]!), run.tests.join(' '), run.failed.join(' '), run.not_run ?? ''])
  const notTaken = { path: 'test/cart_test.py', why: 'this review runs tests with bin/rails with a test folder and the test script in package.json runs node --test, which do not take it.' }

  // One run for each command, in the order the runbooks were found.
  const both = await prove(head)
  assert.deepEqual(told(both.runs).slice(0, 2), [
    ['baseline', 'rails', 'test/models/cart_test.rb', '', ''],
    ['baseline', 'node', 'test/javascript/cart.test.js', '', ''],
  ])
  assert.equal(both.nodes.n1?.value, 'isolated', 'the JavaScript test proves the JavaScript change')
  assert.deepEqual(both.notRun, [notTaken])

  // Rails cannot start here: its tests say why, and the JavaScript ones still run and prove the change.
  writeIn(dir, { 'bin/rails': rails(false) })
  git('commit', '--quiet', '-am', 'Rails without its gems')
  const broken = await prove(git('rev-parse', 'HEAD'))
  assert.deepEqual(told(broken.runs).slice(0, 2), [
    ['baseline', 'rails', 'test/models/cart_test.rb', '', 'the test command could not start here (Could not find rails-8.1.3.1 in locally installed gems (Bundler::GemNotFound)).'],
    ['baseline', 'node', 'test/javascript/cart.test.js', '', ''],
  ])
  assert.equal(broken.nodes.n1?.value, 'isolated')
  assert.deepEqual(broken.notRun, [notTaken])
  assert.equal(git('status', '--porcelain'), '', 'the checkout is the change again')
})

test('a test command that dies before any test runs did not fail a test: it could not start, and says why', () => {
  // As stored for a real review: the pull request's commit asked for gems that are not installed here.
  const bundler = [
    "/gems/bundler-4.0.13/lib/bundler/definition.rb:703:in 'Bundler::Definition#materialize': Could not find rails-8.1.3.1, actioncable-8.1.3.1 in locally installed gems (Bundler::GemNotFound)",
    "\tfrom /gems/bundler-4.0.13/lib/bundler/definition.rb:240:in 'Bundler::Definition#specs'",
    "\tfrom /work/shop/bin/rails:3:in '<main>'",
  ].join('\n')
  assert.equal(couldNotStart(bundler, 1), 'Could not find rails-8.1.3.1, actioncable-8.1.3.1 in locally installed gems (Bundler::GemNotFound)')
  assert.equal(couldNotStart("Error: Cannot find module '/work/shop/node_modules/vitest/vitest.mjs'\n    at node:internal/modules", 1), "Error: Cannot find module '/work/shop/node_modules/vitest/vitest.mjs'")
  // Tests ran and some failed or raised: that is a result, whatever else the output holds.
  assert.equal(couldNotStart('LoadError: cannot load such file -- foo\n\n37 tests, 90 assertions, 0 failures, 18 errors, 0 skips', 1), null)
  assert.equal(couldNotStart('ℹ tests 3\nℹ fail 1\nError: Cannot find module x', 1), null)
  // A plain failure with nothing about starting, and a run that passed.
  assert.equal(couldNotStart('something went wrong', 1), null)
  assert.equal(couldNotStart(bundler, 0), null)
})

test('checkParses parses UTF-8 Ruby files on stdin even under a C locale', async () => {
  const prevLcAll = process.env.LC_ALL
  const prevLang = process.env.LANG
  process.env.LC_ALL = 'C'
  delete process.env.LANG
  try {
    const original = 'def greet\n  "Olá — não use <a>"\nend\n'
    const changed = 'def greet\n  "Você é bem-vindo"\nend\n'
    const broken = 'def greet(\n  "Olá"\nend\n'
    assert.equal(await checkParses('app/models/bot.rb', original, changed), null)
    assert.match((await checkParses('app/models/bot.rb', original, broken)) ?? '', /would not parse/)
    // .rake files use Ruby syntax too and must parse and probe cleanly.
    const rake = 'namespace :updates do\n  task topic_followers: :environment do\n    puts "olá"\n  end\nend\n'
    assert.equal(await checkParses('lib/tasks/updates.rake', rake, rake.replace('olá', 'oi')), null)
    const probed = probeNode('def sync_topic\n  true\nend\n', { id: 'n1', path: 'lib/tasks/updates.rake', lines: [1, 3] })
    assert.ok('text' in probed && probed.text.includes('change-review probe n1'))
  } finally {
    if (prevLcAll === undefined) delete process.env.LC_ALL
    else process.env.LC_ALL = prevLcAll
    if (prevLang !== undefined) process.env.LANG = prevLang
  }
})
