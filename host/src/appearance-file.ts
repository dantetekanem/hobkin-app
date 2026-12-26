import { constants, closeSync, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, isAbsolute, join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { Script } from 'node:vm'
import { SCENE_MAX_BYTES } from '#shared/protocol/theme-scene.ts'
import { THEME_IMAGE_ID } from '#shared/protocol/theme-style.ts'
import { decodeAppearanceStyle, encodeAppearanceStyle } from './appearance-style.ts'
import { readForViewerRaw } from './files.ts'

/** Twelve kept themes, each with a style holding its most part CSS, fit with room to spare. */
const THEMES_MAX_BYTES = 524288
/** The style of the theme on now: its part CSS at most and the rest. */
const STYLE_MAX_BYTES = 65536
/** The largest image a theme keeps (084-theme-styles). */
export const THEME_IMAGE_MAX_BYTES = 8 * 1024 * 1024
/** The images a theme keeps, by type, and the extension each is kept under. SVG is refused: it can carry script. */
export const THEME_IMAGE_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif' } as const
export type ThemeImageType = keyof typeof THEME_IMAGE_TYPES
/** An image and a scene's code are both named by a hash of what they hold. */
const KEPT_ID = new RegExp(THEME_IMAGE_ID)
const keptId = (content: Uint8Array | string) => createHash('sha256').update(content).digest('hex').slice(0, 16)
const IMAGE_FILE = /^([0-9a-f]{16})\.(png|jpg|gif|webp|avif)$/
const SCENE_FILE = /^([0-9a-f]{16})\.js$/

/**
 * An image file the user named for a theme, read as the file viewer reads one: a regular file, known as an image by its
 * bytes, never by its name. Only the kinds a theme keeps, at most `THEME_IMAGE_MAX_BYTES`.
 */
export async function readThemeImage(path: string): Promise<{ type: ThemeImageType; bytes: Buffer }> {
  const content = await readForViewerRaw(path, { maxImageBytes: THEME_IMAGE_MAX_BYTES })
  if (content.kind !== 'image' || !Object.hasOwn(THEME_IMAGE_TYPES, content.type)) {
    throw new Error(`${path} is not a PNG, JPEG, GIF, WebP or AVIF image, so a theme cannot use it.`)
  }
  return { type: content.type as ThemeImageType, bytes: content.bytes }
}

/** A scene's code from a file (084-theme-styles). Its syntax is read here, so what is wrong is said with its line; it never runs here. */
export async function readThemeScene(path: string): Promise<string> {
  const content = await readForViewerRaw(path)
  if (content.kind !== 'text') throw new Error(`${path} is not JavaScript, so a theme cannot use it.`)
  if (content.bytes > SCENE_MAX_BYTES) throw new Error(`A scene's code may hold at most ${SCENE_MAX_BYTES / 1024} KB. This is ${Math.ceil(content.bytes / 1024)} KB.`)
  try {
    new Script(`(canvas) => {${content.text}\n}`, { filename: basename(path) })
  } catch (error) {
    const { message, line } = error as Error & { line?: number }
    throw new Error(`${path} is not JavaScript that runs: ${message}${line ? ` (line ${line})` : ''}.`)
  }
  return content.text
}

function missing(error: unknown): boolean {
  return (error as NodeJS.ErrnoException).code === 'ENOENT'
}
function argumentsFor(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).length !== keys.length || keys.some((key) => !Object.hasOwn(value, key))) {
    throw new Error('Only the fixed custom style content is accepted; no paths or extra arguments.')
  }
  return value as Record<string, unknown>
}

/** Fixed-file capability only; it does not restrict a caller's other tools. Root is already admitted by the host. */
export class AppearanceFile {
  private readonly directory: string
  private readonly path: string
  /** The rest of the look of the theme on now (084-theme-styles), beside its colors in `custom.css`. */
  private readonly stylePath: string
  private readonly resolvedRoot: string
  constructor(resolvedRoot: string) {
    this.resolvedRoot = resolvedRoot
    if (!isAbsolute(resolvedRoot)) throw new Error('An admitted absolute data root is required.')
    this.directory = join(resolvedRoot, 'client')
    this.path = join(this.directory, 'custom.css')
    this.stylePath = join(this.directory, 'custom-style.json')
  }

  private checkDirectory(create = false): boolean {
    if (!lstatSync(this.resolvedRoot).isDirectory()) throw new Error('Data root must be a regular directory.')
    try {
      if (!lstatSync(this.directory).isDirectory()) throw new Error('Client path must be a regular directory.')
    } catch (error) {
      if (!missing(error)) throw error
      if (!create) return false
      mkdirSync(this.directory, { mode: 0o700 })
    }
    return true
  }

  read(args: unknown): string | null {
    argumentsFor(args, [])
    const content = this.readArtifact(this.path, 4096)
    return content === null ? null : encodeAppearanceStyle(decodeAppearanceStyle(content))
  }

