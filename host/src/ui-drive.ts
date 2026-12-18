import {isShortcutSheetAction,matchesShortcutSheet} from 'hobkin/src/cli/shortcut-sheet-contract.mjs'
import {isReviewWorkspaceAction,matchesReviewWorkspace} from 'hobkin/src/cli/review-workspace-contract.mjs'
import type { ReviewedControlDescriptor } from '#shared/integration/manifest.ts'
import { isCatalogRead } from 'hobkin/src/cli/catalog-read.mjs'
import { isSkillsDriveAction, matchesSkillsDrive } from 'hobkin/src/cli/skills-drive-contract.mjs'
import { isExtensionsDriveAction, matchesExtensionsDrive } from 'hobkin/src/cli/extensions-command.mjs'
import { isMemoryDriveAction, matchesMemoryDrive } from 'hobkin/src/cli/memory-drive-contract.mjs'
import { isMemoryNowDriveAction, matchesMemoryNowDrive } from 'hobkin/src/cli/memory-now-drive-contract.mjs'
import { isModelPickerAction, matchesModelPickerView } from 'hobkin/src/cli/model-picker-window-contract.mjs'
import { isSetupControlsAction, matchesSetupControlsView } from 'hobkin/src/cli/setup-controls-contract.mjs'
import { isSetupMacAction, matchesSetupMacView } from 'hobkin/src/cli/setup-mac-contract.mjs'
import { isSetupSigninAction, matchesSetupSigninView } from 'hobkin/src/cli/setup-signin-contract.mjs'
import { isSetupSuggestionsAction, matchesSetupSuggestionsView } from 'hobkin/src/cli/setup-suggestions-contract.mjs'
import { isBackupWindowAction, matchesBackupWindow } from 'hobkin/src/cli/backup-window-contract.mjs'
import { isComputeRemoveAction, matchesComputeRemove } from 'hobkin/src/cli/compute-remove-contract.mjs'
import { isAgentNewAction, matchesAgentNewWindow } from 'hobkin/src/cli/agent-new-window-contract.mjs'
import { isMcpWindowAction, matchesMcpWindow } from 'hobkin/src/cli/mcp-window-contract.mjs'
import { isPresentationAction, matchesPresentationView, presentationNouns } from 'hobkin/src/cli/presentation-settings-contract.mjs'
import { isAutoresearchLaunch, matchesAutoresearchLaunch } from 'hobkin/src/cli/autoresearch-launch-contract.mjs'
import { isAutoresearchDetail, matchesAutoresearchReceipt } from 'hobkin/src/cli/autoresearch-window-contract.mjs'
import { isOpenProofAction, matchesProofWindow } from 'hobkin/src/cli/proof/window-contract.mjs'
import {isYoloWindowAction,matchesYoloWindow} from 'hobkin/src/cli/work/yolo-window-contract.mjs'
import { isYoloChoiceReceipt, yoloChoiceScreen, type YoloTarget } from 'hobkin/src/cli/work/yolo-choice-contract.mjs'
import { isSetupProjectAction, matchesSetupProjectView } from 'hobkin/src/cli/work/setup-project-window-contract.mjs'
import { isUiDriveGoalWindowAction,matchesGoalWindowReceipt } from 'hobkin/src/cli/work/goal-window-contract.mjs'
import { isGoalWindowView } from 'hobkin/src/cli/work/goal-window-view.mjs'
import { isUiDriveProjectWindowAction, matchesProjectWindowReceipt } from 'hobkin/src/cli/work/project-window-contract.mjs'
import { isProjectWindowView } from 'hobkin/src/cli/work/project-window-view.mjs'
import { voiceSettingsAction } from 'hobkin/src/cli/voice-settings-contract.mjs'
import { matchesVoiceFocusView, matchesVoiceWindow, isVoiceWindowAction } from 'hobkin/src/cli/voice-window-contract.mjs'
import { isBrowserChromeAction, matchesBrowserChromeView } from '../../packages/hobkin/src/cli/browser-chrome-contract.mjs'
import { isRoutineExactAction, matchesRoutineExact } from 'hobkin/src/cli/routine-exact-contract.mjs'
import type { WorkflowObservations } from './workflows.ts'
import { isRoutineOutcomeAction, matchesRoutineOutcomeView } from 'hobkin/src/cli/routine-outcome-contract.mjs'
import { isBriefingAction, isBriefingView } from 'hobkin/src/cli/report-briefing-contract.mjs'
import { isNativeWindowAction, matchesNativeWindow } from 'hobkin/src/cli/native-window-contract.mjs'
import { isAlertWindowAction, isAlertWindowView, matchesAlertWindowReceipt } from '#shared/protocol/ui-drive-alerts.ts'
import { isUpdateWindowAction, isUpdateWindowView, matchesUpdateWindowReceipt } from '#shared/protocol/ui-drive-update.ts'
import { isWorkflowTargetAction, matchesWorkflowTarget, type WorkflowTargetAction } from 'hobkin/src/cli/workflow-target-contract.mjs'
import { isRoutineDefinitionAction } from 'hobkin/src/cli/routine-definition-contract.mjs'
import { isRoutineWindowAction, routineReceiptView } from 'hobkin/src/cli/routine-window-contract.mjs'
import { matchesActionWindow } from 'hobkin/src/cli/action-window-contract.mjs'
import { isCanvasToolbarAction, matchesCanvasToolbar } from '../../packages/hobkin/src/cli/canvas-window-contract.mjs'
import { isBrowseReportsAction, matchesBrowseReports } from 'hobkin/src/cli/report-browse-contract.mjs'
import { isFileWindowAction, matchesFileWindow, matchesLinkWindow } from 'hobkin/src/cli/file-window-contract.mjs'
import { isQuestionWindowAction, isQuestionWindowView, matchesQuestionWindowReceipt } from 'hobkin/src/cli/question-window-contract.mjs'
import { isChatWindowAction, matchesChatWindow } from 'hobkin/src/cli/chat-window-contract.mjs'
import { isHistoryWindowAction, matchesHistoryWindow } from 'hobkin/src/cli/history-window-contract.mjs'
import { isCollectionAction, isCollectionView, matchesCollectionReceipt } from '#shared/protocol/ui-drive-collection.ts'
import { isUiDriveLudicrousAction, isUiDriveLudicrousView, matchesLudicrousReceipt } from '#shared/protocol/ui-drive-ludicrous.ts'
import { canApplyLayout, isUiDriveLayoutAction, isUiDriveLayoutView, matchesLayoutChange, type LayoutReceipt } from '#shared/protocol/ui-drive-layout.ts'
import { isPreOwnerSetupAction } from '#shared/protocol/setup-admission.ts'
import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import type { RawData, WebSocket } from 'ws'
import { isUiDriveSettingsAction, matchesSettingsReceipt, isUiDriveSettingsView } from '#shared/protocol/ui-drive-settings.ts'
import { isUiDriveWorkAction, isUiDriveWorkView, matchesWorkReceipt } from '#shared/protocol/ui-drive-work.ts'
import { isUiDriveReportAction, isUiDriveReportView, matchesReportReceipt } from '#shared/protocol/ui-drive-report.ts'
import { matchesReviewDetail } from 'hobkin/src/cli/review-detail-contract.mjs'
import { isUiDriveScreen, isUiDriveView, UI_DRIVE_MENUS, UI_DRIVE_TIMEOUT_MS, type UiDriveAction, type UiDriveRequest, type UiDriveShellAction, type UiDriveView } from '#shared/protocol/ui-drive.ts'

