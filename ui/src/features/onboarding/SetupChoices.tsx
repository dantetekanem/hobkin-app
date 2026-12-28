import { ChevronDown, X } from 'lucide-react'
import { useMemo } from 'react'
import type { ModelsState } from '#shared/protocol/models.ts'
import { qualifiedId } from '#shared/tiers/from-pi.ts'
import { TIER_IDS, TIER_INFO, type TiersConfig } from '#shared/tiers/tiers.ts'

interface Props {
  catalog: ModelsState
  config: TiersConfig | null
  onModels: () => void
  onTheme: () => void
  onDismiss: () => void
}

/** Show each actual model/effort pairing once. Two tiers can share the model but think at different levels. */
function assignments(config: TiersConfig) {
  const rows = [{ label: 'Chat', ...config.lead }]
  for (const tier of TIER_IDS) {
    const setting = config.tiers[tier]
    if (!setting) continue
    const same = rows.find(row => row.model === setting.model && row.effort === setting.effort)
    if (same) same.label += ' & ' + TIER_INFO[tier].label
    else rows.push({ label: TIER_INFO[tier].label, ...setting })
  }
  return rows
}

export function AvailableModels({ catalog }: { catalog: ModelsState }) {
  const providers = useMemo(() => new Map(catalog.providers.map(provider => [provider.id, provider.name])), [catalog.providers])
  const { models } = catalog
  if (!models.length) return null
  return (
    <details className="group text-[13px]">
      <summary className="flex cursor-default list-none items-center gap-1 py-1.5 font-medium hover:text-muted-foreground">
        {models.length === 1 ? '1 available model' : `All ${models.length} models`}
        <ChevronDown size={14} className="group-open:rotate-180" />
      </summary>
      <ul>
        {models.map(model => (
          <li key={`${model.accountId ?? model.provider}:${qualifiedId(model)}`} className="flex justify-between gap-2 border-t border-border py-1.5">
            <span>{model.name}</span>
            <span className="text-right text-xs text-muted-foreground">{providers.get(model.accountId ?? model.provider) ?? model.provider}</span>
          </li>
        ))}
      </ul>
    </details>
  )
}

const action = 'rounded-full border border-border px-3 py-1.5 text-xs font-medium hover:bg-accent'

export function SetupChoices({ catalog, config, onModels, onTheme, onDismiss }: Props) {
  const names = useMemo(() => new Map(catalog.models.map(model => [qualifiedId(model), model.name])), [catalog])

  return (
    <section aria-label="Your setup" className="mx-3 mb-2 min-w-0 rounded-2xl border border-border bg-surface px-3.5 py-2.5 text-[13px] shadow-panel">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">Your models</h2>
        <button type="button" aria-label="Dismiss setup" onClick={onDismiss} className="rounded-full p-1.5 text-muted-foreground hover:bg-accent">
          <X size={15} />
        </button>
      </div>
      <div className="scroll-quiet max-h-[30dvh] overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">
        {config && (
          <dl className="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-3 gap-y-1 py-1">
            {assignments(config).map(row => (
              <div key={row.label} className="contents">
                <dt className="text-muted-foreground">{row.label}</dt>
                <dd className="font-medium">{names.get(row.model) ?? row.model}</dd>
                <dd className="text-right text-muted-foreground"><span className="sr-only">Thinking level: </span>{row.effort}</dd>
              </div>
            ))}
          </dl>
        )}
        <AvailableModels catalog={catalog} />
      </div>
      <div className="mt-1 flex flex-wrap gap-2">
        <button type="button" aria-label="Edit models" disabled={!config} className={`${action} disabled:opacity-50`} onClick={onModels}>Edit models</button>
        <button type="button" aria-label="Change theme" className={action} onClick={onTheme}>Change theme</button>
      </div>
    </section>
  )
}
