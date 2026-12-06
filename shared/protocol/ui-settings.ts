/** Only durable window choices cross this boundary, never a whole store, receipt, approval or credential. */
export const MAIN_SETTINGS_KEYS = [
  'movement', 'animationIdleSeconds', 'sound', 'soundStyle', 'soundQuietHours', 'messageReveal', 'typeFace', 'fontSize', 'pet', 'customPets',
  'agents', 'dailyTokens', 'usageEvents', 'feedback', 'screensOutOfMenu', 'backgroundOpacity',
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
