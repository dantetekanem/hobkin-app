import {isShortcutSheetView,isShortcutSheetAction,type ShortcutSheetReceipt,type ShortcutSheetAction} from 'hobkin/src/cli/shortcut-sheet-contract.mjs'
import { isSkillsDriveAction, isSkillsDriveView, type SkillsDriveAction, type SkillsDriveReceipt } from 'hobkin/src/cli/skills-drive-contract.mjs'
import { isExtensionsDriveAction, isExtensionsDriveView, type ExtensionsDriveAction, type ExtensionsDriveReceipt } from 'hobkin/src/cli/extensions-command.mjs'
import { isMemoryDriveAction, isMemoryDriveView, type MemoryDriveAction, type MemoryDriveReceipt } from 'hobkin/src/cli/memory-drive-contract.mjs'
import { isMemoryNowDriveAction, isMemoryNowDriveView, type MemoryNowDriveAction, type MemoryNowDriveReceipt } from 'hobkin/src/cli/memory-now-drive-contract.mjs'
import { isModelPickerAction, isModelPickerView, type ModelPickerAction, type ModelPickerReceipt } from 'hobkin/src/cli/model-picker-window-contract.mjs'
import { isSetupControlsAction, isSetupControlsView, type SetupControlsAction, type SetupControlsReceipt } from 'hobkin/src/cli/setup-controls-contract.mjs'
import { isSetupMacAction, isSetupMacView, type SetupMacAction, type SetupMacReceipt } from 'hobkin/src/cli/setup-mac-contract.mjs'
import { isSetupSigninAction, isSetupSigninView, type SetupSigninAction, type SetupSigninReceipt } from 'hobkin/src/cli/setup-signin-contract.mjs'
import { isSetupSuggestionsAction, isSetupSuggestionsView, type SetupSuggestionsAction, type SetupSuggestionsReceipt } from 'hobkin/src/cli/setup-suggestions-contract.mjs'
import { isBackupWindowAction, isBackupWindowView, type BackupWindowAction, type BackupWindowReceipt } from 'hobkin/src/cli/backup-window-contract.mjs'
import { isComputeRemoveAction, isComputeRemoveView, type ComputeRemoveAction, type ComputeRemoveReceipt } from 'hobkin/src/cli/compute-remove-contract.mjs'
import { isAgentNewAction, isAgentNewView, type AgentNewAction, type AgentNewReceipt } from 'hobkin/src/cli/agent-new-window-contract.mjs'
import { isMcpWindowAction, isMcpWindowView, type McpWindowAction, type McpWindowReceipt } from 'hobkin/src/cli/mcp-window-contract.mjs'
import { isPresentationAction, isPresentationView, type PresentationAction, type PresentationReceipt } from 'hobkin/src/cli/presentation-settings-contract.mjs'
import { isAutoresearchLaunch, isAutoresearchLaunchView, type AutoresearchLaunch, type AutoresearchLaunchReceipt } from 'hobkin/src/cli/autoresearch-launch-contract.mjs'
import { isAutoresearchDetail, isAutoresearchReceipt, type AutoresearchDetail, type AutoresearchReceipt } from 'hobkin/src/cli/autoresearch-window-contract.mjs'
import { isOpenProofAction, isProofWindowView, type OpenProofAction, type ProofWindowReceipt } from 'hobkin/src/cli/proof/window-contract.mjs'
import {isReviewDetailAction,isReviewDetailView,type ReviewDetailAction,type ReviewDetailReceipt} from 'hobkin/src/cli/review-detail-contract.mjs'
import {isReviewJourneyAction,isReviewJourneyView,type ReviewJourneyAction,type ReviewJourneyReceipt} from 'hobkin/src/cli/review-journey-contract.mjs'
import {isReviewWorkspaceAction,isReviewWorkspaceView,type ReviewWorkspaceAction,type ReviewWorkspaceReceipt} from 'hobkin/src/cli/review-workspace-contract.mjs'
import {isYoloWindowAction,isYoloWindowView,type OpenYoloAction,type YoloReceipt} from 'hobkin/src/cli/work/yolo-window-contract.mjs'
import { isSetupProjectAction, isSetupProjectView, type SetupProjectAction } from 'hobkin/src/cli/work/setup-project-window-contract.mjs'
import { isUiDriveGoalWindowAction, type OpenGoalWindowAction, type GoalWindowReceipt } from 'hobkin/src/cli/work/goal-window-contract.mjs'
import { isGoalWindowView } from 'hobkin/src/cli/work/goal-window-view.mjs'
import { isUiDriveProjectWindowAction, type OpenProjectWindowAction, type ProjectWindowReceipt } from 'hobkin/src/cli/work/project-window-contract.mjs'
import { isProjectWindowView } from 'hobkin/src/cli/work/project-window-view.mjs'
import { voiceSettingsAction, type VoiceSettingsFocusAction, type VoiceSettingsFocusReceipt } from 'hobkin/src/cli/voice-settings-contract.mjs'
import { isVoiceFocusView, isVoiceWindowAction, isVoiceWindowView, type VoiceWindowAction, type VoiceWindowReceipt } from 'hobkin/src/cli/voice-window-contract.mjs'
import { isBrowserChromeAction, isBrowserChromeView, type BrowserChromeAction, type BrowserChromeReceipt } from '../../packages/hobkin/src/cli/browser-chrome-contract.mjs'
import { isRoutineExactAction, isRoutineExactView, type RoutineExactAction, type RoutineExactReceipt } from 'hobkin/src/cli/routine-exact-contract.mjs'
import { isRoutineOutcomeAction, matchesRoutineOutcomeView, type RoutineOutcomeAction, type RoutineOutcomeReceipt } from 'hobkin/src/cli/routine-outcome-contract.mjs'
import { isBriefingAction, isBriefingView, type BriefingAction, type BriefingReceipt } from 'hobkin/src/cli/report-briefing-contract.mjs'
import { isNativeWindowAction, isNativeWindowView, type NativeWindowAction, type NativeWindowReceipt } from 'hobkin/src/cli/native-window-contract.mjs'
import { isAlertWindowAction, isAlertWindowView, type AlertWindowAction, type AlertWindowReceipt } from './ui-drive-alerts.ts'
import { isUpdateWindowAction, isUpdateWindowView, type UpdateWindowAction, type UpdateWindowReceipt } from './ui-drive-update.ts'
import { isWorkflowTargetAction, matchesWorkflowTarget, type WorkflowTargetAction, type WorkflowTargetReceipt } from 'hobkin/src/cli/workflow-target-contract.mjs'
import { isRoutineDefinitionAction, type RoutineDefinitionAction, type RoutineDefinitionReceipt } from 'hobkin/src/cli/routine-definition-contract.mjs'
import { isRoutineWindowAction, isRoutineReceiptView, type RoutineWindowAction, type RoutineWindowReceipt } from 'hobkin/src/cli/routine-window-contract.mjs'
import { isActionWindowAction, isActionWindowView, type ActionWindowAction, type ActionWindowReceipt } from 'hobkin/src/cli/action-window-contract.mjs'
import { isCanvasToolbarAction, isCanvasToolbarView, type CanvasToolbarAction, type CanvasToolbarReceipt } from '../../packages/hobkin/src/cli/canvas-window-contract.mjs'
import { isHomeChoiceView, isHomeGuideView, isHomeWindowView } from '../../packages/hobkin/src/cli/home-window-contract.mjs'
import type { HomeProjection, HomeChoice, HomeGuide, HomeGuideAction } from './ui-drive-home.ts'
import { isBrowseReportsAction, isBrowseReportsView, type BrowseReportsAction, type BrowseReportsReceipt } from 'hobkin/src/cli/report-browse-contract.mjs'
import { isFileWindowAction, isFileWindowView, isLinkWindowView, type FileWindowAction, type FileWindowReceipt, type LinkWindowReceipt } from 'hobkin/src/cli/file-window-contract.mjs'
import { isQuestionWindowAction, isQuestionWindowView, type QuestionWindowAction, type QuestionWindowReceipt } from 'hobkin/src/cli/question-window-contract.mjs'
import { isChatWindowAction, isChatWindowView, type ChatWindowAction, type ChatWindowReceipt } from 'hobkin/src/cli/chat-window-contract.mjs'
import { isHistoryWindowAction, isHistoryWindowView, type HistoryWindowAction, type HistoryWindowReceipt } from 'hobkin/src/cli/history-window-contract.mjs'
import { isCollectionAction, isCollectionView, type CollectionDestination, type OpenCollectionAction } from './ui-drive-collection.ts'
import { isUiDriveSettingsAction, isUiDriveSettingsView, type LiveSettingsAction, type UiDriveSettingsReceipt } from './ui-drive-settings.ts'
import { isUiDriveWorkAction, isUiDriveWorkView, type OpenWorkAction, type WorkReceipt } from './ui-drive-work.ts'
import { isUiDriveLudicrousAction, isUiDriveLudicrousView, type OpenLudicrousAction, type LudicrousReceipt } from './ui-drive-ludicrous.ts'
import { isUiDriveReportAction, isUiDriveReportView, type OpenReportAction, type ReportReceipt } from './ui-drive-report.ts'
import { isUiDriveLayoutAction, isUiDriveLayoutView, type LayoutAction, type LayoutReceipt } from './ui-drive-layout.ts'
import type { ReviewedControlView } from '../integration/reviewed-controls.ts'
import { INTEGRATION_ID } from '../integration/manifest.ts'

