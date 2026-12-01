import { useEffect, useMemo } from 'react'
import { requestCanvasFocus } from '@/app/focus.ts'
import { SCREEN_COLUMN, SCREEN_SCROLLER } from '@/app/screen-layout.ts'
import { useView } from '@/app/view-store.ts'
import { memoryStore, openMemory, useMemory } from '@/features/memory/use-memories.ts'
import { useReports } from '@/features/reports/store.ts'
import { timeOf } from '@/features/reports/time.ts'
import { useReviewList } from '@/features/work/use-review-list.ts'
import { useHost } from '@/lib/host/index.ts'
import { readDigest, reportsByNotice, type DigestLine } from './digest.ts'

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'full', timeStyle: 'short' })

function openReport(id: string) {
  const reader = useReports.getState()
  if (!reader.inbox.reports.some(report => report.id === id)) return
  reader.open(id)
  useView.getState().openScreen('reports')
  requestCanvasFocus()
}

/** A local page over the same notice Chat shows. Only the notice ID travels with the navigation history. */
export function DigestScreen() {
  const id = useView(view => view.digestId)
  const messages = useHost(state => state.snapshotReady ? state.messages : null)
  const message = useMemo(() => messages?.find(row => row.id === id && row.role === 'notice'), [messages, id])
  const digest = useMemo(() => message && readDigest(message), [message])
  const at = timeOf(message?.at)
  return (
    <article aria-label="Digest" className={`${SCREEN_SCROLLER} pb-8`}>
      <div className={SCREEN_COLUMN}>
        {at !== null && <time className="eyebrow" dateTime={new Date(at).toISOString()}>{when.format(at)}</time>}
        <h1 className="mt-2 font-heading text-2xl font-semibold text-foreground">{digest?.point ?? 'Digest unavailable'}</h1>
        {digest ? <>
          {digest.notes.map((note, index) => <p key={index} className="mt-2 text-muted-foreground">{note}</p>)}
          <DigestItems lines={digest.lines} />
        </> : <p className="mt-2 text-muted-foreground">{messages ? 'This notice is not in the current conversation.' : 'Waiting for the conversation…'}</p>}
      </div>
    </article>
  )
}

function DigestItems({ lines }: { lines: DigestLine[] }) {
  const reports = useReports(state => state.inbox.reports)
  const byNotice = useMemo(() => reportsByNotice(reports), [reports])
  const hasReview = lines.some(line => line.review)
  const { list: reviews, error: reviewError } = useReviewList(hasReview)
  const memories = useMemory(state => state.list?.memories)
  const hasMemory = lines.some(line => line.memory)
  const stamp = useHost(state => state.snapshot.memoriesStamp)
  useEffect(() => { if (hasMemory) void memoryStore.read() }, [hasMemory, stamp])
  return (
    <ol className="mt-5 divide-y divide-border border-y border-border">
      {lines.map((line, index) => {
        const report = line.id ? byNotice.get(line.id) : undefined
        const review = line.review && !reviewError && reviews?.reviews.find(row => row.id === line.review && row.state === 'ready')
        const memory = line.memory?.name
        let destination
        if (report) destination = { label: 'Open report', open: () => openReport(report.id) }
        else if (review) destination = { label: 'Open review', open: () => useView.getState().openReviewFor(review.id) }
        else if (memory && memories?.some(item => item.name === memory)) {
          destination = { label: 'See memory', open: () => { openMemory(memory); requestCanvasFocus() } }
        }
        return <li key={line.id ?? index} className="py-4">
          {line.level && <p className="eyebrow">{line.level === 'P0' || line.level === 'P1' ? 'For today' : 'Can wait'}</p>}
          <p className="my-1 text-[15px] leading-relaxed break-words text-foreground">{line.text}</p>
          {destination ? (
            <button
              type="button"
              onClick={destination.open}
              aria-label={`${destination.label}: ${line.text}`}
              className="rounded-sm font-medium text-primary underline underline-offset-4 focus-visible:outline-2"
            >
              {destination.label}
            </button>
          ) : <span className="text-sm text-muted-foreground">No detail available</span>}
        </li>
      })}
    </ol>
  )
}
