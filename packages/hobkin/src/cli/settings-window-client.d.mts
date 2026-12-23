import type { SoundPreviewResult } from './sound-preview-contract.mjs';
import type { PreferenceValue } from './ui-preferences-contract.mjs';
import type { MountedLaunchHint } from './launch-defaults-projection.mjs';
export const SETTINGS_SECTION_LABELS: Readonly<Record<'appearance' | 'models' | 'agents' | 'browser' | 'review' | 'personalization' | 'integrations' | 'sound' | 'movement' | 'system-monitor' | 'voice' | 'providers' | 'provider-claude-code' | 'provider-antigravity' | 'privacy' | 'backup' | 'subscriptions' | 'keyboard' | 'type' | 'budget' | 'pet' | 'messages' | 'working-verbs' | 'open-by-default' | 'background-opacity' | 'dream' | 'catch-up' | 'short-reports' | 'compute' | 'external-compute', string>>;
export type SettingsSection = keyof typeof SETTINGS_SECTION_LABELS;
export const SETTINGS_SECTIONS: readonly SettingsSection[];
export type LiveSettingsAction =
  | {kind: 'refresh-settings'; key: string; version: string}
  | {kind: 'read-setting'; key: string}
  | {kind: 'open-settings'; section?: SettingsSection}
  | {kind: 'close-settings' | 'sound-preview'};
export type LiveSettingsStatus = 'applied' | 'pending' | 'stale' | 'unavailable';
export type LiveSettingsReceipt = {status: LiveSettingsStatus; version?: string; section?: string; value?: PreferenceValue | MountedLaunchHint | null; returnedTo?: SettingsReturnScreen; preview?: SoundPreviewResult};
export type UiDriveSettingsReceipt =
  | {kind: 'refresh-settings'; key: string; status: 'applied'; version: string}
  | {kind: 'read-setting'; key: string; status: 'applied'; value: PreferenceValue | MountedLaunchHint | null}
  | {kind: 'open-settings'; status: 'applied'; section?: SettingsSection}
  | {kind: 'refresh-settings' | 'read-setting'; key: string; status: Exclude<LiveSettingsStatus, 'applied'>}
  | {kind: 'close-settings'; status: 'applied'; returnedTo: SettingsReturnScreen}
  | {kind: 'sound-preview'; status: 'applied'; preview: SoundPreviewResult}
  | {kind: 'open-settings' | 'close-settings' | 'sound-preview'; status: Exclude<LiveSettingsStatus, 'applied'>};
export type SettingsReturnScreen = 'home'|'reports'|'routines'|'actions'|'reviews'|'work'|'world'|'yolo'|'ludicrous'|'project'|'proof'|'agent'|'mind'|'digest'|'review'|'canvas'|'integration-screen';
export function isSettingsReturnScreen(value:unknown):value is SettingsReturnScreen;
export type UiDriveSettingsView = {screen: 'settings' | 'settings-preference' | 'unavailable' | SettingsReturnScreen; revision: number; visible: boolean; focus: 'screen' | null; overlay: null; selection: null; settings: UiDriveSettingsReceipt};
export function settingsSection(value: unknown): value is SettingsSection;
export function isLivePreferenceKey(key: unknown): key is string;
export function isUiDriveSettingsAction(action: unknown): action is LiveSettingsAction;
export function isUiDriveSettingsReceipt(receipt: unknown): receipt is UiDriveSettingsReceipt;
export function matchesSettingsReceipt(action: unknown, receipt: unknown): receipt is UiDriveSettingsReceipt;
export function isUiDriveSettingsView(view: unknown): view is UiDriveSettingsView;
export function projectSettingsWindowView(action: unknown, view: unknown, token?: string): UiDriveSettingsView;
