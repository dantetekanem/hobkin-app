/**
 * The parts of Hobkin the host calls, typed here because Hobkin ships plain JavaScript.
 * Paths and signatures are those of `packages/hobkin` at commit a78669a. Hobkin stays the owner of all of it.
 */

declare module 'hobkin/src/cli/astra-persistent-extension.mjs' {
  export function supportsPersistent(model: { id: string; provider: string; api?: string; baseUrl?: string }): boolean
}

declare module 'hobkin/src/cli/application.mjs' {
  import type { ExecutionTarget, StopExecutionArgs, StopExecutionReceipt } from '#shared/commands/registry.ts'
  import type { HobkinConversation, HobkinEngine, HobkinMode, HobkinReach, HobkinSummary } from '#shared/protocol/hobkins.ts'
  import type { PoolTarget, PoolWorkspace } from '#shared/protocol/pool.ts'
  import type { StopControlTarget } from '#shared/protocol/snapshot.ts'
  import type { QuestionStep, StepReply } from '#shared/protocol/question.ts'

  /** The durable Hobkins (034-durable-hobkins). A refusal is a thrown Error with a plain sentence. */
  /** How the user's message waits for an agent's turn in flight, as Pi's keys queue it: Enter, Alt+Enter, Control+Enter. */
  export type TalkQueue = 'steer' | 'follow-up' | 'interrupt'
  /** A message given back unread, as the user typed it, with the id of the note it was, if any. */
  export interface TakenBack {
    text: string
    noteId?: string
  }

  /** Native-only creation evidence; not part of the launch command response. */
  export type HobkinCreation = { id: string; run: string | null; createdAt: string }

  export interface DurableHobkins {
    /** Resolve a tier before changing an individual conversation, without editing the tier. */
    binding?(engine: Extract<HobkinEngine, { kind: 'tier' }>): { model?: string | null }
    /** With no `text` it starts waiting, and `run` is null: its first turn is the first message sent to it. */
    start(args: { cwd: string; engine: HobkinEngine; text?: string; title?: string; mode?: HobkinMode }, onCreated?: (creation: HobkinCreation) => void): Promise<{ id: string; run: string | null }>
    /** Separate entry: an older runtime must not discard the external selection and run locally. */
    startOnCompute?(args: { cwd: string; engine: HobkinEngine; text?: string; title?: string; machine?: PoolTarget; subagentMachine?: PoolTarget }): Promise<{ id: string; run: string | null }>
    /** Old runtimes that ignore workspace fields must not silently select an ordinary chat. */
    startWorkspaceOnCompute?(args: { cwd: string; engine: HobkinEngine; text?: string; title?: string; machine: PoolTarget; workspace: PoolWorkspace }): Promise<{ id: string; run: string | null }>
    /** Atomically updates the native records and refreshes the runtime's record cache. */
    change?<T>(update: (records: Record<string, { engine: HobkinEngine }>) => T): Promise<T>
    /**
     * `sentAt` is when the user sent the words, on the window's clock, for the timing of the turn. `queue` is how they wait
     * for a working Hobkin's turn; an interrupting message gives back what that turn never read (`unsent`).
     */
    say(id: string, args: { text: string; connected?: () => boolean; noteId?: string; sentAt?: number; images?: ImageContent[]; queue?: TalkQueue }): Promise<{ started: boolean; queued: boolean; run: string; unsent?: TakenBack[] }>
    /** Accepts external turns only through the live window's command, not agent messages or a scheduler. */
    sayOnCompute?(id: string, args: Parameters<DurableHobkins['say']>[1], expectedWorker: PoolTarget): ReturnType<DurableHobkins['say']>
    subagent?(id: string, run: string, target: { action: 'message' | 'interrupt' | 'stop'; lifecycle: string; name: string; text?: string }): Promise<{ message: string }>
    /** What waits for a working Hobkin's turn, as the user typed it, taken out of Pi's queue. Absent in a runtime from before. */
    takeBack?(id: string): Promise<{ unsent: TakenBack[] }>
    reopen?(id: string): Promise<{ ok: true }>
    end(id: string): Promise<{ ok: true }>
    /** With `idle` it ends only a Hobkin that does nothing: one with a turn in flight goes on, and `ok` is false. Once `signal` is aborted it ends nothing. */
    end(id: string, how: { idle?: boolean; signal?: AbortSignal }): Promise<{ ok: boolean }>
    rename(id: string, title: string): Promise<HobkinSummary>
    /** The Hobkins named only by their first message, each with the words a better title is made from. */
    toTitle(): Promise<{ id: string; words: string[] }[]>
    /** A title made for it, taken once and never over a name the user gave. Answers with the Hobkin as it is now. */
    retitle(id: string, title: string): Promise<HobkinSummary>
    seen(id: string): Promise<{ ok: true }>
    /** The window says this Hobkin's page is on screen. Absent in a runtime from before. */
    pageShown?(id: string): Promise<{ ok: true }>
    /** Absent in a runtime from before a Hobkin's model could change from its message box. */
    changeEngine?(id: string, change: { model?: string; effort?: string }): Promise<{
      /** A Hobkin on Claude Code or Antigravity stays on it, with one of its models and levels. */
      engine:
        | { kind: 'pi'; model: string; effort: string }
        | { kind: 'claude'; model?: string; effort?: string }
        | { kind: 'antigravity'; model?: string; effort?: string }
      turn: null | { run: string; took: true; model: string | null; effort: string | null } | { run: string; took: false; reason: string }
    }>
    continueInProject?(id: string, args: { fromRun: string; cwd: string; revision: string; task: string; expectedWorker?: PoolTarget; testing?: boolean; subagentMachine?: PoolTarget; experiment?: { project: string; worktree?: string; pin: string }; assertCurrent?: () => void }): Promise<{ id: string; run: string | null }>
    handoffToAntigravity?(id: string, args: { fromRun: string; model?: string; effort?: string }): Promise<{ id: string; run: string; engine: { kind: 'antigravity'; model?: string; effort?: string } }>
    read(id: string): Promise<HobkinConversation>
    image?(id: string, run: string, row: string, ordinal: number): Promise<unknown>
    /**
     * The main Hobkin's message to one, never the user's words. While it waits they start its next turn, recorded as
     * from the main Hobkin; while it works they reach the turn in flight when its runner supports mid-turn messages
     * (`run` names that turn), or wait for that turn to end (`run` is null). Absent in a runtime from before messages
     * between Hobkins.
     */
    tell?(id: string, args: { text: string }): Promise<{ started: boolean; queued: boolean; run: string | null }>
    /** Every durable Hobkin the main Hobkin can message, newest first. */
    reach?(): Promise<{ hobkins: HobkinReach[] }>
    /** The durable Hobkin whose running turn holds a token, or null. Absent in a runtime from before `hobkin review`. */
    turnOf?(token: string): { id: string; title: string; run: string } | null
  }

