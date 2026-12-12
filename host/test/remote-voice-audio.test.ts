import assert from 'node:assert/strict'
import { test } from 'node:test'
import v from '#shared/test/remote-e2ee-vectors.json'

const bytes = (hex: string) => Buffer.from(hex, 'hex')
function forwarded(wire: Uint8Array, sender: string) { const copy = Buffer.from(wire); bytes(sender.replaceAll('-', '')).copy(copy, 2); return copy }

test('falls back to encrypted negotiated media with bounded buffers, interrupt handling and no upstream key disclosure', async () => {
  const { RelayAudioSession, selectVoiceMode, negotiateAudioCodec } = await import('../src/remote/audio.ts')
  const { RemoteVoiceLeases } = await import('../src/remote/leases.ts'), { EpochCipher } = await import('#shared/remote/frames.ts')
  const p = v.pairing, h = v.handshake
  for (const capabilities of [{ kind: 'private_proxy', constrainedMint: false }, { kind: 'direct_google', constrainedMint: false }, { kind: 'direct_google', constrainedMint: true, preferRelay: true }]) {
    assert.equal(selectVoiceMode(h.mode_prefs, capabilities), 'relay_audio')
  }
  assert.throws(() => selectVoiceMode(['gemini_ephemeral'], { kind: 'private_proxy', constrainedMint: false }))
  const pcm = { pcm16: true, aacEldEncoder: false, aacEldDecoder: false }, aac = { pcm16: true, aacEldEncoder: true, aacEldDecoder: true }
  assert.equal(negotiateAudioCodec(pcm, aac), 'pcm16'); assert.equal(negotiateAudioCodec(aac, { ...aac, aacEldEncoder: false }), 'pcm16'); assert.equal(negotiateAudioCodec(aac, aac), 'aac_eld')
  const opts = { hostDeviceId: p.host_device_id, clientDeviceId: p.client_device_id, sessionId: h.session_id, epoch: 1, keys: { c2hKey: bytes(h.c2h_key_hex), h2cKey: bytes(h.h2c_key_hex), c2hNoncePrefix: bytes(h.c2h_nonce_prefix_hex), h2cNoncePrefix: bytes(h.h2c_nonce_prefix_hex), transcriptHash: bytes(h.transcript_hash_hex) } }
  const host = new EpochCipher({ ...opts, role: 'host' }), client = new EpochCipher({ ...opts, role: 'client' }), leases = new RemoteVoiceLeases()
  const lease = leases.acquireRemote({ deviceId: p.client_device_id, sessionId: h.session_id, epoch: 1, grants: p.capabilities }, 'relay_audio')
  const token = 'fixture-proxy-private', proxy = 'wss://upstream.invalid/fixture', toPhone: Buffer[] = [], toProvider: Buffer[] = []
  let ready = false, interrupted = 0, closed = false
  const session = new RelayAudioSession({ leases, lease, cipher: host, codec: 'pcm16', maxBufferedBytes: 16,
    connectUpstream: () => ({ get isReady() { return ready }, sendAudioPcm16: (data: Uint8Array) => { toProvider.push(Buffer.from(data)) }, interrupt: () => { interrupted++ }, close: () => { closed = true } }),
    provider: { wsUrl: proxy, headers: { Authorization: 'Bearer ' + token } }, sendBinary: (data: Uint8Array) => { toPhone.push(Buffer.from(data)) },
  })
  await session.start(); const grantWire = toPhone.shift(); assert.ok(grantWire); assert.equal(grantWire[1], 2)
  const grant = JSON.parse(Buffer.from(client.open(forwarded(grantWire, p.host_device_id)).plaintext).toString()); assert.equal(grant.type, 'voice_grant'); assert.equal(grant.mode, 'relay_audio')
  assert.equal(grant.audio_codec, 'pcm16'); assert.deepEqual([grant.audio_rate_in, grant.audio_rate_out], [16_000, 24_000]); assert.equal(grant.auth_token, undefined)
  assert.ok(!JSON.stringify(grant).includes(token) && !JSON.stringify(grant).includes(proxy)); const chunk = Buffer.from('0100020003000400', 'hex')
  const send = (flags: number, data = chunk) => forwarded(client.seal(1, flags, data), p.client_device_id)
  for (let i = 0; i < 10; i++) await session.receiveBinary(send(0x14)); assert.deepEqual(toProvider, []); assert.ok(session.bufferedBytes <= 16)
  const forged = send(0x16); forged[forged.length - 1] ^= 1
  await assert.rejects(session.receiveBinary(forged)); assert.equal(interrupted, 0)
  ready = true; await session.upstreamReady(); assert.ok(toProvider.length > 0 && Buffer.concat(toProvider).length <= 16)
  await session.receiveBinary(send(0x14)); assert.deepEqual(toProvider.at(-1), chunk); await session.receiveBinary(send(0x16)); assert.equal(interrupted, 1); assert.equal(session.bufferedBytes, 0)
  const received = toProvider.length
  for (const flags of [0x18, 0x24]) await assert.rejects(async () => session.receiveBinary(send(flags))) // non-negotiated AAC / wrong rate
  assert.equal(toProvider.length, received); session.upstreamAudio(chunk); const audio = toPhone.pop(); assert.ok(audio); assert.equal(audio[1], 1); assert.equal(audio.readUInt16BE(46), 0x25)
  assert.deepEqual(Buffer.from(client.open(forwarded(audio, p.host_device_id)).plaintext), chunk)
  leases.release(lease); assert.ok(closed); await assert.rejects(session.receiveBinary(send(0x14))); assert.equal(toProvider.length, received)
  toPhone.length = 0; session.upstreamAudio(chunk); assert.deepEqual(toPhone, [])
})
