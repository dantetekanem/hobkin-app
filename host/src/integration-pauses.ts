import { lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Ordinary parts default to running. Experiments need a positive per-home choice;
 * an old installation, unpause or saved archive is never interpreted as consent. */
export class IntegrationPauses {
  private readonly trials = new Set<string>()
  private readonly paused: Markers
  private readonly enabled: Markers

  constructor(root: () => string) {
    this.paused = new Markers(() => join(root(), 'client', 'paused-integrations'))
    this.enabled = new Markers(() => join(root(), 'client', 'experimental-integrations'), true)
  }

  requireOptIn(id: string) { this.trials.add(id) }

  has(id: string) {
    return this.trials.has(id) ? !this.enabled.snapshot().has(id) : this.paused.snapshot().has(id)
  }

  snapshot(): ReadonlySet<string> {
    const normal = this.paused.snapshot()
    if (!this.trials.size) return normal
    const paused = new Set(normal)
    const optedIn = this.enabled.snapshot()
    for (const id of this.trials) {
      if (optedIn.has(id)) paused.delete(id)
      else paused.add(id)
    }
    return paused
  }

  set(id: string, paused: boolean) {
    if (this.trials.has(id)) this.enabled.set(id, !paused)
    else this.paused.set(id, paused)
  }
}

/** Each directory has its own invalidation stamp; listing a catalog never stats one file per integration. */
class Markers {
  private readonly root: () => string
  private cached: { directory: string; stamp: string | null; ids: ReadonlySet<string> } | null = null

  private readonly filesOnly: boolean

  constructor(root: () => string, filesOnly = false) { this.root = root; this.filesOnly = filesOnly }

  /** Current marker ids, re-reading the directory only when its stat stamp changes. */
  snapshot(): ReadonlySet<string> {
    let directory: string
    try { directory = this.root() } catch { return EMPTY_SET } // Standalone hosts/tests may have no home.
    const stat = lstatSync(directory, { bigint: true, throwIfNoEntry: false })
    if (!stat || !stat.isDirectory()) {
      this.cached = { directory, stamp: null, ids: EMPTY_SET }
      return EMPTY_SET
    }
    const stamp = `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}`
    if (this.cached && this.cached.directory === directory && this.cached.stamp === stamp) {
      return this.cached.ids
    }
    let names: string[]
    try {
      names = this.filesOnly
        ? readdirSync(directory, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name)
        : readdirSync(directory)
    } catch { return EMPTY_SET }
    const ids = new Set<string>(names)
    this.cached = { directory, stamp, ids }
    return ids
  }

  set(id: string, present: boolean): void {
    const directory = this.root()
    const marker = join(directory, id)
    this.cached = null
    if (present) {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      writeFileSync(marker, '', { flag: 'wx', mode: 0o600 })
    } else {
      rmSync(marker, { force: true })
    }
  }
}

const EMPTY_SET: ReadonlySet<string> = new Set()
