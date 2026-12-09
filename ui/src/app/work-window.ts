import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useView } from './view-store.ts'
import type { ShellLanding, UiDriveObservation } from './ui-drive.ts'
import { WORKLOAD_ROWS } from '@/features/work/workload.ts'
import { statusLine } from '@/features/work/work-status.ts'
import { listedAgents } from '@/features/hobkins/list.ts'
import { queueSignature } from '@/features/work/queue-sheet.ts'

export interface WorkDestination {
  tab?: 'work' | 'reviews' | 'statistics'
  project?: string | null
  section?: 'working' | 'queue' | 'finished' | 'workload' | 'allowance' | 'hold' | 'discovery' | 'new-project'
  item?: string
}

export interface WorkReceipt extends WorkDestination {
  tab: NonNullable<WorkDestination['tab']>
}
export type WorkLanding = ShellLanding & { receipt?: WorkReceipt; expectedOverlay?: 'detail-queue' | 'detail-workload' | 'detail-discover' | 'detail-new-project' }

type Drawn = (node: Element | null | undefined) => node is HTMLElement
const source = () => {
  const host = hostStore.getState()
  return isLive(host) && host.snapshotReady && host.snapshot.connection === 'connected' && host.work ? host : null
}

/** Only resolve reviewed selectors by exact attribute value; never dispatch a row's primary action. */
function unique(scope: ParentNode, selector: string, attribute?: string, value?: string): HTMLElement | undefined {
  const nodes = [...scope.querySelectorAll<HTMLElement>(selector)].filter(node => attribute === undefined || node.getAttribute(attribute) === value)
  return nodes.length === 1 ? nodes[0] : undefined
}

