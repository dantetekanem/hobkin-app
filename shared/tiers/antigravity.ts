import {
  ANTIGRAVITY_LEVELS,
  ANTIGRAVITY_MODEL_PATTERN,
  antigravitySettings,
  changeAntigravity,
  type AntigravityChange,
  type AntigravityLevel,
  type AntigravityModelOption,
  type AntigravitySettings,
  type AntigravityStatus,
} from '../protocol/antigravity.ts'
import { TIER_IDS, type Effort, type ModelChoice, type TierId } from './tiers.ts'

/**
 * Tiers on Antigravity CLI (`092-antigravity-cli`). A tier may run on Antigravity with one of the account's
 * Antigravity models and a thinking level. It keeps its Pi model in hobkin's config for runs that cannot use
 * Antigravity, and the host keeps which tiers run on Antigravity in `antigravity.json`, beside its other settings.
 * Pure rules shared by host and window.
 */

export { ANTIGRAVITY_LEVELS, type AntigravityLevel }

/** A tier on Antigravity: the model slug (or `default`) and thinking level. */
export interface AntigravityTier {
  model: string
  effort: AntigravityLevel
}
export type AntigravityTiers = Partial<Record<TierId, AntigravityTier>>
/** A tier given an Antigravity choice runs on Antigravity, and null clears it. Whatever is left out stays. */
export type AntigravityTiersChange = Partial<Record<TierId, AntigravityTier | null>>

/** The Antigravity settings as a host that keeps tiers holds them. */
export type AntigravityWithTiers = AntigravitySettings & { tiers: AntigravityTiers }
export type AntigravityWithTiersChange = AntigravityChange & { tiers?: AntigravityTiersChange }

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const isOneOf = <Word extends string>(words: readonly Word[], value: unknown): value is Word => words.includes(value as Word)
const isModel = (value: unknown): value is string => typeof value === 'string' && ANTIGRAVITY_MODEL_PATTERN.test(value)

/** Tiers on Antigravity from a file or a message. Invalid entries are omitted. */
export function antigravityTiers(value: unknown): AntigravityTiers {
  const given = isObject(value) ? value : {}
  const tiers: AntigravityTiers = {}
  for (const tier of TIER_IDS) {
    const own = given[tier]
    if (!isObject(own) || !isModel(own.model) || !isOneOf(ANTIGRAVITY_LEVELS, own.effort)) continue
    tiers[tier] = { model: own.model, effort: own.effort }
  }
  return tiers
}

/** The tiers on Antigravity a host reports with its settings, or null for an older host. */
export function antigravityTiersOf(settings: unknown): AntigravityTiers | null {
  return isObject(settings) && isObject(settings.tiers) ? antigravityTiers(settings.tiers) : null
}

/** The settings `antigravity.json` holds. */
export function antigravityWithTiers(value: unknown): AntigravityWithTiers {
  return { ...antigravitySettings(value), tiers: antigravityTiers(isObject(value) ? value.tiers : null) }
}

/** The tiers on Antigravity after a change. */
export function changeAntigravityTiers(tiers: AntigravityTiers, change: AntigravityTiersChange): AntigravityTiers {
  const next: Record<string, unknown> = { ...tiers }
  for (const tier of TIER_IDS) {
    if (tier in change) next[tier] = change[tier]
  }
  return antigravityTiers(next)
}

/** The settings after a change. */
export function changeAntigravitySettings(settings: AntigravityWithTiers, change: AntigravityWithTiersChange): AntigravityWithTiers
export function changeAntigravitySettings(settings: AntigravitySettings, change: AntigravityWithTiersChange): AntigravitySettings
export function changeAntigravitySettings(settings: AntigravitySettings, change: AntigravityWithTiersChange): AntigravitySettings {
  const { tiers, ...rest } = change
  const next = changeAntigravity(settings, rest)
  const kept = antigravityTiersOf(settings)
  if (kept === null) return next

  const withTiers: AntigravityWithTiers = { ...next, tiers: tiers ? changeAntigravityTiers(kept, tiers) : kept }
  return withTiers
}

/** The group name in model pickers for Antigravity choices. */
export const ANTIGRAVITY = 'Antigravity'

/** Model ID prefix for Antigravity choices. Distinct from Pi provider/id and `claude-code/`. */
export const ANTIGRAVITY_PREFIX = 'antigravity/'

/**
 * Antigravity's models as the model list offers them: Account default plus the live models reported
 * by `agy acp` (with each model's supported thinking levels).
 */
export function antigravityChoices(models: readonly AntigravityModelOption[] = []): ModelChoice[] {
  const seen = new Set<string>(['default'])
  const choices: ModelChoice[] = [
    {
      id: `${ANTIGRAVITY_PREFIX}default`,
      name: 'Account default',
      provider: ANTIGRAVITY,
      efforts: ANTIGRAVITY_LEVELS,
    },
  ]
  for (const model of models) {
    if (!model.id || seen.has(model.id)) continue
    seen.add(model.id)
    choices.push({
      id: `${ANTIGRAVITY_PREFIX}${model.id}`,
      name: model.name || model.id,
      provider: ANTIGRAVITY,
      efforts: model.efforts.length > 0 ? model.efforts : ['medium'],
    })
  }
  return choices
}

/** The Antigravity model slug a choice in the list stands for, or null for non-Antigravity choices. */
export function antigravityModelOf(id: string | null | undefined): string | null {
  const model = id?.startsWith(ANTIGRAVITY_PREFIX) ? id.slice(ANTIGRAVITY_PREFIX.length) : null
  return isModel(model) ? model : null
}

const EFFORT_SUFFIX = /-(?:low|medium|high|xhigh|max)$/

