import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useView } from './view-store.ts'
import type { ShellLanding, UiDriveObservation } from './ui-drive.ts'
import { WORKLOAD_ROWS } from '@/features/work/workload.ts'
import { statusLine } from '@/features/work/work-status.ts'
import { listedAgents } from '@/features/hobkins/list.ts'
import { queueSignature } from '@/features/work/queue-sheet.ts'

import type { WorkDestination, WorkReceipt, WorkOverlay } from '#shared/protocol/ui-drive-work.ts'
import { openMountedStatistics } from './statistics-window.ts'
import { finishedActionSelection, finishedActionRowVersion } from '#shared/protocol/finished-action-navigation.ts'
import { makeFinishedActionMenu, makeFinishedDraft } from '@/features/work/finished-action-drive.ts'
import { finishedEvidenceSelection, finishedEvidenceControl, proofEvidenceReceipt } from '@/features/work/finished-evidence-drive.ts'
import { tryItSelection, openTryItMenu, readTryItReceipt, tryItVersion } from '@/features/work/try-it-drive.ts'
export type { WorkDestination, WorkReceipt }
export type WorkLanding = ShellLanding & { receipt?: WorkReceipt; expectedOverlay?: WorkOverlay; expectedTryMenu?: string; expectedRoute?: string }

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
  // Old links still ask for the Work tab. Certify the new queue itself, even with no Work snapshot.
  if (action.tab === 'reviews') {
    const origin = hostStore.getState()
    if (!isLive(origin) || !origin.snapshotReady || origin.snapshot.connection !== 'connected' || !mayAct() || !before.visible || !before.owner || before.surface || before.overlay || before.overlayStack?.length) return
    useView.getState().openScreen('reviews')
    useView.getState().engageCanvas()
    const landing: WorkLanding = observed => {
      const now = hostStore.getState()
      if (!mayAct() || !isLive(now) || !now.snapshotReady || now.snapshot.connection !== 'connected' || now.home !== origin.home || now.epoch !== origin.epoch) return false
      if (observed.screen !== 'reviews' || observed.routeKey !== 'reviews' || !observed.visible || !observed.owner || observed.overlay || observed.overlayStack?.length || observed.surface) return false
      const queue = unique(observed.owner as HTMLElement, '[data-review-queue]')
      if (!queue || !drawn(queue)) return false
      landing.receipt = { tab: 'reviews' }
      return true
    }
    landing.expectedRoute = 'reviews'
    return landing
  }
  if (action.tab === 'statistics' && (action.days !== undefined || action.chart || action.project !== undefined || action.item || action.from || action.to || action.follow || action.return)) return openMountedStatistics(action, before, page, drawn, reachable, mayAct)
  const origin = source()
  const { project, section, item, part, order, head, verb, version, expires, run, draft } = action
  const queueSheetPart = section === 'queue' && (part === 'all-projects' || part === 'response' || part === 'dismiss-response' || part === 'close')
  const inOpenQueueSheet = queueSheetPart && before.workSheet === 'detail-queue' && before.screen === 'work' && !before.surface && before.overlayStack?.length === 1 && before.overlayStack[0] === 'detail-queue'
  if (part === 'close' && !inOpenQueueSheet) return
  if (!origin || !mayAct() || !before.visible || before.surface || (!inOpenQueueSheet && (!before.owner || before.overlay || before.overlayStack?.length))) return
  const tab = action.tab === 'statistics' ? 'numbers' : action.tab ?? 'work'
  if ((project !== undefined || section === 'working' || section === 'queue' || section === 'finished') && tab !== 'work') return
  if (item !== undefined && !section) return
  if (section === 'workload' && item !== undefined && !WORKLOAD_ROWS.some(row => row === item)) return
  const discoveryIdentity = section==='discovery'&&item ? origin.work!.projects.find(row=>row.slug===item && ['proposed','skipped','dropped'].includes(row.state)) : undefined
  if(section==='discovery'&&item&&!discoveryIdentity) return
  if (project && origin.work!.projects.filter(row => row.slug === project).length !== 1) return
  if (section === 'allowance' && (!item || origin.work!.allowance?.at !== item)) return
  const exactFinished = (host: NonNullable<ReturnType<typeof source>>) => host.work!.finished.flatMap(group => group.changes).filter(change => change.key === item && (!project || project === change.slug))
  const initialChange = section === 'finished' && item ? exactFinished(origin) : []
  if (section === 'finished' && item && (initialChange.length !== 1 || head && initialChange[0]!.head !== head)) return
  const finishedVersion = initialChange[0] && tryItVersion(initialChange[0])
  const tryVersion = part === 'try-it' && item ? tryItSelection(origin.work!, item) : undefined
  if (part === 'try-it' && !tryVersion) return

  const change = initialChange[0]
  if (part === 'action' && (!change || !head || !item || !verb || !version || !expires || expires <= Date.now() || expires > Date.now() + 60_000 || finishedActionSelection(origin.work!, change.slug, item, head, verb) !== version)) return
  const evidencePart = part === 'proof' || part === 'review' || part === 'pr' ? part : undefined
  const evidenceVersion = evidencePart && change ? finishedActionRowVersion(change) : undefined
  const evidence = evidencePart && change ? finishedEvidenceSelection(change, origin.proofs, evidencePart, run) : undefined
  if (evidencePart && !evidence) return
  let actionDestination: 'menu'|'inline'|undefined
  let proofDeparted = false
  const view = useView.getState()
  if (view.screen !== 'work') view.openScreen('work') // unlike a fresh menu visit, retain the way back
  if (!mayAct()) return
  if (!inOpenQueueSheet && !useView.getState().canvasEngaged) useView.getState().engageCanvas()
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
  let opened: WorkOverlay | undefined
  let finishedOwner: HTMLElement | undefined
  let layerOwner: HTMLElement | undefined
  let tryMenuOwner: HTMLElement | undefined
  let rootOwner: HTMLElement | undefined
  let contentOwner: HTMLElement | object | undefined = before.screen === 'work' ? before.owner ?? undefined : undefined
  let pinnedTab: HTMLElement | undefined
  let pinnedChip: HTMLElement | undefined
  let sheetOwner: HTMLElement | undefined
  let settingOwner: HTMLElement | undefined
  let chosenProject: string | undefined
  let selectedHold: string | undefined
  let queueResponse: { tone: 'done' | 'refused'; dismissible?: boolean; sheet?: true } | undefined
  let dismissClicked = false
  let closeClicked = false
  if (inOpenQueueSheet) {
    const content = unique(page, '[data-active-canvas-screen="work"] [data-canvas-screen="work"] > [data-ui-drive-content]')
    const root = content && unique(content, '[data-work-drive-root]')
    const activeTabs = root ? [...root.querySelectorAll<HTMLElement>('[role="tab"][data-ui-drive-tab]')].filter(node => node.getAttribute('aria-selected') === 'true') : []
    const activeChip = root && unique(root, '[role="radio"][data-slug][aria-checked="true"]')
    const selected = activeChip?.getAttribute('data-slug') ?? ''
    if (!content || !root || activeTabs.length !== 1 || activeTabs[0]!.getAttribute('data-ui-drive-tab') !== 'work' || !activeChip) return
    if (project !== undefined && selected !== (project ?? '')) return
    if (selected && origin.work!.projects.filter(row => row.slug === selected).length !== 1) return
    if (part === 'all-projects' && !selected) return
    contentOwner = content; rootOwner = root; pinnedTab = activeTabs[0]; pinnedChip = activeChip; chosenProject = selected; opened = 'detail-queue'
  }
  const exactMenu = part === 'action' && change && item && head && verb && version && expires ? makeFinishedActionMenu({ page, key:item, project:change.slug, head, verb, version, expires, drawn, reachable, mayAct:currentAction, clickTrigger:click }) : undefined
  const draftLanding = draft && verb && change && expires ? makeFinishedDraft(draft, verb, () => currentAction() && Date.now() < expires && finishedActionSelection(source()!.work!, change.slug, item!, head!, verb) === version, present, click, page) : undefined
  const trySourcePinned = () => {
    const content = unique(page, '[data-active-canvas-screen="work"] [data-canvas-screen="work"] > [data-ui-drive-content]')
    const root = content && unique(content, '[data-work-drive-root]')
    if (!root?.isConnected || root !== rootOwner || content !== contentOwner || !finishedOwner?.isConnected || !tryMenuOwner?.isConnected) return false
    const selected = [...root.querySelectorAll<HTMLElement>('[role="tab"][data-ui-drive-tab]')].filter(node => node.getAttribute('aria-selected') === 'true')
    const chip = unique(root, '[role="radio"][data-slug][aria-checked="true"]')
    return selected.length === 1 && selected[0] === pinnedTab && chip === pinnedChip && chip?.getAttribute('data-slug') === chosenProject
  }
  const verify: ShellLanding = observed => {
    const current = source()
    if (!mayAct() || !current || current.epoch !== origin.epoch || current.home !== origin.home || !observed.visible) return false
    const exactChanges = change ? exactFinished(current) : []
    const liveChange = exactChanges.length === 1 ? exactChanges[0] : undefined
    if (part === 'action' && (!change || !head || !item || !verb || !expires || expires <= Date.now() || finishedActionSelection(current.work!, change.slug, item, head, verb) !== version)) return false
    if (evidencePart && (!liveChange || current.work!.projects.filter(p=>p.slug===liveChange.slug).length !== 1 || finishedActionRowVersion(liveChange) !== evidenceVersion || finishedEvidenceSelection(liveChange, current.proofs, evidencePart, run) !== evidence)) return false
    if (proofDeparted) return !!change && !!head && !!run && observed.screen === 'proof' && observed.routeKey === 'proof' && observed.selectedEntity?.kind === 'proof' && observed.selectedEntity.id === run && useView.getState().screen === 'proof' && useView.getState().openProof === run && !!observed.owner && 'querySelectorAll' in observed.owner && !observed.overlay && !observed.overlayStack?.length && !observed.surface && proofEvidenceReceipt(observed.owner as HTMLElement, change.slug, change.item, head, run, drawn)
    if (observed.screen !== 'work' || observed.routeKey !== 'work' || useView.getState().screen !== 'work') return false
    if (finishedVersion) {
      const changes = exactFinished(current)
      if (changes.length !== 1 || tryItVersion(changes[0]!) !== finishedVersion || part === 'try-it' && tryItSelection(current.work!, item!) !== tryVersion) return false
    }
    if (observed.workMenu && observed.workMenu === landing.expectedTryMenu && exactMenu && trySourcePinned()) {
      if (!exactMenu.focus()) return false
      actionDestination='menu'; return true
    }
    if (opened === 'detail-try-it') return !!item && !!tryVersion && observed.workSheet === opened && trySourcePinned() && readTryItReceipt(page, item, tryVersion, drawn, reachable)
    if (observed.workMenu && observed.workMenu === landing.expectedTryMenu && part === 'try-it' && item && finishedOwner && tryMenuOwner && trySourcePinned()) {
      openTryItMenu(page, tryMenuOwner, item, click, () => { landing.expectedOverlay = opened = 'detail-try-it'; landing.expectedTryMenu = undefined })
      return false
    }
    if (project && current.work!.projects.filter(row => row.slug === project).length !== 1) return false
    if (opened) {
      if (chosenProject && current.work!.projects.filter(row => row.slug === chosenProject).length !== 1) return false
      if (opened === 'detail-queue' && part === 'close' && closeClicked) {
        if (observed.overlay || observed.overlayStack?.length || observed.surface || !observed.owner) return false
        const content = unique(page, '[data-active-canvas-screen="work"] [data-canvas-screen="work"] > [data-ui-drive-content]')
        const root = content && unique(content, '[data-work-drive-root]')
        if (!content || content !== contentOwner || content !== observed.owner || !root || root !== rootOwner) return false
        const activeTab = [...root.querySelectorAll<HTMLElement>('[role="tab"][data-ui-drive-tab]')].filter(node => node.getAttribute('aria-selected') === 'true')
        const activeChip = unique(root, '[role="radio"][data-slug][aria-checked="true"]')
        if (activeTab.length !== 1 || activeTab[0] !== pinnedTab || pinnedTab?.getAttribute('data-ui-drive-tab') !== 'work' || activeChip !== pinnedChip || pinnedChip?.getAttribute('data-slug') !== chosenProject) return false
        landing.expectedOverlay = undefined
        opened = undefined
        return true
      }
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
        if (!filter || filter.getAttribute('data-work-queue-signature') !== queueSignature(current.work!.queue, current.work!.queued)) return false
        const sheetProject = filter.getAttribute('data-work-queue-project')
        if (part === 'close') {
          const closeBtn = unique(overlay, '[data-work-queue-close]')
          if (!closeBtn) return false
          click(closeBtn, () => { closeClicked = true })
          return false
        }
        if (part === 'all-projects') {
          if (!chosenProject) return false
          if (sheetProject === chosenProject) {
            const showAll = unique(overlay, '[data-work-queue-show-all]')
            if (!showAll) return false
            click(showAll)
            return false
          }
          if (sheetProject !== '' || overlay.querySelectorAll('[data-work-queue-show-all]').length !== 0) return false
          if (item === undefined) return true
          const row = unique(overlay, '[data-sheet-row]', 'data-sheet-row', item)
          return !!row && focus(row)
        }
        if (part === 'response') {
          if (sheetProject !== chosenProject && sheetProject !== '') return false
          if (item !== undefined) {
            const row = unique(overlay, '[data-sheet-row]', 'data-sheet-row', item)
            const resp = unique(overlay, '[data-work-queue-row-response]', 'data-work-queue-row-response', item)
            const tone = resp?.getAttribute('data-work-queue-response-tone')
            if (!row || !resp || !drawn(resp) || (tone !== 'done' && tone !== 'refused')) return false
            queueResponse = { tone, dismissible: false, sheet: true }
            return true
          }
          const resp = unique(overlay, '[data-work-queue-response]')
          const tone = resp?.getAttribute('data-work-queue-response')
          if (!resp || !drawn(resp) || (tone !== 'done' && tone !== 'refused')) return false
          const dismissBtn = unique(overlay, '[data-work-queue-dismiss]')
          queueResponse = { tone, dismissible: Boolean(dismissBtn && present(dismissBtn)), sheet: true }
          return true
        }
        if (part === 'dismiss-response') {
          if (sheetProject !== chosenProject && sheetProject !== '') return false
          if (dismissClicked) return overlay.querySelectorAll('[data-work-queue-response]').length === 0 && overlay.querySelectorAll('[data-work-queue-dismiss]').length === 0
          const resp = unique(overlay, '[data-work-queue-response]')
          const tone = resp?.getAttribute('data-work-queue-response')
          const dismissBtn = unique(overlay, '[data-work-queue-dismiss]')
          if (!resp || !drawn(resp) || (tone !== 'done' && tone !== 'refused') || !dismissBtn) return false
          click(dismissBtn, () => { queueResponse = { tone, sheet: true }; dismissClicked = true })
          return false
        }
        if (sheetProject !== chosenProject) return false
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
    if (section === 'hold') {
      const control = statusLine(current.work!, Date.now()).control?.act
      if (control?.do === 'workload') {
        const key = Object.keys(control.change)[0]
        if (!key || (item !== undefined && item !== key)) return false
        const button = unique(root, '[data-work-hold-control]', 'data-work-hold-control', key)
        if (!button) return false
        selectedHold = key
        return focus(button) // never toggle auto-pick or ship-first by navigating to the hold
      }
      if (control?.do !== 'sheet') return false
      const button = unique(root, '[data-work-hold-setting]')
      if (!button) return false
      selectedHold = button.getAttribute('data-work-hold-setting') ?? undefined
      if (selectedHold !== control.at || (item !== undefined && item !== selectedHold)) return false
      click(button, () => { landing.expectedOverlay = opened = 'detail-workload' })
      return false
    }
    if ((section === 'queue' && (!part || part === 'all-projects')) || section === 'workload') {
      if (section === 'queue' && part === 'all-projects' && !chosenProject) return false
      const button = unique(root, section === 'queue' ? '[data-work-queue]' : '[data-work-workload]')
      if (!button) return false
      // Mark only the exact reviewed control about to be clicked. A synchronous
      // render can observe its own sheet before click returns.
      click(button, () => { landing.expectedOverlay = opened = section === 'queue' ? 'detail-queue' : 'detail-workload' })
      return false
    }
    if (section === 'queue') {
      const area = unique(root, '[data-work-section]', 'data-work-section', 'queue')
      if (!area) return false
      if (part === 'preview') {
        if (!item) return focus(area)
        const row = unique(area, '[data-queue-row]', 'data-queue-row', item)
        return !!row && focus(row)
      }
      if (part === 'response') {
        if (item !== undefined) {
          const row = unique(area, '[data-queue-row]', 'data-queue-row', item)
          const resp = unique(area, '[data-work-queue-row-response]', 'data-work-queue-row-response', item)
          const tone = resp?.getAttribute('data-work-queue-response-tone')
          if (!row || !resp || !drawn(resp) || (tone !== 'done' && tone !== 'refused')) return false
          queueResponse = { tone, dismissible: false }
          return true
        }
        const resp = unique(area, '[data-work-queue-response]')
        const tone = resp?.getAttribute('data-work-queue-response')
        if (!resp || !drawn(resp) || (tone !== 'done' && tone !== 'refused')) return false
        const dismissBtn = unique(area, '[data-work-queue-dismiss]')
        queueResponse = { tone, dismissible: Boolean(dismissBtn && present(dismissBtn)) }
        return true
      }
      if (part === 'dismiss-response') {
        if (dismissClicked) return area.querySelectorAll('[data-work-queue-response]').length === 0 && area.querySelectorAll('[data-work-queue-dismiss]').length === 0
        const resp = unique(area, '[data-work-queue-response]')
        const tone = resp?.getAttribute('data-work-queue-response')
        const dismissBtn = unique(area, '[data-work-queue-dismiss]')
        if (!resp || !drawn(resp) || (tone !== 'done' && tone !== 'refused') || !dismissBtn) return false
        click(dismissBtn, () => { queueResponse = { tone }; dismissClicked = true })
        return false
      }
      return false
    }
    if (section === 'allowance') {
      if (current.work!.allowance?.at !== item) return false
      const button = unique(root, '[data-work-allowance]', 'data-work-allowance', item)
      return !!button && focus(button) // never accept a request by navigating to it
    }
    const area = unique(root, '[data-work-section]', 'data-work-section', section)
    if (!area) return false
    if (section === 'finished' && order) {
      const sorted = unique(area, '[data-order]', 'data-order', order)
      if (!sorted) return false
      if (sorted.getAttribute('aria-checked') !== 'true') { click(sorted); return false }
      if (!present(sorted)) return false
    }
    if (!item) return focus(area)
    const marker = section === 'working' ? 'data-agent-node' : 'data-change'
    if (section === 'working' && listedAgents(current.snapshot).filter(agent => agent.id === item && !agent.durable).length !== 1) return false
    if (section === 'finished' && current.work!.finished.flatMap(group => group.changes).filter(change => change.key === item && (!chosenProject || change.slug === chosenProject)).length !== 1) return false
    const row = unique(area, `[${marker}]`, marker, item)
    if (section !== 'finished') return !!row && focus(row)
    const layer = unique(area, '[data-layer]', 'data-layer', item)
    const actualHead = initialChange[0]?.head ?? ''
    if (layer && (layer.getAttribute('data-work-head') !== actualHead || layerOwner && layerOwner !== layer)) return false
    if (layer) layerOwner ??= layer
    if (layerOwner && !layer) return false
    if (part === 'summary' && layer) {
      if (layer.getAttribute('aria-expanded') !== 'false') { click(layer); return false }
      if (row) return false
      return focus(layer)
    }
    if (!row && layer && layer.getAttribute('aria-expanded') === 'false') { click(layer); return false }
    if (!row || row.getAttribute('data-work-head') !== actualHead || finishedOwner && row !== finishedOwner) return false
    finishedOwner ??= row
    if (draftLanding && part === 'action') {
      if (row.getAttribute('data-work-action-project') !== change?.slug || row.getAttribute('data-work-action-version') !== version) return false
      if (row.getAttribute('data-work-expanded') !== 'true') { const toggle = unique(row, '[data-work-detail-toggle]'); if (toggle) click(toggle); return false }
      if (!draftLanding(row)) return false
      actionDestination = 'inline'; return true
    }
    if (exactMenu && part === 'action' && layer && (verb === 'reply' || verb === 'ask-changes')) {
      const detail = unique(area,'[data-work-action-inline-row]','data-work-action-inline-row',item)
      if (!detail || !exactMenu.focusInline(layer,detail)) return false
      actionDestination='inline'; return true
    }
    if (exactMenu && part === 'action') {
      const opener = layer ?? row
      if (tryMenuOwner && tryMenuOwner !== opener) return false
      tryMenuOwner = opener
      landing.expectedTryMenu = item
      exactMenu.open(opener); return false
    }
    if ((part === 'details' || part === 'summary' || evidencePart) && row.getAttribute('data-work-expanded') !== String(part === 'details' || !!evidencePart)) {
      const toggle = unique(row, '[data-work-detail-toggle]')
      if (toggle) click(toggle)
      return false
    }
    if (evidencePart && evidence) {
      if (row.getAttribute('data-work-action-version') !== evidenceVersion || row.getAttribute('data-work-action-project') !== change?.slug) return false
      const control=finishedEvidenceControl(row,evidencePart,evidence)
      if (!control) return false
      if (evidencePart !== 'proof') return focus(control)
      click(control,()=>{ proofDeparted=true;landing.expectedRoute='proof' }); return false
    }
    if (part === 'try-it') {
      const opener = layer ?? row
      if (tryMenuOwner && tryMenuOwner !== opener) return false
      tryMenuOwner = opener
      landing.expectedTryMenu = item
      openTryItMenu(page, opener, item, click, () => { landing.expectedOverlay = opened = 'detail-try-it'; landing.expectedTryMenu = undefined })
      return false
    }
    return focus(row)
  }
  const landing: WorkLanding = observed => {
    if (!verify(observed)) return false
    landing.receipt = {
      tab: tab === 'numbers' ? 'statistics' : tab,
      ...(tab === 'work' ? { project: chosenProject || null } : {}),
      ...(section ? { section } : {}),
      ...(item !== undefined ? { item } : selectedHold ? { item: selectedHold } : {}),
      ...(part ? { part } : {}),
      ...(section === 'queue' && part === 'all-projects' ? { sheetFilter: 'all' as const } : {}),
      ...(section === 'queue' && part === 'response' && queueResponse ? { responseTone: queueResponse.tone, dismissible: Boolean(queueResponse.dismissible), ...(queueResponse.sheet ? { sheet: true as const } : {}) } : {}),
      ...(section === 'queue' && part === 'dismiss-response' && queueResponse ? { dismissed: true as const, responseTone: queueResponse.tone, ...(queueResponse.sheet ? { sheet: true as const } : {}) } : {}),
      ...(section === 'queue' && part === 'close' ? { closed: true as const } : {}),
      ...(actionDestination ? {verb,version,expires,menu:actionDestination,...(draftLanding ? {drafted:true as const} : {})} : {}), ...(evidence ? {destination:evidence,...(run ? {run}: {})} : {}), ...(order ? { order } : {}), ...(initialChange[0]?.head && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(initialChange[0].head) ? { head: initialChange[0].head } : {}),
    }
    return true
  }
  landing.expectedRoute = 'work'
  if (inOpenQueueSheet) landing.expectedOverlay = 'detail-queue'
  return landing
}
