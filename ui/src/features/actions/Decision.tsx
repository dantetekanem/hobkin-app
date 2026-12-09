import { ArrowLeft, ArrowUpRight, ExternalLink, MessagesSquare, Waypoints, X } from 'lucide-react'
import { AnimatePresence, motion, type Variants } from 'motion/react'
import { useEffect, useLayoutEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { useStops } from '@/app/stops.ts'
import { Button } from '@/components/ui/button.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { ChoiceText, PickMark } from '@/features/questions/CardParts.tsx'
import type { Answer } from '@/features/questions/queue.ts'
import { decisionBrief, decisionFacts } from './brief.ts'
import { itemContext } from './context.ts'
import { Created, ItemContext } from './ItemContext.tsx'
import { cn } from '@/lib/utils.ts'
import { canDismiss, dismissesKey } from './dismiss.ts'
import { discussesKey } from './discuss.ts'
import { answersOf, type WaitingRow } from './items.ts'
import { KIND } from './kinds.ts'
import { TestLocally } from './TestLocally.tsx'
import { bindActionCard } from './drive-binding.ts'
import { SCREEN_PANES } from '@/app/screen-layout.ts'

interface OpenItemProps {
  rows: readonly WaitingRow[]
  row: WaitingRow
  sample: boolean
  now: number
  /** Reports' slide (`slideVariants`), and which way the layer and the card last slid. */
  slides: Variants
  aside: number
  step: number
  onSwitch: (row: WaitingRow) => void
  onClose: () => void
  onAnswer: (row: WaitingRow, given: Answer) => void
  onReview: (row: WaitingRow) => void
  /** Read here though it is handled elsewhere, because work mode is off. Where it is handled is then a button of its own. */
  reads?: boolean
  /** Opens it where it is handled. */
  onOpenElsewhere?: (row: WaitingRow) => void
  /** Puts the item on the next message to hobkin, to talk it over. It answers nothing. */
  onDiscuss: (row: WaitingRow) => void
  /** Dismisses the item with hobkin's own dismissal. It answers nothing. */
  onDismiss: (row: WaitingRow) => void
}

/**
 * An open item, laid out as Reports is: its decision card on the left, everything waiting on the right. Another item
 * from that list slides its card in from the side it lies on. Up and Down walk the controls, Enter presses, Escape
 * goes back to the list.
 */
export function OpenItem({ rows, row, sample, now, slides, aside, step, onSwitch, onClose, onAnswer, onReview, reads = false, onOpenElsewhere, onDiscuss, onDismiss }: OpenItemProps) {
  const root = useRef<HTMLDivElement | null>(null)
  useStops(root)

  const keys = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || !(event.target instanceof HTMLElement)) return
    // The item that has the keyboard: the open one, or one in the list beside it. Typed in the answer field, a key is text.
    const listed = event.target.closest<HTMLElement>('[data-side-row]')?.dataset.sideRow
    const focused = rows.find((each) => each.id === listed) ?? row
    const typing = event.target instanceof HTMLInputElement

    if (event.key === 'Escape') onClose()
    // Pressed here rather than left to the browser, so a key that comes from hobkin's commands presses it the same way.
    else if (event.key === 'Enter' && event.target instanceof HTMLButtonElement) event.target.click()
    // As r replies to a report: the item goes with the next message.
    else if (discussesKey({ key: event.key, shift: event.shiftKey }, typing)) onDiscuss(focused)
    // As Backspace deletes a report: the item is dismissed.
    else if (dismissesKey(event.key, typing)) onDismiss(focused)
    else return
    event.preventDefault()
  }

  return (
    <motion.div
      ref={root}
      custom={aside}
      variants={slides}
      initial="enter"
      animate="center"
      exit="exit"
      onKeyDown={keys}
      className={`absolute inset-0 ${SCREEN_PANES}`}
    >
      <div className="relative min-h-0 overflow-hidden rounded-[28px]">
        <AnimatePresence initial={false} custom={step}>
          <motion.div key={row.id} custom={step} variants={slides} initial="enter" animate="center" exit="exit" className="absolute inset-0">
            <Card row={row} sample={sample} now={now} onClose={onClose} onAnswer={onAnswer} onReview={onReview} reads={reads} onOpenElsewhere={onOpenElsewhere} onDiscuss={onDiscuss} onDismiss={onDismiss} />
          </motion.div>
        </AnimatePresence>
      </div>
      <ul aria-label="Action items" className="scroll-quiet flex min-h-0 flex-col overflow-y-auto overscroll-contain px-1 pt-2 pb-6 @max-[800px]:hidden">
        {rows.map((each) => {
          const open = each.id === row.id
          const Icon = KIND[each.kind].icon
          const context = itemContext(each.item?.workContext, each.item?.answerTo?.slug, each.links)
          return (
            <li key={each.id}>
              <button
                type="button"
                data-stop=""
                data-side-row={each.id}
                aria-current={open ? 'true' : undefined}
                onClick={() => onSwitch(each)}
                className="group relative isolate flex w-full cursor-default items-start gap-3 rounded-2xl px-3 py-2.5 text-left outline-offset-[-2px]"
              >
                {/* The open item's row wears the card's own color, as the open report's row does in Reports. */}
                <span
                  aria-hidden="true"
                  className={cn(
                    'absolute inset-0 -z-10 rounded-2xl transition-opacity duration-[160ms] ease-[ease]',
                    open ? 'bg-background opacity-100' : 'bg-surface-2 opacity-0 group-hover:opacity-60 group-focus-visible:opacity-100',
                  )}
                />
                <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  <span className="block line-clamp-2 font-heading text-[14px] leading-snug font-medium tracking-[-0.01em]">{decisionBrief(each).call}</span>
                  {each.pick ? <span title={each.pick} className="block truncate text-[12px] text-sun-fg">hobkin's pick: {each.pick}</span> : null}
                  <span className="block truncate text-[12px] text-muted-foreground">{context?.project ?? each.from}</span>
                  {context?.change ? <span className="block truncate text-[12px] text-muted-foreground" title={context.change.label}>{context.change.label}</span> : null}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
    </motion.div>
  )
}

const flat = (text: string) => text.replace(/\s+/g, ' ').trim()

/**
 * One item as a whole decision: the call, what changed and what happens if nobody answers, then its answers in words,
 * hobkin's pick marked with its reason, and the user's own words where hobkin takes them. The original context follows.
 * A number answers at once. Discuss, first among its buttons, talks it over with hobkin, and Dismiss after it takes the item
 * away unanswered. Neither answers anything.
 */
function Card({ row, sample, now, onClose, onAnswer, onReview, reads, onOpenElsewhere, onDiscuss, onDismiss }: Pick<OpenItemProps, 'row' | 'sample' | 'now' | 'onClose' | 'onAnswer' | 'onReview' | 'reads' | 'onOpenElsewhere' | 'onDiscuss' | 'onDismiss'>) {
  const driveCard=useRef<HTMLDivElement | null>(null)
  useLayoutEffect(()=>driveCard.current?bindActionCard(driveCard.current,{row,discuss:()=>onDiscuss(row)}):undefined,[row,onDiscuss])
  const back = useRef<HTMLButtonElement | null>(null)
  const titleId = useId()
  const [words, setWords] = useState('')
  const { choices, words: takesWords } = answersOf(row, sample)
  const { label, icon: Icon } = KIND[row.kind]
  const context = itemContext(row.item?.workContext, row.item?.answerTo?.slug, row.links)
  const whole = (row.item?.question ?? row.question.question).trim()
  const { call, reason: why, risk } = decisionBrief(row)
  // The projected title may only be the call within a longer question. Keep the original words and TL;DR.
  const summary = (row.item?.tldr ?? row.question.tldr ?? '').trim()
  const showWhole = whole !== '' && flat(whole) !== flat(call)
  const showSummary = summary !== '' && flat(summary) !== flat(whole) && flat(summary) !== flat(call)
  // “Do these two” and “Start these” need their actual work list in sight before any answer buttons.
  const listBeforeChoices = showWhole && (row.item?.answerTo?.kind === 'pair' || row.kind === 'pickup')
  const pick = row.question.recommended
  const facts = decisionFacts(row, now, 'detail')
  if (risk) facts.unshift(`Risk: ${risk}`)
  const dismisses = canDismiss(row)

  // Opening hands the keyboard to the card, so its keys work at once.
  useEffect(() => {
    const frame = requestAnimationFrame(() => back.current?.focus({ preventScroll: true }))
    return () => cancelAnimationFrame(frame)
  }, [])

  const byNumber = (event: KeyboardEvent<HTMLDivElement>) => {
    const digit = /^[1-9]$/.test(event.key) && !(event.target instanceof HTMLInputElement) ? Number(event.key) : 0
    if (!digit || digit > choices.length) return
    event.preventDefault()
    onAnswer(row, { value: choices[digit - 1]!.value })
  }

  return (
    <div ref={driveCard} data-action-drive-card={row.id} role="region" aria-labelledby={titleId} onKeyDown={byNumber} className="absolute inset-0 overflow-hidden rounded-[28px] bg-background">
      <div className="scroll-quiet h-full overflow-y-auto overscroll-contain px-8 pt-4 pb-10">
        <article className="mx-auto flex max-w-[660px] flex-col gap-4">
          <div>
            <Button ref={back} variant="ghost" size="sm" data-stop="" onClick={onClose} className="-ml-1.5">
              <ArrowLeft aria-hidden="true" />
              Action items
            </Button>
          </div>
          <header>
            <p className="eyebrow flex items-center gap-1.5">
              <Icon className="size-3 shrink-0" aria-hidden="true" />
              {row.from.toLowerCase().startsWith(label.toLowerCase()) ? row.from : `${label} · ${row.from}`}
            </p>
            <h2 id={titleId} className="mt-2 font-heading text-[24px] leading-[1.2] font-semibold tracking-[-0.022em] text-balance">{call}</h2>
            <ItemContext row={row} />
          </header>
          {showSummary && row.item ? <p className="text-[14px] leading-snug text-muted-foreground">{summary}</p> : null}
          {listBeforeChoices ? <p className="text-[14px] leading-relaxed whitespace-pre-line">{whole}</p> : null}
          {row.changed ? (
            <p className="flex items-baseline gap-2 text-[14px]">
              <span className="eyebrow shrink-0">Changed</span>
              <span>{row.changed}</span>
            </p>
          ) : null}
          {why && !choices.some((choice) => choice.value === pick) ? (
            <p className="flex items-baseline gap-2 text-[14px]">
              <span className="eyebrow shrink-0">Why you</span>
              <span className="text-muted-foreground">{why}</span>
            </p>
          ) : null}

          {facts.length ? <p className="text-[13px] leading-snug">{facts.join(' · ')}</p> : null}
          <TestLocally answerTo={row.item?.answerTo} />
          {choices.length ? (
            <div role="group" aria-label="Answers" className="flex flex-col gap-1.5">
              {choices.map((choice, index) => (
                <button
                  key={choice.value}
                  type="button"
                  data-stop=""
                  onClick={() => onAnswer(row, { value: choice.value })}
                  className="group flex cursor-default items-start gap-3 rounded-2xl bg-tone-1 px-3.5 py-3 text-left outline-none transition-colors duration-[120ms] ease-[ease] hover:bg-surface-2 focus-visible:bg-surface-2"
                >
                  <Kbd className="mt-0.5 shrink-0 group-focus-visible:bg-primary group-focus-visible:text-primary-foreground">{index + 1}</Kbd>
                  <span className="min-w-0 flex-1">
                    <ChoiceText choice={choice} question={row.question} className="line-clamp-none text-[15px] leading-snug font-medium break-words" />
                    {choice.value === pick && why ? <span className="mt-0.5 block text-[13px] leading-snug text-muted-foreground">{why}</span> : null}
                  </span>
                  {choice.value === pick ? <PickMark sure={row.question.sure} className="mt-1" /> : null}
                </button>
              ))}
            </div>
          ) : null}
          {takesWords ? (
            <input
              data-stop=""
              value={words}
              onChange={(event) => setWords(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' || !words.trim()) return
                event.preventDefault()
                onAnswer(row, { typed: words.trim() })
              }}
              placeholder="Or type your own answer"
              aria-label="Type your own answer"
              className="h-11 rounded-full border-[1.5px] border-input bg-card px-4 text-[15px] outline-none transition-colors duration-[160ms] ease-[ease] placeholder:text-muted-foreground focus:border-ring"
            />
          ) : null}
          {/* Every item can be talked over with hobkin, whether or not it has anything to answer here. */}
          <p className="flex flex-wrap items-center gap-x-3 gap-y-2">
            <Button variant="outline" size="sm" data-stop="" data-chat-context-kind="item" data-chat-context-id={row.id} onClick={() => onDiscuss(row)}>
              <MessagesSquare aria-hidden="true" />
              Discuss
              <Kbd>r</Kbd>
            </Button>
            {dismisses ? (
              <Button variant="ghost" size="sm" data-stop="" onClick={() => onDismiss(row)}>
                <X aria-hidden="true" />
                Dismiss
                <Kbd>⌫</Kbd>
              </Button>
            ) : null}
            {row.branch ? (
              <Button variant="outline" size="sm" data-stop="" data-action-drive-review="" onClick={() => onReview(row)}>
                <Waypoints aria-hidden="true" />
                Review
              </Button>
            ) : null}
            {reads && row.opens ? (
              // Work mode is off, so Work would do nothing with it, but it can still be opened there.
              <Button variant="ghost" size="sm" data-stop="" onClick={() => onOpenElsewhere?.(row)}>
                Opens in Work
                <ArrowUpRight aria-hidden="true" />
              </Button>
            ) : null}
            {row.links.filter((link) => link.url !== context?.change?.url).map((link) => (
              <a key={link.url} href={link.url} data-action-drive-link="" data-ui-native-address="" target="_blank" rel="noopener noreferrer" data-stop="" className="inline-flex items-center gap-1 rounded-sm text-[13px] underline decoration-border-strong underline-offset-[3px] hover:decoration-foreground">
                {link.label}
                <ExternalLink className="size-3" aria-hidden="true" />
              </a>
            ))}
          </p>

          {(showWhole && !listBeforeChoices) || (showSummary && !row.item) ? (
            <section className="flex flex-col gap-2 border-t border-border pt-4" aria-label="Decision context">
              <h3 className="eyebrow">Context</h3>
              {showWhole && !listBeforeChoices ? <p className="text-[15px] leading-relaxed whitespace-pre-line">{whole}</p> : null}
              {showSummary && !row.item ? <p className="text-[14px] leading-relaxed whitespace-pre-line text-muted-foreground">{summary}</p> : null}
            </section>
          ) : null}
          <Created row={row} now={now} />
          {sample && !row.answers ? <p className="text-[11px] text-muted-foreground">Sample: an answer stays in this window.</p> : null}
        </article>
      </div>
    </div>
  )
}
