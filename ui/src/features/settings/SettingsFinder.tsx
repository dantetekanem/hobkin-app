import { Search, X } from 'lucide-react'
import type { RefObject } from 'react'
import { Kbd } from '@/components/ui/kbd.tsx'
import { cn } from '@/lib/utils.ts'

interface SettingsFinderProps {
  inputRef: RefObject<HTMLInputElement | null>
  query: string
  totalMatchedBlocks: number
  totalMatchedCategories: number
  onQueryChange: (value: string) => void
  onClear: () => void
  onJumpToFirstMatch: () => void
}

/**
 * Sticky Settings Finder bar: filters organized blocks live without unmounting async sections,
 * supports ⌘F / `/`, clears on Escape without closing Settings, and jumps straight to the first match on Enter/Down.
 */
export function SettingsFinder({
  inputRef,
  query,
  totalMatchedBlocks,
  totalMatchedCategories,
  onQueryChange,
  onClear,
  onJumpToFirstMatch,
}: SettingsFinderProps) {
  const active = query.trim().length > 0
  const countText =
    totalMatchedBlocks === 0
      ? 'No matching settings'
      : `${totalMatchedBlocks} ${totalMatchedBlocks === 1 ? 'block' : 'blocks'} in ${totalMatchedCategories} ${totalMatchedCategories === 1 ? 'topic' : 'topics'}`

  return (
    <div className="flex flex-wrap items-center gap-3">
      <div
        className={cn(
          'relative flex h-10 min-w-[240px] flex-1 items-center gap-2.5 rounded-full border border-input bg-background px-3.5 transition-colors',
          'focus-within:border-ring focus-within:ring-2 focus-within:ring-ring/20',
        )}
      >
        <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <input
          ref={inputRef}
          type="search"
          role="searchbox"
          data-settings-finder=""
          aria-label="Find a setting"
          aria-controls="settings-content"
          placeholder="Find a setting (theme, models, mic, backup, shortcuts…)"
          value={query}
          onChange={(event) => onQueryChange(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape' && query.length > 0) {
              event.preventDefault()
              event.stopPropagation()
              onClear()
              return
            }
            if ((event.key === 'Enter' || event.key === 'ArrowDown') && totalMatchedBlocks > 0) {
              event.preventDefault()
              event.stopPropagation()
              onJumpToFirstMatch()
            }
          }}
          className="min-w-0 flex-1 bg-transparent text-[13.5px] text-foreground placeholder:text-muted-foreground/75 outline-none [&::-webkit-search-cancel-button]:hidden"
        />
        {active ? (
          <div className="flex shrink-0 items-center gap-2">
            <span className="text-[12px] tabular-nums text-muted-foreground @max-[560px]:hidden">{countText}</span>
            <button
              type="button"
              aria-label="Clear settings search"
              onClick={() => {
                onClear()
                inputRef.current?.focus({ preventScroll: true })
              }}
              className="grid size-6 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-tone-1 hover:text-foreground"
            >
              <X className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        ) : (
          <div className="flex shrink-0 items-center gap-1 text-muted-foreground @max-[560px]:hidden" aria-hidden="true">
            <Kbd>⌘F</Kbd>
            <Kbd>/</Kbd>
          </div>
        )}
      </div>
      <span className="sr-only" role="status" aria-live="polite">
        {active ? countText : ''}
      </span>
    </div>
  )
}
