import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { lstatSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { WebSocket, WebSocketServer } from 'ws'
import vectors from '#shared/test/remote-e2ee-vectors.json'
import { DeviceRequestError, OutboundRelay, parseRetryAfterMs, PersistentSessionReplayStore, relayRetryMs } from '../src/remote/relay.ts'
import { fixtureMac } from './remote-relay.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

test('connects outbound without registering the relay in local sockets or forwarding a sentinel local broadcast', async t => {
  const d = vectors.device_request, ticket = 'ab'.repeat(32), relayMessages: string[] = []
  const net = new WebSocketServer({ host: '127.0.0.1', port: 0 }); afterTest(t, () => { for (const peer of net.clients) peer.terminate(); net.close() })
  await once(net, 'listening'); const address = net.address(); assert.ok(address && typeof address !== 'string')
  const connected = new Promise<WebSocket>((resolve, reject) => net.once('connection', (ws, req) => {
    try {
      assert.equal(req.url, '/api/v1/relay/connect'); assert.equal(req.headers['x-hobkin-relay-ticket'], ticket)
      ws.on('message', data => { relayMessages.push(data.toString()) })
      ws.send(JSON.stringify({ type: 'ready', role: 'host', device_id: d.device_id })); resolve(ws)
    } catch (error) { reject(error) }
  }))
  let tickets = 0
  const relay = new OutboundRelay({ origin: 'https://relay.invalid', deviceId: d.device_id,
    now: () => Number(d.timestamp) * 1000, nonce: () => d.nonce,
    sign: (bytes: Uint8Array) => { assert.equal(Buffer.from(bytes).toString('hex'), d.canonical_hex); return Buffer.from(d.signature_hex, 'hex') },
    fetch: async (request: Request) => {
      tickets++; assert.equal(request.url, 'https://relay.invalid' + d.target); assert.equal(request.method, 'POST'); assert.equal(await request.text(), d.body_utf8)
      assert.equal(request.headers.get('x-hobkin-signature'), d.signature_hex); assert.equal(request.headers.get('x-hobkin-device-id'), d.device_id); assert.equal(request.headers.get('authorization'), null)
      return Response.json({ ticket, target_host_device_id: null, role: 'host', expires_at: new Date(Number(d.timestamp) * 1000 + 30_000).toISOString().slice(0, -1) })
    },
    dial: (url: string, headers: Record<string, string>) => {
      assert.equal(url, 'wss://relay.invalid/api/v1/relay/connect')
      // Substitute loopback *only in this adapter*. Exercise actual WS registration and ordered message delivery.
      return new WebSocket(`ws://127.0.0.1:${address.port}/api/v1/relay/connect`, { headers })
    },
  })
  const host = await hostFor(t, { remoteRelay: relay }), peer = await connected
  assert.equal(tickets, 1); assert.equal(new URL(host.url).hostname, '127.0.0.1')
  await assert.rejects(Client.connect(host, { token: ticket }), /401/)
  const local = await Client.connect(host); afterTest(t, () => local.close()); await local.live()
  const privateText = 'window-only broadcast sentinel BR_43'
  await local.run('conversation.send', { text: privateText }); await local.until(view => JSON.stringify(view.messages).includes(privateText))
  // The pong orders this observation after earlier sends on this same relay connection.
  const flushed = once(peer, 'pong'); peer.ping(); await flushed
  assert.ok(!relayMessages.some(m => m.includes(privateText) || m.includes(host.token) || /"type":"(?:state|hello|turn|result)"/.test(m)))
  assert.ok(!relayMessages.some(m => m.includes('owner.snapshot') || m.includes('/voice')))
})

class TestRelaySocket extends EventEmitter {
  pings = 0
  ping() { this.pings++ }
  terminate() { this.emit('close', 1006) }
}

test('host tickets accept UTC NaiveDateTime in a non-UTC zone and reject malformed views before dialing', async () => {
  const tz = process.env.TZ, naive = '2026-01-01T12:00:30.123456789'
  const view = { ticket: 'ab'.repeat(32), role: 'host', target_host_device_id: null, expires_at: naive }
  let dials = 0
  const relayFor = (body: unknown) => new OutboundRelay({
    origin: 'https://relay.invalid', deviceId: vectors.device_request.device_id, sign: () => Buffer.alloc(64),
    now: () => Date.parse('2026-01-01T12:00:00Z'), fetch: async () => Response.json(body),
    dial: () => {
      dials++
      return new TestRelaySocket() as unknown as WebSocket
    },
  })
  try {
    process.env.TZ = 'Pacific/Honolulu'
    for (const suffix of ['', 'Z', '+00:00']) {
      const relay = relayFor({ ...view, expires_at: naive + suffix })
      await relay.start(); relay.close()
    }
    for (const invalid of [null, { ...view, target_host_device_id: vectors.device_request.device_id },
      { ...view, expires_at: '2026-01-01 12:00:30Z' }, { ...view, expires_at: '2026-01-01T13:00:30+01:00' }]) {
      await assert.rejects(relayFor(invalid).start())
    }
    assert.equal(dials, 3)
  } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz }
})

