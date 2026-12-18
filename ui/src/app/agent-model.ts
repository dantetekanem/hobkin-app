import type { ChatEffort } from '#shared/protocol/hobkins.ts'
import type { AntigravityModelOption } from '#shared/protocol/antigravity.ts'
import { ANTIGRAVITY_LEVELS, antigravityChoices } from '#shared/tiers/antigravity.ts'
import { CLAUDE_LEVELS, claudeChoices } from '#shared/tiers/claude-code.ts'
import { EFFORTS, TIER_IDS, TIER_INFO, clampEffort, type Effort, type ModelChoice, type TierId } from '#shared/tiers/tiers.ts'
import type { RunSummary } from '#shared/protocol/snapshot.ts'
import type { ChangeTarget } from '../features/chat/send-change.ts'
import type { RunningAgent } from './running-agents.ts'

/**
 * The tier or model an agent of the dock works on, for the pill at the end of its row, and what choosing another sends.
 * Pure, so the rules are tested without a window.
 */

/** A model as `provider/id`, and its thinking level, when known. */
export interface AgentModel {
  model: string | null
  effort: ChatEffort | null
}

const NONE: AgentModel = { model: null, effort: null }

/** A level as the host sends it, or null for one the window does not know. */
function effortOf(level: string | undefined): Effort | null {
  const known = EFFORTS.find((effort) => effort === level)
  return known ?? null
}

/**
 * What an agent works on: its run's own model, a durable hobkin's engine, or, between a tier hobkin's turns and for a
 * sample agent with no host (`run` undefined), what its tier runs with now. A run that names no model has none: a
 * running agent keeps the model it started on, so its tier says nothing of it.
 */
export function agentModelOf(
  agent: Pick<RunningAgent, 'tier' | 'durable' | 'onClaudeCode' | 'onAntigravity'>,
  run: Pick<RunSummary, 'model' | 'effort'> | undefined,
  tierModel: (tier: TierId) => AgentModel,
): AgentModel {
  const engine = agent.durable?.engine
  // Older hosts marked Claude runs but still sent the tier's Pi model. Never present it as Claude's.
  if (run && onClaudeCode(agent)) {
    if (!run.model?.startsWith('claude-code/')) return NONE
    return { model: run.model, effort: effortOf(run.effort) }
  }
  if (run && onAntigravity(agent)) {
    if (!run.model?.startsWith('antigravity/')) return NONE
    return { model: run.model, effort: effortOf(run.effort) }
  }
  if (engine?.kind === 'pi') return { model: engine.model, effort: engine.effort }
  if (engine?.kind === 'claude') return { model: `claude-code/${engine.model ?? 'default'}`, effort: effortOf(engine.effort) }
  if (engine?.kind === 'antigravity') return { model: `antigravity/${engine.model ?? 'default'}`, effort: effortOf(engine.effort) }
  if (run) return run.model ? { model: run.model, effort: effortOf(run.effort) } : NONE
  const resolved = tierModel(engine?.kind === 'tier' ? engine.tier : agent.tier)
  return engine?.kind === 'tier' && engine.effort ? { ...resolved, effort: engine.effort } : resolved
}

const isTier = (value: unknown): value is TierId => TIER_IDS.includes(value as TierId)

/** The tier on the agent's own record: a durable hobkin's tier engine, a run's tier from hobkin, or a sample agent's. */
function recordedTier(agent: Pick<RunningAgent, 'tier' | 'durable'>, run: Pick<RunSummary, 'tier'> | undefined): TierId | null {
  const engine = agent.durable?.engine
  if (engine) return engine.kind === 'tier' ? engine.tier : null
  if (!run) return agent.tier
  return isTier(run.tier) ? run.tier : null
}

/** Whether an agent works on what a tier runs with: the same model, and the same level where both are known. */
const runsWith = (tier: AgentModel, current: AgentModel) =>
  tier.model === current.model && (tier.effort === null || current.effort === null || tier.effort === current.effort)

/**
 * The tier an agent runs on now, for the pill, or null when it runs on a model of its own. The tier comes from the
 * agent's record, never from its model alone: a routine on no tier is not read as the tier that runs the same model.
 * hobkin keeps a run's tier when its model changes, so the record stands only while the agent works on what that tier
 * runs with now; moved to another tier's model and level, it runs on that one. A durable hobkin moved to a tier from
 * the pill is saved on that tier's Pi model, so a Pi engine runs on the tier it matches. On Claude Code the record
 * stands: its model is never a tier's, and hobkin cannot change it.
 */
