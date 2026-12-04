import type { KeyboardEvent, ReactNode } from 'react'
import { focusNeighbor, stopsIn } from '@/features/integrations/key-stops.ts'
import { isArrowKey } from '@/features/integrations/walk.ts'
export { Empty, messageOf, Notices, PageHeading, pieces, useLanding } from '@/features/integrations/resource-page.tsx'

/**
 * What the Skills and Pi extensions pages share with Integrations, whose layout and keys they follow
 * (039-skills-and-extensions): the headings, a part's header, the notices, and the arrows that walk the controls by
 * where they sit (019-keyboard).
 */

export { stopsIn }

/** An arrow moves the keyboard to the control that sits that way. Left and Right in a text field move its caret instead. */
export function walkWithArrows(event: KeyboardEvent<HTMLElement>, layer: HTMLElement | null | undefined, still: boolean): void {
  const modified = event.metaKey || event.ctrlKey || event.altKey || event.shiftKey
  if (event.defaultPrevented || modified || !layer || !isArrowKey(event.key)) return
  const movesCaret = event.target instanceof HTMLInputElement && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
  if (movesCaret) return

  event.preventDefault()
  focusNeighbor(layer, event.key, still)
}

/** One part of a page: a label, a line that sums it up, and what it holds. */
export function Part({ label, title, line, aside, children }: { label: string; title: string; line: ReactNode; aside?: ReactNode; children?: ReactNode }) {
  return (
    <section aria-label={label} className="flex flex-col gap-4">
      <header className="flex items-end justify-between gap-4 @max-[640px]:flex-col @max-[640px]:items-start">
        <div className="min-w-0">
          <h3 className="eyebrow">{label}</h3>
          <p className="mt-1 font-heading text-[20px] leading-tight font-semibold tracking-[-0.022em]">{title}</p>
          <p className="mt-1 text-[13px] break-words text-muted-foreground">{line}</p>
        </div>
        {aside ? <div className="flex shrink-0 items-center gap-2">{aside}</div> : null}
      </header>
      {children}
    </section>
  )
}

/** "2026-11-13T22:40:00Z" as "10:40 PM", for a line that says when something was read. */
export const timeOf = (at: string) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })

/** Ends a sentence once, even when it ends on a time some languages write as "10:40 p.m.". */
export const sentence = (text: string) => (text.endsWith('.') ? text : `${text}.`)
