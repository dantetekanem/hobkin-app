import { ChevronDown, Plus } from 'lucide-react'
import { useId, useState } from 'react'
import { MOST_TIER_MODELS, type ModelChoice, type TierModel } from '#shared/tiers/tiers.ts'
import { cn } from '@/lib/utils.ts'
import { pillClass } from './pill.ts'
import { choiceId, modelWords, tierModel } from './tier-models.ts'

interface TierOffersProps {
  /** The tier's name, for what a screen reader says of each control. */
  label: string
  models: readonly TierModel[]
  /** Every model the window can name, for a row's name and levels. */
  choices: readonly ModelChoice[]
  onAdd: () => void
  onChange: (models: TierModel[]) => void
}

/** The other models hobkin may pick for a job on this tier. A row opens to its thinking levels and to take it off the tier. */
export function TierOffers({ label, models, choices, onAdd, onChange }: TierOffersProps) {
  const [open, setOpen] = useState<string | null>(null)

  return (
    <section aria-label={`Other models for ${label}`} className="flex flex-col gap-1 border-t border-border pt-3">
      <h4 className="eyebrow">hobkin can also pick</h4>
      {models.length ? (
        <ul className="-mx-2">
          {models.map((model, index) => {
            const key = `${choiceId(model)}@${index}`
            return (
              <OfferRow
                key={key}
                label={label}
                model={model}
                choices={choices}
                open={open === key}
                onToggle={() => setOpen(open === key ? null : key)}
                onEffort={(next) => onChange(models.map((other, at) => (at === index ? next : other)))}
                onRemove={() => {
                  setOpen(null)
                  onChange(models.filter((_, at) => at !== index))
                }}
              />
            )
          })}
        </ul>
      ) : null}
      {models.length < MOST_TIER_MODELS ? (
        <button
          type="button"
          onClick={onAdd}
          aria-label={`Add a model to ${label}`}
          className="-mx-2 flex items-center gap-1.5 rounded-xl px-2 py-1.5 text-left text-[12px] text-muted-foreground outline-offset-0 transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2 hover:text-foreground"
        >
          <Plus className="size-3 shrink-0" aria-hidden="true" />
          Add a model
        </button>
      ) : null}
    </section>
  )
}

interface OfferRowProps {
  label: string
  model: TierModel
  choices: readonly ModelChoice[]
  open: boolean
  onToggle: () => void
  onEffort: (model: TierModel) => void
  onRemove: () => void
}

function OfferRow({ label, model, choices, open, onToggle, onEffort, onRemove }: OfferRowProps) {
  const details = useId()
  const { name, from } = modelWords(model, choices)
  const choice = choices.find(({ id }) => id === choiceId(model))

  return (
    <li className={cn('rounded-xl', open && 'bg-background')}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={details}
        onClick={onToggle}
        className="flex w-full items-center gap-2 rounded-xl px-2 py-1.5 text-left outline-offset-0 transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2"
      >
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[12px] font-medium" title={name}>
            {name}
          </span>
          <span className="block truncate text-[11px] text-muted-foreground">
            {from} · {model.effort === 'default' ? 'its usual level' : model.effort}
          </span>
        </span>
        <ChevronDown className={cn('size-3 shrink-0 text-muted-foreground transition-transform duration-[160ms] ease-[ease]', open && 'rotate-180')} aria-hidden="true" />
      </button>
      <div id={details} hidden={!open} className="px-2 pb-2">
        {choice ? (
          <div role="radiogroup" aria-label={`Thinking for ${name} on ${label}`} className="flex flex-wrap gap-1">
            {choice.efforts.map((effort) => (
              <button
                key={effort}
                type="button"
                role="radio"
                aria-checked={effort === model.effort}
                onClick={() => onEffort(tierModel(choice, effort))}
                className={pillClass(effort === model.effort)}
              >
                {effort}
              </button>
            ))}
          </div>
        ) : null}
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${name} from ${label}`}
          className="mt-1 rounded-full px-2 py-0.5 text-[11px] text-muted-foreground outline-offset-0 transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2 hover:text-foreground"
        >
          Remove
        </button>
      </div>
    </li>
  )
}
