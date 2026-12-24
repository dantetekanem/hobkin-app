import { readDigest, reportsByNotice } from '@/features/chat/digest.ts'
import { committedReportList } from '@/features/reports/report-browse-binding.ts'
import { committedReportPage } from '@/features/reports/report-drive-binding.ts'
import { publishedReport, useReports } from '@/features/reports/store.ts'
import { memoryStore } from '@/features/memory/use-memories.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import type { Control, UiDriveObservation } from './ui-drive.ts'
import { useView } from './view-store.ts'

type Usable = (node: Element | null | undefined) => node is HTMLElement
export function digestControls(before: UiDriveObservation, usable: Usable): Control[] {
  const host = hostStore.getState(), id = useView.getState().digestId
  if (!before.visible || before.overlay || before.overlayStack?.length || before.surface || before.screen !== 'digest' || !before.owner || !id || before.selection !== `digest:${id}` || !isLive(host) || !host.snapshotReady || host.snapshot.connection !== 'connected') return []
  const rows = host.messages.filter(row=>row.id===id)
  const digest = rows.length===1 && rows[0]?.role==='notice' && readDigest(rows[0])
  if (!digest) return []
  const current = useReports.getState()
  return [...(before.owner as HTMLElement).querySelectorAll<HTMLElement>('button[data-digest-action]')].flatMap(node => {
    if (!usable(node)) return []
    const kind = node.getAttribute('data-digest-action'), target = node.getAttribute('data-digest-target'), ordinal = node.getAttribute('data-digest-row') ?? undefined
    if (!target || target.length>256 || /[\p{Cc}\p{Cf}]/u.test(target)) return []
    const head = kind==='review' ? node.getAttribute('data-digest-review-head') : undefined
    const line = ordinal!==undefined && /^(0|[1-9][0-9]*)$/.test(ordinal) ? digest.lines[Number(ordinal)] : undefined
    if (kind==='category') {
      if (ordinal!==undefined || target==='work' || !digest.lines.some(l=>!['P0','P1'].includes(l.level ?? '') && (l.category ?? 'general')===target)) return []
    } else if (!line) return []
    else if (kind==='report') {
      const report = (line.reportId ? current.inbox.reports.find(row=>row.id===line.reportId) : undefined) ?? (line.id ? reportsByNotice(current.inbox.reports).get(line.id) : undefined)
      if (report?.id!==target || publishedReport(target)!==report) return []
    } else if (kind==='review') { if (line.review!==target || !head) return [] }
    else if (kind==='memory') { if (line.memory?.name!==target || !memoryStore.getState().list?.memories.some(row=>row.name===target)) return [] }
    else return []
    const label = kind==='category' ? `See in Reports: ${target}` : `${kind==='memory'?'See memory':kind==='report'?'Open report':'Open review'}: item ${Number(ordinal)+1}`
    return [{key:JSON.stringify([id,kind,target,ordinal,line?.text,head]),owner:node,role:'button',label:label.slice(0,128),disabled:false,gestures:['choose'] as Control['gestures']}]
  })
}
export function chooseDigest(before:UiDriveObservation, issued:Control, usable:Usable, drawn:Usable) {
  const host=hostStore.getState()
  const found=digestControls(before,usable).find(c=>c.owner===issued.owner && c.key===issued.key)
  if (!found) return
  const node=found.owner as HTMLElement, kind=node.getAttribute('data-digest-action')!, target=node.getAttribute('data-digest-target')!
  const head=node.getAttribute('data-digest-review-head')
  node.click()
  return (after:UiDriveObservation) => {
    const now=hostStore.getState()
    if (!after.visible || !after.owner || after.overlay || after.overlayStack?.length || now.epoch!==host.epoch || now.home!==host.home || !isLive(now) || !now.snapshotReady || now.snapshot.connection!=='connected') return false
    const root=after.owner as HTMLElement
    if (kind==='category') {
      const listRoot=root.querySelector('[data-report-drive-root]')
      const list=drawn(listRoot) && committedReportList(listRoot)
      return after.screen==='reports' && after.selection===null && !!list && !useReports.getState().sample && list.reports===useReports.getState().inbox.reports && (target==='catch-up' ? list.kind===target : list.kind==='scheduled' && list.category===target) && list.routine===null && !list.title && !list.unread && !list.selected
    }
    if (kind==='report') {
      const article=root.querySelector('[data-report-drive-page]')
      return after.screen==='reports' && after.selection===`reports:${target}` && drawn(article) && !!publishedReport(target) && committedReportPage(article)?.report===publishedReport(target)
    }
    if (kind==='review') {
      // An outer ReviewScreen can already name the ID while its prepared graph is still loading.
      return after.screen==='review' && after.selection===`review:${target}` && useView.getState().openReview===target && !!head &&
        [...root.querySelectorAll<HTMLElement>('[data-digest-loaded-review][data-digest-loaded-head]')].some(row=>drawn(row) && row.getAttribute('data-digest-loaded-review')===target && row.getAttribute('data-digest-loaded-head')===head)
    }
    return after.screen==='memory' && [...root.querySelectorAll<HTMLElement>('[data-memory]')].some(row=>row.dataset.memory===target && drawn(row) && row===row.ownerDocument.activeElement)
  }
}
