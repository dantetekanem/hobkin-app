import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { buildArguments, checkedSetupStep, lockedConsole, qaEnvironment, releaseCheckEnvironment, remappedRustflags, tauriEnvironment } from '../../scripts/package/build.ts'
import { binaryUserPathProblems, fileProblems } from '../../scripts/package/check.ts'
import { resolveHome } from '../src/home.ts'

const REPO = resolve(import.meta.dirname, '..', '..')
const named = ['--chip', 'aarch64', '--commit', 'abc123']

test('the release check runs as the desktop app of an isolated user, not a development home', () => {
  const trial = resolve('/sandbox', 'release-check')
  const env = releaseCheckEnvironment(trial)
  const { root, real } = resolveHome({ home: env.HOBKIN_CLIENT_HOME, userHome: env.HOME, env: {} })
  assert.equal(real, true, 'a signed-out desktop must be eligible for setup status')
  assert.equal(root, join(trial, 'user', '.hobkin'))
  assert.equal(env.CFFIXED_USER_HOME, env.HOME)
  assert.equal(env.PI_CODING_AGENT_DIR, join(trial, 'pi'))
  assert.equal(resolveHome({ home: root, userHome: '/another-user', env: {} }).real, false)
  assert.equal('HOBKIN_HOME' in env, false)
  assert.equal('TAURI_SIGNING_PRIVATE_KEY' in env, false)
})

test('a locked build needs the authenticated mounted greeting, never just a connected or hidden window', () => {
  const console = { kCGSSessionUserIDKey: 123, kCGSSessionOnConsoleKey: true, kCGSessionLoginDoneKey: true, CGSSessionScreenIsLocked: true }
  assert.equal(lockedConsole([console], 123), true)
  for (const entry of [null, {}, { ...console, kCGSSessionOnConsoleKey: false }, { ...console, kCGSessionLoginDoneKey: false }, { ...console, CGSSessionScreenIsLocked: false }]) assert.equal(lockedConsole([entry], 123), false)
  assert.equal(lockedConsole([console], 321), false)
  const covered = { mounted: 'hello', visible: false }
  assert.equal(checkedSetupStep(covered, false), null)
  assert.equal(checkedSetupStep(covered, true), 'hello (mounted behind lock screen)')
  for (const bad of [null, {}, { ok: true }, { ok: false, ...covered }, { ...covered, visible: true }, { ...covered, mounted: 'connect' }, { ok: true, view: { screen: 'setup' } }]) {
    assert.equal(checkedSetupStep(bad, true), null)
  }
  const view = { screen: 'setup', visible: true, overlay: 'setup', setupControls: { step: 'hello', op: 'status', line: 0, effect: 'inspected' } }
  assert.equal(checkedSetupStep({ ok: true, view }, false), 'hello')
  assert.equal(checkedSetupStep({ ok: true, view: { ...view, visible: false } }, true), null)
})

test('builds accept only active macOS targets', () => {
  assert.throws(() => buildArguments(['--chip', 'x86_64', '--commit', 'abc123']), /--chip is aarch64\./)
})

test('a build works in a folder Spotlight never indexes', () => {
  assert.deepEqual(buildArguments(named), { chip: 'aarch64', commit: 'abc123', work: join(REPO, 'dist', 'build.noindex') })
})

test('a build works in the folder --work names, as it is named', () => {
  assert.equal(buildArguments([...named, '--work', '/tmp/somewhere']).work, '/tmp/somewhere')
})

