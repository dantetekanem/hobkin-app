import { CLAUDE_MODELS, type ClaudeAgentKind, type ClaudeCodeSettings, type ClaudeModel } from '#shared/protocol/claude-code.ts'
import { ANTIGRAVITY_MODEL_PATTERN, type AntigravitySettings } from '#shared/protocol/antigravity.ts'
import { HOBKIN_ANTIGRAVITY_EFFORTS, HOBKIN_CLAUDE_EFFORTS, type HobkinAntigravityEffort, type HobkinClaudeEffort } from '#shared/protocol/hobkins.ts'
import type { AntigravityTiers } from '#shared/tiers/antigravity.ts'
import { CLAUDE_LEVELS, type ClaudeTiers } from '#shared/tiers/claude-code.ts'
import { TIER_IDS, type TierId } from '#shared/tiers/tiers.ts'
import { withAntigravityDirections } from '../antigravity/directions.ts'
import { scheduleDirections, withSharedPi } from './directions.ts'

/** Hobkin's harness: a run request and the callbacks Hobkin passes with it, answered by the run's result. */
export type Harness = (request: Record<string, unknown>, options?: unknown) => Promise<unknown>

/** What Hobkin's record of a run says about it. */
export interface RunFacts {
  id?: string
  scheduleId?: string | null
  title?: string
  status?: string
  harness?: string
  kind?: string
  session?: { name?: string; effort?: unknown; selection?: { engine?: unknown; model?: unknown; effort?: unknown } }
  /** The tier the run was given, when its record names one, as a delegated job's does. */
  tier?: unknown
  /** What a Work run works on: its project, lane and item. */
  work?: unknown
}

/** What a run on Antigravity CLI needs from the host besides the request. */
export interface AntigravityLaunch {
  runId?: string
  agy: string
  settings: AntigravitySettings
  title: string
  directions: string
  durable?: boolean
  env?: NodeJS.ProcessEnv
}

/** What a run on Claude Code needs from the host besides the request. */
export interface ClaudeLaunch {
  pinned?: boolean
  runId?: string
  durable?: boolean
  claude: string
  settings: ClaudeCodeSettings
  title: string
  directions: string
  /**
   * Claude in Chrome, for the agents the user talks to: a durable Hobkin and a job from `hobkin session`. Work runs and
   * routines run with no one there to allow a browser task, so they start without it.
   */
  chrome?: boolean
  /** The environment Claude Code starts with, when Hobkin gives the run's process something of its own. */
  env?: NodeJS.ProcessEnv
}

/** What a Work run's directions are put together from: a build's parts in the `pulse` arm (097-build-pulse), and what any run is about (103-lean-start). */
export interface BuildDirections {
  buildParts?: string[]
  workAbout?: string[]
}

const words = (value: unknown): string[] | undefined =>
  Array.isArray(value) && value.every((word) => typeof word === 'string') ? value : undefined

/** What a request's directions are chosen by, or nothing for a run that names none of it. */
function buildOf(request: Record<string, unknown>): BuildDirections | undefined {
  const buildParts = words(request.buildParts)
  const workAbout = words(request.workAbout)
  return buildParts || workAbout ? { ...(buildParts ? { buildParts } : {}), ...(workAbout ? { workAbout } : {}) } : undefined
}

export interface HarnessRoute {
  /** Hobkin's own Pi harness, as Hobkin would have built it. */
  pi: Harness
  claude: (request: Record<string, unknown>, options: unknown, launch: ClaudeLaunch) => Promise<unknown>
  /** The settings, with the tiers on Claude Code when the host keeps any. */
  settings: () => ClaudeCodeSettings & { tiers?: ClaudeTiers }
  /**
   * The tier of a Work run from a runtime before Work runs named their tier, worked out from Hobkin's data root, which
   * Hobkin passes each run as `metricsRoot`.
   */
  workTier?: (run: RunFacts, root: string | undefined) => TierId | null
  findClaude: () => string | null
  /** Hobkin's record of the running run with this harness id. Looking for it gives up once the run is stopped. */
  runFor: (harnessId: string, signal?: AbortSignal) => Promise<RunFacts | undefined>
  /** What a run with this purpose is told, put together from its parts when it is a build that names them (097-build-pulse). */
  directions: (purpose: string | undefined, build?: BuildDirections) => string
  /** Pi's AGENTS.md for a durable Hobkin that would otherwise lack it, read for each turn (`sharedPiDirections`). */
  sharedPi?: () => string
  /** Antigravity CLI routing hooks (`092-antigravity-cli`). Optional so existing Claude-only callers stay unchanged. */
  antigravity?: {
    run: (request: Record<string, unknown>, options: unknown, launch: AntigravityLaunch) => Promise<unknown>
    settings: () => AntigravitySettings & { tiers?: AntigravityTiers }
    findAgy: () => string | null
    directions: (purpose: string | undefined, build?: BuildDirections) => string
    sharedPi?: () => string
    skills?: () => string
    nativeBrowser?: () => boolean
  }
  /**
   * The environment a run on Claude Code keeps its schedules with through `hobkin schedule` (056-agent-schedules), or null
   * for one that keeps none. `commands` says whether Hobkin may run a command for it. Absent on a runtime without them.
   */
  scheduling?: (harnessId: string, options: { commands: boolean }) => Promise<unknown>
}

