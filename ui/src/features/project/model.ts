import type { DecidedChange, WorkMetrics } from '#shared/protocol/metrics.ts'
import type { FinishedChange, Grade, ModelFact, PrMode, ProjectState, WorkGoal, WorkProject, WorkState, YoloProject, YoloState } from '#shared/protocol/work.ts'
import type { AssessmentStatus } from '#shared/review/assessment.ts'
import { shownAsRow, type ReviewList } from '#shared/review/status.ts'
import { SERIES_COLOR, type DaySeries } from '../numbers/chart-kit.ts'
import { dayWords, lastDays, localDay, TILE_DAYS, workTiles, type Tile } from '../numbers/format.ts'
import { READ_WORDS, type MetricsReadState } from '../numbers/metrics-store.ts'
import { finishedReviewId } from '../review/entry.ts'
import { stateOf } from '../work/ai-reviews.ts'
import { needsFirst } from '../work/finished-cards.ts'
import { isGoal } from '../work/projects.ts'
import { oldestAtOf } from '../work/work-tiles.ts'
import { inPlace, readinessRow, stillToSetUp, waitingChange, type PartRow, type ReadinessTone } from '../work/yolo-page.ts'
import type { GuideRead } from './run-guide.ts'

/**
 * One project's page as data (_specs/053-work-control-room, "A page for each project"): what each section shows, read
 * from what the window already knows (Work's state, YOLO mode, the numbers, the AI reviews and the agents at work). It
 * adds no rule of its own, so the page shows nothing Work does not know. Pure, so it is tested without a window.
 */

/** Where each section sits on the page, so the flow's numbers can bring it into view. */
export const SECTION_ID = {
  goals: 'project-goals',
  waiting: 'project-waiting',
  atWork: 'project-at-work',
  queue: 'project-queue',
  merged: 'project-merged',
  models: 'project-models',
  readiness: 'project-readiness',
  runGuide: 'project-run-guide',
} as const

/** The most merges Merged lately lists. The rest are counted under it. */
export const MERGED_SHOWN = 10

/** An agent as the page reads it: the agents list's own fields, so a row needs nothing else. */
export interface AgentLike {
  id: string
  title: string
  /** For a work agent, its project's slug. */
  project: string
  doing: string
  kind: 'work' | 'routine' | 'session'
  hue: number
  asks?: string
}

/** This project's AI reviews, as the list the host keeps says them (`review.list`). */
export interface ProjectReviews {
  /** Each of its finished changes the list has, by item: the review's answer, or where it stands. */
  items: Record<string, { answer: AssessmentStatus | null; head: string | null }>
  counts: { running: number; ready: number; failed: number }
}

export interface ProjectInput {
  slug: string
  work: WorkState | null
  /** YOLO mode, or null from a host that does not say. */
  yolo: YoloState | null
  /** The last 30 days of numbers, or null while there are none. */
  metrics: WorkMetrics | null
  metricsState: MetricsReadState
  /** Its AI reviews (`reviewsOf`), or null while the list has not come. */
  reviews: ProjectReviews | null
  /** The agents at work now. The page's At work section reads them itself, so the rest of it never waits on them. */
  agents?: readonly AgentLike[]
  /** Its run guide as read so far (`work.guide.read`). Missing while it has not been read. */
  runGuide?: GuideRead
  live: boolean
  /** The time the page is drawn at, for how long its oldest change has waited. Now unless given. */
  now?: number
}

export interface Heading {
  slug: string
  name: string
  priority: Grade
  prMode: PrMode
  /** Where its finished work goes, in a word or two: "Draft PRs". */
  prWords: string
  /** The model and how hard it thinks, in hobkin's word. */
  level: string
  paused: boolean
  /** How ready it is for YOLO mode, as its chip says it. Null when YOLO mode does not know it. */
  yolo: { label: string; tone: ReadinessTone; title: string } | null
  /** Its repository on GitHub, `owner/name`, when it has one. */
  repo: string | null
  lookError: string | null
}

export interface TilesView {
  tiles: Tile[]
  /** The numbers are being read for the first time: the tiles keep their boxes and say so. */
  loading: boolean
  /** Why the numbers are missing or old, in a line. Null when they are as they should be. */
  note: string | null
}

