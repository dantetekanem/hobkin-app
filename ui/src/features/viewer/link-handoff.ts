import { create } from 'zustand'
import type { LinkActions } from './catch.ts'

export type HandoffKind = 'system-file' | 'chrome' | 'web' | 'mail' | 'slack' | 'review'
export interface LinkHandoff {
  kind: HandoffKind
  target: string
  /** Source, home, native routing and generation are checked once again on the human's confirmation. */
  current: () => boolean
  returnFocus: () => void
}

interface HandoffState {
  request: LinkHandoff | null
  show: (request: LinkHandoff) => void
  dismiss: (request: LinkHandoff) => boolean
}
export const useLinkHandoff = create<HandoffState>()((set, get) => ({
  request: null,
  show: request => set({ request }),
  dismiss: request => {
    if (get().request !== request) return false
    set({ request: null })
    return true
  },
}))

export type HandoffActions = Pick<LinkActions, 'openInApp' | 'openAddress'> & { openReview(id: string): void }

/** Called only from a human's native confirmation button, never from the CLI or a navigation receipt. */
export function confirmLinkHandoff(request: LinkHandoff, actions: HandoffActions): boolean {
  if (useLinkHandoff.getState().request !== request || !request.current() || !useLinkHandoff.getState().dismiss(request)) return false
  switch (request.kind) {
    case 'system-file': case 'chrome': actions.openInApp(request.target, request.kind === 'chrome'); break
    case 'review': actions.openReview(request.target); break
    case 'web': case 'mail': case 'slack': actions.openAddress(request.target); break
  }
  return true
}
