import assert from 'node:assert/strict'
import { createPrivateKey, sign } from 'node:crypto'
import { test } from 'node:test'
import v from '#shared/test/remote-e2ee-vectors.json'

const bytes = (hex: string) => Buffer.from(hex, 'hex')
const hex = (data: Uint8Array) => Buffer.from(data).toString('hex')

test('matches the shared wire vectors and rejects unauthenticated, malformed, replayed and wrong-epoch frames', async () => {
  const { E2eeHandshake, deriveEpochKeys } = await import('#shared/remote/e2ee.ts')
  const { canonicalHelloInit, canonicalHelloAck, canonicalDeviceRequest, canonicalPairingApproval, canonicalApproval } = await import('#shared/remote/canonical.ts')
  const { EpochCipher, encodeAad, frameNonce } = await import('#shared/remote/frames.ts')
  const p = v.pairing, h = v.handshake, a = v.approval, n = v.negative_cases, d = v.device_request
  const ids = { hostDeviceId: p.host_device_id, clientDeviceId: p.client_device_id, sessionId: h.session_id, epoch: h.epoch }
  assert.equal(hex(canonicalPairingApproval(p.pairing_id, p.host_device_id, p.client_ed25519.pub_hex, p.client_x25519.pub_hex, p.challenge_nonce, p.capabilities)), p.approval_canonical_hex)
  assert.equal(hex(canonicalDeviceRequest({ deviceId: d.device_id, method: d.method, target: d.target, timestamp: d.timestamp, nonce: d.nonce, idempotencyKey: d.idempotency_key, body: Buffer.from(d.body_utf8) })), d.canonical_hex)
  assert.equal(hex(canonicalHelloInit(h.hello_init.payload)), h.hello_init.canonical_hex)
  assert.equal(hex(canonicalHelloAck(h.transcript_hash_hex, h.selected_mode, h.granted_scopes)), h.hello_ack.canonical_hex)
  for (const decision of ['approve', 'deny'] as const) {
    assert.equal(hex(canonicalApproval({ clientDeviceId: p.client_device_id, hostDeviceId: p.host_device_id, sessionId: h.session_id, challengeId: a.challenge_id, actionDigest: a.action_digest_sha256, nonce: a.nonce_hex, decision })), a[decision].canonical_hex)
  }
  const make = (role: 'host' | 'client', fixed = true, peerEd?: string) => {
    const host = role === 'host'
    return new E2eeHandshake({ role, deviceId: host ? ids.hostDeviceId : ids.clientDeviceId,
      signingSeed: bytes((host ? p.host_ed25519 : p.client_ed25519).priv_hex), staticPrivate: bytes((host ? p.host_x25519 : p.client_x25519).priv_hex),
      pin: { deviceId: host ? ids.clientDeviceId : ids.hostDeviceId, ed25519: peerEd ?? (host ? p.client_ed25519 : p.host_ed25519).pub_hex, x25519: (host ? p.client_x25519 : p.host_x25519).pub_hex, grants: p.capabilities },
      ...(fixed && { newSessionId: () => ids.sessionId, ephemeralPrivate: () => bytes(host ? h.host_eph_priv_hex : h.client_eph_priv_hex), nonce: () => bytes(host ? h.host_nonce_hex : h.client_nonce_hex) }),
    })
  }
  const host = make('host'), client = make('client')
  const init = client.initiate(h.mode_prefs); assert.deepEqual(JSON.parse(bytesFromHello(init)), h.hello_init.payload); assert.equal(init.signature_hex, h.hello_init.signature_hex)
  assert.equal(init.stream_id, ids.sessionId); assert.equal(init.to_device_id, ids.hostDeviceId); assert.equal(init.seq ?? null, null)
  const receivedInit = { ...init, from_device_id: ids.clientDeviceId }
  assert.throws(() => make('host', true, p.host_ed25519.pub_hex).acceptInit(receivedInit, h.selected_mode, h.granted_scopes))
  for (const bad of [{ signature_hex: '00'.repeat(64) }, { from_device_id: ids.hostDeviceId }, { stream_id: p.pairing_id }]) {
    assert.throws(() => make('host').acceptInit({ ...receivedInit, ...bad }, h.selected_mode, h.granted_scopes))
  }
  const ack = host.acceptInit(receivedInit, h.selected_mode, h.granted_scopes); assert.deepEqual(JSON.parse(bytesFromHello(ack)), h.hello_ack.payload); assert.equal(ack.signature_hex, h.hello_ack.signature_hex)
  const receivedAck = { ...ack, from_device_id: ids.hostDeviceId }; client.acceptAck(receivedAck)
  assert.throws(() => host.acceptInit(receivedInit, h.selected_mode, h.granted_scopes)); assert.throws(() => client.acceptAck(receivedAck))
  for (const changes of [{ selected_mode: n.mode_downgrade.selected_mode }, { granted_scopes: [...p.capabilities, 'approvals'] }, { type: 'tool_call' }]) {
    const pending = make('client'); pending.initiate(h.mode_prefs)
    assert.throws(() => pending.acceptAck({ ...receivedAck, ciphertext_b64: Buffer.from(JSON.stringify({ ...h.hello_ack.payload, ...changes })).toString('base64') }))
  }
  // A valid Host signature cannot authorize an unoffered mode or scopes beyond the pairing.
  const hostKey = createPrivateKey({ key: bytes('302e020100300506032b657004220420' + p.host_ed25519.priv_hex), type: 'pkcs8', format: 'der' })
  for (const selection of [{ mode: 'relay_audio', scopes: p.capabilities }, { mode: h.selected_mode, scopes: [...p.capabilities, 'approvals'].sort() }]) {
    const pending = make('client'); pending.initiate(['gemini_ephemeral'])
    const payload = { ...h.hello_ack.payload, selected_mode: selection.mode, granted_scopes: selection.scopes }
    const signed = ['hobkin-e2ee-hello-ack-v1', h.transcript_hash_hex, selection.mode, selection.scopes.join(',')].join('\n')
    assert.throws(() => pending.acceptAck({ ...receivedAck, ciphertext_b64: Buffer.from(JSON.stringify(payload)).toString('base64'), signature_hex: sign(null, Buffer.from(signed), hostKey).toString('hex') }))
  }
  const derive = (role: 'host' | 'client', invalid = false) => deriveEpochKeys({ ...ids, role, clientEphemeral: bytes(invalid ? n.all_zero_x25519_pub_hex : h.client_eph_pub_hex), hostEphemeral: bytes(h.host_eph_pub_hex),
    localEphemeralPrivate: bytes(role === 'host' ? h.host_eph_priv_hex : h.client_eph_priv_hex), localStaticPrivate: bytes((role === 'host' ? p.host_x25519 : p.client_x25519).priv_hex),
    hostStatic: bytes(p.host_x25519.pub_hex), clientStatic: bytes(p.client_x25519.pub_hex), clientNonce: h.client_nonce_hex, hostNonce: h.host_nonce_hex })
  assert.throws(() => derive('host', true)); const keys = derive('host'); assert.deepEqual(derive('client'), keys)
  assert.equal(hex(keys.transcriptHash), h.transcript_hash_hex); assert.deepEqual([keys.c2hKey, keys.h2cKey, keys.c2hNoncePrefix, keys.h2cNoncePrefix].map(hex), [h.c2h_key_hex, h.h2c_key_hex, h.c2h_nonce_prefix_hex, h.h2c_nonce_prefix_hex])
  const makeCipher = (role: 'host' | 'client') => new EpochCipher({ ...ids, role, keys })
  const contexts = { host: makeCipher('host'), client: makeCipher('client') }
  for (const f of v.frames) {
    const c2h = f.direction === 'c2h', sender = contexts[c2h ? 'client' : 'host'], receiver = contexts[c2h ? 'host' : 'client']
    const fields = { ...ids, direction: c2h ? 'c2h' as const : 'h2c' as const, kind: f.frame_kind, seq: BigInt(f.seq), flags: f.flags }
    assert.equal(hex(encodeAad(fields)), f.aad_hex); assert.equal(hex(frameNonce(c2h ? keys.c2hNoncePrefix : keys.h2cNoncePrefix, fields.seq)), f.nonce_hex)
    const sealed = sender.seal(f.frame_kind, f.flags, bytes(f.plaintext_hex)); assert.equal(hex(sealed), f.wire_outbound_hex)
    const padded = Buffer.concat([Buffer.alloc(7), bytes(f.wire_inbound_hex), Buffer.alloc(9)])
    assert.equal(hex(receiver.open(padded.subarray(7, -9)).plaintext), f.plaintext_hex)
  }
  const f0 = v.frames[0], valid = bytes(n.replayed_seq.first_inbound_hex)
  for (const wire of [n.mutated_tag, n.mutated_aad_flags, n.reserved_bit, n.wrong_direction, n.wrong_epoch, n.zero_seq, n.rekey_required, f0.wire_outbound_hex]) assert.throws(() => makeCipher('host').open(bytes(wire)))
  for (const index of [0, 1, 2, 18, 48]) { const bad = Buffer.from(valid); bad[index] ^= 1; assert.throws(() => makeCipher('host').open(bad)) }
  for (const length of [0, 47, 63, 16_385]) assert.throws(() => makeCipher('host').open(Buffer.alloc(length)))
  const sender = makeCipher('client'); for (const length of [0, 16_320]) assert.equal(sender.seal(1, 0x14, Buffer.alloc(length)).length, length + 64)
  assert.throws(() => sender.seal(1, 0x14, Buffer.alloc(16_321)))
  const receive = makeCipher('host'); assert.throws(() => receive.open(bytes(n.large_seq_bad_tag)))
  assert.equal(hex(receive.open(valid).plaintext), f0.plaintext_hex); assert.throws(() => receive.open(bytes(n.replayed_seq.second_inbound_hex)))
  const control = v.frames.find(f => f.id === n.ctrl_seq_gap.after_frame); assert.ok(control)
  const gap = makeCipher('host'); gap.open(bytes(control.wire_inbound_hex)) // dropped seq 1 media, first control still valid
  assert.throws(() => gap.open(bytes(n.ctrl_seq_gap.wire_inbound_hex))); assert.ok(gap.closed, 'an authenticated control gap terminates the session')
  const freshClient = make('client', false), freshHost = make('host', false)
  const freshInit = freshClient.initiate(h.mode_prefs); assert.notEqual(freshInit.stream_id, ids.sessionId)
  const exchange = (hello: typeof freshInit) => freshClient.acceptAck({ ...freshHost.acceptInit({ ...hello, from_device_id: ids.clientDeviceId }, h.selected_mode, h.granted_scopes), from_device_id: ids.hostDeviceId })
  exchange(freshInit); assert.throws(() => freshHost.cipher.open(valid))
  const controlOnly = bytes(control.plaintext_hex), firstCipher = freshClient.cipher
  const before = firstCipher.seal(2, 0, controlOnly); const rekey = freshClient.initiateRekey(); assert.equal(rekey.stream_id, freshInit.stream_id)
  assert.equal(JSON.parse(bytesFromHello(rekey)).epoch, 2); assert.throws(() => firstCipher.seal(2, 0, controlOnly)); exchange(rekey)
  const after = freshClient.cipher.seal(2, 0, controlOnly); assert.notDeepEqual(before.subarray(48), after.subarray(48)); assert.equal(Buffer.from(after).readBigUInt64BE(38), 1n)
  const rewritten = Buffer.from(before); bytes(ids.clientDeviceId.replaceAll('-', '')).copy(rewritten, 2); assert.throws(() => freshHost.cipher.open(rewritten))
})

function bytesFromHello(hello: { ciphertext_b64: string }) { return Buffer.from(hello.ciphertext_b64, 'base64').toString('utf8') }
