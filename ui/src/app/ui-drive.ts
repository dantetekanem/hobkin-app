import {isShortcutSheetAction,matchesShortcutSheet,type ShortcutSheetAction,type ShortcutSheetReceipt} from 'hobkin/src/cli/shortcut-sheet-contract.mjs'
import { isCatalogRead } from 'hobkin/src/cli/catalog-read.mjs'
import { isSkillsDriveAction, matchesSkillsDrive, type SkillsDriveAction, type SkillsDriveReceipt } from 'hobkin/src/cli/skills-drive-contract.mjs'
import { isExtensionsDriveAction, matchesExtensionsDrive, type ExtensionsDriveAction, type ExtensionsDriveReceipt } from 'hobkin/src/cli/extensions-command.mjs'
import { isMemoryDriveAction, matchesMemoryDrive, type MemoryDriveAction, type MemoryDriveReceipt } from 'hobkin/src/cli/memory-drive-contract.mjs'
import { isMemoryNowDriveAction, matchesMemoryNowDrive, type MemoryNowDriveAction, type MemoryNowDriveReceipt } from 'hobkin/src/cli/memory-now-drive-contract.mjs'
import { isModelPickerAction, matchesModelPickerView, type ModelPickerAction, type ModelPickerReceipt } from 'hobkin/src/cli/model-picker-window-contract.mjs'
import { isSetupControlsAction, matchesSetupControlsView, type SetupControlsAction, type SetupControlsReceipt } from 'hobkin/src/cli/setup-controls-contract.mjs'
import { isSetupMacAction, matchesSetupMacView, type SetupMacAction, type SetupMacReceipt } from 'hobkin/src/cli/setup-mac-contract.mjs'
import { isSetupSigninAction, matchesSetupSigninView, type SetupSigninAction, type SetupSigninReceipt } from 'hobkin/src/cli/setup-signin-contract.mjs'
import { isSetupSuggestionsAction, matchesSetupSuggestionsView, type SetupSuggestionsAction, type SetupSuggestionsReceipt } from 'hobkin/src/cli/setup-suggestions-contract.mjs'
import { matchesBackupWindow, type BackupWindowAction } from 'hobkin/src/cli/backup-window-contract.mjs'
import { matchesComputeRemove, type ComputeRemoveAction } from 'hobkin/src/cli/compute-remove-contract.mjs'
import { matchesAgentNewWindow, type AgentNewAction, type AgentNewReceipt } from 'hobkin/src/cli/agent-new-window-contract.mjs'
import { matchesMcpWindow, type McpWindowAction, type McpWindowReceipt } from 'hobkin/src/cli/mcp-window-contract.mjs'
import { isPresentationAction, matchesPresentationView, presentationNavigatesSettings, type PresentationAction, type PresentationReceipt, type PresentationView } from 'hobkin/src/cli/presentation-settings-contract.mjs'
import type { AutoresearchLaunch, AutoresearchLaunchReceipt } from 'hobkin/src/cli/autoresearch-launch-contract.mjs'
import { isAutoresearchDetail, matchesAutoresearchReceipt, type AutoresearchReceipt } from 'hobkin/src/cli/autoresearch-window-contract.mjs'
import { isOpenProofAction, matchesProofWindow, type OpenProofAction } from 'hobkin/src/cli/proof/window-contract.mjs'
import type { ProofLanding } from '@/features/proofs/proof-window.ts'
import {isReviewDetailAction,matchesReviewDetail,type ReviewDetailAction,type ReviewDetailReceipt} from 'hobkin/src/cli/review-detail-contract.mjs'
import {isReviewJourneyAction,matchesReviewJourney,type ReviewJourneyAction,type ReviewJourneyReceipt} from 'hobkin/src/cli/review-journey-contract.mjs'
import {isReviewWorkspaceAction,matchesReviewWorkspace,type ReviewWorkspaceAction,type ReviewWorkspaceReceipt} from 'hobkin/src/cli/review-workspace-contract.mjs'
import {isYoloWindowAction,isYoloWindowView,matchesYoloWindow,type OpenYoloAction,type YoloWindowView} from 'hobkin/src/cli/work/yolo-window-contract.mjs'
import type { openMountedYolo } from './yolo-window.ts'
import type { mountedYoloChoices } from './yolo-choices.ts'
import { isYoloChoiceAction } from 'hobkin/src/cli/work/yolo-choice-contract.mjs'
import { isSetupProjectAction, isSetupProjectView, type SetupProjectAction, type SetupProjectView } from 'hobkin/src/cli/work/setup-project-window-contract.mjs'
import { isUiDriveGoalWindowAction,matchesGoalWindowReceipt,type OpenGoalWindowAction } from 'hobkin/src/cli/work/goal-window-contract.mjs'
import { isGoalWindowView } from 'hobkin/src/cli/work/goal-window-view.mjs'
import type { GoalWindowLanding } from './project-goal-window.ts'
import { isUiDriveProjectWindowAction, matchesProjectWindowReceipt, type OpenProjectWindowAction } from 'hobkin/src/cli/work/project-window-contract.mjs'
import { isProjectWindowView, projectWindowScreen } from 'hobkin/src/cli/work/project-window-view.mjs'
import type { ProjectWindowLanding } from './project-window.ts'
import type { focusVoiceSettings } from '@/features/settings/voice-settings-window.ts'
import type { mountedVoiceWindow } from '@/features/voice/window.ts'
import { isRoutineExactAction, matchesRoutineExact } from 'hobkin/src/cli/routine-exact-contract.mjs'
import { isRoutineOutcomeAction, matchesRoutineOutcomeView } from 'hobkin/src/cli/routine-outcome-contract.mjs'
import { readRoutineOutcome, routineOutcomeSlot } from './routine-outcome.ts'
import { isBriefingAction, isBriefingView, type BriefingReceipt } from 'hobkin/src/cli/report-briefing-contract.mjs'
import { matchesNativeWindow, type NativeWindowAction, type NativeWindowReceipt } from 'hobkin/src/cli/native-window-contract.mjs'
import { matchesAlertWindowReceipt, isAlertWindowView, type AlertWindowAction, type AlertWindowReceipt } from '#shared/protocol/ui-drive-alerts.ts'
import { matchesUpdateWindowReceipt, isUpdateWindowView, type UpdateWindowAction, type UpdateWindowReceipt } from '#shared/protocol/ui-drive-update.ts'
import { isRoutineWindowAction, routineReceiptView, type RoutineWindowAction, type RoutineWindowReceipt } from 'hobkin/src/cli/routine-window-contract.mjs'
import { isRoutineDefinitionAction, type RoutineDefinitionAction, type RoutineDefinitionReceipt } from 'hobkin/src/cli/routine-definition-contract.mjs'
import { isWorkflowTargetAction, matchesWorkflowTarget, type WorkflowTargetAction, type WorkflowTargetReceipt } from 'hobkin/src/cli/workflow-target-contract.mjs'
import { matchesActionWindow, type ActionWindowAction, type ActionWindowReceipt } from 'hobkin/src/cli/action-window-contract.mjs'
import { isBrowseReportsAction, matchesBrowseReports, type BrowseReportsAction, type BrowseReportsReceipt } from 'hobkin/src/cli/report-browse-contract.mjs'
import type { HomeGuide } from '#shared/protocol/ui-drive-home.ts'
import type { mountedFiles } from './file-window.ts'
import { matchesQuestionWindowReceipt, type QuestionWindowAction, type QuestionWindowReceipt } from 'hobkin/src/cli/question-window-contract.mjs'
import { matchesChatWindow, type ChatWindowAction, type ChatWindowReceipt } from 'hobkin/src/cli/chat-window-contract.mjs'
import { matchesHistoryWindow, type HistoryWindowAction } from 'hobkin/src/cli/history-window-contract.mjs'
import { isCollectionAction, type OpenCollectionAction } from '#shared/protocol/ui-drive-collection.ts'
import type { CollectionStep } from './collection-window.ts'
import { isUiDriveLayoutAction, isUiDriveLayoutView } from '#shared/protocol/ui-drive-layout.ts'
import type { mountedBrowserChrome, mountedCanvasToolbar, openMountedCanvas } from './canvas-window.ts'
import type { createMountedLayout } from './layout-window.ts'
import { isUiDriveLudicrousAction, isUiDriveLudicrousView, matchesLudicrousReceipt, type OpenLudicrousAction } from '#shared/protocol/ui-drive-ludicrous.ts'
import type { LudicrousLanding } from './ludicrous-window.ts'
import { isUiDriveScreen, type UiDriveAction, type UiDriveGesture, type UiDriveShellAction, type UiDriveView } from '#shared/protocol/ui-drive.ts'

import { isUiDriveReportAction, matchesReportReceipt, type OpenReportAction } from '#shared/protocol/ui-drive-report.ts'
import type { ReportLanding } from './report-window.ts'
import { isUiDriveSettingsAction, type LiveSettingsAction, type LiveSettingsReceipt } from '#shared/protocol/ui-drive-settings.ts'
import { isUiDriveWorkAction, isUiDriveWorkView, matchesWorkReceipt, workOverlay, type OpenWorkAction, type WorkOverlay } from '#shared/protocol/ui-drive-work.ts'
import type { WorkLanding } from './work-window.ts'
import { runSettingsDriveAction } from './settings-drive-binding.ts'
import { isLaunchHintKey } from 'hobkin/src/cli/launch-defaults-projection.mjs'
import { matchesSettingsReceipt } from '#shared/protocol/ui-drive-settings.ts'

type Screen = Extract<UiDriveAction, { kind: 'open' }>['screen']
export type Control = { key: string; owner: object; binding?: object; workflowId?: string; integrationTarget?: {id:string;screen:string}; role: string; label: string; disabled: boolean; gestures?: UiDriveGesture[]; selected?: boolean }
export type ShellLanding = (observed: UiDriveObservation) => boolean
/** A synchronous observation of the mounted window, not a prediction from its routing store. */
export interface UiDriveObservation {
  screen: string
  homeIdentity?: string
  /** Internal mounted route identity; never returned to the caller. */
  routeKey?: string
  owner: object | null
  visible: boolean
  focus: string | null
  overlay: string | null
  /** Internal identity only; the drive replaces it with an opaque selection token. */
  selection: string | null
  overlayStack?: UiDriveView['overlayStack']
  /** Private identity and redacted value of the actual mounted launch form. */
  launchHint?: {node: object; encoded: string}
  /** Private, independent proof of the sole currently exposed Work sheet. */
  reviewSeat?: object
  reviewIdentity?: string
  reviewPanel?: {kind:'finder'|'shortcuts'|'review-verdict';node:object;text:string}
  reviewShortcutFocusRestored?: boolean
  workSheet?: WorkOverlay
  workMenu?: string
  memoryMenu?: HTMLElement
  /** Private proof that no shell overlay owns the native canvas. */
  canvasWindowClear?: boolean
  selectedTab?: UiDriveView['selectedTab']
  /** Internal exact ID; ordinary projection uses its opaque selection token. */
  selectedEntity?: UiDriveView['selectedEntity']
  /** Private mounted-route evidence; disclosed only after the integration open predicate lands. */
  integrationRoute?: {id: string; screen: string}
  controlStates?: UiDriveView['controlStates']
  focusedControl?: UiDriveView['focusedControl']
  surface?: UiDriveView['surface']
  menu?: string
  menus?: UiDriveView['menus']
  trail?: {screen: string; about?: string}[]
  /** Only local component state, never projected. */
  filter?: string
  pointed?: string
  controls: Control[]
  /** A destination available via a named app navigation shortcut, rather than a rendered button. */
  shortcuts?: readonly Screen[]
}

interface WindowPort {
  openProof?(action:OpenProofAction, before:UiDriveObservation, mayAct:()=>boolean):ProofLanding|undefined
  driveNativeWindow?(action:NativeWindowAction, mayAct:()=>boolean): Promise<NativeWindowReceipt>
  canReload?():boolean
  reloadWindow?():void
  driveAlerts?(action:AlertWindowAction,mayAct:()=>boolean): Promise<AlertWindowReceipt>
  driveBackup?(action:BackupWindowAction,mayAct:()=>boolean):Promise<boolean>
  driveComputeRemove?(action:ComputeRemoveAction,mayAct:()=>boolean):Promise<boolean>
  driveAgentNew?(action:AgentNewAction,mayAct:()=>boolean):Promise<AgentNewReceipt|false>
  driveMcpWindow?(action:McpWindowAction,mayAct:()=>boolean):Promise<McpWindowReceipt|false>
  driveUpdate?(action:UpdateWindowAction,mayAct:()=>boolean): Promise<UpdateWindowReceipt>
  modelPicker?(action:ModelPickerAction,before:UiDriveObservation,mayAct:()=>boolean):((next:UiDriveObservation)=>ModelPickerReceipt|undefined)|undefined
  setupControls?(action:SetupControlsAction,before:UiDriveObservation,mayAct:()=>boolean):((next:UiDriveObservation)=>SetupControlsReceipt|undefined)|undefined
  setupMac?(action:SetupMacAction,before:UiDriveObservation,mayAct:()=>boolean):((next:UiDriveObservation)=>SetupMacReceipt|undefined)|undefined
  setupSignin?(action:SetupSigninAction,before:UiDriveObservation,mayAct:()=>boolean):((next:UiDriveObservation)=>SetupSigninReceipt|undefined|'pending'|'unavailable')|undefined
  setupSuggestions?(action:SetupSuggestionsAction,before:UiDriveObservation,mayAct:()=>boolean):((next:UiDriveObservation)=>SetupSuggestionsReceipt|undefined)|undefined
  setupProject?(action:SetupProjectAction,before:UiDriveObservation,mayAct:()=>boolean):ShellLanding|undefined
  routineExact?: ReturnType<typeof import('./routine-exact-window.ts').mountedRoutineExact>
  homeGuide?(surface: HomeGuide['surface'], before:UiDriveObservation): {value:HomeGuide;controls:Map<string,HTMLButtonElement>;owner:object} | undefined
  homeDraft?(): string
  homeControl?(owner: object, widget: string, id: string, destination: string): HTMLButtonElement | undefined
  readHome?(owner: object): UiDriveView['home']
  files?: ReturnType<typeof mountedFiles>
  observe(): UiDriveObservation
  currentScreen(): string
  currentRoute?(): string
  navigate(screen: Screen): void
  subscribeView(changed: () => void): () => void
  watchObservation?(changed: () => void): () => void
  driveQuestion?(action:QuestionWindowAction,before:UiDriveObservation,signal:AbortSignal):QuestionWindowReceipt | undefined
  prepareAutoresearch?(action:AutoresearchLaunch, mayAct:()=>boolean):Promise<((next:UiDriveObservation)=>AutoresearchLaunchReceipt|undefined)|'extension-unavailable'|'project-unavailable'|undefined>
  openChat?(action: ChatWindowAction, before:UiDriveObservation, mayAct:()=>boolean): ((next:UiDriveObservation)=>ChatWindowReceipt|'pending'|'unavailable') | undefined
  readAutoresearch?(id: string, resume: boolean): AutoresearchReceipt | undefined
  openHistory?(action: HistoryWindowAction, before: UiDriveObservation, mayAct: () => boolean): ((next: UiDriveObservation) => 'pending'|'landed'|'unavailable') | undefined
  openBriefing?(before:UiDriveObservation,mayAct:()=>boolean): ((next:UiDriveObservation)=>BriefingReceipt|'pending'|'unavailable')|undefined
  openRoutineWindow?(action:RoutineWindowAction,before:UiDriveObservation,mayAct:()=>boolean):((next:UiDriveObservation)=>RoutineWindowReceipt|'pending'|'unavailable')|undefined
  openRoutineDefinition?(action:RoutineDefinitionAction,before:UiDriveObservation,mayAct:()=>boolean):((next:UiDriveObservation)=>RoutineDefinitionReceipt|'pending'|'unavailable')|undefined
  workflowSpotlight?(before:UiDriveObservation,control:Control): {target:import('./workflow-target-window.ts').WorkflowSpotlightTarget;close():void}|undefined
  openWorkflowTarget?(action:WorkflowTargetAction,before:UiDriveObservation,mayAct:()=>boolean,spotlight?:{target:import('./workflow-target-window.ts').WorkflowSpotlightTarget;close():void}):((next:UiDriveObservation)=>WorkflowTargetReceipt|'pending'|'unavailable')|undefined
  openActions?(action:ActionWindowAction,before:UiDriveObservation,mayAct:()=>boolean): ((next:UiDriveObservation)=>ActionWindowReceipt|'pending'|'unavailable')|undefined
  openReportBrowse?(action:BrowseReportsAction,before:UiDriveObservation,mayAct:()=>boolean): ((next:UiDriveObservation)=>BrowseReportsReceipt|'pending'|'unavailable')|undefined
  openReport?(action: OpenReportAction, before: UiDriveObservation, mayAct: () => boolean): ReportLanding | undefined
  openCollection?(action: OpenCollectionAction, before: UiDriveObservation, mayAct: () => boolean): CollectionStep | undefined
  openTiers?(mayAct:()=>boolean): (()=>boolean) | undefined
  focusVoiceSettings?: typeof focusVoiceSettings
  voiceWindow?: ReturnType<typeof mountedVoiceWindow>
  browserChrome?(action: Extract<UiDriveAction,{kind:"browser-chrome"}>, before: UiDriveObservation, mayAct:()=>boolean): ReturnType<typeof mountedBrowserChrome>
  canvasToolbar?(action: Extract<UiDriveAction,{kind:"canvas-toolbar"}>, before: UiDriveObservation, mayAct:()=>boolean): ReturnType<typeof mountedCanvasToolbar>
  openCanvas?(id: string, before: UiDriveObservation, mayAct: () => boolean, pane?: 'conversation' | 'canvas'): ReturnType<typeof openMountedCanvas>
  openLayout?: ReturnType<typeof createMountedLayout>
  openGoalWindow?(action:OpenGoalWindowAction,before:UiDriveObservation,mayAct:()=>boolean):GoalWindowLanding|undefined
  openProjectWindow?(action: OpenProjectWindowAction,before:UiDriveObservation,mayAct:()=>boolean):ProjectWindowLanding|undefined
  skillsDrive?(action:SkillsDriveAction,mayAct:()=>boolean):Promise<SkillsDriveReceipt|undefined>
  extensionsDrive?(action:ExtensionsDriveAction,mayAct:()=>boolean):Promise<ExtensionsDriveReceipt|undefined>
  memoryDrive?(action:MemoryDriveAction,mayAct:()=>boolean,popup?:HTMLElement):Promise<MemoryDriveReceipt|undefined>
  memoryNowDrive?(action:MemoryNowDriveAction,mayAct:()=>boolean):Promise<MemoryNowDriveReceipt|undefined>
  reviewDetail?(action:ReviewDetailAction,mayAct:()=>boolean):Promise<ReviewDetailReceipt|undefined>
  reviewJourney?(action:ReviewJourneyAction,mayAct:()=>boolean):Promise<ReviewJourneyReceipt|undefined>
  shortcutSheet?(action:ShortcutSheetAction,mayAct:()=>boolean):Promise<{receipt:ShortcutSheetReceipt;focus:string}|undefined>
  reviewWorkspace?(action:ReviewWorkspaceAction,mayAct:()=>boolean):Promise<ReviewWorkspaceReceipt|undefined>|ReviewWorkspaceReceipt|undefined
  yoloChoices?: ReturnType<typeof mountedYoloChoices>
  openYolo?(action:OpenYoloAction,before:UiDriveObservation,mayAct:()=>boolean):ReturnType<typeof openMountedYolo>
  openWork?(action: OpenWorkAction, before: UiDriveObservation, mayAct: () => boolean): WorkLanding | undefined
  openLudicrous?(action: OpenLudicrousAction, before: UiDriveObservation, mayAct: () => boolean): LudicrousLanding | undefined
  explainLudicrousUnavailable?(action: OpenLudicrousAction, before: UiDriveObservation): string
  shell?(action: UiDriveShellAction, before: UiDriveObservation, control?: Control, target?: Control, mayAct?: () => boolean): ShellLanding | undefined
  invalidateReviewedControlRefs?(): void
  integrationControls?(action: Extract<UiDriveShellAction,{op:'integration-controls'|'integration-choose'}>, before:UiDriveObservation, current:()=>UiDriveObservation|undefined): Promise<{view:NonNullable<UiDriveView['integrationControls']>; navigation?:UiDriveView['integrationNavigation']}|undefined>
  integrationCapabilities?(id: string, observed: UiDriveObservation): UiDriveView['integrationCapabilities']
  applyPresentation?(action:PresentationAction, signal:AbortSignal):Promise<PresentationReceipt>
  ownPresentationOverlay?(owner:'stats'|'verbs'|'directions-editor',opening?:boolean):boolean
  applyLiveSettings?(action: LiveSettingsAction, signal: AbortSignal): Promise<LiveSettingsReceipt>
  takeover?(): number
  wait(): Promise<void>
  now?: () => number
}

