import { createHash, createHmac, randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join, sep } from 'node:path'
import {
  FILE_CHUNK_BYTES,
  MAX_REMOTE_FILE_BYTES,
  type ChatFile,
} from '#shared/remote/messaging.ts'
import { MAX_UPLOAD_BYTES } from '#shared/remote/uploads.ts'
import { imageSizeOf, type ImageSize } from '../image-size.ts'
import { imageTypeOf } from '../image-type.ts'
import { screenCopy } from './screen-copy.ts'

/**
 * Authorized local file references for paired iPhone messaging (`files-1`).
 *
 * Only regular, non-executable, non-sensitive files explicitly referenced inside visible
 * (non-private) chat messages or reports are minted into opaque 16-hex capability tokens.
 * The phone never passes a host path; it only requests a minted `file_id`, which streams
 * over E2EE in paced 8 KiB chunks matching `_specs/tla/RemoteFileTransfer.tla`.
 */

const PROGRAMS = new Set([
  '.app', '.command', '.tool', '.terminal', '.workflow', '.action', '.scpt', '.scptd',
  '.pkg', '.mpkg', '.dmg', '.jar', '.webloc', '.url', '.inetloc', '.fileloc', '.shortcut',
  '.service', '.prefpane', '.saver', '.kext', '.sh', '.bash', '.zsh', '.csh', '.pl', '.py', '.rb',
  '.exe', '.bat', '.cmd', '.msi', '.dll', '.so', '.dylib',
])

