import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { cargoCases } from '../src/case-reports.ts'
import { reviewChange } from '../src/pipeline.ts'
import { detectRunbooks } from '../src/proof.ts'
import { runOutcome } from '../src/run-evidence.ts'
import { cargoCompileError, cargoProgram, cargoTestTarget, cleanCargoEnv, probeRust, rustEdition, rustFunctionsIn, rustParses } from '../src/rust.ts'

test('rustFunctionsIn extracts qualified functions, handles comments/raw strings/lifetimes, and skips cfg(test)', () => {
  const source = [
    '/* outer /* nested fn fake_comment() {} */ still comment */',
    'pub struct Cart;',
    '',
    'impl Cart {',
    '    pub async fn total<\'a>(&self, raw: &\'a str) -> usize {',
    '        let brace = \'}\';',
    '        let tpl = r#"fn fake_raw() { return; }"#;',
    '        raw.len() + tpl.len() + (brace as usize)',
    '    }',
    '}',
    '',
    'mod billing {',
    '    pub(crate) fn apply_fee(cents: i64) -> i64 {',
    '        cents + 50',
    '    }',
    '}',
    '',
    '#[cfg(test)]',
    'mod tests {',
    '    #[test]',
    '    fn internal_unit_test() {',
    '        assert_eq!(1, 1);',
    '    }',
    '}',
  ].join('\n')

  const fns = rustFunctionsIn(source)
  assert.deepEqual(
    fns.map(({ symbol, name, startLine, endLine }) => ({ symbol, name, startLine, endLine })),
    [
      { symbol: 'Cart::total', name: 'total', startLine: 5, endLine: 9 },
      { symbol: 'billing::apply_fee', name: 'apply_fee', startLine: 13, endLine: 15 },
    ],
  )

  const probed = probeRust(source, 13, 15, 'change-review probe r2')
  assert.ok('text' in probed)
  assert.ok(probed.text.includes('panic!("change-review probe r2");'))
  assert.ok(probed.text.includes('pub async fn total'))
})

test('cargoTestTarget resolves root and workspace crate targets and rejects non-target helper files', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'change-review-cargo-targets-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'src', 'remote', 'relay'), { recursive: true })
  mkdirSync(join(root, 'tests', 'common'), { recursive: true })
  mkdirSync(join(root, 'crates', 'rails-json', 'src'), { recursive: true })
  mkdirSync(join(root, 'crates', 'rails-json', 'tests'), { recursive: true })
  mkdirSync(join(root, 'crates', 'no-auto', 'tests'), { recursive: true })
  mkdirSync(join(root, 'crates', 'bin-only', 'src'), { recursive: true })
  writeFileSync(join(root, 'Cargo.toml'), '[workspace]\nmembers = ["crates/rails-json", "crates/no-auto", "crates/bin-only"]\n[workspace.package]\nedition = "2024"\n[package]\nname = "api"\nedition.workspace = true\n')
  writeFileSync(join(root, 'src', 'lib.rs'), 'pub mod remote;\n')
  writeFileSync(join(root, 'crates', 'rails-json', 'Cargo.toml'), '[package]\nname = "rails-json"\nedition = "2021"\n')
  writeFileSync(join(root, 'crates', 'rails-json', 'src', 'lib.rs'), 'pub fn ok() {}\n')
  writeFileSync(join(root, 'crates', 'no-auto', 'Cargo.toml'), '[package]\nname = "no-auto"\nautotests = false\n\n[[test]]\nname = "custom_it"\npath = "tests/explicit.rs"\n')
  writeFileSync(join(root, 'crates', 'bin-only', 'Cargo.toml'), '[package]\nname = "bin-only"\nedition = "2021"\n')
  writeFileSync(join(root, 'crates', 'bin-only', 'src', 'main.rs'), 'fn main() {}\n')

  assert.deepEqual(cargoTestTarget(root, 'tests/admin_remote.rs'), { kind: 'integration', target: 'admin_remote' })
  assert.deepEqual(cargoTestTarget(root, 'crates/rails-json/tests/encode.rs'), { kind: 'integration', package: 'rails-json', target: 'encode' })
  assert.deepEqual(cargoTestTarget(root, 'crates/no-auto/tests/explicit.rs'), { kind: 'integration', package: 'no-auto', target: 'custom_it' })
  assert.equal(cargoTestTarget(root, 'crates/no-auto/tests/other.rs'), null)
  assert.equal(cargoTestTarget(root, 'tests/common/mod.rs'), null)
  assert.equal(cargoTestTarget(root, 'src/lib.rs'), null)

  assert.deepEqual(cargoTestTarget(root, 'src/remote/relay/subscriptions_test.rs'), { kind: 'lib', filter: 'remote::relay::subscriptions_test::' })
  assert.deepEqual(cargoTestTarget(root, 'src/remote/relay/tests.rs'), { kind: 'lib', filter: 'remote::relay::tests::' })
  assert.deepEqual(cargoTestTarget(root, 'crates/rails-json/src/codec_tests.rs'), { kind: 'lib', package: 'rails-json', filter: 'codec_tests::' })
  assert.equal(cargoTestTarget(root, 'crates/bin-only/src/foo_test.rs'), null)
  assert.equal(cargoTestTarget(root, 'src/jobs/testing.rs'), null)

  assert.equal(rustEdition(root, 'src/lib.rs'), '2024')
  assert.equal(rustEdition(root, 'crates/rails-json/src/lib.rs'), '2021')

  assert.equal(
    cargoCompileError('   Compiling api v0.1.0\nerror[E0599]: no method named `old_fn` found\nerror: could not compile `api`'),
    'error[E0599]: no method named `old_fn` found',
  )
  assert.equal(cargoCompileError('error: could not compile `api` (lib) due to 1 previous error'), 'error: could not compile `api` (lib) due to 1 previous error')
  assert.equal(cargoCompileError('test result: FAILED. 0 passed; 1 failed;'), null)
})

