import { DeviceRequestError, OutboundRelay, PersistentSessionReplayStore, bindRemoteVoice, relayRetryMs } from './remote/relay.ts'
import type { RestrictedActionSeat } from './remote/runtime.ts'
import { settleDecision } from 'hobkin/src/cli/decisions.mjs'
import { isObject as remoteRecord } from '#shared/remote/canonical.ts'
import { RemoteIdentity, type RemoteProtectedStore } from './remote/identity.ts'
import { RemoteOwnerControl, remoteVoiceOwnerHttp } from './remote/access.ts'
import { dictationHttp } from './voice/dictation.ts'
import { HexSetup, packagedHex } from './voice/install-hex.ts'
import { appendScreenDictationContext } from './voice/screen-capture.ts'
import {
  displayLabel,
  fitRemoteConversationPreview,
  safeRemoteActivity,
  safeRemotePreviewText,
  visibleMetadata,
  type RemoteAgentState,
  type RemoteChatTurn,
} from './remote/principal.ts'
import { requireLivePrincipal, type RemoteVoicePrincipal } from './remote/leases.ts'
import {workYoloSettingsHttp} from './work-yolo-settings-http.ts'
import {workYoloReadinessHttp} from './work-yolo-readiness-http.ts'
import { workProjectSetupHttp } from './work-project-setup-http.ts'
import { workProjectDetailHttp } from './work-project-detail-http.ts'
import { workProjectGoalsHttp } from './work-project-goals-http.ts'
import { routineTimingHttp, type RoutineTimingSeat } from './routine-timing-http.ts'
import { voicePreferencesHttp } from './voice/preferences-http.ts'
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, realpathSync, statSync, writeSync } from 'node:fs'
import { modelControlsHttp } from './model-controls-http.ts'
import { providerDefaultsHttp } from './provider-defaults-http.ts'
import { catalogView } from 'hobkin/src/cli/model-controls.mjs'
import { validTeamsSlotRequest, runTeamsSlotRequest } from 'hobkin/src/cli/teams-slot-control.mjs'
import type { TierSetting } from '#shared/tiers/tiers.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { MESSAGE_BYTES, type RemoteEngine } from '#shared/remote/messaging.ts'
import { choicesFromPi } from '#shared/tiers/from-pi.ts'
import { fromHost } from '#shared/tiers/host-tiers.ts'
import { lastPlans as readLastPlans, readPlans as readPlanUsage } from 'hobkin/src/cli/plan-usage.mjs'
import { agentClosing } from './remote/closing.ts'
import { moment, phoneRows, RemoteContents, usageItemFromReading } from './remote/contents.ts'
import { PhoneHistory } from './remote/history.ts'
import { isOut, Subagents } from './remote/subagents.ts'
import { RemoteFiles } from './remote/files.ts'
import { PhoneFiles } from './remote/uploads.ts'
import { RelayDay } from './remote/allowance.ts'
import { launchItem, legacyStartFolder, startFor, type LaunchSources } from './remote/launch.ts'
import { Once } from './remote/once.ts'
import type { PhoneSeat } from './remote/phone.ts'
import type { ApplePush } from './remote/apple-push.ts'
import { PhoneNotices, type PhoneNoticesOptions } from './remote/notices.ts'
import { isAbsolute, join } from 'node:path'
import { offlineVerifier } from 'hobkin/src/cli/work/offline-readiness.mjs'
import { loadConfig, nativeBrowserEnabled, setNativeBrowser } from 'hobkin/src/cli/config.mjs'
import { routineBrowserForAgent, routineBrowserForToken } from 'hobkin/src/cli/routine-browser.mjs'
import { registerHostServerPort } from '../../integrations/browser/host/places.ts'
import type { RawData, WebSocket } from 'ws'
import { CLOSE, PROTOCOL_VERSION, type ClientMessage, type HelloMessage, type HostMessage, type OwnerState } from '#shared/protocol/messages.ts'
import type { ChatMessage, RunSummary, WireSnapshot } from '#shared/protocol/snapshot.ts'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import { canChatSignIn, latestChatAuthFailure } from '#shared/protocol/signin.ts'
import { preOwnerSetupEpoch } from '#shared/protocol/setup-admission.ts'
import { shownFacts } from '#shared/protocol/timings.ts'
import type { StopExecutionArgs, StopExecutionReceipt } from '#shared/commands/registry.ts'
import type { DurableHobkins, HobkinApplication } from 'hobkin/src/cli/application.mjs'
import { APP_ORIGIN, createToken, DEV_UI_ORIGIN } from './access.ts'
import { internetReachable } from './internet.ts'
import { systemMetrics } from './system-metrics.ts'
import { usageFacts, windowMessageFacts } from './usage-facts.ts'
import { Backups, type Archiver } from './backup.ts'
import { nativeBackupGuard, nativeBackupInventory } from './native-backup-recovery.ts'
import { agentImages, Attachments } from './attachments.ts'
import { appStateHandlers } from './app-state.ts'
import { createClientTool } from './client-tool.ts'
import { KeptAcpSessions } from './antigravity/acp-client.ts'
import { AntigravityCommands } from './antigravity/commands.ts'
import { antigravityModels, antigravityStatus, findAgy } from './antigravity/install.ts'
import { AntigravityMcpBridge } from './antigravity/mcp-bridge.ts'
import { AntigravityRuns } from './antigravity/runs.ts'
import { AntigravitySettingsFile } from './antigravity/settings.ts'
import { AntigravitySubagents } from './antigravity/subagents.ts'
import { claudeStatus, findClaude } from './claude-code/install.ts'
import { ClaudeCommands } from './claude-code/commands.ts'
import { ContextWindows } from './claude-code/context-windows.ts'
import { ClaudeRuns } from './claude-code/runs.ts'
import { ClaudeCodeSettingsFile } from './claude-code/settings.ts'
import type { AntigravityStatus } from '#shared/protocol/antigravity.ts'
import type { ClaudeCodeStatus } from '#shared/protocol/claude-code.ts'
import { TIER_IDS, type TierId } from '#shared/tiers/tiers.ts'
import type { PiSetup } from '#shared/protocol/setup.ts'
import { bundledPiSetup, piSetupHandlers, refuseInstall } from './pi/install.ts'
import { configDeps, configLauncher, useLauncher } from './setup-launcher.ts'
import { nodeBin } from './pi/node.ts'
import { profileHandlers } from './profile.ts'
import { directionsHandlers } from './directions.ts'
import { directionsControlHttp } from './directions-control-http.ts'
import { backupControlHttp } from './backup-control-http.ts'
import { projectsHandlers } from './projects-folder.ts'
import { setupAnswerHandlers } from './setup-answers.ts'
import { usageUploadHandlers } from './usage-upload.ts'
import { setupWorkHandlers } from './setup-work.ts'
import { setupWatcherHandlers } from './setup-watchers.ts'
import { runCommand, Unavailable, type HostHandlers } from './commands.ts'
import { IntegrationHost, type IntegrationModule } from './integration-host.ts'
import { ReplyAudio } from './reply-audio.ts'
import { VoiceBridge, projectSnapshotAgents, type ObservedHostSnapshot } from './voice/bridge.ts'
import { createHostVoiceBrainFactory } from './voice/brain.ts'
import type { ObservedMainMessage } from './voice/companion.ts'
import { voiceRecentChat, voiceRuns } from './voice/tools.ts'
import { GeminiKeyStore } from './voice/credentials.ts'
import { AudioNotes } from './audio-notes.ts'
import { VoiceSettingsFile } from './voice/settings.ts'
import { VoiceTranscriptStore } from './voice/transcripts.ts'
import { ToolCallWatcher } from './tool-calls.ts'
import { startOf, workflowHandlers, workflowsHttp, bindWorkflowTarget, offerWorkflowTarget, WorkflowObservations } from './workflows.ts'
import type { JobActivity } from '#shared/protocol/activity.ts'
import { openablePath } from './files.ts'
import { PreviewReader } from './preview-reader.ts'
import { execFileSync } from 'node:child_process'
import { hostCode, keptByApp, startCodeReload } from './code-age.ts'
import { HostSpeechHold } from './speech-hold.ts'
import { nativeBlogIllustration } from './blog-illustration.ts'
import { NewVersion, REPO, versionHandlers } from './new-version.ts'
import { SourceUpdaterRecord } from './source-updater-owner.ts'
import { MergedPulls } from './merged-pulls.ts'
import { History } from './history.ts'
import { Titles, titleHobkins } from './titles.ts'
import { AgentBriefs } from './agent-briefs.ts'
import { fastTier, piModelRunner } from './review/agent.ts'
import { mainImage } from './message-images.ts'
import { readJobSession } from './job-session.ts'
import { olderStepsHandlers } from './older-steps.ts'
import { runtimeDocument } from './runtime-reader.ts'
import { teamsReportHandlers } from './teams-report.ts'
import { removeHostFile, runningHost, writeHostFile } from './host-file.ts'
import { Integrations, type McpSource } from './integrations.ts'
import { piMcpSourceFor } from './integrations-pi.ts'
import { PiExtensions } from './pi-extensions.ts'
import { piExtensionSourceFor, piSkillSourceFor } from './pi-resources.ts'
import { Skills } from './skills.ts'
import { profileOptions, profileRouting } from '#shared/tiers/profiles.ts'
import { checkCatalog, compareProfiles } from './model-profiles.ts'
import { whyNotUsable } from './main-model.ts'
import { folderPickHandlers } from './folder-pick.ts'
import { openableUrl } from './open.ts'
import { DesktopPi } from './pi/desktop.ts'
import type { LiveModelAccess, ModelAccess } from './model-access.ts'
import { HomeOwner } from './owner.ts'
import { Questions, filedDetails } from './questions.ts'
import { scriptedModelAccess } from './scripted-access.ts'
import type { ScriptedOptions } from './scripted.ts'
import { listen, parseRequestUrl, socketUrl, type HostServer } from './server.ts'
import { retryableAccess, SignIn } from './signin.ts'
import { SlashCommands, slashAgent } from './slash.ts'
import { StateSync } from './state-sync.ts'
import { readsOf, Windows } from './windows.ts'
import { TurnRelay } from './turn-relay.ts'
import { ActivityKeeper } from './activity.ts'
import { agentHandlers } from './agents.ts'
import { BackgroundCommandReader, backgroundCommandHandlers, backgroundCommandOperationsOf } from './background-commands.ts'
import { AgentScheduleReader, scheduleEnvironmentOf, scheduleHandlers, scheduleOperationsOf, scheduleRunsOf } from './schedules.ts'
import { memoryHandlers, memoryOperationsAt } from './memories.ts'
import { endHobkin, hobkinHandlers, type HobkinsSeat } from './hobkins.ts'
import { autoresearchHandlers, autoresearchMissing } from './autoresearch.ts'
import { routineHandlers } from './routines.ts'
import { routineTemplateHandlers } from './routine-templates.ts'
import { appearanceRequest, loadHostAppearance } from './appearance-host.ts'
import { UiSettingsFile } from './ui-settings-file.ts'
import { readThemeImage, readThemeScene } from './appearance-file.ts'
import { appearanceSession } from './appearance-session.ts'
import { serveThemeScene } from './theme-scene.ts'
import * as canvasStore from 'hobkin/src/cli/canvas.mjs'
import { recordEvent } from 'hobkin/src/cli/events.mjs'
import { Canvases, canvasHandlers } from './canvases.ts'
import * as widgetStore from 'hobkin/src/cli/widgets.mjs'
import { HomeWidgets, widgetHandlers } from './home-widgets.ts'
import { Nudges } from './nudge.ts'
import { UiDrive } from './ui-drive.ts'
import { ReminderOperator, reminderReportAvailable, type ReminderSeat } from './reminder-operator.ts'
import { reminderOperatorHttp } from './reminder-operator-http.ts'
import { uiDriveHttp } from './ui-drive-http.ts'
import { catalogReader } from './catalog-read.ts'
import { uiPreferencesHttp } from './ui-preferences-http.ts'
import { preferenceWindowObserver } from './ui-preferences-window.ts'
import { agentInventoryHttp, activeAgentIdentity } from './agent-inventory-http.ts'
import { decisionOperatorHttp, DecisionOperator } from './decision-operator.ts'
import { actionOperatorSeat } from './action-operator-seat.ts'
import { agentReplyHttp, type ReplySeat } from './agent-reply-control.ts'
import { agentChildHttp, type ChildSeat } from './agent-child-control.ts'
import { agentScheduleCancelHttp, type ScheduleCancelSeat } from './agent-schedule-control.ts'
import { historyDiscoveryHttp } from './history-discovery-http.ts'
import { agentOperatorSeat } from './agent-operator-seat.ts'
import { chatSendHttp } from './chat-send-http.ts'
import { agentLifecycleHttp } from './agent-lifecycle-http.ts'
import { agentLaunchHttp } from './agent-launch-http.ts'
import { integrationInventoryHttp } from './integration-inventory-http.ts'
import { integrationCollectionsHttp } from './integration-collections-http.ts'
import { githubOperatorHttp } from './github-operator-http.ts'
import { IntegrationControl, integrationConfirmation } from './integration-control.ts'
import { integrationControlHttp } from './integration-control-http.ts'
import { decisionHandlers } from './decisions.ts'
import { actionDismissalHandlers } from './action-dismissals.ts'
import { isSnapshotReportRead, markAllReportsReadForVoice, reportHandlers } from './reports.ts'
import { reportOutlineHttp } from './report-outline-http.ts'
import { listActionItems, readActionDecisions } from 'hobkin/src/cli/pending-read.mjs'
import type { ActionItemListResult } from 'hobkin/src/cli/action-item-tool.mjs'
import { ReminderReader, reminderHandlers, resolveReminder } from './reminders.ts'
import { loadProofRuntime, proofHandlers, ProofsKeeper } from './proofs.ts'
import { LudicrousKeeper, ludicrousHandlers } from './ludicrous.ts'
import { ludicrousPlanHttp } from './ludicrous-plan-http.ts'
import { hasLudicrousOperations, LudicrousOperations } from './ludicrous-operations.ts'
import { ludicrousOperationsHttp } from './ludicrous-operations-http.ts'
import { OperatorHome } from './operator-home.ts'
import { McpOperator } from './mcp-operator.ts'
import { mcpOperatorHttp } from './mcp-operator-http.ts'
import { poolHandlers } from './pool.ts'
import { proofToolsHandlers } from './setup-proof.ts'
import { setupNeedsHandlers } from './setup-needs.ts'
import { ghBuild } from './setup/gh.ts'
import { programSetup, type ProgramInstallers } from './setup/programs.ts'
import type { ProgramSignIns } from './setup/sign-in.ts'
import { homeEvidence, workFrom, workHandlers } from './work.ts'
import { goalHandlers } from './work-goals.ts'
import { workQueueHandlers } from './work-queue.ts'
import { workInspectHttp } from './work-inspect-http.ts'
import { finishedActionHttp } from './finished-action-http.ts'
import { FinishedActionControl } from './finished-action-control.ts'
import { workMetricsHttp } from './work-metrics-http.ts'
import { WorkControl, type WorkControlSeat } from './work-control.ts'
import { workControlHttp } from './work-control-http.ts'
import { confirmationSheet, type ConfirmationPrompt } from './confirm-sheet.ts'
import { reportSettingsHttp } from './report-settings-http.ts'
import { dreamConfigHttp } from './dream-config-http.ts'
import { guideHandlers } from './work-guide.ts'
import { localTestOf } from './local-test.ts'
import { catchUpHandlers } from './report-catch-up.ts'
import { dreamHandlers } from './dream.ts'
import { newProjectHandlers } from './work-new-project.ts'
import { metricsReader } from './metrics.ts'
import { workReader } from './work-items.ts'
import type { GhCall } from './review/gh.ts'
import { reviewBrief } from './review/guide.ts'
import { hostReviews, refreshFacts, reviewHandlers, stackFacts, syncPullGrades, toPrepare } from './review/seat.ts'
import { mergeFixPrompt, mergeFixTitle, type BackgroundMergeSeat, type MergeFixEnd } from './review/merge-queue.ts'
import { refreshHandlers } from './review/refresh-code.ts'
import { discussHandlers, reviewAgentOf } from './review/discuss.ts'
import { descriptionHandlers, ghTokenOf } from './review/description.ts'
import { conflictRequest } from '#shared/review/conflict.ts'
import { takeAgentRequests, type AgentRequestsSeat } from './review/agent-requests.ts'
import { stackService } from './review/stack.ts'
import { reviewVerdictHttp } from './review/verdict-operator.ts'
import { reviewPreparationHttp } from './review/prepare-operator.ts'
import { pullsOf } from './review/rules.ts'

declare module 'hobkin/src/cli/decisions.mjs' {
  /** Marks a single decision done in its journal. Never invokes its delivery/execution handler. */
  export function settleDecision(root:string,id:string,evidence:string,now?:number):void
}

export interface HostOptions {
  /** The Hobkin home to serve. */
  root: string
  /** Use the real model. Otherwise the model and the job runner are scripted. */
  live?: boolean
  /** Dedicated outbound remote transport; never a window socket. */
  remoteRelay?: OutboundRelay
  remoteProtectedStore?: RemoteProtectedStore
  /** Optional voice credential store (for tests isolating proxy/key resolution from ~/.zshrc). */
  voiceKeys?: GeminiKeyStore
  /** Optional provenance-enforcing executor. Never substitute the main owner tool or chat seat. */
  remoteRestrictedActions?: RestrictedActionSeat
  /**
   * The way to the user's iPhone through Apple, or null without the developer's key, and who is at this Mac
   * (104-phone-notifications). Only the entry passes them, for a live host, and no phone is told anything without them.
   */
  phoneNotices?: { apple: () => Promise<Pick<ApplePush, 'send'> | null>; use: PhoneNoticesOptions['use'] }
  /** The root is the home the terminal app uses. */
  real?: boolean
  /** Serve the development UI in a plain browser. */
  dev?: boolean
  /** 0 picks a free port. */
  port?: number
  origins?: readonly string[]
  scripted?: ScriptedOptions
  /** How often to look whether another owner released the home. */
  lockRetryMs?: number
  /** Pi's model access. A live host uses Pi's own. A scripted host lists a scripted set of Pi's providers. */
  access?: () => Promise<ModelAccess>
  /** Opens the page to approve a sign-in on. */
  openUrl?: (url: string) => void
  /** The macOS Keychain route for API keys works here. */
  keychain?: boolean
  /** A cap on how long a question nobody waits on stays up. Hobkin's own thirty seconds apply without it. */
  questionWaitMs?: number
  /** What the host finds of the `claude` CLI (033-claude-code-agents). The real lookup runs `claude` when not given. */
  claudeStatus?: () => Promise<ClaudeCodeStatus>
  /** What the host finds of the `agy` CLI (092-antigravity-cli). The real lookup runs `agy` when not given. */
  antigravityStatus?: () => Promise<AntigravityStatus>
  /** What the host finds of Pi for the first-run setup (025-onboarding). The real lookup runs `pi` when not given. */
  piSetup?: () => Promise<PiSetup>
  /** Only the desktop entry enables automatic discovery on this Mac's login PATH. */
  desktopPi?: DesktopPi
  /**
   * Install the pinned Pi, and one of Hobkin's Pi packages by name. They change the Mac outside the app, so a host
   * refuses without them, and only the entry (`main.ts`) passes the real ones, for a live host.
   */
  installPi?: () => Promise<void>
  installPiPackage?: (name: string) => Promise<void>
  /** Install a Node of Hobkin's own, for a Mac without npm. Only the entry passes it, for a live host, and without it none is offered. */
  installNode?: () => Promise<void>
  /** Ask the login shell for its PATH again when the setup finds no Pi or no npm. Only the entry passes it, so a test never asks a real shell. */
  refreshPath?: () => Promise<boolean>
  /**
   * Set up the TLA+ tools in Hobkin's home, as the first-run setup does by default (050-tla-proofs). It downloads, so
   * only the entry passes the real one (`setupProofTools`), for a live host, and a host without it sets up nothing.
   */
  installProofTools?: (home: string) => Promise<unknown>
  /**
   * Install git, gh, Claude Code and qmd from the setup's review (025-onboarding). They change the Mac, so only the
   * entry passes them, for a live host, and a host without one offers the line to copy instead.
   */
  installPrograms?: ProgramInstallers
  /** Run gh's and Claude Code's own sign-ins from the setup's review. Only the entry passes them, for a live host. */
  programSignIns?: ProgramSignIns
  /**
   * The setup's reads and installs as a simulated new Mac answers them (`simulate-new-mac.ts`), in place of the host's
   * own. Only the entry passes them, for --simulate-new-mac on the scripted model.
   */
  simulation?: HostHandlers
  /**
   * gh for Change Review: it reads pull requests, and a live host posts a verdict the user confirmed. Without it a
   * pull request reads as the sample change and nothing is posted. The entry passes it for --live and --github.
   */
  reviewGh?: GhCall
  /** Opens a web or mail address in the system's default app (`system.open`). Nothing opens when not given; the entry passes the real one. */
  openSystem?: (url: string) => void
  /** Opens a file in the system's default app (`file.open`). Nothing opens when not given. */
  openFile?: (path: string, pdfInChrome?: boolean) => void
  /** Opens a checked HTML file in the system web browser, not its file association. */
  openHtml?: (path: string) => void | Promise<void>
  /** Shows the Mac's folder chooser (`work.folder.pick`). No chooser shows when not given: the answer is no folder. The entry passes the real one. */
  pickFolder?: () => Promise<string | null>
  /**
   * Where Integrations reads and writes MCP servers (023-integrations). Pi's own code over Pi's configuration when not
   * given: for a live host Pi's own folder, and for a scripted one the folder in PI_CODING_AGENT_DIR or the agent
   * folder in its home, never ~/.pi/agent.
   */
  integrations?: () => Promise<McpSource>
  /** Where the integrations are found (spec 064): a folder holding one folder each, or their code ready made. The repository's `integrations/` when not given. */
  integrationFolder?: string | readonly IntegrationModule[]
  /** What a test hands each integration, by its id (`HostContext.options`). */
  integrationOptions?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
  /** Where backups of the home and their settings are kept. Beside the home (`<home>-backups`) when not given. Never inside it. */
  backupsDir?: string
  /** The zip tool, for tests. */
  backupArchiver?: Archiver
  log?: (line: string) => void
}

export interface RunningHost {
  root: string
  port: number
  token: string
  url: string
  /** Stops Hobkin, releases the home and closes every connection. */
  close(): Promise<void>
}

/** Capture before dispatch: a replacement app must never inherit an earlier request. */
export async function stopExecution(owner: Pick<HomeOwner, 'captureExecution'>, args: StopExecutionArgs): Promise<StopExecutionReceipt> {
  const captured = owner.captureExecution()
  const { home, epoch, kind, runId, agentId, generation } = args.target
  const { mode, attemptId, how } = args
  if (!captured || home !== captured.home || epoch !== captured.epoch) throw new Unavailable('That execution belongs to a previous app or another home.')
  const target = { home: captured.home, epoch: captured.epoch, kind, runId, ...(agentId ? { agentId } : {}), ...(generation ? { generation } : {}) }
  const receipt = await captured.app.stopExecution({ kind, runId, ...(agentId ? { agentId } : {}), ...(generation ? { generation } : {}), mode, attemptId, ...(how ? { how } : {}) })
  if (receipt?.target?.kind !== kind || receipt.target.runId !== runId || receipt.target.agentId !== agentId || receipt.target.generation !== generation || receipt.mode !== mode || receipt.attemptId !== attemptId) {
    throw Error('The execution receipt does not match the captured request.')
  }
  return { ...receipt, target }
}

/**
 * The user's stop of the main turn: what it never read, or null when no turn ran. A stop can wait up to thirty seconds, and one that
 * gets no answer is unconfirmed, so asking again is the way on.
 */
async function interruptMain(app: Pick<HobkinApplication, 'interrupt'>): Promise<string[] | null> {
  return app.interrupt().catch((error: unknown) => {
    if ((error as { code?: string } | null)?.code === 'STOP_UNCONFIRMED') throw Error('Hobkin has not confirmed the stop yet. Press Esc twice to ask again.')
    throw error
  })
}

/** The most jobs one window may watch at once. */
const MAX_WATCHED = 1000

