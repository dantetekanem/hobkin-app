import { openModelPicker } from '@/features/tiers/picker-window.ts'
import { mountedWelcome, openSetupControls } from './setup-controls-window.ts'
import { openSetupMac } from './setup-mac-window.ts'
import { openSetupSignin } from './setup-signin-window.ts'
import { openSetupSuggestions } from './setup-suggestions-window.ts'
import {driveShortcutSheet} from './shortcut-sheet-window.ts'
import { useTiers } from '@/features/tiers/store.ts'
import {dispatchSkillsDrive} from './skills-window-drive.ts'
import {dispatchExtensionsDrive} from './extensions-window-drive.ts'
import {dispatchMemoryDrive} from './memory-window-drive.ts'
import {dispatchMemoryNowDrive} from './memory-now-window-drive.ts'
import { driveMountedBackup } from '@/features/settings/backup-window.ts'
import { driveMountedComputeRemove } from '@/features/settings/compute-remove-window.ts'
import { driveMountedAgentNew } from '@/features/hobkins/agent-new-window.ts'
import { driveMountedMcpServer } from '@/features/integrations/mcp-window.ts'
import { isPetsAction } from 'hobkin/src/cli/pets-settings-contract.mjs'
import { isThemesAction } from 'hobkin/src/cli/themes-settings-contract.mjs'
import { isColorVerbsAction } from 'hobkin/src/cli/color-verbs-settings-contract.mjs'
import { applyPetsSettings } from '@/features/settings/pets-settings-window.ts'
import { isDirectionsEditorAction } from 'hobkin/src/cli/directions-editor-contract.mjs'
import { applyDirectionsEditor } from '@/features/settings/directions-editor-window.ts'
import { applyReadingsSettings } from '@/features/settings/readings-settings-window.ts'
import { applyThemesSettings } from '@/features/settings/themes-settings-window.ts'
import { applyColorVerbsSettings } from '@/features/settings/color-verbs-settings-window.ts'
import { focusPreparedAutoresearch } from '@/features/hobkins/operator-launch.ts'
import { useNewHobkin } from '@/features/hobkins/store.ts'
import { runCommand } from '@/lib/host/index.ts'
import { autoresearchScope, eligibleAutoresearch } from '#shared/protocol/autoresearch.ts'
import { readMountedAutoresearch } from '@/features/autoresearch/operator-dashboard.ts'
import { proofOwner } from '@/features/proofs/ended-runs.ts'
import { openMountedProof } from '@/features/proofs/proof-window.ts'
import {dispatchReviewJourney,openPreparedReviewFor} from '@/features/review/review-journey-drive.ts'
import {mountedReviewWorkspace} from '@/features/review/state/live-session.ts'
import {openReviewDetail} from '@/features/review/review-detail-drive.ts'
import {dispatchReviewWorkspace} from '@/features/review/review-workspace-drive.ts'
import {openMountedYolo} from './yolo-window.ts'
import {mountedYoloChoices} from './yolo-choices.ts'
import { openSetupProjectQuestion } from './setup-project-window.ts'
import { openMountedGoal } from './project-goal-window.ts'
import { openMountedProject } from './project-window.ts'
import { focusVoiceSettings } from '@/features/settings/voice-settings-window.ts'
import { mountedVoiceWindow } from '@/features/voice/window.ts'
import { cleanReloadWindow, mountedNativeWindow, reloadSafeScreens } from './native-window.ts'
import { mountedRoutineExact } from './routine-exact-window.ts'
import { mountedRoutineWindow } from './routine-window.ts'
import { mountedRoutineDefinitionWindow } from './routine-definition-window.ts'
import { mountedWorkflowTarget } from './workflow-target-window.ts'
import { observedHomeGuide } from '@/features/home/guide-window.ts'
import { memoryStore } from '@/features/memory/use-memories.ts'
import { useReports } from '@/features/reports/store.ts'
import { hasAgentDrafts } from '@/features/work/use-agent-draft.ts'
import { useChat } from '@/features/chat/chat-store.ts'
import { homeControl, observedHome } from '@/features/home/window.ts'
import { mountedActionWindow } from './action-window.ts'
import { openMountedReportBrowse } from './report-browse-window.ts'
import { mountedFiles } from './file-window.ts'
import { driveQuestionWindow, recordQuestionReceipt } from '@/features/questions/drive.ts'
import { mountedChat } from './chat-window.ts'
import { mountedHistory } from './history-window.ts'
import { openMountedCollection } from './collection-window.ts'
import { useCanvasBoards } from '@/features/canvas-panel/store.ts'
import { useGrids } from './grid-store.ts'
import { mountedBrowserChrome, mountedCanvasToolbar, openMountedCanvas } from './canvas-window.ts'
import { createMountedLayout } from './layout-window.ts'
import type { UiDriveAction } from '#shared/protocol/ui-drive.ts'
import { isPreOwnerSetupAction, preOwnerSetupEpoch } from '#shared/protocol/setup-admission.ts'
import { useSetup } from '@/features/onboarding/store.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useTour } from '@/features/tour/store.ts'
import { useVoice } from '@/features/voice/store.ts'
import { applyLiveSettings } from '@/features/settings/live-window.ts'
import { isLaunchHintKey } from 'hobkin/src/cli/launch-defaults-projection.mjs'
import { mountedLaunchHints } from '@/features/hobkins/operator-launch-hints.ts'
import { openMountedReport } from './report-window.ts'
import { openMountedWork } from './work-window.ts'
import { ludicrousUnavailableReason, openMountedLudicrous } from './ludicrous-window.ts'
import { mountedShell } from './shell-window.ts'
import { nativeMenuEvidence } from './native-menu-evidence.ts'
import { createUiDrive, type UiDriveObservation } from './ui-drive.ts'
import { observedControls, observedEntity, observedOverlays, observedTab } from './ui-drive-observation.ts'
import { useView } from './view-store.ts'

type Screen = Extract<UiDriveAction, { kind: 'open' }>['screen']
const TABS = [ ['home', 'Home'], ['reports', 'Reports'], ['routines', 'Routines'], ['actions', 'Action Items'], ['reviews', 'Change Review'], ['work', 'Work'] ] as const
const CONTEXTUAL = new Set(['connect', 'world', 'yolo', 'ludicrous', 'project', 'proof', 'agent', 'mind', 'digest', 'review', 'settings', 'integrations', 'skills', 'extensions', 'memory', 'canvas'])
const screenOf = (key: string) => {
  if (key.startsWith('agent:')) return 'agent'
  if (key.startsWith('project:')) return 'project'
  return TABS.some(([id]) => id === key) || CONTEXTUAL.has(key) ? key : 'integration-screen'
}

