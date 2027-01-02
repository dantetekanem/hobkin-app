import { existsSync, mkdirSync, statSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { HobkinApplication, HobkinSnapshot, MainSession, MainSessionOptions, MainStartup, OpenOptions, PiSessionEvent } from 'hobkin/src/cli/application.mjs'
import type { Decision } from 'hobkin/src/cli/decisions.mjs'
import type { StartupForceArgs, StartupForceReceipt, StartupTarget } from '#shared/commands/registry.ts'
import { checkArguments } from '#shared/commands/registry.ts'
import type { OwnerState } from '#shared/protocol/messages.ts'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'
import type { HostTiers, TiersChange } from '#shared/tiers/tiers.ts'
import { sharedPiDirectionsForAntigravity } from './antigravity/directions.ts'
import { antigravitySkillsSection } from './antigravity/skills.ts'
import { agentHarness, type ClaudeCodeHooks } from './claude-code/agents.ts'
import { sharedPiDirections } from './claude-code/directions.ts'
import { resolveKeptSessionEngine, type RunFacts } from './claude-code/route.ts'
import { CLIENT_TOOL } from './client-tool.ts'
import { Unavailable } from './commands.ts'
import { launcherDefaults } from './launcher-models.ts'
import type { PiCodingAgent, PiModel } from './pi.ts'
import { piAgentFolder } from './pi/install.ts'
import { saveDefaults, setFirstModels, type FirstDefaults, type FirstModelsHost } from './first-models.ts'
import { applyHostTiers, readHostTiers, readGuardedHostTiers, type AgySlotOptions, type GuardedHostTiers, type TierGuard } from './tiers.ts'
import { selectedTeamsSlotPackage } from './teams-slot-runtime.ts'
import { createScriptedModel, type ScriptedOptions, type SessionTool } from './scripted.ts'

/** What Hobkin says when another process holds the home's lock (`src/cli/runtime.mjs`). */
const LOCKED = 'Hobkin is already running for this home.'
/** What the owner says while that lasts. */
const HELD = 'Another process holds this home. Hobkin opens it here once that process stops.'
/** Hobkin's lock is this folder, and it goes stale when its owner stops refreshing it. */
const LOCK_STALE_MS = 300000
const RETRY_MS = 1500

export interface OwnerOptions {
  root: string
  /** Use the real model. Otherwise every model call and every job is scripted. */
  live: boolean
  /** The root is the home the terminal app uses. */
  real: boolean
  scripted?: ScriptedOptions
  retryMs?: number
  /** Called whenever the owner state or the snapshot changed. */
  onChange: () => void
  /** Each event of the main session, as Pi emitted it. */
  onSessionEvent: (event: PiSessionEvent) => void
  onAgentRequestFailure?: () => void
  /** Hobkin's other calls into its front end: questions, presence, what to show, reminders, the user's iPhone, and where images come from. */
  frontEnd?: Pick<OpenOptions, 'askQuestion' | 'presence' | 'showDone' | 'showRow' | 'clipboard' | 'reminders' | 'phone'>
  /** What the integrations give agents (tools, hooks, workflows), read each time Hobkin opens. Nothing when it gives none. */
  integrations?: () => object | null
  /** Tools the app adds to Hobkin's main session, such as `client`. */
  tools?: readonly SessionTool[]
  /** UI model access when no live main session can provide its own catalog. */
  modelRuntime?: () => Promise<unknown>
  /** Current authenticated native observation, not Pi's catalog or a provider probe at save time. */
  antigravitySlotModels?: AgySlotOptions['antigravityModels']
  /** Lets a live home run Hobkin's other agents on Claude Code where its settings say so (033-claude-code-agents). */
  claudeCode?: ClaudeCodeHooks
}

/** Hobkin's only use of `fetch` is its own server: enrolling a home, then sending usage and approved feedback. */
const refuseNetwork: typeof fetch = async () => {
  throw Error("This home sends nothing to Hobkin's server.")
}

/**
 * Herdr is not used: every agent runs as a Pi job in the background. pi-extended-teams, which Hobkin's Pi sessions
 * load, still has a legacy mode that starts agents in Herdr panes and closes them, and it picks that mode from the
 * `HERDR_*` variables a process inherits. So no home passes them on, the real one included.
 *
 * Every `hobkin` command an agent runs works on the home `HOBKIN_HOME` names, or on `~/.hobkin`. A run that is not
 * the real home, live, is kept to its own home. A turn's token and a schedule token this host inherited belong to the
 * agent that started it, never to this host's own runs, so they go too. All of it holds for Hobkin in this process and
 * for every process it starts.
 */
/** Tokens that make a process act as a Hobkin's turn or schedule for it, given by whoever started it. */
const INHERITED_TOKENS = ['HOBKIN_TURN', 'HOBKIN_SCHEDULE_TOKEN']

export function keepToSurroundings({ root, live, real }: { root: string; live: boolean; real: boolean }, env: Record<string, string | undefined> = process.env): void {
  for (const name of Object.keys(env)) {
    if (name.startsWith('HERDR_') || INHERITED_TOKENS.includes(name)) delete env[name]
  }
  if (!(live && real)) env.HOBKIN_HOME = root
}

/**
 * The user's own folders Hobkin reads while it runs: the home whose pi-extended-teams tiers it keeps equal to its own,
 * and Pi's folder, whose AGENTS.md it learns from (038-resources, A23). Only the real home is given them, so a home
 * started for development or a test never reads ~/.pi/agent.
 */
export async function usersFolders(real: boolean, loadPi?: () => Promise<Pick<PiCodingAgent, 'getAgentDir'>>): Promise<Pick<OpenOptions, 'teamsHome' | 'piAgentDir'>> {
  if (!real) return {}
  try {
    // Deriving the agent folder must not import a personal SDK when a launcher owns the session.
    return { teamsHome: homedir(), piAgentDir: loadPi ? (await loadPi()).getAgentDir() : piAgentFolder() }
  } catch {
    // Without Pi's folder Hobkin learns nothing from it, and still starts.
    return { teamsHome: homedir() }
  }
}

/** Native RPC binding APIs, with the SDK setters retained for in-process sessions. */
interface PiMainSession extends MainSession {
  modelCatalog?(): Promise<unknown>
  refreshProviderAccess?(provider: string): Promise<void>
  apply?(choice: { model?: unknown; effort?: string }): Promise<import('hobkin/src/cli/settings.mjs').Binding>
  model?: PiModel
  thinkingLevel: string
  setModel?(model: unknown, options: { persist: boolean }): Promise<void>
  setThinkingLevel(level: string, options: { persist: boolean }): void
}

/**
 * Takes Hobkin's lock on a home and keeps Hobkin running in it. One process owns a home at a time: while another
 * holds the lock that is a fault, and this looks again until the lock is free and opens by itself. It never takes
 * a held lock: only Hobkin takes one over, once its owner stopped refreshing it.
 */
interface StartupSlot {
  target: StartupTarget
  runtime?: MainStartup
  child?: MainStartup['child']
  fenced: boolean
  cleanupSettled: boolean
  receipt: StartupForceReceipt | null
  attempts: Map<string, { identity: string; result: Promise<StartupForceReceipt> }>
}

export class HomeOwner {
  state: OwnerState = { state: 'opening' }
  snapshot: HobkinSnapshot | null = null
  app: HobkinApplication | null = null
  private execution: { app: HobkinApplication; home: string; epoch: string } | null = null
  /** Hobkin's stop controls as the window last got them, kept while Hobkin's and the execution stay the same. */
  private stops: { source: unknown; execution: object; wired: NonNullable<WireSnapshot['stopControls']> } | null = null
  private wiredSnapshot: { snapshot: HobkinSnapshot; stops: NonNullable<WireSnapshot['stopControls']> | null; wired: HobkinSnapshot & Pick<WireSnapshot, 'stopControls'> } | null = null
  private wiredOwnerState: {
    state: OwnerState
    slot: StartupSlot
    removed: boolean
    closed: boolean
    epoch: string
    token: string
    sessionId: string | null
    receipt: StartupForceReceipt | null
    closure: boolean
    opening: boolean
    cleanup: boolean
    persistenceStatus: string | undefined
    persistenceSessionId: string | null | undefined
    wired: OwnerState
  } | null = null
  /** Another process holds the home's lock, and this looks again until it lets go. */
  held = false

  private readonly options: OwnerOptions
  private timer: NodeJS.Timeout | undefined
  private opening: Promise<void> | null = null
  private restoring = false
  private closed = false
  private stopped = false
  private lifecycle = {}
  private startup: StartupSlot
  private decisions: typeof import('hobkin/src/cli/decisions.mjs') | null = null
  /** The main conversation's adopted Pi session. */
  private main: PiMainSession | null = null
  private selectingModel = false
  /** What Hobkin sends as the words of a message that is only pictures. */
  imageOnlyText = ''

  constructor(options: OwnerOptions) {
    this.options = options
    this.startup = this.newStartup()
  }

  private newStartup(): StartupSlot {
    return { target: { home: this.options.root, epoch: randomUUID(), token: randomUUID(), sessionId: null },
      fenced: false, cleanupSettled: false, receipt: null, attempts: new Map() }
  }

  private startupReceipt(slot: StartupSlot, args: StartupForceArgs): StartupForceReceipt {
    return {
      ...args,
      fence: { status: 'confirmed' },
      closure: {
        status: !slot.child
          ? 'not-created'
          : slot.runtime?.closed
            ? 'confirmed'
            : 'unknown',
      },
      opening: {
        status: slot.runtime?.done || (!slot.runtime && slot.cleanupSettled)
          ? 'settled'
          : 'unknown',
      },
      cleanup: { status: slot.cleanupSettled ? 'settled' : 'unknown' },
      persistence: {
        ...(slot.runtime?.persistence ?? { status: 'unchanged' }),
      },
      detachedCleanup: 'unknown',
      queueRecovery: 'not-applicable',
    }
  }

  private canForceMain(): boolean {
    if (!this.snapshot) return false
    const captured = this.captureExecution()
    if (!captured || this.snapshot !== captured.app.snapshot || this.snapshot.connection !== 'connected' || !this.snapshot.stopControls) return false
    return this.snapshot.stopControls.targets.some(target => target.kind === 'main' && target.canForce)
  }

  private startupInstalled(slot: StartupSlot): boolean {
    return Boolean(slot.cleanupSettled && slot.runtime?.installed && !slot.fenced && this.app && this.main === this.app.runtime.main
      && this.main?.sessionId === (slot.target.sessionId ?? slot.runtime.persistence.sessionId)
      && this.canForceMain())
  }

  wireState(): OwnerState {
    const slot = this.startup
    const runtime = slot.runtime
    const installed = this.startupInstalled(slot)
    const removed = Boolean(
      installed ||
      runtime?.closed ||
      (slot.fenced && slot.cleanupSettled && !slot.child),
    )
    const sessionId = runtime?.persistence.sessionId ?? slot.target.sessionId
    const receipt = slot.receipt
    const closure = Boolean(slot.child && runtime?.closed)
    const opening = Boolean(runtime?.done || (!runtime && slot.cleanupSettled))
    const cleanup = slot.cleanupSettled
    const persistenceStatus = runtime?.persistence.status
    const persistenceSessionId = runtime?.persistence.sessionId
    const cached = this.wiredOwnerState
    if (
      cached &&
      cached.state === this.state &&
      cached.slot === slot &&
      cached.removed === removed &&
      cached.closed === this.closed &&
      cached.epoch === slot.target.epoch &&
      cached.token === slot.target.token &&
      cached.sessionId === sessionId &&
      cached.receipt === receipt &&
      (!receipt || (
        cached.closure === closure &&
        cached.opening === opening &&
        cached.cleanup === cleanup &&
        cached.persistenceStatus === persistenceStatus &&
        cached.persistenceSessionId === persistenceSessionId
      ))
    ) {
      return cached.wired
    }

    const wired: OwnerState = {
      ...this.state,
      startup: {
        target: removed || this.closed ? null : { ...slot.target, sessionId },
        receipt: receipt ? this.startupReceipt(slot, receipt) : null,
      },
    }
    this.wiredOwnerState = {
      state: this.state,
      slot,
      removed,
      closed: this.closed,
      epoch: slot.target.epoch,
      token: slot.target.token,
      sessionId,
      receipt,
      closure,
      opening,
      cleanup,
      persistenceStatus,
      persistenceSessionId,
      wired,
    }
    return wired
  }

  reconnectStartup({ notify = true }: { notify?: boolean } = {}): void {
    this.startup.target.epoch = randomUUID()
    this.startup.receipt = null
    if (notify) this.options.onChange()
  }

  private retainStartup(runtime: MainStartup, lifecycle: object): void {
    // Hobkin opens the conversation again by itself after the last startup is done and cleaned up: that startup gets
    // a slot of its own, as a reset's does, and once it is installed its conversation is the one the window hears.
    const last = this.startup
    const reopening = Boolean(last.runtime && last.runtime !== runtime && last.runtime.done && last.cleanupSettled && this.app && !this.closed && this.lifecycle === lifecycle)
    if (reopening) this.startup = this.newStartup()
    const slot = this.startup
    if (
      this.closed ||
      this.lifecycle !== lifecycle ||
      (slot.runtime && slot.runtime !== runtime) ||
      runtime.done ||
      runtime.installed
    ) {
      throw Error('Stale main startup callback.')
    }

    if (!slot.runtime) {
      slot.runtime = runtime
      void runtime.settled.then(() => {
        if (this.startup !== slot || this.closed) return
        if (reopening) {
          slot.cleanupSettled = true
          if (runtime.installed && !slot.fenced && this.app) this.main = this.app.runtime.main as PiMainSession
        }
        this.options.onChange()
      })
    }

    if (runtime.child && slot.child !== runtime.child) {
      if (slot.child) throw Error('Main startup child changed.')
      slot.child = runtime.child
      void runtime.child.closed.then(() => {
        if (this.startup === slot && !this.closed) this.options.onChange()
      })
    }

    if (slot.fenced) {
      runtime.cancel()
      throw Error('Main startup was stopped.')
    }

    this.options.onChange()
  }

  async forceStartup(args: StartupForceArgs): Promise<StartupForceReceipt> {
    const checked = checkArguments('startup.force', args)
    if (!checked.ok) throw Error('Invalid startup Force arguments.')

    const slot = this.startup
    const runtime = slot.runtime
    const target = {
      ...slot.target,
      sessionId: runtime?.persistence.sessionId ?? slot.target.sessionId,
    }
    if (
      this.closed ||
      this.startupInstalled(slot) ||
      Object.keys(target).some(
        key =>
          target[key as keyof StartupTarget] !==
          args.target[key as keyof StartupTarget],
      )
    ) {
      throw Error('Stale main startup authority.')
    }

    const identity = JSON.stringify(target)
    const prior = slot.attempts.get(args.attemptId)
    if (prior) {
      if (prior.identity !== identity) throw Error('Startup attempt identity changed.')
      return prior.result
    }

    slot.fenced = this.stopped = true
    clearTimeout(this.timer)
    runtime?.cancel()
    // Never wait for cancellation, Application.open/close or durable acknowledgment before signaling.
    slot.child?.force()

    const result = (async () => {
      if (slot.child && !runtime?.closed) {
        let timer: NodeJS.Timeout | undefined
        try {
          await Promise.race([
            slot.child.closed,
            new Promise(resolve => {
              timer = setTimeout(resolve, 2000)
            }),
          ])
        } finally {
          clearTimeout(timer)
        }
      }

      if (
        this.closed ||
        this.startup !== slot ||
        slot.target.epoch !== args.target.epoch
      ) {
        throw Error('Stale main startup receipt.')
      }

      slot.receipt = this.startupReceipt(slot, args)
      this.options.onChange()
      return slot.receipt
    })()
    slot.attempts.set(args.attemptId, { identity, result })
    return result
  }

  async resetMain<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.startup
    if (
      !previous.cleanupSettled ||
      (previous.runtime && !previous.runtime.done) ||
      (previous.child &&
        !previous.runtime?.closed &&
        !previous.runtime?.installed)
    ) {
      throw Error('Previous main startup cleanup is unconfirmed.')
    }
    if (this.closed || !this.app) {
      throw Error('Main startup application is unavailable.')
    }

    const slot = this.startup = this.newStartup()
    this.options.onChange()
    try {
      const result = await operation()
      if (!this.closed && !slot.fenced && this.startup === slot && this.app) {
        this.main = this.app.runtime.main as PiMainSession
      }
      return result
    } finally { slot.cleanupSettled = true; this.options.onChange() }
  }

  /** Native recovery may be needed precisely because startup failed. This authority is not a CLI execution seat. */
  captureRecovery(duringPreparedRestore = false) {
    if (this.closed || this.restoring && !duringPreparedRestore || this.opening) return null
    const execution = this.captureExecution()
    if (execution) return this.state.state === 'live' ? { epoch: execution.epoch, mode: 'live' as const } : null
    if (this.state.state !== 'failed' || !this.startup.cleanupSettled) return null
    // The startup slot changes on a new attempt (and its epoch is fenced on reconnect).
    return { epoch: this.startup.target.epoch, mode: 'failed' as const }
  }

  /** Execution authority belongs only to the currently installed application, not an on-disk owner ID. */
  captureExecution() {
    if (this.closed || !this.app) return this.execution = null
    if (this.execution?.app !== this.app) this.execution = { app: this.app, home: this.options.root, epoch: randomUUID() }
    return this.execution
  }

  wireSnapshot(): (HobkinSnapshot & Pick<WireSnapshot, 'stopControls'>) | null {
    if (!this.snapshot) return null
    const captured = this.captureExecution()
    const stopControls = this.snapshot.stopControls
    const includeStops = Boolean(captured && this.snapshot === captured.app.snapshot && this.snapshot.connection === 'connected' && stopControls)
    let wiredStops: NonNullable<WireSnapshot['stopControls']> | null = null
    if (includeStops && captured && stopControls) {
      // An activity publish keeps Hobkin's stop controls, so they keep their object and are not encoded again.
      if (this.stops?.source !== stopControls || this.stops.execution !== captured) {
        this.stops = { source: stopControls, execution: captured, wired: { home: captured.home, epoch: captured.epoch, targets: stopControls.targets } }
      }
      wiredStops = this.stops.wired
    }
    const cached = this.wiredSnapshot
    if (cached && cached.snapshot === this.snapshot && cached.stops === wiredStops) return cached.wired
    const { stopControls: _source, ...snapshot } = this.snapshot
    const wired = wiredStops ? { ...snapshot, stopControls: wiredStops } : snapshot
    this.wiredSnapshot = { snapshot: this.snapshot, stops: wiredStops, wired }
    return wired
  }

  /**
   * A question on file that has not had its moment on screen, found by its words. Hobkin asks such a question
   * with its words and choices only, in the same tick it finds it, so the snapshot does not have it yet.
   */
  filedQuestion(question: string): Decision | null {
    if (!this.app || !this.decisions) return null
    try {
      return this.decisions.openDecisions(this.app.runtime.directory).find((decision) => decision.question === question && !decision.shown) ?? null
    } catch {
      // The question is still asked, only without who filed it and why.
      return null
    }
  }

  /**
   * Starts opening, unless Hobkin is already open, opening, or waiting for another process to let go.
   * It is safe to ask again whenever something changed that could let Hobkin open. The owner state says how it went.
   */
  start(): void {
    if (this.closed || this.restoring || this.stopped || this.app || this.opening || this.held || (this.startup.child && !this.startup.runtime?.closed)) return
    if (this.startup.cleanupSettled) this.startup = this.newStartup()
    void this.attempt()
  }

  private attempt(): Promise<void> {
    this.opening ??= this.open().finally(() => {
      this.opening = null
    })
    return this.opening
  }

  private async open(): Promise<void> {
    const { root } = this.options
    const slot = this.startup
    const lifecycle = this.lifecycle = {}
    const check = () => {
      if (this.closed || slot.fenced || this.startup !== slot) {
        throw Error('Main startup was stopped.')
      }
    }

    try {
      check()
      const { HobkinApplication } = await import('hobkin/src/cli/application.mjs')
      const images = await import('hobkin/src/cli/paste-image.mjs')
      this.decisions = await import('hobkin/src/cli/decisions.mjs')
      check()
      await this.prepareHome()
      check()
      const model = await this.model()
      check()
      const integrations = this.options.integrations?.()
      const app = await HobkinApplication.open(root, {
        ...model,
        onMainStartup: (startup) => this.retainStartup(startup, lifecycle),
        // A committed window grant may recover, but not before this owner installs its app or after teardown begins.
        canDispatchWindowGrant: app => !this.closed && !this.restoring && this.lifecycle === lifecycle && !slot.fenced && this.app === app && this.state.state === 'live',
        ...this.options.frontEnd,
        ...(integrations ? { integrations } : {}),
        onChange: (snapshot) => this.publish(snapshot),
        onAgentRequestFailure: () => { if (!this.closed && this.lifecycle === lifecycle && !slot.fenced) this.options.onAgentRequestFailure?.() },
      })
      if (this.closed || slot.fenced) return void (await app.close())

      this.app = app
      this.main = app.runtime.main as PiMainSession
      this.snapshot = app.snapshot
      this.imageOnlyText = images.IMAGE_ONLY_TEXT
      this.state = { state: 'live', limits: { images: images.MAX_IMAGES, imageBytes: images.MAX_PASTE_BYTES } }
    } catch (error) {
      if (this.closed) return
      const message = error instanceof Error ? error.message : String(error)
      this.state = { state: 'failed', message: message === LOCKED ? HELD : message }
      if (message === LOCKED && !this.stopped) this.retryLater()
    } finally {
      slot.cleanupSettled = true
      if (!this.closed) this.options.onChange()
    }
  }

  /** Where Hobkin keeps this home's data. A home upgraded in place keeps it in a folder of its own. */
  private async dataRoot(): Promise<string> {
    const { resolveDataRoot } = await import('hobkin/src/cli/migration/admission.mjs')
    return resolveDataRoot(this.options.root)
  }

  /** A home that does not exist yet is created, as `hobkin init` does. */
  private async prepareHome(): Promise<void> {
    const { root, real } = this.options
    const { initialize, setTelemetryUpload, telemetryUploadEnabled } = await import('hobkin/src/cli/config.mjs')
    // The main agent works in the home itself until the user points it somewhere.
    if (!existsSync(join(await this.dataRoot(), 'config.json'))) initialize(root, { cwd: root })
    // A new home has not opted in. A home that is not the real one has no business enrolling with
    // Hobkin's server or sending usage to it, whoever made it.
    if (!real && telemetryUploadEnabled(root)) setTelemetryUpload(root, false)
  }

  private async model(): Promise<OpenOptions> {
    const { root, live, real, scripted, tools = [] } = this.options
    // No home passes Herdr's variables on to pi-extended-teams, and only the real home, live, may act on the real home.
    keepToSurroundings({ root, live, real })
    // Hobkin enrolls a home with its server on its first tick unless upload is off or the network is taken away.
    const offline = real ? {} : { fetch: refuseNetwork }

    if (live) {
      const { openPiSession } = await import('hobkin/src/cli/pi-session.mjs')
      // Runtime owns history recovery and launcher precedence; no parent SDK work precedes child capture.
      const client = tools.find(tool => tool.name === CLIENT_TOOL)
      const clientBridge = client ? { tool: client, extensionPath: fileURLToPath(new URL('./client-bridge-extension.ts', import.meta.url)) } : undefined
      const folders = await usersFolders(real)
      return { createMain: this.tapped(options => openPiSession(options, { isolatedMain: true, recoverScriptedHistory: true, clientBridge })), memoryIndex: {}, ...offline, ...folders, ...(await this.agentHarness(folders)) }
    }
    const model = await createScriptedModel(root, { ...scripted, tools: [...(scripted?.tools ?? []), ...tools] })
    return {
      createMain: this.tapped(model.createMain),
      runHarness: model.runHarness,
      sessionDependencies: model.dependencies,
      // The script spends nothing and reports nothing, not even from the real home.
      fetch: refuseNetwork,
    }
  }

  /**
   * The harness Hobkin starts its other agents with: its own, except where the Claude Code settings send them to
   * Claude Code. Should that fail to come together, Hobkin builds its own as it always has, and every agent runs on Pi.
   */
  private async agentHarness(folders?: Pick<OpenOptions, 'teamsHome' | 'piAgentDir'>): Promise<Pick<OpenOptions, 'runHarness' | 'harnessWarms' | 'claudeSessionPins' | 'sessionEnginePins' | 'resolveKeptEngine'>> {
    if (!this.options.claudeCode) return {}
    try {
      const { piAgentDir } = folders ?? await usersFolders(this.options.real)
      // Pi's own rules reach a run on Claude Code once: through the user's Claude Code memory, or else from here.
      const sharedPi = () => {
        try {
          return sharedPiDirections({ agentDir: piAgentDir })
        } catch {
          return ''
        }
      }
      const sharedPiAgy = () => {
        try {
          return sharedPiDirectionsForAntigravity({ agentDir: piAgentDir })
        } catch {
          return ''
        }
      }
      const skillsAgy = () => {
        try {
          return antigravitySkillsSection({ root: this.options.root, agentDir: piAgentDir })
        } catch {
          return ''
        }
      }
      const { loadConfig } = await import('hobkin/src/cli/config.mjs')
      const { agyTeamsSupported, nativeAgySlotBindings } = await import('hobkin/src/cli/teams-tiers.mjs')
      const hooks: ClaudeCodeHooks = {
        ...this.options.claudeCode,
        sharedPi,
        agySlotBindings: async cwd => {
          if (!this.options.real) return {}
          const binding = nativeAgySlotBindings(loadConfig(this.options.root))
          if (Object.keys(binding).length && !agyTeamsSupported(await selectedTeamsSlotPackage(cwd))) {
            throw Error('This Pi workspace does not select a Teams package with native Antigravity child support. No fallback was attempted.')
          }
          return binding
        },
        ...(this.options.claudeCode.antigravity
          ? { antigravity: { ...this.options.claudeCode.antigravity, sharedPi: sharedPiAgy, skills: skillsAgy } }
          : {}),
      }
      // A durable Hobkin on Pi goes to Hobkin's own harness untouched, so this one starts its process ahead as that one does.
      return {
        harnessWarms: true,
        claudeSessionPins: true,
        sessionEnginePins: true,
        resolveKeptEngine: input => resolveKeptSessionEngine(hooks, input),
        runHarness: await agentHarness(hooks, (harnessId: string, signal?: AbortSignal) => this.runFor(harnessId, signal)),
      }
    } catch {
      return {}
    }
  }

  /**
   * Hobkin's record of the run a harness id belongs to. One that starts while Hobkin is still opening waits for it, for
   * up to a minute, and stops waiting once the run is stopped.
   */
  private async runFor(harnessId: string, signal?: AbortSignal): Promise<RunFacts | undefined> {
    for (let waited = 0; !this.app && !this.closed && !signal?.aborted && waited < 60_000; waited += 100) {
      await new Promise((resolve) => setTimeout(resolve, 100))
    }
    if (!this.app) return undefined
    return Object.values((await this.app.runtime.state()).runs).find((run) => run.harnessId === harnessId)
  }

  /** Hobkin reduces the main session's events to one word. The host listens to the session itself for the rest. */
  private tapped(createMain: (options: MainSessionOptions) => Promise<MainSession>) {
    return async (options: MainSessionOptions) => {
      const slot = this.startup
      const session = await createMain(options)
      if (this.startup === slot && !slot.fenced) {
        slot.target.sessionId = session.sessionId
        this.options.onChange()
      }
      session.subscribe((event) => {
        if (this.main !== session || this.closed) return
        try {
          this.options.onSessionEvent(event)
        } catch {
          // A listener of the host can never fail the turn.
        }
      })
      return session
    }
  }

  private publish(snapshot: HobkinSnapshot) {
    if (this.closed || !this.app) return
    this.snapshot = snapshot
    this.options.onChange()
  }

  /** Bind the refresh to the open main session, without stopping it, changing its model, or sending a message. */
  mainProviderRefresh(provider: string): (() => Promise<void>) | undefined {
    const session = this.main
    if (!session) return undefined // Startup will read Pi's store when it opens.
    const refresh = session.refreshProviderAccess?.bind(session)
    if (!refresh) throw new Unavailable('This conversation has no supported provider refresh.')
    return async () => {
      if (this.main !== session || this.closed) throw new Unavailable('The conversation changed during sign-in.')
      await refresh(provider)
      if (this.main !== session || this.closed) throw new Unavailable('The conversation changed during sign-in.')
    }
  }

  /** The lock is held while its holder refreshes it and still runs. Hobkin takes over the lock of one that was killed. */
  private async lockIsHeld(): Promise<boolean> {
    const runtime = join(await this.dataRoot(), 'runtime')
    const lock = statSync(`${runtime}.lock`, { throwIfNoEntry: false })
    if (lock === undefined || Date.now() - lock.mtimeMs >= LOCK_STALE_MS) return false
    const { lockHolderGone } = await import('hobkin/src/cli/home-lock.mjs')
    return !lockHolderGone(runtime)
  }

  private retryLater() {
    if (this.closed || this.restoring || this.stopped) return
    this.held = true
    clearTimeout(this.timer)
    this.timer = setTimeout(() => {
      if (this.closed || this.stopped) return
      // Looking at the lock is cheap. Opening is tried only once the lock looks free, and Hobkin has the last word.
      const look = async () => {
        if (await this.lockIsHeld()) return this.retryLater()
        if (this.closed || this.restoring || this.stopped) return
        this.held = false
        await this.attempt()
      }
      void look().catch(() => this.retryLater())
    }, this.options.retryMs ?? RETRY_MS)
    this.timer.unref()
  }

  /**
   * The main conversation's model, chosen the way Hobkin's own `model_settings` tool chooses it: Hobkin checks it
   * against Pi's catalog and credentials and saves it in `config.json`, and the open conversation goes on with it.
   * Without an open conversation, the next one starts on it.
   */
  canSelectLifecycleModel(): boolean {
    return !!this.app && !!this.main && this.main === this.app.runtime.main && !!(this.main.apply || this.main.setModel)
  }

  async selectModel(model: string, effort?: string, guard?: () => void): Promise<{ model: string; effort: string; applied: boolean }> {
    if (this.selectingModel || guard && !this.canSelectLifecycleModel()) throw Error('Main model selection is busy or unavailable.')
    this.selectingModel = true
    try { return await this.selectHeldModel(model, effort, guard) }
    finally { this.selectingModel = false }
  }

  private sessionSetter(session: PiMainSession | null | undefined) {
    return session?.apply ? session.apply.bind(session) :
      session?.setModel
        ? async (choice: { model?: unknown; effort?: string }) => {
            if (choice.model) await session.setModel!(choice.model, { persist: false })
            if (choice.effort !== undefined) await session.setThinkingLevel(choice.effort, { persist: false })
            return { model: session.model ? `${session.model.provider}/${session.model.id}` : null, effort: session.thinkingLevel }
          }
        : undefined
  }

  private async selectHeldModel(model: string, effort?: string, guard?: () => void): Promise<{ model: string; effort: string; applied: boolean }> {
    const { updateSettings } = await import('hobkin/src/cli/settings.mjs')
    const { app, main: session } = this
    if (app && app.runtime.main !== session) throw Error('Main session replacement is still settling.')
    const applyCurrent = app ? this.sessionSetter(session) : undefined
    const modelRuntime = app && session?.modelCatalog ? await session.modelCatalog() : await this.options.modelRuntime?.()
    const requireSameSession = () => {
      if (!app || this.app !== app || this.main !== session || app.runtime.main !== session) throw Error('Main session changed.')
      guard?.()
    }
    const result = await updateSettings(this.options.root, { scope: 'main', model, effort }, { modelRuntime, applyCurrent, ...(guard ? { guard: requireSameSession } : {}) })
    const saved = result.persisted.settings?.main
    if (result.persisted.status !== 'complete' || !saved?.model) {
      throw Error(`Hobkin could not save the choice: ${result.error ?? result.persisted.failed?.error ?? result.persisted.status}`)
    }

    if (app) {
      // Hobkin reconnects with the configuration it holds, so it learns the choice too, as after its own tool.
      Object.assign(app.config.main, saved)
      await app.refresh()
    } else {
      // A home that could not open on the model it had may open on this one.
      this.start()
    }
    return { model: saved.model, effort: saved.effort, applied: result.activeRuntime.status === 'verified' }
  }

  /** Sign-in publishes the account before the main chat finishes opening (and sometimes before config exists).
   * Join that exact startup, without holding the settings lock or asking Pi to open a second conversation. */
  async firstModels(models: FirstModelsHost['models'], provider?: string) {
    const slot = this.startup
    if (this.opening) await this.opening
    const { app, main } = this
    const same = () => !this.closed && !this.restoring && !this.held && !slot.fenced && this.startup === slot
      && this.app === app && this.main === main && (!app || app.runtime.main === main)
    if (!same()) throw Error('The conversation changed during setup.')
    if (!app || !main) {
      if (this.state.state === 'failed') throw Error('Chat could not start. Check Models in Settings.')
      return { set: false, why: 'no-model' } as const
    }
    return setFirstModels({
      models: async () => {
        const state = await models()
        return app.config.launcher && main.model ? launcherDefaults(state, main.model) : state
      },
      tiers: () => this.guardedTiers(),
      commit: (change, observed) => this.commitDefaults(change, observed, same),
    }, provider)
  }

  private async commitDefaults(change: FirstDefaults, observed: HostTiers, same: () => boolean): Promise<{ applied: boolean }> {
    if (this.selectingModel) throw Error('Main model selection is busy.')
    const { app, main: session } = this
    if (!app || !session || !same()) throw Error('The conversation changed during setup.')
    this.selectingModel = true
    try {
      const saved = await saveDefaults(this.options.root, change, observed, this.teamsHome, () => {
        if (!same()) throw Error('The conversation changed during setup.')
      })
      // Persistence succeeded. A launcher may not expose the model to this session yet.
      try {
        if (!same()) return { applied: false }
        Object.assign(app.config.main, saved.main)
        if (app.config.background) Object.assign(app.config.background, saved.background)
        app.config.tiers = saved.tiers
        const { model, effort } = change.lead
        // Startup already reads the live binding from Pi. Reapplying it needlessly resets the chat's prompt cache.
        const matches = () => !!session.model && `${session.model.provider}/${session.model.id}` === model && session.thinkingLevel === effort
        if (matches()) {
          await app.refresh()
          return { applied: same() && matches() }
        }
        const catalog = (session.modelCatalog ? await session.modelCatalog() : await this.options.modelRuntime?.()) as { getModel?: (provider: string, id: string) => unknown } | undefined
        const slash = model.indexOf('/')
        const choice = catalog?.getModel?.(model.slice(0, slash), model.slice(slash + 1))
        const effective = choice && same() ? await this.sessionSetter(session)?.({ model: choice, effort }) : null
        if (same()) await app.refresh()
        return { applied: same() && effective?.model === model && effective.effort === effort }
      } catch { return { applied: false } }
    } finally { this.selectingModel = false }
  }

  /** As when opening the app: a script or a temporary home never inspects the user's real teams settings. */
  private get teamsHome(): string | undefined {
    return this.options.real && this.options.live ? homedir() : undefined
  }

  private async agySlots(): Promise<AgySlotOptions | undefined> {
    if (!this.teamsHome) return undefined
    try {
      const { loadConfig } = await import('hobkin/src/cli/config.mjs')
      const config = loadConfig(this.options.root)
      // A custom launcher may load something other than the enabled entries Pi resolves for a normal job.
      if (config.launcher) return undefined
      const selectedTeamsPackage = await selectedTeamsSlotPackage(config.main.cwd)
      return { selectedTeamsPackage, antigravityModels: process.platform === 'darwin' ? this.options.antigravitySlotModels : undefined }
    } catch {
      return undefined
    }
  }

  /** Hobkin's tiers for delegated work and the two a change review uses, as its `config.json` holds them now. */
  async tiers(): Promise<HostTiers> {
    return readHostTiers(this.options.root, this.teamsHome, await this.agySlots())
  }

  async guardedTiers(): Promise<GuardedHostTiers> {
    return readGuardedHostTiers(this.options.root, this.teamsHome, await this.agySlots())
  }

  /**
   * Saves tiers through Hobkin's own code, in one write or not at all, checked against the model catalog the open
   * conversation has. Nothing running changes: the next delegated job and the next review read them.
   */
  async applyTiers(change: TiersChange, guard: TierGuard): Promise<GuardedHostTiers>
  async applyTiers(change: TiersChange): Promise<HostTiers>
  async applyTiers(change: TiersChange, guard?: TierGuard): Promise<HostTiers> {
    const session = this.main
    const modelRuntime = this.app && session?.modelCatalog ? await session.modelCatalog() : await this.options.modelRuntime?.()
    const options = await this.agySlots()
    return guard
      ? applyHostTiers(this.options.root, change, modelRuntime, this.teamsHome, guard, options)
      : applyHostTiers(this.options.root, change, modelRuntime, this.teamsHome, undefined, options)
  }

  /**
   * Closes the open conversation and opens it again, so it starts from the configuration as it is now: a launcher that
   * was just named in `config.json`. Nothing happens for a home that is not open, which opens as it always does.
   */
  async restart(): Promise<void> {
    if (this.closed) return
    await this.opening?.catch(() => {})
    const app = this.app
    this.app = null
    this.main = null
    await app?.close()
    this.startup.cleanupSettled = true
    this.start()
  }

  /** Keep the runtime lock across the final SQLite checkpoint and the restore. */
  async restore(content: string, replace: () => void, busy: () => boolean): Promise<void> {
    const { resolveDataRoot } = await import('hobkin/src/cli/migration/admission.mjs')
    const { lockHome } = await import('hobkin/src/cli/home-lock.mjs')
    if (this.closed || this.restoring) throw Error('The host is closing or restoring.')
    this.restoring = true
    clearTimeout(this.timer)
    try {
      await this.opening
      if (this.closed || busy()) throw Error('Restore once the home is quiet.')
      const root = resolveDataRoot(this.options.root)
      if (relative(this.options.root, root) !== relative(content, resolveDataRoot(content))) {
        throw Error('That backup belongs to a different migration state. No records were replaced.')
      }
      const app = this.app
      if (app && app.runtime.directory !== root) throw Error('The active home changed. Restart before restoring.')
      this.app = null
      this.main = null
      this.snapshot = null
      this.state = { state: 'failed', message: 'Restoring this home. Restart the host when the restore finishes.' }
      if (app) await app.close({ beforeUnlock: () => {
        if (this.closed) throw Error('The host stopped before the records were replaced.')
        if (app.runtime.fault) throw app.runtime.fault
        replace()
      } })
      else {
        const directory = join(root, 'runtime')
        mkdirSync(directory, { recursive: true, mode: 0o700 })
        let compromised: Error | undefined
        const unlock = await lockHome(directory, { onCompromised: (error: Error) => { compromised = error } })
        try {
          if (this.closed) throw Error('The host stopped before the records were replaced.')
          if (compromised) throw compromised
          replace()
        } finally { await unlock() }
      }
    } catch (error) {
      if (!existsSync(`${this.options.root}.replaced`)) {
        this.restoring = false
        this.held = false
        this.start()
      }
      throw error
    }
  }

  /** Stops Hobkin and releases the home. A turn that is running ends as interrupted. */
  async close(): Promise<void> {
    this.closed = true
    clearTimeout(this.timer)
    await this.opening?.catch(() => {})
    const app = this.app
    this.app = null
    await app?.close()
  }
}
