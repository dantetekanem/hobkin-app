import { isRemoteEngine } from '#shared/remote/messaging.ts'
import { phoneSession, type PhoneSession } from './phone.ts'
import { randomBytes } from 'node:crypto'
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { WebSocket } from 'ws'
import { canonicalDeviceRequest, isObject, parseWireObject } from '#shared/remote/canonical.ts'

import type { RemoteOwnerControl } from './access.ts'
import type { VoiceBridge } from '../voice/bridge.ts'
import type { E2eeHandshake } from '#shared/remote/e2ee.ts'
import type { LeaseEnd, RemoteLease } from './leases.ts'
import type { ResolvedGeminiKey } from '../voice/credentials.ts'
import { selectVoiceMode } from './audio.ts'
import type { Intent, RestrictedActionSeat } from './runtime.ts'
import { requireLivePrincipal } from './leases.ts'

interface DeviceApiOptions {
  origin: string
  deviceId: string
  sign: (data: Uint8Array) => Uint8Array
  fetch?: (request: Request) => Promise<Response>
  now?: () => number
  nonce?: () => string
}
const MAX_RETRY_AFTER_MS = 86_400_000

/** Parses an HTTP `Retry-After` header (delta seconds or HTTP-date) into milliseconds, or 0 if absent/invalid. */
export function parseRetryAfterMs(header: string | null, nowMs = Date.now()): number {
  if (!header) return 0
  const trimmed = header.trim()
  if (!trimmed) return 0
  if (/^\d+$/.test(trimmed)) {
    const seconds = Number(trimmed)
    return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1_000, MAX_RETRY_AFTER_MS) : 0
  }
  const when = Date.parse(trimmed)
  if (!Number.isFinite(when)) return 0
  const delta = when - nowMs
  return delta > 0 ? Math.min(Math.ceil(delta), MAX_RETRY_AFTER_MS) : 0
}

export class DeviceRequestError extends Error {
  readonly status: number | null
  readonly retryAfterMs: number
  constructor(status: number | null, retryAfterMs = 0) {
    super('Device request unavailable')
    this.status = status // null when the network request failed without an HTTP response
    this.retryAfterMs = Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? Math.ceil(retryAfterMs) : 0
  }
}
export async function signedDeviceRequest(
  o: DeviceApiOptions,
  method: string,
  target: string,
  data?: Record<string, unknown>,
  signal?: AbortSignal,
) {
  const base = new URL(o.origin)
  if (
    !(base.protocol === 'https:' ||
      (base.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(base.hostname))) ||
    base.username || base.password || base.origin !== o.origin || !/^\/api\/v1\/[a-z0-9/-]+$/.test(target)
  ) throw Error('Invalid relay origin or path')
  const timestamp = String(Math.floor((o.now ?? Date.now)() / 1000)),
    nonce = o.nonce?.() ?? randomBytes(16).toString('hex'),
    body = data && JSON.stringify(data)
  const bytes = canonicalDeviceRequest({
    deviceId: o.deviceId,
    method,
    target,
    timestamp,
    nonce,
    idempotencyKey: '',
    body: Buffer.from(body ?? ''),
  })
  const response = await (o.fetch ?? fetch)(
    new Request(base.origin + target, {
      method,
      body,
      signal,
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        'X-Hobkin-Device-Id': o.deviceId,
        'X-Hobkin-Timestamp': timestamp,
        'X-Hobkin-Nonce': nonce,
        'X-Hobkin-Signature': Buffer.from(o.sign(bytes)).toString('hex'),
      },
    }),
  ).catch(() => { throw new DeviceRequestError(null) })
  if (!response.ok) {
    throw new DeviceRequestError(response.status, parseRetryAfterMs(response.headers.get('retry-after'), (o.now ?? Date.now)()))
  }
  return response
}

interface RelayOptions extends DeviceApiOptions {
  onReady?: () => void
  disconnected?: (code: number) => void
  /** Someone talks, so a dead line matters now. */
  isCalling?: () => boolean
  /** So many bytes went to the relay, or came from it. */
  passed?: (bytes: number) => void
  dial?: (url: string, headers: Record<string, string>) => WebSocket
}
export interface RelayPeerHandler {
  hello: (message: Record<string, unknown>) => void
  binary: (frame: Buffer) => void
  lost: () => void
  absent?: (deviceId: string) => void
}
/** The line is asked for a sign of life this often, and is dead when none came for as long. In seconds. */
const CHECK = { every: 30, dead: 30 }
/** In a call. */
const CALL_CHECK = { every: 1, dead: 3 }

const RELAY_CALL_RETRY_CAP_MS = 10_000
const RELAY_IDLE_RETRY_CAP_MS = 120_000