const errors = {
  'no-window': 'No connected Hobkin window supports this request.',
  'ambiguous-window': 'More than one Hobkin window is connected.',
  stale: 'The home, window, or its view changed. Read the current window again.',
  unavailable: 'The window is not available for this request.',
  'autoresearch-extension-unavailable': 'The local Pi Autoresearch extension is not available in this checkout.',
  'autoresearch-project-unavailable': 'The requested registered code checkout is not eligible or changed.',
  invalid: 'Invalid window request or receipt.',
  timeout: 'The window request timed out. It was not retried.',
  unauthorized: 'The host did not accept these credentials.',
  forbidden: 'This endpoint is only for local CLI requests.',
} as const
export type UiDriveError = keyof typeof errors
export const uiDriveFailure = (code: UiDriveError) => ({ ok: false as const, error: { code, message: errors[code] } })
export type UiDriveResult = { ok: true; windowId: string; home: string; view: UiDriveView } | ReturnType<typeof uiDriveFailure>

interface WindowSeat {
  id: string
  epoch: string | null
  setupAllowed: boolean
  revision: number
  /** Still set after a timeout: until its receipt or disconnect we cannot know this window has finished. */
  outstanding: string | null
  /** Last bounded observation on this socket, consumed before dispatch. */
  layout: LayoutReceipt | null
  chrome: { owner: string; revision: string; expires: number; available: readonly string[] } | null
  /** Most recent YOLO inspection, bound to this seat and its observed project context. */
  yoloChoices: YoloChoiceOffer | null
  workflowOffers?: Map<string, WorkflowOffer | null>
  workflowOfferRevision?: number
  spotlightScreenOffers?: Map<string, SpotlightScreenOffer|null>
  spotlightScreenOfferRevision?: number
  reviewedOffer?: { id:string; screen:string; declaration:string; lifetime:AbortSignal; refs:readonly string[] }
}

type SpotlightScreenOffer = { id:string; screen:string; lifetime:AbortSignal }
type WorkflowOffer = {action:WorkflowTargetAction;guard:(returning?:boolean,candidate?:unknown)=>boolean}
type YoloChoiceOffer = { home:string; epoch:string; revision:number; project:string|null; targets:readonly Pick<YoloTarget,'ref'|'kind'|'target'|'effect'>[] }
interface GoalBinding { identity:string; planner:string|null }
interface Pending {
  socket: WebSocket
  seat: WindowSeat
  request: UiDriveRequest
  beforeLayout: LayoutReceipt | null
  reviewedDeclaration?: string
  reviewedLifetime?: AbortSignal
  canonicalHome: string
  epoch: string | null
  setupEpoch?: string
  yoloOffer?: YoloChoiceOffer
  expires: number
  collectionLifetime?: AbortSignal
  goalBinding?: GoalBinding
  spotlightScreen?: SpotlightScreenOffer
  workflowGuard?: (returning?:boolean,candidate?:unknown)=>boolean
  timer: NodeJS.Timeout
  resolve: (result: UiDriveResult) => void
}

const bytesOf = (data: RawData | string) => typeof data === 'string' ? Buffer.byteLength(data) : Array.isArray(data) ? data.reduce((n, b) => n + b.byteLength, 0) : data.byteLength
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value)

const deferredTarget = (target: string) => ['review', 'shortcuts'].includes(target)
/** The grammar reserves some operations for future reviewed handlers; do not dispatch them. */
function unsupportedShell(action: UiDriveShellAction): boolean {
  switch (action.op) {
    case 'forward': return true
    case 'choose': return !['open','select','expand','collapse'].includes(action.value)
    case 'press': return !['Escape', 'Enter', 'ArrowUp', 'ArrowDown','PageUp','PageDown'].includes(action.key)
    case 'scroll': return action.direction !== 'up' && action.direction !== 'down'
    case 'open-target': return deferredTarget(action.target) || (action.target === 'canvas' && !/^(?:main|durable:[0-9a-f]{8})$/.test(action.id))
    case 'menu-open': return !UI_DRIVE_MENUS.some(id => id === action.id)
    default: return false
  }
}

/** Explicit acknowledgments: a rendered target is not permission to invoke a host command. */
function shellReceiptError(action: UiDriveShellAction, view: UiDriveView): UiDriveError | undefined {
  if (view.effect === 'text-select') return action.op === 'choose' && action.value === 'select' && view.visible && view.screen === 'reports' && !view.overlay && !view.overlayStack?.length && !view.surface && view.selection !== null ? undefined : 'invalid'
  const expectedEffect = action.op === 'trail' && action.index !== undefined ? 'back' : action.op
  if (view.effect !== undefined && view.effect !== expectedEffect) return 'invalid'
  switch (action.op) {
    case 'menu-list': return view.menus && !view.overlay ? undefined : 'invalid'
    case 'menu-open': return view.surface === 'menu' && view.menu === action.id && view.controls ? undefined : 'stale'
    case 'menu-close': return view.effect === action.op && !view.overlay && view.surface !== 'menu' ? undefined : 'stale'
    case 'trail': return action.index !== undefined ? (view.effect === 'back' && !view.overlay ? undefined : 'unavailable') : (view.trail && !view.overlay ? undefined : 'invalid')
    case 'back': case 'leave': return view.effect === action.op && !view.overlay ? undefined : 'unavailable'
    case 'forward': return 'unavailable' // no forward trail in the current window
    case 'focus': {
      if (view.overlay) return 'unavailable'
      const panes: Record<typeof action.pane, string[]> = { chat: ['chat'], dock: ['agents'], agent: ['agent-chat'], canvas: ['canvas', 'screen'] }
      return view.focus && panes[action.pane].includes(view.focus) ? undefined : 'stale'
    }
    case 'spotlight': return view.surface === 'spotlight' && view.controls ? undefined : 'stale'
    case 'search': return view.effect === action.op && view.surface === 'spotlight' && view.controls ? undefined : 'stale'
    case 'menu-choose': return view.effect === action.op && !view.overlay ? undefined : 'stale'
    case 'choose': return view.effect === action.op && !view.overlay && (action.value === 'open' || view.screen === 'reports' && !view.surface && view.controlStates?.some(state=>state.enabled && (action.value==='select' ? state.id.startsWith('reports-kind-') && state.checked===true : state.id==='report-full' && state.expanded===(action.value==='expand')))) ? undefined : 'unavailable'
    case 'type': return view.effect === action.op && view.surface === 'spotlight' && view.controls ? undefined : 'unavailable'
    case 'hover': return view.effect === action.op && (view.surface === 'spotlight' || view.surface==='context-menu') && view.controls ? undefined : 'unavailable'
    case 'scroll': return view.effect === action.op && (action.direction === 'up' || action.direction === 'down') && (view.surface === 'spotlight' || view.screen === 'review' && !view.overlay && !view.surface) && view.controls ? undefined : 'unavailable'
    case 'press': return view.effect === action.op && (['Escape', 'Enter'].includes(action.key) ? !view.overlay : ['ArrowUp', 'ArrowDown'].includes(action.key) && view.surface === 'spotlight' && !!view.controls || ['PageUp','PageDown'].includes(action.key) && view.screen === 'review' && !view.overlay && !view.surface && !!view.controls) ? undefined : 'unavailable'
    case 'context-open': return view.effect === action.op && view.surface === 'context-menu' && view.controls ? undefined : 'unavailable'
    case 'context-choose': return view.effect === action.op && (view.surface === 'context-menu' && view.controls || !view.overlay && !view.surface) ? undefined : 'unavailable'
    case 'context-close': return view.effect === action.op && (view.surface === 'context-menu' && view.controls || !view.overlay && !view.surface) ? undefined : 'unavailable'
    case 'integration-controls': case 'integration-choose': {
      const control = view.integrationControls
      if (!control || control.id !== action.id || control.screen !== action.screen) return 'stale'
      return action.op === 'integration-controls' ? view.integrationNavigation ? 'invalid' : undefined : control.status === 'observed' && view.integrationNavigation?.ref === action.ref ? undefined : 'unavailable'
    }
    case 'integration-capabilities': return view.integrationCapabilities?.integration === action.id ? undefined : 'stale'
    case 'integration-menu': {
      const menu = view.integrationMenu
      return view.effect === action.op && menu?.id === action.id && menu.screen === action.screen && menu.visible === action.visible ? undefined : 'stale'
    }
    case 'open-target': {
      if (action.target === 'integration') {
        const route = view.integrationRoute
        return route?.id === action.id && (action.screen === undefined || route.screen === action.screen) && view.screen === 'integration-screen' && view.selection === `integration-screen:${route.screen}` ? undefined : 'stale'
      }
      if (action.target === 'canvas') return !view.overlay && !view.overlayStack?.length && !view.surface && view.focus === (action.pane === 'conversation' ? action.id === 'main' ? 'chat' : 'agent-chat' : 'canvas') && view.screen === (action.id === 'main' ? 'canvas' : 'agent') && view.selection === action.id && view.selectedEntity?.kind === 'canvas' && view.selectedEntity.id === action.id ? undefined : 'stale'
      if (action.target === 'spotlight') return view.surface === action.target && view.controls ? undefined : 'stale'
      if (view.overlay || deferredTarget(action.target)) return 'unavailable'
      const target = action.target
      if (target === 'agent' && /^(?:main|durable|job):/.test(action.id)) {
        const expected = action.id === 'main:main' ? 'mind' : 'agent'
        return view.screen === expected && view.selection === action.id && view.selectedEntity?.kind === 'agent' && view.selectedEntity.id === action.id ? undefined : 'stale'
      }
      const screen = target === 'report' ? 'reports' : target === 'routine' ? 'routines' : target
      const selectionMatches = target === 'routine' ? view.selection === action.id : action.id === undefined || view.selection === action.id
      return view.screen === screen && selectionMatches ? undefined : 'stale'
    }
    case 'drag': return view.effect === action.op && view.screen === 'agent' && !view.overlay && !view.surface && view.controls ? undefined : 'unavailable'
  }
}

