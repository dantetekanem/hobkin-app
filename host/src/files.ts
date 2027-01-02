import { createHash } from 'node:crypto'
import { constants, type BigIntStats } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, extname, isAbsolute, join } from 'node:path'
import type { FileContent, FileRead, ImageType } from '#shared/protocol/files.ts'
import { Unavailable } from './unavailable.ts'
import { imageTypeOf } from './image-type.ts'

/**
 * Reading a file the user clicked, for the viewer (_specs/027-links-and-files). A small text file or an image, and
 * only a regular file: a folder, a device, a pipe or a link to one is refused. A symlink is followed and the answer
 * names the file it led to.
 */

/** The most a text file may weigh to be shown. */
export const MAX_FILE_BYTES = 2 * 1024 * 1024

/**
 * The most an image may weigh to be drawn. A full-screen screenshot of a 5K or 6K Retina display is a 5 to 15 MB PNG
 * and fits; the answer then stays under 27 MB of base64 on the window's local socket, which it crosses at once.
 */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024

/** How far into a file a zero byte settles that it is not text, and how much of it tells an image. */
const SNIFF_BYTES = 8000

const MARKDOWN = new Set(['.md', '.markdown', '.mdx'])
const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true })

/** Programs and bundles: opening one in its default app would run it, so they never open from a link. */
const PROGRAMS = new Set(['.app', '.command', '.tool', '.terminal', '.workflow', '.action', '.scpt', '.scptd', '.pkg', '.mpkg', '.dmg', '.jar', '.webloc', '.url', '.inetloc', '.fileloc', '.shortcut', '.service', '.prefpane', '.saver', '.kext', '.sh', '.bash', '.zsh', '.csh', '.pl', '.py', '.rb'])

export interface FileOptions {
  /** What `~/` stands for. */
  home?: string
  maxBytes?: number
  maxImageBytes?: number
}

/** `~/x` as a path under the home. Only a full path or `~/` is taken. */
function expand(path: string, home: string): string {
  if (path.startsWith('~/')) return join(home, path.slice(2))
  if (isAbsolute(path)) return path
  throw new Unavailable('Only a full path or one that starts with ~/ opens.')
}

type Result<T> = T | Promise<T>
interface Reader {
  stat(options: { bigint: true }): Result<BigIntStats>
  read(buffer: Buffer, offset: number, length: number, position: number): Result<{ bytesRead: number }>
  close(): Result<void>
}

/** The worker reads on its own thread. All other callers use non-blocking I/O. Both enforce the same limits. */
export interface FileAccess {
  realpath(path: string): Result<string>
  stat(path: string): Result<{ isFile(): boolean; size: number; mode: number }>
  open(path: string, flags: number): Result<Reader>
}
const asyncFiles: FileAccess = { realpath, stat, open }

/** The file the path leads to, links followed, and what it is. */
async function resolve(path: string, home: string, files = asyncFiles): Promise<{ real: string; size: number; mode: number }> {
  const wanted = expand(path, home)
  let real: string
  try {
    real = await files.realpath(wanted)
  } catch {
    throw new Unavailable(`There is no file at ${path}.`)
  }
  const info = await files.stat(real)
  if (!info.isFile()) throw new Unavailable(`${path} is not a regular file (a folder or a device cannot be shown).`)
  return { real, size: info.size, mode: info.mode }
}

const megabytes = (bytes: number) => `${Number((bytes / (1024 * 1024)).toFixed(1))} MB`

export type RawFileContent =
  | { kind: 'image'; path: string; name: string; bytes: Buffer; type: ImageType; version?: string }
  | { kind: 'text'; path: string; name: string; bytes: number; text: string; markdown: boolean }

/**
 * Reads a viewer file once from offset 0 without re-reading the sniff prefix or base64-encoding images.
 * Shared by `readForViewer` (which wraps images as data URLs) and `readThemeImage` (which needs raw bytes).
 */
export function readForViewerRaw(path: string, options: FileOptions = {}): Promise<RawFileContent> {
  return readRaw(path, options)
}

