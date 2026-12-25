import type { Static, TSchema } from 'typebox'
import type { ReviewList, ReviewStatus } from '#shared/review/status.ts'
import type { PullRequest } from '#shared/protocol/pulls.ts'
import type { GlossKind, ReplyRole, ReplySurface } from '#shared/protocol/replies.ts'
import type { CommandOutcome } from './commands.ts'
import type { GhCall } from './review/gh.ts'
import type { WorkApp } from './work.ts'

/**
 * What an integration's host part is given and what it gives back (_specs/065-integration-drops). The folder's
 * `host.ts` default-exports a `HostPartFactory`. The host calls it once at start, with a context of its own, and never
 * imports anything else of the folder. Everything an integration does in the host goes through these two shapes.
 */

/** Who ran a command: a click or a key in the window, or hobkin through its `client` tool. */
export type CommandSource = 'window' | 'hobkin'

export interface CommandCall {
  name: string
  /** As checked against the command's schema. */
  args: unknown
  from: CommandSource
}

export interface CommandDone extends CommandCall {
  outcome: CommandOutcome
}

/**
 * One tool call of an agent, as the host sees it: in hobkin's main conversation (`agent` is `#main`) or in a run, by
 * the run's id. Each call is given when it starts and once more when it ends.
 */
export interface ToolCall {
  agent: string
  /** The call's id, unique within its agent. */
  id: string
  /** The tool's name, such as `bash` or `client`. */
  name: string
  /** Its arguments: the main conversation's as Pi gave them, a run's as the JSON text hobkin keeps for it. */
  args: unknown
  state: 'running' | 'completed' | 'failed'
  /** What it gave back, as text, once it has ended. A run's may be cut in the middle, as its feed keeps it. */
  output?: string
}

/** A pull request the host saw merge, by its address, or by its repository and number. */
export interface Merged {
  url?: string
  repo?: string
  number?: number
}

/** Which of hobkin's agents a tool goes to: the main conversation, its runs (routines, Work, sessions), or a durable hobkin's turns. */
export type ToolAgents = 'main' | 'runs' | 'durable'

/** What a tool's `execute` is told of the call. */
export interface ToolRun {
  /** The agent that called it: `#main` for the main conversation, or the run's id. */
  agent: string
  /** The call's id, unique within its agent. */
  id: string
  signal?: AbortSignal
}

/** What a tool gives the agent: its words, and whether the call failed. */
export type ToolAnswer = string | { text: string; failed?: boolean }

/**
 * A tool an integration gives agents (_specs/065-integration-drops). The host names it `<id with _ for ->_<name>`, so
 * `find_pull` of `github` is `github_find_pull`. Its `execute` runs in the host, and what it returns is what the agent
 * reads. One that throws is read as a failed call with the reason.
 */
export interface AgentTool<Parameters extends TSchema = TSchema> {
  /** Its own short name: lowercase letters, digits and `_`, starting with a letter. */
  name: string
  /** What it does and when to use it, as the agent reads it. */
  description: string
  parameters: Parameters
  /** Which agents get it. All three when left out. */
  agents?: readonly ToolAgents[]
  execute(args: Static<Parameters>, run: ToolRun): ToolAnswer | Promise<ToolAnswer>
}

/** A tool as a call names it, in the agent's own name for it, with its arguments. */
export interface HookedCall {
  agent: string
  id: string
  /** The tool's name as the agent knows it: `bash`, or `github_find_pull`. */
  name: string
  args: Record<string, unknown>
}

/**
 * Hooks on the calls of the tools a part names, or of every tool. Hooks run in folder order: the first refusal wins,
 * and changed arguments pass to the next hook. One that throws or has not answered in 10 seconds lets the call through
 * as it was, and the host logs why, unless `failClosed` says the call must be refused when the hook fails.
 */
export interface ToolHooks {
  /** The tools it hooks, by the names agents know them by, or every tool. */
  tools: readonly string[] | 'all'
  /** Before a call runs. Nothing lets it through, `{ block }` refuses it with a reason the agent reads, `{ args }` runs it with other arguments. */
  before?(call: HookedCall): void | { block: string } | { args: Record<string, unknown> } | Promise<void | { block: string } | { args: Record<string, unknown> }>
  /** After a call ended: what the agent reads instead, and whether it counts as failed. Nothing changes it. */
  after?(call: HookedCall, result: { text: string; failed: boolean }): void | { text?: string; failed?: boolean } | Promise<void | { text?: string; failed?: boolean }>
  failClosed?: boolean
}

