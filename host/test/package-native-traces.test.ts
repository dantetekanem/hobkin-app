import assert from 'node:assert/strict'
import { test } from 'node:test'
import { coversChip, foreignPlatformFolder } from '../../scripts/package/binaries.ts'

const folders = ['darwin-arm64', 'darwin-x64', 'darwin-universal', 'linux-arm64', 'native'] as const
const archs = ['arm64', 'x86_64', 'arm64 x86_64'] as const
const chips = ['aarch64', 'x86_64'] as const

test('native classification agrees with the bounded model, including a negative control', () => {
  for (const chip of chips) for (const folder of folders) for (const listed of archs) {
    const expected = folder === 'linux-arm64' || folder === (chip === 'aarch64' ? 'darwin-x64' : 'darwin-arm64')
      ? 'drop' : listed === 'arm64 x86_64' || listed === (chip === 'aarch64' ? 'arm64' : 'x86_64') ? 'keep' : 'reject'
    const actual = foreignPlatformFolder(`prebuilds/${folder}/helper.node`, chip) ? 'drop' : coversChip(listed, chip) ? 'keep' : 'reject'
    assert.equal(actual, expected)
    assert.notEqual(actual === 'keep' ? 'reject' : 'keep', expected)
  }
})
