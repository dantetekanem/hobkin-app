import { useEffect, useMemo } from 'react'
import { categoryLabel, compareCategories } from '#shared/reports/categories.ts'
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
  reader.markRead(id)
  useView.getState().openScreen('reports')
  requestCanvasFocus()
}

function openCategoryReports(category: string) {
  const reports = useReports.getState()
  reports.close()
  reports.setRoutine(null)
  reports.setKind('all')
  reports.setTitle('')
  reports.setCategory(category)
  useView.getState().openScreen('reports')
  requestCanvasFocus()
}

function digestGroupLabel(category: string): string {
  if (category === 'work') return 'Work mode'
  return categoryLabel(category)
}

/** A local page over the same notice Chat shows. Only the notice ID travels with the navigation history. */
export function DigestScreen() {
  const id = useView(view => view.digestId)
  const messages = useHost(state => state.snapshotReady ? state.messages : null)
  const message = useMemo(() => {
    const rows = messages?.filter(row => row.id === id)
    return rows?.length === 1 && rows[0]?.role === 'notice' ? rows[0] : undefined
  }, [messages, id])
  const digest = useMemo(() => message && readDigest(message), [message])
  const at = timeOf(message?.at)
  return (
    <article data-ui-drive-selection={digest ? message?.id : undefined} data-ui-drive-entity-kind="digest" data-ui-drive-entity-id={digest ? message?.id : undefined} aria-label="Digest" className={`${SCREEN_SCROLLER} pb-8`}>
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
  const reportsById = useMemo(() => new Map(reports.map(r => [r.id, r])), [reports])
  const hasReview = lines.some(line => line.review)
  const { list: reviews, error: reviewError } = useReviewList(hasReview)
  const memories = useMemory(state => state.list?.memories)
  const hasMemory = lines.some(line => line.memory)
  const stamp = useHost(state => state.snapshot.memoriesStamp)
  useEffect(() => { if (hasMemory) void memoryStore.read() }, [hasMemory, stamp])

  const renderLine = (line: DigestLine, index: number) => {
    const report = (line.reportId ? reportsById.get(line.reportId) : undefined) ?? (line.id ? byNotice.get(line.id) : undefined)
    const review = line.review && !reviewError && reviews?.reviews.find(row => row.id === line.review && row.state === 'ready')
    const memory = line.memory?.name
    let destination
    if (report) destination = { kind: 'report', id: report.id, label: 'Open report', open: () => openReport(report.id) }
    else if (review) destination = { kind: 'review', id: review.id, label: 'Open review', open: () => useView.getState().openReviewFor(review.id) }
    else if (memory && memories?.some(item => item.name === memory)) {
      destination = { kind: 'memory', id: memory, label: 'See memory', open: () => { openMemory(memory); requestCanvasFocus() } }
    }
    return <li key={`${line.id ?? "item"}:${index}`} className="py-4">
      <div className="flex flex-wrap items-center gap-2">
        {line.level && <p className="eyebrow">{line.level === 'P0' || line.level === 'P1' ? 'For today' : 'Can wait'}</p>}
        {line.foldedCount && line.foldedCount > 1 && (
          <span className="rounded-full bg-tone-1 px-2 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
            {line.foldedCount} updates folded
          </span>
        )}
      </div>
      <p className="my-1 text-[15px] leading-relaxed break-words text-foreground">{line.text}</p>
      {destination ? (
        <button
          type="button"
          data-digest-action={destination.kind}
          data-digest-target={destination.id}
          data-digest-review-head={destination.kind === 'review' && review ? review.head ?? undefined : undefined}
          data-digest-row={lines.indexOf(line)}
          onClick={destination.open}
          aria-label={`${destination.label}: ${line.text}`}
          className="rounded-sm font-medium text-primary underline underline-offset-4 focus-visible:outline-2"
        >
          {destination.label}
        </button>
      ) : <span className="text-sm text-muted-foreground">No detail available</span>}
    </li>
  }

  // Group by category when items carry categories; keep flat list for older uncategorized digests.
  const hasCategories = lines.some(line => Boolean(line.category))
  if (!hasCategories) {
    return (
      <ol className="mt-5 divide-y divide-border border-y border-border">
        {lines.map(renderLine)}
      </ol>
    )
  }

  const urgent = lines.filter(line => line.level === 'P0' || line.level === 'P1')
  const later = lines.filter(line => line.level !== 'P0' && line.level !== 'P1')
  const byCategory = new Map<string, DigestLine[]>()
  for (const line of later) {
    const key = line.category ?? 'general'
    const bucket = byCategory.get(key)
    if (bucket) bucket.push(line)
    else byCategory.set(key, [line])
  }
  const orderedCategories = [...byCategory.keys()].sort((a, b) => {
    if (a === 'work' && b !== 'work') return 1
    if (b === 'work' && a !== 'work') return -1
    return compareCategories(a, b)
  })

  return (
    <div className="mt-5 flex flex-col gap-6">
      {urgent.length > 0 && (
        <section aria-label="For today">
          <h2 className="eyebrow mb-2">Needs you today ({urgent.length})</h2>
          <ol className="divide-y divide-border border-y border-border">
            {urgent.map(renderLine)}
          </ol>
        </section>
      )}
      {orderedCategories.map((category) => {
        const group = byCategory.get(category)!
        const isRoutineCategory = category !== 'work'
        return (
          <section key={category} aria-label={digestGroupLabel(category)}>
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="eyebrow">{digestGroupLabel(category)} ({group.length})</h2>
              {isRoutineCategory && (
                <button
                  type="button"
                  data-digest-action="category"
                  data-digest-target={category}
                  onClick={() => openCategoryReports(category)}
                  className="text-[12px] font-medium text-primary hover:underline focus-visible:outline-2"
                >
                  See in Reports
                </button>
              )}
            </div>
            <ol className="divide-y divide-border border-y border-border">
              {group.map(renderLine)}
            </ol>
          </section>
        )
      })}
    </div>
  )
}
