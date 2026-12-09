import { CircleAlert, RotateCw } from 'lucide-react'
import { AnimatePresence, type Variants } from 'motion/react'
import { useEffect, useLayoutEffect, useMemo, useRef, type FocusEvent, type KeyboardEvent, type ReactNode, type RefObject } from 'react'
import { GITHUB_LIMIT, type GitHubConnection, type GitHubState } from '../protocol.ts'
import { pullStacks } from '#shared/review/pull-stacks.ts'
import { remembered, useScreenState } from '@/app/location.ts'
import { commitBundledCollection } from '@/app/collection-window.ts'
import { Hero, Rise } from '@/app/Reveal.tsx'
import { SCREEN_COLUMN, SCREEN_SCROLLER } from '@/app/screen-layout.ts'
import { useStops } from '@/app/stops.ts'
import { Button } from '@/components/ui/button.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { useNow } from '@/features/chat/use-now.ts'
import { rowVariants, useArriving } from '@/features/reports/list-motion.ts'
import { useStill } from '@/features/reports/still.ts'
import { waited } from '@/features/reports/time.ts'
import { hostStore, isLive, useHasHost } from '@/lib/host/index.ts'
import { useSlice } from '@/integration/use-slice.ts'
import { stagger, staggerDelay, tween } from '@/lib/motion.ts'
import { cn } from '@/lib/utils.ts'
import { rowsOf } from '@/features/work/ai-reviews.ts'
import { PageTabs, TabCount } from '@/features/work/PageTabs.tsx'
import { useReviewList } from '@/features/work/use-review-list.ts'
import { useWorkView } from '@/features/work/store.ts'
import { run } from './commands.ts'
import { OrderChoice } from './OrderChoice.tsx'
import { arrangePulls, elsewhereWords, orderIssues, PULL_LIST_LABELS, type ArrangedPulls, type PageOrder, type PullUnit } from './page-order.ts'
import { chosenTab, pageIn, projectTabs } from './project-filter.ts'
import { githubListDestination, inspectGitHubList } from './cli-navigation.ts'
import { ProjectTabs } from './ProjectTabs.tsx'
import { PullStack } from './PullStack.tsx'
import { pullSections, type PullSections } from './pull-reviews.ts'
import { GroupHeading, IssueRow, NoteRow, PullCard } from './rows.tsx'

/** The rows of the page (`rows.tsx` marks them) and the Refresh button: where the keyboard lands and returns to. */
const ROW = '[data-github-row]'
const REFRESH = '[data-github-refresh]'

/** As in the lists' own variants: how many rows wait their turn as the screen arrives. */
const MOST_IN_TURN = 10

/**
 * With Movement set to Still a row only fades, in turn as the screen arrives. The lists' own still variants leave the
 * transform out of `enter` and in `center`, and Motion then grows the row from nothing, Still or not.
 */
const STILL_ROWS: Variants = {
  enter: { opacity: 0 },
  center: (order: number = -1) => {
    const delay = order < 0 ? 0 : staggerDelay + Math.min(order, MOST_IN_TURN) * stagger
    return { opacity: 1, transition: { ...tween.enter, delay } }
  },
  gone: { opacity: 0, transition: tween.exit },
}

const DOT: Record<GitHubConnection, string> = {
  connected: 'bg-ok',
  unknown: 'bg-border-strong',
  missing: 'bg-warn',
  'signed-out': 'bg-warn',
}

/** What the page keeps of itself: its tab, the project it is narrowed to (null for All) and its order. A new visit starts here. */
export type GitHubTab = 'pulls' | 'issues'
const FIRST_VISIT: { tab: GitHubTab; project: string | null; order: PageOrder } = { tab: 'pulls', project: null, order: 'newest' }

const rowsIn = (container: HTMLElement | null): HTMLElement[] => [...(container?.querySelectorAll<HTMLElement>(ROW) ?? [])]

