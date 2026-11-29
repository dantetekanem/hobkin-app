import type { CommandArgs } from '#shared/commands/registry.ts'
import { CLAUDE_MODELS, type ClaudeCodeSettings, type ClaudeModel } from '#shared/protocol/claude-code.ts'
import { HOBKIN_CLAUDE_EFFORTS, type HobkinClaudeEffort, type HobkinEngine, type HobkinSummary } from '#shared/protocol/hobkins.ts'
import { TIER_IDS, TIER_INFO, clampEffort, type Effort, type ModelChoice, type TierId } from '#shared/tiers/tiers.ts'
import type { ClaudeTier, ClaudeTiers } from '#shared/tiers/claude-code.ts'
import { folderName } from '../../lib/host/frame.ts'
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
  label: string
  model: string
  effort: Effort | null
}

/** The installed Claude Code, with nothing asked, on a model and effort of its own. */
export interface ClaudeOffer {
  kind: 'claude'
  label: string
}

/** Any model Pi can reach now, with one of its own thinking levels. */
export interface CustomOffer {
  kind: 'pi'
  label: string
  models: readonly ModelChoice[]
}

/**
 * pi-autoresearch's loop (_specs/080-autoresearch), on one of the four tiers. pi-autoresearch is a Pi extension, so each
 * tier is offered with its own Pi model, even one the user sends to Claude Code.
 */
export interface AutoresearchOffer {
  kind: 'autoresearch'
  label: string
  tiers: readonly { tier: TierId; label: string; model: string; effort: Effort | null }[]
}

export type EngineOffer = TierOffer | ClaudeOffer | CustomOffer | AutoresearchOffer

/** Claude Code's model and effort. `default` passes none, so Claude Code uses its own. */
export interface ClaudeChoice {
  model: ClaudeModel
  effort: HobkinClaudeEffort
}

/**
 * What runs it, as the form holds the choice: Custom may not have its model yet, and Claude Code just chosen has its
 * model and effort from `claudeStart` until the user changes them.
 */
export type EngineChoice =
  | { kind: 'tier'; tier: TierId }
  | ({ kind: 'claude' } & Partial<ClaudeChoice>)
  | { kind: 'pi'; model: string | null; effort: Effort | null }
  | { kind: 'autoresearch'; tier: TierId }

/** Every model Claude Code offers, by name. */
export const CLAUDE_MODEL_CHOICES: readonly { value: ClaudeModel; label: string }[] = CLAUDE_MODELS.map((value) => ({
  value,
  label: value === 'default' ? 'Account default' : `${value[0]!.toUpperCase()}${value.slice(1)}`,
}))

const EFFORT_NAMES: Record<HobkinClaudeEffort, string> = { default: 'Default', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' }

/** Every effort Claude Code runs at, its own default first. */
export const CLAUDE_EFFORT_CHOICES: readonly { value: HobkinClaudeEffort; label: string }[] = HOBKIN_CLAUDE_EFFORTS.map((value) => ({ value, label: EFFORT_NAMES[value] }))

/** A model and effort as kept or read: a Claude choice, or the Claude Code tile's settings. Each is checked before use. */
type KeptClaude = Partial<ClaudeChoice> | Partial<Pick<ClaudeCodeSettings, 'model' | 'effort'>>

const oneOf = <Value extends string>(choices: readonly Value[], value: unknown): Value | undefined =>
  choices.includes(value as Value) ? (value as Value) : undefined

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

const CLAUDE_DEFAULTS: ClaudeChoice = { model: 'default', effort: 'default' }

interface OfferSources {
  tiers: Pick<TiersView, 'config' | 'follows' | 'checks'>
  models: readonly ModelChoice[]
  claudeInstalled: boolean
  claudeTiers?: ClaudeTiers
}

/**
 * What the form offers to run on: the four tiers, each with what it runs on now, Claude Code while it is installed, a
 * model of the user's choosing while Pi can reach any, and Autoresearch on a tier. Whether Pi loads pi-autoresearch in
 * the folder is the host's to say when Start is pressed (`hobkin.start`).
 */
export function engineOffers({ tiers, models, claudeInstalled, claudeTiers = {} }: OfferSources): EngineOffer[] {
  const offers: EngineOffer[] = TIER_IDS.map((tier) => ({
    kind: 'tier', tier, label: TIER_INFO[tier].label,
    ...effectiveTier(tiers, tier, claudeTiers, models),
  }))
  if (claudeInstalled) offers.push({ kind: 'claude', label: 'Claude Code' })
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
    return { kind: 'tier', tier: choice.tier }
  }
  if (choice.kind === 'claude') return { kind: 'claude', ...claudeStart(choice, CLAUDE_DEFAULTS) }

  const model = models.find(({ id }) => id === choice.model)
  if (!model) return null
  // A model that does not think runs with thinking off. Any other runs at the level asked for, or its nearest.
  const effort = model.efforts.length ? clampEffort(model, choice.effort ?? 'medium') : 'off'
  return { kind: 'pi', model: model.id, effort }
}

