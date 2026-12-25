import type { CommandArgs } from '../commands/registry.ts'
import {
  ANTIGRAVITY_MODEL_PATTERN,
  type AntigravityModelOption,
  type AntigravitySettings,
} from '../protocol/antigravity.ts'
import { CLAUDE_MODELS, type ClaudeCodeSettings, type ClaudeModel } from '../protocol/claude-code.ts'
import {
  HOBKIN_ANTIGRAVITY_EFFORTS,
  HOBKIN_CLAUDE_EFFORTS,
  type ChatEffort,
  type HobkinAntigravityEffort,
  type HobkinClaudeEffort,
  type HobkinEngine,
} from '../protocol/hobkins.ts'
import { normalizeAntigravityModel, type AntigravityTier, type AntigravityTiers } from '../tiers/antigravity.ts'
import { TIER_IDS, TIER_INFO, clampEffort, type Effort, type ModelChoice, type TierId } from '../tiers/tiers.ts'
import type { ClaudeTier, ClaudeTiers } from '../tiers/claude-code.ts'
import { effectiveTier, type TiersView } from '../tiers/host-tiers.ts'

/**
 * What the New hobkin sheet offers and when it may start one, and how a durable hobkin's page names what it runs on.
 * Pure, so the rules are tested without a window or a host. See _specs/034-durable-hobkins.
 */

/** One of the four tiers, with the model and thinking it runs on now. */
export interface TierOffer {
  kind: 'tier'
  tier: TierId
  claude: ClaudeTier | null
  antigravity?: AntigravityTier | null
  label: string
  model: string
  effort: Effort | null
}

/** The installed Claude Code, with nothing asked, on a model and effort of its own. */
export interface ClaudeOffer {
  kind: 'claude'
  label: string
}

/** The installed Antigravity CLI, with nothing asked, on a model and effort of its own. */
export interface AntigravityOffer {
  kind: 'antigravity'
  label: string
  models: readonly AntigravityModelOption[]
}

/** Any model Pi can reach now, with one of its own thinking levels. */
export interface CustomOffer {
  kind: 'pi'
  label: string
  models: readonly ModelChoice[]
}

/**
 * pi-autoresearch's loop (_specs/080-autoresearch), on one of the four tiers. pi-autoresearch is a Pi extension, so each
 * tier is offered with its own Pi model, even one the user sends to Claude Code or Antigravity.
 */
export interface AutoresearchOffer {
  kind: 'autoresearch'
  label: string
  tiers: readonly { tier: TierId; label: string; model: string; effort: Effort | null }[]
}

export type EngineOffer = TierOffer | ClaudeOffer | AntigravityOffer | CustomOffer | AutoresearchOffer

/** Claude Code's model and effort. `default` passes none, so Claude Code uses its own. */
export interface ClaudeChoice {
  model: ClaudeModel
  effort: HobkinClaudeEffort
}

/** Antigravity's model and effort. `default` lets Antigravity use the account default. */
export interface AntigravityChoice {
  model: string
  effort: HobkinAntigravityEffort
}

/** Custom (Pi) model and thinking level. */
export interface CustomChoice {
  model: string
  effort: ChatEffort | null
}

/**
 * What runs it, as the form holds the choice: Custom may not have its model yet, and Claude Code / Antigravity just
 * chosen have their model and effort from their respective defaults until the user changes them.
 */
export type EngineChoice =
  | { kind: 'tier'; tier: TierId }
  | ({ kind: 'claude' } & Partial<ClaudeChoice>)
  | ({ kind: 'antigravity' } & Partial<AntigravityChoice>)
  | { kind: 'pi'; model: string | null; effort: ChatEffort | null }
  | { kind: 'autoresearch'; tier: TierId }

/** Every model Claude Code offers, by name. */
export const CLAUDE_MODEL_CHOICES: readonly { value: ClaudeModel; label: string }[] = CLAUDE_MODELS.map((value) => ({
  value,
  label: value === 'default' ? 'Account default' : `${value[0]!.toUpperCase()}${value.slice(1)}`,
}))

