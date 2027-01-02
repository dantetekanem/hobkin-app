import { ANTIGRAVITY_LEVELS, type AntigravityModelOption, type AntigravityStatus } from '#shared/protocol/antigravity.ts'
import { ANTIGRAVITY, ANTIGRAVITY_PREFIX, antigravityModelOf } from '#shared/tiers/antigravity.ts'
import { CLAUDE_CODE, CLAUDE_LEVELS, claudeModelOf } from '#shared/tiers/claude-code.ts'
import { AGY_SLOT_MODEL_PATTERN, AGY_SLOT_NEEDS_TEAMS, TIER_IDS, clampEffort, type AgySlotCapability, type Effort, type HostTiers, type ModelChoice, type TierId, type TierModel } from '#shared/tiers/tiers.ts'

/**
 * The models a tier offers Hobkin beside its own (101-model-routing), as the Models window edits them. Pure rules, so
 * they are tested without a window or a host.
 */

export type TierModels = NonNullable<HostTiers['models']>
/** The whole list of each tier the user changed. */
export type TierModelEdits = Partial<Record<TierId, TierModel[]>>

const CLAUDE_PREFIX = 'claude-code/'

/** The model list's id for a model, whichever engine runs it. */
export function choiceId({ engine, model }: Pick<TierModel, 'engine' | 'model'>): string {
  return engine === 'pi' ? model : `${engine === 'claude' ? CLAUDE_PREFIX : ANTIGRAVITY_PREFIX}${model}`
}

/** What a choice in the model list stands for at a level, moved to the nearest one the model has. */
export function tierModel(choice: ModelChoice, effort: Effort): TierModel {
  const level = clampEffort(choice, effort)
  const claude = claudeModelOf(choice.id)
  if (claude) return { engine: 'claude', model: claude, effort: CLAUDE_LEVELS.find((known) => known === level) ?? 'medium' }
  const antigravity = antigravityModelOf(choice.id)
  if (antigravity) return { engine: 'antigravity', model: antigravity, effort: ANTIGRAVITY_LEVELS.find((known) => known === level) ?? 'default' }
  return { engine: 'pi', model: choice.id, effort: level }
}

/** A card's own model, by the same id, or nothing while Hobkin has not said what it runs with. */
export interface Own {
  model: string | null
  effort: Effort | null
}

const bare = ({ engine, model, effort }: TierModel) => ({ engine, model, effort }) as TierModel
const isOwn = (own: Own, model: TierModel) => choiceId(model) === own.model && model.effort === own.effort

/** The models a tier offers in the draft, without the one it runs by itself. */
export function offered(saved: TierModels | undefined, edits: TierModelEdits, tier: TierId, own: Own): TierModel[] {
  return (edits[tier] ?? saved?.[tier] ?? []).map(bare).filter((model) => !isOwn(own, model))
}

/** The models the list can still add to a tier: the ones it does not run or offer already. */
export function addable(choices: readonly ModelChoice[], models: readonly TierModel[], own: Own): ModelChoice[] {
  const taken = new Set([own.model, ...models.map(choiceId)])
  return choices.filter((choice) => !taken.has(choice.id))
}

/** A model from the list became the tier's own: the one it replaced takes its place, so the user loses neither. */
export function tradePlaces(models: readonly TierModel[], chosen: ModelChoice, before: Own, choices: readonly ModelChoice[]): TierModel[] | null {
  const at = models.findIndex((model) => choiceId(model) === chosen.id)
  const old = choices.find((choice) => choice.id === before.model)
  if (at < 0 || !old || !before.effort) return null
  return models.map((model, index) => (index === at ? tierModel(old, before.effort!) : model))
}

/**
 * What `tiers.apply` needs to save the lists: every tier whose list changed, and every one with a list whose own model
 * did, since a list starts with it. Null when neither did, and for a host that keeps no lists.
 */
export function modelsChange(saved: TierModels | undefined, edits: TierModelEdits, before: (tier: TierId) => Own, after: (tier: TierId) => Own): TierModelEdits | null {
  if (!saved) return null
  const change: TierModelEdits = {}
  for (const tier of TIER_IDS) {
    const [was, now] = [before(tier), after(tier)]
    const models = offered(saved, edits, tier, now)
    const moved = models.length > 0 && (was.model !== now.model || was.effort !== now.effort)
    if (moved || JSON.stringify(models) !== JSON.stringify(saved[tier].map(bare))) change[tier] = models
  }
  return Object.keys(change).length ? change : null
}

/** What a row says: the model as the list names it, or its bare name while the list has not got it, and whose it is. */
export function modelWords(model: TierModel, choices: readonly ModelChoice[]): { name: string; from: string } {
  const choice = choices.find(({ id }) => id === choiceId(model))
  const slash = model.model.indexOf('/')
  return {
    name: choice?.name ?? model.model.slice(slash + 1),
    from: choice?.provider ?? (model.engine === 'claude' ? CLAUDE_CODE : model.engine === 'antigravity' ? ANTIGRAVITY : model.model.slice(0, slash)),
  }
}

/** Native slots need explicit levels. A specialist may also pin a model that manages its own effort. */
export function antigravityModelChoices(capability: AgySlotCapability | undefined, status: (Pick<AntigravityStatus, 'installed' | 'signedIn'> & { models: readonly AntigravityModelOption[] }) | null, allowManaged = false): { models: ModelChoice[]; note?: string } {
  if (!capability?.supported) return { models: [], note: capability?.needs ?? AGY_SLOT_NEEDS_TEAMS }
  if (!status?.installed || status.signedIn !== true) return { models: [], note: 'A signed-in Antigravity CLI and its live model catalog are required.' }
  const seen = new Set<string>()
  const models: ModelChoice[] = []
  for (const model of status.models) {
    const efforts = ANTIGRAVITY_LEVELS.filter((level) => model.explicitEfforts?.includes(level))
    const managed = allowManaged && model.efforts.length === 0
    if (!AGY_SLOT_MODEL_PATTERN.test(model.id) || (!efforts.length && !managed) || seen.has(model.id)) continue
    seen.add(model.id)
    models.push({ id: `${ANTIGRAVITY_PREFIX}${model.id}`, name: model.name || model.id, provider: ANTIGRAVITY, efforts })
  }
  return models.length ? { models } : { models, note: 'The live Antigravity catalog has no models with explicit effort levels.' }
}
