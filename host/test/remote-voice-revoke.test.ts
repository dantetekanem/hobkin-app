import assert from 'node:assert/strict'
import { test } from 'node:test'
import vectors from '#shared/test/remote-e2ee-vectors.json'

test('shows the live lease and kills local authority even if API revoke is offline', async () => {
  const { RemoteAccess } = await import('../src/remote/access.ts')
  const { RemoteVoiceLeases } = await import('../src/remote/leases.ts')
  const p = vectors.pairing, h = vectors.handshake, peer = { deviceId: p.client_device_id, sessionId: h.session_id, epoch: 1 }
  const pins = [p.client_device_id, '79fb8d2d-01e2-467d-9a35-733961dc9fa5'].map(deviceId => ({ deviceId, name: 'Fixture phone', ed25519: p.client_ed25519.pub_hex, x25519: p.client_x25519.pub_hex, grants: p.capabilities }))
  const revoked = new Set<string>(), requests: string[] = [], invalidations: string[] = []
  let disabled = false, online = false
  const leases = new RemoteVoiceLeases()
  const create = () => new RemoteAccess({ leases, registry: {
    pairedDevices: () => pins.filter(pin => !revoked.has(pin.deviceId)), pinFor: (id: string) => pins.find(pin => pin.deviceId === id && !revoked.has(id)) ?? null,
    revoke: async (id: string) => { revoked.add(id) }, isDisabled: () => disabled, disable: async () => { disabled = true },
  }, invalidateSession: (id: string) => { invalidations.push(id) },
  request: async (method: string, path: string) => {
    assert.equal(method, 'DELETE'); requests.push(path)
    const id = path.split('/').at(-1); assert.ok(id && revoked.has(id), 'durable fence before awaiting network'); assert.equal(leases.active, null)
    if (!online) throw Error('offline')
  } })
  const access = create(), lease = access.admit(peer, 'gemini_ephemeral')
  assert.deepEqual(access.state().active, { deviceId: peer.deviceId, deviceName: 'Fixture phone', mode: 'gemini_ephemeral', leaseId: lease.id, talking: true })
  await access.revoke(peer.deviceId)
  assert.equal(leases.isCurrent(lease), false); assert.deepEqual(invalidations, [peer.deviceId]); assert.equal(access.state().active, null)
  assert.deepEqual(access.state().pendingRevocations, [peer.deviceId]); assert.deepEqual(requests, [`/api/v1/devices/${peer.deviceId}`])
  assert.throws(() => create().admit(peer, 'relay_audio'))
  online = true; await access.retryRevocations(); assert.deepEqual(access.state().pendingRevocations, [])
  assert.deepEqual(requests, Array(2).fill(`/api/v1/devices/${peer.deviceId}`))
  const other = { ...peer, deviceId: pins[1].deviceId }; access.admit(other, 'relay_audio')
  await access.killAll(); assert.equal(access.state().active, null); assert.ok(disabled && revoked.has(other.deviceId))
  assert.equal(create().state().enabled, false); assert.throws(() => create().admit(other, 'relay_audio'))
})
