import { check, isObject } from './canonical.ts'

/**
 * What the paired iPhone follows on the Mac, as a messaging app follows its conversations: the names of the lists, the
 * controls that carry them, the patches inside and what each list holds. The phone's own half is in its repository, so
 * this file and `_specs/102-remote-messaging` are what the two agree on.
 */

/** In `voice_grant`'s `features` from a host that has the controls below. */
export const MESSAGING = 'messaging-1'

/** The most a message to an agent may be, and an agent's first one, in UTF-8 bytes. */
export const MESSAGE_BYTES = 12_000
/** An item's key: this many hex characters of the SHA-256 of its content. */
export const KEY_LENGTH = 12
/** The most items a list's window holds, and so the most keys the phone says it has. */
export const WINDOW_MOST = 1_000
/** The most reports one `report_read` names. */
export const READ_MOST = 64
/** What one relay frame holds, in bytes, once its header and tag are off. */
export const FRAME_BYTES = 16_320

const ID_MOST = 256

/**
 * An id hobkin gave a report or a run: one line of any text. They are made from a routine's own name and a time
 * (`email-follow-ups:2026-12-24T07:00:00Z`, `daily/dream:…`, `once:<hex>`), so nothing narrower holds for all of them.
 * Whoever takes one looks it up in the Mac's own list before it does anything.
 */
export const isRemoteId = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= ID_MOST && !/[\u0000-\u001f\u007f]/.test(value)

export type ListName = { kind: 'chat' | 'report'; id: string } | { kind: 'reports' | 'launch' }

/** What a list's name says: `chat/<agent>`, `report/<report>`, `reports` or `launch`. Null for any other. */
export function listNamed(name: unknown): ListName | null {
  if (name === 'reports' || name === 'launch') return { kind: name }
  const [, kind, id] = typeof name === 'string' ? /^(chat|report)\/(.+)$/s.exec(name) ?? [] : []
  return isRemoteId(id) ? { kind: kind as 'chat' | 'report', id } : null
}

export const chatList = (agentId: string): string => `chat/${agentId}`
export const reportList = (reportId: string): string => `report/${reportId}`

