import type { MetricsDay } from '#shared/protocol/metrics.ts'
import type { ChangeChoice, FinishedChange, FinishedGroup, FinishedGroupName, Landing, QueueRow, YoloAsk, YoloChange, YoloImproving, YoloMiss, YoloPart, YoloPartState, YoloProject, YoloRatings, YoloState } from '#shared/protocol/work.ts'
import { SERIES_COLOR, type DaySeries, type FunnelStep } from '../numbers/chart-kit.ts'
import { countWords, lastDays, NO_DATA, shareWords, sumDays, TILE_DAYS } from '../numbers/format.ts'
import { finishedReviewId } from '../review/entry.ts'
import { PANEL_WORDS } from '../review/panel/needs.ts'
import { reviewIdOf } from '#shared/review/ids.ts'
import type { NeedName } from '#shared/review/needs.ts'
import type { ChangeRating } from '#shared/review/status.ts'
import { dateLabel, dayName, whenText } from '../routines/words.ts'

/**
 * What the YOLO mode page and the button that opens it say (049-yolo-mode). Where each project's readiness work stands,
 * what holds it back, where each of its parts stands, what pulls its ratings down and what Hobkin builds to raise them are
 * Hobkin's, read from its work status. These are only the words, and which button can be pressed.
 */

/** Whether Hobkin sends this project's own switch. One older than the switch sends none, and the page then shows none. */
export const hasSwitch = (project: YoloProject): boolean => typeof project.on === 'boolean'

/** Whether YOLO mode works on this project by its own switch. A project with no switch is as the main switch says. */
export const isOn = (project: YoloProject): boolean => project.on !== false

/**
 * The projects in the order the page shows them: those YOLO mode is on for first, then the ones it is off for, each group in
 * Hobkin's order. `kept` is the order the page opened with, which holds while it is open, so a project whose switch was just
 * pressed stays under the pointer and moves to its group on the next visit. A project new since goes at the end, in its group.
 */
export function projectOrder(projects: readonly YoloProject[], kept: readonly string[] | null): YoloProject[] {
  const grouped = [...projects.filter(isOn), ...projects.filter((project) => !isOn(project))]
  if (!kept) return grouped

  const place = new Map(kept.map((slug, index) => [slug, index]))
  const placeOf = ({ slug }: YoloProject) => place.get(slug) ?? Infinity
  const known = projects.filter(({ slug }) => place.has(slug)).toSorted((a, b) => placeOf(a) - placeOf(b))
  const added = grouped.filter(({ slug }) => !place.has(slug))
  return [...known, ...added]
}

/** The one quiet line a project YOLO mode is off for shows in place of its card, with its count of waiting changes when Hobkin sends them. */
export function offLine({ changes }: YoloProject): string {
  const count = changes?.length ?? 0
  if (!count) return 'YOLO mode is off here: its changes wait for you.'
  return `YOLO mode is off here: its ${count} finished ${count === 1 ? 'change waits' : 'changes wait'} for you.`
}

/** What a project's switch is before the user touched it, said once over the projects while Hobkin sends switches. */
export function switchesSay({ projects }: YoloState): string | null {
  if (!projects.some(hasSwitch)) return null
  return 'Each project has its own switch. A project you had when the switches came stays on until you turn it off, and one taken on Work later starts off.'
}

/**
 * Where Hobkin takes pull requests: one merges a pass on each project, and the next can merge on checks from before the first landed, which
 * only a repository that requires branches to be up to date prevents. Null where Hobkin takes none.
 */
export function pullsSay({ pullRequests }: YoloState): string | null {
  if (!pullRequests) return null
  return 'A pull request merges one a pass on each project. The next one can merge on the pass after, on checks that ran before the first landed, unless its repository requires branches to be up to date before merging.'
}

/** The sample after a project's switch is pressed, so the page answers with no host as Hobkin would. */
export const sampleSwitch = (yolo: YoloState, slug: string, on: boolean): YoloState => ({
  ...yolo,
  projects: yolo.projects.map((project) => (project.slug === slug ? { ...project, on } : project)),
})

/** What the gates count, for their title and a reader. Only the projects YOLO mode is on for pass through them. */
export const GATES_COUNTS = (rate: number): string =>
  `Of the finished changes waiting now on the projects YOLO mode is on for, how many are rated ${rate} or more, and how many of those nothing holds. Hobkin keeps no history of each gate, so this counts now.`

/** The button on Work's header, at a glance: "Off", or "On · 2 of 5 ready". */
export function yoloAtAGlance({ on, ready, projects }: YoloState): string {
  if (!on) return 'Off'
  return projects.length ? `On · ${ready} of ${projects.length} ready` : 'On'
}