/** No DOM text, arbitrary ARIA labels, user input or embedded document access. Only fixed shell-owned selectors. */
function drawn(element: Element | null | undefined, coveredOverlay = false, testVisiblePoint = false): element is HTMLElement {
  if (!element?.isConnected || !element.ownerDocument.defaultView || element.getClientRects().length === 0) return false
  const { defaultView: win } = element.ownerDocument
  const bounds = element.getBoundingClientRect()
  let left = Math.max(bounds.left, 0), right = Math.min(bounds.right, win.innerWidth)
  let top = Math.max(bounds.top, 0), bottom = Math.min(bounds.bottom, win.innerHeight)
  for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
    if (ancestor.matches('[hidden], [data-ending-style]')) return false
    // Base UI marks lower layers as inert while its portal is on top. They are still painted;
    // allow them ONLY for recording the stack, never for reading controls or selections.
    if ((!coveredOverlay || !ancestor.hasAttribute('data-base-ui-inert')) && ancestor.matches('[aria-hidden="true"], [inert], [data-base-ui-inert]')) return false
    const style = win.getComputedStyle(ancestor)
    if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0) return false
    if (ancestor !== element && (style.overflowX !== 'visible' || style.overflowY !== 'visible')) {
      const rect = ancestor.getBoundingClientRect()
      if (style.overflowX !== 'visible') { left = Math.max(left, rect.left); right = Math.min(right, rect.right) }
      if (style.overflowY !== 'visible') { top = Math.max(top, rect.top); bottom = Math.min(bottom, rect.bottom) }
    }
  }
  if (!(right > left && bottom > top)) return false
  if (!testVisiblePoint) return true
  const hit = element.ownerDocument.elementFromPoint((left + right) / 2, (top + bottom) / 2)
  return hit !== null && element.contains(hit)
}

