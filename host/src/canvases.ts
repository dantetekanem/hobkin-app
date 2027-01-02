import { randomBytes, timingSafeEqual } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, watch, type FSWatcher } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { CanvasEntry } from 'hobkin/src/cli/canvas.mjs'
import { CANVAS_CLOSED, canvasUrl, MAIN_CANVAS, type CanvasContent, type CanvasSaved, type CanvasState } from '#shared/protocol/canvas.ts'
import { canvasRuntime, withRuntime, type CanvasRuntime } from './canvas-runtime/inject.ts'
import { Unavailable, type HostHandlers } from './commands.ts'
import { parseRequestUrl } from './server.ts'

/** The parts of Hobkin's canvas store the host calls. The runtime's module fits; a test passes a copy over a folder. */
export interface CanvasStore {
  readCanvases(root: string): Record<string, CanvasEntry>
  showPage(root: string, owner: string, page: { url: string; title?: string | null }): CanvasEntry
  drawCanvas(root: string, owner: string, drawing: { html: string; title?: string | null }): CanvasEntry
  closeCanvas(root: string, owner: string): CanvasEntry
  readCanvas(root: string, owner: string): { state: CanvasEntry; file: string | null }
  saveCanvas(root: string, owner: string, options?: { path?: string; downloads?: string; home?: string }): { path: string }
  drawingFile(root: string, owner: string): string
}

export interface CanvasesOptions {
  store: CanvasStore
  /** Hobkin's home folder. Throws with the reason while Hobkin is not open. */
  root: () => string
  /** The host server's port. */
  port: () => number
  /** What the window would be told changed. */
  onChange: () => void
  home?: string
  downloads?: string
  /**
   * The kit and the runtime every drawing is served with (040-canvas-board): by default the files beside the host's
   * code, read once. A test passes its own. When this throws, drawings are served as they are.
   */
  runtime?: () => CanvasRuntime
}

interface Published {
  main: CanvasState
  others: Record<string, CanvasState>
}

const DEBOUNCE_MS = 60
const KEYED_PATH = /^\/canvas\/([0-9a-f]{32})$/
const KEYED_PAGE_PATH = /^\/canvas-page\/([0-9a-f]{32})$/
const KEYED_FILE_PATH = /^\/canvas-file\/([0-9a-f]{32})(?:\/(.*))?$/
const INTERACTIVE_PAGE_CSP = "sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' data: blob:; img-src 'self' data: blob:; worker-src 'none'; connect-src 'none'; form-action 'none'; frame-ancestors 'none'"
const LOCAL_HTML_CSP = "default-src 'self' 'unsafe-inline' data: blob:; img-src 'self' data: blob:; media-src 'self' data: blob:; worker-src 'none'; connect-src 'self'; form-action 'none'; frame-ancestors 'none'"
const LOCAL_SINGLE_HTML_CSP = "sandbox allow-scripts allow-forms; default-src 'self' 'unsafe-inline' data: blob:; img-src 'self' data: blob:; media-src 'self' data: blob:; worker-src 'none'; connect-src 'none'; form-action 'none'; frame-ancestors 'none'"
const LOCAL_STATIC_CSP = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'; media-src 'self'; frame-ancestors 'none'"
const MAX_LOCAL_FILE_BYTES = 100 * 1024 * 1024

const SENSITIVE_DIR_SEGMENTS = new Set(['.hobkin', '.ssh', '.gnupg', '.aws', '.kube', 'remote-auth.v1', 'dev.hobkin.remote-voice.noindex'])
const SENSITIVE_SEGMENT_PATTERNS: readonly RegExp[] = [
  /^\.env(?:\..+)?$/i,
  /\.key$/i,
  /\.pem$/i,
  /^(?:host|voice|remote|auth)\.json$/i,
  /credentials/i,
  /^remote-auth\./i,
]