/** The ordinary Work screen and its real controls perform every step. The receipt is a predicate on the mounted window. */
export function openMountedWork(action: WorkDestination, before: UiDriveObservation, page: Document, drawn: Drawn, reachable: (node: HTMLElement) => boolean, mayAct: () => boolean = () => true): WorkLanding | undefined {
  const origin = source()
  if (!origin || !mayAct() || !before.visible || !before.owner || before.overlay || before.overlayStack?.length || before.surface) return
  const { project, section, item } = action
  const tab = action.tab === 'statistics' ? 'numbers' : action.tab ?? 'work'
  if ((project !== undefined || section === 'working' || section === 'queue' || section === 'finished') && tab !== 'work') return
  if (item !== undefined && !section) return
  if (section === 'workload' && item !== undefined && !WORKLOAD_ROWS.some(row => row === item)) return
  const discoveryIdentity = section==='discovery'&&item ? origin.work!.projects.find(row=>row.slug===item && ['proposed','skipped','dropped'].includes(row.state)) : undefined
  if(section==='discovery'&&item&&!discoveryIdentity) return
  if (project && origin.work!.projects.filter(row => row.slug === project).length !== 1) return
  if (section === 'allowance' && (!item || origin.work!.allowance?.at !== item)) return
  if (section === 'finished' && item && origin.work!.finished.flatMap(group => group.changes).filter(change => change.key === item && (!project || project === change.slug)).length !== 1) return

  const view = useView.getState()
  if (view.screen !== 'work') view.openScreen('work') // unlike a fresh menu visit, retain the way back
  if (!mayAct()) return
  useView.getState().engageCanvas()
  const currentAction = () => mayAct() && source()?.epoch === origin.epoch && source()?.home === origin.home
  const present = (node: HTMLElement) => {
    if (!currentAction() || !node.isConnected || node.closest('[hidden], [inert], [aria-hidden="true"], [data-ending-style], [data-base-ui-inert]')) return false
    if (!drawn(node) || !reachable(node)) node.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
    return currentAction() && drawn(node) && reachable(node)
  }
  const click = (node: HTMLElement, aboutToClick?: () => void) => {
    if (!present(node) || node.matches(':disabled, [aria-disabled="true"]')) return false
    node.focus({ preventScroll: true }); if (!currentAction() || !present(node)) return false
    aboutToClick?.()
    node.click(); return true
  }
  let focusOwner: HTMLElement | undefined
  const focus = (node: HTMLElement) => {
    if (focusOwner && focusOwner !== node) return false
    focusOwner ??= node
    if (!present(node) || node.matches(':disabled, [aria-disabled="true"]')) return false
    if (page.activeElement === node) return true
    node.focus({ preventScroll: true }); return false // require a later observation after focus moves
  }
  let opened: 'detail-queue' | 'detail-workload' | 'detail-discover' | 'detail-new-project' | undefined
  let rootOwner: HTMLElement | undefined
  let contentOwner: HTMLElement | object | undefined = before.screen === 'work' ? before.owner : undefined
  let pinnedTab: HTMLElement | undefined
  let pinnedChip: HTMLElement | undefined
  let sheetOwner: HTMLElement | undefined
  let settingOwner: HTMLElement | undefined
  let chosenProject: string | undefined
  let selectedHold: string | undefined
  const verify: ShellLanding = observed => {
    const current = source()
    if (!mayAct() || !current || current.epoch !== origin.epoch || current.home !== origin.home || !observed.visible || observed.screen !== 'work' || observed.routeKey !== 'work' || useView.getState().screen !== 'work') return false
    if (project && current.work!.projects.filter(row => row.slug === project).length !== 1) return false
    if (opened) {
      if (chosenProject && current.work!.projects.filter(row => row.slug === chosenProject).length !== 1) return false
      if (section === 'hold') {
        const control = statusLine(current.work!, Date.now()).control?.act
        if (control?.do !== 'sheet' || control.at !== selectedHold) return false
      }
      if (observed.overlayStack?.length !== 1 || observed.overlayStack[0] !== opened) return false
      const overlay = unique(page, '[data-ui-drive-overlay]', 'data-ui-drive-overlay', opened)
      if (!overlay || !drawn(overlay) || !reachable(overlay) || (sheetOwner && sheetOwner !== overlay) || !rootOwner?.isConnected || !contentOwner) return false
      sheetOwner ??= overlay
      if (opened === 'detail-discover' || opened === 'detail-new-project') {
        const content=unique(page,'[data-active-canvas-screen="work"] [data-canvas-screen="work"] > [data-ui-drive-content]')
        if(content!==contentOwner || !pinnedTab?.isConnected || pinnedTab.getAttribute('aria-selected')!=='true' || !pinnedChip?.isConnected || pinnedChip.getAttribute('aria-checked')!=='true') return false
      }
      if (opened === 'detail-new-project') {
        const field = unique(overlay, 'input[data-new-folder]')
        // The existing New project route gives the user the actual folder field.
        // Do not press Open… (native chooser) or Add (repository registration).
        return !!field && focus(field)
      }
      if (opened === 'detail-discover') {
        if (!item) return true
        if(!discoveryIdentity) return false
        const matches=current.work!.projects.filter(row=>row.slug===item && row.state===discoveryIdentity?.state && row.name===discoveryIdentity.name && row.level===discoveryIdentity.level)
        if(matches.length!==1) return false
        const row = unique(overlay, '[data-world-project]', 'data-world-project', item)
        return !!row && focus(row)
      }
      // The sheet may make its source inert, but the exact mounted tab and filter
      // that opened it must still be selected (no new content or hidden row evidence).
      const content = unique(page, '[data-active-canvas-screen="work"] [data-canvas-screen="work"] > [data-ui-drive-content]')
      const root = content && unique(content, '[data-work-drive-root]')
      if (content !== contentOwner || root !== rootOwner || !root) return false
      const activeTab = [...root.querySelectorAll<HTMLElement>('[role="tab"][data-ui-drive-tab]')].filter(node => node.getAttribute('aria-selected') === 'true')
      const activeChip = unique(root, '[role="radio"][data-slug][aria-checked="true"]')
      if (activeTab.length !== 1 || activeTab[0] !== pinnedTab || pinnedTab?.getAttribute('data-ui-drive-tab') !== tab || activeChip !== pinnedChip || pinnedChip?.getAttribute('data-slug') !== chosenProject) return false
      if (opened === 'detail-queue') {
        const filter = unique(overlay, '[data-work-queue-project]')
        if (!filter || filter.getAttribute('data-work-queue-project') !== chosenProject || filter.getAttribute('data-work-queue-signature') !== queueSignature(current.work!.queue, current.work!.queued)) return false
        if (item === undefined) return true
        const row = unique(overlay, '[data-sheet-row]', 'data-sheet-row', item)
        return !!row && (!chosenProject || row.getAttribute('data-work-queue-slug') === chosenProject) && focus(row)
      }
      const setting = item ?? selectedHold
      if (!setting) return true
      const row = unique(overlay, '[data-setting]', 'data-setting', setting)
      if (!row || (settingOwner && settingOwner !== row)) return false
      settingOwner ??= row
      const activeControl = page.activeElement
      if (drawn(activeControl) && row.contains(activeControl) && (!focusOwner || focusOwner === activeControl) && present(activeControl) && !activeControl.matches(':disabled, [aria-disabled="true"]')) return true
      const control = row.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled), [role="spinbutton"]')
      return !!control && focus(control)
    }
    if (observed.overlay || observed.overlayStack?.length || observed.surface || !observed.owner) return false
    const content = unique(page, '[data-active-canvas-screen="work"] [data-canvas-screen="work"] > [data-ui-drive-content]')
    if (!content || content !== observed.owner) return false
    const root = unique(content, '[data-work-drive-root]')
    if (!root || !drawn(root) || (rootOwner && rootOwner !== root)) return false
    rootOwner ??= root
    contentOwner ??= content
    if (contentOwner !== content) return false
    const tabButton = unique(root, '[role="tab"][data-ui-drive-tab]', 'data-ui-drive-tab', tab)
    if (!tabButton) return false
    if (tabButton.getAttribute('aria-selected') !== 'true') { click(tabButton); return false }
    const activeTabs = [...root.querySelectorAll<HTMLElement>('[role="tab"][data-ui-drive-tab]')].filter(node => node.getAttribute('aria-selected') === 'true')
    if (activeTabs.length !== 1 || activeTabs[0] !== tabButton || !present(tabButton)) return false
    pinnedTab = tabButton
    // Omitted filter retains the actual selection; null (or CLI's explicit all) clears it.
    if (tab === 'work') {
      const currentChip = unique(root, '[role="radio"][data-slug][aria-checked="true"]')
      if (!currentChip) return false
      const selected = currentChip.getAttribute('data-slug') ?? ''
      if (selected && current.work!.projects.filter(row => row.slug === selected).length !== 1) return false
      if (project !== undefined && selected !== (project ?? '')) {
        const chip = unique(root, '[role="radio"][data-slug]', 'data-slug', project ?? '')
        if (chip) click(chip)
        return false
      }
      if (!present(currentChip)) return false
      chosenProject = selected
      pinnedChip = currentChip
      if (!section && project !== undefined) return focus(currentChip)
    }
    if (!section) return focus(tabButton)
    if (section === 'discovery' || section === 'new-project') {
      const button = unique(root, section === 'discovery' ? '[data-work-discover]' : '[data-new-project]')
      if (!button) return false
      if (section === 'discovery' && item && current.work!.projects.filter(row => row.slug === item && ['proposed','skipped','dropped'].includes(row.state)).length !== 1) return false
      click(button, () => { landing.expectedOverlay = opened = section === 'discovery' ? 'detail-discover' : 'detail-new-project' })
      return false
    }
    if (section === 'queue' || section === 'workload' || section === 'hold') {
      const button = unique(root, section === 'queue' ? '[data-work-queue]' : section === 'workload' ? '[data-work-workload]' : '[data-work-hold-setting]')
      if (!button) return false
      if (section === 'hold') {
        selectedHold = button.getAttribute('data-work-hold-setting') ?? undefined
        if (item !== undefined && item !== selectedHold) return false
      }
      // Mark only the exact reviewed control about to be clicked. A synchronous
      // render can observe its own sheet before click returns.
      click(button, () => { landing.expectedOverlay = opened = section === 'queue' ? 'detail-queue' : 'detail-workload' })
      return false
    }
    if (section === 'allowance') {
      if (current.work!.allowance?.at !== item) return false
      const button = unique(root, '[data-work-allowance]', 'data-work-allowance', item)
      return !!button && focus(button) // never accept a request by navigating to it
    }
    const area = unique(root, '[data-work-section]', 'data-work-section', section)
    if (!area) return false
    if (!item) return focus(area)
    const marker = section === 'working' ? 'data-agent-node' : 'data-change'
    if (section === 'working' && listedAgents(current.snapshot).filter(agent => agent.id === item && !agent.durable).length !== 1) return false
    if (section === 'finished' && current.work!.finished.flatMap(group => group.changes).filter(change => change.key === item && (!chosenProject || change.slug === chosenProject)).length !== 1) return false
    const row = unique(area, `[${marker}]`, marker, item)
    return !!row && focus(row)
  }
  const landing: WorkLanding = observed => {
    if (!verify(observed)) return false
    landing.receipt = {
      tab: tab === 'numbers' ? 'statistics' : tab,
      ...(tab === 'work' ? { project: chosenProject || null } : {}),
      ...(section ? { section } : {}),
      ...(item !== undefined ? { item } : selectedHold ? { item: selectedHold } : {}),
    }
    return true
  }
  return landing
}