/** One private, non-replayed request; never use the state/broadcast channel for a window action. */
export class UiDrive {
  private readonly root: string
  private readonly captureEpoch: () => string | null
  private readonly captureSetupEpoch?: () => string | null
  private readonly historyEpoch?: () => string | null
  private readonly integrationActive?: (id: string) => boolean
  private readonly spotlightScreenLifetime?: (id:string,screen:string)=>AbortSignal|undefined
  private readonly reviewedScreenLifetime?: (id:string, screen:string)=>AbortSignal|undefined
  private readonly reviewedControls?: (id:string, screen:string) => readonly ReviewedControlDescriptor[] | undefined
  private readonly goalBinding?: (action: Extract<UiDriveAction,{kind:'open-goal-window'}>) => GoalBinding | null
  private readonly workflowGuard?: (action:WorkflowTargetAction)=>((returning?:boolean,candidate?:unknown)=>boolean)|null
  private readonly workflowOffer?: (id:string,ref:string)=>WorkflowOffer|null
  private readonly workflowObservations?: WorkflowObservations
  private readonly collectionLifetime?: (id: string, collection: string) => AbortSignal | undefined
  private readonly timeoutMs: number
  private canonical: string | null = null
  private readonly seats = new Map<WebSocket, WindowSeat>()
  private pending: Pending | null = null
  private closed = false

  constructor({ root, captureEpoch, captureSetupEpoch, historyEpoch, integrationActive, reviewedControls, reviewedScreenLifetime, spotlightScreenLifetime, collectionLifetime, workflowGuard, workflowOffer, workflowObservations, goalBinding, timeoutMs = UI_DRIVE_TIMEOUT_MS }: { root: string; captureEpoch: () => string | null; captureSetupEpoch?: () => string | null; historyEpoch?: () => string | null; integrationActive?: (id: string) => boolean; reviewedControls?: (id:string, screen:string) => readonly ReviewedControlDescriptor[] | undefined; reviewedScreenLifetime?: (id:string, screen:string)=>AbortSignal|undefined; spotlightScreenLifetime?: (id:string,screen:string)=>AbortSignal|undefined; collectionLifetime?: (id: string, collection: string) => AbortSignal | undefined; workflowGuard?: (action:WorkflowTargetAction)=>((returning?:boolean,candidate?:unknown)=>boolean)|null; workflowOffer?: (id:string,ref:string)=>WorkflowOffer|null; workflowObservations?: WorkflowObservations; goalBinding?: (action: Extract<UiDriveAction,{kind:'open-goal-window'}>) => GoalBinding | null; timeoutMs?: number }) {
    this.root = root
    this.captureEpoch = captureEpoch
    this.captureSetupEpoch = captureSetupEpoch
    this.historyEpoch = historyEpoch
    this.integrationActive = integrationActive
    this.reviewedControls = reviewedControls
    this.reviewedScreenLifetime = reviewedScreenLifetime
    this.spotlightScreenLifetime = spotlightScreenLifetime
    this.workflowGuard=workflowGuard
    this.workflowOffer=workflowOffer
    this.workflowObservations=workflowObservations
    this.collectionLifetime = collectionLifetime
    this.goalBinding = goalBinding
    this.timeoutMs = timeoutMs
    this.pinHome()
  }

  /** A window may still show a part after it has stopped in the host. Check on both sides of the round trip. */
  private currentIntegration(action: UiDriveAction): boolean {
    if (action.kind === 'open-collection') return true // Exact collection admission is pinned separately.
    if (action.kind !== 'shell' || !(action.op === 'integration-capabilities' || action.op === 'integration-menu' || action.op === 'integration-controls' || action.op === 'integration-choose' || (action.op === 'open-target' && action.target === 'integration'))) return true
    try { return this.integrationActive?.(action.id) === true } catch { return false }
  }

  private admittedReviewedScreen(id:string, screen:string):AbortSignal|undefined {
    try {
      const lifetime = this.reviewedScreenLifetime?.(id,screen)
      return lifetime?.aborted === false ? lifetime : undefined
    } catch { return undefined }
  }

  private admittedCollection(action: Extract<UiDriveAction, {kind: 'open-collection'}>): AbortSignal | undefined {
    try {
      const lifetime = this.collectionLifetime?.(action.integration, action.collection)
      return lifetime?.aborted === false ? lifetime : undefined
    } catch { return undefined }
  }

  /** A new home need not exist until host.json is written. Pin it at startup, never on a CLI request. */
  pinHome(): void {
    try { this.canonical ??= realpathSync(this.root) } catch { /* Without a pinned home no request is served. */ }
  }

