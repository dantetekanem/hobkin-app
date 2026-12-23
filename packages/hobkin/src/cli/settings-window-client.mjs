// Closed settings-specific portion of the private UiDrive request and receipt. Pure so
// the packaged CLI, the host and the renderer can use the same grammar.
import { isSoundPreviewResult } from './sound-preview-contract.mjs';
import { getPreferenceSchema, isPreference, isPreferenceVersion } from './ui-preferences-contract.mjs';
import { isLaunchHintKey, isMountedLaunchHint } from './launch-defaults-projection.mjs';

export const SETTINGS_SECTION_LABELS = Object.freeze({
  appearance: 'Day and night', models: 'Models', agents: 'Agents at once', browser: 'Browser',
  review: 'Reviews', personalization: 'Personalization', integrations: 'Integrations', sound: 'Sound',
  movement: 'Movement', 'system-monitor': 'System monitor', voice: 'Voice mode', providers: 'Agent providers', 'provider-claude-code': 'Claude Code', 'provider-antigravity': 'Antigravity', privacy: 'What leaves this Mac',
  backup: 'Backup', subscriptions: 'Subscriptions', keyboard: 'Keys', type: 'Type', budget: 'Daily budget',
  pet: 'Pet', messages: 'Message rendering', 'working-verbs': 'Working verbs', 'open-by-default': 'Open by default',
  'background-opacity': 'Background opacity', dream: 'Dreaming', 'catch-up': 'Catch-up', 'short-reports': 'Short reports',
  compute: 'External compute', 'external-compute': 'External compute',
});
export const SETTINGS_SECTIONS = Object.freeze(Object.keys(SETTINGS_SECTION_LABELS));
export const settingsSection = value => typeof value === 'string' && Object.hasOwn(SETTINGS_SECTION_LABELS, value);
// Local mirrors (including privacy/work flags) are not effective window preferences.
const isRefreshPreferenceKey = key => getPreferenceSchema(key)?.source === 'window-preference';
export const isLivePreferenceKey = key => isRefreshPreferenceKey(key) || isLaunchHintKey(key);
const effective = (key, value) => isLaunchHintKey(key) ? isMountedLaunchHint(key, value) : isRefreshPreferenceKey(key) && (isPreference(key, value) || (value === null && getPreferenceSchema(key).default === null));
const record = value => !!value && typeof value === 'object' && !Array.isArray(value);
const keys = (value, ...names) => record(value) && Object.keys(value).length === names.length && names.every(name => Object.hasOwn(value, name));
const statuses = ['applied', 'pending', 'stale', 'unavailable'];
export const isSettingsReturnScreen = value => ['home','reports','routines','actions','reviews','work','world','yolo','ludicrous','project','proof','agent','mind','digest','review','canvas','integration-screen'].includes(value);
export function isUiDriveSettingsAction(a) {
  if (!record(a)) return false;
  switch (a.kind) {
    case 'refresh-settings': return keys(a, 'kind', 'key', 'version') && isRefreshPreferenceKey(a.key) && isPreferenceVersion(a.version);
    case 'close-settings': case 'sound-preview': return keys(a, 'kind');
    case 'open-settings': return keys(a, 'kind') || (keys(a, 'kind', 'section') && settingsSection(a.section));
    case 'read-setting': return keys(a, 'kind', 'key') && isLivePreferenceKey(a.key);
    default: return false;
  }
}
export function isUiDriveSettingsReceipt(r) {
  if (!record(r) || !statuses.includes(r.status)) return false;
  if (r.kind === 'open-settings') return keys(r, 'kind', 'status') || (r.status === 'applied' && keys(r, 'kind', 'status', 'section') && settingsSection(r.section));
  if (r.kind === 'close-settings') return r.status === 'applied' ? keys(r, 'kind', 'status', 'returnedTo') && isSettingsReturnScreen(r.returnedTo) : keys(r, 'kind', 'status');
  if (r.kind === 'sound-preview') return r.status === 'applied' ? keys(r,'kind','status','preview') && isSoundPreviewResult(r.preview) : keys(r,'kind','status');
  if (!isLivePreferenceKey(r.key)) return false;
  if (r.kind === 'refresh-settings') return isRefreshPreferenceKey(r.key) && (r.status === 'applied' ? keys(r, 'kind', 'status', 'key', 'version') && isPreferenceVersion(r.version) : keys(r, 'kind', 'status', 'key'));
  if (r.kind === 'read-setting') return r.status === 'applied' ? keys(r, 'kind', 'status', 'key', 'value') && effective(r.key, r.value) : keys(r, 'kind', 'status', 'key');
  return false;
}
export function matchesSettingsReceipt(a, r) {
  if (!isUiDriveSettingsAction(a) || !isUiDriveSettingsReceipt(r) || a.kind !== r.kind || a.key !== r.key) return false;
  if (r.status !== 'applied') return true;
  return a.kind === 'refresh-settings' ? r.version === a.version : a.kind === 'open-settings' ? r.section === a.section : true;
}
/** No ordinary read may carry this receipt. The dedicated view never contains page text,
 * controls or selection; the refresh/read screen indicates evidence, not navigation. */
export function isUiDriveSettingsView(v) {
  if (!keys(v, 'screen', 'revision', 'visible', 'focus', 'overlay', 'selection', 'settings') || !Number.isSafeInteger(v.revision) || v.revision < 0 || v.overlay !== null || v.selection !== null || !isUiDriveSettingsReceipt(v.settings)) return false;
  const { kind, status } = v.settings;
  if (status !== 'applied') return v.screen === 'unavailable' && v.visible === false && v.focus === null;
  return v.visible === true && (kind === 'open-settings' ? v.screen === 'settings' && v.focus === 'screen' : v.screen === (kind === 'close-settings' ? v.settings.returnedTo : 'settings-preference') && v.focus === null);
}
/** Used by CLI receipt projection, never a generic API response parser. */
export function projectSettingsWindowView(action, view, token) {
  if (!isUiDriveSettingsView(view) || !matchesSettingsReceipt(action, view.settings) || (typeof token === 'string' && token.length > 0 && JSON.stringify(view).includes(token))) throw Error('Invalid UI settings receipt from Hobkin host.');
  return view;
}