/** The four numbers from queued to merged. Merged is null while there are no numbers. */
export interface Flow {
  queued: number
  working: number
  waiting: number
  merged: number | null
}

/** A section's rows, and the one line it says when it has none. */
export interface Section<Row> {
  rows: Row[]
  empty: string
}

export interface WaitingRow {
  key: string
  item: string
  title: string
  grade: Grade | null
  /** Why it waits, in hobkin's words. */
  why: string
  /** It is in "Needs you" or "Left for you": no group's yes carries it. */
  needsYou: boolean
  /** "64 lines · 4 files", when the survey read it. */
  size: string | null
  /** Its AI review at the commit it is at, when the list has one. */
  answer: AssessmentStatus | null
  /** The review it opens. */
  review: string | null
}

export interface AgentRow {
  id: string
  title: string
  doing: string
  /** What it waits on the user for. */
  asks: string | null
  hue: number
}

export interface QueueLine {
  key: string
  title: string
  grade: Grade | null
  /** Why it is queued, what it waits on, or that it was skipped. */
  words: string
  /** About how many tokens it takes: "~180k". */
  cost: string | null
  skipped: boolean
  picked: boolean
  /** It waits on something before it can start. */
  waits: boolean
}

export interface QueueSection extends Section<QueueLine> {
  /** A row opens its row on Work. Not while the project is paused: Work leaves a paused project's rows out. */
  opens: boolean
  note: string | null
}

export interface MergedLine {
  item: string
  title: string
  /** The day: "Today", "Yesterday", "Sat, Nov 14". */
  when: string
  outcome: DecidedChange['outcome']
  /** "by itself", "by you" or "declined". */
  words: string
  /** How often it was sent back first, or null when never. */
  sentBack: string | null
  /** The commit it merged at, short. */
  head: string | null
  /** The general rate YOLO mode merged it at, for a merge by itself whose ledger says. */
  rate: number | null
  /** The review it opens: only one the window knows, since opening an unknown one would prepare a new review. */
  review: string | null
}

export type MergedSection =
  /** `count` says how many merged and were declined in the period, beside the heading. */
  | { kind: 'list'; rows: MergedLine[]; more: number; count: string; empty: string }
  | { kind: 'days'; days: string[]; series: DaySeries[]; line: DaySeries; figure: string; note: string }
  | { kind: 'none'; note: string }

export type ReadinessSection =
  | {
      known: true
      state: string
      tone: ReadinessTone
      detail: string
      /** When its readiness was last recorded, as an ISO time; the section says it in words, following the clock. */
      checkedAt: string | null
      groups: { heading: string; rows: PartRow[] }[]
      inPlace: string | null
      yoloOn: boolean
    }
  | { known: false; empty: string }

export interface TakenPage {
  kind: 'taken'
  heading: Heading
  tiles: TilesView
  flow: Flow
  /** The goals the user wrote for it, oldest first (080-project-goals). */
  goals: readonly WorkGoal[]
  waiting: Section<WaitingRow>
  atWork: Section<AgentRow>
  queue: QueueSection
  merged: MergedSection
  models: { facts: ModelFact[]; empty: string }
  readiness: ReadinessSection
  /** Its run guide (_specs/068-run-guide). Null for a goal, which has none. */
  runGuide: GuideRead | null
}

export type ProjectPage =
  | { kind: 'unknown'; name: string; line: string }
  | { kind: 'not-taken'; name: string; state: string; line: string }
  | TakenPage

const PR_WORDS: Record<PrMode, string> = { off: 'Local branches', draft: 'Draft PRs', published: 'PRs' }
const STATE_WORDS: Record<Exclude<ProjectState, 'chosen'>, string> = { proposed: 'Proposed', skipped: 'Skipped', dropped: 'Dropped' }
const OUTCOME_WORDS: Record<DecidedChange['outcome'], string> = { 'merged-by-itself': 'by itself', 'merged-by-you': 'by you', declined: 'declined' }

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

