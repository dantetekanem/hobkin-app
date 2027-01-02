import { check, isObject } from './canonical.ts'
import { SPECIALIST_ID } from '../tiers/specialists.ts'

/**
 * What the paired iPhone follows on the Mac, as a messaging app follows its conversations: the names of the lists, the
 * controls that carry them, the patches inside and what each list holds. The phone's own half is in its repository, so
 * this file and `_specs/102-remote-messaging` are what the two agree on.
 */

/** In `voice_grant`'s `features` from a host that has the controls below. */
export const MESSAGING = 'messaging-1'
/** Read-only lists from the Mac's enabled Conference Room. */
export const CONFERENCES_FEATURE = 'conferences-1'
export const isConferenceId = (id: string): boolean => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)
/** In `voice_grant`'s `features` from a host that serves authorized chat/report files over E2EE. */
export const FILES_FEATURE = 'files-1'

/** Maximum authorized file size transferable over E2EE (16 MiB). */
export const MAX_REMOTE_FILE_BYTES = 16 * 1024 * 1024
/** Raw bytes per E2EE file chunk (8 KiB -> 10,924 base64 chars, well inside FRAME_BYTES). */
export const FILE_CHUNK_BYTES = 8_192
/** Maximum chunks in one authorized file transfer. */
export const FILE_MAX_CHUNKS = Math.ceil(MAX_REMOTE_FILE_BYTES / FILE_CHUNK_BYTES)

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
 * An id Hobkin gave a report or a run: one line of any text. They are made from a routine's own name and a time
 * (`email-follow-ups:2026-12-24T07:00:00Z`, `daily/dream:…`, `once:<hex>`), so nothing narrower holds for all of them.
 * Whoever takes one looks it up in the Mac's own list before it does anything.
 */
export const isRemoteId = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && value.length <= ID_MOST && !/[\u0000-\u001f\u007f]/.test(value)

export type ListName = { kind: 'conference' | 'chat' | 'report' | 'activity'; id: string } | { kind: 'conferences' | 'reports' | 'launch' | 'usage' | 'actions' | 'routines' | 'history' }

/** What a list's name says: `chat/<agent>`, `report/<report>`, `activity/<agent>`, `conferences`, `conference/<uuid>`, `reports`, `launch`, `usage`, `actions`, `routines` or `history`. Null for any other. */
export function listNamed(name: unknown): ListName | null {
  if (name === 'conferences') return { kind: name }
  if (typeof name === 'string' && name.startsWith('conference/')) {
    const id = name.slice('conference/'.length)
    return isConferenceId(id) ? { kind: 'conference', id } : null
  }
  if (name === 'reports' || name === 'launch' || name === 'usage' || name === 'actions' || name === 'routines' || name === 'history') return { kind: name }
  const [, kind, id] = typeof name === 'string' ? /^(chat|report|activity)\/(.+)$/s.exec(name) ?? [] : []
  return isRemoteId(id) ? { kind: kind as 'chat' | 'report' | 'activity', id } : null
}

export const chatList = (agentId: string): string => `chat/${agentId}`
export const reportList = (reportId: string): string => `report/${reportId}`

const isCount = (value: unknown, least = 0, most = Number.MAX_SAFE_INTEGER): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= least && value <= most
const isWord = (value: unknown, most: number): value is string => typeof value === 'string' && value.length > 0 && value.length <= most && !/[\u0000-\u001f\u007f]/.test(value)

/** Keys written one after another with nothing between them, as `have` and `order` are. */
const isKeys = (value: unknown): value is string =>
  typeof value === 'string' && value.length % KEY_LENGTH === 0 && value.length <= KEY_LENGTH * WINDOW_MOST && !/[^0-9a-f]/.test(value)

export function keysIn(joined: string): string[] {
  const keys: string[] = []
  for (let at = 0; at < joined.length; at += KEY_LENGTH) keys.push(joined.slice(at, at + KEY_LENGTH))
  return keys
}

/** Opaque 16-hex-char capability token minted by the Mac for one authorized file. */
export const isFileId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{16}$/.test(value)

const isSha256Hex = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)

/** The controls that follow a list, by who sends them. `frames.ts` checks each against these before anything reads it. */
export const LIST_CONTROLS = {
  c2h: ['list_open', 'list_close', 'list_ack', 'report_read', 'chat_seen', 'action_answer', 'routine_enable', 'routine_run'],
  h2c: ['list_data'],
} as const

/** The controls that stream authorized files from Mac to phone over E2EE. */
export const FILE_CONTROLS = {
  c2h: ['file_request', 'file_cancel', 'file_ack'],
  h2c: ['file_chunk', 'file_error'],
} as const