/**
 * Normalizes a saved Antigravity model slug against the live base model list.
 * Strips legacy effort suffixes (e.g. `gemini-4-neon-xhigh` -> `gemini-4-neon`) when the base model exists
 * (or when no live list is loaded yet).
 */
export function normalizeAntigravityModel(slug: string, models: readonly AntigravityModelOption[] = []): string {
  if (!slug || slug === 'default') return slug
  if (models.some((m) => m.id === slug)) return slug
  const base = slug.replace(EFFORT_SUFFIX, '')
  if (base && base !== slug && (models.length === 0 || models.some((m) => m.id === base))) return base
  return slug
}

/** Friendly display name for an Antigravity model slug. */
export function antigravityModelLabel(slug: string, models: readonly AntigravityModelOption[] = []): string {
  if (!slug || slug === 'default') return 'Account default'
  const normalized = normalizeAntigravityModel(slug, models)
  const found = models.find((m) => m.id === normalized)
  return found?.name ?? normalized
}

const NOT_AN_ANTIGRAVITY_LEVEL = `Antigravity thinks at ${ANTIGRAVITY_LEVELS.slice(0, -1).join(', ')} or ${ANTIGRAVITY_LEVELS.at(-1)}.`

/**
 * A change from an agent's message box (`/model` or `/effort`) for an agent on Antigravity.
 * Accepts a raw slug (`gemini-4-neon`), a prefixed ID (`antigravity/gemini-4-neon`), or an unambiguous
 * substring/name match when live `models` are provided.
 */
export function antigravityChange(
  asked: { model?: string; effort?: string },
  models: readonly AntigravityModelOption[] = [],
): { change: { model?: string; effort?: AntigravityLevel } } | { problem: string } {
  let model: string | undefined
  if (asked.model !== undefined) {
    const raw = asked.model.startsWith(ANTIGRAVITY_PREFIX) ? asked.model.slice(ANTIGRAVITY_PREFIX.length) : asked.model
    const trimmed = raw.trim()
    if (trimmed === 'default') {
      model = 'default'
    } else if (models.length > 0) {
      const lower = trimmed.toLowerCase()
      const exact = models.find((m) => m.id.toLowerCase() === lower || m.name.toLowerCase() === lower)
      if (exact) {
        model = exact.id
      } else {
        const matches = models.filter((m) => m.id.toLowerCase().includes(lower) || m.name.toLowerCase().includes(lower))
        if (matches.length === 1) model = matches[0]!.id
        else if (matches.length > 1) return { problem: `"${trimmed}" matches several Antigravity models: ${matches.map((m) => m.id).join(', ')}.` }
        else if (isModel(trimmed)) model = trimmed
        else return { problem: `Antigravity has no model matching "${trimmed}".` }
      }
    } else if (isModel(trimmed)) {
      model = trimmed
    } else {
      return { problem: `"${trimmed}" is not a valid Antigravity model name.` }
    }
  }
  if (asked.effort !== undefined && !isOneOf(ANTIGRAVITY_LEVELS, asked.effort)) {
    return { problem: NOT_AN_ANTIGRAVITY_LEVEL }
  }
  const change = {
    ...(model === undefined ? {} : { model }),
    ...(asked.effort === undefined ? {} : { effort: asked.effort }),
  }
  return { change }
}

/** A durable hobkin's Antigravity choice in plain words. */
export function antigravityEngineWords({ model, effort }: { model?: string; effort?: string }, models: readonly AntigravityModelOption[] = []): string {
  const named = !model || model === 'default' ? "Antigravity's default model" : `Antigravity's ${antigravityModelLabel(model, models)}`
  const level = !effort || effort === 'default' ? 'its usual level' : effort
  return `${named} at ${level}`
}

/** A tier on Antigravity as its card shows it. Null when the tier is not on Antigravity. */
export function shownAntigravity(tiers: AntigravityTiers, tier: TierId): { model: string; effort: Effort; follows: null } | null {
  const own = tiers[tier]
  return own ? { model: `${ANTIGRAVITY_PREFIX}${own.model}`, effort: own.effort, follows: null } : null
}

/** A tier on Antigravity in the Models tile's few words. */
export function antigravityTierName(tier: AntigravityTier, models: readonly AntigravityModelOption[] = []): string {
  return `${ANTIGRAVITY} · ${antigravityModelLabel(tier.model, models)}`
}

/** The Antigravity group of one card's model list. */
export type AntigravityGroup = { offered: true } | { offered: false; note: string }

const LEAD_ON_PI = "hobkin's chat runs on Pi, so only the four tiers can run on Antigravity."
const NOT_FOUND = 'Antigravity CLI is not installed on this Mac. Get it in Subscriptions, then choose it here.'

/**
 * The Antigravity group for the lead's list or a tier's, from what `antigravity.read` said.
 */
export function antigravityGroup(target: TierId | 'lead', state: { status: AntigravityStatus; settings: unknown } | null): AntigravityGroup | null {
  if (!state || antigravityTiersOf(state.settings) === null) return null
  if (target === 'lead') return { offered: false, note: LEAD_ON_PI }
  return state.status.installed ? { offered: true } : { offered: false, note: NOT_FOUND }
}

/** What `antigravity.apply` needs to turn `saved` into `draft`. Null when nothing changed. */
export function antigravityTiersChange(saved: AntigravityTiers, draft: AntigravityTiers): AntigravityTiersChange | null {
  const change: AntigravityTiersChange = {}
  for (const tier of TIER_IDS) {
    const before = saved[tier]
    const after = draft[tier]
    if (before?.model !== after?.model || before?.effort !== after?.effort) change[tier] = after ?? null
  }
  return Object.keys(change).length ? change : null
}