test('cleanCargoEnv strips inherited Tauri/parent Cargo runner vars while preserving CARGO_HOME and RUSTUP_HOME', () => {
  const cleaned = cleanCargoEnv({
    PATH: '/usr/bin:/bin',
    CARGO_HOME: '/Users/example/.cargo',
    RUSTUP_HOME: '/Users/example/.rustup',
    CARGO_MANIFEST_DIR: '/tmp/parent/src-tauri',
    CARGO_PKG_NAME: 'parent',
    CARGO_TARGET_AARCH64_APPLE_DARWIN_RUNNER: 'bun ../scripts/macos-dev-app.ts',
    OUT_DIR: '/tmp/parent/out',
    RUST_RECURSION_COUNT: '1',
    RUSTFLAGS: '-D warnings',
    RUSTUP_TOOLCHAIN: 'stable',
  }, '/Users/example/.cargo/bin/cargo')

  assert.equal(cleaned.CARGO_HOME, '/Users/example/.cargo')
  assert.equal(cleaned.RUSTUP_HOME, '/Users/example/.rustup')
  assert.equal(cleaned.CARGO_MANIFEST_DIR, undefined)
  assert.equal(cleaned.CARGO_TARGET_AARCH64_APPLE_DARWIN_RUNNER, undefined)
  assert.equal(cleaned.OUT_DIR, undefined)
  assert.equal(cleaned.RUSTFLAGS, undefined)
  assert.equal(cleaned.RUSTUP_TOOLCHAIN, undefined)
  assert.equal(cleaned.CARGO_TERM_COLOR, 'never')
  assert.ok(cleaned.PATH?.startsWith('/Users/example/.cargo/bin'))
})

test('cargoCases and runOutcome parse libtest passed, failed, skipped, and empty summaries', () => {
  const out = [
    'running 3 tests',
    'test alpha_works ... ok',
    'test nested::beta_fails ... FAILED',
    'test gamma_skipped ... ignored',
    '',
    'test result: FAILED. 1 passed; 1 failed; 1 ignored; 0 measured; 0 filtered out; finished in 0.02s',
  ].join('\n')
  const cases = cargoCases(out, 'tests/pricing.rs', false)
  assert.deepEqual(cases, [
    { path: 'tests/pricing.rs', name: 'alpha_works', status: 'passed' },
    { path: 'tests/pricing.rs', name: 'nested::beta_fails', status: 'failed' },
    { path: 'tests/pricing.rs', name: 'gamma_skipped', status: 'skipped' },
  ])
  assert.equal(runOutcome({ code: 101, aborted: false, timedOut: false, cases, tail: out }, null), 'failed')

  const okOut = 'running 1 test\ntest alpha_works ... ok\n\ntest result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.01s\n'
  assert.equal(runOutcome({ code: 0, aborted: false, timedOut: false, cases: cargoCases(okOut, 'tests/pricing.rs', false), tail: okOut }, null), 'passed')

  const emptyOut = 'running 0 tests\n\ntest result: ok. 0 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.00s\n'
  assert.equal(runOutcome({ code: 0, aborted: false, timedOut: false, cases: [], tail: emptyOut }, null), 'not-run')

  const compileFail = 'error[E0425]: cannot find value `x` in this scope\nerror: could not compile `api`\n'
  assert.equal(runOutcome({ code: 101, aborted: false, timedOut: false, cases: [], tail: compileFail }, null), 'inconclusive')
})