/** Closed v1 allowlist. A new integration, host command or nudge destination does not extend CLI authority. */
const screens = ['home', 'reports', 'routines', 'actions', 'reviews', 'work', 'settings', 'integrations', 'yolo'] as const

/** An opt-in window can attest a view or navigate. Ref clicks only activate reviewed shell navigation. */
export const UI_DRIVE_ID_TARGETS = ['agent', 'digest', 'project', 'proof', 'review', 'canvas', 'report', 'routine', 'integration'] as const
export const UI_DRIVE_SIMPLE_TARGETS = [...screens, 'mind', 'world', 'spotlight', 'shortcuts'] as const
export const UI_DRIVE_MENUS = ['screens', 'agents', 'dock', 'canvas'] as const
export const UI_DRIVE_PANES = ['chat', 'dock', 'canvas', 'agent'] as const
export const UI_DRIVE_KEYS = ['Escape', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Space'] as const
export const UI_DRIVE_DIRECTIONS = ['up', 'down', 'left', 'right'] as const
export const UI_DRIVE_GESTURES = ['click', 'choose', 'type', 'press', 'scroll', 'hover', 'drag', 'context-open', 'context-choose'] as const
export type UiDriveGesture = typeof UI_DRIVE_GESTURES[number]
export type UiDriveSurface = 'menu' | 'spotlight' | 'shortcuts' | 'context-menu'
export const UI_DRIVE_EFFECTS = ['menu-choose', 'choose', 'text-select', 'search', 'back', 'leave', 'menu-close', 'type', 'press', 'hover', 'scroll', 'drag', 'context-open', 'context-choose', 'context-close', 'integration-menu'] as const
export type UiDriveEffect = typeof UI_DRIVE_EFFECTS[number]
export type AgentDetailSelection = AutoresearchDetail | { kind: 'step' | 'step-open' | 'step-fold' | 'saved-step' | 'saved-open' | 'entry-detail' | 'entry-more' | 'skills' | 'schedules' | 'expand-all' | 'collapse-all' | 'newest' | 'earlier' | 'child' | 'files-open' | 'files-fold'; id: string }
export type UiDriveShellAction =
  | { kind: 'shell'; op: 'menu-list' | 'menu-close' | 'context-close' | 'back' | 'forward' | 'leave' | 'spotlight' }
  | { kind: 'shell'; op: 'trail'; index?: number }
  | { kind: 'shell'; op: 'menu-open'; id: string }
  | { kind: 'shell'; op: 'menu-choose' | 'hover' | 'context-open' | 'context-choose'; ref: string }
  | { kind: 'shell'; op: 'focus'; pane: typeof UI_DRIVE_PANES[number] }
  | { kind: 'shell'; op: 'search'; text: string }
  | { kind: 'shell'; op: 'open-target'; target: typeof UI_DRIVE_SIMPLE_TARGETS[number]; id?: never }
  | { kind: 'shell'; op: 'open-target'; target: Exclude<typeof UI_DRIVE_ID_TARGETS[number], 'integration' | 'agent' | 'canvas'>; id: string }
  | { kind: 'shell'; op: 'open-target'; target: 'canvas'; id: string; pane?: 'conversation' | 'canvas' }
  | { kind: 'shell'; op: 'open-target'; target: 'agent'; id: string; detail?: AgentDetailSelection }
  | { kind: 'shell'; op: 'open-target'; target: 'integration'; id: string; screen?: string }
  | { kind: 'shell'; op: 'integration-controls'; id: string; screen: string }
  | { kind: 'shell'; op: 'integration-choose'; id: string; screen: string; ref: string }
  | { kind: 'shell'; op: 'integration-menu'; id: string; screen: string; visible: boolean }
  | { kind: 'shell'; op: 'integration-capabilities'; id: string; epoch: string }
  | { kind: 'shell'; op: 'choose'; ref: string; value: string }
  | { kind: 'shell'; op: 'type'; ref: string; text: string }
  | { kind: 'shell'; op: 'press'; ref: string; key: typeof UI_DRIVE_KEYS[number] }
  | { kind: 'shell'; op: 'scroll'; ref: string; direction: typeof UI_DRIVE_DIRECTIONS[number] }
  | { kind: 'shell'; op: 'drag'; from: string; to: string }
export type UiDriveAction = ShortcutSheetAction | ModelPickerAction | SetupControlsAction | SetupMacAction | SetupSigninAction | SetupSuggestionsAction | SkillsDriveAction | ExtensionsDriveAction | MemoryDriveAction | MemoryNowDriveAction | {kind:'tiers-window'; op:'open'} | OpenYoloAction | ReviewDetailAction | ReviewJourneyAction | ReviewWorkspaceAction | PresentationAction | BackupWindowAction | ComputeRemoveAction | AgentNewAction | McpWindowAction | OpenProofAction | AutoresearchLaunch | SetupProjectAction | OpenProjectWindowAction | OpenGoalWindowAction | NativeWindowAction | AlertWindowAction | UpdateWindowAction | BriefingAction | HomeGuideAction | {kind:'home-show'} | {kind:'home-choose';ref:string} | { kind: 'state' } | { kind: 'read'; within?: string } | { kind: 'open'; screen: typeof screens[number] } | { kind: 'click'; ref: string } | UiDriveShellAction | LiveSettingsAction | OpenWorkAction | OpenLudicrousAction | OpenReportAction | BrowseReportsAction | WorkflowTargetAction | RoutineExactAction | RoutineOutcomeAction | RoutineWindowAction | RoutineDefinitionAction | OpenCollectionAction | LayoutAction | FileWindowAction | HistoryWindowAction | ChatWindowAction | CanvasToolbarAction | QuestionWindowAction | ActionWindowAction | VoiceWindowAction | VoiceSettingsFocusAction | BrowserChromeAction

export function isUiDriveScreen(value: unknown): value is typeof screens[number] {
  return screens.some(screen => screen === value)
}

export interface UiDriveControl {
  ref: string
  role: string
  /** A reviewed control label, never its value or surrounding page text. */
  label: string
  disabled: boolean
  gestures?: UiDriveGesture[]
  /** Qualified workflow identity, present only on the sole Spotlight's native Run handoff option. */
  workflowId?: string
  /** Manifest-declared integration route; not a contribution command. */
  integrationTarget?: {id:string;screen:string}
  /** Selection only on reviewed Spotlight options; no input values. */
  selected?: boolean
}

/** Read-only semantic observations; none of these IDs can be dispatched as actions. */
export const UI_DRIVE_OVERLAYS = ['setup', 'tour', 'voice', 'veil', 'dialog', 'menu', 'submenu', 'popover', 'select', 'spotlight', 'closing-spotlight', 'native-browser', 'detail', 'shortcuts', 'finder', 'review-verdict', 'question', 'detail-workload', 'detail-queue', 'detail-new-project', 'detail-discover', 'detail-decided', 'detail-try-it'] as const
export type UiDriveOverlay = typeof UI_DRIVE_OVERLAYS[number]
export const UI_DRIVE_TABS = [...screens, 'numbers'] as const
export type UiDriveTab = typeof UI_DRIVE_TABS[number]
export const UI_DRIVE_ENTITY_KINDS = [...UI_DRIVE_ID_TARGETS, 'action'] as const
export type UiDriveEntityKind = typeof UI_DRIVE_ENTITY_KINDS[number]
export const UI_DRIVE_OBSERVED_CONTROLS = ['reports-kind-all', 'reports-kind-scheduled', 'reports-kind-done', 'report-full'] as const
export type UiDriveObservedControl = typeof UI_DRIVE_OBSERVED_CONTROLS[number]
export interface UiDriveControlState {
  id: UiDriveObservedControl
  enabled: boolean
  checked?: boolean | 'mixed'
  expanded?: boolean
  selected?: boolean
}

const integrationIcons = ['target', 'compass', 'check', 'flame', 'puzzle'] as const
const integrationTones = ['ok', 'warn', 'bad', 'quiet'] as const
const homeKinds = ['need', 'card', 'tile'] as const
const spotlightKinds = ['screen', 'setting', 'agent', 'project', 'report', 'routine', 'action', 'pull', 'issue', 'tip'] as const
type Tone = typeof integrationTones[number] | null
type Contributions<K extends string> = readonly { kind: K; ref: number }[] | null
export interface UiDriveIntegrationCapabilities {
  /** Suppressed screen/Home evidence is not an observed empty inventory. */
  scope?: 'spotlight'
  integration: string
  screens: readonly {
    id: string; pinned: boolean; rendered: boolean; kind: 'bundled' | 'reviewed'; handoff?: 'human'
    /** Missing when unobserved; null when observed with no indicator. Never includes its text or actions. */
    indicator?: { icon: typeof integrationIcons[number] | null; tone: Tone; badge: boolean; progress: boolean; rows: readonly { kind: 'read' | 'ask'; tone: Tone }[]; footerAsk: boolean } | null
  }[]
  /** Ordinals refer only to this observation; null is unobserved, not empty. */
  home: Contributions<typeof homeKinds[number]>
  spotlight: Contributions<typeof spotlightKinds[number]>
}

export interface UiDriveView {
  screen: string
  revision: number
  visible: boolean
  focus: string | null
  overlay: string | null
  selection: string | null
  controls?: UiDriveControl[]
  /** Ordered outermost to innermost; repeated kinds represent distinct nested layers. */
  overlayStack?: UiDriveOverlay[]
  /** Private to a matching integration operation; not on ordinary reads. */
  /** Request-only settings evidence. */
  nativeWindow?: NativeWindowReceipt
  alerts?: AlertWindowReceipt
  update?: UpdateWindowReceipt
  actionItems?: ActionWindowReceipt
  voice?: VoiceWindowReceipt
  voiceSettingsFocus?: VoiceSettingsFocusReceipt
  browserChrome?: BrowserChromeReceipt
  canvasToolbar?: CanvasToolbarReceipt
  backupWindow?: BackupWindowReceipt
  computeRemove?: ComputeRemoveReceipt
  agentNewWindow?: AgentNewReceipt
  mcpWindow?: McpWindowReceipt
  presentation?: PresentationReceipt
  settings?: UiDriveSettingsReceipt
  file?: FileWindowReceipt
  link?: LinkWindowReceipt
  question?: QuestionWindowReceipt
  chat?: ChatWindowReceipt
  history?: HistoryWindowReceipt
  proofWindow?: ProofWindowReceipt
  report?: ReportReceipt
  home?: HomeProjection
  homeChoice?: HomeChoice
  homeGuide?: HomeGuide
  modelPicker?: ModelPickerReceipt
  setupControls?: SetupControlsReceipt
  setupMac?: SetupMacReceipt
  setupSignin?: SetupSigninReceipt
  setupSuggestions?: SetupSuggestionsReceipt
  setupProject?: SetupProjectAction
  workflowTarget?: WorkflowTargetReceipt
  routineExact?: RoutineExactReceipt
  routineOutcome?: RoutineOutcomeReceipt
  routineWindow?: RoutineWindowReceipt
  routineDefinition?: RoutineDefinitionReceipt
  reportBrowse?: BrowseReportsReceipt
  reportBriefing?: BriefingReceipt
  collection?: CollectionDestination
  skillsDrive?: SkillsDriveReceipt
  extensionsDrive?: ExtensionsDriveReceipt
  memoryDrive?: MemoryDriveReceipt
  memoryNowDrive?: MemoryNowDriveReceipt
  reviewDetail?: ReviewDetailReceipt
  reviewJourney?: ReviewJourneyReceipt
  reviewWorkspace?: ReviewWorkspaceReceipt
  shortcutSheet?: ShortcutSheetReceipt
  yolo?: YoloReceipt
  work?: WorkReceipt
  projectWindow?: ProjectWindowReceipt
  goalWindow?: GoalWindowReceipt
  ludicrous?: LudicrousReceipt
  /** Request-only layout evidence, never on ordinary reads. */
  layout?: LayoutReceipt
  integrationRoute?: { id: string; screen: string }
  integrationMenu?: { id: string; screen: string; visible: boolean }
  integrationCapabilities?: UiDriveIntegrationCapabilities
  integrationControls?: ReviewedControlView
  integrationNavigation?: { ref: string; status: 'acknowledged' }
  autoresearchLaunch?: AutoresearchLaunchReceipt
  autoresearch?: AutoresearchReceipt
  agentDetail?: { owner: string; kind: AgentDetailSelection['kind']; id: string }
  selectedTab?: UiDriveTab
  selectedEntity?: { kind: UiDriveEntityKind; id: string }
  focusedControl?: UiDriveObservedControl
  controlStates?: UiDriveControlState[]
  /** Only named, reviewed overlays. Controls belong to this surface, never the screen behind it. */
  surface?: UiDriveSurface
  /** Set only on a successful observed action of this kind, not on subsequent reads. */
  effect?: UiDriveEffect
  menu?: string
  menus?: { id: string; label: string }[]
  /** Oldest place first, current screen last. */
  trail?: { screen: string; selection: string | null }[]
}

export const UI_DRIVE_TIMEOUT_MS = 5000

/** Never part of a snapshot or catch-up. `home` uses this socket's hello spelling. */
export interface UiDriveRequest {
  type: 'ui-request'
  id: string
  windowId: string
  home: string
  /** Same-machine absolute Unix time in milliseconds. The window must refuse expired requests. */
  expiresAt: number
  action: UiDriveAction
}

export type UiDriveReceipt = { type: 'ui-receipt'; id: string } & (
  | { ok: true; view: UiDriveView }
  | { ok: false; error: { code: string; message: string } }
)

/** Only the rendering window interprets a ref. No trimming, selector syntax, or coercion. */
export function isUiDriveRef(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 256 && !/[^\x21-\x7e]/.test(value)
}

export function isUiDriveAction(value: unknown): value is UiDriveAction {
  if (!record(value)) return false
  switch (value.kind) {
    case 'tiers-window': return keys(value,'kind','op') && value.op === 'open'
    case 'native-window': return isNativeWindowAction(value)
    case 'alerts': return isAlertWindowAction(value)
    case 'update-window': return isUpdateWindowAction(value)
    case 'actions-window': return isActionWindowAction(value)
    case 'backup-window': return isBackupWindowAction(value)
    case 'compute-remove': return isComputeRemoveAction(value)
    case 'agent-new-window': return isAgentNewAction(value)
    case 'mcp-window': return isMcpWindowAction(value)
    case 'voice-settings-focus': return voiceSettingsAction(value)
    case 'voice-window': return isVoiceWindowAction(value)
    case 'browser-chrome': return isBrowserChromeAction(value)
    case 'canvas-toolbar': return isCanvasToolbarAction(value)
    case 'open-file': return isFileWindowAction(value)
    case 'model-picker-window': return isModelPickerAction(value)
    case 'setup-controls-window': return isSetupControlsAction(value)
    case 'setup-mac-window': return isSetupMacAction(value)
    case 'setup-signin-window': return isSetupSigninAction(value)
    case 'setup-suggestions-window': return isSetupSuggestionsAction(value)
    case 'setup-project-window': return isSetupProjectAction(value)
    case 'home-guide': return keys(value,'kind','surface','op') && (value.surface==='tour' && ['show','open','next','back','skip','done'].includes(value.op as string) || value.surface==='tip' && ['show','close'].includes(value.op as string))
    case 'home-show': return keys(value, 'kind')
    case 'home-choose': return keys(value, 'kind', 'ref') && isUiDriveRef(value.ref)
    case 'state': return keys(value, 'kind')
    case 'read': return keys(value, 'kind') || (keys(value, 'kind', 'within') && isUiDriveRef(value.within))
    case 'open': return keys(value, 'kind', 'screen') && isUiDriveScreen(value.screen)
    case 'click': return keys(value, 'kind', 'ref') && isUiDriveRef(value.ref)
    case 'shell': return isUiDriveShellAction(value)
    case 'open-ludicrous': return isUiDriveLudicrousAction(value)
    case 'question-window': return isQuestionWindowAction(value)
    case 'autoresearch-launch': return isAutoresearchLaunch(value)
    case 'chat-window': return isChatWindowAction(value)
    case 'history-window': return isHistoryWindowAction(value)
    case 'report-briefing': return isBriefingAction(value)
    case 'workflow-target': return isWorkflowTargetAction(value)
    case 'routine-exact': return isRoutineExactAction(value)
    case 'routine-outcome': return isRoutineOutcomeAction(value)
    case 'routine-window': return isRoutineWindowAction(value)
    case 'routine-definition': return isRoutineDefinitionAction(value)
    case 'report-browse': return isBrowseReportsAction(value)
    case 'open-proof': return isOpenProofAction(value)
    case 'open-report': return isUiDriveReportAction(value)
    case 'open-collection': return isCollectionAction(value)
    case 'layout': return isUiDriveLayoutAction(value)
    case 'open-goal-window': return isUiDriveGoalWindowAction(value)
    case 'open-project-window': return isUiDriveProjectWindowAction(value)
    case 'skills-drive': return isSkillsDriveAction(value)
    case 'extensions-drive': return isExtensionsDriveAction(value)
    case 'memory-drive': return isMemoryDriveAction(value)
    case 'memory-now-drive': return isMemoryNowDriveAction(value)
    case 'review-detail': return isReviewDetailAction(value)
    case 'review-journey': return isReviewJourneyAction(value)
    case 'shortcut-sheet': return isShortcutSheetAction(value)
    case 'review-workspace': return isReviewWorkspaceAction(value)
    case 'open-yolo': return isYoloWindowAction(value)
    case 'open-work': return isUiDriveWorkAction(value)
    default: return isUiDriveSettingsAction(value) || isPresentationAction(value)
  }
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const keys = (v: Record<string, unknown>, ...allowed: string[]) => Object.keys(v).length === allowed.length && allowed.every(key => Object.hasOwn(v, key))
const detailId = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:/#-]{0,255}$/.test(v)
const identifier = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(v)
const integrationId = (v: unknown): v is string => typeof v === 'string' && INTEGRATION_ID.test(v)
const identifierOrNull = (v: unknown) => v === null || identifier(v)
const printable = (v: unknown, min: number, max: number): v is string => typeof v === 'string' && v.length >= min && v.length <= max && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v)
const oneOf = (values: readonly string[], v: unknown) => values.some(value => value === v)
const reviewedRef = (v: unknown): v is string => typeof v === 'string' && /^reviewed:[a-f0-9-]{36}$/.test(v)
const navigationRoles = ['tab', 'drilldown', 'reveal', 'cancel']
function isReviewedControlView(v: unknown, navigation: boolean): boolean {
  if (!record(v) || !keys(v,'id','screen','status','controls') || !integrationId(v.id) || !identifier(v.screen) || !oneOf(['not-opted-in','not-observed','observed'],v.status) || !Array.isArray(v.controls) || v.controls.length > 24 || (v.status !== 'observed' && v.controls.length !== 0)) return false
  const ids = new Set(), refs = new Set()
  for (const c of v.controls) {
    if (!record(c) || !(keys(c,'id','label','role','state') || keys(c,'id','label','role','state','ref')) || typeof c.id !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(c.id) || ids.has(c.id) || !printable(c.label,1,64)) return false
    const safe = oneOf(navigationRoles,c.role)
    if (safe ? !oneOf(['available','disabled','selected'],c.state) : !oneOf(['private-input','audio-permission','external-owner'],c.role) || c.state !== 'human-only') return false
    if (!navigation && safe && c.state === 'available' ? !reviewedRef(c.ref) || refs.has(c.ref) : Object.hasOwn(c,'ref')) return false
    ids.add(c.id); if (c.ref) refs.add(c.ref)
  }
  return true
}
const surfaces = ['menu', 'spotlight', 'shortcuts', 'context-menu'] as const
const VIEW_REQUIRED_FIELDS = ['screen', 'revision', 'visible', 'focus', 'overlay', 'selection'] as const
const VIEW_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  ...VIEW_REQUIRED_FIELDS,
  'controls', 'surface', 'menu', 'menus', 'trail', 'effect', 'overlayStack', 'selectedTab', 'selectedEntity',
  'focusedControl', 'controlStates', 'integrationRoute', 'integrationMenu', 'integrationCapabilities', 'agentDetail', 'autoresearch',
])
const AGENT_DETAIL_KINDS: ReadonlySet<string> = new Set([
  'step', 'step-open', 'step-fold', 'saved-step', 'saved-open', 'entry-detail', 'entry-more', 'skills', 'schedules',
  'expand-all', 'collapse-all', 'newest', 'earlier', 'child', 'files-open', 'files-fold',
  'autoresearch-dashboard', 'autoresearch-all', 'autoresearch-fewer', 'autoresearch-resume',
])
const CONTROL_STATE_KEYS: ReadonlySet<string> = new Set(['id', 'enabled', 'checked', 'expanded', 'selected'])
const CONTROL_REQUIRED_KEYS = ['ref', 'role', 'label', 'disabled'] as const
const CONTROL_ALLOWED_KEYS: ReadonlySet<string> = new Set([
  ...CONTROL_REQUIRED_KEYS,
  'gestures', 'workflowId', 'integrationTarget', 'selected',
])
const OVERLAYS_SET: ReadonlySet<string> = new Set(UI_DRIVE_OVERLAYS)
const TABS_SET: ReadonlySet<string> = new Set(UI_DRIVE_TABS)
const ENTITY_KINDS_SET: ReadonlySet<string> = new Set(UI_DRIVE_ENTITY_KINDS)
const OBSERVED_CONTROLS_SET: ReadonlySet<string> = new Set(UI_DRIVE_OBSERVED_CONTROLS)
const EFFECTS_SET: ReadonlySet<string> = new Set(UI_DRIVE_EFFECTS)
const SURFACES_SET: ReadonlySet<string> = new Set(surfaces)
const MENUS_SET: ReadonlySet<string> = new Set(UI_DRIVE_MENUS)
const GESTURES_SET: ReadonlySet<string> = new Set(UI_DRIVE_GESTURES)
const inSet = (set: ReadonlySet<string>, v: unknown): boolean => typeof v === 'string' && set.has(v)

