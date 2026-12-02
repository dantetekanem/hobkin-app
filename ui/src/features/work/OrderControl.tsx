import type { KeyboardEvent } from 'react'
import { cn } from '@/lib/utils.ts'
import { ORDERS } from './change-list.ts'
import { useOrderChoice } from './order-choice.ts'

const FINISHED_ORDERS = ORDERS.map(({ order, label }) => ({ value: order, label }))

export function FinishedOrder() {
  const { order, choose } = useOrderChoice()
  return <OrderControl showLabel label="Finished order" value={order} onChoose={choose} options={FINISHED_ORDERS} />
}

/** Each tab keeps its own sort or period. The group has an accessible name even without a visible label. */
export function OrderControl<Value extends string | number>({ label, showLabel = false, value, onChoose, options }: {
  label: string
  showLabel?: boolean
  value: Value
  onChoose: (value: Value) => void
  options: readonly { value: Value; label: string }[]
}) {
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
    if (!delta || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
    event.preventDefault()
    const next = options[options.findIndex((option) => option.value === value) + delta]
    if (!next) return
    event.currentTarget.querySelector<HTMLElement>(`[data-order="${next.value}"]`)?.focus()
    onChoose(next.value)
  }

  return (
    <div role="radiogroup" aria-label={label} onKeyDown={onKeyDown} className="flex min-h-11 max-w-full items-center gap-1 overflow-x-auto [scrollbar-width:none]">
      {showLabel ? <span className="eyebrow mr-1 shrink-0">{label}</span> : null}
      {options.map((option) => {
        const selected = option.value === value
        return (
          <button key={option.value} type="button" role="radio" aria-checked={selected} data-order={option.value}
            data-stop={selected ? '' : undefined} tabIndex={selected ? 0 : -1} onClick={() => onChoose(option.value)}
            className={cn('h-7 shrink-0 rounded-md px-2 first:pl-0 text-[12.5px] whitespace-nowrap outline-offset-0', selected ? 'font-semibold text-sun-fg' : 'text-muted-foreground hover:text-foreground')}>
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
