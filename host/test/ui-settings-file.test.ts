import assert from 'node:assert/strict'
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
  const host = await hostFor(t, { root, integrationFolder: [], keychain: false, scripted: { reply: () => ({ text: 'Fixture' }) } })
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

test('named set/reset compare all file bytes and retain every sibling down to one leaf', t => {
  const { path, file } = fixture(t)
  const key = 'routines.groups.daily'
  const disk = { routines: { view: 'week', groups: { daily: true, weekly: false, future: ['private'] }, future: { opaque: 0 } }, newHobkin: { draft: 'private' }, future: 'other' }
  writeFileSync(path, JSON.stringify(disk), { mode: 0o600 })
  const before = file.read({}).version
  const changed = file.setPreference({ key, value: false, version: before })
  const version = file.read({}).version
  assert.deepEqual(changed, { status: 'saved', version })
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { ...disk, routines: { ...disk.routines, groups: { ...disk.routines.groups, daily: false } } })
  assert.deepEqual(file.resetPreference({ key, version: before }), { status: 'conflict' })
  const reset = file.resetPreference({ key, version })
  assert.deepEqual(reset, { status: 'saved', version: file.read({}).version })
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { ...disk, routines: { ...disk.routines, groups: { weekly: false, future: ['private'] } } })
})

test('reset of an absent path needs no creation or rewrite and invalid parents are not coerced', t => {
  const { path, file } = fixture(t)
  const key = 'openByDefault.shell'
  assert.deepEqual(file.resetPreference({ key, version: 'missing' }), { status: 'saved', version: 'missing' })
  assert.equal(existsSync(path), false)
  const bytes = '{  "future": true }'
  writeFileSync(path, bytes, { mode: 0o600 })
  const version = file.read({}).version, inode = lstatSync(path).ino
  assert.deepEqual(file.resetPreference({ key, version }), { status: 'saved', version })
  assert.equal(readFileSync(path, 'utf8'), bytes)
  assert.equal(lstatSync(path).ino, inode)
  for (const parent of [false, null, ['private'], { shell: { future: 'private' } }]) {
    const raw = JSON.stringify({ openByDefault: parent })
    writeFileSync(path, raw)
    const version = file.read({}).version
    assert.deepEqual(file.setPreference({ key, value: true, version }), { status: 'unavailable' })
    assert.deepEqual(file.resetPreference({ key, version }), { status: 'unavailable' })
    assert.equal(readFileSync(path, 'utf8'), raw)
  }
})

test('named changes reject non-schema paths, whole objects and read-only runtime mirrors', t => {
  const { path, file } = fixture(t)
  const version = 'missing'
  for (const key of ['__proto__', 'constructor', 'reviewPanel.__proto__', 'routines', 'screensOutOfMenu', 'newHobkin.engine.model', 'lastCompute', 'telemetryUpload', 'native-browser.set', 'credential', 'approval', 'agents', 'dailyTokens']) {
    assert.throws(() => file.resetPreference({ key, version }))
    assert.throws(() => file.setPreference({ key, version, value: key === 'agents' ? 3 : key === 'dailyTokens' ? 20_000_000 : true }))
  }
  for (const args of [{ key: 'sound', value: 'true', version }, { key: 'soundQuietHours', value: { enabled: true }, version }, { key: 'soundQuietHours.start', value: '24:00', version }, { key: 'sound', value: true, version, path }]) {
    assert.throws(() => file.setPreference(args))
  }
  assert.throws(() => file.resetPreference({ key: 'movement', value: null, version }))
  assert.equal(existsSync(path), false)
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
    assert.deepEqual(file.setPreference({ key: 'movement', value: 'still', version }), { status: 'unavailable' })
    assert.deepEqual(file.resetPreference({ key: 'movement', version }), { status: 'unavailable' })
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
