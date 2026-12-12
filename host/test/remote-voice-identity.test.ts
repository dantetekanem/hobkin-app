import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { test } from 'node:test'
import vectors from '#shared/test/remote-e2ee-vectors.json'
import { homeContents, leftOut, notHobkins, restoreBackup } from '../src/backup.ts'
import { temporaryDirectory } from './support.ts'

test('isolates device keys and pins from credentials, backup, restore and revoked identity resurrection', async t => {
  const { RemoteIdentity } = await import('../src/remote/identity.ts')
  const dir = temporaryDirectory(t), home = join(dir, 'home')
  const put = (root: string, name: string, text: string) => {
    mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), text)
  }
  const paths = ['client/remote-identity.json', 'client/remote-trust.json', 'client/remote-revocations.json', 'client/remote-auth.json']
  const migration = `migration/${vectors.pairing.pairing_id}/data/`
  const stale = JSON.stringify({ deviceId: vectors.pairing.client_device_id, grants: ['approvals'] })
  for (const path of paths.flatMap(name => [name, migration + name])) {
    put(home, path, 'local-only artifact, not from archive')
    assert.equal(leftOut(path), true, path); assert.equal(notHobkins(path), false, 'deliberate exclusion, not an unknown stray')
    assert.ok(!homeContents(home).records.includes(path))
  }
  put(home, 'runtime/remote.json', '{"token":"test-telemetry"}')
  put(home, 'client/host.json', '{"token":"test-loopback"}'); put(home, 'voice.json', '{"apiKey":"test-gemini"}')
  const entries = new Map<string, Uint8Array>()
  const protectedStore = {
    read: async (key: string) => entries.get(key)?.slice() ?? null,
    write: async (key: string, bytes: Uint8Array, protection: { deviceOnly: boolean; synchronizable: boolean; backedUp: boolean; ownerOnly: boolean }) => {
      assert.deepEqual(protection, { deviceOnly: true, synchronizable: false, backedUp: false, ownerOnly: true }); entries.set(key, bytes.slice())
    },
  }
  const open = () => RemoteIdentity.open({ home, protectedStore })
  const identity = await open(), p = vectors.pairing
  assert.match(identity.publicKeys.ed25519, /^[0-9a-f]{64}$/); assert.match(identity.publicKeys.x25519, /^[0-9a-f]{64}$/)
  assert.notEqual(identity.publicKeys.ed25519, identity.publicKeys.x25519); assert.ok(entries.size > 0)
  assert.equal(identity.pinFor(p.client_device_id), null)
  await identity.pinApproved({ deviceId: p.client_device_id, ed25519: p.client_ed25519.pub_hex, x25519: p.client_x25519.pub_hex, grants: p.capabilities })
  assert.equal((await open()).pinFor(p.client_device_id)?.ed25519, p.client_ed25519.pub_hex)
  await identity.revoke(p.client_device_id)
  const archive = join(dir, 'old.zip'); writeFileSync(archive, 'fixture archive')
  const imported = 'client/remote-auth.json'
  await restoreBackup(archive, home, { archiver: {
    create: async () => assert.fail('no creation during restore'),
    extract: async (_archive, into) => {
      const target = join(into, basename(home)); put(target, 'memory.md', 'restored record')
      for (const path of paths) { put(target, path, stale); put(target, migration + path, stale) }
      put(target, migration + migration + imported, stale)
    },
  } })
  assert.ok(existsSync(join(home, 'memory.md'))); assert.ok(!existsSync(join(home, migration + migration + imported)))
  for (const path of paths.flatMap(name => [name, migration + name])) assert.equal(readFileSync(join(home, path), 'utf8'), 'local-only artifact, not from archive')
  const restarted = await open(); assert.deepEqual(restarted.publicKeys, identity.publicKeys)
  assert.equal(restarted.pinFor(p.client_device_id), null); assert.ok(restarted.isRevoked(p.client_device_id))
  await assert.rejects(RemoteIdentity.open({ home, protectedStore: { ...protectedStore, read: async () => { throw Error('locked') } } }))
})
