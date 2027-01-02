import { ArrowLeft, Check, Search } from 'lucide-react'
import { motion, useIsPresent } from 'motion/react'
import { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent } from 'react'
import { MOST_TIER_MODELS, type ModelChoice, type TierModel } from '#shared/tiers/tiers.ts'
import { Button } from '@/components/ui/button.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select.tsx'
import { spring } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { scrollToShow } from './list-scroll.ts'
import { pillClass } from './pill.ts'
import { changePicked, listedModels, pickerCatalog, pickerProviders, type PickAction } from './specialist-picker.ts'
import { choiceId } from './tier-models.ts'

interface SpecialistPickerProps {
  label: string
  /** The models as the card has them, the preferred one first. */
  models: readonly TierModel[]
  /** Every model this role can run on. */
  catalog: readonly ModelChoice[]
  /** Engines that offer nothing now, with the reason. */
  notes: readonly { group: string; note: string }[]
  /** The main chat and the team lead have one model. */
  single: boolean
  /** Keeps the models in the lightbox's draft. Apply saves them. */
  onDone: (models: TierModel[]) => void
  onCancel: () => void
  /** Takes the whole specialty away. Only for one the user added. */
  onRemove?: () => void
}

/** No provider is called this. */
const EVERY = '*'

/**
 * The models of one specialist, over the whole lightbox: the full catalog by provider, where the user picks as many as
 * they want and sets each one's effort on its own row. Nothing leaves it until Done.
 */
