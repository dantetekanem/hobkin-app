import assert from 'node:assert/strict'
import { EventEmitter, on, once } from 'node:events'
import { statSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import v from '#shared/test/remote-e2ee-vectors.json'
import { E2eeHandshake } from '#shared/remote/e2ee.ts'
import { RemoteIdentity } from '../src/remote/identity.ts'
import { RemoteOwnerControl } from '../src/remote/access.ts'
import { bindRemoteVoice, OutboundRelay } from '../src/remote/relay.ts'
import { VoiceBridge } from '../src/voice/bridge.ts'
import { GeminiKeyStore } from '../src/voice/credentials.ts'
import { GeminiLiveClient, type GeminiLiveOptions } from '../src/voice/gemini-live.ts'
import type { VoiceHostSeat } from '../src/voice/tools.ts'
import { leftOut } from '../src/backup.ts'
import { DEV_UI_ORIGIN } from '../src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from './support.ts'

const p = v.pairing, hostId = p.host_device_id, phoneId = p.client_device_id
function forwarded(data: Uint8Array, from: string) {
  const b = Buffer.from(data)
  Buffer.from(from.replaceAll('-', ''), 'hex').copy(b, 2)
  return b
}
class Provider extends EventEmitter {
  readonly readyState = 1
  sent: string[] = []
  closed = false
  send(s: string) {
    this.sent.push(s)
  }
  close() {
    this.closed = true
  }
}

for (const fallback of [false, true]) {
  test(`bound remote voice composes authenticated ${fallback ? 'mint fallback to relay audio' : 'direct voice'} with scoped effects and owner takeover`, async (t) => {
    const vault = Buffer.from(JSON.stringify({
      version: 1,
      ed: p.host_ed25519.priv_hex,
      x: p.host_x25519.priv_hex,
      registration: { hostDeviceId: hostId, apiBaseUrl: 'https://fixture.invalid' },
      pins: [{
        deviceId: phoneId,
        ed25519: p.client_ed25519.pub_hex,
        x25519: p.client_x25519.pub_hex,
        grants: p.capabilities,
      }],
      revoked: [],
      pending: [],
      disabled: false,
    }))
    const identity = await RemoteIdentity.open({
      home: '/fixture',
      protectedStore: { read: async () => vault, write: async () => assert.fail('unchanged') },
    })
    let mints = 0, notes = 0, callbacks: GeminiLiveOptions['callbacks'] | undefined
    const provider = new Provider(),
      deny = async () => {
        throw Error('Local owner handler must not run')
      }
    const seat: VoiceHostSeat = {
      home: '/fixture',
      dataRoot: () => '/fixture',
      listHobkins: async () => [],
      listRuns: () => [],
      readHobkin: deny,
      startHobkin: deny,
      sayHobkin: deny,
      endHobkin: deny,
      sayRun: deny,
      stopRun: deny,
      openScreen() {
        assert.fail()
      },
      saveRemoteNote: async (text, principal) => {
        assert.equal(principal.deviceId, phoneId)
        assert.equal(text, 'One local note')
        notes++
        return { saved: true }
      },
    }
    const bridge = new VoiceBridge({
      seat: { ...seat, saveRemoteNote: deny },
      remoteSeat: seat,
      keys: new GeminiKeyStore({ env: {}, readStoredOpRef: () => null, readStoredKey: () => 'fixture-parent' }),
      mintFetch: async (req) => {
        mints++
        assert.equal(req.headers.get('x-goog-api-key'), 'fixture-parent')
        return fallback ? new Response(null, { status: 404 }) : Response.json({ name: 'auth_tokens/test-only' })
      },
      createLiveClient: (options) => {
        assert.ok(fallback)
        callbacks = options.callbacks
        return new GeminiLiveClient({ ...options, createSocket: () => provider })
      },
    })
    afterTest(t, () => bridge.close())
    const owner = new RemoteOwnerControl({
      identity,
      leases: bridge.leases,
      isCurrentHome: () => true,
      invalidateSession() {},
      onRegistered() {
        assert.fail()
      },
      onKill: () => relay.close(),
      relayState: () => relay.ready ? 'online' : 'offline',
    })
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    afterTest(t, () => {
      for (const ws of server.clients) ws.terminate()
      server.close()
    })
    await once(server, 'listening')
    const addr = server.address()
    assert.ok(addr && typeof addr !== 'string')
    const remote = once(server, 'connection'),
      relay = new OutboundRelay({
        origin: 'https://fixture.invalid',
        deviceId: hostId,
        sign: identity.sign,
        fetch: async (req) => {
          assert.ok(req.headers.get('x-hobkin-signature'))
          return Response.json({
            ticket: 'ab'.repeat(32),
            role: 'host',
            target_host_device_id: null,
            expires_at: new Date(Date.now() + 30_000).toISOString().slice(0, -1),
          })
        },
        dial: (_url, headers) => new WebSocket(`ws://127.0.0.1:${addr.port}`, { headers }),
      })
    afterTest(t, () => relay.close())
    bindRemoteVoice(relay, owner, bridge, () => 'fixture-home-epoch')
    await relay.start()
    const [ws] = await remote
    assert.ok(ws instanceof WebSocket)
    const stream = on(ws, 'message', { signal: AbortSignal.timeout(4_000) })
    const next = async () => {
      const message = await stream.next()
      assert.ok(!message.done)
      return Buffer.from(message.value[0])
    }
    const client = new E2eeHandshake({
      role: 'client',
      deviceId: phoneId,
      signingSeed: Buffer.from(p.client_ed25519.priv_hex, 'hex'),
      staticPrivate: Buffer.from(p.client_x25519.priv_hex, 'hex'),
      pin: { deviceId: hostId, ed25519: p.host_ed25519.pub_hex, x25519: p.host_x25519.pub_hex, grants: p.capabilities },
    })
    ws.send(JSON.stringify({ type: 'ready', role: 'host', device_id: hostId }))
    ws.send(JSON.stringify({ ...(await client.initiatePQ(['gemini_ephemeral', 'relay_audio'])), from_device_id: phoneId }))
    await client.acceptAckPQ({ ...JSON.parse((await next()).toString()), from_device_id: hostId })
    const control = async () => JSON.parse(client.cipher.open(forwarded(await next(), hostId)).plaintext.toString())
    const grant = await control()
    assert.equal(mints, 1)
    assert.equal(grant.type, 'voice_grant')
    assert.equal(grant.mode, fallback ? 'relay_audio' : 'gemini_ephemeral')
    assert.equal(grant.lease_id, bridge.leases.active?.id)
    function sendControl(m: Record<string, unknown>) {
      ws.send(forwarded(client.cipher.sealControl({ ...m, lease_id: grant.lease_id }), phoneId))
    }
    if (fallback) {
      provider.emit('open')
      provider.emit('message', JSON.stringify({ setupComplete: {} }))
      const pcm = Buffer.from([0, 1, 2, 3])
      ws.send(forwarded(client.cipher.seal(1, 0x14, pcm), phoneId))
    } else {
      sendControl({ type: 'tool_call', name: 'save_remote_note', call_id: 'call-1', args: { text: 'One local note' } })
      assert.equal((await control()).status, 'ok')
      assert.equal(notes, 1)
    }
    const heartbeat = { type: 'lease_heartbeat', client_ts_ms: 1, lease_id: grant.lease_id }
    assert.throws(() => client.cipher.seal(1, 0x10, Buffer.alloc(2)), 'missing media codec')
    assert.throws(() => client.cipher.seal(1, 0x04, Buffer.alloc(2)), 'missing media rate')
    assert.throws(() => client.cipher.seal(2, 0x02, Buffer.from(JSON.stringify({ ...heartbeat, ctrl_seq: fallback ? 1 : 2 }))), 'interrupt on control')
    for (const key of ['user_speaking', 'turn_busy']) assert.throws(() => client.cipher.sealControl({ ...heartbeat, [key]: 1 }))
    sendControl({ ...heartbeat, user_speaking: false, turn_busy: true })
    assert.equal((await control()).type, 'lease_heartbeat_ack')
    if (fallback) {
      assert.ok(provider.sent.some((s) => s.includes('AAECAw==')))
      assert.equal(grant.auth_token, undefined)
      assert.ok(callbacks)
      callbacks.onAudio(Buffer.from([1, 0, 2, 0]))
      assert.equal(client.cipher.open(forwarded(await next(), hostId)).flags, 0x25)
    }
    bridge.reserveLocal('window-A', grant.lease_id)
    assert.equal((await control()).reason, 'host_takeover')
    assert.equal(owner.access.state().active, null)
    if (fallback) assert.ok(provider.closed)
    // Neither the old heartbeat nor a delayed call can mint a token or dispatch a note into the reserved owner's seat.
    sendControl({ type: 'tool_call', name: 'save_remote_note', call_id: 'old', args: { text: 'One local note' } })
    const flushed = once(ws, 'pong')
    ws.ping()
    await flushed
    assert.equal(notes, fallback ? 0 : 1)
    assert.equal(mints, 1)
    await stream.return?.()
    client.close()
  })
}

test('registered host recovers from a transient ticket failure and Kill closes its idle outbound relay', async (t) => {
  let tickets = 0
  const api = createServer((req, res) => {
    if (req.url !== '/api/v1/relay/tickets') return void res.writeHead(404).end()
    if (++tickets === 1) return void res.writeHead(503).end()
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      role: 'host', target_host_device_id: null, ticket: 'ab'.repeat(32),
      expires_at: new Date(Date.now() + 30_000).toISOString().slice(0, -1),
    }))
  })
  const sockets = new WebSocketServer({ server: api })
  afterTest(t, () => { for (const ws of sockets.clients) ws.terminate(); sockets.close(); api.close() })
  api.listen(0, '127.0.0.1'); await once(api, 'listening')
  const address = api.address(); assert.ok(address && typeof address !== 'string')
  const connected = once(sockets, 'connection', { signal: AbortSignal.timeout(4000) })
  let vault = Buffer.from(JSON.stringify({ version: 1, ed: p.host_ed25519.priv_hex, x: p.host_x25519.priv_hex,
    registration: { hostDeviceId: hostId, apiBaseUrl: `http://127.0.0.1:${address.port}` },
    pins: [], revoked: [], pending: [], disabled: false }))
  const host = await hostFor(t, { dev: true, remoteProtectedStore: {
    read: async () => vault, write: async (_id, bytes) => { vault = Buffer.from(bytes) },
  } })
  const owner = async (action: 'state' | 'kill') => {
    const response = await fetch(`http://127.0.0.1:${host.port}/remote-voice/owner`, { method: 'POST',
      headers: { origin: DEV_UI_ORIGIN, authorization: `Bearer ${host.token}`, 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(host.root) },
      body: JSON.stringify({ action }),
    })
    assert.equal(response.status, 200); return response.json()
  }
  const [ws] = await connected; assert.ok(ws instanceof WebSocket)
  ws.send(JSON.stringify({ type: 'ready', role: 'host', device_id: hostId }))
  const flushed = once(ws, 'pong'); ws.ping(); await flushed
  assert.equal((await owner('state')).relay, 'online')
  const closed = once(ws, 'close', { signal: AbortSignal.timeout(2000) })
  const killed = await owner('kill')
  assert.equal(killed.enabled, false); assert.equal(killed.relay, 'offline')
  await closed
  assert.equal(tickets, 2)
})

test('headless fallback retains revoked pins in an owner-private, backup-excluded store', async (t) => {
  const home = temporaryDirectory(t), open = () => RemoteIdentity.open({ home, headless: true })
  const id = await open()
  await id.pinApproved({
    deviceId: phoneId,
    ed25519: p.client_ed25519.pub_hex,
    x25519: p.client_x25519.pub_hex,
    grants: p.capabilities,
  })
  await id.revoke(phoneId)
  const restarted = await open()
  assert.equal(restarted.pinFor(phoneId), null)
  assert.ok(restarted.isRevoked(phoneId))
  assert.deepEqual(restarted.publicKeys, id.publicKeys)
  const name = 'remote-auth.v1/remote-auth.sqlite'
  assert.ok(leftOut(name))
  assert.equal(statSync(join(home, name)).mode & 0o777, 0o600)
})
