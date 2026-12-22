/**
 * hobkin's tiers for delegated work (`017-model-tiers`), read and saved through hobkin's own code: they live in its
 * `config.json`, and the terminal app sees the same ones. A tier is a model and a thinking level; the two tiers a
 * change review uses, Reviewer and Quick, are kept with them.
 */
import { AGY_SLOT_NEEDS_TEAMS, TIER_IDS, type HostTiers, type TiersChange } from '#shared/tiers/tiers.ts'
import type { AntigravityModelOption } from '#shared/protocol/antigravity.ts'
import type { GuardedTierSettings, TierSettings } from 'hobkin/src/cli/settings.mjs'

export type GuardedHostTiers = HostTiers & Pick<GuardedTierSettings, 'sourceVersion' | 'teamsProjection' | 'projection' | 'projectionStatus'>
export type TierGuard = { version: string; check: (current: GuardedHostTiers, version: string) => void }
export interface AgySlotOptions {
  /** The package root resolved by the trusted Teams owner; an installation elsewhere is not evidence. */
  selectedTeamsPackage?: string
  antigravityModels?: () => Promise<readonly AntigravityModelOption[]>
}

async function slotCapabilities(teamsHome?: string, options?: AgySlotOptions): Promise<HostTiers['slotCapabilities']> {
  if (!teamsHome) return undefined
  const { agyTeamsSupported } = await import('hobkin/src/cli/teams-tiers.mjs')
  return { agy: agyTeamsSupported(options?.selectedTeamsPackage) ? { supported: true } : { supported: false, needs: AGY_SLOT_NEEDS_TEAMS } }
}

function asHost<T extends TierSettings>({ main, ...tiers }: T, slotCapabilities: HostTiers['slotCapabilities']) {
  return { lead: main, ...tiers, ...(slotCapabilities ? { slotCapabilities } : {}) }
}

export async function readGuardedHostTiers(root: string, teamsHome?: string, options?: AgySlotOptions): Promise<GuardedHostTiers> {
  const { readGuardedTiers } = await import('hobkin/src/cli/settings.mjs')
  const capability = await slotCapabilities(teamsHome, options)
  return asHost(readGuardedTiers(root, teamsHome, undefined, capability?.agy.supported), capability)
}

/** The tiers as hobkin holds them now: the chat's model, each tier as it runs, and the review's two tiers. */
export async function readHostTiers(root: string, teamsHome?: string, options?: AgySlotOptions): Promise<HostTiers> {
  const { readTiers } = await import('hobkin/src/cli/settings.mjs')
  const capability = await slotCapabilities(teamsHome, options)
  return asHost(readTiers(root, teamsHome, undefined, capability?.agy.supported), capability)
}

/**
 * Saves a change in one write, or nothing: hobkin checks every model and thinking level against its own harness.
 * `modelRuntime` is the Pi catalog, as the open conversation has it.
 */
export async function applyHostTiers(root: string, change: TiersChange, modelRuntime: unknown, teamsHome: string | undefined, guard: TierGuard, options?: AgySlotOptions): Promise<GuardedHostTiers>
export async function applyHostTiers(root: string, change: TiersChange, modelRuntime: unknown, teamsHome?: string, guard?: undefined, options?: AgySlotOptions): Promise<HostTiers>
export async function applyHostTiers(root: string, change: TiersChange, modelRuntime: unknown, teamsHome?: string, guard?: TierGuard, options?: AgySlotOptions): Promise<HostTiers> {
  const { updateTiers } = await import('hobkin/src/cli/settings.mjs')
  const capability = await slotCapabilities(teamsHome, options)
  const agySupported = capability?.agy.supported === true
  if (!agySupported) {
    const forSlot = Object.values(change.slots ?? {}).some(pair => Object.values(pair).some(binding => binding?.engine === 'agy'))
    // One the list has already stays: only a new one needs the package.
    const offered = change.models && (await readHostTiers(root, teamsHome, options)).models
    const forTier = TIER_IDS.some(tier => change.models?.[tier]?.some(({ engine, model }) => engine === 'antigravity' && !offered?.[tier].some(known => known.engine === engine && known.model === model)))
    if (forSlot || forTier) throw Error(AGY_SLOT_NEEDS_TEAMS)
  }
  const settings = { modelRuntime, teamsHome, agySupported, antigravityModels: options?.antigravityModels }
  if (guard) return asHost(await updateTiers(root, change, { ...settings, guard: current => guard.check(asHost(current, capability), guard.version) }), capability)
  return asHost(await updateTiers(root, change, settings), capability)
}
