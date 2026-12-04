import { createHash, randomUUID } from 'node:crypto'
import { closeSync, constants, fchmodSync, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { SETTINGS_KEYS, type SettingsFile } from '#shared/protocol/ui-settings.ts'

type Values = Record<string, unknown>
const allowed = new Set<string>(SETTINGS_KEYS)
const MAX_BYTES = 1024 * 1024
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
const versionOf = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex')
const record = (value: unknown): value is Values => !!value && typeof value === 'object' && !Array.isArray(value)
const onlyKeys = (value: unknown, keys: string[]): value is Values => record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
const select = (values: Values, known: boolean): Values => Object.fromEntries(Object.entries(values).filter(([key]) => allowed.has(key) === known))
function publicFile(file: SettingsFile): SettingsFile {
  return { version: file.version, values: file.values === null ? null : select(file.values, true) }
}

/** Only the admitted home's private fixed settings file. All read/compare/write steps are synchronous in the host. */
export class UiSettingsFile {
  readonly path: string
  private readonly root: string
  constructor(root: string) {
    this.root = root
    if (!isAbsolute(root)) throw new Error('An admitted absolute data root is required.')
    this.path = join(root, 'ui-settings.json')
  }

  private current(): SettingsFile {
    const absent = { version: 'missing', values: null }
    let fd: number
    try {
      if (!lstatSync(this.root).isDirectory()) throw new Error('Data root must be a regular directory.')
      if (!lstatSync(this.path).isFile()) throw new Error('UI settings must be a regular file.')
      fd = openSync(this.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    } catch (error) {
      if (missing(error)) return absent
      throw error
    }
    try {
      const stat = fstatSync(fd)
      // Editors may create an ordinary 0644 file. Do not accept writes by another user; our own saves always use 0600.
      if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0) {
        throw new Error('UI settings must be an owned regular file without group or world write permission.')
      }
      if (stat.size > MAX_BYTES) throw new Error('UI settings file is too large.')
      const bytes = Buffer.alloc(MAX_BYTES + 1)
      let size = 0
      while (size < bytes.length) {
        const count = readSync(fd, bytes, size, bytes.length - size, null)
        if (!count) break
        size += count
      }
      if (size > MAX_BYTES) throw new Error('UI settings file is too large.')
      const content = bytes.subarray(0, size)
      let values: unknown
      try { values = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content)) }
      catch { throw new Error('UI settings must be valid UTF-8 JSON.') }
      if (!record(values)) throw new Error('UI settings must be a JSON object.')
      return { version: versionOf(content), values }
    } finally { closeSync(fd) }
  }

  read(args: unknown): SettingsFile {
    if (!onlyKeys(args, [])) throw new Error('UI settings read accepts no arguments.')
    return publicFile(this.current())
  }

  save(args: unknown): { saved: boolean; file: SettingsFile } {
    if (!onlyKeys(args, ['version', 'values']) || typeof args.version !== 'string' || !record(args.values)) {
      throw new Error('UI settings save accepts only a version and settings object.')
    }
    const previous = this.current()
    const conflict = (file: SettingsFile) => ({ saved: false, file: publicFile(file) })
    if (previous.version !== args.version) return conflict(previous)
    // Replace the known settings as a whole (omission means deletion); retain all unknown editor fields.
    const values = { ...select(previous.values ?? {}, false), ...select(args.values, true) }
    const content = `${JSON.stringify(values, null, 2)}\n`
    if (Buffer.byteLength(content) > MAX_BYTES) throw new Error('UI settings file is too large.')
    const temporary = join(this.root, `.ui-settings-${randomUUID()}.tmp`)
    const fd = openSync(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    try {
      try {
        fchmodSync(fd, 0o600)
        writeFileSync(fd, content, 'utf8')
        fsyncSync(fd)
      } finally { closeSync(fd) }
      const latest = this.current()
      if (latest.version !== previous.version) return conflict(latest)
      if (previous.values === null) {
        // Never replace a file that appeared while creating the first settings.
        try { linkSync(temporary, this.path) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') return conflict(this.current())
          throw error
        }
      } else {
        renameSync(temporary, this.path)
      }
    } finally {
      try { unlinkSync(temporary) } catch (error) { if (!missing(error)) throw error }
    }
    return { saved: true, file: publicFile({ version: versionOf(content), values: JSON.parse(content) }) }
  }
}
