import { createHash, createPrivateKey, createPublicKey, sign, verify, type KeyObject } from 'node:crypto'

export type VoiceMode = 'gemini_ephemeral' | 'relay_audio'
export type PeerRole = 'host' | 'client'
const modes = ['gemini_ephemeral', 'relay_audio'] as const
const clientScopes = ['voice', 'chat', 'agents_read', 'agents_steer', 'approvals', 'review_sync', 'handoff', 'tickets', 'brain', 'routines'] as const

export function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid remote protocol data')
}

export function uuid(value: unknown): string {
  check(typeof value === 'string' && value.length === 36 && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value))
  return value
}

export function hex(value: unknown, byteLength: number): string {
  check(typeof value === 'string' && value.length === byteLength * 2 && !/[^0-9a-f]/.test(value))
  return value
}

export function epochNumber(value: unknown): number {
  check(typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= 0xffffffff)
  return value
}

export function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/** Native JSON grammar and fatal UTF-8 decoding, with duplicate (including escaped) member names rejected. */
export function parseWireObject(bytes: Uint8Array): Record<string, unknown> {
  try {
    const text = UTF8_FATAL.decode(bytes)
    const parsed: unknown = JSON.parse(text)
    check(isObject(parsed))
    // JSON.parse accepts the last duplicate silently. On valid JSON, a quoted token
    // followed by a colon can only be a member name in the innermost open object.
    const objects: Set<string>[] = []
    for (const [token, name] of text.matchAll(/("(?:[^"\\]|\\.)*")(?:\s*:)?|[{}]/g)) {
      if (token === '{') objects.push(new Set())
      else if (token === '}') objects.pop()
      else if (name && token.endsWith(':')) {
        const members = objects.at(-1)
        const key: string = name.includes('\\') ? JSON.parse(name) : name.slice(1, -1)
        check(members && !members.has(key))
        members.add(key)
      }
    }
    return parsed
  } catch {
    // Native parse errors may quote secret control payloads.
    throw new Error('Invalid remote JSON')
  }
}

function sortedEnum<T extends string>(values: unknown, choices: readonly T[]): T[] {
  check(Array.isArray(values) && values.length > 0)
  const result = new Set<T>()
  for (const value of values) {
    const allowed = choices.find(choice => choice === value)
    check(allowed !== undefined)
    result.add(allowed)
  }
  return [...result].sort()
}

export const sortedModes = (value: unknown) => sortedEnum(value, modes)
export const sortedScopes = (value: unknown) => sortedEnum(value, clientScopes)
export function voiceMode(value: unknown): VoiceMode {
  check(value === 'relay_audio' || value === 'gemini_ephemeral')
  return value
}

export interface HelloInit {
  type: 'e2ee_hello_init'
  host_device_id: string
  client_device_id: string
  session_id: string
  epoch: number
  client_eph_pub_hex: string
  client_nonce_hex: string
  host_static_x25519_hex: string
  client_static_x25519_hex: string
  mode_prefs: VoiceMode[]
}

export function helloInit(value: unknown): HelloInit {
  check(isObject(value) && Object.keys(value).length === 10 && value.type === 'e2ee_hello_init')
  return { type: value.type, host_device_id: uuid(value.host_device_id), client_device_id: uuid(value.client_device_id),
    session_id: uuid(value.session_id), epoch: epochNumber(value.epoch), client_eph_pub_hex: hex(value.client_eph_pub_hex, 32),
    client_nonce_hex: hex(value.client_nonce_hex, 16), host_static_x25519_hex: hex(value.host_static_x25519_hex, 32),
    client_static_x25519_hex: hex(value.client_static_x25519_hex, 32), mode_prefs: sortedModes(value.mode_prefs) }
}

export const PQ_ALG_ML_KEM_1024 = 'ml-kem-1024' as const
export const ML_KEM_1024_PUB_BYTES = 1568
export const ML_KEM_1024_CT_BYTES = 1568

export function canonicalBase64(value: unknown, exactBytes: number): { b64: string; bytes: Buffer } {
  check(typeof value === 'string' && value.length > 0 && value.length <= Math.ceil((exactBytes * 4) / 3) + 4)
  const bytes = Buffer.from(value, 'base64')
  check(bytes.length === exactBytes && bytes.toString('base64') === value)
  return { b64: value, bytes }
}

export interface HelloInitV2 extends HelloInit {
  pq_alg: typeof PQ_ALG_ML_KEM_1024
  client_pq_pub_b64: string
}

export function helloInitV2(value: unknown): HelloInitV2 {
  check(
    isObject(value) &&
      Object.keys(value).length === 12 &&
      value.type === 'e2ee_hello_init' &&
      value.pq_alg === PQ_ALG_ML_KEM_1024,
  )
  const pq = canonicalBase64(value.client_pq_pub_b64, ML_KEM_1024_PUB_BYTES)
  return {
    type: value.type,
    pq_alg: PQ_ALG_ML_KEM_1024,
    host_device_id: uuid(value.host_device_id),
    client_device_id: uuid(value.client_device_id),
    session_id: uuid(value.session_id),
    epoch: epochNumber(value.epoch),
    client_eph_pub_hex: hex(value.client_eph_pub_hex, 32),
    client_nonce_hex: hex(value.client_nonce_hex, 16),
    host_static_x25519_hex: hex(value.host_static_x25519_hex, 32),
    client_static_x25519_hex: hex(value.client_static_x25519_hex, 32),
    client_pq_pub_b64: pq.b64,
    mode_prefs: sortedModes(value.mode_prefs),
  }
}

export const lines = (...parts: (string | number)[]) => Buffer.from(parts.join('\n'), 'utf8')

