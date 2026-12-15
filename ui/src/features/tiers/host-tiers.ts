import { ANTIGRAVITY_LEVELS, type AntigravityModelOption, type AntigravityStatus } from '#shared/protocol/antigravity.ts'
import { ANTIGRAVITY, ANTIGRAVITY_PREFIX, antigravityModelOf, antigravityTierName, type AntigravityTier, type AntigravityTiers } from '#shared/tiers/antigravity.ts'
import { CLAUDE_LEVELS, claudeModelOf, claudeTierName, type ClaudeTiers } from '#shared/tiers/claude-code.ts'
import {
  AGY_SLOT_MODEL_PATTERN,
  AGY_SLOT_NEEDS_TEAMS,
  DEFAULT_REVIEW_TIERS,
  type AgySlotCapability,
  REVIEW_ROLES,
  TIER_IDS,
  type Effort,
  type HostTiers,
  type ModelChoice,
  type ReviewTiers,
  type TierId,
  type TierSetting,
  type SlotBinding,
  type SlotReport,
  type SlotReports,
  type SlotRole,
  clampEffort,
  type TiersChange,
  type TiersConfig,
} from '#shared/tiers/tiers.ts'

/**
 * How the Models window holds hobkin's tiers, and what it sends back. Pure rules, so they are tested without a
 * window or a host. The host's side is `tiers.read` and `tiers.apply` (017-model-tiers).
 */

/** Whose model a tier runs with while it has none of its own: the chat's (`main`) or the checks' (`background`). */
export type Follows = 'main' | 'background'

/** What the checks run with. A null model is Pi's own default. */
export interface Followed {
  model: string | null
  effort: Effort
}

/** hobkin's tiers as the window holds them. */
export interface TiersView {
  config: TiersConfig
  review: ReviewTiers
  /** Whose model each tier follows while it has none of its own. */
  follows: Record<TierId, Follows>
  /** What the checks run with, once hobkin has said. It says so only through a tier that follows them. */
  checks: Followed | null
  slots?: SlotReports
  slotCapabilities?: HostTiers['slotCapabilities']
}

/** Without a host every unset tier follows the lead, as the window has always shown. */
export const LEAD_FOLLOWS: Record<TierId, Follows> = { fast: 'main', mid: 'main', high: 'main', max: 'main' }

/**
 * hobkin's own rule (`src/cli/tiers.mjs` in hobkin): fast follows the checks' model and the others the chat's. hobkin
 * says whom a tier follows only while it follows, so this names whom a tier with a model of its own would follow again.
 */
export const HOBKIN_FOLLOWS: Record<TierId, Follows> = { fast: 'background', mid: 'main', high: 'main', max: 'main' }

/**
 * What the window shows once hobkin has answered. `shown` is what it showed before: its lead stays when hobkin has no
 * model for the chat, and its checks stay when no tier follows them now.
 */
export function fromHost(host: HostTiers, shown: Pick<TiersView, 'config' | 'checks'>): TiersView {
  const tiers = {} as Record<TierId, TierSetting | null>
  const follows = {} as Record<TierId, Follows>
  let checks = shown.checks
  for (const tier of TIER_IDS) {
    const { model, effort, follows: whose } = host.tiers[tier]
    tiers[tier] = whose === null && model ? { model, effort } : null
    follows[tier] = whose ?? HOBKIN_FOLLOWS[tier]
    if (whose === 'background') checks = { model, effort }
  }
  const lead = host.lead.model ? { model: host.lead.model, effort: host.lead.effort } : shown.config.lead
  return { config: { lead, tiers }, review: { ...host.review }, follows, checks, slots: host.slots, slotCapabilities: host.slotCapabilities }
}

const sameSetting = (a: TierSetting | null, b: TierSetting | null) => a === b || (a !== null && b !== null && a.model === b.model && a.effort === b.effort)

/**
 * What `tiers.apply` needs to turn `saved` into `draft`: each tier and review role that changed, a tier that follows
 * again as null. Null when nothing did, since hobkin refuses an empty change. The lead is not in it: it goes through
 * `models.select`.
 */
export function tiersChange(saved: Pick<TiersView, 'config' | 'review'>, draft: Pick<TiersView, 'config' | 'review'>): TiersChange | null {
  const tiers: NonNullable<TiersChange['tiers']> = {}
  for (const tier of TIER_IDS) {
    const after = draft.config.tiers[tier]
    if (!sameSetting(saved.config.tiers[tier], after)) tiers[tier] = after ? { model: after.model, effort: after.effort } : null
  }
  const review: NonNullable<TiersChange['review']> = {}
  for (const role of REVIEW_ROLES) if (saved.review[role] !== draft.review[role]) review[role] = draft.review[role]

  const change: TiersChange = {}
  if (Object.keys(tiers).length) change.tiers = tiers
  if (Object.keys(review).length) change.review = review
  return change.tiers || change.review ? change : null
}

