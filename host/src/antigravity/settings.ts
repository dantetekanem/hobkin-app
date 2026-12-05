import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
  antigravityWithTiers,
  changeAntigravitySettings,
  type AntigravityWithTiers,
  type AntigravityWithTiersChange,
} from '#shared/tiers/antigravity.ts'

/**
 * How hobkin's other agents use Antigravity CLI, and which tiers run there, kept in `<data root>/client/antigravity.json`.
 * Only the window changes it (`outside: true`).
 */
export class AntigravitySettingsFile {
  private readonly directory: string
  private readonly path: string

  constructor(root: string) {
    this.directory = join(root, 'client')
    this.path = join(this.directory, 'antigravity.json')
  }

  /** What is saved. A missing or unreadable file gives the defaults. */
  read(): AntigravityWithTiers {
    try {
      return antigravityWithTiers(JSON.parse(readFileSync(this.path, 'utf8')))
    } catch {
      return antigravityWithTiers(null)
    }
  }

  apply(change: AntigravityWithTiersChange): AntigravityWithTiers {
    const settings = changeAntigravitySettings(this.read(), change)
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    const temporary = join(this.directory, `.antigravity.${randomUUID()}.tmp`)
    try {
      writeFileSync(temporary, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 })
      renameSync(temporary, this.path)
    } catch (error) {
      try {
        unlinkSync(temporary)
      } catch {
        // Never written.
      }
      throw error
    }
    return settings
  }
}