  export interface HobkinSnapshot {
    hobkins?: HobkinSummary[]
    messages?: unknown[]
    reports?: unknown[]
    presentation?: { hiddenMessageIds?: string[]; clearedAt?: string }
    stopControls?: { targets: StopControlTarget[] }
    savedAt?: string
    [key: string]: unknown
  }

  /** What Hobkin asks the user. `whenQuiet` questions wait for nobody and may be skipped. */
  export interface QuestionRequest {
    /** Trusted runtime-only identity of a pending filed decision; independent asks omit it. */
    requestId?: string
    question: string
    choices: { value: string; label: string }[]
    other?: boolean
    whenQuiet?: boolean
    waitMs?: number
    inChat?: boolean
    /** Questions asked in a row on one sheet, this one first, answered with one reply for each (022-questions). */
    steps?: (Omit<QuestionStep, 'other'> & { other?: boolean })[]
  }

  /**
   * A choice's value, the user's own words, one reply for each step of questions asked in a row, null for none, or
   * undefined when it could not be asked.
   */
  export type QuestionAnswer = string | { typed: string } | StepReply[] | null | undefined

  export interface MainSessionOptions {
    root: string
    config: HobkinConfig
    saved: unknown
    fresh: boolean
    [key: string]: unknown
  }

  /** The surface of Pi's session that the host reads. Pi's own session has much more. */
  export interface MainSession {
    sessionId: string
    subscribe(listener: (event: PiSessionEvent) => void): () => void
    [key: string]: unknown
  }

  export interface PiSessionEvent {
    type: string
    [key: string]: unknown
  }

  export interface HobkinConfig {
    main: { cwd: string; model: string | null; effort: string }
    /** The checks, and the routines that name no model. */
    background?: { harness?: string; model: string | null; effort: string }
    launcher?: unknown
    providerExtensions?: Record<string, string>
    [key: string]: unknown
  }

  /** An image Hobkin holds as a private file until its message goes. */
  export interface ImageHandle {
    file: string
    mimeType: string
  }

  /** An image as Pi takes it with a message: its bytes in base64. */
  export interface ImageContent {
    type: 'image'
    data: string
    mimeType: string
  }

