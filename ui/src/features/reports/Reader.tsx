import { ArrowRight, ChevronDown, FileDown, MessagesSquare, Trash } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { runCommand } from '@/lib/host/client.ts'
import { useHost } from '@/lib/host/hooks.ts'
import { cn } from '@/lib/utils.ts'
import { formatRunCost, formatRunDuration } from './how-it-ran.ts'
import { readerHeadline, shouldLeadWithShort } from './reader-model.ts'
import { commitReportPage } from './report-drive-binding.ts'
import { plainLine, readerParts, shortOf, type Report, type Tone } from './report.ts'
import { OpenReport, ReportMarkdown } from './ReportMarkdown.tsx'
import { runFactsCache, type RunFacts } from './run-facts.ts'
import { SavedRun } from './SavedRun.tsx'
import { slideVariants } from './slide.ts'
import { useStill } from './still.ts'
import { useReports, watchReportRead } from './store.ts'
import { clockTime, dayLabel, timeOf } from './time.ts'
import { kindIconOf } from './Tone.tsx'

const SAVED_PDF_MS = 12_000

type PdfExport = { status: 'idle' } | { status: 'exporting' } | { status: 'saved'; path: string } | { status: 'failed'; message: string }

const reasonOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** The open report's PDF export. Moving to another report forgets it, and an answer that comes late is dropped. */
function usePdfExport(reportId: string) {
  const [pdf, setPdf] = useState<PdfExport>({ status: 'idle' })
  const asked = useRef(0)

  useEffect(() => {
    asked.current += 1
    setPdf({ status: 'idle' })
  }, [reportId])

  useEffect(() => {
    if (pdf.status !== 'saved') return
    const timer = setTimeout(() => setPdf({ status: 'idle' }), SAVED_PDF_MS)
    return () => clearTimeout(timer)
  }, [pdf])

  const answer = (turn: number, next: PdfExport) => {
    if (turn === asked.current) setPdf(next)
  }
  const failed = (turn: number) => (error: unknown) => answer(turn, { status: 'failed', message: reasonOf(error) })

  return {
    pdf,
    start: () => {
      const turn = ++asked.current
      setPdf({ status: 'exporting' })
      void runCommand('report.exportPdf', { id: reportId }).then(({ path }) => answer(turn, { status: 'saved', path }), failed(turn))
    },
    open: (path: string) => {
      const turn = asked.current
      void runCommand('file.open', { path }).catch(failed(turn))
    },
  }
}

interface ReaderProps {
  report: Report
  /** Which way the last move went: 1 to an older report, from the right, -1 to a newer one, from the left. */
  direction?: number
  /** Whether another unread report exists in the current list for Next unread (`n`). */
  hasNextUnread?: boolean
  /** Incremented by the parent when keyboard Backspace/Delete asks to confirm deletion. */
  deleteAsk?: number
  onNextUnread?: () => void
  onReply: () => void
  onDelete?: () => void
  /** Opens the report a link in this one names (069-report-catch-up). Keep it stable, so the report is not drawn again. */
  onOpenReport?: (id: string) => void
}

/**
 * A report, open: full-width plain text inside its card beside the list. One line at the top carries the source,
 * timestamp, run facts and "How it ran" alongside Next unread, Export PDF, Discuss and Delete (which asks inline
 * first, with Keep it under the pointer). No boxes, no "Critical"/"Useful" labels, no close button.
 */
