import type { Variants } from 'motion/react'
import { useEffect, type ReactNode, type RefObject } from 'react'
import { stagger, staggerDelay } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { stopsIn } from './key-stops.ts'

/** The page's own pieces land one after another, once the page has arrived. */
export const pieces: Variants = {
  enter: {},
  center: { transition: { staggerChildren: stagger, delayChildren: staggerDelay } },
}

export const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/**
 * When the frame hands the keyboard to the page, it lands on the first control. The page may still be reading when
 * the keyboard arrives: then it lands as the controls are drawn.
 */
export function useLanding(root: RefObject<HTMLDivElement | null>, scroller: RefObject<HTMLDivElement | null>): void {
  useEffect(() => {
    const screen = root.current?.closest<HTMLElement>('[data-canvas-screen]')
    if (!screen) return
    const land = () => {
      const first = scroller.current ? stopsIn(scroller.current)[0] : undefined
      first?.focus({ preventScroll: true })
    }
    if (document.activeElement === screen) land()
    const onFocus = (event: FocusEvent) => {
      if (event.target === screen) land()
    }
    screen.addEventListener('focus', onFocus)
    return () => screen.removeEventListener('focus', onFocus)
  }, [root, scroller])
}

/** The page's heading, as each kind of integration has one. */
export function PageHeading({ title, line }: { title: string; line: ReactNode }) {
  return (
    <header>
      <h2 className="font-heading text-[26px] leading-tight font-semibold tracking-[-0.025em]">{title}</h2>
      <p className="mt-1 max-w-[72ch] text-[13px] text-muted-foreground">{line}</p>
    </header>
  )
}

/** What did not go as asked, and what Pi could not read, each in its own words. */
export function Notices({ items }: { items: readonly string[] }) {
  if (items.length === 0) return null
  return (
    <ul className="flex flex-col gap-1.5">
      {items.map((text) => (
        <li key={text} className="rounded-2xl bg-warn/15 px-4 py-2.5 text-[13px] break-words text-warn-fg">
          {text}
        </li>
      ))}
    </ul>
  )
}

/** Says a part has nothing, in the place its tiles would be. */
export function Empty({ children, className }: { children: ReactNode; className?: string }) {
  return <p className={cn('col-span-full rounded-[22px] border border-dashed border-border-strong/40 px-4 py-5 text-[13px] text-muted-foreground', className)}>{children}</p>
}