/** A watch message's jobs: a list of run ids, and not too many. */
const watchedJobs = (jobs: unknown): jobs is string[] =>
  Array.isArray(jobs) && jobs.length <= MAX_WATCHED && jobs.every((job) => typeof job === 'string' && job.length <= 200)

const whyNotLive = (owner: OwnerState): string => {
  if (owner.state === 'failed') return `Hobkin could not start: ${owner.message}`
  return 'Hobkin is still starting.'
}

/**
 * The host: Hobkin's application for one home, behind a WebSocket on this machine.
 * It sends Hobkin's state as it changes and runs the commands a UI sends back.
 */
/** Every run's activity in the snapshot, without the main chat's own, which comes from Pi's events. */
function jobActivityOf(snapshot: object | null): JobActivity | undefined {
  const activity = (snapshot as { jobActivity?: unknown } | null)?.jobActivity
  return activity && typeof activity === 'object' ? (activity as JobActivity) : undefined
}

/** The command line of the process that started this one, or nothing when it cannot be read. */
function parentCommand(): string {
  try {
    return execFileSync('ps', ['-o', 'command=', '-p', String(process.ppid)], { encoding: 'utf8', timeout: 2000 })
  } catch {
    return ''
  }
}

// The optional private in-process fixture is restricted to the scripted model; there is no CLI, environment or request switch.
export function scriptedChatConfirmation(options: Pick<HostOptions, 'live' | 'real' | 'scripted'>, confirmation?: ConfirmationPrompt): ConfirmationPrompt | undefined {
  return !options.live && !options.real && options.scripted ? confirmation : undefined
}

