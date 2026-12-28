/**
 * The user's five questions on a review (spec 058, A12): the change review's own answers as its graph.json holds them,
 * with Hobkin's general rate and floors worked out here by Hobkin's own formula (`classified.mjs`), and the lines of
 * Hobkin's readiness record the Reviewer is handed about the project's monitoring and its way back. The rate needs all
 * five; a review with no visibility, because nothing is known of the monitoring, has the floors of the four there and
 * no rate. Nothing is ever guessed: a review whose answers did not hold is not rated.
 */
import { brokenFloors, generalRate } from 'hobkin/src/cli/work/classified.mjs'
import { NEED_NAMES, readNeeds, type NeedItem, type NeedName, type NeedScore, type ReviewNeeds } from '#shared/review/needs.ts'
import { cleanProse, isSafePath } from '#shared/review/prose.ts'
import type { ChangeRating, ReviewTurn } from '#shared/review/status.ts'

/** The readiness parts a regression would show in. */
const MONITORING_PARTS = ['errors', 'slowQueries', 'performance', 'logs', 'alerts'] as const
/** Those, and how the change comes back out: what the Reviewer is told. */
const TOLD_PARTS = [...MONITORING_PARTS, 'rollback', 'deploy'] as const
/** What `readinessOf` says of a part no readiness run has looked at. */
const NOT_LOOKED_AT = ['Its readiness run sets this up.', 'Not checked yet.']
/** The most lines, and characters a line, the engine takes of them. */
const MOST_LINES = 12
const LONGEST_LINE = 200

/** What Hobkin keeps of the things that would raise a score (`classified.mjs`): how many, and the most characters of each line and of a place. */
const MOST_ITEMS = 5
const LONGEST_ITEM_LINE = 200
const LONGEST_PLACE = 300
const EFFORTS: readonly unknown[] = ['small', 'medium', 'large'] satisfies NeedItem['effort'][]

/** A score no floor holds, for the answers that are missing when Hobkin's floors are worked out over all five. */
const NO_FLOOR = 10

/** The ratings with Hobkin's general rate, when all five are there, and its floors of those that are. */
export function withHobkinRate(needs: ReviewNeeds): ReviewNeeds {
  const given = NEED_NAMES.filter((name) => needs.scores[name] != null)
  const all = Object.fromEntries(NEED_NAMES.map((name) => [name, { score: needs.scores[name]?.score ?? NO_FLOOR }])) as Record<NeedName, { score: number }>
  const floors = brokenFloors(all)
    .filter(({ criterion }) => given.includes(criterion))
    .map(({ criterion, score, needs: wanted }) => ({ name: criterion, score, needs: wanted }))
  const rate = given.length === NEED_NAMES.length ? generalRate(all) : undefined
  const { rate: _rate, floors: _floors, ...answered } = needs
  return { ...answered, ...(rate != null ? { rate } : {}), floors }
}

/** A part of the change in the review's graph, as far as its place goes. A removed one has its lines at the base. */
interface Part {
  id?: unknown
  path?: unknown
  lines?: unknown[]
  changed_lines?: unknown[]
  change?: unknown
}

/** Where an item's work is, as a line anyone can open: its part's first changed line, else its first. The project when it has no line at this commit. */
function placeOf(at: unknown, parts: readonly Part[]): string {
  const part = parts.find((one) => one?.id === at)
  const place = part && part.change !== 'removed' ? `${part.path}:${part.changed_lines?.[0] ?? part.lines?.[0]}` : String(at)
  const path = /^(.+):[1-9]\d*$/.exec(place)?.[1]
  return isSafePath(path) && place.length <= LONGEST_PLACE ? place : 'project'
}

/** What the review wrote would raise a score, in Hobkin's limits and without the engine's own marks. One that does not hold is left out. */
function itemsOf(sent: unknown, parts: readonly Part[]): NeedItem[] {
  if (!Array.isArray(sent)) return []
  return sent
    .flatMap((item: Partial<NeedItem> | null) => {
      const [action, why, gain, effort] = [cleanProse(item?.do, LONGEST_ITEM_LINE), cleanProse(item?.why, LONGEST_ITEM_LINE), item?.gain, item?.effort]
      const holds = action && why && Number.isInteger(gain) && gain! >= 1 && gain! <= 9 && EFFORTS.includes(effort)
      return holds ? [{ at: placeOf(item?.at, parts), do: action, why, gain: gain!, effort: effort! }] : []
    })
    .slice(0, MOST_ITEMS)
}

/**
 * The change review's ratings as its graph.json holds them, or undefined when the review is not rated. The engine sends
 * no rate and no floors; any it sent would not be read, since Hobkin's formula is worked out here. What would raise a score,
 * and that a rule set one, go with it for Work (spec 106): a window's own reader keeps neither.
 */
export function engineNeeds(graph: unknown): ReviewNeeds | undefined {
  const { needs, nodes } = (graph ?? {}) as { needs?: { scores: Record<string, { items?: unknown; byRule?: unknown }> }; nodes?: unknown }
  const read = readNeeds(needs)
  if (read?.by !== 'change-review') return undefined
  const parts = Array.isArray(nodes) ? (nodes as Part[]) : []
  const scores: ReviewNeeds['scores'] = {}
  for (const [name, score] of Object.entries(read.scores) as [NeedName, NeedScore][]) {
    const { items: sent, byRule } = needs!.scores[name]!
    const items = itemsOf(sent, parts)
    scores[name] = { ...score, ...(items.length ? { items } : {}), ...(byRule === true ? { byRule } : {}) }
  }
  return withHobkinRate({ ...read, scores })
}