  /** Canonical configured workspace, not the app's data subdirectory and never a path from the client. */
  get home(): string | null {
    try { return this.canonical === realpathSync(this.root) ? this.canonical : null }
    catch { return null }
  }

  /** Only a single current desktop window may show a private Work question. */
  questionWindow(): WebSocket | null {
    if (this.closed || this.seats.size !== 1) return null
    const [socket, seat] = this.seats.entries().next().value!
    const epoch = this.captureEpoch()
    if (!epoch || socket.readyState !== socket.OPEN) return null
    seat.epoch ??= epoch
    return seat.epoch === epoch ? socket : null
  }

  /** Called only after the host's usual origin + token admission. Voice and browser paths never opt in. */
  open(socket: WebSocket, address: string | undefined, setupAllowed = false): void {
    const url = new URL(address ?? '/', 'http://127.0.0.1')
    const ui = url.searchParams.getAll('ui')
    if (this.closed || url.pathname !== '/' || ui.length !== 1 || ui[0] !== '1') return
    if (this.pending) this.finish(this.pending, uiDriveFailure('stale'))
    this.workflowObservations?.revoke()
    for (const seat of this.seats.values()) { seat.chrome = null; seat.yoloChoices = null }
    this.seats.set(socket, { id: randomUUID(), epoch: this.captureEpoch(), setupAllowed, revision: -1, outstanding: null, layout: null, chrome: null, yoloChoices: null })
    socket.once('close', () => {
      this.workflowObservations?.revoke()
      this.seats.delete(socket)
      if (this.pending?.socket === socket) this.finish(this.pending, uiDriveFailure('stale'))
    })
  }

  async run(action: UiDriveAction, canonicalHome: string): Promise<UiDriveResult> {
    if (this.closed) return uiDriveFailure('unavailable')
    if (isCatalogRead(action)) return uiDriveFailure('invalid')
    if (action.kind==='shortcut-sheet' && !isShortcutSheetAction(action) || action.kind==='review-workspace' && action.family==='shortcuts' && !isReviewWorkspaceAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'backup-window' && !isBackupWindowAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'compute-remove' && !isComputeRemoveAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'agent-new-window' && !isAgentNewAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'mcp-window' && !isMcpWindowAction(action)) return uiDriveFailure('invalid')
    if (presentationNouns.some(noun=>action.kind===noun || action.kind.startsWith(`${noun}-`)) && !isPresentationAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'native-window' && !isNativeWindowAction(action) || action.kind === 'alerts' && !isAlertWindowAction(action) || action.kind === 'update-window' && !isUpdateWindowAction(action)) return uiDriveFailure('invalid')
    if ((action.kind === 'open-settings' || action.kind === 'close-settings' || action.kind === 'sound-preview' || action.kind === 'read-setting' || action.kind === 'refresh-settings') && !isUiDriveSettingsAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'open-file' && !isFileWindowAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'question-window' && !isQuestionWindowAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'autoresearch-launch' && !isAutoresearchLaunch(action)) return uiDriveFailure('invalid')
    if (action.kind === 'chat-window' && !isChatWindowAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'history-window' && !isHistoryWindowAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'report-briefing' && !isBriefingAction(action)) return uiDriveFailure('invalid')
    if (action.kind==='routine-exact' && !isRoutineExactAction(action)) return uiDriveFailure('invalid')
    if (action.kind==='workflow-target' && (!isWorkflowTargetAction(action) || action.spotlightRef !== undefined)) return uiDriveFailure('invalid')
    if (action.kind === 'routine-outcome' && !isRoutineOutcomeAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'routine-window' && !isRoutineWindowAction(action) || action.kind === 'routine-definition' && !isRoutineDefinitionAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'skills-drive' && !isSkillsDriveAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'extensions-drive' && !isExtensionsDriveAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'memory-drive' && !isMemoryDriveAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'memory-now-drive' && !isMemoryNowDriveAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'report-browse' && !isBrowseReportsAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'open-proof' && !isOpenProofAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'open-report' && !isUiDriveReportAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'layout' && !isUiDriveLayoutAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'open-goal-window' && !isUiDriveGoalWindowAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'open-project-window' && !isUiDriveProjectWindowAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'model-picker-window' && !isModelPickerAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'setup-controls-window' && !isSetupControlsAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'setup-mac-window' && !isSetupMacAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'setup-signin-window' && !isSetupSigninAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'setup-suggestions-window' && !isSetupSuggestionsAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'setup-project-window' && !isSetupProjectAction(action)) return uiDriveFailure('invalid')
    if (action.kind==='open-yolo' && !isYoloWindowAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'open-work' && !isUiDriveWorkAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'open-ludicrous' && !isUiDriveLudicrousAction(action)) return uiDriveFailure('invalid')
    if(action.kind==='voice-window'&&!isVoiceWindowAction(action)||action.kind==='voice-settings-focus'&&!voiceSettingsAction(action))return uiDriveFailure('invalid')
    if (action.kind === 'browser-chrome' && !isBrowserChromeAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'canvas-toolbar' && !isCanvasToolbarAction(action)) return uiDriveFailure('invalid')
    if (action.kind === 'open-collection' && !isCollectionAction(action)) return uiDriveFailure('invalid')
    if (this.home !== canonicalHome) return uiDriveFailure('stale')
    if (action.kind === 'shell' && unsupportedShell(action)) return uiDriveFailure('unavailable')
    let target: [WebSocket, WindowSeat] | null = null
    for (const entry of this.seats) {
      if (entry[0].readyState !== entry[0].OPEN) continue
      if (target) return uiDriveFailure('ambiguous-window')
      target = entry
    }
    if (!target) return uiDriveFailure('no-window')
    const [socket, seat] = target
    if (this.pending || seat.outstanding) return uiDriveFailure('unavailable')
    let spotlightScreen:SpotlightScreenOffer|undefined
    const screenOffers=seat.spotlightScreenOfferRevision===seat.revision?seat.spotlightScreenOffers:undefined
    if(action.kind==='shell'&&(action.op==='menu-choose'||action.op==='choose'&&action.value==='open')&&screenOffers?.has(action.ref)){
      const offer=screenOffers.get(action.ref)
      screenOffers.set(action.ref,null)
      if(!offer||offer.lifetime.aborted||this.spotlightScreenLifetime?.(offer.id,offer.screen)!==offer.lifetime)return uiDriveFailure('stale')
      spotlightScreen=offer
    }
    const workflowOffers = seat.workflowOfferRevision === seat.revision ? seat.workflowOffers : undefined
    let offeredWorkflow: WorkflowOffer | undefined
    if (action.kind === 'shell' && (action.op === 'menu-choose' || action.op === 'choose' && action.value === 'open') && workflowOffers?.has(action.ref)) {
      const offer = workflowOffers.get(action.ref)
      workflowOffers.set(action.ref,null) // Never rebind an already-issued ref to a new lifetime.
      if (!offer || !offer.guard()) return uiDriveFailure('stale')
      offeredWorkflow = offer
      action = offer.action
    }
    const reviewedOffer = seat.reviewedOffer
    seat.reviewedOffer = undefined // A fresh read is required after any request.
    let reviewedDeclaration: string | undefined
    let reviewedLifetime: AbortSignal | undefined
    if (action.kind === 'shell' && (action.op === 'integration-controls' || action.op === 'integration-choose')) {
      if (!this.reviewedControls) return uiDriveFailure('unavailable')
      reviewedLifetime = this.admittedReviewedScreen(action.id,action.screen)
      if (!reviewedLifetime) return uiDriveFailure('stale')
      reviewedDeclaration = JSON.stringify(this.reviewedControls(action.id, action.screen) ?? null)
      if (action.op === 'integration-choose' && (!reviewedOffer || reviewedOffer.id !== action.id || reviewedOffer.screen !== action.screen || reviewedOffer.declaration !== reviewedDeclaration || reviewedOffer.lifetime !== reviewedLifetime || reviewedOffer.lifetime.aborted || !reviewedOffer.refs.includes(action.ref))) return uiDriveFailure('stale')
    }
    const observedYoloChoices = seat.yoloChoices
    seat.yoloChoices = null // Consume the offer before any later validation can fail.
    const epoch = this.captureEpoch()
    if ((action.kind === 'history-window' || action.kind === 'chat-window' || action.kind === 'question-window') && (!epoch || this.historyEpoch?.() !== epoch)) return uiDriveFailure('stale')
    if (!epoch) {
      if (!seat.setupAllowed || seat.epoch !== null || !isPreOwnerSetupAction(action) || this.seats.size !== 1) return uiDriveFailure('unavailable')
      const setupEpoch = this.captureSetupEpoch?.()
      if (!setupEpoch) return uiDriveFailure('unavailable')
      return this.runSetup(action, canonicalHome, socket, seat, setupEpoch)
    }
    seat.epoch ??= epoch // hello may have been sent while the home was still opening
    if (seat.epoch !== epoch || (action.kind === 'shell' && action.op === 'integration-capabilities' && action.epoch !== epoch) || !this.currentIntegration(action)) return uiDriveFailure('stale')
    const workflowGuard=action.kind==='workflow-target' ? offeredWorkflow?.guard ?? this.workflowGuard?.(action) : undefined
    if (action.kind==='workflow-target' && (!workflowGuard || !workflowGuard())) return uiDriveFailure('stale')
    let collectionLifetime: AbortSignal | undefined
    if (action.kind === 'open-collection') {
      collectionLifetime = this.admittedCollection(action)
      if (!collectionLifetime) return uiDriveFailure('stale')
    }
    const observedChrome = seat.chrome
    seat.chrome = null // A chrome operation consumes the observation, and intervening requests invalidate it.
    let yoloOffer: YoloChoiceOffer | undefined
    if (action.kind === 'open-yolo' && 'follow' in action) {
      if (!observedYoloChoices || observedYoloChoices.home !== canonicalHome || observedYoloChoices.epoch !== epoch || observedYoloChoices.revision !== seat.revision || observedYoloChoices.project !== action.project || !observedYoloChoices.targets.some(target => target.ref === action.follow)) return uiDriveFailure('stale')
      yoloOffer = observedYoloChoices
    }
    if (action.kind === 'browser-chrome' && action.op !== 'status') {
      if (!observedChrome || observedChrome.owner !== action.owner || observedChrome.revision !== action.revision || performance.now() >= observedChrome.expires) return uiDriveFailure('stale')
      if (!observedChrome.available.includes(action.control)) return uiDriveFailure('unavailable')
    }
    let goalBinding:GoalBinding|undefined
    if(action.kind==='open-goal-window' && this.goalBinding) {
      try { goalBinding=this.goalBinding(action)??undefined } catch { return uiDriveFailure('stale') }
      if(!goalBinding || action.planner && !goalBinding.planner) return uiDriveFailure('stale')
    }
    const beforeLayout = seat.layout
    if (action.kind === 'layout' && action.op !== 'show') {
      if (!beforeLayout || beforeLayout.ref !== action.ref) return uiDriveFailure('stale')
      if (!canApplyLayout(action, beforeLayout)) return uiDriveFailure('unavailable')
    }
    seat.layout = null // Even a failed or timed-out request cannot reuse an earlier observation.
    if (action.kind === 'shell' && (action.op === 'integration-controls' || action.op === 'integration-choose') && (!reviewedLifetime || reviewedLifetime.aborted || this.admittedReviewedScreen(action.id,action.screen) !== reviewedLifetime)) return uiDriveFailure('stale')
    const expires = performance.now() + this.timeoutMs
    const request: UiDriveRequest = { type: 'ui-request', id: randomUUID(), windowId: seat.id, home: this.root, action, expiresAt: Date.now() + this.timeoutMs }
    return new Promise(resolve => {
      const call: Pending = { reviewedDeclaration, reviewedLifetime, socket, seat, request, beforeLayout, canonicalHome, epoch, yoloOffer, resolve, expires, collectionLifetime, goalBinding, workflowGuard:workflowGuard??undefined,spotlightScreen,
        timer: setTimeout(() => this.finish(call, uiDriveFailure('timeout')), this.timeoutMs),
      }
      this.pending = call
      seat.outstanding = request.id
      try { socket.send(JSON.stringify(request), error => { if (error) this.finish(call, uiDriveFailure('unavailable')) }) }
      catch { this.finish(call, uiDriveFailure('unavailable')) }
    })
  }

