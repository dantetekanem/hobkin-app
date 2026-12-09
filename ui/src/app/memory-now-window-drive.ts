import type { MemoryNowDriveAction, MemoryNowDriveReceipt } from 'hobkin/src/cli/memory-now-drive-contract.mjs'
import { hostStore, runCommand } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { memoryStore } from '@/features/memory/use-memories.ts'
import { createNowHandoff, type NowPending } from '@/features/memory/now-handoff.ts'
import { useView } from './view-store.ts'
import { flushSync } from 'react-dom'

interface NativeNowList { root: HTMLElement; searching(): boolean; present(pending?: NowPending): void }
let mounted: { list: NativeNowList; controller: ReturnType<typeof createNowHandoff>; shown?: (screen: string) => boolean } | undefined

export function mountMemoryNowWindow(list: NativeNowList) {
  const controller = createNowHandoff(() => {
    const host = hostStore.getState(), state = memoryStore.getState()
    if (mounted?.list !== list || !mounted.shown?.('memory') || useView.getState().screen !== 'memory' || !list.root.isConnected || !list.root.ownerDocument.hasFocus() || list.searching() || !isLive(host) || !host.owner || !host.home || !host.snapshotReady || host.snapshot.connection !== 'connected' || !state.open || state.reading || state.stale || state.problem || state.list?.unavailable || !state.list?.nowVersion || !state.list.now || state.nowEdit || state.nowBusy || Object.keys(state.drafts).length || Object.keys(state.busy).length) return
    return { owner: list, seat: host.owner, home: host.home, epoch: host.epoch, version: state.list.nowVersion, rows: state.list.now }
  }, async change => {
    const origin = hostStore.getState()
    const sameSeat = () => { const host = hostStore.getState(); return isLive(host) && host.home === origin.home && host.epoch === origin.epoch }
    const sameOwner = () => mounted?.list === list && sameSeat() && hostStore.getState().owner === origin.owner
    memoryStore.setState({ nowBusy: true, nowRefused: null })
    try {
      const answer = await runCommand('memory.now.change', change)
      if (sameOwner()) {
        if (!answer.ok) memoryStore.setState({ nowRefused: answer.reason })
        await memoryStore.read()
      }
      return answer
    } catch {
      if (sameOwner()) memoryStore.setState({ nowRefused: 'The Right now change could not be confirmed.' })
      return { ok: false, reason: 'The Right now change could not be confirmed.' }
    } finally { if (sameSeat()) memoryStore.setState({ nowBusy: false }) }
  }, pending => {
    if (pending) flushSync(() => list.present(pending))
    else list.present()
  })
  const entry = { list, controller }
  mounted = entry
  return () => { if (mounted === entry) { mounted = undefined; controller.reset() } }
}

/** No write is sent from the named private route. The native list receives a single, exact proposal. */
export async function dispatchMemoryNowDrive(action: MemoryNowDriveAction, mayAct: () => boolean, shown: (screen: string) => boolean): Promise<MemoryNowDriveReceipt | undefined> {
  const entry = mounted
  if (!entry || !shown('memory') || !mayAct()) return
  entry.shown = shown
  const receipt = entry.controller.stage(action, mayAct)
  if (receipt && receipt.op !== 'show' && (!mayAct() || mounted !== entry || !shown('memory') || !entry.list.root.querySelector('[data-now-confirmation]'))) {
    entry.controller.clear()
    return
  }
  return receipt
}

export async function confirmMemoryNowHandoff(pending: NowPending, trusted: boolean) {
  if (!trusted) return false
  const entry = mounted, origin = hostStore.getState()
  const confirmed = await entry?.controller.confirm(pending, trusted)
  const now = hostStore.getState()
  if (!confirmed && entry === mounted && now.home === origin.home && now.epoch === origin.epoch && !memoryStore.getState().nowRefused) memoryStore.setState({ nowRefused: 'The Right now list or its owner changed, or the proposal expired. Read it again before making another change.' })
  return confirmed === true
}
export function cancelMemoryNowHandoff() { mounted?.controller.clear() }
