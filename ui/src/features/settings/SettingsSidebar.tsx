import {
  AudioLines,
  Bot,
  Cpu,
  FileText,
  FlaskConical,
  MessageSquare,
  Palette,
  Shield,
  Sparkles,
} from 'lucide-react'
import { motion } from 'motion/react'
import { useRef, type KeyboardEvent } from 'react'
import { spring, tween } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import {
  SETTINGS_CATEGORIES,
  blocksInCategory,
  type SettingsBlockId,
  type SettingsCategoryIcon,
  type SettingsCategoryId,
} from './settings-registry.ts'
import type { SettingsSearchResult } from './settings-search.ts'

const ICONS: Record<SettingsCategoryIcon, typeof Palette> = {
  palette: Palette,
  cpu: Cpu,
  bot: Bot,
  sparkles: Sparkles,
  'file-text': FileText,
  'message-square': MessageSquare,
  'audio-lines': AudioLines,
  shield: Shield,
  'flask-conical': FlaskConical,
}

interface SettingsSidebarProps {
  activeCategory: SettingsCategoryId
  search: SettingsSearchResult
  still: boolean
  onSelectCategory: (category: SettingsCategoryId) => void
  onSelectBlock: (category: SettingsCategoryId, label: string, subBlockAnchor?: string) => void
  onFocusContent: (category: SettingsCategoryId) => void
}

/**
 * VS Code–style left category navigation rail with scroll-spy indicator, active category block sub-links,
 * live search match badges, and responsive horizontal pill bar on narrow screens.
 */
export function SettingsSidebar({
  activeCategory,
  search,
  still,
  onSelectCategory,
  onSelectBlock,
  onFocusContent,
}: SettingsSidebarProps) {
  const buttonRefs = useRef<Partial<Record<SettingsCategoryId, HTMLButtonElement | null>>>({})
  const enabledCategories = SETTINGS_CATEGORIES.filter((cat) => !search.active || search.categoryMatchCounts[cat.id] > 0)

  const handleCategoryKeyDown = (event: KeyboardEvent<HTMLButtonElement>, currentId: SettingsCategoryId) => {
    const idx = enabledCategories.findIndex((cat) => cat.id === currentId)
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      event.stopPropagation()
      if (enabledCategories.length === 0) return
      const delta = event.key === 'ArrowDown' ? 1 : -1
      const next = enabledCategories[(idx + delta + enabledCategories.length) % enabledCategories.length]!
      buttonRefs.current[next.id]?.focus()
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      event.stopPropagation()
      const target = event.key === 'Home' ? enabledCategories[0] : enabledCategories.at(-1)
      if (target) buttonRefs.current[target.id]?.focus()
      return
    }
    if (event.key === 'ArrowRight') {
      event.preventDefault()
      event.stopPropagation()
      onFocusContent(currentId)
    }
  }

  return (
    <nav
      aria-label="Settings categories"
      data-settings-sidebar=""
      className={cn(
        'scroll-quiet flex min-h-0 flex-col gap-1 overflow-y-auto pr-1 pb-6',
        '@max-[860px]:flex-row @max-[860px]:items-center @max-[860px]:gap-1.5 @max-[860px]:overflow-x-auto @max-[860px]:overflow-y-hidden @max-[860px]:pb-1',
      )}
    >
      {SETTINGS_CATEGORIES.map((category) => {
        const Icon = ICONS[category.icon]
        const count = search.categoryMatchCounts[category.id]
        const disabled = search.active && count === 0
        const active = !disabled && activeCategory === category.id
        const blocks = blocksInCategory(category.id).filter((block) => !search.active || search.matchedBlockIds.has(block.id))
        const showChildren = !disabled && blocks.length > 0 && (search.active || active)

        return (
          <div key={category.id} className="flex shrink-0 flex-col @max-[860px]:shrink-0">
            <button
              ref={(node) => {
                buttonRefs.current[category.id] = node
              }}
              type="button"
              data-settings-tab={category.id}
              aria-current={active ? 'true' : undefined}
              aria-disabled={disabled ? 'true' : undefined}
              disabled={disabled}
              onClick={() => {
                if (!disabled) onSelectCategory(category.id)
              }}
              onKeyDown={(event) => handleCategoryKeyDown(event, category.id)}
              className={cn(
                'relative flex w-full items-center gap-2.5 rounded-2xl px-3 py-2 text-left text-[13.5px] font-medium whitespace-nowrap transition-colors',
                'outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring',
                '@max-[860px]:w-auto @max-[860px]:rounded-full @max-[860px]:px-3 @max-[860px]:py-1.5 @max-[860px]:text-[12.5px]',
                disabled
                  ? 'cursor-not-allowed text-muted-foreground/45'
                  : active
                    ? 'text-foreground'
                    : 'text-muted-foreground hover:bg-tone-1/70 hover:text-foreground',
              )}
            >
              {active ? (
                <motion.span
                  layoutId={still ? undefined : 'settings-cat-pill'}
                  className="absolute inset-0 rounded-2xl bg-surface-2 @max-[860px]:rounded-full"
                  transition={still ? tween.enter : spring.pill}
                />
              ) : null}
              <Icon className="relative size-4 shrink-0 opacity-80" aria-hidden="true" />
              <span className="relative min-w-0 flex-1 truncate">{category.label}</span>
              {search.active && count > 0 ? (
                <span className="relative rounded-full bg-background/80 px-1.5 py-0.5 text-[11px] font-semibold tabular-nums text-foreground">
                  {count}
                </span>
              ) : null}
            </button>

            {/* Expandable block sub-links on desktop rail (VS Code tree style) */}
            {showChildren ? (
              <ul className="mt-0.5 mb-1.5 ml-4 flex flex-col gap-0.5 border-l border-border/70 pl-2.5 @max-[860px]:hidden">
                {blocks.map((block) => {
                  const matchedSubs = search.matchedSubBlockIds.get(block.id as SettingsBlockId) ?? []
                  return (
                    <li key={block.id} className="flex flex-col">
                      <button
                        type="button"
                        data-settings-subtab={block.id}
                        onClick={() => onSelectBlock(category.id, block.label)}
                        className="rounded-lg px-2 py-1 text-left text-[12px] text-muted-foreground transition-colors hover:bg-tone-1/70 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
                      >
                        {block.label}
                      </button>
                      {matchedSubs.length > 0 && block.subBlocks ? (
                        <ul className="ml-2 flex flex-col gap-0.5 border-l border-border/50 pl-2">
                          {block.subBlocks
                            .filter((sub) => matchedSubs.includes(sub.id))
                            .map((sub) => (
                              <li key={sub.id}>
                                <button
                                  type="button"
                                  onClick={() => onSelectBlock(category.id, block.label, sub.anchor)}
                                  className="rounded-md bg-primary/15 px-1.5 py-0.5 text-left text-[11.5px] font-medium text-foreground transition-colors hover:bg-primary/25"
                                >
                                  {sub.label}
                                </button>
                              </li>
                            ))}
                        </ul>
                      ) : null}
                    </li>
                  )
                })}
              </ul>
            ) : null}
          </div>
        )
      })}
    </nav>
  )
}
