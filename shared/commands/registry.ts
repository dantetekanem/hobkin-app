import { Type, type Static, type TSchema } from 'typebox'
import { Compile } from 'typebox/compile'
import { AUDIO_NOTE_BASE64_LIMIT, AUDIO_NOTE_ID, type AudioNoteResult } from '../protocol/audio-note.ts'
import { BACKUP_CADENCES, BACKUP_LIMIT_MAX, type BackupState } from '../backup/types.ts'
import type { IntegrationsState } from '../integrations/wire.ts'
import type { ExtensionsState, SkillFile, SkillsState } from '../pi-resources/wire.ts'
import { BUILT_IN_THEMES, paletteProblems, type Palette } from '../protocol/appearance.ts'
import { NORTHERN_LIGHTS_SCENE } from '../protocol/northern-lights.ts'
import type { SceneState } from '../protocol/theme-scene.ts'
import { THEME_IMAGE_ID, THEME_STYLE, themeStyleSemanticProblems, type ThemeStyle } from '../protocol/theme-style.ts'
import type { CatchUpState } from '../protocol/reports.ts'
import { DREAM_MODES, DREAM_SCHEDULES, DREAM_TIERS, type DreamRunResult, type DreamStatus, type DreamUndoResult } from '../protocol/dream.ts'
import type { RoutineDetailWire } from '../protocol/routines.ts'
import { MOST_STEPS } from '../protocol/question.ts'
import { PROJECT_SLUG, PROJECT_TASK_MAX } from '../protocol/hobkin-project.ts'
import type { AutoresearchView } from '../protocol/autoresearch.ts'
import { KEPT_ASKED_MAX, KEPT_ID_PATTERN, KEPT_NAME_MAX, THEME_SNAPSHOT_PATTERN, type KeptThemes } from '../protocol/theme-history.ts'
import { AGENT_CANVAS_OWNER } from 'hobkin/src/cli/canvas-owner.mjs'
import { DRAWING_MAX_BYTES, type CanvasContent, type CanvasSaved, type CanvasState } from '../protocol/canvas.ts'
import { CHAT_EFFORTS, HOBKIN_ANTIGRAVITY_EFFORTS, HOBKIN_CLAUDE_EFFORTS, HOBKIN_MESSAGE_MAX, HOBKIN_MODES, HOBKIN_TELL_MAX, HOBKIN_TITLE_MAX, PHONE_WORDS_MAX, type HobkinAntigravityEffort, type HobkinBrief, type HobkinConversation, type HobkinReach, type HobkinSummary, type KeptNote } from '../protocol/hobkins.ts'
import { CLAUDE_AGENT_KINDS, CLAUDE_EFFORTS, CLAUDE_MODELS, CLAUDE_PERMISSIONS, type ClaudeCodeState } from '../protocol/claude-code.ts'
import { ANTIGRAVITY_AGENT_KINDS, ANTIGRAVITY_EFFORTS, ANTIGRAVITY_LEVELS, ANTIGRAVITY_MODEL_PATTERN, ANTIGRAVITY_PERMISSIONS, type AntigravityState } from '../protocol/antigravity.ts'
import { CLAUDE_LEVELS } from '../tiers/claude-code.ts'
import { DIRECTIONS_MAX_BYTES, DIRECTIONS_MISSING, type DirectionsFile, type DirectionsSaved } from '../protocol/directions.ts'
import { MEMORY_KINDS, MEMORY_NAME, type MemoryForgot, type MemoryList, type MemoryNowChanged, type MemorySaved, type MemoryUndone } from '../protocol/memory.ts'
import type { SettingsFile } from '../protocol/ui-settings.ts'
import { SCREEN_CAPTURE_ID_PATTERN, SCREEN_CAPTURE_MAX_PER_MESSAGE } from '../protocol/screen-dictation.ts'
import {
  VOICE_NAMES,
  VOICE_PERSONALITY_MAX_CHARS,
  VOICE_THINKING_LEVELS,
  type VoiceConfigView,
  type VoiceTranscriptDetail,
  type VoiceTranscriptList,
} from '../protocol/voice.ts'
import type { FileRead } from '../protocol/files.ts'
import { LONGEST_DRESSED, LONGEST_GLOSS, REPLY_ROLES, REPLY_SURFACES, type Dressing, type Played, type Spoken } from '../protocol/replies.ts'
import type { KeyHelp, ModelsState, ModelsUpdate } from '../protocol/models.ts'
import { NUDGE_SCREENS } from '../protocol/nudge.ts'
import { INTEGRATION_ID, type IntegrationManifest } from '../integration/manifest.ts'
import type { SystemMetrics, UsageFacts } from '../protocol/system.ts'
import { ID as WIDGET_ID } from 'hobkin/src/cli/widget-shapes.mjs'
import type { WidgetValue } from '../protocol/widgets.ts'
import type { SourceObservation, UpdateAgent, VersionStatus } from '../protocol/version.ts'
import type { SlashCommand, SlashOutcome } from '../protocol/slash.ts'
import type { ListedAgent, ShellFields } from '../protocol/snapshot.ts'
import type { AgentScheduleRuns } from '../protocol/schedules.ts'
import { BACKGROUND_COMMAND_ID, type BackgroundCommandOutput } from '../protocol/background-commands.ts'
import {
  COMPUTER_KINDS,
  GOALS,
  PROFILE_TEXT_MAX,
  PROJECTS_MAX,
  SETUP_ANSWER_MAX,
  SETUP_ANSWERS_MAX,
  SETUP_ASK_MAX,
  SETUP_CARDS_MAX,
  SETUP_PROGRAMS,
  SIGN_IN_CODE_MAX,
  SIGN_IN_PROGRAMS,
  type HexState,
  type PiSetup,
  type ProgramInstalled,
  type ProgramSignIn,
  type ProgramSignInEnd,
  type ProjectsFound,
  type SetupNeeds,
  type SetupSaved,
  type SetupTelemetry,
  type UsageUpload,
  type SetupWatchers,
  type SetupWorkDone,
  type UserProfile,
} from '../protocol/setup.ts'
import { PI_PACKAGES } from '../setup/pi-packages.ts'
import type { ProofRun } from '../protocol/proofs.ts'
import type { LudicrousFolder, LudicrousState } from '../protocol/ludicrous.ts'
import { isNativeMacEngine, type PoolDestination, type PoolOverview, type PoolWorkspace } from '../protocol/pool.ts'
import type { RoutineTemplatesList } from '../protocol/routine-templates.ts'
import { METRICS_DAYS_MAX, type WorkMetrics } from '../protocol/metrics.ts'
import type { ActivityEntry } from '../protocol/activity.ts'
import { GRADES, ISSUE_PICKUPS, PR_MODES, PROJECT_KINDS, REVIEW_PULLS, type FolderLook, type FolderPicked, type NewProjectDone, type RunGuide, type RunGuideAsked, type WholeQueue, type Workload, type YoloRules } from '../protocol/work.ts'
import type { OpenedReview, ReviewCode, ReviewCursor, ReviewList, ReviewMap, ReviewStatus, VerdictPreview } from '../review/status.ts'
import type { ReviewFileContents } from '../review/types.ts'
import type { NoteTarget } from '../review/notes.ts'
import type { FirstModels } from '../tiers/first-models.ts'
import type { ProfileAdvice } from '../tiers/profiles.ts'
import { SPECIALIST_ID, SPECIALIST_LIMIT } from '../tiers/specialists.ts'
import { AGY_SLOT_MODEL_PATTERN, EFFORTS, MOST_TIER_MODELS, TIER_IDS, type HostTiers } from '../tiers/tiers.ts'

/**
 * Every action a person can take is a command here: a name, what it does, the shape of its arguments and where it runs.
 * The UI calls these for clicks and keys, and Hobkin can call the same ones (`013-hobkin-access`).
 */
export interface CommandDefinition {
  description: string
  /** `host` runs in the Node host, next to Hobkin. `view` acts on the window. */
  runs: 'host' | 'view'
  args: TSchema
  /** What the arguments must also satisfy that a schema cannot say. Returns what is wrong, as the end of "arguments ...", or null. */
  rule?: (args: Record<string, unknown>) => string | null
  /** Window-only dispatch. Arguments and replies must not reach command hooks or workflows. */
  privateWindow?: true
  /** Hobkin may run it through its `client` tool. */
  hobkin?: true
  /** It changes something outside the app, such as Pi's setup, so it needs the user's yes in the window. */
  outside?: true
}

export interface ThemeOperation {
  id: string
  request: string
  status: 'running' | 'completed' | 'failed' | 'unknown'
  appearanceId: number | null
  error: string | null
  cleanup: 'pending' | 'confirmed' | 'unknown'
  child: string | null
}

export interface StartupTarget { home: string; epoch: string; token: string; sessionId: string | null }
export interface StartupForceArgs { target: StartupTarget; attemptId: string }
export interface StartupForceReceipt extends StartupForceArgs {
  fence: { status: 'confirmed' }
  closure: { status: 'confirmed' | 'unknown' | 'not-created' }
  opening: { status: 'settled' | 'unknown' }
  cleanup: { status: 'settled' | 'unknown' }
  persistence: { status: 'unchanged' | 'unknown' | 'committed'; sessionId?: string; sessionFile?: string }
  detachedCleanup: 'unknown'
  queueRecovery: 'not-applicable'
}

/** A message given back unread from an agent's turn, as the user typed it, with the id of the note it was, if any. */
export interface TakenBack {
  text: string
  noteId?: string
}

export interface ExecutionTarget {
  home: string
  epoch: string
  kind: 'main' | 'run' | 'agent'
  runId: string
  agentId?: string
  /** Native incarnation; legacy control frames lack it. */
  generation?: string
}
export interface StopExecutionArgs {
  target: ExecutionTarget
  mode: 'stop' | 'force'
  attemptId: string
  how?: 'for-now' | 'not-approved'
}
export interface StopExecutionReceipt {
  target: ExecutionTarget
  mode: 'stop' | 'force'
  attemptId: string
  stop: { status: 'confirmed' | 'unknown' | 'not-attempted' }
  closure: { status: 'confirmed' | 'unknown' | 'not-attempted' | 'unsupported' }
  descendants: {
    status: 'confirmed' | 'unknown' | 'not-attempted'
    agents: { agentId: string; status: 'confirmed' | 'unknown' }[]
    cleanupScope: 'captured-rpc-children' | 'none'
    detachedCleanup: 'unknown'
  }
  queueRecovery: { status: 'confirmed'; unsent: string[]; noteIds?: string[]; alreadyReturned?: boolean } | { status: 'unknown' } | { status: 'not-attempted' }
  message?: string
}

const nothing = Type.Object({}, { additionalProperties: false })
const audioId = Type.String({ pattern: `^${AUDIO_NOTE_ID}$` })
const audioData = Type.String({ minLength: 4, maxLength: AUDIO_NOTE_BASE64_LIMIT })
const savedClip = Type.Object({ id: audioId, side: Type.Union([Type.Literal('input'), Type.Literal('reply')]) }, { additionalProperties: false })
const audioPartCount = Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
const poolMachineName = Type.String({ pattern: '^[a-z0-9][a-z0-9-]{0,31}$' })
const poolTarget = Type.Object({
  name: poolMachineName,
  workerId: Type.String({ pattern: '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' }),
  pairedAt: Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$' }),
  pairingId: Type.String({ pattern: '^[0-9a-f]{64}$' }),
}, { additionalProperties: false })
const words = (maxLength: number) => Type.String({ minLength: 1, maxLength, pattern: '\\S' })
/** Pi's id for a provider. Plain enough to name in a shell command. */
const provider = Type.Object({ provider: Type.String({ pattern: '^[a-z0-9][a-z0-9._-]{0,63}$' }) }, { additionalProperties: false })
/** One step's answer to questions asked in a row: a choice's value, the values picked, the user's own words, or picks and words. */
const stepAnswer = Type.Object(
  {
    value: Type.Optional(words(80)),
    values: Type.Optional(Type.Array(words(80), { minItems: 1, maxItems: 6 })),
    typed: Type.Optional(words(1000)),
  },
  { additionalProperties: false },
)
/** The thinking levels Hobkin's main conversation takes: `efforts.pi` in Hobkin's `src/cli/schedules.mjs`. */
export const MAIN_EFFORTS = EFFORTS
/** One of a few words. A union built with map checks the same at runtime, but its type collapses, so the type is named here. */
const oneOf = <const Word extends string>(choices: readonly Word[]) => Type.Unsafe<Word>(Type.Union(choices.map((choice) => Type.Literal(choice))))
/** One of Hobkin's four tiers for delegated work, and the model and thinking level a tier holds (`017-model-tiers`). */
const tierName = oneOf(TIER_IDS)
const tierSetting = Type.Object({ model: Type.String({ pattern: '^[a-z0-9][a-z0-9._-]{0,63}/\\S{1,256}$' }), effort: oneOf(MAIN_EFFORTS) }, { additionalProperties: false })
/** A child binding is independent of the tier its parent runs on. Null in a patch lets just that role follow again. */
const slotChange = Type.Optional(Type.Union([
  Type.Null(),
  Type.Object({ engine: Type.Literal('pi'), model: Type.String({ pattern: '^[^/\\s]+/\\S+$', maxLength: 200 }), effort: oneOf(EFFORTS) }, { additionalProperties: false }),
  Type.Object({ engine: Type.Literal('claude'), model: oneOf(CLAUDE_MODELS), effort: oneOf(CLAUDE_LEVELS) }, { additionalProperties: false }),
  Type.Object({ engine: Type.Literal('agy'), model: Type.String({ pattern: AGY_SLOT_MODEL_PATTERN.source }), effort: oneOf(ANTIGRAVITY_LEVELS) }, { additionalProperties: false }),
]))
/** A model a tier offers beside its own (`101-model-routing`). */
const tierModel = Type.Union([
  Type.Object({ engine: Type.Literal('pi'), model: Type.String({ pattern: '^[^/\\s]+/\\S+$', maxLength: 200 }), effort: oneOf(EFFORTS) }, { additionalProperties: false }),
  Type.Object({ engine: Type.Literal('claude'), model: oneOf(CLAUDE_MODELS), effort: oneOf(CLAUDE_LEVELS) }, { additionalProperties: false }),
  Type.Object({ engine: Type.Literal('antigravity'), model: Type.String({ pattern: ANTIGRAVITY_MODEL_PATTERN.source }), effort: oneOf([...ANTIGRAVITY_LEVELS, 'default']) }, { additionalProperties: false }),
])
const specialistSettings = Type.Object({
  mode: oneOf(['tiers', 'specialists']),
  balance: Type.Boolean(),
  roles: Type.Array(Type.Object({
    id: Type.String({ pattern: SPECIALIST_ID.source }),
    label: Type.String({ minLength: 1, maxLength: 64, pattern: '^[^\\x00-\\x1f\\x7f]+$' }),
    models: Type.Array(tierModel, { minItems: 1, maxItems: MOST_TIER_MODELS }),
  }, { additionalProperties: false }), { minItems: 1, maxItems: SPECIALIST_LIMIT }),
}, { additionalProperties: false })
const slotPair = Type.Object({ read: slotChange, write: slotChange }, { additionalProperties: false, minProperties: 1 })
/** A durable Hobkin by its id (`034-durable-hobkins`). */
const hobkinId = Type.String({ pattern: '^[0-9a-f]{8}$' })
const canvasOwner = Type.String({ pattern: AGENT_CANVAS_OWNER.source })
const antigravityModel = Type.String({ pattern: ANTIGRAVITY_MODEL_PATTERN.source })
/** What a durable Hobkin runs on: a tier, Claude Code, Antigravity CLI, or a model Pi can reach with a thinking level. */
const hobkinEngine = Type.Union([
  Type.Object({ kind: Type.Literal('tier'), tier: tierName, effort: Type.Optional(oneOf(MAIN_EFFORTS)) }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal('claude'), model: Type.Optional(oneOf(CLAUDE_MODELS)), effort: Type.Optional(oneOf(HOBKIN_CLAUDE_EFFORTS)) }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal('antigravity'), model: Type.Optional(antigravityModel), effort: Type.Optional(oneOf(HOBKIN_ANTIGRAVITY_EFFORTS)) }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal('pi'), model: Type.String({ pattern: '^[a-z0-9][a-z0-9._-]{0,63}/\\S{1,256}$' }), effort: oneOf(CHAT_EFFORTS) }, { additionalProperties: false }),
])
/** One of the schedules an agent keeps for itself, by the runtime's id for it (`056-agent-schedules`). */
const scheduleId = Type.String({ pattern: '^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$' })
/** One of the commands an agent runs in the background, by the runtime's id for it (`109-background-commands`). */
const backgroundTarget = Type.Object({ id: Type.String({ pattern: BACKGROUND_COMMAND_ID.source }) }, { additionalProperties: false })
/** A memory by its name, which is its file's name, and the fingerprint or change id the runtime gave (`057-shared-memory`). */
const memoryName = Type.String({ pattern: MEMORY_NAME.source })
const memoryMark = Type.String({ pattern: '^\\S{1,128}$' })
/** One line of words, as a memory's description and a "right now" item are. */
const oneLine = (maxLength: number) => Type.String({ minLength: 1, maxLength, pattern: '^[^\\x00-\\x1f\\x7f]*\\S[^\\x00-\\x1f\\x7f]*$' })
/** A work project by Hobkin's slug for it, and one of its items by id. */
const projectSlug =Type.String({ pattern: '^[a-z0-9][a-z0-9-]{0,63}$' })
const workItem = words(64)
/** A proof run's id, the name of its folder in Hobkin's home. */
const proofRunId = Type.String({ pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$' })
/** The commit a card showed. A merge pinned to it refuses a branch that moved since. */
const commit = Type.String({ pattern: '^[0-9a-f]{7,64}$' })
/** A folder on this Mac, written out in full, as `setup.projects` lists them. */
const absolutePath = Type.String({ minLength: 2, maxLength: 1024, pattern: '^/' })
/** A routine template's name, as its file is named: lowercase words joined by dashes. */
const templateId = Type.String({ minLength: 1, maxLength: 80, pattern: '^[a-z0-9]+(?:-[a-z0-9]+)*$' })
/** A routine by Hobkin's id for it, and a time of day as its files write one (Hobkin's `src/cli/schedules.mjs`). */
const routineId = Type.String({ pattern: '^[a-z0-9][a-z0-9._-]{0,79}$' })
const clock = Type.String({ pattern: '^([01]\\d|2[0-3]):[0-5]\\d$' })
/** An MCP server by its name in Pi's configuration, which Pi limits to letters, digits, `_` and `-`. */
const mcpServer = Type.Object({ name: Type.String({ pattern: '^[A-Za-z0-9_-]{1,64}$' }) }, { additionalProperties: false })
/** A skill or an extension by Pi's own path for it: its file, or `builtin:<name>` for an extension built into Pi (039-skills-and-extensions). */
const piResource = Type.Object({ path: Type.String({ minLength: 2, maxLength: 4096, pattern: '^(/|builtin:[a-z0-9.-]+$)' }) }, { additionalProperties: false })
const skillToggle = Type.Object({ path: Type.String({minLength:2,maxLength:4096,pattern:'^/'}), version: Type.Optional(Type.String({pattern:'^[a-f0-9]{64}$'})) }, {additionalProperties:false})
const extensionToggle = Type.Object({path:Type.String({minLength:2,maxLength:4096,pattern:'^(/|builtin:[a-z0-9.-]+$)'}),expected:Type.Optional(Type.Object({from:Type.Union([Type.Literal('folder'),Type.Literal('settings'),Type.Literal('package'),Type.Literal('built-in')]),package:Type.Union([Type.String({maxLength:4096}),Type.Null()]),on:Type.Boolean(),version:Type.Union([Type.String({maxLength:512}),Type.Null()])},{additionalProperties:false}))},{additionalProperties:false})
/** A review by what it reviews: a finished change, `change:<slug>:<item>`, or a pull request, `pr:<owner>/<repo>/<number>`. */
const reviewId = Type.String({ pattern: '^(change|pr):\\S{3,300}$' })
const reviewRevision = Type.String({ pattern: '^[0-9a-f]{40}$' })
const conflictRecovery = Type.Object({
  head: reviewRevision, start: reviewRevision, base: words(255), pull: Type.Union([reviewId, Type.Null()]),
  forcePush: Type.Optional(Type.Object({
    branch: words(255), verdict: oneOf(['approve', 'approve-merge']), error: words(2000),
  }, { additionalProperties: false })),
}, { additionalProperties: false })
/** Only the host can supply suggested text. No selection means no generated comments. */
const suggestionIds = Type.Optional(Type.Array(Type.String({ pattern: '^[0-9a-f]{24}$' }), { maxItems: 8, uniqueItems: true }))
const verdict = oneOf(['comment', 'approve', 'approve-merge', 'request-changes', 'discard', 'discard-branch'])
const noteTarget = Type.Union([
  Type.Object({ kind: Type.Literal('step') }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal('node'), node: words(512) }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal('wire'), wire: words(512) }, { additionalProperties: false }),
  Type.Object({ kind: Type.Literal('lines'), fileId: words(1024), side: oneOf(['added', 'deleted']), startLine: Type.Integer({ minimum: 1 }), endLine: Type.Integer({ minimum: 1 }), hash: words(128) }, { additionalProperties: false }),
])
/** A reviewer's note as `shared/review/notes.ts` has it, so nothing else is kept in the home or sent with a verdict. */
const note = Type.Object(
  {
    id: words(64),
    step: words(256),
    target: noteTarget,
    intent: oneOf(['comment', 'question']),
    text: Type.String({ minLength: 1, maxLength: 20000 }),
    author: oneOf(['user', 'hobkin']),
    at: Type.Number(),
    sent: Type.Optional(Type.Number()),
  },
  { additionalProperties: false },
)
const noteEntry = Type.Union([
  Type.Object({ op: Type.Literal('put'), note }, { additionalProperties: false }),
  Type.Object({ op: Type.Literal('remove'), id: words(64) }, { additionalProperties: false }),
])
const noteDraft = Type.Union([
  Type.Null(),
  Type.Object({ intent: oneOf(['comment', 'question']), text: Type.String({ maxLength: 20000 }), editing: Type.Optional(words(64)), binding: Type.Optional(Type.Object({id:reviewId,layer:words(512),head:commit,snapshot:words(128),step:words(256),target:noteTarget}, {additionalProperties:false})) }, { additionalProperties: false }),
])
/** When the user sent a message, in milliseconds since the epoch on the window's clock, for Hobkin's timing of the turn. Only to a host that takes it (`../protocol/timings.ts`). */
const sentAt = Type.Optional(Type.Integer({ minimum: 0 }))
/** How the user's message waits for an agent's turn in flight, as Pi's keys queue it: Enter, Alt+Enter, Control+Enter. */
const talkQueue = Type.Optional(oneOf(['steer', 'follow-up', 'interrupt']))