/** Reads GitHub again. A window with no host has nobody to ask, and its sample stays as it is. */
function refresh(): void {
  void run('github.refresh').catch(() => {})
}

/**
 * When the frame hands the keyboard to the screen, it lands on the first row, or on Refresh when there is none.
 * This runs after useStops, so it has the last word, and it moves the keyboard on from Refresh, where useStops put
 * it while the screen loaded.
 */
function useLanding(root: RefObject<HTMLDivElement | null>): void {
  useEffect(() => {
    const element = root.current
    const screen = element?.closest<HTMLElement>('[data-canvas-screen]')
    if (!element || !screen) return

    const landOnFirstRow = () => element.querySelector<HTMLElement>(ROW)?.focus({ preventScroll: true })
    const onScreenFocus = (event: Event) => {
      if (event.target === screen) landOnFirstRow()
    }
    screen.addEventListener('focus', onScreenFocus)

    const active = document.activeElement
    const placedByStops = active instanceof HTMLElement && active.matches(REFRESH)
    if (active === screen || placedByStops) landOnFirstRow()

    return () => screen.removeEventListener('focus', onScreenFocus)
  }, [root])
}

/** How gh stands, or how many pull requests wait for the user's review: in all, or in the project the page is narrowed to. */
function titleOf({ connection }: GitHubState, waiting: number, project: string | null): string {
  if (connection === 'missing') return 'gh is not installed'
  if (connection === 'signed-out') return 'gh is not signed in'
  if (connection === 'unknown') return 'Looking at GitHub'
  const where = project ? ` in ${project}` : ''
  if (waiting === 0) return `Nothing${where} waits for your review`
  if (waiting === 1) return `1 pull request${where} waits for your review`
  return `${waiting} pull requests${where} wait for your review`
}

/**
 * GitHub: the pull requests waiting for the user's review, their own pull requests with where each one's review and
 * checks stand, the others the AI reviewed, and their issues, read through gh with the login gh already has. Each pull
 * request shows its AI review (spec 032): Start AI review, how far along it is, or its level and Open review. Pull
 * requests open in Review; issues open on github.com. This file is the entry the frame mounts. Spec: 024-github.
 *
 * Keys: Up and Down walk controls, Enter opens one, `r` reads GitHub again. Left and Right switch tabs; Tab and
 * Escape are the frame's.
 */
