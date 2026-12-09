import { ExternalLink } from 'lucide-react'
import { creationTime, itemContext } from './context.ts'
import type { WaitingRow } from './items.ts'

/** Same authoritative work metadata in the list and the full decision. */
export function ItemContext({ row, list = false }: { row: WaitingRow; list?: boolean }) {
  const context = itemContext(row.item?.workContext, row.item?.answerTo?.slug, row.links)
  if (!context) return null
  return (
    <div className="mt-1.5 flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[13px] leading-snug">
      {context.project ? <span className="min-w-0 break-words"><span className="eyebrow mr-1.5">Project</span><strong className="font-semibold">{context.project}</strong></span> : null}
      {context.change ? context.change.url ? (
        <a href={context.change.url} data-action-drive-link={list?undefined:''} data-ui-native-address={list?undefined:''} target="_blank" rel="noopener noreferrer" data-stop={list ? undefined : ''} data-row-control={list ? '' : undefined} tabIndex={list ? -1 : undefined} className="pointer-events-auto min-w-0 break-words rounded-sm underline decoration-border-strong underline-offset-[3px] hover:decoration-foreground">
          {context.change.label} <ExternalLink className="inline size-3" aria-hidden="true" />
        </a>
      ) : <span className="min-w-0 break-words text-muted-foreground">{context.change.label}</span> : null}
    </div>
  )
}

export function Created({ row, now }: { row: WaitingRow; now: number }) {
  const created = creationTime(row.at, now)
  if (!created && !row.putOff) return null
  return (
    <p className="mt-1 text-[12px] text-muted-foreground">
      {created ? <>Created <time dateTime={created.dateTime}>{created.local}</time> · {created.age} ago</> : null}
      {row.putOff ? <>{created ? ' · ' : ''}Put off from the question sheet</> : null}
    </p>
  )
}