  /** What Hobkin reads images from. The terminal app passes the system clipboard. */
  export interface ClipboardSource {
    getImage(): Promise<Uint8Array | null | undefined>
    getText(): Promise<string>
    getFilePaths?(): Promise<string[]>
  }

  export interface MainStartup {
    token: string
    fresh: boolean
    child: { closed: Promise<unknown>; force(): unknown } | null
    closed: boolean
    done: boolean
    installed: boolean
    error: unknown
    signal: AbortSignal
    cancel(): void
    settled: Promise<void>
    persistence: import('#shared/commands/registry.ts').StartupForceReceipt['persistence']
  }

  export interface OpenOptions {
    /** Synchronous installed-owner check at the final transfer of a durable window grant. */
    canDispatchWindowGrant?: (app: HobkinApplication) => boolean
    onMainStartup?: (startup: MainStartup) => void
    clipboard?: ClipboardSource
    createMain?: (options: MainSessionOptions) => Promise<MainSession>
    runHarness?: (request: HarnessRequest, options?: unknown) => Promise<unknown>
    /** Whether the harness given takes a request to start a durable Hobkin's process ahead of its turn. Hobkin's own does. */
    harnessWarms?: boolean
    /** This host understands pinned local job requests at the native Claude adapter. */
    claudeSessionPins?: boolean
    /** This host understands Antigravity and durable (--keep) engine pin session requests. */
    sessionEnginePins?: boolean
    /** Resolves external tier overrides or explicit engine pins for `hobkin session --keep` durable Hobkins. */
    resolveKeptEngine?: (input: {
      tier: string
      effort?: string
      selection?: { engine: 'claude' | 'antigravity'; model?: string; effort?: string } | { engine: 'pi'; model: string; effort: string }
    }) => {
      engine: { kind: 'tier'; tier: string; effort?: string } | { kind: 'pi'; model: string; effort: string } | { kind: 'claude' | 'antigravity'; model?: string; effort?: string }
      selectedTier?: string
    }
    sessionDependencies?: unknown
    askQuestion?: (request: QuestionRequest, signal?: AbortSignal) => Promise<QuestionAnswer>
    showDone?: (row?: unknown) => void
    showRow?: (target: { tab: string; report?: unknown }) => void
    presence?: () => { seenAt: number; away: boolean; occupied: boolean }
    /** The user's iPhone (104-phone-notifications): whether it takes messages now, and one agent's words for it, answered with what became of them. A runtime from before ignores it. */
    phone?: { ready: () => boolean; tell: (from: { id: string; title: string }, words: string) => Promise<string> }
    onChange?: (snapshot: HobkinSnapshot) => void
    /** A live agent request ended in error, before its possible retry. No history or error content. */
    onAgentRequestFailure?: () => void
    /** What the host's integrations give agents: tools, hooks on tool calls, and workflow folders (065-integration-drops). A runtime from before ignores it. */
    integrations?: object
    /** The home whose pi-extended-teams tiers Hobkin keeps equal to its own while it runs (`teams-tiers.mjs`). None keeps nothing. A runtime from before ignores it. */
    teamsHome?: string
    /** The Pi folder whose AGENTS.md Hobkin learns from when it changes, and asks about in Action Items (038-resources, A23). None learns nothing. A runtime from before ignores it. */
    piAgentDir?: string
    memoryIndex?: object | null
    fetch?: typeof globalThis.fetch
    signal?: AbortSignal
    intervalMs?: number
    now?: () => number | Date
    /** Host-owned reminder occurrence list and explicit resolution bridge for `hobkin_action_items`. */
    reminders?: {
      list(): import('hobkin/src/cli/action-item-tool.mjs').PendingReminderItem[]
      resolve(id: string, status: 'done' | 'dismissed'): Promise<unknown> | unknown
    }
  }

  export interface HarnessRequest {
    id: string
    model?: string
    effort?: string
    prompt?: string
    signal?: AbortSignal
    [key: string]: unknown
  }

  export interface OwnedLifecycle {
    register(options: {
      id: string
      binding: {
        cwd: string
        prompt: string
        model: string
        effort: string
        role: 'theme'
        parentRole: 'theme'
      }
      allowHelpers: true
      beforeSpawn: () => boolean
      customStyle: (request: unknown, signal: AbortSignal) => Promise<unknown>
    }): {
      request(request: {
        action: 'spawn'
        name: string
        allowHelpers: false
      }): unknown
      join(): Promise<unknown>
      cancel(): Promise<{ confirmed: boolean }>
    }
    snapshot(id: string): { status: string }[] | null
  }

