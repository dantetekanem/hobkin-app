import { SETTINGS_KEYS, type SettingsFile } from '#shared/protocol/ui-settings.ts'

type Values = Record<string, unknown>
type Change = { path: string[]; value?: unknown }
const object = (value: unknown): value is Values => value !== null && typeof value === 'object' && !Array.isArray(value)

/** Object fields merge independently (including individual verb lists and tool colors); arrays are one choice. */
function changes(before: unknown, now: unknown, path: string[], out: Change[]) {
  if (before === now) return
  if (object(before) && object(now)) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(now)])) {
      changes(Object.hasOwn(before, key) ? before[key] : undefined, Object.hasOwn(now, key) ? now[key] : undefined, [...path, key], out)
    }
  } else if (JSON.stringify(before) !== JSON.stringify(now)) out.push({ path, value: now })
}
function overlay(values: Values, { path, value }: Change): Values {
  const [key, ...rest] = path
  const copy = { ...values }
  if (!rest.length && value === undefined) delete copy[key]
  else {
    const child = Object.hasOwn(copy, key) && object(copy[key]) ? copy[key] : {}
    Object.defineProperty(copy, key, { value: rest.length ? overlay(child, { path: rest, value }) : value, enumerable: true, writable: true, configurable: true })
  }
  return copy
}

/** During first adoption keep older choices missing from a partially written fixed-shape group. Lists,
 * maps (e.g. toolColors) and tagged alternatives (e.g. newHobkin.engine) are complete replacements. */
function adopt(local: Values, disk: Values | null): Values {
  const merged = { ...local, ...disk }
  for (const key of ['workingVerbs', 'openByDefault', 'reviewPanel', 'routines', 'newHobkin']) {
    const older = local[key], written = disk?.[key]
    if (object(older) && object(written)) merged[key] = { ...older, ...written }
  }
  return merged
}

interface SyncPort {
  local(): Values
  apply(values: Values): void
  read(): Promise<SettingsFile>
  save(version: string, values: Values): Promise<{ saved: boolean; file: SettingsFile }>
  problem(message: string): void
  remember?(migrate: boolean, paths: string[][]): void
}

/** One serial writer per connected window. Manual edits and other windows are peers, not stale copies to replace. */
export class SettingsSync {
  private readonly port: SyncPort
  private previous: Values
  private pending: Change[] = []
  private migrate: boolean
  private version?: string
  private applying = false
  private stopped = false
  private flight?: Promise<void>
  private exactFlight = false

  /** An explicit CLI refresh never writes, merges or adopts legacy choices. It can only
   * certify the exact revision while no local edits or ordinary synchronization are pending. */
  async applyVersion(expected: string, current: () => boolean, verify: (values: Values) => boolean, canHydrate: () => boolean = () => true): Promise<'applied' | 'pending' | 'stale' | 'unavailable'> {
    if (this.stopped || !current()) return 'unavailable'
    if (this.flight || this.migrate || this.pending.length || !canHydrate()) return 'pending'
    let result: 'applied' | 'pending' | 'stale' | 'unavailable' = 'unavailable'
    const flight = (async () => {
      try {
        const file = await this.port.read()
        if (this.stopped || !current()) return
        if (this.pending.length || !canHydrate()) { result = 'pending'; return }
        if (file.version !== expected) { result = 'stale'; return }
        this.applying = true
        try {
          this.port.apply(file.values ?? {})
          this.previous = this.port.local()
          if (!verify(file.values ?? {})) return
          this.version = file.version
          result = current() ? 'applied' : 'unavailable'
        } finally { this.applying = false }
      } catch (error) {
        if (!this.stopped) this.port.problem(error instanceof Error ? error.message : String(error))
      }
    })()
    this.exactFlight = true
    this.flight = flight
    try { await flight } finally {
      if (this.flight === flight) this.flight = undefined
      this.exactFlight = false
    }
    return result
  }

  constructor(port: SyncPort, migrate = true, paths: unknown = []) {
    this.port = port
    this.migrate = migrate
    this.previous = port.local()
    // Only dirty paths are kept. Values always come from the validated preference adapters, never a raw journal.
    if (Array.isArray(paths)) for (const path of paths) {
      if (!Array.isArray(path) || !path.length || path.length > 8 || !path.every(k => typeof k === 'string') || !(SETTINGS_KEYS as readonly string[]).includes(path[0])) continue
      let value: unknown = this.previous
      for (const key of path) value = object(value) && Object.hasOwn(value, key) ? value[key] : undefined
      this.pending.push({ path, value })
    }
  }

  get hasPendingEdits() { return this.pending.length !== 0 }
  /** Observation cannot trigger adoption or become another writer. */
  get canObserve() { return !this.stopped && !this.flight && !this.hasPendingEdits && !this.migrate && this.version !== undefined }

  /** Call on store changes, even offline. False for unrelated actions and our own hydration. */
  changed() {
    if (this.stopped || this.applying) return false
    const next = this.port.local(), delta: Change[] = []
    changes(this.previous, next, [], delta)
    this.previous = next
    if (!delta.length) return false
    // Typing or dragging while offline need only keep the latest edit to each leaf.
    this.pending = this.pending.filter(old => !delta.some(fresh => fresh.path.every((k, i) => old.path[i] === k))).concat(delta)
    this.remember()
    return true
  }
  private remember() { this.port.remember?.(this.migrate, this.pending.map(c => c.path)) }
  stop() { this.stopped = true }

  refresh(): Promise<void> {
    if (this.stopped) return Promise.resolve()
    // The normal refresh was independently requested while a read-only CLI operation
    // held the sync. Do not lose it, but never schedule one from the CLI operation itself.
    if (this.exactFlight && this.flight) return this.flight.then(() => this.refresh())
    return this.flight ??= this.run().catch(error => {
      if (!this.stopped) this.port.problem(error instanceof Error ? error.message : String(error))
    }).finally(() => { this.flight = undefined })
  }
  private async run() {
    let file = await this.port.read()
    for (let conflicts = 0; !this.stopped;) {
      const batch = this.pending
      if (!batch.length && this.version === file.version) return
      // On first adoption disk keys win, but a partial hand-written file must not erase old browser-only choices.
      const base = this.migrate || file.values === null ? adopt(this.previous, file.values) : file.values
      const values = this.pending.reduce(overlay, base)
      if (JSON.stringify(values) !== JSON.stringify(file.values)) {
        const result = await this.port.save(file.version, values)
        if (this.stopped) return
        file = result.file
        if (!result.saved) {
          if (++conflicts >= 4) throw Error('The settings file is changing. Refocus the window to retry.')
          continue
        }
      }
      this.migrate = false
      this.version = file.version
      this.pending = this.pending.filter(change => !batch.includes(change))
      // Edits made while a save was in flight still apply, even when one changes the same field back.
      this.applying = true
      try {
        this.port.apply(this.pending.reduce(overlay, file.values ?? {}))
        this.previous = this.port.local()
      } finally { this.applying = false }
      this.remember()
      if (!this.pending.length) return
    }
  }
}
