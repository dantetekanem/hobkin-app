import { INTEGRATION_ID } from '#shared/integration/manifest.ts'
import { hostStore } from '../lib/host/client.ts'
import type { HostState } from '../lib/host/state.ts'
import { windowPart } from './registry.ts'
import type { WindowPart } from './contract.ts'
import type { SpotlightKind } from '../app/spotlight-search.ts'
import { SPOTLIGHT_KINDS } from '../app/spotlight-search.ts'
import type { HomeContribution } from '../features/home/types.ts'
import type { MenuIndicator, MenuIcon, MenuTone } from './menu-indicator.ts'
import { MENU_ICONS, MENU_TONES } from './menu-indicator.ts'

export interface ObservedIndicator {
  icon: MenuIcon | null
  tone: MenuTone | null
  badge: boolean
  progress: boolean
  rows: readonly { kind: 'read' | 'ask'; tone: MenuTone | null }[]
  footerAsk: boolean
}

export interface ObservedContribution<Kind extends string> {
  kind: Kind
  /** Ordinal within this observation only; never a navigation id or a source content id. */
  ref: number
}

type HomeKind = 'need' | 'card' | 'tile'
export type HomeReceipts = readonly ObservedContribution<HomeKind>[]
export type SpotlightReceipts = readonly ObservedContribution<SpotlightKind>[]

/** These consume already-produced contribution values; they never call a part or a target. */
export function observeHomeContribution(value: HomeContribution): HomeReceipts {
  const kinds: HomeKind[] = [
    ...(value.needs ?? []).map(() => 'need' as const),
    ...(value.cards ?? []).map(() => 'card' as const),
    ...(value.tile ? ['tile' as const] : []),
  ]
  return kinds.map((kind, ref) => ({ kind, ref }))
}

export function observeSpotlightContribution(value: readonly { kind: SpotlightKind }[]): SpotlightReceipts {
  return value.flatMap(({ kind }, ref) => SPOTLIGHT_KINDS.includes(kind) ? [{ kind, ref }] : [])
}

export function observeIndicator(value: MenuIndicator | null): ObservedIndicator | null {
  const tone = (candidate: MenuTone | undefined): MenuTone | null => candidate && MENU_TONES.includes(candidate) ? candidate : null
  if (!value) return null
  return {
    icon: value.icon && MENU_ICONS.includes(value.icon) ? value.icon : null,
    tone: tone(value.tone),
    badge: value.badge !== undefined,
    progress: value.progress !== undefined,
    rows: (value.items ?? []).map(row => ({ kind: row.ask ? 'ask' : 'read', tone: tone(row.tone) })),
    footerAsk: Boolean(value.ask),
  }
}

type Batch<T> = readonly { part: WindowPart; receipts: T }[]
type Source = Pick<HostState, 'epoch' | 'integrationCatalog' | 'slices'>

const homeBatches = new WeakMap<readonly HomeContribution[], Batch<HomeReceipts>>()

/** Associate provenance with the computed array, without publishing an observation during render. */
export function tagHomeBatch(values: readonly HomeContribution[], batch: Batch<HomeReceipts>): void {
  homeBatches.set(values, batch)
}

const committed: {
  home?: { source: Source; batch: Batch<HomeReceipts> }
  spotlight?: { source: Source; batch: Batch<SpotlightReceipts> }
} = {}

/** Layout effects publish only committed outputs and retract them on cleanup, including Strict Mode. */
export function commitHomeBatch(values: readonly HomeContribution[], source: Source): () => void {
  const batch = homeBatches.get(values)
  if (!batch) return () => {}
  const receipt = { batch, source }
  committed.home = receipt
  return () => { if (committed.home === receipt) delete committed.home }
}

export function commitSpotlightBatch(batch: Batch<SpotlightReceipts>, source: Source): () => void {
  const receipt = { batch, source }
  committed.spotlight = receipt
  return () => { if (committed.spotlight === receipt) delete committed.spotlight }
}

