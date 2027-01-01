/**
 * Protocol shapes for Hobkin Dreaming:
 * - Settings stored in `<home>/config.json` under `dream`.
 * - Runtime status, historical backfill progress, rollback state, and staged Morning Recalibration.
 */

export const DREAM_SCHEDULES = ['quiet', 'daily', 'manual'] as const
export type DreamSchedule = (typeof DREAM_SCHEDULES)[number]

export const DREAM_TIERS = ['fast', 'mid', 'high'] as const
export type DreamTier = (typeof DREAM_TIERS)[number]

export const DREAM_MODES = ['incremental', 'history', 'foundation'] as const
export type DreamMode = (typeof DREAM_MODES)[number]

export interface DreamSources {
  routines: boolean
  telemetry: boolean
  projects: boolean
  privateMemories: boolean
}

export interface DreamSettings {
  enabled: boolean
  onReports: boolean
  schedule: DreamSchedule
  dailyAt: string
  tier: DreamTier
  sources: DreamSources
  autoApply: boolean
  recalibration: boolean
  recalibrationThreshold: number
}

export interface DreamPatch {
  enabled?: boolean
  onReports?: boolean
  schedule?: DreamSchedule
  dailyAt?: string
  tier?: DreamTier
  sources?: Partial<DreamSources>
  autoApply?: boolean
  recalibration?: boolean
  recalibrationThreshold?: number
}

export interface DreamProgress {
  done: number
  total: number
  label: string
}

export interface PendingRecalibration {
  day: string
  dreamId: string
  briefPath: string
  count: number
  titles: string[]
  createdAt: string
  mode?: DreamMode
  trigger?: 'manual' | 'scheduled'
}

export interface DreamStatus {
  settings: DreamSettings
  running: boolean
  mode: DreamMode | null
  phase: string | null
  progress: DreamProgress | null
  foundationCompleted: boolean
  foundationCompletedAt: string | null
  lastDreamAt: string | null
  lastDreamId: string | null
  lastSummary: string | null
  canUndo: boolean
  compiledRoutines: number
  pendingRecalibration: PendingRecalibration | null
  openRecalibrationHobkinId: string | null
  lastError: string | null
}

export interface DreamRunResult {
  started: boolean
  message: string
}

export interface DreamUndoResult {
  ok: true
  dreamId: string
  restoredRoutines: number
  undoneMemories: number
  skipped: string[]
  message: string
}

export const DEFAULT_DREAM_SETTINGS: DreamSettings = {
  enabled: false,
  onReports: true,
  schedule: 'quiet',
  dailyAt: '03:00',
  tier: 'mid',
  sources: {
    routines: true,
    telemetry: true,
    projects: true,
    privateMemories: false,
  },
  autoApply: true,
  recalibration: true,
  recalibrationThreshold: 3,
}