/** Mid, where the form starts and where it falls back to. */
const MID: EngineChoice = { kind: 'tier', tier: 'mid' }

/**
 * The choice the form shows: what the user wanted, while the form offers it, and Mid otherwise. Whether Claude Code is
 * installed and which models Pi has are learned after the sheet opens, so the form keeps what was wanted and shows it
 * as soon as it can run, instead of settling on Mid. Claude Code shows the model and effort wanted, and `claude` where
 * none is.
 */
export function shownChoice(wanted: EngineChoice | null, offers: readonly EngineOffer[], claude: ClaudeChoice = CLAUDE_DEFAULTS): EngineChoice {
  if (!wanted || !offers.some((offer) => offer.kind === wanted.kind)) return MID
  return wanted.kind === 'claude' ? { kind: 'claude', ...claudeStart(wanted, claude) } : wanted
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

/** The folder the form starts on: the last one chosen while it is still offered, or home. */
export function chosenFolder(offers: readonly FolderOffer[], last: string | null | undefined): string {
  return offers.find(({ cwd }) => cwd === last)?.cwd ?? HOME_FOLDER
}

export interface StartForm {
  /** The selected radio row, distinct from the engine it launches. */
  choice?: EngineChoice
  cwd: string
  engine: HobkinEngine | null
  /** The prompt the sheet carries from the full prompt editor, if any. */
  text?: string
  /** What Autoresearch is to optimize: the carried prompt, or what the user wrote in the sheet. */
  goal?: string
}

const AUTORESEARCH = '/autoresearch'

/** The first message of an Autoresearch hobkin: the goal after `/autoresearch`, or the command as the user wrote it. */
export function autoresearchCommand(goal: string): string {
  const words = goal.trim()
  return words === AUTORESEARCH || words.startsWith(`${AUTORESEARCH} `) ? words : `${AUTORESEARCH} ${words}`
}

/**
 * What `hobkin.start` sends for the form, or null until it has a folder and something to run on. It takes no name, and
 * no first message unless the sheet carries a prompt: then that prompt is its first message. Without one the hobkin waits
 * for its first message on its page, and that message names it.
 */
export function startArgs({ cwd, engine, choice, text, goal }: StartForm): CommandArgs<'hobkin.start'> | null {
  const folder = cwd.trim()
  if (!folder || !engine) return null
  // Autoresearch starts on its goal, as `/autoresearch <goal>` starts the loop in Pi, and the runtime names it from the goal.
  if (choice?.kind === 'autoresearch') {
    const aim = (goal ?? text)?.trim()
    return aim ? { cwd: folder, engine, mode: 'autoresearch', text: autoresearchCommand(aim) } : null
  }
  const words = text?.trim()
  const selection = choice?.kind === 'tier' && engine.kind === 'claude' ? { selectedTier: choice.tier }
    : choice?.kind === 'pi' ? { selectedTier: null } : {}
  return { cwd: folder, engine, ...selection, ...(words ? { text: words } : {}) }
}

/** What a durable hobkin runs on, in a few words. */
export function engineLabel(engine: HobkinEngine, models: readonly ModelChoice[] = []): string {
  if (engine.kind === 'tier') return TIER_INFO[engine.tier].label
  if (engine.kind === 'claude') {
    // Its model and effort, where they are not Claude Code's own.
    const model = CLAUDE_MODEL_CHOICES.find(({ value }) => value !== 'default' && value === engine.model)?.label
    const effort = engine.effort && engine.effort !== 'default' ? EFFORT_NAMES[engine.effort].toLowerCase() : null
    return [engine.tier && TIER_INFO[engine.tier].label, 'Claude Code', model, effort].filter(Boolean).join(' · ')
  }

  // A model Pi no longer lists goes by its id, without the provider.
  const listed = models.find(({ id }) => id === engine.model)
  const name = listed?.name ?? engine.model.slice(engine.model.indexOf('/') + 1)
  return `${name} · ${engine.effort}`
}

/** Whether it is at work on a turn, or waiting for the next message. */
export const stateLabel = (state: 'working' | 'waiting'): string => (state === 'working' ? 'working' : 'waiting')

/** The line under a durable hobkin's name: its folder, its mode when it has one, what it runs on, and how it stands. */
export function hobkinLine(hobkin: Pick<HobkinSummary, 'cwd' | 'engine' | 'state' | 'mode'>, models: readonly ModelChoice[] = []): string {
  const mode = hobkin.mode === 'autoresearch' ? ['Autoresearch'] : []
  return [folderName(hobkin.cwd), ...mode, engineLabel(hobkin.engine, models), stateLabel(hobkin.state)].join(' · ')
}