export function GitHubScreen() {
  const root = useRef<HTMLDivElement | null>(null)
  useStops(root)
  useLanding(root)
  const github = useSlice<GitHubState>('github')
  const hasHost = useHasHost()
  const still = useStill()
  const now = useNow(true, 30_000)
  const [{ tab: savedTab, project, order: savedOrder }, remember] = useScreenState('github', FIRST_VISIT)
  const tab: GitHubTab = savedTab === 'issues' ? 'issues' : 'pulls'
  const order: PageOrder = savedOrder === 'oldest' ? 'oldest' : 'newest'
  const setTab = (next: GitHubTab) => remember({ tab: next })
  const setProject = (next: string | null) => remember({ project: next })
  const setOrder = (next: PageOrder) => remember({ order: next })
  const { work } = useWorkView()
  // Each pull request's AI review, from the host's list of reviews, or the sample's without a host.
  const reviews = useReviewList(hasHost)
  // Every other pull request the AI reviewed: the project's tab lists the most recent of its own (`pageIn`).
  const reviewListUnavailable = reviews.error !== null
  const sections = pullSections(github, rowsOf(reviews.list), { most: Number.POSITIVE_INFINITY, reviewError: reviews.error })
  const all = { sections, issues: github.issues }
  // The quick filter: All, then each project hobkin works on. A project that is no longer one falls back to All.
  const projects = projectTabs(work?.projects ?? [], all)
  const inProject = chosenTab(projects, project)
  const shown = pageIn(all, inProject)
  const narrowed = inProject?.slug ? { name: inProject.label, count: inProject.count } : null
  // Which open pull request sits on which, from everything GitHub lists, so a stack split between two lists stays one.
  const places = useMemo(() => pullStacks([...github.reviews, ...github.pulls]), [github.reviews, github.pulls])
  const arranged = arrangePulls(shown.sections, places, order)
  const issues = orderIssues(shown.issues, order)

  // Register only after React commits the actual controls. Each commit replaces the previous binding and its closure.
  useLayoutEffect(() => {
    const element = root.current
    if (!element) return
    const resolve = (target: Parameters<typeof githubListDestination>[0]) => {
      const host = hostStore.getState()
      // The throttled screen store can still be drawing a previous publication or the previous remembered selection.
      const current = { ...FIRST_VISIT, ...remembered.getState().pages.github }
      if (!isLive(host) || !host.snapshotReady || (github.sample && host.model !== 'scripted') || host.slices.github !== github || host.work !== work || current.tab !== savedTab || current.project !== project || current.order !== savedOrder) return null
      return githubListDestination(target, github, hasHost, work?.projects, projects)
    }
    return commitBundledCollection(element, {
      component: GitHubScreen,
      inspect(target, usable) {
        const wanted = resolve(target)
        if (!wanted || (wanted.tab === 'pulls' && reviewListUnavailable)) return 'unavailable'
        return inspectGitHubList(element, wanted, { tab, project, order }, inProject?.slug ?? null, projects, usable)
      },
      select(target) {
        const wanted = resolve(target)
        if (wanted && (wanted.tab !== 'pulls' || !reviewListUnavailable)) remember(wanted)
      },
    })
  })

  // Where the keyboard is in the screen: whether the screen holds it, and the place of the last row it was on.
  const keyboard = useRef({ held: false, row: 0 })

  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    keyboard.current.held = true
    const row = rowsIn(root.current).findIndex((element) => element === event.target)
    if (row >= 0) keyboard.current.row = row
  }

  const onBlur = (event: FocusEvent<HTMLDivElement>) => {
    // Focus that moves on names where it went. A control taken away from under it names nothing.
    const movedAway = event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)
    if (movedAway) keyboard.current.held = false
  }

  /** When what had the keyboard leaves the screen, the keyboard stays: on the row now in its place, or on Refresh. */
  const keepKeyboard = () => {
    const active = document.activeElement
    const lost = !active || active === document.body
    if (!keyboard.current.held || !lost) return

    const rows = rowsIn(root.current)
    const next = rows[Math.min(keyboard.current.row, rows.length - 1)] ?? root.current?.querySelector<HTMLElement>(REFRESH)
    next?.focus({ preventScroll: true })
  }

  // The lists go away at once when gh signs out, so no row's exit says so.
  useEffect(keepKeyboard, [github.connection, reviewListUnavailable])

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const modified = event.metaKey || event.ctrlKey || event.altKey || event.shiftKey
    if (event.defaultPrevented || event.nativeEvent.isComposing || modified || event.key !== 'r') return
    event.preventDefault()
    refresh()
  }

  const connected = github.connection === 'connected'
  const needsGh = github.connection === 'missing' || github.connection === 'signed-out'

  return (
    <div ref={root} data-bundled-collection-root onKeyDown={onKeyDown} onFocus={onFocus} onBlur={onBlur} className={`${SCREEN_SCROLLER} pb-16`}>
      <div className={`flex flex-col gap-6 ${SCREEN_COLUMN}`}>
        <Hero>
          <header className="px-1">
            <h1 className="eyebrow">GitHub</h1>
            <p className="mt-1 font-heading text-[26px] leading-tight font-semibold tracking-[-0.025em]">{titleOf(github, shown.sections.requested.length, narrowed?.name ?? null)}</p>
            <Status github={github} hasHost={hasHost} still={still} now={now} />
          </header>
        </Hero>
        <div className="flex flex-col gap-6">
          {/* The project filter scopes the whole page, so it sits above the page's tabs, a little closer to them than to the lists. */}
          {connected && inProject ? (
            <div className="-mb-2">
              <ProjectTabs tabs={projects} chosen={inProject} onChoose={setProject} />
            </div>
          ) : null}
          {/* The order serves both tabs, so it sits beside them, held to the row's top and right whatever the tabs' counts say. */}
          <div className="flex items-start gap-4">
            <div className="min-w-0">
              <PageTabs
                id="github"
                label="GitHub lists"
                value={tab}
                onChoose={setTab}
                tabs={[
                  { value: 'pulls', label: 'Pull requests', extra: connected && shown.sections.requested.length ? <TabCount tone="live">{shown.sections.requested.length} to review</TabCount> : null },
                  { value: 'issues', label: 'Issues', extra: connected && shown.issues.length ? <TabCount>{shown.issues.length}</TabCount> : null },
                ]}
              />
            </div>
            <div className="mt-2 ml-auto">
              <OrderChoice value={order} onChoose={setOrder} />
            </div>
          </div>
          {reviewListUnavailable && connected ? (
            <p role="alert" className="px-1 text-[13.5px] leading-snug text-bad-fg">
              Reviews are hidden because the list could not be refreshed. {reviews.error}
            </p>
          ) : null}
          {(['pulls', 'issues'] as const).map((key) => (
            <section key={key} id={`github-panel-${key}`} role="tabpanel" aria-labelledby={`github-tab-${key}`} hidden={tab !== key}>
              {connected && tab === key ? (
                <Lists tab={key} github={{ ...github, issues }} sections={shown.sections} arranged={arranged} reviewListUnavailable={reviewListUnavailable} project={narrowed} live={hasHost} still={still} now={now} onRowsLeft={keepKeyboard} />
              ) : null}
            </section>
          ))}
        </div>
        {needsGh ? (
          <Rise>
            <Connect missing={github.connection === 'missing'} />
          </Rise>
        ) : null}
      </div>
    </div>
  )
}

