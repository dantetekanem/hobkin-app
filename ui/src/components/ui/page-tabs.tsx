import { motion } from 'motion/react'
import type { KeyboardEvent, ReactNode } from 'react'
import { spring, tween } from '@/lib/motion.ts'

export interface PageTab<Value extends string> {
  value: Value
  label: string
  /** Beside the label: how many it holds, or what runs in it. */
  extra?: ReactNode
}

export type PageTabsProps<Value extends string> = { id: string; label: string; appearance?: 'pill' | 'underline'; tabs: readonly PageTab<Value>[]; value: Value; onChoose: (value: Value) => void }

/**
 * A screen's own pages, as tabs under its heading (Work, GitHub). The chosen tab is the row's stop in the walk, and
 * Left and Right, Home and End choose another, the keyboard going with it. Each tab is `<id>-tab-<value>` and controls
 * `<id>-panel-<value>`. The pill under the chosen one travels to the next, and under Still it simply moves.
 */
export function PageTabStrip<Value extends string>({ id, label, tabs, value, onChoose, still, appearance = 'pill' }: PageTabsProps<Value> & { still: boolean }) {

  const underline = appearance === 'underline'
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, at: number) => {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey || event.nativeEvent.isComposing) return
    const last = tabs.length - 1
    const keys: Record<string, number> = { ArrowLeft: Math.max(0, at - 1), ArrowRight: Math.min(last, at + 1), Home: 0, End: last }
    const next = keys[event.key]
    if (next === undefined) return
    event.preventDefault()
    const tab = tabs[next]!
    if (tab.value !== value) onChoose(tab.value)
    event.currentTarget.parentElement?.querySelector<HTMLElement>(`[id="${id}-tab-${tab.value}"]`)?.focus({ preventScroll: true })
  }

  return (
    <div role="tablist" aria-label={label} className={underline ? "flex flex-wrap items-center border-b border-border" : "flex w-fit max-w-full flex-wrap items-center gap-1 rounded-full bg-tone-1 p-1"}>
      {tabs.map((tab, at) => {
        const selected = tab.value === value
        return (
          <button
            key={tab.value}
            id={`${id}-tab-${tab.value}`}
            type="button"
            role="tab"
            aria-selected={selected}
            data-ui-drive-tab={id === 'work' && (tab.value === 'work' || tab.value === 'reviews' || tab.value === 'numbers') ? tab.value : undefined}
            aria-controls={`${id}-panel-${tab.value}`}
            tabIndex={selected ? 0 : -1}
            data-stop={selected ? '' : undefined}
            onClick={() => {
              if (!selected) onChoose(tab.value)
            }}
            onKeyDown={(event) => onKeyDown(event, at)}
            className={`relative isolate inline-flex scroll-mt-[124px] items-center gap-2 ${underline ? 'h-11 rounded-md px-(--work-rail) first:pl-0' : 'h-9 rounded-full px-4'} font-heading text-[14px] font-medium whitespace-nowrap text-muted-foreground outline-offset-2 transition-colors duration-[160ms] ease-[ease] hover:text-foreground aria-selected:text-foreground`}
          >
            {selected ? <motion.span layoutId={still ? undefined : `${id}-tab`} className={underline ? `absolute right-(--work-rail) bottom-0 h-0.5 rounded-full bg-foreground ${at === 0 ? '-left-(--work-rail)' : 'left-(--work-rail)'}` : "absolute inset-0 -z-10 rounded-full bg-background shadow-panel"} transition={still ? tween.fade : spring.follow} /> : null}
            {tab.label}
            {tab.extra}
          </button>
        )
      })}
    </div>
  )
}
