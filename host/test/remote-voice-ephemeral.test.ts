import assert from 'node:assert/strict'
import { test } from 'node:test'
import v from '#shared/test/remote-e2ee-vectors.json'

const b = (hex: string) => Buffer.from(hex, 'hex')
function barrier() { let release = () => {}; const promise = new Promise<void>(done => { release = done }); return { promise, release } }
function inbound(wire: Uint8Array, sender: string) { const copy = Buffer.from(wire); b(sender.replaceAll('-', '')).copy(copy, 2); return copy }

test('mints only constrained single-use tokens and gates direct-session calls and quiet updates on the lease', async () => {
  const { DirectVoiceSession } = await import('../src/remote/ephemeral.ts'), { RemoteVoiceLeases } = await import('../src/remote/leases.ts')
  const { EpochCipher } = await import('#shared/remote/frames.ts')
  const p = v.pairing, h = v.handshake, secret = 'fixture-parent-not-for-phone', token = 'auth_tokens/fixture-only', model = 'models/fixture-live', voice = 'Kore'
  let now = 1_800_000_000_000, mints = 0
  const opts = { hostDeviceId: p.host_device_id, clientDeviceId: p.client_device_id, sessionId: h.session_id, epoch: 1, keys: { transcriptHash: b(h.transcript_hash_hex), c2hKey: b(h.c2h_key_hex), h2cKey: b(h.h2c_key_hex), c2hNoncePrefix: b(h.c2h_nonce_prefix_hex), h2cNoncePrefix: b(h.h2c_nonce_prefix_hex) } }
  const client = new EpochCipher({ ...opts, role: 'client' }), host = new EpochCipher({ ...opts, role: 'host' }), wire: Buffer[] = []
  const leases = new RemoteVoiceLeases(), lease = leases.acquireRemote({ deviceId: p.client_device_id, sessionId: h.session_id, epoch: 1, grants: p.capabilities }, 'gemini_ephemeral')
  const calls: string[] = [], tools = [{ name: 'list_agents', description: 'List visible agents', parameters: { type: 'OBJECT', properties: {} } }], instruction = 'Show only granted agent status.'
  const entered = barrier(), release = barrier()
  const session = new DirectVoiceSession({ lease, leases, now: () => now, cipher: host, sendBinary: (data: Uint8Array) => { wire.push(Buffer.from(data)) },
    setup: { model, voice, systemInstruction: instruction, tools }, key: secret,
    fetch: async (request: Request) => {
      mints++; const url = new URL(request.url); assert.equal(url.origin, 'https://generativelanguage.googleapis.com'); assert.equal(url.pathname, '/v1beta/auth_tokens'); assert.equal(request.method, 'POST')
      const body = await request.json(); assert.equal(body.uses, 1); assert.ok(Date.parse(body.expireTime) > now && Date.parse(body.expireTime) <= now + 30 * 60_000)
      const constraints = body.liveConnectConstraints; assert.equal(constraints.model, model)
      const config = constraints.config; assert.equal(config.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName, voice)
      assert.deepEqual(config.tools, [{ functionDeclarations: tools }]); assert.deepEqual(config.systemInstruction.parts, [{ text: instruction }])
      return Response.json({ name: token, expireTime: body.expireTime, newSessionExpireTime: body.newSessionExpireTime })
    }, executeTool: async (principal: typeof lease.principal, name: string, args: Record<string, unknown>, signal: AbortSignal) => {
      assert.equal(principal, lease.principal); calls.push(name)
      if (args.wait === true) { entered.release(); await release.promise; assert.ok(signal.aborted) }
      return { count: 1 }
    },
  })
  const drain = () => wire.splice(0).map(data => {
    assert.equal(data[1], 2); assert.ok(!data.includes(Buffer.from(token)) && !data.includes(Buffer.from(secret)))
    return JSON.parse(Buffer.from(client.open(inbound(data, p.host_device_id)).plaintext).toString())
  })
  await session.start(); const [grant] = drain(); assert.equal(grant.type, 'voice_grant'); assert.equal(grant.mode, 'gemini_ephemeral'); assert.equal(grant.lease_id, lease.id)
  assert.equal(grant.auth_token, token); assert.equal(grant.model, model); assert.equal(grant.voice, voice); assert.equal(new URL(grant.ws_url).protocol, 'wss:'); assert.equal(new URL(grant.ws_url).hostname, 'generativelanguage.googleapis.com')
  assert.equal(grant.lease_ttl_s, 30); assert.equal(grant.heartbeat_interval_s, 10); assert.ok(!JSON.stringify(grant).includes(secret)); assert.equal(grant.resumption_handle, undefined)
  let ctrl = 0
  const control = (message: Record<string, unknown>) => session.receiveBinary(inbound(client.seal(2, 0, Buffer.from(JSON.stringify({ ...message, ctrl_seq: ++ctrl, lease_id: lease.id }))), p.client_device_id))
  const call = (id: string, name: string, args = {}) => control({ type: 'tool_call', call_id: id, name, args })
  await call('a', 'list_agents'); assert.ok(drain().some(r => r.type === 'tool_result' && r.call_id === 'a' && r.status === 'ok'))
  await call('a', 'list_agents'); await call('b', 'change_settings'); assert.deepEqual(calls, ['list_agents']); drain()
  session.observeTurn({ userSpeaking: true, busy: false }); session.queueUpdate({ kind: 'agent_status', id: 'a1b2c3d4', title: 'Fixture', state: 'completed', rawTranscript: secret }); await session.flushUpdates(); assert.deepEqual(drain(), [])
  session.observeTurn({ userSpeaking: false, busy: true }); now += 3000; await session.flushUpdates(); assert.deepEqual(drain(), [])
  session.observeTurn({ userSpeaking: false, busy: false }); now += 3000; await session.flushUpdates(); const [update] = drain(); assert.equal(update.type, 'companion_update'); assert.ok(!JSON.stringify(update).includes(secret))
  const pending = Promise.allSettled([call('pending', 'list_agents', { wait: true })]); await entered.promise
  await control({ type: 'tool_cancel', call_ids: ['pending'] }); release.release(); await pending
  assert.ok(!drain().some(r => r.type === 'tool_result' && r.call_id === 'pending' && r.status === 'ok'))
  leases.release(lease); await assert.rejects(call('c', 'list_agents')); await assert.rejects(session.start()); assert.deepEqual(calls, ['list_agents', 'list_agents']); assert.equal(mints, 1)
})
