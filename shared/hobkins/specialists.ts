import type { AntigravityModelOption } from '../protocol/antigravity.ts'
import type { HobkinEngine } from '../protocol/hobkins.ts'
import type { SpecialistRole, SpecialistSettings } from '../tiers/specialists.ts'
import type { ModelChoice, TierModel } from '../tiers/tiers.ts'
import { CLAUDE_MODEL_CHOICES, choiceForOffer, offerKey, type EngineChoice, type EngineOffer } from './launch.ts'

/**
 * Specialists in the New Hobkin sheet: while Settings assigns agents by specialty, the lead and every specialty take the
 * place of the four tiers. Each starts on its preferred model at its exact effort, or not at all: never on its next
 * model, a near effort or a tier. Pure rules, tested without a window or a host.
 */

const LEAD = 'lead'

/** A specialty as the sheet holds it: by id, so it follows the models Settings gives it. */
export interface SpecialistChoice {
  kind: 'specialist'
  id: string
}

export interface SpecialistOffer extends SpecialistChoice {
  label: string
  /** The short name of its preferred model. */
  model: string
  /** That model's whole name, which tells two versions apart. */
  fullModel: string
  /** In words, or null when the model has no level to name. */
  effort: string | null
  /** Exactly what starts, or null when that cannot run now. */
  engine: Exclude<HobkinEngine, { kind: 'tier' }> | null
  /** Why it cannot start, in a sentence. */
  problem: string | null
}

export type SheetChoice = EngineChoice | SpecialistChoice
export type SheetOffer = EngineOffer | SpecialistOffer

/** What can run now. A catalog or program not read yet stops nothing: the host checks it at Start. */
export interface SpecialistSources {
  pi: readonly ModelChoice[] | null
  claudeInstalled?: boolean
  antigravityInstalled?: boolean
  antigravity: readonly AntigravityModelOption[]
}

/** "GPT-6.3 Astra" is Astra and "Gemini Neon" is Neon. A name that is only a family and a size keeps both, and a raw id stays as it is. */
export function shortModelName(name: string): string {
  const short = name
    .slice(name.lastIndexOf('/') + 1)
    .replace(/^(?:GPT|Gemini|Claude)(?:[-\s]\d[\d.]*)?\s+(?!(?:mini|nano|flash|pro|lite)\b)(?=\D)/i, '')
  return /^[a-z]+$/.test(short) ? short.charAt(0).toUpperCase() + short.slice(1) : short
}

/** An effort as a card shows it. An engine's own default has no name. */
export const effortWord = (effort: string): string | null =>
  effort === 'default' ? null : effort === 'xhigh' ? 'xHigh' : effort.charAt(0).toUpperCase() + effort.slice(1)

type Binding = Pick<SpecialistOffer, 'engine' | 'problem'> & { name: string; effort: string }

/** A model's own levels take the saved one or none. A model with no levels runs as `unset`, as it has nothing to choose. */
function levelFor<Level extends string>(name: string, levels: readonly string[], saved: Level, unset: Level): { effort: Level; problem: string | null } {
  const supported = levels.length ? levels.includes(saved) : saved === unset
  return { effort: saved, problem: supported ? null : `${name} no longer offers ${effortWord(saved)} effort.` }
}

type Catalog = Omit<SpecialistSources, 'pi' | 'antigravity'> & {
  pi: ReadonlyMap<string, ModelChoice> | null
  antigravity: ReadonlyMap<string, AntigravityModelOption>
}

function piBinding({ model, effort }: Extract<TierModel, { engine: 'pi' }>, models: Catalog['pi']): Binding {
  const known = models?.get(model)
  const name = known?.name ?? model.slice(model.lastIndexOf('/') + 1)
  if (models && !known) return { name, effort, engine: null, problem: `${name} is no longer available.` }

  const level = known ? levelFor(name, known.efforts, effort, 'off') : { effort, problem: null }
  return { name, effort: level.effort, problem: level.problem, engine: level.problem ? null : { kind: 'pi', model, effort: level.effort } }
}

function claudeBinding({ model, effort }: Extract<TierModel, { engine: 'claude' }>, installed: boolean | undefined): Binding {
  const name = model === 'default' ? 'Claude Code' : CLAUDE_MODEL_CHOICES.find(({ value }) => value === model)?.label ?? model
  return installed === false
    ? { name, effort, engine: null, problem: 'Claude Code is not installed.' }
    : { name, effort, engine: { kind: 'claude', model, effort }, problem: null }
}

function antigravityBinding(
  { model, effort }: Extract<TierModel, { engine: 'antigravity' }>,
  { antigravityInstalled, antigravity }: Catalog,
): Binding {
  const known = antigravity.get(model)
  const name = model === 'default' ? 'Antigravity' : known?.name ?? model
  if (antigravityInstalled === false) return { name, effort, engine: null, problem: 'Antigravity CLI is not installed.' }
  if (model !== 'default' && (antigravity.size || antigravityInstalled === true) && !known) return { name, effort, engine: null, problem: `${name} is no longer available.` }

  const level = known && effort !== 'default' ? levelFor(name, known.explicitEfforts ?? known.efforts, effort, 'default') : { effort, problem: null }
  return { name, effort: level.effort, problem: level.problem, engine: level.problem ? null : { kind: 'antigravity', model, effort: level.effort } }
}

