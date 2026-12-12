import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { canonicalApproval, hex, isObject, uuid, verifyEd25519 } from '#shared/remote/canonical.ts'
import { checkApprovalTarget } from './authority.ts'
import { requireLivePrincipal, type RemoteVoiceLeases, type RemoteVoicePrincipal } from './leases.ts'
import type { Intent, RestrictedTarget } from './runtime.ts'

const TTL = 60_000
const MAX_PENDING = 16
interface Pin {
  readonly ed25519: string
  readonly grants: readonly string[]
  readonly deviceId?: string
}
type Executor = (intent: Intent, principal: RemoteVoicePrincipal, guard: () => void) => unknown
interface ApprovalOptions {
  leases: RemoteVoiceLeases
  hostDeviceId: string
  now?: () => number
  pinFor: (id: string) => Pin | null
  resolveTarget: (id: string, kind: string) => RestrictedTarget | null | Promise<RestrictedTarget | null>
  prepareCommit?: (intent: Intent, principal: RemoteVoicePrincipal) => Promise<void>
  commit: Executor
  /** Must propagate the remote scope and check guard at downstream admission; never a local owner seat. */
  commitRestricted?: Executor
}
function invalid(): never {
  throw Error('Invalid remote approval')
}
function digest(intent: Intent, target: RestrictedTarget) {
  // The normalized eligible intents have exactly one string parameter, no opaque nested objects.
  const fields = [
    intent.kind,
    intent.targetId,
    intent.revision,
    Object.entries(intent.parameters),
    intent.summary,
    target.id,
    target.revision,
    target.ref ?? null,
    target.effect,
    target.destination,
    target.choices ?? null,
  ]
  return createHash('sha256').update(JSON.stringify(fields)).digest('hex')
}

/** Constructs presentation data only. Possessing a challenge object grants no execution right. */
export function createApprovalChallenge(
  p: RemoteVoicePrincipal,
  intent: Intent,
  target: RestrictedTarget,
  issuedAt: number,
) {
  requireLivePrincipal(p)
  return Object.freeze({
    challenge_id: randomUUID(),
    lease_id: p.leaseId,
    session_id: p.sessionId,
    action_kind: intent.kind,
    target_id: intent.targetId,
    summary: intent.summary,
    action_digest_sha256: digest(intent, target),
    nonce_hex: randomBytes(16).toString('hex'),
    expires_at: new Date(issuedAt + TTL).toISOString(),
  })
}
type Challenge = ReturnType<typeof createApprovalChallenge>
interface Pending {
  intent: Intent
  p: RemoteVoicePrincipal
  key: string
  challenge: Challenge
  issuedAt: number
  cleanup(): void
}
type Status = 'executed' | 'invalid' | 'expired' | 'denied' | 'indeterminate'

export class RemoteApprovals {
  readonly #o: ApprovalOptions
  readonly #now: () => number
  readonly #pending = new Map<string, Pending>()
  constructor(options: ApprovalOptions) {
    uuid(options.hostDeviceId)
    this.#o = Object.freeze({ ...options })
    this.#now = options.now ?? Date.now
  }

