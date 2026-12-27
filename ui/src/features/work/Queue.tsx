import { Play } from 'lucide-react'
import { AnimatePresence, motion, type Variants } from 'motion/react'
import { useMemo, useState, type KeyboardEvent, type MouseEvent, type Ref } from 'react'
import { useStill } from '@/app/still.ts'
import { useView } from '@/app/view-store.ts'
import { Button } from '@/components/ui/button.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { OpenArrow } from '@/components/ui/open-arrow.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { rowLayout } from '@/features/reports/list-motion.ts'
import { useNow } from '@/features/chat/use-now.ts'
import type { IssuePickup } from '#shared/protocol/work.ts'
import type { Grade, PrMode, QueueRow, WorkProject, WorkState } from '@/lib/host/index.ts'
import { cn } from '@/lib/utils.ts'
import { discoverableProjects, isGoal, projectFacts, trackedProjects } from './projects.ts'
import { GradeChip, IssueLink, PullLink, SaidLine, SectionHeading, Segmented } from './parts.tsx'
import { outsidePaused, queueInSight, startNowLine } from './queue-rows.ts'
import { queueCount, shownBefore } from './queue-sheet.ts'
import { clickPressesRow } from './row-press.ts'
import { runWork, useWorkUi, type Said } from './store.ts'

/**
 * hobkin's queue, in hobkin's order, and the projects work mode works on. A queue row starts now, runs next, is
 * skipped or is put back, as the terminal's keys do. The preview shows runnable rows first and keeps every runnable
 * P0 in sight. A project's priority and where its finished work goes can be changed.
 */

const tokens = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

/** What Start now does, in hobkin's terms (`pickNow` in its `src/cli/work/store.mjs`). */
const START_NOW_TITLE = 'Starts it at once, as one extra worker when none is free, without waiting out the gap between starts. A pause, the budget and any stop still hold it.'

interface Shared {
  live: boolean
  variants: Variants
  /** Its turn in the screen's arrival, or -1 once the screen has arrived. */
  turn: () => number
}

/** What hobkin said of the last Start now, kept by the queue: the row may have left it as it started. */
function StartNowTold({ said }: { said: Said }) {
  const still = useStill()
  const forget = useWorkUi((state) => state.forget)
  return (
    <motion.div
      role={said.tone === 'refused' ? 'alert' : 'status'}
      data-work-queue-response={said.tone}
      className="flex items-start gap-3 rounded-2xl bg-tone-1 px-4 py-3"
      initial={still ? { opacity: 0 } : { opacity: 0, transform: 'translateY(-8px) scale(0.98)' }}
      animate={still ? { opacity: 1 } : { opacity: 1, transform: 'translateY(0px) scale(1)' }}
      exit={{ opacity: 0, transition: { duration: 0.14 } }}
      transition={{ type: 'spring', duration: 0.42, bounce: 0.14 }}
    >
      <p className={cn('min-w-0 flex-1 text-[13.5px] leading-snug', said.tone === 'refused' && 'text-bad-fg')}>{said.text}</p>
      <Button variant="ghost" size="xs" data-work-queue-dismiss="" onClick={() => forget('queue')} className="text-muted-foreground">
        Done
      </Button>
    </motion.div>
  )
}

const QUEUE_COLUMNS = 'grid grid-cols-[2rem_minmax(0,1fr)] items-center gap-x-3 @min-[34rem]:grid-cols-[2rem_minmax(0,1fr)_15rem]'

export function QueueColumns() {
  return (
    <div aria-hidden="true" className={`${QUEUE_COLUMNS} eyebrow border-b border-border py-2`}>
      <span title="Priority">Pri.</span>
      <span>Work item</span>
      <span className="hidden @min-[34rem]:block">Actions</span>
    </div>
  )
}

export function QueuedCount({ count, total }: { count: number; total: number }) {
  return (
    <span title="Queued in this view out of all queued work" className="text-[12px] whitespace-nowrap text-muted-foreground tabular-nums">
      <strong className="font-semibold text-sun-fg dark:text-[#fff4c8]">{count}</strong> of {Math.max(total, count)}
    </span>
  )
}