// Only agents that use tools move. Reflection, compatibility checks, the humanizer and the rest of Hobkin's own upkeep stay on Pi.
const WORK_PURPOSES = new Set(['work-discover', 'work-look', 'work-do'])

/** A run of Hobkin's own upkeep: one with a purpose that is not Work's. */
const isUpkeep = (purpose: unknown) => typeof purpose === 'string' && !WORK_PURPOSES.has(purpose)

/** The kind of agent a run is, or null for one that stays on Pi whatever the settings. */
function kindOf(purpose: unknown, run: RunFacts | undefined): ClaudeAgentKind | null {
  if (typeof purpose === 'string' && WORK_PURPOSES.has(purpose)) return 'work'
  if (purpose !== undefined || !run) return null
  return run.scheduleId?.startsWith('session.') ? 'sessions' : 'routines'
}

const NOT_INSTALLED = 'Claude Code is not installed on this Mac, so this agent did not start. Install it, or turn off agents on Claude Code in Settings.'
const ANTIGRAVITY_NOT_INSTALLED = 'Antigravity CLI is not installed on this Mac, so this agent did not start. Install it, or turn off agents on Antigravity in Settings.'

/** A run that cannot start because there is no `claude`, ended failed with the reason. */
const notInstalled = (request: Record<string, unknown>, settings: ClaudeCodeSettings, pinned = false) => ({
  id: request.id,
  harness: 'claude',
  status: 'failed',
  text: '',
  cost: null,
  ...(pinned ? {} : { model: `claude-code/${settings.model}` }),
  effort: request.effort,
  sessionId: null,
  freshSession: true,
  error: pinned ? 'Claude Code is not installed on this Mac. The pinned session did not start.' : NOT_INSTALLED,
})

/** A run that cannot start because there is no `agy`, ended failed with the reason. */
const antigravityNotInstalled = (request: Record<string, unknown>, settings: AntigravitySettings, pinned = false) => ({
  id: request.id,
  harness: 'antigravity',
  status: 'failed',
  text: '',
  cost: null,
  ...(pinned ? {} : { model: `antigravity/${settings.model}` }),
  effort: request.effort,
  sessionId: null,
  freshSession: true,
  error: pinned ? 'Antigravity CLI is not installed on this Mac. The pinned session did not start.' : ANTIGRAVITY_NOT_INSTALLED,
})

const oneOf = <Word extends string>(words: readonly Word[], value: unknown): Word | null => (words.includes(value as Word) ? (value as Word) : null)

/** A run whose explicit Pi effort override cannot silently route to an external CLI harness. */
const effortOverrideRefused = (request: Record<string, unknown>, target: 'claude' | 'antigravity', scope: string) => ({
  id: request.id,
  harness: 'pi',
  status: 'failed',
  text: '',
  cost: null,
  model: request.model,
  effort: undefined,
  requestedEffort: typeof request.effort === 'string' ? request.effort : undefined,
  effectiveEffort: null,
  sessionId: null,
  freshSession: true,
  error: `Per-job Pi effort override (${String(request.effort ?? 'unknown')}) cannot run while ${scope} is routed to ${target === 'claude' ? 'Claude Code' : 'Antigravity'}; no fallback was taken.`,
})