/** An agent's finished reply, or the user's own message, as the user reads it (_specs/093-reply-glosses). */
export interface Reply {
  /** Its Markdown, as the agent or the user wrote it. */
  text: string
  /** Where the user reads it: hobkin's main conversation (`main`), a durable hobkin (`durable`), or the main conversation's History (`history`). */
  surface: ReplySurface
  /** Whose words: an agent's (`assistant`) or the user's own (`user`), which a part may correct with fixes. */
  role: ReplyRole
}

/** Words of a reply and what draws in their place. The host adds which integration gave it. */
export interface ReplyGloss {
  /**
   * The words as the agent wrote them, inside one run of the reply's plain words: never in code, a link, or across bold
   * or italics. The window looks for them in reading order, and leaves out a gloss it does not find.
   */
  text: string
  /** What draws in their place. */
  shown: string
  /** What the hover card says. The words as written when left out. */
  note?: string
  /** The language of `shown`, as a BCP 47 tag such as `fr-CA`. */
  lang?: string
  /** False keeps Play off this gloss when the part can speak. */
  say?: boolean
  /**
   * `fix` marks a mistake in the user's own words: they stay as written, marked, and the hover card gives `shown` as the
   * better words and `note` as why. A gloss (the default) draws `shown` in their place.
   */
  kind?: GlossKind
}

/**
 * How a part changes the way agents' finished replies show the user (_specs/093-reply-glosses): it names words of a
 * reply and what draws in their place, and the window keeps the words as written a hover away. The reply itself never
 * changes, for the agent or anywhere it is kept.
 */
export interface ReplyHooks {
  /** Changes whenever `dress` would answer differently for the same reply, such as after the user changes a setting. The windows then ask again. Read on every publish, so keep it cheap. */
  version(): string
  /**
   * The glosses of one reply or of one of the user's own messages (`reply.role`), in reading order, or nothing to show
   * it as written. Given 45 seconds, then `signal` aborts.
   */
  dress(reply: Reply, signal: AbortSignal): readonly ReplyGloss[] | null | void | Promise<readonly ReplyGloss[] | null | void>
  /** A gloss's shown words as speech: audio as base64 WAV. With it, the hover card offers Play. Given 30 seconds. Throw to refuse, with a reason the user reads. */
  say?(words: { text: string; lang: string | null }, signal: AbortSignal): { audio: string; type?: string } | Promise<{ audio: string; type?: string }>
}

export interface HostReviews {
  prepare(id: string, flags?: { refresh?: boolean; changeReview?: boolean }): ReviewStatus
  stop(id: string, reason?: string): ReviewStatus
  status(id: string): ReviewStatus
  list(): ReviewList
  onChange?(listener: () => void): () => void
}

/** A local agent on a temporary, tool-free branch or real session conference turn. An empty project denotes no project context. */
export interface RestrictedMember {
  id: string
  name: string
  project: string
  engine: 'pi' | 'claude'
  model: string
  effort: string
  percent: number
  turns?: number
}

export interface PreparedTurn { id: string; turn: number; sha256: string }

export interface RestrictedGroup {
  /** Only a bundled report-only room can bind owner-selected results to private opening calls. */
  preparedOpening?(pins: readonly PreparedTurn[]): Promise<RestrictedGroup['ask']>
  members: RestrictedMember[]
  ask(id: string, system: string, prompt: string, signal: AbortSignal, meta?: { label?: string }): Promise<{ text: string; model: string; effort: string }>
  compact(id: string, notes: string, signal: AbortSignal): Promise<void>
  /** Only the bundled room may ask main Hobkin for a single, tool-free report job. Resolves at handoff. */
  delegateReport?(brief: {
    room: string; title: string; goal: string; outputs: string[]; asOf: string
    perspectives: { role: string; agenda: string; inspected?: number }[]
    source?: string; reviewed: string
  }, signal: AbortSignal): Promise<void>
  /** Only a bundled, opted-in conference can return volunteered steps to the original chats. */
  release(outcome: string, followUp?: { room: string; steps: { id: string; decision: string; step: string }[] }): Promise<void>
}