export function QueueSection({ work, totalQueued, live, variants, turn, only, onShowAll, preview }: { totalQueued: number; preview?: boolean; work: Pick<WorkState, 'queue' | 'queued' | 'projects' | 'enabled'>; /** The name of the one project the page shows, when it does. */ only?: string; /** Opens the sheet that lists every row. */ onShowAll: () => void } & Shared) {
  const told = useWorkUi((state) => state.said['queue'])
  // A paused project starts nothing, so its rows leave the queue until it is switched back on.
  const pausedSlugs = useMemo(() => new Set(work.projects.filter(({ paused }) => paused).map(({ slug }) => slug)), [work.projects])
  const { rows: queue, paused } = useMemo(() => outsidePaused(work.queue, pausedSlugs), [work.queue, pausedSlugs])
  // The page keeps to its first rows. The sheet has all of them, as the control says.
  const { rows } = queueInSight(queue, false)
  const urgent = queue.filter(({ grade, skipped }) => grade === 'P0' && !skipped).length
  const waiting = queue.filter(({ skipped }) => !skipped).length
  // hobkin counts the paused projects' waiting rows in its queue too, and can count more than the rows it lists.
  const pausedWaiting = work.queue.filter(({ skipped }) => !skipped).length - waiting
  const queued = Math.max(waiting, work.queued - pausedWaiting)
  const all = queueCount(work)

  return (
    <section aria-label="Queue" data-work-section="queue" tabIndex={-1} className="@container flex flex-col gap-2">
      <header className="flex flex-wrap items-baseline gap-2.5 font-heading text-[12px] leading-4">
        <h2 className="font-semibold tracking-[0.08em] uppercase">Queue</h2>
        {preview && only ? <span className="text-muted-foreground">Preview · {waiting} waiting here</span> : <QueuedCount count={queued} total={totalQueued} />}
        {urgent ? <span className="text-xs font-medium text-bad-fg">{urgent} P0</span> : null}
      </header>
      <AnimatePresence>{told ? <StartNowTold key={told.text} said={told} /> : null}</AnimatePresence>
      {rows.length ? (
        <div>
          <QueueColumns />
          <ul className="relative flex flex-col divide-y divide-border">
            <AnimatePresence mode="popLayout">
              {rows.map((row) => (
                <QueueItem key={row.key} row={row} live={live} variants={variants} order={turn()} />
              ))}
            </AnimatePresence>
          </ul>
        </div>
      ) : (
        <p className="text-[13.5px] text-muted-foreground">{preview ? 'No active rows in this preview. Open the full queue to check.' : paused ? 'Only paused work is listed.' : only ? `Nothing is queued for ${only}.` : work.enabled ? 'Nothing is queued. The next look comes round by itself.' : 'Nothing is queued.'}</p>
      )}
      {shownBefore(rows.length, all) || paused > 0 || live ? (
        <footer className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border pt-2 text-xs text-muted-foreground">
          {shownBefore(rows.length, all) || paused > 0 ? <span>{rows.length} of {all} items shown</span> : null}
          {shownBefore(rows.length, all) || live ? (
            <Button variant="ghost" size="sm" data-stop="" data-work-queue="" aria-haspopup="dialog" aria-keyshortcuts="q" onClick={onShowAll} className="text-muted-foreground">
              {preview && only ? 'Open full queue' : shownBefore(rows.length, all) ? `Show all ${all}` : 'Open queue'}
              <Kbd>Q</Kbd>
            </Button>
          ) : null}
          {paused > 0 ? (
            <span className="text-[12.5px] text-muted-foreground">
              {paused} on {pausedSlugs.size === 1 ? 'a paused project' : 'paused projects'}
            </span>
          ) : null}
        </footer>
      ) : null}
    </section>
  )
}

function QueueItem({ row, live, variants, order }: { row: QueueRow; live: boolean; variants: Variants; order: number }) {
  const still = useStill()
  return (
    <motion.li layout={still ? false : 'position'} variants={variants} custom={order} initial="enter" animate="center" exit="gone" transition={rowLayout} className="relative">
      <QueueRowCard row={row} live={live} />
    </motion.li>
  )
}

/**
 * One queue row with what hobkin said of its last action. On the page it is one of the screen's stops, which Left and
 * Right walk along. In the queue sheet it is not, since the sheet has the keyboard: its buttons are reached with Tab.
 */
