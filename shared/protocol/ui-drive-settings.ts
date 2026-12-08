// The pure grammar is packaged with the CLI, and used unchanged by host and UI.
export {
  SETTINGS_SECTION_LABELS, SETTINGS_SECTIONS, settingsSection, isLivePreferenceKey, isUiDriveSettingsAction,
  isUiDriveSettingsReceipt, matchesSettingsReceipt, isUiDriveSettingsView,
  type SettingsSection, type LiveSettingsAction, type LiveSettingsStatus, type LiveSettingsReceipt,
  type UiDriveSettingsReceipt, type UiDriveSettingsView,
} from 'hobkin/src/cli/settings-window-client.mjs'