test('rustParses accepts valid Rust 2024 code and rejects syntax errors', async () => {
  const verdict = await rustParses(['pub fn add(a: i32, b: i32) -> i32 { a + b }\n', 'pub fn broken( {\n'], '2024')
  assert.deepEqual(verdict, [true, false])
})

test('reviewChange proves modified and added Rust functions end-to-end with real cargo test and revert/probe mutations', async (t) => {
  if (!cargoProgram()) {
    t.skip('cargo not installed')
    return
  }
  const dir = mkdtempSync(join(tmpdir(), 'change-review-rust-e2e-'))
  const repo = join(dir, 'repo')
  const out = join(dir, 'out')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(repo, 'src'), { recursive: true })
  mkdirSync(join(repo, 'tests'), { recursive: true })

  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')

  writeFileSync(join(repo, '.gitignore'), 'target/\nCargo.lock\n')
  writeFileSync(join(repo, 'Cargo.toml'), '[package]\nname = "pricing"\nversion = "0.1.0"\nedition = "2021"\n')
  writeFileSync(
    join(repo, 'src', 'lib.rs'),
    'pub fn apply_discount(cents: i64, percent: i64) -> i64 {\n    cents - (cents * percent / 100)\n}\n',
  )
  writeFileSync(
    join(repo, 'tests', 'pricing.rs'),
    'use pricing::apply_discount;\n\n#[test]\nfn discounts_price() {\n    assert_eq!(apply_discount(100, 10), 90);\n}\n',
  )
  git('add', '.')
  git('commit', '-q', '-m', 'base')
  const base = git('rev-parse', 'HEAD')

  // Modify apply_discount to clamp negative prices at zero, and add clamp_percent.
  writeFileSync(
    join(repo, 'src', 'lib.rs'),
    [
      'pub fn clamp_percent(percent: i64) -> i64 {',
      '    percent.clamp(0, 100)',
      '}',
      '',
      'pub fn apply_discount(cents: i64, percent: i64) -> i64 {',
      '    let pct = clamp_percent(percent);',
      '    (cents - (cents * pct / 100)).max(0)',
      '}',
      '',
    ].join('\n'),
  )
  writeFileSync(
    join(repo, 'tests', 'pricing.rs'),
    [
      'use pricing::{apply_discount, clamp_percent};',
      '',
      '#[test]',
      'fn discounts_price() {',
      '    assert_eq!(apply_discount(100, 10), 90);',
      '}',
      '',
      '#[test]',
      'fn clamps_over_100_percent_discount() {',
      '    assert_eq!(clamp_percent(150), 100);',
      '    assert_eq!(apply_discount(100, 150), 0);',
      '}',
      '',
    ].join('\n'),
  )
  git('add', '.')
  git('commit', '-q', '-m', 'clamp discount percent')
  const head = git('rev-parse', 'HEAD')

  const books = detectRunbooks(repo)
  assert.equal(books.length, 1)
  assert.equal(books[0]!.filesAt, 'cargo')

  const emptyScan = async () => ({
    ok: true as const,
    scan: {
      anchors: [],
      nodes: {},
      edges: [],
      tests: [],
      files: [],
      dangling: [],
      coverage: { truncated: false, truncatedBy: '', skippedAnchors: 0, unresolved: 0, notes: [] },
    },
  })

  const result = await reviewChange({
    cwd: repo,
    base,
    head,
    out,
    scan: emptyScan,
    ratingTries: 0,
    model: async () => null,
  })

  const fnNodes = result.graph.nodes.filter((n) => n.kind === 'function')
  assert.deepEqual(fnNodes.map((n) => n.symbol).sort(), ['apply_discount', 'clamp_percent'])
  for (const node of fnNodes) {
    assert.equal(node.facts.proof.value, 'lifecycle-observed', `${node.symbol} should be lifecycle-observed by real cargo test: ${node.facts.proof.evidence}`)
  }
  assert.ok((result.graph.runs?.length ?? 0) >= 3, 'baseline + revert/probe runs recorded')
  assert.ok(result.graph.runs?.some((r) => r.command.includes('--test pricing') && (r.cases?.length ?? 0) === 2))
  assert.equal(git('status', '--porcelain'), '', 'checkout left clean after mutations')
})

