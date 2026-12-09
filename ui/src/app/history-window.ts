import type { HistoryWindowAction } from 'hobkin/src/cli/history-window-contract.mjs'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useView } from './view-store.ts'
import type { UiDriveObservation } from './ui-drive.ts'

// Native History component exposes only one exact read-only selection and its Back.
// The registry is request-local window state, never a transcript cache or a transport.
export type HistorySelection = { open(id:string): boolean; back(): boolean }
export const historySelections = new WeakMap<Element, HistorySelection>()
export function mountedHistory(page: Document, drawn: (element: Element | null) => boolean) {
  return (action: HistoryWindowAction, before: UiDriveObservation, mayAct: () => boolean) => {
    const source = hostStore.getState()
    if (!isLive(source) || !source.snapshotReady || !mayAct()) return undefined
    const original = useView.getState()
    const sole = (next: UiDriveObservation) => next.visible && next.owner === before.owner && next.routeKey === before.routeKey && next.overlay === 'veil' && next.overlayStack?.length === 1 && next.overlayStack[0] === 'veil' && useView.getState().veil === 'history'
    if (!sole(before)) {
      if (action.op === 'back' || before.overlay || before.overlayStack?.length || before.surface || original.veil) return undefined
      original.openVeil('history', true)
    }
    let acted = false
    let owner: Element | null = null
    return (next: UiDriveObservation): 'pending'|'landed'|'unavailable' => {
      const current = hostStore.getState()
      if (!mayAct() || !isLive(current) || current.home !== source.home || current.epoch !== source.epoch || !next.visible || next.owner !== before.owner || next.routeKey !== before.routeKey || useView.getState().veil !== 'history') return 'unavailable'
      if (!sole(next)) return next.overlay === 'veil' && !next.overlayStack?.length ? 'pending' : 'unavailable'
      const candidates = [...page.querySelectorAll('[data-history-owner]')].filter(drawn)
      if (candidates.length !== 1) return owner ? 'unavailable' : 'pending'
      const candidate = candidates[0]!
      const veil = candidate.closest('[data-chat-veil]')
      if (!veil || !drawn(veil) || [...page.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"]')].some(node => node !== veil && drawn(node))) return 'unavailable'
      if (owner && owner !== candidate) return 'unavailable'
      owner = candidate
      const list = owner.querySelector('[data-history-ready-list]')
      const transcript = owner.querySelector('[data-history-view][data-history-id]')
      const selected = transcript?.getAttribute('data-history-id')
      const callback = historySelections.get(owner)
      // Request may navigate only via the mounted History component's handler.
      if (action.op === 'open') {
        if (transcript && drawn(transcript) && selected === action.id) return 'landed'
        if (acted) return 'pending'
        if (!list || !drawn(list) || !callback) return transcript ? 'unavailable' : 'pending'
        if (!mayAct() || !callback.open(action.id)) return 'unavailable'
        acted = true
      } else if (action.op === 'back') {
        if (acted && list && drawn(list)) return 'landed'
        if (!acted) {
          if (!transcript || !drawn(transcript) || !callback || !mayAct() || !callback.back()) return 'unavailable'
          acted = true
        }
      } else if (list && drawn(list)) return 'landed'
      else if (transcript) return 'unavailable'
      return 'pending'
    }
  }
}
