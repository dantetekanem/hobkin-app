import { createCipheriv, createDecipheriv } from 'node:crypto'
import { check, epochNumber, hex, isObject, parseWireObject, uuid, voiceMode, type PeerRole } from './canonical.ts'
import { checkCallControl, type FrameId } from './calls.ts'
import { checkAgentControl } from './history.ts'
import { checkFileControl, checkListControl, isRemoteEngine, isRemoteId, MESSAGE_BYTES } from './messaging.ts'
import { noticePhone } from './notices.ts'
import { checkUploadControl, checkUploadIds } from './uploads.ts'

export interface EpochIdentity { hostDeviceId: string; clientDeviceId: string; sessionId: string; epoch: number }
export interface EpochKeys { transcriptHash: Uint8Array; c2hKey: Uint8Array; h2cKey: Uint8Array; c2hNoncePrefix: Uint8Array; h2cNoncePrefix: Uint8Array }
export type Direction = 'c2h' | 'h2c'
export interface Header { kind: number; peerDeviceId: string; sessionId: string; epoch: number; seq: bigint; flags: number }
export interface AadFields extends EpochIdentity { kind: number; direction: Direction; seq: bigint; flags: number }
const HEADER = 48, TAG = 16, MAX_FRAME = 16_384, REKEY_AT = 0xffffffffn
const uuidBytes = (text: string) => Buffer.from(uuid(text).replaceAll('-', ''), 'hex')
function uuidString(b: Buffer, start: number): string {
  const s = b.toString('hex', start, start + 16)
  return `${s.slice(0, 8)}-${s.slice(8, 12)}-${s.slice(12, 16)}-${s.slice(16, 20)}-${s.slice(20)}`
}
function checkSeq(seq: bigint) { check(typeof seq === 'bigint' && seq > 0n && seq < REKEY_AT) }
function checkFlags(kind: number, flags: number) {
  check((kind === 1 || kind === 2) && Number.isInteger(flags) && flags >= 0 && flags < 64)
  check((flags & 0x0c) !== 0x0c && (flags & 0x30) !== 0x30)
  if (kind === 1) check((flags & 0x0c) !== 0 && (flags & 0x30) !== 0)
  if (kind === 2) check((flags & 0x3e) === 0)
}
function writeTail(b: Buffer, offset: number, h: { epoch: number; seq: bigint; flags: number }) {
  checkSeq(h.seq)
  b.writeUInt32BE(epochNumber(h.epoch), offset); b.writeBigUInt64BE(h.seq, offset + 4); b.writeUInt16BE(h.flags, offset + 12)
}
export function encodeHeader(h: Header): Buffer {
  checkFlags(h.kind, h.flags)
  const b = Buffer.alloc(HEADER)
  b[0] = 1; b[1] = h.kind; uuidBytes(h.peerDeviceId).copy(b, 2); uuidBytes(h.sessionId).copy(b, 18); writeTail(b, 34, h)
  return b
}
export function decodeHeader(bytes: Uint8Array): Header {
  check(bytes.byteLength === HEADER)
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const kind = b.readUInt8(1), flags = b.readUInt16BE(46), seq = b.readBigUInt64BE(38)
  check(b[0] === 1); checkFlags(kind, flags); checkSeq(seq)
  return { kind, flags, seq, epoch: epochNumber(b.readUInt32BE(34)), peerDeviceId: uuidString(b, 2), sessionId: uuidString(b, 18) }
}
export function encodeAad(f: AadFields): Buffer {
  checkFlags(f.kind, f.flags)
  check(f.direction === ((f.flags & 1) ? 'h2c' : 'c2h'))
  const b = Buffer.alloc(83)
  b.write('hobkin-e2ee-aad-v1', 0, 'ascii'); b[18] = 1; b[19] = f.kind; b[20] = f.direction === 'c2h' ? 1 : 2
  uuidBytes(f.hostDeviceId).copy(b, 21); uuidBytes(f.clientDeviceId).copy(b, 37); uuidBytes(f.sessionId).copy(b, 53); writeTail(b, 69, f)
  return b
}
export function frameNonce(prefix: Uint8Array, seq: bigint): Buffer {
  check(prefix.byteLength === 4); checkSeq(seq)
  const b = Buffer.alloc(12); b.set(prefix); b.writeBigUInt64BE(seq, 4); return b
}

