import { createHash, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, randomUUID, sign, timingSafeEqual, verify, type KeyObject } from 'node:crypto'
import {
  canonicalBase64,
  canonicalHelloAck,
  canonicalHelloAckV2,
  canonicalHelloInit,
  canonicalHelloInitV2,
  check,
  ed25519PrivateKey,
  ed25519PublicKey,
  epochNumber,
  helloInit,
  helloInitV2,
  hex,
  isObject,
  lines,
  ML_KEM_1024_CT_BYTES,
  ML_KEM_1024_PUB_BYTES,
  parseWireObject,
  PQ_ALG_ML_KEM_1024,
  rawPublicKey,
  sortedScopes,
  uuid,
  voiceMode,
  x25519PrivateKey,
  x25519PublicKey,
  type HelloInit,
  type HelloInitV2,
  type PeerRole,
  type VoiceMode,
} from './canonical.ts'
import { EpochCipher, type EpochIdentity, type EpochKeys } from './frames.ts'

interface SubtleMLKem {
  generateKey(
    algorithm: { name: 'ML-KEM-1024' },
    extractable: boolean,
    keyUsages: ('encapsulateBits' | 'decapsulateBits')[],
  ): Promise<{ publicKey: unknown; privateKey: unknown }>
  exportKey(format: 'raw-public', key: unknown): Promise<ArrayBuffer>
  importKey(
    format: 'raw-public',
    keyData: Uint8Array,
    algorithm: { name: 'ML-KEM-1024' },
    extractable: boolean,
    keyUsages: ('encapsulateBits' | 'decapsulateBits')[],
  ): Promise<unknown>
  encapsulateBits(
    algorithm: { name: 'ML-KEM-1024' },
    publicKey: unknown,
  ): Promise<{ ciphertext: ArrayBuffer; sharedKey: ArrayBuffer }>
  decapsulateBits(algorithm: { name: 'ML-KEM-1024' }, privateKey: unknown, ciphertext: Uint8Array): Promise<ArrayBuffer>
}

function mlKemSubtle(): SubtleMLKem {
  const s = globalThis.crypto?.subtle as unknown as Partial<SubtleMLKem> | undefined
  check(
    s &&
      typeof s.generateKey === 'function' &&
      typeof s.exportKey === 'function' &&
      typeof s.importKey === 'function' &&
      typeof s.encapsulateBits === 'function' &&
      typeof s.decapsulateBits === 'function',
  )
  return s as SubtleMLKem
}

interface Transcript extends EpochIdentity {
  clientEphemeral: Uint8Array; hostEphemeral: Uint8Array; hostStatic: Uint8Array; clientStatic: Uint8Array
  clientNonce: string; hostNonce: string
}
interface TranscriptV2 extends Transcript {
  clientPqPub: Uint8Array
  hostPqCt: Uint8Array
}
const raw = (s: string) => Buffer.from(s, 'hex')
const asHex = (v: Uint8Array, size: number) => { check(v.byteLength === size); return Buffer.from(v).toString('hex') }
const sha256Hex = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

export function transcriptHash(t: Transcript): Buffer {
  return createHash('sha256').update(lines('hobkin-e2ee-transcript-v1', uuid(t.hostDeviceId), uuid(t.clientDeviceId), uuid(t.sessionId), epochNumber(t.epoch),
    asHex(t.clientEphemeral, 32), asHex(t.hostEphemeral, 32), hex(t.clientNonce, 16), hex(t.hostNonce, 16), asHex(t.hostStatic, 32), asHex(t.clientStatic, 32))).digest()
}

export function transcriptHashV2(t: TranscriptV2): Buffer {
  check(t.clientPqPub.byteLength === ML_KEM_1024_PUB_BYTES && t.hostPqCt.byteLength === ML_KEM_1024_CT_BYTES)
  return createHash('sha256')
    .update(
      lines(
        'hobkin-e2ee-transcript-v2',
        uuid(t.hostDeviceId),
        uuid(t.clientDeviceId),
        uuid(t.sessionId),
        epochNumber(t.epoch),
        asHex(t.clientEphemeral, 32),
        asHex(t.hostEphemeral, 32),
        hex(t.clientNonce, 16),
        hex(t.hostNonce, 16),
        asHex(t.hostStatic, 32),
        asHex(t.clientStatic, 32),
        PQ_ALG_ML_KEM_1024,
        sha256Hex(t.clientPqPub),
        sha256Hex(t.hostPqCt),
      ),
    )
    .digest()
}

