import type { PreferenceValue } from './ui-preferences-contract.mjs';
export const SETTINGS_SECTION_LABELS: Readonly<Record<'appearance' | 'models' | 'agents' | 'browser' | 'review' | 'personalization' | 'integrations' | 'sound' | 'movement' | 'voice' | 'providers' | 'provider-claude-code' | 'provider-antigravity' | 'privacy' | 'backup' | 'subscriptions' | 'keyboard' | 'type' | 'budget' | 'pet' | 'messages' | 'working-verbs' | 'open-by-default' | 'background-opacity' | 'dream' | 'catch-up' | 'short-reports' | 'compute' | 'external-compute', string>>;
export type SettingsSection = keyof typeof SETTINGS_SECTION_LABELS;
export const SETTINGS_SECTIONS: readonly SettingsSection[];
export type LiveSettingsAction =
  | {kind: 'refresh-settings'; key: string; version: string}
  | {kind: 'read-setting'; key: string}
  | {kind: 'open-settings'; section?: SettingsSection};
export type LiveSettingsStatus = 'applied' | 'pending' | 'stale' | 'unavailable';
export type LiveSettingsReceipt = {status: LiveSettingsStatus; version?: string; section?: string; value?: PreferenceValue | null};
export type UiDriveSettingsReceipt =
  | {kind: 'refresh-settings'; key: string; status: 'applied'; version: string}
  | {kind: 'read-setting'; key: string; status: 'applied'; value: PreferenceValue | null}
  | {kind: 'open-settings'; status: 'applied'; section?: SettingsSection}
  | {kind: 'refresh-settings' | 'read-setting'; key: string; status: Exclude<LiveSettingsStatus, 'applied'>}
  | {kind: 'open-settings'; status: Exclude<LiveSettingsStatus, 'applied'>};
export type UiDriveSettingsView = {screen: 'settings' | 'settings-preference' | 'unavailable'; revision: number; visible: boolean; focus: 'screen' | null; overlay: null; selection: null; settings: UiDriveSettingsReceipt};
export function settingsSection(value: unknown): value is SettingsSection;
export function isLivePreferenceKey(key: unknown): key is string;
export function isUiDriveSettingsAction(action: unknown): action is LiveSettingsAction;
export function isUiDriveSettingsReceipt(receipt: unknown): receipt is UiDriveSettingsReceipt;
export function matchesSettingsReceipt(action: unknown, receipt: unknown): receipt is UiDriveSettingsReceipt;
export function isUiDriveSettingsView(view: unknown): view is UiDriveSettingsView;
export function projectSettingsWindowView(action: unknown, view: unknown, token?: string): UiDriveSettingsView;
