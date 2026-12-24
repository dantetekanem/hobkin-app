import type { BrowseReportsAction, BrowseReportsReceipt } from 'hobkin/src/cli/report-browse-contract.mjs'
import { committedReportList, reportCloseRow } from '@/features/reports/report-browse-binding.ts'
import { committedReportPage } from '@/features/reports/report-drive-binding.ts'
import { neighbor } from '@/features/reports/inbox.ts'
import { shortOf } from '@/features/reports/report.ts'
import { useReportReply } from '@/features/reports/reply.ts'
import { publishedReport, useReports } from '@/features/reports/store.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { shownIntegration } from './integration-window.ts'
import { useView } from './view-store.ts'
import type { UiDriveObservation } from './ui-drive.ts'

const source = () => {
  const host = hostStore.getState()
  return isLive(host) && host.home !== null && host.snapshotReady && host.snapshot.connection === 'connected' ? host : null
}
const clear = (o: UiDriveObservation) => o.visible && o.owner && !o.overlay && !o.overlayStack?.length && !o.surface
const one = (root: ParentNode, selector: string) => {
  const all = root.querySelectorAll<HTMLElement>(selector)
  return all.length === 1 ? all[0] : undefined
}
const ownerNode = (owner: unknown): owner is HTMLElement => !!owner && typeof (owner as HTMLElement).querySelectorAll === 'function'
const exposed = (node: HTMLElement) => node.isConnected && !node.closest('[hidden], [inert], [aria-hidden="true"], [data-ending-style], [data-base-ui-inert]')
export function openMountedReportBrowse(action: BrowseReportsAction, before: UiDriveObservation, drawn: (node: Element|null|undefined) => node is HTMLElement, reachable: (node:HTMLElement) => boolean, mayAct:()=>boolean) {
  const origin = source()
  if (!origin || !clear(before) || !mayAct() || before.screen === 'connect' || (before.screen === 'integration-screen' ? !shownIntegration(before,drawn) : before.screen !== useView.getState().screen)) return
  const initialSelection = useReports.getState().selectionRevision
  const readerId = 'id' in action && action.op !== 'routine' ? action.id : null
  if (readerId && (before.routeKey !== 'reports' || before.selection !== `reports:${readerId}` || !publishedReport(readerId))) return
  const present = (n: HTMLElement|undefined): boolean => !!n && exposed(n) && drawn(n) && reachable(n) && !n.matches(':disabled, [aria-disabled="true"]')
  let discussedDraft: ReturnType<typeof useReportReply.getState>['report'] | undefined
  let acted = false, rootOwner:HTMLElement|undefined, expectedId:string|null|undefined, expectedFold:boolean|undefined, drawnBefore = 0
  const current = () => {
    const host = source()
    return !!host && host.home === origin.home && host.owner === origin.owner && host.epoch === origin.epoch && host.snapshot.reports === origin.snapshot.reports && mayAct()
  }
  if (action.op === 'routine') {
    if (before.routeKey !== 'routines' || before.selection !== `routines:${action.id}` || !ownerNode(before.owner)) return
    const button = one(before.owner, 'button[data-report-routine-scope]')
    if (!button || button.dataset.reportRoutineScope !== action.id || !present(button) || !current()) return
    button.click()
    acted = true
  } else if (before.routeKey !== 'reports') {
    if (readerId) return
    useView.getState().openScreen('reports')
    if (!current()) return
    useView.getState().engageCanvas()
  }
  return (o: UiDriveObservation): BrowseReportsReceipt|'pending'|'unavailable' => {
    if (!current() || !clear(o) || o.routeKey !== 'reports' || !ownerNode(o.owner)) return 'unavailable'
    const root = one(o.owner, '[data-report-drive-root]')
    if (!root || !drawn(root) || !exposed(root)) return 'pending'
    if (rootOwner && rootOwner !== root) return 'unavailable'
    rootOwner = root
    const list = committedReportList(root), state = useReports.getState()
    if (!acted && state.selectionRevision !== initialSelection && action.op !== 'routine') return 'unavailable'
    if (!list || state.sample || list.reports !== state.inbox.reports || list.kind !== state.kind || list.category !== state.category || list.routine !== state.routineId || list.title !== state.title || list.unread !== state.unreadOnly || list.selected !== state.openId || o.selection !== (list.selected ? `reports:${list.selected}` : null)) return 'pending'
    if (list.reports.some(report => publishedReport(report.id) !== report)) return 'unavailable'
    const rows = [...root.querySelectorAll<HTMLElement>('[data-report-row]')].filter(exposed).map(n => n.dataset.reportRow)
    if (rows.length !== list.rows.length || rows.some((id,i) => id !== list.rows[i])) return 'pending'
    if (root.querySelector('[data-saved-run]')) return 'unavailable'
    const reader = list.selected ? one(root,'[data-reader]') : undefined
    if (list.selected && (!reader || reader.dataset.reader !== list.selected || !drawn(reader))) return 'pending'
    const article = reader && one(reader, '[data-report-drive-page]')
    if (reader && (!article || committedReportPage(article)?.report !== publishedReport(list.selected!))) return 'pending'
    if (!list.selected && root.querySelector('[data-reader]')) return 'pending'
    const next = reader && one(reader,'button[aria-label="Older report"]'), prev = reader && one(reader,'button[aria-label="Newer report"]'), close = reader && one(reader,'button[aria-label="Close the report"]')
    const folds = article ? [...article.querySelectorAll<HTMLDetailsElement>('details')].filter(d => {
      for(let parent = d.parentElement?.closest('details'); parent; parent = parent.parentElement?.closest('details')) {
        if (!parent.open) return false
      }
      return exposed(d)
    }) : []
    if (!acted) {
      if (readerId && list.selected !== readerId) return 'unavailable'
      switch(action.op) {
        case 'unread': case 'clear-unread': {
          const unread = action.op === 'unread', control = one(root,`button[data-show="${unread ? 'unread' : 'all'}"]`)
          if (!control || !present(control)) return 'unavailable'
          if (list.unread !== unread) control.click()
          break
        }
        // A type or a category waits in a menu. Its mounted pill admits the choice, which is then made as the menu makes it.
        case 'kind': if (!present(one(root,'button[data-report-menu="kind"]'))) return 'unavailable'; if (list.kind !== action.value) list.chooseKind(action.value); break
        case 'category': if (!present(one(root,'button[data-report-menu="kind"]')) || !list.categories.some(c => c.value === action.value)) return 'unavailable'; if (list.category !== action.value) list.chooseCategory(action.value); break
        case 'clear-category': {
          if (list.category !== null) {
            if (!present(one(root,'button[data-report-menu="category"]'))) return 'unavailable'
            list.chooseCategory(null)
          }
          break
        }
        case 'title': if (!present(one(root,'input[data-title-filter]'))) return 'unavailable'; if (list.title !== action.value) list.chooseTitle(action.value); break
        case 'clear-title': {
          if (list.title !== '') {
            const control = one(root,'button[aria-label="Clear the search"]')
            if (!control || !present(control)) return 'unavailable'
            control.click()
          }
          break
        }
        case 'clear-routine': {
          if (list.routine !== null) {
            const control = one(root,'button[aria-label="Show reports from all routines"]')
            if (!control || !present(control)) return 'unavailable'
            control.click()
          }
          break
        }
        case 'more': if (!list.remaining || !one(root,'[data-report-more]')) return 'unavailable'; drawnBefore = list.rows.length; list.more(); break
        case 'close':
          if (close && present(close)) { expectedId = null; close.click() }
          else if (list.close) { expectedId = null; list.close() }
          else return 'unavailable'
          break
        case 'newer': case 'older': {
          const delta = action.op === 'newer' ? -1 : 1
          const button = action.op === 'newer' ? prev : next
          const target = neighbor(list.filtered,action.id,delta)
          if (!target || publishedReport(target.id) !== target) return 'unavailable'
          expectedId = target.id
          if (button && present(button)) button.click()
          else if (list.step) list.step(delta)
          else return 'unavailable'
          if (useReports.getState().openId !== expectedId) return 'unavailable'
          break
        }
        case 'discuss': {
          const discuss = reader && one(reader,'button[title="Discuss with hobkin (r)"]')
          if (!discuss || !present(discuss) || !current()) return 'unavailable'
          discuss.click()
          discussedDraft = useReportReply.getState().report
          break
        }
        case 'fold': {
          const detail = folds[action.fold - 1], summary = detail && one(detail,':scope > summary')
          if (!detail || !summary || !exposed(summary)) return 'unavailable'
          if (!present(summary)) summary.scrollIntoView({block:'center',behavior:'instant'})
          if (!present(summary) || !current()) return 'unavailable'
          expectedFold = !detail.open; summary.click(); break
        }
        case 'reader': case 'list': break
      }
      acted = true
      if (action.op !== 'list' && action.op !== 'reader') return 'pending'
    }
    if (action.op === 'more' && list.rows.length <= drawnBefore) return 'pending'
    if (expectedId !== undefined && list.selected !== expectedId) return 'pending'
    if (action.op === 'close') {
      const row = reportCloseRow(root, action.id)
      if (row && (row.dataset.reportRow !== (list.rows.includes(action.id) ? action.id : list.rows[0]) || document.activeElement !== row)) return 'pending'
    }
    if (expectedFold !== undefined && (action.op !== 'fold' || folds[action.fold-1]?.open !== expectedFold)) return 'pending'
    if (action.op === 'kind' && list.kind !== action.value || action.op === 'category' && list.category !== action.value || action.op === 'title' && list.title !== action.value || action.op === 'unread' && !list.unread || action.op === 'clear-unread' && list.unread || action.op === 'clear-category' && list.category !== null || action.op === 'clear-title' && list.title !== '' || action.op === 'clear-routine' && list.routine !== null || action.op === 'routine' && list.routine !== action.id) return 'pending'
    const draft = useReportReply.getState().report
    const discussed = !!draft && draft.id === list.selected && (!draft.kind || draft.kind === 'report')
    if (action.op === 'discuss' && (!discussed || draft !== discussedDraft)) return 'unavailable'
    const hasNewer = prev ? !prev.matches(':disabled') : Boolean(list.selected && neighbor(list.filtered, list.selected, -1))
    const hasOlder = next ? !next.matches(':disabled') : Boolean(list.selected && neighbor(list.filtered, list.selected, 1))
    return { kind:list.kind, category:list.category, routine:list.routine, title:list.title, unread:list.unread, counts:list.counts, categories:list.categories, rows:list.rows, remaining:list.remaining, selected:list.selected,
      reader: article ? { shortAvailable:!!shortOf(publishedReport(list.selected!)!), short:!!article.querySelector('[data-report-drive-part="short"]'), full:!!article.querySelector('[data-report-drive-part="full"]'), newer:hasNewer, older:hasOlder, discussed, folds:folds.map((f,i) => ({index:i+1,label:one(f,':scope > summary')?.textContent ?? '',open:f.open})) } : null }
  }
}