/** One part of a project's readiness, as `readinessOf` gives it. */
interface ReadinessPart {
  state: string
  line?: string
  /** A readiness run recorded it. An older Hobkin marks none. */
  recorded?: boolean
  /** The project has no use for it, and `line` says why. */
  notApplicable?: boolean
  /** The item whose change sets it up, while that change has not landed. */
  item?: string
}

/** Hobkin's readiness record of a project, as far as its monitoring and its way back go. `at` is null before any record. */
export interface Readiness {
  at: string | null
  parts: Record<string, ReadinessPart | undefined>
}

const lookedAt = (part: ReadinessPart | undefined) => Boolean(part?.line) && !NOT_LOOKED_AT.includes(part!.line!)

/** What the Reviewer is told of one part, for a review of the change of `item`: what that change sets up counts for it (spec 106). */
function partSaid(part: ReadinessPart, item: string | undefined): string {
  if (!lookedAt(part)) return 'not checked yet.'
  if (part.notApplicable) return `not needed: ${part.line}`
  if (part.state === 'done') return part.line!
  if (!item || part.item !== item) return `not in place: ${part.line}`
  return `this change puts it in place${part.state === 'user' ? ', once the user takes one step' : ''}: ${part.line}`
}

/**
 * What Hobkin's readiness record says of a project's monitoring and its way back, one line for each part, as the
 * Reviewer of the change of `item` is handed it. Undefined until a readiness run recorded a part of the monitoring: Hobkin's own
 * check of the tests and the way back says nothing of it (spec 106).
 */
export function monitoringLines(readiness: Readiness | null, words: Readonly<Record<string, string>>, item?: string): string[] | undefined {
  if (!readiness?.at) return undefined
  const { parts } = readiness
  const marks = Object.values(parts).some((part) => part?.recorded !== undefined)
  if (!MONITORING_PARTS.some((name) => (marks ? parts[name]?.recorded === true : lookedAt(parts[name])))) return undefined
  const lines = TOLD_PARTS.flatMap((name) => {
    const part = parts[name]
    return part?.line ? [`${words[name] ?? name}: ${partSaid(part, item)}`.slice(0, LONGEST_LINE)] : []
  })
  return lines.length ? lines.slice(0, MOST_LINES) : undefined
}

/** What a change's rating state is made from. `head` is the commit the change is at. */
export interface RatingFacts {
  head: string | null
  /** The ratings known for the change, from any commit. */
  needs: readonly ReviewNeeds[]
  /** Its change review is building now. */
  running: boolean
  /** Where it waits in its repository's line, when it does. */
  turn?: ReviewTurn
  /** What the last review at this commit said of its ratings not holding, and the tries made. */
  notRated?: { tries: number; why: string }
  /** The tries the rules allow. */
  tries: number
  /** The try the engine is on, when it says so while a review runs again. */
  tryNow?: number
  /** The change only edits Markdown, so there is nothing to rate. */
  nothingToRate?: boolean
}

const short = (head: string) => head.slice(0, 7)
const firstSentence = (text: string) => /^.*?[.!?](?=\s|$)/.exec(text)?.[0] ?? text

/**
 * Where a change's ratings stand (spec 063): rated at its commit, rating now, waiting its turn, rating again, or not rated
 * after the tries with why, and never a blank. A rating made at another commit is shown beside it, marked older, and
 * is never the change's own: YOLO mode does not use it.
 */
export function ratingOf({ head, needs, running, turn, notRated, tries, tryNow, nothingToRate }: RatingFacts): ChangeRating {
  if (nothingToRate) return { state: 'nothing', text: 'Nothing to rate: it only edits Markdown.' }
  const own = needs.filter((entry) => entry.by === 'change-review')
  const here = head ? own.find((entry) => entry.head === head && entry.rate != null) : undefined
  if (here) return { state: 'rated', text: `Rated at ${short(here.head)}: ${here.rate}`, head: here.head, rate: here.rate! }

  const elsewhere = own.find((entry) => entry.head !== head && entry.rate != null)
  const older = elsewhere && head ? { older: { head: elsewhere.head, rate: elsewhere.rate!, text: `Rated at ${short(elsewhere.head)}: ${elsewhere.rate}, older: the change is at ${short(head)} now.` } } : {}

  if (running && notRated) return { state: 'again', text: tryNow ? `Rating again, try ${tryNow} of ${tries}` : 'Rating again', ...(tryNow ? { tries: tryNow } : {}), of: tries, ...older }
  if (notRated?.tries === 0) return { state: 'not-rated', text: `Not rated: ${notRated.why}`, ...older }
  if (notRated) return { state: 'not-rated', text: `Not rated after ${notRated.tries} ${notRated.tries === 1 ? 'try' : 'tries'}: ${notRated.why}`, tries: notRated.tries, ...older }
  if (running) return { state: 'rating', text: 'Rating now', ...older }
  if (turn) return { state: 'waits', text: turn.ahead > 0 ? `Waits its turn: ${turn.ahead} ahead` : `Waits its turn: ${firstSentence(turn.why)}`, ahead: turn.ahead, ...older }
  return { state: 'waits', text: 'Waits its turn', ...older }
}
