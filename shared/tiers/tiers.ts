import type { AntigravityLevel } from '../protocol/antigravity.ts'
import type { ClaudeTier } from './claude-code.ts'
import type { SpecialistSettings } from './specialists.ts'

/**
 * Model tiers for delegated work. A tier has a model and a thinking level of its own, and may offer others, from any
 * subscription: Hobkin names the tier when it starts an agent, and may name one of its models. See _specs/017-model-tiers
 * and _specs/101-model-routing.
 *
 * Pure rules only, shared by the host and the UI.
 */

export const TIER_IDS = ['fast', 'mid', 'high', 'max'] as const
export type TierId = (typeof TIER_IDS)[number]

/**
 * Thinking levels, weakest first: Pi's own (MODEL_THINKING_LEVELS in pi-ai), which are also the ones Hobkin accepts
 * for its main model and its tiers (MAIN_EFFORTS in shared/commands/registry.ts). A model has only some of them, and
 * only those are offered for it. The order is what "nearest" means when a level has to move.
 */
export const EFFORTS = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORTS)[number]

export interface TierSetting {
  /** Pi's `provider/id`. */
  model: string
  effort: Effort
}

export type SlotRole = 'read' | 'write'
export const AGY_SLOT_MODEL_PATTERN = /^(?!default$)[a-z0-9][a-z0-9._-]{0,127}$/
export type SlotBinding = ({ engine: 'pi' } & TierSetting) | ({ engine: 'claude' } & ClaudeTier) | { engine: 'agy'; model: string; effort: AntigravityLevel }
export type AgySlotCapability = { supported: true } | { supported: false; needs: string }
export const AGY_SLOT_NEEDS_TEAMS = 'The selected pi-extended-teams package does not advertise native Antigravity child support.'
export type SlotPairs = Partial<Record<TierId, Partial<Record<SlotRole, SlotBinding>>>>
export type SlotReport = {
  engine: 'pi' | 'claude' | 'agy' | 'external'
  /** For an external binding, the name of the user's profile, not a guess at the model in its arguments. */
  model: string | null
  effort: Effort | null
  kind?: 'claude' | 'opencode' | 'amp' | 'codex' | 'agy'
  follows: 'tier' | 'read' | null
} & ({ runs: true } | { runs: false; needs: string })
export type SlotReports = Record<TierId, Record<SlotRole, SlotReport>>

/** A model a tier offers beside its own. `default` is the level Antigravity gives the model itself. */
export type TierModel = ({ engine: 'pi' } & TierSetting) | ({ engine: 'claude' } & ClaudeTier) | { engine: 'antigravity'; model: string; effort: AntigravityLevel | 'default' }
export const MOST_TIER_MODELS = 12

export interface TiersConfig {
  /** Bindings of children only. resolveTier and jobs on a tier never consult them. */
  slots?: SlotPairs
  /** The main chat. It is the lead, not a tier. */
  lead: TierSetting
  /** A tier that is null follows the lead. */
  tiers: Record<TierId, TierSetting | null>
}

/**
 * The two tiers a change review uses (`032-change-review`): the Reviewer builds it, reading the change and rating its
 * risk, and Quick checks the finished review once. Each names one of the four tiers.
 */
export const REVIEW_ROLES = ['reviewer', 'quick'] as const
export type ReviewRole = (typeof REVIEW_ROLES)[number]
export type ReviewTiers = Record<ReviewRole, TierId>
export const DEFAULT_REVIEW_TIERS: ReviewTiers = { reviewer: 'high', quick: 'fast' }
export const REVIEW_ROLE_INFO: Record<ReviewRole, { label: string; meantFor: string }> = {
  reviewer: { label: 'Reviewer', meantFor: 'Builds a change review: reads the change, rates its risk and writes what you read' },
  quick: { label: 'Quick', meantFor: 'Checks the finished review once, as a reader who knows nothing else' },
}

/** One tier as Hobkin runs it now. `follows`: whose model it uses while it has none of its own, the chat's (`main`) or the checks' (`background`); null once it has its own. */
export interface HostTier {
  /** Pi's `provider/id`, or null when what it follows runs on Pi's own default. */
  model: string | null
  effort: Effort
  follows: 'main' | 'background' | null
}