/** Read the pin from the admitted local job, never from a prompt, environment or a durable turn. */
function pinnedChoice(run: RunFacts | undefined):
  | { engine: 'claude'; model: ClaudeModel; effort: (typeof CLAUDE_LEVELS)[number] }
  | { engine: 'antigravity'; model?: string; effort?: HobkinAntigravityEffort } {
  const name = run?.session?.name
  const choice = run?.session?.selection
  if (!name || run?.status !== 'running' || run.kind !== 'background' || run.id !== `session:${name}` || run.scheduleId !== `session.${name}`) {
    throw Error('No admitted session with a valid local engine selection; no agent started.')
  }
  if (run.harness === 'claude' && choice?.engine === 'claude') {
    const model = oneOf(CLAUDE_MODELS, choice.model)
    const effort = oneOf(CLAUDE_LEVELS, choice.effort)
    if (!model || !effort) throw Error('No admitted session with a valid Claude Code selection; no agent started.')
    return { engine: 'claude', model, effort }
  }
  if (run.harness === 'antigravity' && choice?.engine === 'antigravity') {
    let model: string | undefined
    if (choice.model !== undefined) {
      if (typeof choice.model !== 'string' || !ANTIGRAVITY_MODEL_PATTERN.test(choice.model)) {
        throw Error('No admitted session with a valid Antigravity selection; no agent started.')
      }
      model = choice.model
    }
    let effort: HobkinAntigravityEffort | undefined
    if (choice.effort !== undefined) {
      const checked = oneOf(HOBKIN_ANTIGRAVITY_EFFORTS, choice.effort)
      if (!checked) throw Error('No admitted session with a valid Antigravity selection; no agent started.')
      effort = checked
    }
    return { engine: 'antigravity', ...(model === undefined ? {} : { model }), ...(effort === undefined ? {} : { effort }) }
  }
  throw Error('No admitted session with a valid local engine selection; no agent started.')
}

export interface KeptSessionEngineInput {
  tier: string
  effort?: string
  /** The engine the command pinned, or the model of the tier it named: on Pi that one always has both. */
  selection?: { engine: 'claude' | 'antigravity'; model?: string; effort?: string } | { engine: 'pi'; model: string; effort: string }
}

export type KeptSessionEngineResult =
  | { engine: { kind: 'tier'; tier: string; effort?: string } }
  | { engine: { kind: 'pi'; model: string; effort: string } }
  | { engine: { kind: 'claude' | 'antigravity'; model?: string; effort?: string }; selectedTier?: TierId }

/**
 * Resolves the engine for a kept `hobkin session --keep` durable Hobkin: honors explicit `--engine` pins and
 * configured Antigravity/Claude Code tier overrides, failing closed if the selected CLI is missing or conflicts
 * instead of silently falling back to Pi.
 */
export function resolveKeptSessionEngine(
  hooks: Pick<HarnessRoute, 'settings' | 'findClaude'> & {
    antigravity?: Pick<NonNullable<HarnessRoute['antigravity']>, 'settings' | 'findAgy'>
  },
  { tier, effort, selection }: KeptSessionEngineInput,
): KeptSessionEngineResult {
  if (selection) {
    // One of the tier's models on Pi, by name. A tier sent to another engine is about the tier's own model, not this one.
    if (selection.engine === 'pi') return { engine: { kind: 'pi', model: selection.model, effort: selection.effort } }
    if (selection.engine === 'antigravity') {
      if (!hooks.antigravity || !hooks.antigravity.findAgy()) {
        throw Error('Antigravity CLI is not installed on this Mac. The durable conversation did not start.')
      }
      return {
        engine: {
          kind: 'antigravity',
          ...(selection.model === undefined ? {} : { model: selection.model }),
          ...(selection.effort === undefined ? {} : { effort: selection.effort }),
        },
      }
    }
    if (selection.engine === 'claude') {
      if (!hooks.findClaude()) {
        throw Error('Claude Code is not installed on this Mac. The durable conversation did not start.')
      }
      return {
        engine: {
          kind: 'claude',
          ...(selection.model === undefined ? {} : { model: selection.model }),
          ...(selection.effort === undefined ? {} : { effort: selection.effort }),
        },
      }
    }
    throw Error('Unsupported durable conversation engine selection.')
  }
  const tierId = oneOf(TIER_IDS, tier)
  const claudeTier = tierId ? hooks.settings().tiers?.[tierId] : undefined
  const agyTier = tierId ? hooks.antigravity?.settings().tiers?.[tierId] : undefined
  if (claudeTier && agyTier) {
    throw Error(`The ${tierId} tier is routed to both Claude Code and Antigravity; no durable conversation started.`)
  }
  if (agyTier) {
    if (effort !== undefined) {
      throw Error(`Per-job Pi effort override (${effort}) cannot run while the ${tierId} tier is routed to Antigravity; no fallback was taken.`)
    }
    if (!hooks.antigravity?.findAgy()) {
      throw Error(ANTIGRAVITY_NOT_INSTALLED)
    }
    return {
      engine: { kind: 'antigravity', model: agyTier.model, effort: agyTier.effort },
      selectedTier: tierId!,
    }
  }
  if (claudeTier) {
    if (effort !== undefined) {
      throw Error(`Per-job Pi effort override (${effort}) cannot run while the ${tierId} tier is routed to Claude Code; no fallback was taken.`)
    }
    if (!hooks.findClaude()) {
      throw Error(NOT_INSTALLED)
    }
    return {
      engine: { kind: 'claude', model: claudeTier.model, effort: claudeTier.effort },
      selectedTier: tierId!,
    }
  }
  return { engine: { kind: 'tier', tier, ...(effort === undefined ? {} : { effort }) } }
}