  export class HobkinApplication {
    static open(root: string, options?: OpenOptions): Promise<HobkinApplication>
    snapshot: HobkinSnapshot
    /** Absent in a runtime from before workflows. Starts one run of a workflow (`<integration>/<name>`) now, with `input` in its context. */
    startWorkflow?(id: string, input?: unknown, verify?: (candidate?: unknown) => boolean): Promise<{ run: string }>
    /** Absent in a runtime that cannot verify a workflow at the serialized dispatch/write boundary. */
    readonly workflowObservationVersion?: number
    /** Absent in a runtime from before workflows. Turns a workflow on or off, kept in the home. */
    setWorkflowEnabled?(id: string, enabled: boolean, verify?: (candidate?: unknown) => boolean): Promise<{ id: string; enabled: boolean }>
    /** Absent in a runtime from before durable Hobkins. */
    hobkins?: DurableHobkins
    /** The configuration Hobkin opened with. Its runtime holds the same object, and reconnects with it. */
    config: HobkinConfig
    runtime: {
      fault?: Error
      ownedLifecycle: OwnedLifecycle
      /** The folder the home's data is in. */
      directory: string
      /** The main Pi session: in this process, or a child process behind a launcher. */
      main: unknown
      observedMainBrowserGuidance?(): 'native' | 'default' | 'unknown'
      /** Read-only persisted run metadata, including native Pi job ownership. */
      state(): Promise<import('./agent-history.ts').AgentHistoryState & { runs: Record<string, { kind?: string; harness?: string; harnessId?: string; scheduleId?: string; title?: string; status?: string; legacy?: boolean; result?: { sessionId?: string | null; status?: string; text?: string; error?: string } }> }>
      /** Resolves once no turn and no run is under way. */
      idle(): Promise<void>
      /** Absent in a runtime from before an agent could change its model while it works. Answers with what Pi holds now. */
      changeRun?(runId: string, change: { model?: string; effort?: string }): Promise<{ model: string | null; effort: string | null }>
      /** Gives the main session a message as it is, with none of Hobkin's notes ahead of it. */
      send(text: string, id?: string, images?: unknown[]): Promise<{ id: string; queued?: boolean }>
    }
    moods: { react(moment: { event: string; [key: string]: unknown }): void }
    /**
     * Resolves when the turn is accepted, not when it ends. During a turn the message steers it, or with `queue: 'follow-up'` waits until
     * the turn would end. `sentAt` is when the user sent it, on the window's clock.
     */
    send(text: string, report?: unknown, images?: ImageHandle[], timing?: { sentAt?: number; queue?: 'steer' | 'follow-up'; fromPhone?: boolean }): Promise<{ id: string; queued?: boolean }>
    /** Absent in a runtime from before. What waits for the running turn, as the user typed it, taken out of Pi's queue; the turn goes on. */
    dequeue?(): Promise<string[]>
    /** Absent in a runtime from before. Sends Continue as the user's message, only while the last main turn is one the user stopped. */
    cancelQuota?(id: string): Promise<boolean>
    continueStopped?(timing?: { sentAt?: number }): Promise<{ id: string; queued?: boolean }>
    messageImage(args: { sessionId: string; messageId: string; ordinal: number }): { mimeType: string; data: string } | null
    /** Takes the image on the clipboard into the draft. With no `image`, `notice` says why not. */
    pasteImage(): Promise<{ image?: ImageHandle; notice?: string; tone?: string }>
    /** The images taken into drafts. `pasteImage` is `paste` with what the main conversation can take. */
    pastedImages: {
      /** Takes the image on the clipboard, checked and shrunk, whatever Hobkin's own model can see. */
      paste(): Promise<{ image?: ImageHandle; notice?: string; tone?: string }>
      /** The images' bytes, read from their files. */
      contents(images: ImageHandle[]): ImageContent[]
    }
    /** Deletes images taken into the draft and not sent. */
    dropImages(images: ImageHandle[]): void
    /** What the user sent that the agent never read, or null when no turn was running. */
    interrupt(): Promise<string[] | null>
    stopExecution(args: Omit<StopExecutionArgs, 'target'> & Omit<ExecutionTarget, 'home' | 'epoch'>): Promise<
      Omit<StopExecutionReceipt, 'target'> & { target: Omit<ExecutionTarget, 'home' | 'epoch'> }
    >
    /** Starts a fresh main conversation. The old transcript stays on disk. */
    reset(): Promise<{ sessionId: string; sessionFile: string }>
    /** Turns learning from outcomes on or off, and says which it is now. */
    toggleLearning(): Promise<{ enabled: boolean }>
    recordReportRead(read: { id: string; dwellMs: number }): void
    /** Full Action Items & reminder controller shared with `hobkin_action_items` and Voice Mode. */
    handleActionItems?(request: import('hobkin/src/cli/action-item-tool.mjs').ActionItemRequest): Promise<Record<string, unknown>>
    refresh(): Promise<HobkinSnapshot>
    /** A refresh under way, which may have read the state before a change just made. */
    readonly refreshing?: Promise<unknown> | null
    close(options?: { letFinish?: boolean; beforeUnlock?: () => void | Promise<void> }): Promise<void>
  }

}

