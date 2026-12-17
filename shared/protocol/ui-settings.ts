/** Only durable window choices cross this boundary, never a whole store, receipt, approval or credential. */
export const MAIN_SETTINGS_KEYS = [
  'movement', 'animationIdleSeconds', 'sound', 'soundStyle', 'soundQuietHours', 'dictationScreenCapture', 'messageReveal', 'typeFace', 'fontSize', 'pet', 'customPets',
  'agents', 'dailyTokens', 'usageEvents', 'feedback', 'screensOutOfMenu', 'backgroundOpacity', 'backgroundBlur',
  'openByDefault', 'reviewView', 'reviewGraphFlow', 'workingVerbs', 'toolColors',
] as const

export const SETTINGS_KEYS = [...MAIN_SETTINGS_KEYS, 'themeChoice', 'reviewOrder', 'conversationWidth', 'routines', 'reviewPanel', 'newHobkin', 'lastCompute'] as const

export interface SettingsFile {
  version: string
  /** Null for a missing file, a partial set of preferences otherwise. */
  values: Record<string, unknown> | null
}

/** Local clock window during which Hobkin keeps all sounds and notification chimes silent. */
export interface SoundQuietHours {
  enabled: boolean
  /** 24-hour local HH:MM start time, inclusive. */
  start: string
  /** 24-hour local HH:MM end time, exclusive. May be earlier than start for overnight ranges. */
  end: string
}

export const DEFAULT_SOUND_QUIET_HOURS: SoundQuietHours = Object.freeze({ enabled: false, start: '22:00', end: '08:00' })

const CLOCK_HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/

export function validClockTime(value: unknown): value is string {
  return typeof value === 'string' && CLOCK_HHMM.test(value)
}

export function readSoundQuietHours(value: unknown): SoundQuietHours {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...DEFAULT_SOUND_QUIET_HOURS }
  const raw = value as Record<string, unknown>
  return {
    enabled: raw.enabled === true,
    start: validClockTime(raw.start) ? raw.start : DEFAULT_SOUND_QUIET_HOURS.start,
    end: validClockTime(raw.end) ? raw.end : DEFAULT_SOUND_QUIET_HOURS.end,
  }
}

function clockMinutes(clock: string): number {
  const match = CLOCK_HHMM.exec(clock)
  return match ? Number(match[1]) * 60 + Number(match[2]) : -1
}

/** Whether `now` falls inside the configured local quiet-hours window. Equal start and end describe an empty window. */
export function inSoundQuietHours(quiet: SoundQuietHours, now: Date | number = new Date()): boolean {
  if (!quiet.enabled) return false
  const start = clockMinutes(quiet.start)
  const end = clockMinutes(quiet.end)
  if (start < 0 || end < 0 || start === end) return false
  const date = typeof now === 'number' ? new Date(now) : now
  const minute = date.getHours() * 60 + date.getMinutes()
  return start < end ? minute >= start && minute < end : minute >= start || minute < end
}

/** Seconds without input before endless window animations rest. */
export const ANIMATION_IDLE = { min: 1, max: 300, initial: 30 } as const

export function validAnimationIdleSeconds(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= ANIMATION_IDLE.min && value <= ANIMATION_IDLE.max
}

/** Backdrop blur radius behind a translucent window (macOS points). Opaque windows always disable blur (0). */
export const BACKGROUND_BLUR = { initial: 20, choices: [0, 6, 12, 20] as const } as const
export type BackgroundBlur = (typeof BACKGROUND_BLUR.choices)[number]

export function validBackgroundBlur(value: unknown): value is BackgroundBlur {
  return typeof value === 'number' && (BACKGROUND_BLUR.choices as readonly number[]).includes(value)
}

export function readBackgroundBlur(value: unknown): BackgroundBlur {
  return validBackgroundBlur(value) ? value : BACKGROUND_BLUR.initial
}

/** Settings for local dictation screen capture (rate and temporary folder retention). */
export interface DictationScreenCaptureSettings {
  /** Screenshots per second: 0.5 (every 2s) to 2.0 (twice per second). Default 1.0. */
  fps: number
  /** Auto-cleanup retention in minutes: 15 to 240. Default 60 (1 hour). */
  cleanupMinutes: number
}

export const DICTATION_CAPTURE_FPS = {
  min: 0.5,
  max: 2,
  step: 0.5,
  initial: 1,
  choices: [0.5, 1, 2] as const,
} as const

export const DICTATION_CLEANUP_MINUTES = {
  min: 15,
  max: 240,
  step: 15,
  initial: 60,
  choices: [30, 60, 120, 240] as const,
} as const

export const DEFAULT_DICTATION_SCREEN_CAPTURE: DictationScreenCaptureSettings = Object.freeze({
  fps: DICTATION_CAPTURE_FPS.initial,
  cleanupMinutes: DICTATION_CLEANUP_MINUTES.initial,
})

export function validDictationCaptureFps(value: unknown): value is number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < DICTATION_CAPTURE_FPS.min || value > DICTATION_CAPTURE_FPS.max) {
    return false
  }
  const snapped = Math.round((DICTATION_CAPTURE_FPS.min + Math.round((value - DICTATION_CAPTURE_FPS.min) / DICTATION_CAPTURE_FPS.step) * DICTATION_CAPTURE_FPS.step) * 100) / 100
  return value === snapped
}

export function validDictationCleanupMinutes(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= DICTATION_CLEANUP_MINUTES.min && value <= DICTATION_CLEANUP_MINUTES.max && (value - DICTATION_CLEANUP_MINUTES.min) % DICTATION_CLEANUP_MINUTES.step === 0
}

export function readDictationScreenCapture(value: unknown): DictationScreenCaptureSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...DEFAULT_DICTATION_SCREEN_CAPTURE }
  const raw = value as Record<string, unknown>
  return {
    fps: validDictationCaptureFps(raw.fps) ? raw.fps : DEFAULT_DICTATION_SCREEN_CAPTURE.fps,
    cleanupMinutes: validDictationCleanupMinutes(raw.cleanupMinutes) ? raw.cleanupMinutes : DEFAULT_DICTATION_SCREEN_CAPTURE.cleanupMinutes,
  }
}