function expand(t: Transcript, hash: Buffer, role: PeerRole, eph: KeyObject, identity: KeyObject): EpochKeys {
  check(role === 'client' || role === 'host')
  const host = role === 'host'
  const peerEph = x25519PublicKey(host ? t.clientEphemeral : t.hostEphemeral), peerStatic = x25519PublicKey(host ? t.clientStatic : t.hostStatic)
  const ikm = Buffer.alloc(96)
  function dh(offset: number, privateKey: KeyObject, publicKey: KeyObject) {
    const secret = diffieHellman({ privateKey, publicKey })
    try {
      check(secret.length === 32 && !timingSafeEqual(secret, Buffer.alloc(32)))
      secret.copy(ikm, offset)
    } finally { secret.fill(0) }
  }
  try {
    dh(0, eph, peerEph)
    dh(32, host ? identity : eph, host ? peerEph : peerStatic)
    dh(64, host ? eph : identity, host ? peerStatic : peerEph)
    const okm = Buffer.from(hkdfSync('sha256', ikm, hash, 'hobkin-e2ee-keys-v1', 72))
    return { transcriptHash: hash, c2hKey: okm.subarray(0, 32), h2cKey: okm.subarray(32, 64), c2hNoncePrefix: okm.subarray(64, 68), h2cNoncePrefix: okm.subarray(68, 72) }
  } finally { ikm.fill(0) }
}

function expandV2(
  t: TranscriptV2,
  hash: Buffer,
  role: PeerRole,
  eph: KeyObject,
  identity: KeyObject,
  pqSharedSecret: Uint8Array,
): EpochKeys {
  check(role === 'client' || role === 'host')
  const host = role === 'host'
  const peerEph = x25519PublicKey(host ? t.clientEphemeral : t.hostEphemeral)
  const peerStatic = x25519PublicKey(host ? t.clientStatic : t.hostStatic)
  const pqBuf = Buffer.from(pqSharedSecret)
  const ikm = Buffer.alloc(128)
  function dh(offset: number, privateKey: KeyObject, publicKey: KeyObject) {
    const secret = diffieHellman({ privateKey, publicKey })
    try {
      check(secret.length === 32 && !timingSafeEqual(secret, Buffer.alloc(32)))
      secret.copy(ikm, offset)
    } finally {
      secret.fill(0)
    }
  }
  try {
    check(pqBuf.length === 32 && !timingSafeEqual(pqBuf, Buffer.alloc(32)))
    dh(0, eph, peerEph)
    dh(32, host ? identity : eph, host ? peerEph : peerStatic)
    dh(64, host ? eph : identity, host ? peerStatic : peerEph)
    pqBuf.copy(ikm, 96)
    const okm = Buffer.from(hkdfSync('sha256', ikm, hash, 'hobkin-e2ee-keys-v2', 72))
    return {
      transcriptHash: hash,
      c2hKey: okm.subarray(0, 32),
      h2cKey: okm.subarray(32, 64),
      c2hNoncePrefix: okm.subarray(64, 68),
      h2cNoncePrefix: okm.subarray(68, 72),
    }
  } finally {
    pqBuf.fill(0)
    ikm.fill(0)
  }
}

export function deriveEpochKeys(t: Transcript & { role: PeerRole; localEphemeralPrivate: Uint8Array; localStaticPrivate: Uint8Array }): EpochKeys {
  return expand(t, transcriptHash(t), t.role, x25519PrivateKey(t.localEphemeralPrivate), x25519PrivateKey(t.localStaticPrivate))
}

