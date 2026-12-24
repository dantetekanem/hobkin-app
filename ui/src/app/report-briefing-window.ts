import type { BriefingReceipt } from 'hobkin/src/cli/report-briefing-contract.mjs'
import { committedBriefing } from '@/features/reports/report-briefing-binding.ts'
import { filterOf, filterReports, newestFirst } from '@/features/reports/inbox.ts'
import { preferBriefingVisit } from '@/features/reports/selection.ts'
import { publishedReport, useReports } from '@/features/reports/store.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { shownIntegration } from './integration-window.ts'
import { useView } from './view-store.ts'
import type { UiDriveObservation } from './ui-drive.ts'

const source = () => { const h=hostStore.getState(); return isLive(h) && h.home!==null && h.snapshotReady && h.snapshot.connection==='connected' ? h : null }
export function openMountedBriefing(before:UiDriveObservation, drawn:(element:Element|null|undefined)=>element is HTMLElement, mayAct:()=>boolean) {
  const origin=source()
  if (!origin || !before.visible || !before.owner || before.overlay || before.overlayStack?.length || before.surface || !mayAct() || before.screen==='connect' || (before.screen==='integration-screen' ? !shownIntegration(before,drawn) : before.screen!==useView.getState().screen)) return
  // Retained selection is not evidence of a mounted reader; clear before routing, so no default read is begun.
  const state=useReports.getState()
  if (state.sample || !state.ready) return
  if (before.routeKey!=='reports') preferBriefingVisit()
  state.close()
  if (before.routeKey!=='reports') { useView.getState().openScreen('reports'); useView.getState().engageCanvas() }
  const revision=useReports.getState().selectionRevision
  return (o:UiDriveObservation):BriefingReceipt|'pending'|'unavailable' => {
    const current=source(), state=useReports.getState()
    if (!mayAct() || !current || current.home!==origin.home || current.epoch!==origin.epoch || current.owner!==origin.owner || !o.visible || o.routeKey!=='reports' || o.overlay || o.overlayStack?.length || o.surface || state.sample || state.selectionRevision!==revision || state.openId!==null || o.selection!==null) return 'unavailable'
    const owner=o.owner as HTMLElement | undefined
    if (!owner || typeof owner.querySelectorAll!=='function') return 'pending'
    const nodes=owner.querySelectorAll<HTMLElement>('[data-report-briefing]')
    if (nodes.length!==1 || !drawn(nodes[0])) return 'pending'
    const binding=committedBriefing(nodes[0]!)
    if (!binding || binding.read!==state.inbox.read) return 'pending'
    const list=filterReports(newestFirst(state.inbox.reports),filterOf(state))
    if (binding.list.length!==list.length || binding.list.some((report,i)=>report!==list[i] || publishedReport(report.id)!==report)) return 'pending'
    return binding.receipt
  }
}
