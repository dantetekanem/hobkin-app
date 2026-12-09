import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'

/** Native-only binding. The CLI receives an opaque ref and control kind, never a memory name. */
export type MemoryLineOffer = {
  kind: 'memory-see' | 'memory-undo'
  message: string
  change: string
  stamp: string
  current(): boolean
}
export const memoryLineOffers = new WeakMap<Element, MemoryLineOffer>()

export function currentMemoryLine(offer: Pick<MemoryLineOffer, 'message' | 'change' | 'stamp'>, name?: string): boolean {
  const state = hostStore.getState()
  if (!isLive(state) || !state.snapshotReady || state.snapshot.connection !== 'connected' || state.snapshot.memoriesStamp !== offer.stamp) return false
  const matches = state.messages.filter(row => row.id === offer.message)
  return matches.length === 1 && matches[0]?.role === 'notice' && matches[0].memory?.change === offer.change && matches[0].memory.windowOffer === offer.stamp && (name === undefined || matches[0].memory.name === name)
}
