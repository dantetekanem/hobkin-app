import { canonicalPairingApproval, check, computePairingSas, hex, isObject, uuid } from '#shared/remote/canonical.ts'
import type { RemotePin } from './identity.ts'

interface PairingOptions {
  host: { deviceId: string; ed25519: string; x25519: string; sign: (message: Uint8Array) => Uint8Array }
  api: { open(grants: readonly string[]): Promise<unknown>; status(id: string): Promise<unknown>; approve(id: string, signature: string): Promise<unknown> }
  pinApproved(pin: RemotePin, name: string, current: () => boolean): Promise<void> | void
  now?: () => number
  allowed?: () => boolean
}
interface Attempt { id: string; challenge: string; grants: readonly string[]; serverExpiry: number; expiresAt: number }
interface Display { id: string; sasCode: string; deviceName: string; deviceId: string; grants: readonly string[]; expiresAt: number }
class ClaimPending extends Error { constructor() { super('Waiting for a device to scan') } }
function expiry(value: unknown) {
  check(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z?$/.test(value))
  // The API serializes chrono::NaiveDateTime in UTC without an offset.
  const ms = Date.parse(value.endsWith('Z') ? value : value + 'Z'); check(Number.isFinite(ms)); return ms
}
function exactGrants(value: unknown, expected: readonly string[]) {
  check(Array.isArray(value) && value.length === expected.length && expected.every(g => value.includes(g)))
}
export class RemotePairing {
  #o: PairingOptions; #now: () => number; #attempt?: Attempt; #opening = 0
  #inspected?: { view: Readonly<Display>; pin: RemotePin }; #confirming = false
  constructor(options: PairingOptions) { this.#o = options; this.#now = options.now ?? Date.now }
  cancel() { this.#opening++; this.#attempt = undefined; this.#inspected = undefined; this.#confirming = false }
  async open({ allowApprovals = false }: { allowApprovals?: boolean } = {}) {
    this.cancel(); const generation = this.#opening, start = this.#now(), o = this.#o
    check((o.allowed?.() ?? true) && typeof allowApprovals === 'boolean')
    const grants = Object.freeze(allowApprovals ? ['agents_read','approvals','chat','voice'] : ['agents_read','chat','voice'])
    const result = await o.api.open(grants)
    check(generation === this.#opening && (o.allowed?.() ?? true) && isObject(result) && result.host_device_id === uuid(o.host.deviceId))
    exactGrants(result.requested_capabilities, grants)
    check(typeof result.pairing_code === 'string' && result.pairing_code.length > 0 && result.pairing_code.length <= 128)
    const serverExpiry = expiry(result.expires_at), expiresAt = Math.min(serverExpiry, start + 120_000)
    check(this.#now() < expiresAt)
    const id = uuid(result.pairing_id), challenge = hex(result.challenge_nonce,16)
    this.#attempt = {id, grants, challenge, serverExpiry, expiresAt}
    return { id, code: result.pairing_code, expiresAt, payload: { pairing_id:id, host_device_id:o.host.deviceId, host_ed25519_pub:hex(o.host.ed25519,32), host_x25519_pub:hex(o.host.x25519,32), pairing_code:result.pairing_code, challenge_nonce:challenge, requested_capabilities:grants, expires_at:new Date(expiresAt).toISOString() } }
  }
  #live(attempt: Attempt) { check(this.#attempt === attempt && this.#now() < attempt.expiresAt && (this.#o.allowed?.() ?? true)) }
  async #claim(attempt: Attempt) {
    this.#live(attempt); const result = await this.#o.api.status(attempt.id); this.#live(attempt)
    check(isObject(result) && result.pairing_id === attempt.id && result.host_device_id === this.#o.host.deviceId && result.challenge_nonce === attempt.challenge && expiry(result.expires_at) === attempt.serverExpiry)
    exactGrants(result.requested_capabilities, attempt.grants)
    if (result.state === 'open' && !this.#inspected) throw new ClaimPending()
    check(result.state === 'claimed' && typeof result.claimed_device_name === 'string' && result.claimed_device_name.length <= 120)
    return { pin: { deviceId:uuid(result.claimed_device_id), ed25519:hex(result.claimed_ed25519_pub,32), x25519:hex(result.claimed_x25519_pub,32), grants:attempt.grants }, name:result.claimed_device_name }
  }
  async inspect(id: string) {
    const a = this.#attempt; check(a?.id === id && a && !this.#confirming)
    try {
      const {pin, name} = await this.#claim(a)
      if (this.#inspected) { this.#same(pin, name); return this.#inspected.view }
      const sasCode = computePairingSas(this.#o.host.ed25519, this.#o.host.x25519, pin.ed25519, pin.x25519, a.challenge)
      const view = Object.freeze({id, deviceId:pin.deviceId, deviceName:name, grants:a.grants, sasCode, expiresAt:a.expiresAt})
      this.#inspected = {view,pin}; return view
    } catch (e) { if (!(e instanceof ClaimPending) && this.#attempt === a) this.cancel(); throw e }
  }
  #same(pin: RemotePin, name: string) {
    const seen = this.#inspected; check(seen && pin.ed25519 === seen.pin.ed25519 && pin.x25519 === seen.pin.x25519 && pin.deviceId === seen.pin.deviceId && name === seen.view.deviceName)
  }
  async confirm(displayed: Readonly<Display>, { sasMatches }: {sasMatches: boolean}) {
    const a = this.#attempt; check(a && !this.#confirming); this.#confirming = true
    try {
      check(this.#inspected?.view === displayed && sasMatches === true)
      const {pin,name} = await this.#claim(a); this.#same(pin,name)
      const bytes = canonicalPairingApproval(a.id, this.#o.host.deviceId, pin.ed25519, pin.x25519, a.challenge, a.grants)
      const signature = hex(Buffer.from(this.#o.host.sign(bytes)).toString('hex'),64)
      const approved = await this.#o.api.approve(a.id, signature); this.#live(a)
      check(isObject(approved) && approved.id === pin.deviceId && approved.identity_ed25519_pub === pin.ed25519 && approved.exchange_x25519_pub === pin.x25519 && approved.paired_host_device_id === this.#o.host.deviceId && approved.trust_state === 'active')
      exactGrants(approved.capabilities, a.grants)
      await this.#o.pinApproved(pin, name, () => this.#attempt === a && this.#now() < a.expiresAt && (this.#o.allowed?.() ?? true))
    } finally { if (this.#attempt === a) this.cancel() }
  }
}
