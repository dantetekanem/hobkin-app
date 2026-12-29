import type { Verdict } from '../review/verdict.ts'
import type { StartupForceReceipt, StartupTarget } from '../commands/registry.ts'
import type { AppearanceRequest } from './appearance.ts'
import type { KeptThemes } from './theme-history.ts'
import type { ActivitySteps } from './activity.ts'
import type { IntegrationsState } from '../integrations/wire.ts'
import type { CanvasState } from './canvas.ts'
import type { MessageOp } from './message-ops.ts'
import type { ModelsState } from './models.ts'
import type { Nudge } from './nudge.ts'
import type { PendingQuestion } from './question.ts'
import type { ProofsState } from './proofs.ts'
import type { LudicrousState } from './ludicrous.ts'
import type { WidgetsState } from './widgets.ts'
import type { RepliesFacts } from './replies.ts'
import type { SignInState } from './signin.ts'
import type { HexProgress, HexState } from './setup.ts'
import type { WireSnapshot } from './snapshot.ts'
import type { ShownMessage } from './timings.ts'
import type { TurnEvent } from './turn.ts'
import type { UiDriveReceipt, UiDriveRequest } from './ui-drive.ts'
import type { WorkState } from './work.ts'

/** JSON messages over one WebSocket. See _specs/000-product/architecture.md, "Protocol between UI and host". */
export const PROTOCOL_VERSION = 1

/** What Hobkin takes as images in one message. */
export interface ImageLimits {
  /** How many images one message holds. */
  images: number
  /** The largest image, in bytes. */
  imageBytes: number
}

/** Who holds the home. One process owns a home at a time. */
export type OwnerState = { startup?: { target: StartupTarget | null; receipt: StartupForceReceipt | null } } & (
  /** Hobkin is still opening. */
  | { state: 'opening' }
  /** This host owns the home and Hobkin is running in it. `limits` are Hobkin's own, so the UI can refuse a file before sending it. */
  | { state: 'live'; limits: ImageLimits }
  /** Hobkin could not open, or another process holds the home's lock and the host looks again until it lets go. */
  | { state: 'failed'; message: string }
)

/** An admitted folder integration, including one the user has paused. Separate from Pi's MCP servers. */
export interface IntegrationCatalogEntry {
  id: string
  /** An opt-in bundled integration, shown in Settings even while off. */
  experimental?: true
  /** Only a running bundled part with a validated private activity read. */
  agentActivity?: true
  name: string
  line: string
  running: boolean
}

export type ReviewedScreen = import('../integration/manifest.ts').IntegrationScreen & { integration: string; url: string }

export interface HelloMessage {
  reviewedScreens?: readonly ReviewedScreen[]
  type: 'hello'
  protocol: typeof PROTOCOL_VERSION
  /** The folder Hobkin's data lives in. */
  home: string
  /** `scripted` answers with canned replies and spends nothing. */
  model: 'scripted' | 'live'
  owner: OwnerState
  signIn: SignInState
  /** The providers Pi knows and the models it can use now. Null until Pi has said. */
  models: ModelsState | null
  /** Where the user left off. Filled by `014-continuity`. */
  viewState: unknown
  /** This host takes the window's timings (`timings.ts`): `sentAt` on a send, and `shown`. A host from before says nothing and is sent neither. */
  timings?: true
  /** This host takes `watch` (`WatchMessage`). A host from before says nothing and closes the socket on a message it does not know. */
  watch?: true
  /** This host can serve local owner controls for remote voice (`POST /remote-voice/owner`). */
  remoteVoice?: true
  /** Only the installed Mac app offers optional Hex dictation. */
  hex?: HexState
  hexProgress?: HexProgress
}

/**
 * The query a window adds to the socket address to say what it reads (`?reads=tails,extend`): `tails`, a job it does not
 * watch as its tail (`tailOf` in `activity.ts`), and `extend`, words and output that only grew as what was added. A host
 * from before ignores it, and a window from before sends none and gets every feed whole.
 */
export const READS_PARAM = 'reads'

/** Every job whose whole steps the window shows, `#main` for the main chat's own. Sent after a hello that says `watch`, and whenever the set changes. */
export interface WatchMessage {
  type: 'watch'
  jobs: string[]
}

