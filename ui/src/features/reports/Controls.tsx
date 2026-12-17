import { CheckCheck, Search, X } from 'lucide-react'
import { motion } from 'motion/react'
import type { RefObject } from 'react'
import { categoryLabel } from '#shared/reports/categories.ts'
import { Kbd } from '@/components/ui/kbd.tsx'
import { spring } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import type { KindFilter } from './inbox.ts'

export const KINDS: readonly { value: KindFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'scheduled', label: 'Scheduled' },
  { value: 'done', label: 'Work done' },
]

/**
 * hobkin's three filters, as one row of choices. The chosen one is the walk's stop, and Left and Right change it
 * (the screen's keys do that, so this only draws and takes clicks).
 */
export function KindChoice({ kind, counts, onChoose }: { kind: KindFilter; counts: Record<KindFilter, number>; onChoose: (kind: KindFilter) => void }) {
  return (
    <div role="radiogroup" aria-label="Which reports" data-kind-filter="" className="flex w-fit max-w-full rounded-full bg-tone-1 p-0.5">
      {KINDS.map((option) => {
        const selected = option.value === kind
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            data-kind={option.value}
            data-ui-drive-control={`reports-kind-${option.value}`}
            data-stop={selected ? '' : undefined}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChoose(option.value)}
            className={cn(
              'relative flex h-8 items-center gap-1.5 rounded-full px-3 font-heading text-[13px] font-medium whitespace-nowrap outline-offset-0',
              'transition-colors duration-[160ms] ease-[ease]',
              selected ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {selected ? <motion.span layoutId="reports-kind" className="absolute inset-0 rounded-full bg-surface-2" transition={spring.pill} /> : null}
            <span className="relative">{option.label}</span>
            <span className="relative text-[11px] text-muted-foreground tabular-nums">{counts[option.value]}</span>
          </button>
        )
      })}
    </div>
  )
}

/** Narrows the list to titles that hold the text. `/` puts the keyboard here from anywhere on the screen. */
export function TitleFilter({ value, onChange, field }: { value: string; onChange: (value: string) => void; field: RefObject<HTMLInputElement | null> }) {
  return (
    <label className="flex h-9 min-w-0 items-center gap-2 rounded-full border-[1.5px] border-input bg-background pr-1.5 pl-3 transition-colors duration-[160ms] ease-[ease] focus-within:border-ring">
      <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <input
        ref={field}
        data-stop=""
        data-title-filter=""
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Filter by title"
        aria-label="Filter reports by title"
        spellCheck={false}
        autoComplete="off"
        className="h-full min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
      />
      {value ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label="Clear the filter"
          onClick={() => {
            onChange('')
            field.current?.focus()
          }}
          className="grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2 hover:text-foreground"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      ) : (
        <Kbd className="mr-1 shrink-0">/</Kbd>
      )}
    </label>
  )
}

/** Category filter pills across routine & report categories. Only shown when more than one category exists. */
export function CategoryChoice({
  category,
  options,
  onChoose,
}: {
  category: string | null
  options: readonly { value: string; count: number }[]
  onChoose: (category: string | null) => void
}) {
  if (options.length <= 1 && !category) return null
  return (
    <div role="radiogroup" aria-label="Filter reports by category" data-category-filter="" className="scroll-quiet flex max-w-full flex-wrap items-center gap-1">
      <button
        type="button"
        role="radio"
        aria-checked={category === null}
        data-stop={category === null ? '' : undefined}
        onClick={() => onChoose(null)}
        className={cn(
          'flex h-7 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium whitespace-nowrap transition-colors duration-[160ms] ease-[ease]',
          category === null ? 'bg-surface-2 text-foreground' : 'bg-tone-1 text-muted-foreground hover:text-foreground',
        )}
      >
        All categories
      </button>
      {options.map((option) => {
        const selected = option.value === category
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            data-category={option.value}
            data-stop={selected ? '' : undefined}
            onClick={() => onChoose(selected ? null : option.value)}
            className={cn(
              'flex h-7 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium whitespace-nowrap transition-colors duration-[160ms] ease-[ease]',
              selected ? 'bg-surface-2 text-foreground' : 'bg-tone-1 text-muted-foreground hover:text-foreground',
            )}
          >
            <span>{categoryLabel(option.value)}</span>
            <span className="text-[11px] text-muted-foreground tabular-nums">{option.count}</span>
          </button>
        )
      })}
    </div>
  )
}

/** Shown when Reports is narrowed to a single routine (e.g. from Routines › See reports). */
export function RoutineFilterBadge({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <div className="flex items-center justify-between gap-2 rounded-2xl bg-surface-2 px-3 py-1.5 text-[12.5px]">
      <span className="truncate text-muted-foreground">
        Routine: <strong className="font-medium text-foreground">{label}</strong>
      </span>
      <button
        type="button"
        data-stop=""
        onClick={onClear}
        aria-label="Show reports from all routines"
        className="flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-tone-1 hover:text-foreground"
      >
        Clear
        <X className="size-3" aria-hidden="true" />
      </button>
    </div>
  )
}

/** Clears every unread mark in the inbox when at least one report is unread. */
export function MarkAllRead({
  unread,
  busy = false,
  disabled = false,
  onMarkAll,
}: {
  unread: number
  busy?: boolean
  disabled?: boolean
  onMarkAll: () => void
}) {
  if (unread <= 0) return null
  return (
    <div className="flex items-center justify-between gap-2 px-1">
      <span className="text-[12px] text-muted-foreground tabular-nums">
        {unread === 1 ? '1 unread' : `${unread} unread`}
      </span>
      <button
        type="button"
        data-stop=""
        data-mark-all-read=""
        disabled={busy || disabled}
        onClick={onMarkAll}
        className={cn(
          'flex h-7 items-center gap-1.5 rounded-full bg-tone-1 px-2.5 text-[12px] font-medium whitespace-nowrap text-muted-foreground',
          'transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2 hover:text-foreground',
          'disabled:pointer-events-none disabled:opacity-50',
        )}
      >
        <CheckCheck className="size-3.5 shrink-0" aria-hidden="true" />
        <span>{busy ? 'Marking…' : 'Mark all as read'}</span>
      </button>
    </div>
  )
}
