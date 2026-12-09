import type { SessionStore } from '../state/session.ts'
import type { ReviewOutlineState } from '../../../../../packages/hobkin/src/cli/review-workspace-contract.mjs'

/** Only the actual mounted Outline and its body publish this capability. */
export interface MountedOutline {
  card: HTMLElement
  read(): ReviewOutlineState | undefined
  open(): void
  close(): void
  filter(query: string): boolean
  select(id: string): boolean
}
const bindings = new WeakMap<SessionStore, MountedOutline>()
export function bindOutline(session: SessionStore, outline: MountedOutline): () => void {
  bindings.set(session, outline)
  return () => { if (bindings.get(session) === outline) bindings.delete(session) }
}
export function mountedOutline(session: SessionStore, root: HTMLElement | null | undefined): MountedOutline | undefined {
  const outline = bindings.get(session)
  if (root?.isConnected && outline?.card.isConnected && root.contains(outline.card)) return outline
}
