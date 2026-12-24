import { AnimatePresence, motion } from 'motion/react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { toast } from 'sonner'
import { focusInput } from '@/app/keys.ts'
import { Rise } from '@/app/Reveal.tsx'
import { PAGE_SCROLLER, SCREEN_PANES } from '@/app/screen-layout.ts'
import { useStops } from '@/app/stops.ts'
import { useView } from '@/app/view-store.ts'
import { useHost } from '@/lib/host/hooks.ts'
import { tween } from '@/lib/motion.ts'
import { CategoryChoice, KindChoice, MarkAllRead, ReadChoice, RoutineFilterBadge, TitleFilter } from './Controls.tsx'
import { byDay, categoriesOf, countKinds, filterReports, isUnread, neighbor, newestFirst, successor, type Inbox, type KindFilter } from './inbox.ts'
import { reportsKey, type Where } from './keys.ts'
import { rowVariants, useArriving, type Leaving } from './list-motion.ts'
import { NoticeLine, REPLY_LINE_MS, type Line } from './NoticeLine.tsx'
import { PAGE, arrivesQuietly, drawnCount, needsMore, nextLimit, showing } from './paging.ts'
import { nextUnreadReport } from './reader-model.ts'
import { Reader } from './Reader.tsx'
import { replyToReport } from './reply.ts'
import { commitReportList, reportCloseRow } from './report-browse-binding.ts'
import { DayHeading, ReportRow } from './ReportRow.tsx'
import { useStill } from './still.ts'
import { useReports, watchFirstReport } from './store.ts'

/** Where the keyboard is, as the screen's key map counts it. */
function whereOf(target: Element): Where {
  if (target.closest('[data-reader]')) return 'reader'
  if (target.closest('[data-report-row]')) return 'row'
  if (target.closest('[data-read-filter]')) return 'show'
  if (target.closest('[data-title-filter]')) return 'title'
  return 'other'
}

/** How long a smooth scroll counts as still on its way. */
const SCROLL_GLIDE_MS = 350

/**
 * Reports: one page with the open report filling the left and the list on the right. Opening Reports lands on the
 * newest unread report. Delete asks inline first before staging an 8-second undoable deletion. Spec: 012-reports-actions.
 */