/**
 * The report Hobkin keeps on a project while YOLO mode is on: ready or what holds it, the plan, what will merge and what
 * merged and deployed. Reports lists it as that project's `yolo` work. Null before its first.
 */
export function yoloReportId({ slug }: YoloProject, reports: ReadonlyArray<{ id: string; scheduleId?: string }>): string | null {
  return reports.find(({ scheduleId }) => scheduleId === `work.${slug}.yolo`)?.id ?? null
}

export type ReadinessTone = 'ok' | 'live' | 'warn' | 'quiet'

/** The branch a project's readiness waits on, as its card on Work shows it, and the group Hobkin put that card in. */
export interface WaitingChange {
  change: FinishedChange
  group: FinishedGroupName
}

// What Hobkin says of a change its review has still to rate, and of proof work, which lands on Hobkin's own checks (`whyLeftOut` in
// its reads.mjs, `holdsOf` in its yolo-pass.mjs).
const HOBKINS_TURN = /^(no review has scored it|its review has not rated it|it is proof work)/
const YOLO_OFF = /^YOLO mode is off/

/**
 * Whether finished work Hobkin filed itself waits for the user. YOLO mode lands it by its rating (106-self-improvement), so
 * while only its review is missing it waits for Hobkin. One that rated too low goes back to its agent before it is the user's,
 * and only Hobkin knows which, so what it says of that comes first. When it does not say, any other reason is the user's to
 * decide, as each one is with YOLO mode off. Work not listed yet has still to be rated. A Hobkin that lists no changes at all is
 * older than this, and lands none of it by itself.
 */
function waitsForUser({ changes, improving }: YoloProject, item: string | null | undefined): boolean {
  if (!changes) return true
  const change = changes.find((one) => one.item === item)
  if (!change?.why || change.reviewHead) return false
  if (YOLO_OFF.test(change.why)) return true
  return improving?.find((work) => work.item === item)?.yours ?? !HOBKINS_TURN.test(change.why)
}

/** The finished card of a project's readiness work while its branch waits. A Hobkin older than `item` does not say which it is. */
export function waitingChange(project: YoloProject, finished: FinishedGroup[]): WaitingChange | null {
  if (project.work !== 'waiting' || !project.item) return null
  for (const { name, changes } of finished) {
    const change = changes.find(({ slug, item }) => slug === project.slug && item === project.item)
    if (change) return { change, group: name }
  }
  return null
}

/** Hobkin's key for an item's row in Work's queue. */
const queueKey = (slug: string, item: string | null | undefined): string => `item:${slug}:${item}`

/** The rows of Work's queue that are set aside, by the user or by Hobkin after runs that made no progress. Nobody moves one until the user puts it back. */
export const setAsideIn = (queue: readonly QueueRow[]): ReadonlySet<string> => new Set(queue.filter(({ skipped }) => skipped).map(({ key }) => key))

/** Why nobody starts a project's queued readiness work, or null while it only waits its turn. The project's own switch sets it aside as it goes off. */
function asideWhy(project: YoloProject, setAside?: ReadonlySet<string>): string | null {
  if (!setAside?.has(queueKey(project.slug, project.item))) return null
  return isOn(project) ? 'set aside in the queue, so nobody is on it' : 'set aside while YOLO mode is off here'
}

/** The row's button for each yes that lands a branch, short enough for it. Its card's own words are the button's title. */
const ROW_YES: Record<Landing | 'rebase', string> = { merge: 'Merge', mergePr: 'Merge PR', refreshMerge: 'Update for review', rebase: 'Rebase' }
const landsIt = (choice: { value: ChangeChoice; label: string }): choice is { value: Landing | 'rebase'; label: string } => choice.value in ROW_YES

/** What the row's button does: run readiness, say yes to its branch as its card on Work would, or open that card. */
export type ReadinessPress = { do: 'run' } | { do: 'yes'; change: FinishedChange; choice: Landing | 'rebase' } | { do: 'open'; key: string | null }

/** One project's row on the page. */
export interface ReadinessRow {
  /** Where it stands, in a word or three. */
  state: string
  tone: ReadinessTone
  /** When its readiness was last recorded, or that it never was. */
  checked: string
  /** What is happening, or what the last check found missing, in Hobkin's words. */
  detail: string
  /** Run readiness before any check and Check again after one. While its branch waits, the yes or Open on Work. */
  action: string
  press: ReadinessPress
  /** Its card's own words for a yes, when the button is one. */
  title?: string
  /** Not while it runs: Hobkin would refuse. */
  canRun: boolean
}

interface ReadinessRead {
  workOn: boolean
  now: number
  zone: string
  waiting?: WaitingChange | null
  /** The rows of Work's queue that are set aside (`setAsideIn`). */
  setAside?: ReadonlySet<string>
}