/** Hobkin's data root, which it gives every run it starts as `metricsRoot`. */
const rootOf = (options: unknown): string | undefined => {
  const root = (options as { metricsRoot?: unknown } | undefined)?.metricsRoot
  return typeof root === 'string' ? root : undefined
}

/**
 * The tier a run runs at: the one its request or its record names, as Hobkin gives every Work run and delegated job its
 * tier. A runtime from before named none for a Work run, so for it the tier is worked out from the project's level
 * (`workTier`). Null for a run on no tier, such as one that finds projects.
 */
const tierOf = (request: Record<string, unknown>, run: RunFacts, root: string | undefined, workTier: HarnessRoute['workTier']): TierId | null =>
  oneOf(TIER_IDS, request.tier) ?? oneOf(TIER_IDS, run.tier) ?? workTier?.(run, root) ?? null

/** Names and values that are all text, as an environment is. */
const isEnv = (value: unknown): value is Record<string, string> =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && Object.values(value).every((entry) => typeof entry === 'string')

/** The token that makes a shell's `hobkin` commands a durable Hobkin's own (`TURN_TOKEN` in Hobkin's `hobkin-tell.mjs`). */
const TURN_TOKEN = 'HOBKIN_TURN'
const SCHEDULE_TOKEN = 'HOBKIN_SCHEDULE_TOKEN'

/**
 * What Hobkin's runtime put in a run's environment, such as its name in `HOBKIN_RUN` (057-shared-memory), over the
 * host's, or nothing when it put nothing. A run that is not a durable turn never gets a turn's token, so `hobkin memory`
 * in its shell never reads a private memory.
 */
function runEnvironment(request: Record<string, unknown>, durable = false): { env?: NodeJS.ProcessEnv } {
  // Only schedulingFor may grant shell control. Never forward a token inherited by the host or supplied by a request.
  const { [SCHEDULE_TOKEN]: _schedules, ...given } = isEnv(request.env) ? request.env : {}
  if (!durable) delete given[TURN_TOKEN]
  const host = hostEnvironment()
  if (Object.keys(given).length > 0) return { env: { ...host, ...given } }
  return host === process.env ? {} : { env: host }
}

/** The host's environment for a run that is not a durable turn: without a turn's token the host itself inherited. */
function hostEnvironment(): NodeJS.ProcessEnv {
  if (process.env[TURN_TOKEN] === undefined && process.env[SCHEDULE_TOKEN] === undefined) return process.env
  const { [TURN_TOKEN]: _turn, [SCHEDULE_TOKEN]: _schedules, ...host } = process.env
  return host
}

/**
 * What the run's runtime gives it for `hobkin schedule`, or nothing when it has none for the run or fails to say. Only
 * a run whose Claude Code permissions are "all" may have Hobkin run a command for it; Hobkin holds that to its token.
 */
async function schedulingFor(route: HarnessRoute, harnessId: string, commands: boolean): Promise<Record<string, string> | null> {
  try {
    const given = await route.scheduling?.(harnessId, { commands })
    return isEnv(given) && Object.keys(given).length > 0 ? given : null
  } catch {
    return null
  }
}

