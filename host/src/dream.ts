import type { DreamMode, DreamPatch, DreamRunResult, DreamStatus, DreamUndoResult } from '#shared/protocol/dream.ts'
import { Unavailable, type HostHandlers } from './commands.ts'

/**
 * Host RPC bridge for Hobkin Dreaming (`dream.read`, `dream.set`, `dream.run`, `dream.undo`).
 * Loaded lazily so older hobkin packages without `dream.mjs` still allow the host to start cleanly.
 */

export interface DreamRuntime {
  readDream?: (root: string) => Promise<DreamStatus> | DreamStatus
  setDream?: (root: string, patch: DreamPatch) => Promise<DreamStatus> | DreamStatus
  startDream?: (root: string, app: unknown, options?: { trigger?: 'manual' | 'scheduled'; mode?: DreamMode; days?: number | null }) => Promise<DreamRunResult> | DreamRunResult
  undoDream?: (root: string, dreamId?: string) => Promise<DreamUndoResult> | DreamUndoResult
}

export async function loadHobkinDream(): Promise<DreamRuntime> {
  try {
    return (await import('hobkin/src/cli/dream.mjs')) as DreamRuntime
  } catch {
    return {}
  }
}

export interface DreamApp {
  runtime: { directory: string }
  refresh?: () => Promise<unknown>
}

export interface DreamSeat {
  app: () => DreamApp
  runtime?: () => Promise<DreamRuntime> | DreamRuntime
}

const UNAVAILABLE = 'This hobkin does not support dreaming yet. Update hobkin.'

export function dreamHandlers({ app, runtime = loadHobkinDream }: DreamSeat): Pick<HostHandlers, 'dream.read' | 'dream.set' | 'dream.run' | 'dream.undo'> {
  const refresh = (current: DreamApp) => current.refresh?.().catch(() => {})
  return {
    'dream.read': async () => {
      const { readDream } = await runtime()
      if (!readDream) throw new Unavailable(UNAVAILABLE)
      return readDream(app().runtime.directory)
    },
    'dream.set': async (patch) => {
      const { setDream } = await runtime()
      if (!setDream) throw new Unavailable(UNAVAILABLE)
      const current = app()
      const saved = await setDream(current.runtime.directory, patch)
      await refresh(current)
      return saved
    },
    'dream.run': async (args) => {
      const { startDream } = await runtime()
      if (!startDream) throw new Unavailable(UNAVAILABLE)
      const current = app()
      const result = await startDream(current.runtime.directory, current, {
        trigger: 'manual',
        mode: args?.mode ?? 'incremental',
        days: args?.days === undefined ? 30 : args.days,
      })
      await refresh(current)
      return result
    },
    'dream.undo': async (args) => {
      const { undoDream } = await runtime()
      if (!undoDream) throw new Unavailable(UNAVAILABLE)
      const current = app()
      const result = await undoDream(current.runtime.directory, args?.dreamId)
      await refresh(current)
      return result
    },
  }
}