export async function startHost(options: HostOptions, testChatConfirmation?: ConfirmationPrompt): Promise<RunningHost> {
  // When this host loaded its code, to tell when the code on disk is newer.
  const startedAt = Date.now()
  const { root, live = false, real = false, dev = false, port = 0, log = () => {} } = options
  const other = runningHost(root)
  if (other) throw Error(`A host is already serving ${root} (process ${other.pid}).`)
  // The app keeps this host when it starts another once this one ends, so this one can restart onto newer code.
  const desktop = (dev || (live && real)) && keptByApp(parentCommand())
  const kept = dev && desktop
  // A copy run from git hears of a new version on GitHub (077-new-version).
  const versions = new NewVersion({ repo: REPO, looks: live })
  const sourceUpdater = new SourceUpdaterRecord(versions.repo)

  const token = createToken()
  const expectedBrowserBearer = Buffer.from(`Bearer ${token}`)
  const turns = new TurnRelay()
  // Each tool call of the main conversation and of the runs, given to the integrations once as it starts and once as it ends.
  const toolCalls = new ToolCallWatcher((call) => integrationHost?.toolCall(call), { skipFirstLook: true })
  let server: HostServer | null = null

  const send = (socket: WebSocket, message: HostMessage) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(message))
  }
  // Window sockets (`/` only — never `/voice`, which speaks its own protocol).
  const windowSockets = new Set<WebSocket>()
  // One encoding for every window connected.
  const broadcast = (message: HostMessage) => {
    const open = [...windowSockets].filter((socket) => socket.readyState === socket.OPEN)
    if (!open.length) return
    const text = JSON.stringify(message)
    for (const socket of open) socket.send(text)
  }
  const hex = packagedHex({ live, real, dev, repo: REPO, platform: process.platform, arch: process.arch })
    ? new HexSetup({ changed: (state, progress) => broadcast({ type: 'hex', state, progress }) }) : null
  const onAgentRequestFailure = () => broadcast({ type: 'agent-request-failed' })
  // The integrations the host runs, loaded below once what they read is there. Until then there are none.
  let integrationHost: IntegrationHost | null = null
  const knownPulls = () => integrationHost?.pulls() ?? null
  let voiceBridge: VoiceBridge | null = null
  let syncRemoteOwner: (()=>void) | undefined
  let phoneNotices: PhoneNotices | null = null
  let agentBriefs: AgentBriefs | null = null
  let lastPrewarmedHobkins: readonly HobkinSummary[] | undefined = undefined
  const hobkinWatchers = new Set<(hobkins: readonly HobkinSummary[]) => void>()
  let lastWatchedWork: unknown = undefined
  let lastWatchedPulls: unknown = undefined
  let watchedOnce = false
  const publish = () => {
    // A part may notify from its factory. The first full state collects that change once startup is complete.
    if (!server) return
    syncRemoteOwner?.()
    const now = facts()
    windows.publish(now)
    // The runs' tool calls are in their feeds, which move with the snapshot.
    if (integrationHost?.hearsToolCalls()) toolCalls.activity(jobActivityOf(owner.snapshot))
    // Observe finished work; only YOLO candidates and opted-in pull requests enter automatic preparation.
    const pulls = knownPulls()
    if (!watchedOnce || now.work !== lastWatchedWork || pulls !== lastWatchedPulls) {
      watchedOnce = true
      lastWatchedWork = now.work
      lastWatchedPulls = pulls
      void syncPullGrades(reviews, now.work)
      reviews.watch(toPrepare(now.work, pulls, { pulls: pullsOf(now.work?.yolo?.rules, now.work?.workload?.reviewPulls) }), undefined, { knownPulls: pulls })
    }
    // Push background agent completions & questions into an active voice session (zero overhead when voice is closed).
    if (voiceBridge?.isActive) voiceBridge.observeHostState(mergedRemoteSnapshot())
    // Pre-warm cached two-line briefs for waiting, unseen durable Hobkins only when the Hobkins list changes.
    const currentHobkins = now.snapshot?.hobkins
    if (currentHobkins && currentHobkins !== lastPrewarmedHobkins) {
      lastPrewarmedHobkins = currentHobkins
      agentBriefs?.prewarm(currentHobkins, { focused: user.focused })
      for (const watch of hobkinWatchers) {
        try { watch(currentHobkins) } catch (error) { log(`Hobkin watcher failed: ${error}`) }
      }
    }
  }
  const connected = () => [...windowSockets].some((socket) => socket.readyState === socket.OPEN)

  const attachments = new Attachments()
  // What the UI last said about the user. Hobkin asks only someone who is there (`isPresent` in its `src/cli/pending.mjs`).
  const user = { focused: false, typing: false, seenAt: 0 }
  const questions = new Questions({
    onChange: (question) => broadcast({ type: 'ask', question }),
    canShow: connected,
    typing: () => user.typing,
    maxWaitMs: options.questionWaitMs,
    // Hobkin passes on only the words of a filed question. Who filed it, why, what they recommend and what its card says is on record.
    describe: ({ question }) => {
      const filed = owner.filedQuestion(question)
      return filed ? filedDetails(filed) : {}
    },
  })

  // Never open a personal SDK before the desktop has checked for a launcher. An empty catalog is
  // temporary: the same host must see the user's installation or command without a restart.
  const desktopPi = live && !options.access
    ? options.desktopPi ?? new DesktopPi({ root, find: () => null, local: () => 'bundled' })
    : null
  const access = desktopPi ? () => desktopPi.access() : retryableAccess(options.access ?? (() => scriptedModelAccess()))

  // Hobkin reaches the app through one tool, which runs the same commands a click does (`013-hobkin-access`).
  // What Hobkin's own agent asks of the reviews takes its turn in a repository's line and counts toward the day's
  // number, as the background does: only the window's ask is the user's (`058-review-turns-and-ratings`).
  const client = createClientTool({
    run: (name, args, signal) => runCommand({
      ...handlers, ...reviewHandlers(reviews, 'hobkin', knownPulls), ...integrationHost?.handlers(),
      ...(name === 'models.profiles' ? { 'models.profiles': profilesFor(signal) } : {}),
    }, name, args, integrationHost?.hooks('hobkin'), log),
  })

  // Load optional styling before any owner startup; canonical data comes from root admission.
  const appearance = await loadHostAppearance(root, publish, log)
  /** How Hobkin's other agents use Claude Code (033-claude-code-agents), kept beside the custom theme in the home's data root. */
  const { resolveDataRoot } = await import('hobkin/src/cli/migration/admission.mjs')
  const dataRootPath = resolveDataRoot(root)
  const useNativeBrowser = () => nativeBrowserEnabled(owner?.app?.runtime.directory ?? dataRootPath)
  const claudeCode = new ClaudeCodeSettingsFile(dataRootPath)
  const antigravity = new AntigravitySettingsFile(dataRootPath)
  // The window each model last reported, which a run on Claude Code shows until it reports its own (083-context-meter).
  const contextWindows = new ContextWindows(dataRootPath)
  // The runs sent to Claude Code & Antigravity CLI, persisted boundedly across restarts so marks survive host reloads.
  const claudeRuns = new ClaudeRuns({ onChange: publish, file: join(dataRootPath, 'client', 'claude-runs.json') })
  const antigravityRuns = new AntigravityRuns({ onChange: publish, file: join(dataRootPath, 'client', 'antigravity-runs.json') })
  const keptAcp = new KeptAcpSessions()
  const antigravitySubagents = new AntigravitySubagents({ onChange: publish })
  const antigravityCommands = new AntigravityCommands({ findAgy })
  const antigravityMcp = new AntigravityMcpBridge(() => integrationHost?.runtimeOption() ?? null)
  // The schedules agents keep for themselves (056-agent-schedules), read without trust on their way to the window.
  const agentSchedules = new AgentScheduleReader()
  // The commands agents run in the background (109-background-commands), read the same way.
  const backgroundCommands = new BackgroundCommandReader()
  // CLI provider reads may reuse a recent native observation, but must never start
  // a provider process to obtain one. Tie the observation to the executable identity.
  const fileIdentity = (file: string | null) => {
    if (!real || !live || !file) return null
    try { const stat = statSync(file, { bigint: true }); return `${file}:${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}` } catch { return null }
  }
  const executableIdentity = (find: () => string | null) => {
    if (!real || !live) return null
    return fileIdentity(find())
  }
  let claudeObserved: { identity:string; at:number; signedIn:boolean|null } | null = null
  let agyObserved: { identity:string; at:number; signedIn:boolean|null; models:AntigravityStatus['models'] } | null = null
  const lookUpClaude = async () => {
    const file = options.claudeStatus ? null : findClaude()
    const identity = options.claudeStatus ? executableIdentity(findClaude) : fileIdentity(file)
    const status = await (options.claudeStatus ?? (() => claudeStatus({ find: () => file })))()
    const after = options.claudeStatus ? executableIdentity(findClaude) : fileIdentity(file)
    if (identity && identity === after && status.installed) claudeObserved = { identity, at: Date.now(), signedIn: status.signedIn }
    else claudeObserved = null
    return status
  }
  const lookUpAntigravity = async () => {
    const file = options.antigravityStatus ? null : findAgy()
    const identity = options.antigravityStatus ? executableIdentity(findAgy) : fileIdentity(file)
    const status = await (options.antigravityStatus ?? (() => antigravityStatus({ find: () => file })))()
    const after = options.antigravityStatus ? executableIdentity(findAgy) : fileIdentity(file)
    if (identity && identity === after && status.installed) agyObserved = { identity, at: Date.now(), signedIn: status.signedIn, models: status.models }
    else agyObserved = null
    return status
  }
  const lookUpAntigravityModels = async () => (
    options.antigravityStatus ? (await lookUpAntigravity()).models : antigravityModels({ find: findAgy })
  )
  // What the setup's review installs and signs in on a press. GitHub builds gh for a Mac's chips, and Apple's installer is a Mac's.
  const programs = programSetup({
    live,
    installers: options.installPrograms ?? {},
    installable: (name) => (name === 'gh' ? ghBuild() !== null : name !== 'git' || process.platform === 'darwin'),
    signIns: options.programSignIns,
  })
  let checkingCheckout = false
  let startedEvidence = false
  const startEvidence = () => {
    if (!startedEvidence && owner.snapshot && connected()) {
      startedEvidence = true
      void mergedPulls?.read()
    }
  }
  let canvasApp: HomeOwner['app'] = null
  const owner = new HomeOwner({
    root,
    live,
    real,
    scripted: options.scripted,
    retryMs: options.lockRetryMs,
    onChange: () => {
      // Send the recovered pages with the first live snapshot, not on a later watch tick.
      if (canvasApp !== owner.app) {
        canvasApp = owner.app
        canvases.refresh({ notify: false })
      }
      publish()
      startEvidence()
    },
    onAgentRequestFailure,
    onSessionEvent: (event) => {
      const message = turns.accept(event)
      if (message) broadcast(message)
      if (integrationHost?.hearsToolCalls()) toolCalls.event(event)
    },
    frontEnd: {
      askQuestion: questions.ask,
      presence: () => ({ seenAt: user.seenAt, away: !user.focused || !connected(), occupied: user.typing || questions.current() !== null }),
      clipboard: attachments.clipboard,
      phone: {
        ready: () => phoneNotices?.isReady ?? false,
        tell: async (from, words) => {
          if (!phoneNotices) throw new Unavailable('Nothing was sent: Hobkin is still starting. Say it in your answer.')
          return phoneNotices.tell(from, words)
        },
      },
      reminders: {
        list: () => reminders().entries.filter((entry) => entry.status === 'pending-confirmation'),
        resolve: (id, status) => {
          const home = owner.app?.runtime.directory ?? resolveDataRoot(root)
          resolveReminder(home, id, status)
          publish()
          return { ok: true }
        },
      },
    },
    tools: [client],
    // What the integrations give agents (tools, hooks on tool calls, workflows), read as Hobkin opens.
    integrations: () => integrationHost?.runtimeOption() ?? null,
    modelRuntime: live ? async () => ((await access()) as Partial<LiveModelAccess>).runtime : undefined,
    antigravitySlotModels: async () => {
      const observed = agyObserved
      return observed?.signedIn === true && Date.now() - observed.at < 60_000 && observed.identity === executableIdentity(findAgy) ? observed.models : []
    },
    claudeCode: {
      settings: () => claudeCode.read(),
      findClaude,
      ask: questions.ask,
      ...(desktop && real && live && process.env.HOBKIN_WORK_START_PIPE === '1' ? {
        confirmAgySlotEdit: async ({ name, file }, signal) => await confirmSheet?.confirm({
          from: 'Antigravity', question: `Allow ${name} to edit once?`, detail: file, approveLabel: 'Allow once', cancelLabel: 'Deny',
        }, signal) === true,
      } : {}),
      runs: claudeRuns,
      windows: contextWindows,
      mcp: antigravityMcp,
      nativeBrowser: useNativeBrowser,
      // A run on Claude Code keeps its schedules through `hobkin schedule`, with a token Hobkin gives it (056-agent-schedules).
      scheduling: (harnessId, options) => scheduleEnvironmentOf(owner.app, harnessId, options),
      antigravity: {
        settings: () => antigravity.read(),
        findAgy,
        runs: antigravityRuns,
        kept: keptAcp,
        subagents: antigravitySubagents,
        commands: antigravityCommands,
        mcp: antigravityMcp,
        nativeBrowser: useNativeBrowser,
      },
    },
  })
  const customTheme = appearanceSession(
    { captureExecution: () => live ? owner.captureExecution() : null },
    appearance,
  )
  let setupOwnerStarted = false
  let setupSignInStatus: string = 'unknown'
  let setupSignInGeneration = 0
  const signIn = new SignIn({
    access,
    // Nothing opens the user's browser unless the caller hands an opener in: only a live host does (main.ts).
    // A test or a scripted host that forgets one opens nothing.
    openUrl: options.openUrl ?? (() => {}),
    log,
    keychain: options.keychain ?? process.platform === 'darwin',
    onChange: () => {
      if (setupSignInStatus !== signIn.state.status) {
        setupSignInStatus = signIn.state.status
        setupSignInGeneration++
      }
      publish()
      openWhenReady()
    },
  })
  // A real model needs an account before Hobkin can open its conversation. The script answers anyone.
  const openWhenReady = () => {
    if (!live || signIn.state.status === 'signed-in') {
      setupOwnerStarted = true
      owner.start()
    }
  }
  // Integrations reads Pi's MCP servers only when asked, through Pi's own code, and hides their secrets before anything is sent.
  // TLA+ proof runs, read from Hobkin's home when its files change (050-tla-proofs).
  // The finished changes that still wait for the user keep their newest check in the slice, however many runs came after it.
  // `workOf` is made below and read only when the keeper scans.
  const waitingChanges = () => {
    const work = owner.snapshot ? workOf(owner.snapshot) : null
    const changes = work?.finished.flatMap((group) => group.changes) ?? []
    return changes.map((change) => ({ project: change.slug, item: change.item }))
  }
  const proofs = new ProofsKeeper({ home: () => owner.app?.runtime.directory ?? null, onChange: () => publish(), waiting: waitingChanges })
  // Ludicrous mode's run, read from Hobkin's conductor at most once a second (076-ludicrous-mode).
  const ludicrous = new LudicrousKeeper({ conductor: () => owner.app?.ludicrous ?? null, onChange: () => publish() })
  const integrations = new Integrations({ source: options.integrations ?? (() => piMcpSourceFor({ live, root })), onChange: publish, log })
  // Skills and Pi extensions read Pi's resources only when a page asks, and change them only through `pi config`'s own code (039-skills-and-extensions).
  const skills = new Skills({ source: () => piSkillSourceFor({ live, root }), log })
  const piExtensions = new PiExtensions({ source: () => piExtensionSourceFor({ live, root }), log })
  // The canvases: the page or drawing each Hobkin shows, kept by Hobkin under the home, where the `hobkin canvas`
  // command writes them too. The window draws them, and each drawing is served here (030-canvas-panel, 035-canvas-drawings).
  const canvases = new Canvases({
    store: canvasStore,
    root: () => {
      if (!owner.app) throw new Unavailable(whyNotLive(owner.state))
      return owner.app.runtime.directory
    },
    port: () => server?.port ?? 0,
    onChange: publish,
  })
  // Home's widgets: the board Hobkin keeps under the home, where `hobkin widgets` writes it too, with each command
  // widget run on its schedule and on Refresh (078-home-widgets).
  const homeWidgets = new HomeWidgets({
    store: {
      ...widgetStore,
      readBoard: (home) => widgetStore.readBoard(home, { defaultCommands: live && real }),
    },
    root: () => {
      if (!owner.app) throw new Unavailable(whyNotLive(owner.state))
      return owner.app.runtime.directory
    },
    onChange: publish,
    wanted: connected,
  })
  // The window moves and the composer draft Hobkin drives for the user (013-hobkin-access). The window carries each out.
  const nudge = new Nudges({ onChange: publish })
  // Hobkin's application while it is open. Declared before the reviews, which read through it as they are made.
  const hobkin = () => {
    if (!owner.app) throw new Unavailable(whyNotLive(owner.state))
    return owner.app
  }
  // An agent's last steps stay readable after it has finished, though Hobkin drops them (011-work A3).
  const activity = new ActivityKeeper()
  // Work mode for the Work screen and Change Review, from the snapshot with Hobkin's own rules and Hobkin's items (011-work).
  const workOf = workReader(() => hobkin().runtime.directory)
  // Wait for a spawned durable Hobkin's first turn to settle via snapshot updates (no busy polling).
  const waitHobkinTurn = (hobkinId: string, signal: AbortSignal): Promise<MergeFixEnd> =>
    new Promise((resolve, reject) => {
      if (signal.aborted) return reject(new Error('Aborted'))
      let saw = false
      let settled = false
      const finish = (result: MergeFixEnd) => {
        if (settled) return
        settled = true
        hobkinWatchers.delete(check)
        clearInterval(fallback)
        signal.removeEventListener('abort', onAbort)
        resolve(result)
      }
      const onAbort = () => {
        if (settled) return
        settled = true
        hobkinWatchers.delete(check)
        clearInterval(fallback)
        reject(new Error('Aborted'))
      }
      const check = (hobkins: readonly HobkinSummary[]) => {
        const found = hobkins.find((item) => item.id === hobkinId)
        if (found) {
          saw = true
          if (found.state !== 'working' && !found.run && (found.turns >= 1 || found.last != null)) {
            finish({ status: found.last?.status ?? 'completed', said: found.last?.said ?? '' })
          }
          return
        }
        if (saw) finish({ status: 'ended', said: '' })
      }
      signal.addEventListener('abort', onAbort, { once: true })
      hobkinWatchers.add(check)
      const fallback = setInterval(() => {
        const list = owner.snapshot?.hobkins
        if (list) check(list)
        if (!settled && !saw) {
          void Promise.resolve().then(() => handlers['hobkin.read']?.({ id: hobkinId })).catch(() => finish({ status: 'ended', said: '' }))
        }
      }, 5000)
      fallback.unref()
      const initial = owner.snapshot?.hobkins
      if (initial) check(initial)
    })

  const backgroundMerge: BackgroundMergeSeat | undefined = live
    ? {
        startFix: async (facts) => {
          const started = (await handlers['hobkin.start']!({
            cwd: facts.folder ?? '~',
            title: mergeFixTitle(facts),
            text: mergeFixPrompt(facts),
            engine: { kind: 'tier', tier: 'high' },
          })) as { id: string }
          return { id: started.id }
        },
        waitFix: waitHobkinTurn,
      }
    : undefined

  // Change Review: reviews prepared in the background and kept in the home, and verdicts only on the user's word.
  const reviews = hostReviews({
    root,
    live,
    data: () => hobkin().runtime.directory,
    work: () => (owner.snapshot ? workOf(owner.snapshot) : null),
    app: () => hobkin(),
    runtime: async () => (live ? ((await access()) as Partial<LiveModelAccess>).runtime : undefined),
    gh: options.reviewGh,
    onAgentRequestFailure,
    // A pull request that merged on the user's word is heard by the integrations, which drop it from their lists now.
    merged: (pull) => integrationHost?.merged(pull),
    ...(backgroundMerge ? { backgroundMerge } : {}),
    log,
  })
  // A pull request merged or closed outside the app leaves Work and the Review list on the cadence of the integrations' lists, not at Hobkin's half-hourly survey. Only a live host asks the code host.
  const mergedPulls = options.reviewGh
    ? new MergedPulls({
        data: () => hobkin().runtime.directory,
        gh: options.reviewGh,
        reviewed: () => reviews.openPulls(),
        retire: (pull) => reviews.settlePull({ kind: 'pull', ...pull }),
        closed: (pull) => integrationHost?.merged(pull),
        changed: () => hobkin().refresh(),
        evidenceChanged: () => windows.publish(facts()),
        wanted: connected,
        log,
      })
    : null
  const reminderReader = new ReminderReader()
  const reminders = () => {
    const home = owner.app?.runtime.directory ?? resolveDataRoot(root)
    try { return reminderReader.read(home) }
    catch (error) {
      log(`Could not read reminder metadata: ${error instanceof Error ? error.message : String(error)}`)
      return { home, entries: [] }
    }
  }
  // Small models with no tools, made before the integrations load. Quick names conversations (below). Fast, and only
  // Fast, answers the integrations' questions (093-reply-glosses), whatever tier the review's Quick role names.
  const modelPlace = {
    root,
    data: () => {
      if (!owner.app) throw new Unavailable(whyNotLive(owner.state))
      return owner.app.runtime.directory
    },
    runtime: async () => (live ? ((await access()) as Partial<LiveModelAccess>).runtime : undefined),
    onAgentRequestFailure,
  }
  const quick = piModelRunner(modelPlace)
  const fast = piModelRunner({ ...modelPlace, tier: fastTier })
  // The integrations: each folder under `integrations/`, found now that what they read is there (spec 064).
  const loadedIntegrations = (integrationHost = await IntegrationHost.load({
    reviews: {
      prepare: (id, flags) => reviews.prepare(id, { refresh: flags?.refresh, changeReview: flags?.changeReview, byAgent: true }),
      stop: (id, reason) => reviews.stop(id, undefined, reason),
      status: (id) => reviews.status(id),
      list: () => reviews.list(),
      onChange: (listener) => reviews.subscribe(listener),
    },
    integrations: options.integrationFolder,
    realMacDesktop: desktop && real && live && process.platform === 'darwin',
    live,
    openLocalFile: (canvasOwner, filePath) => {
      const state = canvases.showFile(canvasOwner, filePath)
      if (!state.url) throw new Unavailable('Could not open local file in Canvas.')
      return { url: state.url, title: state.title }
    },
    ...(options.reviewGh ? { gh: options.reviewGh } : {}),
    integrationOptions: options.integrationOptions,
    phoneChanged: () => voiceBridge?.phoneListsChanged(),
    log,
    changed: () => {
      canvases.refresh({ notify: false })
      publish()
    },
    connected,
    hobkin,
    dataRoot: () => hobkin().runtime.directory,
    pauseDataRoot: dataRootPath,
    shouldStart: (id, paused) => (id === 'browser' ? nativeBrowserEnabled(dataRootPath) : !paused),
    canChangeRunning: () => owner.state.state === 'live' && owner.app?.runtime.directory === dataRootPath,
    snapshotWork: () => owner.snapshot?.work,
    snapshotWorkView: () => owner.snapshot ? workOf(owner.snapshot) : null,
    workflows: {
      start: (id, input) => startOf(hobkin())(id, input),
      rows: () => (Array.isArray(owner.snapshot?.schedules) ? owner.snapshot.schedules : []),
    },
    // A part's one question to the Fast tier's model (093-reply-glosses). The pass is the checker's, with no tools.
    ask: ({ system, prompt, signal }) => fast({ pass: 'checker', system, prompt, signal }),
  }))
  // Native macOS playback for gloss speech so pronunciation never depends on WKWebView Web Audio (093-reply-glosses).
  const replyAudio = new ReplyAudio({
    say: (by, text, lang) => loadedIntegrations.say(by, text, lang),
    canPlay: live && process.platform === 'darwin',
    log,
  })
  const facts = () => ({
    owner: owner.wireState(),
    signIn: signIn.state,
    models: signIn.models,
    integrations: integrations.state,
    integrationCatalog: loadedIntegrations.catalog(),
    reviewedScreens: server ? loadedIntegrations.reviewedScreens(server.port) : [],
    slices: loadedIntegrations.slices(),
    replies: loadedIntegrations.repliesFacts(),
    proofs: proofs.state,
    ludicrous: ludicrous.state,
    widgets: homeWidgets.state,
    canvas: canvases.main,
    canvases: canvases.others(),
    nudge: nudge.state,
    appearance: appearanceRequest(appearance),
    themes: appearance.kept(),
    // Work mode for the Work screen, read from the snapshot with Hobkin's own rules (011-work).
    work: homeEvidence(owner.snapshot ? workOf(owner.snapshot) : null, (url, head) => mergedPulls?.openAt(url, head) ?? false),
    snapshot: owner.snapshot && {
      ...activity.keep(antigravitySubagents.merge(antigravityRuns.mark(claudeRuns.mark(backgroundCommands.wire(agentSchedules.wire(owner.wireSnapshot()!)))))),
      reminderOccurrences: reminders(),
      sourceUpdater: live && owner.snapshot.connection === 'connected' ? sourceUpdater.current(owner.captureExecution(), owner.snapshot.hobkins) : null,
    },
  })
  // Hobkin's main conversations, only read, from the home (014-continuity A8). The one its session has open is current.
  // Titles: a small model on the quick tier names a conversation from its first messages, once, and the name is kept
  // in the home. History shows them, and a durable Hobkin named only by its first message takes one. With the
  // scripted model nothing is asked, so first lines stay.
  const titleHobkinsNow = () => {
    const hobkins = owner.app?.hobkins
    if (hobkins) void titleHobkins(hobkins, titles, (line, error) => log(`${line}${error ? ` ${error instanceof Error ? error.message : String(error)}` : ''}`))
  }
  const titles: Titles = new Titles({
    ask: ({ system, prompt, signal }) => quick({ pass: 'checker', system, prompt, signal }),
    file: () => join(resolveDataRoot(root), 'client', 'titles.json'),
    // A title made for a Hobkin is given to it at once. One made for a conversation shows the next time History lists.
    onTitled: (key) => {
      if (key.startsWith('hobkin:')) titleHobkinsNow()
    },
    log: (line, error) => log(`${line}${error ? ` ${error instanceof Error ? error.message : String(error)}` : ''}`),
  })
  agentBriefs = new AgentBriefs({
    ask: ({ system, prompt, signal }) => fast({ pass: 'checker', system, prompt, signal }),
    read: async (id) => {
      const hobkins = hobkin().hobkins
      if (!hobkins) throw new Unavailable('This Hobkin does not have durable Hobkins yet. Restart the app to load them.')
      return hobkins.read(id)
    },
    file: () => join(resolveDataRoot(root), 'client', 'agent-briefs.json'),
    log: (line, error) => log(`${line}${error ? ` ${error instanceof Error ? error.message : String(error)}` : ''}`),
  })
  const history = new History(root, () => (owner.app?.runtime.main as { sessionFile?: string } | undefined)?.sessionFile, undefined, titles, () => (owner.app ? runtimeDocument(owner.app.runtime) : undefined))
  const sync = new StateSync(facts())
  // Each window's state messages: whole feeds for a window from before, and for one that reads tails only the jobs it watches.
  const windows = new Windows({ sync })
  const workflowObservations = new WorkflowObservations()
  const uiDrive = new UiDrive({ root, workflowObservations,
    workflowGuard: action => bindWorkflowTarget(workflowSeat,action),
    workflowOffer: (id,ref) => offerWorkflowTarget(workflowSeat,id,ref),
    historyEpoch: () => operatorExecution()?.execution.epoch ?? null,
    goalBinding: action => {
      const snapshot=owner.snapshot
      if(!snapshot) return null
      const projects=workFrom(snapshot)?.projects.filter(row=>row.slug===action.project && row.state==='chosen')
      if(projects?.length!==1) return null
      const goals=projects[0]?.goals?.filter(row=>row.id===action.goal)
      if(goals?.length!==1) return null
      const goal=goals[0]!
      const planner=action.planner && goal.hobkin && snapshot.hobkins?.filter(row=>row.id===goal.hobkin).length===1 ? goal.hobkin : null
      if(action.planner&&!planner) return null
      return {identity:JSON.stringify([goal.id,goal.words,goal.at,goal.state,goal.hobkin]),planner}
    },
    spotlightScreenLifetime: (id,screen)=>loadedIntegrations.spotlightScreenLifetime(id,screen),
    reviewedScreenLifetime: (id, screen) => loadedIntegrations.reviewedScreenLifetime(id,screen),
    reviewedControls: (id, screen) => loadedIntegrations.reviewedScreens(server?.port ?? 0).find(row => row.integration === id && row.id === screen)?.controls,
    integrationActive: id => loadedIntegrations.catalog().some(row => row.id === id && row.running),
    collectionLifetime: (id, collection) => loadedIntegrations.operatorCollectionLifetime(id, collection),
    captureSetupEpoch: () => {
      if (!server || !desktop || !live || setupOwnerStarted || owner.app || owner.snapshot || owner.captureExecution() || !operatorHome.current(uiDrive.home, dataRootPath)) return null
      const epoch = preOwnerSetupEpoch(owner.wireState(), signIn.state, root)
      return epoch && JSON.stringify([epoch, setupSignInGeneration])
    },
    captureEpoch: () => {
      if (owner.state.state !== 'live' || owner.snapshot?.connection !== 'connected' || owner.app?.runtime.directory !== dataRootPath) return null
      try { if (resolveDataRoot(root) !== dataRootPath) return null } catch { return null }
      const execution = owner.captureExecution()
      return execution?.home === root ? execution.epoch : null
    },
  })
  const preferenceBinding = () => {
    const home = uiDrive.home
    const execution = owner.captureExecution()
    if (!server || !home || !execution || execution.home !== root || owner.state.state !== 'live' || owner.snapshot?.connection !== 'connected' || execution.app.runtime.directory !== dataRootPath || resolveDataRoot(root) !== dataRootPath) return null
    return { home, dataRoot: dataRootPath, epoch: execution.epoch }
  }
  const serveUiPreferences = uiPreferencesHttp(token, preferenceBinding,
    preferenceWindowObserver({ binding: preferenceBinding, run: (action, home) => uiDrive.run(action, home) }))
  const serveAgentInventory = agentInventoryHttp(token, () => uiDrive.home, () => {
    if (!server || owner.state.state !== 'live' || owner.snapshot?.connection !== 'connected' || owner.app?.runtime.directory !== dataRootPath || resolveDataRoot(root) !== dataRootPath || owner.captureExecution()?.home !== root) return null
    return owner.snapshot
  }, {
    binding: () => {
      const seat = operatorExecution()
      return seat && { ...seat.directories, epoch: seat.execution.epoch }
    },
    scheduleRuns: async (target) => {
      const seat = owner.captureExecution()
      const read = scheduleRunsOf(seat?.app)
      if (!seat || !read) return null
      const result = await read(target)
      return owner.captureExecution() === seat ? result : null
    },
    files: async (id) => {
      const seat = owner.captureExecution()
      if (!seat?.app.hobkins) return null
      const result = await seat.app.hobkins.read(id)
      return owner.captureExecution() === seat ? result : null
    },
  })
  const workExecution = () => {
    const home = uiDrive.home
    const seat = owner.captureExecution()
    if (!server || !home || seat?.home !== root || owner.state.state !== 'live' || owner.snapshot?.connection !== 'connected' || seat.app.runtime.directory !== dataRootPath) return null
    try { if (resolveDataRoot(root) !== dataRootPath) return null } catch { return null }
    return { home, dataRoot: dataRootPath, epoch: seat.epoch, app: seat.app, snapshot: owner.snapshot }
  }
  const serveUiDrive = uiDriveHttp(token, uiDrive, undefined, catalogReader({
    capture: workExecution, reviews, skills,
    work: () => owner.snapshot ? workOf(owner.snapshot) : null,
    pulls: knownPulls,
  }))
  const serveWorkInspect = workInspectHttp(token, workExecution)
  const speech = new HostSpeechHold()
  let dispatchIllustration: ReturnType<typeof nativeBlogIllustration> | undefined
  const parentPipe = desktop && process.platform === 'darwin' && process.env.HOBKIN_WORK_START_PIPE === '1'
    ? confirmationSheet(questions, () => uiDrive.questionWindow(), process.stdin, (line, signal) => {
      const speechFrame = /^speech:(begin|end):([a-f0-9-]{36})$/u.exec(line)
      if (speechFrame) {
        const [, action, id] = speechFrame
        if (!id) return
        if (action === 'end') { speech.release(id); return }
        const socket = uiDrive.questionWindow()
        if (!socket) return
        send(socket, speech.acquire(id)
          ? { type: 'result', id, ok: true, value: { ok: true } }
          : { type: 'result', id, ok: false, error: { code: 'unavailable', message: 'Hobkin is changing versions. Try again when it is ready.' } })
        return
      }
      if (!line.startsWith('illustrate:') || !dispatchIllustration) return
      const socket = uiDrive.questionWindow()
      if (!socket) return
      const offline = new AbortController()
      const cancel = () => offline.abort()
      socket.once('close', cancel)
      void dispatchIllustration(line.slice('illustrate:'.length), AbortSignal.any([offline.signal, signal]), () => uiDrive.questionWindow() === socket).then(result => {
        if (result && uiDrive.questionWindow() === socket) send(socket, result)
      }).catch(() => log('Native illustration dispatch could not be confirmed.')).finally(() => socket.off('close', cancel))
    })
    : undefined
  const confirmSheet = real && live ? parentPipe : undefined
  const sheetUnavailable = (subject: string): ConfirmationPrompt => async () => { throw new Unavailable(`Open the Hobkin Mac app to confirm this ${subject}.`) }
  const projectConfirm = confirmSheet?.promptFor('Work', { approveLabel: 'Approve' }) ?? sheetUnavailable('Work change')
  const serveWorkProjectSetup = workProjectSetupHttp(token,workExecution,projectConfirm)
  const serveYoloSettings = workYoloSettingsHttp(token,workExecution,confirmSheet?.promptFor('Work', { approveLabel: 'Save' }))
  const offlineReady = dev && live ? offlineVerifier({
    checkout: REPO,
    owner: () => owner.captureExecution(),
    check: async binding => {
      checkingCheckout = true
      try {
        const [{ verifyOfflineChecks }, { nativeCheckoutRollback }, { guestChecks }] = await Promise.all([
          import('hobkin/src/cli/work/offline-checks.mjs'),
          import('hobkin/src/cli/work/offline-native.mjs'),
          import('hobkin/src/cli/work/offline-mac.mjs'),
        ])
        const rollback = await nativeCheckoutRollback(binding)
        return { rollback, ...await verifyOfflineChecks(binding, guestChecks) }
      } finally { checkingCheckout = false }
    },
  }) : undefined
  const serveYoloReadiness = workYoloReadinessHttp(token,workExecution,confirmSheet?.promptFor('Work', { approveLabel: 'Run' }) ?? sheetUnavailable('Work change'),{offlineReady})
  const serveWorkProjectDetail = workProjectDetailHttp(token,workExecution,workOf)
  const serveWorkProjectGoals = workProjectGoalsHttp(token,() => {
    const seat=workExecution()
    if(!seat) return null
    return {...seat,planners:owner.snapshot?.hobkins ?? [],start:async ({cwd,title,text}) => handlers['hobkin.start']!({cwd,title,text,engine:{kind:'tier',tier:'high'}}), refresh:()=>seat.app.refresh()}
  },projectConfirm)
  const readWorkMetrics = metricsReader({ data: () => hobkin().runtime.directory, root, reviews })
  const serveWorkMetrics = workMetricsHttp(token, workExecution, readWorkMetrics)
  const serveFinishedAction = finishedActionHttp(token, workExecution, new FinishedActionControl({
    capture: workExecution,
    confirmSheet: confirmSheet?.confirm,
  }))
  const workControlSeat = (): WorkControlSeat | null => {
    const seat = workExecution()
    if (!seat) return null
    const director = (seat.app as { director?: WorkControlSeat['director'] }).director
    if (typeof director?.outlook !== 'function' || typeof director.startExactNow !== 'function') return null
    return { home: seat.home, epoch: seat.epoch, root: seat.dataRoot, director }
  }
  const serveWorkControl = workControlHttp(token, workControlSeat, new WorkControl({
    capture: workControlSeat,
    confirmStart: confirmSheet?.confirmWorkStart,
    confirmSheet: confirmSheet?.confirm,
    confirm: sheetUnavailable('Work change'),
  }))
  const integrationSeat = () => {
    const home = uiDrive.home
    const seat = owner.captureExecution()
    if (!server || !home || !seat || seat.home !== root || owner.state.state !== 'live' || owner.snapshot?.connection !== 'connected' || seat.app.runtime.directory !== dataRootPath) return null
    try { if (resolveDataRoot(root) !== dataRootPath) return null } catch { return null }
    const impactSource = { epoch: seat.epoch, details: loadedIntegrations.inventoryDetails(),
      reviewedScreens: loadedIntegrations.reviewedScreens(server.port),
      workflowRows: Array.isArray(owner.snapshot?.schedules) ? owner.snapshot.schedules : undefined }
    return { home, epoch: seat.epoch, catalog: loadedIntegrations.catalog(), impactSource }
  }
  const serveIntegrationInventory = integrationInventoryHttp(token, () => uiDrive.home, () => {
    const seat = integrationSeat()
    const execution = owner.captureExecution()
    return seat && execution?.epoch === seat.epoch && execution.home === root
      ? { catalog: seat.catalog, ...seat.impactSource, browserGuidance: execution.app.snapshot === owner.snapshot ? execution.app.runtime.observedMainBrowserGuidance?.() ?? 'unknown' : 'unknown' } : null
  })
  const serveIntegrationControl = integrationControlHttp(token, integrationSeat, new IntegrationControl({
    capture: integrationSeat,
    confirm: confirmSheet
      ? (change, signal) => confirmSheet.confirm(integrationConfirmation(change), signal)
      : async () => { throw new Unavailable('Open the Hobkin Mac app to confirm this integration change.') },
    setRunning: async (id, running, guard) => {
      await loadedIntegrations.setRunning(id, running, guard)
      replyAudio.clear(id)
    },
  }))
  const operatorHome = new OperatorHome()
  const operatorExecution = () => {
    const directories = operatorHome.current(uiDrive.home, dataRootPath)
    const execution = owner.captureExecution()
    if (!server || !directories || !execution || execution.home !== root || owner.state.state !== 'live' || owner.snapshot?.connection !== 'connected' || execution.app.snapshot !== owner.snapshot || execution.app.runtime.fault || execution.app.runtime.directory !== dataRootPath) return null
    return { directories, execution }
  }
  const workflowSeat = () => {
    const seat=operatorExecution()
    if(!seat) return null
    return {home:seat.directories.home,epoch:seat.execution.epoch,catalog:loadedIntegrations.catalog(),details:loadedIntegrations.inventoryDetails(),rows:Array.isArray(owner.snapshot?.schedules)?owner.snapshot.schedules:undefined,lifetime:(id:string)=>loadedIntegrations.workflowLifetime(id)}
  }
  const serveWorkflows=workflowsHttp(token,workflowSeat,workflowObservations)
  const serveRoutineTiming=routineTimingHttp(token,():RoutineTimingSeat|null=>{
    const seat=operatorExecution()
    if(!seat) return null
    const {directories,execution}=seat
    return {...directories,epoch:execution.epoch,save:async(id,change)=>{
      const runner=execution.app.runner as unknown as {change:(id:string,change:Parameters<RoutineTimingSeat['save']>[1])=>Promise<unknown>}
      const changed=await runner.change(id,change)
      await execution.app.refresh()
      return changed
    }}
  },confirmSheet?.promptFor('Routines', { approveLabel: 'Save' }))
  const serveVoicePreferences = voicePreferencesHttp(token, () => { const seat=operatorExecution(); return seat && {...seat.directories,epoch:seat.execution.epoch} })
  const reminderSeat = (): ReminderSeat | null => {
    const seat = operatorExecution()
    return seat && { ...seat.directories, epoch: seat.execution.epoch,
      reportAvailable: id => reminderReportAvailable(seat.execution.app.snapshot.reports, id) }
  }
  const serveReminderOperator = reminderOperatorHttp(token, reminderSeat, new ReminderOperator({
    capture: reminderSeat,
    confirm: confirmSheet?.promptFor('Reminders', { approveLabel: 'Confirm' }),
    changed: publish,
    openReport: (home,id) => uiDrive.run({kind:'open-report',id},home),
  }))
  // Exact History reads cannot cross a replaced startup directory or owner while the window has them in flight.
  const boundHistoryRead = async <T>(discoveryOnly: boolean | undefined, read: () => Promise<T>): Promise<T> => {
    if (!discoveryOnly) return read()
    const before = operatorExecution()
    if (!before) throw new Unavailable('The selected History home is unavailable.')
    const result = await read()
    const after = operatorExecution()
    if (!after || before.execution.epoch !== after.execution.epoch || before.directories.home !== after.directories.home || before.directories.dataRoot !== after.directories.dataRoot) throw new Unavailable('The selected History home changed.')
    return result
  }
  const recoverySeat = () => {
    const seat = operatorExecution()
    return seat && { ...seat.directories, epoch: seat.execution.epoch }
  }
  // A failed startup is deliberately *not* an operator seat. Only the existing native restore
  // command can recover it, while the host still owns the exact startup-pinned directories.
  const nativeRecoverySeat = (duringPreparedRestore = false) => {
    const directories = operatorHome.current(uiDrive.home, dataRootPath)
    const authority = owner.captureRecovery(duringPreparedRestore)
    if (!server || !directories || !authority || authority.mode === 'live' && !recoverySeat()) return null
    return { ...directories, ...authority }
  }
  const scriptedConfirm = scriptedChatConfirmation({ live, real, scripted: options.scripted }, testChatConfirmation)
  const recoveryConfirm = confirmSheet?.promptFor('Settings', { approveLabel: 'Approve' }) ?? scriptedConfirm
  const backupConfirm = confirmSheet?.promptFor('Backup', { approveLabel: 'Confirm' }) ?? scriptedConfirm
  const serveDirectionsControl = directionsControlHttp(token, recoverySeat, recoveryConfirm ?? (async () => false))
  const serveProviderDefaults = providerDefaultsHttp(token, recoverySeat, provider => {
    const identity=executableIdentity(provider==='claude-code'?findClaude:findAgy)
    const observed=provider==='claude-code'?claudeObserved:agyObserved
    const fresh=observed && Date.now()-observed.at<60_000 && observed.identity===identity
    return { installed:real&&live?Boolean(identity):null, signedIn:fresh?observed.signedIn:null,
      ...(provider==='antigravity' && fresh && agyObserved?.signedIn===true ? {models:agyObserved.models} : {}) }
  }, recoveryConfirm)
  const serveModelControls = modelControlsHttp(token, recoverySeat, async (request, guard) => {
    // Use the existing cached model observation, never models.list's refresh, for passive reads.
    const configStamp = () => {
      const path = join(dataRootPath, 'config.json'), stat = lstatSync(path, { bigint: true })
      if (!stat.isFile() || stat.size > 1048576n || stat.nlink !== 1n || stat.uid !== BigInt(process.getuid!())) throw Error('stale')
      return createHash('sha256').update(`${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}:`).update(readFileSync(path)).digest('hex')
    }
    if (validTeamsSlotRequest(request)) return runTeamsSlotRequest(request, {
      readTiers: () => owner.guardedTiers(),
      ...(live ? { applyGuardedTiers: (change, version, check) => owner.applyTiers(change, { version, check: (current, expected) => { guard(); check(current, expected) } }) } : {}),
    })
    const stamp = configStamp()
    const before = await owner.guardedTiers()
    if (configStamp() !== stamp) throw Error('stale')
    const providerOverrides = () => ({ claudeCode: claudeCode.read().tiers, antigravity: antigravity.read().tiers })
    const observedOverrides=providerOverrides()
    const combinedVersion=(source:string,overrides:ReturnType<typeof providerOverrides>)=>createHash('sha256').update(JSON.stringify([source,overrides])).digest('hex')
    const version=combinedVersion(before.sourceVersion,observedOverrides)
    const read = () => ({ savedLead: before.lead, futureTiers: before.tiers, providerOverrides: observedOverrides, activeLead: owner.snapshot?.main ?? null, version, appliesTo: 'tiers affect future jobs only; provider tier overrides take precedence; provider kind defaults may also route jobs' })
    const catalogSource=live?'native authenticated observation':'scripted catalog; no real credential or network check'
    if (request.kind === 'models.list') return { ...read(), ...catalogView(signIn.models, request.search), catalogSource }
    if (request.kind === 'tiers.show') return { ...read(), catalogAvailability: signIn.models ? 'host-observed' : 'unknown', catalogSource }
    const fixture=Boolean(scriptedChatConfirmation({ live, real, scripted: options.scripted }, testChatConfirmation))
    if (request.kind === 'models.update') {
      guard()
      if (!live && !fixture) return { status: 'unsupported', reason: 'Scripted host does not update real catalogs.', ...read() }
      const updates = await signIn.updateModels()
      return { ...catalogView(updates), added: updates.added, errors: updates.errors.map(error=>({provider:error.provider})), status: updates.errors.length ? 'partial' : 'updated', ...read(), catalogSource }
    }
    // Only an explicitly injected, non-real scripted confirmation fixture can exercise an
    // inherited (model-free) tier write. Normal scripted hosts never save model choices.
    const fixtureFollow = request.kind === 'tiers.follow' && fixture
    if (!live && !fixtureFollow) return { ...read(), status: 'unsupported', reason: 'The scripted host saves no real model choices.' }
    if (version !== request.version) return { ...read(), status: 'stale' }
    if (request.model && (!signIn.models || whyNotUsable(signIn.models, request.model, request.effort))) return { ...read(), status:'unsupported', reason:'Requested model or effort is not in the authenticated host catalog.' }
    guard()
    if (request.kind === 'models.select') {
      const selected = await owner.selectModel(request.model!, request.effort, () => { guard(); if (configStamp() !== stamp) throw Error('stale') })
      return { status: selected.applied ? 'saved' : 'partial', savedLead: { model:selected.model, effort:selected.effort }, activeLead:owner.snapshot?.main ?? null, activeVerified:selected.applied }
    }
    if (request.tier && TIER_IDS.includes(request.tier as TierId)) {
      const tier = request.tier as TierId
      const setting = request.kind === 'tiers.follow' ? null : { model:request.model!, effort:request.effort! } as TierSetting
      const saved = await owner.applyTiers({tiers:{[tier]:setting}}, {version,check:(current,expected)=>{guard();if(combinedVersion(current.sourceVersion,providerOverrides())!==expected)throw Error('stale')}})
      // The native picker likewise saves the Pi binding, then clears any superseded
      // provider overrides in their separate stores. This is not an atomic write.
      const completed = ['Pi tier binding']
      let partial = saved.projectionStatus==='failed'||saved.projectionStatus==='stale'
      try {
        guard()
        if (JSON.stringify(providerOverrides())!==JSON.stringify(observedOverrides)) throw Error('Provider overrides changed.')
        if (observedOverrides.claudeCode[tier]) { claudeCode.apply({tiers:{[tier]:null}}); completed.push('Claude Code override cleared') }
        guard()
        if (observedOverrides.antigravity[tier]) { antigravity.apply({tiers:{[tier]:null}}); completed.push('Antigravity override cleared') }
      } catch { partial=true }
      const overrides=providerOverrides()
      if(overrides.claudeCode[tier]||overrides.antigravity[tier])partial=true
      return { status:partial?'partial':'saved', completed, savedLead:saved.lead, futureTiers:saved.tiers, providerOverrides:overrides, version:combinedVersion(saved.sourceVersion,overrides), appliesTo:'future jobs only; provider kind defaults may also route jobs', ...(partial?{reason:'One or more native stores or effective routes could not be verified; inspect before retrying.'}:{}) }
    }
    throw Error('invalid')
  }, recoveryConfirm)
  const serveReportSettings = reportSettingsHttp(token, () => {
    const seat = operatorExecution()
    return seat && { ...seat.directories, epoch: seat.execution.epoch }
  }, confirmSheet?.promptFor('Settings', { approveLabel: 'Save' }))
  const serveDreamConfig = dreamConfigHttp(token, () => {
    const seat = operatorExecution()
    return seat && { ...seat.directories, epoch: seat.execution.epoch }
  }, confirmSheet?.promptFor('Dreaming', { approveLabel: 'Save' }))
  const serveHistoryDiscovery = historyDiscoveryHttp(token, () => {
    const binding = operatorExecution()
    return binding && { ...binding.directories, epoch: binding.execution.epoch }
  }, history)
  const serveIntegrationCollections = integrationCollectionsHttp(token, () => {
    const seat = operatorExecution()
    return seat && { ...seat.directories, epoch: seat.execution.epoch, integrations: loadedIntegrations }
  })
  const serveGitHubOperator = githubOperatorHttp(token, () => {
    const seat = operatorExecution()
    return seat && { ...seat.directories, epoch: seat.execution.epoch, integrations: loadedIntegrations }
  }, confirmSheet?.promptFor('GitHub', { approveLabel: 'Confirm' }))
  const mcpSeat = () => {
    const binding = operatorExecution()
    return binding && { home: binding.directories.home, root: binding.directories.dataRoot, epoch: binding.execution.epoch }
  }
  const serveDecisionOperator=decisionOperatorHttp(token,new DecisionOperator(()=>{
    const seat=operatorExecution()
    return seat&&actionOperatorSeat(seat.execution.app,{...seat.directories,epoch:seat.execution.epoch})
  },confirmSheet?.promptFor('Action Items', { approveLabel: 'Confirm' })))
  const serveAgentReply = agentReplyHttp(token, () => {
    const seat = operatorExecution()
    if (!seat) return null
    const { directories, execution } = seat
    const hobkins = execution.app.hobkins as typeof execution.app.hobkins & { sayApprovedReply?: ReplySeat['send'] }
    if (!hobkins?.sayApprovedReply) return null
    return { ...directories, epoch: execution.epoch, snapshot: () => owner.snapshot ?? {},
      read: id => hobkins.read(id), send: (id,text,binding,guard) => hobkins.sayApprovedReply!(id,text,binding,guard) }
  }, confirmSheet?.promptFor('Agents', { approveLabel: 'Send' }))
  const serveAgentChild = agentChildHttp(token, () => {
    const seat = operatorExecution()
    if (!seat) return null
    const { directories, execution } = seat
    const hobkins = execution.app.hobkins as typeof execution.app.hobkins & { subagent?: ChildSeat['send'] }
    if (!hobkins?.subagent) return null
    return { ...directories, epoch: execution.epoch, snapshot: execution.app.snapshot,
      send: (id, run, target, guard) => hobkins.subagent!(id, run, target, guard) }
  }, confirmSheet?.promptFor('Agents', { approveLabel: 'Confirm' }))
  const serveAgentScheduleCancel = agentScheduleCancelHttp(token, () => {
    const seat = operatorExecution()
    if (!seat) return null
    const { directories, execution } = seat
    const app = execution.app as typeof execution.app & { captureScheduleCancellation?: ScheduleCancelSeat['cancellation'] }
    if (!app.captureScheduleCancellation) return null
    return { ...directories, epoch: execution.epoch, cancellation: (target, id, action) => {
      const handle = target.kind === 'main' ? 'main:main' : target.kind === 'hobkin' ? `durable:${target.id}` : `job:${target.id}`
      if (!activeAgentIdentity(owner.snapshot, handle)) return null
      const captured = app.captureScheduleCancellation!(target, id, action)
      if (!captured) return null
      return { ...captured, cancel: guard => captured.cancel(() => guard() && activeAgentIdentity(owner.snapshot, handle)) }
    } }
  }, confirmSheet?.promptFor('Agents', { approveLabel: 'Confirm' }))
  const mcpConfirm = confirmSheet?.promptFor('Integrations', { approveLabel: 'Confirm' })
  const serveMcpOperator = mcpOperatorHttp(token, mcpSeat, new McpOperator({
    capture: mcpSeat,
    read: () => integrations.operatorRead(),
    check: (name, signal) => integrations.operatorCheck(name, signal),
    ...(mcpConfirm ? {
      mutate: {
        generation: name => integrations.operatorGeneration(name),
        confirm: mcpConfirm,
        apply: (action, name, generation) => integrations.operatorMutate(action, name, generation),
      },
    } : {}),
  }))
  const ludicrousSeat = () => {
    const binding = operatorExecution()
    if (!binding) return null
    const { directories, execution } = binding
    const conductor = execution.app.ludicrous
    if (!hasLudicrousOperations(conductor)) return null
    return { home: directories.home, root: directories.dataRoot, epoch: execution.epoch, conductor, state: ludicrous.publishedFor(conductor) }
  }
  const serveLudicrousOperations = ludicrousOperationsHttp(token, ludicrousSeat, new LudicrousOperations({
    capture: ludicrousSeat,
    confirm: confirmSheet?.promptFor('Ludicrous mode', { approveLabel: 'Approve' }),
  }))
  const serveLudicrousPlan = ludicrousPlanHttp(token, () => {
    const home = uiDrive.home
    const execution = owner.captureExecution()
    if (!server || !home || !execution || execution.home !== root || owner.state.state !== 'live' || owner.snapshot?.connection !== 'connected' || execution.app.runtime.directory !== dataRootPath || resolveDataRoot(root) !== dataRootPath) return null
    return { home, epoch: execution.epoch, state: ludicrous.publishedFor(execution.app.ludicrous) }
  })
  const serveReportOutline = reportOutlineHttp(token, () => {
    const home = uiDrive.home
    const execution = owner.captureExecution()
    if (!server || !home || execution?.home !== root || owner.state.state !== 'live' || owner.snapshot?.connection !== 'connected' || execution.app.runtime.directory !== dataRootPath || resolveDataRoot(root) !== dataRootPath) return null
    return { home, dataRoot: dataRootPath, epoch: execution.epoch,
      snapshot: () => ({ reports: execution.app.snapshot.reports, completedJobReports: execution.app.snapshot.completedJobReports }),
      state: () => runtimeDocument(execution.app.runtime) }
  })
  const lookAgain = (opts?: { freshWithinMs?: number }) => void signIn.refresh(opts).catch((error: unknown) => log(`Could not ask Pi about models: ${error instanceof Error ? error.message : String(error)}`))

  const limits = () => {
    if (owner.state.state !== 'live') throw new Unavailable(whyNotLive(owner.state))
    return owner.state.limits
  }
  const slash = new SlashCommands({
    root,
    clear: async () => {
      const { savePresentationState } = await import('hobkin/src/cli/view.mjs')
      const ids = sync.shown()
      const clearedAt = Date.now()
      // Hobkin remembers cleared messages and the clear time in the home, so messages, notices and past schedule runs stay hidden after a restart.
      savePresentationState(root, ids, { clearedAt: new Date(clearedAt).toISOString() })
      sync.hide(ids, clearedAt)
      publish()
    },
    runs: () => (owner.snapshot?.runs ?? []) as RunSummary[],
    // Claude Code's & Antigravity's own commands for agents running on them. Only a live host probes real CLIs.
    ...(live ? { claude: new ClaudeCommands({ findClaude }), antigravity: antigravityCommands } : {}),
    onClaudeCode: (run) => claudeRuns.has(run as { harnessId?: unknown }),
    onAntigravity: (run) => antigravityRuns.has(run as { harnessId?: unknown }),
  })
  const done = { ok: true } as const

  const currentChatFailure = () => {
    const snapshot = owner.snapshot
    if (!snapshot || snapshot.busy === true || !Array.isArray(snapshot.messages)) return undefined
    const failure = latestChatAuthFailure(snapshot.messages as ChatMessage[])
    return failure && sync.shown().includes(failure.id) ? failure : undefined
  }

  /** Both entry points call Pi, even before a conversation opens. Neither can dispatch a model message. */
  const startChatLogin = async (asked = '', expectedFailure?: string) => {
    if (!live) throw new Unavailable('Chat sign-in is available in the live app.')
    if (owner.held) throw new Unavailable(whyNotLive(owner.state))
    let config = owner.app?.config
    if (!config) {
      try { config = loadConfig(root) }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new Unavailable('Hobkin could not read the local model configuration.')
      }
    }
    if (config?.launcher) throw new Unavailable('This Pi launcher manages its own sign-in. Sign in through that launcher.')
    if (!signIn.models) await signIn.refresh().catch(() => { throw new Unavailable('Pi could not list its sign-in providers. Try again.') })
    const failure = currentChatFailure()
    if (expectedFailure && failure?.id !== expectedFailure) throw new Unavailable('That is no longer the latest failed reply.')
    const model = (owner.snapshot as Pick<WireSnapshot, 'main'> | null)?.main?.model ?? config?.main.model
    const primary = failure?.modelFailure.provider ?? model?.split('/')[0]
    const providers = signIn.models?.providers.filter(canChatSignIn) ?? []
    const selected = asked || primary || (providers.length === 1 ? providers[0]?.id : undefined)
    const provider = providers.find(row => row.id === selected)?.id
    if (!provider) {
      if (!asked && !primary && providers.length) throw new Unavailable(`Choose a provider: /login ${providers.map(row => row.id).join(' or /login ')}.`)
      throw new Unavailable('That provider has no supported browser sign-in here. Check Settings → Models.')
    }
    const matchingFailure = failure?.modelFailure.provider === provider ? failure.id : undefined
    const refreshMain = owner.mainProviderRefresh(provider)
    await signIn.start(provider, {
      ...(matchingFailure ? { failure: matchingFailure } : {}),
      ...(refreshMain ? { refreshMain } : {}),
      ...(expectedFailure ? { atFailure: true, check: () => {
        if (currentChatFailure()?.id !== expectedFailure) throw new Unavailable('That is no longer the latest failed reply.')
      } } : {}),
    })
  }

  // Local backup of the home: automatic while this host runs, and on the user's word (never agent restore).
  let nativeRestoreGuard: ((duringPreparedRestore?: boolean) => boolean) | null = null
  const backups = new Backups({
    source: root,
    directory: options.backupsDir ?? `${root}-backups`,
    archiver: options.backupArchiver,
    withClosedStore: (content, replace) => {
      const guard = nativeRestoreGuard
      if (!guard?.()) throw new Unavailable('The selected backup home changed.')
      return owner.restore(content, replace, () => !guard(true) || Boolean(owner.snapshot && busy()))
    },
    log,
    // A restore swaps the records under Hobkin, so it waits while anything runs. A Hobkin that never came up runs
    // nothing, and that is when a restore is needed most.
    busy: () => (owner.snapshot && busy() ? 'Hobkin is answering or something is running. Restore once it is quiet.' : null),
  })
  const serveBackupControl = backupControlHttp(token, () => {
    const seat = recoverySeat()
    return seat && { ...seat, backups }
  }, backupConfirm)
  // Pi on this Mac. A live host with a launcher in the config reads Pi through it; a scripted one never does.
  const voiceSettings = new VoiceSettingsFile(() => owner.app?.runtime.directory ?? resolveDataRoot(root))
  const voiceTranscripts = new VoiceTranscriptStore(() => owner.app?.runtime.directory ?? resolveDataRoot(root), { log })
  const voiceKeys = options.voiceKeys ?? new GeminiKeyStore({
    readStored: () => voiceSettings.readRaw(),
  })
  const audioNotes = new AudioNotes(() => hobkin().runtime.directory)
  const readPi = options.piSetup ?? (async () => {
    if (!desktopPi) return bundledPiSetup(live ? { launcher: () => configLauncher(root) } : {})
    const status = await desktopPi.read()
    // Publish the admitted account before setup advances. The launcher shares its verified model listing.
    if (status.launcher || (status.matches && !signIn.models?.providers.length)) await signIn.refresh()
    return status
  })
  // The images attached to an agent's or a durable Hobkin's message go with it as Pi takes them.
  const imagesForAgents = agentImages(attachments, hobkin, () => owner.imageOnlyText)
  // The CLI and the window validate the same model choices and close the same external sessions.
  const agentChoices = {
    tierOverrides: () => ({ claude: claudeCode.read().tiers, antigravity: antigravity.read().tiers }),
    claudeMissing: async () => (findClaude() ? null : 'Claude Code is not installed on this Mac, so a Hobkin cannot run on it. Install it, or pick a tier.'),
    antigravityMissing: async () => (findAgy() ? null : 'Antigravity CLI is not installed on this Mac, so a Hobkin cannot run on it. Install it, or pick a tier.'),
    antigravityModels: lookUpAntigravityModels,
    onEnd: (sessionFile) => keptAcp.close(sessionFile),
    modelProblem: async (model, effort) => {
      await signIn.refresh()
      return signIn.models ? whyNotUsable(signIn.models, model, effort) : 'Pi has not listed its models yet. Try again in a moment.'
    },
  } satisfies Pick<HobkinsSeat, 'tierOverrides' | 'claudeMissing' | 'antigravityMissing' | 'antigravityModels' | 'onEnd' | 'modelProblem'>
  const operator = agentOperatorSeat({ owner, operatorHome, root, dataRoot: dataRootPath, home: () => uiDrive.home,
    native: Boolean(confirmSheet), confirm: confirmSheet?.promptFor('Agents', { approveLabel: 'Approve' }), chatConfirm: confirmSheet?.promptFor('Chat', { approveLabel: 'Send' }),
    ...agentChoices, onEnd: file => keptAcp.closeForEnd(file) }, undefined, scriptedConfirm)
  if (confirmSheet) dispatchIllustration = nativeBlogIllustration(operator.launch)
  const serveAgentLaunch = agentLaunchHttp(token, operator.launch)
  const serveChatSend = chatSendHttp(token, operator.captureChat, operator.chat)
  const serveAgentLifecycle = agentLifecycleHttp(token, operator.captureLifecycle, operator.lifecycle)
  const durableHandlers = hobkinHandlers({
    app: hobkin,
    data: () => hobkin().runtime.directory,
    externalCompute: live && real,
    images: imagesForAgents,
    brief: (id, again) => (agentBriefs ? agentBriefs.brief(id, { again }) : Promise.resolve(null)),
    ...agentChoices,
    models: async () => (await signIn.refresh(), signIn.models ?? null),
    // An Autoresearch Hobkin needs Pi to load pi-autoresearch in its folder (080-autoresearch).
    autoresearchMissing: (cwd) => autoresearchMissing(cwd),
  })
  // Review, stack, and refresh agents may inspect untrusted third-party PRs, so they never receive private memories.
  const startReviewHobkin = async ({ cwd, title, text, tier }: { cwd: string; title: string; text: string; tier: 'mid' | 'high' | 'max' }) => {
    const hobkins = hobkin().hobkins
    if (!hobkins) throw new Unavailable('This Hobkin does not have durable Hobkins yet. Restart the app to load them.')
    const home = homedir()
    const path = cwd === '~' ? home : cwd.startsWith('~/') ? join(home, cwd.slice(2)) : cwd
    if (!isAbsolute(path)) throw new Unavailable('The folder must be a full path, such as ~/Projects/app.')
    let isFolder = false
    try { isFolder = statSync(path).isDirectory() } catch { /* not there */ }
    if (!isFolder) throw new Unavailable(`The folder ${path} is not there.`)
    const overrides = agentChoices.tierOverrides()
    if (overrides.claude[tier] || overrides.antigravity[tier]) {
      throw new Unavailable("This tier's harness, model, or effort changed while the launch sheet was open. Refresh the tier choices and try again. Nothing started.")
    }
    const start = hobkins.start as (args: Parameters<DurableHobkins['start']>[0] & { privateMemories?: boolean }) => ReturnType<DurableHobkins['start']>
    try {
      return await start.call(hobkins, { cwd: path, title, text, engine: { kind: 'tier', tier }, privateMemories: false })
    } catch (error) {
      if (error instanceof Unavailable || !(error instanceof Error)) throw error
      throw new Unavailable(error.message)
    }
  }
  const stacks = stackService({
    facts: id => stackFacts.get(reviews)!(id),
    start: ({ cwd, title, text }) => startReviewHobkin({ cwd, title, text, tier: 'max' }),
    exists: async id => { try { await handlers['hobkin.read']!({ id }); return true } catch { return false } },
  })
  const serveReviewPreparation = reviewPreparationHttp(token, {
    capture: () => { const seat = operatorExecution(); return seat ? { ...seat.directories, epoch: seat.execution.epoch } : null },
    reviews,
    confirm: confirmSheet?.promptFor('Change Review', { approveLabel: 'Confirm' }),
    stack: stacks.exact,
  })
  const serveReviewVerdict = reviewVerdictHttp(token,{capture:()=>{const seat=operatorExecution();return seat?{...seat.directories,epoch:seat.execution.epoch}:null},read:r=>reviews.operatorVerdictPreview(r),remove:(r,guard,fingerprint)=>reviews.operatorRemove(r,guard,fingerprint),confirm:confirmSheet?.promptFor('Change Review', { approveLabel: 'Confirm' })})
  // The window can read the same proposals, but only a live chat turn can ask for one paid second opinion.
  const profilesFor = (signal?: AbortSignal): NonNullable<HostHandlers['models.profiles']> => async ({ provider }) => {
    const execution = owner.captureExecution()
    const main = (owner.snapshot as Pick<WireSnapshot, 'main'> | null)?.main?.model
    const [settings] = await Promise.all([owner.tiers(), signIn.refresh()])
    const catalog = signIn.models
    const options = catalog && profileOptions(catalog, provider)
    if (!options) throw new Unavailable('No usable models on that account. Check the connection before comparing.')
    const current = () => owner.captureExecution() === execution && signIn.models === catalog && !signal?.aborted
    const confirm = signal && execution && options.reviewer && main !== options.reviewer.model && confirmSheet
      ? confirmSheet.promptFor('Models', { approveLabel: 'Check once', cancelLabel: 'Use chat only' }) : undefined
    const runtime = confirm && !await configLauncher(root) ? ((await access()) as Partial<LiveModelAccess>).runtime : undefined
    if (!current()) throw new Unavailable('The connection changed. Compare again.')
    const comparison = await compareProfiles(options, runtime && confirm ? {
      signal, current, confirm,
      check: (reviewer, rows, deadline) => checkCatalog(runtime, options, reviewer, rows, deadline, current),
    } : undefined, main)
    return { ...comparison, current: { lead: settings.lead, tiers: settings.tiers }, routing: profileRouting(settings) }
  }
  const previews = new PreviewReader()
  // Only the paired phone's delivery path can set the origin, never the message or desktop command arguments.
  const conversationSender = (fromPhone: boolean): NonNullable<HostHandlers['conversation.send']> =>
    async ({ text, images = [], screenCaptures = [], report, review, item, during, sentAt }) => {
      const app = hobkin()
      const pictures = attachments.handles(images)
      // The report goes as Hobkin's terminal app sends it: the whole report, from Hobkin's own list, ahead of the words.
      // A message written during a review carries where the user is in it, and a reply to an action item that item, the same way.
      const about =
        report !== undefined ? ((owner.snapshot?.reports ?? []) as { id?: unknown }[]).find(({ id }) => id === report)
        : review ? reviewBrief(reviews, review)
        : item ? { id: `item:${item.id}`, title: `Action item: ${item.title}`, body: item.body }
        : undefined
      if (report !== undefined && !about) throw new Unavailable("That report is not in Hobkin's list any more.")
      // A turn needs words, so a message of pictures alone gets Hobkin's own.
      const baseWords = text?.trim() ? text : pictures.length ? owner.imageOnlyText : ''
      const withCaptures = appendScreenDictationContext(baseWords, screenCaptures, undefined, { maxChars: 65536, maxBytes: 65536 })
      const words = withCaptures.text.trim() ? withCaptures.text : null
      if (!words) throw Error('A message needs words, an image, or a screen capture.')
      // Pi's force submit: the running turn stops first, as a stop stops it, and the message starts a turn of its own.
      const unsent = during === 'interrupt' ? await interruptMain(app) : null
      // When the user sent it goes to Hobkin as it came, for its timing of the turn, and only when the window sent it. A
      // follow-up says so, and a message that says neither goes as it always has.
      const timing = {
        ...(fromPhone ? { fromPhone } : {}),
        ...(sentAt === undefined ? {} : { sentAt }),
        ...(during === 'follow-up' ? { queue: 'follow-up' as const } : {}),
      }
      const timed = Object.keys(timing).length > 0
      const accepted = await (timed ? app.send(words, about, pictures, timing) : app.send(words, about, pictures))
      attachments.sent(images)
      return { id: accepted.id, queued: accepted.queued === true, ...(unsent?.length ? { unsent } : {}) }
    }
  const sendPhoneMessage = conversationSender(true)
  const handlers: HostHandlers = {
    ...appStateHandlers({ root, owner, revision: () => sync.revision() }),
    'conversation.send': conversationSender(false),
    'conversation.image': ({ messageId, ordinal }) => mainImage(hobkin, sync.shown(), messageId, ordinal),
    'history.image': async ({ id, messageId, ordinal }) => {
      const app = owner.app, main = app?.runtime.main
      const sessionId = (main as { sessionId?: string } | null)?.sessionId
      const image = await history.image(id, messageId, ordinal)
      return owner.app === app && app?.runtime.main === main && (main as { sessionId?: string } | null)?.sessionId === sessionId ? image : null
    },
    'conversation.attach': ({ name, data, agent }) => attachments.attach(hobkin(), limits(), { name, bytes: Buffer.from(data, 'base64'), ...(agent ? { agent } : {}) }),
    'conversation.detach': ({ id }) => {
      attachments.detach(hobkin(), id)
      return done
    },
    'execution.stop': (args) => stopExecution(owner, args),
    'startup.force': (args) => owner.forceStartup(args),
    'conversation.stop': async () => {
      const unsent = await interruptMain(hobkin())
      return { stopped: unsent !== null, unsent: unsent ?? [] }
    },
    'quota.cancel': async ({ id }) => {
      const app = hobkin()
      if (!app.cancelQuota) throw new Unavailable('This Hobkin cannot cancel a quota wait.')
      return { cancelled: await app.cancelQuota(id) }
    },
    'conversation.dequeue': async () => {
      const app = hobkin()
      if (!app.dequeue) throw new Unavailable('This Hobkin cannot take its queue back.')
      return { unsent: await app.dequeue() }
    },
    'conversation.continue': async ({ sentAt }) => {
      const app = hobkin()
      if (!app.continueStopped) throw new Unavailable('This Hobkin cannot continue a stopped turn.')
      const accepted = await app.continueStopped(sentAt === undefined ? {} : { sentAt })
      return { id: accepted.id, queued: accepted.queued === true }
    },
    'slash.list': async (asked) => {
      const agent = slashAgent(asked)
      const commands = await slash.list(owner.app, agent)
      return { commands: !agent && live ? [{ name: '/login', description: 'sign in to a model provider', source: 'hobkin' as const, count: 0 }, ...commands.filter(command => command.name !== '/login')] : commands }
    },
    'slash.run': async ({ name, args = '', ...asked }) => {
      const agent = slashAgent(asked)
      if (agent) return slash.run(hobkin(), name, args.trim(), agent)
      if (name === '/login') {
        await startChatLogin(args.trim())
        return { said: 'Complete the sign-in in your browser. No message was resent.' }
      }
      return name === '/reset' ? owner.resetMain(() => slash.run(hobkin(), name, args.trim())) : slash.run(hobkin(), name, args.trim())
    },
    'avatar.wake': () => {
      hobkin().moods.react({ event: 'woken' })
      return done
    },
    'question.answer': ({ id, revision, value, typed, answers }) => {
      questions.answer(id, { value, typed, answers }, revision)
      return done
    },
    'question.defer': ({ id, revision }) => {
      questions.defer(id, revision)
      return done
    },
    'models.profiles': profilesFor(),
    'models.list': async () => {
      await signIn.refresh()
      return signIn.models!
    },
    'models.update': async () => {
      try {
        return await signIn.updateModels()
      } catch (error) {
        throw new Unavailable(error instanceof Error ? error.message : String(error))
      }
    },
    'models.key-help': ({ provider }) => signIn.keyHelp(provider),
    'models.keychain': ({ provider }) => signIn.useKeychain(provider),
    'models.select': async ({ model, effort }) => {
      // A process that holds the home owns its configuration while it runs, and the script answers whatever is chosen.
      if (owner.held) throw new Unavailable(whyNotLive(owner.state))
      if (!live) throw new Unavailable("The scripted model answers whatever is chosen, so nothing is saved. Start the host with --live to choose Hobkin's model.")
      // Only a model Pi can use now: what the models slice lists, asked again.
      await signIn.refresh()
      const refusal = whyNotUsable(signIn.models!, model, effort)
      if (refusal) throw new Unavailable(refusal)
      try {
        return { ok: true, ...(await owner.selectModel(model, effort)) }
      } catch (error) {
        throw new Unavailable(error instanceof Error ? error.message : String(error))
      }
    },
    'tiers.read': async () => {
      try {
        return await owner.tiers()
      } catch (error) {
        throw new Unavailable(error instanceof Error ? error.message : String(error))
      }
    },
    'tiers.apply': async (change) => {
      // As for the main model: a process that holds the home owns its configuration, and the script saves nothing.
      if (owner.held) throw new Unavailable(whyNotLive(owner.state))
      if (!live) throw new Unavailable("The scripted model answers whatever is chosen, so nothing is saved. Start the host with --live to set Hobkin's tiers.")
      // Only models Pi can use now, at a thinking level each one offers.
      await signIn.refresh()
      for (const setting of Object.values(change.tiers ?? {})) {
        const refusal = setting ? whyNotUsable(signIn.models!, setting.model, setting.effort) : null
        if (refusal) throw new Unavailable(refusal)
      }
      try {
        return await owner.applyTiers(change)
      } catch (error) {
        throw new Unavailable(error instanceof Error ? error.message : String(error))
      }
    },
    // Once, on a home that never chose a model: Hobkin's models from the account the setup found, or Pi's default for the provider connected later.
    'tiers.first': async ({ provider }) => {
      if (owner.held) throw new Unavailable(whyNotLive(owner.state))
      if (!live) throw new Unavailable("The scripted model answers whatever is chosen, so nothing is saved. Start the host with --live to set Hobkin's models.")
      try {
        return await owner.firstModels(async () => {
          await signIn.refresh()
          return signIn.models!
        }, provider)
      } catch (error) {
        throw new Unavailable(error instanceof Error ? error.message : String(error))
      }
    },
    'signin.start': async ({ provider }) => {
      await signIn.start(provider)
      return done
    },
    'signin.recover': async ({ failure }) => {
      await startChatLogin('', failure)
      return done
    },
    'signin.answer': ({ prompt, value }) => {
      signIn.answer(prompt, value)
      return done
    },
    'signin.cancel': () => {
      signIn.cancel()
      return done
    },
    'signin.out': ({ provider }) => signIn.signOut(provider),
    'claude-code.read': async () => ({ status: await lookUpClaude(), settings: claudeCode.read() }),
    'claude-code.apply': async (change) => {
      const settings = claudeCode.apply(change)
      // Mutual exclusion: tiers or kinds assigned to Claude Code clear conflicting overrides on Antigravity.
      const clearAgyTiers: Partial<Record<TierId, null>> = {}
      if (change.tiers) {
        for (const tier of TIER_IDS) {
          if (change.tiers[tier]) clearAgyTiers[tier] = null
        }
      }
      const clearAgyKinds: Record<string, boolean> = {}
      if (settings.enabled) {
        const agyNow = antigravity.read()
        if (agyNow.enabled) {
          for (const kind of ['work', 'sessions', 'routines'] as const) {
            if (settings.kinds[kind] && agyNow.kinds[kind]) clearAgyKinds[kind] = false
          }
        }
      }
      if (Object.keys(clearAgyTiers).length || Object.keys(clearAgyKinds).length) {
        antigravity.apply({
          ...(Object.keys(clearAgyTiers).length ? { tiers: clearAgyTiers } : {}),
          ...(Object.keys(clearAgyKinds).length ? { kinds: clearAgyKinds } : {}),
        })
      }
      return { settings, status: await lookUpClaude() }
    },
    'antigravity.read': async () => ({ status: await lookUpAntigravity(), settings: antigravity.read() }),
    'antigravity.apply': async (change) => {
      const settings = antigravity.apply(change)
      // Mutual exclusion: tiers or kinds assigned to Antigravity clear conflicting overrides on Claude Code.
      const clearClaudeTiers: Partial<Record<TierId, null>> = {}
      if (change.tiers) {
        for (const tier of TIER_IDS) {
          if (change.tiers[tier]) clearClaudeTiers[tier] = null
        }
      }
      const clearClaudeKinds: Record<string, boolean> = {}
      if (settings.enabled) {
        const claudeNow = claudeCode.read()
        if (claudeNow.enabled) {
          for (const kind of ['work', 'sessions', 'routines'] as const) {
            if (settings.kinds[kind] && claudeNow.kinds[kind]) clearClaudeKinds[kind] = false
          }
        }
      }
      if (Object.keys(clearClaudeTiers).length || Object.keys(clearClaudeKinds).length) {
        claudeCode.apply({
          ...(Object.keys(clearClaudeTiers).length ? { tiers: clearClaudeTiers } : {}),
          ...(Object.keys(clearClaudeKinds).length ? { kinds: clearClaudeKinds } : {}),
        })
      }
      return { settings, status: await lookUpAntigravity() }
    },
    // Who the user is, for the first-run setup. Hobkin's snapshot carries the name the window greets them by, so it is
    // read again once the profile is saved.
    ...profileHandlers({
      root: () => owner.app?.runtime.directory ?? resolveDataRoot(root),
      saved: async () => {
        await owner.app?.refresh()
      },
    }),
    // Hobkin's directions, AGENTS.md in its data root, edited in Settings. Hobkin reads it fresh each turn and run.
    ...directionsHandlers({ root: () => owner.app?.runtime.directory ?? resolveDataRoot(root), capture: recoverySeat }),
    'settings.read': args => {
      const file = new UiSettingsFile(owner.app?.runtime.directory ?? resolveDataRoot(root))
      return { ...file.read(args), path: file.path }
    },
    'settings.save': args => new UiSettingsFile(owner.app?.runtime.directory ?? resolveDataRoot(root)).save(args),
    'voice.saveRecording': ({ data }) => audioNotes.create(data),
    'voice.audioClip': ({ id, side }) => audioNotes.read(id, side),
    'voice.appendRecording': async args => { await audioNotes.append(args); return { ok: true } },
    'voice.finishRecording': args => audioNotes.finish(args),
    'voice.discardRecording': async ({ id }) => { await audioNotes.discard(id); return { ok: true } },
    'voice.playRecording': ({ clip }) => replyAudio.playRecording(() => audioNotes.playback(clip)),
    'voice.stopPlayback': () => ({ stopped: replyAudio.stop() }),
    'voice.read': () => voiceSettings.readViewWithSource((raw) => voiceKeys.detectSource(raw)),
    'voice.save': (change) => {
      voiceKeys.clear()
      return voiceSettings.save(change, (raw) => voiceKeys.detectSource(raw))
    },
    'voice.transcripts': async ({ limit }) => { await voiceTranscripts.flush(); return voiceTranscripts.list(limit) },
    'voice.transcript': async ({ id }) => { await voiceTranscripts.flush(); return voiceTranscripts.read(id) },
    // Pi on this Mac. Nothing installs unless the caller hands the installers in: only the entry does (main.ts).
    ...piSetupHandlers({
      live,
      read: readPi,
      installPi: async () => {
        await desktopPi?.requireMissing()
        await (options.installPi ?? refuseInstall)()
      },
      installPackage: async name => {
        await desktopPi?.requireLocal()
        await (options.installPiPackage ?? refuseInstall)(name)
      },
      installNode: options.installNode,
      refreshPath: options.refreshPath,
    }),
    // The TLA+ tools, set up by the first-run setup by default, then looked for again so the YOLO page sees them.
    ...proofToolsHandlers({
      live,
      home: () => owner.app?.runtime.directory ?? resolveDataRoot(root),
      install: options.installProofTools,
      found: () => proofs.findTools(),
    }),
    'setup.hex-status': () => hex?.check() ?? null,
    'setup.install-hex': () => {
      if (!hex) throw new Unavailable('Hex setup needs the installed Mac app.')
      if (hex.state === 'unchecked') throw new Unavailable('Check Hex in Settings before installing.')
      void hex.start()
      return { started: true }
    },
    // Everything Hobkin needs on this Mac, for the setup's review. Pi and the models are read as their own commands read them.
    ...setupNeedsHandlers({
      hex: hex ? () => hex.check() : undefined,
      pi: async () => handlers['setup.pi']!({}),
      models: async () => handlers['models.list']!({}),
      proofTools: async () => {
        const { findTools } = await loadProofRuntime()
        if (!findTools) throw new Unavailable('The proof tools could not be checked.')
        return findTools(owner.app?.runtime.directory ?? resolveDataRoot(root))
      },
      claude: async () => ({ settings: claudeCode.read(), status: await lookUpClaude() }),
      antigravity: async () => ({ settings: antigravity.read(), status: await lookUpAntigravity() }),
      ownNode: nodeBin(root),
      presses: programs.offers,
    }),
    ...programs.handlers,
    // A work computer's launcher, asked for and kept in the config (025-onboarding), then the main conversation starts behind it.
    'setup.launcher': async ({ command, replace }) => {
      if (!live) throw new Unavailable('This is the scripted development host, so no launcher is kept. Start the host with --live to use one.')
      const expected = desktopPi ? await desktopPi.replacement(replace) : replace
      await useLauncher(command, { ...(await configDeps(root)), restart: verified => {
        desktopPi?.use(verified)
        setupOwnerStarted = true
        return owner.restart()
      } }, expected)
      if (!desktopPi) await signIn.refresh()
      return readPi()
    },
    ...projectsHandlers(),
    // The setup's answers, the first context: the app's own copy, and Hobkin's facts in front of its directions.
    // The answer to its question about usage counts too, which only a live host on the real home makes Hobkin's setting.
    ...setupAnswerHandlers({ root: () => owner.app?.runtime.directory ?? resolveDataRoot(root), live, real }),
    // Settings' Usage events switch, the same setting the setup asks about, kept only by a live host on the real home.
    ...usageUploadHandlers({
      root: () => owner.app?.runtime.directory ?? resolveDataRoot(root),
      live,
      real,
      cancel: () => (owner.app as (HobkinApplication & { remote?: { cancel?: () => void } }) | null)?.remote?.cancel?.(),
    }),
    // The routine cards for the goals picked in the setup, read from Hobkin's templates and the user's own (044).
    ...setupWatcherHandlers({ root: () => owner.app?.runtime.directory ?? resolveDataRoot(root) }),
    // The folder and projects picked in the setup, handed to work mode as the Work screen's actions are: through
    // Hobkin's own work functions while it is open here, then its state read again so Work shows them.
    ...setupWorkHandlers({ root: () => hobkin().runtime.directory, refresh: () => hobkin().refresh() }),
    // Whether this host runs older code than what is on disk, and the way to load it: the host closes as it does on
    // a signal, and the app that started it starts another. Answered first, so the window hears it went.
    'system.internet': () => live ? internetReachable() : null,
    'system.metrics': ({ temperature }) => systemMetrics(root, temperature),
    // How integrations show an agent's finished reply, and a gloss's words as speech (093-reply-glosses).
    'replies.dress': ({ text, surface, role }) => loadedIntegrations.dress({ text, surface, role: role ?? 'assistant' }),
    'replies.say': ({ by, text, lang }) => loadedIntegrations.say(by, text, lang ?? null),
    'replies.play': ({ by, text, lang }) => replyAudio.play(by, text, lang ?? null),
    'replies.stop': () => ({ stopped: replyAudio.stop() }),
    'usage.facts': () => usageFacts(root, options.backupsDir ?? `${root}-backups`),
    'backup.list': () => {
      if (!operatorHome.current(uiDrive.home, dataRootPath)) throw new Unavailable('The selected backup home is unavailable.')
      return nativeBackupInventory(backups.state(), nativeRecoverySeat())
    },
    'backup.config': ({ version, ...change }) => {
      if (!recoverySeat()) throw new Unavailable('The selected backup home is unavailable.')
      return nativeBackupInventory(backups.setConfig(change, version), nativeRecoverySeat())
    },
    'backup.now': async () => {
      if (!recoverySeat()) throw new Unavailable('The selected backup home is unavailable.')
      return nativeBackupInventory(await backups.backupNow(), nativeRecoverySeat())
    },
    'backup.restore': async ({ name, identity, recoveryRevision, phrase }) => {
      const guard = nativeBackupGuard(nativeRecoverySeat, { name, identity, recoveryRevision })
      if (!guard() || nativeRestoreGuard) throw new Unavailable('The selected backup home changed or a restore is underway. Select again.')
      nativeRestoreGuard = guard
      try { return { ok: true as const, ...(await backups.restoreConfirmed(name, identity, phrase, guard)) } }
      finally { nativeRestoreGuard = null }
    },
    'host.code': () => hostCode(startedAt),
    'host.restart': () => {
      if (replyAudio.busy) throw new Unavailable('Stop audio playback before restarting the host.')
      if (voiceBridgeInstance.isTalking || !speech.retire()) throw new Unavailable('Finish speaking or transcribing before restarting the host.')
      setTimeout(() => process.kill(process.pid, 'SIGTERM'), 150).unref()
      return { ok: true as const }
    },
    // And Update: one agent on the mid tier brings the copy up to date, started the way hobkin.start starts one.
    ...versionHandlers({
      versions,
      restarts: kept,
      start: async ({ cwd, title, text }) => {
        const result = await sourceUpdater.start(
          () => live ? owner.captureExecution() : null,
          created => durableHandlers['hobkin.start']({ cwd, title, text, engine: { kind: 'tier', tier: 'mid' } }, created),
          (id) => handlers['hobkin.read']!({ id }),
        )
        publish()
        return result
      },
      exists: async (id) => {
        try {
          await handlers['hobkin.read']!({ id })
          return true
        } catch {
          return false
        }
      },
    }),
    'integrations.setRunning': async ({ id, running }) => {
      await loadedIntegrations.setRunning(id, running)
      if (id === 'browser' && owner.app) setNativeBrowser(owner.app.runtime.directory, running)
      replyAudio.clear(id)
      return { id, running }
    },
    'native-browser.read': () => ({ on: useNativeBrowser() }),
    'native-browser.set': async ({ on }) => {
      const directory = hobkin().runtime.directory
      const hasBrowser = loadedIntegrations.catalog().some((entry) => entry.id === 'browser')
      if (hasBrowser) await loadedIntegrations.setRunning('browser', on)
      setNativeBrowser(directory, on)
      publish()
      return { on }
    },
    // Integrations changes Pi's configuration only on the user's word, through Pi's own code (023-integrations).
    'integrations.refresh': () => integrations.refresh(),
    'integrations.turn-off': ({ name }) => integrations.turnOff(name),
    'integrations.turn-on': ({ name }) => integrations.turnOn(name),
    'integrations.remove': ({ name }) => integrations.remove(name),
    // Skills and Pi extensions change Pi's settings only on the user's word, through the code `pi config` runs (039-skills-and-extensions).
    'skills.refresh': () => skills.refresh(),
    'skills.read': ({ path }) => skills.read(path),
    'skills.turn-off': ({ path, version }) => skills.turnOff(path, version),
    'skills.turn-on': ({ path, version }) => skills.turnOn(path, version),
    'extensions.refresh': () => piExtensions.refresh(),
    'extensions.check-updates': () => piExtensions.checkUpdates(),
    'extensions.turn-off': ({ path, expected }) => piExtensions.turnOff(path, expected),
    'extensions.turn-on': ({ path, expected }) => piExtensions.turnOn(path, expected),
    'system.open': ({ url }) => {
      // Checked again here, so no opener is ever handed an address the registry's pattern let through.
      ;(options.openSystem ?? (() => {}))(openableUrl(url).href)
      return done
    },
    ...canvasHandlers(canvases),
    ...widgetHandlers(homeWidgets),
    // Driving the window for the user: the host records the move or draft and tells the window, which carries it out.
    'view.open': ({ screen }) => {
      nudge.open(screen)
      return done
    },
    'view.spotlight': () => {
      nudge.spotlight()
      return done
    },
    'view.back': () => {
      nudge.back()
      return done
    },
    'conversation.draft': ({ text }) => {
      nudge.draft(text)
      return done
    },
    'appearance.set': ({ palette, name, asked, style }) => appearance.set(palette, name, asked, style),
    'appearance.image': async ({ path }) => appearance.keepImage(await readThemeImage(path)),
    'appearance.image-data': ({ id }) => appearance.imageData(id),
    'appearance.scene': async ({ path }) => appearance.keepScene(await readThemeScene(path)),
    'appearance.scene-code': ({ id }) => appearance.sceneCode(id),
    'appearance.scene-report': (report) => appearance.sceneReport(report),
    'appearance.scene-state': () => appearance.sceneState(),
    'appearance.guide': () => appearance.guide(),
    'appearance.themes': () => appearance.kept(),
    'appearance.pick': ({ id, expected }) => appearance.pick(id, expected),
    'appearance.rename': ({ id, name, expected }) => appearance.rename(id, name, expected),
    'appearance.remove': ({ id, expected }) => appearance.remove(id, expected),
    'appearance.photo': ({ id }) => appearance.photo(id),
    'appearance.use': ({ theme, expected }) => appearance.use(theme, expected),
    'appearance.customize': ({ request }) => customTheme.start(request),
    'appearance.status': ({ id }) => customTheme.status(id),
    'file.read': ({ path, known }) => previews.read(path, known),
    'file.open': async ({ path, pdfInChrome, htmlInBrowser }) => {
      const real = await openablePath(path)
      if (htmlInBrowser) {
        if (pdfInChrome || !path.toLowerCase().endsWith('.html') || !real.toLowerCase().endsWith('.html')) {
          throw new Unavailable('Only a local HTML file opens in the default browser.')
        }
        if (!options.openHtml) throw new Unavailable('No default browser opener is available.')
        await options.openHtml(real)
      } else {
        await options.openFile?.(real, pdfInChrome)
      }
      return done
    },
    // The Work screen's actions, each one of Hobkin's own work actions. An integration hears how each ended (`afterCommand`).
    ...workHandlers({
      app: hobkin, root: () => hobkin().runtime.directory,
      capture: () => {
        const seat = workExecution()
        return seat && { app: seat.app, home: root, epoch: seat.epoch, work: homeEvidence(workOf(seat.snapshot), (url, head) => mergedPulls?.openAt(url, head) ?? false) }
      },
      offlineReady,
    }),
    // A project's goals from its page: Plan it starts the Hobkin that plans one with the user, on the high tier (080-project-goals).
    ...goalHandlers({
      root: () => hobkin().runtime.directory,
      start: async ({ cwd, title, text }) => handlers['hobkin.start']!({ cwd, title, text, engine: { kind: 'tier', tier: 'high' } }),
      refresh: () => hobkin().refresh(),
    }),
    ...workQueueHandlers({ app: hobkin, root: () => hobkin().runtime.directory }),
    // Work in numbers: Hobkin's fold of its own records, with the AI reviews the host keeps, kept for a minute (053).
    'work.metrics': ({ days }) => readWorkMetrics(days),
    // TLA+ proof runs: read, stopped and repeated through Hobkin's own proof functions, when the runtime running has them.
    ...proofHandlers({ keeper: proofs, home: () => hobkin().runtime.directory }),
    // Ludicrous mode: Let's plan this, Go Ludicrous and Stop, from the window alone, passed to Hobkin's conductor (076).
    ...ludicrousHandlers({ conductor: () => hobkin().ludicrous ?? null, root: () => hobkin().runtime.directory, keeper: ludicrous, externalCompute: live && real }),
    ...poolHandlers(() => hobkin().runtime.directory, { live, real }),
    // Its agents and routines, stopped or told something while they work, by run id (011-work).
    ...agentHandlers({
      app: hobkin,
      runs: () => (owner.snapshot?.runs ?? []) as RunSummary[],
      models: async () => (await signIn.refresh(), signIn.models ?? null),
      images: imagesForAgents,
      schedules: () => agentSchedules.read(owner.snapshot),
      onClaudeCode: (run) => claudeRuns.has(run as { harnessId?: unknown }),
      onAntigravity: (run) => antigravityRuns.has(run as { harnessId?: unknown }),
      antigravityModels: lookUpAntigravityModels,
    }),
    // An agent's schedules, cancelled, paused or run now from the window's list, through Hobkin's own methods (056).
    ...newProjectHandlers({ root: () => hobkin().runtime.directory, refresh: () => hobkin().refresh() }),
    ...guideHandlers({ root: () => hobkin().runtime.directory, refresh: () => hobkin().refresh() }),
    'work.local-test': ({ slug }) => localTestOf(hobkin().runtime.directory, slug),
    ...catchUpHandlers({ app: hobkin }),
    ...dreamHandlers({ app: hobkin }),
    ...folderPickHandlers({ pick: options.pickFolder ?? (async () => null) }),
    ...scheduleHandlers({
      operations: () => scheduleOperationsOf(hobkin()),
      schedules: () => agentSchedules.read(owner.snapshot),
      runs: () => scheduleRunsOf(hobkin()),
      mainClearedAt: () => sync.clearedAtNow(),
    }),
    // A command an agent runs in the background, stopped or its output read from the window, through Hobkin's own methods (109).
    ...backgroundCommandHandlers({
      operations: () => backgroundCommandOperationsOf(hobkin()),
      commands: () => backgroundCommands.read(owner.snapshot),
    }),
    // What Hobkin remembers for every agent, on the window's Memory page, through Hobkin's own memory functions (057).
    ...memoryHandlers({ operations: () => memoryOperationsAt(owner.app?.runtime.directory ?? resolveDataRoot(root)) }),
    // Durable Hobkins (034-durable-hobkins): Hobkin's runtime keeps them, and the host checks only what it knows.
    ...durableHandlers,
    // The main Hobkin's words for the user's iPhone (104-phone-notifications).
    'phone.tell': async ({ text }) => ({ note: await phoneNotices!.tell({ id: 'main', title: 'Companion' }, text) }),
    // The pi-autoresearch session in a durable Hobkin's folder, for its page's dashboard (080-autoresearch).
    ...autoresearchHandlers({ app: hobkin, data: () => hobkin().runtime.directory }),
    // Action Items answered from the window, each through Hobkin's own decision or learning action (012).
    ...decisionHandlers({ app: hobkin }),
    // And dismissed from it with Hobkin's own dismissal.
    ...actionDismissalHandlers({ root: () => hobkin().runtime.directory, refresh: () => hobkin().refresh() }),
    ...reportHandlers({ app: hobkin }),
    ...reminderHandlers({ root: () => hobkin().runtime.directory, changed: publish }),
    // A routine's switch, its times and Run now, each through Hobkin's own runner (010-routines).
    ...routineHandlers({ app: hobkin, home: () => root }),
    // The templates the Routines screen offers, Hobkin's and the user's own, read as setup reads them.
    ...routineTemplateHandlers({ root: () => owner.app?.runtime.directory ?? resolveDataRoot(root) }),
    // Change Review: prepared reviews, the reviewer's notes, and verdicts (005, 009).
    ...reviewHandlers(reviews, 'window', knownPulls),
    // Make it a stack: one max-tier agent splits the change, started the way hobkin.start starts one.
    ...stacks.handlers,
    // Code stale, refresh: one agent on the mid tier (ordinary coding work, spec 017) brings the branch up to date, started the same way.
    ...refreshHandlers({
      facts: (id) => refreshFacts.get(reviews)!(id),
      start: ({ cwd, title, text }) => startReviewHobkin({ cwd, title, text, tier: 'mid' }),
      exists: async (id) => {
        try {
          await handlers['hobkin.read']!({ id })
          return true
        } catch {
          return false
        }
      },
    }),
    // The review's own agent (086): one durable Hobkin for each review, on the high tier, kept in the home and ended by a verdict.
    ...discussHandlers(reviews, {
      root,
      facts: async (id) => ({ ...(await stackFacts.get(reviews)!(id)), base: reviews.status(id).code?.base ?? null }),
      start: ({ cwd, title, text }) => startReviewHobkin({ cwd, title, text, tier: 'high' }),
      read: async (id) => handlers['hobkin.read']!({ id }),
      history: async (id) => handlers['history.open']!({ id }),
      reopen: async (id) => handlers['hobkin.reopen']!({ id }),
      say: async (id, text) => handlers['hobkin.say']!({ id, text }),
      end: async (id) => handlers['hobkin.end']!({ id }),
    }),
    // A pull request's description beside the review (086): made brief on the mid tier and kept in the home, and its
    // images fetched here, GitHub's with gh's token, since the window draws no image from the web itself.
    ...descriptionHandlers({
      root,
      review: async (id) => {
        const { review } = await handlers['review.get']!({ id })
        return { title: review.change.title, description: review.change.description ?? null }
      },
      ask: ({ system, prompt, signal }) => quick({ pass: 'brief', system, prompt, signal }),
      guidance: async () => (await import('hobkin/src/cli/presidential-brief.mjs')).presidentialBrief(),
      ...(options.reviewGh ? { token: ghTokenOf(options.reviewGh) } : {}),
    }),
    'agent.session': ({ report }) => readJobSession({ data: () => hobkin().runtime.directory, snapshot: () => ({ reports: owner.snapshot?.reports, completedJobReports: owner.snapshot?.completedJobReports }), state: () => runtimeDocument(hobkin().runtime) }, report),
    // A run's steps its feed let go, and a tool's whole output, read back from its saved session (052 S18).
    ...olderStepsHandlers({ data: () => hobkin().runtime.directory, state: () => runtimeDocument(hobkin().runtime) }),
    ...teamsReportHandlers(),
    // An integration's workflows: the user's press, and turning one on or off.
    ...workflowHandlers({ app: hobkin }),
    'history.list': ({ discoveryOnly }) => boundHistoryRead(discoveryOnly, () => history.list(discoveryOnly === true)),
    'history.open': ({ id, discoveryOnly }) => boundHistoryRead(discoveryOnly, () => history.open(id, discoveryOnly === true)),
    // Last, so a simulated new Mac answers the setup in place of this one.
    ...options.simulation,
  }

  const remoteUnavailable = async (): Promise<never> => {
    throw Error('Unavailable to remote voice')
  }
  const indexRecordsById = (rows: unknown[]): Map<string, Record<string, unknown>[]> => {
    const index = new Map<string, Record<string, unknown>[]>()
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      if (!remoteRecord(row) || typeof row.id !== 'string') continue
      let list = index.get(row.id)
      if (!list) {
        list = []
        index.set(row.id, list)
      }
      list.push(row)
    }
    return index
  }
  const nativeTarget = (
    id: string,
    precomputed?: {
      binding: ReturnType<typeof preferenceBinding>
      durableById: Map<string, Record<string, unknown>[]>
      visibleById: Map<string, Record<string, unknown>[]>
    },
  ) => {
    const binding = precomputed ? precomputed.binding : preferenceBinding()
    if (!binding || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return null
    let rows: Record<string, unknown>[]
    let current: Record<string, unknown>[]
    if (precomputed) {
      rows = precomputed.durableById.get(id) ?? []
      current = precomputed.visibleById.get(id) ?? []
    } else {
      const visible: unknown = owner.snapshot?.decisions, visibleRows: unknown[] = Array.isArray(visible) ? visible : []
      rows = readActionDecisions(dataRootPath).filter((r): r is Record<string, unknown> => remoteRecord(r) && r.id === id)
      current = visibleRows.filter((r): r is Record<string, unknown> => remoteRecord(r) && r.id === id)
    }
    if (rows.length !== 1 || current.length !== 1) return null
    const r = rows[0]!, to = r.answerTo
    if (
      !visibleMetadata(r) || !visibleMetadata(current[0]!) || !remoteRecord(to) || to.kind !== 'action' || Object.keys(to).length !== 1 || r.learn || r.rule || r.always ||
      r.yolo || r.risk || r.routine || r.handedAt || r.answeredAt || r.workContext || r.deadline || !Array.isArray(r.choices)
    ) return null
    if (r.choices.filter((c) => remoteRecord(c) && c.value === 'done').length !== 1) return null
    const fingerprint = (r: Record<string, unknown>) =>
      JSON.stringify([
        r.id,
        r.answerTo,
        r.question,
        r.tldr,
        r.choices,
        r.at,
        r.key,
        r.learn,
        r.rule,
        r.always,
        r.yolo, r.risk, r.routine,
        r.handedAt,
        r.answeredAt,
        r.workContext,
        r.deadline,
      ])
    if (fingerprint(r) !== fingerprint(current[0]!)) return null
    const ref = createHash('sha256').update(JSON.stringify([binding.epoch, r])).digest('hex')
    return {
      id,
      revision: parseInt(ref.slice(0, 12), 16),
      ref,
      effect: 'record_action_done',
      destination: 'local_action_journal',
      choices: ['done'],
    }
  }
  const nativeActions: RestrictedActionSeat = {
    resolve: (id, kind) =>
      kind === 'answer_action_item' ? nativeTarget(id) : options.remoteRestrictedActions?.resolve(id, kind) ?? null,
    propose: (name, args, p) => {
      requireLivePrincipal(p)
      if (name !== 'answer_action_item') return options.remoteRestrictedActions?.propose(name, args, p) ?? null
      const id = args.target_id
      if (typeof id !== 'string' || args.answer !== 'done' || Object.keys(args).length !== 2) return null
      const target = nativeTarget(id)
      return target &&
        {
          kind: name,
          targetId: id,
          revision: target.revision,
          parameters: { answer: 'done' },
          summary:
            `Record local Action Item ${id} as done (revision ${target.revision}); no task will run. Reference ${target.ref}.`,
        }
    },
    commit: async (intent, p, guard) => {
      guard()
      requireLivePrincipal(p)
      if (intent.kind !== 'answer_action_item') {
        if (!options.remoteRestrictedActions) throw Error('Restricted executor unavailable')
        return options.remoteRestrictedActions.commit(intent, p, guard)
      }
      const target = nativeTarget(intent.targetId)
      if (
        !target || !p.grants.includes('approvals') || intent.revision !== target.revision ||
        intent.parameters.answer !== 'done' || !intent.summary.endsWith(`Reference ${target.ref}.`)
      ) throw Error('Stale action item')
      // No await between checking the durable row and the one permitted journal append.
      guard()
      requireLivePrincipal(p)
      settleDecision(dataRootPath, target.id, 'Confirmed as already handled by signed device approval.')
      void owner.app?.refresh().catch(() => {})
    },
  }
  const mergedRemoteSnapshot = (): ObservedHostSnapshot | null => {
    const raw = owner.snapshot
    if (!raw) return null
    return antigravitySubagents.merge(antigravityRuns.mark(claudeRuns.mark(raw))) as ObservedHostSnapshot
  }
  const remoteAttachmentOwners = new Map<string, { deviceId: string; agentId: string }>()
  const verifyRemoteImageBytes = (bytes: Buffer, mime: string): boolean => {
    if (bytes.length < 12 || bytes.length > 3 * 1024 * 1024) return false
    if (mime === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    if (mime === 'image/png') {
      return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
    }
    if (mime === 'image/webp') {
      return bytes.subarray(0, 4).toString('ascii') === 'RIFF' && bytes.subarray(8, 12).toString('ascii') === 'WEBP'
    }
    return false
  }
  const consumeRemoteAttachments = (
    ids: readonly string[] | undefined,
    agentId: string,
    principal: RemoteVoicePrincipal,
  ): string[] => {
    if (!ids?.length) return []
    if (ids.length > 4 || new Set(ids).size !== ids.length) throw Error('Invalid attachments')
    const verified: string[] = []
    for (const id of ids) {
      const ownerRec = remoteAttachmentOwners.get(id)
      if (!ownerRec || ownerRec.deviceId !== principal.deviceId || ownerRec.agentId !== agentId) {
        throw Error('Attachment not owned by this device or conversation')
      }
      verified.push(id)
    }
    for (const id of verified) remoteAttachmentOwners.delete(id)
    return verified
  }
  /** The phone's requests by the ids it gave them: each has its effect once, however often it arrives. */
  const phoneRequests = new Once()
  let launchRead: { at: number; sources: Promise<LaunchSources> } | null = null
  const launchSources = (recheck = false): Promise<LaunchSources> => {
    if (!recheck && launchRead && Date.now() - launchRead.at < 30_000) return launchRead.sources
    const read = async (): Promise<LaunchSources> => {
      const [tiers, claude, agy] = await Promise.all([owner.tiers(), lookUpClaude(), lookUpAntigravity()])
      const kept = agentChoices.tierOverrides()
      return {
        tiers: fromHost(tiers, { config: { lead: { model: '', effort: 'medium' }, tiers: { fast: null, mid: null, high: null, max: null } }, checks: null }),
        models: signIn.models ? choicesFromPi(signIn.models) : [],
        claude: { isInstalled: claude.installed, settings: claudeCode.read(), tiers: kept.claude },
        antigravity: { isInstalled: agy.installed, settings: antigravity.read(), tiers: kept.antigravity, models: agy.models ?? [] },
        projects: (owner.snapshot as { work?: { projects?: readonly unknown[] } } | null)?.work?.projects ?? [],
      }
    }
    const sources = read()
    launchRead = { at: Date.now(), sources }
    sources.catch(() => { launchRead = null })
    return sources
  }
  const activityNow = (run: string) => {
    const snap = owner.snapshot as { mainActivity?: JobActivity[string]; activity?: JobActivity[string] } | null
    return (run === 'main' ? (snap?.mainActivity ?? snap?.activity) : jobActivityOf(snap)?.[run]) ?? []
  }
  const phoneFiles = new PhoneFiles(() => owner.app?.runtime.directory ?? resolveDataRoot(root))
  const relayDay = new RelayDay({
    file: () => join(owner.app?.runtime.directory ?? dataRootPath, 'client', 'relay-day.json'),
    read: async () => registeredRelay?.dailyBytes() ?? null,
  })
  const phoneClosing = agentClosing({
    kept: async (id) => (await runtimeDocument(hobkin().runtime)).hobkins?.[id],
    hasHelpersOut: (id, { run }) => new Subagents(mergedRemoteSnapshot() ?? {}).of(id, run).some(isOut),
    end: async (id, how) => {
      const isEnded = await endHobkin(hobkin().hobkins!, id, { data: () => hobkin().runtime.directory, onEnd: agentChoices.onEnd }, how)
      if (isEnded) {
        log(`Remote phone: closed agent ${id}`)
        phoneNotices?.read(id)
      }
      return isEnded
    },
    reopen: async (id) => {
      await hobkin().hobkins!.reopen!(id)
      log(`Remote phone: opened agent ${id} again`)
    },
    shown: async () => {
      // A refresh under way read the state before this change.
      await hobkin().refreshing?.catch(() => {})
      await hobkin().refresh()
    },
  })
  const phoneContents = new RemoteContents({
    snapshot: mergedRemoteSnapshot,
    mainThread: () => (owner.app?.runtime.main as { sessionId?: string } | null | undefined)?.sessionId,
    activity: activityNow,
    readHobkin: async (id) => handlers['hobkin.read']!({ id }),
    readLaunch: async () => launchItem(await launchSources()),
    lastUsage: () => {
      if (!live) return null
      try {
        const reading = readLastPlans(owner.app?.runtime.directory ?? resolveDataRoot(root))
        return reading.plans.length || reading.unmetered?.length ? usageItemFromReading(reading) : null
      } catch {
        return null
      }
    },
    readUsage: async () => {
      if (!live) return { id: 'usage', plans: [] }
      const reading = await readPlanUsage(owner.app?.runtime.directory ?? resolveDataRoot(root))
      return usageItemFromReading(reading)
    },
    history: new PhoneHistory({
      list: () => history.list(),
      open: (file) => history.open(file),
      agents: async () => (await runtimeDocument(hobkin().runtime)).hobkins ?? {},
      changed: () => voiceBridge?.phoneListsChanged(),
    }),
    changed: () => voiceBridge?.phoneListsChanged(),
    files: new RemoteFiles({
      dataRoot: dataRootPath,
      backupsDir: options.backupsDir ?? `${root}-backups`,
      secret: () => remoteOwner?.identity.fileSecret ?? null,
      fromPhone: () => phoneFiles.folder,
    }),
  })
  const phoneSeat: PhoneSeat = {
    read: (list) => phoneContents.read(list),
    get conferences() { return loadedIntegrations.phoneConferences },
    rows: (rows) => phoneRows(rows, mergedRemoteSnapshot(), activityNow),
    files: phoneContents.files,
    closing: phoneClosing,
    uploads: { files: phoneFiles, hasRoomFor: (bytes) => relayDay.hasRoomFor(bytes) },
    markRead: async (ids) => {
      const listed = phoneContents.listed(ids)
      if (listed.length) await handlers['reports.readAll']!({ ids: listed })
    },
    get notices(): PhoneSeat['notices'] {
      const identity = apple ? remoteOwner?.identity : undefined
      return identity && ((deviceId, where) => identity.setNoticePhone(deviceId, where))
    },
    seen: async (id) => {
      phoneNotices?.read(id)
      if ((mergedRemoteSnapshot()?.hobkins ?? []).some((row) => row.id === id && visibleMetadata(row))) await handlers['hobkin.seen']!({ id })
    },
    answerAction: async ({ id, by, value, typed }) => {
      const target = phoneContents.actionTarget(id)
      if (!target || target.by !== by) return
      if (by === 'decision') {
        await handlers['decision.answer']!({ id: target.answerId, value, ...(typed ? { typed } : {}) })
      } else if (by === 'learning') {
        if (value === 'yes' || value === 'later' || value === 'no') await handlers['learning.answer']!({ id: target.answerId, value })
      } else if (value === 'take' || value === 'skip' || value === 'yes' || value === 'later' || value === 'no') {
        await handlers['action.answer']!({ id: target.answerId, value })
      }
    },
    enableRoutine: async (id, enabled) => {
      if (!phoneContents.hasRoutine(id)) return
      await handlers['routine.enable']!({ id, enabled })
    },
    runRoutine: async (id) => {
      if (!phoneContents.hasRoutine(id)) return
      await handlers['routine.run']!({ id })
    },
  }
  let apple: Pick<ApplePush, 'send'> | null | undefined = options.phoneNotices ? undefined : null
  phoneNotices = new PhoneNotices({
    file: () => join(owner.app?.runtime.directory ?? dataRootPath, 'client', 'phone-notices.json'),
    // Talking to Hobkin here is being here, with no hand on anything.
    use: async () => (voiceBridge?.leases.active?.principal.kind === 'local' ? { isUnlocked: true, idleMs: 0 } : options.phoneNotices!.use()),
    phone: () => {
      if (apple === null || storeFailed) return null
      if (!apple || !remoteOwner) return undefined
      return remoteOwner.access.state().enabled ? remoteOwner.identity.noticePhone : null
    },
    seenSince: (agent) => {
      const snapshot = mergedRemoteSnapshot()
      if (agent === 'main') {
        // The main conversation is always in the window, so a sign of the user from it is a look at it.
        const at = moment((snapshot?.messages as readonly { role?: string; at?: unknown }[] | undefined)?.findLast(({ role }) => role === 'assistant')?.at)
        return snapshot && !snapshot.busy && at !== undefined && user.seenAt >= at ? at : null
      }
      const waiting = snapshot?.hobkins?.find(({ id }) => id === agent)?.waiting
      return waiting?.seen ? (moment(waiting.since) ?? null) : null
    },
    send: async (phone, notice) => apple!.send(phone, notice),
    gone: async (phone) => remoteOwner?.identity.dropNoticePhone(phone.token),
    log,
  })
  void options.phoneNotices?.apple().catch(() => null).then((way) => {
    apple = way
    void phoneNotices?.look()
  })
  /** One message of the phone, for the agent it named. The words and files go nowhere but to that agent. */
  const sendFromPhone = async (
    agentId: string,
    text: string,
    principal: RemoteVoicePrincipal,
    images: readonly string[] | undefined,
    { messageId, report, files }: { messageId?: string; report?: string; files?: readonly string[] },
  ): Promise<'sent' | 'queued'> => {
    const words = text.trim()
    if (Buffer.byteLength(words) > MESSAGE_BYTES || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(words)) {
      throw Error('Invalid message')
    }
    return phoneFiles.sendWith(files, words, (message) => giveToAgent(agentId, message, principal, images, messageId, report))
  }
  const giveToAgent = async (
    agentId: string,
    trimmed: string,
    principal: RemoteVoicePrincipal,
    images: readonly string[] | undefined,
    messageId: string | undefined,
    report: string | undefined,
  ): Promise<'sent' | 'queued'> => {
    const verifiedImages = consumeRemoteAttachments(images, agentId, principal)
    if (!trimmed && verifiedImages.length === 0) {
      throw Error('Invalid message')
    }
    if (report !== undefined && (agentId !== 'main' || !phoneContents.listed([report]).length)) throw Error('Unknown report')
    if (messageId) phoneContents.sent.sending(agentId, messageId, trimmed, Date.now())
    try {
      if (agentId === 'main') {
        const sent = await sendPhoneMessage({
          text: trimmed,
          ...(report === undefined ? {} : { report }),
          ...(verifiedImages.length ? { images: verifiedImages } : {}),
        })
        const queued = Boolean(sent && typeof sent === 'object' && 'queued' in sent && (sent as { queued?: unknown }).queued)
        return queued ? 'queued' : 'sent'
      }
      const snap = mergedRemoteSnapshot()
      if (/^[a-f0-9]{8}$/.test(agentId)) {
        // One that just started may not be in the snapshot yet, so Hobkin itself says whether the phone may see it.
        if (!visibleMetadata((await handlers['hobkin.read']!({ id: agentId })).hobkin)) throw Error('Agent not found')
        const said = await handlers['hobkin.say']!({
          id: agentId,
          text: trimmed,
          ...(messageId ? { noteId: messageId.toLowerCase() } : {}),
          ...(verifiedImages.length ? { images: verifiedImages } : {}),
        })
        const queued = Boolean(said && typeof said === 'object' && 'queued' in said && (said as { queued?: unknown }).queued)
        return queued ? 'queued' : 'sent'
      }
      const activeRun = (snap?.runs ?? []).find((r) => r.id === agentId && visibleMetadata(r))
      if (activeRun) {
        await handlers['agent.say']!({
          run: agentId,
          text: trimmed,
          ...(verifiedImages.length ? { images: verifiedImages } : {}),
        })
        return 'sent'
      }
      throw Error('Agent not found')
    } catch (error) {
      if (messageId) phoneContents.sent.failed(messageId)
      throw error
    } finally {
      phoneNotices?.read(agentId)
      phoneContents.touch(agentId)
    }
  }
  type PhoneStart = { text: string; title?: string; cwd?: string; images?: readonly string[]; files?: readonly string[]; engine?: RemoteEngine }
  /** Starts what the phone picked: an engine this Mac offers, or High for the app from before there was a choice. */
  const startFromPhone = async (args: PhoneStart, principal: RemoteVoicePrincipal): Promise<{ agent_id: string; title: string }> => {
    const words = args.text.trim()
    if (Buffer.byteLength(words) > MESSAGE_BYTES || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(words)) {
      throw Error('Invalid prompt')
    }
    return phoneFiles.sendWith(args.files, words, (message) => startWith(message, args, principal))
  }
  const startWith = async (trimmed: string, args: PhoneStart, principal: RemoteVoicePrincipal): Promise<{ agent_id: string; title: string }> => {
    const firstLine = trimmed.split('\n', 1)[0]!.slice(0, 60)
    const verifiedImages = consumeRemoteAttachments(args.images, 'new', principal)
    if (!trimmed && verifiedImages.length === 0 && !args.engine) {
      throw Error('Invalid prompt')
    }
    const rawTitle = args.title ? displayLabel(args.title, '') : ''
    if (args.engine) {
      const { text: words, ...start } = startFor(args.engine, args.cwd, trimmed, await launchSources(args.engine.kind === 'specialist'))
      const { id } = await handlers['hobkin.start']!({ ...start, ...(rawTitle ? { title: rawTitle } : {}), ...(words && !verifiedImages.length ? { text: words } : {}) })
      if (verifiedImages.length) await handlers['hobkin.say']!({ id, text: trimmed, images: verifiedImages })
      return { agent_id: id, title: rawTitle || displayLabel(firstLine, 'New agent') }
    }
    const homePath = homedir()
    const homeReal = realpathSync(homePath)
    let candidateCwd = homeReal
    const resolvedFolder = legacyStartFolder(args.cwd, (await launchSources()).projects)
    if (resolvedFolder !== '~') {
      const real = realpathSync(resolvedFolder)
      if (!statSync(real).isDirectory()) {
        throw Error('Folder does not exist')
      }
      candidateCwd = real
    }
    const overrides = agentChoices.tierOverrides()
    const tier: TierId = 'high'
    const engine = overrides.claude[tier]
      ? ({ kind: 'claude', model: overrides.claude[tier].model, effort: overrides.claude[tier].effort } as const)
      : overrides.antigravity[tier]
        ? ({ kind: 'antigravity', model: overrides.antigravity[tier].model, effort: overrides.antigravity[tier].effort } as const)
        : ({ kind: 'tier', tier } as const)
    if (verifiedImages.length > 0) {
      const started = await handlers['hobkin.start']!({
        cwd: candidateCwd,
        ...(rawTitle ? { title: rawTitle } : {}),
        engine,
      })
      await handlers['hobkin.say']!({
        id: started.id,
        text: trimmed,
        images: verifiedImages,
      })
      return {
        agent_id: started.id,
        title: rawTitle || displayLabel(firstLine || 'Image chat', `Agent ${started.id.slice(0, 8)}`),
      }
    }
    const started = await handlers['hobkin.start']!({
      cwd: candidateCwd,
      text: trimmed,
      ...(rawTitle ? { title: rawTitle } : {}),
      engine,
    })
    return {
      agent_id: started.id,
      title: rawTitle || displayLabel(firstLine, `Agent ${started.id.slice(0, 8)}`),
    }
  }
  const remoteSeat = {
    phone: phoneSeat,
    // No paths, prompts, local tool set, memories, or transcripts are shared with a remote model.
    dataRoot: () => {
      throw Error('Not exposed to remote voice')
    },
    listHobkins: async () =>
      (owner.snapshot?.hobkins ?? []).filter((h) => visibleMetadata(h) && /^[a-f0-9]{8}$/.test(h.id)).map((h) => ({
        id: h.id,
        title: displayLabel(h.title, `Agent ${h.id.slice(0, 8)}`),
        state: h.state,
      })),
    listRemoteAgents: async (principal: RemoteVoicePrincipal, options?: { withJobs?: boolean }) => {
      requireLivePrincipal(principal)
      return projectSnapshotAgents(principal, mergedRemoteSnapshot(), options)
    },
    readRemoteAgent: async (id: string, principal: RemoteVoicePrincipal) => {
      requireLivePrincipal(principal)
      if (!principal.grants.includes('agents_read')) throw Error('Agents scope required')
      const snap = mergedRemoteSnapshot()
      if (id === 'main') {
        const recent = voiceRecentChat(snap?.messages)
          .filter((m): m is typeof m & { role: 'user' | 'assistant' } => m.role === 'user' || m.role === 'assistant')
          .slice(-6)
          .flatMap((m) => {
            const text = safeRemotePreviewText(m.text, 400)
            return text ? [{ role: m.role, text }] : []
          })
        return {
          id: 'main',
          title: 'Main Hobkin',
          state: snap?.busy ? 'working' : 'waiting',
          kind: 'hobkin',
          recent_turns: recent,
        }
      }
      const hobkinRow = (snap?.hobkins ?? []).find((h) => h.id === id && visibleMetadata(h))
      if (hobkinRow) {
        const subagents =
          typeof hobkinRow.run === 'string' && hobkinRow.run
            ? (snap?.teamsAgents?.[hobkinRow.run] ?? []).slice(0, 16).map((sub) => ({
                name: displayLabel(sub.name, 'Subagent'),
                state: sub.state,
                source: sub.from,
                ...(safeRemoteActivity(sub.progress ?? sub.phase ?? sub.summary)
                  ? { activity: safeRemoteActivity(sub.progress ?? sub.phase ?? sub.summary) }
                  : {}),
              }))
            : []
        let latestReply: string | undefined
        try {
          const detail = await handlers['hobkin.read']!({ id: hobkinRow.id })
          const lastTurn = [...detail.turns].reverse().find((t) => t.reply || t.error)
          latestReply = safeRemoteActivity(lastTurn?.reply ?? lastTurn?.error ?? hobkinRow.last?.said, 600)
        } catch {
          latestReply = safeRemoteActivity(hobkinRow.last?.said, 600)
        }
        requireLivePrincipal(principal)
        return {
          id: hobkinRow.id,
          title: displayLabel(hobkinRow.title, `Agent ${hobkinRow.id.slice(0, 8)}`),
          state: hobkinRow.state ?? 'waiting',
          kind: 'hobkin',
          subagents,
          ...(latestReply ? { latest_reply: latestReply } : {}),
        }
      }
      const projected = projectSnapshotAgents(principal, snap).find((row) => row.id === id)
      return projected ? { ...projected } : null
    },
    readRemoteConversationPreview: async (id: string, principal: RemoteVoicePrincipal) => {
      requireLivePrincipal(principal)
      if (!principal.grants.includes('agents_read')) throw Error('Agents scope required')
      const snap = mergedRemoteSnapshot()
      if (id === 'main') {
        const turns: RemoteChatTurn[] = []
        for (const m of voiceRecentChat(snap?.messages)) {
          if (m.role !== 'user' && m.role !== 'assistant') continue
          const text = safeRemotePreviewText(m.text, 1100)
          if (!text) continue
          turns.push({ role: m.role, text, ...(m.at ? { at: m.at } : {}) })
        }
        return fitRemoteConversationPreview({
          agent_id: 'main',
          title: 'Main Hobkin',
          state: snap?.busy ? 'working' : 'waiting',
          turns,
        })
      }
      const hobkinRow = (snap?.hobkins ?? []).find((h) => h.id === id && visibleMetadata(h))
      if (hobkinRow) {
        const turns: RemoteChatTurn[] = []
        try {
          const detail = await handlers['hobkin.read']!({ id: hobkinRow.id })
          for (const t of detail.turns.slice(-12)) {
            const asked = safeRemotePreviewText(t.asked, 1100)
            if (asked) turns.push({ role: 'user', text: asked })
            const reply = safeRemotePreviewText(t.reply ?? t.error, 1100)
            if (reply) turns.push({ role: 'assistant', text: reply })
          }
        } catch {
          const fallback = safeRemotePreviewText(hobkinRow.last?.said, 1100)
          if (fallback) {
            turns.push({ role: 'assistant', text: fallback, ...(hobkinRow.last?.at ? { at: hobkinRow.last.at } : {}) })
          }
        }
        requireLivePrincipal(principal)
        return fitRemoteConversationPreview({
          agent_id: hobkinRow.id,
          title: displayLabel(hobkinRow.title, `Agent ${hobkinRow.id.slice(0, 8)}`),
          state: (hobkinRow.state ?? 'waiting') as RemoteAgentState,
          turns,
        })
      }
      const projected = projectSnapshotAgents(principal, snap).find((row) => row.id === id)
      if (!projected) return null
      const summary = safeRemotePreviewText(projected.activity, 1100)
      return fitRemoteConversationPreview({
        agent_id: projected.id,
        title: projected.title,
        state: projected.state,
        turns: summary ? [{ role: 'assistant', text: summary }] : [],
      })
    },
    attachRemoteImage: async (
      args: { agentId: string; name: string; mime: string; bytes: Buffer },
      principal: RemoteVoicePrincipal,
    ) => {
      requireLivePrincipal(principal)
      if (!principal.grants.includes('chat') || !principal.grants.includes('agents_read')) {
        throw Error('Agents attachment scope required')
      }
      const ownedForDevice = [...remoteAttachmentOwners.values()].filter(
        (rec) => rec.deviceId === principal.deviceId,
      ).length
      if (ownedForDevice >= 16) throw Error('Too many pending attachments')
      const validTarget =
        args.agentId === 'main' ||
        args.agentId === 'new' ||
        /^[a-f0-9]{8}$/.test(args.agentId) ||
        Boolean((mergedRemoteSnapshot()?.runs ?? []).some((r) => r.id === args.agentId))
      if (!validTarget) throw Error('Invalid attachment target')
      if (!verifyRemoteImageBytes(args.bytes, args.mime)) {
        throw Error('Invalid image payload')
      }
      const safeName = displayLabel(args.name, 'photo.jpg')
      const targetAgent = args.agentId === 'main' ? undefined : args.agentId
      const attached = await attachments.attach(hobkin(), limits(), {
        name: safeName,
        bytes: args.bytes,
        ...(targetAgent ? { agent: targetAgent } : {}),
      })
      requireLivePrincipal(principal)
      remoteAttachmentOwners.set(attached.id, { deviceId: principal.deviceId, agentId: args.agentId })
      principal.signal.addEventListener(
        'abort',
        () => {
          if (remoteAttachmentOwners.delete(attached.id)) {
            try {
              attachments.detach(hobkin(), attached.id)
            } catch { /* already consumed or detached */ }
          }
        },
        { once: true },
      )
      return { attachment_id: attached.id }
    },
    sendRemoteAgentMessage: async (
      agentId: string,
      text: string,
      principal: RemoteVoicePrincipal,
      images?: readonly string[],
      more: { messageId?: string; report?: string; files?: readonly string[] } = {},
    ) => {
      requireLivePrincipal(principal)
      if (!principal.grants.includes('chat') || !principal.grants.includes('agents_read')) {
        throw Error('Agents messaging scope required')
      }
      const send = () => sendFromPhone(agentId, text, principal, images, more)
      const status = await (more.messageId ? phoneRequests.run(principal.deviceId, more.messageId, send) : send())
      requireLivePrincipal(principal)
      return { status }
    },
    startRemoteAgent: async (
      args: Parameters<typeof startFromPhone>[0] & { requestId?: string },
      principal: RemoteVoicePrincipal,
    ) => {
      requireLivePrincipal(principal)
      if (!principal.grants.includes('chat') || !principal.grants.includes('agents_read')) {
        throw Error('Agents launch scope required')
      }
      const start = () => startFromPhone(args, principal)
      const started = await (args.requestId ? phoneRequests.run(principal.deviceId, args.requestId, start) : start())
      requireLivePrincipal(principal)
      return started
    },
    listRuns: () => [],
    readHobkin: remoteUnavailable,
    startHobkin: remoteUnavailable,
    sayHobkin: remoteUnavailable,
    endHobkin: remoteUnavailable,
    sayRun: remoteUnavailable,
    stopRun: remoteUnavailable,
    openScreen: () => {
      throw Error('Unavailable to remote voice')
    },
    listActionItems: async () => {
      const binding = preferenceBinding()
      if (!binding) return { items: [], total: 0 }
      const durableById = indexRecordsById(readActionDecisions(dataRootPath))
      const visible: unknown = owner.snapshot?.decisions
      const visibleById = indexRecordsById(Array.isArray(visible) ? visible : [])
      const precomputed = { binding, durableById, visibleById }
      const items = listActionItems(dataRootPath).items.slice(0, 128).filter((row) => nativeTarget(row.id, precomputed))
        .map((row) => ({
          ...row,
          title: displayLabel(row.title, 'Local Action Item'),
          from: 'Mac',
          question: 'Record this item as already handled?',
          choices: [{ value: 'done', label: 'Already handled' }],
          recommended: null,
          why: null,
          links: undefined,
          changed: undefined,
          takesWords: false,
          canAlways: false,
        }))
      return { items, total: items.length }
    },
    listReportsAndActions: () => ({
      reports: (owner.snapshot?.reports ?? []).flatMap((r) =>
        typeof r === 'object' && r !== null && visibleMetadata(r) && 'id' in r && typeof r.id === 'string' &&
          /^(?:[a-f0-9]{8}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/.test(r.id)
          ? [{ id: r.id, title: displayLabel('title' in r ? r.title : undefined, 'Report'), read: isSnapshotReportRead(r) }]
          : []
      ),
      decisions: [],
      routines: [],
    }),
    searchRemoteMemory: async (query: string, principal: RemoteVoicePrincipal) => {
      requireLivePrincipal(principal)
      if (!principal.grants.includes('chat') || !query.trim() || query.length > 256 || !preferenceBinding()) return []
      const dir = join(root, 'client')
      if (realpathSync(dir) !== join(realpathSync(root), 'client')) throw Error('Invalid notes directory')
      let fd: number
      try {
        fd = openSync(join(dir, 'remote-notes.jsonl'), constants.O_RDONLY | constants.O_NOFOLLOW)
      } catch {
        return []
      }
      try {
        const stat = fstatSync(fd)
        if (
          !stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.() ||
          stat.size > 1024 * 1024 + 8192
        ) throw Error('Invalid note store')
        const hits: { text: string }[] = [], words = query.toLowerCase()
        for (const line of readFileSync(fd, 'utf8').split('\n').reverse()) {
          let note: unknown
          try {
            note = JSON.parse(line)
          } catch {
            continue
          }
          if (
            remoteRecord(note) && note.deviceId === principal.deviceId && typeof note.text === 'string' &&
            note.text.toLowerCase().includes(words)
          ) hits.push({ text: note.text.slice(0, 256) })
          if (hits.length === 8) break
        }
        requireLivePrincipal(principal)
        return hits
      } finally {
        closeSync(fd)
      }
    },
    saveRemoteNote: async (text: string, principal: RemoteVoicePrincipal) => {
      requireLivePrincipal(principal)
      if (
        !principal.grants.includes('chat') || !text.trim() || Buffer.byteLength(text) > 4096 || !preferenceBinding()
      ) throw Error('Remote note not admitted')
      // Isolated data, never inserted into main chat, a model prompt, or the standing memory/rules database.
      const dir = join(root, 'client')
      if (realpathSync(dir) !== join(realpathSync(root), 'client')) throw Error('Invalid notes directory')
      const fd = openSync(
        join(dir, 'remote-notes.jsonl'),
        constants.O_APPEND | constants.O_NOFOLLOW | constants.O_WRONLY | constants.O_CREAT,
        0o600,
      )
      try {
        const stat = fstatSync(fd)
        if (
          !stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0 || stat.uid !== process.getuid?.() ||
          stat.size > 1024 * 1024
        ) throw Error('Invalid note store')
        requireLivePrincipal(principal)
        writeSync(fd, JSON.stringify({ deviceId: principal.deviceId, text, at: new Date().toISOString() }) + '\n')
        return { saved: true }
      } finally {
        closeSync(fd)
      }
    },
  }

  const voiceBridgeInstance = (voiceBridge = new VoiceBridge({
    remoteSeat, ownerFullRemoteAccess: false, log,
    keys: voiceKeys,
    settings: voiceSettings,
    transcripts: voiceTranscripts,
    createBrain: createHostVoiceBrainFactory({
      dataRoot: () => owner.app?.runtime.directory ?? resolveDataRoot(root),
      modelRuntime: modelPlace.runtime,
      integrations: () => integrationHost?.runtimeOption() ?? null,
      isLive: () => live,
      log,
    }),
    seat: {
      dataRoot: () => owner.app?.runtime.directory ?? resolveDataRoot(root),
      userName: () => (typeof owner.snapshot?.userName === 'string' ? owner.snapshot.userName : null),
      listHobkins: async () => {
        const snapshotHobkins = owner.snapshot?.hobkins
        if (Array.isArray(snapshotHobkins)) {
          return snapshotHobkins.map((h) => ({
            id: h.id,
            title: h.title,
            state: h.state,
            cwd: h.cwd,
            turns: h.turns,
            last: h.last,
            engine: h.engine,
          }))
        }
        const listed = await handlers['hobkin.list']!({})
        return listed.hobkins.map((h) => ({ id: h.id, title: h.title, state: h.state }))
      },
      readHobkin: async (id) => {
        const { hobkin: item, turns } = await handlers['hobkin.read']!({ id })
        return {
          hobkin: { id: item.id, title: item.title, state: item.state, cwd: item.cwd, turns: item.turns, run: item.run,
            origin: item.origin, mode: item.mode, external: Boolean(item.machine || item.subagentMachine) },
          activity: item.run ? jobActivityOf(owner.snapshot)?.[item.run] : undefined,
          turns: turns.map((t) => ({
            n: t.n,
            status: t.status,
            prompt: t.asked,
            ...(t.reply ? { answer: t.reply } : {}),
            ...(t.error ? { error: t.error } : {}),
          })),
        }
      },
      startHobkin: async ({ cwd, text, title, tier, engine }) => {
        const started = await handlers['hobkin.start']!({
          cwd,
          ...(text?.trim() ? { text: text.trim() } : {}),
          ...(title ? { title } : {}),
          engine: engine ?? { kind: 'tier', tier },
        })
        return { id: started.id, ...(title ? { title } : {}), ...(started.run ? { run: started.run } : {}) }
      },
      sayHobkin: async (id, text, noteId) => handlers['hobkin.say']!({ id, text, noteId }),
      endHobkin: async (id) => handlers['hobkin.end']!({ id }),
      listRuns: () => {
        // agent.list is synchronous; keep the declared row shape rather than casting to the voice shape.
        const listed = handlers['agent.list']!({})
        return 'agents' in listed ? voiceRuns(listed.agents, Array.isArray(owner.snapshot?.runs) ? owner.snapshot.runs : []) : []
      },
      stopRun: async (runId) => handlers['agent.stop']!({ run: runId, how: 'for-now' }),
      sayRun: async (runId, text) => handlers['agent.say']!({ run: runId, text }),
      nativeBrowserEnabled: useNativeBrowser,
      browserRun: async (action, canvasOwner = 'main', callerSignal) => {
        if (!useNativeBrowser()) {
          return { ok: false, text: 'Native Hobkin browser is turned off. Turn on "Use native Hobkin browser" in Settings to use it.' }
        }
        const targetOwner = canvasOwner || 'main'
        const agent = targetOwner === 'main' ? '#main' : `hobkin:${targetOwner}:0`
        const runtime = integrationHost?.runtimeOption()
        if (runtime) {
          const controller = new AbortController()
          const timer = setTimeout(() => controller.abort(), 15_000)
          timer.unref()
          const onAbort = () => controller.abort()
          callerSignal?.addEventListener('abort', onAbort, { once: true })
          try {
            const result = await runtime.callTool('browser_run', action, { agent, id: randomUUID() }, controller.signal)
            canvases.refresh()
            return { ok: !result.failed, text: result.text }
          } finally {
            clearTimeout(timer)
            callerSignal?.removeEventListener('abort', onAbort)
          }
        }
        // Fallback if browser integration isn't mounted yet: write directly to canvas store for open/close.
        if (action.do === 'open' && action.url) {
          canvasStore.showPage(owner.app?.runtime.directory ?? resolveDataRoot(root), targetOwner, { url: action.url })
          canvases.refresh()
          return { ok: true, text: 'Requested this page in your canvas.' }
        }
        if (action.do === 'close') {
          canvasStore.closeCanvas(owner.app?.runtime.directory ?? resolveDataRoot(root), targetOwner)
          canvases.refresh()
          return { ok: true, text: 'Closed your canvas.' }
        }
        return { ok: false, text: 'Canvas browser is not ready.' }
      },
      getCanvasState: (canvasOwner = 'main') => {
        const state = canvases.state(canvasOwner || 'main')
        return {
          open: state.open,
          ...(state.open ? { kind: state.kind, url: state.url, title: state.title } : {}),
        }
      },
      showHtml: ({ html, title, owner: canvasOwner }) => {
        const state = canvases.showHtml(canvasOwner || 'main', html, title)
        return {
          open: state.open,
          ...(state.open ? { kind: state.kind, url: state.url, title: state.title } : {}),
        }
      },
      promoteDrawing: (canvasOwner = 'main') => {
        const state = canvases.promoteDrawing(canvasOwner || 'main')
        if (!state) return null
        return {
          open: state.open,
          ...(state.open ? { kind: state.kind, url: state.url, title: state.title } : {}),
        }
      },
      closeCanvas: (canvasOwner = 'main') => {
        canvases.close(canvasOwner || 'main')
      },
      openExternalUrl: (url) => {
        ;(options.openSystem ?? (() => {}))(openableUrl(url).href)
      },
      listMemories: async () => {
        const listed = await handlers['memory.list']!({})
        return listed.memories
          .filter((m) => m.private !== true && m.unconfirmed !== true)
          .map((m) => ({
            name: m.name,
            kind: m.kind ?? 'note',
            description: m.description ?? '',
            ...(m.text ? { text: m.text } : {}),
          }))
      },
      saveMemory: async ({ name, kind, description, text }) => {
        const saved = await handlers['memory.save']!({
          name,
          kind: kind as 'user' | 'preference' | 'date' | 'decision' | 'pointer' | 'project',
          description,
          text,
        })
        return { saved: saved.saved, ...('message' in saved && saved.message ? { message: saved.message } : {}) }
      },
      listActionItems: async ({ includeDismissed } = {}) => {
        if (owner.app?.handleActionItems) {
          return (await owner.app.handleActionItems({
            action: 'list',
            ...(includeDismissed ? { includeDismissed: true } : {}),
          })) as unknown as ActionItemListResult
        }
        const listed = listActionItems(owner.app?.runtime.directory ?? resolveDataRoot(root), { includeDismissed })
        const pendingReminders = reminders().entries.filter((entry) => entry.status === 'pending-confirmation')
        return pendingReminders.length ? { ...listed, reminders: pendingReminders } : listed
      },
      actOnActionItem: async (request) => {
        const app = hobkin()
        if (!app.handleActionItems) throw new Unavailable('Action Items control is unavailable on this runtime.')
        return app.handleActionItems(request)
      },
      markAllReportsRead: () => markAllReportsReadForVoice(hobkin(), client),
      listReportsAndActions: () => {
        const snap = owner.snapshot as {
          reports?: Array<{ id?: string; title?: string; read?: boolean; readState?: string }>
          decisions?: Array<{ id?: string; question?: string; tldr?: string; title?: string; from?: string; choices?: Array<{ value: string; label: string }>; recommended?: string | null }>
          schedules?: Array<{ id?: string; name?: string; enabled?: boolean }>
        } | null
        const pendingReminders = reminders().entries.filter((entry) => entry.status === 'pending-confirmation')
        return {
          reports: Array.isArray(snap?.reports)
            ? snap.reports.filter((r) => typeof r.id === 'string').map((r) => ({ id: r.id!, title: r.title ?? r.id!, read: isSnapshotReportRead(r) }))
            : [],
          decisions: Array.isArray(snap?.decisions)
            ? snap.decisions
                .filter((d) => typeof d.id === 'string')
                .map((d) => ({
                  id: d.id!,
                  question: d.question,
                  title: d.tldr ?? d.title ?? d.question,
                  ...(d.from ? { from: d.from } : {}),
                  ...(Array.isArray(d.choices) ? { choices: d.choices } : {}),
                  ...(d.recommended !== undefined ? { recommended: d.recommended } : {}),
                }))
            : [],
          ...(pendingReminders.length ? { reminders: pendingReminders } : {}),
          routines: Array.isArray(snap?.schedules)
            ? snap.schedules.filter((s) => typeof s.id === 'string').map((s) => ({ id: s.id!, name: s.name, enabled: s.enabled }))
            : [],
        }
      },
      sendMainChat: async ({ text, during }) => {
        const sent = await handlers['conversation.send']!({ text, ...(during ? { during } : {}) })
        return { id: sent.id, queued: sent.queued }
      },
      readMainRun: async (runId) => {
        const runtime = owner.app?.runtime
        if (!runtime) return null
        const doc = await runtimeDocument(runtime).catch(() => null)
        const run = doc?.runs?.[runId]
        if (!run) return null
        return {
          status: typeof run.status === 'string' ? run.status : 'unknown',
          ...(typeof run.result?.text === 'string' ? { text: run.result.text } : {}),
          ...(typeof run.result?.error === 'string' ? { error: run.result.error } : {}),
        }
      },
      mainMessages: () => (Array.isArray(owner.snapshot?.messages) ? (owner.snapshot.messages as ObservedMainMessage[]) : []),
      listReviews: async () => handlers['review.list']!({}),
      reviewStatus: async (id) => handlers['review.status']!({ id }),
      prepareReview: async (id) => handlers['review.prepare']!({ id }),
      rebuildReview: async (id) => {
        const current = reviews.status(id)
        // The Rebuild button is hidden while a review is being prepared. Report that progress instead.
        if (current.phase) return current
        // Same window command as the button, including the unchanged-review cost check.
        return handlers['review.prepare']!({ id, refresh: true })
      },
      reviewGet: async (id) => handlers['review.get']!({ id }),
      reviewMap: async (id) => handlers['review.map']!({ id }),
      reviewCode: async (id, node) => handlers['review.code']!({ id, node }),
      reviewShow: async ({ id, step, node }) => handlers['review.show']!({ id, ...(step !== undefined ? { step } : { node }) }),
      reviewShowCode: async ({ id, node, side, startLine, endLine }) =>
        handlers['review.show-code']!({
          id,
          node,
          ...(side ? { side } : {}),
          ...(startLine !== undefined ? { startLine } : {}),
          ...(endLine !== undefined ? { endLine } : {}),
        }),
      reviewNote: async ({ id, intent, text, step, node, wire }) =>
        handlers['review.note']!({
          id,
          intent,
          text,
          ...(step !== undefined ? { step } : {}),
          ...(node ? { node } : {}),
          ...(wire ? { wire } : {}),
        }),
      reviewDiscuss: async ({ id, text }) => handlers['review.discuss']!({ id, ...(text ? { text } : {}) }),
      reviewPreview: async ({ id, verdict, summary, head }) =>
        handlers['review.preview']!({ id, verdict, summary, ...(head ? { head } : {}) }),
      reviewVerdict: async ({ id, verdict, summary, confirm, head }) =>
        handlers['review.verdict']!({ id, verdict, summary, confirm, ...(head ? { head } : {}) }),
      recentChat: () => voiceRecentChat(owner.snapshot?.messages),
      openScreen: (screen) => {
        nudge.open(screen as Parameters<typeof nudge.open>[0])
      },
    },
  }))

  let remoteOwner: RemoteOwnerControl | null = null,
    registeredRelay: OutboundRelay | null = null,
    remoteEpoch: string | null = null
  let invalidateRemote: ((id?: string) => void) | undefined, storeFailed = false, shutdown = false
  let identityLoad: Promise<RemoteIdentity | null> | null = null
  const RELAY_HEALTHY_DWELL_MS = 30_000
  let retry: ReturnType<typeof setTimeout> | undefined, healthyDwell: ReturnType<typeof setTimeout> | undefined, attempts = 0, ticketDenied = false
  const remoteSessionHistory = new PersistentSessionReplayStore(join(root, 'client', 'remote-seen-sessions.json')) // Persist seen sessions across host restarts.
  const stopRelay = () => {
    clearTimeout(retry)
    retry = undefined
    clearTimeout(healthyDwell)
    healthyDwell = undefined
    registeredRelay?.close()
    registeredRelay = null
    invalidateRemote = undefined
  }
  const launchRelay = () => {
    stopRelay()
    const control = remoteOwner, registration = control?.identity.registration
    if (shutdown || ticketDenied || !control || !registration || (!dev && registration.apiBaseUrl.startsWith('http:')) || !control.access.state().enabled) return
    const scheduleRetry = (retryAfterMs = 0) => {
      if (registeredRelay !== relay || !control.access.state().enabled) return
      clearTimeout(retry)
      retry = setTimeout(() => {
        retry = undefined
        if (remoteOwner === control && registeredRelay === relay && control.access.state().enabled) launchRelay()
      }, relayRetryMs(attempts++, voiceBridgeInstance.isTalking, retryAfterMs))
      retry.unref()
    }
    const relay = registeredRelay = new OutboundRelay({
      origin: registration.apiBaseUrl,
      deviceId: registration.hostDeviceId,
      sign: control.identity.sign,
      isCalling: () => voiceBridgeInstance.isTalking,
      passed: (bytes) => relayDay.passed(bytes),
      onReady: () => {
        if (registeredRelay !== relay) return
        clearTimeout(healthyDwell)
        healthyDwell = setTimeout(() => {
          healthyDwell = undefined
          if (registeredRelay === relay && relay.ready) attempts = 0
        }, RELAY_HEALTHY_DWELL_MS)
        healthyDwell.unref()
      },
      disconnected: (code) => {
        clearTimeout(healthyDwell)
        healthyDwell = undefined
        if ([1001, 1006, 1011, 1012, 1013].includes(code)) scheduleRetry()
      },
    })
    invalidateRemote = bindRemoteVoice(
      relay,
      control,
      voiceBridgeInstance,
      () => preferenceBinding()?.epoch ?? null,
      nativeActions,
      log,
      remoteSessionHistory,
      !!options.remoteRestrictedActions,
    )
    void relay.start().catch((error) => {
      if (registeredRelay !== relay) return
      if (!attempts) log('Remote voice relay unavailable')
      if (error instanceof DeviceRequestError) {
        if (error.status === 401 || error.status === 403) ticketDenied = true // even SIGCONT must not retry
        else if (error.status === null || error.status === 429 || error.status >= 500) scheduleRetry(error.retryAfterMs)
      }
    })
  }
  const remoteVoiceEligible = Boolean(options.remoteProtectedStore || (desktop && live && real && process.platform === 'darwin'))
  syncRemoteOwner = () => {
    if (shutdown || storeFailed || !remoteVoiceEligible) return
    const epoch = preferenceBinding()?.epoch ?? null
    if (epoch === remoteEpoch) return
    remoteEpoch = epoch
    stopRelay()
    voiceBridgeInstance.forgetCall()
    attempts = 0
    remoteOwner = null
    if (!epoch) return
    if (!options.remoteProtectedStore && !RemoteIdentity.hasVault({ home: root })) return
    identityLoad ??= RemoteIdentity.openIfPresent({ home: root, protectedStore: options.remoteProtectedStore })
    void identityLoad.then((identity) => {
      if (!identity) {
        identityLoad = null
        return
      }
      if (shutdown || remoteEpoch !== epoch || preferenceBinding()?.epoch !== epoch) return
      const control = new RemoteOwnerControl({
        identity,
        allowLoopbackApi:dev,
        leases: voiceBridgeInstance.leases,
        isCurrentHome: () => !shutdown && remoteOwner === control && preferenceBinding()?.epoch === epoch,
        onTakeover: (caller, leaseId) => voiceBridgeInstance.reserveLocal(caller, leaseId),
        invalidateSession: (id) => {
          invalidateRemote?.(id)
          voiceBridgeInstance.forgetCall(id)
        },
        onRegistered: () => { ticketDenied = false; launchRelay() },
        onKill: stopRelay,
        relayState: () => registeredRelay?.ready ? 'online' : registeredRelay?.connecting ? 'connecting' : 'offline',
      })
      remoteOwner = control
      launchRelay()
      void phoneNotices?.look()
    }).catch(() => {
      storeFailed = true
      log('Remote device storage unavailable')
    })
  }
  const resumeRemote = () => {
    invalidateRemote?.()
    if (remoteOwner && !remoteOwner.identity.isDisabled()) launchRelay()
  }
  process.on('SIGCONT', resumeRemote)
  const serveRemoteOwner = remoteVoiceOwnerHttp({
    token,
    home: root,
    origins: options.origins ?? [APP_ORIGIN, ...(dev ? [DEV_UI_ORIGIN] : [])],
    control: () => {
      syncRemoteOwner?.()
      return remoteOwner
    },
  })

  const serveDictation = dictationHttp({
    token,
    home: root,
    origins: options.origins ?? [APP_ORIGIN, ...(dev ? [DEV_UI_ORIGIN] : [])],
  })

  const hello = (): HelloMessage => ({
    type: 'hello',
    protocol: PROTOCOL_VERSION,
    home: root,
    model: live ? 'live' : 'scripted',
    owner: owner.wireState(),
    signIn: signIn.state,
    models: signIn.models,
    viewState: null,
    reviewedScreens: loadedIntegrations.reviewedScreens(server!.port),
    timings: true,
    watch: true,
    ...(remoteVoiceEligible ? { remoteVoice: true as const } : {}),
    ...(hex ? { hex: hex.state, hexProgress: hex.progress } : {}),
  })

  const receive = async (socket: WebSocket, data: RawData) => {
    let message: ClientMessage
    try {
      message = JSON.parse(String(data)) as ClientMessage
    } catch {
      return socket.close(CLOSE.badMessage, 'Not JSON')
    }
    if (message?.type === 'command' && typeof message.id === 'string' && typeof message.name === 'string') {
      // A part cannot redirect or veto the user's command to pause it.
      const hooks = message.name === 'integrations.setRunning' || message.name === 'native-browser.set' ? undefined : loadedIntegrations.hooks('window')
      const args = message.args as { id?: unknown; on?: unknown; handoff?: unknown } | undefined
      const observed = (message.name === 'workflow.run' || message.name === 'workflow.enable') && args && Object.hasOwn(args,'handoff')
      const observation = observed ? workflowObservations.begin(args.handoff,socket,args.id,message.name==='workflow.run'?'run':args.on===true?'enable':args.on===false?'disable':null) : undefined
      const commandHandlers = {...handlers,...loadedIntegrations.handlers()}
      // Only the originating socket can keep a pending send alive across a turn boundary.
      if (message.name === 'hobkin.say') commandHandlers['hobkin.say'] = args =>
        durableHandlers['hobkin.say'](args, () => socket.readyState === socket.OPEN)
      let outcome
      if (observed) {
        const {handoff: _handoff,...nativeArgs}=args
        // The token is verification, never an alternate dispatch path. Hooks never receive it.
        if (!observation) outcome={ok:false as const,error:{code:'unavailable' as const,message:'Workflow handoff is stale.'}}
        else {
          Object.assign(commandHandlers,workflowHandlers({app:hobkin, verify:observation.verify, accepts:observation.accepts}))
          outcome=await runCommand(commandHandlers,message.name,nativeArgs,hooks,log)
          observation.finish(outcome)
        }
      } else outcome=await runCommand(commandHandlers,message.name,message.args,hooks,log)
      if (outcome.ok && owner.app && message.name !== 'pool.pair') {
        // Observe the window boundary, not the handler: agents and scheduled wakes call those handlers too.
        const facts = windowMessageFacts(message.name, message.args, outcome.value)
        if (facts) recordEvent(owner.app.runtime.directory, 'user_message_sent', facts)
      }
      if (outcome.ok) {
        if (message.name === 'conversation.send') phoneNotices?.read('main')
        else if ((message.name === 'hobkin.say' || message.name === 'hobkin.end') && typeof args?.id === 'string') phoneNotices?.read(args.id)
      }
      send(socket, { type: 'result', id: message.id, ...outcome })
    } else if (message?.type === 'presence') {
      const back = message.focused === true && !user.focused, was = user.focused
      Object.assign(user, { focused: message.focused === true, typing: message.typing === true })
      // A report from a focused window is the user being there, and so is leaving it for another app.
      if (user.focused || was) user.seenAt = Date.now()
      // The user may have changed Pi's setup in a terminal while the window was away.
      if (back) lookAgain()
      if (!user.focused && owner.snapshot?.hobkins) agentBriefs?.prewarm(owner.snapshot.hobkins, { focused: false })
    } else if (message?.type === 'watch') {
      // The jobs whose whole steps this window shows. A list that is not one is no message this host knows.
      const { jobs } = message as { jobs?: unknown }
      if (!watchedJobs(jobs)) return socket.close(CLOSE.badMessage, 'Bad watch')
      windows.watch(socket, jobs)
    } else if (message?.type === 'ui-receipt') {
      uiDrive.receipt(socket, message, data)
    } else if (message?.type === 'shown') {
      // How soon a reply's first words showed in the window, kept as facts in Hobkin's event log. One not kept is
      // dropped with the connection left open, and a write problem never reaches the window.
      const facts = shownFacts(message)
      try {
        if (facts) recordEvent(owner.app?.runtime.directory ?? resolveDataRoot(root), 'turn_shown', facts)
      } catch {
        // A timing that cannot be kept is lost, and nothing else.
      }
    } else {
      socket.close(CLOSE.badMessage, 'Unknown message')
    }
  }

  /** Direct loopback HTTP endpoint for `hobkin browser ...` CLI calls (authenticated with the host token). */
  function serveBrowserCli(request: IncomingMessage, response: ServerResponse): boolean {
    if (request.method !== 'POST') return false
    const parsedUrl = parseRequestUrl(request.url)
    if (!parsedUrl) {
      response.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ ok: false, error: 'Invalid request URL.' }))
      return true
    }
    if (parsedUrl.pathname !== '/browser/run') return false

    const remoteAddress = request.socket?.remoteAddress ?? ''
    const localPort = request.socket?.localPort ?? server?.port
    if (
      request.headers.origin !== undefined ||
      !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(remoteAddress) ||
      (request.headers.host !== `127.0.0.1:${localPort}` && request.headers.host !== `localhost:${localPort}`)
    ) {
      response.writeHead(403, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ ok: false, error: 'Forbidden.' }))
      return true
    }

    const auth = request.headers.authorization ?? ''
    const provided = Buffer.from(auth)
    if (provided.length !== expectedBrowserBearer.length || !timingSafeEqual(provided, expectedBrowserBearer)) {
      response.writeHead(401, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ ok: false, error: 'Unauthorized.' }))
      return true
    }

    if (request.headers['x-hobkin-home'] !== undefined && request.headers['x-hobkin-home'] !== encodeURIComponent(root)) {
      response.writeHead(409, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ ok: false, error: 'Mismatched Hobkin home.' }))
      return true
    }

    const maxBodyBytes = 1024 * 1024
    if (Number(request.headers['content-length']) > maxBodyBytes) {
      response.writeHead(413, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ ok: false, error: 'Request too large.' }))
      return true
    }

    const chunks: Buffer[] = []
    let bytes = 0
    let aborted = false
    const bodyTimer = setTimeout(() => {
      if (aborted) return
      aborted = true
      if (!response.destroyed && !response.writableEnded) {
        response.writeHead(408, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ ok: false, error: 'Request body timeout.' }))
      }
      request.destroy()
    }, 5_000)
    bodyTimer.unref()
    const clearBodyTimer = () => clearTimeout(bodyTimer)
    response.once('close', clearBodyTimer)
    request.on('error', () => {
      clearBodyTimer()
      if (aborted) return
      aborted = true
      if (!response.destroyed && !response.writableEnded) {
        response.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ ok: false, error: 'Bad request.' }))
      }
    })
    request.on('data', (chunk: Buffer) => {
      if (aborted) return
      bytes += chunk.length
      if (bytes > maxBodyBytes) {
        aborted = true
        clearBodyTimer()
        response.writeHead(413, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ ok: false, error: 'Request too large.' }))
        request.destroy()
        return
      }
      chunks.push(chunk)
    })
    request.on('end', () => {
      clearBodyTimer()
      if (aborted) return
      void (async () => {
        let body: { input?: unknown; hobkin?: unknown; main?: unknown; turnToken?: unknown; runId?: unknown; routineToken?: unknown }
        try {
          body = JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')) as typeof body
          if (!body || typeof body !== 'object' || Array.isArray(body)) throw Error('Expected an object.')
        } catch {
          response.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ ok: false, error: 'Invalid JSON body.' }))
          return
        }
        if (!useNativeBrowser()) {
          response.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(
            JSON.stringify({ ok: false, error: 'Native Hobkin browser is turned off. Turn on "Use native Hobkin browser" in Settings to use hobkin browser.' }),
          )
          return
        }
        const runtime = integrationHost?.runtimeOption()
        if (!runtime) {
          response.writeHead(503, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ ok: false, error: 'Browser integration is not ready.' }))
          return
        }
        // A CLI runId can be a public title. Only an active dispatch credential can select a routine.
        const grant = typeof body.routineToken === 'string' ? routineBrowserForToken(owner.app, body.routineToken) : undefined
        let agent = '#main'
        if (body.routineToken !== undefined) {
          if (!grant || body.main !== undefined || body.hobkin !== undefined || body.turnToken !== undefined || body.runId !== undefined) {
            response.writeHead(403, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ ok: false, error: 'No current routine browser authorization.' }))
            return
          }
          agent = grant.run
        } else if (body.main === true) {
          agent = '#main'
        } else if (body.hobkin !== undefined) {
          if (typeof body.hobkin !== 'string' || !/^[0-9a-f]{8}$/.test(body.hobkin)) {
            response.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(JSON.stringify({ ok: false, error: 'Invalid Hobkin id.' }))
            return
          }
          agent = `hobkin:${body.hobkin}:0`
        } else {
          const turn = typeof body.turnToken === 'string' && body.turnToken ? owner.app?.hobkins?.turnOf?.(body.turnToken) : null
          if (turn?.run) agent = turn.run
          else if (turn?.id && /^[0-9a-f]{8}$/.test(turn.id)) agent = `hobkin:${turn.id}:0`
          else if (typeof body.runId === 'string' && body.runId) {
            agent = routineBrowserForAgent(owner.app, body.runId) ? '#unassigned' : body.runId
          }
        }
        const controller = new AbortController()
        response.once('close', () => { if (!response.writableEnded) controller.abort() })
        try {
          const signal = grant ? AbortSignal.any([controller.signal, grant.signal]) : controller.signal
          const result = await runtime.callTool('browser_run', body.input ?? {}, { agent, id: randomUUID() }, signal)
          canvases.refresh()
          if (typeof result.text === 'string' && result.text.includes(token)) {
            response.writeHead(403, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(
              JSON.stringify({ ok: false, error: 'Refused browser output containing a host credential.' }),
            )
            return
          }
          response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(
            JSON.stringify({ ok: !result.failed, text: result.text }),
          )
        } catch (error) {
          const rawMessage = error instanceof Error ? error.message : String(error)
          const safeMessage = rawMessage.includes(token) ? rawMessage.replaceAll(token, '[redacted]') : rawMessage
          response.writeHead(500, { 'content-type': 'application/json', 'cache-control': 'no-store' }).end(
            JSON.stringify({ ok: false, error: safeMessage }),
          )
        }
      })()
    })
    return true
  }

  server = await listen({
    port,
    token,
    origins: options.origins ?? [APP_ORIGIN, ...(dev ? [DEV_UI_ORIGIN] : [])],
    dev,
    serve: (request, response) =>
      serveUiDrive(request, response) ||
      serveWorkflows(request,response) ||
      serveRoutineTiming(request,response) ||
      serveRemoteOwner(request,response) ||
      serveDictation(request, response) ||
      serveVoicePreferences(request, response) ||
      serveReminderOperator(request, response) ||
      serveUiPreferences(request, response) ||
      serveAgentInventory(request, response) ||
      serveDecisionOperator(request,response) ||
      serveAgentReply(request, response) ||
      serveAgentChild(request, response) ||
      serveAgentScheduleCancel(request, response) ||
      serveHistoryDiscovery(request, response) ||
      serveAgentLaunch(request, response) ||
      serveAgentLifecycle(request, response) ||
      serveReviewPreparation(request, response) ||
      serveReviewVerdict(request, response) ||
      serveChatSend(request, response) ||
      serveWorkInspect(request, response) ||
      serveWorkMetrics(request, response) ||
      serveFinishedAction(request, response) ||
      serveWorkControl(request, response) ||
      serveWorkProjectSetup(request,response) ||
      serveYoloSettings(request,response) ||
      serveYoloReadiness(request,response) ||
      serveWorkProjectDetail(request,response) ||
      serveWorkProjectGoals(request,response) ||
      serveIntegrationInventory(request, response) ||
      serveIntegrationCollections(request, response) ||
      serveGitHubOperator(request, response) ||
      serveIntegrationControl(request, response) ||
      serveMcpOperator(request, response) ||
      serveLudicrousPlan(request, response) ||
      serveLudicrousOperations(request, response) ||
      serveDirectionsControl(request, response) ||
      serveBackupControl(request, response) ||
      serveModelControls(request, response) ||
      serveProviderDefaults(request, response) ||
      serveReportSettings(request, response) ||
      serveDreamConfig(request, response) ||
      serveReportOutline(request, response) ||
      serveBrowserCli(request, response) ||
      loadedIntegrations.serveWindow(request, response, (name, args) => runCommand(loadedIntegrations.handlers(), name, args, loadedIntegrations.hooks('window'), log)) ||
      canvases.serve(request, response) ||
      serveThemeScene(request, response),
    onConnection: (socket, request) => {
      const parsedUrl = parseRequestUrl(request.url)
      if (!parsedUrl) {
        socket.close(CLOSE.badMessage, 'Bad request URL')
        return
      }
      const { pathname } = parsedUrl
      if (pathname === '/voice') {
        const windowId = parsedUrl.searchParams.get('window')
        voiceBridgeInstance.handleConnection(socket, windowId && /^[a-f0-9-]{36}$/.test(windowId) ? windowId : crypto.randomUUID())
        return
      }
      windowSockets.add(socket)
      owner.reconnectStartup({ notify: false })
      send(socket, hello())
      // A reset must not replay a positive observation that aged while the host slept.
      publish()
      send(socket, windows.open(socket, readsOf(request.url)))
      startEvidence()
      for (const turn of turns.catchUp()) send(socket, turn)
      const question = questions.current()
      if (question && !question.workStart) send(socket, { type: 'ask', question })
      uiDrive.open(socket, request.url, request.headers.origin === APP_ORIGIN)
      confirmSheet?.windowChanged()
      socket.on('message', (data) => void receive(socket, data))
      // With nobody connected, nobody is there. Hobkin then keeps its questions for later.
      socket.on('close', () => {
        windowSockets.delete(socket)
        confirmSheet?.windowChanged()
        windows.close(socket)
        if (!connected()) {
          user.focused = false
          startedEvidence = false
          mergedPulls?.invalidate()
          if (owner.snapshot?.hobkins) agentBriefs?.prewarm(owner.snapshot.hobkins, { focused: false })
        }
      })
    },
  })
  const unregisterHostPlace = registerHostServerPort(server.port)
  writeHostFile(root, { pid: process.pid, port: server.port, token })
  uiDrive.pinHome()
  operatorHome.pin(uiDrive.home, dataRootPath)
  serveUiPreferences.pin(uiDrive.home, dataRootPath)
  openWhenReady()
  lookAgain()
  loadedIntegrations.start()
  mergedPulls?.start()
  backups.start()
  // The canvases are followed on disk. The folder is there only once Hobkin's home is open, so every couple of
  // seconds they are read again while the watch does not follow the open home's folder, which picks them up after
  // Hobkin opens and after a watch failed.
  canvases.watch()
  const canvasRead = setInterval(() => canvases.poll(), 2000)
  canvasRead.unref()
  homeWidgets.start()
  // A durable Hobkin named by its first message is given a title a little after that message, and again once it has answered.
  const hobkinTitles = setInterval(titleHobkinsNow, 5000)
  hobkinTitles.unref()
  // What a review's own agent asks of its review with `hobkin review` from its turn's shell, answered for that review
  // alone, through the same commands Hobkin's client tool runs (086).
  const agentAsks: AgentRequestsSeat = {
    home: () => owner.app?.runtime.directory ?? null,
    turnOf: (token) => owner.app?.hobkins?.turnOf?.(token) ?? null,
    agentOf: (review) => reviewAgentOf(root, review),
    updateOffer: id => {
      const { review, status } = reviews.get(id)
      return conflictRequest(status, review.change.base)
    },
    update: async (id, recovery) => handlers['review.discuss']!({ id, recovery }),
    currentHead: async (id) => {
      await reviews.lookAgain(id)
      const { review, status } = reviews.get(id)
      return !status.stale && status.head === review.change.head ? status.head : null
    },
    landed: (message) => {
      let mergeWaiting = false
      if (message.verdict === 'approve-merge') {
        try {
          const state = reviews.status(message.id).mergeAsked?.state
          mergeWaiting = state === 'waiting' || state === 'merging'
        } catch { /* the completed result still goes to the window */ }
      }
      broadcast({ ...message, ...(mergeWaiting ? { mergeWaiting: true } : {}) })
    },
    confirm: async (question, from) => (await questions.ask({ question: 'Confirm review action?', tldr: question, from, choices: [{ label: 'Cancel', value: 'cancel' }, { label: 'Confirm', value: 'confirm' }], other: false, waitMs: 60000 })) === 'confirm',
    run: (command, args) => runCommand(reviewHandlers(reviews, 'hobkin', knownPulls), command, args, integrationHost?.hooks('hobkin'), log),
  }
  const reviewAsks = setInterval(() => void takeAgentRequests(agentAsks), 500)
  reviewAsks.unref()

  // A host loads its code once. When the code on disk is newer, this one restarts itself to load it, so a fix never
  // waits unseen behind a host left running: only while nothing runs, only once the files have settled, and only when
  // the app keeps it, since the app then starts the next one. The window stays open and connects again.
  const busy = () => {
    if (voiceBridgeInstance.isTalking || replyAudio.busy) return true
    const snapshot = owner.snapshot
    if (checkingCheckout || !snapshot || snapshot.busy || user.typing) return true
    // Any run Hobkin has going or waiting, whatever it is: an agent's work, a routine, a check.
    const runs: unknown = (snapshot as { runs?: unknown }).runs
    const going = (run: unknown) => ['running', 'queued', 'cancelling'].includes(String((run as { state?: unknown; status?: unknown })?.state ?? (run as { status?: unknown })?.status))
    if (Array.isArray(runs) && runs.some(going)) return true
    return reviews.list().reviews.some((item) => item.state === 'preparing' || item.assessment?.state === 'queued' || item.assessment?.state === 'running' || item.mergeAsked?.state === 'merging')
  }
  const stopCodeReload = startCodeReload({
    kept,
    busy,
    integrations: loadedIntegrations,
    scan: () => hostCode(startedAt),
    retire: () => speech.retire(),
    restart: (code) => {
      log(`Restarting to load newer code: ${code.changed} of this host's files changed, and nothing is running.`)
      process.kill(process.pid, 'SIGTERM')
    },
  })

  if (options.remoteRelay) void options.remoteRelay.start().catch(() => log('Remote voice relay unavailable'))
  let closing: Promise<void> | null = null
  return {
    root,
    port: server.port,
    token,
    url: socketUrl(server.port),
    close: () => {
      closing ??= (async () => {
        stopCodeReload()
        previews.close()
        const stoppingHex = hex?.close()
        shutdown=true;process.off('SIGCONT',resumeRemote);syncRemoteOwner=undefined;stopRelay();remoteOwner=null
        options.remoteRelay?.close()
        uiDrive.close()
        parentPipe?.close()
        questions.close()
        signIn.cancel()
        options.programSignIns?.close()
        antigravitySubagents.close()
        antigravityMcp.close()
        await keptAcp.closeAll()
        replyAudio.close()
        await audioNotes.close()
        voiceBridgeInstance.close()
        loadedIntegrations.close()
        mergedPulls?.close()
        backups.close()
        integrations.close()
        proofs.close()
        ludicrous.close()
        reviews.close()
        clearInterval(canvasRead)
        canvases.stop()
        homeWidgets.stop()
        clearInterval(hobkinTitles)
        clearInterval(reviewAsks)
        titles.close()
        agentBriefs?.close()
        unregisterHostPlace()
        windowSockets.clear()
        for (const socket of server.sockets()) socket.close(CLOSE.hostClosing, 'The host is closing')
        await customTheme.close()
        await owner.close()
        await server.close()
        await serveDictation.close()
        await stoppingHex
        removeHostFile(root)
      })()
      return closing
    },
  }
}
