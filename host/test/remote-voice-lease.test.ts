import assert from 'node:assert/strict'
import { once } from 'node:events'
import { test } from 'node:test'
import { WebSocket } from 'ws'
import v from '#shared/test/remote-e2ee-vectors.json'
import { VoiceBridge } from '../src/voice/bridge.ts'
import { listen } from '../src/server.ts'

test('refuses silent takeover and isolates caller configuration, reload handles and stale callbacks', async t => {
  const { RemoteVoiceLeases } = await import('../src/remote/leases.ts')
  const leases = new RemoteVoiceLeases(), unsupported = async () => { throw Error('no local tool expected') }
  const bridge = new VoiceBridge({ leases, seat: { home: '/fixture', dataRoot: () => '/fixture', listHobkins: async () => [], listRuns: () => [], readHobkin: unsupported, startHobkin: unsupported, sayHobkin: unsupported, endHobkin: unsupported, sayRun: unsupported, stopRun: unsupported, openScreen() {} } })
  const peer = { deviceId: v.pairing.client_device_id, sessionId: v.handshake.session_id, epoch: 1, grants: v.pairing.capabilities }
  const old = leases.acquireRemote(peer, 'relay_audio'); assert.ok(bridge.isActive)
  leases.heard(old.principal) // In a call. A phone that only follows its messages gives way (`remote-voice-takeover.test.ts`).
  assert.throws(() => leases.acquireRemote({ ...peer, deviceId: v.pairing.pairing_id }, 'relay_audio'), /busy/i)
  const server = await listen({ port: 0, token: 'fixture-local', origins: ['http://127.0.0.1:5187'], dev: false, onConnection: socket => bridge.handleConnection(socket) })
  t.after(async () => { bridge.close(); await server.close() })
  const local = new WebSocket(`ws://127.0.0.1:${server.port}/voice?token=fixture-local`, { origin: 'http://127.0.0.1:5187' })
  const [code] = await once(local, 'close'); assert.notEqual(code, 1000); assert.ok(leases.isCurrent(old), 'opening a window is not owner takeover')
  const owner = leases.takeOverLocal('window-A'); assert.ok(bridge.isActive); assert.ok(!leases.isCurrent(old))
  assert.throws(() => leases.configure(old, { voice: 'alfred' })); assert.throws(() => leases.release(old)); assert.ok(leases.isCurrent(owner))
  leases.configure(owner, { voice: 'alfred' }); leases.saveReloadHandle(owner, 'only-window-A')
  assert.throws(() => leases.acquireRemote(peer, 'gemini_ephemeral'), /busy/i); leases.release(owner)
  const next = leases.acquireRemote({ ...peer, sessionId: v.pairing.pairing_id }, 'gemini_ephemeral'); assert.notEqual(next.id, old.id)
  assert.equal(leases.reloadHandle(next), null); assert.notEqual(leases.configuration(next).voice, 'alfred')
  let effects = 0; const commit = () => { effects++ }
  assert.throws(() => leases.withCurrent(old, commit)); leases.withCurrent(next, commit); assert.equal(effects, 1)
  bridge.close(); assert.equal(bridge.isActive, false); assert.throws(() => leases.withCurrent(next, commit)); assert.equal(effects, 1)
})