test('release and QA build environments remap home, Cargo and source paths while preserving existing RUSTFLAGS', () => {
  const parent = {
    HOME: '/Users/builder',
    CARGO_HOME: '/Users/builder/.cargo-custom',
    RUSTFLAGS: '-C target-cpu=apple-m1',
    PATH: '/usr/bin:/bin',
  }
  const source = '/Users/builder/work/src'
  const expected = [
    '-C target-cpu=apple-m1',
    '--remap-path-prefix=/Users/builder=/home',
    '--remap-path-prefix=/Users/builder/.cargo-custom=/cargo',
    '--remap-path-prefix=/Users/builder/work/src=/src',
  ].join(' ')
  assert.equal(remappedRustflags(parent, source), expected)

  const releaseEnv = tauriEnvironment({ identity: '-', adHoc: true, notary: null, problems: [] }, '/tmp/work', source, parent)
  assert.equal(releaseEnv.RUSTFLAGS, expected)

  const qaEnv = qaEnvironment('/tmp/work', parent, source)
  assert.equal(qaEnv.RUSTFLAGS, expected)

  const defaultCargo = remappedRustflags({ HOME: '/Users/builder' }, source)
  assert.equal(
    defaultCargo,
    '--remap-path-prefix=/Users/builder=/home --remap-path-prefix=/Users/builder/.cargo=/cargo --remap-path-prefix=/Users/builder/work/src=/src',
  )
})

test('release CSP keeps frame-src restricted to self and loopback like the base Tauri config', () => {
  const base = JSON.parse(readFileSync(join(REPO, 'src-tauri', 'tauri.conf.json'), 'utf8')) as { app: { security: { csp: string } } }
  const release = JSON.parse(readFileSync(join(REPO, 'scripts', 'package', 'tauri.release.conf.json'), 'utf8')) as { app: { security: { csp: string } } }
  assert.equal(release.app.security.csp, base.app.security.csp)
  assert.match(release.app.security.csp, /frame-src 'self' http:\/\/127\.0\.0\.1:\*/)
  assert.doesNotMatch(release.app.security.csp, /frame-src[^;]*\bhttps?:(?:\s|;|$)/)
})

test('staged file and binary checks reject leaked local /Users paths while allowing placeholders', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-leak-check-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  mkdirSync(join(root, 'app', 'host', 'src'), { recursive: true })
  mkdirSync(join(root, 'app', 'node_modules', 'hobkin', 'src'), { recursive: true })
  mkdirSync(join(root, 'app', 'node_modules', 'third-party'), { recursive: true })
  writeFileSync(join(root, 'manifest.json'), '{"ok":true}\n')
  writeFileSync(join(root, 'app', 'host', 'src', 'clean.ts'), "export const sample = '/Users/someone/.hobkin'\n")
  writeFileSync(join(root, 'app', 'node_modules', 'hobkin', 'src', 'clean.mjs'), "export const p = '/Users/example/project'\n")
  writeFileSync(join(root, 'app', 'node_modules', 'third-party', 'ignored.js'), '/Users/thirdparty/build\n')
  assert.deepEqual(fileProblems(root, false), [])

  writeFileSync(join(root, 'app', 'node_modules', 'hobkin', 'src', 'leak.mjs'), "export const p = '/Users/alice/src'\n")
  const stagedLeaks = fileProblems(root, false)
  assert.equal(stagedLeaks.length, 1)
  assert.match(stagedLeaks[0]!, /app\/node_modules\/hobkin\/src\/leak\.mjs.*\/Users\/alice/)

  const cleanBin = join(root, 'clean-bin')
  writeFileSync(cleanBin, Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0]), Buffer.from('/cargo/registry/src/crate/lib.rs\0/Users/example/ok\0')]))
  assert.deepEqual(binaryUserPathProblems(cleanBin, 'hobkin'), [])

  const leakyBin = join(root, 'leaky-bin')
  writeFileSync(leakyBin, Buffer.concat([Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0, 0]), Buffer.from('/Users/alice/.cargo/registry/src/crate/lib.rs\0')]))
  const binaryLeaks = binaryUserPathProblems(leakyBin, 'hobkin')
  assert.equal(binaryLeaks.length, 1)
  assert.match(binaryLeaks[0]!, /hobkin names \/Users\/alice/)
})