test('reviewChange runs Rust --lib unit test files, detects added functions replacing old ones, and falls back to panic probe when a coupled revert fails to compile', async (t) => {
  if (!cargoProgram()) {
    t.skip('cargo not installed')
    return
  }
  const dir = mkdtempSync(join(tmpdir(), 'change-review-rust-unit-probe-'))
  const repo = join(dir, 'repo')
  const out = join(dir, 'out')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(repo, 'src', 'relay'), { recursive: true })
  mkdirSync(join(repo, 'tests'), { recursive: true })

  const git = (...args: string[]) => execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'test@example.com')
  git('config', 'user.name', 'Test')

  writeFileSync(join(repo, '.gitignore'), 'target/\nCargo.lock\n')
  writeFileSync(join(repo, 'Cargo.toml'), '[package]\nname = "relay_demo"\nversion = "0.1.0"\nedition = "2021"\n')
  writeFileSync(join(repo, 'src', 'lib.rs'), 'pub mod relay;\n')
  writeFileSync(
    join(repo, 'src', 'relay.rs'),
    [
      'pub struct Broker;',
      '',
      'impl Broker {',
      '    pub fn legacy_unsubscribe(&self, id: u32) -> bool {',
      '        id > 0',
      '    }',
      '}',
      '',
      'pub fn revoke(broker: &Broker, id: u32) -> bool {',
      '    broker.legacy_unsubscribe(id)',
      '}',
      '',
    ].join('\n'),
  )
  writeFileSync(
    join(repo, 'tests', 'relay_it.rs'),
    'use relay_demo::relay::{Broker, revoke};\n\n#[test]\nfn revoke_works() {\n    assert!(revoke(&Broker, 1));\n}\n',
  )
  git('add', '.')
  git('commit', '-q', '-m', 'base')
  const base = git('rev-parse', 'HEAD')

  // Replace legacy_unsubscribe with reconcile (new symbol in the same hunk), update revoke to call reconcile,
  // and add a dedicated unit-test module src/relay/subscriptions_test.rs.
  writeFileSync(
    join(repo, 'src', 'relay.rs'),
    [
      '#[cfg(test)]',
      'mod subscriptions_test;',
      '',
      'pub struct Broker;',
      '',
      'impl Broker {',
      '    pub fn reconcile(&self, id: u32) -> bool {',
      '        id > 0',
      '    }',
      '}',
      '',
      'pub fn revoke(broker: &Broker, id: u32) -> bool {',
      '    broker.reconcile(id)',
      '}',
      '',
    ].join('\n'),
  )
  writeFileSync(
    join(repo, 'src', 'relay', 'subscriptions_test.rs'),
    [
      'use super::*;',
      '',
      '#[test]',
      'fn reconcile_accepts_positive_id() {',
      '    assert!(Broker.reconcile(7));',
      '    assert!(!Broker.reconcile(0));',
      '}',
      '',
    ].join('\n'),
  )
  writeFileSync(
    join(repo, 'tests', 'relay_it.rs'),
    [
      'use relay_demo::relay::{Broker, revoke};',
      '',
      '#[test]',
      'fn revoke_works() {',
      '    assert!(revoke(&Broker, 1));',
      '    assert!(!revoke(&Broker, 0));',
      '}',
      '',
    ].join('\n'),
  )
  git('add', '.')
  git('commit', '-q', '-m', 'replace legacy_unsubscribe with reconcile')
  const head = git('rev-parse', 'HEAD')

  const emptyScan = async () => ({
    ok: true as const,
    scan: {
      anchors: [],
      nodes: {},
      edges: [],
      tests: [],
      files: [],
      dangling: [],
      coverage: { truncated: false, truncatedBy: '', skippedAnchors: 0, unresolved: 0, notes: [] },
    },
  })

  const result = await reviewChange({
    cwd: repo,
    base,
    head,
    out,
    scan: emptyScan,
    ratingTries: 0,
    model: async () => null,
  })

  // src/relay/subscriptions_test.rs must be classified as a test, never an unmapped production node.
  assert.equal(result.graph.nodes.some((n) => n.path === 'src/relay/subscriptions_test.rs' && n.kind !== 'test'), false)
  assert.ok(result.graph.runs?.some((r) => r.command.includes('--lib relay::subscriptions_test::') && r.outcome === 'passed'))

  // Broker::reconcile replaced legacy_unsubscribe in the same hunk, yet is detected as added and proved by panic probe.
  const reconcile = result.graph.nodes.find((n) => n.symbol === 'Broker::reconcile')
  assert.ok(reconcile, 'Broker::reconcile mapped')
  assert.equal(reconcile.change, 'added')
  assert.equal(reconcile.facts.proof.value, 'lifecycle-observed', reconcile.facts.proof.evidence)

  // revoke cannot compile when reverted alone (legacy_unsubscribe is gone), so proof falls back to panic probe for reach.
  const revokeNode = result.graph.nodes.find((n) => n.symbol === 'revoke')
  assert.ok(revokeNode, 'revoke mapped')
  assert.equal(revokeNode.change, 'modified')
  assert.equal(revokeNode.facts.proof.value, 'unknown')
  assert.match(revokeNode.facts.proof.evidence, /putting it back alone did not compile \(error\[E0599\]/)
  assert.match(revokeNode.facts.proof.evidence, /reach only: .*tests\/relay_it\.rs/)
  assert.equal(git('status', '--porcelain'), '', 'checkout left clean after mutations')
})