export type UiDriveResult = { ok: true; view: UiDriveView } | { ok: false; error: { code: string; message: string } }
const fail = (code: string, message: string): UiDriveResult => ({ ok: false, error: { code, message } })
const sameControl = (a: Control, b: Control) =>
  a.owner === b.owner && a.binding === b.binding && a.workflowId === b.workflowId && a.integrationTarget?.id === b.integrationTarget?.id && a.integrationTarget?.screen === b.integrationTarget?.screen && a.key === b.key && a.disabled === b.disabled && a.role === b.role && a.label === b.label && a.selected === b.selected && a.gestures?.join() === b.gestures?.join()
const same = (a: UiDriveObservation, b: UiDriveObservation) =>
  a.owner === b.owner && a.screen === b.screen && a.homeIdentity === b.homeIdentity && a.routeKey === b.routeKey && a.visible === b.visible && a.focus === b.focus && a.overlay === b.overlay &&
  a.launchHint?.node === b.launchHint?.node && a.launchHint?.encoded === b.launchHint?.encoded &&
  a.surface === b.surface && a.menu === b.menu && a.filter === b.filter && a.pointed === b.pointed && a.selection === b.selection &&
  a.selectedEntity?.kind === b.selectedEntity?.kind && a.selectedEntity?.id === b.selectedEntity?.id && a.selectedTab === b.selectedTab && a.focusedControl === b.focusedControl &&
  a.integrationRoute?.id === b.integrationRoute?.id && a.integrationRoute?.screen === b.integrationRoute?.screen &&
  JSON.stringify(a.overlayStack) === JSON.stringify(b.overlayStack) && JSON.stringify(a.controlStates) === JSON.stringify(b.controlStates) &&
  a.controls.length === b.controls.length && a.controls.every((control, index) => sameControl(control, b.controls[index]!))