declare module 'hobkin/src/cli/pi-session.mjs' {
  import type { HobkinConfig, MainSession, MainSessionOptions } from 'hobkin/src/cli/application.mjs'

  export interface PiSessionDependencies {
    isolatedMain?: boolean; scriptedMain?: boolean; deferExtensionBinding?: boolean; recoverScriptedHistory?: boolean
    agentDir?: string; modelRuntime?: unknown
    createSession?: (options: Record<string, unknown>) => Promise<{ session: unknown }>
    clientBridge?: { tool: unknown; extensionPath: string }
    spawnProcess?: (command: string, args: readonly string[], options: import('node:child_process').SpawnOptions) => import('node:child_process').ChildProcess
  }
  export function openConversation(options: { root: string; config: HobkinConfig; file: string; expected: unknown }, dependencies: PiSessionDependencies): Promise<{ session: MainSession; services: Record<string, unknown> }>

  /**
   * `dependencies` is the seam Hobkin's own tests use: a session factory, an agent folder and a model runtime of their own.
   * `isolatedMain` captures a child before SDK work; configured launchers retain precedence. Recovery stays child-only.
   * With `createSession` and no `modelRuntime`, Hobkin opens no runtime and does not apply the configured model.
   */
  export function openPiSession(
    options: MainSessionOptions,
    dependencies?: PiSessionDependencies,
  ): Promise<MainSession>
}

declare module 'hobkin/src/cli/main-session-child.mjs' {
  import type { openConversation } from 'hobkin/src/cli/pi-session.mjs'
  export function runMainSessionChild(channel: NodeJS.Process, dependencies: { openSession: typeof openConversation }): Promise<void>
}

declare module 'hobkin/src/cli/priority.mjs' {
  export const TASKPOLICY: string
  /** The command through `taskpolicy -c utility` on a Mac that has it, and as it is anywhere else. */
  export function atUtilityPriority(command: string, args?: readonly string[], options?: { platform?: NodeJS.Platform; taskpolicy?: string; exists?: (path: string) => boolean }): { command: string; args: string[] }
}

declare module 'hobkin/src/cli/stay-awake.mjs' {
  /** Starts `caffeinate -i -s -w <pid>` on a Mac, which ends with that process. */
  export function stayAwake(options?: { platform?: NodeJS.Platform; pid?: number }): void
}

declare module 'hobkin/src/cli/bridge.mjs' {
  export interface BridgeContext {
    mode: string
    ui: { input(title: string, request: string, options: { signal?: AbortSignal }): Promise<string | undefined>; setStatus(key: string, value: string): void }
  }
  export const BRIDGE: string
  export function callBridge<T>(ctx: BridgeContext, request: unknown, signal?: AbortSignal): Promise<T>
  export function serveBridge(request: string, dependencies: { tools: Record<string, unknown> }, signal?: AbortSignal): Promise<unknown>
}

declare module 'hobkin/src/cli/checks.mjs' {
  export function scheduleDefinition(schedule: Record<string, unknown>): string
  export function readCheckDetail(root: string, schedule: string | Record<string, unknown>, now?: number): {
    id: string
    log: string[]
    memory: string
    memoryTruncated: boolean
    policy: { mode: 'hours' | 'runs'; hot: { runs?: number; hours?: number }; warm: { days?: number; runs?: number }; focus: 'delta' | 'threads' | 'trend' | 'ledger' }
    dream: { text: string; dreamtAt: string | null; basedOnRuns: number | null } | null
    warm: { text: string; updatedAt: string | null } | null
    hot: { runId: string; at: string; trigger: string; status: string; quiet: boolean; triage?: string; summary: string; observed?: string[]; actionsTaken?: string[] }[]
    cursor: Record<string, unknown> | null
  }
}

declare module 'hobkin/src/cli/view.mjs' {
  export function readPresentationState(root: string): { version: 1; hiddenMessageIds: string[]; clearedAt?: string }
  /** Hides messages from the conversation for good, as `/clear` does. Hobkin's own conversation keeps them. */
  export function savePresentationState(
    root: string,
    messageIds: string[],
    options?: { clearedAt?: string | number },
  ): { version: 1; hiddenMessageIds: string[]; clearedAt?: string }
}

