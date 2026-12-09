import type { SessionStore } from '../state/session.ts'
import type { ReviewFinderState } from '../../../../../packages/hobkin/src/cli/review-workspace-contract.mjs'

/** The committed Finder controls, not another search session or synthetic input events. */
export interface MountedFinder {
  panel: HTMLElement
  current(): boolean
  read(): ReviewFinderState
  filter(query: string): void
  highlight(id: string): boolean
  select(id: string): boolean
}
const bindings = new WeakMap<SessionStore, MountedFinder>()
export function bindFinder(session: SessionStore, finder: MountedFinder): () => void {
  bindings.set(session, finder)
  return () => { if (bindings.get(session) === finder) bindings.delete(session) }
}
export function mountedFinder(session: SessionStore, root: HTMLElement | null | undefined): MountedFinder | undefined {
  const finder = bindings.get(session)
  if (session.getState().finder && root?.isConnected && finder?.panel.isConnected && root.contains(finder.panel) && finder.current() && root.querySelector('[data-ui-drive-overlay="finder"]') === finder.panel) return finder
}
