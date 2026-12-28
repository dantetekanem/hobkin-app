import { CONFERENCES_FEATURE, FILES_FEATURE, MESSAGING } from '#shared/remote/messaging.ts'
import { CALLS_FEATURE } from '#shared/remote/calls.ts'
import { HISTORY_FEATURE } from '#shared/remote/history.ts'
import { NOTICES_FEATURE } from '#shared/remote/notices.ts'
import { MANY_UPLOADS_FEATURE, UPLOADS_FEATURE } from '#shared/remote/uploads.ts'
import { HOST_BOOT } from './phone.ts'
import { tierOne } from './principal.ts'
export { tierOne }
import type { EpochCipher } from '#shared/remote/frames.ts'
import {
  type RemoteLease,
  type RemoteMode,
  type RemotePeer,
  RemoteVoiceLeases,
  type RemoteVoicePrincipal,
} from './leases.ts'

const TTL = 30_000
export function objectValue(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x)
}
export interface SessionOptions {
  leases: RemoteVoiceLeases
  lease: RemoteLease
  cipher: EpochCipher
  sendBinary: (b: Uint8Array) => void
  now?: () => number
  hasRestrictedExecutor?: boolean
  /** This Mac can send the phone notifications. */
  notices?: boolean
  conferences?: () => boolean
  /** This Mac takes files from the phone. */
  uploads?: boolean
  /** This Mac has a History for the phone, which may close agents and open them again. */
  history?: boolean
  /** This Mac keeps a call for a phone that lost its line. */
  calls?: boolean
  /** Whether it may still: the phone is paired, and nothing was switched off or changed since. */
  mayWait?: () => boolean
  requestApproval?: (
    name: string,
    args: Record<string, unknown>,
    signal?: AbortSignal,
  ) => Promise<{ challenge_id: string }>
  observeHeartbeat?: (m: Record<string, unknown>) => void
  handleControl?: (message: Record<string, unknown>) => Promise<void>
}
/** A timer alone isn't a fence: after Mac sleep the next callback might run before the timer. */
class Lifetime {
  readonly lease: RemoteLease
  readonly leases: RemoteVoiceLeases
  readonly now: () => number
  #until: number
  #timer: ReturnType<typeof setTimeout> | undefined
  constructor(lease: RemoteLease, leases: RemoteVoiceLeases, now = Date.now) {
    this.lease = lease
    this.leases = leases
    this.now = now
    this.#until = now() + TTL
    leases.addFence(lease, () => !this.expired)
    this.#schedule()
    lease.principal.signal.addEventListener('abort', () => clearTimeout(this.#timer), { once: true })
  }
  #schedule() {
    clearTimeout(this.#timer)
    this.#timer = setTimeout(() => {
      if (this.expired) this.end()
      else this.#schedule()
    }, Math.max(1, this.#until - this.now()))
    this.#timer.unref()
  }
  get expired() {
    return this.now() >= this.#until
  }
  /** When it runs out unless the phone is heard again. */
  get until() {
    return this.#until
  }
  check() {
    if (this.expired) this.end()
    this.leases.withCurrent(this.lease, () => {})
  }
  beat() {
    this.check()
    this.#until = this.now() + TTL
    this.#schedule()
    return new Date(this.#until).toISOString()
  }
  end() {
    clearTimeout(this.#timer)
    if (this.leases.isCurrent(this.lease)) {
      this.leases.release(this.lease, this.expired ? 'lease_expired' : 'user_disconnect')
    }
  }
}
export class SessionChannel extends Lifetime {
  readonly transport: SessionOptions
  constructor(o: SessionOptions) {
    super(o.lease, o.leases, o.now)
    this.transport = o
    o.lease.principal.signal.addEventListener('abort', () => o.cipher.close(), { once: true })
  }
  send(message: Record<string, unknown>) {
    this.check()
    this.transport.sendBinary(this.transport.cipher.sealControl(message))
  }
  grant(fields: Record<string, unknown>) {
    this.send({
      ...fields,
      type: 'voice_grant',
      features: [
        MESSAGING, FILES_FEATURE,
        ...(this.transport.notices ? [NOTICES_FEATURE] : []),
        ...(this.transport.calls ? [CALLS_FEATURE] : []),
        ...(this.lease.principal.grants.includes('agents_read') && this.transport.conferences?.() ? [CONFERENCES_FEATURE] : []),
        ...(this.lease.principal.grants.includes('agents_read') && this.lease.principal.grants.includes('chat') && this.transport.uploads ? [UPLOADS_FEATURE, MANY_UPLOADS_FEATURE] : []),
        ...(this.lease.principal.grants.includes('agents_read') && this.lease.principal.grants.includes('chat') && this.transport.history ? [HISTORY_FEATURE] : []),
      ],
      host_boot: HOST_BOOT,
      mode: this.lease.mode,
      lease_id: this.lease.id,
      lease_ttl_s: 30,
      heartbeat_interval_s: 10,
      expires_at: new Date(this.now() + TTL).toISOString(),
    })
  }
  control(bytes: Uint8Array): Record<string, unknown> | null {
    this.check()
    const m: unknown = JSON.parse(Buffer.from(bytes).toString('utf8'))
    if (!objectValue(m) || ('lease_id' in m && m.lease_id !== this.lease.id)) throw Error('Wrong control binding')
    if (m.type === 'lease_heartbeat') {
      const expiry = this.beat()
      this.transport.observeHeartbeat?.(m)
      this.send({
        type: 'lease_heartbeat_ack',
        lease_id: this.lease.id,
        client_ts_ms: m.client_ts_ms,
        host_ts_ms: this.now(),
        lease_expires_at: expiry,
      })
      return null
    }
    if (m.type === 'session_close') {
      this.end()
      return null
    }
    return m
  }
}

interface Pin extends Omit<RemotePeer, 'sessionId' | 'epoch'> {
  ed25519: string
  x25519: string
}
interface ToolCall {
  call_id: string
  name: string
  args: Record<string, unknown>
}
export interface Intent {
  kind: string
  targetId: string
  revision: number
  parameters: Record<string, unknown>
  summary: string
}
/** Installed only by the host, never provided by a relay message. The adapter's final
 * operation must synchronously recheck guard, target and provenance before any effect. */
export interface RestrictedTarget {
  id: string
  revision: number
  ref?: string
  effect: string
  destination: string
  choices?: readonly string[]
}
export interface RestrictedActionSeat {
  resolve(id: string, kind?: string): RestrictedTarget | null
  propose(name: string, args: Record<string, unknown>, p: RemoteVoicePrincipal): Intent | null
  commit(intent: Intent, p: RemoteVoicePrincipal, guard: () => void): Promise<void>
}
interface RuntimeOptions {
  leases: RemoteVoiceLeases
  now?: () => number
  pinFor: (id: string) => Pin | null
  audit: (fixed: string) => void
  emit: (m: Record<string, unknown>) => void
  prepareTool: (m: ToolCall, p: RemoteVoicePrincipal) => Promise<() => unknown>
}
/** Host lifecycle controller. Prepared work is a closure, never a queued mailbox command. */
export class RemoteVoiceRuntime {
  #o: RuntimeOptions
  #live: Lifetime | null = null
  #challenges = new Map<string, number>()
  constructor(options: RuntimeOptions) {
    this.#o = options
  }
  state() {
    return { active: this.#live?.lease ?? null }
  }
  hasPendingApproval(id: string) {
    return (this.#challenges.get(id) ?? 0) > (this.#o.now ?? Date.now)()
  }
  async handleMailbox(_sender: string, _payload: unknown) {
    return 'discarded' as const
  }
  invalidate(
    _reason:
      | 'host_sleeping'
      | 'offline'
      | 'connection_lost'
      | 'rekey'
      | 'host_takeover'
      | 'restart'
      | 'heartbeat_timeout'
      | 'revoked',
  ) {
    this.#live?.end()
  }
  checkHeartbeat() {
    if (this.#live?.expired) this.invalidate('heartbeat_timeout')
  }
  attachAuthenticated(peer: Omit<RemotePeer, 'grants'>, mode: RemoteMode) {
    const o = this.#o, pin = o.pinFor(peer.deviceId)
    if (!pin || pin.deviceId !== peer.deviceId) throw Error('Unpaired peer')
    const lease = o.leases.acquireRemote({ ...peer, grants: pin.grants }, mode),
      life = this.#live = new Lifetime(lease, o.leases, o.now),
      used = new Set<string>()
    let seq = 0
    const live = () => {
      life.check()
      const exact = o.pinFor(peer.deviceId)
      if (
        !exact || exact.ed25519 !== pin.ed25519 || exact.x25519 !== pin.x25519 ||
        !lease.principal.grants.every((g) => exact.grants.includes(g))
      ) {
        life.end()
        throw Error('Pin no longer active')
      }
    }
    lease.principal.signal.addEventListener('abort', () => {
      used.clear()
      this.#challenges.clear()
      this.#live = null
      o.audit('remote_voice_ended')
    }, { once: true })
    o.audit('remote_voice_started')
    return {
      leaseId: lease.id,
      get isLive() {
        return o.leases.isCurrent(lease) && !life.expired
      },
      handleControl: async (m: Record<string, unknown>) => {
        live()
        if (m.ctrl_seq !== ++seq || m.lease_id !== lease.id) {
          life.end()
          throw Error('Invalid control binding')
        }
        if (m.type === 'lease_heartbeat') {
          life.beat()
          return
        }
        if (
          m.type !== 'tool_call' || typeof m.call_id !== 'string' || !m.call_id || m.call_id.length > 128 ||
          typeof m.name !== 'string' || !Object.hasOwn(tierOne, m.name) ||
          !lease.principal.grants.includes(tierOne[m.name]!) || !objectValue(m.args) || used.has(m.call_id) ||
          used.size >= 4096
        ) throw Error('Tool not admitted')
        used.add(m.call_id)
        const effect = await o.prepareTool({ call_id: m.call_id, name: m.name, args: m.args }, lease.principal)
        live()
        const result = await effect()
        live()
        o.emit({ type: 'tool_result', lease_id: lease.id, call_id: m.call_id, status: 'ok', result })
      },
      issueApproval: async (intent: Intent) => {
        live()
        if (
          !lease.principal.grants.includes('approvals') || intent.kind !== 'start_scoped_agent' ||
          typeof intent.parameters.task !== 'string' || !intent.summary.includes(intent.parameters.task) ||
          !intent.summary.includes(intent.targetId) || this.#challenges.size >= 16
        ) throw Error('Invalid scoped proposal')
        // Presentation is not admission. The host's committing path independently requires a registered challenge.
        const { createApprovalChallenge } = await import('./approvals.ts')
        live()
        const target = {
          id: intent.targetId,
          revision: intent.revision,
          effect: 'start_scoped_agent',
          destination: 'restricted_agent',
        }
        const c = createApprovalChallenge(lease.principal, intent, target, life.now())
        this.#challenges.set(c.challenge_id, Date.parse(c.expires_at))
        o.emit({ ...c, type: 'approval_request' })
        return c
      },
    }
  }
}