export interface StateMessage {
  type: 'state'
  /** Goes up by one with every state message of a connection's host. */
  rev: number
  /** Forget everything held so far before applying this message. */
  reset?: true
  /** Top-level keys of Hobkin's snapshot that changed, with their new values. */
  set?: WireSnapshot
  /** Keys that left the snapshot. */
  unset?: string[]
  /** On an ordered connection reading reports, replace this span of the previous filtered list. Resets always use set. */
  reportEdit?: { from: number; remove: number; rows: unknown[] }
  /** Changes to the conversation. */
  messages?: MessageOp[]
  /** Changes to the jobs' activity (`jobActivity`), a job and an entry at a time. A host from before this sends the whole key in `set`. */
  activity?: ActivitySteps
  owner?: OwnerState
  signIn?: SignInState
  /** The whole models slice, whenever any of it changed. */
  models?: ModelsState
  /** Each integration's own state by its id (spec 064), whole per integration whenever it differs and with every reset. An id missing from a reset is an integration this host does not run. */
  slices?: Record<string, unknown>
  /** All admitted folder integrations, sent on changes and resets. Older hosts omit this. */
  integrationCatalog?: readonly IntegrationCatalogEntry[]
  /** Reviewed pages of the currently running integrations. Older hosts send these only in hello. */
  reviewedScreens?: readonly ReviewedScreen[]
  /** The MCP servers in Pi's configuration with their state, secrets hidden, whole, whenever any of it changed and with every reset. */
  integrations?: IntegrationsState
  /** Work mode as the Work screen draws it, whole, whenever any of it changed and with every reset. Null once Hobkin's snapshot has none. */
  work?: WorkState | null
  /** The canvas panel: open or closed and the page it shows, whole, whenever it changed and with every reset. */
  canvas?: CanvasState
  /** Each durable Hobkin's canvas, by the Hobkin's id, whole, whenever any changed and with every reset. `canvas` stays the main Hobkin's. */
  canvases?: Record<string, CanvasState>
  /** A one-shot instruction for the window (navigate or draft), sent only when it is new, never on a reset. */
  nudge?: Nudge
  /** The latest validated theme request, sent on changes and resets. */
  appearance?: AppearanceRequest | null
  /** The kept custom themes, whole, whenever they changed and with every reset. Left out by a host from before them. */
  themes?: KeptThemes
  /** TLA+ proof runs: the ones running and the 20 most recent, whole, at most twice a second per run, and with every reset. Left out by a host from before them. */
  proofs?: ProofsState
  /** Ludicrous mode's run and the machine tiers, whole, at most once a second, and with every reset. Left out by a host from before it. */
  ludicrous?: LudicrousState
  /** Home's board and its command widgets' last runs (078-home-widgets), whole, whenever it changed and with every reset. Left out by a host from before it. */
  widgets?: WidgetsState
  /** Whether integrations change how replies show, and their version (093-reply-glosses), whenever it changed and with every reset. Left out by a host from before it. */
  replies?: RepliesFacts
}

export interface TurnMessage {
  type: 'turn'
  /** Goes up by one with every event, so a gap shows. */
  seq: number
  event: TurnEvent
}

/** The question Hobkin is asking now, or null once it is answered, put off or timed out. Sent on every change and to each new connection. */
export interface AskMessage {
  type: 'ask'
  question: PendingQuestion | null
}

/** A completed review action confirmed by the user from that review's agent. Never replayed on reconnect. */
export interface ReviewActionMessage {
  type: 'review-action'
  id: string
  head: string
  verdict: Verdict
  message: string
  /** The host accepted a merge that still waits. Never show it as merged. */
  mergeWaiting?: boolean
}

export interface CommandMessage {
  type: 'command'
  /** Chosen by the sender. The result carries it back. */
  id: string
  name: string
  args?: unknown
}

export type CommandFailure = 'unknown-command' | 'invalid-arguments' | 'unavailable' | 'failed'

export type ResultMessage =
  | { type: 'result'; id: string; ok: true; value: unknown }
  | { type: 'result'; id: string; ok: false; error: { code: CommandFailure; message: string } }

/** What the user is doing, for Hobkin's presence rules. */
export interface PresenceMessage {
  type: 'presence'
  /** The window has focus. */
  focused: boolean
  /** The message input holds text. */
  typing: boolean
}

/** A new failed agent request. Not part of state, never replayed, and carries no provider error content. */
export interface AgentRequestFailedMessage {
  type: 'agent-request-failed'
}

export type HostMessage = HelloMessage | { type: 'hex'; state: HexState; progress?: HexProgress } | StateMessage | TurnMessage | AskMessage | ResultMessage | ReviewActionMessage | AgentRequestFailedMessage | UiDriveRequest
export type ClientMessage = CommandMessage | PresenceMessage | ShownMessage | WatchMessage | UiDriveReceipt

/** Close codes the host uses. 4000 to 4999 are free for applications. */
export const CLOSE = {
  /** The message was not valid JSON or not a known message. */
  badMessage: 4400,
  /** The host is shutting down. */
  hostClosing: 4410,
} as const
