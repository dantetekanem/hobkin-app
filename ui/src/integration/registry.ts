import type { HostState } from '../lib/host/state.ts'
import type { WindowPart } from './contract.ts'

/**
 * The integrations' window parts the window found when it started (_specs/065-integration-drops). `loaded.ts` finds
 * them in `integrations/*\/window.tsx` and hands them here once, before the app draws. Tests hand their own. The list
 * lives on `globalThis`, so a hot update of this module keeps it.
 */

const slot = globalThis as {
  __hobkinWindowParts?: readonly WindowPart[]
  __hobkinWindowPartListeners?: Set<() => void>
}
const listeners = () => (slot.__hobkinWindowPartListeners ??= new Set())

/** Every part, in the order of their folders' names. Empty until they are handed in. */
export function windowParts(): readonly WindowPart[] {
  return slot.__hobkinWindowParts ?? NO_PARTS
}

const NO_PARTS: readonly WindowPart[] = []

export function subscribeWindowParts(listener: () => void): () => void {
  const set = listeners()
  set.add(listener)
  return () => { set.delete(listener) }
}

export function setWindowParts(parts: readonly WindowPart[]): void {
  slot.__hobkinWindowParts = [...parts].sort((left, right) => left.manifest.id.localeCompare(right.manifest.id))
  for (const listener of listeners()) listener()
}

/** The part of the integration with this id. */
export function windowPart(id: string): WindowPart | undefined {
  return windowParts().find((part) => part.manifest.id === id)
}

export type IntegrationCatalog = HostState['integrationCatalog']

/** Without a catalog (sample or older host), keep the legacy bundled parts. A published catalog is authoritative. */
export const integrationRunning = (catalog: IntegrationCatalog, id: string): boolean =>
  catalog == null || catalog.some(entry => entry.id === id && entry.running)

export function runningParts(catalog: IntegrationCatalog, parts = windowParts()): readonly WindowPart[] {
  // An older host may announce a reviewed integration of the same name. That is not a native opt-in.
  return parts.filter(({ manifest }) => manifest.experimental
    ? catalog?.some(entry => entry.id === manifest.id && entry.experimental === true && entry.running)
    : integrationRunning(catalog, manifest.id))
}