function imageVersion(real: string, info: BigIntStats): string {
  return createHash('sha256').update([real, info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join('\0')).digest('hex')
}

type Unchanged = Extract<FileRead, { kind: 'unchanged' }>
function readRaw(path: string, options: FileOptions): Promise<RawFileContent>
function readRaw(path: string, options: FileOptions, validate: { known?: string; files: FileAccess }): Promise<RawFileContent | Unchanged>
async function readRaw(path: string, { home = homedir(), maxBytes = MAX_FILE_BYTES, maxImageBytes = MAX_IMAGE_BYTES }: FileOptions, validate?: { known?: string; files: FileAccess }): Promise<RawFileContent | Unchanged> {
  const files = validate?.files ?? asyncFiles
  const { real } = await resolve(path, home, files)
  // O_NONBLOCK keeps a pipe swapped in after the check from hanging the host; the second look settles it is still a file.
  const handle = await files.open(real, constants.O_RDONLY | constants.O_NONBLOCK)
  let type: ImageType | null
  let bytes: Buffer
  let version: string | undefined
  try {
    const info = await handle.stat({ bigint: true })
    if (!info.isFile()) throw new Unavailable(`${path} is not a regular file (a folder or a device cannot be shown).`)

    // Reopen first, even for a cached picture: deletion, permissions, symlinks and replacement still count.
    const size = Number(info.size)
    if (validate && size <= maxImageBytes) {
      version = imageVersion(real, info)
      if (version === validate.known) return { kind: 'unchanged', version }
    }

    // The first bytes say whether it is an image, and an image has its own, larger limit.
    const sniff = await readChunkAt(handle, 0, Math.min(Math.max(size, 1), SNIFF_BYTES))
    type = imageTypeOf(sniff)
    const what = type ? 'image' : 'file'
    const limit = type ? maxImageBytes : maxBytes
    if (size > limit) {
      throw new Unavailable(`The ${what} is too large to show (${size.toLocaleString('en-US')} bytes; the limit is ${megabytes(limit)}).`)
    }

    bytes = await readRemainder(handle, sniff, size, limit)
    if (bytes.length > limit) throw new Unavailable(`The ${what} is too large to show (more than ${megabytes(limit)}).`)
    // Never certify a mixed read if a writer raced us.
    if (type && version && (size !== bytes.length || version !== imageVersion(real, await handle.stat({ bigint: true })))) version = undefined
  } finally {
    await handle.close()
  }

  if (type) {
    return {
      kind: 'image',
      path: real,
      name: basename(real),
      bytes,
      type,
      ...(version && { version }),
    }
  }

  if (bytes.subarray(0, SNIFF_BYTES).includes(0)) throw new Unavailable('This is not a text file (it looks binary), so it cannot be shown.')
  let text: string
  try {
    text = UTF8_FATAL.decode(bytes)
  } catch {
    throw new Unavailable('This is not a text file (it is not UTF-8), so it cannot be shown.')
  }
  return { kind: 'text', path: real, name: basename(real), bytes: bytes.length, text, markdown: MARKDOWN.has(extname(real).toLowerCase()) }
}

/**
 * A file for the viewer: an image (known by its bytes) as a data URL, or the text of a small text file. Refuses,
 * with a plain reason, anything else.
 */
export async function readForViewer(path: string, options: FileOptions = {}): Promise<FileContent> {
  return forWindow(await readForViewerRaw(path, options))
}

/** The socket supports conditional reopens; other callers keep their original file shape. */
export async function readPreview(path: string, known?: string, files = asyncFiles): Promise<FileRead> {
  const content = await readRaw(path, {}, { known, files })
  return content.kind === 'unchanged' ? content : forWindow(content)
}

function forWindow(content: RawFileContent): FileContent {
  if (content.kind === 'image') {
    return {
      kind: 'image',
      path: content.path,
      name: content.name,
      bytes: content.bytes.length,
      type: content.type,
      ...(content.version && { version: content.version }),
      url: `data:${content.type};base64,${content.bytes.toString('base64')}`,
    }
  }
  return content
}

async function readChunkAt(handle: Reader, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length)
  let total = 0
  while (total < length) {
    const { bytesRead } = await handle.read(buffer, total, length - total, position + total)
    if (!bytesRead) break
    total += bytesRead
  }
  return buffer.subarray(0, total)
}

/** Continues reading after `prefix` up to `limit + 1` bytes without re-reading offset 0 or zero-filling `limit`. */
async function readRemainder(handle: Reader, prefix: Buffer, expectedSize: number, limit: number): Promise<Buffer> {
  const cap = limit + 1
  if (prefix.length >= cap) return prefix.subarray(0, cap)
  if (expectedSize <= prefix.length) {
    // Check whether the file grew past `prefix.length` concurrently without re-reading `prefix`.
    const probe = Buffer.allocUnsafe(1)
    const { bytesRead } = await handle.read(probe, 0, 1, prefix.length)
    if (!bytesRead) return prefix
    const target = Math.min(Math.max(prefix.length + 1024, prefix.length * 2), cap)
    const buffer = Buffer.allocUnsafe(target)
    prefix.copy(buffer, 0, 0, prefix.length)
    buffer[prefix.length] = probe[0]!
    return finishRead(handle, buffer, prefix.length + 1, cap)
  }
  const initial = Math.min(expectedSize + 1, cap)
  const buffer = Buffer.allocUnsafe(initial)
  prefix.copy(buffer, 0, 0, prefix.length)
  return finishRead(handle, buffer, prefix.length, cap)
}

async function finishRead(handle: Reader, buffer: Buffer, start: number, cap: number): Promise<Buffer> {
  let buf = buffer
  let size = start
  while (size < cap) {
    if (size === buf.length) {
      const grown = Buffer.allocUnsafe(Math.min(buf.length * 2, cap))
      buf.copy(grown, 0, 0, size)
      buf = grown
    }
    const { bytesRead } = await handle.read(buf, size, buf.length - size, size)
    if (!bytesRead) break
    size += bytesRead
  }
  return buf.subarray(0, size)
}

/**
 * The real path of a file that may open in the Mac's default app. Any regular file may, large or binary, because
 * the app reads it; a program, an app bundle or anything marked executable never does.
 */
export async function openablePath(path: string, { home = homedir() }: FileOptions = {}): Promise<string> {
  const { real, mode } = await resolve(path, home)
  if (PROGRAMS.has(extname(real).toLowerCase()) || mode & 0o111) throw new Unavailable('A program does not open from a link. Open it from the Finder.')
  return real
}
