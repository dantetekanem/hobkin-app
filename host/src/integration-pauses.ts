import { lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Presence of one empty marker pauses one manifest id (already checked by the registry). Nothing here installs or approves code. */
export class IntegrationPauses {
  private readonly root: () => string
  private cached: { directory: string; stamp: string | null; ids: ReadonlySet<string> } | null = null

  constructor(root: () => string) { this.root = root }

  private directory(): string { return join(this.root(), 'client', 'paused-integrations') }

  /** Current paused marker ids, re-reading the directory only when its stat stamp changes. */
  snapshot(): ReadonlySet<string> {
    let directory: string
    try { directory = this.directory() } catch { return EMPTY_SET } // Standalone hosts/tests may have no home.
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
    try { names = readdirSync(directory) } catch { return EMPTY_SET }
    const ids = new Set<string>(names)
    this.cached = { directory, stamp, ids }
    return ids
  }

  has(id: string): boolean {
    return this.snapshot().has(id)
  }

  set(id: string, paused: boolean): void {
    const directory = this.directory()
    const marker = join(directory, id)
    this.cached = null
    if (paused) {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      writeFileSync(marker, '', { flag: 'wx', mode: 0o600 })
    } else {
      rmSync(marker, { force: true })
    }
  }
}

const EMPTY_SET: ReadonlySet<string> = new Set()