/** Whom gh is signed in as, or why it is not. */
function Who({ connection, login, refreshing }: GitHubState): ReactNode {
  if (connection === 'connected') {
    return (
      <span>
        Connected through gh as <span className="font-medium text-foreground">@{login}</span>
      </span>
    )
  }
  if (connection === 'unknown') return refreshing ? 'Asking gh' : 'Not known yet'
  return 'Not connected'
}

/** When gh last answered, or that it is being asked now. */
function lastRead({ connection, refreshing, refreshedAt }: GitHubState, now: number): string | null {
  if (connection === 'unknown') return null
  if (refreshing) return 'Refreshing'
  if (!refreshedAt) return null
  return `Refreshed ${waited(Date.parse(refreshedAt), now)} ago`
}

/** Who gh is signed in as, when it last read, and the way to read again. */
function Status({ github, hasHost, still, now }: { github: GitHubState; hasHost: boolean; still: boolean; now: number }) {
  const when = lastRead(github, now)
  const sampleLine = hasHost ? 'Sample data from the scripted host, which never runs gh. Start the host with --github to read GitHub.' : 'Sample data. No host is running.'

  return (
    <div className="mt-3 flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px] text-muted-foreground">
        <span className="inline-flex items-center gap-2">
          <span className={cn('size-2 rounded-full', DOT[github.connection])} aria-hidden="true" />
          <Who {...github} />
        </span>
        {when ? <span aria-live="polite">{when}</span> : null}
        <Button variant="ghost" size="sm" data-stop="" data-github-refresh="" aria-label="Refresh" aria-keyshortcuts="r" onClick={refresh} className="-ml-1">
          <RotateCw className={cn(github.refreshing && !still && 'animate-spin')} aria-hidden="true" />
          Refresh
          <Kbd>r</Kbd>
        </Button>
      </div>
      {github.sample ? <p className="text-[12px] text-muted-foreground">{sampleLine}</p> : null}
      {github.error ? (
        <p className="flex items-start gap-1.5 text-[13px] text-bad-fg">
          <CircleAlert className="mt-[3px] size-3.5 shrink-0" aria-hidden="true" />
          <span>{github.error}</span>
        </p>
      ) : null}
    </div>
  )
}