/** One drive per authenticated window epoch. Disposal revokes every ref and pending navigation. */
export function createUiDrive(port: WindowPort) {
  let reloadPending: {signal:AbortSignal;mayAct:()=>boolean}|undefined
  const epoch = crypto.randomUUID()
  let revision = 0
  let projectOfferRevision:number|undefined
  let yoloOfferRevision:number|undefined
  let selectionNumber = 0
  let selectionIdentity: string | null = null
  let previous: UiDriveObservation | undefined
  const currentRoute = port.currentRoute ?? port.currentScreen
  let route = currentRoute()
  let routeChanges = 0
  let disposed = false
  let busy = false
  let settingsController: AbortController | undefined
  let watchSettings: ((next: UiDriveObservation) => void) | undefined
  let watchReport: ((next: UiDriveObservation) => void) | undefined
  let interruption = 0
  let workLanding: WorkLanding | undefined
  let working = false
  let yoloNavigation=false
  let yoloLanding:ReturnType<typeof openMountedYolo>
  const ownsWorkSheet = (next: UiDriveObservation) => Boolean(workLanding?.expectedTryMenu && next.workMenu === workLanding.expectedTryMenu && next.overlayStack?.length === 1 && next.overlayStack[0] === 'menu' && !next.surface || workLanding?.expectedOverlay && next.workSheet === workLanding.expectedOverlay && next.overlayStack?.length === 1 && next.overlayStack[0] === next.workSheet && !next.surface)
  let reviewNavigation: {kind:'finder'|'shortcuts'|'review-verdict';owner:object;seat:object;identity:string;node?:object}|undefined
  const ownsReviewPanel=(next:UiDriveObservation)=>Boolean(reviewNavigation && next.owner===reviewNavigation.owner && next.reviewSeat===reviewNavigation.seat && next.reviewIdentity===reviewNavigation.identity && next.screen==='review' && next.overlay==='dialog' && next.overlayStack?.length===1 && next.overlayStack[0]===reviewNavigation.kind && next.reviewPanel?.kind===reviewNavigation.kind && (!reviewNavigation.node||next.reviewPanel.node===reviewNavigation.node) && !next.surface)
  let guideNavigation: HomeGuide['surface']|undefined
  let canvasNavigation = false
  let layoutNavigation = false
  let contextNavigation = false
  let ludicrousNavigation = false
  let ludicrousAllowsNewProject = false
  let collectionNavigation = false
  let agentChildNavigation = false
  const refs = new Map<string, Control>()
  const homeRefs = new Map<string, { owner: object; widget: string; id: string; title:string; label:string; destination:string; button:HTMLButtonElement; draft?:string;external?:string }>()
  const revoke = () => { revision++; refs.clear(); homeRefs.clear(); projectOfferRevision=undefined; yoloOfferRevision=undefined; port.yoloChoices?.clear() }
  let intent = port.takeover?.()
  let reviewedOffer = false
  const revokeReviewed = () => { reviewedOffer = false; port.invalidateReviewedControlRefs?.() }
  let memoryMenuNavigation: {owner:object;node:HTMLElement}|undefined
  const ownsMemoryMenu=(next:UiDriveObservation,node:HTMLElement,owner:object)=>next.screen==='memory'&&next.owner===owner&&next.memoryMenu===node&&next.overlay==='menu'&&next.overlayStack?.length===1&&next.overlayStack[0]==='menu'&&(!next.surface||next.surface==='context-menu'&&next.menu==='context')
  const capture = () => {
    const nextIntent = port.takeover?.()
    if (nextIntent !== intent) { revokeReviewed(); revoke(); intent = nextIntent }
    const next = port.observe()
    port.routineExact?.verify(next)
    routineOutcomeSlot.observeSeat(epoch,next.owner,next.visible && next.routeKey==='routines' && !next.overlay && !next.overlayStack?.length && !next.surface)
    if (!busy) port.openLayout?.verify(next)
    if (busy && reviewNavigation && !reviewNavigation.node && ownsReviewPanel(next)) reviewNavigation.node=next.reviewPanel!.node
    if (busy && (!next.visible || (memoryMenuNavigation ? !ownsMemoryMenu(next,memoryMenuNavigation.node,memoryMenuNavigation.owner) : reviewNavigation ? next.owner!==reviewNavigation.owner || next.reviewSeat!==reviewNavigation.seat || next.reviewIdentity!==reviewNavigation.identity || (Boolean(protectedView(next)||next.surface)&&!ownsReviewPanel(next)) : guideNavigation ? guideNavigation==='tour' ? Boolean(next.overlay && next.overlay!=='tour' || next.overlayStack?.some(layer=>layer!=='tour') || (next.overlayStack?.length ?? 0)>1) : Boolean(next.overlay||next.overlayStack?.length||next.surface) : canvasNavigation ? !next.canvasWindowClear || Boolean(next.surface) : (ludicrousNavigation || collectionNavigation || layoutNavigation) ? (ludicrousNavigation && ludicrousAllowsNewProject && !next.surface && next.overlayStack?.length === 1 && next.overlayStack[0] === 'detail-new-project' ? false : protectedView(next) || next.surface) : yoloNavigation ? (protectedView(next)||next.surface)&&!yoloLanding?.ownsDialog() : working ? (protectedView(next) || next.surface) && !ownsWorkSheet(next) : contextNavigation && next.surface === 'context-menu' && next.overlay === 'menu' && next.overlayStack?.[0] === 'menu' && next.overlayStack.slice(1).every(layer => layer === 'submenu') ? false : agentChildNavigation && next.overlay === 'dialog' && next.overlayStack?.length === 1 && next.overlayStack[0] === 'popover' ? false : (next.overlay && next.overlay !== 'spotlight' && next.overlay !== 'closing-spotlight') || next.overlayStack?.some(layer => layer !== 'spotlight' && layer !== 'closing-spotlight')))) interruption++
    if (previous && (previous.owner !== next.owner || previous.homeIdentity !== next.homeIdentity || previous.routeKey !== next.routeKey || previous.visible !== next.visible || previous.surface !== next.surface || previous.overlay !== next.overlay || JSON.stringify(previous.overlayStack) !== JSON.stringify(next.overlayStack))) revokeReviewed()
    if (previous && !same(previous, next)) revoke()
    if (next.selection !== selectionIdentity) {
      selectionIdentity = next.selection
      selectionNumber++
    }
    if (reviewedOffer && previous?.integrationRoute && (previous.integrationRoute.id !== next.integrationRoute?.id || previous.integrationRoute.screen !== next.integrationRoute?.screen)) revokeReviewed()
    previous = next
    watchSettings?.(next)
    watchReport?.(next)
    return next
  }
  const stopRoute = port.subscribeView(() => {
    const next = currentRoute()
    if (next !== route) { route = next; routeChanges++; revokeReviewed(); revoke(); port.routineExact?.reset(); if (next!=='routines') routineOutcomeSlot.revokeSeat(epoch); if (watchSettings || watchReport || port.routineExact?.hasReference() || port.openLayout?.hasReference()) capture() }
    else if (!disposed && (busy || (reviewedOffer || refs.size > 0 || homeRefs.size > 0 || projectOfferRevision!==undefined || yoloOfferRevision!==undefined) || port.routineExact?.hasReference() || port.openLayout?.hasReference() || routineOutcomeSlot.watching(epoch))) capture()
  })
  // Passive window changes matter while navigation is pending or refs have been entitled; other reads capture on demand.
  const stopObservation = port.watchObservation?.(() => { if (!disposed && (busy || (reviewedOffer || refs.size > 0 || homeRefs.size > 0 || projectOfferRevision!==undefined || yoloOfferRevision!==undefined) || port.routineExact?.hasReference() || port.openLayout?.hasReference() || routineOutcomeSlot.watching(epoch))) capture() })
  const dispose = () => {
    if (disposed) return
    disposed = true
    revokeReviewed()
    reloadPending=undefined
    routineOutcomeSlot.revokeSeat(epoch)
    settingsController?.abort()
    port.yoloChoices?.clear()
    refs.clear()
    homeRefs.clear()
    port.routineExact?.reset()
    stopRoute()
    stopObservation?.()
  }
  const protectedView = (observation: UiDriveObservation) => Boolean(observation.overlay || observation.overlayStack?.length)
  const viewOf = (observation: UiDriveObservation): UiDriveView => {
    const exposed = observation.visible && observation.owner !== null && !protectedView(observation)
    const selection = exposed && observation.selection !== null ? `${epoch}:selection:${selectionNumber}` : null
    const surface = observation.surface && (!observation.overlayStack?.length || (observation.overlayStack.length === 1 && observation.overlayStack[0] === observation.surface) || contextMenu(observation)) ? observation.surface : undefined
    return {
      screen: observation.screen, revision, visible: observation.visible, focus: observation.visible ? observation.focus : null,
      overlay: observation.overlay, selection,
      ...(observation.visible && observation.overlayStack ? {overlayStack: observation.overlayStack} : {}),
      ...(exposed && observation.selectedTab ? {selectedTab: observation.selectedTab} : {}),
      ...(exposed && selection && observation.selectedEntity ? {selectedEntity: {kind: observation.selectedEntity.kind, id: selection}} : {}),
      ...(exposed && observation.controlStates ? {controlStates: observation.controlStates} : {}),
      ...(exposed && observation.focusedControl ? {focusedControl: observation.focusedControl} : {}),
      ...(surface ? {surface} : {}), ...((surface === 'menu' || surface === 'context-menu') && observation.menu ? {menu: observation.menu} : {}),
    }
  }
  const contextMenu = (observation: UiDriveObservation) => observation.surface === 'context-menu' && observation.overlay === 'menu' && observation.overlayStack?.[0] === 'menu' && observation.overlayStack.slice(1).every(layer => layer === 'submenu')
  const canRead = (observation: UiDriveObservation) => observation.visible && observation.owner !== null && (!protectedView(observation) || contextMenu(observation) || (observation.surface === 'spotlight' && (!observation.overlayStack?.length || (observation.overlayStack.length === 1 && observation.overlayStack[0] === 'spotlight'))))
  const currentWindow = (observation: UiDriveObservation) => observation.visible && observation.owner !== null && observation.screen !== 'connect' && observation.screen === port.currentScreen() && observation.routeKey === currentRoute()
  const canIntegrate = (observation: UiDriveObservation) => currentWindow(observation) && !protectedView(observation) && !observation.surface
  const soleSpotlight = (observation: UiDriveObservation) => observation.overlay === 'spotlight' && observation.surface === 'spotlight' && observation.overlayStack?.length === 1 && observation.overlayStack[0] === 'spotlight'
  const canInspectIntegration = (observation: UiDriveObservation) => canIntegrate(observation) || (currentWindow(observation) && soleSpotlight(observation))
  const stale = () => fail('stale', 'The window or its view has changed.')
  const unavailable = () => fail('unavailable', 'The screen or navigation is not currently available.')
  const now = port.now ?? Date.now

  async function run(action: UiDriveAction, signal?: AbortSignal, wireReady?: () => boolean): Promise<UiDriveResult> {
    if (disposed || signal?.aborted) return stale()
    if (isCatalogRead(action)) return unavailable()
    if (busy) return fail('unavailable', 'A window navigation is already in progress.')
    reloadPending=undefined
    const before = capture()
    if (reviewedOffer && !(action.kind === 'shell' && (action.op === 'integration-controls' || action.op === 'integration-choose'))) revokeReviewed()
    if (action.kind === 'backup-window') {
      if (!port.driveBackup || !before.visible || before.surface || before.screen === 'connect' || !(currentWindow(before) || before.screen === 'settings' && before.overlay === 'dialog')) return unavailable()
      if (protectedView(before) && !(before.screen === 'settings' && before.overlay === 'dialog' && before.overlayStack?.length === 1)) return unavailable()
      const intentAt = port.takeover?.(), routeAt = routeChanges, deadline = now()+3500
      const mayAct = () => !disposed && !signal?.aborted && now()<deadline && intentAt===port.takeover?.() && routeChanges<=routeAt+(before.screen==='settings'?0:1) && (routeChanges===routeAt || currentRoute()==='settings') && (wireReady?.()??true)
      busy=true
      try {
        if (!await port.driveBackup(action,mayAct) || !mayAct()) return unavailable()
        const after=capture(), overlay=action.op==='open'?'dialog':null
        if (after.screen!=='settings' || !after.visible || after.surface || after.overlay!==overlay || (after.overlayStack?.length??0)!==(overlay?1:0)) return unavailable()
        const view={screen:'settings',revision,visible:true,focus:null,selection:null,overlay,backupWindow:{name:action.name,identity:action.identity,status:action.op==='open'?'awaiting-user':'cancelled'}}
        return matchesBackupWindow(action,view)?{ok:true,view}:unavailable()
      } catch { return unavailable() } finally { busy=false }
    }
    if (action.kind === 'compute-remove') {
      if (!port.driveComputeRemove || !currentWindow(before) || protectedView(before) || before.surface) return unavailable()
      const intentAt = port.takeover?.(), routeAt = routeChanges, deadline = now()+3500
      const mayAct = () => !disposed && !signal?.aborted && now()<deadline && intentAt===port.takeover?.() && routeChanges<=routeAt+(before.screen==='settings'?0:1) && (routeChanges===routeAt || currentRoute()==='settings') && (wireReady?.()??true)
      busy=true
      try {
        if (!await port.driveComputeRemove(action,mayAct) || !mayAct()) return unavailable()
        const after=capture()
        if (after.screen!=='settings' || !after.visible || after.surface || after.overlay!==null || (after.overlayStack?.length??0)!==0) return unavailable()
        const view={screen:'settings',revision,visible:true,focus:null,selection:null,overlay:null,computeRemove:{name:action.name,pairing:action.pairing,status:action.op==='open'?'awaiting-user':'cancelled'}}
        return matchesComputeRemove(action,view)?{ok:true,view}:unavailable()
      } catch { return unavailable() } finally { busy=false }
    }
    if (action.kind === 'agent-new-window') {
      if (!port.driveAgentNew || !currentWindow(before) || before.surface) return unavailable()
      if (action.op === 'open' && protectedView(before)) return unavailable()
      const intentAt = port.takeover?.(), routeAt = routeChanges, deadline = now()+3500
      const mayAct = () => !disposed && !signal?.aborted && now()<deadline && intentAt===port.takeover?.() && routeChanges===routeAt && (wireReady?.()??true)
      busy=true
      try {
        const receipt = await port.driveAgentNew(action,mayAct)
        if (!receipt || !mayAct()) return unavailable()
        const after=capture()
        const overlay = action.op === 'open' ? 'dialog' : null
        const overlayStack = action.op === 'open' ? ['dialog'] as const : [] as const
        if (!after.visible || after.surface || after.overlay!==overlay || (after.overlayStack?.length??0)!==overlayStack.length) return unavailable()
        const view={screen:after.screen,revision,visible:true,focus:null,selection:null,overlay,overlayStack:[...overlayStack],agentNewWindow:receipt}
        return matchesAgentNewWindow(action,view)?{ok:true,view}:unavailable()
      } catch { return unavailable() } finally { busy=false }
    }
    if (action.kind === 'mcp-window') {
      if (!port.driveMcpWindow || !currentWindow(before) || before.surface) return unavailable()
      const intentAt = port.takeover?.(), routeAt = routeChanges, deadline = now()+3500
      const mayAct = () => !disposed && !signal?.aborted && now()<deadline && intentAt===port.takeover?.() && routeChanges<=routeAt+(before.screen==='integrations'?0:1) && (routeChanges===routeAt || currentRoute()==='integrations') && (wireReady?.()??true)
      busy=true
      try {
        const receipt = await port.driveMcpWindow(action,mayAct)
        if (!receipt || !mayAct()) return unavailable()
        const after=capture()
        const expectDetail = action.op !== 'close'
        const overlay = expectDetail ? 'detail' : null
        const overlayStack = expectDetail ? ['detail'] as const : [] as const
        if (after.screen!=='integrations' || !after.visible || after.surface || after.overlay!==overlay || (after.overlayStack?.length??0)!==overlayStack.length) return unavailable()
        const view={screen:'integrations',revision,visible:true,focus:null,selection:null,overlay,overlayStack:[...overlayStack],mcpWindow:receipt}
        return matchesMcpWindow(action,view)?{ok:true,view}:unavailable()
      } catch { return unavailable() } finally { busy=false }
    }
    if(action.kind==='native-window'||action.kind==='alerts'||action.kind==='update-window'){
      const intentAt=port.takeover?.(),deadline=now()+4000
      // Hiding/minimizing the app itself can blur it; the wire seat must remain connected even then.
      const localReady=()=>!disposed&&!signal?.aborted&&now()<deadline&&(action.kind==='native-window'&&action.op!=='reload'||intentAt===port.takeover?.())
      const mayAct=()=>localReady()&&(wireReady?.()??true)
      const navigation=action.kind==='alerts'&&['open','respond'].includes(action.op)||action.kind==='update-window'&&['open','later'].includes(action.op)
      const questionOpen=action.kind==='alerts'&&action.op==='open'&&before.visible&&['question','dialog'].includes(before.overlay??'')&&before.overlayStack?.length===1&&before.overlayStack[0]==='question'
      if(navigation&&(!questionOpen&&(!currentWindow(before)||protectedView(before))||before.surface))return unavailable()
      const base=()=>({revision,focus:null,overlay:null,selection:null})
      busy=true
      try{
        if(!mayAct())return stale()
        if(action.kind==='native-window'&&port.driveNativeWindow){
          const nativeWindow=await port.driveNativeWindow(action,mayAct)
          const view={...base(),screen:'native-window',visible:nativeWindow.state.visible,nativeWindow}
          if(!mayAct())return stale()
          if(!matchesNativeWindow(action,view))return unavailable()
          if(nativeWindow.effect==='reload-requested'){
            if(action.op!=='reload'||!signal||!wireReady||!port.canReload?.()||!port.reloadWindow)return unavailable()
            reloadPending={signal,mayAct:localReady}
          }
          return {ok:true,view}
        }
        if(action.kind==='alerts'&&port.driveAlerts){
          const alerts=await port.driveAlerts(action,mayAct)
          const view={...base(),screen:'alerts',visible:['status','list'].includes(action.op)?before.visible:true,alerts}
          if(!mayAct())return stale()
          return isAlertWindowView(view)&&matchesAlertWindowReceipt(action,alerts)?{ok:true,view}:unavailable()
        }
        if(action.kind==='update-window'&&port.driveUpdate){
          const update=await port.driveUpdate(action,mayAct)
          const view={...base(),screen:'update',visible:['status','check','restart'].includes(action.op)?before.visible:true,update}
          if(!mayAct())return stale()
          return isUpdateWindowView(view)&&matchesUpdateWindowReceipt(action,update)?{ok:true,view}:unavailable()
        }
        return unavailable()
      }catch{return mayAct()?unavailable():stale()}finally{busy=false}
    }
    if (action.kind === 'shell' && action.op === 'open-target' && action.target === 'agent' && action.detail) {
      if (!currentWindow(before) || protectedView(before) || before.surface) return unavailable()
      busy = true
      agentChildNavigation = action.detail.kind === 'child'
      const routeAt = routeChanges, intentAt = port.takeover?.(), safeAt = interruption, deadline = now() + 2500
      try {
        const landed = port.shell?.(action, before)
        if (!landed) return unavailable()
        const expectedRoute = currentRoute()
        const mayAct = () => !disposed && !signal?.aborted && intentAt === port.takeover?.() && routeChanges <= routeAt + 1 && currentRoute() === expectedRoute && interruption === safeAt && (wireReady?.() ?? true)
        do {
          const after = capture()
          if (!mayAct() || !after.visible || after.surface) return unavailable()
          if (landed(after)) {
            if (!mayAct()) return stale()
            const child = action.detail.kind === 'child'
            if (child ? after.overlay !== 'dialog' || after.overlayStack?.length !== 1 || after.overlayStack[0] !== 'popover' : protectedView(after)) return unavailable()
            const experiment = isAutoresearchDetail(action.detail)
            const autoresearch = experiment ? port.readAutoresearch?.(action.id.slice(8), action.detail.kind === 'autoresearch-resume') : undefined
            if (experiment && !matchesAutoresearchReceipt(action, autoresearch)) return unavailable()
            return { ok:true, view:{screen:after.screen,revision,visible:true,focus:null,overlay:child?'dialog':null,selection:null,overlayStack:child?['popover']:[],agentDetail:{owner:action.id,...action.detail},...(autoresearch ? { autoresearch } : {})} }
          }
          await port.wait()
        } while (now() < deadline)
        return unavailable()
      } finally { agentChildNavigation = busy = false }
    }
    if (action.kind === 'tiers-window') {
      if (!currentWindow(before) || protectedView(before) || before.surface || !port.openTiers) return unavailable()
      busy = true
      const routeAt=routeChanges,intent=port.takeover?.(),deadline=now()+2500
      const mayAct=()=>!disposed&&!signal?.aborted&&now()<deadline&&routeChanges===routeAt&&intent===port.takeover?.()&&(wireReady?.()??true)
      try {
        const opened=port.openTiers(mayAct)
        if (!opened) return unavailable()
        do {
          if (!mayAct()) return stale()
          const after=capture()
          if (opened() && after.visible && after.overlay==='dialog' && after.overlayStack?.length===1 && after.overlayStack[0]==='dialog') return {ok:true,view:{screen:'tiers',revision,visible:true,focus:null,overlay:'dialog',selection:null,overlayStack:['dialog']}}
          await port.wait()
        } while(now()<deadline)
        return unavailable()
      } finally { busy=false }
    }
    if (action.kind === 'voice-settings-focus') {
      if (!currentWindow(before) || protectedView(before) || before.surface || !port.focusVoiceSettings) return unavailable()
      busy = true
      const routeAt = routeChanges, intent = port.takeover?.(), controller = settingsController = new AbortController()
      const abort = () => controller.abort()
      signal?.addEventListener('abort', abort, {once: true})
      watchSettings = next => {
        const validRoute = before.screen === 'settings'
          ? routeChanges === routeAt && next.owner === before.owner && currentRoute() === before.routeKey
          : routeChanges <= routeAt + 1 && (currentRoute() === before.routeKey || port.currentScreen() === 'settings')
        if (disposed || signal?.aborted || !(wireReady?.() ?? true) || intent !== port.takeover?.() || !next.visible || protectedView(next) || next.surface || !validRoute) controller.abort()
      }
      try {
        if (!(wireReady?.() ?? true)) return stale()
        const voiceSettingsFocus = await port.focusVoiceSettings(action, controller.signal)
        const after = capture()
        if (controller.signal.aborted || intent !== port.takeover?.() || !(wireReady?.() ?? true) || voiceSettingsFocus.status !== 'handoff' || after.screen !== 'settings' || !currentWindow(after) || protectedView(after) || after.surface) return unavailable()
        return {ok:true,view:{screen:'settings',revision,visible:true,focus:null,overlay:null,selection:null,voiceSettingsFocus}}
      } finally {
        signal?.removeEventListener('abort', abort)
        settingsController = undefined
        watchSettings = undefined
        busy = false
      }
    }
    if (action.kind === 'voice-window') {
      if (!currentWindow(before) || !port.voiceWindow || before.surface || before.overlay && before.overlay !== 'voice' || before.overlayStack?.some(layer => layer !== 'voice')) return unavailable()
      const intent = port.takeover?.(), route = currentRoute(), routeAt = routeChanges
      const mayAct = () => {
        if (disposed || signal?.aborted || !(wireReady?.() ?? true) || port.takeover?.() !== intent || currentRoute() !== route || routeChanges !== routeAt) return false
        const next = port.observe()
        const exiting = action.op === 'end' && next.overlay === 'dialog' && next.overlayStack?.length === 1 && next.overlayStack[0] === 'voice'
        return next.visible && next.owner === before.owner && !next.surface && (!next.overlay || next.overlay === 'voice' || exiting) && !next.overlayStack?.some(layer => layer !== 'voice')
      }
      busy = true
      try {
        const voice = await port.voiceWindow(action, mayAct, port.wait)
        if (!voice || !mayAct()) return unavailable()
        capture()
        return {ok:true,view:{screen:before.screen,revision,visible:true,focus:null,overlay:voice.phase==='closed'?null:'voice',selection:null,voice}}
      } finally {busy = false}
    }
    if (action.kind === 'browser-chrome') {
      if (!currentWindow(before)||!port.browserChrome||!before.canvasWindowClear||before.surface) return unavailable()
      const intent=port.takeover?.(), route=currentRoute()
      const current = () => !disposed && !signal?.aborted && (wireReady?.() ?? true) && port.takeover?.() === intent && route === currentRoute()
      const ready = () => {
        if (!current()) return false
        const after = port.observe()
        return current() && after.visible && after.owner === before.owner && after.routeKey === before.routeKey && Boolean(after.canvasWindowClear) && !after.surface && !after.overlayStack?.length && (!after.overlay || after.overlay === 'native-browser')
      }
      const result=port.browserChrome(action,before,ready)
      if(result==='stale')return stale()
      if(result==='unavailable')return unavailable()
      if (!ready()) return stale()
      return {ok:true,view:{screen:action.owner==='main'?'canvas':'agent',revision,visible:true,focus:null,overlay:null,selection:action.owner,browserChrome:result}}
    }
    if (action.kind === 'canvas-toolbar') {
      if (!currentWindow(before)||!port.canvasToolbar||!before.canvasWindowClear||before.surface) return unavailable()
      const intent=port.takeover?.(), route=currentRoute()
      const current = () => !disposed && !signal?.aborted && (wireReady?.() ?? true) && port.takeover?.() === intent && route === currentRoute()
      const ready = () => {
        if (!current()) return false
        const after = port.observe()
        return current() && after.visible && after.owner === before.owner && after.routeKey === before.routeKey && Boolean(after.canvasWindowClear) && !after.surface && !after.overlayStack?.length && (!after.overlay || after.overlay === 'native-browser')
      }
      const result=port.canvasToolbar(action,before,ready)
      if(result==='stale')return stale()
      if(result==='unavailable')return unavailable()
      return {ok:true,view:{screen:action.owner==='main'?'canvas':'agent',revision,visible:true,focus:null,overlay:null,selection:action.owner,canvasToolbar:result}}
    }
    if (action.kind==='model-picker-window') {
      if(!isModelPickerAction(action)||!port.modelPicker||!before.visible||before.surface)return unavailable()
      const routeAt=routeChanges,intentAt=port.takeover?.(),deadline=now()+3500
      const mayAct=()=>!disposed&&!signal?.aborted&&(wireReady?.()??true)&&routeChanges===routeAt&&port.takeover?.()===intentAt&&now()<deadline
      busy=true
      try {
        revoke()
        const landing=port.modelPicker(action,before,mayAct)
        if(!landing)return unavailable()
        do {
          const next=capture()
          if(!mayAct()||!next.visible||next.surface)return stale()
          const result=landing(next)
          if(result&&mayAct()) {
            const overlay=result.effect==='discarded'?null:'dialog'
            const view:UiDriveView={screen:'tiers',revision,visible:true,focus:null,overlay,selection:null,overlayStack:overlay?['dialog']:[],modelPicker:result}
            return matchesModelPickerView(action,view)?{ok:true,view}:unavailable()
          }
          await port.wait()
        }while(now()<deadline)
        return fail('timeout','The requested picker control did not settle; nothing was retried.')
      }finally{busy=false}
    }
    if (action.kind==='setup-controls-window') {
      if(!isSetupControlsAction(action)||!port.setupControls||!before.visible||before.surface)return unavailable()
      const routeAt=routeChanges,intentAt=port.takeover?.(),deadline=now()+3500
      const mayAct=()=>!disposed&&!signal?.aborted&&(wireReady?.()??true)&&routeChanges===routeAt&&port.takeover?.()===intentAt&&now()<deadline
      busy=true
      try {
        revoke()
        const landing=port.setupControls(action,before,mayAct)
        if(!landing)return unavailable()
        do {
          const next=capture()
          if(!mayAct()||!next.visible||next.surface)return stale()
          const result=landing(next)
          if(result&&mayAct()) {
            const overlay = next.overlay==='setup' ? 'setup' : null
            const view:UiDriveView={screen:'setup',revision,visible:true,focus:null,overlay,selection:null,overlayStack:overlay?['setup']:[],setupControls:result}
            return matchesSetupControlsView(action,view)?{ok:true,view}:unavailable()
          }
          await port.wait()
        }while(now()<deadline)
        return fail('timeout','The requested setup control did not settle; nothing was retried.')
      }finally{busy=false}
    }
    if (action.kind==='setup-mac-window') {
      if(!isSetupMacAction(action)||!port.setupMac||!before.visible||before.surface)return unavailable()
      const routeAt=routeChanges,intentAt=port.takeover?.(),deadline=now()+3500
      const mayAct=()=>!disposed&&!signal?.aborted&&(wireReady?.()??true)&&routeChanges===routeAt&&port.takeover?.()===intentAt&&now()<deadline
      busy=true
      try {
        revoke()
        const landing=port.setupMac(action,before,mayAct)
        if(!landing)return unavailable()
        do {
          const next=capture()
          if(!mayAct()||!next.visible||next.surface)return stale()
          const result=landing(next)
          if(result&&mayAct()) {
            const overlay = 'setup' as const
            const view:UiDriveView={screen:'setup',revision,visible:true,focus:null,overlay,selection:null,overlayStack:overlay?['setup']:[],setupMac:result}
            return matchesSetupMacView(action,view)?{ok:true,view}:unavailable()
          }
          await port.wait()
        }while(now()<deadline)
        return fail('timeout','The requested setup control did not settle; nothing was retried.')
      }finally{busy=false}
    }
    if (action.kind==='setup-signin-window') {
      if(!isSetupSigninAction(action)||!port.setupSignin||!before.visible||before.surface)return unavailable()
      const routeAt=routeChanges,intentAt=port.takeover?.(),deadline=now()+3500
      const mayAct=()=>!disposed&&!signal?.aborted&&(wireReady?.()??true)&&routeChanges===routeAt&&port.takeover?.()===intentAt&&now()<deadline
      busy=true
      try {
        revoke()
        const landing=port.setupSignin(action,before,mayAct)
        if(!landing)return unavailable()
        do {
          const next=capture()
          if(!mayAct()||!next.visible||next.surface)return stale()
          const result=landing(next)
          if(result==='unavailable')return unavailable()
          if(result&&result!=='pending'&&mayAct()) {
            const overlay = ['connect','controls','focus'].includes(action.op) && next.overlay==='setup' ? 'setup' : null
            const view:UiDriveView={screen:'connect',revision,visible:true,focus:null,overlay,selection:null,overlayStack:overlay?['setup']:[],setupSignin:result}
            return matchesSetupSigninView(action,view)?{ok:true,view}:unavailable()
          }
          await port.wait()
        }while(now()<deadline)
        return fail('timeout','The requested setup control did not settle; nothing was retried.')
      }finally{busy=false}
    }
    if (action.kind==='setup-suggestions-window') {
      if(!isSetupSuggestionsAction(action)||!port.setupSuggestions||!before.visible||before.surface)return unavailable()
      const routeAt=routeChanges,intentAt=port.takeover?.(),deadline=now()+3500
      const mayAct=()=>!disposed&&!signal?.aborted&&(wireReady?.()??true)&&routeChanges===routeAt&&port.takeover?.()===intentAt&&now()<deadline
      busy=true
      try {
        revoke()
        const landing=port.setupSuggestions(action,before,mayAct)
        if(!landing)return unavailable()
        do {
          const next=capture()
          if(!mayAct()||!next.visible||next.surface)return stale()
          const result=landing(next)
          if(result&&mayAct()) {
            const overlay = 'setup' as const
            const view:UiDriveView={screen:'setup',revision,visible:true,focus:null,overlay,selection:null,overlayStack:overlay?['setup']:[],setupSuggestions:result}
            return matchesSetupSuggestionsView(action,view)?{ok:true,view}:unavailable()
          }
          await port.wait()
        }while(now()<deadline)
        return fail('timeout','The requested setup control did not settle; nothing was retried.')
      }finally{busy=false}
    }
    if (action.kind==='setup-project-window') {
      if (!isSetupProjectAction(action)||!port.setupProject||!before.visible||before.overlay!=='setup'||before.overlayStack?.length!==1||before.overlayStack[0]!=='setup'||before.surface) return unavailable()
      const routeAt=routeChanges,intentAt=port.takeover?.(),deadline=now()+2500
      const mayAct=()=>!disposed&&!signal?.aborted&&(wireReady?.()??true)&&routeChanges===routeAt&&port.takeover?.()===intentAt&&now()<deadline
      busy=true
      try {
        revoke()
        const landing=port.setupProject(action,before,mayAct)
        if(!landing)return unavailable()
        do {
          const next=capture()
          if(!mayAct()||!next.visible||next.overlay!=='setup'||next.overlayStack?.length!==1||next.overlayStack[0]!=='setup'||next.surface)return stale()
          if(landing(next)&&mayAct()) {
            const view:SetupProjectView={screen:'setup',revision,visible:true,focus:null,overlay:'setup',selection:null,overlayStack:['setup'],setupProject:action}
            return isSetupProjectView(view)?{ok:true,view}:unavailable()
          }
          await port.wait()
        }while(now()<deadline)
        return fail('timeout','The requested local setup control did not settle; nothing was retried.')
      }finally{busy=false}
    }
    if (action.kind==='home-guide') {
      if (!before.visible || !port.homeGuide || before.surface) return unavailable()
      const guide=port.homeGuide(action.surface,before)
      if (!guide) return unavailable()
      const receipt=(next:UiDriveObservation,value:HomeGuide):UiDriveResult=>({ok:true,view:{screen:next.screen,revision,visible:true,focus:next.focus,overlay:next.overlay,selection:null,homeGuide:value}})
      if(action.op==='show') return receipt(before,guide.value)
      const button=guide.controls.get(action.op)
      if(!button || wireReady && !wireReady()) return unavailable()
      const routeAt=routeChanges,intentAt=port.takeover?.(),safeAt=interruption,deadline=now()+2500
      guideNavigation=action.surface
      busy=true
      try {
        revoke()
        button.click()
        do {
          const next=capture()
          if(disposed||signal?.aborted||wireReady&&!wireReady()||intentAt!==port.takeover?.()||interruption!==safeAt||routeChanges>routeAt+1||!next.visible) return stale()
          if (action.surface==='tour' && next.overlay && next.overlay!=='tour' || action.surface==='tip' && protectedView(next)) return stale()
          const fresh=port.homeGuide(action.surface,next)
          if(fresh){
            const moved=guide.owner===fresh.owner && fresh.value.at!==guide.value.at
            if (action.op==='open' && fresh.value.status==='available' || action.op==='next' && moved && fresh.value.at!>guide.value.at! || action.op==='back' && moved && fresh.value.at!<guide.value.at!) return receipt(next,fresh.value)
            if ((action.op==='skip'||action.op==='done'||action.op==='close') && fresh.value.status!=='available') return receipt(next,{...fresh.value,status:'closed'})
          }
          await port.wait()
        }while(now()<deadline)
        return unavailable()
      }finally{busy=false;guideNavigation=undefined}
    }
    if (action.kind === 'home-show') {
      if (!currentWindow(before) || protectedView(before) || before.surface || before.screen !== 'home' || !before.owner) return unavailable()
      const home = port.readHome?.(before.owner)
      if (!home) return unavailable()
      if (port.homeControl) {
        homeRefs.clear()
        const owner = before.owner
        const projected = {...home, sections:home.sections.map(section=>({...section, entries:section.entries.map(entry=>({...entry,actions:entry.actions.map(offered=>{
          const {destination, label} = offered
          if (!(destination === 'external:human' && port.files || destination === 'draft:unsent' || destination === 'local-select' || destination === 'local-dismiss' || /^(report|routine|action|agent|project|proof|screen|review|local-prev|local-next):[A-Za-z0-9._:/-]+$/.test(destination))) return {...offered,availability:destination==='human'||destination==='external:human'?'human-only' as const:'unsupported' as const}
          const button = port.homeControl?.(owner, section.id, entry.id, destination)
          if (!button || (destination==='external:human' && !before.controls.some(control=>control.owner===button && control.role==='native-link' && control.key===`web:${button.dataset.uiHomeExternal}`))) return {...offered,availability:destination==='external:human'?'human-only' as const:'not-visible' as const}
          const ref = `${epoch}:home:${revision}:${crypto.randomUUID()}`
          homeRefs.set(ref,{owner,widget:section.id,id:entry.id,title:entry.title,label,destination,button,draft:button.dataset.uiHomeDraft,external:button.dataset.uiHomeExternal})
          return {...offered,ref,availability:'offered' as const}
        })}))}))}
        return {ok:true,view:{screen:'home',revision,visible:true,focus:before.focus,overlay:null,selection:null,home:projected}}
      }
      return {ok:true,view:{screen:'home',revision,visible:true,focus:before.focus,overlay:null,selection:null,home}}
    }
    if (action.kind === 'home-choose') {
      const entitlement = homeRefs.get(action.ref)
      if (!entitlement || !currentWindow(before) || protectedView(before) || before.surface || before.screen !== 'home' || before.owner !== entitlement.owner) return stale()
      const {owner,widget,id,title,label,destination,button,draft,external} = entitlement
      const home = port.readHome?.(owner)
      const entry = home?.sections.find(s=>s.id===widget)?.entries.find(e=>e.id===id)
      if (!entry || entry.title !== title || !entry.actions.some(a=>a.destination===destination && a.label===label) || button !== port.homeControl?.(owner,widget,id,destination) || draft!==button.dataset.uiHomeDraft || external!==button.dataset.uiHomeExternal || wireReady && !wireReady()) return stale()
      if (destination==='external:human') {
        if (!port.files || !external) return unavailable()
        busy=true
        const routeAt=routeChanges,intentAt=port.takeover?.(),deadline=now()+3500
        const mayAct=()=>!disposed&&!signal?.aborted&&now()<deadline&&routeChanges===routeAt&&intentAt===port.takeover?.()&&(wireReady?.()??true)
        try {
          revoke()
          const landed=port.files.open(before,null,action.ref,{key:`web:${external}`,owner:button,role:'native-link',label:'Open',disabled:false},mayAct)
          if(!landed)return unavailable()
          do {
            const next=capture()
            if(!mayAct())return stale()
            const receipt=landed(next)
            if(receipt==='unavailable')return unavailable()
            if(receipt!=='pending'&&'link' in receipt&&receipt.link.kind==='web'&&receipt.link.status==='handoff'&&receipt.link.ref===action.ref&&next.screen==='home'&&next.overlay==='dialog'&&next.overlayStack?.length===1&&next.overlayStack[0]==='dialog') return {ok:true,view:{screen:'home',revision,visible:true,focus:next.focus,overlay:'dialog',selection:null,homeChoice:{ref:action.ref,id,destination}}}
            await port.wait()
          }while(now()<deadline)
          return unavailable()
        } finally {busy=false}
      }
      busy=true
      const routeAt=routeChanges, safeAt=interruption, intentAt=port.takeover?.(), deadline=now()+2500
      const draftBefore = port.homeDraft?.()
      const expectedDraft=typeof draftBefore==='string' && draft ? (draftBefore.trim() ? `${draftBefore.trimEnd()}\n\n${draft}` : draft) : undefined
      if(destination==='draft:unsent' && expectedDraft===undefined){busy=false;return unavailable()}
      const [kind,...parts]=destination.split(':')
      const target=parts.join(':')
      try {
        revoke()
        button.click()
        do {
          const next=capture()
          if (disposed || signal?.aborted || wireReady && !wireReady() || intentAt!==port.takeover?.() || interruption!==safeAt || routeChanges>routeAt+1) return stale()
          if (!currentWindow(next) || protectedView(next) || next.surface) { await port.wait(); continue }
          const sameHome=next.screen==='home' && next.owner===owner
          const landed = destination==='draft:unsent' ? sameHome && port.homeDraft?.()===expectedDraft : (kind==='local-prev'||kind==='local-next') ? sameHome && port.readHome?.(owner)?.selectedCard===target : destination==='local-select' ? sameHome && button.getAttribute('aria-pressed')==='true' : destination==='local-dismiss' ? sameHome && !port.readHome?.(owner)?.sections.find(s=>s.id===widget)?.entries.some(e=>e.id===id) : kind==='screen' ? next.screen===target : next.selectedEntity?.kind===kind && next.selectedEntity.id===target
          if (landed) return {ok:true,view:{screen:next.screen,revision,visible:true,focus:next.focus,overlay:null,selection:null,homeChoice:{ref:action.ref,destination,id}}}
          await port.wait()
        } while(now()<deadline)
        return unavailable()
      } finally {busy=false}
    }
    if (action.kind === 'shell' && action.op === 'open-target' && action.target === 'canvas') {
      if (!currentWindow(before) || !before.canvasWindowClear || before.surface || !port.openCanvas) return unavailable()
      busy = canvasNavigation = true
      const routeAt = routeChanges, intentAt = port.takeover?.(), safeAt = interruption, deadline = now() + 2500
      const mayAct = () => !disposed && !signal?.aborted && now() < deadline && intentAt === port.takeover?.() && interruption === safeAt && routeChanges <= routeAt + 1 && (wireReady?.() ?? true)
      try {
        const landed = port.openCanvas(action.id, before, mayAct, action.pane)
        if (!landed) return unavailable()
        const expectedRoute = currentRoute()
        do {
          const after = capture()
          if (!mayAct() || expectedRoute !== currentRoute()) return stale()
          const status = landed(after)
          if (!mayAct() || status === 'unavailable') return unavailable()
          if (status === 'selected') return {ok:true, view:{screen:action.id === 'main' ? 'canvas' : 'agent',revision,visible:true,focus:action.pane === 'conversation' ? action.id === 'main' ? 'chat' : 'agent-chat' : 'canvas',overlay:null,selection:action.id,overlayStack:[],selectedEntity:{kind:'canvas',id:action.id}}}
          await port.wait()
        } while (now() < deadline)
        return fail('timeout', 'The requested canvas was not observed in time.')
      } finally { busy = canvasNavigation = false }
    }
    if (action.kind === 'question-window') {
      if (!port.driveQuestion || !currentWindow(before) || before.surface || (wireReady && !wireReady())) return unavailable()
      const allowed = (v:UiDriveObservation) => currentWindow(v) && v.owner===before.owner && !v.surface &&
        ((!v.overlay && !v.overlayStack?.length) || (v.overlay==='dialog' && v.overlayStack?.length===1 && v.overlayStack[0]==='question'))
      if (!allowed(before)) return unavailable()
      busy=true
      try {
        const result=port.driveQuestion(action,before,signal ?? new AbortController().signal)
        const after=capture()
        if (disposed || signal?.aborted || wireReady && !wireReady() || !allowed(after)) return stale()
        if (!result || !matchesQuestionWindowReceipt(action,result)) return unavailable()
        const overlay = ['waiting','answered','deferred'].includes(result.state) ? null : 'question'
        if (overlay==='question' ? after.overlayStack?.[0]!=='question' : !!after.overlay) return unavailable()
        return {ok:true,view:{screen:'questions',revision,visible:true,focus:null,overlay,selection:null,question:result}}
      } finally {busy=false}
    }
    if(action.kind==='autoresearch-launch') {
      if(!port.prepareAutoresearch || !canIntegrate(before)) return unavailable()
      busy=true
      const routeAt=routeChanges, intentAt=port.takeover?.(), deadline=now()+4000
      const mayAct=()=>!disposed&&!signal?.aborted&&(wireReady?.()??true)&&now()<deadline&&routeChanges===routeAt&&intentAt===port.takeover?.()
      try {
        const landing=await port.prepareAutoresearch(action,mayAct)
        if(!mayAct())return stale()
        if(landing==='extension-unavailable'||landing==='project-unavailable') return fail(`autoresearch-${landing}`,landing)
        if(!landing)return unavailable()
        do {
          if(!mayAct())return stale()
          const after=capture(), prepared=landing(after)
          if(prepared && mayAct() && after.overlay==='dialog') return {ok:true,view:{screen:'autoresearch-launch',revision,visible:true,focus:null,overlay:'dialog',selection:null,autoresearchLaunch:prepared}}
          await port.wait()
        }while(now()<deadline)
        return fail('timeout','The native Start form was not observed. Nothing started.')
      }finally{busy=false}
    }
    if(action.kind==='chat-window') {
      if(!port.openChat||!currentWindow(before))return unavailable()
      busy=true
      const routeAt=routeChanges, intentAt=port.takeover?.(), deadline=now()+2500
      const mayAct=()=>!disposed&&!signal?.aborted&&(wireReady?.()??true)&&now()<deadline&&routeChanges===routeAt&&intentAt===port.takeover?.()
      try {
        const landing=port.openChat(action,before,mayAct)
        if(!landing)return unavailable()
        do {
          if(!mayAct())return stale()
          const result=landing(capture())
          if(!mayAct())return stale()
          if(result==='unavailable')return unavailable()
          if(result!=='pending'){
            const view:UiDriveView={screen:'chat',revision,visible:true,focus:null,overlay:result.state.editor?'dialog':result.state.slashVisible?'menu':null,selection:null,chat:result}
            return matchesChatWindow(action,view)?{ok:true,view}:unavailable()
          }
          await port.wait()
        }while(now()<deadline)
        return fail('timeout','The requested composer state was not observed in time.')
      }finally{busy=false}
    }
    if (action.kind === 'history-window') {
      if (!port.openHistory || !currentWindow(before)) return unavailable()
      busy = true
      const routeAt = routeChanges, intentAt = port.takeover?.(), deadline = now() + 2500
      const mayAct = () => !disposed && !signal?.aborted && (wireReady?.() ?? true) && now() < deadline && routeChanges === routeAt && intentAt === port.takeover?.()
      try {
        const landing = port.openHistory(action, before, mayAct)
        if (!landing) return unavailable()
        do {
          if (!mayAct()) return stale()
          const next = capture()
          const status = landing(next)
          if (!mayAct()) return stale()
          if (status === 'unavailable') return unavailable()
          if (status === 'landed') {
            const view: UiDriveView = {screen:'history',revision,visible:true,focus:null,overlay:'veil',selection:null,overlayStack:['veil'],history:{id: action.op === 'open' ? action.id : null}}
            return matchesHistoryWindow(action, view) ? {ok:true,view} : unavailable()
          }
          await port.wait()
        } while (now() < deadline)
        return fail('timeout', 'The requested history view was not observed in time.')
      } finally { busy = false }
    }
    if (action.kind === 'routine-exact') {
      if(!isRoutineExactAction(action)||!canIntegrate(before)||before.routeKey!=='routines'||!port.routineExact)return unavailable()
      busy=true
      const routeAt=routeChanges, intentAt=port.takeover?.(), deadline=now()+2500
      let covered=false
      const track=(next:UiDriveObservation)=>{if(!canIntegrate(next)||next.owner!==before.owner||next.routeKey!=='routines')covered=true}
      watchReport=track
      const mayAct=()=>!disposed&&!signal?.aborted&&(wireReady?.()??true)&&!covered&&now()<deadline&&routeAt===routeChanges&&intentAt===port.takeover?.()
      try {
        const landing=port.routineExact.open(action,before,mayAct)
        if(!landing)return unavailable()
        do {
          if(!mayAct())return stale()
          const status=landing(capture())
          if(!mayAct()||status==='unavailable')return unavailable()
          if(status!=='pending'){
            capture()
            if(!mayAct())return stale()
            const view:UiDriveView={screen:'routines',revision,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],routineExact:status}
            return matchesRoutineExact(action,view)?{ok:true,view}:unavailable()
          }
          await port.wait()
        }while(now()<deadline)
        return fail('timeout','The exact routine navigation was not observed in time.')
      }finally{watchReport=undefined;busy=false}
    }
    if (action.kind === 'routine-outcome') {
      if (!isRoutineOutcomeAction(action) || !currentWindow(before) || before.routeKey!=='routines' || protectedView(before) || before.surface || !(wireReady?.()??true)) return unavailable()
      const view:UiDriveView={screen:'routines',revision,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],routineOutcome:readRoutineOutcome(action,before.owner!,epoch)}
      return matchesRoutineOutcomeView(action,view)?{ok:true,view}:unavailable()
    }
    if (action.kind === 'routine-window' || action.kind === 'routine-definition' || action.kind === 'workflow-target') {
      if (!(isRoutineWindowAction(action)||isRoutineDefinitionAction(action)||isWorkflowTargetAction(action))) return unavailable()
      const spotlightRef = action.kind==='workflow-target' ? action.spotlightRef : undefined
      const issued = spotlightRef && refs.get(spotlightRef)
      const spotlight = spotlightRef && issued && soleSpotlight(before) && before.controls.some(control=>sameControl(control,issued)) && port.workflowSpotlight?.(before,issued)
      if (spotlightRef && !spotlight) return stale()
      if (!currentWindow(before) || !spotlight && (protectedView(before) || before.surface)) return unavailable()
      busy=true
      const routeAt=routeChanges,intentAt=port.takeover?.(),deadline=now()+2500
      let owner=!spotlight && before.routeKey==='routines'?before.owner:null,covered=false,replaced=false
      const track=(next:UiDriveObservation)=>{
        const endingSpotlight = spotlight && next.visible && (next.overlay === 'closing-spotlight' || next.owner === before.owner && soleSpotlight(next)) && next.overlayStack?.every(layer=>layer==='spotlight'||layer==='closing-spotlight')
        if (endingSpotlight) return
        if (!next.visible || protectedView(next) || next.surface) covered=true
        if (owner && (next.owner!==owner || next.routeKey!=='routines')) replaced=true
        else if (next.owner && next.routeKey==='routines' && !next.overlay) owner=next.owner
      }
      watchReport=track
      const mayAct=()=>watchReport===track&&!disposed&&!signal?.aborted&&(wireReady?.()??true)&&now()<deadline&&!covered&&!replaced&&intentAt===port.takeover?.()&&(routeChanges===routeAt&&currentRoute()===before.routeKey || before.routeKey!=='routines'&&routeChanges===routeAt+1&&currentRoute()==='routines')
      try {
        const landing=action.kind==='routine-window'?port.openRoutineWindow?.(action,before,mayAct):action.kind==='routine-definition'?port.openRoutineDefinition?.(action,before,mayAct):port.openWorkflowTarget?.(action,before,mayAct,spotlight || undefined)
        if (!landing) return unavailable()
        do {
          if (!mayAct()) return stale()
          const next=capture()
          if (next.routeKey!=='routines' || !currentWindow(next) || spotlight && protectedView(next)) { await port.wait(); continue }
          if (!mayAct()) return stale()
          const status=landing(next)
          if (!mayAct()) return stale()
          if (status==='unavailable') return unavailable()
          if (status!=='pending') {
            const after=capture()
            if (!mayAct() || !currentWindow(after) || after.owner!==next.owner) return stale()
            const base={screen:'routines',revision,visible:true,focus:null,overlay:null,selection:null,overlayStack:[]}
            const view= {...base,...(action.kind==='routine-window'?{routineWindow:status}:action.kind==='routine-definition'?{routineDefinition:status}:{workflowTarget:status})} as UiDriveView
            if (!(action.kind==='workflow-target'?matchesWorkflowTarget(action,view):routineReceiptView(action,view))) return unavailable()
            if (action.kind!=='workflow-target' && 'handoff' in status && status.handoff && !routineOutcomeSlot.bind(status.handoff,epoch)) return unavailable()
            return {ok:true,view}
          }
          await port.wait()
        } while(now()<deadline)
        return fail('timeout','The requested routine control was not observed in time.')
      } finally { watchReport=undefined;busy=false }
    }
    if (action.kind === 'actions-window') {
      if (!port.openActions || !currentWindow(before) || protectedView(before) || before.surface) return unavailable()
      busy=true
      const routeAt=routeChanges, intentAt=port.takeover?.(), deadline=now()+2500
      let owner=before.routeKey==='actions'?before.owner:null, covered=false, replaced=false
      const track=(next:UiDriveObservation)=>{
        if (!next.visible || protectedView(next) || next.surface) covered=true
        if (owner && (next.owner!==owner || next.routeKey!=='actions')) replaced=true
        else if (next.owner && next.routeKey==='actions') owner=next.owner
      }
      watchReport=track
      const mayAct=()=>watchReport===track&&!disposed&&!signal?.aborted&&(wireReady?.()??true)&&now()<deadline&&!covered&&!replaced&&intentAt===port.takeover?.()&&(routeChanges===routeAt&&currentRoute()===before.routeKey || before.routeKey!=='actions'&&routeChanges===routeAt+1&&currentRoute()==='actions')
      try {
        const landing=port.openActions(action,before,mayAct)
        if (!landing) return unavailable()
        do {
          const next=capture()
          if (!mayAct()) return stale()
          const status=landing(next)
          if (!mayAct()) return stale()
          if (status==='unavailable') return unavailable()
          if (status!=='pending') {
            const view:UiDriveView={screen:'actions',revision,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],actionItems:status}
            return matchesActionWindow(action,view)?{ok:true,view}:unavailable()
          }
          await port.wait()
        }while(now()<deadline)
        return fail('timeout','The requested Action Items view was not observed in time.')
      } finally { watchReport=undefined;busy=false }
    }
    if (action.kind === 'open-proof') {
      if (!isOpenProofAction(action) || !port.openProof || !currentWindow(before) || protectedView(before) || before.surface) return unavailable()
      if ('adjacent' in action && (before.screen!=='proof' || before.selection!==`proof:${action.id}`)) return unavailable()
      busy = true
      const routeAt = routeChanges, intentAt = port.takeover?.(), deadline = now()+2500
      let owner = before.screen === 'proof' ? before.owner : null, covered = false, replaced = false
      const track = (next:UiDriveObservation) => {
        if (!next.visible || protectedView(next) || next.surface) covered = true
        if (owner && next.screen === 'proof' && next.owner !== owner) replaced = true
        else if (!owner && next.owner && next.screen === 'proof') owner = next.owner
      }
      watchReport = track
      const mayAct=()=>watchReport===track&&!disposed&&!signal?.aborted&&(wireReady?.()??true)&&!covered&&!replaced&&intentAt===port.takeover?.()&&now()<deadline&&(routeChanges===routeAt&&currentRoute()===before.routeKey || before.routeKey!=='proof'&&routeChanges===routeAt+1&&currentRoute()==='proof')
      try {
        if (!mayAct()) return stale()
        revoke()
        const landing=port.openProof(action,before,mayAct)
        if (!landing) return unavailable()
        do {
          const next=capture()
          if (!mayAct()) return stale()
          if (currentWindow(next) && next.screen==='proof') {
            const status=landing(next)
            if (!mayAct()) return stale()
            if (status==='unavailable') return unavailable()
            if (status!=='pending') {
              const after=capture()
              if (!mayAct() || !currentWindow(after) || after.owner!==next.owner || after.selection!==`proof:${status.id}`) return stale()
              const view:UiDriveView={screen:'proof',revision,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],proofWindow:status}
              return matchesProofWindow(action,view)?{ok:true,view}:unavailable()
            }
          }
          await port.wait()
        }while(now()<deadline)
        return unavailable()
      }finally {watchReport=undefined;busy=false}
    }
    if (action.kind === 'open-report' || action.kind === 'report-browse' || action.kind === 'report-briefing') {
      if (!(action.kind === 'open-report' ? isUiDriveReportAction(action) && port.openReport : action.kind === 'report-briefing' ? isBriefingAction(action) && port.openBriefing : isBrowseReportsAction(action) && port.openReportBrowse) || !currentWindow(before) || protectedView(before) || before.surface) return unavailable()
      busy = true
      const routeAt = routeChanges, intentAt = port.takeover?.(), deadline = now() + 2500
      let owner = before.screen === 'reports' ? before.owner : null
      let covered = false, replaced = false
      // Latch transient covers and owner changes too: a cleared overlay or a remounted
      // Reports screen cannot regain the authority of this in-flight request.
      const track = (next: UiDriveObservation) => {
        if (!next.visible || protectedView(next) || next.surface) covered = true
        if (owner && (next.owner !== owner || next.routeKey !== 'reports')) replaced = true
        else if (next.owner && next.screen === 'reports' && next.routeKey === 'reports') owner = next.owner
      }
      watchReport = track
      const mayAct = () => watchReport === track && !disposed && !signal?.aborted && (wireReady?.() ?? true) && now() < deadline &&
        !covered && !replaced && intentAt === port.takeover?.() && (routeChanges === routeAt && currentRoute() === before.routeKey ||
          before.routeKey !== 'reports' && routeChanges === routeAt + 1 && currentRoute() === 'reports')
      try {
        if (!mayAct()) return stale()
        if (action.kind === 'report-briefing') {
          const inspect=port.openBriefing?.(before,mayAct)
          if (!inspect) return unavailable()
          do {
            const next=capture()
            if (covered) return unavailable()
            if (!mayAct() || currentRoute()!=='reports') return stale()
            if (next.screen==='reports' && currentWindow(next)) {
              const status=inspect(next)
              if (!mayAct()) return stale()
              if (status==='unavailable') return unavailable()
              if (status!=='pending') {
                const after=capture()
                if (!mayAct() || !currentWindow(after) || after.owner!==next.owner || after.selection!==null) return stale()
                const view:UiDriveView={screen:'reports',revision,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],reportBriefing:status}
                return isBriefingView(view) ? {ok:true,view} : unavailable()
              }
            }
            await port.wait()
          } while (now()<deadline)
          return fail('timeout','The Reports Briefing was not observed in time.')
        }
        if (action.kind === 'report-browse') {
          const browse = port.openReportBrowse?.(action,before,mayAct)
          if (!browse) return unavailable()
          do {
            const next = capture()
            if (covered) return unavailable()
            if (!mayAct() || currentRoute() !== 'reports') return stale()
            if (next.screen === 'reports' && currentWindow(next)) {
              const status = browse(next)
              if (!mayAct()) return stale()
              if (status === 'unavailable') return unavailable()
              if (status !== 'pending') {
                const after = capture()
                if (!mayAct() || !currentWindow(after) || after.owner !== next.owner || after.selection !== (status.selected ? `reports:${status.selected}` : null)) return stale()
                const view:UiDriveView = {screen:'reports',revision,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],reportBrowse:status}
                return matchesBrowseReports(action,view) ? {ok:true,view} : unavailable()
              }
            }
            await port.wait()
          } while (now()<deadline)
          return fail('timeout','The requested Reports view was not observed in time.')
        }
        const landing = port.openReport?.(action, before, mayAct)
        if (!landing) return unavailable()
        do {
          const next = capture()
          if (covered) return unavailable()
          if (!mayAct() || currentRoute() !== 'reports') return stale()
          if (next.screen === 'reports' && currentWindow(next) && landing(next)) {
            const after = capture()
            const selection = action.navigation === 'delete' || action.navigation === 'undo' ? null : `reports:${action.id}`
            if (!mayAct() || !currentWindow(after) || after.owner !== next.owner || after.selection !== selection) return stale()
            const report = landing.receipt
            if (!matchesReportReceipt(action, report)) return unavailable()
            return { ok: true, view: { screen: 'reports', revision, visible: true, focus: null, overlay: null, selection: null, overlayStack: [], report } }
          }
          await port.wait()
        } while (now() < deadline)
        return fail('timeout', 'The requested report was not observed in time.')
      } finally { watchReport = undefined; busy = false }
    }
    if (isCollectionAction(action)) {
      if (!canIntegrate(before) || !port.openCollection) return unavailable()
      busy = collectionNavigation = true
      const routeAt = routeChanges, intentAt = port.takeover?.(), safeAt = interruption, deadline = now() + 2500
      const mayAct = () => !disposed && !signal?.aborted && now() < deadline && intentAt === port.takeover?.() && interruption === safeAt &&
        routeChanges <= routeAt + (before.routeKey === action.screen ? 0 : 1) && (currentRoute() === action.screen || routeChanges === routeAt) && (wireReady?.() ?? true)
      try {
        const step = port.openCollection(action, before, mayAct)
        if (!step) return unavailable()
        do {
          if (!mayAct() || currentRoute() !== action.screen) return stale()
          const observed = capture()
          if (!mayAct() || !observed.visible || protectedView(observed) || observed.surface) return unavailable()
          const landed = step(observed)
          if (!mayAct() || landed === 'unavailable') return unavailable()
          if (landed === 'selected') {
            if (!canIntegrate(observed) || observed.screen !== 'integration-screen' || observed.routeKey !== action.screen) return stale()
            const { integration, screen, collection, project, order } = action
            return {ok:true, view:{screen:'integration-screen',revision,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],collection:{integration,screen,collection,project,order}}}
          }
          await port.wait()
        } while (now() < deadline)
        return fail('timeout', 'The requested collection was not observed in time.')
      } finally { busy = collectionNavigation = false }
    }
    if (isUiDriveLayoutAction(action)) {
      if (!canIntegrate(before) || !port.openLayout) return unavailable()
      busy = layoutNavigation = true
      const intentAt = port.takeover?.(), safeAt = interruption, routeAt = routeChanges, deadline = now() + 2500
      const mayAct = () => !disposed && !signal?.aborted && (wireReady?.() ?? true) && now() < deadline && intentAt === port.takeover?.() && interruption === safeAt && routeChanges <= routeAt + (['join', 'move', 'swap', 'focus', 'separate'].includes(action.op) ? 1 : 0)
      try {
        const landing = port.openLayout(action, before, mayAct)
        if (!landing) return unavailable()
        do {
          if (!mayAct()) return stale()
          const observed = capture()
          if (!mayAct()) return stale()
          const result = landing(observed)
          if (result.status === 'stale') return stale()
          if (result.status === 'unavailable') return unavailable()
          if (result.status === 'selected') {
            const view = { screen: 'layout', revision, visible: true, focus: null, overlay: null, selection: null, layout: result.layout }
            return mayAct() && isUiDriveLayoutView(view) ? { ok: true, view } : unavailable()
          }
          await port.wait()
        } while (now() < deadline)
        return fail('timeout', 'The requested layout was not observed in time.')
      } finally { busy = layoutNavigation = false }
    }
    if (isUiDriveGoalWindowAction(action)) {
      if (!currentWindow(before) || protectedView(before) || before.surface || !port.openGoalWindow) return unavailable()
      busy=ludicrousNavigation=true
      const routeAt=routeChanges,intentAt=port.takeover?.(),safeAt=interruption,deadline=now()+2500
      let landing:GoalWindowLanding|undefined
      const mayAct=()=>!disposed&&!signal?.aborted&&now()<deadline&&intentAt===port.takeover?.()&&interruption===safeAt&&routeChanges<=routeAt+(action.planner?2:1)&&(currentRoute()===before.routeKey||currentRoute()===`project:${action.project}`||action.planner&&landing?.receipt.planner&&currentRoute()===`agent:hobkin:${landing.receipt.planner}` ? true:false)&&(wireReady?.()??true)
      try {
        landing=port.openGoalWindow(action,before,mayAct)
        if(!landing) return unavailable()
        do {
          if(!mayAct()) return stale()
          const after=capture()
          if(!after.visible||protectedView(after)||after.surface) return unavailable()
          if(landing(after)&&mayAct()&&matchesGoalWindowReceipt(action,landing.receipt)) {
            const screen=landing.receipt.planner?'agent':'project'
            const view={screen,revision,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],goalWindow:landing.receipt}
            return after.screen===screen&&isGoalWindowView(view)?{ok:true,view}:unavailable()
          }
          await port.wait()
        } while(now()<deadline)
        return fail('timeout','The requested goal view was not observed in time.')
      } finally {busy=ludicrousNavigation=false}
    }
    if (isUiDriveProjectWindowAction(action)) {
      if (!currentWindow(before) || protectedView(before) || before.surface || !port.openProjectWindow) return unavailable()
      if(action.screen==='project'&&action.follow&&projectOfferRevision!==revision) return stale()
      busy = ludicrousNavigation = true
      const routeAt = routeChanges, intentAt = port.takeover?.(), safeAt = interruption, deadline = now()+2500
      const routeAllowed = () => { const current=currentRoute(); return current===before.routeKey || action.screen==='world' && ['work','world',action.island ? `project:${action.island}` : '',action.worker ? `agent:${action.worker}`:''].includes(current) || action.screen==='project' && current===`project:${action.project}` }
      const mayAct = () => !disposed && !signal?.aborted && now()<deadline && intentAt===port.takeover?.() && interruption===safeAt && routeChanges<=routeAt+(action.screen==='world'?3:1) && routeAllowed() && (wireReady?.()??true)
      try {
        const landing=port.openProjectWindow(action,before,mayAct)
        if(!landing) return unavailable()
        do {
          if(!mayAct()) return stale()
          const after=capture()
          if(!after.visible||protectedView(after)||after.surface) return unavailable()
          if(landing(after) && mayAct() && landing.receipt && matchesProjectWindowReceipt(action,landing.receipt)) {
            const screen=projectWindowScreen(landing.receipt)
            const next=capture()
            if(!mayAct() || next.screen!==screen || !currentWindow(next) || protectedView(next) || next.surface) return stale()
            if(action.screen==='project'&&(action.inspect||action.follow)) {
              if(next.owner!==before.owner || next.selection!==before.selection || action.follow&&next.focus!=='screen') return stale()
              if(action.inspect) projectOfferRevision=revision
              else projectOfferRevision=undefined
            }
            const view={screen,revision,visible:true,focus:landing.receipt.handoff?'screen':null,selection:null,overlay:null,overlayStack:[],projectWindow:landing.receipt}
            return after.screen===screen && isProjectWindowView(view)?{ok:true,view}:unavailable()
          }
          await port.wait()
        } while(now()<deadline)
        return fail('timeout','The requested project view was not observed in time.')
      } finally {busy=ludicrousNavigation=false}
    }
    if (isSkillsDriveAction(action)) {
      if (!currentWindow(before)||protectedView(before)||before.surface||!port.skillsDrive) return unavailable()
      const at=routeChanges,safe=interruption,owner=port.takeover?.(),deadline=now()+6000
      const mayAct=()=>!disposed&&!signal?.aborted&&(wireReady?.()??true)&&owner===port.takeover?.()&&safe===interruption&&routeChanges<=at+1&&now()<deadline
      busy=true
      try {
        const skillsDrive=await port.skillsDrive(action,mayAct)
        const after=capture()
        if(!mayAct()||!skillsDrive||!currentWindow(after)||after.screen!=='skills'||protectedView(after)||after.surface)return unavailable()
        const view={screen:after.screen,revision,visible:true,focus:null,selection:null,overlay:null,overlayStack:[],skillsDrive}
        return matchesSkillsDrive(action,view)?{ok:true,view}:unavailable()
      } finally{busy=false}
    }
    if (isExtensionsDriveAction(action)) {
      if (!currentWindow(before)||protectedView(before)||before.surface||!port.extensionsDrive) return unavailable()
      const at=routeChanges,safe=interruption,owner=port.takeover?.(),deadline=now()+6000
      const mayAct=()=>!disposed&&!signal?.aborted&&(wireReady?.()??true)&&owner===port.takeover?.()&&safe===interruption&&routeChanges<=at+1&&now()<deadline
      busy=true
      try {
        const extensionsDrive=await port.extensionsDrive(action,mayAct)
        const after=capture()
        if(!mayAct()||!extensionsDrive||!currentWindow(after)||after.screen!=='extensions'||protectedView(after)||after.surface)return unavailable()
        const view={screen:after.screen,revision,visible:true,focus:null,selection:null,overlay:null,overlayStack:[],extensionsDrive}
        return matchesExtensionsDrive(action,view)?{ok:true,view}:unavailable()
      } finally{busy=false}
    }
    if (isMemoryDriveAction(action)) {
      const menuAction=action.op==='control'&&['make-private','copy-name','forget'].includes(action.control)
      const popup=menuAction?before.memoryMenu:undefined
      if (!currentWindow(before)||!port.memoryDrive||(menuAction?!popup||!before.owner||!ownsMemoryMenu(before,popup,before.owner):protectedView(before)||before.surface)) return unavailable()
      const at=routeChanges,safe=interruption,owner=port.takeover?.(),deadline=now()+6000
      const mayAct=()=>!disposed&&!signal?.aborted&&(wireReady?.()??true)&&owner===port.takeover?.()&&safe===interruption&&routeChanges<=at+(action.op==='open'?1:0)&&now()<deadline
      memoryMenuNavigation=popup&&before.owner?{owner:before.owner,node:popup}:undefined
      busy=true
      try {
        const memoryDrive=await port.memoryDrive(action,mayAct,popup)
        const after=capture()
        if(!mayAct()||!memoryDrive||!currentWindow(after)||after.screen!=='memory'||(popup?!before.owner||!ownsMemoryMenu(after,popup,before.owner)||after.focus!=='overlay':protectedView(after)||after.surface)||action.op!=='open'&&after.owner!==before.owner)return unavailable()
        const view:UiDriveView={screen:after.screen,revision,visible:true,focus:popup?'overlay':null,selection:null,overlay:popup?'menu':null,overlayStack:popup?['menu']:[],memoryDrive}
        return matchesMemoryDrive(action,view)?{ok:true,view}:unavailable()
      } finally{memoryMenuNavigation=undefined;busy=false}
    }
    if (isMemoryNowDriveAction(action)) {
      if (!currentWindow(before)||protectedView(before)||before.surface||!port.memoryNowDrive) return unavailable()
      const at=routeChanges,safe=interruption,owner=port.takeover?.(),deadline=now()+6000
      const mayAct=()=>!disposed&&!signal?.aborted&&(wireReady?.()??true)&&owner===port.takeover?.()&&safe===interruption&&routeChanges<=at+1&&now()<deadline
      busy=true
      try {
        const memoryNowDrive=await port.memoryNowDrive(action,mayAct)
        const after=capture()
        if(!mayAct()||!memoryNowDrive||!currentWindow(after)||after.screen!=='memory'||protectedView(after)||after.surface)return unavailable()
        const view={screen:after.screen,revision,visible:true,focus:null,selection:null,overlay:null,overlayStack:[],memoryNowDrive}
        return matchesMemoryNowDrive(action,view)?{ok:true,view}:unavailable()
      } finally{busy=false}
    }
    if (isReviewDetailAction(action)) {
      const canOpen=action.op==='proof-open'||action.op==='code'&&'file' in action
      const identity=(next:UiDriveObservation)=>{
        if(!next.reviewIdentity)return false
        try{const value=JSON.parse(next.reviewIdentity);return Array.isArray(value)&&value[0]===action.id&&value[1]===action.head&&value[2]===action.layer}catch{return false}
      }
      const opening=canOpen&&(!identity(before)||before.screen!=='review')
      if(!currentWindow(before)||!before.owner||before.surface||!port.reviewDetail||!opening&&(before.screen!=='review'||!before.reviewSeat||!identity(before)))return unavailable()
      const verdict=action.op==='verdict-focus'||action.op==='suggestion-list'||action.op==='suggestion-focus', full=action.op==='proof-full'
      if(verdict&&before.reviewSeat&&before.reviewIdentity)reviewNavigation={kind:'review-verdict',owner:before.owner,seat:before.reviewSeat,identity:before.reviewIdentity,node:before.reviewPanel?.node}
      if(protectedView(before)&&!ownsReviewPanel(before)){reviewNavigation=undefined;return unavailable()}
      const at=routeChanges,safe=interruption,owner=port.takeover?.(),deadline=now()+2500
      let landedSeat:object|undefined,landedOwner:object|undefined
      const seat=(next:UiDriveObservation)=>next.screen==='review'&&Boolean(next.owner&&next.reviewSeat)&&identity(next)&&(!protectedView(next)||verdict&&ownsReviewPanel(next))&&!next.surface&&(opening?(!landedSeat||landedSeat===next.reviewSeat&&landedOwner===next.owner):next.owner===before.owner&&next.reviewSeat===before.reviewSeat&&next.reviewIdentity===before.reviewIdentity)
      const allowed=()=>!disposed&&!signal?.aborted&&(wireReady?.()??true)&&owner===port.takeover?.()&&safe===interruption&&routeChanges<=at+(opening?2:full?1:0)&&now()<deadline
      const mayAct=()=>{
        if(!allowed())return false
        const next=port.observe()
        if(seat(next)){landedSeat=next.reviewSeat;landedOwner=next.owner??undefined;return true}
        return opening&&!landedSeat&&next.visible&&!protectedView(next)&&!next.surface&&(next.screen==='reviews'||next.screen===before.screen||next.screen==='review'||next.screen==='unavailable')
      }
      busy=true
      try{
        if(!mayAct())return stale()
        const receipt=await port.reviewDetail(action,mayAct)
        if(!receipt||!allowed())return unavailable()
        let after=capture()
        if(full){
          while(allowed()&&(!currentWindow(after)||after.screen!=='proof'||after.selection!==`proof:${action.run}`)){await port.wait();after=capture()}
          if(!allowed()||!currentWindow(after)||after.screen!=='proof'||after.selection!==`proof:${action.run}`||protectedView(after)||after.surface)return unavailable()
        }else if(!currentWindow(after)||!seat(after))return unavailable()
        const dialog=verdict&&ownsReviewPanel(after)
        const view={screen:after.screen,revision,visible:true,focus:null,selection:action.id,overlay:dialog?'dialog':null,overlayStack:dialog?['review-verdict' as const]:[],reviewDetail:receipt}
        return matchesReviewDetail(action,view)?{ok:true,view}:unavailable()
      }finally{busy=false;reviewNavigation=undefined}
    }
    if (isShortcutSheetAction(action)) {
      if(before.screen!=='settings'||!port.shortcutSheet||!before.visible||before.routeKey!==currentRoute())return unavailable()
      const at=routeChanges,intentAt=port.takeover?.(),deadline=now()+2500
      const mayAct=()=>!disposed&&!signal?.aborted&&(wireReady?.()??true)&&now()<deadline&&routeChanges===at&&intentAt===port.takeover?.()&&currentRoute()==='settings'
      busy=true
      try{
        const result=await port.shortcutSheet(action,mayAct)
        const after=capture()
        if(!mayAct()||!result||after.screen!=='settings'||after.focus!==result.focus||!after.visible)return unavailable()
        const view={screen:after.screen,visible:true,revision,focus:result.focus,selection:null,overlay:after.overlay,overlayStack:after.overlayStack??[],shortcutSheet:result.receipt}
        return matchesShortcutSheet(action,view)?{ok:true,view}:unavailable()
      }finally{busy=false}
    }
    if (isReviewJourneyAction(action)||isReviewWorkspaceAction(action)) {
      const panel=isReviewWorkspaceAction(action)&&(action.family==='finder'||action.family==='shortcuts')?action.family:undefined
      const outline=isReviewWorkspaceAction(action)&&(action.family==='outline'||action.family==='graph'&&action.op==='outline')
      if(!currentWindow(before)||before.surface||!before.owner)return unavailable()
      if(panel) {
        if(!before.reviewSeat||!before.reviewIdentity)return unavailable()
        reviewNavigation={kind:panel,owner:before.owner,seat:before.reviewSeat,identity:before.reviewIdentity,node:before.reviewPanel?.node}
        if(action.op==='open'?protectedView(before):!ownsReviewPanel(before)||panel==='shortcuts'&&before.focus!=='overlay'){reviewNavigation=undefined;return unavailable()}
      }else if(protectedView(before))return unavailable()
      const outlineOwner=outline?before.owner:undefined,outlineSeat=outline?before.reviewSeat:undefined,outlineIdentity=outline?before.reviewIdentity:undefined
      if(outline&&(!outlineSeat||!outlineIdentity))return unavailable()
      const sameOutlineSeat=(next:UiDriveObservation)=>!outline||next.owner===outlineOwner&&next.reviewSeat===outlineSeat&&next.reviewIdentity===outlineIdentity
      const at=routeChanges,safe=interruption,owner=port.takeover?.(),deadline=now()+2500
      const mayAct=()=>!disposed&&!signal?.aborted&&(wireReady?.()??true)&&owner===port.takeover?.()&&safe===interruption&&routeChanges<=at+(isReviewJourneyAction(action)?2:0)&&now()<deadline&&(!outline||sameOutlineSeat(port.observe()))
      busy=true
      try{
        if(outline&&!mayAct())return stale()
        const receipt=isReviewJourneyAction(action)?await port.reviewJourney?.(action,mayAct):await port.reviewWorkspace?.(action,mayAct)
        if(!mayAct())return stale()
        if(!receipt)return unavailable()
        let after=capture()
        const opening=panel&&(action.op==='open'||action.op==='read'||panel==='finder'&&(action.op==='filter'||action.op==='highlight'))
        while(panel&&mayAct()&&(opening?!ownsReviewPanel(after)||panel==='shortcuts'&&after.focus!=='overlay':protectedView(after)||panel==='shortcuts'&&!after.reviewShortcutFocusRestored)){await port.wait();after=capture()}
        if(!mayAct()||!currentWindow(after)||!sameOutlineSeat(after)||panel&&(after.owner!==before.owner||after.reviewSeat!==before.reviewSeat||after.reviewIdentity!==before.reviewIdentity)||after.surface||(opening?!ownsReviewPanel(after):protectedView(after)))return unavailable()
        const base={screen:after.screen,revision,visible:true,focus:null,selection:null,overlay:null,overlayStack:[]}
        if(isReviewJourneyAction(action)){
          const view={...base,reviewJourney:receipt as ReviewJourneyReceipt};return matchesReviewJourney(action,view)?{ok:true,view}:unavailable()
        }
        const workspace=receipt as ReviewWorkspaceReceipt
        if(opening)workspace.state.panel=after.reviewPanel!.text
        if(panel==='shortcuts'){
          if(opening?after.focus!=='overlay':!after.reviewShortcutFocusRestored)return unavailable()
          workspace.state.shortcutFocus=opening?'sheet':'restored'
        }
        const view={...base,...(opening?{overlay:'dialog',overlayStack:[panel!]}:{}),selection:action.id,reviewWorkspace:workspace};return matchesReviewWorkspace(action,view)?{ok:true,view}:unavailable()
      }finally{busy=false;reviewNavigation=undefined}
    }
    if (isYoloChoiceAction(action)) {
      if(!currentWindow(before)||protectedView(before)||before.surface||!port.yoloChoices)return unavailable()
      if('follow' in action && (before.screen!=='yolo'||yoloOfferRevision!==revision))return stale()
      const safeAt=interruption, routeAt=routeChanges, intentAt=port.takeover?.(), deadline=now()+2500
      const mayAct=()=>!disposed&&!signal?.aborted&&(wireReady?.()??true)&&now()<deadline&&interruption===safeAt&&port.takeover?.()===intentAt&&routeChanges<=routeAt+1
      busy=yoloNavigation=true
      try {
        const check=port.yoloChoices.start(action,before,mayAct)
        if(!check)return unavailable()
        do {
          const after=capture()
          if(!mayAct())return stale()
          const receipt=check(after)
          if(receipt==='unavailable')return unavailable()
          if(receipt!=='pending'){
            const screen='screen' in receipt?receipt.screen:'yolo'
            if(!mayAct()||!currentWindow(after)||after.screen!==screen||protectedView(after)||after.surface)return stale()
            const view:YoloWindowView={screen,revision,visible:true,focus:null,selection:null,overlay:null,overlayStack:[],yolo:receipt}
            if(!matchesYoloWindow(action,view))return unavailable()
            yoloOfferRevision='inspect' in receipt?revision:undefined
            return {ok:true,view}
          }
          await port.wait()
        }while(now()<deadline)
        return fail('timeout','The YOLO destination was not observed in time.')
      } finally {busy=yoloNavigation=false}
    }
    if (isYoloWindowAction(action)) {
      if(!currentWindow(before)||protectedView(before)||before.surface||!port.openYolo)return unavailable()
      busy=yoloNavigation=true
      const routeAt=routeChanges,intentAt=port.takeover?.(),safeAt=interruption,deadline=now()+2500
      const mayAct=()=>!disposed&&!signal?.aborted&&(wireReady?.()??true)&&now()<deadline&&intentAt===port.takeover?.()&&interruption===safeAt&&routeChanges<=routeAt+(before.screen==='yolo'?0:1)&&(currentRoute()==='yolo'||routeChanges===routeAt)
      try {
        yoloLanding=port.openYolo(action,before,mayAct)
        if(!yoloLanding)return unavailable()
        do {
          if(!mayAct()||currentRoute()!=='yolo')return stale()
          const after=capture()
          if(!after.visible||interruption!==safeAt||after.surface||protectedView(after)&&!yoloLanding.ownsDialog())return unavailable()
          const receipt=yoloLanding(after)
          if(receipt&&mayAct()) {
            const overlay='rule' in receipt?'dialog':null
            if(overlay ? !yoloLanding.ownsDialog()||after.overlay!=='dialog'||after.overlayStack?.length!==1||after.overlayStack[0]!=='dialog' : protectedView(after)||!after.owner)return unavailable()
            const view:YoloWindowView={screen:'yolo',revision,visible:true,focus:null,selection:null,overlay,overlayStack:overlay?[overlay]:[],yolo:receipt}
            return isYoloWindowView(view)&&matchesYoloWindow(action,view)?{ok:true,view}:unavailable()
          }
          await port.wait()
        }while(now()<deadline)
        return fail('timeout','The requested YOLO state was not observed in time.')
      } finally {yoloNavigation=busy=false;yoloLanding=undefined}
    }
    if (isUiDriveWorkAction(action)) {
      const queueSheetAction = before.workSheet === 'detail-queue' && before.screen === 'work' && !before.surface && before.overlayStack?.length === 1 && before.overlayStack[0] === 'detail-queue' && action.section === 'queue' && (action.part === 'all-projects' || action.part === 'response' || action.part === 'dismiss-response' || action.part === 'close')
      if (!currentWindow(before) || (protectedView(before) && !queueSheetAction) || before.surface || !port.openWork) return unavailable()
      busy = working = true
      const routeAt = routeChanges, intentAt = port.takeover?.(), safeAt = interruption, deadline = now() + 2500
      const routeAllowed = () => {
        const expected = workLanding?.expectedRoute ?? (action.tab === 'reviews' ? 'reviews' : 'work')
        const route = currentRoute()
        if (action.tab === 'reviews') return routeChanges <= routeAt + Number(before.screen !== 'reviews') && (route === expected || routeChanges === routeAt)
        const budget = action.return ? Number(before.routeKey !== expected) : Number(before.screen !== 'work') + Number(expected !== 'work')
        return routeChanges <= routeAt + budget && (route === expected || route === 'work' && expected !== 'work' && !action.return || routeChanges === routeAt)
      }
      const mayAct = () => !disposed && !signal?.aborted && now() < deadline && intentAt === port.takeover?.() && interruption === safeAt && routeAllowed()
      try {
        workLanding = port.openWork(action, before, mayAct)
        if (!workLanding) return unavailable()
        do {
          if (!mayAct()) return stale()
          const after = capture()
          if (!after.visible || interruption !== safeAt || after.surface || (protectedView(after) && !ownsWorkSheet(after))) return unavailable()
          if (after.routeKey === (workLanding.expectedRoute ?? 'work') && workLanding(after)) {
            if (!mayAct()) return stale()
            const receipt = workLanding.receipt
            if (!matchesWorkReceipt(action, receipt)) return unavailable()
            const overlay = workOverlay(receipt.section, receipt)
            if (overlay ? !ownsWorkSheet(after) || (overlay === 'menu' ? workLanding.expectedTryMenu !== receipt.item : workLanding.expectedOverlay !== overlay) : protectedView(after) || !after.owner) return unavailable()
            const entity = receipt.follow && receipt.project ? {kind:'project' as const,id:receipt.project} : receipt.part === 'proof' && receipt.run ? {kind:'proof' as const,id:receipt.run} : undefined
            const destination = receipt.tab === 'reviews' || receipt.follow && receipt.chart === 'ai-reviews' ? 'reviews' : 'work'
            if (entity ? after.screen !== entity.kind || after.selectedEntity?.kind !== entity.kind || after.selectedEntity.id !== entity.id : after.screen !== destination) return unavailable()
            const view = {screen: entity?.kind ?? destination, revision, visible: true, focus: null, overlay, selection: entity?.id ?? null, overlayStack: overlay ? [overlay] : [], work: receipt, ...(entity?{selectedEntity:entity}:{})}
            return isUiDriveWorkView(view) ? {ok: true, view} : unavailable()
          }
          await port.wait()
        } while (now() < deadline)
        return fail('timeout', 'The requested Work state was not observed in time.')
      } finally { workLanding = undefined; working = busy = false }
    }
    if (isPresentationAction(action)) {
      const stats = action.kind === 'stats-open' || action.kind === 'stats-show'
      const directions = action.kind === 'directions-editor'
      const opensSettings = presentationNavigatesSettings(action)
      const result = (presentation:PresentationReceipt): UiDriveResult => {
        const applied = presentation.status === 'applied'
        const view:PresentationView = {screen:applied?'presentation-settings':'unavailable',revision,visible:applied,focus:null,overlay:null,selection:null,presentation}
        return matchesPresentationView(action,view)?{ok:true,view}:unavailable()
      }
      const failure = (status:'pending'|'unavailable') => result({...action,status})
      if (!port.applyPresentation || !before.visible) return failure('unavailable')
      const statsOwns = (opening=false) => stats && Boolean(port.ownPresentationOverlay?.('stats',opening))
      const directionsOwns = () => directions && Boolean(port.ownPresentationOverlay?.('directions-editor'))
      const ownsOverlay = (opening=false) => directionsOwns() || statsOwns(opening) || (action.kind.startsWith('working-verbs-') && Boolean(port.ownPresentationOverlay?.('verbs',opening)))
      if ((protectedView(before)||before.surface) && !ownsOverlay()) return failure(action.kind==='stats-show'?'unavailable':'pending')
      if (directions && (before.screen!=='settings'||!directionsOwns())) return failure('unavailable')
      if (!currentWindow(before) && !ownsOverlay()) return failure('unavailable')
      const routeAt = routeChanges, intentAt = port.takeover?.(), controller = settingsController = new AbortController()
      const mayNavigate = opensSettings && before.screen !== 'settings'
      let settingsOwner:object|null = mayNavigate?null:before.owner
      const routeOK = (next:UiDriveObservation) => {
        if (!mayNavigate) return routeChanges===routeAt && currentRoute()===before.routeKey && (ownsOverlay(true) || next.owner===before.owner)
        if (routeChanges===routeAt && currentRoute()===before.routeKey) return next.owner===before.owner
        if (routeChanges!==routeAt+1 || currentRoute()!=='settings') return false
        // The old mounted canvas may be painted until the requested Settings owner commits.
        if (!settingsOwner && next.routeKey===before.routeKey) return next.owner===before.owner
        if (next.routeKey!==undefined && next.routeKey!=='settings') return false
        if (next.owner) { if (settingsOwner && settingsOwner!==next.owner) return false; settingsOwner=next.owner }
        else if (settingsOwner && !ownsOverlay(true)) return false
        return true
      }
      const ready = () => !disposed && !signal?.aborted && intentAt===port.takeover?.() && (wireReady?.()??true)
      const abort = () => controller.abort()
      signal?.addEventListener('abort',abort,{once:true})
      busy = true
      watchSettings = next => {
        if (!ready() || !next.visible || !routeOK(next) || next.surface || (!ownsOverlay(true) && protectedView(next))) abort()
      }
      try {
        if (!ready()) return stale()
        const receipt = await port.applyPresentation(action,controller.signal)
        const after = capture()
        if (!ready()) return stale()
        if (controller.signal.aborted || !routeOK(after)) return failure('unavailable')
        if (receipt.status==='applied' && (directions ? !directionsOwns() || after.screen!=='settings' : stats ? !statsOwns() : (!currentWindow(after)||protectedView(after)||after.surface||after.screen!=='settings'))) return failure('unavailable')
        if ('result' in receipt && !stats && (after.screen!=='settings'||(!ownsOverlay() && !currentWindow(after)))) return failure('unavailable')
        return result(receipt)
      } catch { return failure('unavailable') }
      finally { signal?.removeEventListener('abort',abort); settingsController=undefined; watchSettings=undefined; busy=false }
    }
    // Launch hints are a passive, independently guarded native form read. Unlike
    // ordinary settings the native form itself may be the sole dialog owner.
    if (action.kind === 'read-setting' && isLaunchHintKey(action.key)) {
      if (!isUiDriveSettingsAction(action) || !port.applyLiveSettings || !before.visible) return unavailable()
      busy = true
      const routeAt = routeChanges, intentAt = port.takeover?.(), screenAt = before.screen, ownerAt = before.owner, revisionAt = revision
      const controller = settingsController = new AbortController()
      const abort = () => controller.abort()
      signal?.addEventListener('abort', abort, {once:true})
      try {
        const result = await port.applyLiveSettings(action, controller.signal)
        const after = capture()
        if (disposed || signal?.aborted || controller.signal.aborted || !(wireReady?.() ?? true) || revision !== revisionAt || routeAt !== routeChanges || intentAt !== port.takeover?.() || screenAt !== after.screen || ownerAt !== after.owner || before.launchHint?.node !== after.launchHint?.node || before.launchHint?.encoded !== after.launchHint?.encoded || !after.visible) return stale()
        const settings = {kind:'read-setting' as const, key:action.key, ...result}
        if (!matchesSettingsReceipt(action, settings)) return unavailable()
        const applied = settings.status === 'applied'
        if (applied && (!before.launchHint || JSON.stringify(settings.value) !== before.launchHint.encoded)) return unavailable()
        return {ok:true,view:{screen:applied?'settings-preference':'unavailable',revision,visible:applied,focus:null,overlay:null,selection:null,settings}}
      } catch { return unavailable() }
      finally { signal?.removeEventListener('abort',abort); settingsController=undefined; busy=false }
    }
    if (isUiDriveSettingsAction(action)) {
      if (!port.applyLiveSettings) return unavailable()
      if (before.screen !== port.currentScreen() || (before.routeKey !== undefined && before.routeKey !== currentRoute())) return stale()
      busy = true
      const routeAt = routeChanges, intentAt = port.takeover?.(), safeAt = interruption
      const controller = settingsController = new AbortController()
      const abort = () => controller.abort()
      signal?.addEventListener('abort', abort, { once: true })
      let first = true
      const observe = () => {
        if (first) { first = false; return before }
        const next = capture()
        const routeValid = action.kind === 'close-settings' && before.screen==='settings' ? routeChanges === routeAt + 1 && next.screen !== 'settings' && next.owner !== before.owner : action.kind === 'open-settings' && before.screen !== 'settings' ? routeChanges <= routeAt + 1 && next.screen === 'settings' : routeChanges === routeAt && next.owner === before.owner && next.routeKey === before.routeKey
        if (disposed || signal?.aborted || !routeValid || intentAt !== port.takeover?.() || interruption !== safeAt || next.screen !== port.currentScreen() || (next.routeKey !== undefined && next.routeKey !== currentRoute())) return {...next, owner: null}
        return next
      }
      // Cancel before the helper commits when a user takes over, a protected surface takes
      // ownership, or a non-navigating request loses its mounted owner/route.
      watchSettings = (next) => {
        if (disposed || signal?.aborted || intentAt !== port.takeover?.() || !next.visible || protectedView(next) || next.surface ||
          (action.kind === 'close-settings' && before.screen==='settings'
            ? routeChanges > routeAt + 1 || (routeChanges===routeAt && currentRoute()!==before.routeKey)
            : action.kind === 'open-settings' && before.screen !== 'settings'
            ? routeChanges > routeAt + 1 || (currentRoute() !== before.routeKey && port.currentScreen() !== 'settings')
            : routeChanges !== routeAt || next.owner !== before.owner || next.routeKey !== before.routeKey)) controller.abort()
      }
      try {
        const view = await runSettingsDriveAction(action, controller.signal, observe, () => revision, port.applyLiveSettings)
        if (disposed || signal?.aborted || intentAt !== port.takeover?.()) return stale()
        if (!view) return unavailable()
        return {ok: true, view}
      } finally {
        signal?.removeEventListener('abort', abort)
        settingsController = undefined
        watchSettings = undefined
        busy = false
      }
    }
    if (isUiDriveLudicrousAction(action)) {
      const cancellingNewProject = action.newProject === 'cancel' && before.screen === 'ludicrous' && before.visible && Boolean(before.owner) && !before.surface && before.overlayStack?.length === 1 && before.overlayStack[0] === 'detail-new-project'
      if ((!canIntegrate(before) && !cancellingNewProject) || !port.openLudicrous) return fail('unavailable', port.explainLudicrousUnavailable?.(action, before) ?? 'The requested Ludicrous window is unavailable.')
      busy = ludicrousNavigation = true
      ludicrousAllowsNewProject = Boolean(action.newProject)
      const routeAt = routeChanges, intentAt = port.takeover?.(), safeAt = interruption, deadline = now() + 2500
      const mayAct = () => !disposed && !signal?.aborted && now() < deadline && intentAt === port.takeover?.() && interruption === safeAt && routeChanges <= routeAt + (before.screen === 'ludicrous' ? 0 : 1) && (currentRoute() === 'ludicrous' || routeChanges === routeAt)
      try {
        const landing = port.openLudicrous(action, before, mayAct)
        if (!landing) return fail('unavailable', port.explainLudicrousUnavailable?.(action, before) ?? 'The requested Ludicrous window is unavailable.')
        let owner: object | null = null
        do {
          if (!mayAct() || currentRoute() !== 'ludicrous') return stale()
          const after = capture()
          const allowedSheet = ludicrousAllowsNewProject && !after.surface && after.overlayStack?.length === 1 && after.overlayStack[0] === 'detail-new-project'
          if (!mayAct() || !after.visible || (!allowedSheet && (protectedView(after) || after.surface))) return unavailable()
          if (after.screen === 'ludicrous' && after.routeKey === 'ludicrous' && after.owner) {
            if (owner && owner !== after.owner) return stale()
            owner = after.owner
            if (landing(after)) {
              if (!mayAct() || !matchesLudicrousReceipt(action, landing.receipt)) return unavailable()
              const openingSheet = landing.receipt?.newProject === 'open'
              const view = {screen: 'ludicrous', revision, visible: true, focus: null, overlay: openingSheet ? 'detail' : null, selection: null, overlayStack: openingSheet ? ['detail-new-project'] : [], ludicrous: landing.receipt}
              return isUiDriveLudicrousView(view) ? {ok: true, view} : unavailable()
            }
          }
          await port.wait()
        } while (now() < deadline)
        return fail('timeout', 'The requested Ludicrous window was not observed in time.')
      } finally { ludicrousNavigation = ludicrousAllowsNewProject = busy = false }
    }
    if(before.screen==='memory'&&(action.kind==='open-file'||action.kind==='click'||action.kind==='shell'&&['choose','type','press','scroll','drag','hover'].includes(action.op)))return unavailable()
    const fileClick = action.kind === 'click' ? refs.get(action.ref) : undefined
    const fileBack = action.kind === 'shell' && ['back','leave'].includes(action.op) && port.files?.owns(before)
    if (action.kind === 'open-file' || (fileClick?.role === 'file-link' || fileClick?.role === 'native-link') || fileBack) {
      if (!port.files) return unavailable()
      if (!fileBack && (!currentWindow(before) || protectedView(before) || before.surface)) return unavailable()
      if (fileClick && (!before.controls.some(control => sameControl(control, fileClick)) || fileClick.disabled)) return stale()
      busy = true
      const routeAt = routeChanges, intentAt = port.takeover?.(), deadline = now() + 3500
      const routeAllowance = fileClick?.role === 'native-link' && fileClick.key.startsWith('agent:') ? 1 : 0
      const mayAct = () => !disposed && !signal?.aborted && now() < deadline && routeChanges <= routeAt + routeAllowance && intentAt === port.takeover?.() && (wireReady?.() ?? true)
      try {
        if (!mayAct()) return stale()
        const landed = fileBack ? port.files.close(before,mayAct) : action.kind === 'open-file' ? port.files.open(before,action.path,null,undefined,mayAct,action.system) : action.kind === 'click' && fileClick ? port.files.open(before,null,action.ref,fileClick,mayAct) : undefined
        if (!landed) return unavailable()
        do {
          const next = capture()
          if (!mayAct()) return stale()
          const landing = landed(next)
          if (landing === 'unavailable') return unavailable()
          if (landing !== 'pending') {
            const {screen, visible, focus, overlay} = viewOf(next)
            return mayAct() ? {ok:true,view:{screen,revision,visible,focus,overlay,selection:null,...landing}} : stale()
          }
          await port.wait()
        } while (now() < deadline)
        return fail('timeout','The requested file view did not render in time.')
      } finally { busy = false }
    }
    if (action.kind === 'state') return { ok: true, view: viewOf(before) }
    const project = (control: Control, ref: string) => ({ ref, role: control.role, label: control.label, disabled: control.disabled, ...(control.selected !== undefined ? {selected:control.selected} : {}), ...(control.gestures ? { gestures: control.gestures } : {}), ...(control.workflowId ? {workflowId: control.workflowId} : {}), ...(control.integrationTarget ? {integrationTarget:control.integrationTarget} : {}) })
    const read = (observation: UiDriveObservation): Extract<UiDriveResult, {ok: true}> => {
      const controls = canRead(observation) ? observation.controls.slice(0,128).map((control, index) => {
        const ref = `${epoch}:${revision}:${index}`
        refs.set(ref, { ...control })
        return project(control, ref)
      }) : []
      return { ok: true, view: { ...viewOf(observation), controls } }
    }
    if (action.kind === 'read') {
      if (action.within !== undefined) {
        const control = refs.get(action.within)
        if (!control || !canRead(before)) return stale()
        return { ok: true, view: { ...viewOf(before), controls: [project(control, action.within)] } }
      }
      if (!before.visible || (!before.owner && !before.overlay)) return unavailable()
      return read(before)
    }
    if (action.kind === 'shell' && (action.op === 'integration-controls' || action.op === 'integration-choose')) {
      if (!canIntegrate(before) || !port.integrationControls || before.integrationRoute?.id !== action.id || before.integrationRoute.screen !== action.screen) { revokeReviewed(); return unavailable() }
      if (action.op === 'integration-choose' && !reviewedOffer) return stale()
      reviewedOffer = false // The selected ref is consumed by the frame; no second choice without a new read.
      const routeAt = routeChanges, intentAt = port.takeover?.(), safeAt = interruption, deadline = now()+4000
      const current = () => {
        if (disposed || signal?.aborted || routeChanges !== routeAt || intentAt !== port.takeover?.() || now() >= deadline || !(wireReady?.() ?? true)) return
        const after = capture()
        return interruption === safeAt && canIntegrate(after) && after.owner === before.owner && after.homeIdentity === before.homeIdentity && after.integrationRoute?.id === action.id && after.integrationRoute.screen === action.screen ? after : undefined
      }
      busy = true
      try {
        const result = await port.integrationControls(action,before,current)
        if (!current()) return stale()
        if (!result) return unavailable()
        reviewedOffer = action.op === 'integration-controls' && result.view.status === 'observed'
        return {ok:true,view:{screen:'integration-screen',revision,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],integrationControls:result.view,...(result.navigation ? {integrationNavigation:result.navigation} : {})}}
      } finally { busy = false }
    }
    if (action.kind === 'shell') {
      const ref = 'ref' in action ? action.ref : 'from' in action ? action.from : undefined
      const issued = ref !== undefined ? refs.get(ref) : undefined
      if (ref !== undefined && (!issued || !canRead(before) || !before.controls.some(c => sameControl(c, issued)))) return stale()
      if (!canRead(before) || issued?.disabled || before.screen !== port.currentScreen() || (before.routeKey !== undefined && before.routeKey !== currentRoute())) return unavailable()
      const contextAction = action.op === 'context-open' || action.op === 'context-choose' || action.op === 'context-close' || action.op==='hover'&&issued?.key.startsWith('context-trigger:')===true&&issued.gestures?.includes('hover')===true
      if (before.surface === 'context-menu' ? !contextAction : action.op === 'context-choose' || action.op === 'context-close') return unavailable()
      const gesture = action.op === 'menu-choose' ? 'choose' : action.op
      if (issued && !issued.gestures?.includes(gesture as UiDriveGesture)) return unavailable()
      const target = action.op === 'drag' ? refs.get(action.to) : undefined
      if (action.op === 'drag' && (!target || !before.controls.some(c => sameControl(c,target)))) return stale()
      if (target && (target.disabled || !target.gestures?.includes('drag'))) return unavailable()
      const integrationOpen = action.op === 'open-target' && action.target === 'integration'
      const integrationAction = integrationOpen || action.op === 'integration-menu' || action.op === 'integration-capabilities'
      if (integrationAction && action.op !== 'integration-capabilities' && !canIntegrate(before)) return unavailable()
      if (action.op === 'integration-capabilities') {
        if (!canInspectIntegration(before)) return unavailable()
        // A read-only observation never runs the shell handler, changes routes, or issues refs.
        const intentAt = port.takeover?.(), routeAt = routeChanges
        const capability = port.integrationCapabilities?.(action.id, before)
        const after = capture()
        if (disposed || signal?.aborted || routeChanges !== routeAt || intentAt !== port.takeover?.()) return stale()
        if (!capability || !canInspectIntegration(after) || !same(before, after) || capability.integration !== action.id) return unavailable()
        const checked = port.integrationCapabilities?.(action.id, after)
        if (disposed || signal?.aborted || routeChanges !== routeAt || intentAt !== port.takeover?.()) return stale()
        if (!checked || JSON.stringify(capability) !== JSON.stringify(checked)) return unavailable()
        if (soleSpotlight(after)) {
          if (checked.scope !== 'spotlight' || checked.spotlight === null || checked.home !== null || checked.screens.length) return unavailable()
          return { ok: true, view: { screen:'spotlight', revision, visible:true, overlay:'spotlight', overlayStack:['spotlight'], surface:'spotlight', focus:null, selection:null, integrationCapabilities:checked } }
        }
        if (checked.scope !== undefined || checked.spotlight !== null || (after.screen !== 'home' && checked.home !== null)) return unavailable()
        const {screen, visible, focus, overlay, selection, overlayStack} = viewOf(after)
        return { ok: true, view: {screen, revision, visible, focus, overlay, selection, ...(overlayStack ? {overlayStack} : {}), integrationCapabilities:checked} }
      }
      if (action.op === 'menu-list') return protectedView(before) || !before.menus ? unavailable() : { ok: true, view: { ...viewOf(before), menus: before.menus } }
      if (action.op === 'trail' && action.index === undefined) {
        const places = before.trail
        if (protectedView(before) || !places) return unavailable()
        const view = viewOf(before)
        const trail = places.map((stop, i) => ({ screen: stop.screen, selection: i === places.length - 1 ? view.selection : stop.about ? `${epoch}:${revision}:place:${i}` : null }))
        return { ok: true, view: { ...view, trail } }
      }
      busy = true
      contextNavigation = contextAction
      const routeAt = routeChanges, intent = port.takeover?.(), safeAt = interruption, deadline = now() + 2500
      try {
        const mayAct = () => !disposed && !signal?.aborted && intent === port.takeover?.() && now() < deadline && (wireReady?.() ?? true)
        if (!mayAct()) return stale()
        const landed = port.shell?.(action, before, issued, target, mayAct)
        if (!landed) return unavailable()
        const expectedRoute = currentRoute()
        do {
          if (!mayAct() || routeChanges > routeAt + 1 || currentRoute() !== expectedRoute) return stale()
          const after = capture()
          if (interruption !== safeAt) return unavailable()
          if (integrationAction && (!after.visible || protectedView(after) || after.surface)) return unavailable()
          if (after.owner && (after.routeKey === undefined || after.routeKey === expectedRoute) && landed(after)) {
            if (integrationAction && !canIntegrate(after)) return unavailable()
            if (issued?.integrationTarget && (action.op==='menu-choose' || action.op==='choose' && action.value==='open')) {
              const receipt = after.integrationRoute
              if (!receipt || after.screen !== 'integration-screen' || receipt.id !== issued.integrationTarget.id || receipt.screen !== issued.integrationTarget.screen || after.selection !== `integration-screen:${receipt.screen}` || after.overlay || after.surface) return unavailable()
              return { ok:true, view:{...viewOf(after), selection:after.selection,integrationRoute:receipt, effect:action.op} }
            }
            if (integrationOpen && action.op === 'open-target') {
              const receipt = after.integrationRoute
              if (!receipt || after.screen !== 'integration-screen' || receipt.id !== action.id || (action.screen !== undefined && action.screen !== receipt.screen) || after.routeKey !== receipt.screen || after.selection !== `integration-screen:${receipt.screen}`) return unavailable()
              return { ok: true, view: { ...viewOf(after), selection: after.selection, integrationRoute: receipt } }
            }
            if (action.op === 'integration-menu') {
              if (after.owner !== before.owner || after.routeKey !== before.routeKey || routeChanges !== routeAt) return stale()
              return { ok: true, view: { ...viewOf(after), integrationMenu: {id: action.id, screen: action.screen, visible: action.visible}, effect: 'integration-menu' } }
            }
            // Layout can focus its exact pane while verifying committed geometry; report the fresh view, not the pre-focus capture.
            const landedView = action.op === 'drag' ? capture() : after
            if (!mayAct() || interruption !== safeAt || action.op==='drag' && (!landedView.visible || protectedView(landedView) || landedView.surface || landedView.owner !== after.owner || landedView.routeKey !== after.routeKey)) return unavailable()
            const result = read(landedView)
            const effect = action.op === 'trail' && action.index !== undefined ? 'back' as const : action.op === 'choose' && action.value === 'select' && issued?.role === 'text-block' && issued.key.startsWith('report-text:') ? 'text-select' as const : effectOf(action.op)
            // Other ID-bearing destinations return the caller's ID only after the semantic
            // handler has verified its exact live row and committed selection.
            return { ok: true, view: { ...result.view, ...(effect ? { effect } : {}),
              ...(action.op === 'open-target' && action.id !== undefined && !protectedView(after) ? { selection: action.id, selectedEntity: {kind: action.target, id: action.id} } : {}),
            } }
          }
          await port.wait()
        } while (now() < deadline)
        return fail('timeout', 'The requested shell state was not observed in time.')
      } finally { busy = false; contextNavigation = false }
    }
    let screen: Screen
    if (action.kind === 'click') {
      // No caller-supplied route, DOM action or shortcut: only the exact previously read control
      // still entitled in this synchronous observation may resolve to a named destination.
      const issued = refs.get(action.ref)
      if (!issued || !canRead(before) || !before.controls.some(control => sameControl(control, issued))) return stale()
      if (before.surface || issued.disabled || issued.role !== 'button' || !isUiDriveScreen(issued.key)) return unavailable()
      screen = issued.key
    } else if (action.kind === 'open') screen = action.screen
    else return unavailable()
    if (before.surface || !canRead(before) || before.screen !== port.currentScreen() || (before.routeKey !== undefined && before.routeKey !== currentRoute())) return unavailable()
    if (before.screen === screen) return { ok: true, view: viewOf(before) }
    if (!before.controls.some(control => control.key === screen && !control.disabled) && !before.shortcuts?.includes(screen)) return unavailable()
    busy = true
    const routeAt = routeChanges, intent = port.takeover?.()
    const deadline = now() + 2500
    try {
      port.navigate(screen)
      do {
        if (disposed || signal?.aborted || routeChanges > routeAt + 1 || intent !== port.takeover?.() || port.currentScreen() !== screen) return stale()
        const after = capture()
        if (!after.visible || protectedView(after)) return unavailable()
        if (after.screen === before.screen && after.owner !== null && after.owner !== before.owner) return stale()
        if (after.screen === screen && after.owner !== null && (after.routeKey === undefined || after.routeKey === currentRoute())) return { ok: true, view: viewOf(after) }
        await port.wait()
      } while (now() < deadline)
      return fail('timeout', 'The requested screen was not observed mounted in time.')
    } finally {
      busy = false
    }
  }
  // Only the exact request whose successful receipt has just been queued may consume this capability.
  function finishReload(signal:AbortSignal,wireReady:()=>boolean){
    const pending=reloadPending
    if(!pending||pending.signal!==signal)return
    reloadPending=undefined
    if(pending.mayAct()&&wireReady()&&port.canReload?.())port.reloadWindow?.()
  }
  return { run, dispose, finishReload }
}

function effectOf(op: UiDriveShellAction['op']) {
  switch (op) {
    case 'menu-choose': case 'choose': case 'search': case 'back': case 'leave': case 'menu-close':
    case 'type': case 'press': case 'hover': case 'scroll': case 'drag': case 'context-open': case 'context-choose': case 'context-close': return op
    default: return undefined
  }
}