/** The run's directions and environment once it may schedule, or as they were when it may not. */
function withScheduling(
  launch: { directions: string; env?: NodeJS.ProcessEnv },
  scheduling: Record<string, string> | null,
  run: { durable: boolean; commands: boolean },
): { directions: string; env?: NodeJS.ProcessEnv } {
  if (!scheduling) return launch
  return {
    directions: `${launch.directions}\n\n${scheduleDirections(run)}`,
    env: { ...(launch.env ?? hostEnvironment()), ...scheduling },
  }
}

/**
 * What a durable Hobkin chose for Claude Code, over the settings: its model, and its thinking level. `default` for the
 * level means Claude Code's own, so none is passed: the settings then follow the run's level, and the run is given none.
 * Anything that is not one of Claude Code's own words is left out, and the settings stand.
 */
function durableChoice(chosen: unknown): { settings: Partial<Pick<ClaudeCodeSettings, 'model' | 'effort'>>; ownLevel: boolean } {
  const { model, effort } = (chosen ?? {}) as { model?: unknown; effort?: unknown }
  const named: ClaudeModel | null = oneOf(CLAUDE_MODELS, model)
  const level: HobkinClaudeEffort | null = oneOf(HOBKIN_CLAUDE_EFFORTS, effort)
  return {
    settings: {
      ...(named ? { model: named } : {}),
      ...(level ? { effort: level === 'default' ? ('tier' as const) : level } : {}),
    },
    ownLevel: level === 'default',
  }
}

function durableAntigravityChoice(chosen: unknown): { settings: Partial<Pick<AntigravitySettings, 'model' | 'effort'>>; ownLevel: boolean } {
  const { model, effort } = (chosen ?? {}) as { model?: unknown; effort?: unknown }
  const named = typeof model === 'string' && ANTIGRAVITY_MODEL_PATTERN.test(model) ? model : null
  const level: HobkinAntigravityEffort | null = oneOf(HOBKIN_ANTIGRAVITY_EFFORTS, effort)
  return {
    settings: {
      ...(named ? { model: named } : {}),
      ...(level ? { effort: level === 'default' ? ('tier' as const) : level } : {}),
    },
    ownLevel: level === 'default',
  }
}

/**
 * The `runHarness` the host gives Hobkin: a run whose kind or tier the settings send to Claude Code or Antigravity CLI
 * runs there, and every other run goes to Pi untouched. With both off and no tier on either, nothing is even looked up.
 */