/** One tier as the window shows it. */
export interface ShownTier {
  /** Pi's `provider/id`. Null when what it follows runs on Pi's own default, or, with no effort either, when hobkin has not said what the checks run with. */
  model: string | null
  effort: Effort | null
  /** Whose model it follows; null once it has its own. */
  follows: Follows | null
}

/** What a tier runs with: its own setting, the lead's, or the checks'. */
export function shownTier(view: Pick<TiersView, 'config' | 'follows' | 'checks'>, tier: TierId): ShownTier {
  const own = view.config.tiers[tier]
  if (own) return { ...own, follows: null }
  if (view.follows[tier] === 'background') return { model: view.checks?.model ?? null, effort: view.checks?.effort ?? null, follows: 'background' }
  return { ...view.config.lead, follows: 'main' }
}

/** The setting a tier takes when it stops following: what it runs with now, or the lead's when that is not a model the window can name. */
export function ownSetting(shown: ShownTier, lead: TierSetting): TierSetting {
  return shown.model && shown.effort ? { model: shown.model, effort: shown.effort } : lead
}

/** The name the window shows for a tier's model. */
export function modelName(shown: ShownTier, models: readonly ModelChoice[]): string {
  if (shown.model) return models.find((model) => model.id === shown.model)?.name ?? shown.model
  return shown.effort ? "Pi's default" : 'The checks model'
}

/** Settings and the launch sheet must describe the same harness, not just its Pi fallback. */
export function effectiveTier(
  view: Pick<TiersView, 'config' | 'follows' | 'checks'>,
  tier: TierId,
  overrides: ClaudeTiers,
  models: readonly ModelChoice[],
  antigravityOverrides: AntigravityTiers = {},
  antigravityModels: readonly AntigravityModelOption[] = [],
) {
  const claude = overrides[tier] ?? null
  if (claude) return { model: claudeTierName(claude), effort: claude.effort, follows: null, claude, antigravity: null as AntigravityTier | null }
  const antigravity = antigravityOverrides[tier] ?? null
  if (antigravity) return { model: antigravityTierName(antigravity, antigravityModels), effort: antigravity.effort, follows: null, claude: null, antigravity }
  const shown = shownTier(view, tier)
  return { model: modelName(shown, models), effort: shown.effort, follows: shown.follows, claude: null, antigravity: null as AntigravityTier | null }
}

const FOLLOWED: Record<Follows, string> = { main: 'hobkin', background: 'checks' }