export function SpecialistPicker({ label, models: before, catalog, notes, single, onDone, onCancel, onRemove }: SpecialistPickerProps) {
  const title = useId()
  const present = useIsPresent()
  const [models, act] = useReducer(changePicked, before, (given) => [...given])
  const [search, setSearch] = useState('')
  const [provider, setProvider] = useState<string | null>(null)
  const [newest, setNewest] = useState(true)
  const [only, setOnly] = useState<string[] | null>(null)
  const [active, setActive] = useState(0)
  const list = useRef<HTMLDivElement>(null)

  const { choices, missing } = useMemo(() => pickerCatalog(catalog, before), [catalog, before])
  const providers = useMemo(() => pickerProviders(choices), [choices])
  const current = useMemo(() => before.map(choiceId), [before])
  const groups = useMemo(() => listedModels(choices, { current, provider, search, only, newest }), [choices, current, provider, search, only, newest])
  const found = useMemo(() => groups.flatMap((group) => group.models), [groups])
  const at = Math.min(active, Math.max(0, found.length - 1))
  const indexes = useMemo(() => new Map(found.map((choice, index) => [choice.id, index])), [found])
  const ready = models.length > 0

  /** Every new list is read from its start. */
  const look = (change: () => void) => {
    change()
    setActive(0)
    if (list.current) list.current.scrollTop = 0
  }
  const pick = single ? 'only' : 'toggle'
  const onPick = useCallback((choice: ModelChoice) => act({ do: pick, choice }), [pick])

  // The keyboard rests on the window itself after a click on a row, so Command+Enter is heard from anywhere in it.
  const done = useRef(() => {})
  useLayoutEffect(() => {
    done.current = () => {
      if (ready) onDone(models)
    }
  })
  useEffect(() => {
    if (!present) return
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Enter' || !event.metaKey || event.defaultPrevented) return
      event.preventDefault()
      done.current()
    }
    addEventListener('keydown', onKey)
    return () => removeEventListener('keydown', onKey)
  }, [present])

  useLayoutEffect(() => {
    const box = list.current
    const row = box?.querySelector<HTMLElement>('[data-active="true"]')
    if (!box || !row) return
    box.scrollTop = scrollToShow({ top: row.offsetTop, height: row.offsetHeight }, { top: box.scrollTop, height: box.clientHeight })
  }, [at])

  return (
    <motion.section
      aria-labelledby={title}
      className="absolute inset-0 z-20 flex flex-col bg-background"
      initial={{ transform: 'translateY(100%)' }}
      animate={{ transform: 'translateY(0%)', transition: spring.sheet }}
      exit={{ transform: 'translateY(100%)', transition: { ...spring.sheet, duration: 0.3 } }}
    >
      <header className="flex flex-col gap-4 px-8 pt-6 pb-3">
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => (ready ? onDone(models) : onCancel())}
            aria-label="Back to the specialists"
            className="-ml-2 grid size-8 shrink-0 place-items-center rounded-full outline-offset-0 transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2"
          >
            <ArrowLeft className="size-4" aria-hidden="true" />
          </button>
          <div className="min-w-0 flex-1">
            <h2 id={title} className="truncate text-[24px] leading-tight font-semibold tracking-tight">{label}</h2>
            <p className="text-[13px] text-muted-foreground">{single ? 'Choose a model and set its effort.' : 'Pick the models it can use and set the effort of each. The preferred one goes first.'}</p>
          </div>
          {onRemove ? <Button variant="ghost" onClick={onRemove}>Remove specialty</Button> : null}
        </div>
        <div className="flex items-center gap-2">
          <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-full border-[1.5px] border-input bg-surface px-4 transition-colors duration-[160ms] ease-[ease] focus-within:border-ring">
            <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <input
              type="text"
              autoFocus
              value={search}
              onChange={(event) => look(() => setSearch(event.target.value))}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.metaKey) return
                if (event.key === 'ArrowDown') setActive(Math.max(0, Math.min(found.length - 1, at + 1)))
                else if (event.key === 'ArrowUp') setActive(Math.max(0, at - 1))
                else if (event.key === 'Enter' && found[at]) onPick(found[at])
                else return
                event.preventDefault()
              }}
              placeholder="Search models or providers"
              aria-label={`Search models for ${label}`}
              autoComplete="off"
              spellCheck={false}
              className="min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-muted-foreground"
            />
            <span aria-live="polite" className="shrink-0 text-[12px] text-muted-foreground tabular-nums">
              {found.length === choices.length ? `${choices.length} models` : `${found.length} of ${choices.length}`}
            </span>
          </label>
          <Select
            items={[{ value: EVERY, label: 'All providers' }, ...providers.map(({ name }) => ({ value: name, label: name }))]}
            value={provider ?? EVERY}
            onValueChange={(next) => look(() => setProvider(next === EVERY || !next ? null : String(next)))}
          >
            <SelectTrigger aria-label="Provider" className="w-44 rounded-full border-[1.5px] bg-surface px-3.5 text-[13px] data-[size=default]:h-10 dark:bg-surface dark:hover:bg-surface-2">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={EVERY} label="All providers">All providers</SelectItem>
              {providers.map(({ name, count }) => (
                <SelectItem key={name} value={name} label={name}>
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                  <span className="text-[11px] text-muted-foreground tabular-nums">{count}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {!only ? <Select
            items={[{ value: 'newest', label: 'Newest first' }, { value: 'provider', label: 'By provider' }]}
            value={newest ? 'newest' : 'provider'}
            onValueChange={(next) => look(() => setNewest(next === 'newest'))}
          >
            <SelectTrigger aria-label="Sort models" className="w-36 rounded-full border-[1.5px] bg-surface px-3.5 text-[13px] data-[size=default]:h-10 dark:bg-surface dark:hover:bg-surface-2">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="newest" label="Newest first">Newest first</SelectItem>
              <SelectItem value="provider" label="By provider">By provider</SelectItem>
            </SelectContent>
          </Select> : null}
        </div>
      </header>

      <div ref={list} role={single ? 'radiogroup' : 'group'} aria-label={`Models for ${label}`} className="scroll-quiet relative min-h-0 flex-1 overflow-y-auto px-8 pb-4">
        {found.length === 0 ? <p className="px-3 py-6 text-[14px] text-muted-foreground">No model matches that.</p> : null}
        {groups.map((group) => (
          <div key={group.heading ?? group.provider ?? EVERY} className="flex flex-col gap-1">
            <div className="eyebrow px-3 pt-3 pb-1">{group.heading ?? group.provider ?? (only ? 'Selected' : 'Current')}</div>
            {group.models.map((choice) => {
              const index = indexes.get(choice.id) ?? 0
              const rank = models.findIndex((model) => choiceId(model) === choice.id)
              return (
                <PickerRow
                  key={choice.id}
                  choice={choice}
                  index={index}
                  effort={rank < 0 ? null : models[rank]!.effort}
                  preferred={rank === 0}
                  single={single}
                  active={index === at}
                  says={missing.has(choice.id) ? `${choice.provider} · not in the list now` : group.provider === null ? [choice.provider, choice.released].filter(Boolean).join(' · ') : null}
                  onPick={onPick}
                  act={act}
                  setActive={setActive}
                />
              )
            })}
          </div>
        ))}
        {only || provider || search ? null : notes.map(({ group, note }) => (
          <div key={group}>
            <div className="eyebrow px-3 pt-3 pb-1">{group}</div>
            <p className="px-3 py-2.5 text-[12px] text-muted-foreground">{note}</p>
          </div>
        ))}
      </div>

      <footer className="flex items-center gap-3 px-8 pt-4 pb-6">
        {single ? null : (
          <Button
            variant="ghost"
            aria-pressed={only !== null}
            className={cn('-ml-3.5', only && 'bg-surface-2')}
            onClick={() =>
              look(() => {
                // The selected ones are all of them, whatever the list was narrowed to.
                setSearch('')
                setProvider(null)
                setOnly(only ? null : models.map(choiceId))
              })
            }
          >
            <span className="tabular-nums">{only ? 'Show all models' : `${models.length} selected`}</span>
          </Button>
        )}
        <p role="status" className="mr-auto text-[12px] text-muted-foreground">{!ready ? 'Pick at least one model.' : !single && models.length >= MOST_TIER_MODELS ? `${MOST_TIER_MODELS} is the most one specialist can have.` : ''}</p>
        <Button variant="ghost" onClick={onCancel}>Cancel</Button>
        <Button disabled={!ready} onClick={() => onDone(models)}>
          Done
          <Kbd className="bg-foreground/10 text-primary-foreground">⌘↵</Kbd>
        </Button>
      </footer>
    </motion.section>
  )
}

interface PickerRowProps {
  choice: ModelChoice
  index: number
  /** Its effort, or null while it is not picked. */
  effort: TierModel['effort'] | null
  preferred: boolean
  single: boolean
  active: boolean
  /** In place of its levels, where the group does not name the provider. */
  says: string | null
  onPick: (choice: ModelChoice) => void
  act: (action: PickAction) => void
  setActive: (index: number) => void
}

/** One model. A picked one shows its efforts on the same line, so the rows under it stay where they are. */
const PickerRow = memo(function PickerRow({ choice, index, effort, preferred, single, active, says, onPick, act, setActive }: PickerRowProps) {
  const on = effort !== null
  return (
    <div
      data-model={choice.id}
      data-active={active}
      onPointerMove={() => setActive(index)}
      className={cn('flex min-h-[58px] items-center gap-3 rounded-2xl px-3 transition-colors duration-[120ms] ease-[ease]', active ? 'bg-surface-2' : on && 'bg-surface')}
    >
      <button
        type="button"
        role={single ? 'radio' : 'checkbox'}
        aria-checked={on}
        aria-label={`${choice.name}, ${choice.provider}`}
        onClick={() => onPick(choice)}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-xl py-2.5 text-left outline-offset-0"
      >
        <span
          aria-hidden="true"
          className={cn('grid size-[18px] shrink-0 place-items-center border-[1.5px]', single ? 'rounded-full' : 'rounded-[5px]', on ? 'border-primary bg-primary text-primary-foreground' : 'border-border-strong')}
        >
          {on ? <Check className="size-3" strokeWidth={3} /> : null}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[14px] font-medium" title={choice.name}>{choice.name}</span>
          <span className="block truncate text-[12px] text-muted-foreground">{says ?? (choice.efforts.length ? `Thinks at ${choice.efforts.join(', ')}` : 'Answers without thinking')}</span>
        </span>
      </button>
      {on ? <EffortPills choice={choice} effort={effort} act={act} /> : null}
      {on && !single ? (
        <span className="flex w-[104px] shrink-0 justify-end">
          {preferred ? (
            <span className="rounded-full bg-tone-1 px-2.5 text-[11px] leading-6 font-medium">Preferred</span>
          ) : (
            <button
              type="button"
              aria-label={`Prefer ${choice.name}`}
              onClick={() => act({ do: 'prefer', choice })}
              className="h-6 rounded-full px-2.5 text-[11px] font-medium whitespace-nowrap text-muted-foreground outline-offset-0 transition-colors duration-[160ms] ease-[ease] hover:bg-background hover:text-foreground"
            >
              Make preferred
            </button>
          )}
        </span>
      ) : null}
    </div>
  )
})

/** The levels this model has, one stop for Tab. Left and Right move along them and stop at the ends. */
function EffortPills({ choice, effort, act }: { choice: ModelChoice; effort: TierModel['effort']; act: (action: PickAction) => void }) {
  const at = choice.efforts.findIndex((known) => known === effort)
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!delta || event.metaKey || event.ctrlKey || event.altKey) return
    event.preventDefault()
    const next = choice.efforts[Math.min(choice.efforts.length - 1, Math.max(0, at + delta))]
    if (!next || next === effort) return
    event.currentTarget.querySelector<HTMLElement>(`[data-value="${next}"]`)?.focus()
    act({ do: 'effort', choice, effort: next })
  }
  if (!choice.efforts.length) return effort === 'default' ? <span className="text-[12px] text-muted-foreground">Managed</span> : null
  return (
    <div role="radiogroup" aria-label={`Effort for ${choice.name}`} className="flex max-w-[60%] shrink-0 flex-wrap justify-end gap-1" onKeyDown={onKeyDown}>
      {choice.efforts.map((level, index) => (
        <button
          key={level}
          type="button"
          role="radio"
          aria-checked={index === at}
          data-value={level}
          tabIndex={index === Math.max(0, at) ? 0 : -1}
          onClick={() => act({ do: 'effort', choice, effort: level })}
          className={pillClass(index === at)}
        >
          {level}
        </button>
      ))}
    </div>
  )
}
