import { mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'

/**
 * The runs the host sent to Claude Code (033-claude-code-agents), so the window can tell them apart. hobkin's own record
 * of a run says Pi, because the host routes inside the harness hobkin is given (`route.ts`), so the host marks each such
 * run of the snapshot `onClaudeCode` on its way to the window, by the harness id the route was given. When given a
 * `file` path, the bounded map persists across host restarts.
 */

interface Row {
  harnessId?: unknown
}

export type ReportBinding = (model: string | null, effort: string | null) => void

export class ClaudeRuns {
  /** One binding per launch; a new launch may reuse a waiting run's harness id. */
  private readonly bindings = new Map<string, { model?: string; effort?: string }>()
  private readonly most: number
  private readonly onChange?: () => void
  private readonly file?: string
  /** Reuse the projected rows until their source or a launch's binding changes. */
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
        const binding: { model?: string; effort?: string } = {}
        if (typeof row.model === 'string' && row.model) binding.model = row.model
        if (typeof row.effort === 'string' && row.effort) binding.effort = row.effort
        this.bindings.set(id, binding)
      }
    } catch {
      // Missing or unreadable file starts empty.
    }
  }

  private save(): void {
    if (!this.file) return
    try {
      const folder = dirname(this.file)
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      const temp = join(folder, `.claude-runs.${randomUUID()}.tmp`)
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
      // Persistence never fails routing.
    }
  }

  /** The route sent the run with this harness id to Claude Code. */
  readonly routed = (harnessId: string): ReportBinding => {
    const binding: { model?: string; effort?: string } = {}
    this.bindings.delete(harnessId)
    this.bindings.set(harnessId, binding)
    for (const oldest of this.bindings.keys()) {
      if (this.bindings.size <= this.most) break
      this.bindings.delete(oldest)
    }
    this.changed()
    return (model, effort) => {
      if (this.bindings.get(harnessId) !== binding) return
      const id = model ? `claude-code/${model}` : undefined
      const level = effort ?? undefined
      if (binding.model === id && binding.effort === level) return
      binding.model = id
      binding.effort = level
      this.changed()
    }
  }

  onPi(harnessId: string): void {
    if (this.bindings.delete(harnessId)) this.changed()
  }

  private changed(): void {
    this.version++
    this.save()
    this.onChange?.()
  }

  /**
   * The snapshot with each run the host sent to Claude Code marked. The same snapshot while none of its runs is, and the
   * same rows while hobkin's rows and the routed runs stay the same, so the window is not sent them again.
   */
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
      return { ...run, ...binding, onClaudeCode: true }
    })
    this.made = { from: runs, version: this.version, runs: marked }
    return { ...snapshot, runs: marked }
  }

  /** Whether the route sent this row's run to Claude Code, for the host's own handlers. */
  readonly has = (row: Row | null | undefined): boolean => this.isRouted(row)

  /** A row of a run the route sent to Claude Code. */
  private readonly isRouted = (row: Row | null | undefined): boolean => typeof row?.harnessId === 'string' && this.bindings.has(row.harnessId)
}
