import type { LudicrousRun } from '#shared/protocol/ludicrous.ts'
import { isLudicrousResult, type LudicrousReceipt, type LudicrousDestination } from '#shared/protocol/ui-drive-ludicrous.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useView } from './view-store.ts'
import type { ShellLanding, UiDriveObservation } from './ui-drive.ts'
import { controlsOf } from '@/features/work/ludicrous-page.ts'

export type LudicrousLanding = ShellLanding & { receipt?: LudicrousReceipt; allowsNewProjectSheet?: boolean }
type Drawn = (node: Element | null | undefined) => node is HTMLElement
const source = () => {
  const host = hostStore.getState()
  return isLive(host) && host.snapshotReady && host.snapshot.connection === 'connected' && host.ludicrous ? host : null
}
const sameRun = (a: LudicrousRun | null, b: LudicrousRun | null) => a?.id === b?.id && a?.slug === b?.slug && a?.branch === b?.branch
const projectCheckout = (host: NonNullable<ReturnType<typeof source>>, slug: string) => {
  const projects = host.work?.projects.filter(project => project.slug === slug)
  if (projects?.length !== 1 || projects[0]!.state !== 'chosen' || projects[0]!.kind === 'goal') return undefined
  const rows = (host.snapshot.work as { projects?: {slug?: string; path?: string}[] } | undefined)?.projects?.filter(row => row.slug === slug)
  return rows?.length === 1 && rows[0]?.path ? rows[0].path : undefined
}
const clear = (observation: UiDriveObservation) => observation.visible && observation.owner && !observation.overlay && !observation.overlayStack?.length && !observation.surface
const hasNewProjectSheet = (observation: UiDriveObservation) => Boolean(observation.visible && observation.owner && !observation.surface && observation.overlayStack?.length === 1 && observation.overlayStack[0] === 'detail-new-project')
const unique = (scope: ParentNode, selector: string) => {
  const nodes = scope.querySelectorAll<HTMLElement>(selector)
  return nodes.length === 1 ? nodes[0] : undefined
}

/** Explains why a requested Ludicrous run or preflight destination cannot be opened without starting work. */
export function ludicrousUnavailableReason(action: LudicrousDestination, before: UiDriveObservation): string {
  const origin = source()
  if (!origin) return 'Ludicrous mode is unavailable from the live host.'
  if (action.newProject === 'cancel') {
    if (before.screen !== 'ludicrous' || !hasNewProjectSheet(before)) return 'The Ludicrous New project sheet is not open to cancel.'
  } else if (!clear(before) || before.screen === 'connect') {
    return 'The window is not clear to open Ludicrous mode.'
  }
  const originalRun = origin.ludicrous!.run
  if (action.run !== undefined) {
    if (!originalRun) return `Ludicrous run ${action.run} cannot be reopened because the live host has no current saved run.`
    if (action.run !== originalRun.id) return `Ludicrous run ${action.run} cannot be reopened because the live host currently holds run ${originalRun.id}.`
  }
  if (action.phase !== undefined && action.phase !== originalRun?.phase) {
    return `Ludicrous run ${originalRun?.id ?? '(none)'} cannot be opened in phase ${action.phase}; current phase is ${originalRun?.phase ?? 'none'}.`
  }
  const target = action.source ?? (action.run !== undefined || action.phase !== undefined || (originalRun && (!action.project || action.project === originalRun.slug)) ? 'run' : 'preflight')
  if (target === 'run') {
    if (!originalRun) return 'No active or saved Ludicrous run is published by the live host.'
    if (action.project !== undefined && action.project !== originalRun.slug) return `Ludicrous run ${originalRun.id} belongs to project ${originalRun.slug}, not ${action.project}.`
  }
  if (target === 'preflight') {
    if (!controlsOf({ state: origin.ludicrous!, slug: action.project ?? null, idea: '', folder: null }).box) {
      return `Ludicrous preflight is unavailable while run ${originalRun?.id ?? '(current)'} is in phase ${originalRun?.phase ?? 'active'}.`
    }
    if (action.project !== undefined && !projectCheckout(origin, action.project)) {
      return `Project ${action.project} is not a registered code checkout for Ludicrous preflight.`
    }
  }
  return 'The requested Ludicrous destination is unavailable.'
}

