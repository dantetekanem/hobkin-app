import { useLayoutEffect } from 'react'
import { INTEGRATION_ID } from '#shared/integration/manifest.ts'
import type { MenuIndicator } from './menu-indicator.ts'
import { observeIndicator, type ObservedIndicator } from './observed-capabilities.ts'
import { hostStore } from '../lib/host/client.ts'
import type { HostState } from '../lib/host/state.ts'
import { windowParts } from './registry.ts'

/** The host-owned identities from the render which produced the actual tab indicator. */
export type MenuIndicatorSource = Pick<HostState, 'epoch' | 'owner' | 'link' | 'snapshotReady' | 'integrationCatalog' | 'reviewedScreens' | 'slices'>

interface Receipt {
  id: string
  screen: string
  tab: HTMLElement
  nav: HTMLElement
  epoch: number
  owner: HostState['owner']
  link: HostState['link']
  snapshotReady: HostState['snapshotReady']
  catalog: HostState['integrationCatalog']
  reviewedScreens: HostState['reviewedScreens']
  slice: unknown
  registration: object
  indicator: ObservedIndicator | null
}

const receipts = new Map<string, Receipt>()
const keyOf = (id: string, screen: string) => `${id}\0${screen}`
const validScreen = (screen: string) => /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(screen)

function registrationOf(source: MenuIndicatorSource, id: string, screen: string): object | undefined {
  const bundled = windowParts().filter(part => part.manifest.id === id && part.screens?.some(candidate => candidate.id === screen))
  if (bundled.length > 1) return undefined
  if (bundled.length === 1) return bundled[0]
  const reviewed = source.reviewedScreens?.filter(candidate => candidate.integration === id && candidate.id === screen) ?? []
  return reviewed.length === 1 ? reviewed[0] : undefined
}

function sourceIsCurrent(source: MenuIndicatorSource, id: string, checkSlice = true): boolean {
  const current = hostStore.getState()
  const catalog = current.integrationCatalog
  return source.link === 'open' && source.snapshotReady && source.owner?.state === 'live' &&
    current.link === source.link && current.snapshotReady === source.snapshotReady && current.owner === source.owner &&
    current.epoch === source.epoch && current.integrationCatalog === source.integrationCatalog &&
    current.reviewedScreens === source.reviewedScreens && (!checkSlice || current.slices[id] === source.slices[id]) && Array.isArray(catalog) &&
    catalog.filter(entry => entry.id === id).length === 1 && catalog.some(entry => entry.id === id && entry.running)
}

function receiptCurrent(receipt: Receipt, id: string, screen: string, tab: HTMLElement, nav: HTMLElement, checkSlice: boolean): boolean {
  if (receipt.id !== id || receipt.screen !== screen || receipt.tab !== tab || receipt.nav !== nav || !tabMatches(receipt)) return false
  const source: MenuIndicatorSource = {
    epoch: receipt.epoch, owner: receipt.owner, link: receipt.link, snapshotReady: receipt.snapshotReady,
    integrationCatalog: receipt.catalog, reviewedScreens: receipt.reviewedScreens, slices: { [id]: receipt.slice },
  }
  if (!sourceIsCurrent(source, id, checkSlice)) return false
  return registrationOf(source, id, screen) === receipt.registration
}

function tabMatches(receipt: Receipt): boolean {
  return receipt.tab.dataset.uiDriveIntegration === receipt.id &&
    receipt.tab.dataset.uiDriveIntegrationTab === receipt.screen &&
    receipt.tab.closest('nav[aria-label="Screens"]') === receipt.nav
}

function currentReceipt(id: string, screen: string, tab: HTMLElement, nav: HTMLElement): Receipt | undefined {
  if (!INTEGRATION_ID.test(id) || !validScreen(screen)) return undefined
  const receipt = receipts.get(keyOf(id, screen))
  return receipt && receiptCurrent(receipt, id, screen, tab, nav, true) ? receipt : undefined
}

/** Publish only the safe projection of what React committed on this exact mounted tab. */
export function CommittedMenuIndicator({ id, screen, nodes, indicator, source }: {
  id: string
  screen: string
  nodes: { current: Map<string, HTMLButtonElement> }
  indicator: MenuIndicator | null
  source: MenuIndicatorSource
}) {
  useLayoutEffect(() => {
    const tab = nodes.current.get(screen)
    const nav = tab?.closest<HTMLElement>('nav[aria-label="Screens"]')
    return tab && nav ? commitMenuIndicator(id, screen, tab, nav, indicator, source) : undefined
  }, [id, screen, nodes, indicator, source])
  return null
}

export function commitMenuIndicator(
  id: string,
  screen: string,
  tab: HTMLElement,
  nav: HTMLElement,
  indicator: MenuIndicator | null,
  source: MenuIndicatorSource = hostStore.getState(),
): () => void {
  if (!INTEGRATION_ID.test(id) || !validScreen(screen) || !sourceIsCurrent(source, id) ||
      tab.dataset.uiDriveIntegration !== id || tab.dataset.uiDriveIntegrationTab !== screen ||
      tab.closest('nav[aria-label="Screens"]') !== nav || (indicator?.items?.length ?? 0) > 32) return () => {}
  const registration = registrationOf(source, id, screen)
  if (!registration) return () => {}
  const receipt: Receipt = {
    id, screen, tab, nav, epoch: source.epoch, owner: source.owner, link: source.link, snapshotReady: source.snapshotReady,
    catalog: source.integrationCatalog, reviewedScreens: source.reviewedScreens,
    slice: source.slices[id], registration, indicator: observeIndicator(indicator),
  }
  const key = keyOf(id, screen)
  receipts.set(key, receipt)
  return () => { if (receipts.get(key) === receipt) receipts.delete(key) }
}

/** A rendered-tab check, separate from indicator freshness so a changed slice cannot imply a React commit. */
export function isCurrentMenuTab(id: string, screen: string, tab: HTMLElement, nav: HTMLElement): boolean {
  if (!INTEGRATION_ID.test(id) || !validScreen(screen)) return false
  const receipt = receipts.get(keyOf(id, screen))
  return receipt !== undefined && receiptCurrent(receipt, id, screen, tab, nav, false)
}

/** `undefined` means no current committed observation; `null` means the committed tab showed no indicator. */
export function currentMenuIndicator(id: string, screen: string, tab: HTMLElement, nav: HTMLElement): ObservedIndicator | null | undefined {
  return currentReceipt(id, screen, tab, nav)?.indicator
}