/** One group of the list: its heading, a row for each item, and a line when it is empty or holds only the most recent. */
interface Group<Item> {
  key: string
  label: string
  /** What the group holds, under its heading. */
  about?: string
  items: readonly Item[]
  /** How many the heading counts, when an item is more than one, as a stack is. Else how many items there are. */
  count?: number
  /** The row for one item, given its turn in the arrival. */
  row: (item: Item, order: number) => ReactNode
  /** What the group says when it has nothing in it. */
  empty: string
  /** GitHub found more than the group holds. */
  more: boolean
}

/** The project the page is narrowed to: its name, and how many open pull requests and issues it holds. */
interface Narrowed {
  name: string
  count: number
}

/**
 * The selected tab's groups as one list, so its pieces land one after another as the screen arrives, and a row a refresh
 * brings rises in on its own. `github` and `sections` hold what the project tab leaves, in the order chosen, and
 * `arranged` the same pull requests as the list draws them, a stack as one piece. `project` is the project tab: under
 * it the empty lines name the project, and a tab with nothing of the project's says so once. `onRowsLeft` runs once the
 * rows that left have gone.
 */
function Lists({
  tab,
  github,
  sections,
  arranged,
  reviewListUnavailable,
  project = null,
  live,
  still,
  now,
  onRowsLeft,
}: {
  tab: 'pulls' | 'issues'
  github: GitHubState
  sections: PullSections
  arranged: ArrangedPulls
  reviewListUnavailable: boolean
  project?: Narrowed | null
  live: boolean
  still: boolean
  now: number
  onRowsLeft: () => void
}) {
  const variants = useMemo(() => (still ? STILL_ROWS : rowVariants(false)), [still])
  const arriving = useArriving()

  // Every piece takes its turn in reading order: a group's heading, its rows, then its line.
  let order = 0
  const turn = () => (arriving ? order++ : -1)
  const pieces: ReactNode[] = []

  const addGroup = <Item,>({ key, label, about, items, count = items.length, row, empty, more }: Group<Item>) => {
    pieces.push(<GroupHeading key={`${key}:heading`} label={label} count={count} about={about} variants={variants} order={turn()} />)
    for (const item of items) {
      pieces.push(row(item, turn()))
    }
    if (items.length === 0) {
      pieces.push(
        <NoteRow key={`${key}:empty`} variants={variants} order={turn()}>
          {empty}
        </NoteRow>,
      )
    }
    if (more) {
      pieces.push(
        <NoteRow key={`${key}:more`} variants={variants} order={turn()}>
          The {GITHUB_LIMIT} most recently updated. GitHub has more.
        </NoteRow>,
      )
    }
  }

  /** A pull request on its own, as a card, or a stack, as one frame of its layers. */
  const unitRow = (group: string, mine: boolean) => (unit: PullUnit, order: number) =>
    unit.kind === 'stack' ? (
      <PullStack key={`${group}:${unit.key}`} unit={unit} mine={mine} live={live} now={now} variants={variants} order={order} onRowsLeft={onRowsLeft} />
    ) : (
      <PullCard key={`${group}:${unit.key}`} entry={unit.entry} place={unit.place} elsewhere={elsewhereWords(unit.elsewhere)} mine={mine} live={live} now={now} variants={variants} order={order} />
    )

  const where = project ? ` in ${project.name}` : ''
  const nothingHere = tab === 'pulls' ? sections.requested.length + sections.mine.length + sections.reviewed.length === 0 : github.issues.length === 0
  const emptyProject = project && nothingHere ? project : null

  if (emptyProject) {
    // A project with nothing under this tab says so once, instead of a line under each empty group.
    const more = tab === 'pulls' ? github.more.reviews || github.more.pulls : github.more.issues
    pieces.push(
      <NoteRow key={`${tab}:nothing`} variants={variants} order={turn()}>
        {emptyProject.count === 0 ? `Nothing open in ${emptyProject.name}.` : `No ${tab === 'pulls' ? 'pull requests' : 'issues'} in ${emptyProject.name}.`}
      </NoteRow>,
    )
    if (more) {
      pieces.push(
        <NoteRow key={`${tab}:more`} variants={variants} order={turn()}>
          The {GITHUB_LIMIT} most recently updated. GitHub has more.
        </NoteRow>,
      )
    }
  } else if (tab === 'pulls') {
    addGroup({
      key: 'reviews',
      label: PULL_LIST_LABELS.requested,
      about: 'Open pull requests that ask for your review.',
      items: arranged.requested,
      count: sections.requested.length,
      row: unitRow('reviews', false),
      empty: `Nothing${where} waits for your review.`,
      more: github.more.reviews,
    })
    addGroup({
      key: 'pulls',
      label: PULL_LIST_LABELS.mine,
      about: 'Your open pull requests, with where their review and checks stand.',
      items: arranged.mine,
      count: sections.mine.length,
      row: unitRow('pulls', true),
      empty: `You have no open pull requests${where}.`,
      more: github.more.pulls,
    })
    addGroup({
      key: 'ai',
      label: PULL_LIST_LABELS.reviewed,
      about: 'Other pull requests with a review: merged or closed since, or opened from a link. Work’s Ready for Review tab lists every review.',
      items: arranged.reviewed,
      count: sections.reviewed.length,
      row: unitRow('ai', false),
      empty: reviewListUnavailable ? 'Reviews are unavailable.' : `No other pull request${where} has a review yet.`,
      more: false,
    })
  } else {
    addGroup({
      key: 'issues',
      label: 'Your issues',
      items: github.issues,
      row: (issue, order) => <IssueRow key={`issues:${issue.url}`} issue={issue} live={live} now={now} variants={variants} order={order} />,
      empty: `No open issue${where} is assigned to you or was opened by you.`,
      more: github.more.issues,
    })
  }

  return (
    // Hide stale review content immediately, even on rows still mounted for their exit animation.
    <ul aria-label="GitHub" className={cn('relative flex flex-col gap-2', reviewListUnavailable && '[&_[data-ai-only]]:hidden [&_[data-ai-review]]:hidden')}>
      <AnimatePresence mode="popLayout" onExitComplete={onRowsLeft}>
        {pieces}
      </AnimatePresence>
    </ul>
  )
}

function Command({ children }: { children: string }) {
  return <pre className="w-fit rounded-xl bg-code-bg px-3 py-2 font-mono text-[12px] text-code-text">{children}</pre>
}

/** How to connect: install gh, or sign it in. hobkin never asks for a token. */
function Connect({ missing }: { missing: boolean }) {
  return (
    <section aria-label="Connect GitHub" className="flex flex-col gap-3 rounded-3xl bg-background p-5">
      <p className="max-w-[62ch] text-[14px] leading-relaxed">
        {missing
          ? "hobkin reads GitHub through gh, GitHub's command line tool, with the sign-in gh keeps. It only reads, and it never asks for a token."
          : 'gh is installed and not signed in to github.com. hobkin uses the sign-in gh keeps, and never asks for a token.'}
      </p>
      <div className="flex flex-col gap-1.5">
        {missing ? <Command>brew install gh</Command> : null}
        <Command>gh auth login</Command>
      </div>
      <p className="text-[13px] text-muted-foreground">
        Run {missing ? 'these' : 'it'} in Terminal, then press <Kbd>r</Kbd> to look again.
      </p>
    </section>
  )
}