export function QueueRowCard({ row, live, sheet = false }: { row: QueueRow; live: boolean; sheet?: boolean }) {
  const busy = useWorkUi((state) => Boolean(state.busy[row.key]))
  const said = useWorkUi((state) => state.said[row.key])
  const act = (action: 'run' | 'skip' | 'back') => void runWork({ do: 'queue', key: row.key, action }, { live, place: row.key })
  const primary = row.skipped ? () => act('back') : () => act('run')
  const [starting, setStarting] = useState(false)
  // The row's buttons are reached along the row on the page, and by Tab in the sheet.
  const reach = sheet ? undefined : -1
  const mark = sheet ? {} : { 'data-work-item': '', 'data-work-main': '', 'data-stop': '', 'data-queue-row': row.key }
  const control = sheet ? {} : { 'data-row-control': '' }

  const startNow = async () => {
    setStarting(true)
    const answer = await runWork({ do: 'queue', key: row.key, action: 'now' }, { live, place: row.key })
    setStarting(false)
    // The row may leave the queue as it starts, so what hobkin said is the queue's to keep.
    const { forget, note } = useWorkUi.getState()
    forget(row.key)
    note('queue', startNowLine(row.title, answer))
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Enter on the row runs it next, as Enter does in the terminal, or puts a skipped row back.
    if (event.target !== event.currentTarget || event.key !== 'Enter') return
    event.preventDefault()
    if (!busy) primary()
  }
  // A click selects the row: it takes the keyboard, so Enter, Left and Right act on it next (053).
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    if (clickPressesRow(event)) event.currentTarget.focus({ preventScroll: true })
  }

  const words = row.skipped ? 'skipped' : row.waiting ? `waiting: ${row.waiting}` : row.why
  const cost = row.tokens ? `~${tokens.format(row.tokens).toLowerCase()}` : null

  return (
    <>
      <div
        {...mark}
        tabIndex={-1}
        role="group"
        data-sheet-row={sheet ? row.key : undefined}
        data-work-queue-slug={sheet ? row.slug ?? '' : undefined}
        aria-label={`${row.grade ?? ''} ${row.project}: ${row.title}. ${words ?? ''}. Enter ${row.skipped ? 'puts it back' : 'runs it next'}.`}
        onKeyDown={onKeyDown}
        onClick={onClick}
        className={cn(
          QUEUE_COLUMNS,
          'pressable group min-h-12 scroll-mt-[124px] scroll-mb-6 gap-y-1 rounded-lg py-2 outline-offset-[-2px] transition-colors duration-[160ms] ease-[ease]',
          // Selected by a click as by the keyboard, so the row shows it has the keyboard either way.
          'focus:bg-surface-2',
          row.skipped && 'text-muted-foreground',
        )}
      >
        <span>
          <GradeChip grade={row.grade} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-2">
            <span className="truncate text-[13.5px] leading-snug font-medium">
              <span className="text-muted-foreground">{row.project}:</span> {row.title}
            </span>
            <IssueLink issue={row.issue} />
            <PullLink url={row.pr} />
            {row.picked && !row.skipped ? <span className="eyebrow shrink-0 text-sun-fg">Picked</span> : null}
          </span>
          <span className={cn('mt-0.5 block truncate text-[12px]', row.waiting && !row.skipped ? 'text-warn-fg' : 'text-muted-foreground')}>
            {[words, cost].filter(Boolean).join(' · ')}
          </span>
        </span>
        <span className="col-start-2 flex flex-wrap items-center gap-1 @min-[34rem]:col-start-3">
          {row.skipped ? (
            <Button variant="outline" size="sm" tabIndex={reach} {...control} disabled={busy} focusableWhenDisabled onClick={() => act('back')}>
              Put back
            </Button>
          ) : (
            <>
              <Button variant="outline" size="sm" tabIndex={reach} {...control} disabled={busy} focusableWhenDisabled title={START_NOW_TITLE} onClick={() => void startNow()}>
                <Play aria-hidden="true" />
                {busy && starting ? 'Starting…' : 'Start now'}
              </Button>
              <Button variant="outline" size="sm" tabIndex={reach} {...control} disabled={busy} focusableWhenDisabled onClick={() => act('run')}>
                Run next
              </Button>
              <Button variant="ghost" size="sm" tabIndex={reach} {...control} disabled={busy} focusableWhenDisabled onClick={() => act('skip')} className="text-muted-foreground">
                Skip
              </Button>
            </>
          )}
        </span>
      </div>
      {/* What hobkin said of Run next, Skip or Put back, or why it could not. Start now's line is the queue's. */}
      {said ? (
        <SaidLine tone={said.tone} data-work-queue-row-response={row.key} data-work-queue-response-tone={said.tone} className="pb-2 pl-[2.75rem]">
          {said.text}
        </SaidLine>
      ) : null}
    </>
  )
}

const PRIORITIES: readonly { value: Grade; label: string }[] = [
  { value: 'P0', label: 'P0' },
  { value: 'P1', label: 'P1' },
  { value: 'P2', label: 'P2' },
  { value: 'P3', label: 'P3' },
]

/** Where a project's finished work goes, in hobkin's terms (`prModes`). */
const LANDINGS: readonly { value: PrMode; label: string }[] = [
  { value: 'off', label: 'Local branch' },
  { value: 'draft', label: 'Draft PR' },
  { value: 'published', label: 'PR' },
]