test('watchdog keeps a responsive relay online, fences a missed pong, and does not reconnect an explicit close', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  try {
    for (const localClose of [false, true]) {
      const ws = new TestRelaySocket(), disconnects: number[] = []
      const deviceId = vectors.device_request.device_id
      const relay = new OutboundRelay({ origin: 'https://relay.invalid', deviceId, sign: () => Buffer.alloc(64),
        fetch: async () => Response.json({ role: 'host', target_host_device_id: null, ticket: 'ab'.repeat(32), expires_at: new Date(Date.now() + 30_000).toISOString() }),
        dial: () => ws as unknown as WebSocket, disconnected: code => disconnects.push(code),
      })
      await relay.start()
      ws.emit('message', Buffer.from(JSON.stringify({ type: 'ready', role: 'host', device_id: deviceId })), false)
      t.mock.timers.tick(30_000); assert.equal(ws.pings, 1)
      ws.emit('pong'); t.mock.timers.tick(30_000); assert.equal(ws.pings, 2); assert.equal(relay.ready, true)
      if (localClose) relay.close()
      t.mock.timers.tick(30_000); assert.equal(relay.ready, false)
      assert.deepEqual(disconnects, localClose ? [] : [1006]); assert.equal(ws.pings, 2)
    }
  } finally { t.mock.timers.reset() }
})

test('a dead line is noticed within four seconds in a call, and the relay is dialled again soon', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const ws = new TestRelaySocket(), disconnects: number[] = [], deviceId = vectors.device_request.device_id
  let isCalling = true
  const relay = new OutboundRelay({ origin: 'https://relay.invalid', deviceId, sign: () => Buffer.alloc(64), isCalling: () => isCalling,
    fetch: async () => Response.json({ role: 'host', target_host_device_id: null, ticket: 'ab'.repeat(32), expires_at: new Date(Date.now() + 30_000).toISOString() }),
    dial: () => ws as unknown as WebSocket, disconnected: code => disconnects.push(code),
  })
  t.after(() => relay.close())
  await relay.start()
  ws.emit('message', Buffer.from(JSON.stringify({ type: 'ready', role: 'host', device_id: deviceId })), false)
  for (let i = 0; i < 60; i++) { t.mock.timers.tick(1_000); if (i % 3 === 0) ws.emit('pong') } // slow, but alive
  assert.equal(relay.ready, true)
  isCalling = false
  ws.emit('pong'); ws.pings = 0
  t.mock.timers.tick(30_000); assert.equal(ws.pings, 1, 'outside a call it asks as rarely as before')
  ws.emit('pong'); isCalling = true
  t.mock.timers.tick(4_000); assert.equal(relay.ready, false); assert.deepEqual(disconnects, [1006])

  for (let attempt = 0; attempt < 40; attempt++) {
    const [soon, later] = [relayRetryMs(attempt, true), relayRetryMs(attempt, false)]
    assert.ok(soon > 0 && soon <= 10_000, `${soon} ms in a call`)
    assert.ok(later > 0 && later <= 120_000, `${later} ms otherwise`)
  }
  assert.ok(relayRetryMs(0, true) >= 250 && relayRetryMs(0, true) <= 500)
  assert.ok(relayRetryMs(20, true) >= 5_000 && relayRetryMs(20, true) <= 10_000)
  assert.ok(relayRetryMs(20, false) >= 60_000 && relayRetryMs(20, false) <= 120_000, 'a relay that is gone for long backs off with proportional jitter')
  assert.equal(relayRetryMs(0, true, 45_000), 45_000, 'Retry-After is enforced even while calling')
  assert.equal(relayRetryMs(20, false, 180_000), 180_000, 'Retry-After floor exceeds idle cap when server asks')
})