/** How long this Mac waits before it dials the relay again. It never gives up: a phone can reach it in no other way. */
export function relayRetryMs(attempt: number, isCalling: boolean, retryAfterMs = 0): number {
  const safeAttempt = Math.max(0, Math.min(30, Math.floor(attempt)))
  const cap = isCalling ? RELAY_CALL_RETRY_CAP_MS : RELAY_IDLE_RETRY_CAP_MS
  const base = Math.min(cap, 500 * 2 ** safeAttempt)
  const jittered = Math.round(base * (0.5 + Math.random() * 0.5))
  const floor = Number.isFinite(retryAfterMs) && retryAfterMs > 0 ? Math.ceil(retryAfterMs) : 0
  return Math.max(jittered, floor)
}

export interface SeenSessionsStore {
  has(sessionId: string): boolean
  add(sessionId: string): void
}

const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * Bounded, owner-only file-backed replay cache for `e2ee_hello_init` session IDs so previously
 * accepted handshakes cannot be replayed after a host restart.
 */
export class PersistentSessionReplayStore implements SeenSessionsStore {
  readonly #file: string
  readonly #maxEntries: number
  readonly #seen = new Set<string>()

  constructor(file: string, maxEntries = 4096) {
    this.#file = file
    this.#maxEntries = Math.max(1, Math.floor(maxEntries))
    try {
      const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'))
      if (Array.isArray(parsed)) {
        for (const entry of parsed.slice(-this.#maxEntries)) {
          if (typeof entry === 'string' && SESSION_ID_RE.test(entry)) {
            this.#seen.add(entry.toLowerCase())
          }
        }
      }
    } catch {
      // Fresh or unreadable cache starts empty; future writes recreate it cleanly.
    }
  }

  get size(): number {
    return this.#seen.size
  }

  has(sessionId: string): boolean {
    return this.#seen.has(sessionId.toLowerCase())
  }

  add(sessionId: string): void {
    const normalized = sessionId.toLowerCase()
    if (!SESSION_ID_RE.test(normalized)) return
    this.#seen.delete(normalized)
    this.#seen.add(normalized)
    while (this.#seen.size > this.#maxEntries) {
      const oldest = this.#seen.values().next().value
      if (!oldest) break
      this.#seen.delete(oldest)
    }
    this.#persist()
  }

  #persist(): void {
    try {
      mkdirSync(dirname(this.#file), { recursive: true, mode: 0o700 })
      const temp = `${this.#file}.${randomBytes(4).toString('hex')}.tmp`
      writeFileSync(temp, JSON.stringify([...this.#seen]), { mode: 0o600 })
      chmodSync(temp, 0o600)
      renameSync(temp, this.#file)
    } catch {
      // Keep the in-memory replay fence active even if disk persistence fails transiently.
    }
  }
}

/** Exclusively outbound. This socket has no server, loopback command or broadcast interface. */
export class OutboundRelay {
  #options: RelayOptions
  #socket: WebSocket | null = null
  #controller: AbortController | null = null
  #ready = false
  #watchdog?: ReturnType<typeof setInterval>
  #peer: RelayPeerHandler | null = null
  constructor(options: RelayOptions) {
    this.#options = options
  }
  bind(peer: RelayPeerHandler) {
    if (this.#peer) throw Error('Relay already bound')
    this.#peer = peer
  }
  async start() {
    if (this.#controller) throw Error('Relay already started')
    const o = this.#options, controller = new AbortController()
    this.#controller = controller
    try {
      const res = await signedDeviceRequest(
        o,
        'POST',
        '/api/v1/relay/tickets',
        { role: 'host' },
        AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]),
      )
      const t: unknown = await res.json().catch((err) => {
        if (err instanceof SyntaxError) throw err
        throw new DeviceRequestError(null) // connection lost while reading the ticket
      })
      if (
        controller.signal.aborted || !isObject(t) || t.role !== 'host' || t.target_host_device_id !== null ||
        typeof t.ticket !== 'string' || !/^[a-f0-9]{64}$/.test(t.ticket) || typeof t.expires_at !== 'string' ||
        !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?(?:Z|\+00:00)?$/.test(t.expires_at)
      ) throw Error('Invalid relay ticket')
      // chrono::NaiveDateTime has no suffix but the relay clock is UTC, never local time.
      const expires = Date.parse(/(?:Z|\+00:00)$/.test(t.expires_at) ? t.expires_at : t.expires_at + 'Z')
      const now = (o.now ?? Date.now)()
      if (!(expires > now && expires <= now + 31_000)) throw Error('Invalid relay ticket')
      const dial = o.dial ??
        ((url, headers) =>
          new WebSocket(url, {
            headers,
            maxPayload: 65536,
            handshakeTimeout: 10000,
            perMessageDeflate: false,
            followRedirects: false,
          }))
      const ws = dial(o.origin.replace(/^http/, 'ws') + '/api/v1/relay/connect', { 'X-Hobkin-Relay-Ticket': t.ticket })
      this.#socket = ws
      const timer = setTimeout(() => {
        if (this.#socket === ws && !this.#ready) this.#disconnect(1006)
      }, 10_000)
      timer.unref()
      ws.on('message', (data, binary) => {
        if (this.#socket !== ws) return
        try {
          const bytes = Buffer.isBuffer(data) ? data : Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data)
          o.passed?.(bytes.length)
          if (binary) {
            if (!this.#ready || bytes.length < 64 || bytes.length > 16384) throw Error('Invalid frame')
            this.#peer?.binary(bytes)
            return
          }
          if (bytes.length > 65536) throw Error('Oversized relay message')
          const m = parseWireObject(bytes)
          if (!this.#ready) {
            if (m.type !== 'ready' || m.role !== 'host' || m.device_id !== o.deviceId) {
              throw Error('Registration refused')
            }
            clearTimeout(timer)
            this.#ready = true
            this.#watch(ws)
            o.onReady?.()
            return
          }
          if (m.type === 'e2ee') this.#peer?.hello(m)
          else if (m.type === 'presence' && m.online === false && typeof m.device_id === 'string') {
            this.#peer?.absent?.(m.device_id)
          } else if (m.type === 'error' && m.code !== 'peer_backpressure') this.#peer?.lost()
          // Never dispatch mailbox, collab events, or generic host messages.
        } catch {
          this.close()
        }
      })
      ws.on('error', () => {
        /* ws follows an error with close; fence the session immediately. */ if (this.#socket === ws) {
          this.#ready = false
          this.#peer?.lost()
        }
      })
      ws.on('close', (code) => {
        clearTimeout(timer)
        if (this.#socket === ws) this.#disconnect(code)
      })
    } catch (err) {
      if (this.#controller === controller) this.close()
      if (err instanceof DeviceRequestError) throw err
      throw Error('Relay unavailable')
    }
  }
  #watch(ws: WebSocket) {
    let sinceAsked = 0, unanswered: number | null = null
    ws.on('pong', () => { unanswered = null })
    this.#watchdog = setInterval(() => {
      if (this.#socket !== ws) return
      const { every, dead } = this.#options.isCalling?.() ? CALL_CHECK : CHECK
      if (unanswered !== null && ++unanswered >= dead) return this.#disconnect(1006)
      if (++sinceAsked < every) return
      sinceAsked = 0
      unanswered ??= 0
      try { ws.ping() } catch { this.#disconnect(1006) }
    }, 1_000)
    this.#watchdog.unref()
  }
  get connecting() {
    return this.#controller !== null && !this.#ready
  }
  /** How much the relay carries for this Mac's account in a day. Null when the server does not say. */
  async dailyBytes(): Promise<number | null> {
    const response = await signedDeviceRequest(this.#options, 'GET', '/api/v1/accounts/me', undefined, AbortSignal.timeout(10_000))
    const account: unknown = await response.json()
    const bytes = isObject(account) && isObject(account.entitlement) ? account.entitlement.relay_daily_bytes : null
    return typeof bytes === 'number' && bytes > 0 ? bytes : null
  }
  get ready() {
    return this.#ready
  }
  sendHello(
    m: { type: string; to_device_id: string; stream_id: string; signature_hex: string; ciphertext_b64: string },
  ) {
    if (m.type !== 'e2ee') throw Error('Not an E2EE carrier')
    this.#send(
      JSON.stringify({
        type: 'e2ee',
        to_device_id: m.to_device_id,
        stream_id: m.stream_id,
        signature_hex: m.signature_hex,
        ciphertext_b64: m.ciphertext_b64,
        seq: null,
      }),
    )
  }
  sendBinary(frame: Uint8Array) {
    if (frame.length < 64 || frame.length > 16384 || frame[0] !== 1 || ![1, 2].includes(frame[1]!)) {
      throw Error('Invalid relay frame')
    }
    // Drop congested media only past 1 MB (Gemini Live bursts 150-300 KB of 24kHz PCM16 at once).
    // Reliable controls are never silently dropped.
    if (frame[1] === 1 && this.#ready && (this.#socket?.bufferedAmount ?? 0) > 1024 * 1024) return
    this.#send(frame)
  }
  #send(data: string | Uint8Array) {
    const ws = this.#socket
    if (!this.#ready || !ws || ws.readyState !== WebSocket.OPEN || ws.bufferedAmount > 2 * 1024 * 1024) {
      this.close()
      throw Error('Relay unavailable')
    }
    this.#options.passed?.(data.length)
    ws.send(data, { binary: typeof data !== 'string' }, (err) => {
      if (err && this.#socket === ws) this.close()
    })
  }
  #disconnect(code: number) {
    this.close()
    this.#options.disconnected?.(code)
  }
  close() {
    clearInterval(this.#watchdog)
    this.#watchdog = undefined
    const ws = this.#socket, controller = this.#controller
    this.#ready = false
    this.#socket = null
    this.#controller = null
    controller?.abort()
    if (controller) this.#peer?.lost()
    ws?.terminate()
  }
}

/** Exactly one peer epoch may reach voice, never the local window command dispatcher. */
export function bindRemoteVoice(
  relay: OutboundRelay,
  owner: RemoteOwnerControl,
  bridge: VoiceBridge,
  homeEpoch: () => string | null,
  restricted?: RestrictedActionSeat,
  audit?: (line: string) => void,
  sessions: Set<string> | SeenSessionsStore = new Set<string>(),
  hasRestrictedExecutor = false,
) {
  type Media = Awaited<ReturnType<VoiceBridge['openRemote']>>
  type Active = {
    deviceId: string
    handshake: E2eeHandshake
    lease: RemoteLease
    provider: ResolvedGeminiKey
    media: Media | null
    phone?: PhoneSession
  }
  let active: Active | null = null, opening: string | null = null, generation = 0, preferRelay = false
  let pulse: ReturnType<typeof setInterval> | undefined, lastWall = Date.now(), lastMonotonic = performance.now()
  const timely = () => {
    const wall = Date.now() - lastWall, mono = performance.now() - lastMonotonic
    return wall >= 0 && wall < 15_000 && mono >= 0 && mono < 15_000 && Math.abs(wall - mono) < 3_000
  }
  /** What runs here is over. Only a call whose connection was lost is kept, for its own phone. */
  const lose = (reason: LeaseEnd = 'connection_lost') => {
    clearInterval(pulse)
    pulse = undefined
    generation++
    opening = null
    const old = active
    active = null
    if (old) {
      if (bridge.leases.isCurrent(old.lease)) bridge.leases.release(old.lease, reason)
      old.handshake.close()
    }
  }
  /**
   * What a hello opens, once it proved who sent it: the next epoch of the live session, or a new session of the same
   * phone. Null for any other hello, which leaves whatever runs here as it was, since the relay can repeat or make up one.
   */
  const verified = (m: Record<string, unknown>) => {
    const id = m.from_device_id
    if (typeof id !== 'string' || (opening ?? active?.deviceId ?? id) !== id || !active && bridge.leases.active) return null
    const pin = owner.identity.pinFor(id)
    if (!pin) return null
    // The unverified payload only picks which handshake checks it.
    const old = !opening && active?.handshake.isNextEpoch(m) ? active : null
    try {
      const handshake = old?.handshake ?? owner.identity.createHostHandshake(pin)
      // Mandate hobkin-e2ee-v2 hybrid post-quantum (X25519 + ML-KEM-1024); reject classical v1 downgrade.
      const info = handshake.inspectInitPQ(m)
      return old || !sessions.has(info.sessionId) ? { id, pin, old, handshake, info } : null
    } catch {
      return null
    }
  }
  const accept = async (m: Record<string, unknown>) => {
    const epoch = homeEpoch(), hello = epoch ? verified(m) : null
    if (!epoch || !hello) return
    const { id, pin, old, handshake, info } = hello
    if (!old) {
      // The phone starts over, often before the Mac could notice that its last connection died. What it had here, live
      // or still opening, is over for it already.
      if (active) audit?.('Remote voice: a new session of the same phone took over')
      lose()
      // Used up from here on, also if it never gets to be live.
      sessions.add(info.sessionId)
      if (sessions instanceof Set && sessions.size > 4096) sessions.delete(sessions.values().next().value!)
    }
    if (!pulse) {
      lastWall = Date.now()
      lastMonotonic = performance.now()
      pulse = setInterval(() => {
        if (!timely()) {
          lose('host_sleeping')
          return
        }
        lastWall = Date.now()
        lastMonotonic = performance.now()
      }, 1000)
      pulse.unref()
    }
    const seq = generation
    opening = id
    const check = () => {
      if (
        !timely() || seq !== generation || homeEpoch() !== epoch || !owner.identity.pinFor(id) ||
        !owner.access.state().enabled || !relay.ready
      ) throw Error('Peer unavailable')
    }
    let h = handshake
    try {
      const provider = old?.provider ?? await bridge.resolveRemoteProvider()
      check()
      const kind = provider.source === 'proxy' || provider.wsUrl || provider.headers || provider.authMode === 'bearer'
        ? 'private_proxy'
        : 'direct_google'
      // The alternate handshake below is permissible only before any ACK/grant has left the host.
      for (let attempt = 0; attempt < 2; attempt++) {
        check()
        const mode = selectVoiceMode(info.modePrefs, { kind, constrainedMint: !preferRelay, preferRelay })
        const ack = await h.acceptInitPQ(m, mode, pin.grants), cipher = h.cipher
        check()
        if (old && active === old) {
          active = null
          if (bridge.leases.isCurrent(old.lease)) bridge.leases.release(old.lease, 'connection_lost')
        }
        let lease: RemoteLease
        try {
          lease = owner.access.admit({
            deviceId: id,
            sessionId: info.sessionId,
            epoch: info.epoch,
            grants: h.negotiated.grants,
          }, mode)
        } catch (error) {
          h.close() // No active row owns the newly derived epoch yet.
          throw error
        }
        const row: Active = { deviceId: id, handshake: h, lease, provider, media: null }
        active = row
        type PendingUpload = {
          agentId: string
          mime: string
          name: string
          total: number
          chunks: Array<Buffer | null>
          received: number
          totalBytes: number
        }
        const pendingUploads = new Map<string, PendingUpload>()
        lease.principal.signal.addEventListener('abort', () => pendingUploads.clear(), { once: true })
        bridge.leases.addFence(
          lease,
          () =>
            timely() && seq === generation && homeEpoch() === epoch && !!owner.identity.pinFor(id) &&
            owner.access.state().enabled,
        )
        let first: Uint8Array | null = null, live = false
        lease.principal.signal.addEventListener('abort', () => {
          if (active === row) {
            try {
              if (live && relay.ready && !cipher.closed) {
                relay.sendBinary(
                  cipher.sealControl({
                    type: 'session_close',
                    lease_id: lease.id,
                    // The phone has no word for a lost connection: there is nobody to tell then, as a rule.
                    reason: lease.principal.signal.reason === 'connection_lost' ? 'lease_expired' : lease.principal.signal.reason,
                  }),
                )
              }
            } catch { /* Peer already lost. */ }
            lose()
          }
        }, { once: true })
        const send = (frame: Uint8Array) => {
          check()
          if (!bridge.leases.isCurrent(lease)) throw Error('Inactive session')
          if (live) {
            relay.sendBinary(frame)
            return
          }
          if (first || frame[1] !== 2) throw Error('Early peer output')
          first = Buffer.from(frame)
        }
        try {
          const registration = owner.identity.registration
          if (!registration) throw Error('Unregistered')
          const { RemoteApprovals } = await import('./approvals.ts')
          check()
          const guard = () => {
            check()
            requireLivePrincipal(lease.principal)
            if (!bridge.leases.isCurrent(lease)) throw Error('Inactive lease')
          }
          const commit = async (intent: Intent, p: RemoteLease['principal'], stillApproved: () => void) => {
            const recheck = () => {
              stillApproved()
              guard()
              if (p !== lease.principal || !restricted) throw Error('Restricted executor unavailable')
            }
            recheck()
            if (!restricted) throw Error('Restricted executor unavailable')
            await restricted.commit(intent, p, recheck)
          }
          const approvals = new RemoteApprovals({
            leases: bridge.leases,
            hostDeviceId: registration.hostDeviceId,
            now: Date.now,
            pinFor: (id: string) => owner.identity.pinFor(id),
            resolveTarget: async (id: string, kind: string) => restricted?.resolve(id, kind) ?? null,
            prepareCommit: async () => {
              guard()
            },
            commit,
            ...(hasRestrictedExecutor ? { commitRestricted: commit } : {}),
          })
          const requestApproval = async (name: string, args: Record<string, unknown>, signal?: AbortSignal) => {
            signal?.throwIfAborted()
            guard()
            if (!restricted || !lease.principal.grants.includes('approvals')) {
              throw Error('Restricted executor unavailable')
            }
            const intent = restricted.propose(name, args, lease.principal)
            if (!intent) throw Error('Restricted executor unavailable')
            const challenge = await approvals.issue(lease.principal, intent)
            signal?.throwIfAborted()
            guard()
            send(cipher.sealControl({ ...challenge, type: 'approval_request' }))
            audit?.('Remote voice: approval requested')
            return { challenge_id: challenge.challenge_id }
          }
          row.media = await bridge.openRemote({
            leases: bridge.leases,
            lease,
            cipher,
            sendBinary: send,
            requestApproval,
            hasRestrictedExecutor,
            mayWait: () => homeEpoch() === epoch && !!owner.identity.pinFor(id) && owner.access.state().enabled,
            handleControl: async (msg) => {
              check()
              if (!bridge.leases.isCurrent(lease)) throw Error('Inactive session')
              // A chat message is never an instruction to the unrestricted Mac conversation.
              if (msg.type === 'chat_send') {
                const messageId = typeof msg.message_id === 'string' ? msg.message_id : ''
                const text = typeof msg.text === 'string' ? msg.text : ''
                if (!messageId || !text || !lease.principal.grants.includes('chat')) {
                  guard()
                  send(
                    cipher.sealControl({
                      type: 'chat_event',
                      message_id: messageId,
                      status: 'denied',
                      error_code: 'chat_scope_required',
                    }),
                  )
                  return
                }
                const media = row.media
                if (!media?.askChat) {
                  guard()
                  send(
                    cipher.sealControl({
                      type: 'chat_event',
                      message_id: messageId,
                      status: 'denied',
                      error_code: 'companion_unavailable',
                    }),
                  )
                  return
                }
                guard()
                send(
                  cipher.sealControl({
                    type: 'chat_event',
                    message_id: messageId,
                    status: 'accepted',
                  }),
                )
                void media
                  .askChat(text, lease.principal.signal)
                  .then((replyText) => {
                    if (lease.principal.signal.aborted) return
                    guard()
                    send(
                      cipher.sealControl({
                        type: 'chat_event',
                        message_id: messageId,
                        status: 'reply',
                        text: replyText.slice(0, 8192),
                      }),
                    )
                  })
                  .catch((err) => {
                    audit?.(`Remote voice: chat_send failed (${err instanceof Error ? err.message : String(err)})`)
                    if (lease.principal.signal.aborted) return
                    try {
                      guard()
                      send(
                        cipher.sealControl({
                          type: 'chat_event',
                          message_id: messageId,
                          status: 'error',
                          error_code: 'companion_unavailable',
                        }),
                      )
                    } catch {
                      /* lease already ended */
                    }
                  })
                return
              }
              if (row.phone?.take(msg)) return
              if (msg.type === 'chat_preview_request') {
                const agentId = typeof msg.agent_id === 'string' ? msg.agent_id : ''
                if (!agentId || Buffer.byteLength(agentId) > 64 || !lease.principal.grants.includes('agents_read')) {
                  throw Error('Agents scope required')
                }
                const media = row.media
                void (media?.readPreview ? media.readPreview(agentId) : Promise.resolve(null))
                  .then((preview) => {
                    if (lease.principal.signal.aborted) return
                    guard()
                    const payload = preview ?? {
                      agent_id: agentId,
                      title: 'Conversation',
                      state: 'unknown' as const,
                      turns: [],
                    }
                    send(
                      cipher.sealControl({
                        type: 'chat_preview',
                        lease_id: lease.id,
                        agent_id: payload.agent_id,
                        title: payload.title,
                        state: payload.state,
                        turns: payload.turns,
                      }),
                    )
                  })
                  .catch(() => {
                    if (lease.principal.signal.aborted) return
                    try {
                      guard()
                      send(
                        cipher.sealControl({
                          type: 'chat_preview',
                          lease_id: lease.id,
                          agent_id: agentId,
                          title: 'Conversation',
                          state: 'unknown',
                          turns: [],
                        }),
                      )
                    } catch {
                      /* lease already ended */
                    }
                  })
                return
              }
              if (msg.type === 'attachment_chunk') {
                const uploadId = typeof msg.upload_id === 'string' ? msg.upload_id : ''
                const agentId = typeof msg.agent_id === 'string' ? msg.agent_id : ''
                const index = typeof msg.index === 'number' ? msg.index : -1
                const total = typeof msg.total === 'number' ? msg.total : 0
                const mime = typeof msg.mime === 'string' ? msg.mime : ''
                const name = typeof msg.name === 'string' ? msg.name : 'photo.jpg'
                const dataB64 = typeof msg.data_b64 === 'string' ? msg.data_b64 : ''
                if (
                  !uploadId ||
                  !agentId ||
                  index < 0 ||
                  total < 1 ||
                  total > 256 ||
                  index >= total ||
                  !dataB64 ||
                  !lease.principal.grants.includes('chat') ||
                  !lease.principal.grants.includes('agents_read')
                ) {
                  guard()
                  send(
                    cipher.sealControl({
                      type: 'attachment_ack',
                      lease_id: lease.id,
                      upload_id: uploadId,
                      status: 'denied',
                      error_code: 'attachment_not_admitted',
                    }),
                  )
                  return
                }
                const media = row.media
                if (!media?.attachImage) {
                  guard()
                  send(
                    cipher.sealControl({
                      type: 'attachment_ack',
                      lease_id: lease.id,
                      upload_id: uploadId,
                      status: 'denied',
                      error_code: 'attachment_unavailable',
                    }),
                  )
                  return
                }
                const chunkBuf = Buffer.from(dataB64, 'base64')
                let entry = pendingUploads.get(uploadId)
                if (!entry) {
                  if (pendingUploads.size >= 4) {
                    guard()
                    send(
                      cipher.sealControl({
                        type: 'attachment_ack',
                        lease_id: lease.id,
                        upload_id: uploadId,
                        status: 'error',
                        error_code: 'too_many_uploads',
                      }),
                    )
                    return
                  }
                  entry = {
                    agentId,
                    mime,
                    name,
                    total,
                    chunks: new Array<Buffer | null>(total).fill(null),
                    received: 0,
                    totalBytes: 0,
                  }
                  pendingUploads.set(uploadId, entry)
                }
                if (
                  entry.agentId !== agentId ||
                  entry.mime !== mime ||
                  entry.total !== total ||
                  entry.chunks[index] !== null ||
                  entry.totalBytes + chunkBuf.length > 3 * 1024 * 1024
                ) {
                  pendingUploads.delete(uploadId)
                  guard()
                  send(
                    cipher.sealControl({
                      type: 'attachment_ack',
                      lease_id: lease.id,
                      upload_id: uploadId,
                      status: 'error',
                      error_code: 'invalid_attachment_chunk',
                    }),
                  )
                  return
                }
                entry.chunks[index] = chunkBuf
                entry.received += 1
                entry.totalBytes += chunkBuf.length
                if (entry.received < entry.total) return
                pendingUploads.delete(uploadId)
                const assembled = Buffer.concat(entry.chunks as Buffer[])
                void media
                  .attachImage({ agentId: entry.agentId, name: entry.name, mime: entry.mime, bytes: assembled })
                  .then((attached) => {
                    if (lease.principal.signal.aborted) return
                    guard()
                    send(
                      cipher.sealControl({
                        type: 'attachment_ack',
                        lease_id: lease.id,
                        upload_id: uploadId,
                        status: 'ready',
                        attachment_id: attached.attachment_id,
                      }),
                    )
                  })
                  .catch(() => {
                    if (lease.principal.signal.aborted) return
                    try {
                      guard()
                      send(
                        cipher.sealControl({
                          type: 'attachment_ack',
                          lease_id: lease.id,
                          upload_id: uploadId,
                          status: 'error',
                          error_code: 'attachment_rejected',
                        }),
                      )
                    } catch {
                      /* lease already ended */
                    }
                  })
                return
              }
              if (msg.type === 'agent_send') {
                const agentId = typeof msg.agent_id === 'string' ? msg.agent_id : ''
                const messageId = typeof msg.message_id === 'string' ? msg.message_id : ''
                const text = typeof msg.text === 'string' ? msg.text : ''
                const images = Array.isArray(msg.images)
                  ? msg.images.filter((id): id is string => typeof id === 'string' && id.length > 0)
                  : undefined
                const files = msg.files as string[] | undefined
                if (
                  !agentId ||
                  !messageId ||
                  (!text && !files && (!images || images.length === 0)) ||
                  !lease.principal.grants.includes('chat') ||
                  !lease.principal.grants.includes('agents_read') ||
                  !lease.principal.grants.includes('approvals')
                ) {
                  guard()
                  send(
                    cipher.sealControl({
                      type: 'agent_send_result',
                      lease_id: lease.id,
                      agent_id: agentId || 'unknown',
                      message_id: messageId,
                      status: 'denied',
                      error_code: !lease.principal.grants.includes('approvals') ? 'approvals_scope_required' : 'agents_scope_required',
                    }),
                  )
                  return
                }
                const media = row.media
                if (!media?.sendToAgent) {
                  guard()
                  send(
                    cipher.sealControl({
                      type: 'agent_send_result',
                      lease_id: lease.id,
                      agent_id: agentId,
                      message_id: messageId,
                      status: 'denied',
                      error_code: 'agent_messaging_unavailable',
                    }),
                  )
                  return
                }
                // The answer leaves before the conversation that shows the message, so the phone knows its own.
                const release = row.phone?.hold(agentId)
                void media
                  .sendToAgent(agentId, text, images, { messageId, ...(typeof msg.report === 'string' ? { report: msg.report } : {}), ...(files ? { files } : {}) })
                  .then((receipt) => {
                    if (lease.principal.signal.aborted) return
                    guard()
                    audit?.(`Remote voice: sent message to ${agentId}`)
                    send(
                      cipher.sealControl({
                        type: 'agent_send_result',
                        lease_id: lease.id,
                        agent_id: agentId,
                        message_id: messageId,
                        status: receipt.status,
                      }),
                    )
                  })
                  .catch((err) => {
                    audit?.(`Remote voice: agent_send(${agentId}) failed (${err instanceof Error ? err.message : String(err)})`)
                    if (lease.principal.signal.aborted) return
                    try {
                      guard()
                      send(
                        cipher.sealControl({
                          type: 'agent_send_result',
                          lease_id: lease.id,
                          agent_id: agentId,
                          message_id: messageId,
                          status: 'error',
                          error_code: 'agent_send_failed',
                        }),
                      )
                    } catch {
                      /* lease already ended */
                    }
                  })
                  .finally(() => release?.())
                return
              }
              if (msg.type === 'agent_start') {
                const requestId = typeof msg.request_id === 'string' ? msg.request_id : ''
                const text = typeof msg.text === 'string' ? msg.text : ''
                const title = typeof msg.title === 'string' ? msg.title : undefined
                const cwd = typeof msg.cwd === 'string' ? msg.cwd : undefined
                const images = Array.isArray(msg.images)
                  ? msg.images.filter((id): id is string => typeof id === 'string' && id.length > 0)
                  : undefined
                const files = msg.files as string[] | undefined
                if (
                  !requestId ||
                  (!text && !msg.engine && !files && (!images || images.length === 0)) ||
                  !lease.principal.grants.includes('chat') ||
                  !lease.principal.grants.includes('agents_read') ||
                  !lease.principal.grants.includes('approvals')
                ) {
                  guard()
                  send(
                    cipher.sealControl({
                      type: 'agent_start_result',
                      lease_id: lease.id,
                      request_id: requestId,
                      status: 'denied',
                      error_code: !lease.principal.grants.includes('approvals') ? 'approvals_scope_required' : 'agents_scope_required',
                    }),
                  )
                  return
                }
                const media = row.media
                if (!media?.startAgent) {
                  guard()
                  send(
                    cipher.sealControl({
                      type: 'agent_start_result',
                      lease_id: lease.id,
                      request_id: requestId,
                      status: 'denied',
                      error_code: 'agent_launch_unavailable',
                    }),
                  )
                  return
                }
                void media
                  .startAgent({
                    text,
                    requestId,
                    ...(isRemoteEngine(msg.engine) ? { engine: msg.engine } : {}),
                    ...(title ? { title } : {}),
                    ...(cwd ? { cwd } : {}),
                    ...(images?.length ? { images } : {}),
                    ...(files ? { files } : {}),
                  })
                  .then((started) => {
                    if (lease.principal.signal.aborted) return
                    guard()
                    audit?.(`Remote voice: started agent ${started.agent_id}`)
                    send(
                      cipher.sealControl({
                        type: 'agent_start_result',
                        lease_id: lease.id,
                        request_id: requestId,
                        status: 'started',
                        agent_id: started.agent_id,
                        title: started.title,
                      }),
                    )
                  })
                  .catch(() => {
                    if (lease.principal.signal.aborted) return
                    try {
                      guard()
                      send(
                        cipher.sealControl({
                          type: 'agent_start_result',
                          lease_id: lease.id,
                          request_id: requestId,
                          status: 'error',
                          error_code: 'agent_start_failed',
                        }),
                      )
                    } catch {
                      /* lease already ended */
                    }
                  })
                return
              }
              if (msg.type === 'approval_response') {
                const result = await approvals.respond(lease.principal, msg)
                guard()
                audit?.('Remote voice: approval ' + result.status)
                send(
                  cipher.sealControl({
                    type: 'approval_result',
                    challenge_id: msg.challenge_id,
                    status: result.status,
                  }),
                )
                return
              }
              throw Error('Unsupported remote control')
            },
          }, provider)
          check()
          if (!first || active !== row) throw Error('Voice grant unavailable')
          relay.sendHello(ack)
          relay.sendBinary(first)
          first = null
          live = true
          row.phone = phoneSession({
            lease, seat: row.media.phone,
            send: (control) => {
              guard()
              send(cipher.sealControl(control))
            },
            failed: (what, error) => audit?.(`Remote phone: ${what} failed (${error instanceof Error ? error.message : String(error)})`),
          })
          row.media.onHostChange?.(row.phone.changed)
          row.media.onLive?.()
          return
        } catch (error) {
          // Private providers never see the Google minting route. If Google cannot constrain
          // a token, discard this unannounced epoch and negotiate a fresh signed relay ACK.
          const { ConstrainedMintUnavailable } = await import('./ephemeral.ts')
          check()
          if (
            attempt !== 0 || mode !== 'gemini_ephemeral' || !(error instanceof ConstrainedMintUnavailable) ||
            !info.modePrefs.includes('relay_audio') || old || active !== row
          ) throw error
          active = null
          bridge.leases.release(lease)
          h.close()
          h = owner.identity.createHostHandshake(pin)
          preferRelay = true
        }
      }
    } catch {
      h.close() // A newer hello may have taken over before this one was anyone's to close.
      if (seq === generation) lose()
    } finally {
      if (seq === generation) opening = null
    }
  }
  relay.bind({
    hello: (m) => void accept(m),
    binary: (b) => {
      const row = active
      if (!row?.media || opening || !bridge.leases.isCurrent(row.lease)) return
      // Another device's, or still on its way from a session this phone gave up.
      const from = Buffer.from((row.deviceId + row.lease.principal.sessionId).replaceAll('-', ''), 'hex')
      if (from.compare(b.subarray(2, 34)) !== 0) return
      void row.media.receiveBinary(b).catch(() => {
        if (active === row) lose('protocol_error')
      })
    },
    lost: () => lose(),
    absent: (id) => {
      if (id === opening || id === active?.deviceId) lose()
    },
  })
  return (id?: string) => {
    if (id === undefined || id === opening || id === active?.deviceId) lose(id === undefined ? 'host_sleeping' : 'revoked')
    bridge.forgetCall(id)
  }
}
