import { isUiDriveSettingsAction, matchesSettingsReceipt, type LiveSettingsAction, type LiveSettingsReceipt, type LiveSettingsStatus, type UiDriveSettingsView } from '#shared/protocol/ui-drive-settings.ts'

type Observation = {
  screen: string; visible: boolean; owner: object | null; focus: string | null; overlay: string | null;
  overlayStack?: readonly string[]; surface?: string;
}
type Apply = (action: LiveSettingsAction, signal: AbortSignal) => Promise<LiveSettingsReceipt>
const usable = (view: Observation) => view.visible && view.owner !== null && view.screen !== 'connect' && view.screen !== 'unavailable'
const blocked = (view: Observation) => Boolean(view.overlay || view.overlayStack?.length || view.surface)

/** A private, request-only projection, independent of ordinary UI state/read. The drive
 * supplies the current revision and the existing authenticated request's abort signal. */
export async function runSettingsDriveAction(action: LiveSettingsAction, signal: AbortSignal, observe: () => Observation, revision: () => number, apply: Apply): Promise<UiDriveSettingsView | undefined> {
  if (!isUiDriveSettingsAction(action)) return undefined
  const identity = 'key' in action ? {kind: action.kind, key: action.key} : {kind: action.kind}
  const failure = (status: Exclude<LiveSettingsStatus, 'applied'>): UiDriveSettingsView => ({
    screen: 'unavailable', revision: revision(), visible: false, focus: null, overlay: null, selection: null,
    settings: {...identity, status},
  })
  if (signal.aborted) return failure('unavailable')
  const before = observe()
  if (!usable(before)) return failure('unavailable')
  if (blocked(before)) return failure('pending')
  let result: LiveSettingsReceipt
  try { result = await apply(action, signal) } catch { return failure('unavailable') }
  if (signal.aborted) return failure('unavailable')
  const receipt = {...identity, ...result}
  if (!matchesSettingsReceipt(action, receipt)) return failure('unavailable')
  if (receipt.status !== 'applied') return failure(receipt.status)
  const after = observe()
  if (!usable(after)) return failure('unavailable')
  if (blocked(after)) return failure('pending')
  if (action.kind === 'open-settings' && (after.screen !== 'settings' || after.focus !== 'screen')) return failure('pending')
  if (action.kind === 'close-settings' && (before.screen !== 'settings' || !result.returnedTo || after.screen !== result.returnedTo || before.owner === after.owner)) return failure('pending')
  return {
    screen: action.kind === 'open-settings' ? 'settings' : action.kind === 'close-settings' && result.returnedTo ? result.returnedTo : 'settings-preference', revision: revision(), visible: true,
    focus: action.kind === 'open-settings' ? 'screen' : null, overlay: null, selection: null, settings: receipt,
  }
}
