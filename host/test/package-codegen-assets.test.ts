import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { brotliCompressSync } from 'node:zlib'
import { clearCodegenAssets, findCodegenAssetDirs, verifyCodegenAssets } from '../../scripts/package/codegen-assets.ts'

test('clearCodegenAssets removes only hobkin tauri-codegen-assets folders', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-codegen-assets-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const hobkinAssets = join(root, 'hobkin-abc123', 'out', 'tauri-codegen-assets')
  const hobkinOther = join(root, 'hobkin-abc123', 'out', 'capabilities.json')
  const otherCrate = join(root, 'serde-def456', 'out', 'tauri-codegen-assets')
  mkdirSync(hobkinAssets, { recursive: true })
  mkdirSync(otherCrate, { recursive: true })
  writeFileSync(join(hobkinAssets, 'stale.js'), Buffer.alloc(0))
  writeFileSync(hobkinOther, '{}')
  writeFileSync(join(otherCrate, 'keep.txt'), 'ok')

  assert.deepEqual(findCodegenAssetDirs(root), [hobkinAssets])
  assert.equal(clearCodegenAssets(root), 1)
  assert.equal(existsSync(hobkinAssets), false)
  assert.equal(existsSync(hobkinOther), true)
  assert.equal(existsSync(otherCrate), true)
})

test('verifyCodegenAssets accepts valid brotli files and rejects empty or truncated assets', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-codegen-verify-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  assert.equal(verifyCodegenAssets(root).problems.length, 1)

  const assets = join(root, 'hobkin-53f190ab', 'out', 'tauri-codegen-assets')
  mkdirSync(assets, { recursive: true })
  writeFileSync(join(assets, 'index.html'), brotliCompressSync(Buffer.from('<!doctype html><html></html>')))
  writeFileSync(join(assets, 'loaded.js'), brotliCompressSync(Buffer.from('export const ok = true;\n')))

  assert.deepEqual(verifyCodegenAssets(root), { files: 2, problems: [] })

  writeFileSync(join(assets, 'empty.js'), Buffer.alloc(0))
  writeFileSync(join(assets, 'truncated.js'), brotliCompressSync(Buffer.from('export const truncated = 1234567890;')).subarray(0, 4))

  const checked = verifyCodegenAssets(root)
  assert.equal(checked.files, 4)
  assert.equal(checked.problems.length, 2)
  assert.ok(checked.problems.some((problem) => problem.includes('empty.js') && problem.includes('0 bytes')))
  assert.ok(checked.problems.some((problem) => problem.includes('truncated.js') && problem.includes('corrupt brotli')))
})
