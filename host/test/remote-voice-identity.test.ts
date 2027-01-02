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
  assert.equal(identity.fileSecret.length, 32); assert.deepEqual(restarted.fileSecret, identity.fileSecret, 'a file keeps its id on the phone')
  assert.notDeepEqual((await RemoteIdentity.open({ home: join(dir, 'another'), protectedStore })).fileSecret, identity.fileSecret)
  assert.equal(restarted.pinFor(p.client_device_id), null); assert.ok(restarted.isRevoked(p.client_device_id))
  await assert.rejects(RemoteIdentity.open({ home, protectedStore: { ...protectedStore, read: async () => { throw Error('locked') } } }))
})

test('wrapKeychainStore migrates legacy plaintext vault to AES-256-GCM ciphertext and fails closed when Keychain is locked', async () => {
  const { wrapKeychainStore } = await import('../src/remote/identity.ts')
  const raw = new Map<string, Uint8Array>()
  const local = {
    read: async (k: string) => raw.get(k)?.slice() ?? null,
    write: async (k: string, bytes: Uint8Array, _p: unknown, prev?: Uint8Array | null) => {
      const existing = raw.get(k) ?? null
      if (existing) assert.ok(prev && Buffer.from(existing).equals(prev))
      raw.set(k, bytes.slice())
    },
  }
  const keyBytes = Buffer.alloc(32, 0x3c)
  let unlocked = true
  const wrappedStore = wrapKeychainStore(local, () => {
    if (!unlocked) throw Error('Mac Keychain locked')
    return Buffer.from(keyBytes)
  })

  // Seed a legacy unwrapped plaintext vault record
  const legacyPlain = Buffer.from(JSON.stringify({ version: 1, secret: 'ed25519-seed-fixture' }))
  raw.set('acct-1', legacyPlain)

  // First read transparently encrypts the on-disk record in place without losing its contents
  const migratedRead = await wrappedStore.read('acct-1')
  assert.ok(migratedRead && Buffer.from(migratedRead).equals(legacyPlain))
  const storedAfterRead = raw.get('acct-1')!
  assert.ok(Buffer.from(storedAfterRead).subarray(0, 26).toString('utf8').startsWith('hobkin-keychain-wrapped-v1'))
  assert.ok(!Buffer.from(storedAfterRead).includes('ed25519-seed-fixture'))

  // Subsequent read decrypts cleanly when unlocked, and fails closed when Keychain is locked
  const secondRead = await wrappedStore.read('acct-1')
  assert.ok(secondRead && Buffer.from(secondRead).equals(legacyPlain))
  unlocked = false
  await assert.rejects(wrappedStore.read('acct-1'))
})

test('RemoteIdentity.hasVault and openIfPresent do not create vault files or touch protected storage writes on a fresh boot', async t => {
  const { RemoteIdentity } = await import('../src/remote/identity.ts')
  const home = temporaryDirectory(t)

  // Headless vault: fresh home has no vault and openIfPresent creates nothing on disk.
  assert.equal(RemoteIdentity.hasVault({ home, headless: true }), false)
  assert.equal(await RemoteIdentity.openIfPresent({ home, headless: true }), null)
  assert.equal(existsSync(join(home, 'remote-auth.v1')), false, 'must not create remote-auth.v1 when unconfigured')

  // Injected protectedStore: empty read returns null without writing a new vault.
  let writes = 0
  const entries = new Map<string, Uint8Array>()
  const protectedStore = {
    read: async (key: string) => entries.get(key)?.slice() ?? null,
    write: async (key: string, bytes: Uint8Array) => {
      writes++
      entries.set(key, bytes.slice())
    },
  }
  assert.equal(await RemoteIdentity.openIfPresent({ home, protectedStore }), null)
  assert.equal(writes, 0)

  // Once explicitly opened (configured), openIfPresent returns the existing identity without rewriting.
  const created = await RemoteIdentity.open({ home, protectedStore })
  assert.equal(writes, 1)
  const reopened = await RemoteIdentity.openIfPresent({ home, protectedStore })
  assert.ok(reopened)
  assert.deepEqual(reopened.publicKeys, created.publicKeys)
  assert.equal(writes, 1)

  // Headless vault created via open() is detected by hasVault() and opened by openIfPresent().
  const createdHeadless = await RemoteIdentity.open({ home, headless: true })
  assert.equal(RemoteIdentity.hasVault({ home, headless: true }), true)
  const reopenedHeadless = await RemoteIdentity.openIfPresent({ home, headless: true })
  assert.ok(reopenedHeadless)
  assert.deepEqual(reopenedHeadless.publicKeys, createdHeadless.publicKeys)
})
