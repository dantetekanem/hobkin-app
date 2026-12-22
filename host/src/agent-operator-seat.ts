import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { readTiers } from 'hobkin/src/cli/settings.mjs'
import type { HobkinApplication } from 'hobkin/src/cli/application.mjs'
import type { HomeOwner } from './owner.ts'
import type { OperatorHome } from './operator-home.ts'
import type { HobkinsSeat } from './hobkins.ts'
import { poolHandlers } from './pool.ts'
import { ChatSend, type ChatBinding, type ChatRequest, type ChatTurn } from './chat-send.ts'
import type { ConfirmationPrompt } from './confirm-sheet.ts'
import { AgentLifecycle, lifecyclePrompt, type LifecycleAgent, type LifecycleIntent, type LifecycleSeat } from './agent-lifecycle.ts'
import type { AgentLaunchSeat, AgentLaunchBinding, AgentLaunchPlan, AgentLaunchArgs, LaunchEngine } from './agent-launch-http.ts'
import { launchPlacementPin } from 'hobkin/src/cli/pool/launch-placement.mjs'
import { claudeChange } from '#shared/tiers/claude-code.ts'
import { antigravityChange } from '#shared/tiers/antigravity.ts'
import { isNativeMacEngine } from '#shared/protocol/pool.ts'
import { isHobkinTurn } from '#shared/protocol/hobkins.ts'
import type { RunSummary } from '#shared/protocol/snapshot.ts'

interface OperatorOptions extends Pick<HobkinsSeat, 'tierOverrides' | 'modelProblem' | 'claudeMissing' | 'antigravityMissing' | 'antigravityModels'> {
  /** Unlike ordinary eviction, a guarded End waits for the captured process's exit. */
  onEnd: (sessionFile: string) => Promise<void>
  owner: Pick<HomeOwner, 'captureExecution' | 'state' | 'snapshot'> & Partial<Pick<HomeOwner, 'selectModel' | 'canSelectLifecycleModel'>>
  operatorHome: Pick<OperatorHome, 'current'>
  root: string
  dataRoot: string
  home: () => string | null
  /** Real live native desktop, never a configuration or request value. */
  native: boolean
  /** Trusted in-app confirmation sheet for agent launch and lifecycle on the live Mac desktop. */
  confirm?: ConfirmationPrompt
  /** Trusted in-app confirmation sheet for human chat sends on the live Mac desktop. */
  chatConfirm?: ConfirmationPrompt
}
interface NativeApp extends HobkinApplication {
  inspectChatTurn?(target: string): ChatTurn | null
  bindChatSend?(target: string, request?: ChatRequest): ChatBinding | null
  lifecycleAgents?(): LifecycleAgent[]
  supportsLifecycle?(intent: LifecycleIntent): boolean
  applyLifecycle?(intent: LifecycleIntent, guard: () => void, closeEndedSession?: (actualSessionFile: string) => void | Promise<void>): Promise<{ message?: string; outcome?: 'cancellation-requested' }>
}
interface BoundLaunch {
  startBound?(args: AgentLaunchArgs, authority: { plan: AgentLaunchPlan; assertCurrent: () => void; assertDispatchable: () => void; placementPin?: string; selectedTier?: AgentLaunchArgs['selectedTier'] }): Promise<{ id: string; run: string | null; warning?: string }>
}

const sameEngine = (a: LaunchEngine | null, b: LaunchEngine) => Boolean(a && a.kind === b.kind && (a.kind === 'tier' && b.kind === 'tier' ? a.tier === b.tier && a.effort === b.effort : a.kind !== 'tier' && b.kind !== 'tier' && a.model === b.model && a.effort === b.effort))