  /** Use the same single outstanding request slot but never manufacture a chat execution. */
  private runSetup(action: UiDriveAction, canonicalHome: string, socket: WebSocket, seat: WindowSeat, setupEpoch: string): Promise<UiDriveResult> {
    seat.layout = null
    seat.chrome = null
    const expires = performance.now() + this.timeoutMs
    const request: UiDriveRequest = { type: 'ui-request', id: randomUUID(), windowId: seat.id, home: this.root, action, expiresAt: Date.now() + this.timeoutMs }
    return new Promise(resolve => {
      const call: Pending = { socket, seat, request, beforeLayout: null, canonicalHome, epoch: null, setupEpoch, expires, resolve,
        timer: setTimeout(() => this.finish(call, uiDriveFailure('timeout')), this.timeoutMs) }
      this.pending = call
      seat.outstanding = request.id
      try { socket.send(JSON.stringify(request), error => { if (error) this.finish(call, uiDriveFailure('unavailable')) }) }
      catch { this.finish(call, uiDriveFailure('unavailable')) }
    })
  }

  receipt(socket: WebSocket, message: unknown, raw: RawData | string): void {
    const seat = this.seats.get(socket)
    if (!seat || !seat.outstanding || !record(message) || message.type !== 'ui-receipt' || message.id !== seat.outstanding) return
    seat.outstanding = null
    const call = this.pending
    if (!call || call.socket !== socket || call.request.id !== message.id) return // late or already settled
    const fail = (code: UiDriveError) => this.finish(call, uiDriveFailure(code))
    if (performance.now() >= call.expires || Date.now() >= call.request.expiresAt) return fail('timeout')
    const { action } = call.request
    const epoch = this.captureEpoch()
    if (call.setupEpoch && (epoch !== null || !seat.setupAllowed || this.seats.size !== 1 || this.captureSetupEpoch?.() !== call.setupEpoch)) return fail('stale')
    if (socket.readyState !== socket.OPEN || seat.epoch !== epoch || (action.kind === 'shell' && action.op === 'integration-capabilities' && action.epoch !== epoch) || this.home !== call.canonicalHome || !this.currentIntegration(action)) return fail('stale')
    if ((action.kind === 'history-window' || action.kind === 'chat-window' || action.kind === 'question-window') && (!epoch || this.historyEpoch?.() !== epoch)) return fail('stale')
    if (action.kind === 'shell' && (action.op === 'integration-controls' || action.op === 'integration-choose') && (!call.reviewedLifetime || call.reviewedLifetime.aborted || this.admittedReviewedScreen(action.id,action.screen) !== call.reviewedLifetime)) return fail('stale')
    if (action.kind === 'open-collection' && (!call.collectionLifetime || call.collectionLifetime.aborted || this.admittedCollection(action) !== call.collectionLifetime)) return fail('stale')
    if (bytesOf(raw) > 64 * 1024 || Object.keys(message).length !== 4) return fail('invalid')
    if (message.ok === false) {
      const { error } = message
      if (!record(error) || Object.keys(error).length !== 2 || typeof error.message !== 'string' || error.message.length > 256) return fail('invalid')
      // Never echo an arbitrary code, message, DOM text, or exception from the window.
      switch (error.code) {
        case 'stale': case 'unavailable': case 'timeout': return fail(error.code)
        case 'autoresearch-extension-unavailable': case 'autoresearch-project-unavailable': return fail(action.kind === 'autoresearch-launch' ? error.code : 'invalid')
        default: return fail('invalid')
      }
    }
    const { view } = message
    if (message.ok !== true || !isUiDriveView(view)) return fail('invalid')
    if (call.setupEpoch) {
      const matched = action.kind === 'setup-controls-window' ? matchesSetupControlsView(action, view) && view.overlay === 'setup' && (view.setupControls.effect === 'inspected' || view.setupControls.effect === 'opening')
        : action.kind === 'setup-mac-window' ? matchesSetupMacView(action, view)
        : action.kind === 'setup-signin-window' && matchesSetupSigninView(action, view)
      if (!matched || !isPreOwnerSetupAction(action)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call, { ok: true, windowId: seat.id, home: call.canonicalHome, view })
    }
    if (!call.epoch) return fail('stale')
    if (action.kind === 'shortcut-sheet' || Object.hasOwn(view,'shortcutSheet')) {
      if (!matchesShortcutSheet(action,view)) return fail('invalid')
      if (view.revision<seat.revision) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'review-workspace' && action.family==='shortcuts' || view.reviewWorkspace?.action.family==='shortcuts') {
      if (!matchesReviewWorkspace(action,view)) return fail('invalid')
      if (view.revision<seat.revision) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'skills-drive' || Object.hasOwn(view,'skillsDrive')) {
      if (!matchesSkillsDrive(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'extensions-drive' || Object.hasOwn(view,'extensionsDrive')) {
      if (!matchesExtensionsDrive(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'memory-drive' || Object.hasOwn(view,'memoryDrive')) {
      if (!matchesMemoryDrive(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'memory-now-drive' || Object.hasOwn(view,'memoryNowDrive')) {
      if (!isMemoryNowDriveAction(action)||!matchesMemoryNowDrive(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'review-detail' || Object.hasOwn(view,'reviewDetail')) {
      if (!matchesReviewDetail(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'backup-window' || Object.hasOwn(view,'backupWindow')) {
      if (!matchesBackupWindow(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'compute-remove' || Object.hasOwn(view,'computeRemove')) {
      if (!matchesComputeRemove(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'agent-new-window' || Object.hasOwn(view,'agentNewWindow')) {
      if (!matchesAgentNewWindow(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'mcp-window' || Object.hasOwn(view,'mcpWindow')) {
      if (!matchesMcpWindow(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (isPresentationAction(action) || Object.hasOwn(view,'presentation')) {
      if (!matchesPresentationView(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'native-window' || action.kind === 'alerts' || action.kind === 'update-window' || Object.hasOwn(view,'nativeWindow') || Object.hasOwn(view,'alerts') || Object.hasOwn(view,'update')) {
      const matched = action.kind === 'native-window' ? matchesNativeWindow(action,view) : action.kind === 'alerts' ? isAlertWindowView(view) && view.alerts?.home === call.request.home && matchesAlertWindowReceipt(action,view.alerts) : action.kind === 'update-window' ? isUpdateWindowView(view) && matchesUpdateWindowReceipt(action,view.update) : false
      if (!matched) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'autoresearch-launch' || Object.hasOwn(view,'autoresearchLaunch')) {
      if (!matchesAutoresearchLaunch(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'model-picker-window' || Object.hasOwn(view,'modelPicker')) {
      if (!matchesModelPickerView(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'setup-controls-window' || Object.hasOwn(view,'setupControls')) {
      if (!matchesSetupControlsView(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'setup-mac-window' || Object.hasOwn(view,'setupMac')) {
      if (!matchesSetupMacView(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'setup-signin-window' || Object.hasOwn(view,'setupSignin')) {
      if (!matchesSetupSigninView(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'setup-suggestions-window' || Object.hasOwn(view,'setupSuggestions')) {
      if (!matchesSetupSuggestionsView(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'setup-project-window' || Object.hasOwn(view,'setupProject')) {
      if (!matchesSetupProjectView(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'actions-window' || Object.hasOwn(view,'actionItems')) {
      if (!matchesActionWindow(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'voice-settings-focus' || Object.hasOwn(view,'voiceSettingsFocus')) {
      if (!matchesVoiceFocusView(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'voice-window' || Object.hasOwn(view,'voice')) {
      if (!matchesVoiceWindow(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'browser-chrome' || Object.hasOwn(view,'browserChrome')) {
      if (!matchesBrowserChromeView(action,view) || action.kind !== 'browser-chrome' || !view.browserChrome) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      if (action.op === 'status') seat.chrome = {owner:action.owner,revision:view.browserChrome.revision,expires:performance.now()+this.timeoutMs,available:view.browserChrome.controls.filter(row=>row.state !== 'unavailable').map(row=>row.id)}
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'canvas-toolbar' || Object.hasOwn(view,'canvasToolbar')) {
      if (!matchesCanvasToolbar(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'open-file' || Object.hasOwn(view,'file') || Object.hasOwn(view,'link')) {
      if (!(matchesFileWindow(action, view) || matchesLinkWindow(action, view))) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call, {ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'question-window' || Object.hasOwn(view,'question')) {
      if (action.kind !== 'question-window' || !isQuestionWindowView(view) || !matchesQuestionWindowReceipt(action,view.question)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'chat-window') {
      if (!matchesChatWindow(action, view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (Object.hasOwn(view,'chat')) return fail('invalid')
    if (action.kind === 'history-window') {
      if (!matchesHistoryWindow(action, view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call, { ok: true, windowId: seat.id, home: call.canonicalHome, view })
    }
    if (Object.hasOwn(view, 'history')) return fail('invalid')
    if (action.kind==='workflow-target') {
      if (!call.workflowGuard?.()) return fail('stale')
      if (!matchesWorkflowTarget(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      const handoff=view.workflowTarget?.handoff
      if (handoff && !this.workflowObservations?.issue(handoff,action,socket,()=>!this.closed && this.seats.size===1 && this.seats.get(socket)===seat && socket.readyState===socket.OPEN && seat.epoch===this.captureEpoch() && this.home===call.canonicalHome,call.workflowGuard)) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (Object.hasOwn(view,'workflowTarget')) return fail('invalid')
    if (action.kind === 'report-briefing') {
      if (!isBriefingView(view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'routine-exact' || Object.hasOwn(view,'routineExact')) {
      if (!matchesRoutineExact(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'routine-outcome') {
      if (!matchesRoutineOutcomeView(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (Object.hasOwn(view,'routineOutcome')) return fail('invalid')
    if (action.kind === 'routine-window' || action.kind === 'routine-definition') {
      if (!routineReceiptView(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (Object.hasOwn(view,'reportBriefing')) return fail('invalid')
    if (Object.hasOwn(view,'routineWindow') || Object.hasOwn(view,'routineDefinition')) return fail('invalid')
    if (action.kind === 'report-browse') {
      if (!matchesBrowseReports(action, view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call, {ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (Object.hasOwn(view,'reportBrowse')) return fail('invalid')
    if (action.kind === 'open-proof' || Object.hasOwn(view,'proofWindow')) {
      if (!matchesProofWindow(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'open-report') {
      if (!isUiDriveReportView(view) || !matchesReportReceipt(action, view.report)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call, { ok: true, windowId: seat.id, home: call.canonicalHome, view })
    }
    if (isCollectionAction(action)) {
      if (!isCollectionView(view) || !matchesCollectionReceipt(action, view.collection)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call, { ok: true, windowId: seat.id, home: call.canonicalHome, view })
    }
    if (Object.hasOwn(view, 'report')) return fail('invalid')
    if (Object.hasOwn(view, 'collection')) return fail('invalid')
    if (action.kind === 'layout') {
      if (!isUiDriveLayoutView(view) || !matchesLayoutChange(action, call.beforeLayout, view.layout)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      seat.layout = view.layout
      return this.finish(call, { ok: true, windowId: seat.id, home: call.canonicalHome, view })
    }
    if (Object.hasOwn(view, 'layout')) return fail('invalid')
    if (action.kind === 'open-goal-window' || Object.hasOwn(view,'goalWindow')) {
      if (!isGoalWindowView(view)||!matchesGoalWindowReceipt(action,view.goalWindow)) return fail('invalid')
      if (action.kind==='open-goal-window' && this.goalBinding) {
        let current:GoalBinding|null
        try {current=this.goalBinding(action)} catch {return fail('stale')}
        if(!call.goalBinding || !current || current.identity!==call.goalBinding.identity || current.planner!==call.goalBinding.planner || (view.goalWindow.planner??null)!==current.planner) return fail('stale')
      }
      if(view.revision<seat.revision) return fail('stale')
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (action.kind === 'open-project-window' || Object.hasOwn(view,'projectWindow')) {
      if (!isProjectWindowView(view) || !matchesProjectWindowReceipt(action,view.projectWindow)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call, {ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (isYoloWindowAction(action)) {
      if (!matchesYoloWindow(action,view)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      if (action.kind === 'open-yolo' && 'follow' in action) {
        const offer = call.yoloOffer
        const target = offer?.targets.find(candidate => candidate.ref === action.follow)
        const receipt = view.yolo
        if (!offer || !target || offer.home !== call.canonicalHome || offer.epoch !== call.epoch || offer.revision !== seat.revision || offer.project !== action.project) return fail('stale')
        const expectedStatus = target.effect === 'navigate' ? 'opened' : 'awaiting-user'
        if (!isYoloChoiceReceipt(receipt,view.screen) || !('follow' in receipt) || receipt.follow !== action.follow || receipt.kind !== target.kind || receipt.target !== target.target || receipt.status !== expectedStatus || receipt.screen !== yoloChoiceScreen(target.kind,target.effect)) return fail('invalid')
      }
      if (action.kind === 'open-yolo' && 'inspect' in action) {
        const receipt = view.yolo
        if (!isYoloChoiceReceipt(receipt,view.screen) || !('targets' in receipt)) return fail('invalid')
        seat.yoloChoices = {home:call.canonicalHome,epoch:call.epoch,revision:view.revision,project:receipt.project,targets:receipt.targets.map(({ref,kind,target,effect})=>({ref,kind,target,effect}))}
      }
      seat.revision=view.revision
      return this.finish(call,{ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (Object.hasOwn(view,'yolo')) return fail('invalid')
    if (isUiDriveWorkAction(action)) {
      if (!isUiDriveWorkView(view) || !matchesWorkReceipt(action, view.work)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call, { ok: true, windowId: seat.id, home: call.canonicalHome, view })
    }
    if (Object.hasOwn(view, 'work')) return fail('invalid')
    if (action.kind === 'tiers-window') {
      if (view.screen !== 'tiers' || !view.visible || view.focus !== null || view.selection !== null || view.overlay !== 'dialog' || view.overlayStack?.length !== 1 || view.overlayStack[0] !== 'dialog' || Object.keys(view).some(key=>!['screen','revision','visible','focus','overlay','selection','overlayStack'].includes(key))) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call, {ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (view.screen === 'tiers') return fail('invalid')
    if (isUiDriveSettingsAction(action)) {
      if (!isUiDriveSettingsView(view) || !matchesSettingsReceipt(action, view.settings)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      if (action.kind === 'open-settings' && view.settings.status !== 'applied') return fail(view.settings.status === 'stale' ? 'stale' : 'unavailable')
      return this.finish(call, { ok: true, windowId: seat.id, home: call.canonicalHome, view })
    }
    if (Object.hasOwn(view, 'settings')) return fail('invalid')
    if (isUiDriveLudicrousAction(action)) {
      if (!isUiDriveLudicrousView(view) || !matchesLudicrousReceipt(action, view.ludicrous)) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call, { ok: true, windowId: seat.id, home: call.canonicalHome, view })
    }
    if (Object.hasOwn(view, 'ludicrous')) return fail('invalid')
    const agentDetail = action.kind === 'shell' && action.op === 'open-target' && action.target === 'agent' ? action.detail : undefined
    if (agentDetail && action.kind === 'shell' && action.op === 'open-target' && action.target === 'agent') {
      const experiment = isAutoresearchDetail(agentDetail)
      if (experiment ? !matchesAutoresearchReceipt(action, view.autoresearch) : Object.hasOwn(view,'autoresearch')) return fail('invalid')
      const child = agentDetail.kind === 'child'
      if (!view.agentDetail || view.agentDetail.owner !== action.id || view.agentDetail.kind !== agentDetail.kind || view.agentDetail.id !== agentDetail.id || !view.visible || view.screen !== (action.id === 'main:main' ? 'mind' : 'agent') || view.selection !== null || view.focus !== null || view.surface || (child ? view.overlay !== 'dialog' || view.overlayStack?.length !== 1 || view.overlayStack[0] !== 'popover' : view.overlay !== null || view.overlayStack?.length !== 0) || Object.keys(view).some(key => !['screen','revision','visible','focus','overlay','selection','overlayStack','agentDetail','autoresearch'].includes(key))) return fail('invalid')
      if (view.revision < seat.revision) return fail('stale')
      seat.revision = view.revision
      return this.finish(call, {ok:true,windowId:seat.id,home:call.canonicalHome,view})
    }
    if (Object.hasOwn(view,'agentDetail') || Object.hasOwn(view,'autoresearch')) return fail('invalid')
    // A window may publish integration evidence only in answer to that exact named request.
    if (Boolean(view.homeGuide) !== (action.kind === 'home-guide') || (action.kind === 'home-guide' && view.homeGuide?.surface !== action.surface)) return fail('invalid')
    if (Boolean(view.home) !== (action.kind === 'home-show') || Boolean(view.homeChoice) !== (action.kind === 'home-choose') || (action.kind === 'home-choose' && view.homeChoice?.ref !== action.ref)) return fail('invalid')
    if (call.spotlightScreen && (call.spotlightScreen.lifetime.aborted || this.spotlightScreenLifetime?.(call.spotlightScreen.id,call.spotlightScreen.screen)!==call.spotlightScreen.lifetime)) return fail('stale')
    if (call.spotlightScreen && (view.screen!=='integration-screen'||view.integrationRoute?.id!==call.spotlightScreen.id||view.integrationRoute.screen!==call.spotlightScreen.screen||view.selection!==`integration-screen:${call.spotlightScreen.screen}`||view.overlay||view.surface||view.overlayStack?.length)) return fail('invalid')
    const namedOpen = action.kind === 'shell' && action.op === 'open-target' && action.target === 'integration'
    const pin = action.kind === 'shell' && action.op === 'integration-menu'
    const inspect = action.kind === 'shell' && action.op === 'integration-capabilities'
    if ((view.integrationRoute && !namedOpen && !call.spotlightScreen) || (view.integrationMenu && !pin) || (view.integrationCapabilities && !inspect)) return fail('invalid')
    const reviewed = action.kind === 'shell' && (action.op === 'integration-controls' || action.op === 'integration-choose')
    if (Boolean(view.integrationControls) !== reviewed || (view.integrationNavigation && (!reviewed || action.op !== 'integration-choose'))) return fail('invalid')
    if (reviewed) {
      if (!this.reviewedControls) return fail('unavailable')
      const projection = view.integrationControls!
      const declaration = this.reviewedControls(action.id, action.screen)
      if (call.reviewedDeclaration !== JSON.stringify(declaration ?? null)) return fail('stale')
      if (projection.id !== action.id || projection.screen !== action.screen || (projection.status === 'not-opted-in') !== (declaration === undefined) || projection.controls.some(row => !declaration?.some(control => control.id === row.id && control.label === row.label && control.role === row.role))) return fail('invalid')
    }
    const spotScope = inspect && view.integrationCapabilities?.scope === 'spotlight' // exact sole surface checked by isUiDriveView
    if ((namedOpen || pin || (inspect && !spotScope)) && (view.overlay || view.overlayStack?.length || view.surface || view.screen === 'unavailable' || view.screen === 'connect')) return fail('unavailable')
    if (!view.visible && action.kind !== 'state') return fail('unavailable')
    // A named, reviewed surface has its own controls, never those of the covered page. Other overlays
    // cannot attest a mutation or publish controls/trail; state may still tell the caller one is open.
    if (view.visible) {
      const covered = Boolean(view.overlay || view.overlayStack?.length)
      // The scalar overlay is the v1 protection guard. A nested stack is an independent guard,
      // so a forgotten scalar cannot expose a covered screen or attest a shell action.
      if (covered && (view.selectedTab !== undefined || view.selectedEntity !== undefined || view.focusedControl !== undefined || view.controlStates?.length)) return fail('unavailable')
      if (covered && ((view.overlayStack !== undefined && view.selection !== null) || view.menus || view.trail || (!view.surface && (view.controls?.length || action.kind === 'shell')))) return fail('unavailable')
      if (view.surface === 'context-menu' && action.kind === 'shell' && !['context-open', 'context-choose', 'context-close','hover'].includes(action.op)) return fail('unavailable')
      if (view.surface === 'shortcuts') return fail('unavailable') // not yet reviewed
      if ((covered || view.surface) && (action.kind === 'open' || action.kind === 'click')) return fail('unavailable')
      if (view.overlayStack?.length && action.kind === 'shell' && view.surface === 'menu' && action.op !== 'menu-open') return fail('unavailable')
    }
    if (action.kind !== 'shell' && view.effect !== undefined) return fail('invalid')
    if (view.visible && action.kind === 'shell') {
      const code = shellReceiptError(action, view)
      if (code) return fail(code)
    }
    if (action.kind === 'click' && !isUiDriveScreen(view.screen)) return fail('invalid')
    if (action.kind === 'read' && !view.controls) return fail('invalid')
    if (view.revision < seat.revision || (action.kind === 'open' && view.screen !== action.screen)) return fail('stale')
    seat.revision = view.revision
    if (reviewed && action.op === 'integration-controls' && view.integrationControls?.status === 'observed' && call.reviewedDeclaration && call.reviewedLifetime) seat.reviewedOffer = {id:action.id,screen:action.screen,declaration:call.reviewedDeclaration,lifetime:call.reviewedLifetime,refs:view.integrationControls.controls.flatMap(row=>row.ref ? [row.ref] : [])}
    if (view.surface === 'spotlight' && view.overlay === 'spotlight' && view.overlayStack?.length === 1 && view.overlayStack[0] === 'spotlight' && view.controls) {
      if (seat.workflowOfferRevision !== view.revision) { seat.workflowOffers = new Map(); seat.workflowOfferRevision = view.revision }
      const offers = seat.workflowOffers ??= new Map()
      if(seat.spotlightScreenOfferRevision!==view.revision){seat.spotlightScreenOffers=new Map();seat.spotlightScreenOfferRevision=view.revision}
      const screenOffers=seat.spotlightScreenOffers??=new Map()
      for (const control of view.controls) {
        if (control.workflowId) {
          const fresh = !offers.has(control.ref)
          if (fresh) {
            if (offers.size >= 128) return fail('invalid')
            offers.set(control.ref, this.workflowOffer?.(control.workflowId, control.ref) ?? null)
          }
          const offer = offers.get(control.ref)
          if (!offer || (!fresh && !offer.guard()) || offer.action.id !== control.workflowId) { delete control.workflowId; control.disabled = true; control.gestures = [] }
        }
        if (control.integrationTarget) {
          const { id, screen } = control.integrationTarget
          const fresh = !screenOffers.has(control.ref)
          if (fresh) {
            if (screenOffers.size >= 128) return fail('invalid')
            const lifetime = this.spotlightScreenLifetime?.(id, screen)
            screenOffers.set(control.ref, lifetime && !lifetime.aborted ? { id, screen, lifetime } : null)
          }
          const offer = screenOffers.get(control.ref)
          if (!offer || offer.id !== id || offer.screen !== screen || offer.lifetime.aborted || (!fresh && this.spotlightScreenLifetime?.(offer.id, offer.screen) !== offer.lifetime)) { delete control.integrationTarget; control.disabled = true; control.gestures = [] }
        }
      }
    }
    const observed = view.visible ? { ...view, selection: view.overlay || view.overlayStack?.length ? null : view.selection } : { screen: view.screen, revision: view.revision, visible: false, focus: null, overlay: null, selection: null }
    this.finish(call, { ok: true, windowId: seat.id, home: call.canonicalHome, view: observed })
  }

  private finish(call: Pending, result: UiDriveResult): void {
    if (this.pending !== call) return
    clearTimeout(call.timer)
    this.pending = null
    call.resolve(result)
  }

  close(): void {
    this.closed = true
    if (this.pending) this.finish(this.pending, uiDriveFailure('unavailable'))
    this.workflowObservations?.revoke()
    this.seats.clear()
  }
}
