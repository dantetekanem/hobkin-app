import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { ANTIGRAVITY_PREFIX } from '#shared/tiers/antigravity.ts'

/**
 * The runs the host sent to Antigravity CLI (`092-antigravity-cli`), persisted boundedly when a file path
 * is provided so host restarts remember `onAntigravity` marks and live model/effort bindings.
 */

interface Row {
  harnessId?: unknown
}

interface StoredBinding {
  model?: string
  effort?: string
}

export type ReportAntigravityBinding = (model: string | null, effort: string | null) => void

export class AntigravityRuns {
  private readonly bindings = new Map<string, StoredBinding>()
  private readonly most: number
  private readonly onChange?: () => void
  private readonly file?: string
  private version = 0
  private made: { from: unknown; version: number; runs: unknown[] } | null = null

  constructor({ most = 200, onChange, file }: { most?: number; onChange?: () => void; file?: string } = {}) {
    this.most = most
    this.onChange = onChange
    this.file = file
    this.load()
  }

  private load(): void {
    if (!this.file) return
    try {
      const parsed: unknown = JSON.parse(readFileSync(this.file, 'utf8'))
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
      for (const [id, entry] of Object.entries(parsed as Record<string, unknown>).slice(-this.most)) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue
        const row = entry as Record<string, unknown>
        const binding: StoredBinding = {}
        if (typeof row.model === 'string' && row.model) binding.model = row.model
        if (typeof row.effort === 'string' && row.effort) binding.effort = row.effort
        this.bindings.set(id, binding)
      }
    } catch {
      // Missing or unreadable persistence starts empty.
    }
  }

  private save(): void {
    if (!this.file) return
    try {
      const folder = dirname(this.file)
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      const temp = join(folder, `.antigravity-runs.${randomUUID()}.tmp`)
      try {
        writeFileSync(temp, `${JSON.stringify(Object.fromEntries(this.bindings))}\n`, { mode: 0o600 })
        renameSync(temp, this.file)
      } catch {
        try {
          unlinkSync(temp)
        } catch {
          // Never written.
        }
      }
    } catch {
      // Persistence failure never breaks routing.
    }
  }

  /** The route sent the run with this harness id to Antigravity CLI. */
  readonly routed = (harnessId: string): ReportAntigravityBinding => {
    const binding: StoredBinding = {}
    this.bindings.delete(harnessId)
    this.bindings.set(harnessId, binding)
    for (const oldest of this.bindings.keys()) {
      if (this.bindings.size <= this.most) break
      this.bindings.delete(oldest)
    }
    this.changed()
    return (model, effort) => {
      if (this.bindings.get(harnessId) !== binding) return
      const id = model ? (model.startsWith(ANTIGRAVITY_PREFIX) ? model : `${ANTIGRAVITY_PREFIX}${model}`) : undefined
      const level = effort ?? undefined
      if (binding.model === id && binding.effort === level) return
      binding.model = id
      binding.effort = level
      this.changed()
    }
  }

  onOther(harnessId: string): void {
    if (this.bindings.delete(harnessId)) this.changed()
  }

  private changed(): void {
    this.version++
    this.save()
    this.onChange?.()
  }

  mark<Snapshot extends object>(snapshot: Snapshot): Snapshot {
    const { runs } = snapshot as { runs?: unknown }
    if (!Array.isArray(runs) || this.bindings.size === 0) return snapshot

    const made = this.made
    if (made && made.from === runs && made.version === this.version) {
      return { ...snapshot, runs: made.runs }
    }

    if (!runs.some(this.isRouted)) return snapshot

    const marked = runs.map((row) => {
      const binding = this.bindings.get(row?.harnessId)
      if (!binding) return row
      const { model: _requestedModel, effort: _requestedEffort, ...run } = row
      return { ...run, ...binding, onAntigravity: true }
    })
    this.made = { from: runs, version: this.version, runs: marked }
    return { ...snapshot, runs: marked }
  }

  readonly has = (row: Row | null | undefined): boolean => this.isRouted(row)

  private readonly isRouted = (row: Row | null | undefined): boolean =>
    typeof row?.harnessId === 'string' && this.bindings.has(row.harnessId)
}
