import { lstatSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** Presence of one empty marker pauses one manifest id (already checked by the registry). Nothing here installs or approves code. */
export class IntegrationPauses {
  private readonly root: () => string

  constructor(root: () => string) { this.root = root }

  private directory(): string { return join(this.root(), 'client', 'paused-integrations') }

  has(id: string): boolean {
    let directory: string
    try { directory = this.directory() } catch { return false } // Standalone hosts/tests may have no home.
    return lstatSync(join(directory, id), { throwIfNoEntry: false }) !== undefined
  }

  set(id: string, paused: boolean): void {
    const directory = this.directory()
    const marker = join(directory, id)
    if (paused) {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      writeFileSync(marker, '', { flag: 'wx', mode: 0o600 })
    } else {
      rmSync(marker, { force: true })
    }
  }
}