/** Whose model a tier follows, in the card's few words, and the button that makes it follow again. */
export function followsWords(follows: Follows): { follows: string; follow: string } {
  return { follows: `Follows ${FOLLOWED[follows]}`, follow: `Follow ${FOLLOWED[follows]}` }
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/**
 * The window's saved tiers from an earlier version. Version 1 kept only `config`, from before the review roles, which
 * start at their defaults. A saved value that is not tiers gives way to `fallback`, so the window starts over instead of failing.
 */
export function migrateSavedTiers(saved: unknown, fallback: TiersConfig): Pick<TiersView, 'config' | 'review'> {
  const config = isObject(saved) && isObject(saved.config) && isObject(saved.config.lead) && isObject(saved.config.tiers) ? (saved.config as unknown as TiersConfig) : fallback
  return { config, review: DEFAULT_REVIEW_TIERS }
}

export type SlotEdits = NonNullable<TiersChange['slots']>
export const SLOT_ROLES = ['read', 'write'] as const
export const SLOT_NEEDS = 'A pi-extended-teams release with the process transport; 2.8.1 only runs external profiles in Herdr.'

/** Whole-tier choices can use the account default and fixed effort. A native Teams slot cannot. */
export function agySlotChoices(capability: AgySlotCapability | undefined, status: (Pick<AntigravityStatus, 'installed' | 'signedIn'> & { models: readonly AntigravityModelOption[] }) | null): { models: ModelChoice[]; note?: string } {
  if (!capability?.supported) return { models: [], note: capability?.needs ?? AGY_SLOT_NEEDS_TEAMS }
  if (!status?.installed || status.signedIn !== true) return { models: [], note: 'A signed-in Antigravity CLI and its live model catalog are required.' }
  const seen = new Set<string>()
  const models: ModelChoice[] = []
  for (const model of status.models) {
    const efforts = ANTIGRAVITY_LEVELS.filter((level) => model.explicitEfforts?.includes(level))
    if (!AGY_SLOT_MODEL_PATTERN.test(model.id) || !efforts.length || seen.has(model.id)) continue
    seen.add(model.id)
    models.push({ id: `${ANTIGRAVITY_PREFIX}${model.id}`, name: model.name || model.id, provider: ANTIGRAVITY, efforts })
  }
  return models.length ? { models } : { models, note: 'The live Antigravity catalog has no models with explicit effort levels.' }
}

/** Child defaults are Pi's tier binding, independently of the run's Claude Code override. Followed rows are
 * derived anew from the draft: editing a read changes an inherited write, but never an explicit write. */
export function shownSlot(view: Pick<TiersView, 'config' | 'follows' | 'checks' | 'slots' | 'slotCapabilities'>, edits: SlotEdits, tier: TierId, role: SlotRole, savedConfig = view.config): SlotReport {
  const saved = view.slots?.[tier][role]
  const edit = edits[tier]?.[role]
  const agy = view.slotCapabilities?.agy
  const agyNeeds = agy?.supported === false ? agy.needs : AGY_SLOT_NEEDS_TEAMS
  if (edit) {
    if (edit.engine === 'pi' || edit.engine === 'agy' && agy?.supported) return { ...edit, follows: null, runs: true }
    return { ...edit, follows: null, runs: false, needs: edit.engine === 'agy' ? agyNeeds : SLOT_NEEDS }
  }
  if (edit === undefined && saved?.follows === null) {
    if (saved.engine === 'agy' && saved.runs && !agy?.supported) return { ...saved, runs: false, needs: agyNeeds }
    return saved
  }
  if (role === 'write') {
    const read = shownSlot(view, edits, tier, 'read', savedConfig)
    // A native AGY or a user's external harness belongs only to its explicitly selected role.
    if (read.follows === null && (read.engine === 'pi' || read.engine === 'claude')) {
      if (saved?.follows === 'read' && saved.model === read.model && saved.effort === read.effort && saved.engine === read.engine) return saved
      return { ...read, follows: 'read' }
    }
  }
  const { model, effort } = shownTier(view, tier)
  // Until the effective tier changes, the host knows the child model; the window may only have a cached lead.
  const before = shownTier({ ...view, config: savedConfig }, tier)
  if (saved?.follows === 'tier' && before.model === model && before.effort === effort) return saved
  const status = saved?.engine === 'pi' && !saved.runs ? { runs: false as const, needs: saved.needs } : { runs: true as const }
  return { engine: 'pi', model, effort, follows: 'tier', ...status }
}

export function slotModelId(slot: SlotReport): string | null {
  if (!slot.model || slot.engine === 'external') return null
  return slot.engine === 'agy' ? `${ANTIGRAVITY_PREFIX}${slot.model}` : slot.engine === 'claude' ? `claude-code/${slot.model}` : slot.model
}

export function slotName(slot: SlotReport, models: readonly ModelChoice[]): string {
  if (slot.engine === 'external') return `profile ${slot.model ?? '(unnamed)'}${slot.kind ? ` (${slot.kind})` : ''}`
  const id = slotModelId(slot)
  const name = models.find((model) => model.id === id)?.name ?? slot.model ?? "Pi's default"
  return slot.engine === 'agy' ? `${ANTIGRAVITY} · ${name}` : slot.engine === 'claude' ? `Claude Code · ${name}` : name
}

export function chooseSlot(model: ModelChoice, effort: Effort): { binding: SlotBinding; moved: Effort | null } {
  const claude = claudeModelOf(model.id)
  const level = clampEffort(model, effort)
  if (model.provider === ANTIGRAVITY) {
    const slug = antigravityModelOf(model.id)
    const explicit = ANTIGRAVITY_LEVELS.find((candidate) => candidate === level && model.efforts.includes(candidate))
    if (!slug || !AGY_SLOT_MODEL_PATTERN.test(slug) || !explicit) throw Error('Antigravity slots require a concrete model and supported explicit effort.')
    return { binding: { engine: 'agy', model: slug, effort: explicit }, moved: explicit === effort ? null : effort }
  }
  const binding: SlotBinding = claude ? { engine: 'claude', model: claude, effort: CLAUDE_LEVELS.find((candidate) => candidate === level) ?? 'medium' } : { engine: 'pi', model: model.id, effort: level }
  return { binding, moved: binding.effort === effort ? null : effort }
}