export function ReportsScreen() {
  const root = useRef<HTMLDivElement | null>(null)
  const titleField = useRef<HTMLInputElement | null>(null)
  const lineKey = useRef(1)
  const scrollGoal = useRef<{ page: HTMLElement; top: number; at: number } | null>(null)
  useStops(root)
  const still = useStill()

  const sample = useReports((state) => state.sample)
  const inbox = useReports((state) => state.inbox)
  const kind = useReports((state) => state.kind)
  const category = useReports((state) => state.category)
  const routineId = useReports((state) => state.routineId)
  const routineTitle = useReports((state) => state.routineTitle)
  const title = useReports((state) => state.title)
  const unreadOnly = useReports((state) => state.unreadOnly)
  const kept = useReports((state) => state.kept)
  const openId = useReports((state) => state.openId)
  const markingAllRead = useReports((state) => state.markingAllRead)
  const hostConnected = useHost((state) => state.link === 'open')
  const { setKind, setCategory, setRoutine, setTitle, setUnreadOnly, open, markRead, markAllRead, close, remove, undo } = useReports.getState()
  useEffect(() => watchFirstReport({
    read: () => useView.getState().screen,
    subscribe: (changed) => useView.subscribe(changed),
  }), [])

  // Which way the strip of cards last slid: 1 brings the next card from the right, -1 from the left, 0 not yet.
  const [direction, setDirection] = useState<0 | 1 | -1>(0)
  const [leaving, setLeaving] = useState<Leaving>('filtered')
  const [deleteAsk, setDeleteAsk] = useState(0)
  const [line, setLine] = useState<Line | null>(() =>
    inbox.removed ? { key: 0, kind: 'deleted', title: inbox.removed.report.title, until: inbox.removed.until, removed: inbox.removed } : null,
  )

  const ordered = useMemo(() => newestFirst(inbox.reports), [inbox.reports])
  // Nothing at all while every report shows, so reading one then does not filter the list again.
  const unread = useMemo(() => (unreadOnly ? { read: inbox.read, kept } : null), [unreadOnly, inbox.read, kept])
  const list = useMemo(() => filterReports(ordered, { kind, category, routineId, title, unread }), [ordered, kind, category, routineId, title, unread])
  const counts = useMemo(() => countKinds(ordered, { kind, category, routineId, title, unread }), [ordered, kind, category, routineId, title, unread])
  const categories = useMemo(
    () => categoriesOf(filterReports(ordered, { kind: 'scheduled', routineId, title, unread }), category),
    [ordered, category, routineId, title, unread],
  )
  const unreadIds = useMemo(() => list.filter(({ id }) => !inbox.read.has(id)).map(({ id }) => id), [list, inbox.read])
  const nextUnread = useMemo(() => nextUnreadReport(list, openId, inbox.read), [list, openId, inbox.read])
  const variants = useMemo(() => rowVariants(still), [still])
  const arriving = useArriving()
  let order = 0
  // Each row's place in the whole list, so rows that came by paging know to land quietly.
  let index = 0
  const openReport = openId ? (inbox.reports.find((report) => report.id === openId) ?? null) : null
  const openAt = openId ? list.findIndex((report) => report.id === openId) + 1 : 0

  // A page at a time: the list draws its first rows, and more as the scroll or the keyboard nears their end.
  const [limit, setLimit] = useState(PAGE)
  const loadMore = () => setLimit((current) => nextLimit(current))
  const scroller = useRef<HTMLDivElement | null>(null)
  const more = useRef<HTMLDivElement | null>(null)
  const drawn = useMemo(() => list.slice(0, drawnCount(limit, list.length)), [list, limit])
  const rest = list.length - drawn.length
  const drawnGroups = useMemo(() => byDay(drawn, Date.now()), [drawn])

  // A report opened from elsewhere, or reached by stepping in the reader, is drawn in the list too.
  useEffect(() => {
    if (openAt > 0) setLimit((current) => showing(openAt - 1, current))
  }, [openAt])

  // Scrolling near the end draws the next page. Asked again after each page, in case the end is still in sight.
  useEffect(() => {
    const sentinel = more.current
    if (!sentinel || rest === 0) return
    const watcher = new IntersectionObserver((seen) => {
      if (seen.some((entry) => entry.isIntersecting)) loadMore()
    }, { root: scroller.current, rootMargin: '0px 0px 640px 0px' })
    watcher.observe(sentinel)
    return () => watcher.disconnect()
  }, [rest, limit])

  // The keyboard walking down draws the next page before it reaches the end, so the walk never waits.
  const drawMoreFor = (target: EventTarget) => {
    const id = target instanceof HTMLElement ? target.dataset.reportRow : undefined
    if (!id) return
    if (needsMore(list.findIndex((report) => report.id === id), drawn.length, list.length)) loadMore()
  }

  // The undo line goes once the delete stands, or once it was undone from elsewhere.
  useEffect(() => {
    if (!inbox.removed) setLine((shown) => (shown?.kind === 'deleted' ? null : shown))
  }, [inbox.removed])

  // The line about a reply stays a few seconds.
  useEffect(() => {
    if (line?.kind !== 'replying') return
    const timer = setTimeout(() => setLine((shown) => (shown?.key === line.key ? null : shown)), REPLY_LINE_MS)
    return () => clearTimeout(timer)
  }, [line])

  // When the frame hands the keyboard to the screen, it lands where the reading is: the open report, or the
  // newest one. Up from the first report reaches the filters. Registered after `useStops`, so this has the last word.
  useEffect(() => {
    const element = root.current
    const screen = element?.closest<HTMLElement>('[data-canvas-screen]')
    if (!element || !screen) return
    const land = (event: FocusEvent) => {
      if (event.target !== screen) return
      const target =
        element.querySelector<HTMLElement>('[data-reader]') ??
        element.querySelector<HTMLElement>('[data-report-row][aria-current="true"]') ??
        element.querySelector<HTMLElement>('[data-report-row]')
      target?.focus({ preventScroll: true })
    }
    screen.addEventListener('focus', land)
    // The frame may hand the keyboard over before this screen has loaded. Then it is already waiting here.
    if (document.activeElement === screen) land({ target: screen } as unknown as FocusEvent)
    return () => screen.removeEventListener('focus', land)
  }, [])

  const rowOf = (id: string) => root.current?.querySelector<HTMLElement>(`[data-report-row="${CSS.escape(id)}"]`) ?? null
  // After React has drawn the change, so the element is the one now on screen.
  const focusLater = (find: () => HTMLElement | null | undefined) => requestAnimationFrame(() => find()?.focus({ preventScroll: false }))
  // Each report is a card of its own, and while the strip slides the card leaving is still there, so it is found by id.
  const focusReader = (id: string) =>
    requestAnimationFrame(() => root.current?.querySelector<HTMLElement>(`[data-reader="${CSS.escape(id)}"]`)?.focus({ preventScroll: true }))

  // A new filter is a new list, which starts again at its top and its first page.
  const fromTheTop = () => {
    setLimit(PAGE)
    scroller.current?.scrollTo({ top: 0 })
  }
  const chooseKind = (next: KindFilter) => {
    setLeaving('filtered')
    fromTheTop()
    setKind(next)
  }
  const chooseCategory = (next: string | null) => {
    setLeaving('filtered')
    fromTheTop()
    setCategory(next)
  }
  const chooseUnread = (next: boolean) => {
    setLeaving('filtered')
    fromTheTop()
    setUnreadOnly(next)
  }
  const clearRoutine = () => {
    setLeaving('filtered')
    fromTheTop()
    setRoutine(null, null)
  }
  const chooseTitle = (next: string) => {
    setLeaving('filtered')
    fromTheTop()
    setTitle(next)
  }

  // The strip slides: a report comes in from the list's side, and another report from the side it lies on.
  const openFrom = (id: string, _from: HTMLElement | null) => {
    if (openId && openReport) {
      if (id !== openId) setDirection(list.findIndex((report) => report.id === id) > list.findIndex((report) => report.id === openId) ? 1 : -1)
    } else {
      setDirection(1)
    }
    open(id)
    markRead(id)
    focusReader(id)
  }

  // A link in a report to another one opens it as its row does. Stable, so the open report's Markdown is not drawn again.
  const opening = useRef(openFrom)
  opening.current = openFrom
  const openLinked = useCallback((id: string) => {
    if (!useReports.getState().inbox.reports.some((report) => report.id === id)) return void toast('That report is not in the list any more.')
    opening.current(id, null)
  }, [])

  const closeReader = () => {
    if (!openId) return
    rowOf(openId)?.scrollIntoView({ block: 'nearest' })
    const id = openId
    setDirection(-1)
    close()
    focusLater(() => reportCloseRow(root.current, id))
  }

  const leaveReaderFocus = () => {
    if (!openId) return
    // On narrow viewports the reader covers the list, so Escape closes it; on wide viewports focus returns to its row.
    if (root.current && root.current.clientWidth < 800) {
      closeReader()
      return
    }
    rowOf(openId)?.scrollIntoView({ block: 'nearest' })
    focusLater(() => reportCloseRow(root.current, openId))
  }

  const step = (delta: 1 | -1) => {
    if (!openId) return
    const next = neighbor(list, openId, delta)
    if (!next) return
    setDirection(delta)
    open(next.id)
    markRead(next.id)
    focusReader(next.id)
    // Once it is drawn: stepping can reach a report past the page the list has drawn so far.
    requestAnimationFrame(() => rowOf(next.id)?.scrollIntoView({ block: 'nearest', behavior: still ? 'auto' : 'smooth' }))
  }

  const jumpNextUnread = () => {
    if (!nextUnread) return
    openFrom(nextUnread.id, rowOf(nextUnread.id))
    requestAnimationFrame(() => rowOf(nextUnread.id)?.scrollIntoView({ block: 'nearest', behavior: still ? 'auto' : 'smooth' }))
  }

  useLayoutEffect(() => {
    if (!root.current) return
    return commitReportList(root.current, {
      reports: inbox.reports, filtered: list, kind, category, routine: routineId, title, unread: unreadOnly, counts, categories: categories.length > 1 || category ? categories : [],
      rows: drawn.map(report => report.id), remaining: rest, selected: openReport?.id ?? null,
      chooseKind, chooseCategory, chooseTitle, more: loadMore, step, close: closeReader,
    })
  })

  const scrollReader = (by: 'page' | 'all', delta: 1 | -1) => {
    if (!openId) return
    const page = root.current?.querySelector<HTMLElement>(`[data-reader-page="${CSS.escape(openId)}"]`)
    if (!page) return
    const most = page.scrollHeight - page.clientHeight
    // A key held down, or pressed again while the page is still gliding, goes on from where the last one was headed.
    const goal = scrollGoal.current
    const from = goal && goal.page === page && performance.now() - goal.at < SCROLL_GLIDE_MS ? goal.top : page.scrollTop
    const stepPx = page.clientHeight * 0.85
    const top = by === 'all' ? (delta > 0 ? most : 0) : Math.max(0, Math.min(most, from + delta * stepPx))
    scrollGoal.current = { page, top, at: performance.now() }
    page.scrollTo({ top, behavior: still ? 'auto' : 'smooth' })
  }

  const reply = (id: string) => {
    const report = inbox.reports.find((entry) => entry.id === id)
    if (!report) return
    replyToReport(report)
    setLine({ key: lineKey.current++, kind: 'replying', title: report.title })
    // As in the terminal app: the keyboard goes to the message, where the reply is written.
    focusInput()
  }

  /** Keyboard Backspace/Delete always asks confirmation in the reader first rather than deleting immediately. */
  const askDelete = (id: string) => {
    if (!inbox.reports.some((entry) => entry.id === id)) return
    if (openId !== id) open(id)
    setDeleteAsk((n) => n + 1)
    focusReader(id)
  }

  const deleteReport = (id: string) => {
    const report = inbox.reports.find((entry) => entry.id === id)
    if (!report) return
    const after = successor(list, id)
    setLeaving('deleted')
    remove(id)
    const removed = useReports.getState().inbox.removed
    if (removed?.report.id === id) setLine({ key: lineKey.current++, kind: 'deleted', title: report.title, until: removed.until, removed })
    if (after) {
      setDirection(1)
      open(after.id)
      focusReader(after.id)
    } else {
      focusLater(() => root.current?.querySelector<HTMLElement>('[data-read-filter] [data-stop]'))
    }
  }

  const undoDelete = (removed: NonNullable<Inbox['removed']>) => {
    if (useReports.getState().inbox.removed !== removed) return
    undo(removed)
    if (useReports.getState().inbox.removed === removed) return
    setLine(null)
    if (useReports.getState().inbox.reports.some(report => report.id === removed.report.id)) focusLater(() => rowOf(removed.report.id))
  }

  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || event.nativeEvent.isComposing || !(event.target instanceof Element)) return
    const target = event.target
    // An open menu draws outside the screen and has its own keys.
    if (!event.currentTarget.contains(target)) return
    // The saved transcript owns its local keys; frame shortcuts and Tab still follow the existing path.
    if (target.closest('[data-saved-run]')) return
    const where = whereOf(target)
    const action = reportsKey(
      { key: event.key, meta: event.metaKey, ctrl: event.ctrlKey, alt: event.altKey, shift: event.shiftKey },
      { where, titleEmpty: title === '', canUndo: line?.kind === 'deleted' && inbox.removed !== null },
    )
    if (!action) return
    // The key is used here, so neither the walk between controls nor the frame takes it too.
    event.preventDefault()
    const row = target.closest<HTMLElement>('[data-report-row]')
    const subject = where === 'reader' ? openId : (row?.dataset.reportRow ?? null)

    switch (action.do) {
      case 'open':
        if (subject) openFrom(subject, row)
        return
      case 'open-first':
        if (list[0]) openFrom(list[0].id, rowOf(list[0].id))
        return
      case 'close':
        return leaveReaderFocus()
      case 'step':
        return step(action.delta)
      case 'scroll':
        return scrollReader(action.by, action.delta)
      case 'show':
        root.current?.querySelector<HTMLElement>(`[data-show="${action.unread ? 'unread' : 'all'}"]`)?.focus()
        return chooseUnread(action.unread)
      case 'find':
        titleField.current?.focus()
        titleField.current?.select()
        return
      case 'clear-title':
        return chooseTitle('')
      case 'next-unread':
        return jumpNextUnread()
      case 'reply':
        if (subject) reply(subject)
        return
      case 'delete':
        if (subject) askDelete(subject)
        return
      case 'undo':
        if (line?.kind === 'deleted') undoDelete(line.removed)
        return
    }
  }

  return (
    <div ref={root} data-report-drive-root data-ui-drive-selection={openReport?.id} data-ui-drive-entity-kind="report" data-ui-drive-entity-id={openReport?.id} className="relative h-full [contain:layout]" onKeyDownCapture={onKeyDownCapture}>
      {/* The open report fills the left and the list sits on the right. */}
      <div className={`h-full min-h-0 ${SCREEN_PANES}`}>
        <div className="pointer-events-none relative col-start-1 row-start-1 min-h-0 overflow-hidden rounded-[28px] @max-[800px]:absolute @max-[800px]:inset-x-6 @max-[800px]:top-(--page-top) @max-[800px]:bottom-3 @max-[800px]:z-10">
          {openReport ? (
            <Reader
              report={openReport}
              direction={direction}
              hasNextUnread={nextUnread !== null}
              deleteAsk={deleteAsk}
              onNextUnread={jumpNextUnread}
              onReply={() => reply(openReport.id)}
              onDelete={() => deleteReport(openReport.id)}
              onOpenReport={openLinked}
            />
          ) : (
            <div className="pointer-events-auto flex h-full items-center justify-center rounded-[28px] bg-background p-8 text-[15px] text-muted-foreground @max-[800px]:hidden">
              {inbox.reports.length === 0 ? 'No reports yet.' : 'Select a report to read.'}
            </div>
          )}
        </div>

        <div className="relative col-start-2 row-start-1 flex min-h-0 flex-col @max-[800px]:col-start-1">
          <Rise className="flex flex-col gap-2 px-1 pt-1 pb-2.5">
            <div className="flex items-center justify-between gap-2">
              <ReadChoice unreadOnly={unreadOnly} unread={unreadIds.length} onChoose={chooseUnread} />
              <MarkAllRead unread={unreadIds.length} busy={markingAllRead} disabled={!sample && !hostConnected} onMarkAll={() => void markAllRead(unreadIds)} />
            </div>
            <div className="flex flex-wrap gap-1.5">
              <KindChoice kind={kind} counts={counts} onChoose={chooseKind} />
              {kind === 'scheduled' ? <CategoryChoice category={category} options={categories} onChoose={chooseCategory} /> : null}
              <TitleFilter value={title} onChange={chooseTitle} field={titleField} />
            </div>
            {routineId ? <RoutineFilterBadge label={routineTitle ?? routineId} onClear={clearRoutine} /> : null}
          </Rise>

          <motion.div ref={scroller} layoutScroll className={`${PAGE_SCROLLER} scroll-quiet min-h-0 flex-1 overflow-y-auto overscroll-contain pb-20`}>
            <ul className="relative flex flex-col" aria-label="Reports" onFocusCapture={(event) => drawMoreFor(event.target)}>
              <AnimatePresence mode="popLayout" custom={leaving}>
                {drawnGroups.flatMap((group) => [
                  <DayHeading
                    key={`day:${group.key}`}
                    label={group.label}
                    variants={variants}
                    order={arriving ? order++ : -1}
                    quiet={arrivesQuietly(index)}
                  />,
                  ...group.reports.map((report) => (
                    <ReportRow
                      key={report.id}
                      report={report}
                      unread={isUnread(inbox, report.id)}
                      open={report.id === openId}
                      variants={variants}
                      order={arriving ? order++ : -1}
                      quiet={arrivesQuietly(index++)}
                      onOpen={openFrom}
                    />
                  )),
                ])}
              </AnimatePresence>
            </ul>
            {/* Where the drawn rows end. Scrolling it near into view draws the next page. */}
            {rest > 0 ? (
              <div ref={more} data-report-more className="px-3 py-4 text-center text-[12px] text-muted-foreground tabular-nums">
                {rest === 1 ? '1 more report' : `${rest} more reports`}
              </div>
            ) : null}
            <AnimatePresence initial={false}>
              {list.length === 0 ? (
                <motion.p
                  key="empty"
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1, transition: tween.enter }}
                  exit={{ opacity: 0, transition: tween.exit }}
                  className="px-3 py-8 text-center text-[14px] text-muted-foreground"
                >
                  {inbox.reports.length === 0 ? 'No reports yet.' : title ? 'No report matches. Esc clears the search.' : unreadOnly ? 'Nothing unread.' : routineId ? 'No reports from this routine yet.' : category ? 'No reports in this category.' : 'No reports of this type.'}
                </motion.p>
              ) : null}
            </AnimatePresence>
            <p className="px-3 pt-6 text-[12px] text-muted-foreground">
              {sample ? "Sample data. hobkin's own reports show here once the host is connected." : 'Hobkin marks a report read when you open it or discuss it. Catch-ups also clear unread marks. You can undo a deletion for a few seconds.'}
            </p>
          </motion.div>
          {/* At the foot of the list, under the rows it is about. */}
          <NoticeLine line={line} onUndo={undoDelete} />
        </div>
      </div>
    </div>
  )
}