const isCount = (value: unknown, least = 0): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= least
const isWord = (value: unknown, most: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= most && !/[\u0000-\u001f\u007f]/.test(value)

/** Keys written one after another with nothing between them, as `have` and `order` are. */
const isKeys = (value: unknown): value is string =>
  typeof value === 'string' && value.length % KEY_LENGTH === 0 && value.length <= KEY_LENGTH * WINDOW_MOST && !/[^0-9a-f]/.test(value)

export function keysIn(joined: string): string[] {
  const keys: string[] = []
  for (let at = 0; at < joined.length; at += KEY_LENGTH) keys.push(joined.slice(at, at + KEY_LENGTH))
  return keys
}

/** The controls that follow a list, by who sends them. `frames.ts` checks each against these before anything reads it. */
export const LIST_CONTROLS = {
  c2h: ['list_open', 'list_close', 'list_ack', 'report_read', 'chat_seen'],
  h2c: ['list_data'],
} as const

/** Checks a list control's own fields. Throws on anything the contract does not have. */
export function checkListControl(m: Record<string, unknown>): void {
  switch (m.type) {
    case 'list_open':
      check(listNamed(m.list) && isCount(m.open, 1) && isKeys(m.have))
      check(m.limit === undefined || (isCount(m.limit, 1) && m.limit <= WINDOW_MOST))
      break
    case 'list_close': check(listNamed(m.list)); break
    case 'list_ack': check(isCount(m.n)); break
    case 'report_read':
      check(m.all === true ? m.ids === undefined : m.all === undefined && Array.isArray(m.ids) && m.ids.length > 0 && m.ids.length <= READ_MOST && m.ids.every(isRemoteId))
      break
    case 'chat_seen': check(isRemoteId(m.agent_id)); break
    case 'list_data':
      check(listNamed(m.list) && isCount(m.open, 1) && isCount(m.n, 1) && isCount(m.parts, 1) && isCount(m.part) && m.part < m.parts)
      check(typeof m.data === 'string' && m.data.length > 0)
      break
    default: check(false)
  }
}

/** What the phone picked for a new agent to run on. A tier runs where the user sends that tier. */
export type RemoteEngine = { kind: 'tier'; tier: string } | { kind: 'claude' | 'antigravity'; model: string; effort: string }

/** Its shape alone: whether this Mac has the tier, the model or the effort is for the seat to say, in an answer. */
export const isRemoteEngine = (value: unknown): value is RemoteEngine =>
  isObject(value) &&
  (value.kind === 'tier' ? isWord(value.tier, 32) : (value.kind === 'claude' || value.kind === 'antigravity') && isWord(value.model, 128) && isWord(value.effort, 32))

/** Everything a list holds is an item with these two, whatever else it says. */
export interface ListItem {
  /** Changes with the item's content. */
  readonly key: string
  /** The same for the item's whole life. */
  readonly id: string
}

export interface ChatItem extends ListItem {
  /** `agent` is words from another hobkin, named in `from`. */
  readonly role: 'user' | 'assistant' | 'agent' | 'notice'
  readonly text: string
  /** Milliseconds since the epoch. */
  readonly at?: number
  /** How many images it had. They stay on the Mac. */
  readonly images?: number
  /** The title of the report it was about. */
  readonly about?: string
  readonly from?: string
  /** A turn that failed. */
  readonly tone?: 'error'
  /** The `message_id` of the phone's message it came from, lower case. */
  readonly sent?: string
  /** What the agent says in the turn still running. The final answer takes the same id. */
  readonly live?: true
  /** The text was over 128 KB and ends early. */
  readonly cut?: true
}

export interface ReportHead extends ListItem {
  readonly title: string
  /** Milliseconds since the epoch, or 0 for a report from before they had a time. */
  readonly at: number
  readonly category: string
  readonly label: string
  readonly source: string
  readonly kind: string
  readonly tone: string
  readonly summary: string
  readonly read: boolean
}

export interface ReportsMeta {
  readonly total: number
  readonly unread: number
  /** In the order the Mac shows them. */
  readonly categories: readonly { readonly id: string; readonly label: string }[]
}

/** A report as the Mac's reader lays it out. */
export interface ReportItem extends ReportHead {
  /** What it found, for the top of the page. `compact` when that is one long sentence, to be set smaller. */
  readonly headline: string
  readonly compact?: boolean
  readonly body: string
  /** There when the report is long, to be read before the rest. */
  readonly short?: string
  readonly next?: string
  /** What of the finding did not fit the headline, and a word about a run that did not finish. */
  readonly more?: string
  readonly note?: string
}

export interface EngineChoices {
  /** `efforts` are the ones this model takes, when it says. An empty list is a model that sets its own. */
  readonly models: readonly { readonly id: string; readonly label: string; readonly efforts?: readonly string[] }[]
  readonly efforts: readonly { readonly id: string; readonly label: string }[]
  /** Where the choice starts: what the user set on the engine's tile. */
  readonly model: string
  readonly effort: string
}

export interface LaunchItem extends ListItem {
  readonly tiers: readonly { readonly id: string; readonly label: string; readonly detail: string }[]
  readonly claude?: EngineChoices
  readonly antigravity?: EngineChoices
  /** Home (`~`) and the projects hobkin knows, by name. Never a path. */
  readonly folders: readonly { readonly id: string; readonly label: string }[]
}

/** What brings the phone's copy of a list up to date. */
export interface ListPatch {
  /** The new window begins with this many keys of the last patch sent for the same open. */
  keep: number
  /** The keys that follow them, joined. */
  order: string
  /** The window's items the phone does not have. */
  items: ListItem[]
  /** The window's first item is the first there ever was. */
  start: boolean
  thread?: string
  meta?: ReportsMeta
  gone?: true
}

/** One `list_data`, without the lease it goes under. */
export interface ListData {
  list: string
  open: number
  n: number
  part: number
  parts: number
  data: string
}

/** How many bytes of a patch, as they stand inside a JSON string, one frame of this list can hold. */
export function roomFor(leaseId: string, list: string): number {
  const most = Number.MAX_SAFE_INTEGER
  const around = JSON.stringify({ type: 'list_data', lease_id: leaseId, list, open: most, n: most, part: most, parts: most, data: '', ctrl_seq: most })
  return FRAME_BYTES - 1 - Buffer.byteLength(around)
}

const SHORT_ESCAPES = new Set([0x08, 0x09, 0x0a, 0x0c, 0x0d])
const isHigh = (unit: number) => unit >= 0xd800 && unit < 0xdc00
const isLow = (unit: number) => unit >= 0xdc00 && unit < 0xe000

/** What a UTF-16 unit takes once `JSON.stringify` has written it. A surrogate pair is counted on its first half. */
function escapedBytes(unit: number, isPair: boolean): number {
  if (unit < 0x20) return SHORT_ESCAPES.has(unit) ? 2 : 6
  if (unit < 0x80) return unit === 0x22 || unit === 0x5c ? 2 : 1
  if (unit < 0x800) return 2
  if (isPair) return 4
  return isHigh(unit) || isLow(unit) ? 6 : 3
}

/**
 * Cuts a patch's JSON text so that each slice fits `room` bytes inside the JSON string of its control. The text goes
 * through JSON twice, so each quote and backslash counts double. Never cuts a surrogate pair in half.
 */
export function slicesOf(text: string, room: number): string[] {
  check(room >= 6)
  const slices: string[] = []
  let from = 0
  let used = 0
  for (let at = 0; at < text.length; ) {
    const unit = text.charCodeAt(at)
    const isPair = isHigh(unit) && isLow(text.charCodeAt(at + 1))
    const bytes = escapedBytes(unit, isPair)
    if (used + bytes > room) {
      slices.push(text.slice(from, at))
      from = at
      used = 0
    }
    used += bytes
    at += isPair ? 2 : 1
  }
  slices.push(text.slice(from))
  return slices
}