/** Which of a project's open GitHub issues hobkin files as work by itself, every 15 minutes (`issueModes` in hobkin). */
const PICKUPS: readonly { value: IssuePickup; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'labeled', label: 'Labeled hobkin' },
  { value: 'all', label: 'All' },
]

/** A project's facts, the one part of its row that follows the clock: when work mode looks at it next. */
function Facts({ project }: { project: WorkProject }) {
  const now = useNow(true, 30_000)
  return projectFacts(project, now)
}

export function ProjectsSection({ work, live, variants, turn, onDiscover, discoverRef, onNewProject, newProjectRef }: { work: Pick<WorkState, 'projects' | 'folder'>; onDiscover: () => void; discoverRef: Ref<HTMLButtonElement>; onNewProject: () => void; newProjectRef: Ref<HTMLButtonElement> } & Shared) {
  const tracked = trackedProjects(work.projects)
  const waiting = discoverableProjects(work.projects)
  const proposed = waiting.filter(({ state }) => state === 'proposed').length

  return (
    <section aria-label="Projects" className="flex flex-col gap-2">
      <SectionHeading className="pl-0" label="Projects" count={`${tracked.length} taken`}>
        <Button ref={newProjectRef} variant="ghost" size="sm" data-stop="" data-new-project="" className="ml-auto text-muted-foreground" onClick={onNewProject}>
          New project
        </Button>
        <Button ref={discoverRef} variant="ghost" size="sm" data-stop="" data-work-discover="" className="text-muted-foreground" onClick={onDiscover}>
          Discover projects{waiting.length ? ` · ${waiting.length}${proposed ? `, ${proposed} proposed` : ''}` : ''}
        </Button>
      </SectionHeading>
      {tracked.length ? (
        <ul className="relative flex flex-col gap-2">
          <AnimatePresence mode="popLayout">
            {tracked.map((project) => (
              <ProjectItem key={project.slug} project={project} live={live} variants={variants} order={turn()} />
            ))}
          </AnimatePresence>
        </ul>
      ) : (
        <p className="text-[13.5px] leading-relaxed text-muted-foreground">
          {work.folder ? `No project is taken yet. Discover projects lists what hobkin found in ${work.folder}, to take or skip.` : 'hobkin proposes the projects it finds once work mode is on. Discover projects lists them.'}
        </p>
      )}
    </section>
  )
}

const STATE_WORDS: Record<Exclude<WorkProject['state'], 'chosen'>, string> = {
  proposed: 'Proposed',
  skipped: 'Skipped',
  dropped: 'Dropped',
}

/**
 * A project hobkin knows and does not work on: a proposal waits for the user's yes or no, as y and n answer it in
 * the terminal, and a project left alone can be taken again. Enter on the row takes it.
 */
export function ProposalItem({ project, live, variants, order }: { project: WorkProject; live: boolean; variants: Variants; order: number }) {
  const still = useStill()
  const busy = useWorkUi((state) => Boolean(state.busy[project.slug]))
  const said = useWorkUi((state) => state.said[project.slug])
  const answer = (answer: 'take' | 'skip') => void runWork({ do: 'proposal', slug: project.slug, answer }, { live, place: project.slug })
  // A host older than this screen sends no state: the row still draws, with a neutral word.
  const standing = project.state === 'chosen' ? 'Taken' : (STATE_WORDS[project.state as keyof typeof STATE_WORDS] ?? 'Known')

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.key !== 'Enter') return
    event.preventDefault()
    if (!busy) answer('take')
  }

  return (
    <motion.li layout={still ? false : 'position'} variants={variants} custom={order} initial="enter" animate="center" exit="gone" transition={rowLayout} className="relative">
      <div
        data-work-item=""
        data-work-main=""
        data-stop=""
        tabIndex={-1}
        role="group"
        data-world-project={project.slug}
        aria-label={`${project.name}, ${standing.toLowerCase()}, ${project.level}. Enter takes it.`}
        onKeyDown={onKeyDown}
        className="flex scroll-mt-[124px] scroll-mb-6 flex-wrap items-center gap-x-4 gap-y-2 rounded-3xl border border-dashed border-border px-5 py-3.5 outline-offset-[-2px] focus-visible:bg-surface-2"
      >
        <div className="min-w-[180px] flex-1">
          <p className="flex items-baseline gap-2 font-heading text-[15px] leading-tight font-semibold tracking-[-0.015em]">
            {project.name}
            <span className="eyebrow">{standing}</span>
          </p>
          <p className="mt-1 text-[12.5px] leading-snug text-muted-foreground">{project.level}</p>
        </div>
        <span className="flex shrink-0 items-center gap-1">
          <Button variant="outline" size="sm" tabIndex={-1} data-row-control="" disabled={busy} focusableWhenDisabled onClick={() => answer('take')}>
            Take it
          </Button>
          {project.state === 'proposed' ? (
            <Button variant="ghost" size="sm" tabIndex={-1} data-row-control="" disabled={busy} focusableWhenDisabled onClick={() => answer('skip')} className="text-muted-foreground">
              Skip
            </Button>
          ) : null}
        </span>
      </div>
      {said?.tone === 'refused' ? (
        <SaidLine tone="refused" className="px-5 pt-1.5">
          {said.text}
        </SaidLine>
      ) : null}
    </motion.li>
  )
}