/** Hobkin's own tiers, as its `config.json` holds them and its host hands them to the window (`tiers.read`, `tiers.apply`). */
export interface HostTiers {
  /** Absent on a home using the original four tiers without a saved team. */
  specialists?: SpecialistSettings
  /** True only for the selected delegation extension with specialist spawn support. */
  specialistsSupported?: boolean
  /** The main chat's model and effort. It is changed with `models.select`, not here. */
  lead: { model: string | null; effort: Effort }
  tiers: Record<TierId, HostTier>
  review: ReviewTiers
  /** The models each tier offers beside its own, by the short name an agent picks one with. Absent without a home to keep them in, and on hosts from before them. */
  models?: Record<TierId, (TierModel & { name: string })[]>
  /** Absent on hosts from before child bindings. */
  slots?: SlotReports
  /** Capability of the selected Teams package, not a live execution or account check. */
  slotCapabilities?: { agy: AgySlotCapability }
}

/** What `tiers.apply` saves: a model and effort for a tier, null to let it follow again, every other model a tier offers, and the tier of a review role. Whatever is left out stays. */
export interface TiersChange {
  specialists?: SpecialistSettings
  models?: Partial<Record<TierId, TierModel[]>>
  tiers?: Partial<Record<TierId, TierSetting | null>>
  review?: Partial<ReviewTiers>
  slots?: Partial<Record<TierId, Partial<Record<SlotRole, SlotBinding | null>>>>
}

export interface ModelChoice {
  id: string
  name: string
  provider: string
  /** The thinking levels this model supports. */
  efforts: readonly Effort[]
  /** An optional host capability used only by the local durable chat controls. */
  persistent?: true
  /** Context size in tokens, when the provider reports one. */
  context?: number
}

export const TIER_INFO: Record<TierId, { label: string; meantFor: string }> = {
  fast: { label: 'Fast', meantFor: 'Collecting, searching, small mechanical edits' },
  mid: { label: 'Mid', meantFor: 'Ordinary features, reviews and checks' },
  high: { label: 'High', meantFor: 'Work that spans a system or needs careful analysis' },
  max: { label: 'Max', meantFor: 'Rare, high-risk work: security, data, recovery' },
}

/** What a tier runs with right now. An unset tier runs with the lead's model and effort. */
export function resolveTier(config: TiersConfig, tier: TierId): TierSetting & { followsLead: boolean } {
  const own = config.tiers[tier]
  return own ? { ...own, followsLead: false } : { ...config.lead, followsLead: true }
}

/** The effort to use on a model: the one asked for, or the nearest one the model supports. A tie goes to the lower effort. */
export function clampEffort(model: Pick<ModelChoice, 'efforts'>, effort: Effort): Effort {
  if (model.efforts.includes(effort)) return effort
  if (model.efforts.length === 0) return effort
  const wanted = EFFORTS.indexOf(effort)
  let nearest = model.efforts[0]!
  let bestIdx = EFFORTS.indexOf(nearest)
  let bestDist = Math.abs(bestIdx - wanted)
  for (let i = 1; i < model.efforts.length; i++) {
    const candidate = model.efforts[i]!
    const candIdx = EFFORTS.indexOf(candidate)
    const distance = Math.abs(candIdx - wanted)
    if (distance < bestDist || (distance === bestDist && candIdx < bestIdx)) {
      nearest = candidate
      bestIdx = candIdx
      bestDist = distance
    }
  }
  return nearest
}

/**
 * Sets the model of the lead or of one tier. The effort is kept when the model supports it, and moved to
 * the nearest supported one otherwise. `effortMovedFrom` names the old effort when it had to move.
 */
export function setTierModel(config: TiersConfig, target: TierId | 'lead', model: ModelChoice): { config: TiersConfig; effortMovedFrom: Effort | null } {
  const current = target === 'lead' ? config.lead : resolveTier(config, target)
  const effort = clampEffort(model, current.effort)
  const setting: TierSetting = { model: model.id, effort }
  return {
    config: target === 'lead' ? { ...config, lead: setting } : { ...config, tiers: { ...config.tiers, [target]: setting } },
    effortMovedFrom: effort === current.effort ? null : current.effort,
  }
}

/** Models whose name or provider contains every word of the search, ignoring case. */
export function filterModels<T extends ModelChoice>(models: readonly T[], search: string): T[] {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean)
  return models.filter((model) => {
    const text = `${model.provider} ${model.name} ${model.id}`.toLowerCase()
    return words.every((word) => text.includes(word))
  })
}
