/** Only durable window choices cross this boundary, never a whole store, receipt, approval or credential. */
export const MAIN_SETTINGS_KEYS = [
  'movement', 'sound', 'soundStyle', 'messageReveal', 'typeFace', 'fontSize', 'pet', 'customPets',
  'agents', 'dailyTokens', 'usageEvents', 'feedback', 'screensOutOfMenu', 'backgroundOpacity',
  'openByDefault', 'reviewView', 'reviewGraphFlow', 'workingVerbs', 'toolColors',
] as const

export const SETTINGS_KEYS = [...MAIN_SETTINGS_KEYS, 'themeChoice', 'reviewOrder', 'conversationWidth', 'routines', 'reviewPanel', 'newHobkin', 'lastCompute'] as const

export interface SettingsFile {
  version: string
  /** Null for a missing file, a partial set of preferences otherwise. */
  values: Record<string, unknown> | null
}
