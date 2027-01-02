import type { CommandArgs } from '#shared/commands/registry.ts'
import { ANTIGRAVITY_EFFORT_CHOICES, antigravityModelChoices, antigravityStart, CLAUDE_EFFORT_CHOICES, CLAUDE_MODEL_CHOICES, claudeStart, engineOf, engineOffers, HOME_FOLDER, startArgs, type EngineChoice } from '#shared/hobkins/launch.ts'
import type { LaunchItem, RemoteEngine } from '#shared/remote/messaging.ts'
import type { AntigravityModelOption, AntigravitySettings } from '#shared/protocol/antigravity.ts'
import type { ClaudeCodeSettings } from '#shared/protocol/claude-code.ts'
import type { AntigravityTiers } from '#shared/tiers/antigravity.ts'
import type { ClaudeTiers } from '#shared/tiers/claude-code.ts'
import type { TiersView } from '#shared/tiers/host-tiers.ts'
import { TIER_IDS, type ModelChoice } from '#shared/tiers/tiers.ts'
import { remoteLine } from './contents.ts'
import { keyed } from './lists.ts'
import { isLead, specialistOffers as offersByRole } from '#shared/hobkins/specialists.ts'

/** What this Mac offers for a new agent, read when the phone asks and again when it starts one. */
export interface LaunchSources {
  readonly tiers: TiersView
  readonly models: readonly ModelChoice[]
  readonly claude: { readonly isInstalled: boolean; readonly settings: Pick<ClaudeCodeSettings, 'model' | 'effort'>; readonly tiers: ClaudeTiers }
  readonly antigravity: { readonly isInstalled: boolean; readonly settings: Pick<AntigravitySettings, 'model' | 'effort'>; readonly tiers: AntigravityTiers; readonly models: readonly AntigravityModelOption[] }
  /** Hobkin's own list of projects, with their paths. */
  readonly projects: readonly unknown[]
}

const offersOf = ({ tiers, models, claude, antigravity }: LaunchSources) =>
  engineOffers({
    tiers, models,
    claudeInstalled: claude.isInstalled, claudeTiers: claude.tiers,
    antigravityInstalled: antigravity.isInstalled, antigravityTiers: antigravity.tiers, antigravityModels: antigravity.models,
  })

/** The projects the phone may name, each with its folder, which never leaves this Mac. */
export function foldersOf(projects: readonly unknown[]): Map<string, { label: string; path: string }> {
  const folders = new Map([[HOME_FOLDER, { label: 'Home', path: HOME_FOLDER }]])
  for (const project of projects) {
    if (typeof project !== 'object' || !project) continue
    const { slug, name, path, state } = project as Record<string, unknown>
    if (state === 'dropped' || typeof slug !== 'string' || !slug || slug.length > 128 || typeof path !== 'string' || !path.startsWith('/') || folders.has(slug)) continue
    folders.set(slug, { label: remoteLine(name, slug), path })
  }
  return folders
}

/**
 * Resolves the folder for a legacy phone `agent_start` (without an explicit `engine`) strictly against the configured
 * project allowlist (`~` or a non-dropped project slug), rejecting arbitrary paths under `$HOME`.
 */
export function legacyStartFolder(folder: string | undefined, projects: readonly unknown[]): string {
  const raw = folder?.trim()
  if (!raw || raw === HOME_FOLDER) return HOME_FOLDER
  const allowed = foldersOf(projects)
  const matched = allowed.get(raw)
    ?? [...allowed.entries()].find(([slug]) => slug.toLowerCase() === raw.toLowerCase())?.[1]
  if (!matched) throw Error('Unknown folder')
  return matched.path
}

const named = ({ value, label }: { value: string; label: string }) => ({ id: value, label })