/**
 * A project's row. Hobkin checks the bar itself (106-self-improvement), so a project can be ready while its readiness work is
 * still queued, running or waiting to merge, or was never filed. The row then says Ready, and its press stays that work's own.
 */
export function readinessRow(project: YoloProject, read: ReadinessRead): ReadinessRow {
  const row = readinessWorkRow(project, read)
  return project.ready ? { ...row, state: 'Ready', tone: 'ok', detail: readyDetail(project, read.setAside) } : row
}

/** The row of a project's readiness work. A Hobkin older than the page does not say where it stands, and its row can still start it. */
function readinessWorkRow(project: YoloProject, { workOn, now, zone, waiting = null, setAside }: ReadinessRead): ReadinessRow {
  const checked = project.checkedAt ? `Checked ${whenText(Date.parse(project.checkedAt), zone, now)}` : 'Not checked yet'
  const action = project.checkedAt ? 'Check again' : 'Run readiness'
  const base = { checked, action, press: { do: 'run' }, canRun: true } as const
  switch (project.work) {
    case 'running':
      return {
        ...base,
        state: 'Running',
        tone: 'live',
        detail: 'An agent is setting it up now: a branch for each part it builds, and an Action Item for what only you can give. Nothing deploys.',
        canRun: false,
      }
    case 'queued': {
      const aside = asideWhy(project, setAside)
      // Only the switch that set it aside puts it back, so it asks nothing of the user.
      if (aside && !isOn(project)) return { ...base, state: 'Set aside', tone: 'quiet', detail: `It is ${aside}.` }
      if (aside) return { ...base, state: 'Waits for you', tone: 'warn', detail: `It is ${aside}. ${action} puts it back.` }
      return {
        ...base,
        state: 'Queued',
        tone: 'live',
        detail: workOn ? `In the queue. ${action} starts it now.` : 'In the queue. It starts once work mode is on.',
      }
    }
    case 'waiting': {
      const yours = waitsForUser(project, project.item)
      return { ...base, state: yours ? 'Waits for your yes' : 'Waits to merge', tone: yours ? 'warn' : 'live', ...waitingYes(waiting) }
    }
    case 'none':
      return {
        ...base,
        state: 'Not started',
        tone: 'quiet',
        detail: 'An agent sets up what is missing of its tests, monitoring, way back and deploy, each on a branch of its own, and asks you only for what you alone can give.',
      }
  }

  // Landed, closed, or a Hobkin that does not say: the last check's result stands.
  return { ...base, state: 'Being set up', tone: 'warn', detail: project.needs.join(' ') }
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`
const STILL: [YoloPartState, (count: number) => string][] = [
  ['pr', (count) => `${count} waiting to merge`],
  ['user', (count) => plural(count, 'step for you', 'steps for you')],
  ['doing', (count) => `${count} in progress`],
  ['todo', (count) => `${count} to do`],
]

/** On a ready project, the improvements still being set up, by where they stand. */
function stillSetUp(parts: readonly YoloPart[]): string {
  const said = STILL.flatMap(([state, words]) => {
    const count = parts.filter((part) => part.state === state).length
    return count ? [words(count)] : []
  })
  return said.length ? `YOLO mode can run here. Still being set up: ${said.join(', ')}.` : 'Every part is in place.'
}

/** A ready project's detail: what is still being set up, and where its unfinished readiness work stands, which its state no longer says. */
function readyDetail(project: YoloProject, setAside?: ReadonlySet<string>): string {
  const { parts = [], work } = project
  const underWay = work === 'running' ? 'Its readiness work is running now.' : work === 'queued' ? `Its readiness work is ${asideWhy(project, setAside) ?? 'in the queue'}.` : ''
  return [stillSetUp(parts), underWay].filter(Boolean).join(' ')
}

/** Where a part's button goes: its PR on GitHub, its Action Item, or its branch's card on Work. */
export type PartOpen = { to: 'pr'; url: string; label: 'Open PR' } | { to: 'action'; id: string; label: 'Open item' } | { to: 'work'; key: string; label: 'On Work' }

/** One part's line under its project. */
export interface PartRow {
  name: string
  label: string
  /** Where it stands, in a word or three. */
  state: string
  tone: ReadinessTone
  /** Hobkin's line for it, saying so when Hobkin checked it itself, or why its PR did not open. */
  line: string
  open: PartOpen | null
}

const prOf = ({ pr }: YoloPart): PartOpen | null => (pr ? { to: 'pr', url: pr, label: 'Open PR' } : null)

function partRow(project: YoloProject, part: YoloPart): PartRow {
  const row = { name: part.name, label: part.label, line: part.by ? `Checked by Hobkin: ${part.line}` : part.line }
  switch (part.state) {
    case 'done':
      return { ...row, state: 'Done', tone: 'ok', open: null }
    case 'pr': {
      if (part.pr) return { ...row, state: 'PR open', tone: 'live', open: prOf(part) }
      const yours = waitsForUser(project, part.item)
      const open: PartOpen | null = part.item ? { to: 'work', key: `${project.slug}:${part.item}`, label: 'On Work' } : null
      return { ...row, state: yours ? 'Branch for your yes' : 'Waits to merge', tone: yours ? 'warn' : 'live', line: part.problem ?? row.line, open }
    }
    case 'user':
      return { ...row, state: 'Waiting on you', tone: 'warn', open: part.action ? { to: 'action', id: part.action, label: 'Open item' } : prOf(part) }
    case 'doing':
      return { ...row, state: 'In progress', tone: 'live', open: prOf(part) }
    case 'todo':
      return { ...row, state: 'To do', tone: 'quiet', open: null }
  }
}

/**
 * A project's parts in two groups: what YOLO mode needs, then the improvements. Before its first check, and with no run
 * under way, there is nothing to say of them yet, so there are none.
 */
export function partGroups(project: YoloProject): { heading: string; rows: PartRow[] }[] {
  const parts = project.parts ?? []
  const underWay = project.work === 'running' || project.work === 'queued'
  if (!parts.length || (!project.checkedAt && !underWay)) return []
  const rows = (needed: boolean) => parts.filter((part) => part.needed === needed).map((part) => partRow(project, part))
  return [
    { heading: 'Needed for YOLO mode', rows: rows(true) },
    { heading: 'Improvements', rows: rows(false) },
  ]
}

/** A project's parts that still need work, in the same two groups, with the groups that have none left out. */
export function stillToSetUp(project: YoloProject): { heading: string; rows: PartRow[] }[] {
  const done = new Set((project.parts ?? []).filter(({ state }) => state === 'done').map(({ name }) => name))
  return partGroups(project)
    .map(({ heading, rows }) => ({ heading, rows: rows.filter(({ name }) => !done.has(name)) }))
    .filter(({ rows }) => rows.length)
}

const partsInPlace = ({ parts = [] }: YoloProject) => parts.filter(({ state }) => state === 'done')

/**
 * The parts in place, in a line, with the ones Hobkin checked itself saying so: "In place: Tests (checked by Hobkin), Slow
 * queries and Rollback." Null when none is.
 */
export function inPlace(project: YoloProject): string | null {
  const labels = partsInPlace(project).map(({ label, by }) => (by ? `${label} (checked by Hobkin)` : label))
  if (!labels.length) return null
  return `In place: ${labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels.at(-1)}` : labels[0]}.`
}