/** Read only observations already published by the current window's mounted surfaces. */
export function currentContributionObservations(id: string, generation: object): Pick<WindowIntegrationObservation, 'home' | 'spotlight'> {
  const current = hostStore.getState()
  const part = windowPart(id)
  if (current.link !== 'open' || !current.snapshotReady || !part ||
      !current.integrationCatalog?.some(entry => entry.id === id && entry.running)) return {}
  const read = <T>(held: { source: Source; batch: Batch<T> } | undefined): ContributionObservation<T> | undefined => {
    if (!held || held.source.epoch !== current.epoch || held.source.integrationCatalog !== current.integrationCatalog ||
        held.source.slices[id] !== current.slices[id]) return undefined
    const entry = held.batch.find(({ part: producer }) => producer === part)
    return entry && { registration: part, generation, receipts: entry.receipts }
  }
  return { home: read(committed.home), spotlight: read(committed.spotlight) }
}

export interface ContributionObservation<T> {
  /** Identity of the exact registration which produced the value. Never serialized. */
  registration: object
  /** Identity of the app-owned generation in which the surface was observed. Never serialized. */
  generation: object
  receipts: T
}

export interface ObservedScreen {
  id: string
  pinned: boolean
  rendered: boolean
  kind: 'bundled' | 'reviewed'
  /** Undefined = not observed; null = observed with no indicator. */
  indicator?: ObservedIndicator | null
  handoff?: 'human'
}

export interface WindowIntegrationObservation {
  integration: string
  running: boolean
  registration: object
  generation: object
  screens: readonly {
    id: string
    pinned: boolean
    rendered: boolean
    kind: 'bundled' | 'reviewed'
    /** App-cleaned menu indicator for the rendered tab, if available. */
    indicator?: MenuIndicator | null
  }[]
  home?: ContributionObservation<HomeReceipts>
  spotlight?: ContributionObservation<SpotlightReceipts>
}

export interface ObservedIntegrationCapabilities {
  integration: string
  screens: readonly ObservedScreen[]
  /** Null when there is no current observation of this surface. [] means observed empty. */
  home: HomeReceipts | null
  spotlight: SpotlightReceipts | null
}

/**
 * Window-only projection. The caller supplies evidence for the admitted visible window, not a registry to search.
 * Compare current identities to avoid carrying observations across a replaced window or registration.
 */
export function observedIntegrationCapabilities(
  integration: string,
  current: { registration: object; generation: object } | undefined,
  evidence: WindowIntegrationObservation | undefined,
): ObservedIntegrationCapabilities | undefined {
  if (!current || !evidence || !INTEGRATION_ID.test(integration) || integration !== evidence.integration || !evidence.running ||
      current.registration !== evidence.registration || current.generation !== evidence.generation) return undefined
  const receipts = <T>(observed: ContributionObservation<T> | undefined): T | null =>
    observed && observed.registration === current.registration && observed.generation === current.generation ? observed.receipts : null
  const home = receipts(evidence.home), spotlight = receipts(evidence.spotlight)
  const bounded = (rows: readonly ObservedContribution<string>[] | null): boolean => !rows || (
    rows.length <= 128 && new Set(rows.map(({ ref }) => ref)).size === rows.length &&
    rows.every(({ ref }) => Number.isInteger(ref) && ref >= 0 && ref < 128)
  )
  if (evidence.screens.length > 64 || new Set(evidence.screens.map(({ id }) => id)).size !== evidence.screens.length ||
      evidence.screens.some(screen => !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(screen.id) || (screen.indicator?.items?.length ?? 0) > 32) ||
      !bounded(home) || !bounded(spotlight)) return undefined
  return {
    integration,
    screens: evidence.screens.map(({ id, pinned, rendered, kind, indicator }): ObservedScreen => ({
      id, pinned, rendered, kind,
      ...(rendered && indicator !== undefined ? { indicator: observeIndicator(indicator) } : {}),
      ...(kind === 'reviewed' ? { handoff: 'human' } : {}),
    })),
    home,
    spotlight,
  }
}
