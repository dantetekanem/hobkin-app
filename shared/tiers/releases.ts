import type { TierModel } from './tiers.ts'

// First release of the underlying model, not the date we saw a subscription or added a route.
// https://github.com/anomalyco/models.dev/tree/725f2b2d5919030179af61a4debe6eb1ec768419/models (release_date)
// https://docs.cloud.google.com/gemini/platform/models/model-versions (Gemini release dates)
// This small offline snapshot keeps the picker independent of a network call or the user's own credentials.
const dates = new Map(Object.entries({
  'gpt-6.3-astra': '2026-12-11',
  'gpt-6.2-astra': '2026-11-17',
  'gpt-6.2-sol': '2026-11-17',
  'gpt-6.1-terra': '2026-10-26',
  'gpt-6.1-sol': '2026-09-29',
  'gpt-6-sol': '2026-09-22',
  'gpt-6-luna': '2026-09-22',
  'gpt-6-astra': '2026-09-04',
  'gpt-5.6-luna': '2026-07-09',
  'gpt-5.6-sol': '2026-07-09',
  'gpt-5.6-terra': '2026-07-09',
  'gemini-helium': '2026-12-18',
  'gemini-4-neon': '2026-11-18',
  'gemini-4-hydrogen': '2026-11-12',
  'gemini-4-carbon': '2026-11-10',
  'gemini-3.5-flash-lite': '2026-07-21',
  'claude-sonnet-5-5': '2026-09-28',
  'claude-opus-5-5': '2026-09-22',
  'deepseek-v4-pro': '2026-04-24',
  'deepseek-v4p1-flash': '2026-09-10',
  'deepseek-v4p1-flash-1017': '2026-10-17',
  'deepseek-v4p1-flash-1214': '2026-12-14',
  'ember-1': '2026-09-22',
  'glm-5p3': '2026-08-14',
  'glm-5p3-flash': '2026-08-26',
  'glm-5p4': '2026-11-23',
  'hy4-flash': '2026-11-16',
  'hy4p1-flash': '2026-12-24',
  'inkling-2-mini': '2026-11-20',
  'inkling-2-small': '2026-11-05',
  'kimi-k3': '2026-07-16',
  'kimi-k3p1-pro': '2026-10-23',
  'kimi-k3p2-flash': '2026-12-22',
  'minimax-m3': '2026-06-01',
  'minimax-m3p1-flash': '2026-10-19',
  'minimax-m4': '2026-12-03',
  glimmer_1_5: '2026-12-18',
  'muse-spark-open': '2026-10-15',
  'nemotron-3-ultra-nvfp4': '2026-06-04',
  'nemotron-3p5-super-vl': '2026-10-15',
  'nemotron-lightning-3p5-30b-a3b': '2026-08-11',
  'qwen3p8-2p4t-a95b': '2026-08-12',
  'qwen3p8-max': '2026-08-03',
  'qwen4-max': '2026-11-16',
  'ultramarine-1-flash': '2026-11-12',
  'ultramarine-1p5-flash': '2026-12-17',
}))

/** Only resolve known routes. A moving alias (e.g. Claude Code's `opus` or `-latest`) is not a release. */
export function modelReleaseDate({ engine, model }: Pick<TierModel, 'engine' | 'model'>): string | undefined {
  if (engine !== 'pi') return engine === 'antigravity' ? dates.get(model) : undefined
  const slash = model.indexOf('/')
  const provider = model.slice(0, slash)
  const id = model.slice(slash + 1)
  switch (provider) {
    case 'fireworks':
      return dates.get(id.replace(/^accounts\/fireworks\/(models|routers)\//, '').replace(/(?:-(?:flex|spot|ultrafast|fast|us))+$/, ''))
    case 'kimi-coding': return dates.get(`kimi-${id.replace(/-(highspeed|256k)$/, '').replace('.', 'p')}`)
    case 'openai-codex': case 'openai-codex-1m': case 'google-ai-ultra': case 'muse-inference': case 'deepseek': case 'anthropic':
      return dates.get(id)
    default: return undefined
  }
}
