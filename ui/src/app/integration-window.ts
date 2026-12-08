import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useSettings } from '@/features/settings/store.ts'
import { partScreens, type PartScreen } from '@/integration/screens.ts'
import { screens } from './screens.ts'
import type { ShellLanding, UiDriveObservation } from './ui-drive.ts'
import { useView } from './view-store.ts'

type Drawn = (node: Element | null | undefined) => node is HTMLElement

/** A successful Canvas content commit, not a route prediction or a marker supplied by a part. */
export const mountedIntegrationContent = new WeakMap<object, PartScreen>()

/** Resolve only an unambiguous screen admitted by the live window and its current host catalog. */
export function integrationDestination(id: string, screen?: string): PartScreen | undefined {
  const host = hostStore.getState()
  if (!isLive(host) || !host.snapshotReady || host.snapshot.connection !== 'connected') return
  const entry = host.integrationCatalog?.filter(row => row.id === id)
  if (entry?.length !== 1 || !entry[0]?.running) return
  const candidates = partScreens().filter(row => row.integration === id && (screen === undefined || row.id === screen))
  if (candidates.length !== 1) return
  const candidate = candidates[0]!
  // Includes collisions with built-in screen IDs and with another part's screen.
  if (screens().filter(row => row.id === candidate.id).length !== 1) return
  return candidate
}

const samePart = (a: PartScreen | undefined, b: PartScreen) => a?.id === b.id && a.integration === b.integration && a.component === b.component

/** Never inspect a plugin's controls, messages, text, or embedded document. The reviewed frame is
 * app-owned and must be the exact sandboxed iframe of the still-admitted component. */
export function shownIntegration(observation: UiDriveObservation, drawn: Drawn): PartScreen | undefined {
  if (!observation.visible || observation.screen !== 'integration-screen' || !observation.owner || observation.overlay) return
  const mounted = mountedIntegrationContent.get(observation.owner)
  if (!mounted || observation.routeKey !== mounted.id || useView.getState().screen !== mounted.id) return
  const current = integrationDestination(mounted.integration, mounted.id)
  if (!samePart(current, mounted) || !drawn(observation.owner as HTMLElement)) return
  if (mounted.reviewedUrl) {
    const frame = (observation.owner as HTMLElement).querySelector(':scope > iframe[data-ui-drive-reviewed-frame]')
    if (!drawn(frame) || frame.getAttribute('src') !== mounted.reviewedUrl || frame.getAttribute('sandbox') !== 'allow-scripts') return
  }
  return mounted
}

export function openIntegration(id: string, screen: string | undefined, drawn: Drawn): ShellLanding | undefined {
  const target = integrationDestination(id, screen)
  if (!target) return
  const view = useView.getState()
  if (view.screen !== target.id) view.openPartScreen(target.id)
  return observed => samePart(shownIntegration(observed, drawn), target)
}

export function changeIntegrationMenu(id: string, screen: string, visible: boolean, before: UiDriveObservation, nav: () => HTMLElement | null | undefined, drawn: Drawn): ShellLanding | undefined {
  const target = integrationDestination(id, screen)
  const menu = nav()
  if (!target || !drawn(menu)) return
  const settings = useSettings.getState()
  if ((!settings.screensOutOfMenu.includes(screen)) !== visible) settings.setScreenInMenu(screen, visible)
  return observed => {
    if (!observed.visible || observed.overlay || observed.surface || observed.owner !== before.owner || observed.routeKey !== before.routeKey || observed.screen !== before.screen) return false
    if (!samePart(integrationDestination(id, screen), target) || !drawn(menu) || nav() !== menu) return false
    if ((!useSettings.getState().screensOutOfMenu.includes(screen)) !== visible) return false
    const tabs = [...menu.querySelectorAll<HTMLElement>('button[data-ui-drive-integration-tab]')].filter(tab => tab.dataset.uiDriveIntegrationTab === screen && tab.dataset.uiDriveIntegration === id)
    return visible ? tabs.length === 1 && drawn(tabs[0]) : tabs.length === 0
  }
}