export interface RestrictedAgents {
  list(): RestrictedMember[]
  subscribe(listener: () => void): () => void
  reserve(project: string, ids: string[], policy?: { isolated?: boolean; reportOnly?: boolean }): Promise<RestrictedGroup>
}

/** A live local durable agent eligible to participate in Conference Room without any read-only lock. */
export interface ConferenceMember {
  id: string
  name: string
  project: string
  engine: 'pi' | 'claude' | 'antigravity'
  model: string
  effort: string
  state: 'waiting' | 'working'
  percent: number
  turns: number
}

export interface ConferenceTurnRequest {
  room: string
  title: string
  label: string
  prompt: string
  signal: AbortSignal
}

export interface ConferenceTurnResult {
  status: 'completed' | 'failed' | 'interrupted'
  text: string
  error?: string
}

export interface ConferenceFacilitatorRequest {
  system: string
  prompt: string
  signal: AbortSignal
}

export interface ConferenceReportBrief {
  room: string
  title: string
  goal: string
  outputs: string[]
  asOf: string
  perspectives: { role: string; agenda: string }[]
  reviewed: string
}

/** One subagent spawned by a leading agent, with verified session-restorability facts. */
export interface SwarmCandidate {
  /** Stable id for this subagent run (e.g. `${team}/${name}/${runId}`). */
  key: string
  /** Parent durable agent id (`a1b2c3d4`) or `main` that spawned it. */
  parentId: string
  name: string
  role: string
  cwd: string
  engine: 'pi' | 'claude' | 'antigravity' | 'unknown'
  model: string
  effort: string
  status: 'completed' | 'failed' | 'running' | 'unknown'
  /** What the agent was asked and what it produced/changed. */
  task: string
  summary: string
  changedPaths?: string[]
  /** True ONLY when the subagent's real session file exists on disk and can be restored intact. */
  restorable: boolean
  /** Human-readable reason when restorable is false. */
  unrestorableReason?: string
  /** Opaque host-verified session pointer (never trusted from user/agent input). */
  sessionKind?: 'pi' | 'claude'
  completedAt?: number
}

export interface RestoredSwarmAgent {
  key: string
  /** Newly created durable agent id (8 hex chars, no `durable:` prefix). */
  id: string
  name: string
}

/** Interactive durable agent bridge for bundled Conference Room: full tools intact, no read-only lock, plus high-tier facilitator helper. */
export interface ConferenceAgents {
  list(): ConferenceMember[]
  subscribe(listener: () => void): () => void
  send(id: string, request: ConferenceTurnRequest): Promise<ConferenceTurnResult>
  facilitate(request: ConferenceFacilitatorRequest): Promise<{ text: string; model: string; effort: string }>
  delegateReport(brief: ConferenceReportBrief, signal: AbortSignal): Promise<void>
  hasReport?(roomId: string): Promise<boolean>
  listSwarm?(parentId: string): Promise<SwarmCandidate[]>
  restoreSwarm?(parentId: string, keys: readonly string[], signal: AbortSignal): Promise<RestoredSwarmAgent[]>
}