function bindingOf(model: TierModel, sources: Catalog): Binding {
  if (model.engine === 'pi') return piBinding(model, sources.pi)
  if (model.engine === 'claude') return claudeBinding(model, sources.claudeInstalled)
  return antigravityBinding(model, sources)
}

function offerOf({ id, label, models }: SpecialistRole, sources: Catalog): SpecialistOffer {
  const [preferred] = models
  if (!preferred) return { kind: 'specialist', id, label, model: 'No model', fullModel: 'No model', effort: null, engine: null, problem: `${label} has no model. Choose one in Settings.` }

  const binding = bindingOf(preferred, sources)
  const offPi = id === LEAD && preferred.engine !== 'pi'
  return {
    kind: 'specialist',
    id,
    label,
    model: shortModelName(binding.name),
    fullModel: binding.name,
    effort: effortWord(binding.effort),
    engine: offPi ? null : binding.engine,
    problem: offPi ? 'The team lead runs on Pi. Choose one of its models in Settings.' : binding.problem,
  }
}

/** The lead first, then every specialty in the order Settings keeps, the user's own included. */
export function specialistOffers({ roles }: SpecialistSettings, sources: SpecialistSources): SpecialistOffer[] {
  const ordered = [...roles.filter(({ id }) => id === LEAD), ...roles.filter(({ id }) => id !== LEAD)]
  const catalog: Catalog = {
    ...sources,
    pi: sources.pi && new Map(sources.pi.map(model => [model.id, model])),
    antigravity: new Map(sources.antigravity.map(model => [model.id, model])),
  }
  return ordered.map((role) => offerOf(role, catalog))
}

export const isLead = ({ id }: SpecialistChoice): boolean => id === LEAD

/** Everything the sheet can start now, in the order Tab goes through it. */
export function sheetOffers(offers: readonly EngineOffer[], settings: SpecialistSettings | undefined, sources: SpecialistSources): readonly SheetOffer[] {
  if (settings?.mode !== 'specialists') return offers
  return [...specialistOffers(settings, sources), ...offers.filter(({ kind }) => kind !== 'tier')]
}

export const sheetKey = (choice: SheetChoice | SheetOffer): string => (choice.kind === 'specialist' ? `specialist:${choice.id}` : offerKey(choice))

/** The choice for picking an offer. Another mode picked from a specialist starts on what that mode last used. */
export function choiceForSheetOffer(offer: SheetOffer, current: SheetChoice, rememberedPi?: Extract<EngineChoice, { kind: 'pi' }> | null): SheetChoice {
  if (offer.kind === 'specialist') return { kind: 'specialist', id: offer.id }
  return choiceForOffer(offer, current.kind === 'specialist' ? { kind: 'tier', tier: 'mid' } : current, rememberedPi)
}

/**
 * What the sheet should start: the pick of this opening while its mode still shows it, else what was used last. With
 * specialists that is the last specialty, or another mode when `specialist` is null. The lead comes first before any use.
 */
export function wantedChoice(specialists: boolean, picked: SheetChoice | undefined, engine: EngineChoice | null, specialist: string | null | undefined): SheetChoice | null {
  if (picked && picked.kind !== (specialists ? 'tier' : 'specialist')) return picked
  if (!specialists) return engine
  if (specialist === null && engine && engine.kind !== 'tier') return engine
  return { kind: 'specialist', id: specialist ?? LEAD }
}

/** What another mode would start on, in the few words its card has room for. */
export function manualDetail(choice: EngineChoice, offers: readonly EngineOffer[]): string {
  const words = (model: string, effort: string | null | undefined) => [model, effort && effortWord(effort)].filter(Boolean).join(' · ')
  if (choice.kind === 'claude') return words(CLAUDE_MODEL_CHOICES.find(({ value }) => value === choice.model)?.label ?? 'Account default', choice.effort)
  for (const offer of offers) {
    if (choice.kind === 'antigravity' && offer.kind === 'antigravity') {
      const named = !choice.model || choice.model === 'default' ? 'Account default' : shortModelName(offer.models.find(({ id }) => id === choice.model)?.name ?? choice.model)
      return words(named, choice.effort)
    }
    if (choice.kind === 'pi' && offer.kind === 'pi') {
      const model = offer.models.find(({ id }) => id === choice.model)
      return model ? words(shortModelName(model.name), choice.effort) : 'Choose a model'
    }
    if (choice.kind === 'autoresearch' && offer.kind === 'autoresearch') {
      const row = offer.tiers.find(({ tier }) => tier === choice.tier)
      return row ? `${row.label} · ${shortModelName(row.model)}` : ''
    }
  }
  return ''
}
