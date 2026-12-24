import { committedReportPage, committedReportUndo, committedSavedRun } from '@/features/reports/report-drive-binding.ts'
import { shortOf } from '@/features/reports/report.ts'
import { openPublishedReport, pendingReport, publishedReport, useReports } from '@/features/reports/store.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { shownIntegration } from './integration-window.ts'
import { useView } from './view-store.ts'
import type { ShellLanding, UiDriveObservation } from './ui-drive.ts'
import type { OpenReportAction, ReportReceipt } from '#shared/protocol/ui-drive-report.ts'
export type ReportLanding = ShellLanding & { receipt?: ReportReceipt }
type Drawn = (node: Element | null | undefined) => node is HTMLElement

const clear = (observation: UiDriveObservation) => observation.visible && observation.owner && !observation.overlay && !observation.overlayStack?.length && !observation.surface
const source = () => {
  const host = hostStore.getState()
  return isLive(host) && host.home !== null && host.snapshotReady && host.snapshot.connection === 'connected' ? host : null
}
const unique = (scope: ParentNode, selector: string) => {
  const nodes = scope.querySelectorAll<HTMLElement>(selector)
  return nodes.length === 1 ? nodes[0] : undefined
}
/** Select one live, published report through the ordinary Reports route, then use only the Reader's native part and saved-run controls. */
export function openMountedReport(action: OpenReportAction, before: UiDriveObservation, page: Document, drawn: Drawn, reachable: (node: HTMLElement) => boolean, mayAct: () => boolean = () => true): ReportLanding | undefined {
  if (action.navigation === 'delete' || action.navigation === 'undo') return changeMountedDelete(action, before, page, drawn, reachable, mayAct)
  const origin = source(), report = publishedReport(action.id)
  if (!origin || !report || !mayAct() || !clear(before) || before.screen === 'connect') return
  // A part screen has a normalized public name. Require its concrete route and admitted Canvas mount.
  if (before.screen === 'integration-screen' ? !shownIntegration(before, drawn) : before.screen !== useView.getState().screen) return
  const savedShort = shortOf(report)
  if (action.part === 'short' && !savedShort) return // Never navigate or request a new short version.
  const inspecting = action.navigation === 'saved-inspect' || action.navigation === 'saved-focus' || action.navigation === 'saved-toggle'
  if (action.navigation === 'back' || inspecting) {
    if (before.screen !== 'reports' || before.routeKey !== 'reports' || before.selection !== `reports:${report.id}` || useReports.getState().openId !== report.id) return
  } else if (!openPublishedReport(report)) return
  const revision = useReports.getState().selectionRevision
  if (!mayAct()) return
  if (action.navigation !== 'back' && !inspecting) {
    useView.getState().openScreen('reports')
    if (!mayAct()) return
    useView.getState().engageCanvas()
  }

  let owner = before.routeKey === 'reports' ? before.owner : null
  let rootOwner: HTMLElement | undefined, articleOwner: HTMLElement | undefined, reopenedShort = false, toggled = false, invalid = false, openedSaved = false, backed = false
  let proof: boolean | undefined, checking = false, inspectionDrive: NonNullable<ReturnType<typeof committedSavedRun>>['drive']
  let pendingSaved: ReturnType<NonNullable<typeof inspectionDrive>['target']>
  let savedOwner: HTMLElement | undefined, readerOwner: HTMLElement | undefined
  const current = () => {
    const host = source(), state = useReports.getState()
    return !!host && host.home === origin.home && host.owner === origin.owner && host.epoch === origin.epoch && publishedReport(action.id) === report && state.inbox.reports.some(row => row === report) && state.openId === action.id && state.selectionRevision === revision
  }
  const exposed = (node: HTMLElement) => node.isConnected && !node.closest('[hidden], [inert], [aria-hidden="true"], [data-ending-style], [data-base-ui-inert]')
  const present = (node: HTMLElement, part = false) => {
    if (!mayAct() || !exposed(node)) return false
    const painted = () => drawn(node) && (reachable(node) || (part &&
      // Long Markdown may span many viewports. An actually reachable rendered child is sufficient;
      // do not move a reader that is already showing the requested body just to center the wrapper.
      [...node.querySelectorAll<HTMLElement>('p, li, pre, h1, h2, h3, h4, section, summary')].some(child => drawn(child) && reachable(child))))
    if (!painted()) node.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})
    return painted()
  }
  const landing: ReportLanding = observed => {
    delete landing.receipt
    if (!current() || !mayAct() || !clear(observed) || useView.getState().screen !== 'reports') invalid = true
    if (invalid || observed.screen !== 'reports' || observed.routeKey !== 'reports' || observed.selection !== `reports:${report.id}`) return false
    const content = unique(page, '[data-active-canvas-screen="reports"] [data-canvas-screen="reports"] > [data-ui-drive-content]')
    if (!content || content !== observed.owner) return false
    if (owner && owner !== content) { invalid = true; return false }
    owner = content
    const root = unique(content, '[data-report-drive-root]')
    if (!root || !drawn(root)) return false
    if (rootOwner && rootOwner !== root) { invalid = true; return false }
    rootOwner = root
    // A native saved run covers the ordinary reader. Never attest the covered body as a reader.
    const panels = root.querySelectorAll<HTMLElement>('[data-saved-run]')
    if (panels.length > 1) return false
    const reader = unique(root, '[data-reader]')
    if (!reader || reader.getAttribute('data-reader') !== report.id || !drawn(reader)) return false
    if (readerOwner && readerOwner !== reader) { invalid = true; return false }
    readerOwner = reader
    const panel = panels[0]
    if (panel && !action.navigation) return false
    const readerPage = unique(reader, '[data-reader-page]')
    if (!readerPage || readerPage.getAttribute('data-reader-page') !== report.id || !drawn(readerPage)) return false
    const article = unique(readerPage, '[data-report-drive-page]')
    if (!article || !exposed(article)) return false
    const binding = committedReportPage(article)
    if (!binding || binding.report !== report) return false
    if (articleOwner && articleOwner !== article) { invalid = true; return false }
    articleOwner = article
    if (panel) {
      if (!reader.contains(panel) || !present(panel) || committedSavedRun(panel)?.report !== report) return false
      if (savedOwner && savedOwner !== panel) { invalid = true; return false }
      savedOwner = panel
      if (inspecting) {
        const committed = committedSavedRun(panel), drive = committed?.drive
        if (!committed?.ready || !drive || (inspectionDrive && inspectionDrive!==drive)) { invalid=true;return false }
        inspectionDrive=drive
        if (!checking) { checking=true;void drive.unchanged().then(value=>{proof=value;if (!value) drive.clear()});return false }
        if (proof!==true || !current() || !mayAct()) return false
        if (action.navigation==='saved-inspect') {
          landing.receipt={id:report.id,part:'saved-run-inspect',inspection:drive.inspect(content)}
          return true
        }
        if (action.navigation!=='saved-focus' && action.navigation!=='saved-toggle') return false
        if (pendingSaved) {
          if (!drive.changed(pendingSaved)) return false
          landing.receipt={id:report.id,part:'saved-run-action',ref:action.ref}
          return true
        }
        const selected=drive.target(action.ref, content)
        if (!selected || !panel.contains(selected.node) || (action.navigation==='saved-focus')!==(selected.value.open===null) || !present(selected.node) || !current() || !mayAct()) return false
        drive.clear()
        if (action.navigation==='saved-focus') {
          selected.node.focus({preventScroll:true})
          if (page.activeElement !== selected.node) { invalid=true;return false }
        } else {
          if (selected.node.getAttribute('data-saved-control') !== null) {
            if (selected.node.matches(':disabled, [aria-disabled="true"]')) return false
            pendingSaved=selected
            selected.node.click()
            return false
          }
          const details=selected.node.parentElement
          if (details?.tagName!=='DETAILS') return false
          selected.node.click()
          if ((details as HTMLDetailsElement).open === selected.value.open) { invalid=true;return false }
        }
        landing.receipt={id:report.id,part:'saved-run-action',ref:action.ref}
        return true
      }
      const back = unique(panel, 'button[data-report-drive-saved-back]')
      if (!back || back.matches(':disabled, [aria-disabled="true"]') || !present(back) || !current() || !mayAct()) return false
      if (action.navigation === 'saved-run' && openedSaved && committedSavedRun(panel)?.ready) {
        landing.receipt = {id:report.id,part:'saved-run'}
        return true
      }
      if (action.navigation === 'back' && !backed) {
        backed = true
        back.click()
      }
      return false
    }
    if (inspecting) return false
    if ((action.navigation === 'back' && !backed) || (action.navigation === 'saved-run' && openedSaved)) return false

    if (action.navigation === 'saved-run') {
      const control = unique(readerPage, 'button[data-report-drive-saved-open]')
      if (!control || control.matches(':disabled, [aria-disabled="true"]') || !present(control) || !current() || !mayAct()) return false
      openedSaved = true
      control.click()
      return false
    }
    if (action.part === 'short' && binding.short !== savedShort) {
      // The native reader intentionally freezes a late-arriving short while reading. An explicit
      // open-short request can reopen the saved version, but cannot generate one or change a preference.
      if (reopenedShort || !savedShort || !binding.reopenSavedShort || !present(reader) || !current() || !mayAct()) return false
      reopenedShort = true
      binding.reopenSavedShort()
      return false
    }
    const fullParts = article.querySelectorAll<HTMLElement>('[data-report-drive-part="full"]')
    const shortParts = article.querySelectorAll<HTMLElement>('[data-report-drive-part="short"]')
    const toggles = article.querySelectorAll<HTMLButtonElement>('button[data-ui-drive-control="report-full"]')
    let part: 'full' | 'short' = 'full'
    if (binding.short) {
      if (shortParts.length !== 1 || toggles.length !== 1) return false
      const toggle = toggles[0]!, expanded = toggle.getAttribute('aria-expanded')
      if (expanded !== 'true' && expanded !== 'false') return false
      part = expanded === 'true' ? 'full' : 'short'
      if (fullParts.length !== (part === 'full' ? 1 : 0)) return false
      if (action.part && action.part !== part) {
        if (toggled || toggle.matches(':disabled, [aria-disabled="true"]') || !present(toggle) || !current() || !mayAct()) return false
        toggled = true
        toggle.click() // Native local expansion only. Wait for the next committed DOM before claiming it.
        return false
      }
    } else if (shortParts.length || toggles.length || fullParts.length !== 1 || action.part === 'short') return false
    if (part === 'short' && binding.short !== savedShort) return false
    const body = part === 'full' ? fullParts[0] : shortParts[0]
    if (!body || !present(body, true) || !current() || !mayAct()) return false
    landing.receipt = {id:report.id,part}
    return true
  }
  return landing
}