const ALLOWED_EXTENSIONS: Readonly<Record<string, { mime: string; kind: ChatFile['kind'] }>> = {
  '.pdf': { mime: 'application/pdf', kind: 'pdf' },
  '.png': { mime: 'image/png', kind: 'image' },
  '.jpg': { mime: 'image/jpeg', kind: 'image' },
  '.jpeg': { mime: 'image/jpeg', kind: 'image' },
  '.webp': { mime: 'image/webp', kind: 'image' },
  '.gif': { mime: 'image/gif', kind: 'image' },
  '.heic': { mime: 'image/heic', kind: 'image' },
  '.md': { mime: 'text/markdown', kind: 'file' },
  '.markdown': { mime: 'text/markdown', kind: 'file' },
  '.txt': { mime: 'text/plain', kind: 'file' },
  '.csv': { mime: 'text/csv', kind: 'file' },
  '.json': { mime: 'application/json', kind: 'file' },
  '.html': { mime: 'text/html', kind: 'file' },
  '.htm': { mime: 'text/html', kind: 'file' },
  '.rtf': { mime: 'application/rtf', kind: 'file' },
  '.docx': { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', kind: 'file' },
  '.xlsx': { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', kind: 'file' },
  '.pptx': { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', kind: 'file' },
  '.zip': { mime: 'application/zip', kind: 'file' },
  '.mov': { mime: 'video/quicktime', kind: 'file' },
  '.mp4': { mime: 'video/mp4', kind: 'file' },
  '.m4v': { mime: 'video/x-m4v', kind: 'file' },
  '.m4a': { mime: 'audio/mp4', kind: 'file' },
  '.mp3': { mime: 'audio/mpeg', kind: 'file' },
  '.wav': { mime: 'audio/wav', kind: 'file' },
}
/** A file the phone brought may be of any kind. */
const ANY_TYPE = { mime: 'application/octet-stream', kind: 'file' } as const

const SENSITIVE_SEGMENTS = new Set([
  '.ssh', '.aws', '.gnupg', '.gpg', '.kube', '.docker', '.npmrc', '.netrc', '.pypirc',
  '.pi', '.codex', '.gemini', '.claude', '.cursor', '.hobkin-backups',
  'keychains', 'cookies', 'credentials',
])

const SENSITIVE_FILE_PATTERN =
  /^(?:\.env(?:\..+)?|\.claude\.json|claude_desktop_config\.json|id_(?:rsa|dsa|ecdsa|ed25519).*|known_hosts|authorized_keys|remote-vault.*|remote-auth\..*|voice\.json|host\.json|.*\.pem|.*\.key|.*\.p12|.*\.pfx|.*\.kdbx|.*\.keystore|.*credentials.*\.json|.*secrets?.*\.json|.*token.*\.json|.*auth.*\.json|.*oauth.*\.json)$/i

const SENSITIVE_PATH_PATTERNS: readonly RegExp[] = [
  /(?:^|\/)\.cursor\/mcp\.json$/i,
  /(?:^|\/)code(?:\s*-\s*insiders)?\/user\/settings\.json$/i,
  /(?:^|\/)memories\/private(?:\/|$)/i,
]

const MAX_AUTHORIZED_ENTRIES = 2048
const IN_FLIGHT_CHUNKS = 8
const CHUNKS_PER_SECOND = 30
const MAX_ACTIVE_TRANSFERS = 2
const JPEG_HEAD_BYTES = 128 * 1024

export interface AuthorizedFile extends ChatFile {
  readonly realPath: string
}

/** What the phone may know of a file: all but where it is. */
const shownOf = ({ id, name, mime, bytes, kind, width, height }: AuthorizedFile): ChatFile => ({
  id, name, mime, bytes, kind, ...(width && height && { width, height }),
})

function isInside(dir: string, candidate: string): boolean {
  return candidate === dir || candidate.startsWith(`${dir}${sep}`)
}

function isSensitivePath(realPath: string, home: string, dataRoot: string | null = null, backupsDir: string | null = null): boolean {
  const normalized = sep === '/' ? realPath : realPath.replaceAll(sep, '/')
  if (SENSITIVE_PATH_PATTERNS.some((pattern) => pattern.test(normalized))) return true
  const parts = realPath.split(sep).filter(Boolean)
  const file = parts.at(-1) ?? ''
  if (SENSITIVE_FILE_PATTERN.test(file)) return true
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i]!.toLowerCase()
    if (SENSITIVE_SEGMENTS.has(seg)) return true
    // Refuse user-level Private folders (e.g. ~/Private), without rejecting macOS /private/tmp or /private/var.
    if (seg === 'private' && i > 0) return true
  }
  const backupRoots = [join(home, '.hobkin-backups'), ...(dataRoot ? [`${dataRoot}-backups`] : []), ...(backupsDir ? [backupsDir] : [])]
  for (const backupRoot of backupRoots) {
    if (isInside(backupRoot, realPath)) return true
  }
  const hobkinRoots = [join(home, '.hobkin'), ...(dataRoot ? [dataRoot] : [])]
  for (const hobkinDir of hobkinRoots) {
    if (isInside(hobkinDir, realPath)) {
      // Never expose Hobkin internal config, vault, exports, or private memory/state files.
      const rel = realPath.slice(hobkinDir.length + 1).toLowerCase()
      if (!rel.startsWith(`canvas${sep}`) && !rel.startsWith(`reports${sep}`)) {
        return true
      }
    }
  }
  const hobkinIdx = parts.findIndex((part) => part.toLowerCase() === '.hobkin')
  if (hobkinIdx >= 0) {
    const next = parts[hobkinIdx + 1]?.toLowerCase()
    if (next !== 'canvas' && next !== 'reports') return true
  }
  return false
}

function safeDisplayName(rawPath: string): string {
  const base = basename(rawPath).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim()
  if (!base) return 'attachment'
  return base.length <= 160 ? base : base.slice(0, 159)
}

function stripFragmentAndQuery(rawTarget: string): string {
  const hash = rawTarget.indexOf('#')
  const noHash = hash >= 0 ? rawTarget.slice(0, hash) : rawTarget
  const query = noHash.indexOf('?')
  return query >= 0 ? noHash.slice(0, query) : noHash
}

function resolveCandidatePath(rawTarget: string, home: string): string | null {
  let target = stripFragmentAndQuery(rawTarget.trim())
  if (target.startsWith('<') && target.endsWith('>')) target = target.slice(1, -1).trim()
  if (target.startsWith('file://')) {
    try {
      const parsed = new URL(target)
      if (parsed.protocol !== 'file:' || (parsed.hostname && parsed.hostname !== 'localhost')) return null
      target = decodeURIComponent(parsed.pathname)
    } catch {
      return null
    }
  } else {
    try {
      target = decodeURI(target)
    } catch {
      // Keep literal path when percent-encoding is not used.
    }
  }
  if (target.startsWith('~/')) target = join(home, target.slice(2))
  if (!isAbsolute(target)) return null
  return target
}

function detectFileType(realPath: string, sniff: Buffer): { mime: string; kind: ChatFile['kind'] } | null {
  const ext = extname(realPath).toLowerCase()
  if (PROGRAMS.has(ext)) return null
  if (sniff.length >= 5 && sniff.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { mime: 'application/pdf', kind: 'pdf' }
  }
  const raster = imageTypeOf(sniff)
  if (raster && raster !== 'image/svg+xml') {
    return { mime: raster, kind: 'image' }
  }
  const byExt = ALLOWED_EXTENSIONS[ext]
  if (!byExt) return null
  // Refuse mismatched magic-byte claims for PDFs and raster images.
  if (byExt.kind === 'pdf') return null
  if (byExt.kind === 'image' && ext !== '.heic') return null
  return byExt
}

/** How large a picture is. A photo says it only after what its camera wrote, so more of a JPEG is read for it. */
function pictureSize(fd: number, sniff: Buffer, mime: string): ImageSize | null {
  const size = imageSizeOf(sniff)
  if (size || mime !== 'image/jpeg') return size
  const head = Buffer.allocUnsafe(JPEG_HEAD_BYTES)
  return imageSizeOf(head.subarray(0, readSync(fd, head, 0, head.length, 0)))
}

const LOCAL_LINK_RE = /(!?)\[([^\]]*)\]\(((?:file:\/\/|\/|~\/)[^)\r\n]+)\)/g
const PATH_ROOT = String.raw`(?:~|\/(?:Users|Volumes|private|tmp|var|opt|home))`
const STANDALONE_PATH_RE = new RegExp(
  String.raw`^([ \t]*)(${PATH_ROOT}(?:\/[\w.@+%~-]+(?: +[\w.@+%-]+)*)+\.[a-zA-Z0-9]{1,8})([ \t]*)$`,
  'gm',
)
const INLINE_EXTS = Object.keys(ALLOWED_EXTENSIONS)
  .map((ext) => ext.slice(1))
  .join('|')
