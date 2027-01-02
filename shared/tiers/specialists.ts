import { clampEffort, type Effort, type ModelChoice, type TierModel, type TierSetting } from './tiers.ts'

export const SPECIALIST_LIMIT = 32
export const SPECIALIST_ID = /^[a-z][a-z0-9-]{0,47}$/

/** The first model is preferred. The rest are alternatives, never an instruction to start a swarm. */
export interface SpecialistRole {
  id: string
  label: string
  models: TierModel[]
}

export interface SpecialistSettings {
  mode: 'tiers' | 'specialists'
  balance: boolean
  roles: SpecialistRole[]
}

/** A stable command argument, distinct from the user-facing name. Renaming a specialty keeps its id. */
export function specialistId(label: string): string {
  const words = label.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const slug = !words ? 'specialty' : /^[a-z]/.test(words) ? words : `role-${words}`
  return slug.slice(0, 48).replace(/-$/, '')
}

/** A draft, only when first setting up Specialists. A saved team never follows changes to the catalog. */
export function defaultSpecialists(
  choices: readonly ModelChoice[],
  main: TierSetting,
  available = { claude: true, neon: true },
): SpecialistSettings {
  const byId = new Map(choices.map(choice => [choice.id, choice]))
  const astra = byId.get('openai-codex/gpt-6.3-astra') ?? byId.get(main.model) ?? choices[0]
  const pi = (level: Effort, choice = astra): TierModel => ({
    engine: 'pi', model: choice?.id ?? main.model, effort: choice ? (choice.efforts.length ? clampEffort(choice, level) : 'off') : main.effort,
  })
  const neon: TierModel | undefined = available.neon ? { engine: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' } : undefined
  const opus: TierModel | undefined = available.claude ? { engine: 'claude', model: 'opus', effort: 'high' } : undefined
  const sonnet: TierModel | undefined = available.claude ? { engine: 'claude', model: 'sonnet', effort: 'medium' } : undefined
  const role = (id: string, label: string, ...models: (TierModel | undefined)[]): SpecialistRole => ({
    id, label, models: models.flatMap(model => model ? [{ ...model }] : []),
  })
  return {
    mode: 'specialists', balance: false,
    roles: [
      role('lead', 'Team lead', pi('max')),
      role('coding', 'Coding', neon, pi('high')),
      role('design', 'Design & UX', opus, pi('high')),
      role('writing', 'Writing & ideas', pi('high'), opus),
      role('debug', 'Debug & test', pi('high'), neon),
      role('research', 'Research', sonnet, pi('medium', byId.get('openai-codex/gpt-6.2-sol'))),
      role('general', 'General tasks', pi('high'), sonnet),
    ],
  }
}
