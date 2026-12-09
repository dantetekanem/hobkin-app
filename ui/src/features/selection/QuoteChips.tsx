import { AnimatePresence, motion } from 'motion/react'
import { TextQuote, X } from 'lucide-react'
import { holdStill, useStill } from '@/app/still.ts'
import { spring, tween } from '@/lib/motion.ts'
import { dropQuote, quotesOf, useQuotes, type QuoteTarget } from './quotes.ts'

/**
 * The slices waiting to go with the next message from one box (_specs/094-selection-comments), drawn as the report
 * chosen to discuss is: one line each, with Drop.
 */
export function QuoteChips({ target }: { target: QuoteTarget }) {
  const quotes = useQuotes((state) => quotesOf(state, target))
  const still = useStill()
  return (
    <AnimatePresence initial={false}>
      {quotes.map((quote) => {
        const line = quote.text.replace(/\s+/g, ' ')
        return (
          <motion.div
            key={quote.id}
            initial={holdStill({ opacity: 0, transform: 'translateY(6px)' }, still)}
            animate={holdStill({ opacity: 1, transform: 'translateY(0px)', transition: spring.alive }, still)}
            exit={holdStill({ opacity: 0, transform: 'translateY(4px)', transition: tween.exit }, still)}
            data-part="quote-chip"
            data-chat-quote-id={quote.id}
            className="flex items-center gap-2 px-2 pt-0.5 pb-1.5 text-[13px]"
          >
            <TextQuote className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate" title={quote.text}>
              <span className="font-heading font-medium">“{line}”</span>{' '}
              <span className="text-muted-foreground">{quote.from ? `${quote.from} · ` : ''}goes with your next message.</span>
            </span>
            <button
              type="button"
              onClick={() => dropQuote(target, quote.id)}
              aria-label={`Drop the quote “${line.slice(0, 60)}” from the message`}
              className="flex h-6 shrink-0 items-center gap-1 rounded-full px-2 text-[12px] text-muted-foreground outline-offset-1 transition-[transform,background-color,color] duration-[140ms] ease-out hover:bg-surface-2 hover:text-foreground active:scale-[0.97]"
            >
              <X className="size-3" aria-hidden="true" />
              Drop
            </button>
          </motion.div>
        )
      })}
    </AnimatePresence>
  )
}