const FILE_ERROR_CODES = new Set(['not_found', 'denied', 'too_large', 'unavailable', 'cancelled'])

/** Checks a file-transfer control's own fields. Throws on anything the contract does not have. */
export function checkFileControl(m: Record<string, unknown>): void {
  switch (m.type) {
    case 'file_request':
      check(isFileId(m.file_id) && (m.width === undefined || isCount(m.width, 1, 4096)))
      break
    case 'file_cancel':
      break
    case 'file_ack':
      check(isCount(m.index) && m.index < FILE_MAX_CHUNKS)
      break
    case 'file_chunk':
      check(
        isFileId(m.file_id) &&
          isCount(m.total, 1) &&
          m.total <= FILE_MAX_CHUNKS &&
          isCount(m.index) &&
          m.index < m.total &&
          isCount(m.bytes, 1) &&
          m.bytes <= MAX_REMOTE_FILE_BYTES &&
          isWord(m.mime, 128) &&
          isWord(m.name, 160) &&
          typeof m.data_b64 === 'string' &&
          m.data_b64.length > 0 &&
          m.data_b64.length <= 11_500 &&
          /^[A-Za-z0-9+/=]+$/.test(m.data_b64) &&
          (m.copy === undefined || m.copy === true) &&
          (m.sha256 === undefined || isSha256Hex(m.sha256)),
      )
      break
    case 'file_error':
      check(isFileId(m.file_id) && typeof m.error_code === 'string' && FILE_ERROR_CODES.has(m.error_code))
      break
    default:
      check(false)
  }
}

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
    case 'action_answer':
      check(
        isRemoteId(m.id) &&
          (m.by === 'decision' || m.by === 'learning' || m.by === 'action') &&
          isWord(m.value, 128) &&
          (m.typed === undefined || (typeof m.typed === 'string' && m.typed.length > 0 && m.typed.length <= 2000 && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(m.typed))),
      )
      break
    case 'routine_enable':
      check(isRemoteId(m.routine_id) && typeof m.enabled === 'boolean')
      break
    case 'routine_run':
      check(isRemoteId(m.routine_id))
      break
    case 'list_data':
      check(listNamed(m.list) && isCount(m.open, 1) && isCount(m.n, 1) && isCount(m.parts, 1) && isCount(m.part) && m.part < m.parts)
      check(typeof m.data === 'string' && m.data.length > 0)
      break
    default: check(false)
  }
}

/** What the phone picked for a new agent to run on. A tier runs where the user sends that tier. */
export type RemoteEngine =
  | { kind: 'tier'; tier: string }
  | { kind: 'specialist'; id: string; token: string }
  | { kind: 'claude' | 'antigravity'; model: string; effort: string }

/** Its shape alone: whether this Mac has the tier, the model or the effort is for the seat to say, in an answer. */
export function isRemoteEngine(value: unknown): value is RemoteEngine {
  if (!isObject(value)) return false
  if (value.kind === 'tier') return isWord(value.tier, 32)
  if (value.kind === 'specialist') return typeof value.id === 'string' && SPECIALIST_ID.test(value.id) && isKeys(value.token) && value.token.length === KEY_LENGTH
  return (value.kind === 'claude' || value.kind === 'antigravity') && isWord(value.model, 128) && isWord(value.effort, 32)
}

/** Everything a list holds is an item with these two, whatever else it says. */
export interface ListItem {
  /** Changes with the item's content. */
  readonly key: string
  /** The same for the item's whole life. */
  readonly id: string
}

/** One authorized file referenced in a visible chat message or report. Never carries a Mac path. */
export interface ChatFile {
  /** Opaque 16-hex-char capability token minted by the Mac. */
  readonly id: string
  /** Display basename (never a directory path). */
  readonly name: string
  readonly mime: string
  readonly bytes: number
  readonly kind: 'image' | 'pdf' | 'file'
  /** How large a picture is, the right way up, so the phone can leave room for it. Missing when the Mac cannot tell. */
  readonly width?: number
  readonly height?: number
}

/** No project, participant IDs or private activity. Times are Unix milliseconds. */
export interface ConferenceHead extends ListItem {
  readonly title: string
  readonly goal: string
  readonly status: 'inviting' | 'live' | 'stalled' | 'expired' | 'cancelled' | 'completed'
  readonly createdAt: number
  readonly revision: number
  readonly members?: readonly string[]
}

export interface ConferenceItem extends ListItem {
  readonly kind: string
  readonly by: string
  readonly text: string
  readonly at?: number
}

