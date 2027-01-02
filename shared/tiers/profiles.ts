import type { ModelsState, ModelChoice } from '../protocol/models.ts'
import { pickFirstModels } from './first-models.ts'
import { effortsOf, qualifiedId } from './from-pi.ts'
import { clampEffort, EFFORTS, type Effort, type HostTiers, type TierSetting } from './tiers.ts'

export interface Candidate {
  model: string
  efforts: Effort[]
  contextWindow: number | null
  cost?: ModelChoice['cost']
}

const capacity = (row: Candidate) => EFFORTS.indexOf(row.efforts.at(-1) ?? 'off')
const high = (row: Candidate) => capacity(row) >= EFFORTS.indexOf('high')
const price = ({ cost }: Candidate) => cost ? cost.input + cost.output : Infinity

// Many routed models advertise "max", including small ones. Keep a known strong choice from
// each family in the shortlist before comparing generic ceilings or context sizes.
const releases = new Intl.Collator('en', { numeric: true })
const families = [
  /(?:^|\/)openai\/gpt-\d+(?:\.\d+)*-astra$/,
  /(?:^|\/)anthropic\/claude-opus-\d+(?:[.-]\d+)*$/,
  /(?:^|\/)google\/gemini-\d+(?:\.\d+)*-neon$/,
]
function strongChoices(rows: readonly Candidate[]) {
  const latest: Candidate[] = []
  for (const row of rows) {
    if (!high(row)) continue
    const family = families.findIndex(pattern => pattern.test(row.model))
    if (family < 0) continue
    const prior = latest[family]
    if (!prior || releases.compare(row.model, prior.model) > 0) latest[family] = row
  }
  return latest.filter(Boolean)
}

const at = (row: Candidate, effort: Effort): TierSetting => {
  // A model with only medium and max should not do its Heavy work (or its catalog review) at medium.
  const demanding = effort === 'high' && row.efforts.find(level => EFFORTS.indexOf(level) >= EFFORTS.indexOf('high'))
  return { model: row.model, effort: demanding || clampEffort(row, effort) }
}

/** Profiles change the everyday workload, not the meaning of a deliberate High or Max request. */
function configurations(light: Candidate, balanced: Candidate, heavy: Candidate, strongest: Candidate) {
  const fast = at(light, 'low')
  const everyday = at(balanced, 'medium')
  const tiers = { fast, high: at(strongest, 'high'), max: at(strongest, 'max') }
  const profile = (lead: TierSetting, checks: TierSetting) => ({ lead, checks, tiers: { ...tiers, mid: lead } })
  return {
    Light: profile(fast, fast),
    Balanced: profile(everyday, everyday),
    Heavy: profile(at(heavy, 'high'), everyday),
  }
}

/** Scan one authenticated account. The chat and the reviewer only see the shortlist, never provider configuration. */
export function profileOptions(state: ModelsState, provider?: string) {
  const providers = state.providers.filter(p => p.connected && (provider === undefined || p.id === provider))
  const ids = new Set(providers.map(p => p.id))
  const models = state.models.filter(m => ids.has(m.accountId ?? m.provider) && !m.id.endsWith(':batch')
    && /^[\w.-]+\/[\w./:@+-]{1,220}$/.test(qualifiedId(m)) && effortsOf(m.thinking).length)
  const defaults = pickFirstModels({ providers, models })
  const account = providers.find(p => p.id === defaults?.provider.id)
  if (!defaults || !account) return null

  const rows = new Map<string, Candidate>()
  for (const model of models) {
    if ((model.accountId ?? model.provider) !== account.id) continue
    const { cost, contextWindow } = model
    const known = cost && cost.input >= 0 && cost.output >= 0 && Number.isFinite(cost.input + cost.output) && cost.input + cost.output > 0
    const id = qualifiedId(model)
    rows.set(id, { model: id, efforts: EFFORTS.filter(level => model.thinking.includes(level)),
      contextWindow: contextWindow && Number.isSafeInteger(contextWindow) && contextWindow > 0 ? contextWindow : null,
      ...(known ? { cost: { input: cost.input, output: cost.output } } : {}) })
  }
  const anchor = rows.get(defaults.lead.model)
  if (!anchor) return null
  const access = account.connectedBy ?? 'unknown'
  const api = access === 'key' || access === 'environment'
  const byContext = (a: Candidate, b: Candidate) => (b.contextWindow ?? 0) - (a.contextWindow ?? 0) || a.model.localeCompare(b.model)
  const capable = [...rows.values()].sort((a, b) => capacity(b) - capacity(a) || byContext(a, b))
  const priced = capable.filter(row => row.cost && (capacity(row) > 0 || capacity(anchor) === 0))
    .sort((a, b) => price(a) - price(b) || capacity(b) - capacity(a) || byContext(a, b))
  const demanding = rows.get(defaults.tiers.max.model) ?? anchor
  // The setup's newest Astra rule takes precedence over context size, price and catalog order.
  const best = capable[0] ?? anchor
  const preferred = api ? strongChoices(capable) : []
  const strongest = preferred[0] ?? (demanding !== anchor || capacity(demanding) >= capacity(best) ? demanding : best)
  const fast = rows.get(defaults.tiers.fast.model) ?? anchor
  const light = api ? priced[0] ?? anchor : fast
  const profiles = configurations(light, anchor, strongest, strongest)
  const candidates = [...new Set([light, anchor, strongest, ...preferred, ...priced.slice(0, 6), ...capable.slice(0, 6),
    ...capable.toSorted(byContext).slice(0, 6)])]
  const reviewer = api && rows.size > Object.keys(profiles).length && high(strongest) ? at(strongest, 'high') : null
  return { provider: account.id, access, available: rows.size, candidates, profiles, reviewer }
}

export type ProfileOptions = NonNullable<ReturnType<typeof profileOptions>>
export type ProfileComparison = ProfileOptions & { review: 'chat' | 'checked' | 'declined' | 'unavailable' }
/** Distinguish a first offer from an intentional return to tiers. Never send custom roles to the catalog reviewer. */
export function profileRouting({ specialistsSupported, specialists }: Pick<HostTiers, 'specialistsSupported' | 'specialists'>) {
  if (specialistsSupported !== true) return 'unsupported'
  if (!specialists) return 'available'
  return specialists.mode === 'specialists' ? 'active' : 'tiers'
}

export type ProfileRouting = ReturnType<typeof profileRouting>
export type ProfileAdvice = ProfileComparison & { current: Pick<HostTiers, 'lead' | 'tiers'>; routing: ProfileRouting }

/** A reviewer can point only to offered rows. It cannot invent a model, set an effort, or return instructions. */
export function checkedProfiles(options: ProfileOptions, choices: unknown) {
  if (!Array.isArray(choices) || choices.length !== 3 || !choices.every(i => Number.isSafeInteger(i) && i >= 0)) return null
  const [light, balanced, heavy] = choices.map(i => options.candidates[i])
  const strongest = options.candidates.find(row => row.model === options.profiles.Heavy.lead.model)
  if (!light || !balanced || !heavy || !strongest || !high(heavy)) return null
  if (price(light) > price(balanced) || (options.candidates.some(row => row.cost) && !light.cost)) return null
  return configurations(light, balanced, heavy, strongest)
}