const INLINE_PATH_RE = new RegExp(
  String.raw`(?<![\w.:/@~(-])(${PATH_ROOT}(?:\/[\w.@+%~-]+)+\.(?:${INLINE_EXTS}))(?=[ \t,.;:!?)}\]]|$)`,
  'gi',
)

/**
 * Tracks local desktop files explicitly authorized from visible, non-private chat messages or reports.
 */
export class RemoteFiles {
  readonly #home: string
  readonly #dataRoot: string | null
  readonly #backupsDir: string | null
  readonly #secret: () => Buffer | null
  readonly #untilRestart = randomBytes(32)
  readonly #maxBytes: number
  readonly #fromPhone: () => string | null
  readonly #authorized = new Map<string, AuthorizedFile>()

  /**
   * `secret` is this Mac's own and outlasts a restart, so a file keeps its id and the phone what it has of it. While
   * there is none the ids last until the restart. `fromPhone` is where the files are that the phone brought: it may
   * know of each one again, whatever it is.
   */
  constructor({ home = homedir(), dataRoot = null, backupsDir = null, secret = () => null, maxBytes = MAX_REMOTE_FILE_BYTES, fromPhone = () => null }: {
    home?: string
    dataRoot?: string | null
    backupsDir?: string | null
    secret?: () => Buffer | null
    maxBytes?: number
    fromPhone?: () => string | null
  } = {}) {
    const resolveOptional = (path: string | null): string | null => {
      if (!path) return null
      try { return realpathSync(path) } catch { return path }
    }
    this.#home = resolveOptional(home) ?? home
    this.#dataRoot = resolveOptional(dataRoot)
    this.#backupsDir = resolveOptional(backupsDir)
    this.#secret = secret
    this.#maxBytes = maxBytes
    this.#fromPhone = fromPhone
  }

  /** Looks up a previously minted authorized file by its opaque 16-hex id. */
  get(id: string): AuthorizedFile | null {
    return this.#authorized.get(id) ?? null
  }

