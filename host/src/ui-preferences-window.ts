import { readUiSettingsFile } from 'hobkin/src/cli/ui-settings-reader.mjs'
import { isUiDriveSettingsAction, isUiDriveSettingsView, matchesSettingsReceipt, type LiveSettingsAction } from '#shared/protocol/ui-drive-settings.ts'
import type { SavedPreference, PreferenceWindowState } from './ui-preferences-http.ts'

type Binding = Pick<SavedPreference, 'home' | 'dataRoot' | 'epoch'>
type Port = {
  binding: () => Binding | null
  /** Existing per-owner UiDrive.run, with its one outstanding request and socket deadline. */
  run: (action: LiveSettingsAction, canonicalHome: string) => Promise<unknown>
  readVersion?: (root: string) => string
}
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** A committed settings write has its own outcome; this optional callback only attests
 * whether the exact same home/epoch/version landed in the admitted window. Never retry. */
export function preferenceWindowObserver({binding, run, readVersion = root => readUiSettingsFile(root).version}: Port) {
  return async (change: SavedPreference): Promise<PreferenceWindowState> => {
    const action = {kind: 'refresh-settings', key: change.key, version: change.version} as const
    if (!isUiDriveSettingsAction(action)) return 'unavailable'
    const current = (): PreferenceWindowState | null => {
      try {
        const now = binding()
        if (!now || now.home !== change.home || now.dataRoot !== change.dataRoot || now.epoch !== change.epoch) return 'stale'
        if (readVersion(now.dataRoot) !== change.version) return 'stale'
        return null
      } catch { return 'unavailable' }
    }
    const before = current()
    if (before) return before
    let result: unknown
    try { result = await run(action, change.home) } catch { return current() ?? 'unavailable' }
    const after = current()
    if (after) return after
    if (!record(result)) return 'unavailable'
    if (result.ok === false) return record(result.error) && result.error.code === 'stale' ? 'stale' : 'unavailable'
    if (result.ok !== true || result.home !== change.home || !isUiDriveSettingsView(result.view) || !matchesSettingsReceipt(action, result.view.settings)) return 'unavailable'
    return result.view.settings.status
  }
}