interface DevicePin { deviceId: string; ed25519: string; x25519: string; grants: readonly string[] }
export interface HandshakeOptions {
  role: PeerRole; deviceId: string; signingSeed: Uint8Array; staticPrivate: Uint8Array; pin: DevicePin
  newSessionId?: () => string; ephemeralPrivate?: () => Uint8Array; nonce?: () => Uint8Array
}
export interface PublicHello { type: 'e2ee'; to_device_id: string; stream_id: string; seq: null; ciphertext_b64: string; signature_hex: string }
interface HelloAck {
  type: 'e2ee_hello_ack'; host_device_id: string; client_device_id: string; session_id: string; epoch: number
  host_eph_pub_hex: string; host_nonce_hex: string; selected_mode: VoiceMode; granted_scopes: string[]
}
interface HelloAckV2 extends HelloAck {
  pq_alg: typeof PQ_ALG_ML_KEM_1024
  host_pq_ct_b64: string
}
function helloAck(value: unknown): HelloAck {
  check(isObject(value) && Object.keys(value).length === 9 && value.type === 'e2ee_hello_ack')
  return { type: value.type, host_device_id: uuid(value.host_device_id), client_device_id: uuid(value.client_device_id), session_id: uuid(value.session_id),
    epoch: epochNumber(value.epoch), host_eph_pub_hex: hex(value.host_eph_pub_hex, 32), host_nonce_hex: hex(value.host_nonce_hex, 16),
    selected_mode: voiceMode(value.selected_mode), granted_scopes: sortedScopes(value.granted_scopes) }
}
function helloAckV2(value: unknown): HelloAckV2 {
  check(
    isObject(value) &&
      Object.keys(value).length === 11 &&
      value.type === 'e2ee_hello_ack' &&
      value.pq_alg === PQ_ALG_ML_KEM_1024,
  )
  const ct = canonicalBase64(value.host_pq_ct_b64, ML_KEM_1024_CT_BYTES)
  return {
    type: value.type,
    pq_alg: PQ_ALG_ML_KEM_1024,
    host_device_id: uuid(value.host_device_id),
    client_device_id: uuid(value.client_device_id),
    session_id: uuid(value.session_id),
    epoch: epochNumber(value.epoch),
    host_eph_pub_hex: hex(value.host_eph_pub_hex, 32),
    host_nonce_hex: hex(value.host_nonce_hex, 16),
    host_pq_ct_b64: ct.b64,
    selected_mode: voiceMode(value.selected_mode),
    granted_scopes: sortedScopes(value.granted_scopes),
  }
}
function transcript(i: HelloInit, a: HelloAck): Transcript {
  check(a.host_device_id === i.host_device_id && a.client_device_id === i.client_device_id && a.session_id === i.session_id && a.epoch === i.epoch)
  return { hostDeviceId: i.host_device_id, clientDeviceId: i.client_device_id, sessionId: i.session_id, epoch: i.epoch,
    clientEphemeral: raw(i.client_eph_pub_hex), hostEphemeral: raw(a.host_eph_pub_hex), hostStatic: raw(i.host_static_x25519_hex), clientStatic: raw(i.client_static_x25519_hex),
    clientNonce: i.client_nonce_hex, hostNonce: a.host_nonce_hex }
}
function transcriptV2(i: HelloInitV2, a: HelloAckV2): TranscriptV2 {
  return {
    ...transcript(i, a),
    clientPqPub: Buffer.from(i.client_pq_pub_b64, 'base64'),
    hostPqCt: Buffer.from(a.host_pq_ct_b64, 'base64'),
  }
}
interface Negotiated extends EpochIdentity { mode: VoiceMode; grants: readonly string[]; pqAlg?: typeof PQ_ALG_ML_KEM_1024 }

/** Owns exactly one paired, live transport. A new connection requires a new instance. */
export class E2eeHandshake {
  readonly #role: PeerRole
  readonly #deviceId: string
  readonly #peerId: string
  readonly #signing: KeyObject
  readonly #verifying: KeyObject
  readonly #identity: KeyObject
  readonly #ownStatic: string
  readonly #peerStatic: string
  readonly #pinGrants: ReadonlySet<string>
  readonly #newSessionId: () => string
  readonly #ephemeral: () => KeyObject
  readonly #nonce: () => Uint8Array
  #pending: { init: HelloInit; eph: KeyObject } | undefined
  #pendingPQ: { init: HelloInitV2; eph: KeyObject; pqPrivate: unknown } | undefined
  #live: { cipher: EpochCipher; session: Readonly<Negotiated>; prefs: VoiceMode[] } | undefined
  #closed = false

