/**
 * hobkin's first model and tiers (`017-model-tiers`, "The first models"): set once, from the models Pi can use now, and
 * only on a home where no model was ever chosen. The first-run setup's account step picks them by the setup's rule; a
 * provider connected later on Connect a model puts them all on Pi's default for that provider. What was set is said
 * where it happened.
 */
import type { ModelsState } from '#shared/protocol/models.ts'
import { pickFirstModels, pickPiDefault, type FirstModels, type Picked } from '#shared/tiers/first-models.ts'
import { TIER_IDS, type HostTiers, type TierSetting, type TierId } from '#shared/tiers/tiers.ts'

export interface FirstDefaults {
  lead: TierSetting
  checks: TierSetting
  tiers: Record<TierId, TierSetting>
}

type Observation = HostTiers & { sourceVersion?: string }

export interface FirstModelsHost {
  /** The models Pi can use now, asked again. */
  models: () => Promise<ModelsState>
  /** hobkin's model and tiers as its config.json holds them. */
  tiers: () => Promise<Observation>
  commit: (change: FirstDefaults, observed: Observation) => Promise<{ applied: boolean }>
}

/**
 * No model was ever chosen: the chat, the checks and every tier still run on whatever Pi starts with, as hobkin writes
 * a new home. hobkin's settings, its Models window and its terminal name a model when they save one and never clear
 * the chat's, so this holds until something chooses, this setup included.
 */
export function neverChosen({ lead, tiers }: HostTiers): boolean {
  return lead.model === null && TIER_IDS.every((tier) => tiers[tier].follows !== null && tiers[tier].model === null)
}

/** What a tier saves of a pick: its model and level, without the name. */
const settingOf = ({ model, effort }: Picked): TierSetting => ({ model, effort })

/** Check the observed version under the same config lock that publishes all six bindings. */
export async function saveDefaults(root: string, change: FirstDefaults, observed: Observation, teamsHome?: string, guard?: () => void) {
  const { updateConfig, validateConfig } = await import('hobkin/src/cli/config.mjs')
  const { readGuardedTiers } = await import('hobkin/src/cli/settings.mjs')
  return updateConfig(root, current => {
    guard?.()
    const { sourceVersion, main, ...now } = readGuardedTiers(root, teamsHome)
    if (sourceVersion !== observed.sourceVersion || !neverChosen({ lead: main, ...now })) {
      throw Error('Model settings changed during setup. Check the current choices in Settings.')
    }
    if (current.background?.harness !== 'pi') throw Error('The checks use another harness. No model settings were changed.')
    return validateConfig({
      ...current, main: { ...current.main, ...change.lead },
      background: { ...current.background, ...change.checks }, tiers: change.tiers,
    })
  })
}

/** Sets the first models by the setup's rule, or, given the provider that connected later, on Pi's default for it. */
export async function setFirstModels({ models, tiers, commit }: FirstModelsHost, provider?: string): Promise<FirstModels> {
  const now = await tiers()
  if (!neverChosen(now)) return { set: false, why: 'chosen' }

  const usable = await models()
  const pick = provider === undefined ? pickFirstModels(usable) : pickPiDefault(usable, provider, now)
  if (!pick) return { set: false, why: 'no-model' }

  const { fast, mid, high, max } = pick.tiers
  const { applied } = await commit({
    lead: settingOf(pick.lead), checks: settingOf(pick.checks),
    tiers: { fast: settingOf(fast), mid: settingOf(mid), high: settingOf(high), max: settingOf(max) },
  }, now)
  return { set: true, applied, ...pick }
}