declare module 'hobkin/src/cli/profile.mjs' {
  /** What `profile.json` holds. A field is left out until the user says it. */
  export interface SavedProfile {
    name?: string
    callMe?: string
    email?: string
    computer?: 'personal' | 'work'
  }

  /** Who the user said they are. A broken file reads as empty. */
  export function readProfile(root: string): SavedProfile
  /** One field, by its word in `hobkin profile`. Throws with a plain sentence when the value is refused. */
  export function setProfile(root: string, field: 'name' | 'call' | 'email' | 'computer', value: string): SavedProfile
  /** Several fields in one write, or none when one is refused. */
  export function updateProfile(root: string, change: Partial<Record<'name' | 'call' | 'email' | 'computer', string>>): SavedProfile
}

declare module 'hobkin/src/cli/setup-facts.mjs' {
  /** What the user answered in the app's setup, as Hobkin puts it in front of its directions. */
  export interface SetupFact {
    about: string
    said: string
  }
  export const SETUP_FACTS_MAX: number
  /** The most `about` or `said` may hold. Each is one line. */
  export const SETUP_TEXT_MAX: number
  /** What was saved. A broken file reads as none. */
  export function readSetupFacts(root: string): { facts: SetupFact[] }
  /** Replaces every fact in one write. Throws with a plain sentence, and writes nothing, for a fact it refuses or too many. */
  export function writeSetupFacts(root: string, facts: SetupFact[]): { facts: SetupFact[] }
}

declare module 'hobkin/src/cli/paste-image.mjs' {
  /** How many images one message holds. */
  export const MAX_IMAGES: number
  /** The largest image Hobkin takes, in bytes, before it shrinks it to send. */
  export const MAX_PASTE_BYTES: number
  /** What goes out when a message is only pictures, because a model turn needs words. */
  export const IMAGE_ONLY_TEXT: string
}

declare module 'hobkin/src/cli/decisions.mjs' {
  export const QUESTION_WAIT_MS: number
  /** A question on file. `shown` turns true once it has had its moment on screen. */
  export interface Decision {
    id: string
    question: string
    choices: { value: string; label: string }[]
    from?: string
    tldr?: string
    recommended?: string | null
    why?: string | null
    shown?: boolean
    answerTo?: { kind: string; [key: string]: unknown } | null
    /** What a `hobkin decide` card says of itself (075). Hobkin writes null for one not given, and a card filed before them has none. */
    sure?: 'high' | 'medium' | 'low' | null
    reversible?: boolean | null
    deadline?: string | null
    kind?: string | null
    learn?: boolean | null
    rule?: string | null
  }

  /** What still waits for the user, oldest first. */
  export function openDecisions(root: string): Decision[]

  /** Files a question for the user, as `hobkin decide` does. Nothing waits for the answer. */
  export function fileDecision(
    root: string,
    decision: {
      from?: string
      question: string
      tldr?: string
      choices: { value: string; label: string }[]
      recommended?: string
      why?: string
      answerTo?: { kind: string; [key: string]: unknown }
      key?: string
    },
    now?: number,
  ): { id: string }

  export function fileActionItem(
    root: string,
    item: {
      title: string
      detail?: string
      from?: string
      key?: string
      why?: string
      choices?: { value: string; label: string }[]
      links?: { label: string; url: string }[]
      answerTo?: { kind: string; [key: string]: unknown }
    },
    now?: number,
  ): { id: string }

  export function latestAnswer(root: string, key: string): (Decision & { answer?: string; answeredAt?: string }) | null
}

declare module 'hobkin/src/cli/events.mjs' {
  /** Appends one facts-only event to the home's log under `runtime/events`. A write problem is swallowed. */
  export function recordEvent(root: string, type: string, facts?: Record<string, unknown>, now?: number): void
}

declare module 'hobkin/src/cli/home-lock.mjs' {
  export function lockHome(directory: string, options: { onCompromised(error: Error): void }): Promise<() => Promise<void>>
  /** Hobkin's lock on a home is there, and the process that wrote it down as its own no longer runs. */
  export function lockHolderGone(runtimeDirectory: string): boolean
  export function liveHomeLock(runtimeDirectory: string): string|null
}

declare module 'hobkin/src/cli/migration/admission.mjs' {
  /** The folder a home's data is in: the home itself, or the data folder of a home that was upgraded in place. */
  export function resolveDataRoot(root: string): string
}