function reachable(element: HTMLElement, disabledPresentation = false): boolean {
  const bounds = element.getBoundingClientRect()
  const hit = element.ownerDocument.elementFromPoint((bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2)
  // The reviewed disabled Button class has pointer-events:none. A hit on its direct
  // ancestor may still certify that it is displayed, never that it is actionable.
  return hit !== null && (element.contains(hit) || (disabledPresentation && hit === element.parentElement))
}

function protectedOverlay(page: Document): string | null {
  if (useSetup.getState().open) return 'setup'
  if (useTour.getState().open) return 'tour'
  if (useVoice.getState().open) return 'voice'
  const view = useView.getState()
  if (view.veil) return 'veil'
  const spotlight = page.querySelector('[data-spotlight][role="dialog"]')
  const dialogs = [...page.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]')]
  // A second dialog/list owns its own controls, even when its portal sits inside Spotlight.
  if (dialogs.some(element => element !== spotlight && (element.matches('dialog[open]') || drawn(element) || (element.getClientRects().length > 0 && element.hasAttribute('data-starting-style')))) || page.getElementById('root')?.hasAttribute('data-base-ui-inert')) return 'dialog'
  const list = spotlight?.querySelector('[role="listbox"][aria-label="Found"]')
  const menus = [...page.querySelectorAll('[role="menu"], [role="listbox"]')].some(element => element !== list && !element.matches('[data-agents-dock]') && drawn(element))
  if (menus || (page.activeElement?.matches('[role="combobox"][aria-expanded="true"]') && page.activeElement !== spotlight?.querySelector('input[role="combobox"]'))) return 'menu'
  if (view.spotlight) return 'spotlight'
  if (spotlight?.isConnected) return 'closing-spotlight'
  return null
}

function focusedPane(page: Document, section: Element | undefined, overlay: string | null): string | null {
  const active = page.activeElement
  if (!page.hasFocus() || !active || active === page.body || active === page.documentElement || !drawn(active)) return null
  if (active.closest('[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"], [role="listbox"]:not([data-agents-dock])') && overlay) return 'overlay'
  if (active.matches('iframe')) return 'web-page'
  if (active.closest('[data-agent-input]')) return 'agent-chat'
  if (active.closest('[data-canvas-board], [data-canvas-controls]')) return 'canvas'
  if (active.closest('[data-screen-menu]')) return 'menu'
  if (active.closest('[data-agents-dock]')) return 'agents'
  if (active.closest('[data-chat-side]')) return 'chat'
  if (section?.contains(active)) return 'screen'
  return null
}

/** Read the current owner declared by Canvas. The content marker only exists inside its successful Suspense boundary. */
function observe(page: Document): UiDriveObservation {
  const main = page.querySelector<HTMLElement>('[data-active-canvas-screen]')
  const key = main?.dataset.activeCanvasScreen
  const screen = key ? screenOf(key) : 'unavailable'
  const section = key && main ? [...main.querySelectorAll<HTMLElement>('[data-canvas-screen]')].find(element => element.dataset.canvasScreen === key) : undefined
  const content = section?.querySelector<HTMLElement>(':scope > [data-ui-drive-content]')
  const visible = page.visibilityState === 'visible' && Boolean(main?.isConnected)
  // Draft/confirmation owners publish only a boolean marker, never their inputs. The feature can also have
  // its own detail keyboard handler without using role=dialog (Integrations / Skills).
  const hold = content?.querySelector('[data-ui-drive-hold], [data-detail]')
  const native = visible && [...page.querySelectorAll('[data-canvas-browser-area]')].some(node => drawn(node))
  const layers = visible ? observedOverlays(page, node => drawn(node, true)) : undefined
  const overlayStack = layers?.stack ?? []
  const protection = visible ? protectedOverlay(page) : null
  const legacy = !visible ? null : native ? 'native-browser' : hold ? 'detail' : protection
  // Preserve conservative legacy blockers (including unmounted draft owners). A newly
  // observed layer may block more actions but can never unlock an existing protected owner.
  const top = layers?.top?.kind
  const semantic = top?.startsWith('detail-') ? 'detail' : top === 'submenu' || top === 'select' ? 'menu' : top === 'popover' || top === 'question' || top === 'review-verdict' ? 'dialog' : top
  const overlay = legacy === 'spotlight' && overlayStack.some(kind => kind !== 'spotlight') ? 'dialog' : legacy ?? semantic ?? null
  // Request-local Work evidence: a sole marked, painted and reachable sheet may own
  // the window. Keep the conservative legacy overlay intact for all ordinary actions.
  const sheet = layers?.top
  const workSheet = screen === 'work' && visible && content && !hold && !native &&
    !useSetup.getState().open && !useTour.getState().open && !useVoice.getState().open && !useView.getState().veil && !useView.getState().spotlight &&
    overlayStack.length === 1 && sheet && (sheet.kind === 'detail-queue' || sheet.kind === 'detail-workload' || sheet.kind === 'detail-discover' || sheet.kind === 'detail-new-project' || sheet.kind === 'detail-decided' || sheet.kind === 'detail-try-it') &&
    drawn(sheet.node) && reachable(sheet.node) &&
    ![...page.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"], [role="listbox"]')].some(node => node !== sheet.node && !node.matches('[data-agents-dock]') && (drawn(node, true) || node.matches('dialog[open]') || (node.getClientRects().length > 0 && node.hasAttribute('data-starting-style')))) &&
    !page.activeElement?.matches('[role="combobox"][aria-expanded="true"]') ? sheet.kind : undefined
  const workMenu = screen === 'work' && visible && content && !hold && !native && !useSetup.getState().open && !useTour.getState().open && !useVoice.getState().open && !useView.getState().veil && !useView.getState().spotlight && overlayStack.length === 1 && sheet?.kind === 'menu' && drawn(sheet.node) && reachable(sheet.node) &&
    ![...page.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"], [role="listbox"]')].some(node=>node!==sheet.node && !node.matches('[data-agents-dock]') && (drawn(node,true) || node.matches('dialog[open]') || node.getClientRects().length>0 && node.hasAttribute('data-starting-style')))
    ? sheet.node.getAttribute('data-work-try-popup') ?? undefined : undefined
  // Only the human-open, sole public Memory row popup may be used for a closed memory control.
  // The row/receipt/trigger association is verified separately by the Memory feature.
  const memoryMenu=screen==='memory'&&visible&&content&&!hold&&!native&&protection==='menu'&&!useView.getState().spotlight&&overlayStack.length===1&&sheet?.kind==='menu'&&sheet.node.matches('[data-memory-menu][role="menu"][data-open]:not([data-closed])')&&drawn(sheet.node)&&reachable(sheet.node)&&
    ![...page.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"], [role="listbox"]')].some(node=>node!==sheet.node&&!node.matches('[data-agents-dock]')&&(drawn(node,true)||node.matches('dialog[open]')||node.getClientRects().length>0&&node.hasAttribute('data-starting-style')))?sheet.node:undefined
  const registered=mountedReviewWorkspace()
  const reviewRoot=registered?.workspaceRoot?.()
  const reviewHost=hostStore.getState()
  const mountedReview=screen==='review'&&visible&&drawn(reviewRoot)&&content?.contains(reviewRoot)&&reviewRoot.hasAttribute('data-rv-root')&&isLive(reviewHost)&&reviewHost.snapshotReady&&reviewHost.snapshot.connection==='connected'&&registered?.workspaceReady?.()===true&&registered.workspaceEpoch===reviewHost.epoch?registered:undefined
  const reviewVersion=mountedReview?.session.getState().review
  const reviewIdentity=reviewVersion?JSON.stringify([reviewVersion.id,reviewVersion.change.head,reviewVersion.change.item,reviewVersion.snapshot]):undefined
  const reviewPanel= mountedReview && reviewRoot && !hold && !native && !useSetup.getState().open && !useTour.getState().open && !useVoice.getState().open && !useView.getState().veil && !useView.getState().spotlight && !page.getElementById('root')?.hasAttribute('data-base-ui-inert') && overlay==='dialog' && overlayStack.length===1 && sheet && (sheet.kind==='finder'||sheet.kind==='shortcuts'||sheet.kind==='review-verdict') && reviewRoot.contains(sheet.node) && sheet.node.matches('[role="dialog"]') && drawn(sheet.node) && reachable(sheet.node) &&
    ![...page.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"], [role="listbox"]')].some(node=>node!==sheet.node && !(sheet.kind==='finder' && sheet.node.contains(node) && node.matches('#rv-finder-list[role="listbox"]')) && !node.matches('[data-agents-dock]') && (drawn(node,true)||node.matches('dialog[open]')||node.getClientRects().length>0&&node.hasAttribute('data-starting-style'))) ? {kind:sheet.kind,node:sheet.node,text:sheet.node.innerText??sheet.node.textContent??''} : undefined
  const owner = visible && drawn(content) ? content : null
  const nav = main?.querySelector<HTMLElement>('[data-screen-menu] nav[aria-label="Screens"]')
  const controls: UiDriveObservation['controls'] = []
  const add = (scope: ParentNode | null | undefined, selector: string, key: Screen, label: string) => {
    const element = scope?.querySelector<HTMLButtonElement>(selector)
    if (!drawn(element)) return
    const role = element.getAttribute('role')
    if (role !== null && role !== 'button') return
    const disabled = element.disabled || element.getAttribute('aria-disabled') === 'true'
    if (!disabled && !reachable(element)) return
    controls.push({ key, owner: element, role: 'button', label, disabled })
  }
  if (owner && !overlay && screen !== 'connect' && screen!=='memory') {
    for (const [id, label] of TABS) add(nav, `button[data-ui-drive-tab="${id}"]`, id, label)
    add(page.querySelector('[data-chat-side]'), 'button[aria-label="Settings"]', 'settings', 'Settings')
    if (screen === 'settings') add(owner, 'button[data-opens="integrations"]', 'integrations', 'Integrations')
  }
  const selectedRoot = owner?.firstElementChild
  const selected = screen!=='memory' && drawn(selectedRoot) ? selectedRoot.getAttribute('data-ui-drive-selection') : null
  const agent = screen === 'agent' && key?.startsWith('agent:') ? key.slice(6) : null
  const showingAgent = agent && [...(owner?.querySelectorAll<HTMLElement>('[data-ui-drive-shown-agent], [data-agent-pane]') ?? [])].some(node => (node.dataset.uiDriveShownAgent ?? node.dataset.agentPane) === agent && drawn(node))
  const selection = selected ? `${screen}:${selected}` : showingAgent ? `agent:${agent}` : null
  const host = hostStore.getState()
  const canObserve = Boolean(screen!=='memory' && owner && !overlay && !overlayStack.length && screen !== 'connect' && isLive(host) && host.snapshotReady && host.snapshot.connection === 'connected')
  const states = owner && canObserve && screen === 'reports' ? observedControls(owner, drawn, reachable, page.hasFocus() ? page.activeElement : null) : undefined
  const selectedTab = owner && canObserve ? observedTab(nav, owner, screen, drawn, reachable) : undefined
  const selectedEntity = owner && canObserve ? observedEntity(owner, screen, selection, drawn) ?? (showingAgent && agent ? {kind: 'agent' as const, id: agent} : undefined) : undefined
  // Command-I is a built-in app destination even while its Settings link is not drawn. Only offer the shortcut
  // while the real screen navigation is present and there is no overlay, sign-in screen or obscured canvas.
  const shortcuts: Screen[] = controls.some(control => control.key !== 'settings' && !control.disabled) ? ['integrations','yolo'] : []
  // The main's data key may change before Suspense has committed its actual destination.
  const pane = visible ? focusedPane(page, section, overlay) : null
  // An overlay may prevent the current background focus from being actionable. Only
  // attest the top reviewed overlay's focus (or the legacy role-based overlay fallback).
  const focus = !overlay ? pane : layers?.top ?
    page.hasFocus() && page.activeElement && drawn(page.activeElement) && layers.top.node.contains(page.activeElement) ? 'overlay' : null :
    pane === 'overlay' ? pane : null
  const launchForms = visible ? [...page.querySelectorAll<HTMLElement>('[data-launch-hints]')].filter(node => drawn(node)) : []
  const launchNode = launchForms.length === 1 ? launchForms[0] : undefined
  const launchBytes = launchNode?.getAttribute('data-launch-hints')
  const launchHint = launchNode && launchBytes && launchBytes.length <= 512 ? {node:launchNode, encoded:launchBytes} : undefined
  return { launchHint, canvasWindowClear: Boolean(visible && !hold && !protection && !overlayStack.length), screen: content ? screen : 'unavailable', routeKey: content ? key : undefined, owner, visible, focus, overlay, selection, controls, shortcuts,
    reviewSeat:mountedReview,reviewIdentity,reviewPanel, reviewShortcutFocusRestored:mountedReview?.shortcutFocusRestored?.(), memoryMenu, workSheet, workMenu, overlayStack: visible ? overlayStack : undefined, selectedTab, selectedEntity, controlStates: states?.states, focusedControl: states?.focus }
}

/** Install once per authenticated UI socket. Its caller must dispose this adapter when the socket/owner changes. */
export function createMountedUiDrive(page: Document = document) {
  // A new admitted socket cannot certify a previous window's question acknowledgement.
  if (typeof document !== 'undefined' && page === document) recordQuestionReceipt(undefined)
  const shell = mountedShell(page, drawn, reachable)
  const files = mountedFiles(page, drawn, reachable)
  let takeover = 0
  const voiceWindow=mountedVoiceWindow(page,node=>drawn(node)&&reachable(node))
  /** A separate, read/focus-only startup seat. Never let its identity stand in for the normal owner. */
  const setupHostGuard=(action:UiDriveAction,mayAct:()=>boolean)=>{
    const origin=hostStore.getState()
    const normal=isLive(origin)&&origin.snapshotReady&&origin.snapshot.connection==='connected'
    const startup=!normal&&origin.link==='open'&&origin.model==='live'&&isPreOwnerSetupAction(action)?preOwnerSetupEpoch(origin.owner,origin.signIn,origin.home):null
    if(!normal&&!startup)return
    const current=()=>{
      const host=hostStore.getState()
      return mayAct()&&host.link==='open'&&host.home===origin.home&&host.epoch===origin.epoch&&(normal?isLive(host)&&host.snapshotReady&&host.snapshot.connection==='connected':host.model==='live'&&preOwnerSetupEpoch(host.owner,host.signIn,host.home)===startup)
    }
    return {normal,current}
  }
  const routineExact=mountedRoutineExact(drawn,reachable,()=>takeover)
  const openLayout = createMountedLayout(page, node => drawn(node) && reachable(node), () => takeover)
  const canReload=()=>{
    if(typeof document==='undefined'||page!==document||typeof page.defaultView?.hobkinRecovery?.reload!=='function'||page.defaultView.hobkinRecovery.status?.()!=='ready')return false
    const state=observe(page),{draft,outbox}=useChat.getState(),voice=useVoice.getState(),host=hostStore.getState()
    // Unknown owners, settings/routine editors, review, integration and native-browser surfaces require the human.
    if(!(reloadSafeScreens as readonly string[]).includes(state.screen))return false
    const active=page.activeElement,memory=memoryStore.getState()
    const editing=Boolean(active?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), iframe')&&!active.matches('[data-chat-draft-target="main:main"]'))||
      [...page.querySelectorAll<HTMLInputElement|HTMLTextAreaElement>('textarea, input:not([type="button"], [type="submit"], [type="checkbox"], [type="radio"], [type="range"])')].some(node=>drawn(node)&&(node.matches('input[type="password"]')||Boolean(node.value)))||
      [...page.querySelectorAll('[contenteditable]:not([contenteditable="false"])')].some(node=>drawn(node))
    return cleanReloadWindow({
      mounted:Boolean(isLive(host)&&host.snapshotReady&&host.snapshot.connection==='connected'&&state.canvasWindowClear&&state.owner),screen:state.screen,
      blocked:Boolean(state.overlay||state.overlayStack?.length||state.surface||state.focus==='web-page'||useReports.getState().inbox.removed||page.querySelector('[data-ui-drive-hold], [data-canvas-browser-area]')),
      draft:Boolean(draft.text||draft.attachments.length||draft.kept.some(d=>d.attachments.length)||draft.place==='editor'||draft.leaving||outbox.entries.length||Object.keys(memory.drafts).length||memory.nowEdit||Object.keys(memory.busy).length||memory.nowBusy),
      agentDraft:hasAgentDrafts(),voice:voice.open||voice.phase!=='idle'||voice.settingsOpen,editing,
    })
  }
  return createUiDrive({
    shortcutSheet:(action,mayAct)=>{
      const origin=hostStore.getState()
      const current=()=>{const h=hostStore.getState();return mayAct()&&isLive(h)&&h.snapshotReady&&h.snapshot.connection==='connected'&&h.home===origin.home&&h.epoch===origin.epoch&&h.owner===origin.owner}
      return driveShortcutSheet(action,page,()=>observe(page),drawn,reachable,current,()=>new Promise(resolve=>setTimeout(resolve,24)))
    },
    driveNativeWindow: mountedNativeWindow(page,canReload),
    driveBackup: async (action, mayAct) => {
      const origin = hostStore.getState()
      const current = () => { const host=hostStore.getState(); return mayAct() && isLive(host) && host.snapshotReady && host.snapshot.connection==='connected' && host.home===origin.home && host.epoch===origin.epoch }
      if (!current()) return false
      const {runCommand}=await import('@/lib/host/client.ts')
      return driveMountedBackup(action,page,async () => (await runCommand('backup.list')).backups,current,node=>drawn(node,true),reachable,()=>useView.getState().toggleSettings(),()=>observe(page),()=>new Promise(resolve=>setTimeout(resolve,32)))
    },
    driveComputeRemove: async (action, mayAct) => {
      const origin = hostStore.getState()
      const current = () => { const host=hostStore.getState(); return mayAct() && isLive(host) && host.snapshotReady && host.snapshot.connection==='connected' && host.home===origin.home && host.epoch===origin.epoch }
      if (!current()) return false
      return driveMountedComputeRemove(action,page,async () => (await runCommand('pool.destinations')).destinations,current,node=>drawn(node),reachable,()=>useView.getState().toggleSettings(),()=>observe(page),()=>new Promise(resolve=>setTimeout(resolve,32)))
    },
    driveAgentNew: async (action, mayAct) => {
      const origin = hostStore.getState()
      const current = () => { const host=hostStore.getState(); return mayAct() && isLive(host) && host.snapshotReady && host.snapshot.connection==='connected' && host.home===origin.home && host.epoch===origin.epoch }
      if (!current()) return false
      return driveMountedAgentNew(action,page,current,node=>drawn(node),reachable,()=>observe(page),()=>new Promise(resolve=>setTimeout(resolve,32)))
    },
    driveMcpWindow: async (action, mayAct) => {
      const origin = hostStore.getState()
      const current = () => { const host=hostStore.getState(); return mayAct() && isLive(host) && host.snapshotReady && host.snapshot.connection==='connected' && host.home===origin.home && host.epoch===origin.epoch }
      if (!current()) return false
      return driveMountedMcpServer(action,page,current,node=>drawn(node),reachable,()=>useView.getState().toggleIntegrations(),()=>observe(page),()=>new Promise(resolve=>setTimeout(resolve,32)))
    },
    canReload,
    reloadWindow:()=>{if(canReload())page.defaultView?.hobkinRecovery?.reload?.()},
    driveAlerts: async (action,mayAct) => {
      if(page!==document||!mayAct())throw Error('unavailable')
      const {driveAlerts}=await import('@/features/routine-alerts/window.ts')
      return driveAlerts(action,mayAct)
    },
    driveUpdate: async (action,mayAct) => {
      if(page!==document||!mayAct())throw Error('unavailable')
      const {driveUpdate}=await import('@/features/update/window.ts')
      return driveUpdate(action,mayAct)
    },
    modelPicker: (action,before,mayAct) => {
      const origin=hostStore.getState()
      if(!isLive(origin)||!origin.snapshotReady||origin.snapshot.connection!=='connected')return
      const current=()=>{const host=hostStore.getState();return mayAct()&&isLive(host)&&host.snapshotReady&&host.snapshot.connection==='connected'&&host.home===origin.home&&host.epoch===origin.epoch}
      return openModelPicker(action,before,page,node=>drawn(node,true)&&reachable(node),current)
    },
    mountedWelcome: current => {
      const seat = setupHostGuard({ kind: 'setup-controls-window', op: 'status' }, current)
      const setup = useSetup.getState()
      if (!seat || seat.normal || !setup.open || setup.origin !== 'first-run' || setup.inspecting ||
          page.visibilityState !== 'hidden' || !page.querySelector('[data-active-canvas-screen]')?.isConnected) return false
      const { stack, top } = observedOverlays(page, node => drawn(node, true))
      if (stack.length !== 1 || top?.kind !== 'setup') return false
      return mountedWelcome(page, node => node === top.node && drawn(node) && reachable(node),
        () => seat.current() && useSetup.getState().run === setup.run && page.visibilityState === 'hidden')
    },
    setupControls: (action,before,mayAct) => {
      const seat=setupHostGuard(action,mayAct), setup=useSetup.getState()
      if(!seat||!seat.current()||!seat.normal&&!setup.open)return
      const hostCurrent=seat.current
      const current=()=>hostCurrent()&&useSetup.getState().run===setup.run
      const usable=(node:HTMLElement)=>drawn(node)&&reachable(node)
      if(!setup.open && action.op==='status') return next=>next.visible&&!next.overlay&&!next.overlayStack?.length&&!next.surface&&current()?{op:'status',effect:'closed',step:null,line:null}:undefined
      if(!setup.open && action.op==='open' && !action.step) {
        const {draft,outbox}=useChat.getState(), memory=memoryStore.getState()
        if(!current()||!before.owner||before.overlay||before.overlayStack?.length||before.surface||!['home','reports','routines','settings'].includes(before.screen)||draft.text||draft.attachments.length||draft.kept.some(d=>d.attachments.length)||draft.place==='editor'||draft.leaving||outbox.entries.length||hasAgentDrafts()||Object.keys(memory.drafts).length||memory.nowEdit||Object.keys(memory.busy).length||memory.nowBusy||page.activeElement?.matches('input,textarea,select,[contenteditable=true],iframe'))return
        setup.openForInspection()
        const opening=()=>hostCurrent()&&useSetup.getState().open&&useSetup.getState().run===setup.run+1&&!useSetup.getState().automaticTools
        // No second opening: only inspect the actual portal as it arrives.
        return next=>opening()?openSetupControls(action,next,page,usable,opening)?.(next):undefined
      }
      return openSetupControls(action,before,page,usable,current)
    },
    setupMac: (action,before,mayAct) => {
      const seat=setupHostGuard(action,mayAct), setup=useSetup.getState()
      if(!seat||!seat.current()||!setup.open)return
      const current=()=>seat.current()&&useSetup.getState().run===setup.run
      return openSetupMac(action,before,page,node=>drawn(node)&&reachable(node),current)
    },
    setupSignin: (action,before,mayAct) => {
      const seat=setupHostGuard(action,mayAct), setup=useSetup.getState()
      if(!seat||!seat.current())return
      const current=()=>seat.current()&&useSetup.getState().run===setup.run
      if(!seat.normal){
        if(action.op!=='connect')return
        // Before the owner exists, focus only an already-mounted sign-in control; do not reveal or navigate a list.
        const roots=[...page.querySelectorAll<HTMLElement>('[data-setup-signin-surface]')].filter(node=>drawn(node)&&reachable(node))
        if(roots.length!==1)return
        const matches=[...roots[0]!.querySelectorAll<HTMLElement>('button[data-setup-provider][data-setup-provider-route]')].filter(node=>node.dataset.setupProvider===action.provider&&node.dataset.setupProviderRoute===action.route&&drawn(node)&&reachable(node))
        if(matches.length!==1)return
      }
      return openSetupSignin(action,before,page,node=>drawn(node)&&reachable(node),current)
    },
    setupSuggestions: (action,before,mayAct) => {
      const origin=hostStore.getState(), setup=useSetup.getState()
      if(!isLive(origin)||!origin.snapshotReady||origin.snapshot.connection!=='connected')return
      const current=()=>{const host=hostStore.getState();return mayAct()&&useSetup.getState().run===setup.run&&isLive(host)&&host.snapshotReady&&host.snapshot.connection==='connected'&&host.home===origin.home&&host.epoch===origin.epoch}
      return openSetupSuggestions(action,before,page,node=>drawn(node,true)&&reachable(node),current)
    },
    setupProject: (action,before,mayAct) => {
      const origin=hostStore.getState(), run=useSetup.getState().run
      if(!isLive(origin)||!origin.snapshotReady||origin.snapshot.connection!=='connected'||!useSetup.getState().open)return
      const current=()=>{const host=hostStore.getState(),setup=useSetup.getState();return mayAct()&&setup.open&&setup.run===run&&isLive(host)&&host.snapshotReady&&host.snapshot.connection==='connected'&&host.home===origin.home&&host.epoch===origin.epoch}
      return openSetupProjectQuestion(action,before,page,node=>drawn(node)&&reachable(node),current)
    },
    homeGuide: (surface,before) => {
      const host=hostStore.getState()
      if(!isLive(host)||!host.snapshotReady||host.snapshot.connection!=='connected'||!before.visible||before.surface) return
      return observedHomeGuide(page,surface,before,drawn,reachable)
    },
    homeDraft: () => useChat.getState().draft.text,
    homeControl: (owner, widget, id, destination) => homeControl(owner, widget, id, destination, node => drawn(node) && reachable(node)),
    readHome: owner => {
      const host = hostStore.getState()
      if (!isLive(host) || !host.snapshotReady || host.snapshot.connection !== 'connected') return undefined
      return observedHome(owner)
    },
    observe: () => {
      const state=files.inspect(shell.inspect(observe(page)))
      const home=state.screen==='home'&&state.owner&&!state.overlay&&!state.surface?observedHome(state.owner):undefined
      return home?{...state,homeIdentity:JSON.stringify([home.selectedCard,home.sections.map(s=>[s.id,s.entries.map(e=>[e.id,e.title,e.actions])])])}:state
    },
    files,
    openTiers: mayAct => {
      const host=hostStore.getState()
      const current=()=>mayAct() && isLive(hostStore.getState()) && hostStore.getState().home===host.home && hostStore.getState().epoch===host.epoch
      if (typeof document==='undefined' || page!==document || !host.snapshotReady || host.snapshot.connection!=='connected' || !current() || useTiers.getState().open || page.activeElement?.matches('input, textarea, [contenteditable="true"]')) return
      useTiers.getState().openTiers()
      return () => current() && useTiers.getState().open && [...page.querySelectorAll('[data-ui-tiers-picker][role="dialog"]')].filter(node=>node.hasAttribute('data-ui-tiers-picker') && drawn(node,true)).length===1
    },
    ownPresentationOverlay: (owner,opening=false) => {
      const view=observe(page)
      if (!view.visible || view.overlay!=='dialog' || useSetup.getState().open || useTour.getState().open || useVoice.getState().open || useView.getState().veil || useView.getState().spotlight) return false
      // During an admitted opener, Base UI's own starting frame can have opacity zero.
      // That frame may keep the request alive but cannot certify the final receipt.
      const appearing=(node:HTMLElement):boolean => opening && node.isConnected && node.getClientRects().length>0 && node.hasAttribute('data-starting-style') && !node.closest('[hidden],[inert],[aria-hidden="true"],[data-ending-style]')
      const painted=(node:HTMLElement|null|undefined):node is HTMLElement => drawn(node,true) || Boolean(node && appearing(node))
      const layers=observedOverlays(page,painted), node=layers.top?.node
      return Boolean(layers.stack.length===1 && layers.top?.kind==='dialog' && node?.hasAttribute(owner==='stats'?'data-readings-stats-panel':owner==='directions-editor'?'data-directions-editor-panel':'data-working-verbs-settings-panel') && (drawn(node)||appearing(node)) && ![...page.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"], [role="listbox"]')].some(other=>other!==node && !other.matches('[data-agents-dock]') && (other.matches('dialog[open]')||painted(other))))
    },
    applyPresentation: (action,signal) => {
      const host=hostStore.getState()
      if (typeof document==='undefined' || page!==document || !isLive(host) || !host.snapshotReady || host.snapshot.connection!=='connected' || signal.aborted) return Promise.resolve({...action,status:'unavailable'})
      if (isDirectionsEditorAction(action)) return applyDirectionsEditor(action,signal)
      if (isPetsAction(action)) return applyPetsSettings(action,signal)
      if (isThemesAction(action)) return applyThemesSettings(action,signal)
      if (isColorVerbsAction(action)) return applyColorVerbsSettings(action,signal)
      return applyReadingsSettings(action,signal)
    },
    applyLiveSettings: (action, signal) => {
      if (typeof document === 'undefined' || page !== document) return Promise.resolve({status:'unavailable'})
      if (action.kind !== 'read-setting' || !isLaunchHintKey(action.key)) return applyLiveSettings(action, signal)
      const origin = hostStore.getState()
      const current = () => {
        const host = hostStore.getState(), view = useView.getState()
        return !signal.aborted && page.visibilityState === 'visible' && isLive(host) && host.snapshotReady && host.snapshot.connection === 'connected' && !!origin.home && host.home === origin.home && host.epoch === origin.epoch && host.owner === origin.owner && !useSetup.getState().open && !useTour.getState().open && !useVoice.getState().open && !view.veil && !view.spotlight
      }
      return mountedLaunchHints(page, action.key, origin.epoch, (node, form) => {
        if (!drawn(node, false, true)) return false
        const layers = observedOverlays(page, element => drawn(element, true))
        if (form === 'chat') {
          const dialog = layers.top?.node
          return useNewHobkin.getState().open && node.matches('form') && layers.stack.length === 1 && layers.top?.kind === 'dialog' && !!dialog?.contains(node) && ![...page.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"], [role="listbox"]')].some(other => other !== dialog && (drawn(other, true) || other.matches('dialog[open]')))
        }
        const view = observe(page)
        return layers.stack.length === 0 && view.screen === 'ludicrous' && !view.overlay && !view.surface && !!(view.owner as HTMLElement | null)?.contains(node)
      }, current)
    },
    driveQuestion: (action,before,signal) => {
      const host=hostStore.getState()
      if (page!==document || !isLive(host) || !host.snapshotReady || host.snapshot.connection!=='connected' || signal.aborted) return
      const usable = (element:Element) => drawn(element) && reachable(element)
      const native = [...page.querySelectorAll('[data-ui-question-sheet], [data-ui-question-peek]')].filter(usable)
      // A legacy unmarked dialog/menu remains a blocker even if a marked question is painted.
      if ([...page.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"], [role="listbox"]')].some(node => !native.includes(node) && !node.matches('[data-agents-dock]') && (drawn(node,true) || node.matches('dialog[open]') || node.getClientRects().length > 0 && node.hasAttribute('data-starting-style')))) return
      if (action.op==='receipt') {
        if (native.length || before.overlay || before.overlayStack?.length) return
      } else {
        if (native.length!==1) return
        const revision = native[0]!.getAttribute('data-ui-question-sheet') ?? native[0]!.getAttribute('data-ui-question-peek')
        if (!revision || revision!==host.question?.revision || ('revision' in action && action.revision!==revision)) return
        const isSheet=native[0]!.hasAttribute('data-ui-question-sheet')
        if (isSheet ? before.overlayStack?.length!==1 || before.overlayStack[0]!=='question' : !!before.overlay || !!before.overlayStack?.length) return
      }
      return driveQuestionWindow(action,signal)
    },
    prepareAutoresearch: async (action, mayAct) => {
      const host = hostStore.getState()
      if (!isLive(host) || !host.snapshotReady || host.snapshot.connection !== 'connected' || !host.home || useNewHobkin.getState().open) return
      const sameHost = () => { const current = hostStore.getState(); return isLive(current) && current.snapshotReady && current.snapshot.connection === 'connected' && current.home === host.home && current.epoch === host.epoch }
      let target: Awaited<ReturnType<typeof runCommand<'hobkin.prepareAutoresearch'>>>
      try { target = await runCommand('hobkin.prepareAutoresearch', action.project ? { project: action.project } : {}) } catch (error) {
        if (error instanceof Error && error.message.startsWith('Autoresearch extension unavailable:')) return 'extension-unavailable' as const
        if (error instanceof Error && error.message.startsWith('Autoresearch project unavailable:')) return 'project-unavailable' as const
        return
      }
      if (!mayAct() || !sameHost() || useNewHobkin.getState().open || protectedOverlay(page)) return
      if (action.project ? !target.pin || !target.cwd.startsWith('/') : target.cwd !== '~' || target.pin !== null) return
      const draft = { ...action, ...target, home: host.home, epoch: host.epoch }
      useNewHobkin.getState().prepare(draft)
      return next => {
        if (!mayAct() || !sameHost() || useNewHobkin.getState().prepared !== draft || !next.visible || next.surface || next.overlay !== 'dialog' || next.overlayStack?.length !== 1) return
        return focusPreparedAutoresearch(page,draft,node=>drawn(node),reachable)
      }
    },
    openChat: mountedChat(page, element => drawn(element), reachable),
    readAutoresearch: (id, resume) => {
      const host = hostStore.getState()
      if (!isLive(host) || !host.snapshotReady) return
      const candidates = host.snapshot.hobkins?.filter(row => row.id === id) ?? []
      const hobkin = candidates[0]
      if (candidates.length !== 1 || !hobkin || !eligibleAutoresearch(hobkin)) return
      const receipt = readMountedAutoresearch(page, id, autoresearchScope(hobkin))
      if (resume && (hobkin.state !== 'waiting' || !page.activeElement?.matches('[data-autoresearch-resume]'))) return
      return receipt && { ...receipt, resume: resume ? 'focused' : null }
    },
    openHistory: mountedHistory(page, element => drawn(element)),
    openActions: mountedActionWindow(drawn),
    routineExact,
    openRoutineWindow: mountedRoutineWindow(drawn,reachable),
    openRoutineDefinition: mountedRoutineDefinitionWindow(drawn),
    openWorkflowTarget: mountedWorkflowTarget(drawn,reachable),
    workflowSpotlight: shell.workflowSpotlight,
    openReportBrowse: (action,before,mayAct) => openMountedReportBrowse(action,before,drawn,reachable,mayAct),
    openProof: (action, _before, mayAct) => {
      const host=hostStore.getState()
      if (!isLive(host) || !host.snapshotReady || host.snapshot.connection!=='connected') return
      return openMountedProof(action,page,drawn,proofOwner(host.home,host.epoch),()=>mayAct() && hostStore.getState().epoch===host.epoch && hostStore.getState().home===host.home)
    },
    openReport: (action, before, mayAct) => openMountedReport(action, before, page, drawn, reachable, mayAct),
    openCollection: (action, before, mayAct) => openMountedCollection(action, before, node => drawn(node, false, true) && !node.matches(':disabled, [aria-disabled="true"]'), mayAct),
    openLayout,
    focusVoiceSettings: (action,signal)=>page===document?focusVoiceSettings(action,signal):Promise.resolve({kind:'voice-settings-focus',field:action.field,status:'unavailable'}),
    voiceWindow: (action,mayAct,wait)=>{
      const host=hostStore.getState()
      const eligible=()=>{
        const state=hostStore.getState(), view=useView.getState()
        if(!mayAct()||state.epoch!==host.epoch||state.home!==host.home||!isLive(state)||!state.snapshotReady||state.snapshot.connection!=='connected'||useSetup.getState().open||useTour.getState().open||view.veil||view.spotlight) return false
        return ![...page.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"], [role="listbox"]')].some(node=>!node.matches('[data-voice-overlay],[data-agents-dock]')&&(drawn(node,true)||node.matches('dialog[open]')||node.getClientRects().length>0&&node.hasAttribute('data-starting-style')))
      }
      return voiceWindow(action,eligible,wait)
    },
    browserChrome: (action,before,mayAct) => mountedBrowserChrome(action,before,page,(node,disabled)=>drawn(node)&&reachable(node,disabled),mayAct),
    canvasToolbar: (action,before,mayAct) => mountedCanvasToolbar(action,before,page,(node,disabled)=>drawn(node)&&reachable(node,disabled),mayAct),
    openCanvas: (id, before, mayAct, pane) => openMountedCanvas(id, before, page, node => drawn(node) && reachable(node), mayAct, pane),
    openGoalWindow:({kind,...destination},before,mayAct)=>openMountedGoal(destination,before,page,drawn,reachable,mayAct),
    openProjectWindow: ({kind,...destination}, before, mayAct) => openMountedProject(destination,before,page,drawn,reachable,mayAct),
    skillsDrive:(action,mayAct)=>dispatchSkillsDrive(action,mayAct,(screen,root)=>{const state=observe(page);return state.screen===screen&&Boolean(state.owner)&&state.visible&&!state.overlay&&!state.overlayStack?.length&&!state.surface&&(!root||drawn(root)&&root.ownerDocument===page)}),
    extensionsDrive:(action,mayAct)=>dispatchExtensionsDrive(action,mayAct,screen=>{const state=observe(page);return state.screen===screen&&Boolean(state.owner)&&state.visible&&!state.overlay&&!state.overlayStack?.length&&!state.surface}),
    memoryDrive:(action,mayAct,popup)=>dispatchMemoryDrive(action,mayAct,(screen,menu,root)=>{const state=observe(page);return state.screen===screen&&Boolean(state.owner)&&state.visible&&!state.surface&&(!root||drawn(root)&&(state.owner as HTMLElement).contains(root)&&root.ownerDocument===page)&&(menu?state.memoryMenu===menu:!state.overlay&&!state.overlayStack?.length)},popup),
    memoryNowDrive:(action,mayAct)=>dispatchMemoryNowDrive(action,mayAct,screen=>{const state=observe(page);return state.screen===screen&&Boolean(state.owner)&&state.visible&&!state.overlay&&!state.overlayStack?.length&&!state.surface}),
    reviewDetail:(action,mayAct)=>openReviewDetail(action,mayAct,screen=>{const state=observe(page);return state.screen===screen&&Boolean(state.owner)&&state.visible&&!state.overlay&&!state.surface}),
    reviewJourney:(action,mayAct)=>dispatchReviewJourney(action,mayAct,screen=>{const state=observe(page);return state.screen===screen&&Boolean(state.owner)&&state.visible&&!state.overlay&&!state.surface}),
    reviewWorkspace:(action,mayAct)=>{
      if(action.family!=='outline'&&!(action.family==='graph'&&action.op==='outline')) return dispatchReviewWorkspace(action,mayAct)
      // Outline is nonmodal. Pin its real review seat and ordinary unprotected window owner,
      // without introducing an overlay exemption for other review controls.
      const before=observe(page)
      if(!before.owner||!before.reviewSeat||!before.reviewIdentity) return
      const same=()=>{
        if(!mayAct()) return false
        const current=observe(page)
        return current.visible&&current.screen==='review'&&current.owner===before.owner&&current.reviewSeat===before.reviewSeat&&current.reviewIdentity===before.reviewIdentity&&!current.overlay&&!current.overlayStack?.length&&!current.surface
      }
      const receipt=dispatchReviewWorkspace(action,same)
      return same()?receipt:undefined
    },
    yoloChoices: mountedYoloChoices(page,drawn,reachable,openPreparedReviewFor),
    openYolo:(action,before,mayAct)=>openMountedYolo(action,before,page,drawn,reachable,mayAct),
    openWork: (action, before, mayAct) => openMountedWork(action, before, page, drawn, reachable, mayAct),
    openLudicrous: (action, before, mayAct) => openMountedLudicrous(action, before, page, drawn, reachable, mayAct),
    explainLudicrousUnavailable: (action, before) => ludicrousUnavailableReason(action, before),
    shell: shell.shell, integrationCapabilities: shell.integrationCapabilities, integrationControls: shell.integrationControls, invalidateReviewedControlRefs: shell.invalidateReviewedControlRefs, takeover: () => takeover,
    currentScreen: () => screenOf(useView.getState().screen),
    currentRoute: () => {
      const { screen, openAgent, project } = useView.getState()
      return screen === 'agent' ? `agent:${openAgent}` : screen === 'project' ? `project:${project}` : screen
    },
    subscribeView: useView.subscribe,
    navigate: (screen) => {
      const view = useView.getState()
      if (screen === 'settings') view.toggleSettings()
      else if (screen === 'integrations') view.toggleIntegrations()
      else view.openMenuScreen(screen)
    },
    watchObservation: (changed) => {
      const listeners = [useCanvasBoards.subscribe(changed), useGrids.subscribe(changed), useSetup.subscribe(changed), useTour.subscribe(changed), useVoice.subscribe(changed), hostStore.subscribe((next, prev) => {
        if (next.link !== prev.link || next.epoch !== prev.epoch || next.snapshotReady !== prev.snapshotReady || next.snapshot.connection !== prev.snapshot.connection ||
            next.snapshot.runs !== prev.snapshot.runs || next.snapshot.hobkins !== prev.snapshot.hobkins || next.work !== prev.work ||
            next.canvas !== prev.canvas || next.canvases !== prev.canvases || next.snapshot.reports !== prev.snapshot.reports || next.snapshot.schedules !== prev.snapshot.schedules ||
            next.integrationCatalog !== prev.integrationCatalog || next.reviewedScreens !== prev.reviewedScreens || next.slices !== prev.slices) changed()
      })]
      // Attribute observation is restricted to shell ownership and entitlement, never text or input values.
      const observer = new MutationObserver(changed)
      observer.observe(page, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-native-canvas-menu','data-native-canvas-key','data-native-menu-item','data-native-menu-version','data-native-menu-trigger','data-native-menu-popup','data-native-menu-label','data-native-menu-policy','data-native-menu-method','data-world-drive-root','data-world-island','data-world-agent','data-world-started-at','data-world-slug','data-project-drive-kind','data-project-drive-slug','data-ui-file-viewer', 'data-ui-file-generation', 'data-ui-file-status', 'data-ui-link-handoff', 'data-ui-link-target', 'data-ui-native-destination', 'data-ui-native-review', 'data-ui-native-address', 'data-review-id', 'data-file', 'href', 'data-active-canvas-screen', 'data-canvas-board', 'data-canvas-content', 'data-ui-home-control', 'data-ui-home-external', 'data-ui-home-draft', 'data-ui-home-selected', 'data-ui-home-tour', 'data-ui-home-tour-at', 'data-ui-home-guide', 'data-ui-home-tip', 'aria-pressed', 'data-ui-drive-content', 'data-ui-drive-selection', 'data-digest-review-head', 'data-digest-loaded-review', 'data-digest-loaded-head', 'data-ui-drive-entity-kind', 'data-ui-drive-entity-id', 'data-ui-drive-overlay', 'data-setup-step', 'data-setup-line', 'data-setup-ask', 'data-setup-ready', 'data-ui-drive-control', 'data-ui-drive-hold', 'data-detail', 'data-ui-drive-tab', 'data-ui-drive-integration-tab', 'data-ui-drive-integration', 'data-ui-drive-reviewed-frame', 'src', 'sandbox', 'data-spotlight-key', 'data-chosen', 'data-ui-drive-shown-agent', 'data-agent-pane', 'data-agent-grid', 'data-layout-line', 'data-layout-after', 'data-layout-conversation-divider', 'data-resizing', 'aria-valuenow', 'data-ui-drive-agent', 'data-agent-row', 'data-base-ui-inert', 'data-launch-hints', 'data-launch-hints-epoch', 'data-ending-style', 'aria-hidden', 'aria-disabled', 'aria-expanded', 'aria-selected', 'aria-current', 'aria-checked', 'checked', 'data-open', 'data-closed', 'inert', 'hidden', 'disabled', 'role', 'open'] })
      const events = ['focusin', 'focusout', 'visibilitychange', 'change', 'transitionend', 'animationend', 'scroll'] as const
      events.forEach(event => page.addEventListener(event, changed, true))
      const intentEvents = ['pointerdown','keydown','input'] as const
      const userIntent = (event?: Event) => {
        // Only the enrolled exact popup/item's local native Escape/Right handler
        // can be driven without looking like a competing user key press.
        if(event?.type==='keydown'&&!event.isTrusted){
          const target=event.target as HTMLElement|null, key=(event as KeyboardEvent).key
          const evidence=target&&nativeMenuEvidence(target)
          if(key==='Escape'&&evidence?.kind==='popup'||key==='ArrowRight'&&evidence?.kind==='item'&&evidence.policy==='submenu')return
        }
        takeover++; shell.reset(); changed()
      }
      intentEvents.forEach(event => page.addEventListener(event, userIntent, true))
      const win = page.defaultView
      win?.addEventListener('focus', changed)
      win?.addEventListener('blur', userIntent)
      win?.addEventListener('resize', changed)
      return () => {
        observer.disconnect()
        listeners.forEach(stop => stop())
        events.forEach(event => page.removeEventListener(event, changed, true))
        win?.removeEventListener('focus', changed)
        win?.removeEventListener('blur', userIntent)
        intentEvents.forEach(event => page.removeEventListener(event, userIntent, true))
        win?.removeEventListener('resize', changed)
      }
    },
    wait: () => new Promise(resolve => setTimeout(resolve, 32)),
  })
}