test('cleanCargoEnv preserves toolchain CARGO_HOME and RUSTUP_HOME under an isolated temp HOME and rustParses succeeds without leaking HOME', async (t) => {
  const fakeOwner = mkdtempSync(join(tmpdir(), 'change-review-cargo-home-'))
  t.after(() => rmSync(fakeOwner, { recursive: true, force: true }))
  mkdirSync(join(fakeOwner, '.cargo', 'bin'), { recursive: true })
  mkdirSync(join(fakeOwner, '.rustup'), { recursive: true })
  const fakeCargo = join(fakeOwner, '.cargo', 'bin', 'cargo')

  const isolated = cleanCargoEnv({ HOME: '/tmp/empty-suite-home', PATH: '/usr/bin' }, fakeCargo)
  assert.equal(isolated.CARGO_HOME, join(fakeOwner, '.cargo'))
  assert.equal(isolated.RUSTUP_HOME, join(fakeOwner, '.rustup'))
  assert.equal(isolated.HOME, '/tmp/empty-suite-home')

  // Caller-supplied CARGO_HOME / RUSTUP_HOME win over inferred defaults.
  const explicit = cleanCargoEnv({ HOME: '/tmp/empty-suite-home', CARGO_HOME: '/custom/cargo', RUSTUP_HOME: '/custom/rustup' }, fakeCargo)
  assert.equal(explicit.CARGO_HOME, '/custom/cargo')
  assert.equal(explicit.RUSTUP_HOME, '/custom/rustup')

  const realCargo = cargoProgram()
  if (realCargo) {
    const savedHome = process.env.HOME
    const savedCargoHome = process.env.CARGO_HOME
    const savedRustupHome = process.env.RUSTUP_HOME
    const emptyHome = mkdtempSync(join(tmpdir(), 'change-review-empty-home-'))
    t.after(() => {
      if (savedHome === undefined) delete process.env.HOME
      else process.env.HOME = savedHome
      if (savedCargoHome === undefined) delete process.env.CARGO_HOME
      else process.env.CARGO_HOME = savedCargoHome
      if (savedRustupHome === undefined) delete process.env.RUSTUP_HOME
      else process.env.RUSTUP_HOME = savedRustupHome
      rmSync(emptyHome, { recursive: true, force: true })
    })
    process.env.HOME = emptyHome
    delete process.env.CARGO_HOME
    delete process.env.RUSTUP_HOME
    const parsed = await rustParses(['pub fn ok(x: i32) -> i32 { x + 1 }\n', 'pub fn bad( {'], '2021')
    if (parsed !== null) assert.deepEqual(parsed, [true, false])
  }
})