/** Stage only from the current native reader; undo only the currently mounted, exact pending instance. */
function changeMountedDelete(action: OpenReportAction, before: UiDriveObservation, page: Document, drawn: Drawn, reachable: (node: HTMLElement) => boolean, mayAct: () => boolean): ReportLanding | undefined {
  const origin = source(), staging = action.navigation === 'delete'
  const selected = useReports.getState(), report = staging ? publishedReport(action.id) : undefined
  let pending = staging ? undefined : pendingReport(action.id)
  if (!origin || !clear(before) || !mayAct() || before.routeKey !== 'reports' || before.screen !== 'reports' || useView.getState().screen !== 'reports') return
  if (staging ? !report || selected.openId !== action.id || before.selection !== `reports:${action.id}` : !pending || selected.openId === action.id) return
  let rootOwner: HTMLElement | undefined, restored: ReturnType<typeof publishedReport>, asked = false, clicked = false, invalid = false
  const current = () => {
    const host = source()
    return !!host && host.home === origin.home && host.owner === origin.owner && host.epoch === origin.epoch
  }
  const exposed = (node: HTMLElement) => node.isConnected && !node.closest('[hidden], [inert], [aria-hidden="true"], [data-ending-style], [data-base-ui-inert]')
  const control = (node: HTMLElement | undefined): node is HTMLElement => !!node && exposed(node) && drawn(node) && reachable(node) && !node.matches(':disabled, [aria-disabled="true"]')
  const landing: ReportLanding = observed => {
    delete landing.receipt
    if (!mayAct() || !current() || !clear(observed) || observed.owner !== before.owner || observed.routeKey !== 'reports' || observed.screen !== 'reports' || useView.getState().screen !== 'reports') invalid = true
    if (invalid) return false
    const content = unique(page, '[data-active-canvas-screen="reports"] [data-canvas-screen="reports"] > [data-ui-drive-content]')
    if (!content || content !== observed.owner) return false
    const root = unique(content, '[data-report-drive-root]')
    if (!root || !drawn(root) || !exposed(root)) return false
    if (rootOwner && rootOwner !== root) { invalid = true; return false }
    rootOwner = root
    if (root.querySelectorAll('[data-saved-run]').length) return false
    const state = useReports.getState()
    const undo = pending && [...root.querySelectorAll<HTMLElement>('button[data-report-drive-undo]')].filter(node => committedReportUndo(node) === pending)
    if (clicked) {
      if (state.openId === action.id || observed.selection === `reports:${action.id}` || !pending) { invalid = true; return false }
      if (staging) {
        if (pendingReport(action.id) !== pending) { invalid = true; return false }
        if (!undo || undo.length !== 1 || !control(undo[0])) return false
        landing.receipt = { id: action.id, part: 'pending-delete', until: pending.until }
      } else {
        if (state.inbox.removed !== null || !restored || publishedReport(action.id) !== restored) { invalid = true; return false }
        landing.receipt = { id: action.id, part: 'undone' }
      }
      return true
    }
    if (state.selectionRevision !== selected.selectionRevision) { invalid = true; return false }
    if (staging) {
      if (state.openId !== action.id || observed.selection !== `reports:${action.id}` || publishedReport(action.id) !== report) { invalid = true; return false }
      const reader = unique(root, '[data-reader]')
      if (!reader || !drawn(reader) || reader.getAttribute('data-reader') !== action.id) return false
      const readerPage = unique(reader, '[data-reader-page]')
      if (!readerPage || readerPage.getAttribute('data-reader-page') !== action.id) return false
      const article = unique(readerPage, '[data-report-drive-page]')
      if (!article || !exposed(article) || committedReportPage(article)?.report !== report) return false
      if (asked) {
        const confirm = unique(reader, 'button[data-report-drive-delete-confirm]')
        if (!control(confirm) || !mayAct() || !current()) return false
        confirm.click()
        pending = pendingReport(action.id)
        if (!pending) invalid = true
        clicked = true
        return false
      }
      const button = unique(reader, 'button[data-report-drive-delete]')
      if (!control(button) || !mayAct() || !current()) return false
      button.click()
      pending = pendingReport(action.id)
      if (pending) {
        clicked = true
      } else {
        asked = true
      }
      return false
    } else {
      if (!pending || pendingReport(action.id) !== pending || state.openId === action.id) { invalid = true; return false }
      if (!undo || undo.length !== 1 || !control(undo[0]) || !mayAct() || !current() || pendingReport(action.id) !== pending) return false
      undo[0].click()
      restored = publishedReport(action.id)
      if (!restored) invalid = true
      clicked = true
      return false
    }
  }
  return landing
}