export function agentTierOf(
  agent: Pick<RunningAgent, 'tier' | 'durable' | 'onClaudeCode' | 'onAntigravity'>,
  run: Pick<RunSummary, 'tier'> | undefined,
  current: AgentModel,
  tierModel: (tier: TierId) => AgentModel,
): TierId | null {
  const engine = agent.durable?.engine
  // ⌘N records the selected row separately from its binding. Null means the user explicitly chose Custom.
  if (engine?.tier !== undefined) return engine.tier
  const recorded = recordedTier(agent, run)
  if ((agent.onClaudeCode || agent.onAntigravity) && !agent.durable) return recorded
  if (!recorded && agent.durable?.engine.kind !== 'pi') return null
  if (current.model === null) return recorded
  if (recorded && (tierModel(recorded).model === null || runsWith(tierModel(recorded), current))) return recorded
  return TIER_IDS.find((tier) => tier !== recorded && runsWith(tierModel(tier), current)) ?? null
}

/** A tier in the pill's few words. */
export const tierWords = (tier: TierId): string => `${TIER_INFO[tier].label} tier`

/**
 * What choosing a tier sends: what it runs with now, only the parts that differ from what the agent works on. Null for
 * what the agent works on already, and for a tier whose model the window cannot name.
 */
export function changeForTier(current: AgentModel, tier: AgentModel): { model?: string; effort?: Effort } | null {
  if (!tier.model) return null
  const change = {
    ...(tier.model === current.model ? {} : { model: tier.model }),
    ...(tier.effort && tier.effort !== 'persistent' && tier.effort !== current.effort ? { effort: tier.effort } : {}),
  }
  return Object.keys(change).length ? change : null
}

/** The model in the pill's few words: the name the window's model lists give it, or its id without the provider. */
export function modelWords(model: string | null, choices: readonly ModelChoice[]): string | null {
  if (!model) return null
  // Claude Code's and Antigravity's defaults are the account's model, which the window cannot name.
  if (model === 'claude-code/default') return 'claude'
  if (model === 'antigravity/default') return 'antigravity'
  const named = choices.find((choice) => choice.id === model)?.name
  if (named) return named
  const slash = model.indexOf('/')
  return slash < 0 ? model : model.slice(slash + 1)
}

/** Whether an agent runs on Claude Code: a durable hobkin by its engine, or a run the host sent there. */
export const onClaudeCode = (agent: Pick<RunningAgent, 'durable' | 'onClaudeCode'>): boolean =>
  agent.durable ? agent.durable.engine.kind === 'claude' : agent.onClaudeCode === true

/** Whether an agent runs on Antigravity CLI: a durable hobkin by its engine, or a run the host sent there. */
export const onAntigravity = (agent: Pick<RunningAgent, 'durable' | 'onAntigravity'>): boolean =>
  agent.durable ? agent.durable.engine.kind === 'antigravity' : agent.onAntigravity === true

const CLAUDE_CHOICES = claudeChoices()

/** The models an agent can move to: Claude Code's or Antigravity's own, else Pi's. */
export function choicesFor(
  agent: Pick<RunningAgent, 'durable' | 'onClaudeCode' | 'onAntigravity'>,
  models: readonly ModelChoice[],
  antigravityModels: readonly AntigravityModelOption[] = [],
): readonly ModelChoice[] {
  if (onClaudeCode(agent)) return CLAUDE_CHOICES
  if (onAntigravity(agent)) return antigravityChoices(antigravityModels)
  return models
}

/**
 * Where a change for this agent goes, or why it has none: a working run by its run (`agent.change`), a durable hobkin
 * by its id (`hobkin.change`). One on Claude Code or Antigravity moves among that CLI's own models.
 */
export function changeTarget(agent: Pick<RunningAgent, 'id' | 'durable' | 'onClaudeCode' | 'onAntigravity' | 'waits'>): { target: ChangeTarget } | { why: string } {
  if (agent.durable) return { target: { hobkin: agent.durable.id } }
  if (agent.waits !== undefined) return { why: 'It waits for its time. Its model changes while it works.' }
  return { target: { agent: agent.id } }
}

/** What choosing `choice` sends: the model, with the level carried over or moved to the nearest one it offers. Null for its own model. */
export function changeFor(current: AgentModel, choice: ModelChoice): { model: string; effort?: Effort } | null {
  if (choice.id === current.model) return null
  if (current.effort === 'persistent') return { model: choice.id, effort: choice.efforts.length ? clampEffort(choice, 'medium') : 'off' }
  if (!current.effort || choice.efforts.length === 0) return { model: choice.id }
  return { model: choice.id, effort: clampEffort(choice, current.effort) }
}

/** The thinking levels of the model the agent works on, or none when the window does not know it. */
export function effortsOf(model: string | null, choices: readonly ModelChoice[]): readonly Effort[] {
  const known = choices.find((choice) => choice.id === model)
  if (known) return known.efforts
  if (model?.startsWith('claude-code/')) return [...CLAUDE_LEVELS]
  if (model?.startsWith('antigravity/')) return [...ANTIGRAVITY_LEVELS]
  return []
}
