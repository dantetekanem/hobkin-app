/**
 * hobkin's tiers for delegated work (`017-model-tiers`), read and saved through hobkin's own code: they live in its
 * `config.json`, and the terminal app sees the same ones. A tier is a model and a thinking level; the two tiers a
 * change review uses, Reviewer and Quick, are kept with them.
 */
import type { HostTiers, TiersChange } from '#shared/tiers/tiers.ts'
import type { GuardedTierSettings } from 'hobkin/src/cli/settings.mjs'

export type GuardedHostTiers = HostTiers & Pick<GuardedTierSettings, 'sourceVersion' | 'teamsProjection' | 'projection' | 'projectionStatus'>
export type TierGuard = { version: string; check: (current: GuardedHostTiers, version: string) => void }

function guardedHost({ main, ...tiers }: GuardedTierSettings): GuardedHostTiers {
  return { lead: main, ...tiers }
}

export async function readGuardedHostTiers(root: string, teamsHome?: string): Promise<GuardedHostTiers> {
  const { readGuardedTiers } = await import('hobkin/src/cli/settings.mjs')
  return guardedHost(readGuardedTiers(root, teamsHome))
}

/** The tiers as hobkin holds them now: the chat's model, each tier as it runs, and the review's two tiers. */
export async function readHostTiers(root: string, teamsHome?: string): Promise<HostTiers> {
  const { readTiers } = await import('hobkin/src/cli/settings.mjs')
  const { main, tiers, review, slots } = readTiers(root, teamsHome)
  return { lead: main, tiers, review, slots }
}

/**
 * Saves a change in one write, or nothing: hobkin checks every model against Pi's catalog and credentials, and every
 * thinking level against what its model offers. `modelRuntime` is that catalog, as the open conversation has it.
 */
export async function applyHostTiers(root: string, change: TiersChange, modelRuntime: unknown, teamsHome: string | undefined, guard: TierGuard): Promise<GuardedHostTiers>
export async function applyHostTiers(root: string, change: TiersChange, modelRuntime: unknown, teamsHome?: string): Promise<HostTiers>
export async function applyHostTiers(root: string, change: TiersChange, modelRuntime: unknown, teamsHome?: string, guard?: TierGuard): Promise<HostTiers> {
  const { updateTiers } = await import('hobkin/src/cli/settings.mjs')
  if (guard) return guardedHost(await updateTiers(root, change, { modelRuntime, teamsHome, guard: current => guard.check(guardedHost(current), guard.version) }))
  const { main, tiers, review, slots } = await updateTiers(root, change, { modelRuntime, teamsHome })
  return { lead: main, tiers, review, slots }
}
