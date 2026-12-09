import { useLayoutEffect, type RefObject } from 'react'
import type { StatsReading, SubscriptionsReading } from 'hobkin/src/cli/readings-settings-contract.mjs'
import type { HostState } from '../../lib/host/state.ts'

/** A committed reading belongs to its actual rendering element and the host epoch it saw. */
export type ReadingHost = Pick<HostState, 'home'|'epoch'|'link'|'snapshotReady'>
export function readingHost({home,epoch,link,snapshotReady}: ReadingHost): ReadingHost { return {home,epoch,link,snapshotReady} }
export function sameReadingHost(a: ReadingHost, b: ReadingHost): boolean {
  return !!a.home && a.home === b.home && a.epoch === b.epoch && a.link === 'open' && b.link === 'open' && a.snapshotReady && b.snapshotReady
}
export type Reading = {kind:'stats';value:StatsReading} | {kind:'subscriptions';value:SubscriptionsReading}
const committed = new WeakMap<HTMLElement, {host:ReadingHost; reading:Reading}>()
export function registerReading(node: HTMLElement, host: ReadingHost, reading: Reading): () => void {
  const observation = {host:readingHost(host), reading}
  committed.set(node, observation)
  return () => { if (committed.get(node) === observation) committed.delete(node) }
}
export function useCommittedReading(ref: RefObject<HTMLElement|null>, host: ReadingHost, reading: Reading) {
  useLayoutEffect(() => {
    if (ref.current) return registerReading(ref.current, host, reading)
  })
}
export function readCommitted(owner: HTMLElement, page: Document, host: ReadingHost): Reading | undefined {
  const saved = committed.get(owner)
  if (!saved || owner.ownerDocument !== page || page.hidden || !page.hasFocus() || !owner.isConnected || !sameReadingHost(saved.host, host)) return
  if (!owner.getClientRects().length || owner.closest('[inert],[hidden],[aria-hidden="true"],[data-base-ui-inert],[data-ending-style]')) return
  for (let node: HTMLElement|null = owner; node; node = node.parentElement) {
    const style = page.defaultView?.getComputedStyle(node)
    if (style?.display === 'none' || style?.visibility === 'hidden' || style?.opacity === '0') return
  }
  return saved.reading
}