function ProjectItem({ project, live, variants, order }: { project: WorkProject; live: boolean; variants: Variants; order: number }) {
  const still = useStill()
  const busy = useWorkUi((state) => Boolean(state.busy[project.slug]))
  const said = useWorkUi((state) => state.said[project.slug])
  const place = { live, place: project.slug }
  // The row opens the project's page, on a click and on Enter (053). Its switch and choices keep to themselves.
  const open = () => useView.getState().openProject(project.slug)
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.key !== 'Enter') return
    event.preventDefault()
    open()
  }
  const onClick = (event: MouseEvent<HTMLDivElement>) => {
    if (clickPressesRow(event)) open()
  }

  return (
    <motion.li layout={still ? false : 'position'} variants={variants} custom={order} initial="enter" animate="center" exit="gone" transition={rowLayout} className="relative">
      <div
        data-world-project={project.slug}
        data-stop=""
        data-work-item=""
        data-work-main=""
        tabIndex={-1}
        role="group"
        aria-label={`${project.name}. A click or Enter opens its page.`}
        onKeyDown={onKeyDown}
        onClick={onClick}
        className="pressable flex scroll-mt-[124px] flex-wrap items-center gap-x-6 gap-y-3 rounded-3xl bg-background px-5 py-4 outline-offset-2"
      >
        {/* Work mode on this project alone. Off, its running agents finish and nothing new starts there; the rest of work mode carries on. */}
        <Switch
          aria-label={`Work mode on ${project.name}`}
          checked={!project.paused}
          disabled={busy}
          onCheckedChange={(on) => void runWork({ do: 'paused', slug: project.slug, paused: !on }, place)}
        />
        <div className={cn('min-w-[180px] flex-1', project.paused && 'text-muted-foreground')}>
          <p className="flex items-baseline gap-2 font-heading text-[15px] leading-tight font-semibold tracking-[-0.015em]">
            {project.name}
            {project.paused ? <span className="eyebrow">Paused</span> : null}
          </p>
          <p className="mt-1 text-[12.5px] leading-snug text-muted-foreground">{project.paused ? 'Nothing new starts here until you switch it back on.' : <Facts project={project} />}</p>
          {project.lookError ? <p className="mt-1 text-[12.5px] leading-snug text-bad-fg">Last look failed: {project.lookError}</p> : null}
        </div>
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <div className="flex items-center gap-2">
            <span className="eyebrow">Priority</span>
            <Segmented
              label={`Priority of ${project.name}`}
              name={`priority-${project.slug}`}
              value={project.priority}
              options={PRIORITIES}
              disabled={busy}
              onChoose={(priority) => void runWork({ do: 'priority', slug: project.slug, priority }, place)}
            />
          </div>
          {/* A goal has no pull request or issue to set: its work happens in its folder. */}
          {isGoal(project) ? null : (
            <>
          <div className="flex items-center gap-2">
            <span className="eyebrow">Finished work</span>
            <Segmented
              label={`Where finished work on ${project.name} goes`}
              name={`prs-${project.slug}`}
              value={project.prMode}
              options={LANDINGS}
              disabled={busy}
              onChoose={(prs) => void runWork({ do: 'prs', slug: project.slug, prs }, place)}
            />
          </div>
          <div className="flex items-center gap-2">
            <span className="eyebrow">Pick up issues</span>
            <Segmented
              label={`Which open GitHub issues ${project.name} files as work by itself`}
              name={`issues-${project.slug}`}
              value={project.issues ?? 'off'}
              options={PICKUPS}
              disabled={busy}
              onChoose={(issues) => void runWork({ do: 'issues', slug: project.slug, issues }, place)}
            />
          </div>
            </>
          )}
        </div>
        <OpenArrow className="ml-auto" />
      </div>
      {said?.tone === 'refused' ? (
        <SaidLine tone="refused" className="px-5 pt-1.5">
          {said.text}
        </SaidLine>
      ) : null}
    </motion.li>
  )
}
