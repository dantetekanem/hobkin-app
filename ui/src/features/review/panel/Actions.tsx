import { CircleCheck, CornerDownLeft } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { questionsToDiscuss, type Verdict } from '#shared/review/verdict.ts'
import { Button } from '@/components/ui/button.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { cn } from '@/lib/utils.ts'
import { mergedWords, Submit, type SubmitAsk, type VerdictProps } from './Submit.tsx'

/**
 * The verdict's foot (spec 086), at the bottom of the review panel, or along the code view's bottom line (`layout:
 * 'line'`): two buttons where six were. Submit opens Submit over the review, with this review's choices and everything
 * they say (`Submit.tsx`). Discuss, with how many questions wait, opens the review's agent beside the review, as ⌘D
 * does: it talks to no agent itself, but sends `rv-discuss` from its button, which the review screen hears. Once the
 * change merged, where it landed takes Submit's place (spec 032).
 *
 * S, A and M reach it as `rv-submit` on its section, A and M with their choice, which Submit shows at once. Submit is
 * drawn over the whole review, from here, so it keeps this foot's verdict and floats: the graph never moves for it.
 */
export function Actions({ layout = 'panel', ...props }: VerdictProps & {
  /** In the panel's foot, two buttons side by side; along the code view's bottom line, the same in a row. */
  layout?: 'panel' | 'line'
}) {
  const section = useRef<HTMLElement>(null)
  const [asked, setAsked] = useState<SubmitAsk | null>(null)
  // Where Submit is drawn: over the whole review the foot is in.
  const [over, setOver] = useState<HTMLElement | null>(null)
  const questions = questionsToDiscuss(props.notes).length
  const landing = props.status?.landing ?? null
  const open = (choice: Verdict | null) => {
    setOver(section.current?.closest<HTMLElement>('[data-rv-root]') ?? null)
    setAsked((before) => ({ choice, key: (before?.key ?? 0) + 1 }))
  }
  const openNow = useRef(open)
  openNow.current = open
  useEffect(() => {
    const element = section.current
    if (!element) return
    const hear = (event: Event) => openNow.current((event as CustomEvent<Verdict | null | undefined>).detail ?? null)
    element.addEventListener('rv-submit', hear)
    return () => element.removeEventListener('rv-submit', hear)
  }, [])

  const line = layout === 'line'
  const size = line ? 'h-8 text-[13px]' : 'h-9 text-[14px]'
  return (
    <section ref={section} aria-label="Verdict" data-rv-submit className={cn('flex min-w-0 items-center gap-1.5', !line && 'flex-wrap')}>
      {landing?.state === 'merged' ? (
        <p className={cn('flex min-w-0 items-center gap-2 px-1 font-heading font-semibold', line ? 'text-[13px] whitespace-nowrap' : 'flex-1 text-[14px] leading-snug text-pretty')}>
          <CircleCheck aria-hidden="true" className="size-4 shrink-0 text-ok-fg" />
          <span className="min-w-0">{mergedWords(landing)}</span>
        </p>
      ) : (
        <Button data-stop data-submit={props.verdict ? '' : undefined} aria-keyshortcuts="S" variant="default" className={cn(size, 'justify-between gap-2 rounded-full px-3 font-semibold', !line && 'flex-1')} onClick={() => open(null)}>
          <span className="inline-flex items-center gap-1.5">Review actions <CornerDownLeft aria-hidden="true" className="size-3.5" /></span>
          <Kbd className="bg-primary-foreground/15 text-primary-foreground">S</Kbd>
        </Button>
      )}
      {props.ask ? (
        <Button
          data-stop
          data-discuss
          variant="outline"
          className={cn(size, 'justify-between gap-2 rounded-full px-3 font-semibold')}
          title="Open the review’s agent beside the review, with the questions that wait"
          onClick={(event) => event.currentTarget.dispatchEvent(new CustomEvent('rv-discuss', { bubbles: true }))}
        >
          <span>
            Discuss
            {questions > 0 ? <span className="ml-1.5 tabular-nums">{questions}</span> : null}
          </span>
          <Kbd>⌘D</Kbd>
        </Button>
      ) : null}
      {asked && over ? createPortal(<Submit {...props} asked={asked} onClose={() => setAsked(null)} />, over) : null}
    </section>
  )
}
