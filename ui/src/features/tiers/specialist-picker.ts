import { modelReleaseDate } from '#shared/tiers/releases.ts'
import type { SpecialistRole, SpecialistSettings } from '#shared/tiers/specialists.ts'
import { MOST_TIER_MODELS, filterModels, type Effort, type ModelChoice, type TierModel } from '#shared/tiers/tiers.ts'
import { choiceId, modelWords, tierModel } from './tier-models.ts'

/**
 * How the Models window picks the models of a specialist: which are picked, each at an effort of its own, the
 * preferred one first, and what the list shows of the catalog. Pure rules, so they are tested without a window.
 */

/** `toggle` picks a model or takes it off, and `only` puts it in place of the one picked, where there is room for one. */
export type PickAction = { do: 'toggle' | 'only' | 'prefer'; choice: ModelChoice } | { do: 'effort'; choice: ModelChoice; effort: Effort }

/** A model with no thinking levels is saved as off. */
const picked = (choice: ModelChoice, effort: Effort): TierModel => tierModel(choice, choice.efforts.length ? effort : 'off')

/** The picked models after one action, the preferred one first. The same list when nothing changed. */
export function changePicked(models: TierModel[], action: PickAction): TierModel[] {
  const { id } = action.choice
  const now = models.find((model) => choiceId(model) === id)
  switch (action.do) {
    case 'toggle':
      if (now) return models.filter((model) => choiceId(model) !== id)
      return models.length < MOST_TIER_MODELS ? [...models, picked(action.choice, 'high')] : models
    case 'only': {
      if (now) return models
      const before = models[0]?.effort
      return [picked(action.choice, before && before !== 'default' ? before : 'high')]
    }
    case 'prefer':
      return now ? [now, ...models.filter((model) => model !== now)] : models
    case 'effort':
      if (!now || now.effort === action.effort || !action.choice.efforts.includes(action.effort)) return models
      return models.map((model) => (model === now ? picked(action.choice, action.effort) : model))
  }
}

type CatalogChoice = ModelChoice & { released?: string }

/** Look up dates once per catalog, not on every keystroke. Keep disconnected choices editable at their saved effort. */
export function pickerCatalog(catalog: readonly ModelChoice[], models: readonly TierModel[]): { choices: CatalogChoice[]; missing: ReadonlySet<string> } {
  const known = new Set(catalog.map(({ id }) => id))
  const gone = models.filter((model) => !known.has(choiceId(model)))
  return {
    choices: [
      ...catalog.map(choice => {
        const released = modelReleaseDate(tierModel(choice, 'high'))
        return released ? { ...choice, released } : choice
      }),
      ...gone.map((model): ModelChoice => {
        const { name, from } = modelWords(model, [])
        return { id: choiceId(model), name, provider: from, efforts: model.effort === 'default' ? [] : [model.effort] }
      }),
    ],
    missing: new Set(gone.map(choiceId)),
  }
}

export interface PickerLook {
  /** The models picked when the list opened, preferred first. They stay on top, so no row moves while the user picks. */
  current: readonly string[]
  newest?: boolean
  /** One provider's models only. */
  provider: string | null
  search: string
  /** Only these, as they were picked when the user asked for the selected ones. */
  only: readonly string[] | null
}

interface PickerGroup { provider: string | null; heading?: string; models: CatalogChoice[] }

/** Saved choices stay pinned. Unknown releases and equal dates keep catalog order, including across providers. */
export function listedModels(choices: readonly CatalogChoice[], { current, provider, search, only, newest }: PickerLook): PickerGroup[] {
  const found = filterModels(provider === null ? choices : choices.filter((choice) => choice.provider === provider), search)
  const byId = new Map(found.map((choice) => [choice.id, choice]))
  const top = (only ?? current).flatMap((id) => byId.get(id) ?? [])
  const groups: PickerGroup[] = top.length ? [{ provider: null, models: top }] : []
  if (only) return groups
  const onTop = new Set(top)
  if (newest) {
    const dated: CatalogChoice[] = []
    const unknown: CatalogChoice[] = []
    for (const choice of found) {
      if (onTop.has(choice)) continue
      if (choice.released) dated.push(choice)
      else unknown.push(choice)
    }
    if (dated.length) groups.push({ provider: null, heading: 'Newest releases', models: dated.sort((a, b) => b.released!.localeCompare(a.released!)) })
    if (unknown.length) groups.push({ provider: null, heading: 'Release date unknown', models: unknown })
    return groups
  }
  const rest = new Map<string, ModelChoice[]>()
  for (const choice of found) {
    if (onTop.has(choice)) continue
    const group = rest.get(choice.provider)
    if (group) group.push(choice)
    else rest.set(choice.provider, [choice])
  }
  return [...groups, ...[...rest].map(([name, models]) => ({ provider: name, models }))]
}

/** The providers of the catalog, in its order, and how many models each has. */
export function pickerProviders(choices: readonly ModelChoice[]): { name: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const { provider } of choices) counts.set(provider, (counts.get(provider) ?? 0) + 1)
  return [...counts].map(([name, count]) => ({ name, count }))
}

/** What a card says of the models after the preferred one. */
export function otherModels(models: readonly TierModel[], choices: readonly ModelChoice[]): string {
  const others = models.slice(1)
  if (!others.length) return 'Only this model'
  const more = others.length > 2 ? ` +${others.length - 2}` : ''
  return `Also: ${others.slice(0, 2).map((model) => modelWords(model, choices).name).join(', ')}${more}`
}

/** The settings with one role's models changed, or with a new specialty after the others. */
export function withRole(settings: SpecialistSettings, role: SpecialistRole): SpecialistSettings {
  const known = settings.roles.some(({ id }) => id === role.id)
  return { ...settings, roles: known ? settings.roles.map((other) => (other.id === role.id ? role : other)) : [...settings.roles, role] }
}

const words = ({ mode, balance, roles }: SpecialistSettings) =>
  JSON.stringify([mode, balance, roles.map(({ id, label, models }) => [id, label, models.map(({ engine, model, effort }) => [engine, model, effort])])])

/** The settings to save, whole, or null when nothing changed. */
export function specialistsChange(saved: SpecialistSettings, draft: SpecialistSettings): SpecialistSettings | null {
  return words(saved) === words(draft) ? null : draft
}

/** Why a specialty cannot be added, or null when it can. */
export function specialtyProblem(label: string, roles: readonly SpecialistRole[], limit: number): string | null {
  const name = label.trim().toLowerCase()
  if (!name) return 'Give it a name.'
  if (roles.some((role) => role.label.trim().toLowerCase() === name)) return 'There is already one with that name.'
  if (roles.length >= limit) return `There is room for ${limit}. Remove one first.`
  return null
}

/** The id for a new specialty: the one its name makes, numbered while another has it, as two names with no Latin letters do. */
export function freeId(id: string, roles: readonly SpecialistRole[]): string {
  const taken = new Set(roles.map((role) => role.id))
  let free = id
  for (let number = 2; taken.has(free); number++) free = `${id.slice(0, 44)}-${number}`
  return free
}