/** A paired phone never sends a provider, effort or command for a specialty. Resolve only an exact current offer. */
function specialistOffers({ tiers, models, antigravity, claude }: LaunchSources) {
  const team = tiers.specialists
  if (team?.mode !== 'specialists' || !tiers.specialistsSupported) return undefined
  return offersByRole(team, {
    pi: models, claudeInstalled: claude.isInstalled,
    antigravityInstalled: antigravity.isInstalled, antigravity: antigravity.models,
  }).flatMap(offer => {
    const { id, engine } = offer
    if (!engine) return []
    const label = isLead(offer) ? `Let ${offer.model} lead` : offer.label
    const detail = [offer.fullModel, offer.effort].filter(Boolean).join(' · ')
    const token = keyed({ id, label, engine }).key
    return [{ engine, item: { id, label, detail, token } }]
  })
}

/** The choices the New Hobkin window has, without Custom and Autoresearch. */
export function launchItem(sources: LaunchSources): Omit<LaunchItem, 'key'> {
  const { claude, antigravity } = sources
  const specialists = specialistOffers(sources)
  return {
    id: 'launch',
    ...(specialists ? { specialists: specialists.map(({ item }) => item) } : {}),
    tiers: offersOf(sources).flatMap((offer) => (offer.kind === 'tier' ? [{ id: offer.tier, label: offer.label, detail: [offer.model, offer.effort].filter(Boolean).join(' · ') }] : [])),
    ...(claude.isInstalled ? { claude: { models: CLAUDE_MODEL_CHOICES.map(named), efforts: CLAUDE_EFFORT_CHOICES.map(named), ...claudeStart(null, claude.settings) } } : {}),
    ...(antigravity.isInstalled ? {
      antigravity: {
        models: antigravityModelChoices(antigravity.models).map((choice) => {
          const efforts = antigravity.models.find(({ id }) => id === choice.value)?.efforts
          return { ...named(choice), ...(efforts ? { efforts: efforts.length ? ['default', ...efforts] : [] } : {}) }
        }),
        efforts: ANTIGRAVITY_EFFORT_CHOICES.map(named),
        ...antigravityStart(null, antigravity.settings, antigravity.models),
      },
    } : {}),
    folders: [...foldersOf(sources.projects)].map(([id, { label }]) => ({ id, label })),
  }
}

/**
 * What to start for the phone's pick. Everything it named has to be one of the choices this Mac offers now, so none of
 * its own words ever become a path or an argument of a command.
 */
export function startFor(engine: RemoteEngine, folder: string | undefined, text: string, sources: LaunchSources): CommandArgs<'hobkin.start'> {
  const place = foldersOf(sources.projects).get(folder ?? HOME_FOLDER)
  if (!place) throw Error('Unknown folder')
  if (engine.kind === 'specialist') {
    const match = specialistOffers(sources)?.find(({ item }) => item.id === engine.id && item.token === engine.token)
    const args = match && startArgs({ cwd: place.path, choice: match.engine, engine: match.engine, text })
    if (!args) throw Error('Specialist changed or unavailable. Choose again.')
    return args
  }
  const offers = offersOf(sources)
  let choice: EngineChoice
  if (engine.kind === 'tier') {
    const tier = TIER_IDS.find((id) => id === engine.tier)
    if (!tier) throw Error('Unknown tier')
    choice = { kind: 'tier', tier }
  } else {
    const item = launchItem(sources)
    const model = item[engine.kind]?.models.find(({ id }) => id === engine.model)
    const isEffort = model?.efforts ? !model.efforts.length || model.efforts.includes(engine.effort) : item[engine.kind]?.efforts.some(({ id }) => id === engine.effort)
    if (!model || !isEffort) throw Error('Unknown model or effort')
    choice = { kind: engine.kind, model: engine.model, effort: model.efforts?.length === 0 ? 'default' : engine.effort } as EngineChoice
  }
  const args = startArgs({ cwd: place.path, choice, engine: engineOf(choice, sources.models, offers), text })
  if (!args) throw Error('This Mac cannot run it now')
  return args
}