export const COMMANDS = {
  'app.state': {
    description: 'Read bounded current app owner, session, projection counts and activity. Does not reload. Loaded code revision may be unknown.',
    runs: 'host', args: nothing, hobkin: true,
  },
  'app.refresh': {
    description: 'Reproject current app information and return a completed read receipt. Does not reload, restart or reset. An unchanged state revision is a successful refresh.',
    runs: 'host', args: nothing, hobkin: true,
  },
  'host.code': {
    description: "Whether the host is running older code than the code on disk: when it started, and how many files of its own code changed since. A host loads its code once, so changes made afterwards wait for its next start.",
    runs: 'host', args: nothing, hobkin: true,
  },
  'host.restart': {
    description: "Restart the host alone, on the user's word, so it loads the code on disk: Hobkin closes cleanly, and the app starts a new host. The window stays open and connects again. Agents and reviews that are running stop.",
    runs: 'host', args: nothing,
  },
  // A copy of Hobkin run from git hears of a new version on GitHub, and Update opens an agent that brings it up to date (077-new-version).
  'version.read': {
    description: "Whether a new version of Hobkin is out: this copy's version, the newest in package.json on the default branch of its origin on GitHub, and what stands between this copy and a plain fast-forward to it, such as uncommitted changes. It looks again once its last look is six hours old. A release build updates itself, so it answers with why it does not look.",
    runs: 'host', args: nothing, hobkin: true,
  },
  'version.localState': {
    description: 'Observe only the installed source checkout for local changes, including staged and untracked files; no provider check.',
    runs: 'host', args: nothing,
  },
  'version.update': {
    description: "Update, on the user's word: open one agent on the mid tier, in this copy's folder, to bring it up to the newest version and install its packages. It asks the user before it touches a copy on another branch or with uncommitted changes. While that agent is there, Update opens it again and starts no other.",
    runs: 'host', args: nothing, outside: true,
  },
  // Local backup of Hobkin's records in its home into timestamped zips outside it. Restore replaces the records, so it is the user's alone.
  'backup.list': {
    description: 'Read the local backup settings, the backups kept (name, time, size), and when the next automatic one runs. It only reads.',
    runs: 'host', args: nothing, hobkin: true,
  },
  'backup.config': {
    description: `Turn automatic local backup of Hobkin's records on or off, choose how often it runs (hourly or daily), and how many backups to keep (1 to ${BACKUP_LIMIT_MAX}, the oldest are deleted). Whatever is left out stays as it is.`,
    runs: 'host',
    args: Type.Object(
      { enabled: Type.Optional(Type.Boolean()), cadence: Type.Optional(oneOf(BACKUP_CADENCES)), limit: Type.Optional(Type.Integer({ minimum: 1, maximum: BACKUP_LIMIT_MAX })), version: Type.String({ pattern: '^[0-9a-f]{64}$' }) },
      { additionalProperties: false },
    ),
    rule: ({ enabled, cadence, limit }) => (enabled === undefined && cadence === undefined && limit === undefined ? 'need a setting to change' : null),
  },
  'backup.now': {
    description:
      "Zip Hobkin's own records now (settings, memory, notes, routines, reports, decisions, conversations and each project's work records) into a timestamped file, and delete the oldest backups past the limit (the copies taken before a restore are kept apart). Working copies and clones of projects, any other git checkout, what runs leave beside their reports, run transcripts and the search index are left out. So is anything in the home that Hobkin did not write itself, such as a folder an agent left there: it is listed with its size as left out. What Hobkin's own could not be read is listed as a failure.",
    runs: 'host', args: nothing,
  },
  'backup.restore': {
    description:
      "Put Hobkin's records back as a backup has them, after saving a copy of the records there now. Working copies and clones of projects, the rest a backup leaves out, and any file no backup could take stay as they are now. Destructive and only for the user to confirm in the window, once nothing runs: Hobkin must be restarted afterwards to see it, and the window restarts the host at once.",
    runs: 'host',
    args: Type.Object(
      { name: Type.String({ pattern: '^hobkin-backup-\\d{4}-\\d\\d-\\d\\dT\\d\\d-\\d\\d-\\d\\d(-before-restore)?\\.zip$' }), confirm: Type.Literal(true), identity: Type.String({ pattern: '^[0-9a-f]{64}$' }), recoveryRevision: Type.String({ pattern: '^[0-9a-f]{64}$' }), phrase: Type.String({ maxLength: 256 }) },
      { additionalProperties: false },
    ),
  },
  'system.internet': {
    description: 'Check whether the Mac can reach the internet. Returns null on a scripted host, which never probes the network.',
    runs: 'host', args: nothing, hobkin: true,
  },
  'system.metrics': {
    description: 'Read how busy the machine the host runs on is now: CPU use, memory used and disk space occupied, and optionally CPU temperature. It only reads.',
    runs: 'host', args: Type.Object({ temperature: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
  },
  'usage.facts': {
    description: "Read when Hobkin was first set up and how many conversations it has had, from Hobkin's own files. It only reads.",
    runs: 'host', args: nothing,
  },
  'widgets.refresh': {
    description: "Run one of Home's command widgets now, by its id, and keep what it printed, so Home shows it (078-home-widgets). It runs the command the board holds for that widget.",
    runs: 'host',
    args: Type.Object({ id: Type.String({ pattern: WIDGET_ID.source }) }, { additionalProperties: false }),
  },
  'conversation.send': {
    description:
      'Send a message to Hobkin, with the images attached to it and the report it is about, by id. While a turn is running `during` says what it does to that turn: `steer` it (the default), wait as a `follow-up` until the turn would end, or `interrupt` it: the turn stops and the message starts its own at once, and `unsent` gives back what the stopped turn never read. With no turn running every message starts one.',
    runs: 'host',
    args: Type.Object(
      {
        text: Type.Optional(words(65536)),
        images: Type.Optional(Type.Array(words(64), { maxItems: 16 })),
        screenCaptures: Type.Optional(Type.Array(Type.String({ pattern: SCREEN_CAPTURE_ID_PATTERN }), { maxItems: SCREEN_CAPTURE_MAX_PER_MESSAGE })),
        report: Type.Optional(words(256)),
        /** The review the user is in when they write, with the step and node they are on. Hobkin gets where they are. */
        review: Type.Optional(Type.Object({ id: reviewId, step: Type.Optional(words(256)), node: Type.Optional(words(512)) }, { additionalProperties: false })),
        /** An action item the user replies to, as Action Items reads it. Hobkin gets it ahead of the words, as it gets a report. */
        item: Type.Optional(Type.Object({ id: words(512), title: words(1000), body: Type.String({ maxLength: 24576 }) }, { additionalProperties: false })),
        during: Type.Optional(oneOf(['steer', 'follow-up', 'interrupt'])),
        sentAt,
      },
      { additionalProperties: false },
    ),
    rule: ({ text, images, screenCaptures, report, review, item }) => {
      if (text === undefined && !(Array.isArray(images) && images.length > 0) && !(Array.isArray(screenCaptures) && screenCaptures.length > 0)) {
        return 'need words in "text", an image, or a screen capture'
      }
      const about = [report, review, item].filter((entry) => entry !== undefined).length
      return about > 1 ? 'need one of "report", "review" and "item", not more' : null
    },
  },
  'conversation.attach': {
    description:
      "Attach an image to the message being written. `data` is the file in base64. PNG, JPEG, GIF and WebP are taken. `agent` names the agent the message is for, by its run id or `hobkin:<id>` for a durable Hobkin: its images count against that message alone, and Hobkin's own model need not see images. Without it the image is for Hobkin's own conversation.",
    runs: 'host',
    // The size is checked against Hobkin's own limit once the bytes are here.
    args: Type.Object({ name: words(255), data: Type.String({ minLength: 1 }), agent: Type.Optional(words(256)) }, { additionalProperties: false }),
  },
  'conversation.detach': {
    description: 'Take an attached image back out of the message being written.',
    runs: 'host',
    args: Type.Object({ id: words(64) }, { additionalProperties: false }),
  },
  'conversation.stop': {
    description: 'Stop the turn that is running. Returns the messages Hobkin had not read yet.',
    runs: 'host',
    args: nothing,
  },
  'conversation.dequeue': {
    description: 'Take back what waits for the running turn, steered and followed up alike, as the user typed it, for the input. The turn goes on. Pi does this on Alt+Up.',
    runs: 'host',
    args: nothing,
  },
  'conversation.continue': {
    description:
      "Continue the turn the user stopped, while nothing has started since (`mainStopped` in the snapshot). Pi cannot resume a stopped run, so Hobkin sends the word Continue as the user's message.",
    runs: 'host',
    args: Type.Object({ sentAt }, { additionalProperties: false }),
  },
  'quota.cancel': {
    description: 'Cancel the queued continuation for this exact quota wait.',
    runs: 'host',
    args: Type.Object({ id: words(256) }, { additionalProperties: false }),
  },
  'startup.force': {
    description: 'Fence this startup and force only its captured child. Closure, durable persistence and outer cleanup are separate facts.',
    runs: 'host',
    args: Type.Object({
      target: Type.Object({ home: words(4096), epoch: words(128), token: words(128), sessionId: Type.Union([words(512), Type.Null()]) }, { additionalProperties: false }),
      attemptId: Type.String({ pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$' }),
    }, { additionalProperties: false }),
  },
  'execution.stop': {
    description: 'Stop or force the captured execution. Cancellation, transport closure and queue recovery are independent receipts.',
    runs: 'host',
    args: Type.Object({
      target: Type.Object({ home: words(4096), epoch: words(128), kind: oneOf(['main', 'run', 'agent']), runId: words(512), agentId: Type.Optional(words(128)), generation: Type.Optional(words(128)) }, { additionalProperties: false }),
      mode: oneOf(['stop', 'force']),
      attemptId: Type.String({ pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89abAB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$' }),
      how: Type.Optional(oneOf(['for-now', 'not-approved'])),
    }, { additionalProperties: false }),
    rule: ({ target, how }) => {
      const { kind, agentId } = target as ExecutionTarget
      if ((kind === 'agent') !== (agentId !== undefined)) return 'require agentId only for an agent target'
      return how !== undefined && kind !== 'run' ? 'allow how only for a Work parent run' : null
    },
  },
  'slash.list': {
    description:
      "List the slash commands of the message input: Hobkin's own and the ones Pi offers, with how often each was run. With `run` (a work agent's run) or `hobkin` (a durable Hobkin's id), what that agent's own session offers instead: Pi's commands, or Claude Code's own for an agent on Claude Code.",
    runs: 'host',
    args: Type.Object({ run: Type.Optional(words(256)), hobkin: Type.Optional(hobkinId) }, { additionalProperties: false }),
    rule: ({ run, hobkin }) => (run !== undefined && hobkin !== undefined ? 'name a run or a Hobkin, not both' : null),
  },
  'slash.run': {
    description:
      "Run a slash command, as typing it in the message input does. `args` is what follows the command. With `run` or `hobkin`, in that agent's own session, as Pi's terminal would: an extension command runs, and a prompt template or skill becomes the agent's message. For an agent on Claude Code, /usage, /context and /recap answer with Claude Code's own words and start no turn, and its other commands become the agent's message.",
    runs: 'host',
    args: Type.Object(
      { name: Type.String({ pattern: '^/\\S+$', maxLength: 128 }), args: Type.Optional(Type.String({ maxLength: 65536 })), run: Type.Optional(words(256)), hobkin: Type.Optional(hobkinId) },
      { additionalProperties: false },
    ),
    rule: ({ run, hobkin }) => (run !== undefined && hobkin !== undefined ? 'name a run or a Hobkin, not both' : null),
  },
  'avatar.wake': {
    description: 'Tell Hobkin the user woke the sleeping avatar.',
    runs: 'host',
    args: nothing,
  },
  'question.answer': {
    description:
      "Answer the question Hobkin is asking: `value` is one of its choices, `typed` is the user's own words. A question asked in steps takes `answers`, one for each step in order: `value`, `typed`, or for a step that takes several, `values` with `typed` beside them when the user wrote some.",
    runs: 'host',
    args: Type.Object(
      {
        id: words(64),
        revision: Type.Optional(words(64)),
        value: Type.Optional(words(80)),
        typed: Type.Optional(words(1000)),
        answers: Type.Optional(Type.Array(stepAnswer, { minItems: 1, maxItems: MOST_STEPS })),
      },
      { additionalProperties: false },
    ),
    rule: ({ value, typed, answers }) => {
      const given = [value, typed, answers].filter((each) => each !== undefined)
      return given.length === 1 ? null : 'need "value", "typed" or "answers", and only one of them'
    },
    hobkin: true,
  },
  'question.defer': {
    description: 'Put the question off. It leaves the screen and waits under Action items.',
    runs: 'host',
    args: Type.Object({ id: words(64), revision: Type.Optional(words(64)) }, { additionalProperties: false }),
    hobkin: true,
  },
  'models.list': {
    description: 'List the model providers Pi knows: how each connects (a sign-in, an API key, cloud credentials) and whether it is connected now. Then the models Pi can use now, with their thinking levels and context size.',
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  'models.profiles': {
    description: 'Compare Light, Balanced and Heavy for a connected account without saving. The routing field says whether Specialists are available, active, turned off (tiers) or unsupported. Include the new provider ID if known. In chat, a large API catalog can get one separate reasoning-model check only with native approval.',
    runs: 'host',
    args: Type.Object({ provider: Type.Optional(provider.properties.provider) }, { additionalProperties: false }),
    hobkin: true,
  },
  'models.update': {
    description: "Refresh Pi's model catalogs from the network, as `pi update` does, and list the models again with what is new and what a provider could not give.",
    runs: 'host',
    args: nothing,
    outside: true,
  },
  'models.key-help': {
    description: "Say how to give Pi a provider's API key without typing it into the app: the environment variable Pi reads, or the macOS Keychain.",
    runs: 'host',
    args: provider,
    hobkin: true,
  },
  'models.keychain': {
    description: "Add one line to Pi's auth.json that reads the provider's key from the macOS Keychain, once the user has stored it there with the Terminal command from models.key-help.",
    runs: 'host',
    args: provider,
    outside: true,
  },
  'models.select': {
    description:
      "Choose the model and thinking level of Hobkin's main conversation, from the models Pi can use now. Hobkin saves them in its config.json, as its own model settings do, and the open conversation goes on with them at once.",
    runs: 'host',
    args: Type.Object(
      {
        model: Type.String({ pattern: '^[a-z0-9][a-z0-9._-]{0,63}/\\S{1,256}$' }),
        // A union built with map checks the same at runtime, but its type collapses, so the type is named here.
        effort: Type.Optional(Type.Unsafe<(typeof MAIN_EFFORTS)[number]>(Type.Union(MAIN_EFFORTS.map((level) => Type.Literal(level))))),
      },
      { additionalProperties: false },
    ),
    outside: true,
  },
  'tiers.read': {
    description:
      "Read Hobkin's saved specialist team, support for Specialists, and tiers for delegated work: the main chat's model, each of fast, mid, high and max as it runs now (its own model and effort, or the setting it follows until it has one), the other models each offers an agent, the child read and write slots with whether each can run, and the tier each of a change review's two roles uses, Reviewer and Quick.",
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  'tiers.apply': {
    description:
      "Save Hobkin's tiers in its config.json, in one write or not at all. `tiers` gives a tier a model and thinking level of its own, from the models Pi can use now, or null to let it follow again. `specialists` saves the routing mode and its team separately, in Teams settings, preserving all four tiers. `models` is the whole list of models a tier offers an agent beside its own, by engine (pi, claude or antigravity), model and level; pi-extended-teams uses the same lists. `slots` sets a read or write child binding, or null to follow again. `review` names the tier of a change review's Reviewer or Quick. Whatever is left out stays as it is. The next delegated job and the next review use them.",
    runs: 'host',
    args: Type.Object(
      {
        tiers: Type.Optional(Type.Object(Object.fromEntries(TIER_IDS.map((tier) => [tier, Type.Optional(Type.Union([Type.Null(), tierSetting]))])), { additionalProperties: false })),
        specialists: Type.Optional(specialistSettings),
        models: Type.Optional(Type.Object(Object.fromEntries(TIER_IDS.map((tier) => [tier, Type.Optional(Type.Array(tierModel, { maxItems: MOST_TIER_MODELS }))])), { additionalProperties: false })),
        slots: Type.Optional(Type.Object(Object.fromEntries(TIER_IDS.map((tier) => [tier, Type.Optional(slotPair)])), { additionalProperties: false })),
        review: Type.Optional(Type.Object({ reviewer: Type.Optional(tierName), quick: Type.Optional(tierName) }, { additionalProperties: false })),
      },
      { additionalProperties: false },
    ),
    rule: ({ tiers, review, slots, models, specialists }) => {
      const other = [tiers, review, slots, models].some((part) => Object.keys(part ?? {}).length > 0)
      if (specialists) return other ? 'save the specialist team separately from four-tier settings' : null
      return other ? null : 'need a tier or a review tier to save, the models of one, or a child slot'
    },
    outside: true,
  },
  'tiers.first': {
    description:
      "Set Hobkin's own model, the checks' and its four tiers from the account Pi reaches, once: only while Hobkin's config names no model for the chat, the checks or any tier, so a choice already made is never overwritten. Without `provider`, by the first-run setup's rule, as its account step finds or signs in to an account. With a later first connection, use that provider's default at the existing levels. Both paths prefer the newest available Astra for High and Max on OpenAI. Answers what it set, or why it set nothing.",
    runs: 'host',
    args: Type.Object({ provider: Type.Optional(Type.String({ pattern: '^[a-z0-9][a-z0-9._-]{0,63}$' })) }, { additionalProperties: false }),
    outside: true,
  },
  'claude-code.read': {
    description:
      "Read whether Claude Code is installed on this Mac and signed in, and how Hobkin's other agents use it: whether Work runs, delegated jobs and routines run on Claude Code instead of Pi, with which model and thinking effort, and what they may do without asking. `tiers` names each tier that runs on Claude Code, with its Claude model and level: a Work run, a delegated job or a routine at that tier runs there. The main chat always runs on Pi.",
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  'claude-code.apply': {
    description:
      "Change how Hobkin's other agents use Claude Code. `enabled` runs them on Claude Code instead of Pi. `kinds` picks which of them: work, sessions (jobs Hobkin delegates) and routines. `model` is a Claude Code alias, or default for the account's own. `effort` follows each agent's tier or fixes a level. `permissions` says what they may do without asking: auto (Claude Code's reviewer approves safe actions and asks the user when unsure), ask (every action that needs approval asks the user), edits (file edits go ahead, commands ask) or all (everything goes ahead). `tiers` puts a tier on Claude Code with a Claude model and a level from low to max, or takes it off with null; the tier keeps its Pi model. Whatever is left out stays as it is. Agents already running keep what they started with.",
    runs: 'host',
    args: Type.Object(
      {
        enabled: Type.Optional(Type.Boolean()),
        kinds: Type.Optional(Type.Object(Object.fromEntries(CLAUDE_AGENT_KINDS.map((kind) => [kind, Type.Optional(Type.Boolean())])), { additionalProperties: false })),
        model: Type.Optional(oneOf(CLAUDE_MODELS)),
        effort: Type.Optional(oneOf(CLAUDE_EFFORTS)),
        permissions: Type.Optional(oneOf(CLAUDE_PERMISSIONS)),
        tiers: Type.Optional(
          Type.Object(
            Object.fromEntries(
              TIER_IDS.map((tier) => [tier, Type.Optional(Type.Union([Type.Null(), Type.Object({ model: oneOf(CLAUDE_MODELS), effort: oneOf(CLAUDE_LEVELS) }, { additionalProperties: false })]))]),
            ),
            { additionalProperties: false },
          ),
        ),
      },
      { additionalProperties: false },
    ),
    rule: (change) => (Object.keys(change).length > 0 ? null : 'need a setting to change'),
    // It spends the user's Claude subscription and sets what agents may do, so only the window changes it.
    outside: true,
  },
  'antigravity.read': {
    description:
      "Read whether Antigravity CLI (`agy`) is installed on this Mac and signed in, its plan tier, live account models and quota windows, and how Hobkin's other agents use it: whether Work runs, delegated jobs and routines run on Antigravity instead of Pi, with which model, thinking level, permissions and sandbox. `tiers` names each tier that runs on Antigravity, with its model and thinking level. The main chat always runs on Pi.",
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  'antigravity.apply': {
    description:
      "Change how Hobkin's other agents use Antigravity CLI. `enabled` runs them on Antigravity instead of Pi. `kinds` picks which of them: work, sessions and routines. `model` is an Antigravity model slug, or default for the account's own. `effort` follows each agent's tier or fixes a level. `permissions` says what they may do without asking: auto, ask, edits or all (`--dangerously-skip-permissions`). `sandbox` passes `--sandbox`. `tiers` puts a tier on Antigravity with a model and thinking level, or takes it off with null; assigning a tier or kind clears any conflicting Claude Code override. Agents already running keep what they started with.",
    runs: 'host',
    args: Type.Object(
      {
        enabled: Type.Optional(Type.Boolean()),
        kinds: Type.Optional(Type.Object(Object.fromEntries(ANTIGRAVITY_AGENT_KINDS.map((kind) => [kind, Type.Optional(Type.Boolean())])), { additionalProperties: false })),
        model: Type.Optional(antigravityModel),
        effort: Type.Optional(oneOf(ANTIGRAVITY_EFFORTS)),
        permissions: Type.Optional(oneOf(ANTIGRAVITY_PERMISSIONS)),
        sandbox: Type.Optional(Type.Boolean()),
        tiers: Type.Optional(
          Type.Object(
            Object.fromEntries(
              TIER_IDS.map((tier) => [tier, Type.Optional(Type.Union([Type.Null(), Type.Object({ model: antigravityModel, effort: oneOf(ANTIGRAVITY_LEVELS) }, { additionalProperties: false })]))]),
            ),
            { additionalProperties: false },
          ),
        ),
      },
      { additionalProperties: false },
    ),
    rule: (change) => (Object.keys(change).length > 0 ? null : 'need a setting to change'),
    // It spends the user's Antigravity subscription and sets what agents may do, so only the window changes it.
    outside: true,
  },
  'signin.start': {
    description: 'Start signing in to a model provider through Pi, for a provider that offers a sign-in, such as a ChatGPT or Claude subscription. The user approves in the browser.',
    runs: 'host',
    args: provider,
    hobkin: true,
  },
  'signin.recover': {
    description: 'Open Pi’s browser sign-in for the provider that rejected the latest main chat reply. Never replays the failed message.',
    runs: 'host',
    args: Type.Object({ failure: Type.String({ pattern: '^[0-9a-f]{64}$' }) }, { additionalProperties: false }),
    outside: true,
  },
  'signin.answer': {
    description: 'Answer what the sign-in asked, such as the redirect URL pasted from the browser.',
    runs: 'host',
    args: Type.Object({ prompt: words(64), value: Type.Union([words(8192), Type.Literal('')]) }, { additionalProperties: false }),
  },
  'signin.cancel': {
    description: 'Cancel the sign-in that is under way.',
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  'signin.out': {
    description: "Sign out of a model provider. Removes its credential from Pi's store.",
    runs: 'host',
    args: provider,
    outside: true,
  },
  // The first-run setup (025-onboarding). Hobkin keeps its own `profile` command, so these are the window's alone.
  'profile.read': {
    description: "Read who the user told Hobkin they are, from profile.json in its home: their name, their email, and whether this is their personal or their work computer. Null is not said yet.",
    runs: 'host',
    args: nothing,
  },
  'profile.set': {
    description:
      "Save who the user is in Hobkin's profile.json: `name`, `email`, and `computer`, personal or work. Whatever is left out stays as it is. Hobkin checks every value, and saves all of them or none.",
    runs: 'host',
    args: Type.Object(
      { name: Type.Optional(words(PROFILE_TEXT_MAX)), email: Type.Optional(words(PROFILE_TEXT_MAX)), computer: Type.Optional(oneOf(COMPUTER_KINDS)) },
      { additionalProperties: false },
    ),
    rule: (change) => (Object.keys(change).length > 0 ? null : 'need a name, an email or a computer to save'),
  },
  'settings.read': {
    description: 'Read editable window preferences from ui-settings.json in this home.',
    runs: 'host',
    args: nothing,
  },
  'settings.save': {
    description: 'Save window preferences only if the version read still matches the file.',
    runs: 'host',
    args: Type.Object({ version: words(128), values: Type.Record(Type.String(), Type.Unknown()) }, { additionalProperties: false }),
  },
  'voice.read': {
    description: 'Read Voice Mode settings and masked credential status from voice.json without returning raw secrets.',
    runs: 'host',
    args: nothing,
  },
  'voice.save': {
    description: 'Save Voice Mode settings (enable switch, transcript saving, voice, companion brain, personality, optional Gemini API key or 1Password reference) into owner-only voice.json.',
    runs: 'host',
    args: Type.Object(
      {
        enabled: Type.Optional(Type.Boolean()),
        saveTranscripts: Type.Optional(Type.Boolean()),
        voice: Type.Optional(oneOf(VOICE_NAMES)),
        thinking: Type.Optional(oneOf(VOICE_THINKING_LEVELS)),
        personality: Type.Optional(Type.String({ maxLength: VOICE_PERSONALITY_MAX_CHARS })),
        apiKey: Type.Optional(Type.Union([Type.String({ maxLength: 512 }), Type.Null()])),
        opRef: Type.Optional(Type.String({ maxLength: 256 })),
      },
      { additionalProperties: false },
    ),
  },
  'voice.saveRecording': {
    description: 'Save a private WAV and measure its signal on this device.',
    runs: 'host',
    args: Type.Object({ data: audioData }, { additionalProperties: false }),
  },
  'voice.appendRecording': {
    description: 'Append an ordered PCM chunk to a private local recording.',
    runs: 'host',
    args: Type.Object({ id: audioId, index: Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER }), data: audioData }, { additionalProperties: false }),
  },
  'voice.discardRecording': {
    description: 'Discard an unfinished local transfer.',
    runs: 'host',
    args: Type.Object({ id: audioId }, { additionalProperties: false }),
  },
  'voice.finishRecording': {
    description: 'Save the complete local WAV for a chat attachment.',
    runs: 'host',
    args: Type.Object({ id: audioId, count: audioPartCount }, { additionalProperties: false }),
  },
  'voice.playRecording': {
    description: 'Play a private recording through the Mac speaker.',
    runs: 'host',
    args: Type.Object({ clip: Type.Union([
      savedClip,
      Type.Object({ data: audioData }, { additionalProperties: false }),
      Type.Object({ upload: audioId, count: audioPartCount }, { additionalProperties: false }),
    ]) }, { additionalProperties: false }),
  },
  'voice.stopPlayback': {
    description: 'Stop local audio note playback, including a pending start.',
    runs: 'host', args: nothing,
  },
  'voice.audioClip': {
    description: 'Read one locally saved audio note or its spoken reply for playback.',
    runs: 'host',
    args: savedClip,
  },
  'voice.transcripts': {
    description: 'List recent saved Voice Mode session transcripts from voice-sessions for bug analysis.',
    runs: 'host',
    args: Type.Object(
      {
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
      },
      { additionalProperties: false },
    ),
  },
  'voice.transcript': {
    description: 'Read one saved Voice Mode session transcript (or the latest session when id is omitted) for bug analysis.',
    runs: 'host',
    args: Type.Object(
      {
        id: Type.Optional(Type.String({ minLength: 1, maxLength: 128, pattern: '^[a-zA-Z0-9._-]+$' })),
      },
      { additionalProperties: false },
    ),
  },
  // Hobkin's directions, edited in Settings (020-settings). Hobkin's agents write the file themselves, so these are the window's alone.
  'directions.read': {
    description:
      "Read Hobkin's directions, AGENTS.md in its home, whole: its text and a version of it to save against. With no file yet, Hobkin's default, which Hobkin writes there the first time it reads it.",
    runs: 'host',
    args: nothing,
  },
  'directions.save': {
    description:
      "Save Hobkin's directions to AGENTS.md in its home, in one write. `version` is what directions.read gave: when the file changed since, nothing is saved and the answer says so. At most 65,536 bytes.",
    runs: 'host',
    // The cap is on UTF-8 bytes, which the host counts and refuses with the size. This only bounds the message.
    args: Type.Object(
      { text: Type.String({ maxLength: DIRECTIONS_MAX_BYTES * 4 }), version: Type.String({ pattern: `^(${DIRECTIONS_MISSING}|[0-9a-f]{64})$` }) },
      { additionalProperties: false },
    ),
  },
  'setup.pi': {
    description: "Check Pi on this Mac. Setup reuses a verified Pi command and its models before offering a private installation. It never installs anything from this check.",
    runs: 'host',
    args: nothing,
  },
  'setup.needs': {
    description:
      "Read everything Hobkin needs on this Mac, for the setup's review: Bun, Pi and a model sign-in to run; git and gh for code work; Pi's packages, the TLA+ tools, agentic-search and, while its agents are on, Claude Code; and optional Hex dictation and qmd memory search. Each says what needs it, whether it was found, its version, and how to fix it. It does not install anything. Pi commands and the authenticated github.com account check may reach the network. With only: 'gh', check just GitHub CLI and that account.",
    runs: 'host',
    args: Type.Object({ only: Type.Optional(Type.Literal('gh')) }, { additionalProperties: false }),
  },
  'setup.projects': {
    description: 'List the folders directly inside the folder the user says their projects live in, the ones changed most recently first, and whether each is a git repository. It reads names only, never a file.',
    runs: 'host',
    args: Type.Object({ folder: words(1024) }, { additionalProperties: false }),
  },
  'setup.save': {
    description:
      "Save the setup's answers so far: whose computer this is, each answered question with the words it was asked with, and the projects picked. The app keeps them in client/setup.json in Hobkin's home, and Hobkin keeps the answers, each cut to one short line, in front of its directions for the main chat, its checks and its work agents. Each save replaces the one before.",
    runs: 'host',
    args: Type.Object(
      {
        computer: Type.Optional(oneOf(COMPUTER_KINDS)),
        answers: Type.Array(
          Type.Object({ id: Type.String({ pattern: '^[a-z][a-z0-9-]{0,63}$' }), ask: words(SETUP_ASK_MAX), answer: words(SETUP_ANSWER_MAX) }, { additionalProperties: false }),
          { maxItems: SETUP_ANSWERS_MAX },
        ),
        projects: Type.Array(Type.Object({ name: words(255), path: absolutePath, git: Type.Boolean() }, { additionalProperties: false }), { maxItems: PROJECTS_MAX }),
        goals: Type.Optional(Type.Array(oneOf(GOALS), { maxItems: GOALS.length, uniqueItems: true })),
        cards: Type.Optional(
          Type.Array(
            Type.Object(
              {
                id: templateId,
                version: Type.Integer({ minimum: 1 }),
                title: words(200),
                mark: oneOf(['kept', 'dropped'] as const),
                changes: Type.Object(
                  { recurrence: Type.Optional(words(600)), skips: Type.Optional(Type.String({ maxLength: 600 })), answer: Type.Optional(words(600)) },
                  { additionalProperties: false },
                ),
              },
              { additionalProperties: false },
            ),
            { maxItems: SETUP_CARDS_MAX },
          ),
        ),
      },
      { additionalProperties: false },
    ),
  },
  'setup.watchers': {
    description:
      "Read the routine cards the setup offers for the goals the person picked: for each goal in the goals' order, its starters and the rest of the templates that name it, each template once, as Hobkin's own goalCards reads its templates and the user's own. Each card says what it watches, where it looks, how often, what is worth telling, what it leaves out, what it gives and what closes an item. It only reads.",
    runs: 'host',
    args: Type.Object({ goals: Type.Array(oneOf(GOALS), { maxItems: GOALS.length, uniqueItems: true }) }, { additionalProperties: false }),
    hobkin: true,
  },
  'setup.saved': {
    description: 'Read what the setup saved the last time it ran, from client/setup.json in Hobkin\'s home, or null when it never saved anything. It only reads.',
    runs: 'host',
    args: nothing,
  },
  'setup.work': {
    description:
      "Hand work mode the projects folder the user named in the setup and the projects they picked there, by path. The folder is saved only while work mode is off, and work mode is never turned on. A project work mode already knows is left as it is, and one that is not a git repository is skipped. The rest are taken, which starts nothing, or, while work mode runs and picks by itself, only proposed for the user to take in Work.",
    runs: 'host',
    args: Type.Object({ folder: words(1024), projects: Type.Array(absolutePath, { maxItems: PROJECTS_MAX }) }, { additionalProperties: false }),
  },
  'setup.install-pi': {
    description: 'Install the pinned Pi privately for Hobkin if no existing Pi was found. Answers with Pi as it is after.',
    runs: 'host',
    args: nothing,
    outside: true,
  },
  'setup.install-package': {
    description: "Install one of the Pi packages Hobkin's agents use, by its name, through `pi install`. Answers with Pi as it is after.",
    runs: 'host',
    args: Type.Object({ name: oneOf(PI_PACKAGES.map(({ name }) => name)) }, { additionalProperties: false }),
    outside: true,
  },
  'setup.launcher': {
    description:
      "Test a company-provided Pi command the user chose during setup. Verify its Pi version and models before saving it, replace only the specified current launcher, and restart the main conversation. Returns the new Pi status.",
    runs: 'host',
    args: Type.Object({ command: words(500), replace: Type.Optional(words(4096)) }, { additionalProperties: false }),
    outside: true,
    privateWindow: true,
  },
  'setup.install-node': {
    description:
      "Install a Node of Hobkin's own, for a Mac without npm: the official build of the Node the host runs on, for this Mac's chip, checked against nodejs.org's checksums and unpacked into client/node in Hobkin's home, then put on the host's PATH. It needs no admin password and changes nothing else on the Mac. Answers with Pi as it is after.",
    runs: 'host',
    args: nothing,
    outside: true,
  },
  'setup.hex-status': {
    description: 'Check local Hex dictation files without downloading anything.',
    runs: 'host',
    args: nothing,
    privateWindow: true,
  },
  'setup.install-hex': {
    description: 'Start or retry the optional Hex download when the user presses Install in setup or Settings.',
    runs: 'host',
    args: nothing,
    outside: true,
    privateWindow: true,
  },
  // The first-run setup runs it by default (050-tla-proofs), so it is the window's alone.
  'setup.install-proof-tools': {
    description:
      "Set up the TLA+ tools proof checks run on, as `hobkin proof setup` does: on a Mac without Java 11 or newer, the pinned Java runtime into tools/java in Hobkin's home, then the pinned TLC into tools/tla and, on an Apple-silicon Mac, the pinned TLAPS proof system into tools/tlaps, each kept only when its pinned checksum matches. What is there already is kept. Answers with whether the tools are ready and Hobkin's one line. A failed setup is an answer, not an error.",
    runs: 'host',
    args: nothing,
    outside: true,
  },
  // Settings' Usage events switch: Hobkin's own upload setting, on the real home (020-settings, 025-onboarding).
  'usage.read': {
    description: "Read whether Hobkin sends its usage counts from this home now, and whether this host keeps that setting, which only a live host on the real home does. It only reads.",
    runs: 'host',
    args: nothing,
  },
  'usage.apply': {
    description:
      "Turn Hobkin's usage upload on or off, as `hobkin telemetry upload on` and `off` do: on is the user's yes and the next pass enrolls with Hobkin's server; off also forgets what waited. Only a live host on the real home changes it. Answers with the setting as it is after.",
    runs: 'host',
    args: Type.Object({ upload: Type.Boolean() }, { additionalProperties: false }),
    outside: true,
  },
  // The setup's question about usage counts: nothing goes until the user says yes (025-onboarding).
  'setup.telemetry': {
    description:
      "Keep the user's answer to the setup's question about usage counts. Yes lets Hobkin send them to Hobkin's server: fixed words and counts, never a message, a name or a path. No keeps them on this Mac. A live host on the real home saves it as Hobkin's own setting; any other host only keeps the answer with the setup's. Answers with whether usage counts go from this home now.",
    runs: 'host',
    args: Type.Object({ upload: Type.Boolean() }, { additionalProperties: false }),
    outside: true,
  },
  // The setup's review installs and signs in for the user, so no one needs Terminal (025-onboarding).
  'setup.install-program': {
    description:
      "Install one program Hobkin's features use, by its name, on the user's press: `git` opens Apple's own installer for its command line tools (not Xcode), which finishes in its own window; `gh` downloads GitHub's official macOS build for this Mac's chip, checks it against its release's checksums and unpacks it into client/gh in Hobkin's home; `claude` runs Anthropic's own Claude Code installer; `qmd` installs qmd with npm. Answers with whether it finished.",
    runs: 'host',
    args: Type.Object({ name: oneOf(SETUP_PROGRAMS) }, { additionalProperties: false }),
    outside: true,
  },
  'setup.sign-in-program': {
    description:
      "Start a program's own web sign-in on the user's press: `gh auth login --web`, or `claude auth login`. Answers once the program says what to do: the page to open in the browser, gh's one-time code to enter there, and whether the page may give a code to paste back. The program keeps what it gets, as it does in Terminal.",
    runs: 'host',
    args: Type.Object({ name: oneOf(SIGN_IN_PROGRAMS) }, { additionalProperties: false }),
    outside: true,
    privateWindow: true,
  },
  'setup.sign-in-program-code': {
    description: "Pass the code the user pasted from the sign-in page to the program's sign-in under way, which reads it as it would from Terminal.",
    runs: 'host',
    args: Type.Object({ name: oneOf(SIGN_IN_PROGRAMS), attempt: words(64), code: words(SIGN_IN_CODE_MAX) }, { additionalProperties: false }),
    outside: true,
    privateWindow: true,
  },
  'setup.sign-in-program-wait': {
    description: "Wait until a program's sign-in under way ends, and answer whether it signed in, with its last words when not. With none under way it answers at once.",
    runs: 'host',
    args: Type.Object({ name: oneOf(SIGN_IN_PROGRAMS), attempt: words(64) }, { additionalProperties: false }),
    outside: true,
    privateWindow: true,
  },
  'setup.sign-in-program-cancel': {
    description: 'Stop only the program sign-in shown to this window.',
    runs: 'host',
    args: Type.Object({ name: oneOf(SIGN_IN_PROGRAMS), attempt: words(64) }, { additionalProperties: false }),
    outside: true,
    privateWindow: true,
  },
  'integrations.setRunning': {
    description: 'Pause or resume an installed folder integration in this home. Its files stay in place. This does not change any MCP server.',
    runs: 'host',
    args: Type.Object({ id: Type.String({ pattern: INTEGRATION_ID.source }), running: Type.Boolean() }, { additionalProperties: false }),
  },
  'integrations.refresh': {
    description:
      "Read Pi's MCP configuration again and connect to each server that is on, the way `pi mcp list` does, to report its state, its tools and Pi's message when it fails. It only reads, and closes every connection it opened. A look already under way answers this one too.",
    runs: 'host',
    args: nothing,
  },
  'integrations.turn-off': {
    description: "Turn an MCP server off: Pi's configuration keeps its entry with enabled set to false, and Pi stops connecting to it. Nothing else in the file changes.",
    runs: 'host',
    args: mcpServer,
    outside: true,
  },
  'integrations.turn-on': {
    description: "Turn an MCP server back on: the enabled key leaves its entry in Pi's configuration, and Pi connects to it again. Nothing else in the file changes.",
    runs: 'host',
    args: mcpServer,
    outside: true,
  },
  'integrations.remove': {
    description: "Remove an MCP server from Pi's configuration: its entry is deleted, and nothing else in the file changes.",
    runs: 'host',
    args: mcpServer,
    outside: true,
  },
  // Skills and Pi extensions change Pi's settings only on the user's word, through the code `pi config` runs (039-skills-and-extensions).
  'skills.refresh': {
    description: "Read every skill Pi has again, as `pi config` lists them: each with Pi's name and description for it, where Pi found it, and whether it is on. It only reads, and installs nothing.",
    runs: 'host',
    args: nothing,
  },
  'skills.read': {
    description: "Read one of Pi's skills in full, by its path: its description and the rest of its file. Only a file on Pi's list of skills is read.",
    runs: 'host',
    args: piResource,
  },
  'skills.turn-off': {
    description: "Turn a skill off in Pi's settings, as `pi config` does: Pi stops loading it from its next start or reload. The skill's file stays as it is.",
    runs: 'host',
    args: skillToggle,
    outside: true,
  },
  'skills.turn-on': {
    description: "Turn a skill back on in Pi's settings, as `pi config` does. Pi loads it again from its next start or reload.",
    runs: 'host',
    args: skillToggle,
    outside: true,
  },
  'extensions.refresh': {
    description: "Read Pi's packages and extensions again, as `pi config` lists them: each package with its version and its extensions, and the extensions in Pi's own folder, its settings and Pi itself, each with whether it is on. It only reads, and installs nothing.",
    runs: 'host',
    args: nothing,
  },
  'extensions.check-updates': {
    description: "Ask Pi whether its packages have updates, with the check behind Pi's startup notice: `npm view` for an npm package and `git ls-remote` for a git one. It only reads: nothing is installed or fetched.",
    runs: 'host',
    args: nothing,
  },
  'extensions.turn-off': {
    description: "Turn an extension off in Pi's settings, as `pi config` does, by its path: Pi stops loading it from its next start or reload. Its files stay as they are.",
    runs: 'host',
    args: extensionToggle,
    outside: true,
  },
  'extensions.turn-on': {
    description: "Turn an extension back on in Pi's settings, as `pi config` does. Pi loads it again from its next start or reload.",
    runs: 'host',
    args: extensionToggle,
    outside: true,
  },
  'system.open': {
    description: 'Open a web, mail or Slack address (http, https, mailto or slack) in the Mac\'s default app for it, such as a link clicked in the chat. A slack address opens the Slack app.',
    runs: 'host',
    args: Type.Object({ url: Type.String({ pattern: '^(https?://|mailto:|slack://)\\S', maxLength: 4096 }) }, { additionalProperties: false }),
  },
  'canvas.show': {
    description:
      "Open the canvas, the right side of the user's window, on a web page, so the user can see work happening for real, such as a local app under test. Only when the user asks for it. `url` is an http or https address. `title` names the page.",
    runs: 'host',
    args: Type.Object(
      { url: Type.String({ pattern: '^https?://\\S', maxLength: 4096 }), title: Type.Optional(words(120)), hobkin: Type.Optional(canvasOwner) },
      { additionalProperties: false },
    ),
    hobkin: true,
  },
  'canvas.close': {
    description: "Close the canvas. `hobkin` names an agent's canvas; left out, the main one.",
    runs: 'host',
    args: Type.Object({ hobkin: Type.Optional(canvasOwner) }, { additionalProperties: false }),
    hobkin: true,
  },
  'canvas.draw': {
    description:
      "Draw on the canvas: `html` is one whole HTML document that stands by itself, such as a diagram, a whiteboard or a mock-up, and it replaces the drawing that was there. Only when the user asks for a drawing; never on your own. The user sees it change in place, so keep each element's `id` from one drawing to the next. The canvas opens on it. `title` names it. `hobkin` names an agent's canvas; left out, the main one.",
    runs: 'host',
    args: Type.Object(
      { html: Type.String({ minLength: 1, maxLength: DRAWING_MAX_BYTES }), title: Type.Optional(words(120)), hobkin: Type.Optional(canvasOwner) },
      { additionalProperties: false },
    ),
    hobkin: true,
  },
  'canvas.read': {
    description:
      "What a canvas shows now: open or closed, a page or a drawing, its title, and the file that holds its drawing, to read before changing it. `hobkin` names an agent's canvas; left out, the main one.",
    runs: 'host',
    args: Type.Object({ hobkin: Type.Optional(canvasOwner) }, { additionalProperties: false }),
    hobkin: true,
  },
  'canvas.save': {
    description:
      "Save the canvas's drawing as an HTML file: at `path` (absolute or under ~), or in Downloads under a name made from the title. It never replaces a file. Answers with where it went.",
    runs: 'host',
    args: Type.Object({ path: Type.Optional(words(1024)), hobkin: Type.Optional(canvasOwner) }, { additionalProperties: false }),
    hobkin: true,
  },
  // Durable Hobkins (`034-durable-hobkins`): the Hobkins the user starts with Command+N and drives themselves. Starting
  // and talking are the window's, since they spend the user's subscriptions. Hobkin may read, list and message them, and
  // its message is always its own, never the user's. It ends one, or changes its model or thinking level, only when the
  // user asks it to.
  'hobkin.prepareAutoresearch': {
    description: 'Read the exact local Autoresearch launch checkout, without starting anything.',
    runs: 'host',
    args: Type.Object({ project: Type.Optional(Type.String({ pattern: PROJECT_SLUG.source })) }, { additionalProperties: false }),
  },
  'hobkin.start': {
    description:
      'Start a durable Hobkin: a Hobkin the user talks to directly, which keeps its conversation until the user ends it. `cwd` is the folder it works in, and `engine` what it runs on: a tier, Claude Code with nothing asked (with a model and a thinking level of its own), or a model Pi can reach with a thinking level. `text` is its first message: with none it starts waiting, and its first turn is the first message sent to it. `mode` `autoresearch` uses Pi: a new Home chat discusses the goal; the experiment starts in its approved project.',
    runs: 'host',
    args: Type.Object(
      {
        cwd: words(1024),
        engine: hobkinEngine,
        machine: Type.Optional(poolTarget),
        subagentMachine: Type.Optional(poolTarget),
        workspace: Type.Optional(Type.Object({
          name: Type.String({ pattern: '^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$' }), source: oneOf(['empty', 'project'] as const), testing: Type.Boolean(),
        }, { additionalProperties: false })),
        selectedTier: Type.Optional(Type.Union([tierName, Type.Null()])),
        text: Type.Optional(words(HOBKIN_MESSAGE_MAX)),
        title: Type.Optional(words(HOBKIN_TITLE_MAX)),
        mode: Type.Optional(oneOf(HOBKIN_MODES)),
        // An older host must refuse a folderless Autoresearch chat, not send its first words to the loop.
        discussGoal: Type.Optional(Type.Literal(true)),
        autoresearchProject: Type.Optional(Type.Object({ project: Type.String({ pattern: PROJECT_SLUG.source }), pin: Type.String({ pattern: "^[a-f0-9]{64}$" }) }, { additionalProperties: false })),
      },
      { additionalProperties: false },
    ),
    rule: ({ cwd, engine, selectedTier, mode, machine, subagentMachine, workspace, discussGoal, autoresearchProject, text }) => {
      if (autoresearchProject && (mode !== 'autoresearch' || cwd === '~' || (engine as { kind: string }).kind !== 'tier')) return 'The prepared project requires local Pi Autoresearch on a tier.'
      if (autoresearchProject && (typeof text !== 'string' || !text.trim() || text.trimStart().startsWith('/') || text.length > PROJECT_TASK_MAX || /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(text))) return 'The prepared project requires a bounded ordinary goal.'
      if (discussGoal && (cwd !== '~' || mode !== 'autoresearch')) return 'discussGoal is only for an Autoresearch chat starting in Home'
      const { kind } = engine as { kind: string }
      if (workspace && !machine) return 'a worker workspace requires an external chat destination'
      if ((workspace as PoolWorkspace | undefined)?.source === 'empty' && cwd !== '~') return 'an empty worker workspace takes no Mac folder'
      if ((workspace as PoolWorkspace | undefined)?.source === 'project' && !(cwd as string).startsWith('/')) return 'a seeded worker workspace requires a full checkout path'
      if (machine && kind === 'antigravity') {
        // A native Mac (`native-mac-v1`) runs the whole chat on its own Antigravity. The host checks that this machine is one.
        if (subagentMachine || workspace || mode || selectedTier !== undefined) return 'a native Mac chat takes no workspace, subagent worker, mode or selected tier'
        if (!isNativeMacEngine(engine as { kind: string; model?: unknown })) return 'a native Mac chat requires an explicit Gemini model'
        return cwd === '~' || (cwd as string).startsWith('/') ? null : 'choose Home or a full project folder path for a native Mac chat'
      }
      if ((machine || subagentMachine) && (kind === 'claude' || kind === 'antigravity' || mode)) return 'external compute requires an ordinary Pi chat'
      if (machine && subagentMachine) return 'external subagents require a parent chat on This Mac'
      if (mode !== undefined && (kind === 'claude' || kind === 'antigravity')) return 'autoresearch runs on Pi, so its engine is a tier or a Pi model'
      if (selectedTier === undefined) return null
      return (selectedTier === null ? kind === 'pi' : kind === 'claude' || kind === 'antigravity')
        ? null
        : 'selectedTier must name a Claude- or Antigravity-backed tier or be null for a custom Pi model'
    },
  },
  'hobkin.prepareExperiment': {
    description: 'Validate a native local Home Autoresearch form without starting it.',
    runs: 'host',
    args: Type.Object({
      id: hobkinId, fromRun: words(200), project: Type.String({ pattern: PROJECT_SLUG.source }), task: words(PROJECT_TASK_MAX),
      worktree: Type.Optional(Type.String({ minLength: 2, maxLength: 4096, pattern: '^/' })),
    }, { additionalProperties: false }),
    rule: ({ task }) => (task as string).trimStart().startsWith('/') || /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(task as string) ? 'The approved task must be bounded, ordinary text.' : null,
  },
  'hobkin.startExperiment': {
    description: 'Approve a local Home Autoresearch goal and registered project from the native window.',
    runs: 'host',
    args: Type.Object({
      id: hobkinId, fromRun: words(200), project: Type.String({ pattern: PROJECT_SLUG.source }), task: words(PROJECT_TASK_MAX),
      worktree: Type.Optional(Type.String({ minLength: 2, maxLength: 4096, pattern: '^/' })),
      checkoutPin: Type.Optional(Type.String({ pattern: '^[a-f0-9]{64}$' })),
    }, { additionalProperties: false }),
    rule: ({ task }) => (task as string).trimStart().startsWith('/') || /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(task as string) ? 'The approved task must be bounded, ordinary text.' : null,
  },
  'hobkin.handoffAntigravity': {
    description: 'Hand a waiting local Pi durable Hobkin off to Antigravity CLI after Pi hits Google AI Ultra’s third-party app allowance, continuing the failed turn on Antigravity.',
    runs: 'host',
    args: Type.Object({
      id: hobkinId,
      fromRun: words(200),
      model: Type.Optional(antigravityModel),
      effort: Type.Optional(oneOf(HOBKIN_ANTIGRAVITY_EFFORTS)),
    }, { additionalProperties: false }),
  },
  'hobkin.subagent': {
    description: "Message a running subagent, interrupt its tool or stop it in this custom agent window.",
    runs: 'host',
    args: Type.Object({ id: hobkinId, run: words(200), name: words(120), lifecycle: words(120),
      action: oneOf(['message', 'interrupt', 'stop'] as const), text: Type.Optional(words(8000)) }, { additionalProperties: false }),
    rule: ({ action, text }) => (action === 'message') === (text !== undefined) ? null : 'Only message takes text.',
  },
  'hobkin.say': {
    description:
      "Send the user's words to a durable Hobkin, with the images attached for it (`conversation.attach` with `agent` as `hobkin:<id>`), by id. While it waits they start its next turn; while it works they reach the turn in flight as `queue` says: `steer` it (the default), wait as a `follow-up` until it would end, or `interrupt` it and start at once, with `unsent` for what it never read.",
    runs: 'host',
    args: Type.Object(
      {
        id: hobkinId,
        expectedWorker: Type.Optional(poolTarget),
        text: Type.Optional(words(HOBKIN_MESSAGE_MAX)),
        images: Type.Optional(Type.Array(words(64), { maxItems: 16 })),
        screenCaptures: Type.Optional(Type.Array(Type.String({ pattern: SCREEN_CAPTURE_ID_PATTERN }), { maxItems: SCREEN_CAPTURE_MAX_PER_MESSAGE })),
        noteId: Type.Optional(Type.String({ maxLength: 36, pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' })),
        sentAt,
        queue: talkQueue,
      },
      { additionalProperties: false },
    ),
    rule: ({ text, images, screenCaptures }) =>
      text !== undefined || (Array.isArray(images) && images.length > 0) || (Array.isArray(screenCaptures) && screenCaptures.length > 0)
        ? null
        : 'need words in "text", an image, or a screen capture',
  },
  'hobkin.dequeue': {
    description: "Take back what waits for a working durable Hobkin's turn, as the user typed it, for its message box. The turn goes on. Pi does this on Alt+Up.",
    runs: 'host',
    args: Type.Object({ id: hobkinId }, { additionalProperties: false }),
  },
  'hobkin.reopen': {
    description: 'Open a durable conversation from History for further messages. Starts no turn.',
    runs: 'host',
    args: Type.Object({ id: hobkinId }, { additionalProperties: false }),
  },
  'hobkin.end': {
    description: 'End a durable Hobkin: its turn in flight stops and it leaves the lists. Its conversation file stays on disk. Hobkin ends one only when the user asks it to.',
    runs: 'host',
    args: Type.Object({ id: hobkinId }, { additionalProperties: false }),
    hobkin: true,
  },
  'hobkin.rename': {
    description: 'Give a durable Hobkin another name.',
    runs: 'host',
    args: Type.Object({ id: hobkinId, title: words(HOBKIN_TITLE_MAX) }, { additionalProperties: false }),
  },
  'hobkin.seen': {
    description: 'Say the user has looked at a durable Hobkin that is waiting, so the window stops marking it unseen.',
    runs: 'host',
    args: Type.Object({ id: hobkinId }, { additionalProperties: false }),
  },
  'hobkin.shown': {
    description: "Say a durable Hobkin's page is on screen, so one that waits on Pi has its process ready before the user's next message. Only the window says it.",
    runs: 'host',
    args: Type.Object({ id: hobkinId }, { additionalProperties: false }),
  },
  'hobkin.change': {
    description:
      "Change the model or thinking level a durable Hobkin works on, from the window's message box (/model, /effort). `model` is a full provider/model or a short name that only one model Pi can use matches; a Hobkin on Claude Code takes one of Claude Code's own (default, opus, sonnet, haiku, fable, also as claude-code/opus) and its levels low to max. The turn in flight takes it from its next step, and every later turn keeps it. Refused for one that ended. Hobkin changes one only when the user asks it to.",
    runs: 'host',
    args: Type.Object({ id: hobkinId, model: Type.Optional(words(200)), effort: Type.Optional(oneOf(CHAT_EFFORTS)) }, { additionalProperties: false }),
    rule: ({ model, effort }) => (model !== undefined || effort !== undefined ? null : 'need a model or a thinking level to change'),
    hobkin: true,
  },
  'hobkin.read': {
    description: "Read a durable Hobkin's conversation: what it is, and each turn with what was asked, who asked it (`from`) and what it answered, oldest first.",
    runs: 'host',
    args: Type.Object({ id: hobkinId }, { additionalProperties: false }),
    hobkin: true,
  },
  'hobkin.brief': {
    description: "Read or generate a cached two-line brief of what happened most recently in a durable Hobkin, on the fast tier without touching its session.",
    runs: 'host',
    args: Type.Object({ id: hobkinId, again: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
    hobkin: true,
  },
  'hobkin.image': {
    description: 'Read one original user image from a durable chat row, not from another conversation.',
    runs: 'host',
    args: Type.Object({ id: hobkinId, run: words(256), row: words(256), ordinal: Type.Integer({ minimum: 0, maximum: 99 }) }, { additionalProperties: false }),
  },
  'autoresearch.read': {
    description:
      "Read the pi-autoresearch session in a durable Hobkin's folder, for its page's dashboard: the folder pi-autoresearch works in, whether its loop is on, paused or off, its playbook and its log. Null when the folder has no session, and for a Hobkin on Claude Code.",
    runs: 'host',
    args: Type.Object({ id: hobkinId, scope: Type.Optional(words(8192)) }, { additionalProperties: false }),
  },
  'hobkin.list': {
    description: 'List the durable Hobkins you can message, newest first, each with its id, title and whether it works or waits.',
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  'hobkin.tell': {
    description:
      'Message a durable Hobkin as the main Hobkin, never as the user. While it waits the words start its next turn, shown there as from you; while it works they reach the turn in flight when its runner supports mid-turn messages, or wait and start the turn after it. A message needs no answer, and its answer, if it sends one, comes to you as a message. You can contact several Hobkins and follow up. Stop an exchange if a duplicate or loop is refused; other recipients are independent.',
    runs: 'host',
    args: Type.Object({ id: hobkinId, text: words(HOBKIN_TELL_MAX) }, { additionalProperties: false }),
    hobkin: true,
  },
  // What cannot wait until the user is back at the Mac (104-phone-notifications).
  'phone.tell': {
    description:
      "Send the user one notification on their iPhone, which opens this conversation. Only when you cannot go on without them and it is urgent, when something is going wrong that they would want to stop now, or when they asked to be told there. Never for finished work, progress, a report or a question that can wait, and never for what a routine found unless the user lets that routine interrupt them. Say what happened and what you need from them in at most 300 characters. Hobkin sends it only while they are away from this Mac, and answers with what became of it. Say the same in your reply.",
    runs: 'host',
    args: Type.Object({ text: words(PHONE_WORDS_MAX) }, { additionalProperties: false }),
    hobkin: true,
  },
  // Driving the window for the user: move it to a screen, open the spotlight, step back, or put words in the
  // composer. The host holds the latest as a one-shot instruction and tells the window, which does the move
  // (`shared/protocol/nudge.ts`). None of them send a message or take an action on the user's behalf.
  'view.open': {
    description:
      'Move the window to a screen, as clicking its place in the menu does: home, reports, routines, actions, reviews (Change Review), work, settings or integrations, or a screen an integration adds. It only shows the screen; it takes no action on it.',
    runs: 'host',
    args: Type.Object({ screen: words(64) }, { additionalProperties: false }),
    rule: ({ screen }) => (isScreen(String(screen)) ? null : `screen must be a screen the app has, such as ${NUDGE_SCREENS.join(', ')}`),
    hobkin: true,
  },
  'view.spotlight': {
    description: 'Open the spotlight over the window, the Command+K search the user types into to jump anywhere. It opens it and nothing more.',
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  'view.back': {
    description: 'Step the window back to the place it was before this one, as Command+Left does. Does nothing when there is nowhere back.',
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  'conversation.draft': {
    description:
      'Put words in the message composer without sending them, so the user can read, edit and send. It replaces whatever is being written. It never sends: sending stays the user\'s.',
    runs: 'host',
    args: Type.Object({ text: words(65536) }, { additionalProperties: false }),
    hobkin: true,
  },
  'appearance.customize': {
    description: 'Start one Settings-only custom theme operation.',
    runs: 'host',
    args: Type.Object(
      { request: words(4000) },
      { additionalProperties: false },
    ),
  },
  'appearance.status': {
    description: 'Read the latest retained theme operation, or an exact operation ID.',
    runs: 'host',
    args: Type.Object(
      { id: Type.Optional(words(64)) },
      { additionalProperties: false },
    ),
  },
  'appearance.set': {
    description:
      "Set the app's theme. `palette` is five colors, each #rrggbb: `background`, `surface` (cards), `text`, `muted` (secondary text), `accent`. Text and muted text must read on the background and on cards (4.5 to 1), or it is refused with the ratio so you can retry. `style` sets the rest of the look: fonts, text size and case, corners, line width and style, buttons, shadows and glow, scanlines, a backdrop gradient, pattern or image, colors that move, art drawn by the theme's own JavaScript, and CSS for named parts; read appearance.guide before using it. `name` names the theme, and `asked` carries the user's own words for it, such as what follows \"Build a theme:\". Every theme is kept, so the user can go back to it later (appearance.themes). Use it when the user asked for a theme, such as a Matrix one or an old terminal.",
    runs: 'host',
    args: Type.Object(
      {
        palette: Type.Object({
          background: Type.String({ pattern: '^#[0-9a-fA-F]{6}$' }),
          surface: Type.String({ pattern: '^#[0-9a-fA-F]{6}$' }),
          text: Type.String({ pattern: '^#[0-9a-fA-F]{6}$' }),
          muted: Type.String({ pattern: '^#[0-9a-fA-F]{6}$' }),
          accent: Type.String({ pattern: '^#[0-9a-fA-F]{6}$' }),
        }, { additionalProperties: false }),
        name: Type.Optional(words(KEPT_NAME_MAX)),
        asked: Type.Optional(words(KEPT_ASKED_MAX)),
        style: Type.Optional(THEME_STYLE),
      },
      { additionalProperties: false },
    ),
    rule: ({ palette, style }) =>
      paletteProblems(palette).join(' ') || (style === undefined ? null : themeStyleSemanticProblems(style as ThemeStyle, palette as Palette).join(' ') || null),
    hobkin: true,
  },
  'appearance.image': {
    description:
      "Keep an image for a theme's backdrop: a PNG, JPEG, GIF, WebP or AVIF file of at most 8 MB that the user gave, by its `path` (a full path or one starting with ~/). It answers the image's `id`; put it in appearance.set's style as backdrop.image. Nothing is fetched from the web here: for an image from a link, download it to a file first. The window veils the image in the background color until text reads over every part of it.",
    runs: 'host',
    args: Type.Object({ path: Type.String({ pattern: '^(/|~/)', maxLength: 4096 }) }, { additionalProperties: false }),
    hobkin: true,
  },
  'appearance.image-data': {
    description: "Read a kept theme image's bytes as base64, for the window to draw the theme's backdrop.",
    runs: 'host',
    args: Type.Object({ id: Type.String({ pattern: THEME_IMAGE_ID }) }, { additionalProperties: false }),
  },
  'appearance.scene': {
    description:
      "Keep a theme's own JavaScript, which draws moving art behind the window: a file of at most 64 KB by its `path` (a full path or one starting with ~/). It answers the code's `id`; put it in appearance.set's style as scene.code. Read appearance.guide first for what the code is given and what it cannot do, and appearance.scene-state afterwards for whether it draws.",
    runs: 'host',
    args: Type.Object({ path: Type.String({ pattern: '^(/|~/)', maxLength: 4096 }) }, { additionalProperties: false }),
    hobkin: true,
  },
  'appearance.scene-code': {
    description: `Read a theme scene's code by its \`id\`, such as to learn from it or change it: style.scene.code of a kept theme, or the app's own northern lights, \`${NORTHERN_LIGHTS_SCENE}\`.`,
    runs: 'host',
    args: Type.Object({ id: Type.String({ pattern: THEME_IMAGE_ID }) }, { additionalProperties: false }),
    hobkin: true,
  },
  'appearance.scene-report': {
    description: 'The window says what became of the scene it shows: it draws, or why it stopped.',
    runs: 'host',
    args: Type.Object({ id: Type.String({ pattern: THEME_IMAGE_ID }), drawing: Type.Boolean(), words: Type.Optional(words(300)) }, { additionalProperties: false }),
  },
  'appearance.scene-state': {
    description: "What became of the scene of the theme on now: `state` is waiting, drawing or stopped, and `words` says why it stopped, with the line of its code. Null when the theme has no scene. Read it a few seconds after setting a theme with one.",
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  'appearance.guide': {
    description:
      'How to build a theme: every setting appearance.set takes in `style` with its range, the parts and properties its CSS may name, colors that move, code of its own, what keeps text readable, and a worked terminal theme. Read it before building a theme with more than colors.',
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  'appearance.photo': {
    description: 'Select the locally bundled Milky Way photo for the active custom theme (`id`: "milky-way"), or disable its photo (`id`: null). No URLs, files or downloads are accepted. Built-in themes never show this photo.',
    runs: 'host',
    args: Type.Object(
      { id: Type.Union([Type.Literal('milky-way'), Type.Null()]) },
      { additionalProperties: false },
    ),
    hobkin: true,
  },
  'appearance.use': {
    description:
      "Put the app on one of its own themes. `theme` is `system` (the default: follows the Mac, light by day and dark at night, and the way back from any custom theme), `light`, `dark`, or `northern-lights` (dark, with lights waving along the top and colors that go with them). Use it when the user asks to go back to the default theme, to use dark mode or light mode, for the northern lights, or to stop using a custom theme. It changes the window at once.",
    runs: 'host',
    args: Type.Object(
      { theme: oneOf(BUILT_IN_THEMES), expected: Type.Optional(Type.String({ pattern: THEME_SNAPSHOT_PATTERN })) },
      { additionalProperties: false },
    ),
    hobkin: true,
  },
  'appearance.themes': {
    description:
      "List the custom themes the app keeps, newest first, up to 12: each one's `id`, `name`, the user's own words (`asked`), its colors, and `at`, when it was made. `worn` is the one shown last, and `showing` says whether it is on now. Use it before appearance.pick when the user asks for an earlier theme, such as the one from yesterday or the one before this.",
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  'appearance.pick': {
    description:
      'Put a kept custom theme back on by its `id` from appearance.themes, with its name and photo. It changes the window at once and stays on after a restart, until another theme is chosen.',
    runs: 'host',
    args: Type.Object({ id: Type.String({ pattern: KEPT_ID_PATTERN }), expected: Type.Optional(Type.String({ pattern: THEME_SNAPSHOT_PATTERN })) }, { additionalProperties: false }),
    hobkin: true,
  },
  'appearance.rename': {
    description: 'Rename a kept custom theme by its `id`. Renaming the one on now changes the title Settings shows.',
    runs: 'host',
    args: Type.Object({ id: Type.String({ pattern: KEPT_ID_PATTERN }), name: words(KEPT_NAME_MAX), expected: Type.Optional(Type.String({ pattern: THEME_SNAPSHOT_PATTERN })) }, { additionalProperties: false }),
    hobkin: true,
  },
  'appearance.remove': {
    description: 'Remove a kept custom theme by its `id`. The theme on now cannot be removed: put another one on first.',
    runs: 'host',
    args: Type.Object({ id: Type.String({ pattern: KEPT_ID_PATTERN }), expected: Type.Optional(Type.String({ pattern: THEME_SNAPSHOT_PATTERN })) }, { additionalProperties: false }),
    hobkin: true,
  },
  'work.local-test': {
    description: 'Read an optional local test walkthrough location and revision comparison from the configured project checkout. No network or project scripts run.',
    runs: 'host',
    args: Type.Object({ slug: projectSlug }, { additionalProperties: false }),
  },
  'file.read': {
    description: 'Read a file for the viewer: a text file up to 2 MB, or an image known by its bytes (PNG, JPEG, GIF, WebP, AVIF, BMP, ICO or SVG) up to 20 MB as a base64 data URL. A matching known image version returns unchanged instead of the bytes. A regular file only (links are followed). `path` is a full path or starts with ~/. Refused with a plain reason for anything else.',
    runs: 'host',
    args: Type.Object({
      path: Type.String({ pattern: '^(/|~/)', maxLength: 4096 }),
      known: Type.Optional(Type.String({ pattern: '^[a-f0-9]{64}$' })),
    }, { additionalProperties: false }),
  },
  'file.open': {
    description: 'Open a file in its default app, a PDF in Chrome with pdfInChrome, or an HTML file in the default web browser with htmlInBrowser. `path` is a full path or starts with ~/. A program or an app bundle never opens this way.',
    runs: 'host',
    args: Type.Object({ path: Type.String({ pattern: '^(/|~/)', maxLength: 4096 }), pdfInChrome: Type.Optional(Type.Boolean()), htmlInBrowser: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
  },
  'replies.dress': {
    description: "How an agent's finished reply, or the user's own message, shows as the integrations change it (_specs/093-reply-glosses): words of it and what draws in their place, or for the user's words a fix, with the words as written a hover away. `text` is its Markdown, `surface` where the user reads it, and `role` whose words they are, `assistant` unless given. Answers no glosses when no integration changes replies. The words themselves never change.",
    runs: 'host',
    args: Type.Object({ text: Type.String({ minLength: 1, maxLength: LONGEST_DRESSED }), surface: oneOf(REPLY_SURFACES), role: Type.Optional(oneOf(REPLY_ROLES)) }, { additionalProperties: false }),
  },
  'replies.say': {
    description: "A gloss's shown words as speech, from the integration that gave the gloss (`by`): audio as base64 WAV. Refused with that integration's reason when it cannot speak them.",
    runs: 'host',
    args: Type.Object({ by: Type.String({ pattern: INTEGRATION_ID.source }), text: Type.String({ minLength: 1, maxLength: LONGEST_GLOSS }), lang: Type.Optional(Type.String({ pattern: '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$' })) }, { additionalProperties: false }),
  },
  'replies.play': {
    description: "Play a gloss's shown words directly on this Mac from the integration that gave the gloss (`by`). Answers `{ played: false }` where native playback is unavailable so the window can play via `replies.say`.",
    runs: 'host',
    args: Type.Object({ by: Type.String({ pattern: INTEGRATION_ID.source }), text: Type.String({ minLength: 1, maxLength: LONGEST_GLOSS }), lang: Type.Optional(Type.String({ pattern: '^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,3}$' })) }, { additionalProperties: false }),
  },
  'replies.stop': {
    description: 'Stop any gloss speech playing natively on this Mac.',
    runs: 'host',
    args: Type.Object({}, { additionalProperties: false }),
  },
  'review.prepare': {
    description:
      "Start the review of a finished Hobkin change or a GitHub pull request, by its review id, or review it again. It runs in the background and answers at once with how it stands: follow it with review.status or review.list. A review already prepared for the change's commit is used as it is. To review again, pass `refresh: true`: the review is built once more at the change's commit, with its tests and its model pass. `changeReview: false` builds only the review's graph and the change's files, which asks no model, for the window's code view; an ask without it, later or while that graph is built, starts the change review. A pull request is only read, through gh.",
    runs: 'host',
    args: Type.Object({ id: reviewId, refresh: Type.Optional(Type.Boolean()), changeReview: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
    hobkin: true,
  },
  'review.again': {
    description: 'Request a fresh review of this exact review on the user’s word. Verifies the current commit, keeps the agent in the review queue and returns the review status, including any wait or confirmation needed, and a native Markdown link back.',
    runs: 'host',
    args: Type.Object({ id: reviewId, head: Type.Optional(reviewRevision) }, { additionalProperties: false }),
  },
  'review.open': {
    description: 'Return a native Markdown link to this exact review. It navigates only when the user clicks it and runs no review.',
    runs: 'host',
    args: Type.Object({ id: reviewId }, { additionalProperties: false }),
  },
  'review.status': {
    description: 'How the preparation of a review stands: ready to open, being prepared and what it is doing, or failed and why. `stale` says the change has moved on to a commit the ready review was not built for.',
    runs: 'host',
    args: Type.Object({ id: reviewId, exactHead: Type.Optional(Type.String({ pattern: '^[0-9a-f]{40}$' })) }, { additionalProperties: false }),
    hobkin: true,
  },
  'review.list': {
    description: 'Open pull requests asking for your review (requested), and every review the app knows, newest first: finished changes and pull requests, each with how its preparation stands, its change review when it has one (state, percent, what it is doing, its level once ready), and when it last changed.',
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  'review.stack': {
    description:
      "Make a change into a stack, by its review id: start one agent on the max tier in the change's repository, told to split the change into a few small changes that land in order, each a branch on the one below, in a git worktree of its own. It plans nothing here and pushes nothing. Answers with the agent's id (`hobkin`) and its first run. While that agent is still there a second ask starts nothing and answers with it, `already: true`. Refused for a change that has merged, and for a repository with no folder on this Mac. It spends a max run, so only the window sends it.",
    runs: 'host',
    args: Type.Object({ id: reviewId }, { additionalProperties: false }),
  },
  'review.refresh-code': {
    description:
      "Bring a change's code up to date, by its review id: start one agent in the change's repository, on the mid tier, told to merge the branch it merges into into the change's branch (never a rebase, never a forced push) in a git worktree of its own, settle every conflict, run the tests, and say what conflicted. It pushes only for Hobkin's own change with a pull request and for the user's own pull request, with a plain push; another author's pull request gets nothing pushed. Answers with the agent's id (`hobkin`) and its first run. While that agent is still there a second ask starts nothing and answers with it, `already: true`. Refused for a change that has merged, for a repository with no folder on this Mac, and for a change whose status `code` says it is not behind and not in conflict. It spends a run, so only the window sends it.",
    runs: 'host',
    args: Type.Object({ id: reviewId }, { additionalProperties: false }),
  },
  'review.discuss': {
    description:
      "Discuss a review with its own agent, by its review id: a durable Hobkin on the high tier, in the change's folder, that hears only this review. The first ask starts it with a brief of the change and how to read the review, then `text`. An ask after its agent ended reopens the same Hobkin, with its history, and tells it `text`; an ask while it is there tells it `text`, or only answers with it when there is none. Answers with the Hobkin, and whether this ask started it, reopened it, or sent `text`. Two asks at once start one agent. It spends high runs, so only the window sends it.",
    runs: 'host',
    args: Type.Object({ id: reviewId, text: Type.Optional(words(HOBKIN_MESSAGE_MAX)), recovery: Type.Optional(conflictRecovery) }, { additionalProperties: false }),
  },
  'review.discuss-end': {
    description:
      "End a review's own agent while it is there, as a verdict that ends the review for now does: its turn stops and it leaves the list of agents. Its conversation stays, and review.discuss reopens it. Answers whether there was one to end.",
    runs: 'host',
    args: Type.Object({ id: reviewId }, { additionalProperties: false }),
  },
  'review.description-brief': {
    description:
      "A pull request's description rewritten the Presidential Brief way for the user reading its review (086): what it does first, the facts that matter, and the steps to test and the boilerplate left out. Made on the mid tier the first time and kept in the home for this description only; `again` makes it anew. Nothing is posted anywhere.",
    runs: 'host',
    args: Type.Object({ id: reviewId, again: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
  },
  'review.description-image': {
    description:
      "One image a pull request's description shows, fetched by the host as the code host serves it to the user, and answered as a data address the window can draw (086). Only an image the description names is fetched.",
    runs: 'host',
    args: Type.Object({ id: reviewId, url: Type.String({ pattern: '^https?://', maxLength: 2048 }) }, { additionalProperties: false }),
  },
  'review.place-comment': {
    description:
      "Place a comment the user just kept on a review on the exact line it is about, with its words tidied: grammar, spelling and clarity fixed, its meaning, tone, code and names kept. On a pull request only on a line the code host's diff shows, so it posts there; on a finished change on a line of its parts. One call on the mid tier. Answers with the comment's new place and words, or null when it could not be placed: the comment then stays as written. Nothing is sent anywhere, so only the window sends it.",
    runs: 'host',
    args: Type.Object({ id: reviewId, note }, { additionalProperties: false }),
  },
  'review.people': {
    description: 'Who a prepared review’s pull request is from: its author, and who it is for when an agent opened it because they asked, each with a link to their profile when one is known. A finished change answers for the pull request it opened, and with null when it opened none.',
    runs: 'host',
    args: Type.Object({ id: reviewId }, { additionalProperties: false }),
  },
  'review.codeHosts': {
    description: 'The code hosts the home names besides GitHub, each by its short name and web address, so a pull request page on one opens as its review.',
    runs: 'host',
    args: nothing,
  },
  'review.stop': {
    description:
      "Stop a review that is waiting or running, by its review id: its tests are stopped where they are and nothing more of it runs. What was ready before stays. Several reviews can run at once, and each is stopped alone. Normally refused when that review is not running. For an explicit merge order, pass mergeHead to skip review work on that exact commit even if it has not started. This does not merge it.",
    runs: 'host',
    args: Type.Object({ id: reviewId, mergeHead: Type.Optional(Type.String({ pattern: '^[0-9a-f]{40}$' })) }, { additionalProperties: false }),
    hobkin: true,
  },
  'review.remove': {
    description:
      "Remove a review from the app, only ever on the user's word: every map built for it, its change review and the notes on it are deleted, and it leaves the list of reviews. This cannot be undone. It is refused while the review is being prepared. review.prepare builds it again from nothing.",
    runs: 'host',
    args: Type.Object({ id: reviewId }, { additionalProperties: false }),
    hobkin: true,
  },
  'review.map': {
    description:
      "A prepared review as a map: every node with what it does and what goes in and out, every wire with its kind, each test's path through the code, the story's steps by number, and the notes so far. No code. Read it first, then walk the review one node at a time.",
    runs: 'host',
    args: Type.Object({ id: reviewId }, { additionalProperties: false }),
    hobkin: true,
  },
  'review.code': {
    description: "The lines of one node of a prepared review, numbered, as the change left them and, where lines were removed, as they were.",
    runs: 'host',
    args: Type.Object({ id: reviewId, node: words(512) }, { additionalProperties: false }),
    hobkin: true,
  },
  'review.show': {
    description: "Moves the user's open review to a step, by its number from 1, or to a node, so they see what you are talking about. Name one.",
    runs: 'host',
    args: Type.Object({ id: reviewId, step: Type.Optional(Type.Integer({ minimum: 1, maximum: 999 })), node: Type.Optional(words(512)) }, { additionalProperties: false }),
    rule: ({ step, node }) => ((step === undefined) === (node === undefined) ? 'need "step" or "node", and only one' : null),
    hobkin: true,
  },
  'review.show-code': {
    description: "Opens a node's code in the user's review, as Enter does. Optionally select inclusive lines within a node anchor.",
    runs: 'host',
    args: Type.Object({ id: reviewId, node: words(512), side: Type.Optional(oneOf(['added', 'deleted'])), startLine: Type.Optional(Type.Integer({ minimum: 1 })), endLine: Type.Optional(Type.Integer({ minimum: 1 })) }, { additionalProperties: false }),
    rule: ({ side, startLine, endLine }) => {
      if (startLine == null && (side != null || endLine != null)) return 'need "startLine" when naming lines'
      if (startLine != null && endLine != null && endLine < startLine) return 'endLine must not precede startLine'
      return null
    },
    hobkin: true,
  },
  'review.note': {
    description:
      "Leaves a note on a review, signed as Hobkin: a comment, which goes with the fixes the user sends when the review is done, or a question for the user. It is about a node, a wire, or a step by its number. Nothing is sent anywhere.",
    runs: 'host',
    args: Type.Object(
      { id: reviewId, intent: oneOf(['comment', 'question']), text: words(4000), step: Type.Optional(Type.Integer({ minimum: 1, maximum: 999 })), node: Type.Optional(words(512)), wire: Type.Optional(words(512)) },
      { additionalProperties: false },
    ),
    rule: ({ node, wire }) => (node !== undefined && wire !== undefined ? 'need "node" or "wire", not both' : null),
    hobkin: true,
  },
  'review.get': {
    description: "A prepared review, with the reviewer's notes on it, sent and not. Refused while none is ready.",
    runs: 'host',
    args: Type.Object({ id: reviewId, exactHead: Type.Optional(Type.String({ pattern: '^[0-9a-f]{40}$' })) }, { additionalProperties: false }),
  },
  'review.file': {
    description: 'Both sides of one file of a prepared review: as it was, and as the change leaves it.',
    runs: 'host',
    args: Type.Object({ id: reviewId, fileId: words(1024), exactHead: Type.Optional(Type.String({ pattern: '^[0-9a-f]{40}$' })), snapshot: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })) }, { additionalProperties: false }),
    rule: ({ exactHead, snapshot }) => (exactHead === undefined) === (snapshot === undefined) ? null : 'A pinned file read requires both the full head and snapshot.',
  },
  'review.notes': {
    description: "Keep the reviewer's notes on a review in the home, with the note being written, so they come back after a restart. Nothing is sent anywhere.",
    runs: 'host',
    args: Type.Object({ id: reviewId, exactHead: commit, snapshot: words(128), layer: words(512), entries: Type.Array(noteEntry, { maxItems: 2000 }), draft: noteDraft }, { additionalProperties: false }),
  },
  'review.preview': {
    description:
      "Show exactly what a verdict on a review would do, and do nothing: for a pull request the review GitHub would get, with its line comments. For a finished change, `approve` opens its pull request, `approve-merge` lands only the reviewed commit; updating it requires a separate confirmation, fresh review and approval, and `request-changes` sends the notes to Hobkin's agent. `discard` is the no, the user's Remove: a pull request is closed on GitHub without merging it, and a finished change gets Hobkin's own no, with its pull request closed when one is open; a change Hobkin is done with only leaves the list. `discard-branch` (Remove and delete branch) is that no and then deletes the branch: a pull request's head branch on GitHub, only while it is at the commit shown, refused for a fork, a default or protected branch, or one other open pull requests use, or a finished change's own branch on this Mac and on GitHub with the worktree that holds it, refused while it runs or when the user's own folder has it checked out; the preview names the branch, where it goes and what is lost. `summary` is the user's words to go with it. `suggestionIds` names only the checked comments on this exact review; omit it to send none. `head` is the commit of the review on the user's screen: when the review the host holds is for another commit, the preview is refused. `exact`, as a review's own agent asks it, holds the verdict to `head` alone, a full commit: `approve-merge` then merges only that very commit, and is refused when the change or pull request moved since, has no review, needs a refresh first, or merges on a named host's comment. Answers with the `confirm` that review.verdict needs.",
    runs: 'host',
    args: Type.Object({ id: reviewId, verdict, suggestionIds, summary: Type.String({ maxLength: 20000 }), head: Type.Optional(commit), exact: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
  },
  'review.verdict': {
    description:
      "Give a verdict on a review, only ever on the user's word, once review.preview has shown them exactly what it does: a pull request gets one review on GitHub through gh, as the user. A finished change gets its pull request opened, or is merged or sent back through Hobkin's own work actions. A discard closes the pull request without merging it, and says Hobkin's own no to a finished change; `discard-branch` then deletes the branch the preview named, and a step that fails says what was already done. `confirm` is what the preview answered, `suggestionIds` must repeat the preview selection, and `head` the commit of the review on the user's screen. `exact` holds it to `head` alone, as in review.preview: a merge goes to its code host carrying that commit. A verdict that would now do anything else, or act on another commit, is refused.",
    runs: 'host',
    args: Type.Object({ id: reviewId, verdict, suggestionIds, summary: Type.String({ maxLength: 20000 }), confirm: Type.String({ pattern: '^[0-9a-f]{64}$' }), keepEditsOn: Type.Optional(words(256)), head: Type.Optional(commit), exact: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
    outside: true,
  },
  'work.mode': {
    description:
      "Turn work mode on or off with Hobkin's own switch. On starts nothing by itself: what runs is what the user starts, unless they chose auto-pick. The first time, `folder` says where to look for projects. Off lets running agents finish and starts nothing new.",
    runs: 'host',
    args: Type.Object({ on: Type.Boolean(), folder: Type.Optional(words(4096)) }, { additionalProperties: false }),
    hobkin: true,
  },
  'work.queue': {
    description:
      "Act on a row of Hobkin's queue, named by Hobkin's own name for it in `row` (such as `item:storefront:3fa9c1`): `run` puts it first, as Enter does in the terminal, and it starts as soon as Hobkin's limits allow. `now` starts it at once, as one extra worker when none is free and without waiting out the gap between starts, while a pause, the budget and any stop still hold it, and Hobkin says which. `skip` sends it to the end of the queue, and `back` puts a skipped row back in its place.",
    runs: 'host',
    args: Type.Object({ row: words(256), action: oneOf(['run', 'now', 'skip', 'back']) }, { additionalProperties: false }),
    hobkin: true,
  },
  // The whole queue, for the sheet that lists every row: the status the window gets keeps only Hobkin's first rows.
  'work.queue.all': {
    description:
      "Read every row of Hobkin's queue, in Hobkin's order with the skipped rows last, from Hobkin's own plan: the status keeps only its first fifty waiting rows. Answers with the rows and how many of them wait to start, the paused projects' rows included. It only reads.",
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  'work.project': {
    description:
      'Change one setting of a project work mode works on: `priority`, P0 to P3, sets how often it runs and its place in the queue, `prs` sets where its finished work goes: `off` keeps it on a local branch, `draft` opens a draft PR, `published` opens a PR, `issues` sets which of its open GitHub issues Hobkin files as work by itself, every 15 minutes: `off`, `labeled` (only those labeled hobkin) or `all`, and `paused` stops work mode on this project alone (`true`: its running agents finish and nothing new starts there) or starts it again (`false`).',
    runs: 'host',
    args: Type.Object(
      {
        slug: projectSlug,
        priority: Type.Optional(oneOf(GRADES)),
        prs: Type.Optional(oneOf(PR_MODES)),
        issues: Type.Optional(oneOf(ISSUE_PICKUPS)),
        paused: Type.Optional(Type.Boolean()),
      },
      { additionalProperties: false },
    ),
    rule: ({ priority, prs, issues, paused }) =>
      [priority, prs, issues, paused].filter((setting) => setting !== undefined).length === 1 ? null : 'need "priority", "prs", "issues" or "paused", and only one of them',
    hobkin: true,
  },
  'work.project.look': {
    description:
      "Read what is at a folder the user may add as a project, as New project does while they type: whether it is a folder, a file or nothing, whether it holds a git repository of its own, the name the project would get, the project work mode already has for that very folder and any other project under its name. `folder` is a typed path, with `~` for home. It only reads.",
    runs: 'host',
    args: Type.Object({ folder: words(4096) }, { additionalProperties: false }),
    hobkin: true,
  },
  'work.project.new': {
    description:
      "Add a project to work mode as the user's own add, at Hobkin's level for a project added by hand. `kind` is `code` (its work finishes on branches for the user's yes) or `goal` (worked in place toward the user's words, each step a commit). Every project has a git repository of its own: a folder with none gets one at the add, with one first commit and no remote. `wants` is what the user wants from it, written to the project's directions; a goal needs it. A folder work mode already has and another project by its name are refused in words. It starts nothing by itself.",
    runs: 'host',
    args: Type.Object({ folder: words(4096), kind: oneOf(PROJECT_KINDS), wants: Type.Optional(Type.String({ maxLength: 20000 })) }, { additionalProperties: false }),
    rule: ({ kind, wants }) => (kind === 'goal' && !(typeof wants === 'string' && wants.trim()) ? 'a goal needs "wants", the words it works toward' : null),
    hobkin: true,
  },
  // A project's goals from its page (080-project-goals). Hobkin's own agent does not run them.
  'work.goal.add': {
    description:
      "Add a goal to a project work mode has taken, in the user's words, and start the durable Hobkin that plans it with them in the project's folder. It answers with a plan and its questions, and files the goal's tasks as Work items once the user agrees. Answers with the goal's id and the Hobkin's.",
    runs: 'host',
    args: Type.Object({ slug: projectSlug, words: words(4000) }, { additionalProperties: false }),
  },
  'work.goal.change': {
    description:
      "Pause, resume or remove one of a project's goals: `paused` keeps its tasks in the queue and starts none, `active` lets them start again, and `removed` takes it off the page and drops its tasks that wait. A removed goal stays removed.",
    runs: 'host',
    args: Type.Object({ slug: projectSlug, goal: Type.String({ pattern: '^[0-9a-f]{6}$' }), state: oneOf(['active', 'paused', 'removed']) }, { additionalProperties: false }),
  },
  'work.guide.read': {
    description:
      "Read a code project's run guide, which Hobkin keeps in its own home and never in the project: the steps to run it end to end so the user can try a change, the project files it was written from, when it was written, its last run and how far that got, and whether a guide look waits or runs. A goal has none, and the answer says why.",
    runs: 'host',
    args: Type.Object({ slug: projectSlug }, { additionalProperties: false }),
    hobkin: true,
  },
  'work.guide.write': {
    description:
      "File a guide look on a code project, as Write the run guide and Check it again do: an agent reads the project's own docs and scripts, writes the run guide, follows it in a worktree of its own with services of its own, and records the run. It waits at the front of the project's queue and runs when work mode lets it. Hobkin refuses it for a goal, a project not taken and one it does not know, in its own words.",
    runs: 'host',
    args: Type.Object({ slug: projectSlug }, { additionalProperties: false }),
    hobkin: true,
  },
  'work.folder.pick': {
    description: "Show the Mac's own folder chooser and answer with the folder picked, or with none when it was closed. It shows a window on the user's screen, so only the window sends it.",
    runs: 'host',
    args: nothing,
  },
  'work.proposal': {
    description:
      "Answer a project Hobkin proposed, as y and n do in the terminal: `take` chooses it at the level Hobkin proposed, so its work joins the queue, and `skip` leaves it alone. A project left alone is taken again with `take`.",
    runs: 'host',
    args: Type.Object({ slug: projectSlug, answer: oneOf(['take', 'skip']) }, { additionalProperties: false }),
    hobkin: true,
  },
  'work.agents': {
    description: "Set how many work agents may run at once, from 1 to Hobkin's most of 100, as `hobkin work agents` sets it. Running agents finish as they are.",
    runs: 'host',
    args: Type.Object({ agents: Type.Integer({ minimum: 1, maximum: 100 }) }, { additionalProperties: false }),
    hobkin: true,
  },
  'work.tokens': {
    description: "Set the fresh tokens work mode may spend in a day, as `hobkin work tokens` sets it. When the day is used up, work mode starts nothing new until tomorrow. Running agents finish as they are.",
    runs: 'host',
    args: Type.Object({ tokens: Type.Integer({ minimum: 1 }) }, { additionalProperties: false }),
    hobkin: true,
  },
  // The user's workload (053-work-control-room): how much automated work runs, kept by Hobkin beside agents and tokens a day.
  'work.workload': {
    description:
      "Change any of the workload's settings, as Hobkin keeps them: `autoPick` (off: only what the user starts runs, and work on finished changes), `changesADay` (the most item runs that start in a local day, the user's picks among them, or null for no cap), `hours` (local times `from` and `to` as HH:MM, which may cross midnight, outside which nothing new starts by itself and running agents finish, or null for always), `shipFirst` and `shipFirstAt` (whether new work holds while that many finished changes wait for the user), `reviewOnFinish` (Hobkin scores each finished change by itself) and `reviewPulls` (which pull requests get a review by themselves: `none`, `mine`, `waiting` for the user's review, or `both`). Agents at once and tokens a day keep `work.agents` and `work.tokens`. Answers with every setting as it stands. Running agents finish as they are.",
    runs: 'host',
    args: Type.Object(
      {
        autoPick: Type.Optional(Type.Boolean()),
        changesADay: Type.Optional(Type.Union([Type.Integer({ minimum: 1 }), Type.Null()])),
        hours: Type.Optional(Type.Union([Type.Object({ from: clock, to: clock }, { additionalProperties: false }), Type.Null()])),
        shipFirst: Type.Optional(Type.Boolean()),
        shipFirstAt: Type.Optional(Type.Integer({ minimum: 1 })),
        reviewOnFinish: Type.Optional(Type.Boolean()),
        reviewPulls: Type.Optional(oneOf(REVIEW_PULLS)),
      },
      { additionalProperties: false },
    ),
    rule: (args) => {
      if (!Object.keys(args).length) return 'need at least one setting'
      const hours = args.hours as { from: string; to: string } | null | undefined
      return hours && hours.from === hours.to ? 'need hours that start and end at different times, or null for always' : null
    },
    hobkin: true,
  },
  // It spends more of today's tokens, so only the user's click in the window says yes.
  'work.allowance': {
    description:
      "Say yes to Hobkin's open request to raise today's token limit, named by the time it was made (`at`): today's amount is added again until midnight, and the hourly share rises with it. A request already answered, or a newer one, raises nothing.",
    runs: 'host',
    args: Type.Object({ at: Type.String({ pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(\\.\\d+)?Z$' }) }, { additionalProperties: false }),
  },
  // Work in numbers (053-work-control-room), folded from the records Hobkin and the host already keep, so it has history from the first read.
  'work.metrics': {
    description:
      "Read what work mode did on each local day of the last `days`, 30 unless asked and 180 at most, for all projects and for each: runs started, changes finished, merged by Hobkin by itself or on the user's yes, declined, sent back and approved the first time, review answers, proofs, questions, stops, tokens and regressions after a deploy, with how long changes waited for the user, how long they took from their first run to their merge and how long reviews took. What could not be read is named, and the rest still counts. It only reads.",
    runs: 'host',
    args: Type.Object({ days: Type.Optional(Type.Integer({ minimum: 1, maximum: METRICS_DAYS_MAX })) }, { additionalProperties: false }),
    hobkin: true,
  },
  // YOLO mode lets small, well-reviewed changes merge and deploy with no yes, so only the user's click in the window changes it (049-yolo-mode).
  'work.yolo': {
    description:
      "Turn YOLO mode on or off, or set the lowest general rate it accepts, from 6 to 10. Turning it on merges nothing: Hobkin first files one feature on each project it is on for to get it ready. On a ready project, a small change its review rated at or above that rate merges and deploys by itself. On one that is not ready yet, only the work Hobkin files to improve it merges, by the same rate and rules, and nothing deploys.",
    runs: 'host',
    args: Type.Object({ on: Type.Optional(Type.Boolean()), rate: Type.Optional(Type.Integer({ minimum: 6, maximum: 10 })) }, { additionalProperties: false }),
    rule: ({ on, rate }) => (on === undefined && rate === undefined ? 'need on or rate' : null),
    outside: true,
  },
  // It spends an agent's run, so only the user's click in the window starts it.
  'work.yolo.ready': {
    description:
      "Run one project's readiness for YOLO mode now, whether YOLO mode is on or off: Hobkin files its readiness work when it has none, opens it again for a fresh check once it landed or closed, and starts it at once, as Start now starts a queue row. Work whose branch still waits to merge is refused, and so is a project YOLO mode is off on. It merges and deploys nothing.",
    runs: 'host',
    args: Type.Object({ slug: projectSlug }, { additionalProperties: false }),
  },
  'work.yolo.read': {
    description: 'Read one project’s readiness from the current home owner. Runs no checks and changes nothing.',
    runs: 'host',
    args: Type.Object({ slug: projectSlug }, { additionalProperties: false }),
  },
  // As with the main switch, only the user's click in the window turns YOLO mode on or off on one project.
  'work.yolo.project': {
    description:
      "Turn YOLO mode on or off on one project. Off, nothing there is made ready, merged or deployed by YOLO mode, and its finished changes wait for the user as with YOLO mode off; its readiness work that has not started is set aside. On, YOLO mode works there whenever its main switch is on, and files its readiness work then. Every other project keeps its own switch.",
    runs: 'host',
    args: Type.Object({ slug: projectSlug, on: Type.Boolean() }, { additionalProperties: false }),
    outside: true,
  },
  // Every rule that decides whether YOLO mode merges a change is a setting (063-yolo-settings-and-grades). As with the switches, only the user's click changes one.
  'work.yolo.rules': {
    description:
      "Set YOLO mode's rules, as the runtime names them, for every project or, with `slug`, for one project, whose own setting then differs from the rest. A value is a switch, a number, a choice or a list of words, and null where the rule allows no limit. `clear` names the rules a project hands back to the rest. Every value is checked before any is written, and one that is refused is named in the answer's error with nothing written. Answers with the rules in force.",
    runs: 'host',
    args: Type.Object(
      {
        slug: Type.Optional(projectSlug),
        rules: Type.Optional(
          Type.Record(Type.String({ minLength: 1, maxLength: 80 }), Type.Union([Type.Number(), Type.Boolean(), Type.String({ maxLength: 200 }), Type.Array(Type.String({ maxLength: 200 }), { maxItems: 200 }), Type.Null()]), {
            minProperties: 1,
            maxProperties: 60,
          }),
        ),
        clear: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 80 }), { minItems: 1, maxItems: 60 })),
      },
      { additionalProperties: false },
    ),
    rule: ({ slug, rules, clear }) => {
      if (rules === undefined && clear === undefined) return 'need rules to set or rules to clear'
      if (clear !== undefined && slug === undefined) return 'can clear a rule only on one project, with slug'
      const named = new Set(Object.keys((rules as Record<string, unknown> | undefined) ?? {}))
      return (clear as string[] | undefined)?.some((name) => named.has(name)) ? 'cannot set and clear the same rule' : null
    },
    outside: true,
  },
  // Ludicrous mode spends every token and the whole computer, so only the user's click in the window starts, approves or stops a run
  // (076-ludicrous-mode). Hobkin's `client` tool and every agent are refused these.
  'work.ludicrous.plan': {
    description:
      "Let's plan this: Ludicrous mode's five planners plan the user's words for one project Work has, at a machine tier of 30, 50 or 100 agents running at once. The project's folder must have no uncommitted changes, since Ludicrous works in it on a branch of its own, and Work starts nothing on the project until the run's pull request is merged or closed. Nothing is built until Go Ludicrous.",
    runs: 'host',
    args: Type.Object(
      { slug: projectSlug, idea: Type.String({ minLength: 1, maxLength: 20000 }), tier: Type.Union([Type.Literal(30), Type.Literal(50), Type.Literal(100)]) },
      { additionalProperties: false },
    ),
    outside: true,
  },
  'work.ludicrous.go': {
    description:
      "Go Ludicrous: the user's approval of the plan, with their answers to the planners' questions, or after a stop the word to carry on. It fills the machine tier with agents that commit to the run's one branch until the project is done, then pushes that branch and opens one pull request. It never merges, deploys or sends anything else.",
    runs: 'host',
    args: Type.Object({
      answers: Type.Optional(Type.Record(Type.String({ maxLength: 40 }), Type.String({ maxLength: 40 }))),
      workerMachine: Type.Optional(poolTarget),
      runId: Type.Optional(words(200)),
    }, { additionalProperties: false }),
    rule: ({ workerMachine, runId }) => Boolean(workerMachine) === Boolean(runId) ? null : 'external approval must identify the worker and the displayed run',
    outside: true,
  },
  'work.ludicrous.stop': {
    description:
      "Stop Ludicrous: every agent of the run is killed at once, with everything it started. After building, Hobkin keeps what they committed, saves their unfinished work as patches, and opens the run's pull request as a draft.",
    runs: 'host',
    args: Type.Object({}, { additionalProperties: false }),
    outside: true,
  },
  'work.ludicrous.folder': {
    description: "Read whether a project's folder can take a Ludicrous run now, and why not. It only reads.",
    runs: 'host',
    args: Type.Object({ slug: projectSlug }, { additionalProperties: false }),
  },
  'pool.overview': {
    description: 'Read paired pool machines, their availability for a checkout, and active delegated jobs. Only the last known state, without contacting the machines.',
    runs: 'host',
    args: Type.Object({ cwd: Type.Optional(absolutePath) }, { additionalProperties: false }),
  },
  'pool.destinations': {
    description: 'Read paired worker destinations, whether they answered and whether their worker is ready, without contacting them.',
    runs: 'host', args: nothing,
  },
  'pool.pair': {
    description: 'Pair an SSH worker by its address: its installed worker makes the pairing code over SSH. A one-time code from the worker still works.',
    runs: 'host', outside: true,
    args: Type.Object({
      name: Type.Optional(poolMachineName),
      // user@host or an ssh config alias, never root.
      destination: Type.String({ maxLength: 253, pattern: /^(?![Rr][Oo][Oo][Tt]@)(?:\w[\w.-]*@)?[\w:\[][\w.:%\[\]-]*$/.source }),
      code: Type.Optional(Type.String({ pattern: '^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$' })),
    }, { additionalProperties: false }),
    rule: ({ name, destination, code }) => code !== undefined && `${name ?? ''} ${destination}`.toUpperCase().includes(String(code)) ? 'must keep the code out of the worker name and destination' : null,
  },
  'pool.update': {
    description: 'Install this Mac’s Hobkin as a paired SSH machine’s worker, beside the copy it runs, then switch to it and ask the machine again what it can do.',
    runs: 'host', outside: true,
    args: Type.Object({ name: poolMachineName }, { additionalProperties: false }),
  },
  'pool.line': {
    description: 'Set how many jobs a paired worker may hold waiting beyond its slots, 0 to 64. It starts each by itself when a slot frees, also while this Mac sleeps. 0 keeps waiting jobs on this Mac.',
    runs: 'host', outside: true,
    args: Type.Object({ name: poolMachineName, line: Type.Integer({ minimum: 0, maximum: 64 }) }, { additionalProperties: false }),
  },
  'pool.remove': {
    description: 'Forget a paired SSH worker and try to unpair it. Refused while it holds a job.',
    runs: 'host', outside: true,
    args: Type.Object({ name: poolMachineName }, { additionalProperties: false }),
  },
  // Proof runs of TLA+ models (050-tla-proofs). Hobkin's own `hobkin proof` writes them, and these read, stop and repeat them.
  'proof.get': {
    description:
      "Read one TLA+ proof run by its id: its steps, TLC's counts, each rule and action, the counterexample when one broke, the state graph when TLC dumped one, the spec's definitions and the TLAPS proof when it ran. A run still going comes as far as its events say.",
    runs: 'host',
    args: Type.Object({ id: proofRunId }, { additionalProperties: false }),
    hobkin: true,
  },
  'proof.stop': {
    description: 'Ask the exact running proof process to stop its tools. The process records the stop; a stale or unacknowledged run is refused, never signaled by an on-disk PID.',
    runs: 'host',
    args: Type.Object({ id: proofRunId }, { additionalProperties: false }),
  },
  'proof.again': {
    description: 'Start the same proof check again: the same spec, config, registered project and item, at the freshly pinned clean checkout head. Answers with the new admitted run id or a refusal; never installs tools.',
    runs: 'host',
    args: Type.Object({ id: proofRunId }, { additionalProperties: false }),
  },
  // It downloads the tools, so only the user's separate confirmation in the window starts it.
  'proof.setup': {
    description: 'Download the pinned TLA+ tools (the TLC model checker and the TLAPS proof system) so model checks and proofs can run. Only on the user\'s separate confirmation.',
    runs: 'host',
    args: Type.Object({}, { additionalProperties: false }),
    outside: true,
  },
  'work.change': {
    description:
      "Act on a finished change, only ever on the user's word: `merge` merges its branch on this machine and pushes nothing, `merge-pr` merges its PR on GitHub, `refresh-merge` requests an update and fresh checks for another review and approval, never a merge, `review` has an agent review it, `ask` sends an agent back to it with the user's `note`, `decline` says no, and `done` marks the item done: what it left for the user is cleared and any branch or PR stays as it is. `head` is the commit the card showed, so a change that moved since is refused.",
    runs: 'host',
    args: Type.Object(
      {
        slug: projectSlug,
        item: workItem,
        action: oneOf(['merge', 'merge-pr', 'refresh-merge', 'review', 'ask', 'decline', 'done']),
        head: Type.Optional(commit),
        // Native row identity, not authorization. Legacy callers retain their existing command shape.
        at: Type.Optional(Type.String()),
        branch: Type.Optional(Type.String()),
        pr: Type.Optional(Type.Union([Type.String(), Type.Null()])),
        nativeIdentity: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
        version: Type.Optional(Type.String({ pattern: '^[0-9a-f]{64}$' })),
        ownerEpoch: Type.Optional(Type.String()),
        home: Type.Optional(Type.String()),
        note: Type.Optional(Type.String({ maxLength: 4000 })),
      },
      { additionalProperties: false },
    ),
  },
  'work.group': {
    description:
      "The user's one yes on a group of finished changes: each row lands in turn, at the commit its card showed and the way its own card would, and one that cannot go says why while the rest still go. Answers with a line for each row and one that sums them up.",
    runs: 'host',
    args: Type.Object(
      {
        rows: Type.Array(Type.Object({ slug: projectSlug, item: workItem, how: oneOf(['merge', 'mergePr', 'refreshMerge']), head: Type.Optional(commit) }, { additionalProperties: false }), {
          minItems: 1,
          maxItems: 50,
        }),
      },
      { additionalProperties: false },
    ),
  },
  // An integration's workflows (065-integration-drops): routines in its `workflows/` folder, started by the user's press or by Hobkin.
  'workflow.run': {
    description:
      "Start one run of an integration's workflow now, by its id `<integration>/<name>`, as the user's press on it does. It runs with its own directions and the integration's tools, and reports in Reports. Refused when the workflow is unknown or turned off, or when Hobkin's runtime has no workflows.",
    runs: 'host',
    args: Type.Object({ id: Type.String({ pattern: '^[a-z0-9][a-z0-9-]{0,63}/[a-z0-9][a-z0-9._-]{0,79}$', maxLength: 160 }), handoff: Type.Optional(Type.String({pattern: '^[a-f0-9-]{36}$', maxLength:36})) }, { additionalProperties: false }),
    hobkin: true,
  },
  'workflow.enable': {
    description: "Turn an integration's workflow on or off, by its id `<integration>/<name>`. A workflow turned off does not run, by its schedule or any other start.",
    runs: 'host',
    args: Type.Object({ id: Type.String({ pattern: '^[a-z0-9][a-z0-9-]{0,63}/[a-z0-9][a-z0-9._-]{0,79}$', maxLength: 160 }), handoff: Type.Optional(Type.String({pattern: '^[a-f0-9-]{36}$', maxLength:36})), on: Type.Boolean() }, { additionalProperties: false }),
  },
  'agent.session': {
    description: 'Read the saved Pi job session belonging to a known report. Read-only; never resumes or sends its contents to a model. Returns the saved active branch; files over 2 MiB are refused without opening a partial branch.',
    runs: 'host',
    args: Type.Object({ report: words(256) }, { additionalProperties: false }),
  },
  'activity.before': {
    description:
      "Read the steps a background run's feed let go, from the run's saved Pi session: up to 200 right before the step `before` (a feed entry's id), or the newest with no `before`. `at`, that step's time in milliseconds, places the page when the session numbers the step otherwise. Read-only.",
    runs: 'host',
    args: Type.Object({ job: words(256), before: Type.Optional(words(512)), at: Type.Optional(Type.Number({ minimum: 0 })) }, { additionalProperties: false }),
  },
  'activity.output': {
    description: "Read a tool step's whole output from its run's saved Pi session, for a step whose feed keeps only the output's first and last halves (`outputLength`). Read-only.",
    runs: 'host',
    args: Type.Object({ job: words(256), id: words(512) }, { additionalProperties: false }),
  },
  'teams.report': {
    description:
      "Read the whole report one of a run's pi-extended-teams agents wrote, from the file teams keeps it in (`~/.pi/agent/reports/<session>/<file>`), for a report step whose agent came back in a group. Only a teams session's folder and a report file's name are taken. Read-only.",
    runs: 'host',
    args: Type.Object(
      {
        team: Type.String({ pattern: '^session-[A-Za-z0-9_-]{1,200}$', maxLength: 208 }),
        file: Type.String({ pattern: '^[A-Za-z0-9_-]{1,120}\\.md$', maxLength: 123 }),
      },
      { additionalProperties: false },
    ),
  },
  'agent.list': {
    description:
      "List the agents and routines that work or wait now, as the window's agents list has them: each with its run's id, title, state, model and thinking level, its tier and work item when it has them, and `onClaudeCode` for one whose model only Claude Code's settings change. Hobkin's own conversation is not in it, and the durable Hobkins are in `hobkin.list`. Read-only.",
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  'agent.stop': {
    description:
      "Stop an agent or routine that is running, by its run's id. A work agent stops the two ways Hobkin's k stops one: `for-now` puts its item at the end of the queue, and `not-approved` records a no, so it does not run again. Its branch stays either way. Anything else is cancelled. Hobkin stops one only when the user asks it to.",
    runs: 'host',
    args: Type.Object({
      run: words(256),
      how: Type.Optional(oneOf(['for-now', 'not-approved'])),
      wait: Type.Optional(Type.Object({
        until: Type.String({ maxLength: 128 }), count: Type.Integer({ minimum: 0 }), startedAt: Type.String({ maxLength: 128 }),
      }, { additionalProperties: false })),
    }, { additionalProperties: false }),
    hobkin: true,
  },
  'agent.say': {
    description:
      "Queue the user's words for an agent's exact run, with the images attached for it (`conversation.attach` with `agent`), by id. `queue` says how they wait for its turn: `steer` it (the default), wait as a `follow-up` until it would end, or `interrupt` it and start at once, with `unsent` for what it never read. Acknowledgement is not a receipt; steeringReceipts reports notes admitted into a Pi turn. Refused once the run has finished.",
    runs: 'host',
    args: Type.Object({
      run: words(256),
      text: Type.Optional(words(HOBKIN_MESSAGE_MAX)),
      images: Type.Optional(Type.Array(words(64), { maxItems: 16 })),
      noteId: Type.Optional(Type.String({ maxLength: 36, pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' })),
      queue: talkQueue,
    }, { additionalProperties: false }),
    rule: ({ text, images }) => (text !== undefined || (Array.isArray(images) && images.length > 0) ? null : 'need words in "text" or at least one image'),
  },
  'agent.dequeue': {
    description: "Take back what waits for a working agent's turn, as the user typed it, for its message box. The run goes on. Pi does this on Alt+Up.",
    runs: 'host',
    args: Type.Object({ run: words(256) }, { additionalProperties: false }),
  },
  'agent.notes': {
    description: "Read what the user added to an agent's run while it worked, as Hobkin keeps it on the run, oldest first: each note's id, words, when Hobkin took it, how it waited and when the turn read it in. None for a run Hobkin does not know. Read-only.",
    runs: 'host',
    args: Type.Object({ run: words(256) }, { additionalProperties: false }),
  },
  'agent.change': {
    description:
      "Change the model or thinking level of an agent that is working, by its run's id, from the window's message box (/model, /effort). `model` is a full provider/model or a short name that only one model Pi can use matches; an agent on Claude Code takes one of Claude Code's own models and levels. The agent takes it from its next step. Refused for a finished agent and Hobkin's own conversation. Hobkin changes one only when the user asks it to.",
    runs: 'host',
    args: Type.Object({ run: words(256), model: Type.Optional(words(200)), effort: Type.Optional(oneOf(MAIN_EFFORTS)) }, { additionalProperties: false }),
    rule: ({ model, effort }) => (model !== undefined || effort !== undefined ? null : 'need a model or a thinking level to change'),
    hobkin: true,
  },
  // The schedules agents keep for themselves (056-agent-schedules), from the window's list. Hobkin's own agents change
  // theirs with their own tools, so only the window sends these.
  'schedule.cancel': {
    description: "Cancel one of the schedules an agent keeps for itself, by its id: it never runs or wakes its agent again. Refused for a schedule Hobkin does not have or one that has ended.",
    runs: 'host',
    args: Type.Object({ id: scheduleId }, { additionalProperties: false }),
    outside: true,
  },
  'schedule.pause': {
    description: "Pause one of the schedules an agent keeps for itself, by its id, or with `paused` false let it go on. A paused schedule does not run. Refused for a schedule Hobkin does not have or one that has ended.",
    runs: 'host',
    args: Type.Object({ id: scheduleId, paused: Type.Boolean() }, { additionalProperties: false }),
    outside: true,
  },
  'schedule.run': {
    description: "Run one of the schedules an agent keeps for itself now, by its id, as if its time had come. Refused for a schedule Hobkin does not have, one that has ended, and one already running.",
    runs: 'host',
    args: Type.Object({ id: scheduleId }, { additionalProperties: false }),
    outside: true,
  },
  'schedule.runs': {
    description: "Read one agent's schedules with each run they made, oldest first, for its conversation: the main chat's, a durable Hobkin's by its id, or a run's by its id.",
    runs: 'host',
    args: Type.Object({ kind: oneOf(['main', 'hobkin', 'run']), id: Type.Optional(scheduleId) }, { additionalProperties: false }),
    rule: ({ kind, id }) => ((kind === 'main') === (id === undefined) ? null : kind === 'main' ? 'the main chat has no id' : 'need the id of the Hobkin or run'),
  },
  // The commands agents run in the background (109-background-commands). Agents control theirs with their own tools, and
  // what a command printed may hold secrets, so these are the window's alone and no workflow hears them.
  'background.stop': {
    description: 'Stop one of the commands an agent runs in the background, by its id, without stopping the agent. Refused for a command Hobkin does not have or one that has ended.',
    runs: 'host',
    args: backgroundTarget,
    outside: true,
    privateWindow: true,
  },
  'background.output': {
    description: 'Read what one of the commands an agent runs in the background printed lately, by its id: the end of each stream, at most 16 KiB, and whether earlier output was left out.',
    runs: 'host',
    args: backgroundTarget,
    privateWindow: true,
  },
  // What Hobkin remembers for every agent it runs (057-shared-memory), on the window's Memory page. Hobkin's own agents
  // change memories with their own tools and rules, so only the window sends the four that change them.
  'memory.list': {
    description: "Every memory Hobkin keeps for the agents it runs, by kind, with who added and changed each and when, and the main chat's \"right now\" list with its fingerprint.",
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  'memory.save': {
    description:
      'Add a memory, or with the `version` it was read at change the memory of that name, as the user: kind, a one-line description, its text, and when it stops being true. Refused, in plain words, for a name in use, a near double, what looks like a secret, a full store, and a memory that changed since it was read.',
    runs: 'host',
    args: Type.Object(
      {
        name: Type.Optional(memoryName),
        description: oneLine(150),
        text: Type.Optional(Type.String({ maxLength: 2000 })),
        kind: oneOf(MEMORY_KINDS),
        until: Type.Optional(Type.String({ pattern: '^\\d{4}-\\d\\d-\\d\\d$' })),
        private: Type.Optional(Type.Boolean()),
        version: Type.Optional(memoryMark),
      },
      { additionalProperties: false },
    ),
    rule: ({ name, version }) => (version !== undefined && name === undefined ? 'need the name of the memory to change' : null),
    outside: true,
  },
  'memory.forget': {
    description: 'Forget a memory by its name, as the user, with the `version` it was read at. It can be brought back for thirty days with memory.undo. Refused for a memory that changed since it was read.',
    runs: 'host',
    args: Type.Object({ name: memoryName, version: Type.Optional(memoryMark) }, { additionalProperties: false }),
    outside: true,
  },
  'memory.undo': {
    description: 'Take back one change to the memories, by its id from a save, a forget or a chat line: an add is forgotten, a change goes back to what it said, a forget is restored. Refused once the memory has changed again.',
    runs: 'host',
    args: Type.Object({ change: memoryMark }, { additionalProperties: false }),
    outside: true,
  },
  'memory.now.change': {
    description: "Add a line to the main chat's \"right now\" list, or replace or remove one by its exact words, as the user, with the `version` the list was read at. Holds at most 20 lines of 200 characters.",
    runs: 'host',
    args: Type.Object(
      {
        action: oneOf(['add', 'replace', 'remove', 'undo']),
        row: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
        receipt: Type.Optional(Type.String({ pattern: '^now-[0-9a-f-]{36}$' })),
        item: Type.Optional(Type.String({ minLength: 1, maxLength: 65536 })),
        text: Type.Optional(oneLine(200)),
        version: Type.Optional(memoryMark),
      },
      { additionalProperties: false },
    ),
    rule: ({ action, item, text, row, receipt }) => {
      if (action === 'undo') return receipt && item === undefined && text === undefined && row === undefined ? null : 'need only the original Right now undo receipt and revision'
      if (receipt !== undefined) return 'only undo takes a receipt'
      if (action !== 'remove' && text === undefined) return 'need the new words as text'
      if (action !== 'add' && item === undefined) return 'need the line as it reads now as item'
      if (action === 'add' && (row !== undefined || item !== undefined)) return 'add does not name a row'
      return null
    },
    outside: true,
  },
  'routine.run': {
    description:
      "Run a routine once now, by its id, as Hobkin's run_routine does: even when it is off or not due, and no setting changes. Hobkin refuses while it is already running or its background places are full. Answers once the run has started; its report comes later in Reports.",
    runs: 'host',
    args: Type.Object({ id: routineId }, { additionalProperties: false }),
  },
  'routine.alertAnswer': {
    description: 'Answer the current focus alert for its exact routine run and block. Only the user can answer.',
    runs: 'host',
    args: Type.Object({ home: words(4096), scheduleId: routineId, runId: words(256), blockId: words(96), driftId: words(96), action: oneOf(['end', 'still']) }, { additionalProperties: false }),
  },
  'routine.templates': {
    description:
      "List the routine templates Hobkin can set up: its own and the user's own from routines/templates, one per name with the user's winning, each with its title, what it watches, how often, the goals it serves, who it fits, what it needs, its effort and its own question. It only reads.",
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  'routine.enable': {
    description: "Turn a routine on or off: Hobkin writes `enabled` in the routine's file, and nothing else in it changes. Off, it never runs by itself.",
    runs: 'host',
    args: Type.Object({ id: routineId, enabled: Type.Boolean() }, { additionalProperties: false }),
    hobkin: true,
  },
  'routine.delete': {
    description: 'Delete the confirmed routine definition only; reports and run history stay.',
    runs: 'host',
    args: Type.Object({ id: routineId, expectedDefinition: Type.String({ pattern: '^[a-f0-9]{64}$' }) }, { additionalProperties: false }),
    hobkin: true,
  },
  'routine.events': {
    description: 'Save the named occasions and local reminder time of an annual routine. Each row repeats on MM-DD, with its own notice in calendar days.',
    runs: 'host',
    args: Type.Object({
      id: routineId, expectedDefinition: Type.String({ pattern: '^[a-f0-9]{64}$' }), at: clock,
      events: Type.Array(Type.Object({ id: routineId, label: words(160), date: Type.String({ pattern: '^\\d\\d-\\d\\d$' }), daysBefore: Type.Integer({ minimum: 0, maximum: 365 }) }, { additionalProperties: false }), { minItems: 1, maxItems: 100 }),
    }, { additionalProperties: false }),
    hobkin: true,
  },
  'routine.times': {
    description:
      "Change when a routine runs: `at` is one time or a list of times, HH:mm in the routine's timezone, and `window` a start, an end and the minutes between two checks. Hobkin checks the change as it checks any routine file, writes it in the file and keeps the rest. A change ends a hold.",
    runs: 'host',
    args: Type.Object(
      {
        id: routineId,
        expectedDefinition: Type.Optional(Type.String({ pattern: '^[a-f0-9]{64}$' })),
        at: Type.Optional(Type.Union([clock, Type.Array(clock, { minItems: 1, maxItems: 48 })])),
        window: Type.Optional(Type.Object({ start: clock, end: clock, everyMinutes: Type.Integer({ minimum: 1, maximum: 1440 }) }, { additionalProperties: false })),
      },
      { additionalProperties: false },
    ),
    rule: ({ at, window }) => ((at === undefined) !== (window === undefined) ? null : 'need "at" or "window", and only one of them'),
    hobkin: true,
  },
  'routine.detail': {
    description: "Read one routine's run log, working memory, dreamt experience compile, warm/hot memory, latest report and report count.",
    runs: 'host',
    args: Type.Object({ id: routineId }, { additionalProperties: false }),
    hobkin: true,
  },
  'routine.category': {
    description: "Set or clear a routine's explicit category slug (null restores smart auto-fit).",
    runs: 'host',
    args: Type.Object({ id: routineId, category: Type.Union([Type.String({ pattern: '^[a-z0-9][a-z0-9-]{0,31}$' }), Type.Null()]) }, { additionalProperties: false }),
    hobkin: true,
  },
  'report.delete': {
    description: "Delete a report with Hobkin's own `reports delete`: it leaves every list and its saved text goes. This cannot be undone, so the window asks only once its own undo time has passed.",
    runs: 'host',
    args: Type.Object({ id: words(256) }, { additionalProperties: false }),
    hobkin: true,
  },
  'report.exportPdf': {
    description: 'Export one listed report as a formatted multi-page PDF into Downloads (or an explicit .pdf path) using native macOS WebKit.',
    runs: 'host',
    args: Type.Object({ id: words(256), path: Type.Optional(words(4096)) }, { additionalProperties: false }),
    hobkin: true,
  },
  'report.read': {
    description: 'Record a report read when opened by the user or after three seconds in its reader. This never completes its action.',
    runs: 'host',
    args: Type.Object({ id: words(256), dwellMs: Type.Integer({ minimum: 3000, maximum: 86400000 }) }, { additionalProperties: false }),
    hobkin: true,
  },
  'reports.readAll': {
    description: 'Mark listed unread reports as read. When ids are given, marks only those listed reports; otherwise marks every listed unread report. Never completes any action.',
    runs: 'host',
    args: Type.Object({ ids: Type.Optional(Type.Array(words(256), { maxItems: 5000 })) }, { additionalProperties: false }),
    hobkin: true,
  },
  'short-reports.read': {
    description: "Read whether Short reports is on: while it is, Hobkin writes a short version of each new report on its fast tier, and the reader shows it first with the full report under it.",
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  // Each short version spends a model call, so only the user's click in Settings turns it on or off (051-short-reports).
  'short-reports.set': {
    description: "Turn Short reports on or off. On, each report that finishes from now on gets a short version written on Hobkin's fast tier. Old reports are left as they are.",
    runs: 'host',
    args: Type.Object({ on: Type.Boolean() }, { additionalProperties: false }),
  },
  'native-browser.read': {
    description: "Read whether agents use Hobkin's built-in native Canvas browser. Off by default so agents fall back to Chrome and their own default tooling.",
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  // Only the user's click in Settings opts agents into Hobkin's built-in native Canvas browser.
  'native-browser.set': {
    description: "Turn Hobkin's built-in native Canvas browser on or off for agents. When off, agents fall back to Chrome and their own default tooling.",
    runs: 'host',
    args: Type.Object({ on: Type.Boolean() }, { additionalProperties: false }),
  },
  'reports.catchup.read': {
    description:
      "Read the reports catch-up (069-report-catch-up): its daily time (`HH:MM` local, or null when off), the pile size that starts one (or null when off), whether one is running, when the last one finished, and how many unread reports no catch-up has covered yet.",
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  // Each catch-up spends a model call, so only the user's Settings change when they run.
  'reports.catchup.set': {
    description: "Change when Hobkin writes a reports catch-up: `daily` is a local `HH:MM` or null for none, `pileUp` how many uncovered unread reports start one, or null for none. Answers the settings as they now are.",
    runs: 'host',
    args: Type.Object(
      { daily: Type.Optional(Type.Union([Type.String({ pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' }), Type.Null()])), pileUp: Type.Optional(Type.Union([Type.Integer({ minimum: 1, maximum: 1000 }), Type.Null()])) },
      { additionalProperties: false },
    ),
  },
  'reports.catchup.run': {
    description: "Start a reports catch-up now: Hobkin writes one short report of the unread reports no catch-up has covered, what matters in them and what looks not useful, and counts those reports as caught up once it finishes. With nothing to catch up on it starts nothing and says so.",
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  'dream.read': {
    description: 'Read dreaming settings, live progress, last dream summary, rollback availability, and any staged Morning Recalibration.',
    runs: 'host',
    args: nothing,
    hobkin: true,
  },
  // Dreaming runs local model passes and manages personal consolidation, so only the user changes settings or triggers/undoes it.
  'dream.set': {
    description: 'Update dreaming settings in config.json (enabled, onReports, schedule, dailyAt, tier, sources, autoApply, recalibration, recalibrationThreshold).',
    runs: 'host',
    args: Type.Object(
      {
        enabled: Type.Optional(Type.Boolean()),
        onReports: Type.Optional(Type.Boolean()),
        schedule: Type.Optional(oneOf(DREAM_SCHEDULES)),
        dailyAt: Type.Optional(Type.String({ pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' })),
        tier: Type.Optional(oneOf(DREAM_TIERS)),
        sources: Type.Optional(
          Type.Object(
            {
              routines: Type.Optional(Type.Boolean()),
              telemetry: Type.Optional(Type.Boolean()),
              projects: Type.Optional(Type.Boolean()),
              privateMemories: Type.Optional(Type.Boolean()),
            },
            { additionalProperties: false },
          ),
        ),
        autoApply: Type.Optional(Type.Boolean()),
        recalibration: Type.Optional(Type.Boolean()),
        recalibrationThreshold: Type.Optional(Type.Integer({ minimum: 1, maximum: 20 })),
      },
      { additionalProperties: false },
    ),
  },
  'dream.run': {
    description: 'Start a local dream consolidation pass now (incremental or historical backfill over past reports).',
    runs: 'host',
    args: Type.Object(
      {
        mode: Type.Optional(oneOf(DREAM_MODES)),
        days: Type.Optional(Type.Union([Type.Integer({ minimum: 1, maximum: 3650 }), Type.Null()])),
      },
      { additionalProperties: false },
    ),
  },
  'dream.undo': {
    description: 'Undo a completed dream journal (restoring routine memory compiles and reversing consolidated memory changes).',
    runs: 'host',
    args: Type.Object(
      {
        dreamId: Type.Optional(Type.String({ pattern: '^dream-[a-z0-9-]{4,80}$' })),
      },
      { additionalProperties: false },
    ),
  },
  // User-only, like a decision answer: agents may read a reminder but cannot claim the user completed it.
  'reminder.resolve': {
    description: 'Record the user’s explicit Done or Dismissed choice for an existing reminder occurrence. Never creates a reminder or sends anything.',
    runs: 'host',
    args: Type.Object({ home: words(4096), id: Type.String({ pattern: '^[a-z0-9][a-z0-9._-]{0,79}:\\d{4}-\\d{2}-\\d{2}$' }), status: oneOf(['done', 'dismissed']) }, { additionalProperties: false }),
  },
  // Deliberately not `hobkin: true`: a decision answer may merge, so the user retains this authority.
  'decision.answer': {
    description:
      "Answer something waiting in Action Items with Hobkin's own decision action, as its Decisions tab does: `value` is one of its choices, `typed` the user's own words, which whoever asked hears. What the answer then does, such as a merge or a note to the routine that asked, is Hobkin's.",
    runs: 'host',
    args: Type.Object({ id: words(64), value: Type.Optional(words(64)), typed: Type.Optional(words(4000)) }, { additionalProperties: false }),
    rule: ({ value, typed }) => ((value === undefined) !== (typed === undefined) ? null : 'need "value" or "typed", and only one of them'),
  },
  // A specific generated card in Action Items, not an agent-callable project or learning command.
  'action.answer': {
    description: 'Answer the exact project or learning card selected in Action Items. An unavailable action leaves the choice in Chat.',
    runs: 'host',
    args: Type.Object({ id: words(256), value: oneOf(['take', 'skip', 'yes', 'later', 'no']) }, { additionalProperties: false }),
  },
  'learning.answer': {
    description:
      "Answer one of Hobkin's learning proposals with its own learning action: `yes` plans it with the main agent in Chat, `later` asks again in a week, and `no` does not ask it again.",
    runs: 'host',
    args: Type.Object({ id: Type.String({ pattern: '^[0-9a-f]{6}$' }), value: oneOf(['yes', 'later', 'no']) }, { additionalProperties: false }),
    hobkin: true,
  },
  // The user's alone, as Hobkin's own tool dismisses only at the user's request.
  'action.dismiss': {
    description:
      "Dismiss Action Items by Hobkin's ids for them (the ones its hobkin_action_items tool lists) with Hobkin's own dismissal: each leaves Action Items and every count, unanswered, so whoever asked hears nothing. An id not listed now is passed over.",
    runs: 'host',
    args: Type.Object({ ids: Type.Array(words(512), { minItems: 1 }) }, { additionalProperties: false }),
  },
  'conversation.image': {
    description: 'Read one raster image from a currently displayed main message. Bytes are returned only to this request.',
    runs: 'host',
    args: Type.Object({ messageId: words(256), ordinal: Type.Integer({ minimum: 0, maximum: 99 }) }, { additionalProperties: false }),
  },
  'history.image': {
    description: 'Read one raster image by displayed entry identity on the selected saved main branch.',
    runs: 'host',
    args: Type.Object({ id: Type.String({ pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\\.jsonl$' }), messageId: words(256), ordinal: Type.Integer({ minimum: 0, maximum: 99 }) }, { additionalProperties: false }),
  },
  'history.list': {
    description:
      "List main and agent conversations from this home, newest first, including ended agents. Each has when it last spoke, a title and how many messages it holds. It only reads.",
    runs: 'host',
    args: Type.Object({ discoveryOnly: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
  },
  'history.open': {
    description:
      "Read a conversation by the `id` history.list gave it: its user and assistant messages as Chat shows them, without thinking or tool calls, the newest few hundred. It only reads, and never resumes the conversation.",
    runs: 'host',
    args: Type.Object({ id: Type.String({ pattern: '^(?:[A-Za-z0-9][A-Za-z0-9._-]{0,127}\\.jsonl|hobkin:[0-9a-f]{8})$' }), discoveryOnly: Type.Optional(Type.Boolean()) }, { additionalProperties: false }),
  },
} as const satisfies Record<string, CommandDefinition>

export type CommandName = keyof typeof COMMANDS
export type CommandArgs<Name extends CommandName> = Static<(typeof COMMANDS)[Name]['args']>

/** A completed read, not proof of deployed code or a restarted process. */
export interface AppStateRead {
  operation: { id: string; command: 'app.state' | 'app.refresh'; status: 'completed'; requestedAt: number; completedAt: number }
  home: string
  owner: { state: 'live'; id: string }
  sessionId: string
  loadedRevision: null
  stateRevision: number
  counts: { messages: number | null; reports: number | null; runs: number | null; activeRuns: number | null }
  activity: { busy: boolean | null; tooling: boolean | null; doing: string | null }
}

/** What each command answers with. */
export interface CommandResults {
  'app.state': AppStateRead
  'app.refresh': AppStateRead
  'host.code': { startedAt: string; changed: number; newestAt: string | null }
  'host.restart': { ok: true }
  'version.read': VersionStatus
  'version.localState': SourceObservation
  'version.update': UpdateAgent
  'system.internet': boolean | null
  'system.metrics': SystemMetrics
  'usage.facts': UsageFacts
  'widgets.refresh': WidgetValue
  'backup.list': BackupState
  'backup.config': BackupState
  'backup.now': BackupState
  /** `safety`: the backup taken of the data it replaced. */
  'backup.restore': { ok: true; restored: string; safety: string | null }
  /** `unsent`: what a turn the message interrupted never read, for the input. */
  'conversation.send': { id: string; queued: boolean; unsent?: string[] }
  'conversation.attach': { id: string; name: string; mimeType: string; notice?: string }
  'conversation.detach': { ok: true }
  'conversation.stop': { stopped: boolean; unsent: string[] }
  'conversation.dequeue': { unsent: string[] }
  'conversation.continue': { id: string; queued: boolean }
  'quota.cancel': { cancelled: boolean }
  'execution.stop': StopExecutionReceipt
  'startup.force': StartupForceReceipt
  'slash.list': { commands: SlashCommand[] }
  'slash.run': SlashOutcome
  'avatar.wake': { ok: true }
  'question.answer': { ok: true }
  'question.defer': { ok: true }
  'models.list': ModelsState
  'models.profiles': ProfileAdvice
  'models.update': ModelsUpdate
  'models.key-help': KeyHelp
  'models.keychain': { ok: true; connected: boolean }
  /** What Hobkin saved. `applied`: the open conversation runs that model now. Without an open conversation, the next one starts on it. */
  'models.select': { ok: true; model: string; effort: string; applied: boolean }
  'tiers.read': HostTiers
  /** The tiers as Hobkin holds them once saved. */
  'tiers.apply': HostTiers
  'tiers.first': FirstModels
  'claude-code.read': ClaudeCodeState
  /** The settings as saved, with what the host found of Claude Code. */
  'claude-code.apply': ClaudeCodeState
  'antigravity.read': AntigravityState
  /** The settings as saved, with what the host found of Antigravity CLI. */
  'antigravity.apply': AntigravityState
  'signin.start': { ok: true }
  'signin.recover': { ok: true }
  'signin.answer': { ok: true }
  'signin.cancel': { ok: true }
  /** `stillConnected`: Pi reaches the provider another way, such as an environment variable. `message` says so. */
  'signin.out': { ok: true; stillConnected: boolean; message: string }
  'profile.read': UserProfile
  /** The profile as saved. */
  'profile.set': UserProfile
  'settings.read': SettingsFile & { path: string }
  'settings.save': { saved: boolean; file: SettingsFile }
  'voice.read': VoiceConfigView
  'voice.save': VoiceConfigView
  'voice.saveRecording': AudioNoteResult
  'voice.appendRecording': { ok: true }
  'voice.discardRecording': { ok: true }
  'voice.finishRecording': AudioNoteResult
  'voice.playRecording': Played
  'voice.stopPlayback': { stopped: boolean }
  'voice.audioClip': string
  'voice.transcripts': VoiceTranscriptList
  'voice.transcript': VoiceTranscriptDetail | null
  'directions.read': DirectionsFile
  'directions.save': DirectionsSaved
  'setup.pi': PiSetup
  'setup.needs': SetupNeeds
  /** Pi as it is once the install is done. */
  'setup.install-pi': PiSetup
  'setup.install-package': PiSetup
  'setup.install-node': PiSetup
  'setup.hex-status': HexState | null
  'setup.install-hex': { started: true }
  /** Whether the TLA+ tools are ready, and what Hobkin said, in a line. */
  'setup.install-proof-tools': { ok: boolean; partial?: true; message: string }
  'setup.telemetry': SetupTelemetry
  'usage.read': UsageUpload
  'usage.apply': UsageUpload
  'setup.install-program': ProgramInstalled
  'setup.sign-in-program': ProgramSignIn
  'setup.sign-in-program-code': { ok: true }
  'setup.sign-in-program-wait': ProgramSignInEnd
  'setup.sign-in-program-cancel': { ok: true }
  'setup.launcher': PiSetup
  'setup.projects': ProjectsFound
  /** What the app saved. */
  'setup.save': SetupSaved
  'setup.saved': SetupSaved | null
  'setup.work': SetupWorkDone
  'setup.watchers': SetupWatchers
  /** The run that started, by its id. */
  'workflow.run': { run: string }
  'workflow.enable': { id: string; enabled: boolean }
  'system.open': { ok: true }
  'canvas.show': CanvasState
  'canvas.close': CanvasState
  'canvas.draw': CanvasState
  'canvas.read': CanvasContent
  'canvas.save': CanvasSaved
  /** The new Hobkin's id, and the run of its first turn, or null when it was started with no first message. */
  'hobkin.prepareAutoresearch': { cwd: string; pin: string | null }
  'hobkin.start': { id: string; run: string | null; warning?: string }
  'hobkin.prepareExperiment': { cwd: string; revision: string; pin: string; worktree?: string }
  'hobkin.startExperiment': { id: string; run: string | null; cwd: string }
  'hobkin.handoffAntigravity': { id: string; run: string; engine: { kind: 'antigravity'; model?: string; effort?: HobkinAntigravityEffort } }
  /** `started`: the words began a new turn. `queued`: they were handed to the turn in flight. `run` is that turn's run. */
  /** `unsent`: what a turn the message interrupted never read, for the message box. */
  'hobkin.subagent': { message: string }
  'hobkin.say': { started: boolean; queued: boolean; run: string; unsent?: TakenBack[] }
  'hobkin.dequeue': { unsent: TakenBack[] }
  'hobkin.reopen': { ok: true }
  'hobkin.end': { ok: true }
  'hobkin.rename': HobkinSummary
  'hobkin.seen': { ok: true }
  'hobkin.shown': { ok: true }
  /** What it works on now, or from when, in words. */
  'hobkin.change': { message: string }
  'hobkin.read': HobkinConversation
  'hobkin.brief': HobkinBrief | null
  'hobkin.image': StoredImage | null
  'autoresearch.read': AutoresearchView | null
  'hobkin.list': { hobkins: HobkinReach[] }
  /** `started`: the words began its next turn, which is `run`. `queued`: they reached the turn in flight (`run` names it) or wait for it to end (`run` is null). */
  'hobkin.tell': { started: boolean; queued: boolean; run: string | null }
  /** What became of it, in words for the agent. */
  'phone.tell': { note: string }
  'view.open': { ok: true }
  'view.spotlight': { ok: true }
  'view.back': { ok: true }
  'conversation.draft': { ok: true }
  'appearance.set': { ok: true }
  'appearance.image': { id: string; type: string; bytes: number }
  'appearance.image-data': { id: string; type: string; data: string }
  'appearance.scene': { id: string; bytes: number }
  'appearance.scene-code': { id: string; code: string }
  'appearance.scene-report': { ok: true }
  'appearance.scene-state': SceneState
  'appearance.guide': { guide: string }
  'appearance.photo': { ok: true }
  'appearance.use': { ok: true }
  'appearance.themes': KeptThemes
  'appearance.pick': { ok: true }
  'appearance.rename': { ok: true }
  'appearance.remove': { ok: true }
  'appearance.customize': ThemeOperation
  'appearance.status': ThemeOperation | null
  'work.local-test': { repo: string | null; head: string | null; candidate: string | null; dirty: boolean | null; guides: (string | null)[] }
  'file.read': FileRead
  'file.open': { ok: true }
  'replies.dress': Dressing
  'replies.say': Spoken
  'replies.play': Played
  'replies.stop': { stopped: boolean }
  'review.prepare': ReviewStatus
  'review.again': ReviewStatus & { link: string }
  'review.open': { link: string }
  'review.status': ReviewStatus
  'review.list': ReviewList
  'review.codeHosts': { hosts: { name: string; web: string }[] }
  'review.stack': { hobkin: string; run: string | null; already: boolean }
  'review.refresh-code': { hobkin: string; run: string | null; already: boolean }
  /** The review's agent, and whether this ask started it, reopened it after it ended, or sent the words. */
  'review.discuss': { hobkin: string; started: boolean; reopened: boolean; sent: boolean }
  /** Whether the review's agent was there to end. */
  'review.discuss-end': { ended: boolean }
  /** The description made brief, when it was made, and whether it was the one kept in the home. */
  'review.description-brief': { text: string; at: string; cached: boolean }
  /** The image as a data address. */
  'review.description-image': { data: string }
  /** A comment's new place on lines and its tidied words, or null when it stays as written. */
  'review.place-comment': { target: Extract<NoteTarget, { kind: 'lines' }>; text: string } | null
  'review.people': { author: { name: string; url?: string } | null; for?: { name: string; url?: string } } | null
  'review.remove': { id: string; removed: true }
  'review.stop': ReviewStatus
  'review.get': OpenedReview
  'review.file': ReviewFileContents
  'review.notes': { ok: true }
  'review.map': ReviewMap
  'review.code': ReviewCode
  'review.show': ReviewCursor
  'review.show-code': ReviewCursor
  /** The note's id. */
  'review.note': { id: string }
  'review.preview': VerdictPreview
  /** What was done, in plain words: where GitHub shows the review, what Hobkin said, or that the merge was queued in the background. */
  'review.verdict': { message: string; merging?: boolean }
  'integrations.setRunning': { id: string; running: boolean }
  /** Each answers with the servers as they stand once the change is made and the server it touched was looked at. */
  'integrations.refresh': IntegrationsState
  'integrations.turn-off': IntegrationsState
  'integrations.turn-on': IntegrationsState
  'integrations.remove': IntegrationsState
  /** Each answers with Pi's list as it stands once the change is made, read again through Pi. */
  'skills.refresh': SkillsState
  'skills.read': SkillFile
  'skills.turn-off': SkillsState
  'skills.turn-on': SkillsState
  'extensions.refresh': ExtensionsState
  'extensions.check-updates': ExtensionsState
  'extensions.turn-off': ExtensionsState
  'extensions.turn-on': ExtensionsState
  'work.mode': { enabled: boolean }
  /** What Hobkin said, when it says something: `now` says whether the row started or what still holds it. */
  'work.queue': { ok: true; message?: string }
  'work.queue.all': WholeQueue
  'work.project': { ok: true }
  'work.project.look': FolderLook
  'work.project.new': NewProjectDone
  'work.goal.add': { goal: string; hobkin: string }
  'work.goal.change': { message: string }
  'work.guide.read': RunGuide
  'work.guide.write': RunGuideAsked
  /** The folder picked, or null when the chooser was closed. */
  'work.folder.pick': FolderPicked
  'work.proposal': { ok: true }
  /** How many work agents may run at once now. */
  'work.agents': { agents: number }
  /** The daily limit now. */
  'work.tokens': { tokens: number }
  /** Every setting of the workload as it stands once the change is made. */
  'work.workload': Workload
  /** Today's limit now. */
  'work.allowance': { tokens: number }
  'work.metrics': WorkMetrics
  /** YOLO mode as it stands now. */
  'work.yolo': { on: boolean; rate: number }
  /** What Hobkin said: the readiness work starts now, or what still holds it. */
  'work.yolo.ready': { message: string }
  'work.yolo.read': { ready: boolean; item: string | null; needs: string[] }
  /** The project's own YOLO mode switch as it stands now. */
  'work.yolo.project': { slug: string; on: boolean }
  /** The rules in force after the change, for every project (`slug` null) or for the one named. */
  'work.yolo.rules': { slug: string | null; rules: YoloRules }
  /** Ludicrous mode as it stands once the command is taken. */
  'work.ludicrous.plan': LudicrousState
  'work.ludicrous.go': LudicrousState
  'work.ludicrous.stop': LudicrousState
  'work.ludicrous.folder': LudicrousFolder
  'pool.overview': PoolOverview
  'pool.destinations': { destinations: PoolDestination[] }
  'pool.pair': { name: string }
  'pool.update': { name: string }
  'pool.line': { name: string }
  'pool.remove': { name: string; unpaired: boolean }
  /** The whole run. */
  'proof.get': ProofRun
  /** What happened to the run, in a line. */
  'proof.stop': { message: string }
  /** What started, and the new run's id when the runtime said it. */
  'proof.again': { message: string; id?: string }
  'proof.setup': { message: string }
  /** What Hobkin did, in its own words. */
  'work.change': { message: string }
  /** Hobkin's line for each row, in the order they went, and the line that sums them up. */
  'work.group': { message: string; lines: string[] }
  /** What Hobkin did, in its own words. */
  'agent.list': { agents: ListedAgent[] }
  'agent.stop': { message: string }
  /** `unsent`: what a turn the message interrupted never read, for the message box. */
  'agent.say': { queued: boolean; unsent?: TakenBack[] }
  'agent.dequeue': { unsent: TakenBack[] }
  'agent.notes': { notes: KeptNote[] }
  /** What the agent works on now, in words. */
  'agent.change': { message: string }
  /** The runtime took it. A refusal comes as the command's error, in the runtime's words. */
  'schedule.cancel': { ok: true }
  'schedule.pause': { ok: true }
  'schedule.run': { ok: true }
  'schedule.runs': { schedules: AgentScheduleRuns[] }
  /** The runtime took the stop. The command's end comes in the snapshot. */
  'background.stop': Record<string, never>
  'background.output': BackgroundCommandOutput
  /** A refusal of a change comes as its answer, in plain words, so the window keeps the user's draft and says why. */
  'memory.list': MemoryList
  'memory.save': MemorySaved
  'memory.forget': MemoryForgot
  'memory.undo': MemoryUndone
  'memory.now.change': MemoryNowChanged
  'agent.session': SavedJobSession
  'activity.before': OlderSteps
  /** Null when the session saved no such tool result. */
  'activity.output': WholeOutput | null
  /** Null when teams keeps no such report. */
  'teams.report': { text: string } | null
  /** The run Hobkin started. Exact native admission and definition evidence are present only when observed. */
  'routine.run': { run: string; definition?: string; admission?: 'running' }
  'routine.alertAnswer': { ok: true }
  'routine.templates': RoutineTemplatesList
  'routine.enable': { ok: true; previousDefinition?: string; definition?: string; enabled?: boolean }
  'routine.events': { ok: true }
  'routine.times': { ok: true }
  'routine.detail': RoutineDetailWire
  'routine.category': { ok: true }
  'routine.delete': { id: string; deleted: true }
  /** What Hobkin said of the answer, and whether the item went to the main agent in Chat and stays open until done. */
  'report.delete': { id: string; deleted: true }
  'report.exportPdf': { path: string; bytes: number }
  'report.read': { ok: true }
  'reports.readAll': { marked: number }
  'short-reports.read': { on: boolean }
  'short-reports.set': { on: boolean }
  'native-browser.read': { on: boolean }
  'native-browser.set': { on: boolean }
  'reports.catchup.read': CatchUpState
  'reports.catchup.set': CatchUpState
  'reports.catchup.run': { message: string }
  'dream.read': DreamStatus
  'dream.set': DreamStatus
  'dream.run': DreamRunResult
  'dream.undo': DreamUndoResult
  'reminder.resolve': { ok: true }
  'decision.answer': { message: string; handedOff: boolean }
  'action.answer': { message: string }
  'learning.answer': { message: string }
  /** How many it dismissed, and how many Action Items Hobkin lists now. */
  'action.dismiss': { dismissed: number; remaining: number }
  'conversation.image': StoredImage | null
  'history.image': StoredImage | null
  /** `titling`: how many of the listed conversations are having a title made for them now, so the window looks again. None from a host that makes no titles. */
  'history.list': { conversations: HistoryEntry[]; titling?: number }
  'history.open': HistoryConversation
}

/** Steps a run's feed let go, read back from its saved Pi session in the feed's own shape. */
export interface OlderSteps {
  /** Up to 200 steps right before the one asked about, oldest first. */
  steps: ActivityEntry[]
  /** Older steps than these remain. */
  more: boolean
  /** The step asked about is in the saved session. When it is not, `at` placed the page. */
  found: boolean
}

/** A tool step's whole output, as its saved session has it, and how long it is. */
export interface WholeOutput {
  id: string
  output: string
  length: number
}

/** Raw saved entries, in active-branch order. Unknown fields stay intact; this is not model input. */
export interface SavedJobSession {
  report: string
  run: string
  entries: Record<string, unknown>[]
  cut: boolean
  skipped: number
  limit: number
}

/** A saved conversation, as History lists it. */
export interface HistoryEntry {
  source: 'main' | 'agent' | 'claude' | 'antigravity'
  /** A main session filename or a namespaced agent id. */
  id: string
  /** Its name in Pi, or the first line the user wrote. */
  title: string
  /** When it last spoke, in milliseconds. */
  at: number
  /** The user and assistant messages Chat would show of it. */
  messages: number
  /** Hobkin is in this conversation now. */
  current: boolean
  /** The file is longer than History reads, so only its start counts. */
  cut: boolean
}

export interface StoredImage { mimeType: string; data: string }

export interface HistoryMessage extends Partial<ShellFields> {
  author?: string
  id?: string
  role: 'user' | 'assistant' | 'bashExecution'
  /** Markdown for normal messages; literal output for native shells. */
  text: string
  at: number | null
  /** The report the user's message was about. */
  about?: string
  images?: number
}

export interface HistoryConversation extends Omit<HistoryEntry, 'messages'> {
  /** The newest messages, oldest first. */
  messages: HistoryMessage[]
  /** How many messages came before the first one here. */
  earlier: number
}

export type ArgumentCheck = { ok: true } | { ok: false; code: 'unknown-command' | 'invalid-arguments'; message: string }

const isCoreCommand = (name: string): name is CommandName => Object.hasOwn(COMMANDS, name)

/**
 * What integrations added when the app started, by command name (spec 064). The registry is the same everywhere the
 * app runs: the host and the window each register the manifests they found, so a command is checked the same on both.
 * The list lives on `globalThis`, so a hot update of this module keeps it.
 */
const slot = globalThis as { __hobkinIntegrationCommands?: Map<string, CommandDefinition>; __hobkinIntegrationScreens?: Set<string> }
const addedCommands = (): Map<string, CommandDefinition> => (slot.__hobkinIntegrationCommands ??= new Map())
const addedScreens = (): Set<string> => (slot.__hobkinIntegrationScreens ??= new Set())

const isCoreScreen = (id: string): boolean => (NUDGE_SCREENS as readonly string[]).includes(id)

/** Whether the app has a screen by this id, one of its own or an integration's. */
export const isScreen = (id: string): boolean => isCoreScreen(id) || addedScreens().has(id)

/**
 * Throws the reason when `registerIntegration` would refuse this manifest, and changes nothing. A loader asks before it
 * runs the integration's code, so a refused folder has run none.
 */
export function checkIntegration({ id, commands, screens }: IntegrationManifest): void {
  if (typeof id !== 'string' || !INTEGRATION_ID.test(id)) throw Error(`"${String(id)}" is not an integration id: it starts with a letter and holds lowercase letters, digits and dashes.`)
  const names = Object.keys(commands)
  for (const name of names) {
    if (!name.startsWith(`${id}.`) || name.length === id.length + 1) throw Error(`${name} is not named ${id}.<something>, as every command of ${id} must be.`)
    if (isCommand(name)) throw Error(`${name} is a command the app already has.`)
  }
  const ids = new Set<string>()
  for (const { id: screen } of screens) {
    if (isScreen(screen) || ids.has(screen)) throw Error(`${screen} is a screen the app already has.`)
    ids.add(screen)
  }
}

/**
 * Adds an integration's commands and screens, all or nothing. Refused, with the reason, when its id is not a valid
 * integration id, a command is not named `<id>.<something>`, or a command or screen id is one the app already has,
 * its own or another integration's.
 */
export function registerIntegration(manifest: IntegrationManifest): void {
  checkIntegration(manifest)
  for (const [name, command] of Object.entries(manifest.commands)) addedCommands().set(name, command)
  for (const { id } of manifest.screens) addedScreens().add(id)
}

/** Takes an integration's commands and screens out again, as a host that stops does. Only what this manifest added goes. */
export function unregisterIntegration({ commands, screens }: IntegrationManifest): void {
  for (const [name, command] of Object.entries(commands)) if (addedCommands().get(name) === command) addedCommands().delete(name)
  for (const { id } of screens) addedScreens().delete(id)
}

/** Whether the app has a command by this name, one of its own or an integration's. */
export const isCommand = (name: string): boolean => isCoreCommand(name) || addedCommands().has(name)

/** The command's definition, or undefined when the app has none by this name. */
export const commandDefinition = (name: string): CommandDefinition | undefined =>
  isCoreCommand(name) ? (COMMANDS[name] as CommandDefinition) : addedCommands().get(name)

/** Every command the app has: its own, then each integration's. */
export const allCommands = (): [string, CommandDefinition][] => [...Object.entries(COMMANDS as Record<string, CommandDefinition>), ...addedCommands()]

const compiledCommandValidators = new WeakMap<TSchema, ReturnType<typeof Compile>>()

function validatorFor(schema: TSchema): ReturnType<typeof Compile> {
  let validator = compiledCommandValidators.get(schema)
  if (!validator) {
    validator = Compile(schema)
    compiledCommandValidators.set(schema, validator)
  }
  return validator
}

/** Whether `args` fit the command, with the first reason they do not. */
export function checkArguments(name: string, args: unknown): ArgumentCheck {
  const definition = commandDefinition(name)
  if (!definition) return { ok: false, code: 'unknown-command', message: `There is no command named "${name}".` }

  const { args: schema, rule } = definition
  const validator = validatorFor(schema)
  if (validator.Check(args)) {
    const broken = rule?.(args as Record<string, unknown>)
    return broken ? { ok: false, code: 'invalid-arguments', message: `${name}: arguments ${broken}.` } : { ok: true }
  }

  // Even unexpected property names can contain the worker code. Never quote a rejected pairing request.
  if (name === 'pool.pair') return { ok: false, code: 'invalid-arguments', message: 'Enter the machine’s SSH address, such as hobkin@box or an ssh config alias, never root, and optionally a lowercase name.' }

  // The most specific error names the argument. An extra property is reported on the object that holds it.
  const errors = validator.Errors(args)
  const error = errors.find(({ keyword }) => keyword === 'additionalProperties') ?? errors.find(({ instancePath }) => instancePath) ?? errors[0]
  const extra = (error?.params as { additionalProperties?: string[] } | undefined)?.additionalProperties
  const where = error?.instancePath ? error.instancePath.slice(1).replaceAll('/', '.') : 'arguments'
  const reason = extra?.length ? `must not have "${extra.join('", "')}"` : (error?.message ?? 'do not fit the command')
  return { ok: false, code: 'invalid-arguments', message: `${name}: ${where} ${reason}.` }
}