/** This project's part of the AI reviews list: each of its finished changes' reviews, and how many run, are ready or failed. */
export function reviewsOf(list: ReviewList, slug: string): ProjectReviews {
  const items: ProjectReviews['items'] = {}
  const counts = { running: 0, ready: 0, failed: 0 }
  for (const review of list.reviews) {
    if (review.kind !== 'change' || review.project !== slug) continue
    const state = shownAsRow(review) ? stateOf(review) : null
    // One that never ran and waits for nothing is no review the window can open.
    if (!state) continue
    // A merge that failed is counted by what its review does, as the list does.
    if (state.kind === 'reviewing') counts.running += 1
    else if (state.kind !== 'waits') counts[state.kind] += 1
    const item = review.id.split(':').at(-1)!
    items[item] = { answer: review.assessment ?? null, head: review.assessment?.head ?? review.head ?? null }
  }
  return { items, counts }
}

/** Its work agents, the ones waiting for the user first. A routine and the user's own hobkins are no project's work. */
export function atWorkOf(agents: readonly AgentLike[], slug: string): AgentRow[] {
  const own = agents.filter((agent) => agent.kind === 'work' && agent.project === slug)
  const waitingFirst = [...own.filter(({ asks }) => asks), ...own.filter(({ asks }) => !asks)]
  return waitingFirst.map(({ id, title, doing, asks, hue }) => ({ id, title, doing, asks: asks ?? null, hue }))
}

/** The heading's YOLO chip: where its readiness stands in a word or two, and why in its title. */
function yoloChipOf(readiness: ReturnType<typeof readinessOf>, yoloOn: boolean): Heading['yolo'] {
  const state = `${readiness.state.charAt(0).toLowerCase()}${readiness.state.slice(1)}`
  return {
    label: `YOLO ${state}`,
    tone: readiness.tone,
    title: `${yoloOn ? '' : 'YOLO mode is off. '}${readiness.detail}`,
  }
}

function headingOf(project: WorkProject, yolo: YoloState | null, workOn: boolean, finished: WorkState['finished']): Heading {
  const ready = yolo?.projects.find(({ slug }) => slug === project.slug)
  const chip = ready ? yoloChipOf(readinessOf(ready, workOn, finished), Boolean(yolo?.on)) : null
  return {
    slug: project.slug,
    name: project.name,
    priority: project.priority,
    prMode: project.prMode,
    prWords: PR_WORDS[project.prMode] ?? project.prMode,
    level: project.level,
    paused: project.paused,
    yolo: chip,
    repo: project.repo ?? null,
    lookError: project.lookError,
  }
}

/** Where its readiness stands, as the YOLO page's row says it. The time it was checked is the section's to say, as it follows the clock. */
function readinessOf(project: YoloProject, workOn: boolean, finished: WorkState['finished']) {
  const { state, tone, detail } = readinessRow(project, { workOn, now: 0, zone: 'UTC', waiting: waitingChange(project, finished) })
  return { state, tone, detail }
}

function sizeOf(change: FinishedChange): string | null {
  if (!change.size) return null
  return `${plural(change.size.lines, 'line')} · ${plural(change.size.files, 'file')}`
}

function waitingOf(work: WorkState, slug: string, reviews: ProjectReviews | null, live: boolean): WaitingRow[] {
  return needsFirst(work.finished).flatMap(({ name, changes }) =>
    changes
      .filter((change) => change.slug === slug)
      .map((change) => {
        const known = reviews?.items[change.item]
        // An answer for an older commit says nothing of this one, as on its card.
        const atThisCommit = change.head === null || known?.head === null || known?.head === change.head
        const answer = known?.answer && atThisCommit ? known.answer : null
        return {
          key: change.key,
          item: change.item,
          title: change.title,
          grade: change.grade,
          why: change.reason,
          needsYou: name === 'needs' || name === 'left',
          size: sizeOf(change),
          answer,
          review: finishedReviewId(change, live),
        }
      }),
  )
}

