import { ArrowUpRight, ChevronRight, ExternalLink } from 'lucide-react'
import { motion, type Variants } from 'motion/react'
import { useId } from 'react'
import { sureWords } from '@/features/questions/card.ts'
import { rowLayout } from '@/features/reports/list-motion.ts'
import { decisionBrief, decisionFacts } from './brief.ts'
import { creationTime, itemContext } from './context.ts'
import { ItemMenu } from './ItemMenu.tsx'
import type { WaitingRow } from './items.ts'
import { KIND } from './kinds.ts'

interface ItemCardProps {
  row: WaitingRow
  now: number
  variants: Variants
  order: number
  reads?: boolean
  onAsk: (row: WaitingRow) => void
  onReview: (row: WaitingRow) => void
  onOpenElsewhere?: (row: WaitingRow) => void
  onDiscuss: (row: WaitingRow) => void
  onDismiss: (row: WaitingRow) => void
}

const OPENS_IN = { reports: 'Open in Reports', work: 'Open in Work' } as const

/** A brief is a way into the decision, never a one-click approval of the pick. */
export function ItemCard({ row, now, variants, order, reads = false, onAsk, onReview, onOpenElsewhere, onDiscuss, onDismiss }: ItemCardProps) {
  const briefId = useId()
  const { label, icon: Icon } = KIND[row.kind]
  const { call, reason, risk } = decisionBrief(row)
  const context = itemContext(row.item?.workContext, row.item?.answerTo?.slug, row.links)
  const change = context?.change
  const created = creationTime(row.at, now)
  const action = reads ? 'Read' : row.opens ? OPENS_IN[row.opens.screen] : row.question.choices.length ? 'View choices' : 'Reply'
  const stakes = decisionFacts(row, now, 'list')
  if (risk) stakes.unshift(`Risk: ${risk}`)

  return (
    <motion.li data-item={row.id} layout="position" variants={variants} custom={order} initial="enter" animate="center" exit="gone" transition={rowLayout} className="relative">
      <button
        type="button"
        data-stop=""
        data-item-row={row.id}
        aria-label={`${action}: ${call} · ${context?.project ?? row.from}`}
        aria-describedby={[stakes.length ? `${briefId}-stakes` : '', row.pick ? `${briefId}-pick` : ''].filter(Boolean).join(' ') || undefined}
        onClick={() => onAsk(row)}
        className="absolute inset-0 cursor-default rounded-3xl bg-background transition-colors duration-[160ms] ease-[ease] hover:bg-tone-2"
      />
      <div className="pointer-events-none relative flex items-start gap-2 px-5 py-4">
        <div className="min-w-0 flex-1">
          <div className="mb-1.5 flex min-w-0 items-center gap-2 text-[12px] leading-snug text-muted-foreground">
            <Icon className="size-3.5 shrink-0" aria-hidden="true" />
            <span className="truncate font-medium" title={`${label} · ${row.from}`}>{context?.project ?? row.from}</span>
            {change ? change.url ? (
              <a href={change.url} title={change.label} target="_blank" rel="noopener noreferrer" tabIndex={-1} data-row-control="" className="pointer-events-auto max-w-[45%] truncate rounded-sm underline decoration-border-strong underline-offset-2">{change.label}</a>
            ) : <span className="max-w-[45%] truncate" title={change.label}>{change.label}</span> : null}
            {created ? <time dateTime={created.dateTime} title={`Created ${created.local}`} className="shrink-0">· {created.age} ago</time> : null}
            {row.putOff ? <span>· Put off</span> : null}
          </div>
          <h3 className="font-heading text-[18px] leading-snug font-semibold tracking-[-0.015em] [overflow-wrap:anywhere]">{call}</h3>
          {stakes.length ? <p id={`${briefId}-stakes`} className="mt-1 text-[13px] font-medium text-sun-fg">{stakes.join(' · ')}</p> : null}
          {row.pick ? (
            <p id={`${briefId}-pick`} className="mt-2 text-[14px] leading-snug">
              <span className="mr-2 font-medium text-sun-fg">Recommended</span>{' '}
              <span className="font-medium">{row.pick}</span>
              {row.question.sure && row.question.sure !== 'high' ? <span className="ml-2 text-muted-foreground">({sureWords(row.question.sure)})</span> : null}
            </p>
          ) : null}
          {reason ? <p className="mt-1 text-[13px] leading-snug text-muted-foreground">{reason}</p> : null}
          {row.changed ? <p className="mt-1 text-[13px] leading-snug"><span className="mr-1 font-medium">Changed:</span>{row.changed}</p> : null}
          {reads && row.opens ? (
            <button type="button" tabIndex={-1} data-row-control="" onClick={() => onOpenElsewhere?.(row)} className="pointer-events-auto mt-1 inline-flex items-center gap-1 rounded-sm text-[13px] underline underline-offset-2">
              {OPENS_IN[row.opens.screen]} <ArrowUpRight className="size-3" aria-hidden="true" />
            </button>
          ) : null}
          <div className="mt-1.5 flex flex-wrap gap-x-3 gap-y-1 empty:hidden">
            {row.links.filter(link => link.url !== change?.url).map(link => (
              <a key={link.url} href={link.url} target="_blank" rel="noopener noreferrer" tabIndex={-1} data-row-control="" className="pointer-events-auto inline-flex items-center gap-1 rounded-sm text-[13px] underline decoration-border-strong underline-offset-[3px] hover:decoration-foreground">
                {link.label}<ExternalLink className="size-3" aria-hidden="true" />
              </a>
            ))}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1 self-center">
          <span aria-hidden="true" className="flex items-center gap-0.5 text-[13px] font-medium text-muted-foreground">
            <span className="@max-[640px]:sr-only">{action}</span><ChevronRight className="size-4" />
          </span>
          <ItemMenu row={row} title={call} action={action} onAsk={onAsk} onReview={onReview} onDiscuss={onDiscuss} onDismiss={onDismiss} />
        </div>
      </div>
    </motion.li>
  )
}
