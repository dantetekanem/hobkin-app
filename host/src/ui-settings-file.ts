import { randomUUID } from 'node:crypto'
import { closeSync, constants, fchmodSync, fsyncSync, linkSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { MAX_UI_SETTINGS_BYTES, readUiSettingsFile, uiSettingsVersion } from 'hobkin/src/cli/ui-settings-reader.mjs'
import { isPreferenceVersion, isVisualPreference } from 'hobkin/src/cli/ui-preferences-contract.mjs'
import { SETTINGS_KEYS, type SettingsFile } from '#shared/protocol/ui-settings.ts'

type Values = Record<string, unknown>
const allowed = new Set<string>(SETTINGS_KEYS)
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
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

  private current(): SettingsFile { return readUiSettingsFile(this.root) }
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
    return this.replace(previous, values)
  }

  /** CLI only: change exactly one supported scalar and freshly observe the version/value after saving. */
  setPreference(args: unknown): { status: 'saved'; version: string } | { status: 'conflict' | 'indeterminate' | 'unavailable' } {
    if (!onlyKeys(args, ['key', 'value', 'version']) || typeof args.key !== 'string' || !isVisualPreference(args.key, args.value) || !isPreferenceVersion(args.version)) {
      throw new Error('Unsupported or invalid visual preference.')
    }
    let previous: SettingsFile
    try { previous = this.current() } catch { return { status: 'unavailable' } }
    if (previous.version !== args.version) return { status: 'conflict' }
    try {
      const result = this.replace(previous, { ...previous.values, [args.key]: args.value })
      if (!result.saved) return { status: 'conflict' }
      const observed = this.current()
      if (observed.version !== result.file.version || !observed.values || observed.values[args.key] !== args.value) return { status: 'indeterminate' }
      return { status: 'saved', version: observed.version }
    } catch { return { status: 'indeterminate' } }
  }

  private replace(previous: SettingsFile, values: Values): { saved: boolean; file: SettingsFile } {
    const conflict = (file: SettingsFile) => ({ saved: false, file: publicFile(file) })
    const content = `${JSON.stringify(values, null, 2)}\n`
    if (Buffer.byteLength(content) > MAX_UI_SETTINGS_BYTES) throw new Error('UI settings file is too large.')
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
    return { saved: true, file: publicFile({ version: uiSettingsVersion(content), values: JSON.parse(content) }) }
  }
}