  constructor(o: HandshakeOptions) {
    check((o.role === 'host' || o.role === 'client') && o.deviceId !== o.pin.deviceId)
    this.#role = o.role; this.#deviceId = uuid(o.deviceId); this.#peerId = uuid(o.pin.deviceId)
    this.#signing = ed25519PrivateKey(o.signingSeed); this.#verifying = ed25519PublicKey(raw(hex(o.pin.ed25519, 32)))
    this.#identity = x25519PrivateKey(o.staticPrivate); this.#ownStatic = rawPublicKey(this.#identity).toString('hex'); this.#peerStatic = hex(o.pin.x25519, 32)
    this.#pinGrants = new Set(sortedScopes(o.pin.grants))
    const fixtureEphemeral = o.ephemeralPrivate
    this.#newSessionId = o.newSessionId ?? randomUUID
    this.#ephemeral = fixtureEphemeral ? () => x25519PrivateKey(fixtureEphemeral()) : () => generateKeyPairSync('x25519').privateKey
    this.#nonce = o.nonce ?? (() => randomBytes(16))
  }
  get cipher(): EpochCipher { check(this.#live && !this.#live.cipher.closed); return this.#live.cipher }
  get negotiated(): Readonly<Negotiated> { check(this.#live && !this.#live.cipher.closed); return this.#live.session }
  close(): void {
    this.#live?.cipher.close(); this.#live = undefined; this.#pending = undefined; this.#pendingPQ = undefined; this.#closed = true
  }
  #checkSelection(init: HelloInit, mode: VoiceMode, scopes: readonly string[]) {
    check(init.mode_prefs.includes(mode) && scopes.includes('voice') && scopes.every(scope => this.#pinGrants.has(scope)))
  }
  #pack(payload: HelloInit | HelloInitV2 | HelloAck | HelloAckV2, canonical: Buffer): PublicHello {
    return { type: 'e2ee', to_device_id: this.#peerId, stream_id: payload.session_id, seq: null,
      ciphertext_b64: Buffer.from(JSON.stringify(payload)).toString('base64'), signature_hex: sign(null, canonical, this.#signing).toString('hex') }
  }
  #unpack(input: unknown) {
    let v = input
    if (typeof v === 'string') { check(Buffer.byteLength(v) <= 65_536); v = parseWireObject(Buffer.from(v)) }
    check(isObject(v) && v.type === 'e2ee' && (v.seq === null || v.seq === undefined) && v.from_device_id === this.#peerId && v.to_device_id === this.#deviceId)
    check(Object.keys(v).every(k => ['type', 'to_device_id', 'from_device_id', 'stream_id', 'seq', 'ciphertext_b64', 'signature_hex'].includes(k)))
    const stream = uuid(v.stream_id), signature = raw(hex(v.signature_hex, 64)), b64 = v.ciphertext_b64
    check(typeof b64 === 'string' && b64.length > 0 && b64.length <= 65_536)
    const body = Buffer.from(b64, 'base64'); check(body.toString('base64') === b64)
    const payload = parseWireObject(body); check(payload.session_id === stream)
    return { payload, signature }
  }
  #establish(init: HelloInit, ack: HelloAck, t: Transcript, hash: Buffer, eph: KeyObject) {
    const session = Object.freeze({ hostDeviceId: t.hostDeviceId, clientDeviceId: t.clientDeviceId, sessionId: t.sessionId, epoch: t.epoch,
      mode: ack.selected_mode, grants: Object.freeze([...ack.granted_scopes]) })
    const keys = expand(t, hash, this.#role, eph, this.#identity)
    try {
      const cipher = new EpochCipher({ ...session, role: this.#role, keys })
      this.#live?.cipher.close(); this.#live = { cipher, session, prefs: init.mode_prefs }; this.#pending = undefined
    } finally {
      keys.c2hKey.fill(0); keys.h2cKey.fill(0); keys.c2hNoncePrefix.fill(0); keys.h2cNoncePrefix.fill(0)
    }
  }
  #establishV2(init: HelloInitV2, ack: HelloAckV2, t: TranscriptV2, hash: Buffer, eph: KeyObject, pqSecret: Uint8Array) {
    const session = Object.freeze({
      hostDeviceId: t.hostDeviceId,
      clientDeviceId: t.clientDeviceId,
      sessionId: t.sessionId,
      epoch: t.epoch,
      mode: ack.selected_mode,
      grants: Object.freeze([...ack.granted_scopes]),
      pqAlg: PQ_ALG_ML_KEM_1024,
    })
    const keys = expandV2(t, hash, this.#role, eph, this.#identity, pqSecret)
    try {
      const cipher = new EpochCipher({ ...session, role: this.#role, keys })
      this.#live?.cipher.close()
      this.#live = { cipher, session, prefs: init.mode_prefs }
      this.#pendingPQ = undefined
    } finally {
      keys.c2hKey.fill(0)
      keys.h2cKey.fill(0)
      keys.c2hNoncePrefix.fill(0)
      keys.h2cNoncePrefix.fill(0)
    }
  }
  #start(sessionId: string, epoch: number, modePrefs: readonly string[]): PublicHello {
    check(this.#pinGrants.has('voice'))
    const eph = this.#ephemeral(), init = helloInit({ type: 'e2ee_hello_init', host_device_id: this.#peerId, client_device_id: this.#deviceId, session_id: sessionId, epoch,
      client_eph_pub_hex: rawPublicKey(eph).toString('hex'), client_nonce_hex: asHex(this.#nonce(), 16), host_static_x25519_hex: this.#peerStatic,
      client_static_x25519_hex: this.#ownStatic, mode_prefs: modePrefs })
    const msg = this.#pack(init, canonicalHelloInit(init)); this.#pending = { init, eph }; return msg
  }
  async #startPQ(sessionId: string, epoch: number, modePrefs: readonly string[]): Promise<PublicHello> {
    check(this.#pinGrants.has('voice'))
    const subtle = mlKemSubtle()
    const pqPair = await subtle.generateKey({ name: 'ML-KEM-1024' }, true, ['encapsulateBits', 'decapsulateBits'])
    const pqPub = Buffer.from(await subtle.exportKey('raw-public', pqPair.publicKey))
    check(pqPub.length === ML_KEM_1024_PUB_BYTES)
    const eph = this.#ephemeral()
    const init = helloInitV2({
      type: 'e2ee_hello_init',
      pq_alg: PQ_ALG_ML_KEM_1024,
      host_device_id: this.#peerId,
      client_device_id: this.#deviceId,
      session_id: sessionId,
      epoch,
      client_eph_pub_hex: rawPublicKey(eph).toString('hex'),
      client_nonce_hex: asHex(this.#nonce(), 16),
      host_static_x25519_hex: this.#peerStatic,
      client_static_x25519_hex: this.#ownStatic,
      client_pq_pub_b64: pqPub.toString('base64'),
      mode_prefs: modePrefs,
    })
    const msg = this.#pack(init, canonicalHelloInitV2(init))
    this.#pendingPQ = { init, eph, pqPrivate: pqPair.privateKey }
    return msg
  }
  initiate(modePrefs: readonly string[]): PublicHello {
    check(!this.#closed && this.#role === 'client' && !this.#pending && !this.#pendingPQ && !this.#live)
    return this.#start(uuid(this.#newSessionId()), 1, modePrefs)
  }
  initiateRekey(modePrefs?: readonly string[]): PublicHello {
    check(!this.#closed && this.#role === 'client' && !this.#pending && !this.#pendingPQ && this.#live && !this.#live.cipher.closed)
    const live = this.#live
    live.cipher.close()
    try { return this.#start(live.session.sessionId, epochNumber(live.session.epoch + 1), modePrefs ?? live.prefs) }
    catch (e) { this.close(); throw e }
  }
  async initiatePQ(modePrefs: readonly string[]): Promise<PublicHello> {
    check(!this.#closed && this.#role === 'client' && !this.#pending && !this.#pendingPQ && !this.#live)
    return this.#startPQ(uuid(this.#newSessionId()), 1, modePrefs)
  }
  async initiateRekeyPQ(modePrefs?: readonly string[]): Promise<PublicHello> {
    check(!this.#closed && this.#role === 'client' && !this.#pending && !this.#pendingPQ && this.#live && !this.#live.cipher.closed)
    const live = this.#live
    live.cipher.close()
    try {
      return await this.#startPQ(live.session.sessionId, epochNumber(live.session.epoch + 1), modePrefs ?? live.prefs)
    } catch (e) {
      this.close()
      throw e
    }
  }
  #verifiedInit(input: unknown): HelloInit {
    check(!this.#closed && this.#role === 'host' && !this.#live?.cipher.closed && this.#pinGrants.has('voice'))
    const { payload, signature } = this.#unpack(input), i = helloInit(payload)
    check(i.host_device_id === this.#deviceId && i.client_device_id === this.#peerId && i.host_static_x25519_hex === this.#ownStatic && i.client_static_x25519_hex === this.#peerStatic)
    const live = this.#live?.session
    check(live ? i.session_id === live.sessionId && i.epoch === live.epoch + 1 : i.epoch === 1)
    check(verify(null, canonicalHelloInit(i), this.#verifying, signature))
    return i
  }
  #verifiedInitPQ(input: unknown): HelloInitV2 {
    check(!this.#closed && this.#role === 'host' && !this.#live?.cipher.closed && this.#pinGrants.has('voice'))
    const { payload, signature } = this.#unpack(input)
    const i = helloInitV2(payload)
    check(
      i.host_device_id === this.#deviceId &&
        i.client_device_id === this.#peerId &&
        i.host_static_x25519_hex === this.#ownStatic &&
        i.client_static_x25519_hex === this.#peerStatic,
    )
    const live = this.#live?.session
    check(live ? i.session_id === live.sessionId && i.epoch === live.epoch + 1 : i.epoch === 1)
    check(verify(null, canonicalHelloInitV2(i), this.#verifying, signature))
    return i
  }
  /** Authenticate classical v1 offers before consulting local provider policy. */
  inspectInit(input: unknown): { modePrefs: readonly VoiceMode[]; epoch: number; sessionId: string } {
    try {
      const i = this.#verifiedInit(input)
      return { modePrefs: i.mode_prefs, epoch: i.epoch, sessionId: i.session_id }
    } catch (e) { this.close(); throw e }
  }
  /** Whether an offer names the next epoch of this live session. It is not verified: this only says whose offer to check it as. */
  isNextEpoch(input: unknown): boolean {
    const live = this.#live?.session
    if (!live) return false
    try {
      const { payload } = this.#unpack(input)
      return payload.session_id === live.sessionId && payload.epoch === live.epoch + 1
    } catch {
      return false
    }
  }
  /**
   * Authenticate mandatory hybrid PQ v2 offers (rejects classical v1 downgrade). An offer that does not hold leaves a
   * live session as it was: anyone on the relay can send one.
   */
  inspectInitPQ(input: unknown): { modePrefs: readonly VoiceMode[]; epoch: number; sessionId: string } {
    const i = this.#verifiedInitPQ(input)
    return { modePrefs: i.mode_prefs, epoch: i.epoch, sessionId: i.session_id }
  }
  acceptInit(input: unknown, mode: string, grants: readonly string[]): PublicHello {
    try {
      const i = this.#verifiedInit(input)
      const selected = voiceMode(mode), scopes = sortedScopes(grants); this.#checkSelection(i, selected, scopes)
      this.#live?.cipher.close()
      const eph = this.#ephemeral(), ack: HelloAck = { type: 'e2ee_hello_ack', host_device_id: i.host_device_id, client_device_id: i.client_device_id, session_id: i.session_id,
        epoch: i.epoch, host_eph_pub_hex: rawPublicKey(eph).toString('hex'), host_nonce_hex: asHex(this.#nonce(), 16), selected_mode: selected, granted_scopes: scopes }
      const t = transcript(i, ack), hash = transcriptHash(t), msg = this.#pack(ack, canonicalHelloAck(hash.toString('hex'), selected, scopes))
      this.#establish(i, ack, t, hash, eph); return msg
    } catch (e) { this.close(); throw e }
  }
  async acceptInitPQ(input: unknown, mode: string, grants: readonly string[]): Promise<PublicHello> {
    try {
      const i = this.#verifiedInitPQ(input)
      const selected = voiceMode(mode), scopes = sortedScopes(grants)
      this.#checkSelection(i, selected, scopes)
      const subtle = mlKemSubtle()
      const clientPqPubBytes = Buffer.from(i.client_pq_pub_b64, 'base64')
      const imported = await subtle.importKey('raw-public', clientPqPubBytes, { name: 'ML-KEM-1024' }, true, ['encapsulateBits'])
      const { ciphertext, sharedKey } = await subtle.encapsulateBits({ name: 'ML-KEM-1024' }, imported)
      const ctBuf = Buffer.from(ciphertext)
      const ssBuf = Buffer.from(sharedKey)
      try {
        check(ctBuf.length === ML_KEM_1024_CT_BYTES && ssBuf.length === 32)
        this.#live?.cipher.close()
        const eph = this.#ephemeral()
        const ack: HelloAckV2 = {
          type: 'e2ee_hello_ack',
          pq_alg: PQ_ALG_ML_KEM_1024,
          host_device_id: i.host_device_id,
          client_device_id: i.client_device_id,
          session_id: i.session_id,
          epoch: i.epoch,
          host_eph_pub_hex: rawPublicKey(eph).toString('hex'),
          host_nonce_hex: asHex(this.#nonce(), 16),
          host_pq_ct_b64: ctBuf.toString('base64'),
          selected_mode: selected,
          granted_scopes: scopes,
        }
        const t = transcriptV2(i, ack)
        const hash = transcriptHashV2(t)
        const msg = this.#pack(ack, canonicalHelloAckV2(hash.toString('hex'), selected, scopes))
        this.#establishV2(i, ack, t, hash, eph, ssBuf)
        return msg
      } finally {
        ssBuf.fill(0)
      }
    } catch (e) {
      this.close()
      throw e
    }
  }
  acceptAck(input: unknown): void {
    try {
      check(!this.#closed && this.#role === 'client' && this.#pending)
      const { init, eph } = this.#pending, { payload, signature } = this.#unpack(input), ack = helloAck(payload), t = transcript(init, ack), hash = transcriptHash(t)
      this.#checkSelection(init, ack.selected_mode, ack.granted_scopes)
      check(verify(null, canonicalHelloAck(hash.toString('hex'), ack.selected_mode, ack.granted_scopes), this.#verifying, signature))
      this.#establish(init, ack, t, hash, eph)
    } catch (e) { this.close(); throw e }
  }
  async acceptAckPQ(input: unknown): Promise<void> {
    try {
      check(!this.#closed && this.#role === 'client' && this.#pendingPQ)
      const { init, eph, pqPrivate } = this.#pendingPQ
      const { payload, signature } = this.#unpack(input)
      const ack = helloAckV2(payload)
      const t = transcriptV2(init, ack)
      const hash = transcriptHashV2(t)
      this.#checkSelection(init, ack.selected_mode, ack.granted_scopes)
      check(
        verify(
          null,
          canonicalHelloAckV2(hash.toString('hex'), ack.selected_mode, ack.granted_scopes),
          this.#verifying,
          signature,
        ),
      )
      const subtle = mlKemSubtle()
      const ssBuf = Buffer.from(
        await subtle.decapsulateBits({ name: 'ML-KEM-1024' }, pqPrivate, Buffer.from(ack.host_pq_ct_b64, 'base64')),
      )
      try {
        check(ssBuf.length === 32)
        this.#establishV2(init, ack, t, hash, eph, ssBuf)
      } finally {
        ssBuf.fill(0)
      }
    } catch (e) {
      this.close()
      throw e
    }
  }
}
