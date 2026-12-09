import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { readTiers } from 'hobkin/src/cli/settings.mjs'
import type { HobkinApplication } from 'hobkin/src/cli/application.mjs'
import type { HomeOwner } from './owner.ts'
import type { OperatorHome } from './operator-home.ts'
import type { HobkinsSeat } from './hobkins.ts'
import { poolHandlers } from './pool.ts'
import { confirmNativeChange } from './native-confirmation.ts'
import { AgentLifecycle, lifecyclePrompt, type LifecycleAgent, type LifecycleIntent, type LifecycleSeat } from './agent-lifecycle.ts'
import type { AgentLaunchSeat, AgentLaunchBinding, AgentLaunchPlan, AgentLaunchArgs, LaunchEngine } from './agent-launch-http.ts'
import { launchPlacementPin } from 'hobkin/src/cli/pool/launch-placement.mjs'
import { isHobkinTurn } from '#shared/protocol/hobkins.ts'
import type { RunSummary } from '#shared/protocol/snapshot.ts'

interface OperatorOptions extends Pick<HobkinsSeat, 'tierOverrides' | 'modelProblem' | 'claudeMissing' | 'antigravityMissing' | 'antigravityModels'> {
  /** Unlike ordinary eviction, a guarded End waits for the captured process's exit. */
  onEnd: (sessionFile: string) => Promise<void>
  owner: Pick<HomeOwner, 'captureExecution' | 'state' | 'snapshot'>
  operatorHome: Pick<OperatorHome, 'current'>
  root: string
  dataRoot: string
  home: () => string | null
  /** Real live native desktop, never a configuration or request value. */
  native: boolean
}
interface NativeApp extends HobkinApplication {
  lifecycleAgents?(): LifecycleAgent[]
  supportsLifecycle?(intent: LifecycleIntent): boolean
  applyLifecycle?(intent: LifecycleIntent, guard: () => void, closeEndedSession?: (actualSessionFile: string) => void | Promise<void>): Promise<{ message?: string }>
}
interface BoundLaunch {
  startBound?(args: AgentLaunchArgs, authority: { plan: AgentLaunchPlan; assertCurrent: () => void; assertDispatchable: () => void; placementPin?: string; selectedTier?: AgentLaunchArgs['selectedTier'] }): Promise<{ id: string; run: string | null; warning?: string }>
}

const sameEngine = (a: LaunchEngine | null, b: LaunchEngine) => Boolean(a && a.kind === b.kind && (a.kind === 'tier' && b.kind === 'tier' ? a.tier === b.tier : a.kind !== 'tier' && b.kind !== 'tier' && a.model === b.model && a.effort === b.effort))

/** Fixed production composition. The optional second argument is a private in-process test seam, never exposed by the host or HTTP. */
export function agentOperatorSeat(options: OperatorOptions, testConfirmation?: AgentLaunchSeat['confirm']) {
  const { owner, root, dataRoot } = options
  const confirm = testConfirmation ?? (options.native && process.platform === 'darwin' ? confirmNativeChange : undefined)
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
      // Older/sleeping job rows can still be shown, but this observation is never a native mutation generation.
      for (const run of (owner.snapshot?.runs ?? []) as RunSummary[]) {
        if (!run.id || run.kind === 'main' || isHobkinTurn(run) || (run.state !== 'running' && run.state !== 'waiting') || agents.some(agent => agent.id === `job:${run.id}`)) continue
        agents.push({ id: `job:${run.id}`, kind: 'job', name: run.title, generation: `observed:${binding.epoch}:${run.startedAt ?? ''}`, state: run.state === 'running' && run.idle ? 'idle' : run.state, run: run.id, ...(run.model ? { model: run.model } : {}), ...(run.effort ? { effort: run.effort } : {}) })
      }
      // Main is always read-only at this endpoint. Its runtime session is not a durable agent.
      if (!agents.some(agent => agent.id === 'main:main')) {
        const main = owner.snapshot?.main as { model?: string; effort?: string } | undefined
        agents.push({ id: 'main:main', kind: 'main', name: 'the main hobkin', state: typeof owner.snapshot?.busy !== 'boolean' ? 'unknown' : owner.snapshot.busy ? 'working' : 'waiting', generation: binding.epoch, ...(main?.model ? { model: main.model } : {}), ...(main?.effort ? { effort: main.effort } : {}) })
      }
      return { home: binding.home, epoch: binding.epoch, agents }
    } catch { return null }
  }
  const lifecycle = new AgentLifecycle({
    capture: captureLifecycle,
    supports: intent => {
      const app = execution()?.app
      return Boolean(confirm && !intent.agent.generation.startsWith('observed:') && app?.applyLifecycle && app.supportsLifecycle?.(intent))
    },
    confirm: (intent, signal) => confirm?.(lifecyclePrompt(intent), signal) ?? Promise.resolve(false),
    effect: async (intent, guard) => {
      const seat = execution()
      if (!seat?.app.applyLifecycle || !seat.app.supportsLifecycle?.(intent)) throw Error('Lifecycle operation unavailable.')
      const requireSameOwner = () => { if (current(seat.binding) !== seat.app) throw Error('The active home changed.') }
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
    if (cc) return { kind: 'claude', ...cc }
    if (agy) return { kind: 'antigravity', ...agy }
    const tier = readTiers(root).tiers[engine.tier]
    return tier?.model ? { kind: 'pi', model: tier.model, effort: tier.effort } : null
  }
  async function available(engine: LaunchEngine, remote: boolean): Promise<boolean> {
    if (engine.kind === 'pi') return remote || !await options.modelProblem(engine.model, engine.effort)
    if (remote || engine.kind === 'tier') return false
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
      return poolHandlers(() => dataRoot)['pool.overview']!({})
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
    start: async (args, binding, plan, placementPin, signal) => {
      const refused = () => Object.assign(Error('The launch is no longer available.'), { code: 'LAUNCH_REFUSED' })
      const selected = args.selectedTier && args.engine.kind !== 'tier' ? { kind: 'tier' as const, tier: args.selectedTier } : args.engine
      let app: NativeApp, durable: NonNullable<HobkinApplication['hobkins']> & Required<BoundLaunch>
      const assertDispatchable = () => {
        if (current(binding) !== app || !sameEngine(choice(selected), plan.engine) || realpathSync(plan.cwd) !== plan.cwd) throw Error('The launch choice changed.')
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
  return { launch, lifecycle, captureLifecycle }
}