export function Reader({
  report,
  direction = 0,
  hasNextUnread = false,
  deleteAsk = 0,
  onNextUnread,
  onReply,
  onDelete,
  onOpenReport,
}: ReaderProps) {
  const [saved, setSaved] = useState<string | null>(null)
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const sample = useReports((state) => state.sample)
  const home = useHost((state) => state.home)
  const epoch = useHost((state) => state.epoch)
  const link = useHost((state) => state.link)
  const [facts, setFacts] = useState<RunFacts | null>(() =>
    !sample && home && link === 'open' ? runFactsCache.peek(home, epoch, report) : null,
  )

  useEffect(() => {
    setSaved(null)
    setConfirmingDelete(false)
  }, [report.id])

  const pdfExport = usePdfExport(report.id)

  useEffect(() => {
    if (deleteAsk > 0 && onDelete) setConfirmingDelete(true)
  }, [deleteAsk, onDelete])

  useEffect(() => watchReportRead(report.id), [report.id])

  useEffect(() => {
    if (sample || !home || link !== 'open') {
      setFacts(null)
      return
    }
    const cached = runFactsCache.peek(home, epoch, report)
    setFacts(cached)
    if (cached !== null) return
    let cancelled = false
    void runFactsCache.read(home, epoch, report).then((next) => {
      if (!cancelled) setFacts(next)
    })
    return () => { cancelled = true }
  }, [sample, home, epoch, link, report])

  const backToReport = () => {
    setSaved(null)
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-reader="${CSS.escape(report.id)}"]`)?.focus({ preventScroll: true }))
  }

  const still = useStill()
  const slides = useMemo(() => slideVariants(still), [still])
  const { triage, markdown } = useMemo(() => readerParts(report), [report])
  const heading = useMemo(() => readerHeadline(report, triage), [report, triage])

  return (
    <div
      data-reader={report.id}
      onKeyDownCapture={event => {
        if ((event.target as Element).closest('[data-saved-run]')) return
        if (confirmingDelete && event.key === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey) {
          event.preventDefault()
          event.stopPropagation()
          setConfirmingDelete(false)
          return
        }
        if (event.key === 'v' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
          event.preventDefault()
          event.stopPropagation()
          setConfirmingDelete(false)
          setSaved(report.id)
        }
      }}
      tabIndex={-1}
      role="region"
      aria-label={report.title}
      className="pointer-events-auto absolute inset-0 overflow-hidden rounded-[28px] bg-background outline-none"
    >
      <AnimatePresence initial={false} custom={direction}>
        <motion.div
          key={report.id}
          data-reader-page={report.id}
          custom={direction}
          variants={slides}
          initial="enter"
          animate="center"
          exit="exit"
          className="scroll-quiet absolute inset-0 overflow-y-auto overscroll-contain px-[47px] pt-[35px] pb-[30px] @max-[800px]:px-6"
        >
          <TopBar
            report={report}
            tone={heading.tone}
            facts={facts}
            hasNextUnread={hasNextUnread}
            confirmingDelete={confirmingDelete}
            onOpenSaved={() => {
              setConfirmingDelete(false)
              setSaved(report.id)
            }}
            onNextUnread={onNextUnread}
            onReply={onReply}
            pdf={pdfExport.pdf}
            canExport={!sample && link === 'open' && pdfExport.pdf.status !== 'exporting'}
            onExportPdf={pdfExport.start}
            onOpenPdf={pdfExport.open}
            onAskDelete={onDelete ? () => setConfirmingDelete(true) : undefined}
            onConfirmDelete={() => {
              setConfirmingDelete(false)
              onDelete?.()
            }}
            onCancelDelete={() => setConfirmingDelete(false)}
          />
          <OpenReport value={onOpenReport ?? null}>
            <Page report={report} triage={triage} markdown={markdown} heading={heading} />
          </OpenReport>
        </motion.div>
      </AnimatePresence>
      {saved === report.id ? <SavedRun key={report.id} report={report} facts={facts} onBack={backToReport} onReply={onReply} /> : null}
    </div>
  )
}

function TopBar({
  report,
  tone,
  facts,
  hasNextUnread,
  confirmingDelete,
  onOpenSaved,
  onNextUnread,
  onReply,
  pdf,
  canExport,
  onExportPdf,
  onOpenPdf,
  onAskDelete,
  onConfirmDelete,
  onCancelDelete,
}: {
  report: Report
  tone: Tone
  facts: RunFacts | null
  hasNextUnread: boolean
  confirmingDelete: boolean
  onOpenSaved: () => void
  onNextUnread?: () => void
  onReply: () => void
  pdf: PdfExport
  canExport: boolean
  onExportPdf: () => void
  onOpenPdf: (path: string) => void
  onAskDelete?: () => void
  onConfirmDelete: () => void
  onCancelDelete: () => void
}) {
  const at = timeOf(report.at)
  const KindIcon = kindIconOf(report)
  const metaParts = [
    at === null ? null : `${dayLabel(at, Date.now())} ${clockTime(at)}`,
    facts ? formatRunDuration(facts.seconds) : null,
    facts?.usd !== null && facts?.usd !== undefined ? formatRunCost(facts.usd) : null,
  ].filter((part): part is string => Boolean(part))

  return (
    <div className="flex min-h-8 items-center justify-between gap-4">
      <div className="flex min-w-0 items-center gap-2 text-[13.5px] whitespace-nowrap text-muted-foreground">
        {tone === 'critical' || tone === 'blocked' ? (
          <span aria-hidden="true" className={cn('mr-0.5 size-[9px] shrink-0 rounded-full', tone === 'critical' ? 'bg-bad' : 'bg-warn')} />
        ) : (
          <KindIcon className="size-3.5 shrink-0" aria-hidden="true" />
        )}
        <span className="min-w-0 shrink truncate font-semibold text-foreground">{report.title}</span>
        {metaParts.map((part, idx) => (
          <span key={idx} className="inline-flex shrink-0 items-center gap-2">
            <span aria-hidden="true" className="size-[3px] shrink-0 rounded-full bg-border-strong" />
            <span className="tabular-nums">{part}</span>
          </span>
        ))}
        <span aria-hidden="true" className="size-[3px] shrink-0 rounded-full bg-border-strong" />
        <button
          type="button"
          tabIndex={-1}
          data-report-drive-saved-open
          onClick={onOpenSaved}
          title="How it ran (v)"
          className="shrink-0 text-foreground underline decoration-border-strong underline-offset-[3px] transition-colors hover:decoration-foreground"
        >
          How it ran
        </button>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {confirmingDelete ? (
          <>
            <span className="mr-1.5 text-[14px] font-semibold text-foreground">Delete this report?</span>
            <Button
              size="sm"
              data-report-drive-delete-confirm
              onClick={onConfirmDelete}
              className="rounded-full bg-bad px-3.5 text-[#1b0f0e] hover:bg-bad/90"
            >
              Delete
            </Button>
            <Button variant="outline" size="sm" onClick={onCancelDelete} className="rounded-full">
              Keep it
              <Kbd>esc</Kbd>
            </Button>
          </>
        ) : (
          <>
            {pdf.status === 'saved' ? (
              <span role="status" className="mr-1 inline-flex items-center gap-2 rounded-full bg-muted py-0.5 pr-1 pl-3 text-[13px] whitespace-nowrap">
                Saved PDF
                <Button variant="outline" size="xs" tabIndex={-1} onClick={() => onOpenPdf(pdf.path)} title={pdf.path} className="rounded-full">
                  Open
                </Button>
              </span>
            ) : pdf.status === 'failed' ? (
              <span role="alert" title={pdf.message} className="mr-1 max-w-[220px] truncate text-[13px] text-bad">
                {pdf.message}
              </span>
            ) : null}
            {hasNextUnread && onNextUnread ? (
              <Button variant="outline" size="sm" tabIndex={-1} onClick={onNextUnread} title="Next unread report (n)" className="rounded-full">
                Next unread
                <ArrowRight className="size-3.5" aria-hidden="true" />
                <Kbd>n</Kbd>
              </Button>
            ) : null}
            <Button variant="outline" size="sm" tabIndex={-1} onClick={onExportPdf} disabled={!canExport} title="Export report as PDF" className="rounded-full">
              <FileDown className="size-[15px]" aria-hidden="true" />
              {/* Both labels hold the same cell, so the button keeps its width while it works. */}
              <span className="grid justify-items-center *:[grid-area:1/1]">
                <span className={cn(pdf.status === 'exporting' && 'invisible')}>Export PDF</span>
                <span className={cn(pdf.status !== 'exporting' && 'invisible')}>Exporting…</span>
              </span>
            </Button>
            <Button size="sm" tabIndex={-1} onClick={onReply} data-chat-context-kind="report" data-chat-context-id={report.id} title="Discuss with hobkin (r)" className="rounded-full">
              <MessagesSquare className="size-[15px]" aria-hidden="true" />
              Discuss
              <Kbd className="bg-primary-foreground/12 text-primary-foreground">r</Kbd>
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              tabIndex={-1}
              aria-label="Delete report"
              onClick={onAskDelete}
              disabled={!onAskDelete}
              data-report-drive-delete
              title={onAskDelete ? 'Delete (Backspace)' : 'Deleting reports is not connected yet'}
              className="size-8 rounded-full"
            >
              <Trash className="size-4" aria-hidden="true" />
            </Button>
          </>
        )}
      </div>
    </div>
  )
}

function Page({
  report,
  triage,
  markdown,
  heading,
}: {
  report: Report
  triage: ReturnType<typeof readerParts>['triage']
  markdown: string
  heading: ReturnType<typeof readerHeadline>
}) {
  // Chosen as the report opens: short leads only on genuinely long, non-critical reports.
  // An explicit CLI `--part short` request can still reopen any stored `report.short` via `reopenSavedShort`.
  const [short, setShort] = useState(() => shouldLeadWithShort(report))
  const article = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    if (article.current) return commitReportPage(article.current, report, short, () => setShort(shortOf(report)))
  }, [report, short])

  const tintStyle = heading.tone === 'critical'
    ? { color: 'color-mix(in oklab, var(--hb-bad) 20%, var(--hb-text))' }
    : heading.tone === 'blocked'
      ? { color: 'color-mix(in oklab, var(--hb-warn) 20%, var(--hb-text))' }
      : undefined

  const full = (
    <div data-report-drive-part="full" className="mt-5 w-full text-[17px] leading-[1.62]">
      {triage?.next ? (
        <p className="my-[15px] first:mt-0 last:mb-0">
          <strong className="font-semibold">Next:</strong> {plainLine(triage.next)}
        </p>
      ) : null}
      {heading.overflow ? <p className="my-[15px] first:mt-0 last:mb-0">{heading.overflow}</p> : null}
      {heading.outcomeNote ? <p className="my-[15px] first:mt-0 last:mb-0">{heading.outcomeNote}</p> : null}
      {markdown ? <ReportMarkdown text={markdown} /> : null}
    </div>
  )

  return (
    <article ref={article} data-report-drive-page className="w-full min-w-0">
      <h1
        style={tintStyle}
        className={cn(
          'mt-7 font-heading font-semibold tracking-[-0.022em] text-balance',
          heading.compact ? 'text-[23px] leading-[1.26]' : 'text-[29px] leading-[1.2]',
        )}
      >
        {heading.headline}
      </h1>
      {short ? <ShortFirst short={short}>{full}</ShortFirst> : full}
    </article>
  )
}

/**
 * The short version hobkin wrote for a long report, read first as full-width plain text, with the full report
 * underneath behind a plain gold "See more" / "See less" disclosure (no box).
 */
function ShortFirst({ short, children }: { short: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  const fullId = useId()

  return (
    <>
      <section data-report-drive-part="short" aria-label="The short version" className="mt-5 w-full text-[17px] leading-[1.62]">
        <ReportMarkdown text={short} />
      </section>
      <button
        type="button"
        data-ui-drive-control="report-full"
        aria-expanded={open}
        aria-controls={fullId}
        onClick={() => setOpen((was) => !was)}
        className="mt-[17px] inline-flex items-center gap-1.5 rounded-sm text-[15.5px] font-medium text-sun-fg transition-opacity hover:opacity-80 focus-visible:outline"
      >
        {open ? 'See less' : 'See more'}
        <ChevronDown aria-hidden="true" className={cn('size-4 transition-transform duration-[160ms] ease-out', open && 'rotate-180')} />
      </button>
      <div id={fullId}>
        {open ? children : null}
      </div>
    </>
  )
}