test('ticket errors preserve HTTP status and Retry-After (delta seconds and HTTP-date)', async () => {
  const fixedNow = Date.parse('2026-12-01T12:00:00Z')
  assert.equal(parseRetryAfterMs(null, fixedNow), 0)
  assert.equal(parseRetryAfterMs('not-a-date', fixedNow), 0)
  assert.equal(parseRetryAfterMs('42', fixedNow), 42_000)
  assert.equal(parseRetryAfterMs('Tue, 01 Dec 2026 12:01:30 GMT', fixedNow), 90_000)
  assert.equal(parseRetryAfterMs('Tue, 01 Dec 2026 11:59:00 GMT', fixedNow), 0)

  for (const status of [401, 403, 503, null]) {
    const relay = new OutboundRelay({ origin: 'https://relay.invalid', deviceId: vectors.device_request.device_id,
      sign: () => Buffer.alloc(64), fetch: async () => { if (status === null) throw TypeError('offline'); return new Response(null, { status }) },
    })
    await assert.rejects(relay.start(), e => e instanceof DeviceRequestError && e.status === status && e.retryAfterMs === 0)
    assert.equal(relay.connecting, false)
  }

  for (const [header, expectedMs] of [['15', 15_000], ['Tue, 01 Dec 2026 12:00:25 GMT', 25_000]] as const) {
    const relay = new OutboundRelay({
      origin: 'https://relay.invalid',
      deviceId: vectors.device_request.device_id,
      now: () => fixedNow,
      sign: () => Buffer.alloc(64),
      fetch: async () => new Response(null, { status: 429, headers: { 'Retry-After': header } }),
    })
    await assert.rejects(relay.start(), e => e instanceof DeviceRequestError && e.status === 429 && e.retryAfterMs === expectedMs)
  }
})

test('PersistentSessionReplayStore rejects replayed e2ee_hello_init across simulated host restart', async t => {
  const dir = temporaryDirectory(t)
  const file = join(dir, 'replay', 'seen-sessions.json')
  const firstStore = new PersistentSessionReplayStore(file, 32)
  const mac1 = await fixtureMac(t, { sessions: firstStore })
  const session1 = await (await mac1.phone().call()).live()
  const replayedHello = session1.hello
  assert.equal(lstatSync(file).mode & 0o777, 0o600, 'replay cache file must be 0600')
  assert.equal(lstatSync(join(dir, 'replay')).mode & 0o777, 0o700, 'replay cache dir must be 0700')

  // Simulate host restart with a fresh replay store loaded from disk.
  const secondStore = new PersistentSessionReplayStore(file, 32)
  assert.equal(secondStore.has(replayedHello.stream_id), true)
  const mac2 = await fixtureMac(t, { sessions: secondStore })
  mac2.server.toMac(JSON.stringify(replayedHello))
  await mac2.server.settled()
  await new Promise((r) => setTimeout(r, 30))
  assert.equal(mac2.bridge.leases.active, null, 'replayed e2ee_hello_init from before restart must be rejected')

  // A fresh session ID still connects cleanly after restart.
  const session2 = await (await mac2.phone().call()).live()
  assert.ok(session2.lease)
})
