/**
 * Work numbers as the window draws them (_specs/053-work-control-room): what work mode did on each day, folded from
 * records hobkin and the host already keep (items, events, the YOLO ledger, reviews, proof runs), so the charts have
 * history from the first day. Read with `work.metrics`. Every field a newer host adds is optional, so an older window
 * still works.
 */

/** What `work.metrics` says when the hobkin on this Mac is older than its numbers. The window reads it as a host that sends none yet. */
export const METRICS_OLDER_RUNTIME = 'The hobkin on this Mac is older than work numbers, so this host sends no numbers yet.'

/** The most days one read covers. */
export const METRICS_DAYS_MAX = 180
/** The days a read covers when it names none. */
export const METRICS_DAYS_DEFAULT = 30

/** One local day, of one project or of all of them. Each count is of things that happened on that day. */
export interface MetricsDay {
  /** The local day, as `YYYY-MM-DD`. */
  day: string
  /** Work runs that started. */
  started: number
  /** Changes that reached Finished changes. */
  finished: number
  /** Changes hobkin merged with no yes, in YOLO mode. */
  mergedByItself: number
  /** Changes merged on the user's yes, wherever it was given. */
  mergedByYou: number
  /** Changes the user said no to. */
  declined: number
  /** Times a change was sent back for more work. */
  sentBack: number
  /** Of the changes merged or declined that day, those never sent back before. */
  firstPass: number
  /** AI reviews that ended with "safe to deploy". */
  reviewsSafe: number
  /** AI reviews that ended with "risky to deploy". */
  reviewsRisky: number
  /** AI reviews that stopped before an answer. */
  reviewsFailed: number
  /** Model checks and proofs that ended with every rule holding. */
  proofsHold: number
  /** Model checks and proofs that ended broken. */
  proofsBroken: number
  /** Questions hobkin asked the user about work. */
  questions: number
  /** Runs the user stopped. */
  stops: number
  /** Fresh tokens work mode spent. */
  tokens: number
  /** Changes merged by themselves whose reading after their deploy regressed. */
  regressed: number
}

/** How long something took over the whole period, in milliseconds. Null with nothing to measure. */
export interface MetricsSpan {
  median: number | null
  p90: number | null
  /** How many were measured. */
  count: number
}

export interface MetricsSpans {
  /** From a change reaching Finished changes to the user's yes or no. */
  waitForYou: MetricsSpan
  /** From a change's first run starting to its merge. */
  startToMerge: MetricsSpan
  /** From an AI review starting to its answer. */
  aiReview: MetricsSpan
}

export interface MetricsSeries {
  /** Every day of the period, oldest first, with zeros where nothing happened. */
  days: MetricsDay[]
  spans: MetricsSpans
}

export interface ProjectMetrics extends MetricsSeries {
  slug: string
  name: string
}

/** One change that was merged or declined in the period: a row of the lists behind the charts and of a project's page. */
export interface DecidedChange {
  slug: string
  item: string
  title: string
  /** When it was merged or declined, as an ISO time. */
  at: string
  outcome: 'merged-by-itself' | 'merged-by-you' | 'declined'
  /** Times it was sent back for more work before that. */
  sentBack: number
  /** The commit it merged at, short. Missing for a declined change, or when the record names none. */
  head?: string
}

/** The most decided changes one read lists. */
export const DECIDED_MAX = 500

export interface WorkMetrics {
  /** The first and last local day covered. */
  from: string
  to: string
  /** When it was folded, as an ISO time. */
  at: string
  /** Every project together. */
  all: MetricsSeries
  /** Each project work mode has taken, by name. */
  projects: ProjectMetrics[]
  /** What could not be read, in plain words. The rest still counts. */
  gaps: string[]
  /** Every change merged or declined in the period, newest first, `DECIDED_MAX` at most. A host older than this sends none. */
  decided?: DecidedChange[]
}

/** A day with nothing in it. */
export const emptyMetricsDay = (day: string): MetricsDay => ({
  day,
  started: 0,
  finished: 0,
  mergedByItself: 0,
  mergedByYou: 0,
  declined: 0,
  sentBack: 0,
  firstPass: 0,
  reviewsSafe: 0,
  reviewsRisky: 0,
  reviewsFailed: 0,
  proofsHold: 0,
  proofsBroken: 0,
  questions: 0,
  stops: 0,
  tokens: 0,
  regressed: 0,
})

/**
 * The rates the pages show, over any run of days. Each is null when its base is zero, so a page says "no data yet"
 * and never 0% or 100% of nothing.
 */
export interface MetricsRates {
  merged: number
  /** Of everything merged, the share hobkin merged by itself. */
  byItselfShare: number | null
  /** Of the changes merged or declined, the share never sent back first. */
  firstPassRate: number | null
  /** Times sent back for each change merged. */
  sentBackPerMerged: number | null
  /** Of the AI reviews that gave an answer, the share that said risky. */
  riskyShare: number | null
  /** Of the changes merged by themselves, the share that regressed after their deploy. */
  regressedShare: number | null
  /** Fresh tokens for each change merged. */
  tokensPerMerged: number | null
}

const share = (part: number, whole: number): number | null => (whole > 0 ? part / whole : null)

export function ratesOf(days: readonly MetricsDay[]): MetricsRates {
  let byItself = 0
  let mergedByYou = 0
  let declined = 0
  let answered = 0
  let firstPass = 0
  let sentBack = 0
  let reviewsRisky = 0
  let regressed = 0
  let tokens = 0
  for (const day of days) {
    byItself += day.mergedByItself
    mergedByYou += day.mergedByYou
    declined += day.declined
    answered += day.reviewsSafe + day.reviewsRisky
    firstPass += day.firstPass
    sentBack += day.sentBack
    reviewsRisky += day.reviewsRisky
    regressed += day.regressed
    tokens += day.tokens
  }
  const merged = byItself + mergedByYou
  const decided = merged + declined

  return {
    merged,
    byItselfShare: share(byItself, merged),
    firstPassRate: share(firstPass, decided),
    sentBackPerMerged: share(sentBack, merged),
    riskyShare: share(reviewsRisky, answered),
    regressedShare: share(regressed, byItself),
    tokensPerMerged: share(tokens, merged),
  }
}
