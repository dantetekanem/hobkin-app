import { useMemo, useSyncExternalStore } from 'react'
import { useHasHost, useHost } from '../lib/host/hooks.ts'
import { runningParts, subscribeWindowParts, windowParts } from './registry.ts'
import { sampleOf } from './slice.ts'

export function useRunningParts() {
  const catalog = useHost(state => state.integrationCatalog)
  const parts = useSyncExternalStore(subscribeWindowParts, windowParts, windowParts)
  return useMemo(() => runningParts(catalog, parts), [catalog, parts])
}

/** Read the slices in one subscription: pausing a part must not change the number of hooks. */
export function useRunningPartSlices() {
  const parts = useRunningParts()
  const live = useHasHost()
  const slices = useHost(state => state.slices)
  const states = useMemo(() => parts.map(part => live ? slices[part.manifest.id] ?? part.unknown : sampleOf(part.manifest.id)), [parts, slices, live])
  return { parts, states }
}