  #key(p: RemoteVoicePrincipal): string {
    requireLivePrincipal(p)
    if (p.kind !== 'remote' || this.#o.leases.active?.principal !== p || !p.grants.includes('approvals')) invalid()
    const pin = this.#o.pinFor(p.deviceId)
    if (
      !pin ||
      (pin.deviceId !== undefined && pin.deviceId !== p.deviceId) ||
      !p.grants.every((g) => pin.grants.includes(g))
    )
      invalid()
    return hex(pin.ed25519, 32)
  }
  #expired(row: Pending) {
    const now = this.#now()
    return !(now >= row.issuedAt && now < row.issuedAt + TTL)
  }
  #guard(row: Pending) {
    if (this.#expired(row) || this.#key(row.p) !== row.key) invalid()
  }

  async issue(p: RemoteVoicePrincipal, proposal: Intent): Promise<Challenge> {
    const key = this.#key(p)
    // Copy before resolution: the caller cannot edit what will be displayed during an await.
    const intent = Object.freeze(structuredClone(proposal))
    Object.freeze(intent.parameters)
    const target = await this.#o.resolveTarget(intent.targetId, intent.kind)
    checkApprovalTarget(p, intent, target, !!this.#o.commitRestricted)
    if (this.#key(p) !== key) invalid()
    for (const row of this.#pending.values()) if (this.#expired(row)) row.cleanup()
    if (this.#pending.size >= MAX_PENDING) invalid()
    const issuedAt = this.#now(),
      challenge = createApprovalChallenge(p, intent, target, issuedAt)
    const cleanup = () => {
      this.#pending.delete(challenge.challenge_id)
      clearTimeout(timer)
      p.signal.removeEventListener('abort', cleanup)
    }
    const timer = setTimeout(cleanup, TTL)
    timer.unref()
    p.signal.addEventListener('abort', cleanup, { once: true })
    this.#pending.set(challenge.challenge_id, { intent, p, key, challenge, issuedAt, cleanup })
    return challenge
  }

  async respond(p: RemoteVoicePrincipal, response: unknown): Promise<{ status: Status }> {
    if (
      !isObject(response) ||
      response.type !== 'approval_response' ||
      typeof response.challenge_id !== 'string' ||
      typeof response.ctrl_seq !== 'number' ||
      !Number.isSafeInteger(response.ctrl_seq) ||
      response.ctrl_seq < 1 ||
      Object.keys(response).length !== 6 ||
      (response.decision !== 'approve' && response.decision !== 'deny') ||
      typeof response.signature_hex !== 'string'
    )
      return { status: 'invalid' }
    const row = this.#pending.get(response.challenge_id)
    if (!row || p !== row.p || response.lease_id !== row.challenge.lease_id) return { status: 'invalid' }
    if (this.#expired(row)) {
      row.cleanup()
      return { status: 'expired' }
    }
    const { intent, challenge } = row,
      o = this.#o
    try {
      this.#guard(row)
      const bytes = canonicalApproval({
        clientDeviceId: p.deviceId,
        hostDeviceId: o.hostDeviceId,
        sessionId: challenge.session_id,
        challengeId: challenge.challenge_id,
        actionDigest: challenge.action_digest_sha256,
        nonce: challenge.nonce_hex,
        decision: response.decision,
      })
      if (!verifyEd25519(row.key, bytes, response.signature_hex)) return { status: 'invalid' }
    } catch {
      return { status: 'invalid' }
    }
    // Atomic comparison and consumption: no await before deletion. No replay on failure or denial.
    row.cleanup()
    if (response.decision === 'deny') return { status: 'denied' }
    const executor = intent.kind === 'answer_action_item' ? o.commit : o.commitRestricted
    if (!executor) return { status: 'invalid' }
    let admitted = true
    const guard = () => {
      if (!admitted) invalid()
      this.#guard(row)
    }
    const validateTarget = (target: RestrictedTarget | null) => {
      guard()
      checkApprovalTarget(p, intent, target, !!o.commitRestricted)
      if (digest(intent, target) !== challenge.action_digest_sha256) invalid()
    }
    try {
      validateTarget(await o.resolveTarget(intent.targetId, intent.kind))
      if (o.prepareCommit) {
        // Never prepare work against an already stale target, nor trust that preparation held it still.
        await o.prepareCommit(intent, p)
        guard()
        validateTarget(await o.resolveTarget(intent.targetId, intent.kind))
      }
      // No yield between final guard and executor entry. Async adapters must repeat this guard and
      // compare their own current durable target/ref immediately at their synchronous effect.
      guard()
      try {
        await executor(intent, p, guard)
        return { status: 'executed' }
      } catch {
        return { status: 'indeterminate' }
      } // May already be committed. Never retry.
    } catch {
      return { status: this.#expired(row) ? 'expired' : 'invalid' }
    } finally {
      admitted = false
    }
  }
}