export function routeHarness(route: HarnessRoute): Harness {
  return async (request, options) => {
    // A durable Hobkin on Claude Code (034-durable-hobkins) runs there whatever the settings say about agents, with
    // nothing asked, and its own directions. The model and effort are the ones it chose, or the settings'. Only a
    // durable turn takes this way: any other request that names Claude routes as before, so nothing else runs with
    // nothing asked.
    if (request.harness === 'claude' && request.purpose === 'durable') {
      const claude = route.findClaude()
      const chosen = durableChoice(request.claude)
      const conference = request.conferenceTurn === true
      const durable = { ...route.settings(), ...chosen.settings, permissions: conference ? ('ask' as const) : ('all' as const) }
      if (!claude) return notInstalled(request, durable)
      const run = await route.runFor(String(request.id), request.signal instanceof AbortSignal ? request.signal : undefined)
      if (conference) {
        return route.claude(chosen.ownLevel ? { ...request, effort: undefined } : request, options, {
          ...(run?.id ? { runId: run.id } : {}),
          durable: true,
          claude,
          settings: durable,
          title: run?.title?.trim() || 'A Hobkin',
          chrome: false,
          directions: typeof request.directions === 'string' ? request.directions : '',
          env: hostEnvironment(),
        })
      }
      const commands = durable.permissions === 'all'
      const scheduling = await schedulingFor(route, String(request.id), commands)
      const reuseSessionPrompt = typeof request.resume === 'string' && request.resume.length > 0 && request.resumePromptUnchanged !== false
      const runEnv = runEnvironment(request, true)
      const promptAndEnv = reuseSessionPrompt
        ? {
            directions: '',
            ...(scheduling ? { env: { ...(runEnv.env ?? hostEnvironment()), ...scheduling } } : runEnv),
          }
        : withScheduling(
            {
              directions: withSharedPi(typeof request.directions === 'string' ? request.directions : '', route.sharedPi?.() ?? ''),
              // The turn's token and home, so `hobkin tell` from Claude's shell is sent as this Hobkin, as on Pi.
              ...runEnv,
            },
            scheduling,
            { durable: true, commands },
          )
      return route.claude(chosen.ownLevel ? { ...request, effort: undefined } : request, options, {
        ...(run?.id ? { runId: run.id } : {}),
        durable: true,
        claude,
        settings: durable,
        title: run?.title?.trim() || 'A Hobkin',
        chrome: true,
        ...promptAndEnv,
      })
    }

    // A durable Hobkin on Antigravity CLI (092-antigravity-cli) runs bypassed (`--dangerously-skip-permissions`)
    // with warm session continuity and its own directions. Conference Room turns are strictly isolated.
    if (request.harness === 'antigravity' && request.purpose === 'durable' && route.antigravity) {
      const agy = route.antigravity.findAgy()
      const chosen = durableAntigravityChoice(request.antigravity)
      const conference = request.conferenceTurn === true
      const durable = {
        ...route.antigravity.settings(),
        ...chosen.settings,
        permissions: conference ? ('ask' as const) : ('all' as const),
        ...(conference ? { sandbox: true } : {}),
      }
      if (!agy) return antigravityNotInstalled(request, durable)
      const run = await route.runFor(String(request.id), request.signal instanceof AbortSignal ? request.signal : undefined)
      if (conference) {
        return route.antigravity.run(chosen.ownLevel ? { ...request, effort: undefined } : request, options, {
          ...(run?.id ? { runId: run.id } : {}),
          agy,
          settings: durable,
          title: run?.title?.trim() || 'A Hobkin',
          durable: true,
          directions: typeof request.directions === 'string' ? request.directions : '',
          env: hostEnvironment(),
        })
      }
      const commands = durable.permissions === 'all' && !durable.sandbox
      const scheduling = await schedulingFor(route, String(request.id), commands)
      return route.antigravity.run(chosen.ownLevel ? { ...request, effort: undefined } : request, options, {
        ...(run?.id ? { runId: run.id } : {}),
        agy,
        settings: durable,
        title: run?.title?.trim() || 'A Hobkin',
        durable: true,
        ...withScheduling(
          {
            directions: withAntigravityDirections(
              typeof request.directions === 'string' ? request.directions : '',
              route.antigravity.sharedPi?.() ?? '',
              route.antigravity.skills?.() ?? '',
              route.antigravity.nativeBrowser?.() ?? false,
            ),
            ...runEnvironment(request, true),
          },
          scheduling,
          { durable: true, commands },
        ),
      })
    }

    const claudeSettings = route.settings()
    const claudeTiers = claudeSettings.tiers ?? {}
    const someTierOnClaude = Object.keys(claudeTiers).length > 0

    const agyConfig = route.antigravity
    const agySettings = agyConfig?.settings()
    const agyTiers = agySettings?.tiers ?? {}
    const someTierOnAgy = Object.keys(agyTiers).length > 0

    // A durable Pi conversation with an explicit per-job tier effort override refuses silent bypass if that tier routes to Claude or Antigravity.
    if (request.harness === 'pi' && request.purpose === 'durable' && typeof request.effortOverride === 'string') {
      const durableTier = oneOf(TIER_IDS, request.tier)
      if (durableTier && agyTiers[durableTier]) return effortOverrideRefused(request, 'antigravity', `the ${durableTier} tier`)
      if (durableTier && claudeTiers[durableTier]) return effortOverrideRefused(request, 'claude', `the ${durableTier} tier`)
    }

    const pinned = (request.harness === 'claude' || request.harness === 'antigravity') && request.purpose === undefined
    if (!pinned && !claudeSettings.enabled && !someTierOnClaude && !agySettings?.enabled && !someTierOnAgy) {
      return route.pi(request, options)
    }

    const purpose = request.purpose as string | undefined
    if (isUpkeep(purpose)) return route.pi(request, options)
    const run = await route.runFor(String(request.id), request.signal instanceof AbortSignal ? request.signal : undefined)
    // The agent that started this job named one of the tier's models on Pi, so no tier or kind switch sends it elsewhere.
    if (!pinned && request.harness === 'pi' && run?.session?.selection?.engine === 'pi') return route.pi(request, options)
    const pin = pinned ? pinnedChoice(run) : null
    const kind = kindOf(purpose, run)
    if (!kind) return route.pi(request, options)

    // Tier overrides take precedence over kind switches. Claude and Antigravity tiers are mutually exclusive.
    const tier = (someTierOnClaude || someTierOnAgy) && run ? tierOf(request, run, rootOf(options), route.workTier) : null
    const tierOnClaude = tier ? claudeTiers[tier] : undefined
    const tierOnAgy = tier ? agyTiers[tier] : undefined
    const claudeKindOn = claudeSettings.enabled && claudeSettings.kinds[kind]
    const agyKindOn = Boolean(agySettings?.enabled && agySettings.kinds[kind])

    const target: 'claude' | 'antigravity' | null =
      pin ? pin.engine
      : tierOnAgy ? 'antigravity'
      : tierOnClaude ? 'claude'
      : agyKindOn ? 'antigravity'
      : claudeKindOn ? 'claude'
      : null

    if (!target) return route.pi(request, options)

    const hasPiEffortOverride = !pinned && request.harness === 'pi'
      && (typeof request.effortOverride === 'string' || typeof run?.session?.effort === 'string')
    if (hasPiEffortOverride) {
      const scope = (tierOnClaude || tierOnAgy) && tier ? `the ${tier} tier` : 'sessions'
      return effortOverrideRefused(request, target, scope)
    }

    // Respect `workPrompt` for Goal Work runs (`work-goal-look`/`work-goal-do`) when building directions.
    const directionsPurpose = typeof request.workPrompt === 'string' ? request.workPrompt : purpose
    // A build in the `pulse` arm reads the same parts on every engine (097-build-pulse).
    const build = buildOf(request)

    if (target === 'antigravity') {
      if (!agyConfig || !agySettings) {
        throw Error('Antigravity CLI routing is unavailable on this host. The session did not start.')
      }
      const agyPin = pin?.engine === 'antigravity' ? durableAntigravityChoice(pin) : null
      const chosen = agyPin
        ? { ...agySettings, ...agyPin.settings }
        : tierOnAgy
          ? { ...agySettings, model: tierOnAgy.model, effort: tierOnAgy.effort }
          : agySettings
      const agy = agyConfig.findAgy()
      if (!agy) return antigravityNotInstalled(request, chosen, pinned)
      const commands = chosen.permissions === 'all' && !chosen.sandbox
      const scheduling = kind === 'sessions' ? await schedulingFor(route, String(request.id), commands) : null
      const directions = agyConfig.directions(directionsPurpose, build)
      const writing = kind === 'sessions' && typeof request.humanFacingWriting === 'string' ? request.humanFacingWriting : ''
      const agyRequest = agyPin?.ownLevel ? { ...request, effort: undefined } : request
      return agyConfig.run(agyRequest, options, {
        ...(run?.id ? { runId: run.id } : {}),
        agy,
        settings: chosen,
        title: run?.title?.trim() || 'An agent',
        ...withScheduling(
          { directions: writing ? `${directions}\n\n${writing}` : directions, ...runEnvironment(request) },
          scheduling,
          { durable: false, commands },
        ),
      })
    }

    const binding = pin?.engine === 'claude' ? pin : tierOnClaude
    const chosen = binding ? { ...claudeSettings, model: binding.model, effort: binding.effort } : claudeSettings

    const claude = route.findClaude()
    // The user chose Claude Code for these agents, so a missing one is a failure to fix, not a reason to spend Pi instead.
    if (!claude) return notInstalled(request, chosen, pinned)
    // Of these, only a run started with `hobkin session` keeps schedules; Work runs and routines do not (056).
    const commands = chosen.permissions === 'all'
    const scheduling = kind === 'sessions' ? await schedulingFor(route, String(request.id), commands) : null
    const directions = route.directions(directionsPurpose, build)
    const writing = kind === 'sessions' && typeof request.humanFacingWriting === 'string' ? request.humanFacingWriting : ''
    return route.claude(request, options, {
      ...(run?.id ? { runId: run.id } : {}),
      claude,
      settings: chosen,
      ...(pinned ? { pinned: true } : {}),
      title: run?.title?.trim() || 'An agent',
      ...(kind === 'sessions' ? { chrome: true } : {}),
      ...withScheduling({ directions: writing ? `${directions}\n\n${writing}` : directions, ...runEnvironment(request) }, scheduling, { durable: false, commands }),
    })
  }
}