// Envelope-level schema only. Lease lifetime, tool/approval authority, mode-specific
// provider restrictions and media policy must still be verified by the consuming endpoint.
function validateControl(plaintext: Buffer, direction: Direction, expectedSeq: number) {
  const m = parseWireObject(plaintext)
  const text = (s: unknown, max = Infinity) => typeof s === 'string' && s.length > 0 && (max === Infinity || s.length <= max || [...s].length <= max)
  const uint = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0
  const utc = (s: unknown) => typeof s === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/.test(s) && Number.isFinite(Date.parse(s))
  const oneOf = (s: unknown, ...values: string[]) => typeof s === 'string' && values.includes(s)
  const lease = () => uuid(m.lease_id)
  const from = (d: Direction) => check(direction === d)
  const errorCode = () => check(m.error_code === undefined || (typeof m.error_code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(m.error_code)))
  check(m.ctrl_seq === expectedSeq)
  switch (m.type) {
    case 'voice_grant':
      from('h2c'); lease(); check(uint(m.lease_ttl_s) && m.lease_ttl_s !== 0 && uint(m.heartbeat_interval_s) && m.heartbeat_interval_s !== 0 && utc(m.expires_at))
      if (voiceMode(m.mode) === 'relay_audio') {
        check(oneOf(m.audio_codec, 'pcm16', 'aac_eld') && m.audio_rate_in === 16000 && m.audio_rate_out === 24000 && m.auth_token === undefined && m.ws_url === undefined)
      } else {
        check(text(m.auth_token) && typeof m.ws_url === 'string' && m.ws_url.startsWith('wss://') && text(m.model) && text(m.voice))
      }
      break
    case 'lease_heartbeat':
      from('c2h'); lease(); check(uint(m.client_ts_ms) && (m.user_speaking === undefined || typeof m.user_speaking === 'boolean') && (m.turn_busy === undefined || typeof m.turn_busy === 'boolean')); break
    case 'lease_heartbeat_ack': from('h2c'); lease(); check(uint(m.client_ts_ms) && uint(m.host_ts_ms) && utc(m.lease_expires_at)); break
    case 'session_close': lease(); check(oneOf(m.reason, 'user_disconnect', 'host_takeover', 'revoked', 'lease_expired', 'protocol_error', 'host_sleeping')); break
    case 'rekey_request': from('h2c'); check(oneOf(m.reason, 'seq_budget', 'policy')); break
    case 'tool_call': from('c2h'); lease(); check(text(m.call_id, 128) && text(m.name) && isObject(m.args)); break
    case 'tool_cancel': from('c2h'); lease(); check(Array.isArray(m.call_ids) && m.call_ids.every(id => text(id, 128))); break
    case 'tool_result':
      from('h2c'); lease(); check(text(m.call_id, 128) && oneOf(m.status, 'ok', 'denied', 'error', 'approval_required') && (m.result === undefined || isObject(m.result))); errorCode(); break
    case 'companion_update': from('h2c'); lease(); uuid(m.update_id); check(text(m.text, 4096)); break
    case 'approval_request':
      from('h2c'); lease(); uuid(m.challenge_id); uuid(m.session_id); hex(m.action_digest_sha256, 32); hex(m.nonce_hex, 16)
      check(text(m.action_kind) && text(m.target_id) && text(m.summary) && utc(m.expires_at)); break
    case 'approval_response': from('c2h'); lease(); uuid(m.challenge_id); check(oneOf(m.decision, 'approve', 'deny')); hex(m.signature_hex, 64); break
    case 'approval_result':
      from('h2c'); uuid(m.challenge_id); check(oneOf(m.status, 'executed', 'denied', 'expired', 'invalid', 'indeterminate') && (m.summary === undefined || text(m.summary, 1024))); break
    case 'chat_send': from('c2h'); uuid(m.message_id); check(text(m.text, 4096)); break
    case 'chat_event':
      from('h2c'); uuid(m.message_id); check(oneOf(m.status, 'accepted', 'reply', 'denied', 'error') && (m.text === undefined || text(m.text, 8192))); errorCode(); break
    case 'agents_snapshot': {
      from('h2c'); lease()
      const states = ['working', 'waiting', 'running', 'queued', 'done', 'completed', 'failed', 'interrupted', 'idle', 'unknown']
      const kinds = ['hobkin', 'subagent', 'run']
      const sources = ['pi', 'claude', 'antigravity', 'teams', 'run']
      const utf8 = (s: unknown, max: number): s is string => typeof s === 'string' && s.length > 0 && Buffer.byteLength(s) <= max
      check(
        Array.isArray(m.agents) &&
          m.agents.length <= 32 &&
          m.agents.every(
            (a) =>
              isObject(a) &&
              utf8(a.id, 64) &&
              utf8(a.title, 80) &&
              oneOf(a.state, ...states) &&
              oneOf(a.kind, ...kinds) &&
              (a.parent_id === undefined || utf8(a.parent_id, 64)) &&
              (a.activity === undefined || utf8(a.activity, 512)) &&
              (a.source === undefined || oneOf(a.source, ...sources)) &&
              (a.at === undefined || uint(a.at)) &&
              (a.since === undefined || uint(a.since)) &&
              (a.unread === undefined || typeof a.unread === 'boolean') &&
              (a.doing === undefined || utf8(a.doing, 80)) &&
              (a.helpers === undefined || uint(a.helpers)),
          ),
      )
      break
    }
    case 'chat_preview_request': {
      from('c2h'); lease()
      check(typeof m.agent_id === 'string' && m.agent_id.length > 0 && Buffer.byteLength(m.agent_id) <= 64)
      break
    }
    case 'chat_preview': {
      from('h2c'); lease()
      const states = ['working', 'waiting', 'running', 'queued', 'done', 'completed', 'failed', 'interrupted', 'idle', 'unknown']
      const utf8 = (s: unknown, max: number): s is string => typeof s === 'string' && s.length > 0 && Buffer.byteLength(s) <= max
      check(
        utf8(m.agent_id, 64) &&
          utf8(m.title, 80) &&
          oneOf(m.state, ...states) &&
          Array.isArray(m.turns) &&
          m.turns.length <= 16 &&
          m.turns.every(
            (t) =>
              isObject(t) &&
              oneOf(t.role, 'user', 'assistant') &&
              utf8(t.text, 1200) &&
              (t.at === undefined || utf8(t.at, 40)),
          ),
      )
      break
    }
    case 'agent_send': {
      from('c2h'); lease(); uuid(m.message_id)
      const utf8 = (s: unknown, max: number): s is string => typeof s === 'string' && s.length > 0 && Buffer.byteLength(s) <= max
      const imagesOk =
        m.images === undefined ||
        (Array.isArray(m.images) &&
          m.images.length > 0 &&
          m.images.length <= 4 &&
          m.images.every((id) => utf8(id, 64)))
      checkUploadIds(m.files)
      const hasImages = Array.isArray(m.images) && m.images.length > 0
      const textOk =
        typeof m.text === 'string' &&
        Buffer.byteLength(m.text) <= MESSAGE_BYTES &&
        (hasImages || m.files !== undefined || m.text.length > 0)
      check(
        utf8(m.agent_id, 64) &&
          /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(m.agent_id) &&
          textOk &&
          imagesOk &&
          (m.report === undefined || (m.agent_id === 'main' && isRemoteId(m.report))),
      )
      break
    }
    case 'agent_send_result': {
      from('h2c'); lease(); uuid(m.message_id)
      const utf8 = (s: unknown, max: number): s is string => typeof s === 'string' && s.length > 0 && Buffer.byteLength(s) <= max
      check(
        utf8(m.agent_id, 64) &&
          oneOf(m.status, 'sent', 'queued', 'denied', 'error'),
      )
      errorCode()
      break
    }
    case 'agent_start': {
      from('c2h'); lease(); uuid(m.request_id)
      const utf8 = (s: unknown, max: number): s is string => typeof s === 'string' && s.length > 0 && Buffer.byteLength(s) <= max
      const imagesOk =
        m.images === undefined ||
        (Array.isArray(m.images) &&
          m.images.length > 0 &&
          m.images.length <= 4 &&
          m.images.every((id) => utf8(id, 64)))
      checkUploadIds(m.files)
      const hasImages = Array.isArray(m.images) && m.images.length > 0
      const textOk =
        typeof m.text === 'string' &&
        Buffer.byteLength(m.text) <= MESSAGE_BYTES &&
        // With an engine picked, the agent may wait for its first message.
        (hasImages || m.files !== undefined || m.text.length > 0 || m.engine !== undefined)
      check(
        textOk &&
          imagesOk &&
          (m.engine === undefined || isRemoteEngine(m.engine)) &&
          (m.title === undefined || utf8(m.title, 80)) &&
          (m.cwd === undefined || (utf8(m.cwd, 256) && !/[\u0000-\u001f\u007f]/.test(m.cwd))),
      )
      break
    }
    case 'agent_start_result': {
      from('h2c'); lease(); uuid(m.request_id)
      const utf8 = (s: unknown, max: number): s is string => typeof s === 'string' && s.length > 0 && Buffer.byteLength(s) <= max
      check(
        oneOf(m.status, 'started', 'denied', 'error') &&
          (m.agent_id === undefined || utf8(m.agent_id, 64)) &&
          (m.title === undefined || utf8(m.title, 80)),
      )
      errorCode()
      break
    }
    case 'attachment_chunk': {
      from('c2h'); lease(); uuid(m.upload_id)
      const utf8 = (s: unknown, max: number): s is string => typeof s === 'string' && s.length > 0 && Buffer.byteLength(s) <= max
      check(
        utf8(m.agent_id, 64) &&
          /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/.test(m.agent_id) &&
          uint(m.index) &&
          uint(m.total) &&
          m.total >= 1 &&
          m.total <= 256 &&
          m.index < m.total &&
          oneOf(m.mime, 'image/jpeg', 'image/png', 'image/webp') &&
          (m.name === undefined || utf8(m.name, 80)) &&
          typeof m.data_b64 === 'string' &&
          m.data_b64.length > 0 &&
          m.data_b64.length <= 12_000 &&
          /^[A-Za-z0-9+/=]+$/.test(m.data_b64),
      )
      break
    }
    case 'attachment_ack': {
      from('h2c'); lease(); uuid(m.upload_id)
      const utf8 = (s: unknown, max: number): s is string => typeof s === 'string' && s.length > 0 && Buffer.byteLength(s) <= max
      check(
        oneOf(m.status, 'ready', 'denied', 'error') &&
          (m.attachment_id === undefined || utf8(m.attachment_id, 64)),
      )
      errorCode()
      break
    }
    case 'list_open': case 'list_close': case 'list_ack': case 'report_read': case 'chat_seen':
    case 'action_answer': case 'routine_enable': case 'routine_run':
      from('c2h'); lease(); checkListControl(m); break
    case 'list_data': from('h2c'); lease(); checkListControl(m); break
    case 'file_request': case 'file_cancel': case 'file_ack': from('c2h'); lease(); uuid(m.transfer_id); checkFileControl(m); break
    case 'file_chunk': case 'file_error': from('h2c'); lease(); uuid(m.transfer_id); checkFileControl(m); break
    case 'upload_open': case 'upload_piece': case 'upload_cancel': from('c2h'); lease(); checkUploadControl(m); break
    case 'upload_state': from('h2c'); lease(); checkUploadControl(m); break
    case 'call_open': case 'call_hold': case 'call_close': from('c2h'); lease(); checkCallControl(m); break
    case 'call_state': from('h2c'); lease(); checkCallControl(m); break
    case 'agent_close': case 'agent_reopen': from('c2h'); lease(); checkAgentControl(m); break
    case 'agent_close_result': case 'agent_reopen_result': from('h2c'); lease(); checkAgentControl(m); errorCode(); break
    case 'notice_register': from('c2h'); lease(); noticePhone(m); break
    case 'notice_stop': from('c2h'); lease(); break
    default: throw new Error('Unknown remote control')
  }
}