export function canonicalHelloInit(value: unknown): Buffer {
  const i = helloInit(value)
  return lines('hobkin-e2ee-hello-init-v1', i.host_device_id, i.client_device_id, i.session_id, i.epoch,
    i.client_eph_pub_hex, i.client_nonce_hex, i.host_static_x25519_hex, i.client_static_x25519_hex, i.mode_prefs.join(','))
}

export function canonicalHelloInitV2(value: unknown): Buffer {
  const i = helloInitV2(value)
  const pqPubHash = createHash('sha256').update(Buffer.from(i.client_pq_pub_b64, 'base64')).digest('hex')
  return lines(
    'hobkin-e2ee-hello-init-v2',
    i.host_device_id,
    i.client_device_id,
    i.session_id,
    i.epoch,
    i.client_eph_pub_hex,
    i.client_nonce_hex,
    i.host_static_x25519_hex,
    i.client_static_x25519_hex,
    i.pq_alg,
    pqPubHash,
    i.mode_prefs.join(','),
  )
}

export function canonicalHelloAck(transcriptHashHex: string, mode: string, grants: readonly string[]): Buffer {
  return lines('hobkin-e2ee-hello-ack-v1', hex(transcriptHashHex, 32), voiceMode(mode), sortedScopes(grants).join(','))
}

export function canonicalHelloAckV2(transcriptHashHex: string, mode: string, grants: readonly string[]): Buffer {
  return lines('hobkin-e2ee-hello-ack-v2', hex(transcriptHashHex, 32), voiceMode(mode), sortedScopes(grants).join(','))
}

export function canonicalDeviceRequest(req: { deviceId: string; method: string; target: string; timestamp: string; nonce: string; idempotencyKey: string; body: Uint8Array }): Buffer {
  check(req.method.length > 0 && !/[^A-Z]/.test(req.method) && req.target.startsWith('/') && !/[\s#\0]/.test(req.target))
  check(req.timestamp.length === 10 && /^[1-9]\d{9}$/.test(req.timestamp))
  return lines('hobkin-device-v1', uuid(req.deviceId), req.method, req.target, req.timestamp, hex(req.nonce, 16),
    req.idempotencyKey === '' ? '' : uuid(req.idempotencyKey), createHash('sha256').update(req.body).digest('hex'))
}

export function canonicalPairingApproval(pairingId: string, hostId: string, clientEd: string, clientX: string, challenge: string, grants: readonly string[]): Buffer {
  return lines('hobkin-pairing-approve-v1', uuid(pairingId), uuid(hostId), hex(clientEd, 32), hex(clientX, 32), hex(challenge, 16), sortedScopes(grants).join(','))
}

export function canonicalApproval(a: { clientDeviceId: string; hostDeviceId: string; sessionId: string; challengeId: string; actionDigest: string; nonce: string; decision: string }): Buffer {
  check(a.decision === 'approve' || a.decision === 'deny')
  return lines('hobkin-approval-v1', uuid(a.clientDeviceId), uuid(a.hostDeviceId), uuid(a.sessionId), uuid(a.challengeId), hex(a.actionDigest, 32), hex(a.nonce, 16), a.decision)
}

export function computePairingSas(hostEd: string, hostX: string, clientEd: string, clientX: string, challenge: string): string {
  const hash = createHash('sha256').update('hobkin-pairing-sas-v1\n')
  for (const key of [hostEd, hostX, clientEd, clientX]) hash.update(Buffer.from(hex(key, 32), 'hex'))
  const digits = (hash.update(hex(challenge, 16)).digest().readUInt32BE() % 1_000_000).toString().padStart(6, '0')
  return digits.slice(0, 3) + '-' + digits.slice(3)
}

// RFC 8410 PKCS#8 and SubjectPublicKeyInfo: OIDs 1.3.101.112 (Ed25519) and 1.3.101.110 (X25519).
function privateKey(raw: Uint8Array, oid: '70' | '6e'): KeyObject {
  check(raw instanceof Uint8Array && raw.length === 32)
  const der = Buffer.concat([Buffer.from(`302e020100300506032b65${oid}04220420`, 'hex'), raw])
  try { return createPrivateKey({ key: der, type: 'pkcs8', format: 'der' }) } finally { der.fill(0) }
}
function publicKey(raw: Uint8Array, oid: '70' | '6e'): KeyObject {
  check(raw instanceof Uint8Array && raw.length === 32)
  return createPublicKey({ key: Buffer.concat([Buffer.from(`302a300506032b65${oid}032100`, 'hex'), raw]), type: 'spki', format: 'der' })
}
export const ed25519PrivateKey = (seed: Uint8Array) => privateKey(seed, '70')
export const ed25519PublicKey = (raw: Uint8Array) => publicKey(raw, '70')
export const x25519PrivateKey = (raw: Uint8Array) => privateKey(raw, '6e')
export const x25519PublicKey = (raw: Uint8Array) => publicKey(raw, '6e')
export function rawPublicKey(key: KeyObject): Buffer {
  check(key.asymmetricKeyType === 'ed25519' || key.asymmetricKeyType === 'x25519')
  return (key.type === 'private' ? createPublicKey(key) : key).export({ type: 'spki', format: 'der' }).subarray(-32)
}
export const signEd25519 = (seed: Uint8Array, message: Uint8Array) => sign(null, message, ed25519PrivateKey(seed))
export function verifyEd25519(publicHex: string, message: Uint8Array, signatureHex: string): boolean {
  try { return verify(null, message, ed25519PublicKey(Buffer.from(hex(publicHex, 32), 'hex')), Buffer.from(hex(signatureHex, 64), 'hex')) }
  catch { return false }
}