/** The line of the parts in place for a tooltip, with what Hobkin found of each one it checked itself. */
export function inPlaceTip(project: YoloProject): string | null {
  const line = inPlace(project)
  const found = partsInPlace(project).flatMap((part) => (part.by ? [`${part.label}: ${part.line}`] : []))
  return line && [line, ...found].join('\n')
}

/**
 * The yes on the row itself when Hobkin rates the branch ready to merge, or ready once it is brought up to date. When
 * its card needs the user, or the window cannot find it, the button opens it on Work to be read there first.
 */
function waitingYes(waiting: WaitingChange | null): Pick<ReadinessRow, 'action' | 'press' | 'detail' | 'title'> {
  if (!waiting) return { action: 'Open on Work', press: { do: 'open', key: null }, detail: 'Its branch is under Finished changes on Work, and it counts once it merges.' }
  const { change, group } = waiting
  const yes = group === 'merge' || group === 'refresh' ? change.choices.find(landsIt) : undefined
  if (!yes) return { action: 'Open on Work', press: { do: 'open', key: change.key }, detail: change.reason }
  return { action: ROW_YES[yes.value], press: { do: 'yes', change, choice: yes.value }, detail: change.yes, title: yes.label }
}

export type VerdictTone = ReadinessTone | 'bad'

/**
 * The one press that moves YOLO mode on a project: its readiness row's own press, an Action Item, a PR, Work itself or a card
 * there, a change's review, or the rate a change would pass at.
 */
export type VerdictPress =
  | { do: 'readiness' }
  | { do: 'action'; id: string }
  | { do: 'pr'; url: string }
  | { do: 'work'; key: string | null }
  | { do: 'review'; slug: string; item: string }
  | { do: 'rate'; rate: number }
  /** Opens one setting of the block "What YOLO mode may do", on the project that holds the change. */
  | { do: 'setting'; name: string; slug: string }

