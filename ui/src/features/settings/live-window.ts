import { isUiDriveSettingsAction, type LiveSettingsAction, type LiveSettingsReceipt, type SettingsSection } from '#shared/protocol/ui-drive-settings.ts'
export type { LiveSettingsAction, LiveSettingsReceipt } from '#shared/protocol/ui-drive-settings.ts'
import { overlayOpen } from '../../app/key-page.ts'
import { useView } from '../../app/view-store.ts'
import { hostStore } from '../../lib/host/client.ts'
import { applyFileSettingsVersion, readFileSettingsLive } from './start-file-sync.ts'
import { focusMountedSettings } from './section-navigation.ts'

let opening = false

async function openSettings(section: SettingsSection | undefined, signal: AbortSignal): Promise<LiveSettingsReceipt['status']> {
  if (opening) return 'pending'
  const host = hostStore.getState()
  const current = () => !signal.aborted && !document.hidden && document.hasFocus() && !!host.home && hostStore.getState().link === 'open' &&
    hostStore.getState().home === host.home && hostStore.getState().epoch === host.epoch
  if (!current()) return 'unavailable'
  const blocked = () => {
    const view = useView.getState()
    const protectedCanvas = document.querySelector('[data-active-canvas-screen] [data-ui-drive-hold], [data-canvas-browser-area]')
    return view.spotlight || view.veil !== null || overlayOpen(document) || Boolean(protectedCanvas?.getClientRects().length)
  }
  if (blocked()) return 'pending'
  // Do not take the keyboard from a settings text edit or an open dialog.
  if (document.activeElement?.closest('[data-settings-root]') && document.activeElement.matches('input, textarea, [contenteditable="true"]')) return 'pending'
  opening = true
  try {
    return await new Promise<LiveSettingsReceipt['status']>(resolve => {
      let done = false
      let stopView = () => {}, stopHost = () => {}
      let frame: number | undefined
      const finish = (status: LiveSettingsReceipt['status']) => {
        if (done) return
        done = true
        observer.disconnect()
        stopView(); stopHost(); clearTimeout(timer)
        if (frame !== undefined) cancelAnimationFrame(frame)
        signal.removeEventListener('abort', abort)
        for (const event of ['pointerdown', 'keydown', 'input', 'visibilitychange']) document.removeEventListener(event, cancel, true)
        resolve(status)
      }
      const cancel = () => finish('pending')
      const abort = () => finish('unavailable')
      const check = () => {
        frame = undefined
        if (!current()) { finish('unavailable'); return }
        if (blocked() || useView.getState().screen !== 'settings') { finish('pending'); return }
        if (focusMountedSettings(document, section)) finish('applied')
      }
      const schedule = () => { if (!done && frame === undefined) frame = requestAnimationFrame(check) }
      const observer = new MutationObserver(schedule)
      const timer = setTimeout(() => finish('unavailable'), 2500)
      observer.observe(document.body, { childList: true, subtree: true, attributes: true,
        attributeFilter: ['data-active-canvas-screen', 'data-ui-drive-content', 'style', 'hidden', 'inert', 'aria-hidden', 'data-base-ui-inert'] })
      for (const event of ['pointerdown', 'keydown', 'input', 'visibilitychange']) document.addEventListener(event, cancel, true)
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) { abort(); return }
      stopHost = hostStore.subscribe(schedule)
      // Use the overlay's opener, which retains the screen and trail under Settings.
      if (useView.getState().screen !== 'settings') useView.getState().toggleSettings()
      stopView = useView.subscribe(schedule)
      schedule()
    })
  } finally { opening = false }
}

/** Closed binding for the host's admitted main-window request. No arbitrary path, selector or value is passed across. */
export async function applyLiveSettings(action: LiveSettingsAction, signal: AbortSignal): Promise<LiveSettingsReceipt> {
  if (signal.aborted || !isUiDriveSettingsAction(action)) return { status: 'unavailable' }
  if (action.kind === 'read-setting') return readFileSettingsLive(action.key, signal)
  if (action.kind === 'refresh-settings') {
    const status = await applyFileSettingsVersion(action.key, action.version, signal)
    return status === 'applied' ? { status, version: action.version } : { status }
  }
  if (action.kind === 'open-settings') {
    const status = await openSettings(action.section, signal)
    return status === 'applied' && action.section ? { status, section: action.section } : { status }
  }
  return { status: 'unavailable' }
}