const EFFORT_NAMES: Record<HobkinClaudeEffort, string> = { default: 'Default', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' }

/** Every effort Claude Code runs at, its own default first. */
export const CLAUDE_EFFORT_CHOICES: readonly { value: HobkinClaudeEffort; label: string }[] = HOBKIN_CLAUDE_EFFORTS.map((value) => ({ value, label: EFFORT_NAMES[value] }))

/** Every effort Antigravity runs at, its own default first. */
export const ANTIGRAVITY_EFFORT_CHOICES: readonly { value: HobkinAntigravityEffort; label: string }[] = HOBKIN_ANTIGRAVITY_EFFORTS.map((value) => ({ value, label: EFFORT_NAMES[value] }))

/** Dynamic Antigravity model options, always starting with Account default. */
export function antigravityModelChoices(models: readonly AntigravityModelOption[], current?: string): { value: string; label: string }[] {
  const list = [{ value: 'default', label: 'Account default' }]
  const seen = new Set<string>(['default'])
  for (const model of models) {
    if (!model.id || seen.has(model.id)) continue
    seen.add(model.id)
    list.push({ value: model.id, label: model.name || model.id })
  }
  const normalized = current ? normalizeAntigravityModel(current, models) : undefined
  if (normalized && !seen.has(normalized) && ANTIGRAVITY_MODEL_PATTERN.test(normalized)) {
    list.push({ value: normalized, label: normalized })
  }
  return list
}

/** A model and effort as kept or read: a Claude choice, or the Claude Code tile's settings. Each is checked before use. */
type KeptClaude = Partial<ClaudeChoice> | Partial<Pick<ClaudeCodeSettings, 'model' | 'effort'>>
type KeptAntigravity = Partial<AntigravityChoice> | Partial<Pick<AntigravitySettings, 'model' | 'effort'>>
type KeptCustom = { model?: string | null; effort?: ChatEffort | null }

const oneOf = <Value extends string>(choices: readonly Value[], value: unknown): Value | undefined =>
  choices.includes(value as Value) ? (value as Value) : undefined

const validAntigravityModel = (value: unknown): string | undefined =>
  typeof value === 'string' && ANTIGRAVITY_MODEL_PATTERN.test(value) ? value : undefined

/**
 * Where Claude Code's model and effort start: what the last Claude hobkin used, else the Claude Code tile's own settings,
 * whose effort that follows the tier is Claude Code's default here. A kept choice it no longer has falls back the same way.
 */
export function claudeStart(last: KeptClaude | null | undefined, tile: KeptClaude | null | undefined): ClaudeChoice {
  return {
    model: oneOf(CLAUDE_MODELS, last?.model) ?? oneOf(CLAUDE_MODELS, tile?.model) ?? 'default',
    effort: oneOf(HOBKIN_CLAUDE_EFFORTS, last?.effort) ?? oneOf(HOBKIN_CLAUDE_EFFORTS, tile?.effort) ?? 'default',
  }
}

/** Where Antigravity's model and effort start: last Antigravity hobkin, else the Antigravity tile's own settings. */
export function antigravityStart(
  last: KeptAntigravity | null | undefined,
  tile: KeptAntigravity | null | undefined,
  models: readonly AntigravityModelOption[] = [],
): AntigravityChoice {
  const rawModel = validAntigravityModel(last?.model) ?? validAntigravityModel(tile?.model) ?? 'default'
  const model = normalizeAntigravityModel(rawModel, models)
  let effort = oneOf(HOBKIN_ANTIGRAVITY_EFFORTS, last?.effort) ?? oneOf(HOBKIN_ANTIGRAVITY_EFFORTS, tile?.effort) ?? 'default'
  const selected = models.find((m) => m.id === model)
  if (selected && effort !== 'default' && (selected.efforts.length === 0 || !selected.efforts.includes(effort))) {
    effort = 'default'
  }
  return { model, effort }
}

/**
 * Where Custom's model and thinking start: what the last Custom hobkin used while Pi still offers that model,
 * keeping its thinking level (clamped to what the model supports, without silently re-enabling Persistent),
 * else Pi's first model with the remembered thinking level (when non-persistent) or its default.
 */
export function customStart(
  last: KeptCustom | null | undefined,
  models: readonly ModelChoice[],
): Extract<EngineChoice, { kind: 'pi' }> {
  const model = (last?.model ? models.find(({ id }) => id === last.model) : undefined) ?? models[0]
  if (!model) return { kind: 'pi', model: null, effort: null }
  if (!last?.effort || last.effort === 'persistent') return { kind: 'pi', model: model.id, effort: null }
  const effort = model.efforts.length ? clampEffort(model, last.effort) : 'off'
  return { kind: 'pi', model: model.id, effort }
}

const CLAUDE_DEFAULTS: ClaudeChoice = { model: 'default', effort: 'default' }
const ANTIGRAVITY_DEFAULTS: AntigravityChoice = { model: 'default', effort: 'default' }

interface OfferSources {
  tiers: Pick<TiersView, 'config' | 'follows' | 'checks'>
  models: readonly ModelChoice[]
  claudeInstalled: boolean
  claudeTiers?: ClaudeTiers
  antigravityInstalled?: boolean
  antigravityTiers?: AntigravityTiers
  antigravityModels?: readonly AntigravityModelOption[]
}

/**
 * What the form offers to run on: the four tiers, each with what it runs on now, Claude Code and Antigravity while
 * installed, a model of the user's choosing while Pi can reach any, and Autoresearch on a tier.
 */
export function engineOffers({
  tiers,
  models,
  claudeInstalled,
  claudeTiers = {},
  antigravityInstalled = false,
  antigravityTiers = {},
  antigravityModels = [],
}: OfferSources): EngineOffer[] {
  const offers: EngineOffer[] = TIER_IDS.map((tier) => ({
    kind: 'tier', tier, label: TIER_INFO[tier].label,
    ...effectiveTier(tiers, tier, claudeTiers, models, antigravityTiers, antigravityModels),
  }))
  if (claudeInstalled) offers.push({ kind: 'claude', label: 'Claude Code' })
  if (antigravityInstalled) offers.push({ kind: 'antigravity', label: 'Antigravity', models: antigravityModels })
  if (models.length) offers.push({ kind: 'pi', label: 'Custom', models })
  offers.push({
    kind: 'autoresearch',
    label: 'Autoresearch',
    tiers: TIER_IDS.map((tier) => {
      const { model, effort } = effectiveTier(tiers, tier, {}, models)
      return { tier, label: TIER_INFO[tier].label, model, effort }
    }),
  })
  return offers
}

/** What `hobkin.start` takes for the choice, or null when it cannot run: Custom with no model, or one Pi does not reach now. */
export function engineOf(choice: EngineChoice | null, models: readonly ModelChoice[], offers: readonly EngineOffer[] = []): HobkinEngine | null {
  if (!choice) return null
  // The tier on Pi, whatever it sends hobkin's agents to.
  if (choice.kind === 'autoresearch') return { kind: 'tier', tier: choice.tier }
  if (choice.kind === 'tier') {
    const offer = offers.find((row): row is TierOffer => row.kind === 'tier' && row.tier === choice.tier)
    if (offer?.claude) return { kind: 'claude', ...offer.claude }
    if (offer?.antigravity) return { kind: 'antigravity', ...offer.antigravity }
    return { kind: 'tier', tier: choice.tier }
  }
  if (choice.kind === 'claude') return { kind: 'claude', ...claudeStart(choice, CLAUDE_DEFAULTS) }
  if (choice.kind === 'antigravity') {
    const agyOffer = offers.find((row): row is AntigravityOffer => row.kind === 'antigravity')
    return { kind: 'antigravity', ...antigravityStart(choice, ANTIGRAVITY_DEFAULTS, agyOffer?.models ?? []) }
  }

  const model = models.find(({ id }) => id === choice.model)
  if (!model) return null
  if (choice.effort === 'persistent') return model.persistent ? { kind: 'pi', model: model.id, effort: 'persistent' } : null
  // A model that does not think runs with thinking off. Any other runs at the level asked for, or its nearest.
  const effort = model.efforts.length ? clampEffort(model, choice.effort ?? 'medium') : 'off'
  return { kind: 'pi', model: model.id, effort }
}

/** What a choice is called inside the group, so the selected row can be found again. Autoresearch is one row, whatever its tier. */
export const offerKey = (choice: EngineChoice | EngineOffer): string => (choice.kind === 'tier' ? `tier:${choice.tier}` : choice.kind)

/** The form choice for picking an offer from the list, keeping any existing sub-options when already on that offer. */
export function choiceForOffer(
  offer: EngineOffer,
  current: EngineChoice,
  rememberedPi?: Extract<EngineChoice, { kind: 'pi' }> | null,
): EngineChoice {
  if (offer.kind === 'tier') return { kind: 'tier', tier: offer.tier }
  // Claude Code keeps the model and effort already chosen, or starts on what the last Claude hobkin used.
  if (offer.kind === 'claude') return current.kind === 'claude' ? current : { kind: 'claude' }
  // Antigravity keeps the model and effort already chosen, or starts on what the last Antigravity hobkin used.
  if (offer.kind === 'antigravity') return current.kind === 'antigravity' ? current : { kind: 'antigravity' }
  // Autoresearch keeps its tier, or starts on the tier already chosen, else Mid.
  if (offer.kind === 'autoresearch') return current.kind === 'autoresearch' ? current : { kind: 'autoresearch', tier: current.kind === 'tier' ? current.tier : 'mid' }
  // Custom keeps the model and thinking already chosen, or restores the last Custom model and thinking, else Pi's first model.
  if (current.kind === 'pi') return current
  return customStart(rememberedPi, offer.models)
}

/** Mid, where the form starts and where it falls back to. */
const MID: EngineChoice = { kind: 'tier', tier: 'mid' }

/**
 * The choice the form shows: what the user wanted, while the form offers it, and Mid otherwise. Whether Claude Code or
 * Antigravity is installed and which models Pi has are learned after the sheet opens, so the form keeps what was wanted
 * and shows it as soon as it can run, instead of settling on Mid.
 */
export function shownChoice(
  wanted: EngineChoice | null,
  offers: readonly EngineOffer[],
  claude: ClaudeChoice = CLAUDE_DEFAULTS,
  antigravity: AntigravityChoice = ANTIGRAVITY_DEFAULTS,
  pi?: KeptCustom | null,
): EngineChoice {
  if (!wanted || !offers.some((offer) => offer.kind === wanted.kind)) return MID
  if (wanted.kind === 'claude') return { kind: 'claude', ...claudeStart(wanted, claude) }
  if (wanted.kind === 'antigravity') {
    const agyOffer = offers.find((row): row is AntigravityOffer => row.kind === 'antigravity')
    return { kind: 'antigravity', ...antigravityStart(wanted, antigravity, agyOffer?.models ?? []) }
  }
  if (wanted.kind === 'pi' && !wanted.model) {
    const piOffer = offers.find((row): row is CustomOffer => row.kind === 'pi')
    return customStart(pi, piOffer?.models ?? [])
  }
  return wanted
}

/** The user's home folder, as the host takes it. */
export const HOME_FOLDER = '~'

export interface FolderOffer {
  /** What `hobkin.start` takes: `~`, or a project's full path. */
  cwd: string
  label: string
  detail: string
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

/**
 * The folders a durable hobkin may work in: the user's home, then each project hobkin knows that has a folder on this Mac,
 * in hobkin's order. `projects` is the snapshot's own work list, which carries each project's path; a dropped project is
 * left out, and so is one known only by its remote.
 */
export function folderOffers(projects: readonly unknown[] | undefined): FolderOffer[] {
  const offers: FolderOffer[] = [{ cwd: HOME_FOLDER, label: 'Home folder', detail: HOME_FOLDER }]
  for (const project of projects ?? []) {
    if (!isObject(project) || project.state === 'dropped') continue
    const { path } = project
    if (typeof path !== 'string' || !path.startsWith('/')) continue
    if (offers.some(({ cwd }) => cwd === path)) continue

    const name = typeof project.name === 'string' && project.name ? project.name : String(project.slug ?? path)
    offers.push({ cwd: path, label: name, detail: path })
  }
  return offers
}

export interface StartForm {
  /** The selected folder, or Home when a remembered folder is no longer offered. */
  cwd: string
  /** The selected radio row, distinct from the engine it launches. */
  choice?: EngineChoice
  engine: HobkinEngine | null
  /** The prompt the sheet carries from the full prompt editor, if any. */
  text?: string
}

export function chosenFolder(offers: readonly FolderOffer[], last: string | null | undefined): string {
  return offers.find(({ cwd }) => cwd === last)?.cwd ?? HOME_FOLDER
}

/** Start the selected engine in the displayed folder; without a carried prompt it waits for the first message. */
export function startArgs({ cwd, engine, choice, text }: StartForm): CommandArgs<'hobkin.start'> | null {
  if (!engine) return null
  const words = text?.trim()
  // Only a chat in Home discusses its goal before a project is chosen; in a project the experiment's folder is known.
  if (choice?.kind === 'autoresearch') return { cwd, engine, mode: 'autoresearch', ...(cwd === HOME_FOLDER ? { discussGoal: true } : {}), ...(words ? { text: words } : {}) }
  const selection = choice?.kind === 'tier' && (engine.kind === 'claude' || engine.kind === 'antigravity') ? { selectedTier: choice.tier }
    : choice?.kind === 'pi' ? { selectedTier: null } : {}
  return { cwd, engine, ...selection, ...(words ? { text: words } : {}) }
}

/** What a durable hobkin runs on, in a few words. */
export function engineLabel(engine: HobkinEngine, models: readonly ModelChoice[] = []): string {
  if (engine.kind === 'tier') {
    const base = TIER_INFO[engine.tier].label
    if (!engine.effort) return base
    const effort = engine.effort in EFFORT_NAMES ? EFFORT_NAMES[engine.effort as HobkinClaudeEffort].toLowerCase() : engine.effort
    return `${base} · ${effort}`
  }
  if (engine.kind === 'claude') {
    // Its model and effort, where they are not Claude Code's own.
    const model = CLAUDE_MODEL_CHOICES.find(({ value }) => value !== 'default' && value === engine.model)?.label
    const effort = engine.effort && engine.effort !== 'default' ? EFFORT_NAMES[engine.effort].toLowerCase() : null
    return [engine.tier && TIER_INFO[engine.tier].label, 'Claude Code', model, effort].filter(Boolean).join(' · ')
  }
  if (engine.kind === 'antigravity') {
    const listed =
      engine.model && engine.model !== 'default'
        ? (models.find(({ id }) => id === `antigravity/${engine.model}` || id === engine.model)?.name ?? engine.model)
        : null
    const effort = engine.effort && engine.effort !== 'default' ? EFFORT_NAMES[engine.effort].toLowerCase() : null
    return [engine.tier && TIER_INFO[engine.tier].label, 'Antigravity', listed, effort].filter(Boolean).join(' · ')
  }

  // A model Pi no longer lists goes by its id, without the provider.
  const listed = models.find(({ id }) => id === engine.model)
  const name = listed?.name ?? engine.model.slice(engine.model.indexOf('/') + 1)
  return `${name} · ${engine.effort}`
}