function validLoopbackHost(request: IncomingMessage, fallbackPort: number): boolean {
  const host = request.headers?.host
  if (!host) return false
  const port = request.socket?.localPort ?? fallbackPort
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`
}

function hasHiddenSegment(relPath: string): boolean {
  return relPath.split('/').filter(Boolean).some((segment) => segment.startsWith('.'))
}

function resolveRealOrLiteral(path: string): string {
  try { return realpathSync(path) } catch { return path }
}

function insideRootCaseFold(rootDir: string, candidate: string): boolean {
  const normRoot = process.platform === 'darwin' ? rootDir.toLowerCase() : rootDir
  const normCandidate = process.platform === 'darwin' ? candidate.toLowerCase() : candidate
  return insideRoot(normRoot, normCandidate)
}

/**
 * Denylist of sensitive directories and secret-bearing files/ancestors that must never be served through Canvas,
 * evaluated against the canonical resolved `realPath`.
 */
export function isSensitiveLocalPath(realPath: string, homeDir: string = homedir()): boolean {
  const homes = new Set([resolveRealOrLiteral(homeDir), resolveRealOrLiteral(homedir())])
  for (const home of homes) {
    for (const rel of [
      ['.hobkin'],
      ['.ssh'],
      ['.gnupg'],
      ['.aws'],
      ['.kube'],
      ['Library', 'Keychains'],
      ['Library', 'Application Support', 'dev.hobkin.remote-voice.noindex'],
    ]) {
      const blocked = resolveRealOrLiteral(join(home, ...rel))
      if (insideRootCaseFold(blocked, realPath)) return true
    }
  }
  const segments = realPath.split(sep).filter(Boolean)
  for (const segment of segments) {
    if (SENSITIVE_DIR_SEGMENTS.has(segment.toLowerCase())) return true
    if (SENSITIVE_SEGMENT_PATTERNS.some((pattern) => pattern.test(segment))) return true
  }
  return false
}

const LOCAL_MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.htm': 'text/html; charset=utf-8',
  '.xhtml': 'application/xhtml+xml; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xml': 'application/xml; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function resolveLocalInputPath(raw: string, homeDir: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw Error('File path is empty.')
  if (trimmed.includes('\0')) throw Error('Invalid file path.')
  let target: string
  if (/^file:\/\//i.test(trimmed)) {
    try {
      target = fileURLToPath(new URL(trimmed))
    } catch {
      throw Error(`Invalid file URL: ${trimmed}`)
    }
  } else if (trimmed === '~') {
    target = homeDir
  } else if (trimmed.startsWith('~/')) {
    target = join(homeDir, trimmed.slice(2))
  } else {
    target = trimmed
  }
  if (!isAbsolute(target)) throw Error('Give an absolute file path (or start with ~/ or file://).')
  try {
    return realpathSync(target)
  } catch {
    throw Error(`Local file not found: ${target}`)
  }
}

function broadUserDirs(homeDir: string, downloads?: string): Set<string> {
  const realHome = resolveRealOrLiteral(homeDir)
  const realDownloads = resolveRealOrLiteral(downloads ?? join(homeDir, 'Downloads'))
  const sysTmp = tmpdir()
  return new Set([
    realHome,
    realDownloads,
    resolveRealOrLiteral(join(homeDir, 'Desktop')),
    resolveRealOrLiteral(join(homeDir, 'Documents')),
    '/tmp',
    '/private/tmp',
    resolveRealOrLiteral('/tmp'),
    sysTmp,
    resolveRealOrLiteral(sysTmp),
  ])
}

function insideRoot(rootDir: string, candidate: string): boolean {
  return candidate === rootDir || candidate.startsWith(rootDir.endsWith(sep) ? rootDir : `${rootDir}${sep}`)
}

function renderDirectoryHtml(dirPath: string, key: string, relDir: string, homeDir: string): Buffer {
  const entries = readdirSync(dirPath, { withFileTypes: true })
    .filter((entry) => !entry.name.startsWith('.') && !isSensitiveLocalPath(resolveRealOrLiteral(join(dirPath, entry.name)), homeDir))
    .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
  const prefix = relDir ? `${relDir.replace(/\/+$/, '')}/` : ''
  const rows = entries.map((entry) => {
    const suffix = entry.isDirectory() ? '/' : ''
    const href = `/canvas-file/${key}/${prefix.split('/').filter(Boolean).map(encodeURIComponent).join('/')}${prefix ? '/' : ''}${encodeURIComponent(entry.name)}${suffix}`
    return `<li><a href="${href}">${escapeHtml(entry.name)}${suffix}</a></li>`
  })
  const parentLink = relDir
    ? `<p><a href="/canvas-file/${key}/${relDir.split('/').filter(Boolean).slice(0, -1).map(encodeURIComponent).join('/')}${relDir.includes('/') ? '/' : ''}">← Parent folder</a></p>`
    : ''
  const html = [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">',
    `<title>${escapeHtml(basename(dirPath) || dirPath)}</title>`,
    '<style>body{font-family:-apple-system,BlinkMacSystemFont,sans-serif;max-width:780px;margin:24px auto;padding:0 20px;line-height:1.6}ul{padding-left:20px}a{color:#2563eb;text-decoration:none}a:hover{text-decoration:underline}</style>',
    `</head><body><h1>${escapeHtml(dirPath)}</h1>${parentLink}<ul>${rows.join('')}</ul></body></html>`,
  ].join('\n')
  return Buffer.from(html, 'utf8')
}

interface LocalFileEntry {
  owner: string
  kind: 'file' | 'dir'
  filePath?: string
  fileName?: string
  rootDir: string
  allowSiblings: boolean
}

function wrapHtmlDocument(rawHtml: string, title?: string): string {
  const trimmed = rawHtml.trim()
  if (/^\s*<!doctype\s+html/i.test(trimmed) || /<html[\s>]/i.test(trimmed)) return trimmed
  const safeTitle = (title?.trim() || 'Hobkin Page').replace(/[<>&"]/g, '')
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1">',
    '  <meta name="color-scheme" content="dark light">',
    `  <title>${safeTitle}</title>`,
    '  <style>body{margin:0;padding:20px;font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:#111318;color:#f3f4f6;}</style>',
    '</head>',
    '<body>',
    trimmed,
    '</body>',
    '</html>',
  ].join('\n')
}

/**
 * Every Hobkin's canvas as the window sees it (`035-canvas-drawings`). Hobkin's store on disk is the truth, and
 * the `hobkin canvas` command writes it from other processes, so this follows the folder and tells the window
 * when what it would show has changed. It also serves each drawing at its keyed address.
 */
export class Canvases {
  private readonly options: CanvasesOptions
  private published: Published
  private publishedJson: string
  private lastStateStamp: string | null = null
  private watcher: FSWatcher | null = null
  /** The folder the watcher follows, and the one it followed when the store was last read. */
  private attached: string | null = null
  private readFollowing: string | null = null
  private timer: NodeJS.Timeout | null = null
  private watching = false
  private readonly interactivePages = new Map<string, { owner: string; body: Buffer }>()
  private readonly localFiles = new Map<string, LocalFileEntry>()

  constructor(options: CanvasesOptions) {
    this.options = options
    this.published = this.compute()
    this.publishedJson = JSON.stringify(this.published)
    this.lastStateStamp = this.stateStamp()
  }

  /** The main Hobkin's canvas, as last published. */
  get main(): CanvasState {
    return this.published.main
  }

  /** Every other Hobkin's canvas by its id, as last published. */
  others(): Record<string, CanvasState> {
    return this.published.others
  }

  /** One owner's canvas now, read from the store. */
  state(owner: string): CanvasState {
    return this.stateOf(this.entries()[owner])
  }

  show(owner: string, address: string, title?: string): CanvasState {
    this.clearInteractivePageForOwner(owner)
    return this.change((root) => this.options.store.showPage(root, owner, { url: canvasUrl(address).href, title: title?.trim() || null }))
  }

  /**
   * Serves raw HTML on a keyed host URL and opens it as a standard interactive browser page (`kind: 'page'`)
   * so native BrowserPane & `browser_run` have full DOM/click/type control instead of a sandboxed drawing iframe.
   */
  showHtml(owner: string, html: string, title?: string): CanvasState {
    this.clearInteractivePageForOwner(owner)
    const key = randomBytes(16).toString('hex')
    const documentHtml = wrapHtmlDocument(html, title)
    this.interactivePages.set(key, { owner, body: Buffer.from(documentHtml, 'utf8') })
    const url = `http://127.0.0.1:${this.options.port()}/canvas-page/${key}`
    return this.change((root) => this.options.store.showPage(root, owner, { url, title: title?.trim() || null }))
  }

  /**
   * Promotes an open sandboxed `drawing` canvas to a real interactive browser page (`kind: 'page'`)
   * serving its exact HTML so `browser_run` can read, click, and interact with its controls.
   */
  promoteDrawing(owner: string): CanvasState | null {
    const root = this.options.root()
    const entry = this.options.store.readCanvases(root)[owner]
    if (!entry?.open || entry.kind !== 'drawing') return null
    const html = readFileSync(this.options.store.drawingFile(root, owner), 'utf8')
    return this.showHtml(owner, html, entry.title ?? undefined)
  }

  /**
   * Serves a local file (PDF, image, HTML with sibling assets, text, media) or directory listing
   * on a keyed loopback URL so Canvas can view local files without exposing `file://` to remote pages.
   */
  showFile(owner: string, rawPath: string, title?: string): CanvasState {
    this.clearInteractivePageForOwner(owner)
    const homeDir = this.options.home ?? homedir()
    const realPath = resolveLocalInputPath(rawPath, homeDir)
    if (isSensitiveLocalPath(realPath, homeDir)) {
      throw Error('That local path cannot be opened in Canvas.')
    }
    const stat = statSync(realPath)
    const key = randomBytes(16).toString('hex')
    if (stat.isDirectory()) {
      this.localFiles.set(key, {
        owner,
        kind: 'dir',
        rootDir: realPath,
        allowSiblings: true,
      })
      const url = `http://127.0.0.1:${this.options.port()}/canvas-file/${key}/`
      return this.change((root) => this.options.store.showPage(root, owner, { url, title: title?.trim() || basename(realPath) || realPath }))
    }
    if (!stat.isFile()) throw Error(`Not a regular file or folder: ${realPath}`)
    if (stat.size > MAX_LOCAL_FILE_BYTES) throw Error('Local file exceeds the 100 MiB viewer limit.')
    const fileName = basename(realPath)
    const isHtml = /\.(?:html?|xhtml)$/i.test(fileName)
    const parentDir = dirname(realPath)
    const broadDirs = broadUserDirs(homeDir, this.options.downloads)
    // Opening an HTML file directly in a broad user or temp folder must not expose every sibling file there.
    const allowSiblings = isHtml && !broadDirs.has(parentDir)
    this.localFiles.set(key, {
      owner,
      kind: 'file',
      filePath: realPath,
      fileName,
      rootDir: parentDir,
      allowSiblings,
    })
    const url = `http://127.0.0.1:${this.options.port()}/canvas-file/${key}/${encodeURIComponent(fileName)}`
    return this.change((root) => this.options.store.showPage(root, owner, { url, title: title?.trim() || fileName }))
  }

  draw(owner: string, html: string, title?: string): CanvasState {
    this.clearInteractivePageForOwner(owner)
    return this.change((root) => this.options.store.drawCanvas(root, owner, { html, title: title?.trim() || null }))
  }

  close(owner: string): CanvasState {
    this.clearInteractivePageForOwner(owner)
    return this.change((root) => this.options.store.closeCanvas(root, owner))
  }

  private clearInteractivePageForOwner(owner: string): void {
    for (const [key, entry] of this.interactivePages) {
      if (entry.owner === owner) this.interactivePages.delete(key)
    }
    for (const [key, entry] of this.localFiles) {
      if (entry.owner === owner) this.localFiles.delete(key)
    }
  }

  read(owner: string): CanvasContent {
    const { state, file } = this.refused((root) => this.options.store.readCanvas(root, owner))
    return { state: this.stateOf(state), file }
  }

  save(owner: string, path?: string): CanvasSaved {
    const { home, downloads } = this.options
    return this.refused((root) =>
      this.options.store.saveCanvas(root, owner, {
        ...(path ? { path } : {}),
        ...(downloads ? { downloads } : {}),
        ...(home ? { home } : {}),
      }),
    )
  }

  /** Reads the store again and tells the window when what it shows changed. The host may call this any time. */
  refresh({ notify = true }: { notify?: boolean } = {}): boolean {
    if (this.watching) this.attach()
    const stamp = this.stateStamp()
    if (stamp !== null && stamp === this.lastStateStamp && this.readFollowing === this.attached) return false
    const next = this.compute()
    this.readFollowing = this.attached
    this.lastStateStamp = this.stateStamp()
    const nextJson = JSON.stringify(next)
    if (nextJson === this.publishedJson) return false
    // The runtime and CLI also close pages on disk, bypassing close(). Revoke
    // their in-memory file and HTML grants as part of the same publication.
    const urlOf = (owner: string) => (owner === MAIN_CANVAS ? next.main : next.others[owner])?.url
    const base = `http://127.0.0.1:${this.options.port()}`
    for (const [key, { owner }] of this.interactivePages) {
      if (urlOf(owner) !== `${base}/canvas-page/${key}`) this.interactivePages.delete(key)
    }
    for (const [key, { owner }] of this.localFiles) {
      if (!urlOf(owner)?.startsWith(`${base}/canvas-file/${key}/`)) this.localFiles.delete(key)
    }
    this.published = next
    this.publishedJson = nextJson
    if (notify) this.options.onChange()
    return true
  }

  private stateStamp(): string | null {
    const folder = this.folder()
    if (!folder) return null
    const stat = lstatSync(join(folder, 'state.json'), { bigint: true, throwIfNoEntry: false })
    if (!stat) return null
    return `${folder}:${this.options.port()}:${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`
  }

  /**
   * The host's timer. While the watcher follows the open home's canvas folder, every change there reaches it, so
   * there is nothing to read. Otherwise (Hobkin not open yet, another home, a watch that failed) it reads the store.
   */
  poll(): void {
    const followed = this.watching && this.watcher !== null && this.attached === this.folder()
    if (followed && this.readFollowing === this.attached) return
    this.refresh()
  }

  /** Follows the canvas folder, so a change made by the shell command reaches the window. Never throws. */
  watch(): void {
    this.watching = true
    this.attach()
  }

  stop(): void {
    this.watching = false
    if (this.timer) clearTimeout(this.timer)
    this.timer = null
    this.watcher?.close()
    this.watcher = null
    this.attached = null
  }

  /**
   * Answers `GET /canvas/<key>` for a key that belongs to a drawing now. Returns false and writes nothing for
   * anything else, so the server's own 404 stands. The file is found through the store, never from the request.
   * The drawing goes out with the kit and the runtime put in after its doctype, still in its own sandbox.
   */
  serve(request: IncomingMessage, response: ServerResponse): boolean {
    if (request.method !== 'GET') return false
    const parsedUrl = parseRequestUrl(request.url)
    if (!parsedUrl) {
      response.writeHead(400).end()
      return true
    }
    const { pathname } = parsedUrl
    const fileMatch = KEYED_FILE_PATH.exec(pathname)
    if (fileMatch) {
      if (!validLoopbackHost(request, this.options.port())) {
        response.writeHead(403).end()
        return true
      }
      const fileKey = fileMatch[1]!
      const rawTail = fileMatch[2] ?? ''
      let matched: LocalFileEntry | null = null
      for (const [storedKey, entry] of this.localFiles) {
        if (sameKey(storedKey, fileKey)) {
          matched = entry
          break
        }
      }
      if (!matched) return false
      try {
        const homeDir = this.options.home ?? homedir()
        const decodedTail = rawTail.split('/').filter(Boolean).map(decodeURIComponent).join('/')
        let targetPath: string
        if (matched.kind === 'file' && (!decodedTail || decodedTail === matched.fileName)) {
          targetPath = realpathSync(matched.filePath!)
        } else if (matched.allowSiblings) {
          if (hasHiddenSegment(decodedTail)) return false
          const candidate = resolve(matched.rootDir, decodedTail)
          const realCandidate = realpathSync(candidate)
          if (!insideRoot(matched.rootDir, realCandidate)) return false
          const relReal = realCandidate.slice(matched.rootDir.length).replace(/^\/+/, '')
          if (hasHiddenSegment(relReal)) return false
          targetPath = realCandidate
        } else {
          return false
        }
        if (isSensitiveLocalPath(targetPath, homeDir)) return false
        const stat = statSync(targetPath)
        if (stat.isDirectory()) {
          if (matched.kind !== 'dir') return false
          const listing = renderDirectoryHtml(targetPath, fileKey, decodedTail, homeDir)
          response.writeHead(200, {
            'content-type': 'text/html; charset=utf-8',
            'content-length': listing.length,
            'cache-control': 'no-store',
            'x-content-type-options': 'nosniff',
            'referrer-policy': 'no-referrer',
            'x-frame-options': 'DENY',
            'content-security-policy': LOCAL_HTML_CSP,
          })
          response.end(listing)
          return true
        }
        if (!stat.isFile() || stat.size > MAX_LOCAL_FILE_BYTES) return false
        const body = readFileSync(targetPath)
        const ext = extname(targetPath).toLowerCase()
        const mime = LOCAL_MIME[ext] ?? 'application/octet-stream'
        const isHtml = ext === '.html' || ext === '.htm' || ext === '.xhtml'
        const broadDirs = broadUserDirs(homeDir, this.options.downloads)
        const inBroadDir = broadDirs.has(matched.rootDir) || broadDirs.has(dirname(targetPath))
        const csp = isHtml ? (matched.allowSiblings && !inBroadDir ? LOCAL_HTML_CSP : LOCAL_SINGLE_HTML_CSP) : LOCAL_STATIC_CSP
        response.writeHead(200, {
          'content-type': mime,
          'content-length': body.length,
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'x-frame-options': 'DENY',
          'content-security-policy': csp,
        })
        response.end(body)
        return true
      } catch {
        return false
      }
    }
    const pageKey = KEYED_PAGE_PATH.exec(pathname)?.[1]
    if (pageKey) {
      if (!validLoopbackHost(request, this.options.port())) {
        response.writeHead(403).end()
        return true
      }
      let matched: Buffer | null = null
      for (const [storedKey, entry] of this.interactivePages) {
        if (sameKey(storedKey, pageKey)) {
          matched = entry.body
          break
        }
      }
      if (!matched) return false
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': matched.length,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'x-frame-options': 'DENY',
        'content-security-policy': INTERACTIVE_PAGE_CSP,
      })
      response.end(matched)
      return true
    }
    const key = KEYED_PATH.exec(pathname)?.[1]
    if (!key) return false
    if (!validLoopbackHost(request, this.options.port())) {
      response.writeHead(403).end()
      return true
    }
    try {
      const root = this.options.root()
      const entries = Object.entries(this.options.store.readCanvases(root))
      const owner = entries.find(([, entry]) => entry.open && entry.kind === 'drawing' && sameKey(entry.key, key))?.[0]
      if (!owner) return false
      const drawing = readFileSync(this.options.store.drawingFile(root, owner))
      const body = this.asServed(drawing)
      const port = request.socket?.localPort ?? this.options.port()
      const drawingCsp = `sandbox allow-scripts allow-forms allow-modals; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src http://127.0.0.1:${port}/canvas/${key}; form-action 'none'`
      response.writeHead(200, {
        'content-type': 'text/html; charset=utf-8',
        'content-length': body.length,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'content-security-policy': drawingCsp,
        // The drawing runs with no origin of its own, and fetches its next revision from here to change in place.
        'access-control-allow-origin': '*',
      })
      response.end(body)
      return true
    } catch {
      return false
    }
  }

  /** A drawing as its frame gets it: with the kit and the runtime, or exactly as written when their files cannot be read. */
  private asServed(drawing: Buffer): Buffer {
    const readRuntime = this.options.runtime ?? canvasRuntime
    try {
      return withRuntime(drawing, readRuntime())
    } catch {
      return drawing
    }
  }

  /** The open home's canvas folder, or null while Hobkin is not open. */
  private folder(): string | null {
    try {
      return join(this.options.root(), 'canvas')
    } catch {
      return null
    }
  }

  /** Follows the open home's canvas folder, and lets go of one that is no longer it. */
  private attach(): void {
    const folder = this.folder()
    if (this.watcher && this.attached === folder) return
    this.watcher?.close()
    this.watcher = null
    this.attached = null
    if (!folder) return
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      this.watcher = watch(folder, () => this.soon())
      this.attached = folder
      this.watcher.on('error', () => {
        this.watcher?.close()
        this.watcher = null
      })
    } catch {
      this.watcher = null
    }
  }

  private soon(): void {
    if (this.timer) clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      this.timer = null
      try {
        this.refresh()
      } catch {
        // The host's own tick calls refresh again.
      }
    }, DEBOUNCE_MS)
  }

  private change(write: (root: string) => CanvasEntry): CanvasState {
    const entry = this.refused(write)
    this.refresh()
    return this.stateOf(entry)
  }

  private refused<T>(run: (root: string) => T): T {
    try {
      return run(this.options.root())
    } catch (error) {
      throw new Unavailable(error instanceof Error ? error.message : String(error))
    }
  }

  private entries(): Record<string, CanvasEntry> {
    try {
      return this.options.store.readCanvases(this.options.root())
    } catch {
      return {}
    }
  }

  private compute(): Published {
    const { [MAIN_CANVAS]: main, ...rest } = this.entries()
    return {
      main: this.stateOf(main),
      others: Object.fromEntries(Object.entries(rest).map(([owner, entry]) => [owner, this.stateOf(entry)])),
    }
  }

  private stateOf(entry: CanvasEntry | undefined): CanvasState {
    // A background browser can open and end between two paints. Its dispatcher
    // needs the closed revision to retire it even if it never saw the open page.
    if (!entry?.open) return entry?.kind === 'page' ? { ...CANVAS_CLOSED, revision: entry.revision } : CANVAS_CLOSED
    const title = entry.title?.trim() || null
    if (entry.kind === 'drawing') {
      if (!entry.key) return CANVAS_CLOSED
      const url = `http://127.0.0.1:${this.options.port()}/canvas/${entry.key}?r=${entry.revision}`
      return { open: true, url, title, kind: 'drawing', revision: entry.revision }
    }
    try {
      return { open: true, url: canvasUrl(entry.url ?? '').href, title, kind: 'page', revision: entry.revision }
    } catch {
      return CANVAS_CLOSED
    }
  }
}

function sameKey(have: string | null, given: string): boolean {
  if (!have) return false
  const a = Buffer.from(have)
  const b = Buffer.from(given)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** The five canvas commands, for the host's handlers. An owner left out is the main Hobkin's. */
export function canvasHandlers(canvases: Canvases): Pick<HostHandlers, 'canvas.show' | 'canvas.draw' | 'canvas.read' | 'canvas.save' | 'canvas.close'> {
  return {
    'canvas.show': ({ url, title, hobkin }) => canvases.show(hobkin ?? MAIN_CANVAS, url, title),
    'canvas.draw': ({ html, title, hobkin }) => canvases.draw(hobkin ?? MAIN_CANVAS, html, title),
    'canvas.read': ({ hobkin }) => canvases.read(hobkin ?? MAIN_CANVAS),
    'canvas.save': ({ path, hobkin }) => canvases.save(hobkin ?? MAIN_CANVAS, path),
    'canvas.close': ({ hobkin }) => canvases.close(hobkin ?? MAIN_CANVAS),
  }
}
