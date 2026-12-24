import { Menu } from '@base-ui/react/menu'
import { Check, CheckCheck, ChevronDown, Search, X } from 'lucide-react'
import { motion } from 'motion/react'
import type { RefObject } from 'react'
import { categoryLabel } from '#shared/reports/categories.ts'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuTrigger } from '@/components/ui/dropdown-menu.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { spring } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import type { KindFilter } from './inbox.ts'

const numbers = new Intl.NumberFormat('en-US')

/**
 * Every report, or only what is unread, with how many that is. The chosen one is the walk's stop, and Left and Right
 * change it (the screen's keys do that, so this only draws and takes clicks).
 */
export function ReadChoice({ unreadOnly, unread, onChoose }: { unreadOnly: boolean; unread: number; onChoose: (unreadOnly: boolean) => void }) {
  return (
    <div role="radiogroup" aria-label="All or unread reports" data-read-filter="" className="flex w-fit rounded-full bg-tone-1 p-[3px]">
      {(['all', 'unread'] as const).map((value) => {
        const selected = unreadOnly === (value === 'unread')
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={selected}
            data-show={value}
            data-ui-drive-control={`reports-show-${value}`}
            data-stop={selected ? '' : undefined}
            tabIndex={selected ? 0 : -1}
            onClick={() => onChoose(value === 'unread')}
            className={cn(
              'relative flex h-[30px] items-center gap-[7px] rounded-full px-[15px] font-heading text-[13.5px] font-medium whitespace-nowrap outline-offset-0',
              'transition-colors duration-[160ms] ease-[ease]',
              selected ? 'text-foreground' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {selected ? <motion.span layoutId="reports-show" className="absolute inset-0 rounded-full bg-surface-2" transition={spring.pill} /> : null}
            <span className="relative">{value === 'all' ? 'All' : 'Unread'}</span>
            {value === 'unread' && unread > 0 ? (
              <span className="relative grid h-[19px] min-w-[19px] place-items-center rounded-full bg-primary px-[5px] text-[11.5px] leading-none font-semibold text-primary-foreground tabular-nums">
                {numbers.format(unread)}
              </span>
            ) : null}
          </button>
        )
      })}
    </div>
  )
}

/** Marks what the list shows as read, while any of it is unread. */
export function MarkAllRead({ unread, busy = false, disabled = false, onMarkAll }: { unread: number; busy?: boolean; disabled?: boolean; onMarkAll: () => void }) {
  if (unread <= 0) return null
  return (
    <button
      type="button"
      data-stop=""
      data-mark-all-read=""
      disabled={busy || disabled}
      onClick={onMarkAll}
      className={cn(
        'flex h-[30px] shrink-0 items-center gap-1.5 rounded-full px-2 text-[12.5px] font-medium whitespace-nowrap text-muted-foreground',
        'transition-colors duration-[160ms] ease-[ease] hover:text-foreground disabled:pointer-events-none disabled:opacity-50',
      )}
    >
      <CheckCheck className="size-3.5 shrink-0" aria-hidden="true" />
      {busy ? 'Marking…' : 'Mark all read'}
    </button>
  )
}

interface Choice<Value extends string> {
  value: Value
  label: string
  count?: number
}

/** A filter kept in a menu: its pill says only what is chosen, and the counts wait inside. */
function FilterMenu<Value extends string>({ says, mark, value, options, narrowed, onChoose }: {
  /** What it chooses, for a screen reader. */
  says: string
  mark: 'kind' | 'category'
  value: Value
  options: readonly Choice<Value>[]
  /** It narrows the list now, so its pill stands out. */
  narrowed: boolean
  onChoose: (value: Value) => void
}) {
  const chosen = options.find((option) => option.value === value)?.label
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        data-stop=""
        data-report-menu={mark}
        aria-label={`${says}: ${chosen}`}
        // Up and Down walk the screen's controls (`app/stops.ts`), so only Enter and Space open the menu.
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') event.preventBaseUIHandler()
        }}
        className={cn(
          'flex h-[34px] max-w-full min-w-0 cursor-default items-center gap-[7px] rounded-full pr-[11px] pl-3.5 text-[13px] font-medium whitespace-nowrap',
          'transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2 data-popup-open:ring-[1.5px] data-popup-open:ring-sun-fg data-popup-open:ring-inset',
          narrowed ? 'bg-surface-2' : 'bg-tone-1',
        )}
      >
        <span className="truncate">{chosen}</span>
        <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent sideOffset={6} className="w-[216px] rounded-[14px] bg-[var(--hb-surface-2)] p-[5px] shadow-float ring-0">
        <DropdownMenuRadioGroup value={value} onValueChange={(next: Value) => onChoose(next)}>
          {options.map((option) => (
            <Menu.RadioItem
              key={option.value}
              value={option.value}
              label={option.label}
              closeOnClick
              className="flex h-[33px] cursor-default items-center gap-[9px] rounded-[10px] px-2.5 text-[13.5px] font-medium outline-none select-none data-checked:bg-foreground/5 data-highlighted:bg-foreground/10"
            >
              <span className="grid size-3.5 shrink-0 place-items-center text-sun-fg">
                <Menu.RadioItemIndicator className="contents">
                  <Check className="size-3.5" aria-hidden="true" />
                </Menu.RadioItemIndicator>
              </span>
              <span className="min-w-0 flex-1 truncate">{option.label}</span>
              {option.count === undefined ? null : <span className="text-[12px] font-normal text-muted-foreground tabular-nums">{numbers.format(option.count)}</span>}
            </Menu.RadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

const KINDS: readonly Choice<KindFilter>[] = [
  { value: 'all', label: 'Everything' },
  { value: 'scheduled', label: 'Routines' },
  { value: 'done', label: 'Work' },
  { value: 'catch-up', label: 'Catch-ups' },
]

export function KindChoice({ kind, counts, onChoose }: { kind: KindFilter; counts: Record<KindFilter, number>; onChoose: (kind: KindFilter) => void }) {
  return <FilterMenu says="Type" mark="kind" value={kind} options={KINDS.map((option) => ({ ...option, count: counts[option.value] }))} narrowed={kind !== 'all'} onChoose={onChoose} />
}

/** No category has an empty slug, so it can stand for all of them. */
const EVERY = ''

/** Narrows routines to one category. With a single category there is nothing to choose. */
export function CategoryChoice({ category, options, onChoose }: {
  category: string | null
  options: readonly { value: string; count: number }[]
  onChoose: (category: string | null) => void
}) {
  if (options.length <= 1 && !category) return null
  return (
    <FilterMenu
      says="Category"
      mark="category"
      value={category ?? EVERY}
      options={[{ value: EVERY, label: 'All categories' }, ...options.map(({ value, count }) => ({ value, label: categoryLabel(value), count }))]}
      narrowed={category !== null}
      onChoose={(next) => onChoose(next || null)}
    />
  )
}

/** Finds reports by their title or what they found. `/` puts the keyboard here from anywhere on the screen. */
export function TitleFilter({ value, onChange, field }: { value: string; onChange: (value: string) => void; field: RefObject<HTMLInputElement | null> }) {
  return (
    <label className="flex h-[34px] min-w-[110px] flex-1 items-center gap-2 rounded-full border-[1.5px] border-border pr-1.5 pl-3 transition-colors duration-[160ms] ease-[ease] focus-within:border-ring">
      <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <input
        ref={field}
        data-stop=""
        data-title-filter=""
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="Search"
        aria-label="Search reports by title or finding"
        spellCheck={false}
        autoComplete="off"
        className="h-full w-0 min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-muted-foreground"
      />
      {value ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label="Clear the search"
          onClick={() => {
            onChange('')
            field.current?.focus()
          }}
          className="grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2 hover:text-foreground"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      ) : (
        <Kbd className="shrink-0">/</Kbd>
      )}
    </label>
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