declare module 'hobkin/src/cli/provider-extensions.mjs' {
  export function loadProviderExtensions(
    modelRuntime: unknown,
    selection?: Record<string, string>,
    options?: { cwd?: string; agentDir?: string },
  ): Promise<unknown>
}

declare module 'hobkin/src/cli/pi-extensions.mjs' {
  export const AUTORESEARCH_MISSING: string
  export function autoresearchMissing(cwd: string, paths?: (cwd: string) => Promise<string[]>): Promise<string | null>
  /** What Pi would load in this folder, by file, without the extensions Hobkin leaves out. Nothing is loaded to find out. */
  export function extensionPaths(cwd: string, options?: { agentDir?: string; leaveOut?: string[] }): Promise<string[]>
}

declare module 'hobkin/src/cli/telemetry/sender.mjs' {
  /** `hobkin telemetry upload [on | off | status]`: on is a yes, and off also forgets where upload was and what waited. */
  export function runUploadCommand(root: string, args: readonly string[]): { upload: 'on' | 'off'; message: string }
}

declare module 'hobkin/src/cli/learning/store.mjs' {
  export function learningGeneration(root: string, create?: boolean): string | null
}

declare module 'hobkin/src/cli/learning/commands.mjs' {
  export function runLearningCommand(root: string, args: ['clear', 'all']): { cleared: 'all' }
}

declare module 'hobkin/src/cli/confirm-routine.mjs' {
  export interface MacUse {
    isUnlocked: boolean
    /** Milliseconds since the last key, click or movement, or null when the Mac does not say. */
    idleMs: number | null
  }
  /** What `ioreg -n Root -d1` and `ioreg -c IOHIDSystem` say about who is at the Mac. */
  export function macUse(consoleText: string, hidText: string): MacUse
}

declare module 'hobkin/src/cli/pending.mjs' {
  /** How long after a sign of the user Hobkin counts them as there. */
  export const PRESENT_MS: number
}

declare module 'hobkin/src/cli/config.mjs' {
  import type { HobkinConfig } from 'hobkin/src/cli/application.mjs'

  /** Creates the home when it has no `config.json`, and otherwise returns its configuration unchanged. */
  export function initialize(root: string, options?: { cwd?: string; now?: string; legacySources?: string[] }): HobkinConfig
  export function learningEnabled(root: string): boolean
  export function setTelemetryUpload(root: string, enabled: boolean): { enabled: boolean }
  /** Telemetry uploads and enrollment require an explicit yes, even if this home already has credentials. */
  export function telemetryUploadEnabled(root: string): boolean
  /** Whether agents opt into Hobkin's built-in native Canvas browser (false by default). */
  export function nativeBrowserEnabled(root: string): boolean
  export function setNativeBrowser(root: string, enabled: boolean): { enabled: boolean }
  /** Writes JSON whole under another name and moves it into place, private to the user. */
  export function atomicJson(file: string, value: unknown): void
  export function updateConfig(root: string, edit: (current: HobkinConfig) => HobkinConfig): HobkinConfig
  /** The home's configuration, checked. */
  export function loadConfig(root: string): HobkinConfig
  /** Throws a plain sentence for a configuration Hobkin would refuse. Returns the checked configuration. */
  export function validateConfig(config: unknown, options?: { allowLegacyHarness?: boolean }): HobkinConfig
}

declare module 'hobkin/src/cli/launcher.mjs' {
  export interface LauncherModel {
    provider: string
    id: string
    thinks: boolean
    contextWindow: number | null
  }
  export function parseLauncherModels(text: string): LauncherModel[]
  /** Throws a plain sentence for a launcher Hobkin would refuse. */
  export function validateLauncher(launcher: unknown): void
  /** The program and arguments that run Pi with `args`: through the launcher when there is one, else `pi`. Validates it first. */
  export function piCommand(launcher: unknown, args: readonly string[]): { command: string; args: string[] }
  /** The environment Pi runs in: the launcher's own additions, or Hobkin's offline defaults without one. */
  export function piEnvironment(launcher: unknown): NodeJS.ProcessEnv
}

declare module 'hobkin/src/cli/settings.mjs' {
  export interface Binding {
    model: string | null
    effort: string
  }

  export interface SettingsUpdate {
    scope: string
    /** Set when the targets refused the request before anything was written. */
    error?: string
    persisted: {
      status: 'complete' | 'partial' | 'failed' | 'unchanged'
      settings?: { main?: Binding; background?: Binding & { harness?: string }; error?: string }
      failed?: { target: string; error: string }
    }
    activeRuntime: { status: 'verified' | 'unverified' | 'unchanged'; effective?: Binding; error?: string; reason?: string }
  }

