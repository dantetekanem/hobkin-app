import { check, uuid } from './canonical.ts'

/**
 * Files and videos on their way from the phone, as the two agree on them. A file comes in numbered pieces, and the Mac
 * says how many it has. So the phone goes on from there after a lost connection or a restart of the Mac, and a message
 * names a file only once the Mac has all of it. `_specs/tla/remote/RemoteUpload.tla` proves that for every order of
 * events.
 */

/** In `voice_grant`'s `features` from a host that takes files from the phone. */
export const UPLOADS_FEATURE = 'uploads-1'
/** Also there from a host that takes `UPLOADS_PER_MESSAGE` of them. One without it takes ten. */
export const MANY_UPLOADS_FEATURE = 'many-uploads-1'

/** The most one file may be. */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024
/** What one piece holds. In Base64 it is 16,000 characters, which fill one relay frame. */
export const UPLOAD_PIECE_BYTES = 12_000
/** The phone sends no more pieces than this ahead of what the Mac said it has. */
export const UPLOAD_WINDOW = 32
/** The Mac says how many it has after every so many. */
export const UPLOAD_REPORT = 8
/** The most files one message may name. */
export const UPLOADS_PER_MESSAGE = 30

/** A file as the phone says it is. */
export interface UploadFile {
  readonly name: string
  readonly bytes: number
  /** Of all of it, in hex. */
  readonly sha256: string
}

/**
 * - `too_large`: over `MAX_UPLOAD_BYTES`
 * - `no_room`: this Mac's disk is full
 * - `too_much_today`: it would take what the relay carries in a day, and the phone would reach the Mac no more
 * - `unavailable`: something else went wrong here
 */
export const UPLOAD_ERRORS = ['too_large', 'no_room', 'too_much_today', 'unavailable'] as const
export type UploadError = (typeof UPLOAD_ERRORS)[number]

/** Where the Mac is with a file. `have` pieces of it are on its disk. */
export type UploadState =
  | { state: 'part' | 'whole' | 'broken'; have: number }
  | { state: 'failed'; have: number; error_code: UploadError }

const STATES = ['part', 'whole', 'broken', 'failed'] as const

const isCount = (value: unknown, least = 0): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= least
const isOneOf = (value: unknown, all: readonly string[]) => typeof value === 'string' && all.includes(value)

/** `upload_open`, `upload_piece` and `upload_cancel` from the phone, `upload_state` from the Mac. */
export function checkUploadControl(m: Record<string, unknown>): void {
  uuid(m.upload_id)
  switch (m.type) {
    case 'upload_open':
      check(
        typeof m.name === 'string' && m.name.length > 0 && m.name.length <= 255 && !/[\u0000-\u001f\u007f]/.test(m.name) &&
          isCount(m.bytes, 1) && typeof m.sha256 === 'string' && /^[0-9a-f]{64}$/.test(m.sha256),
      )
      break
    case 'upload_piece':
      check(isCount(m.index) && typeof m.data_b64 === 'string' && m.data_b64.length > 0 && m.data_b64.length <= (UPLOAD_PIECE_BYTES / 3) * 4 && !/[^A-Za-z0-9+/=]/.test(m.data_b64))
      break
    case 'upload_cancel': break
    case 'upload_state':
      check(isOneOf(m.state, STATES) && isCount(m.have) && (m.state === 'failed' ? isOneOf(m.error_code, UPLOAD_ERRORS) : m.error_code === undefined))
      break
    default: check(false)
  }
}

/** The uploads a message names, each once. */
export function checkUploadIds(files: unknown): void {
  if (files === undefined) return
  check(Array.isArray(files) && files.length > 0 && files.length <= UPLOADS_PER_MESSAGE && new Set(files).size === files.length)
  for (const id of files as unknown[]) uuid(id)
}

/** A file of the phone where its agent finds it. */
export interface PhoneFile {
  readonly name: string
  readonly path: string
  readonly bytes: number
}

const HEADING = 'Files from my iPhone:'
const LINE = /^- \[([^\]\n]+)\]\((\/[^\n]+)\), [\d.]+ [KM]B$/

const sizeOf = (bytes: number) => (bytes < 100_000 ? `${Math.max(0.1, bytes / 1_000).toFixed(1)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`)

/** What an agent gets: the user's words, and under them where the files are. */
export function messageWithFiles(words: string, files: readonly PhoneFile[]): string {
  if (!files.length) return words
  const list = [HEADING, ...files.map(({ name, path, bytes }) => `- [${name}](${path}), ${sizeOf(bytes)}`)].join('\n')
  return words ? `${words}\n\n${list}` : list
}

/** The words and the files of such a message. Null for any other. */
export function filesInMessage(text: string): { words: string; files: { name: string; path: string }[] } | null {
  const at = text.lastIndexOf(HEADING)
  if (at < 0 || (at > 0 && text.slice(at - 2, at) !== '\n\n')) return null
  const files = text.slice(at + HEADING.length + 1).trimEnd().split('\n').map((line) => LINE.exec(line))
  if (!files.every((found) => found !== null)) return null
  return { words: text.slice(0, at).trimEnd(), files: files.map(([, name, path]) => ({ name: name!, path: path! })) }
}