function isUiDriveShellAction(v: Record<string, unknown>): boolean {
  const only = (...fields: string[]) => keys(v, 'kind', 'op', ...fields)
  const ref = (...fields: string[]) => only('ref', ...fields) && isUiDriveRef(v.ref)
  switch (v.op) {
    case 'menu-list': case 'menu-close': case 'context-close': case 'back': case 'forward': case 'leave': case 'spotlight': return only()
    case 'trail': return only() || (only('index') && typeof v.index === 'number' && Number.isSafeInteger(v.index) && v.index >= 0 && v.index < 5)
    case 'menu-open': return only('id') && identifier(v.id)
    case 'menu-choose': case 'hover': case 'context-open': case 'context-choose': return ref()
    case 'focus': return only('pane') && oneOf(UI_DRIVE_PANES, v.pane)
    case 'search': return only('text') && printable(v.text, 0, 256)
    case 'integration-controls': return only('id','screen') && integrationId(v.id) && identifier(v.screen)
    case 'integration-choose': return only('id','screen','ref') && integrationId(v.id) && identifier(v.screen) && reviewedRef(v.ref)
    case 'integration-capabilities': return only('id', 'epoch') && integrationId(v.id) && identifier(v.epoch)
    case 'integration-menu': return only('id', 'screen', 'visible') && integrationId(v.id) && identifier(v.screen) && typeof v.visible === 'boolean'
    case 'open-target':
      if (v.target === 'canvas') return identifier(v.id) && (only('target','id') || /^(?:main|durable:[0-9a-f]{8})$/.test(v.id) && only('target','id','pane') && oneOf(['conversation','canvas'],v.pane))
      if (v.target === 'agent' && isAutoresearchDetail(v.detail)) return only('target','id','detail') && typeof v.id === 'string' && /^durable:[0-9a-f]{8}$/.test(v.id)
      if (v.target === 'agent' && Object.hasOwn(v, 'detail')) return only('target','id','detail') && typeof v.id === 'string' && /^(?:main:main|durable:[a-f0-9]{8}|job:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/.test(v.id) && record(v.detail) && keys(v.detail,'kind','id') && oneOf(['step','step-open','step-fold','saved-step','saved-open','entry-detail','entry-more','skills','schedules','expand-all','collapse-all','newest','earlier','child','files-open','files-fold'],v.detail.kind) && detailId(v.detail.id) && (!['newest','earlier','skills','schedules','expand-all','collapse-all'].includes(String(v.detail.kind)) || v.detail.id === 'transcript') && (!String(v.detail.kind).startsWith('files-') || /^durable:[a-f0-9]{8}$/.test(v.id) && /^[1-9]\d{0,8}$/.test(v.detail.id))
      if (v.target === 'integration') return integrationId(v.id) && (only('target', 'id') || (only('target', 'id', 'screen') && identifier(v.screen)))
      return (only('target', 'id') && oneOf(UI_DRIVE_ID_TARGETS, v.target) && identifier(v.id)) || (only('target') && oneOf(UI_DRIVE_SIMPLE_TARGETS, v.target))
    case 'choose': return ref('value') && printable(v.value, 1, 128)
    case 'type': return ref('text') && printable(v.text, 1, 4096)
    case 'press': return ref('key') && oneOf(UI_DRIVE_KEYS, v.key)
    case 'scroll': return ref('direction') && oneOf(UI_DRIVE_DIRECTIONS, v.direction)
    case 'drag': return only('from', 'to') && isUiDriveRef(v.from) && isUiDriveRef(v.to) && v.from !== v.to
    default: return false
  }
}

function isIntegrationIndicator(i: unknown) {
  const tone = (v: unknown) => v === null || oneOf(integrationTones, v)
  return i === null || (record(i) && keys(i, 'icon', 'tone', 'badge', 'progress', 'rows', 'footerAsk')
    && (i.icon === null || oneOf(integrationIcons, i.icon)) && tone(i.tone)
    && typeof i.badge === 'boolean' && typeof i.progress === 'boolean' && typeof i.footerAsk === 'boolean'
    && Array.isArray(i.rows) && i.rows.length <= 32
    && i.rows.every(row => record(row) && keys(row, 'kind', 'tone') && oneOf(['read', 'ask'], row.kind) && tone(row.tone)))
}

function isContributionList(rows: unknown, kinds: readonly string[]) {
  if (rows === null) return true
  if (!Array.isArray(rows) || rows.length > 128) return false
  const refs = new Set<number>()
  return rows.every(row => {
    if (!record(row) || !keys(row, 'kind', 'ref') || !oneOf(kinds, row.kind) || typeof row.ref !== 'number'
        || !Number.isInteger(row.ref) || row.ref < 0 || row.ref >= 128 || refs.has(row.ref)) return false
    refs.add(row.ref)
    return true
  })
}

function isIntegrationCapabilities(v: unknown, view: Record<string, unknown>): v is UiDriveIntegrationCapabilities {
  if (!record(v) || !integrationId(v.integration) || !Array.isArray(v.screens) || v.screens.length > 64) return false
  const fields = ['integration', 'screens', 'home', 'spotlight']
  const base = ['screen', 'revision', 'visible', 'focus', 'overlay', 'selection', 'integrationCapabilities']
  if (view.visible !== true) return false
  if (v.scope === 'spotlight') {
    // Do not publish the identity of the covered screen, its focus, controls or Home data.
    if (!keys(v, ...fields, 'scope') || !keys(view, ...base, 'surface', 'overlayStack')
        || view.screen !== 'spotlight' || view.surface !== 'spotlight' || view.overlay !== 'spotlight'
        || !Array.isArray(view.overlayStack) || view.overlayStack.length !== 1 || view.overlayStack[0] !== 'spotlight'
        || view.focus !== null || view.selection !== null || v.home !== null || v.screens.length || v.spotlight === null) return false
  } else {
    if (!keys(v, ...fields) || (!keys(view, ...base) && !keys(view, ...base, 'overlayStack'))
        || view.overlay !== null || (view.overlayStack !== undefined && (!Array.isArray(view.overlayStack) || view.overlayStack.length))
        || v.spotlight !== null || (v.home !== null && view.screen !== 'home')) return false
  }
  const ids = new Set<string>()
  for (const row of v.screens) {
    if (!record(row) || !identifier(row.id) || ids.has(row.id) || typeof row.pinned !== 'boolean' || typeof row.rendered !== 'boolean'
        || (row.rendered && !row.pinned) || !oneOf(['bundled', 'reviewed'], row.kind)) return false
    ids.add(row.id)
    const fields = ['id', 'pinned', 'rendered', 'kind']
    if (row.kind === 'reviewed') {
      if (row.handoff !== 'human') return false
      fields.push('handoff')
    }
    if (Object.hasOwn(row, 'indicator')) {
      if (!row.rendered || !isIntegrationIndicator(row.indicator)) return false
      fields.push('indicator')
    }
    if (!keys(row, ...fields)) return false
  }
  return isContributionList(v.home, homeKinds) && isContributionList(v.spotlight, spotlightKinds)
}

export function isUiDriveView(value: unknown): value is UiDriveView {
  if (!record(value)) return false
  if (Object.hasOwn(value,'presentation')) return isPresentationView(value)
  if (Object.hasOwn(value, 'nativeWindow')) return isNativeWindowView(value)
  if (Object.hasOwn(value, 'alerts')) return isAlertWindowView(value)
  if (Object.hasOwn(value, 'update')) return isUpdateWindowView(value)
  if (Object.hasOwn(value, 'actionItems')) return isActionWindowView(value)
  if (Object.hasOwn(value, 'voiceSettingsFocus')) return isVoiceFocusView(value)
  if (Object.hasOwn(value, 'voice')) return isVoiceWindowView(value)
  if (Object.hasOwn(value, 'browserChrome')) return isBrowserChromeView(value)
  if (Object.hasOwn(value, 'canvasToolbar')) return isCanvasToolbarView(value)
  if (Object.hasOwn(value,'modelPicker')) return isModelPickerView(value)
  if (Object.hasOwn(value,'setupControls')) return isSetupControlsView(value)
  if (Object.hasOwn(value,'setupMac')) return isSetupMacView(value)
  if (Object.hasOwn(value,'setupSignin')) return isSetupSigninView(value)
  if (Object.hasOwn(value,'setupSuggestions')) return isSetupSuggestionsView(value)
  if (Object.hasOwn(value,'setupProject')) return isSetupProjectView(value)
  if (Object.hasOwn(value,'homeGuide')) return isHomeGuideView(value)
  if (Object.hasOwn(value,'homeChoice')) return isHomeChoiceView(value)
  if (Object.hasOwn(value, 'home')) return isHomeWindowView(value)
  if (Object.hasOwn(value, 'link')) return isLinkWindowView(value)
  if (Object.hasOwn(value, 'file')) return isFileWindowView(value)
  if (Object.hasOwn(value, 'question')) return isQuestionWindowView(value)
  if (Object.hasOwn(value, 'autoresearchLaunch')) return isAutoresearchLaunchView(value)
  if (Object.hasOwn(value, 'chat')) return isChatWindowView(value)
  if (Object.hasOwn(value, 'history')) return isHistoryWindowView(value)
  if (Object.hasOwn(value,'reportBriefing')) return isBriefingView(value)
  if (Object.hasOwn(value,'workflowTarget')) {
    const r=value.workflowTarget
    return record(r) && keys(value,'screen','revision','visible','focus','overlay','selection','overlayStack','workflowTarget') && Number.isSafeInteger(value.revision) && (value.revision as number)>=0 && value.focus===null && Array.isArray(value.overlayStack) && !value.overlayStack.length && matchesWorkflowTarget({kind:'workflow-target',...{id:r.id,operation:r.operation,enabled:r.enabled,presses:r.presses},...(r.spotlightRef !== undefined ? {spotlightRef:r.spotlightRef} : {}),epoch:'view',version:'0'.repeat(64)},value)
  }
  if (Object.hasOwn(value,'routineExact')) return isRoutineExactView(value)
  if (Object.hasOwn(value,'routineOutcome')) {
    const r=value.routineOutcome
    return record(r) && matchesRoutineOutcomeView({kind:'routine-outcome',id:r.id,op:r.op,handoff:r.handoff},value)
  }
  if (Object.hasOwn(value,'routineWindow') || Object.hasOwn(value,'routineDefinition')) return isRoutineReceiptView(value)
  if (Object.hasOwn(value, 'reportBrowse')) return isBrowseReportsView(value)
  if (Object.hasOwn(value,'proofWindow')) return isProofWindowView(value)
  if (Object.hasOwn(value, 'report')) return isUiDriveReportView(value)
  if (Object.hasOwn(value, 'layout')) return isUiDriveLayoutView(value)
  if (Object.hasOwn(value, 'goalWindow')) return isGoalWindowView(value)
  if (Object.hasOwn(value, 'projectWindow')) return isProjectWindowView(value)
  if (Object.hasOwn(value, 'skillsDrive')) return isSkillsDriveView(value)
  if (Object.hasOwn(value, 'extensionsDrive')) return isExtensionsDriveView(value)
  if (Object.hasOwn(value, 'memoryDrive')) return isMemoryDriveView(value)
  if (Object.hasOwn(value, 'memoryNowDrive')) return isMemoryNowDriveView(value)
  if (Object.hasOwn(value, 'reviewDetail')) return isReviewDetailView(value)
  if (Object.hasOwn(value, 'reviewJourney')) return isReviewJourneyView(value)
  if (Object.hasOwn(value, 'shortcutSheet')) return isShortcutSheetView(value)
  if (Object.hasOwn(value, 'reviewWorkspace')) return isReviewWorkspaceView(value)
  if (Object.hasOwn(value,'yolo')) return isYoloWindowView(value)
  if (Object.hasOwn(value, 'work')) return isUiDriveWorkView(value)
  if (Object.hasOwn(value, 'backupWindow')) return isBackupWindowView(value)
  if (Object.hasOwn(value, 'computeRemove')) return isComputeRemoveView(value)
  if (Object.hasOwn(value, 'agentNewWindow')) return isAgentNewView(value)
  if (Object.hasOwn(value, 'mcpWindow')) return isMcpWindowView(value)
  if (Object.hasOwn(value, 'settings')) return isUiDriveSettingsView(value)
  if (Object.hasOwn(value, 'ludicrous')) return isUiDriveLudicrousView(value)
  if (Object.hasOwn(value, 'collection')) return isCollectionView(value)
  if (Object.hasOwn(value,'integrationControls') || Object.hasOwn(value,'integrationNavigation')) {
    const navigation = value.integrationNavigation
    return keys(value,'screen','revision','visible','focus','overlay','selection','overlayStack','integrationControls',...(Object.hasOwn(value,'integrationNavigation') ? ['integrationNavigation'] : [])) && value.screen === 'integration-screen' && value.visible === true && value.focus === null && value.overlay === null && value.selection === null && Array.isArray(value.overlayStack) && value.overlayStack.length === 0 && Number.isSafeInteger(value.revision) && (value.revision as number) >= 0 && isReviewedControlView(value.integrationControls, Object.hasOwn(value,'integrationNavigation')) && (!Object.hasOwn(value,'integrationNavigation') || record(navigation) && keys(navigation,'ref','status') && reviewedRef(navigation.ref) && navigation.status === 'acknowledged')
  }
  const route = value.integrationRoute
  if (Object.hasOwn(value, 'integrationRoute') && (!record(route) || !keys(route, 'id', 'screen') || !integrationId(route.id) || !identifier(route.screen))) return false
  const namedSelection = record(route) && value.selection === `integration-screen:${route.screen}`
  const menu = value.integrationMenu
  if (Object.hasOwn(value, 'integrationMenu') && (!record(menu) || !keys(menu, 'id', 'screen', 'visible') || !integrationId(menu.id) || !identifier(menu.screen) || typeof menu.visible !== 'boolean')) return false
  if (Object.hasOwn(value, 'integrationCapabilities') && !isIntegrationCapabilities(value.integrationCapabilities, value)) return false
  if (!VIEW_REQUIRED_FIELDS.every(field => Object.hasOwn(value, field)) || Object.keys(value).some(key => !VIEW_ALLOWED_KEYS.has(key)) || !identifier(value.screen)
      || !Number.isSafeInteger(value.revision) || (value.revision as number) < 0 || typeof value.visible !== 'boolean'
      || !identifierOrNull(value.focus) || !identifierOrNull(value.overlay) || (!identifierOrNull(value.selection) && !namedSelection)) return false
  if (Object.hasOwn(value, 'overlayStack') && (!Array.isArray(value.overlayStack) || value.overlayStack.length > 16 || !value.overlayStack.every(kind => inSet(OVERLAYS_SET, kind)))) return false
  const stack = Array.isArray(value.overlayStack) ? value.overlayStack : []
  if (value.surface === 'context-menu') {
    if (value.overlay !== 'menu' || stack[0] !== 'menu' || !stack.slice(1).every(layer => layer === 'submenu')) return false
  } else if (stack.length && value.surface !== undefined && (stack.length !== 1 || stack[0] !== value.surface)) return false
  if (Object.hasOwn(value, 'autoresearch') && (!isAutoresearchReceipt(value.autoresearch) || !record(value.agentDetail) || !isAutoresearchDetail({kind:value.agentDetail.kind,id:value.agentDetail.id}))) return false
  if (Object.hasOwn(value, 'agentDetail') && (!record(value.agentDetail) || !keys(value.agentDetail,'owner','kind','id') || !detailId(value.agentDetail.owner) || !inSet(AGENT_DETAIL_KINDS, value.agentDetail.kind) || !detailId(value.agentDetail.id))) return false
  if (Object.hasOwn(value, 'selectedTab') && !inSet(TABS_SET, value.selectedTab)) return false
  if (Object.hasOwn(value, 'selectedEntity') && (!record(value.selectedEntity) || !keys(value.selectedEntity, 'kind', 'id') || !inSet(ENTITY_KINDS_SET, value.selectedEntity.kind) || !identifier(value.selectedEntity.id))) return false
  if (Object.hasOwn(value, 'controlStates')) {
    if (!Array.isArray(value.controlStates) || value.controlStates.length > UI_DRIVE_OBSERVED_CONTROLS.length) return false
    const ids = new Set<unknown>()
    for (const state of value.controlStates) {
      if (!record(state) || !Object.hasOwn(state, 'id') || !Object.hasOwn(state, 'enabled') || !inSet(OBSERVED_CONTROLS_SET, state.id) || ids.has(state.id) || typeof state.enabled !== 'boolean' || Object.keys(state).some(key => !CONTROL_STATE_KEYS.has(key))) return false
      if (Object.hasOwn(state, 'checked') && typeof state.checked !== 'boolean' && state.checked !== 'mixed') return false
      if (Object.hasOwn(state, 'expanded') && typeof state.expanded !== 'boolean') return false
      if (Object.hasOwn(state, 'selected') && typeof state.selected !== 'boolean') return false
      ids.add(state.id)
    }
  }
  if (Object.hasOwn(value, 'focusedControl') && (!inSet(OBSERVED_CONTROLS_SET, value.focusedControl) || !Array.isArray(value.controlStates) || !value.controlStates.some(state => state.id === value.focusedControl))) return false
  if (Object.hasOwn(value, 'effect') && !inSet(EFFECTS_SET, value.effect)) return false
  if (value.effect === 'text-select' && (!value.visible || value.screen !== 'reports' || value.overlay !== null || stack.length || value.surface !== undefined || value.selection === null)) return false
  if (Object.hasOwn(value, 'surface')) {
    if (!inSet(SURFACES_SET, value.surface) || (value.surface !== value.overlay && !(value.surface === 'menu' && value.overlay === null) && value.surface !== 'context-menu')) return false
  }
  if (value.surface === 'menu') { if (!inSet(MENUS_SET, value.menu)) return false }
  else if (value.surface === 'context-menu') { if (value.menu !== 'context') return false }
  else if (Object.hasOwn(value, 'menu')) return false
  if (Object.hasOwn(value, 'menus')) {
    if (value.overlay !== null || !Array.isArray(value.menus) || value.menus.length > UI_DRIVE_MENUS.length) return false
    const ids = new Set<string>()
    if (!value.menus.every((menu: unknown) => {
      if (!record(menu) || !keys(menu, 'id', 'label') || !identifier(menu.id) || !inSet(MENUS_SET, menu.id) || !printable(menu.label, 1, 128) || !menu.label.trim() || ids.has(menu.id)) return false
      ids.add(menu.id)
      return true
    })) return false
  }
  if (Object.hasOwn(value, 'trail')) {
    if (!Array.isArray(value.trail) || value.trail.length < 1 || value.trail.length > 6 || !value.trail.every((stop: unknown) => record(stop) && keys(stop, 'screen', 'selection') && identifier(stop.screen) && identifierOrNull(stop.selection))) return false
    const current = value.trail.at(-1)
    if (current.screen !== value.screen || current.selection !== value.selection) return false
  }
  if (!Object.hasOwn(value, 'controls')) return true
  if (!Array.isArray(value.controls) || value.controls.length > 128) return false
  const refs = new Set<string>()
  let selected = false
  return value.controls.every((control: unknown) => {
    if (!record(control) || (!CONTROL_REQUIRED_KEYS.every(key => Object.hasOwn(control,key)) || Object.keys(control).some(key => !CONTROL_ALLOWED_KEYS.has(key))) || !isUiDriveRef(control.ref) || refs.has(control.ref)
        || !identifier(control.role) || typeof control.disabled !== 'boolean' || !printable(control.label, 1, 128) || !control.label.trim()) return false
    if (Object.hasOwn(control,'selected')) {
      if (value.surface !== 'spotlight' || control.role !== 'option' || typeof control.selected !== 'boolean' || control.selected && selected) return false
      if (control.selected) selected = true
    }
    if (Object.hasOwn(control, 'gestures') && (!Array.isArray(control.gestures) || control.gestures.length > UI_DRIVE_GESTURES.length || new Set(control.gestures).size !== control.gestures.length || !control.gestures.every((gesture: unknown) => inSet(GESTURES_SET, gesture)))) return false
    if (Object.hasOwn(control,'workflowId') && (value.surface !== 'spotlight' || value.overlay !== 'spotlight' || stack.length !== 1 || stack[0] !== 'spotlight' || control.role !== 'option' || control.disabled || typeof control.workflowId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,63}\/[a-z0-9][a-z0-9._-]{0,79}$/.test(control.workflowId) || !Array.isArray(control.gestures) || !control.gestures.includes('choose'))) return false
    if (Object.hasOwn(control,'integrationTarget') && (Object.hasOwn(control,'workflowId') || value.surface !== 'spotlight' || value.overlay !== 'spotlight' || stack.length !== 1 || stack[0] !== 'spotlight' || control.role !== 'option' || control.disabled || !record(control.integrationTarget) || !keys(control.integrationTarget,'id','screen') || !integrationId(control.integrationTarget.id) || !identifier(control.integrationTarget.screen) || !Array.isArray(control.gestures) || !control.gestures.includes('choose'))) return false
    refs.add(control.ref)
    return true
  })
}
