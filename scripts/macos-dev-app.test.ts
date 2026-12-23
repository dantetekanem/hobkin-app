import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { stageMacDevApp } from './macos-dev-app'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const tauri = join(root, 'src-tauri')

// Verify the actual bundle metadata and signature, not just the commands that write them.
test.skipIf(process.platform !== 'darwin')('dev app has its own macOS microphone permission identity', () => {
  const dir = mkdtempSync(join(tmpdir(), 'macos-dev-app-test-'))
  try {
    const app = stageMacDevApp('/bin/echo', dir, tauri)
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
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
