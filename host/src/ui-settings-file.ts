import { randomUUID } from 'node:crypto'
import { closeSync, constants, fchmodSync, fsyncSync, linkSync, openSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { MAX_UI_SETTINGS_BYTES, readUiSettingsFile, uiSettingsVersion } from 'hobkin/src/cli/ui-settings-reader.mjs'
import { getPreferenceSchema, isPreference, isPreferenceVersion, isWritablePreference, type PreferenceValue } from 'hobkin/src/cli/ui-preferences-contract.mjs'
import { SETTINGS_KEYS, type SettingsFile } from '#shared/protocol/ui-settings.ts'
import { isStructuredChange, patchStructured } from 'hobkin/src/cli/structured-preferences.mjs'

type Values = Record<string, unknown>
const allowed = new Set<string>(SETTINGS_KEYS)
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT'
const record = (value: unknown): value is Values => !!value && typeof value === 'object' && !Array.isArray(value)
const onlyKeys = (value: unknown, keys: string[]): value is Values => record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
const select = (values: Values, known: boolean): Values => Object.fromEntries(Object.entries(values).filter(([key]) => allowed.has(key) === known))
function publicFile(file: SettingsFile): SettingsFile {
  return { version: file.version, values: file.values === null ? null : select(file.values, true) }
}

type Change = { key: string; version: string; value: PreferenceValue } | { key: string; version: string }
type SaveResult = { status: 'saved'; version: string } | { status: 'conflict' | 'indeterminate' | 'unavailable' }
export type PreferenceOperation = 'set' | 'reset'
export function isPreferenceChange(operation: PreferenceOperation, args: unknown): args is Change {
  return onlyKeys(args, operation === 'set' ? ['key', 'version', 'value'] : ['key', 'version']) &&
    typeof args.key === 'string' && isWritablePreference(args.key) && isPreferenceVersion(args.version) &&
    (operation === 'reset' || isPreference(args.key, args.value))
}

/** The path comes from the fixed schema, never a path or object supplied by the caller. */
function patch(values: Values, path: readonly string[], value: PreferenceValue | undefined): Values | null {
  const [key, ...rest] = path
  const present = Object.hasOwn(values, key)
  if (rest.length) {
    if (!present && value === undefined) return values
    if (present && !record(values[key])) return null // Do not replace an editor's unexpected parent.
    const parent = present ? values[key] as Values : {}
    const next = patch(parent, rest, value)
    return next === null ? null : next === parent ? values : { ...values, [key]: next }
  }
  if (present && values[key] !== null && typeof values[key] === 'object') return null // Only scalar leaves are admitted.
  if (value === undefined) {
    if (!present) return values
    const next = { ...values }
    delete next[key]
    return next
  }
  return present && values[key] === value ? values : { ...values, [key]: value }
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

  setPreference(args: unknown): SaveResult { return this.changePreference('set', args) }
  resetPreference(args: unknown): SaveResult { return this.changePreference('reset', args) }

  /** CLI only: change one named path, then freshly confirm its exact revision AND value (or absence). */
  private changePreference(operation: PreferenceOperation, args: unknown): SaveResult {
    if (!isPreferenceChange(operation, args)) throw new Error('Unsupported or invalid preference change.')
    const path = getPreferenceSchema(args.key)!.path
    const value = operation === 'set' && 'value' in args ? args.value : undefined
    let previous: SettingsFile
    try { previous = this.current() } catch { return { status: 'unavailable' } }
    if (previous.version !== args.version) return { status: 'conflict' }
    const values = previous.values ?? {}
    const next = patch(values, path, value)
    if (!next) return { status: 'unavailable' }
    try {
      let version = previous.version
      if (next !== values) {
        const result = this.writeVersion(previous, next)
        if (!result.saved) return { status: 'conflict' }
        version = result.version
      }
      const observed = this.current()
      const confirmed = observed.values ?? {}
      // An already-absent member (even of a missing file) needs no write or parent materialization.
      if (observed.version !== version || patch(confirmed, path, value) !== confirmed) return { status: 'indeterminate' }
      return { status: 'saved', version }
    } catch { return { status: 'indeterminate' } }
  }

  /** Structured CLI changes use the same compare/write and fresh exact-revision readback as scalar preferences. */
  changeStructured(args: unknown): SaveResult {
    if (!isStructuredChange(args)) throw Error('Unsupported or invalid structured preference change.')
    let previous: SettingsFile
    try { previous = this.current() } catch { return { status: 'unavailable' } }
    if (previous.version !== args.version) return { status: 'conflict' }
    const values = previous.values ?? {}, next = patchStructured(values,args.action)
    if (!next) return { status: 'unavailable' }
    try {
      let version = previous.version
      if (next !== values) {
        const result = this.writeVersion(previous, next)
        if (!result.saved) return { status: 'conflict' }
        version = result.version
      }
      const observed = this.current(), confirmed = observed.values ?? {}
      if (observed.version !== version || patchStructured(confirmed,args.action) !== confirmed) return { status: 'indeterminate' }
      return { status: 'saved', version }
    } catch { return { status: 'indeterminate' } }
  }

  private writeVersion(previous: SettingsFile, values: Values): { saved: true; version: string; content: string } | { saved: false; latest?: SettingsFile } {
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
      if (latest.version !== previous.version) return { saved: false, latest }
      if (previous.values === null) {
        // Never replace a file that appeared while creating the first settings.
        try { linkSync(temporary, this.path) }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'EEXIST') return { saved: false }
          throw error
        }
      } else {
        renameSync(temporary, this.path)
      }
    } finally {
      try { unlinkSync(temporary) } catch (error) { if (!missing(error)) throw error }
    }
    return { saved: true, version: uiSettingsVersion(content), content }
  }

  private replace(previous: SettingsFile, values: Values): { saved: boolean; file: SettingsFile } {
    const written = this.writeVersion(previous, values)
    if (!written.saved) return { saved: false, file: publicFile(written.latest ?? this.current()) }
    return { saved: true, file: publicFile({ version: written.version, values: JSON.parse(written.content) }) }
  }
}