export interface VerdictAction {
  label: string
  press: VerdictPress
  title?: string
}

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`)

// The readiness row's own press, named apart from a model's Check again on the same card.
const readinessLabel = ({ action }: ReadinessRow) => (action === 'Check again' ? 'Check readiness' : action)

/**
 * The press that sets a part up: its Action Item, its PR, its branch's card on Work, or readiness itself to confirm a step or
 * redo it. A part Hobkin checks itself has none: Hobkin checks it again by itself, and a readiness run leaves it alone.
 */
export function partPress(project: YoloProject, part: YoloPart, readiness: ReadinessRow): VerdictAction | null {
  if (part.by) return null
  if (part.state === 'user' && part.action) return { label: 'Open item', press: { do: 'action', id: part.action } }
  if (part.pr) return { label: 'Open PR', press: { do: 'pr', url: part.pr } }
  if (part.state === 'pr' && part.item) return { label: 'Open on Work', press: { do: 'work', key: `${project.slug}:${part.item}` } }
  // A step the user took is confirmed by the next check, and a part still to do is redone by one.
  const checks = part.state === 'todo' || (part.state === 'doing' && part.action)
  return checks && readiness.canRun ? { label: readinessLabel(readiness), press: { do: 'readiness' } } : null
}

/** A change's review as the host's review list carries it: the commit its row is at, and its ratings as sent. */
export interface ReviewRatings {
  head: string | null
  needs?: unknown
  /** Where its five ratings stand, as the host says it (063-yolo-settings-and-grades). A host older than this does not send it. */
  rating?: ChangeRating
}

/**
 * Each waiting change's review on a project, by its item, found in the review list by the id its row opens
 * (`change:<project>:<item>`), so a review of another project or of a pull request of its own is never taken for it.
 */
export function reviewsOf({ slug, changes = [] }: YoloProject, listed: readonly ({ id: string } & ReviewRatings)[]): Map<string, ReviewRatings> {
  const byId = new Map(listed.map((review) => [review.id, review]))
  const found = new Map<string, ReviewRatings>()
  for (const { item } of changes) {
    const review = byId.get(reviewIdOf({ kind: 'change', slug, item }))
    if (review) found.set(item, { head: review.head, needs: review.needs, rating: review.rating })
  }
  return found
}

/** Why nothing merges by itself on a project whatever its changes say: YOLO mode off, work mode waiting, or the project paused. Null when nothing holds. */
export function mergesHeld(project: YoloProject, { on, waits, paused }: { on: boolean; waits: string | null; paused: boolean }): string | null {
  if (!on) return 'YOLO mode is off'
  if (waits) return waits
  return paused ? `${project.name} is paused on Work` : null
}

/** One score that pulls a project's ratings down. */
export interface MissLine {
  name: NeedName
  /** "Visibility missed its 7 in 17 of 20, averaging 3.1." */
  line: string
  /** On the worst one, what its reviews asked for most, in their words, with why and where in `tip`. Null when they asked for nothing. */
  ask: { line: string; tip: string } | null
}

/** What pulls a project's ratings down: how many of its last ratings met the user's bar, then the scores that missed, worst first. */
export interface RatingsDown {
  met: string
  misses: MissLine[]
}

function metLine({ rated, clear, criteria }: YoloRatings): string {
  if (rated === 1) return clear ? 'Nothing: the one change rated so far met your bar.' : 'The one change rated so far did not meet your bar.'
  if (clear >= rated) return `Nothing: all of the last ${rated} changes rated met your bar.`
  const met = `${clear || 'None'} of the last ${rated} changes rated met your bar.`
  return criteria.length ? met : `${met} No score was too low by itself, only the general rate.`
}

function missLine({ name, needs, missed, average }: YoloMiss, rated: number): string {
  if (rated === 1) return `${PANEL_WORDS[name]} scored ${average}, under its ${needs}.`
  return `${PANEL_WORDS[name]} missed its ${needs} in ${missed} of ${rated}, averaging ${average}.`
}

/** What its reviews asked for, not who did: the Reviewer wrote some of it, and Hobkin's own rules the rest. */
function askLine({ do: what, why, at, times }: YoloAsk, missed: number): { line: string; tip: string } {
  const raised = missed === 1 ? 'it' : `${times > 1 ? times : 'one'} of them`
  const line = `What would raise ${raised}: ${sentence(what)}`
  // `project` is a place no one line of the code is at.
  const where = at && at !== 'project' ? `At ${at}.` : ''
  return { line, tip: [line, why, where].filter(Boolean).join('\n') }
}

/** What pulls a project's ratings down, in Hobkin's order. Null before its first rating, and from a Hobkin that does not say. */
export function ratingsDown({ ratings }: YoloProject): RatingsDown | null {
  if (!ratings?.rated) return null
  const misses = ratings.criteria.map((miss, index): MissLine => {
    const asked = index === 0 ? miss.asks[0] : undefined
    return { name: miss.name, line: missLine(miss, ratings.rated), ask: asked ? askLine(asked, miss.missed) : null }
  })
  return { met: metLine(ratings), misses }
}

/** One piece of the work Hobkin has under way to raise a project. */
export interface ImprovingRow {
  item: string
  title: string
  /** Where it stands, in a word or three. */
  state: string
  tone: ReadinessTone
  open: YoloOpen
  /** The whole row for a reader, with what its press opens. Hobkin's titles name the project already. */
  label: string
}

/** What Hobkin is building to raise a project's ratings, or with nothing under way, what comes next in one line. */
export interface ImprovingWork {
  heading: string
  rows: ImprovingRow[]
  next: string | null
}

/** What the block reads besides the project. */
interface ImprovingRead {
  /** What `mergesHeld` reads, since what holds every merge on a project holds new work there too. */
  on: boolean
  waits: string | null
  paused: boolean
  /** The rows of Work's queue that are set aside (`setAsideIn`). */
  setAside: ReadonlySet<string>
  live: boolean
}

/** Where improvement work stands, by its item's state in Hobkin (`store.mjs`). Nobody moves work that is set aside until the user puts it back. */
function improvingStand(project: YoloProject, { item, state }: YoloImproving, setAside: boolean): Pick<ImprovingRow, 'state' | 'tone'> {
  const yours = { state: 'Waits for you', tone: 'warn' } as const
  switch (state) {
    case 'open':
    case 'stuck': // An older record's word for open work, which runs again like it.
      return setAside ? yours : { state: 'Queued', tone: 'quiet' }
    case 'doing':
      return { state: 'Being built', tone: 'live' }
    case 'waiting':
      return yours
    case 'branch':
    case 'pr':
      return waitsForUser(project, item) ? yours : { state: 'Waiting to land', tone: 'live' }
    default:
      return { state: 'Under way', tone: 'quiet' }
  }
}

function improvingRow(project: YoloProject, work: YoloImproving, { setAside, live }: ImprovingRead): ImprovingRow {
  const { slug } = project
  const { item, title } = work
  const row = queueKey(slug, item)
  const stand = improvingStand(project, work, setAside.has(row))
  // Finished work opens as any change on the page does. Before that there is no review to open, so its row on Work opens.
  const finished = work.state === 'branch' || work.state === 'pr'
  const open: YoloOpen = finished ? changeOpens(slug, item, live) : { to: 'work', target: `[data-queue-row="${row}"]` }
  const opens = open.to === 'review' ? 'Opens its review.' : 'Opens it on Work.'
  return { item, title, ...stand, open, label: `${title}: ${stand.state}. ${opens}` }
}

/** What comes next with no improvement work under way, or why nothing does. It says where the next one comes from, not that one will. */
function nextImprovement(project: YoloProject, held: string | null): string {
  if (held) return `Nothing right now, and Hobkin files nothing new while ${held}.`
  if (project.work === 'none') return 'Nothing yet. Hobkin files its readiness work on the next pass.'
  if (!project.ready) return 'Nothing right now. Hobkin files the next one from what holds the project or its ratings down.'
  return 'Nothing right now. Hobkin files the next one from a test or model that fails on the default branch, or from a score that three new ratings missed.'
}

/**
 * The work under way to raise a project (106-self-improvement). With none, it says what comes next, only while YOLO mode is on
 * there. Null when there is nothing to say, and from a Hobkin that does not send it.
 */
export function improvingWork(project: YoloProject, read: ImprovingRead): ImprovingWork | null {
  const { improving } = project
  if (!improving) return null
  if (!improving.length && !(read.on && isOn(project))) return null
  return {
    // With no ratings said over it, "them" would be nothing the card named.
    heading: `What Hobkin is building to raise ${project.ratings?.rated ? 'them' : 'its ratings'}`,
    rows: improving.map((work) => improvingRow(project, work, read)),
    next: improving.length ? null : nextImprovement(project, mergesHeld(project, read)),
  }
}

export interface MergedRow {
  item: string
  title: string
  what: string
  deploy: string
  held: 'Held' | 'Regressed' | null
  tone: VerdictTone
}

/** What YOLO mode merged by itself on a project, by day, newest first, each with how its deploy held when a reading says. */
export function mergedDays(project: YoloProject, { zone, now }: { zone: string; now: number }): { day: string; rows: MergedRow[] }[] {
  const days = new Map<string, MergedRow[]>()
  for (const merge of project.merged ?? []) {
    const at = Date.parse(merge.at)
    const name = dayName(at, zone, now)
    const day = name === 'Today' || name === 'Yesterday' ? name : dateLabel(at, zone)
    const held = merge.held === null ? null : merge.held ? 'Held' : 'Regressed'
    const row: MergedRow = { item: merge.item, title: merge.title, what: `${merge.kind} rated ${merge.rate} at ${merge.head}`, deploy: merge.deploy, held, tone: held === 'Held' ? 'ok' : held ? 'bad' : 'quiet' }
    days.set(day, [...(days.get(day) ?? []), row])
  }
  return [...days].map(([day, rows]) => ({ day, rows }))
}

/** One figure of the trust row under the switchboard, in the shape of a tile of Work's (`StatTile`). */
export interface TrustTile {
  key: 'by-itself' | 'regressed' | 'held'
  value: number | null
  unit: 'share' | 'count'
  label: string
  /** The figure, or "no data yet". */
  figure: string
  /** Smaller words after the figure: "of 12". */
  after?: string
  /** The one plain line under the figure that says what it counts. */
  context: string
  /** What it counts, in a sentence, for its title and a reader. */
  counts: string
  /** One value for each of the 30 days, oldest first. Null where a share has nothing under it. */
  series: (number | null)[]
  most?: number
}

const shareOf = (part: number, whole: number): number | null => (whole > 0 ? part / whole : null)

/**
 * Whether merging by itself can be trusted, over the last 30 days of the numbers (053, "YOLO mode"): the share of merges
 * made by itself, how many of those regressed after their deploy ("0 of 12", and "no data yet" with none made by itself),
 * and how many changes were held for the user, merged on their yes or declined. `known` is null while there are no
 * numbers, and `note` then says why on each tile's line.
 */
export function trustTiles(known: readonly MetricsDay[] | null, note: string | null = null): TrustTile[] {
  const days = known ? lastDays(known, TILE_DAYS) : []
  // Days the numbers do not reach are empty at the start, so each tile has a bar for every one of the 30.
  const unknownDays = Array<null>(TILE_DAYS - days.length).fill(null)
  const series = (pick: (day: MetricsDay) => number | null) => [...unknownDays, ...days.map(pick)]
  const total = sumDays(days)
  const byItself = total.mergedByItself
  const merged = byItself + total.mergedByYou
  const held = total.mergedByYou + total.declined
  const missing = note ?? ''
  return [
    {
      key: 'by-itself',
      value: known ? shareOf(byItself, merged) : null,
      unit: 'share',
      label: 'By itself',
      figure: known ? shareWords(shareOf(byItself, merged)) : NO_DATA,
      context: !known ? missing : merged ? `${countWords(byItself)} of ${countWords(merged)} merges in 30 days` : 'nothing merged in 30 days',
      counts: 'Of the changes merged over 30 days on every project, the share Hobkin merged by itself in YOLO mode. The bars are that share for each day.',
      series: series((day) => shareOf(day.mergedByItself, day.mergedByItself + day.mergedByYou)),
      most: 1,
    },
    {
      key: 'regressed',
      value: known && byItself ? total.regressed : null,
      unit: 'count',
      label: 'Regressed after deploy',
      ...(known && byItself ? { figure: countWords(total.regressed), after: `of ${countWords(byItself)}` } : { figure: NO_DATA }),
      context: !known ? missing : byItself ? 'merged by itself in 30 days' : 'nothing by itself in 30 days',
      counts: 'Of the changes Hobkin merged by itself over 30 days on every project, those whose reading after their deploy regressed. The bars are those regressions by day.',
      series: series((day) => day.regressed),
    },
    {
      key: 'held',
      value: known ? held : null,
      unit: 'count',
      label: 'Held for you',
      figure: known ? countWords(held) : NO_DATA,
      context: !known ? missing : 'decided by you in 30 days',
      counts: 'Changes on every project that waited for your yes or no over 30 days instead of merging by themselves: merged on your yes, or declined. The bars are those of each day.',
      series: series((day) => day.mergedByYou + day.declined),
    },
  ]
}

/** One reason that holds finished changes for the user, in Hobkin's words, and how many it holds. */
export interface GateHold {
  reason: string
  count: number
}

/** The gates, as the changes finished now pass them. */
export interface Gates {
  /** Finished, then rated at or above the user's rate, then free to merge by itself: nothing holds it. */
  steps: FunnelStep[]
  /** The finished changes something holds for the user. */
  waiting: number
  /** What holds them, the reason that holds the most first. Their counts add up to `waiting`. */
  holds: GateHold[]
  /** The three lines a card has room for: the holds, or the two that hold the most and the rest together. */
  shown: GateHold[]
}

const SHOWN_HOLDS = 3
const RATE_WHY = /^its general rate is \d+(?:\.\d+)?, under (\d+(?:\.\d+)?)\.?$/

/** Why a change waits by its own account, or null when it passes and says nothing. A rate under the user's is one reason, whatever the rate. */
function ownReason(change: YoloChange, passes: boolean, rate: number): string | null {
  const why = change.why ?? (passes ? null : change.rate === null ? 'it has no rate yet' : `its general rate is ${change.rate}, under ${rate}`)
  return why === null ? null : why.replace(RATE_WHY, 'its general rate is under $1')
}

/** The holds a card has room for: all of them when they fit, or the two that hold the most and the rest together. */
function shownHolds(holds: GateHold[]): GateHold[] {
  if (holds.length <= SHOWN_HOLDS) return holds
  const rest = holds.slice(SHOWN_HOLDS - 1)
  const restCount = rest.reduce((total, { count }) => total + count, 0)
  return [...holds.slice(0, SHOWN_HOLDS - 1), { reason: `${rest.length} other reasons`, count: restCount }]
}

/**
 * How the changes finished now pass YOLO mode's gates (053, "YOLO mode"). The window knows each waiting change's rate and
 * what holds it, not a history of each gate, so this counts now: the changes finished, those rated at or above the user's
 * rate, and those of them nothing holds. What holds the rest is counted in the words the state gives: what holds every
 * merge first (YOLO mode off, work mode waiting, the project paused on Work), then a project still being set up, which holds
 * every change but Hobkin's own work to improve it, then the change's own reason. A rate under the user's is one reason,
 * whatever the rate. A project YOLO mode is off for passes no gate, so its changes are not counted here: its own line on the
 * page says how many wait.
 */
export function gates(yolo: YoloState, { waits, paused }: { waits: string | null; paused: ReadonlySet<string> }): Gates {
  const counts = new Map<string, number>()
  let finished = 0
  let rated = 0
  let free = 0
  for (const project of yolo.projects.filter(isOn)) {
    // What holds the project's changes comes before a change's own reason.
    const held = mergesHeld(project, { on: yolo.on, waits, paused: paused.has(project.slug) })
    const settingUp = project.ready ? null : `${project.name} is still being set up`
    for (const change of project.changes ?? []) {
      finished += 1
      const passes = change.rate !== null && change.rate >= yolo.rate
      if (passes) rated += 1

      const reason = held ?? (change.readiness ? null : settingUp) ?? ownReason(change, passes, yolo.rate)
      if (reason === null) {
        free += 1
        continue
      }
      const said = sentence(reason)
      counts.set(said, (counts.get(said) ?? 0) + 1)
    }
  }
  const holds = [...counts].map(([reason, count]) => ({ reason, count })).sort((a, b) => b.count - a.count)
  return {
    steps: [
      { key: 'finished', label: 'Finished', count: finished },
      { key: 'rated', label: `Rated ${yolo.rate} or more`, count: rated },
      { key: 'free', label: 'Free to merge', count: free },
    ],
    waiting: finished - free,
    holds,
    shown: shownHolds(holds),
  }
}

/** Where a click on the page goes: a project's own page, a change's review, or the change's card on Work. */
export type YoloOpen = { to: 'project'; slug: string } | { to: 'review'; id: string } | { to: 'work'; target: string }

/** A project card's name opens the project's page (053). */
export const projectOpens = (slug: string): YoloOpen => ({ to: 'project', slug })

/** A change opens its review. With no host, or when the window cannot name its review, its card on Work opens instead. */
export function changeOpens(slug: string, item: string, live: boolean): YoloOpen {
  const id = finishedReviewId({ slug, item }, live)
  return id && live ? { to: 'review', id } : { to: 'work', target: `[data-change="${slug}:${item}"]` }
}

/** A chart of merges by itself, as `DayBars` draws it. */
export interface ByItselfBars {
  /** The 30 days, oldest first; the newest is today. */
  days: string[]
  series: DaySeries[]
  figure: string
}

/** Merges by itself for each of the last 30 days of `known`, all projects' or one's. Null with no numbers. */
export function byItselfBars(known: readonly MetricsDay[] | null): ByItselfBars | null {
  if (!known) return null
  const days = lastDays(known, TILE_DAYS)
  const values = days.map((day) => day.mergedByItself)
  const total = values.reduce((sum, value) => sum + value, 0)
  return {
    days: days.map(({ day }) => day),
    series: [{ key: 'itself', label: 'by itself', color: SERIES_COLOR.itself, values }],
    figure: total ? `${countWords(total)} in 30 days` : 'none in 30 days',
  }
}

/** What merged over the last 30 days of the numbers, by itself and on the user's yes, in a line beside the gates. Without numbers, why. */
export function mergedLine(known: readonly MetricsDay[] | null, note: string | null = null): string {
  if (!known) return note ?? NO_DATA
  const total = sumDays(lastDays(known, TILE_DAYS))
  return `Over 30 days: ${countWords(total.mergedByItself)} merged by itself, ${countWords(total.mergedByYou)} on your yes.`
}

/** The sample after Run readiness, so the page answers with no host as Hobkin would: the work is queued. */
export const sampleReadiness = (yolo: YoloState, slug: string): YoloState => ({
  ...yolo,
  projects: yolo.projects.map((project) => (project.slug === slug ? { ...project, work: 'queued' } : project)),
})
