import { check, uuid } from './canonical.ts'
import type { ListItem } from './messaging.ts'

/**
 * Closing an agent from the phone, opening one again, and the list of all conversations there were, as the Mac and the
 * phone agree on them. An agent at work is closed only when the user said yes to that (`stop`), and what got lost with
 * a connection closes nothing in the next one: `_specs/tla/remote/RemoteClose.tla`.
 */

/** In `voice_grant`'s `features` from a host that has the controls below and the list `history`. */
export const HISTORY_FEATURE = 'history-1'

/** `working`: it is at work and goes on, because the request did not say `stop`. */
export type CloseStatus = 'closed' | 'working' | 'denied' | 'error'
export type ReopenStatus = 'open' | 'denied' | 'error'
/**
 * - `not_found`: hobkin has no such agent, or none that the phone may see
 * - `closing`: its last turn still ends. It can be opened again in a moment
 * - `full`: hobkin has as many agents open as it takes
 * - `unavailable`: its saved conversation is gone, or something went wrong here
 */
export type AgentError = 'not_found' | 'closing' | 'full' | 'unavailable'
export interface CloseAnswer { status: CloseStatus; error_code?: AgentError }
export interface ReopenAnswer { status: ReopenStatus; error_code?: AgentError }

const CLOSED: readonly unknown[] = ['closed', 'working', 'denied', 'error'] satisfies CloseStatus[]
const REOPENED: readonly unknown[] = ['open', 'denied', 'error'] satisfies ReopenStatus[]

/** `agent_close` and `agent_reopen` from the phone, and an answer to each from the Mac. */
export function checkAgentControl(m: Record<string, unknown>): void {
  uuid(m.request_id)
  check(typeof m.agent_id === 'string' && /^[0-9a-f]{8}$/.test(m.agent_id))
  switch (m.type) {
    case 'agent_close': check(m.stop === undefined || m.stop === true); break
    case 'agent_reopen': break
    case 'agent_close_result': check(CLOSED.includes(m.status)); break
    case 'agent_reopen_result': check(REOPENED.includes(m.status)); break
    default: check(false)
  }
}

/** Companion's conversation of now is `main`, and an agent's has the agent's id. Both are in `chat/<id>` as ever. */
export const pastId = (hash: string): string => `past-${hash.slice(0, 16)}`
/** An earlier conversation of Companion's, which `chat/<id>` gives to read. */
export const isPastId = (id: string): boolean => /^past-[0-9a-f]{16}$/.test(id)

/** One conversation of the list `history`, the one that spoke last at the end. */
export interface HistoryItem extends ListItem {
  readonly title: string
  /** When it last spoke, in milliseconds since the epoch. */
  readonly at: number
  readonly messages: number
  readonly source: 'main' | 'agent' | 'claude' | 'antigravity'
}