export interface HostContext {
  readonly reviews?: HostReviews
  /** The integration's id, its folder's name. */
  readonly id: string
  /** A live host: the user's own hobkin and the real services. A scripted host, for development and tests, is not. */
  readonly live: boolean
  /** gh, when this host may run it: a live host, or a scripted one started with `--github`. Absent otherwise. */
  readonly gh?: GhCall
  /** What a test hands this integration (`HostOptions.integrationOptions[id]`). Empty otherwise. */
  readonly options: Readonly<Record<string, unknown>>
  log(line: string): void
  /** Its state changed: the host asks `state()` again and sends it to the windows when it differs. */
  changed(): void
  /** Notify followed lists without publishing a new global window snapshot. */
  phoneChanged?(): void
  /** A window is connected now. */
  connected(): boolean
  /** hobkin's application. Throws `Unavailable`, with the reason, while hobkin is not open in this host. */
  hobkin(): WorkApp
  /** Local waiting agents only. A reservation forbids ordinary turns until released. */
  restrictedAgents?(): RestrictedAgents
  /** Only the bundled, opted-in Conference Room: ordinary turns of the user's local durable agents, which stay free. */
  conferenceAgents?(): ConferenceAgents
  /** The folder hobkin's home data is in. Throws `Unavailable` while hobkin is not open. */
  dataRoot(): string
  /** Serves a local file or folder over a keyed loopback Canvas URL for `owner`, keeping `file://` off remote pages. */
  openLocalFile?(owner: string, filePath: string): { url: string; title: string | null }
  /** The `work` key of hobkin's snapshot as it is now, or undefined before hobkin has one. A new object each time it changes. */
  snapshotWork(): unknown
  /** The host’s existing Work screen projection, including resolved repository and queue identity. */
  snapshotWorkView?(): import('#shared/protocol/work.ts').WorkState | null
  /**
   * Starts one run of this integration's workflow (`workflows/<name>.md`) now, with `input` in the run's context as
   * `input`. Answers the run's id. Throws `Unavailable`, with the reason, when hobkin is not open, its runtime has no
   * workflows, or the workflow is unknown or turned off.
   */
  startWorkflow(name: string, input?: unknown): Promise<{ run: string }>
  /**
   * One question to the model the user's Fast tier runs on, at its thinking up to low, with no tools and no conversation:
   * what it answered, or null when no model can be asked. It runs on the user's own model plan, so ask only for what
   * the user turned on. Gives up after 60 seconds. Absent on a host with no models.
   */
  ask?(question: { system: string; prompt: string; signal?: AbortSignal }): Promise<string | null>
}

/** A deliberately small read-only selector grammar, never a command argument or dispatch target. */
export type OperatorCollectionQuery = Readonly<
  | { op: 'list'; project?: string; order?: 'newest' | 'oldest' }
  | { op: 'show'; repo: string; number: number; head?: string }
>

/** A bundled part's pure cached list/show projection. No refresh, effects, or secret/config data. */
export interface OperatorCollection {
  read(query: OperatorCollectionQuery): unknown | Promise<unknown>
}

/** Everything is optional: an integration gives only what it uses. */
export interface HostPart {
  /** Only the bundled Conference Room: public, redacted lists outside the global state and command catalog. */
  phoneConferences?(id?: string): import('./remote/lists.ts').ListContent
  /** Read-only operator collections, keyed by their exact integration-qualified IDs. Bundled parts only. */
  operatorCollections?: Readonly<Record<string, OperatorCollection>>
  /** Its slice of the state: sent to every window whole whenever it differs, and with every reset. JSON only, and nothing secret. */
  state?(): unknown
  /** One handler for each command of its manifest, by the command's full name. Its arguments are checked before it is called. */
  handlers?: Readonly<Record<string, (args: never) => unknown>>
  /** Called once the host is serving. */
  start?(): void
  /** A synchronous reason the user must finish an operation before disabling the part. Never blocks shutdown. */
  pauseBlocker?(): string | undefined
  /** Called once as the host stops. */
  close?(): void
  /** Tools it gives hobkin's agents, run in the host. With none, and no hooks, no agent loads anything new. */
  tools?: readonly AgentTool<any>[]
  /** Hooks on the tool calls of any agent. */
  toolHooks?: ToolHooks
  /** Before every command the host runs, its own included. Throwing `Unavailable` refuses the command with that reason. */
  beforeCommand?(call: CommandCall): void | Promise<void>
  /** After every command the host ran, with how it ended. What it throws is logged and changes nothing. */
  afterCommand?(call: CommandDone): void
  /** Every tool call of every agent the host sees, when it starts and when it ends. What it throws is logged and changes nothing. */
  onToolCall?(call: ToolCall): void
  /**
   * A pull request that left the open ones: merged through the app (Change Review's verdict), or merged or closed
   * elsewhere, as the host's watch of the pull requests hobkin opened saw it.
   */
  onMerged?(pull: Merged): void
  /** The open pull requests it knows, for Change Review's background (spec 053). Made-up ones say `sample` and are never reviewed. */
  pulls?(): { mine: readonly PullRequest[]; waiting: readonly PullRequest[]; sample: boolean } | null
  /** How it changes the way agents' finished replies show the user (_specs/093-reply-glosses). */
  replies?: ReplyHooks
}

export type HostPartFactory = (context: HostContext) => HostPart | Promise<HostPart>

/** Types a tool's arguments from its schema. */
export const defineTool = <Parameters extends TSchema>(tool: AgentTool<Parameters>): AgentTool<Parameters> => tool
