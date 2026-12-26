import { randomUUID } from 'node:crypto'

export type RemoteMode = 'gemini_ephemeral' | 'relay_audio'
export interface RemotePeer {
  readonly deviceId: string
  readonly sessionId: string
  readonly epoch: number
  readonly grants: readonly string[]
}
export interface RemoteVoicePrincipal extends RemotePeer {
  readonly kind: 'remote'
  readonly leaseId: string
  readonly signal: AbortSignal
}
export interface LocalVoicePrincipal {
  readonly kind: 'local'
  readonly caller: string
  readonly leaseId: string
  readonly signal: AbortSignal
}
export type VoicePrincipal = RemoteVoicePrincipal | LocalVoicePrincipal
export interface VoiceLease<P extends VoicePrincipal = VoicePrincipal> {
  readonly id: string
  readonly principal: P
  readonly mode: RemoteMode | 'local'
}
export type RemoteLease = VoiceLease<RemoteVoicePrincipal>
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/
const issued = new WeakMap<VoicePrincipal, (() => boolean)[]>()
export function requireLivePrincipal(principal: VoicePrincipal): void {
  const guards = issued.get(principal)
  if (!guards || principal.signal.aborted || !guards.every((fn) => fn())) throw Error('Inactive voice principal')
}

/** Why a lease ended. The phone is told all but `connection_lost`, when there is no way left to tell it. */
export type LeaseEnd =
  | 'user_disconnect' | 'host_takeover' | 'revoked' | 'lease_expired' | 'protocol_error' | 'host_sleeping' | 'connection_lost'

/** Object identity, not any value a tool can deserialize, confers authority. */
/** A pause is not the end of a call: this long after the last sound the phone still counts as talking. */
const TALK_LINGERS_MS = 5_000

export class RemoteVoiceLeases {
  #heardAt = 0
  #isCalling = false
  #active: VoiceLease | null = null
  #cancel: AbortController | null = null
  #config: Readonly<{ voice?: string }> = {}
  #handle: string | null = null
  #generation = 0
  get active() {
    return this.#active
  }
  get generation() {
    return this.#generation
  }
  /** Sound came from the phone, or went to it. */
  heard(principal: VoicePrincipal) {
    if (this.#active?.principal === principal) this.#heardAt = Date.now()
  }
  /** The phone said that a call began, or that it ended. A pause in it does not matter then. */
  calling(principal: VoicePrincipal, isOn: boolean) {
    if (this.#active?.principal !== principal) return
    this.#isCalling = isOn
    this.#heardAt = 0
  }
  /**
   * Whether the session is used to talk. The phone also keeps one open just to follow its messages. This Mac hears
   * nothing of a call that goes straight to Gemini, so there the whole session counts.
   */
  get isTalking(): boolean {
    const lease = this.#active
    return !!lease && (lease.mode !== 'relay_audio' || this.#isCalling || Date.now() - this.#heardAt < TALK_LINGERS_MS)
  }
  acquireRemote(peer: RemotePeer, mode: RemoteMode): RemoteLease {
    if (this.#active) throw Error('Voice busy')
    if (
      !uuid.test(peer.deviceId) || !uuid.test(peer.sessionId) || !Number.isInteger(peer.epoch) || peer.epoch < 1 ||
      peer.epoch > 0xffffffff || !peer.grants.includes('voice') ||
      !peer.grants.every((g) => ['voice', 'chat', 'agents_read', 'approvals'].includes(g)) ||
      !['gemini_ephemeral', 'relay_audio'].includes(mode)
    ) throw Error('Invalid remote lease')
    const id = randomUUID(), cancel = new AbortController()
    return this.#install(
      id,
      mode,
      Object.freeze({
        kind: 'remote',
        deviceId: peer.deviceId,
        sessionId: peer.sessionId,
        epoch: peer.epoch,
        grants: Object.freeze([...new Set(peer.grants)]),
        signal: cancel.signal,
        leaseId: id,
      }),
      cancel,
    )
  }
  acquireLocal(caller: string): VoiceLease<LocalVoicePrincipal> {
    if (this.#active) throw Error('Voice busy')
    const id = randomUUID(), cancel = new AbortController()
    return this.#install(
      id,
      'local',
      Object.freeze({ kind: 'local', caller, signal: cancel.signal, leaseId: id }),
      cancel,
    )
  }
  takeOverLocal(caller: string) {
    if (this.#active) this.release(this.#active, 'host_takeover')
    return this.acquireLocal(caller)
  }
  #install<P extends VoicePrincipal>(
    id: string,
    mode: VoiceLease['mode'],
    principal: P,
    cancel: AbortController,
  ): VoiceLease<P> {
    issued.set(principal, [])
    this.#generation++
    this.#heardAt = 0
    this.#isCalling = false
    this.#cancel = cancel
    return this.#active = Object.freeze({ id, mode, principal })
  }
  isCurrent(lease: VoiceLease) {
    return this.#active === lease
  }
  addFence(lease: VoiceLease, guard: () => boolean) {
    if (!this.isCurrent(lease)) throw Error('Inactive voice lease')
    issued.get(lease.principal)?.push(guard)
  }
  withCurrent<T>(lease: VoiceLease, effect: () => T): T {
    if (!this.isCurrent(lease)) throw Error('Inactive voice lease')
    requireLivePrincipal(lease.principal)
    return effect()
  }
  configure(lease: VoiceLease, config: { voice?: string }) {
    this.withCurrent(lease, () => {
      this.#config = Object.freeze({ voice: config.voice })
    })
  }
  configuration(lease: VoiceLease) {
    return this.withCurrent(lease, () => this.#config)
  }
  saveReloadHandle(lease: VoiceLease, handle: string) {
    this.withCurrent(lease, () => {
      if (lease.mode !== 'local') throw Error('Remote resumption forbidden')
      this.#handle = handle
    })
  }
  reloadHandle(lease: VoiceLease) {
    return this.withCurrent(lease, () => this.#handle)
  }
  release(lease: VoiceLease, reason: LeaseEnd = 'user_disconnect') {
    if (!this.isCurrent(lease)) throw Error('Inactive voice lease')
    const cancel = this.#cancel
    this.#active = null
    this.#cancel = null
    this.#handle = null
    this.#config = {}
    issued.delete(lease.principal)
    cancel?.abort(reason)
  }
}