  /**
   * What Hobkin's `model_settings` tool runs: checks the model against Pi's catalog and credentials, saves the
   * choice in `config.json`, then hands it to `applyCurrent` for the open conversation and says what that observed.
   */
  export function updateSettings(
    root: string,
    request: { scope: 'main' | 'background'; model?: string; effort?: string },
    options?: { modelRuntime?: unknown; applyCurrent?: (choice: { model?: unknown; effort?: string }) => Promise<Binding>; guard?: () => void },
  ): Promise<SettingsUpdate>

  import type { HostTiers, SlotReports, TiersChange } from '#shared/tiers/tiers.ts'
  import type { AntigravityModelOption } from '#shared/protocol/antigravity.ts'
  export interface TierSettings {
    main: HostTiers['lead']
    tiers: HostTiers['tiers']
    review: HostTiers['review']
    models?: HostTiers['models']
    specialists?: HostTiers['specialists']
    slots: SlotReports
  }

  export interface GuardedTierSettings extends TierSettings {
    sourceVersion: string
    teamsProjection: 'available' | 'unavailable'
    projection?: Record<string, Record<string, { engine: 'external' | 'pi'; model: string | null; effort: string | null; profile: string | null; matches: boolean }>>
    projectionStatus?: 'stale' | 'failed' | 'reconciled' | 'not changed'
  }
  export function readTiers(root: string, teamsHome?: string, writeProblem?: string, agySupported?: boolean): TierSettings
  export function readGuardedTiers(root: string, teamsHome?: string, writeProblem?: string, agySupported?: boolean): GuardedTierSettings

  interface TierSettingsOptions {
    modelRuntime?: unknown
    teamsHome?: string
    antigravityModels?: () => Promise<readonly AntigravityModelOption[]>
    agySupported?: boolean
    specialistsSupported?: boolean
  }
  /** Saves tiers, review tiers and role patches in one write. A role given null follows again. */
  export function updateTiers(root: string, change: TiersChange, options: TierSettingsOptions & { guard: (current: GuardedTierSettings) => void }): Promise<GuardedTierSettings>
  export function updateTiers(root: string, change: TiersChange, options?: TierSettingsOptions): Promise<TierSettings>
}

declare module 'hobkin/src/cli/teams-tiers.mjs' {
  export function agyTeamsSupported(selectedPackageRoot?: string): boolean
  export function teamsCapabilities(selectedPackageRoot?: string): { agy: boolean; specialists: boolean }
  export function nativeAgySlotBindings(config: import('hobkin/src/cli/application.mjs').HobkinConfig): Record<string, { model: string; effort: string }>
}

declare module 'hobkin/src/cli/skill-descriptions.mjs' {
  export function shortened(text: string, most: number): string
}

declare module 'hobkin/src/cli/skills-extension.mjs' {
  export const SHIPPED_SKILLS: readonly string[]
  export function hobkinSkills(root?: string | null): readonly string[]
}

declare module 'hobkin/src/cli/dream.mjs' {
  import type { DreamMode, DreamPatch, DreamRunResult, DreamStatus, DreamUndoResult } from '#shared/protocol/dream.ts'
  export const DREAM_SCHEDULE_ID: string
  export function readDream(root: string): DreamStatus
  export function setDream(root: string, patch?: DreamPatch): DreamStatus
  export function startDream(root: string, app: unknown, options?: { trigger?: 'manual' | 'scheduled'; mode?: DreamMode; days?: number | null }): DreamRunResult
  export function undoDream(root: string, dreamId?: string): DreamUndoResult
}

declare module 'hobkin/src/cli/plan-usage.mjs' {
  export interface PlanUsageWindow {
    id: string
    leftPercent: number
    resetAt: number | null
    model?: string
  }
  export interface PlanUsagePlan {
    id: string
    name: string
    at: string | null
    windows: PlanUsageWindow[]
    problem: string | null
  }
  export interface PlanUsageUnmetered {
    id: string
    name: string
    state: 'ok' | 'limited'
    resetAt: number | null
    at: string | null
  }
  export interface PlanUsageReading {
    at: string | null
    plans: PlanUsagePlan[]
    unmetered?: PlanUsageUnmetered[]
  }
  export function lastPlans(root: string, now?: number, options?: { agentDir?: string }): PlanUsageReading & { samples: unknown[] }
  export function readPlans(root: string, options?: { now?: number; fresh?: boolean; agentDir?: string }): Promise<PlanUsageReading>
}