/** Navigation only: the project dropdown and New project sheet cancel/open are local draft controls; no planning, approval, stop, add, or link is activated. */
export function openMountedLudicrous(action: LudicrousDestination, before: UiDriveObservation, page: Document, drawn: Drawn, reachable: (node: HTMLElement) => boolean, mayAct: () => boolean = () => true): LudicrousLanding | undefined {
  const origin = source()
  if (!mayAct() || !origin || before.screen === 'connect' || before.screen !== useView.getState().screen) return
  if (action.newProject === 'cancel') {
    if (before.screen !== 'ludicrous' || !hasNewProjectSheet(before)) return
  } else if (!clear(before)) return
  const originalRun = origin.ludicrous!.run
  if (action.run !== undefined && action.run !== originalRun?.id) return
  if (action.phase !== undefined && action.phase !== originalRun?.phase) return
  const target = action.newProject ? 'preflight' : action.source ?? (action.run !== undefined || action.phase !== undefined || (originalRun && (!action.project || action.project === originalRun.slug)) ? 'run' : 'preflight')
  if (target === 'run' && (!originalRun || (action.project !== undefined && action.project !== originalRun.slug))) return
  if (target === 'preflight' && (action.run !== undefined || action.phase !== undefined || !controlsOf({ state: origin.ludicrous!, slug: action.project ?? null, idea: '', folder: null }).box)) return
  const targetProject = target === 'run' ? originalRun?.slug : action.project
  const checkout = targetProject !== undefined ? projectCheckout(origin, targetProject) : undefined
  if (target === 'preflight' && action.project !== undefined && !checkout) return

  if (action.newProject !== 'cancel') {
    useView.getState().openScreen('ludicrous') // retain normal Back trail
    if (!mayAct()) return
    useView.getState().engageCanvas()
  }

  let rootOwner: HTMLElement | undefined
  let invalid = false
  let clickedNewProject = false
  let clickedCancel = false
  const present = (node: HTMLElement) => {
    if (!mayAct() || !node.isConnected || node.closest('[hidden], [inert], [aria-hidden="true"], [data-ending-style], [data-base-ui-inert]')) return false
    if (!drawn(node) || !reachable(node)) node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    return drawn(node) && reachable(node)
  }
  const landing: LudicrousLanding = observed => {
    delete landing.receipt
    const current = source()
    if (!current || current.home !== origin.home || current.epoch !== origin.epoch || !sameRun(originalRun, current.ludicrous!.run) || (targetProject !== undefined && projectCheckout(current, targetProject) !== checkout)) invalid = true
    const allowedState = action.newProject ? (clear(observed) || hasNewProjectSheet(observed)) : clear(observed)
    if (!mayAct() || invalid || !current || !allowedState || observed.screen !== 'ludicrous' || observed.routeKey !== 'ludicrous' || useView.getState().screen !== 'ludicrous') return false
    const run = current.ludicrous!.run
    if (action.phase !== undefined && run?.phase !== action.phase) return false
    const content = unique(page, '[data-active-canvas-screen="ludicrous"] [data-canvas-screen="ludicrous"] > [data-ui-drive-content]')
    if (!content || content !== observed.owner) return false
    const root = unique(content, '[data-ludicrous-drive-root]')
    if (!root || !drawn(root)) return false
    if (rootOwner && rootOwner !== root) { invalid = true; return false }
    rootOwner ??= root
    if (root.getAttribute('data-ludicrous-run') !== (run?.id ?? '') || root.getAttribute('data-ludicrous-phase') !== (run?.phase ?? '') || root.getAttribute('data-ludicrous-run-project') !== (run?.slug ?? '')) return false
    if (target === 'run' && run) {
      const summary = unique(root, '[data-ludicrous-run-summary]')
      if (!summary || !present(summary)) return false
      const result = run.pr && (run.phase === 'stopped' || run.phase === 'done') ? run.pr : null
      if (result) {
        const link = unique(root, 'a[data-ludicrous-result]')
        if (!isLudicrousResult(result) || !link || !drawn(link) || link.getAttribute('href') !== result.url || link.getAttribute('data-ludicrous-result') !== String(result.draft)) return false
      }
      landing.receipt = { source: 'run', project: run.slug, run: run.id, phase: run.phase, ...(result ? { result: { ...result } } : {}) }
      return true
    }
    const picker = unique(root, 'select[data-ludicrous-project]') as HTMLSelectElement | undefined
    if (action.newProject === 'open') {
      if (hasNewProjectSheet(observed)) {
        const sheet = unique(page, '[data-ui-drive-overlay="detail-new-project"]')
        if (!sheet || !drawn(sheet)) return false
        landing.receipt = { source: 'preflight', project: picker?.value || null, newProject: 'open' }
        return true
      }
      if (!clickedNewProject) {
        const trigger = unique(root, 'button[data-ludicrous-new-project]')
        if (!trigger || !present(trigger) || trigger.matches(':disabled, [aria-disabled="true"]')) return false
        if (!mayAct()) return false
        clickedNewProject = true
        trigger.click()
      }
      return false
    }
    if (action.newProject === 'cancel') {
      if (clear(observed)) {
        landing.receipt = { source: 'preflight', project: picker?.value || null, newProject: 'cancelled' }
        return true
      }
      if (!clickedCancel) {
        const sheet = unique(page, '[data-ui-drive-overlay="detail-new-project"]')
        if (!sheet || !drawn(sheet)) return false
        const cancel = unique(sheet, '[data-new-project-cancel]') ?? [...sheet.querySelectorAll<HTMLElement>('button')].find(button => /^(Cancel|Close)$/i.test(button.textContent?.trim() ?? ''))
        if (!cancel || !present(cancel)) return false
        if (!mayAct()) return false
        clickedCancel = true
        cancel.click()
      }
      return false
    }
    if (!picker || !present(picker) || picker.matches(':disabled, [aria-disabled="true"]')) return false
    if (action.project !== undefined && picker.value !== action.project) {
      if ([...picker.options].filter(option => option.value === action.project && !option.disabled).length !== 1) return false
      if (!mayAct()) return false
      picker.value = action.project
      picker.dispatchEvent(new Event('change', { bubbles: true })) // ordinary local draft control, not a command
      return false
    }
    if (root.getAttribute('data-ludicrous-draft-project') !== picker.value) return false // wait for React's committed selection
    if (picker.value && !projectCheckout(current, picker.value)) return false
    if (page.activeElement !== picker) { if (!mayAct()) return false; picker.focus({ preventScroll: true }); return false }
    landing.receipt = { source: 'preflight', project: picker.value || null }
    return true
  }
  landing.allowsNewProjectSheet = Boolean(action.newProject)
  return landing
}
