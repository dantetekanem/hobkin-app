import { check, epochNumber, isObject, uuid } from './canonical.ts'

/**
 * A call, as the Mac and the phone agree on it. A session is one connection between the two, with keys and a lease of
 * its own. A call is what the user has: it can lose its session and go on over the next one. The phone names it, and
 * says so on every session it wants to use for it (`_specs/096-remote-voice-bridge`).
 */

/** In `voice_grant`'s `features` from a host that keeps a call for a phone that lost its line. */
export const CALLS_FEATURE = 'calls-1'

/** One frame: the session and its keys, and the number the frame had in it. */
export interface FrameId {
  sessionId: string
  epoch: number
  seq: bigint
}

/** `call_open`, `call_hold` and `call_close` from the phone, `call_state` from the Mac. */
export function checkCallControl(m: Record<string, unknown>): void {
  uuid(m.call_id)
  if (m.type === 'call_state') check((m.state === 'open' || m.state === 'ended') && typeof m.resumed === 'boolean')
  if (m.type === 'call_open' || m.type === 'call_state') heardFrame(m)
}

/**
 * The last of the other's voice that arrived in this call, so that the rest can be said again. In `call_open` that is
 * Hobkin's, in `call_state` the user's. Null when it does not say.
 */
export function heardFrame(m: Record<string, unknown>): FrameId | null {
  if (m.heard === undefined) return null
  check(isObject(m.heard))
  const { session_id, epoch, seq } = m.heard
  check(typeof seq === 'number' && Number.isSafeInteger(seq) && seq > 0)
  return { sessionId: uuid(session_id), epoch: epochNumber(epoch), seq: BigInt(seq) }
}
/** How `heard` names a frame. */
export const heardWire = ({ sessionId, epoch, seq }: FrameId) => ({ session_id: sessionId, epoch, seq: Number(seq) })