/** Fixed production composition. The optional arguments are distinct private in-process launch/lifecycle and chat test seams. */
export function agentOperatorSeat(options: OperatorOptions, testConfirmation?: AgentLaunchSeat['confirm'], testChatConfirmation?: AgentLaunchSeat['confirm']) {
  const { owner, root, dataRoot } = options
  const confirm = testConfirmation ?? (options.native ? options.confirm : undefined)
  const chatConfirm = testChatConfirmation ?? (options.native ? (options.chatConfirm ?? options.confirm) : undefined)
  const poolOverview = poolHandlers(() => dataRoot, { live: options.native, real: options.native })['pool.overview']!
  const execution = () => {
    try {
      const directories = options.operatorHome.current(options.home(), dataRoot)
      if (!directories) return null
      const seat = owner.captureExecution()
      if (!seat || seat.home !== root || owner.state.state !== 'live' || seat.app.snapshot !== owner.snapshot || owner.snapshot?.connection !== 'connected' || seat.app.runtime.fault || seat.app.runtime.directory !== dataRoot) return null
      return { app: seat.app as NativeApp, binding: { ...directories, epoch: seat.epoch } }
    } catch { return null }
  }
  const current = (binding: AgentLaunchBinding) => {
    const seat = execution()
    if (!seat || seat.binding.home !== binding.home || seat.binding.epoch !== binding.epoch || seat.binding.dataRoot !== binding.dataRoot) throw Error('The active home changed.')
    return seat.app
  }
  const captureLifecycle = (): LifecycleSeat | null => {
    try {
      const seat = execution()
      if (!seat) return null
      const { app, binding } = seat
      const agents = [...(app.lifecycleAgents?.() ?? [])]
      const seenIds = new Set(agents.map(agent => agent.id))
      // Older/sleeping job rows can still be shown, but this observation is never a native mutation generation.
      for (const run of (owner.snapshot?.runs ?? []) as RunSummary[]) {
        if (!run.id || run.kind === 'main' || isHobkinTurn(run) || (run.state !== 'running' && run.state !== 'waiting')) continue
        const jobId = `job:${run.id}`
        if (seenIds.has(jobId)) continue
        seenIds.add(jobId)
        agents.push({ id: jobId, kind: 'job', name: run.title, generation: `observed:${binding.epoch}:${run.startedAt ?? ''}`, state: run.state === 'running' && run.idle ? 'idle' : run.state, run: run.id, ...(run.model ? { model: run.model } : {}), ...(run.effort ? { effort: run.effort } : {}) })
      }
      // Older runtimes may still supply a read-only observation of the main conversation.
      if (!seenIds.has('main:main')) {
        const main = owner.snapshot?.main as { model?: string; effort?: string } | undefined
        agents.push({ id: 'main:main', kind: 'main', name: 'the main hobkin', state: typeof owner.snapshot?.busy !== 'boolean' ? 'unknown' : owner.snapshot.busy ? 'working' : 'waiting', generation: `observed:${binding.epoch}`, ...(main?.model ? { model: main.model } : {}), ...(main?.effort ? { effort: main.effort } : {}) })
      }
      return { home: binding.home, epoch: binding.epoch, agents }
    } catch { return null }
  }
  const mainModel = (intent: LifecycleIntent) => intent.agent.kind === 'main' && ['change-model', 'change-effort'].includes(intent.action)
  const lifecycle = new AgentLifecycle({
    capture: captureLifecycle,
    supports: intent => {
      const app = execution()?.app
      return Boolean(confirm && !intent.agent.generation.startsWith('observed:') && app && (mainModel(intent) ? owner.selectModel && owner.canSelectLifecycleModel?.() : app.applyLifecycle && app.supportsLifecycle?.(intent)))
    },
    validate: async ({ action, agent, value }) => {
      if (action !== 'change-model' && action !== 'change-effort') return true
      const change = action === 'change-model' ? { model: value } : { effort: value }
      if (agent.engine === 'claude') {
        const asked = claudeChange(change)
        return !('problem' in asked) && (change.model === undefined || asked.change.model === change.model)
      }
      if (agent.engine === 'antigravity') {
        const models = await options.antigravityModels?.() ?? []
        const asked = antigravityChange(change, models)
        if ('problem' in asked || change.model !== undefined && asked.change.model !== change.model) return false
        const model = (change.model ?? agent.model)?.replace(/^antigravity\//, ''), effort = change.effort ?? agent.effort
        return (!change.model || model === 'default' || models.some(row => row.id === model)) &&
          (!effort || effort === 'default' || models.some(row => row.id === model && row.efforts.some(level => level === effort)))
      }
      const model = change.model ?? agent.model, effort = change.effort ?? agent.effort
      return agent.engine === 'pi' && !!model && !!effort && !(await options.modelProblem(model, effort))
    },
    confirm: (intent, signal) => confirm?.(lifecyclePrompt(intent), signal) ?? Promise.resolve(false),
    effect: async (intent, guard) => {
      const seat = execution()
      if (!seat) throw Error('Lifecycle operation unavailable.')
      const requireSameOwner = () => { if (current(seat.binding) !== seat.app) throw Error('The active home changed.') }
      if (mainModel(intent)) {
        if (!owner.selectModel || !owner.canSelectLifecycleModel?.()) throw Error('Main model selection unavailable.')
        const model = intent.action === 'change-model' ? intent.value : intent.agent.model
        const effort = intent.action === 'change-effort' ? intent.value : intent.agent.effort
        if (!model || !effort) throw Error('Main model selection unavailable.')
        const held = await owner.selectModel(model, effort, () => { requireSameOwner(); guard() })
        if (!held.applied || held.model !== model || held.effort !== effort) throw Object.assign(Error('Main model selection unconfirmed.'), { code: 'BINDING_APPLY_UNCONFIRMED', persisted: { id: intent.agent.id, scope: 'future-turns', model: held.model, effort: held.effort } })
        return { message: `Main conversation is on ${held.model} at ${held.effort}.` }
      }
      if (!seat.app.applyLifecycle || !seat.app.supportsLifecycle?.(intent)) throw Error('Lifecycle operation unavailable.')
      // The runtime supplies the committed file under its own End fence. Its process drain may have outlived
      // this app; check ownership again immediately before touching the host-wide warm-session pool.
      const closeEnded = intent.action === 'end' && intent.agent.kind === 'durable' ? (file: string) => {
        requireSameOwner()
        return options.onEnd(file)
      } : undefined
      return seat.app.applyLifecycle(intent, () => { requireSameOwner(); guard() }, closeEnded)
    },
  })
  function choice(engine: LaunchEngine): LaunchEngine | null {
    if (engine.kind !== 'tier') return engine
    const { claude, antigravity } = options.tierOverrides?.() ?? { claude: {}, antigravity: {} }
    const cc = claude[engine.tier], agy = antigravity[engine.tier]
    if (cc && agy) return null
    if (cc) return engine.effort ? null : { kind: 'claude', ...cc }
    if (agy) return engine.effort ? null : { kind: 'antigravity', ...agy }
    const tier = readTiers(root).tiers[engine.tier]
    return tier?.model ? { kind: 'pi', model: tier.model, effort: engine.effort ?? tier.effort } : null
  }
  async function available(engine: LaunchEngine, remote: boolean): Promise<boolean> {
    if (engine.kind === 'pi') return remote || !await options.modelProblem(engine.model, engine.effort)
    if (remote) return isNativeMacEngine(engine)
    if (engine.kind === 'tier') return false
    if (engine.kind === 'claude') return !await options.claudeMissing()
    if (!options.antigravityMissing || await options.antigravityMissing()) return false
    if (!engine.model || engine.model === 'default') return true
    return Boolean((await options.antigravityModels?.())?.some(row => row.id === engine.model && (!engine.effort || engine.effort === 'default' || row.efforts.includes(engine.effort))))
  }
  const launch: AgentLaunchSeat = {
    userHome: homedir(),
    capture: () => execution()?.binding ?? null,
    pool: () => {
      if (!execution()) throw Error('The active home is unavailable.')
      return poolOverview({})
    },
    resolveEngine: async (engine, remote) => {
      const seat = execution()
      if (!seat) return null
      const effective = choice(engine)
      if (!effective || !await available(effective, remote) || !sameEngine(choice(engine), effective) || current(seat.binding) !== seat.app) return null
      return effective
    },
    get confirm() { return (execution()?.app.hobkins as BoundLaunch | undefined)?.startBound ? confirm : undefined },
    // confirm exists only on the live native desktop (or the private in-process scripted test seam), with startBound.
    get canPinRemote() { return Boolean(this.confirm) },
    pinPlacement: (binding, target) => {
      current(binding)
      return launchPlacementPin(binding.dataRoot, target)
    },
    start: async (args, binding, plan, placementPin, signal, assertPlacement) => {
      const refused = () => Object.assign(Error('The launch is no longer available.'), { code: 'LAUNCH_REFUSED' })
      const selected = args.selectedTier && args.engine.kind !== 'tier' ? { kind: 'tier' as const, tier: args.selectedTier } : args.engine
      let app: NativeApp, durable: NonNullable<HobkinApplication['hobkins']> & Required<BoundLaunch>
      const assertDispatchable = () => {
        if (current(binding) !== app || !sameEngine(choice(selected), plan.engine) || realpathSync(plan.cwd) !== plan.cwd) throw Error('The launch choice changed.')
        assertPlacement?.()
      }
      const assertCurrent = () => {
        if (signal.aborted) throw Error('The launch approval expired.')
        assertDispatchable()
      }
      try {
        app = current(binding)
        const candidate = app.hobkins as (NonNullable<HobkinApplication['hobkins']> & BoundLaunch) | undefined
        if (signal.aborted || !candidate?.startBound || !await available(plan.engine, Boolean(args.machine))) throw refused()
        durable = candidate as typeof durable
        assertCurrent()
      } catch { throw refused() }
      // The runtime has the private signal/owner guard and rechecks inside its transaction. Never classify
      // its unexpected post-commit errors as refusals or fall back to unguarded `start`.
      const { selectedTier, ...launchArgs } = args
      return durable.startBound(launchArgs, { plan, assertCurrent, assertDispatchable, placementPin, ...(selectedTier === undefined ? {} : { selectedTier }) })
    },
  }
  const captureChat = () => execution()?.binding ?? null
  const chat = new ChatSend({ capture: captureChat, confirm: chatConfirm, inspect: (target, binding) => current(binding).inspectChatTurn?.(target) ?? null, bind: (target, binding, request) => {
    const app = current(binding)
    const bound = app.bindChatSend?.(target, request)
    return bound ? { description: bound.description, dispatch: (text, id, guard) => bound.dispatch(text, id, () => {
      guard()
      if (current(binding) !== app) throw Object.assign(Error('The active home changed.'), { code: 'CHAT_STALE' })
    }) } : null
  } })
  return { launch, lifecycle, captureLifecycle, chat, captureChat }
}
