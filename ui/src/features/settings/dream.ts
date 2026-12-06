import { create } from 'zustand'
import { DEFAULT_DREAM_SETTINGS, type DreamMode, type DreamPatch, type DreamStatus } from '#shared/protocol/dream.ts'
import { runCommand } from '../../lib/host/client.ts'

/**
 * Dreaming settings store for Settings → Dreaming.
 * Keeps optimistic UI responsiveness while reflecting live host progress and rollback state.
 */

export const SAMPLE_DREAM: DreamStatus = {
  settings: DEFAULT_DREAM_SETTINGS,
  running: false,
  mode: null,
  phase: null,
  progress: null,
  foundationCompleted: false,
  foundationCompletedAt: null,
  lastDreamAt: null,
  lastDreamId: null,
  lastSummary: null,
  canUndo: false,
  compiledRoutines: 0,
  pendingRecalibration: null,
  openRecalibrationHobkinId: null,
  lastError: null,
}

export function dreamHeading(status: DreamStatus): string {
  if (status.running) {
    if (status.progress) return `${status.mode === 'foundation' ? 'Foundation dream' : 'Dreaming'} (${status.progress.done}/${status.progress.total})`
    return status.mode === 'foundation' ? 'Foundation dreaming…' : status.mode === 'history' ? 'Rebuilding from history…' : 'Dreaming now…'
  }
  if (!status.settings.enabled) return 'Off'
  if (status.settings.schedule === 'quiet') return 'Quiet hours'
  if (status.settings.schedule === 'daily') return `Daily at ${status.settings.dailyAt}`
  return status.settings.onReports ? 'After reports' : 'Manual only'
}

export function parseDreamTime(text: string): string | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/.exec(text.trim())
  return match ? `${match[1]}:${match[2]}` : null
}

interface DreamStoreState {
  status: DreamStatus | null
  notice: string | null
  problem: string | null
  busy: boolean
  load: () => Promise<void>
  change: (patch: DreamPatch) => Promise<void>
  run: (options?: { mode?: DreamMode; days?: number | null }) => Promise<void>
  undo: (dreamId?: string) => Promise<void>
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error))

let sequence = 0

export const useDream = create<DreamStoreState>()((set, get) => ({
  status: null,
  notice: null,
  problem: null,
  busy: false,
  load: async () => {
    const before = sequence
    const previous = get().status
    try {
      const status = await runCommand('dream.read')
      if (sequence === before) {
        const finishedOrUpdated = Boolean(
          (previous?.running && !status.running)
          || (status.lastDreamId && status.lastDreamId !== previous?.lastDreamId)
          || status.lastError,
        )
        set({ status, problem: null, ...(finishedOrUpdated ? { notice: null } : {}) })
      }
    } catch (error) {
      if (sequence === before) set({ problem: reason(error) })
    }
  },
  change: async (patch) => {
    const turn = ++sequence
    const before = get().status
    if (before) {
      const optimistic: DreamStatus = {
        ...before,
        settings: {
          ...before.settings,
          ...patch,
          sources: patch.sources ? { ...before.settings.sources, ...patch.sources } : before.settings.sources,
        },
      }
      set({ status: optimistic, problem: null })
    }
    try {
      const saved = await runCommand('dream.set', patch)
      if (turn === sequence) set({ status: saved, problem: null })
    } catch (error) {
      if (turn === sequence) set({ status: before, problem: `Not saved: ${reason(error)}` })
    }
  },
  run: async (options = {}) => {
    set({ busy: true, problem: null })
    try {
      const result = await runCommand('dream.run', options)
      set({ notice: result.message, busy: false })
      await get().load()
    } catch (error) {
      set({ problem: reason(error), busy: false })
    }
  },
  undo: async (dreamId) => {
    set({ busy: true, problem: null })
    try {
      const result = await runCommand('dream.undo', dreamId ? { dreamId } : {})
      set({ notice: result.message, busy: false })
      await get().load()
    } catch (error) {
      set({ problem: reason(error), busy: false })
    }
  },
}))