  /** Re-checks right before streaming whether a real path is allowed to leave this Mac. */
  isSensitive(realPath: string): boolean {
    if (this.#isFromPhone(realPath)) return false
    return isSensitivePath(realPath, this.#home, this.#dataRoot, this.#backupsDir)
  }

  /** Authorizes one host file path if it passes all safety checks, returning its opaque descriptor or null. */
  authorizePath(rawTarget: string): AuthorizedFile | null {
    const candidate = resolveCandidatePath(rawTarget, this.#home)
    if (!candidate) return null
    let realPath: string
    try {
      realPath = realpathSync(candidate)
    } catch {
      return null
    }
    const isItsOwn = this.#isFromPhone(realPath)
    if (!isItsOwn && isSensitivePath(realPath, this.#home, this.#dataRoot, this.#backupsDir)) return null
    let fd: number | null = null
    try {
      fd = openSync(realPath, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
      const info = fstatSync(fd)
      if (!info.isFile() || info.size <= 0 || info.size > (isItsOwn ? MAX_UPLOAD_BYTES : this.#maxBytes)) return null
      if ((info.mode & 0o111) !== 0) return null
      const sniffLen = Math.min(info.size, 512)
      const sniff = Buffer.allocUnsafe(sniffLen)
      const read = readSync(fd, sniff, 0, sniffLen, 0)
      const detected = detectFileType(realPath, sniff.subarray(0, read)) ?? (isItsOwn ? ANY_TYPE : null)
      if (!detected) return null
      // Another id once the file has changed, or the phone would go on showing what it has.
      const id = createHmac('sha256', this.#secret() ?? this.#untilRestart)
        .update(`${realPath}\0${info.mtimeMs}\0${info.size}`).digest('hex').slice(0, 16)
      const size = detected.kind === 'image' ? pictureSize(fd, sniff.subarray(0, read), detected.mime) : null
      const entry: AuthorizedFile = {
        id,
        name: safeDisplayName(realPath),
        mime: detected.mime,
        bytes: info.size,
        kind: detected.kind,
        ...(size && { width: size.width, height: size.height }),
        realPath,
      }
      this.#authorized.delete(id)
      this.#authorized.set(id, entry)
      if (this.#authorized.size > MAX_AUTHORIZED_ENTRIES) {
        const oldest = this.#authorized.keys().next().value
        if (oldest) this.#authorized.delete(oldest)
      }
      return entry
    } catch {
      return null
    } finally {
      if (fd !== null) {
        try { closeSync(fd) } catch { /* ignore */ }
      }
    }
  }

  /** A file the phone brought, for the phone. Null when it is not here any more, or never came from there. */
  brought(path: string): ChatFile | null {
    try {
      if (!this.#isFromPhone(realpathSync(path))) return null
    } catch {
      return null
    }
    const entry = this.authorizePath(path)
    return entry && shownOf(entry)
  }

  #isFromPhone(realPath: string): boolean {
    const folder = this.#fromPhone()
    if (!folder) return false
    try {
      return realPath.startsWith(`${realpathSync(folder)}${sep}`)
    } catch {
      return false
    }
  }

  /**
   * Replaces authorized local file references inside Markdown prose with opaque `hobkin-file://<id>`
   * URLs and collects their `ChatFile` descriptors. Leaves fenced code blocks untouched so code
   * examples stay intact (and still pass through redaction).
   */
  authorizeInText(raw: string): { text: string; files: ChatFile[] } {
    if (!raw || (!raw.includes('/') && !raw.includes('file://'))) return { text: raw, files: [] }
    const found = new Map<string, ChatFile>()
    const record = (entry: AuthorizedFile): ChatFile => {
      const pub = shownOf(entry)
      found.set(entry.id, pub)
      return pub
    }
    const rewriteProse = (segment: string): string => {
      // 1. Explicit Markdown images and links: ![alt](/path) or [label](file:///path)
      let out = segment.replace(LOCAL_LINK_RE, (full, bang: string, label: string, target: string) => {
        const entry = this.authorizePath(target)
        if (!entry) return full
        const file = record(entry)
        const cleanLabel = label.trim() && !label.includes('/') ? label : file.name
        const prefix = bang === '!' && file.kind === 'image' ? '!' : ''
        return `${prefix}[${cleanLabel}](hobkin-file://${file.id})`
      })
      // 2. Standalone file path on its own line (e.g. generated PDFs or Nano Banana images)
      out = out.replace(STANDALONE_PATH_RE, (full, lead: string, target: string, trail: string) => {
        const entry = this.authorizePath(target)
        if (!entry) return full
        const file = record(entry)
        const prefix = file.kind === 'image' ? '!' : ''
        return `${lead}${prefix}[${file.name}](hobkin-file://${file.id})${trail}`
      })
      // 3. Inline file paths with safe attachment extensions outside existing links
      out = out.replace(INLINE_PATH_RE, (full, target: string) => {
        const entry = this.authorizePath(target)
        if (!entry) return full
        const file = record(entry)
        return `[${file.name}](hobkin-file://${file.id})`
      })
      return out
    }

    // Walk line-by-line to avoid rewriting inside fenced code blocks (``` or ~~~).
    const lines = raw.split('\n')
    const result: string[] = []
    let proseBuf: string[] = []
    let fence: string | null = null
    const flushProse = () => {
      if (!proseBuf.length) return
      result.push(rewriteProse(proseBuf.join('\n')))
      proseBuf = []
    }
    for (const line of lines) {
      const trimmed = line.trimStart()
      if (fence) {
        result.push(line)
        if (trimmed.startsWith(fence)) fence = null
      } else if (trimmed.startsWith('```') || trimmed.startsWith('~~~')) {
        flushProse()
        fence = trimmed.slice(0, 3)
        result.push(line)
      } else {
        proseBuf.push(line)
      }
    }
    flushProse()
    return { text: result.join('\n'), files: [...found.values()] }
  }
}

export interface FileTransfersOptions {
  lease: string
  signal: AbortSignal
  files: RemoteFiles
  send: (control: Record<string, unknown>) => void
  now?: () => number
  later?: (ms: number, run: () => void) => () => void
}

interface ActiveTransfer {
  readonly transferId: string
  readonly fileId: string
  readonly name: string
  readonly mime: string
  readonly isCopy: boolean
  readonly total: number
  readonly sha256: string
  readonly data: Buffer
  sent: number
  acked: number
}

type FileRead = { readonly data: Buffer } | { readonly error: 'denied' | 'not_found' | 'too_large' }

/** The file as it is now, which may not be what it was when a message named it. */
async function readAuthorized(file: AuthorizedFile, isSensitive: (realPath: string) => boolean): Promise<FileRead> {
  let currentRealPath: string
  try {
    currentRealPath = realpathSync(file.realPath)
  } catch {
    return { error: 'not_found' }
  }
  if (currentRealPath !== file.realPath || isSensitive(currentRealPath)) {
    return { error: 'denied' }
  }
  try {
    const handle = await open(file.realPath, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
    try {
      const info = await handle.stat()
      if (!info.isFile() || (info.mode & 0o111) !== 0) return { error: 'denied' }
      if (info.size > MAX_REMOTE_FILE_BYTES) return { error: 'too_large' }
      const data = await handle.readFile()
      if (!data.length) return { error: 'not_found' }
      return data.length > MAX_REMOTE_FILE_BYTES ? { error: 'too_large' } : { data }
    } finally {
      await handle.close()
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code
    if (code === 'ELOOP' || code === 'EACCES' || code === 'EPERM') return { error: 'denied' }
    return { error: 'not_found' }
  }
}

function defaultLater(ms: number, run: () => void): () => void {
  const timer = setTimeout(run, ms)
  timer.unref()
  return () => clearTimeout(timer)
}

/**
 * Streams authorized files to one paired phone session in paced 8 KiB chunks with sliding-window
 * flow control (`file_ack`), cancellation (`file_cancel`), and lease abort cleanup.
 */
export class RemoteFileTransfers {
  readonly #options: FileTransfersOptions
  readonly #now: () => number
  readonly #active = new Map<string, ActiveTransfer>()
  readonly #loading = new Set<string>()
  readonly #timers = new Set<() => void>()
  #times: number[] = []
  #wake: { at: number; cancel: () => void } | null = null
  #isOver = false

  constructor(options: FileTransfersOptions) {
    this.#options = options
    this.#now = options.now ?? (() => performance.now())
    options.signal.addEventListener('abort', () => this.#end(), { once: true })
    if (options.signal.aborted) this.#end()
  }

  /** Sends a file, or with a width a copy of a large picture that is no wider than that. */
  request(transferId: string, fileId: string, width?: number): void {
    if (this.#isOver || this.#active.has(transferId) || this.#loading.has(transferId)) return
    const authorized = this.#options.files.get(fileId)
    if (!authorized) {
      this.#sendError(transferId, fileId, 'denied')
      return
    }
    if (this.#active.size + this.#loading.size >= MAX_ACTIVE_TRANSFERS) {
      this.#sendError(transferId, fileId, 'unavailable')
      return
    }
    this.#loading.add(transferId)
    void this.#loadAndStart(transferId, authorized, width)
  }

  ack(transferId: string, index: number): void {
    const transfer = this.#active.get(transferId)
    if (!transfer || this.#isOver) return
    transfer.acked = Math.max(transfer.acked, Math.min(index + 1, transfer.sent))
    if (transfer.acked >= transfer.total) {
      this.#active.delete(transferId)
    }
    this.#pump()
  }

  cancel(transferId: string): void {
    this.#loading.delete(transferId)
    this.#active.delete(transferId)
    this.#pump()
  }

  async #loadAndStart(transferId: string, authorized: AuthorizedFile, width: number | undefined): Promise<void> {
    const file = await readAuthorized(authorized, (realPath) => this.#options.files.isSensitive(realPath))
    const copy = 'data' in file && width && authorized.kind === 'image' ? await screenCopy(file.data, width) : null
    // Whatever came of it, its place is free for the next one. It is gone already when the phone gave the file up, or left.
    if (!this.#loading.delete(transferId)) return
    if ('error' in file) {
      this.#sendError(transferId, authorized.id, file.error)
      return
    }
    const data = copy ?? file.data
    this.#active.set(transferId, {
      transferId,
      fileId: authorized.id,
      name: authorized.name,
      mime: copy ? 'image/webp' : authorized.mime,
      isCopy: !!copy,
      total: Math.ceil(data.length / FILE_CHUNK_BYTES),
      sha256: createHash('sha256').update(data).digest('hex'),
      data,
      sent: 0,
      acked: 0,
    })
    this.#pump()
  }

  #sendError(transferId: string, fileId: string, errorCode: string): void {
    if (this.#isOver) return
    try {
      this.#options.send({
        type: 'file_error',
        lease_id: this.#options.lease,
        transfer_id: transferId,
        file_id: fileId,
        error_code: errorCode,
      })
    } catch {
      this.#end()
    }
  }

  #pump(): void {
    while (!this.#isOver) {
      const transfer = this.#nextReady()
      if (!transfer) return
      const now = this.#now()
      const slot = this.#times.length < CHUNKS_PER_SECOND ? now : this.#times[0]! + 1_000
      if (slot > now) {
        this.#wakeAt(slot)
        return
      }
      this.#times.push(now)
      if (this.#times.length > CHUNKS_PER_SECOND) this.#times.shift()
      const index = transfer.sent
      const start = index * FILE_CHUNK_BYTES
      const end = Math.min(start + FILE_CHUNK_BYTES, transfer.data.length)
      const chunk = transfer.data.subarray(start, end)
      transfer.sent += 1
      try {
        this.#options.send({
          type: 'file_chunk',
          lease_id: this.#options.lease,
          transfer_id: transfer.transferId,
          file_id: transfer.fileId,
          index,
          total: transfer.total,
          mime: transfer.mime,
          name: transfer.name,
          bytes: transfer.data.length,
          data_b64: chunk.toString('base64'),
          ...(transfer.isCopy ? { copy: true } : {}),
          ...(index === transfer.total - 1 ? { sha256: transfer.sha256 } : {}),
        })
      } catch {
        this.#end()
        return
      }
    }
  }

  /** The one with the least left to send, so a small picture does not wait for a long file. */
  #nextReady(): ActiveTransfer | null {
    let next: ActiveTransfer | null = null
    for (const transfer of this.#active.values()) {
      if (transfer.sent === transfer.total || transfer.sent - transfer.acked >= IN_FLIGHT_CHUNKS) continue
      if (!next || transfer.total - transfer.sent < next.total - next.sent) next = transfer
    }
    return next
  }

  #wakeAt(at: number): void {
    if (this.#wake && this.#wake.at <= at) return
    this.#wake?.cancel()
    const cancel = this.#later(Math.max(0, at - this.#now()), () => {
      this.#wake = null
      this.#pump()
    })
    this.#wake = { at, cancel }
  }

  #later(ms: number, run: () => void): () => void {
    const later = this.#options.later ?? defaultLater
    const cancel = later(ms, () => {
      this.#timers.delete(cancel)
      run()
    })
    this.#timers.add(cancel)
    return () => {
      this.#timers.delete(cancel)
      cancel()
    }
  }

  #end(): void {
    this.#isOver = true
    this.#active.clear()
    this.#loading.clear()
    for (const cancel of this.#timers) cancel()
    this.#timers.clear()
    this.#wake = null
  }
}
