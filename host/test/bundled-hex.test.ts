import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { stageAsset } from '../../scripts/package/hex.ts'
import { bundledHex, hexEnvironment, type Weight } from '../src/voice/hex.ts'

test('only pinned Hex assets enter the package; the installed app resolves them without the builder’s home', async t => {
  const root = mkdtempSync(join(tmpdir(), 'hex-stage-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  const source = join(root, 'model')
  const folder = join(root, 'dictation')
  const asset: Weight = { name: 'speech.gguf', size: 5, sha256: createHash('sha256').update('hello').digest('hex') }
  const staged = join(folder, asset.name)
  assert.equal(bundledHex(join(root, 'app/host/src/voice')), folder)
  assert.equal(bundledHex(join(root, 'repo/host/src/voice')), null)
  mkdirSync(folder)
  writeFileSync(source, 'other')
  assert.throws(() => stageAsset(source, staged, asset.sha256), /checksum/)
  writeFileSync(source, 'hello')
  stageAsset(source, staged, asset.sha256)
  const scratch = join(root, 'clip')
  mkdirSync(scratch)
  const env = await hexEnvironment(folder, scratch, [asset])
  assert.equal(env.HEX_APPLICATION_SUPPORT_DIR, scratch)
  assert.equal(env.HOME, scratch)
  assert.equal(env.OPENAI_API_KEY, undefined)
  const link = join(scratch, 'models', asset.name)
  assert.equal(realpathSync(link), realpathSync(staged))
  const receipt = readFileSync(link + '.verified.json', 'utf8')
  assert.equal(JSON.parse(receipt).sha256, asset.sha256)
  assert.ok(receipt.includes(statSync(staged, { bigint: true }).mtimeNs.toString()))
  rmSync(scratch, { recursive: true })
  assert.equal(readFileSync(staged, 'utf8'), 'hello')
  writeFileSync(staged, 'wrong')
  await assert.rejects(hexEnvironment(folder, scratch, [asset]), /checksum/)
})