  readPhoto(): 'milky-way' | null {
    const content = this.readArtifact(join(this.directory, 'custom-photo'), 64)
    if (content === null || content === 'none\n') return null
    if (content !== 'milky-way\n') throw new Error('Unknown bundled photo selection.')
    return 'milky-way'
  }

  replacePhoto(id: 'milky-way' | null): void {
    if (id !== null && id !== 'milky-way') throw new Error('Only the bundled Milky Way photo or null is accepted.')
    this.replaceArtifact(join(this.directory, 'custom-photo'), `${id ?? 'none'}\n`)
  }

  /** The style of the theme on now, as its file holds it, or null when it has none. */
  readThemeStyle(): string | null {
    return this.readArtifact(this.stylePath, STYLE_MAX_BYTES)
  }

  /** Saves the style of the theme on now, or removes it when the theme has none. */
  replaceThemeStyle(content: string | null): void {
    if (content === null) {
      if (!this.checkDirectory()) return
      try { unlinkSync(this.stylePath) }
      catch (error) { if (!missing(error)) throw error }
      return
    }
    if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > STYLE_MAX_BYTES) {
      throw new Error(`A theme's style must be text of at most ${STYLE_MAX_BYTES} bytes.`)
    }
    this.replaceArtifact(this.stylePath, content)
  }

  /** Keeps an image's bytes under a hash of them, and answers its id. The same bytes again are the same image. */
  writeImage(bytes: Uint8Array, type: ThemeImageType): string {
    if (!Object.hasOwn(THEME_IMAGE_TYPES, type) || bytes.length > THEME_IMAGE_MAX_BYTES) {
      throw new Error('Only a PNG, JPEG, GIF, WebP or AVIF image of at most 8 MB is kept.')
    }
    const id = keptId(bytes)
    // Writing it again marks it new, so the hour an unused image is kept starts again.
    this.replaceArtifact(join(this.folder('theme-images', true), `${id}.${THEME_IMAGE_TYPES[type]}`), bytes)
    return id
  }

  /** A kept image's bytes and type, or null when there is none by that id. */
  readImage(id: string): { type: ThemeImageType; bytes: Buffer } | null {
    if (!KEPT_ID.test(id)) throw new Error('A theme image id is 16 lowercase hex digits.')
    const directory = this.folder('theme-images', false)
    if (!directory) return null
    for (const [type, extension] of Object.entries(THEME_IMAGE_TYPES) as [ThemeImageType, string][]) {
      const bytes = this.readBytes(join(directory, `${id}.${extension}`), THEME_IMAGE_MAX_BYTES)
      if (bytes) return { type, bytes }
    }
    return null
  }

  /** Whether an image is kept by this id. */
  hasImage(id: string): boolean {
    if (!KEPT_ID.test(id)) return false
    const directory = this.folder('theme-images', false)
    if (!directory) return false
    for (const extension of Object.values(THEME_IMAGE_TYPES)) {
      const stat = lstatSync(join(directory, `${id}.${extension}`), { throwIfNoEntry: false })
      if (stat?.isFile()) return true
    }
    return false
  }

  /** The kept images, by id, with when each was last written. */
  listImages(): { id: string; at: number }[] {
    return this.listKept('theme-images', IMAGE_FILE)
  }

  removeImage(id: string): void {
    if (!KEPT_ID.test(id)) throw new Error('A theme image id is 16 lowercase hex digits.')
    const directory = this.folder('theme-images', false)
    if (!directory) return
    for (const extension of Object.values(THEME_IMAGE_TYPES)) {
      try { unlinkSync(join(directory, `${id}.${extension}`)) }
      catch (error) { if (!missing(error)) throw error }
    }
  }

  /** Keeps a scene's code under a hash of it, and answers its id. The same code again is the same scene. */
  writeScene(code: string): string {
    if (Buffer.byteLength(code, 'utf8') > SCENE_MAX_BYTES) throw new Error(`A scene's code may hold at most ${SCENE_MAX_BYTES / 1024} KB.`)
    const id = keptId(code)
    this.replaceArtifact(join(this.folder('theme-scenes', true), `${id}.js`), code)
    return id
  }

  /** A kept scene's code, or null when there is none by that id. */
  readScene(id: string): string | null {
    if (!KEPT_ID.test(id)) throw new Error('A theme scene id is 16 lowercase hex digits.')
    const directory = this.folder('theme-scenes', false)
    return directory && this.readArtifact(join(directory, `${id}.js`), SCENE_MAX_BYTES)
  }

  /** The kept scenes, by id, with when each was last written. */
  listScenes(): { id: string; at: number }[] {
    return this.listKept('theme-scenes', SCENE_FILE)
  }

  removeScene(id: string): void {
    if (!KEPT_ID.test(id)) throw new Error('A theme scene id is 16 lowercase hex digits.')
    const directory = this.folder('theme-scenes', false)
    if (!directory) return
    try { unlinkSync(join(directory, `${id}.js`)) }
    catch (error) { if (!missing(error)) throw error }
  }

  private listKept(folder: 'theme-images' | 'theme-scenes', named: RegExp): { id: string; at: number }[] {
    const directory = this.folder(folder, false)
    if (!directory) return []
    return readdirSync(directory).flatMap((name) => {
      const id = named.exec(name)?.[1]
      if (!id) return []
      const stat = lstatSync(join(directory, name))
      return stat.isFile() ? [{ id, at: stat.mtimeMs }] : []
    })
  }

  /** `client/theme-images` or `client/theme-scenes`, a regular directory of its own. Made when `create` is set; otherwise null when it is not there. */
  private folder(name: 'theme-images' | 'theme-scenes', create: true): string
  private folder(name: 'theme-images' | 'theme-scenes', create: false): string | null
  private folder(name: 'theme-images' | 'theme-scenes', create: boolean): string | null {
    if (!this.checkDirectory(create)) return null
    const directory = join(this.directory, name)
    try {
      if (!lstatSync(directory).isDirectory()) throw new Error(`${name} must be a regular directory.`)
    } catch (error) {
      if (!missing(error)) throw error
      if (!create) return null
      mkdirSync(directory, { mode: 0o700 })
    }
    return directory
  }

  /** The kept custom themes (`theme-history.ts`) as their file holds them, or null before there are any. */
  readThemes(): string | null {
    return this.readArtifact(join(this.directory, 'themes.json'), THEMES_MAX_BYTES)
  }

  replaceThemes(content: string): void {
    if (typeof content !== 'string' || Buffer.byteLength(content, 'utf8') > THEMES_MAX_BYTES) {
      throw new Error(`The kept themes must be text of at most ${THEMES_MAX_BYTES} bytes.`)
    }
    this.replaceArtifact(join(this.directory, 'themes.json'), content)
  }

  private readArtifact(path: string, maxBytes: number): string | null {
    return this.readBytes(path, maxBytes)?.toString('utf8') ?? null
  }

  private readBytes(path: string, maxBytes: number): Buffer | null {
    if (!this.checkDirectory()) return null
    let fd: number
    try {
      if (!lstatSync(path).isFile()) throw new Error('Theme artifact must be a regular file.')
      fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    } catch (error) {
      if (missing(error)) return null
      throw error
    }
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.size > maxBytes || stat.uid !== process.getuid?.()) {
        throw new Error(`Theme artifact must be an owned regular file of at most ${maxBytes} bytes.`)
      }
      const limit = maxBytes + 1
      let bytes = Buffer.allocUnsafe(Math.min(Math.max(stat.size + 1, 64), limit))
      let size = 0
      while (size < limit) {
        if (size === bytes.length) {
          const grown = Buffer.allocUnsafe(Math.min(bytes.length * 2, limit))
          bytes.copy(grown, 0, 0, size)
          bytes = grown
        }
        const count = readSync(fd, bytes, size, bytes.length - size, null)
        if (!count) break
        size += count
      }
      if (size > maxBytes) throw new Error(`Theme artifact exceeds ${maxBytes} bytes.`)
      return bytes.subarray(0, size)
    } finally { closeSync(fd) }
  }

  /** Removes the saved custom theme, its colors and its style, so a restart does not bring it back. Nothing to do when there is none. */
  remove(): void {
    if (!this.checkDirectory()) return
    for (const path of [this.path, this.stylePath]) {
      try { unlinkSync(path) }
      catch (error) { if (!missing(error)) throw error }
    }
  }

  replace(args: unknown): string {
    const { content } = argumentsFor(args, ['content'])
    const canonical = encodeAppearanceStyle(decodeAppearanceStyle(content))
    this.replaceArtifact(this.path, canonical)
    return canonical
  }

  private replaceArtifact(path: string, content: string | Uint8Array): void {
    this.checkDirectory(true)
    try {
      const stat = lstatSync(path)
      if (!stat.isFile() || stat.uid !== process.getuid?.()) throw new Error('Theme artifact must be an owned regular file.')
    } catch (error) { if (!missing(error)) throw error }
    const temporary = join(this.directory, `.custom-${randomUUID()}.tmp`)
    const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    try {
      if (typeof content === 'string') writeFileSync(fd, content, 'utf8')
      else writeFileSync(fd, content)
      fsyncSync(fd)
      closeSync(fd)
    } catch (error) {
      try { closeSync(fd) } catch { /* Already closed. */ }
      unlinkSync(temporary)
      throw error
    }
    try { renameSync(temporary, path) }
    catch (error) { unlinkSync(temporary); throw error }
  }
}