export interface ChatItem extends ListItem {
  /** `agent` is words from another Hobkin, named in `from`. */
  readonly role: 'user' | 'assistant' | 'agent' | 'notice'
  readonly text: string
  /** Milliseconds since the epoch. */
  readonly at?: number
  /** How many images it had. They stay on the Mac. */
  readonly images?: number
  /** Authorized files referenced by this message (PDFs, inline images, documents). */
  readonly files?: readonly ChatFile[]
  /** The title of the report it was about. */
  readonly about?: string
  readonly from?: string
  /** A turn that failed. */
  readonly tone?: 'error'
  /** The `message_id` of the phone's message it came from, lower case. */
  readonly sent?: string
  /** What the agent says in the turn still running. The final answer takes the same id, or names it in `was`. */
  readonly live?: true
  /** The id it had while it was written, if that was another one. Its key is only for what it holds. */
  readonly was?: string
  /** The text was over the remote byte limit and ends early. */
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
  readonly files?: readonly ChatFile[]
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
  /** Present only in Specialists mode. The token binds the pick to what the person saw, not to a model supplied by the phone. */
  readonly specialists?: readonly { readonly id: string; readonly label: string; readonly detail: string; readonly token: string }[]
  readonly tiers: readonly { readonly id: string; readonly label: string; readonly detail: string }[]
  readonly claude?: EngineChoices
  readonly antigravity?: EngineChoices
  /** Home (`~`) and the projects Hobkin knows, by name. Never a path. */
  readonly folders: readonly { readonly id: string; readonly label: string }[]
}

/** One remaining-quota window (e.g. `5h`, `7d`, or a tighter model window) of a logged-in subscription. */
export interface UsageWindow {
  readonly id: string
  readonly leftPercent: number
  /** Milliseconds since the epoch. */
  readonly resetAt?: number
  readonly model?: string
}

/** One logged-in subscription pool as shown on the Mac dashboard. Never carries account ids or credentials. */
export interface UsagePlan {
  readonly id: string
  readonly name: string
  /** Milliseconds since the epoch when this plan was read. */
  readonly at?: number
  readonly windows: readonly UsageWindow[]
  readonly problem?: string
}

/** An unmetered subscription allowance (such as Gemini in Pi) whose limit is binary rather than a percent. */
export interface UsageUnmetered {
  readonly id: string
  readonly name: string
  readonly state: 'ok' | 'limited'
  readonly resetAt?: number
  readonly at?: number
}

/** Snapshot of logged subscription usage on the Mac, mirrored to iOS Settings. */
export interface UsageItem extends ListItem {
  /** Milliseconds since the epoch when the Mac last refreshed usage. */
  readonly at?: number
  readonly plans: readonly UsagePlan[]
  readonly unmetered?: readonly UsageUnmetered[]
}

/** One choice button on a remote Action Item. */
export interface RemoteActionChoice {
  readonly value: string
  readonly label: string
}

/** One safe external link attached to a remote Action Item. */
export interface RemoteActionLink {
  readonly label: string
  readonly url: string
}

/** One open Action Item mirrored from the Mac's Action Items screen. */
export interface RemoteActionItem extends ListItem {
  readonly title: string
  readonly detail?: string
  readonly from: string
  readonly kind: string
  /** Milliseconds since the epoch. */
  readonly at?: number
  readonly choices: readonly RemoteActionChoice[]
  readonly recommended?: string
  readonly why?: string
  readonly links?: readonly RemoteActionLink[]
  /** How the Mac answers this item when tapped on iPhone. Omitted for read-only desktop items. */
  readonly answerBy?: 'decision' | 'learning' | 'action'
  readonly answerId?: string
  /** Related report id on the Mac, if tapping opens a Report. */
  readonly reportId?: string
}

/** One scheduled routine mirrored from the Mac's Routines screen. */
export interface RemoteRoutineItem extends ListItem {
  readonly title: string
  readonly enabled: boolean
  readonly cadence: string
  /** Human-readable schedule timing (e.g. `Daily · 08:00`, `Weekdays · 09:00`). */
  readonly schedule: string
  readonly category?: string
  readonly running?: true
  /** Milliseconds since the epoch of the last run. */
  readonly lastAt?: number
  readonly lastQuiet?: boolean
  /** Milliseconds since the epoch of the next scheduled run. */
  readonly nextAt?: number
  readonly nextState?: string
  readonly nextReason?: string
  readonly latestReportId?: string
}

/** One live step (thinking/prose, tool/command call, or notice) of an agent currently working on the Mac. */
export interface RemoteActivityItem extends ListItem {
  readonly kind: 'assistant' | 'tool' | 'notice'
  readonly state?: 'running' | 'completed' | 'failed'
  readonly name?: string
  readonly text?: string
  readonly input?: string
  readonly output?: string
  /** Milliseconds since the epoch. */
  readonly at?: number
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
