import assert from 'node:assert/strict'
import { chmodSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { SETTINGS_KEYS, type SettingsFile } from '#shared/protocol/ui-settings.ts'
import { UiSettingsFile } from '../src/ui-settings-file.ts'
import { afterTest, Client, hostFor } from './support.ts'

const key = [...SETTINGS_KEYS][0]!
function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), 'ui-settings-'))
  afterTest(t, () => rmSync(root, { recursive: true, force: true }))
  return { root, path: join(root, 'ui-settings.json'), file: new UiSettingsFile(root) }
}

test('window RPC reads and saves the resolved home file', async t => {
  const { root, path } = fixture(t)
  const host = await hostFor(t, { root })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  const before = await client.run<SettingsFile & { path: string }>('settings.read', {})
  assert.equal(before.path, path)
  assert.equal(before.values, null)
  const values = { [key]: 'window' }
  const result = await client.run<{ saved: boolean; file: SettingsFile }>('settings.save', { version: before.version, values })
  assert.equal(result.saved, true)
  assert.deepEqual((await client.run<SettingsFile>('settings.read', {})).values, values)
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), values)
  assert.equal((await client.command('settings.read', { path })).ok, false)
  assert.equal((await client.command('settings.save', { version: result.file.version, values, path })).ok, false)
})

test('missing settings are created privately, then round trip across host instances', t => {
  const { root, path, file } = fixture(t)
  const missing = file.read({})
  assert.equal(missing.values, null)
  const values = { [key]: 'choice' }
  const result = file.save({ version: missing.version, values })
  assert.equal(result.saved, true)
  assert.notEqual(result.file.version, missing.version)
  assert.deepEqual(result.file.values, values)
  assert.equal(lstatSync(path).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), values)
  assert.deepEqual(new UiSettingsFile(root).read({}), result.file)
})

test('external edits invalidate CAS and unknown keys stay on disk but do not leave the host', t => {
  const { path, file } = fixture(t)
  const fresh = file.read({})
  const oldValues = { [key]: 'editor', unknown: { nested: true } }
  writeFileSync(path, JSON.stringify(oldValues), { mode: 0o644 })
  chmodSync(path, 0o644)
  const conflict = file.save({ version: fresh.version, values: { [key]: 'stale' } })
  assert.equal(conflict.saved, false)
  assert.deepEqual(conflict.file.values, { [key]: 'editor' })
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), oldValues)
  const result = file.save({ version: conflict.file.version, values: { [key]: 'new', unknown: 'attempt' } })
  assert.equal(result.saved, true)
  assert.equal(lstatSync(path).mode & 0o777, 0o600)
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { ...oldValues, [key]: 'new' })
  const removed = file.save({ version: result.file.version, values: {} })
  assert.deepEqual(removed.file.values, {})
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { unknown: oldValues.unknown })
})

test('invalid JSON or non-object settings are never overwritten', t => {
  const { path, file } = fixture(t)
  const { version } = file.read({})
  for (const invalid of ['{', 'secret-not-json', '[]', 'null', '42', '"text"']) {
    writeFileSync(path, invalid, { mode: 0o600 })
    assert.throws(() => file.read({}), /UI settings must be (valid UTF-8 JSON|a JSON object)\./)
    assert.throws(() => file.save({ version, values: {} }))
    assert.equal(readFileSync(path, 'utf8'), invalid)
  }
})

test('fixed file refuses links, directories, group/world writes and extra arguments', t => {
  const { root, path, file } = fixture(t)
  const { version } = file.read({})
  assert.throws(() => file.read({ path }))
  assert.throws(() => file.save({ version, values: {}, path }))
  assert.throws(() => file.save({ version, values: [] }))
  const target = join(root, 'other.json')
  writeFileSync(target, '{}', { mode: 0o600 })
  for (const create of [() => symlinkSync(target, path), () => linkSync(target, path), () => mkdirSync(path), () => { writeFileSync(path, '{}'); chmodSync(path, 0o666) }]) {
    create()
    assert.throws(() => file.read({}))
    assert.throws(() => file.save({ version, values: {} }))
    rmSync(path, { recursive: true })
  }
  assert.equal(readFileSync(target, 'utf8'), '{}')
})

test('oversized data and invalid UTF-8 are refused without replacing a valid or invalid file', t => {
  const { path, file } = fixture(t)
  const initial = file.save({ version: file.read({}).version, values: { [key]: true } })
  assert.throws(() => file.save({ version: initial.file.version, values: { [key]: 'x'.repeat(2_000_000) } }))
  assert.deepEqual(file.read({}), initial.file)
  for (const invalid of [Buffer.from(' '.repeat(2_000_000)), Buffer.from([123, 34, 255, 34, 58, 49, 125])]) {
    writeFileSync(path, invalid)
    assert.throws(() => file.read({}))
    assert.throws(() => file.save({ version: initial.file.version, values: {} }))
    assert.deepEqual(readFileSync(path), invalid)
  }
})
