import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import release from '../../scripts/package/tauri.release.conf.json' with { type: 'json' }
import { openTestMac, requireGuest } from '../../scripts/package/qa-vm.ts'
import { qaEnvironment, tauriArguments } from '../../scripts/package/build.ts'
import { qaTarget, verifyInstaller, verifyStage } from '../../scripts/package/qa.ts'

test('QA selects only a supported native host before touching the build or the VM', () => {
  assert.equal(qaTarget('darwin', 'arm64'), 'aarch64')
  for (const [platform, arch] of [['darwin', 'x64'], ['linux', 'arm64'], ['win32', 'x64']] as const) {
    assert.throws(() => qaTarget(platform, arch), /Apple silicon/)
  }
})

test('local packaging passes a small environment and cannot request production updater artifacts', () => {
  const local = qaEnvironment('/local build', {
    PATH: '/tools', HOME: '/home/test', APPLE_SIGNING_IDENTITY: 'publisher', APPLE_ID: 'test',
    APPLE_API_KEY: 'test', APPLE_PASSWORD: 'test', TAURI_SIGNING_PRIVATE_KEY: 'test',
    HOBKIN_HOME: '/live', CARGO_TARGET_DIR: '/release', OTHER: 'unrelated',
  })
  assert.equal(local.APPLE_SIGNING_IDENTITY, '-')
  assert.equal(local.CARGO_TARGET_DIR, '/local build/target')
  assert.equal(local.CARGO_NET_OFFLINE, 'true')
  assert.equal(local.TAURI_BUNDLER_DMG_IGNORE_CI, 'true', 'non-interactive QA still lays out the Finder window')
  assert.equal(local.HOME, '/home/test')
  for (const key of ['APPLE_ID', 'APPLE_API_KEY', 'APPLE_PASSWORD', 'TAURI_SIGNING_PRIVATE_KEY', 'HOBKIN_HOME', 'OTHER']) {
    assert.equal(local[key], undefined)
  }
})

test('QA uses the release feed and verification key with a manual-only worker, not a publishable archive', () => {
  const source = join(import.meta.dirname, '../..')
  const base = ['--bun', join(source, 'node_modules/@tauri-apps/cli/tauri.js'), 'build', '--config']
  const target = ['--target', 'aarch64-apple-darwin']
  assert.deepEqual(tauriArguments(source, 'aarch64-apple-darwin', 'release'), [...base, 'scripts/package/tauri.release.conf.json', ...target])
  const args = tauriArguments(source, 'aarch64-apple-darwin', 'qa')
  const config = args[base.length]!
  assert.deepEqual(args, [...base, config, '--features', 'qa-manual-updates', '--ci', ...target, '--', '--offline', '--locked'])
  const qa = JSON.parse(config)
  assert.deepEqual(qa.app, release.app)
  assert.deepEqual(qa.bundle, { ...release.bundle, createUpdaterArtifacts: false })
  assert.deepEqual(qa.plugins.updater, release.plugins.updater)
  assert.equal(qa.plugins.updater.requireSignedVersion, true)
  assert.ok(qa.plugins.updater.pubkey)
  assert.equal(qa.plugins.updater.endpoints.length, 1)
})

test('a QA stage must contain both archives from the pinned commit and the expected build', () => {
  const commit = 'f'.repeat(40)
  const part = { source: 'archive', commit, version: '1.2.3' }
  const receipt = { format: 1, chip: 'aarch64', app: part, runtime: part }
  const check = (data: unknown) => verifyStage(data, commit, '1.2.3')
  check(receipt)
  for (const wrong of [null, {}, { chip: 'x86_64' }, { app: { ...part, version: '1.2.4' } },
    { runtime: { ...part, commit: 'f'.repeat(39) } }, { app: { ...part, source: 'checkout' } }]) {
    assert.throws(() => check(wrong && Object.keys(wrong).length ? { ...receipt, ...wrong } : wrong), /stage/i)
  }
})

test('QA checks the exact app in the read-only DMG and detaches even on a mismatch', () => {
  for (const matching of [true, false]) {
    const calls: string[][] = []
    const verify = () => verifyInstaller({ app: '/app', dmg: '/install.dmg' }, (command, args) => {
      calls.push([command, ...args])
      if (command === 'lipo') return 'arm64\n'
      if (command === 'codesign' && args.includes('-dvvv')) {
        const hash = matching || args.at(-1) === '/app' ? '1' : '2'
        return 'Signature=adhoc\nCDHash=' + hash.repeat(40) + '\n'
      }
      return ''
    })
    if (matching) verify()
    else assert.throws(verify, /match/)
    const mounts = calls.filter(args => args[1] === 'attach')
    assert.equal(mounts.length, 1)
    assert.ok(mounts[0]?.includes('-readonly') && mounts[0].includes('-nobrowse') && mounts[0].includes('-noautoopen'))
    assert.equal(calls.at(-1)?.[1], 'detach')
  }
})

test('VM handoff refuses links to another guest and media that changed after verification', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'qa-guest-')))
  try {
    const guest = join(dir, 'Test Mac.bundle')
    const clean = join(dir, 'Clean macOS.bundle')
    mkdirSync(guest)
    mkdirSync(clean)
    for (const name of ['Disk.img', 'AuxiliaryStorage', 'MachineIdentifier', 'HardwareModel', 'NetworkAddress']) {
      writeFileSync(join(guest, name), 'guest')
    }
    const dmg = join(dir, 'installer.dmg')
    writeFileSync(dmg, 'changed')
    assert.throws(() => openTestMac({ folder: dir, dmg, sha256: 'previous' }, () => { throw Error('unexpected tool') }), /installer changed/)
    renameSync(join(guest, 'Disk.img'), join(clean, 'Disk.img'))
    symlinkSync(join(clean, 'Disk.img'), join(guest, 'Disk.img'))
    assert.throws(() => requireGuest(guest), /link/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
