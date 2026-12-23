import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  parseMacCodeSigningIdentities,
  resolveMacDevSigningIdentity,
  selectMacDevSigningIdentity,
  stageMacDevApp,
} from './macos-dev-app'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const tauri = join(root, 'src-tauri')

test('prefers Developer ID Application over Apple Development and falls back cleanly', () => {
  const parsed = parseMacCodeSigningIdentities([
    '  1) 0CA2E1D9E6F2B781E8C654A4C2EDB76F44031056 "Apple Development: dev@example.com (TEAM1)"',
    '  2) 395CA1CC1ECA4D097FC2EA13AA35E3217ABF634C "Developer ID Application: Example Corp (TEAM2)"',
    '     2 valid identities found',
  ].join('\n'))

  expect(parsed).toEqual([
    { hash: '0CA2E1D9E6F2B781E8C654A4C2EDB76F44031056', name: 'Apple Development: dev@example.com (TEAM1)' },
    { hash: '395CA1CC1ECA4D097FC2EA13AA35E3217ABF634C', name: 'Developer ID Application: Example Corp (TEAM2)' },
  ])
  expect(selectMacDevSigningIdentity(parsed, {})).toBe('395CA1CC1ECA4D097FC2EA13AA35E3217ABF634C')
  expect(selectMacDevSigningIdentity(parsed.slice(0, 1), {})).toBe('0CA2E1D9E6F2B781E8C654A4C2EDB76F44031056')
  expect(selectMacDevSigningIdentity([], {})).toBe('-')
  expect(selectMacDevSigningIdentity(parsed, { HOBKIN_DEV_SIGNING_IDENTITY: '-' })).toBe('-')
  expect(selectMacDevSigningIdentity(parsed, { APPLE_SIGNING_IDENTITY: 'custom-id' })).toBe('custom-id')
  expect(selectMacDevSigningIdentity(parsed, { HOBKIN_DEV_SIGNING_IDENTITY: '  ', APPLE_SIGNING_IDENTITY: '' })).toBe(
    '395CA1CC1ECA4D097FC2EA13AA35E3217ABF634C',
  )
})

// Verify the actual bundle metadata and signature, not just the commands that write them.
test.skipIf(process.platform !== 'darwin')('dev app has its own macOS microphone permission identity', () => {
  const dir = mkdtempSync(join(tmpdir(), 'macos-dev-app-test-'))
  try {
    const identity = resolveMacDevSigningIdentity({})
    const app = stageMacDevApp('/bin/echo', dir, tauri, identity)
    const plist = join(app, 'Contents/Info.plist')
    const value = (key: string) => spawnSync('/usr/bin/plutil', ['-extract', key, 'raw', plist], { encoding: 'utf8' }).stdout.trim()
    expect(value('CFBundleIdentifier')).toBe('dev.hobkin.client.local-dev')
    expect(value('CFBundleExecutable')).toBe('hobkin')
    expect(value('CFBundleName')).toBe('hobkin')
    expect(value('CFBundleDisplayName')).toBe('hobkin')
    expect(app.endsWith('/hobkin.app')).toBe(true)
    expect(value('NSMicrophoneUsageDescription')).toContain('Voice Mode')
    expect(spawnSync('/usr/bin/codesign', ['--verify', '--strict', app]).status).toBe(0)
    const signature = spawnSync('/usr/bin/codesign', ['-d', '--entitlements', ':-', app], { encoding: 'utf8' })
    expect(signature.status).toBe(0)
    expect(signature.stdout).toContain('com.apple.security.device.audio-input')
    if (identity !== '-') {
      const details = spawnSync('/usr/bin/codesign', ['-dvvv', app], { encoding: 'utf8' })
      expect(details.status).toBe(0)
      expect(details.stderr).not.toContain('Signature=adhoc')
      expect(details.stderr).toMatch(/TeamIdentifier=[A-Z0-9]+/)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