function queueOf(work: WorkState, project: WorkProject): QueueSection {
  const rows = work.queue
    .filter((row) => row.slug === project.slug)
    .map((row) => ({
      key: row.key,
      title: row.title,
      grade: row.grade,
      words: row.skipped ? 'skipped' : row.waiting ? `waiting: ${row.waiting}` : (row.why ?? ''),
      cost: row.tokens ? `~${compact.format(row.tokens).toLowerCase()}` : null,
      skipped: row.skipped,
      picked: row.picked,
      waits: Boolean(row.waiting) && !row.skipped,
    }))
  return {
    rows,
    empty: project.paused ? 'Nothing is queued here, and nothing new starts while it is paused.' : 'Nothing is queued here.',
    opens: !project.paused,
    note: project.paused && rows.length ? 'Paused: nothing here starts until you resume it.' : null,
  }
}

function sentBackWords(times: number): string | null {
  if (times <= 0) return null
  if (times === 1) return 'sent back once'
  return `sent back ${times} times`
}

/** Merged lately from a host that sends no list of decided changes: the project's merges by day stand in for it. */
function mergedByDayOf(metrics: WorkMetrics, slug: string): MergedSection {
  const days = lastDays(metrics.projects.find((project) => project.slug === slug)?.days ?? [], TILE_DAYS)
  const pick = (count: (day: (typeof days)[number]) => number) => days.map(count)
  const merged = days.reduce((total, day) => total + day.mergedByItself + day.mergedByYou, 0)
  return {
    kind: 'days',
    days: days.map((day) => day.day),
    series: [
      { key: 'itself', label: 'by itself', color: SERIES_COLOR.itself, values: pick((day) => day.mergedByItself) },
      { key: 'you', label: 'by you', color: SERIES_COLOR.you, values: pick((day) => day.mergedByYou) },
    ],
    line: { key: 'declined', label: 'declined', color: SERIES_COLOR.declined, values: pick((day) => day.declined) },
    figure: merged ? `${merged} merged` : 'nothing merged yet',
    note: 'The list of each merge needs a newer host. These are its merges by day.',
  }
}

function mergedOf(input: ProjectInput, yolo: YoloProject | undefined, reviews: ProjectReviews | null): MergedSection {
  const { metrics, metricsState, slug, live } = input
  if (!metrics) return { kind: 'none', note: READ_WORDS[metricsState] ?? READ_WORDS.failed! }
  if (!metrics.decided) return mergedByDayOf(metrics, slug)

  const rates = new Map((yolo?.merged ?? []).map((merge) => [merge.item, merge.rate]))
  const own = metrics.decided
    .filter((change) => change.slug === slug)
    .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at))
  const rows = own.slice(0, MERGED_SHOWN).map(
    (change): MergedLine => ({
      item: change.item,
      title: change.title,
      when: dayWords(localDay(Date.parse(change.at)), metrics.to),
      outcome: change.outcome,
      words: OUTCOME_WORDS[change.outcome],
      sentBack: sentBackWords(change.sentBack),
      head: change.head ?? null,
      rate: change.outcome === 'merged-by-itself' ? (rates.get(change.item) ?? null) : null,
      review: !live ? 'sample' : reviews?.items[change.item] ? finishedReviewId(change, live) : null,
    }),
  )
  const declined = own.filter(({ outcome }) => outcome === 'declined').length
  const count = `${own.length - declined} merged${declined ? ` · ${declined} declined` : ''}`
  return { kind: 'list', rows, more: own.length - rows.length, count, empty: 'Nothing merged or declined here in 30 days.' }
}

function tilesOf(input: ProjectInput, waiting: readonly WaitingRow[]): TilesView {
  const { metrics, metricsState, slug, reviews } = input
  const days = metrics ? (metrics.projects.find((project) => project.slug === slug)?.days ?? []) : null
  // How long its oldest change has waited, as Work's tile says it, when each of its changes says when hobkin last wrote it.
  const own = (input.work?.finished ?? []).map((group) => ({ ...group, changes: group.changes.filter((change) => change.slug === slug) }))
  const oldestAt = oldestAtOf({ finished: own })
  const oldestMs = oldestAt === null ? null : Math.max(0, (input.now ?? Date.now()) - oldestAt)
  const tiles = workTiles({ days, waiting: { count: waiting.length, oldestMs }, reviews: reviews?.counts ?? null, tokens: null, merged: 'period' })
  // Without a time for the oldest, the tile says what kind of wait they are.
  if (waiting.length && oldestMs === null) {
    const needs = waiting.filter(({ needsYou }) => needsYou).length
    tiles[0] = { ...tiles[0]!, context: `${needs} need${needs === 1 ? 's' : ''} you · ${waiting.length - needs} ready` }
  }
  return { tiles, loading: metricsState === 'loading' && !metrics, note: tilesNote(metricsState, metrics) }
}