export class EpochCipher {
  readonly #ids: EpochIdentity
  readonly #peer: string
  readonly #send: Direction
  readonly #recv: Direction
  readonly #keys: Record<Direction, { key: Buffer; prefix: Buffer }>
  readonly #peerBytes: Buffer
  readonly #sessionBytes: Buffer
  readonly #sendHeaderTemplate: Buffer
  readonly #sendAadTemplate: Buffer
  readonly #recvAadTemplate: Buffer
  #sent = 0n
  #received = 0n
  #sentCtrl = 0
  #receivedCtrl = 0
  #closed = false

  constructor(o: EpochIdentity & { role: PeerRole; keys: EpochKeys }) {
    check((o.role === 'client' || o.role === 'host') && o.hostDeviceId !== o.clientDeviceId)
    this.#ids = { hostDeviceId: uuid(o.hostDeviceId), clientDeviceId: uuid(o.clientDeviceId), sessionId: uuid(o.sessionId), epoch: epochNumber(o.epoch) }
    this.#send = o.role === 'host' ? 'h2c' : 'c2h'
    this.#recv = this.#send === 'c2h' ? 'h2c' : 'c2h'
    this.#peer = o.role === 'host' ? o.clientDeviceId : o.hostDeviceId
    const { c2hKey, h2cKey, c2hNoncePrefix, h2cNoncePrefix } = o.keys
    check(c2hKey.byteLength === 32 && h2cKey.byteLength === 32 && c2hNoncePrefix.byteLength === 4 && h2cNoncePrefix.byteLength === 4)
    this.#keys = { c2h: { key: Buffer.from(c2hKey), prefix: Buffer.from(c2hNoncePrefix) }, h2c: { key: Buffer.from(h2cKey), prefix: Buffer.from(h2cNoncePrefix) } }

    const hostBytes = uuidBytes(this.#ids.hostDeviceId)
    const clientBytes = uuidBytes(this.#ids.clientDeviceId)
    this.#peerBytes = o.role === 'host' ? clientBytes : hostBytes
    this.#sessionBytes = uuidBytes(this.#ids.sessionId)

    this.#sendHeaderTemplate = Buffer.alloc(HEADER)
    this.#sendHeaderTemplate[0] = 1
    this.#peerBytes.copy(this.#sendHeaderTemplate, 2)
    this.#sessionBytes.copy(this.#sendHeaderTemplate, 18)
    this.#sendHeaderTemplate.writeUInt32BE(this.#ids.epoch, 34)

    const makeAadTemplate = (direction: Direction): Buffer => {
      const b = Buffer.alloc(83)
      b.write('hobkin-e2ee-aad-v1', 0, 'ascii')
      b[18] = 1
      b[20] = direction === 'c2h' ? 1 : 2
      hostBytes.copy(b, 21)
      clientBytes.copy(b, 37)
      this.#sessionBytes.copy(b, 53)
      b.writeUInt32BE(this.#ids.epoch, 69)
      return b
    }
    this.#sendAadTemplate = makeAadTemplate(this.#send)
    this.#recvAadTemplate = makeAadTemplate(this.#recv)
  }
  get closed(): boolean { return this.#closed }
  /** The frame sealed last. */
  get last(): FrameId { return { sessionId: this.#ids.sessionId, epoch: this.#ids.epoch, seq: this.#sent } }
  /** The frame opened last. */
  get opened(): FrameId { return { ...this.last, seq: this.#received } }
  close(): void {
    this.#closed = true
    for (const { key, prefix } of Object.values(this.#keys)) { key.fill(0); prefix.fill(0) }
  }
  sealControl(message: Readonly<Record<string, unknown>>): Buffer {
    const payload = Buffer.from(JSON.stringify({ ...message, ctrl_seq: this.#sentCtrl + 1 }))
    try { return this.seal(2, this.#send === 'h2c' ? 1 : 0, payload) } finally { payload.fill(0) }
  }
  seal(kind: number, flags: number, plaintext: Uint8Array): Buffer {
    check(!this.closed && plaintext.byteLength <= MAX_FRAME - HEADER - TAG)
    const seq = this.#sent + 1n, direction = this.#send
    checkFlags(kind, flags)
    check(direction === ((flags & 1) ? 'h2c' : 'c2h'))
    checkSeq(seq)
    const aad = Buffer.from(this.#sendAadTemplate)
    aad[19] = kind
    aad.writeBigUInt64BE(seq, 73)
    aad.writeUInt16BE(flags, 81)
    const header = Buffer.from(this.#sendHeaderTemplate)
    header[1] = kind
    header.writeBigUInt64BE(seq, 38)
    header.writeUInt16BE(flags, 46)
    const { key, prefix } = this.#keys[direction]
    const body = Buffer.from(plaintext)
    try {
      if (kind === 2) validateControl(body, direction, this.#sentCtrl + 1)
      // Burn the nonce before encryption, independent of downstream delivery.
      this.#sent = seq
      const cipher = createCipheriv('aes-256-gcm', key, frameNonce(prefix, seq), { authTagLength: TAG })
      cipher.setAAD(aad)
      const sealed = Buffer.concat([header, cipher.update(body), cipher.final(), cipher.getAuthTag()])
      if (kind === 2) this.#sentCtrl++
      return sealed
    } finally { body.fill(0) }
  }
  open(bytes: Uint8Array): Header & { plaintext: Buffer } {
    check(!this.closed && bytes.byteLength >= HEADER + TAG && bytes.byteLength <= MAX_FRAME)
    const wire = Buffer.from(bytes)
    const kind = wire.readUInt8(1), flags = wire.readUInt16BE(46), seq = wire.readBigUInt64BE(38)
    check(wire[0] === 1); checkFlags(kind, flags); checkSeq(seq)
    const epoch = epochNumber(wire.readUInt32BE(34))
    check(wire.subarray(2, 18).equals(this.#peerBytes) && wire.subarray(18, 34).equals(this.#sessionBytes) && epoch === this.#ids.epoch && seq > this.#received)
    const direction = this.#recv
    check(direction === ((flags & 1) ? 'h2c' : 'c2h'))
    const aad = Buffer.from(this.#recvAadTemplate)
    aad[19] = kind
    aad.writeBigUInt64BE(seq, 73)
    aad.writeUInt16BE(flags, 81)
    const { key, prefix } = this.#keys[direction]
    const decipher = createDecipheriv('aes-256-gcm', key, frameNonce(prefix, seq), { authTagLength: TAG })
    decipher.setAAD(aad); decipher.setAuthTag(wire.subarray(-TAG))
    const tentative = decipher.update(wire.subarray(HEADER, -TAG))
    try { decipher.final() } catch { tentative.fill(0); throw new Error('Remote frame authentication failed') }
    this.#received = seq
    if (kind === 2) {
      try { validateControl(tentative, direction, this.#receivedCtrl + 1) }
      catch { tentative.fill(0); this.close(); throw new Error('Invalid authenticated remote control') }
      this.#receivedCtrl++
    }
    return { kind, flags, seq, epoch, peerDeviceId: this.#peer, sessionId: this.#ids.sessionId, plaintext: tentative }
  }
}