/** Why the tiles' numbers are missing or old, in a line, or null when they are as they should be. */
function tilesNote(state: MetricsReadState, metrics: WorkMetrics | null): string | null {
  if (state === 'older-host') return READ_WORDS['older-host']
  if (state === 'failed') return metrics ? 'The last read failed. These are the numbers read before it.' : READ_WORDS.failed
  if (metrics?.gaps.length) return `Not counted: ${metrics.gaps.join('; ')}. The rest still counts.`
  return null
}

function readinessSectionOf(yolo: YoloState | null, project: YoloProject | undefined, workOn: boolean, finished: WorkState['finished']): ReadinessSection {
  if (!yolo) return { known: false, empty: 'This hobkin does not say how YOLO mode stands.' }
  if (!project) return { known: false, empty: 'YOLO mode has not looked at this project yet.' }
  return {
    known: true,
    ...readinessOf(project, workOn, finished),
    checkedAt: project.checkedAt ?? null,
    groups: stillToSetUp(project),
    inPlace: inPlace(project),
    yoloOn: yolo.on,
  }
}

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b)

/**
 * `next`, with each section that says the same as in `held` kept as `held` has it, and `held` itself when every one
 * does: the page's sections are memoized, so only what changed is drawn again.
 */
export function keepSections(held: ProjectPage, next: ProjectPage): ProjectPage {
  if (held === next) return held
  if (held.kind !== 'taken' || next.kind !== 'taken') return same(held, next) ? held : next
  const kept: TakenPage = { ...next }
  let changed = false
  for (const key of Object.keys(next) as (keyof TakenPage)[]) {
    if (same(held[key], next[key])) Object.assign(kept, { [key]: held[key] })
    else changed = true
  }
  return changed ? kept : held
}

/** What each section of the project's page shows. */
export function projectPage(input: ProjectInput): ProjectPage {
  const { slug, work, yolo, live } = input
  if (!work) return { kind: 'unknown', name: slug, line: 'This host has not said anything about work mode yet.' }
  const project = work.projects.find((candidate) => candidate.slug === slug)
  if (!project) return { kind: 'unknown', name: slug, line: `Work mode knows no project called ${slug}.` }
  if (project.state !== 'chosen') {
    return { kind: 'not-taken', name: project.name, state: STATE_WORDS[project.state] ?? 'Known', line: 'Work mode has not taken this project, so nothing runs here. Take it to queue work on it.' }
  }

  const ready = yolo?.projects.find((candidate) => candidate.slug === slug)
  const waiting = waitingOf(work, slug, input.reviews, live)
  const atWork = atWorkOf(input.agents ?? [], slug)
  const queue = queueOf(work, project)
  const merged = mergedOf(input, ready, input.reviews)
  const days = input.metrics?.projects.find((candidate) => candidate.slug === slug)?.days
  const mergedInPeriod = days ? lastDays(days, TILE_DAYS).reduce((total, day) => total + day.mergedByItself + day.mergedByYou, 0) : null
  const models = project.models ?? ready?.models ?? []

  return {
    kind: 'taken',
    heading: headingOf(project, yolo, work.enabled, work.finished),
    tiles: tilesOf(input, waiting),
    flow: {
      queued: queue.rows.filter(({ skipped }) => !skipped).length,
      working: atWork.length,
      waiting: waiting.length,
      merged: mergedInPeriod,
    },
    goals: project.goals ?? [],
    waiting: { rows: waiting, empty: 'Nothing waits for you here.' },
    atWork: { rows: atWork, empty: 'No agent is working here now.' },
    queue,
    merged,
    models: { facts: [...models], empty: 'No TLA+ models on its default branch.' },
    readiness: readinessSectionOf(yolo, ready, work.enabled, work.finished),
    runGuide: isGoal(project) ? null : (input.runGuide ?? { state: 'reading' }),
  }
}
