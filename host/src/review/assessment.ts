/**
 * The change review of a finished Hobkin change or of a GitHub pull request (spec 032): the host checks the change out
 * in a review worktree of its own and runs the change-review package on it in the background. Triage, the node map
 * with proof from the project's own tests, a level per unit and the story the user reads. One review runs at a time,
 * because a project's tests are heavy, and each commit is reviewed once. What it writes stays in the home beside the
 * change's review, so it opens at once and survives a restart. While it runs, its status says what it reviews and keeps
 * a short log of what it did, in plain words.
 *
 * The engine stands apart from this app (`packages/change-review`); this file only hands it a checkout, a range and a
 * model, and reads back what it wrote.
 */
import { execFile, execFileSync } from 'node:child_process'
import { cp, mkdir, readdir, readFile, realpath, rename, rm } from 'node:fs/promises'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { reviewFolder, reviewIdOf, type ReviewTarget } from '#shared/review/ids.ts'
import { DEPLOY_WORDS, deployOf, deployWhy, type AssessmentLogLine, type AssessmentRequest, type AssessmentStatus, type AssessmentSummary, type BlindCheck, type ChangeAssessment, type Level, type RatedNode, type StoryWords, type Unit, type Units } from '#shared/review/assessment.ts'
import { attentionOf, fileBuckets, pathBucket, rankAttention } from '#shared/review/attention.ts'
import type { ReviewNeeds } from '#shared/review/needs.ts'
import { cleanProse, count, isSafePath, listed } from '#shared/review/prose.ts'
import { PROSE_LIMIT, type NodeBucket, type Review, type ReviewFileContents, type ReviewNode } from '#shared/review/types.ts'
import { STEP_IDS, type ChangedFile, type CiPass, type Effect, type Exposure, type HostedChecks, type ModelCheck, type ModelRunner, type Proof, type ReviewNeeds as EngineNeeds, type ReviewNode as EngineNode, type TestRun, type Undo, type Unit as EngineUnit } from '../../../packages/change-review/src/types.ts'
import { gitRepo } from '../../../packages/change-review/src/git.ts'
import { applyCiPassed, checksPending, hasBadConclusion, isStaleSuccessOverFailure, passedAtHead } from '../../../packages/change-review/src/hosted-checks.ts'
import { placesIn } from '../../../packages/change-review/src/model.ts'
import { DEFAULT_RATING_TRIES, monitoringDigest, needsFacts, rateVisibility, reapplyNeedsCaps } from '../../../packages/change-review/src/needs.ts'
import { savedSuggestions } from '../../../packages/change-review/src/suggestions.ts'
import type { ReviewSnapshot } from '../../../packages/change-review/src/learning.ts'
import { changesOnlyUnread } from '../../../packages/change-review/src/unread.ts'
import type { HostTree } from './code-hosts.ts'
import { citedPrediction } from './comparison.ts'
import { readEngineFacts, withEngineFacts } from './engine-facts.ts'
import {
  applyPropertyEvidenceToStory,
  isFullHeadSha,
  normalizePropertyEvidence,
  normalizeStoredPropertyChecks,
  overlayPropertySummary,
  propertyNoticeLines,
  type PropertyEvidence,
} from './property-verification.ts'
import { engineNeeds } from './ratings.ts'
import { errorOnlyCount } from '../../../packages/change-review/src/run-evidence.ts'
import { assessTestEvidence, runWords, type TestGraph } from '../../../packages/change-review/src/test-evidence.ts'
import { FAILED_WAITS_MS } from './turns.ts'
import { tokensIn } from './usage.ts'
import { gitCommonDirectory, readyHostTree } from './host-tree.ts'
import { HARDENED_GIT_CONFIG, safeGitRev } from './git.ts'
import { isolatedRunnerErrors, testsNotRun, unitStory, unitWords, type UnitPlace, type UnitRun } from './unit-story.ts'
import { readyInstalls } from './tree-installs.ts'

const run = promisify(execFile)
const GIT_TIMEOUT_MS = 120_000
/** A file read at a commit for the review being opened, so the window never waits long on it. */
const PRESENT_BUDGET_MS = 500
const SHOW_BYTES = 4 * 1024 * 1024
type Presentation = { range: string; revision: number; pending: Set<string> }

/** What the engine is asked to do: review the change from `base` to `head`, checked out at `cwd`, writing into `out`. */
export interface AssessRequest {
  /** The change or pull request it reviews. */
  target: ReviewTarget
  cwd: string
  /** Reads still-eligible observations when constructing the main model request. */
  history?: () => readonly ReviewSnapshot[]
  /** Also ask for one independent review of the code, not the story. */
  independent?: true
  /** Only Hobkin's own isolated linked checkout can prepare locked dependencies. */
  prepareLockedRuby?: true
  base: string
  head: string
  out: string
  description: { source: 'pull-request' | 'commits' | 'none'; title?: string; body?: string }
  signal: AbortSignal
  /** Called whenever the engine rewrites its progress, with the progress as it wrote it. */
  onProgress: (progress: ProgressLike) => void
}

/** The engine's answer, as far as the host needs it: the level of each unit, to sum up on the card. */
export interface AssessResult {
  units: { units: { level: 'safe' | 'mid' | 'high'; critical: boolean }[] }
  /** The one answer for the whole change, from the engine: risky or safe to deploy, and why. */
  answer?: { deploy: 'risky' | 'safe'; why: string }
  /** Whether a model wrote the story's words and checked it, or the facts alone did. */
  storyBy: 'model' | 'host'
}

/** The engine. `change-review`'s `changeReview` in a live host; a fake in tests. */
export type AssessRun = (request: AssessRequest) => Promise<AssessResult>

/** Progress as the engine writes it (`review-progress/1`). Only what the host shows is read. */
export interface ProgressLike {
  percent: number
  now: string
  eta_seconds: number | null
  steps: { id: string; status: string; done: number; total: number; seconds: number | null; note?: string }[]
}

/** What the host reads of a test run in the engine's graph.json. */
interface GraphRun {
  kind: string
  outcome?: string
  node?: string
  tests?: string[]
  failed?: string[]
  failed_at?: { path: string; line: number }[]
  cases?: TestRun['cases']
  output_tail?: unknown
  /** Why the run tells nothing of how its files did. */
  not_run?: unknown
}

/** What the host reads of the engine's graph.json: its nodes, every test run, and the change's tests no run ran. */
interface GraphFile {
  base?: string
  head?: string
  model_checks?: Review['models']
  property_checks?: unknown
  suggestions?: unknown
  nodes?: GraphNode[]
  runs?: GraphRun[]
  not_run?: { path?: unknown; why?: unknown }[]
  /** What the scan says of how far it saw, as notes. */
  coverage?: { notes?: unknown }
}

/** Keep only positive observations from the isolated suite. A stack frame is not an HTTP response or a cause. */
function suiteObservations(tail: string): Pick<UnitRun, 'testCount' | 'testError'> {
  const plain = tail.replace(/\x1b\[[\d;]*m/g, '')
  const testCount = Number(/^\s*(\d+) (?:runs|tests), \d+ assertions?, 0 failures?, \d+ errors?, \d+ skips?\s*$/m.exec(plain)?.[1])
  const statuses = new Set([...plain.matchAll(/^[ \t]*(?:I, \[[^\r\n]*\] +INFO -- : )?Completed (5\d\d)(?=\s|$)/gm)].map(m => Number(m[1])))
  const httpStatus = statuses.size === 1 ? statuses.values().next().value : undefined
  const assetLookup = /\b(?:base|manifest)\.rb:\d+:in ['`](?:block (?:\(\d+ levels\) )?in )?Sprockets::(?:Base#find_asset|Manifest#find)'[ \t]*$/m.test(plain)
  const testError = { ...(httpStatus ? { httpStatus } : {}), ...(assetLookup ? { assetLookup } : {}) }
  return { ...(testCount ? { testCount } : {}), ...(assetLookup || httpStatus ? { testError } : {}) }
}

function isolatedPath(run: GraphRun): string | undefined {
  const path = run.tests?.length === 1 ? run.tests[0] : undefined
  if (!path || run.failed?.some(file => file !== path) || run.failed_at?.some(at => at.path !== path) || run.cases?.some(c => c.path !== path)) return undefined
  return path
}

/** A run as the unit story reads it. One that says why it tells nothing of its files keeps that reason. */
function unitRunOf(run: GraphRun, exactRange = false): UnitRun {
  const baseline = run.kind === 'baseline' && !run.node && !run.not_run && (!run.outcome || run.outcome === 'failed')
  const tail = baseline && typeof run.output_tail === 'string' ? run.output_tail : undefined
  const runnerErrors = tail && errorOnlyCount(tail)
  return {
    kind: run.kind,
    ...(run.kind === 'baseline' && !run.node && run.outcome === 'setup-failed' ? { setupFailed: true } : {}),
    ...(runnerErrors ? { runnerErrors } : {}),
    ...(runnerErrors && exactRange && isolatedPath(run) && tail ? suiteObservations(tail) : {}),
    ...(run.node ? { node: run.node } : {}),
    tests: run.tests ?? [],
    failed: run.failed ?? [],
    ...(run.failed_at ? { failed_at: run.failed_at } : {}),
    ...(run.cases ? { cases: run.cases } : {}),
    ...(typeof run.not_run === 'string' && run.not_run ? { not_run: run.not_run } : {}),
  }
}

/** What the host reads of a node in the engine's graph.json. */
interface GraphNode {
  id: string
  kind: string
  symbol: string
  path: string
  /** At head, or at base for a removed one. */
  lines: [number, number]
  change: 'added' | 'modified' | 'removed' | 'none'
  level: { current: Level } | null
  critical: boolean
  /** A removed definition something still refers to says so here. */
  extras?: { broken?: string }
  /** The Reviewer's own name and line for it. */
  told?: { title?: string; what?: string }
  /** The Reviewer took it out of the map, for this reason. */
  hidden?: string
  /** The test runs that concern it. */
  runs?: GraphRun[]
  /** What its change does, how far tests show it, who it reaches and what undoes it, each with what it rests on: a proof of `tests were not run: …` when no test could run. */
  facts?: Partial<Record<'effect' | 'proof' | 'exposure' | 'undo', { value?: unknown; evidence?: string }>>
  /** What the review found of it, by the kind of thing found and who found it. */
  findings?: { rule?: unknown; by?: unknown; text?: unknown }[]
  questions?: unknown[]
  /** Why its entry in the map could not be checked, when it could not. */
  unverified?: string
  confidence?: unknown
  sensitive?: unknown[]
  callers?: { total?: unknown }
}

const OLD_FAILURE = `Baseline: ${runWords('failed')}.`
const SUITE_ERRORS = 'Baseline: the test suites ran and reported errors, with 0 failures.'

/** Old reports classified Minitest E as F. Correct the presentation only when *every* negative
 * baseline receipt in this exact comparison explicitly says zero failures. Keep the raw report,
 * the risk level, CI and mutation evidence intact. Mixed and incomplete receipts do not qualify. */
function errorOnlyFiles(graph: GraphFile | null | undefined, head: string, base: string | undefined): Set<string> {
  const files = new Set<string>()
  if (!graph || graph.head !== head || !base || graph.base !== base) return files
  for (const run of [...(graph.runs ?? []), ...(graph.nodes ?? []).flatMap(node => node.runs ?? [])]) {
    if (run.kind !== 'baseline' || run.node) continue
    if (run.outcome !== 'failed' && !run.failed?.length && !run.failed_at?.length && !run.cases?.some(c => c.status === 'failed')) continue
    if (!unitRunOf(run).runnerErrors) return new Set()
    const path = isolatedPath(run)
    if (path) files.add(path)
  }
  return files
}

/** Correct only generated claims about a baseline test. A failed write, a counterexample on
 * revert and a failure reported by CI have different meanings. Never edit the source or diff. */
function reconcileTestWords(line: string, files: ReadonlySet<string>): string {
  if (!files.size) return line
  return line.split(/(?<=[.!?;])\s+/).map(part => {
    if (/\b(?:CI|revert|without the change|put back|made to throw)\b/i.test(part)) return part
    return part.replace(/(\b(?:case|request|test)\b[^.;!?]*?) (?:still )?fails(?: at head)?(?:, without a failure trace[^.]+)?\.$/i, '$1 remains unverified. The test suite reported errors, with 0 failures.')
      .replace(/\bthe failing (.{1,80}?) request\b/i, 'the unverified $1 request')
  }).join(' ')
}

const failureReason = (files: ReadonlySet<string>, line: unknown) => {
  const path = typeof line === 'string' && /^(.*?) fails here with the change in place\.$/.exec(line)?.[1]
  return path && files.has(path) ? path : undefined
}

function reconcileUnit(unit: Unit, files: ReadonlySet<string>): Unit {
  if (!files.size || typeof unit.what !== 'string' || !Array.isArray(unit.why_level)) return unit
  const correct = (text: string) => reconcileTestWords(text, files)
  return {
    ...unit, what: correct(unit.what),
    why_level: unit.why_level.map(line => {
      const path = failureReason(files, line)
      return path ? `${path}: the test suite ran and reported errors, with 0 failures.` : correct(line)
    }),
    questions: (unit.questions ?? []).map(q => ({ ...q, text: correct(q.text) })),
    ...(unit.members ? { members: unit.members.map(m => ({ ...m, what: correct(m.what) })) } : {}),
  }
}

const RANK: Record<Level, number> = { safe: 0, mid: 1, high: 2 }
const worse = (a: Level, b: Level) => (RANK[b] > RANK[a] ? b : a)

/**
 * The graph review with the change review's levels laid over it, so the levels show on the Review page: a code or file
 * node takes the worst level of the rated definitions its lines at head overlap, or, when it only removes lines, of the
 * removed ones its lines at base overlap; and a step takes the worst of its focus. Nothing else changes.
 */
export function withLevels(review: Review, assessment: Pick<ChangeAssessment, 'nodes'>): Review {
  if (!assessment.nodes.length) return review
  const overlaps = overlapsOf(review, assessment.nodes)
  const nodes = review.nodes.map((node) => {
    // The worst rated definition it overlaps gives its level, and the unit of the story that tells it.
    const removes = node.anchors.every((anchor) => anchor.side === 'deleted')
    let rated: RatedNode | undefined
    for (const candidate of overlaps.get(node.id) ?? []) {
      if (candidate.removed && !removes) continue
      if (!rated || RANK[candidate.level] > RANK[rated.level]) rated = candidate
    }
    return rated ? { ...node, level: rated.level, ...(rated.unit ? { unit: rated.unit } : {}) } : node
  })
  const levelOf = new Map(nodes.map((node) => [node.id, node.level]))
  const story = review.story.map((step) => {
    const levels = step.focus.map((id) => levelOf.get(id)).filter((level): level is Level => Boolean(level))
    return levels.length ? { ...step, level: levels.reduce(worse) } : step
  })
  return { ...review, nodes, story }
}

/**
 * The rated definitions each code or file node's lines overlap, in the order its anchors and the ratings come: one at
 * head on the node's lines at head, and one the change removed on its lines at base.
 */
function overlapsOf(review: Review, rated: readonly RatedNode[]): Map<string, RatedNode[]> {
  const basePathOf = new Map(review.files.map((file) => [file.id, file.oldPath ?? file.path]))
  const headPathOf = new Map(review.files.map((file) => [file.id, file.path]))
  const found = new Map<string, RatedNode[]>()
  for (const node of review.nodes) {
    if (node.kind !== 'code' && node.kind !== 'file') continue
    const hits: RatedNode[] = []
    for (const anchor of node.anchors) {
      const atBase = anchor.side === 'deleted'
      const path = (atBase ? basePathOf : headPathOf).get(anchor.fileId)
      for (const candidate of rated) {
        if (Boolean(candidate.removed) !== atBase || candidate.path !== path) continue
        if (candidate.lines[1] < anchor.startLine || candidate.lines[0] > anchor.endLine) continue
        if (!hits.includes(candidate)) hits.push(candidate)
      }
    }
    if (hits.length) found.set(node.id, hits)
  }
  return found
}

/** A node's kind of change: an acceptance line is the spec's prose, a test is a test unless it only moved or was reformatted, the rest is its file's. */
function bucketOf(node: ReviewNode, buckets: ReadonlyMap<string, NodeBucket>): NodeBucket {
  if (node.kind === 'criterion') return 'docs'
  const path = node.subtitle ?? ''
  if (node.kind === 'context') return pathBucket(path)
  const file = buckets.get(path) ?? pathBucket(path)
  if (node.kind === 'test') return file === 'moved' || file === 'format' ? file : 'test'
  return file
}

/**
 * What the review's own way in and tests say of each node (spec 055): the changed code each context node is on the way
 * in to, by name, and for changed code how many tests covered it when the change removed every one.
 */
function standingOf(nodes: readonly ReviewNode[]): { wayIn: Map<string, string>; testsGone: Map<string, number> } {
  const wayIn = new Map<string, string>()
  for (const node of nodes) for (const id of node.lifecycle?.origin?.chain ?? []) if (!wayIn.has(id)) wayIn.set(id, node.title)
  const covering = new Map<string, ReviewNode[]>()
  for (const test of nodes.filter((node) => node.kind === 'test')) for (const id of test.covers ?? []) covering.set(id, [...(covering.get(id) ?? []), test])
  const testsGone = new Map<string, number>()
  for (const [id, tests] of covering) if (tests.every((test) => test.change === 'deleted')) testsGone.set(id, tests.length)
  return { wayIn, testsGone }
}

/**
 * The review with how much attention each node asks for laid over it (spec 053): its tier, its place from 1 and up to
 * three reasons in plain words, from the rated definitions its lines at head overlap, and else from what is known of it,
 * such as a test's run or its file's kind; and its bucket, from `buckets`, each changed file's by its path. Context on
 * the way in to changed code says so, and so does changed code whose every test the change removed.
 */
export function withAttention(review: Review, assessment: Pick<ChangeAssessment, 'nodes'>, buckets: ReadonlyMap<string, NodeBucket>, notRun: ReadonlyMap<string, string> = new Map()): Review {
  const overlaps = overlapsOf(review, assessment.nodes)
  const { wayIn, testsGone } = standingOf(review.nodes)
  const weighed = review.nodes.map((node) => {
    const bucket = bucketOf(node, buckets)
    const size = (node.stats?.additions ?? 0) + (node.stats?.deletions ?? 0)
    const why = notRun.get(node.id)
    const way = node.kind === 'context' ? wayIn.get(node.id) : undefined
    const gone = testsGone.get(node.id)
    const attention = attentionOf({
      kind: node.kind,
      bucket,
      change: node.change,
      size,
      ...(node.status ? { status: node.status } : {}),
      ...(node.runnerError ? { suiteError: node.summary } : why ? { notRun: why } : {}),
      ...(node.warning ? { warning: node.warning } : {}),
      ...(way ? { wayIn: way } : {}),
      ...(gone ? { testsGone: gone } : {}),
      ...(node.assertionsRemoved ? { assertionsRemoved: node.assertionsRemoved } : {}),
      rated: overlaps.get(node.id) ?? [],
    })
    return { node, bucket, size, ...attention }
  })
  const ranks = rankAttention(weighed.map(({ node, tier, strength, size }) => ({ id: node.id, tier, strength, size })))
  const nodes = weighed.map(({ node, bucket, tier, reasons }) => ({
    ...node,
    bucket,
    attention: { tier, rank: ranks.get(node.id)!, reasons },
  }))
  return { ...review, nodes }
}

/** A changed node's way in, once a caller of it in the review is wired but leads to no way in: the scan's "no callers" no longer holds. */
const CALLERS_LEAD_NOWHERE = 'None of its callers in the review leads to a way in.'
/** The note a scan leaves when an older agentic-search refused newer options it was given, as the engine's scan words it. */
const REFUSED_OPTIONS = /^This agentic-search does not take /
/** Why a blind check did not run that is no news: no model was asked for the review at all. */
const NO_MODEL = 'no model to ask'

/** "a", "a and b", "a, b and 2 more". */
function namedAll(names: readonly string[]): string {
  const shown = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : [...names]
  return shown.length < 2 ? (shown[0] ?? '') : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`
}

/**
 * Code and files tests reach only through a caller they test, each with that caller: walked from each node a test
 * exercises, along the call wires a request takes, then along the tests' paths for what the walk did not reach.
 */
function crossedThroughCallers({ nodes, edges, paths = [] }: Pick<Review, 'nodes' | 'edges' | 'paths'>): Map<string, string> {
  const kinds = new Map(nodes.map((node) => [node.id, node.kind]))
  const isCode = (id: string) => kinds.get(id) === 'code' || kinds.get(id) === 'file'
  const tested = new Set(edges.filter((edge) => edge.kind === 'exercises' && kinds.get(edge.from) === 'test' && isCode(edge.to)).map((edge) => edge.to))
  // Who a request passes on to: a `called-by` wire runs from the called code to its caller.
  const calls = new Map<string, string[]>()
  for (const edge of edges) {
    const pair = edge.kind === 'calls' ? [edge.from, edge.to] : edge.kind === 'called-by' ? [edge.to, edge.from] : null
    if (pair) calls.set(pair[0]!, [...(calls.get(pair[0]!) ?? []), pair[1]!])
  }
  const crossed = new Map<string, string>()
  for (const start of tested) {
    const seen = new Set([start])
    const walk = (id: string) => {
      if (seen.has(id) || tested.has(id)) return
      seen.add(id)
      if (isCode(id) && !crossed.has(id)) crossed.set(id, start)
      for (const next of calls.get(id) ?? []) walk(next)
    }
    for (const next of calls.get(start) ?? []) walk(next)
  }
  for (const path of paths) {
    let through: string | null = null
    for (const hop of path.hops) {
      if (tested.has(hop)) through = hop
      else if (through && isCode(hop) && !crossed.has(hop)) crossed.set(hop, through)
    }
  }
  return crossed
}

/** A scout's report as the change review saved it in scouts.json, as far as the notice reads it. */
type SavedScout = { read?: unknown; area?: { label?: unknown } } | null

/**
 * The one notice for the areas of a large change its scouts could not read (spec 086), from the change review's
 * scouts.json, read without trust: it says first what was not read, by the areas' names, then that they are unchecked.
 * Null when every area was read, or no scout ran.
 */
function scoutsNotice(scouts: unknown): string | null {
  const saved: SavedScout[] = Array.isArray(scouts) ? scouts : []
  const unread = saved.flatMap((report) => {
    const label = report?.read === false ? cleanProse(report.area?.label, PROSE_LIMIT.summary) : ''
    // The area that holds every zone past the fifth is named by them.
    return label ? [label.replace(/^The rest: (.+)$/, 'the rest ($1)')] : []
  })
  if (!unread.length) return null
  const one = unread.length === 1
  return `${count(unread.length, 'area')} of this large change ${one ? 'was' : 'were'} not read by Hobkin: ${listed(unread)}. Treat ${one ? 'it' : 'them'} as unchecked.`
}

/**
 * The review made to agree with its own map before attention weighs it and its story is told. A changed node the scan
 * found nothing calling, while the map wires a caller to it, says none of its callers leads to a way in. Code that tests
 * reach only through a caller they test is named, by that caller. A blind check that did not run, unless no model was
 * asked at all, a scan that ran without the newer options an older agentic-search refused, and the areas of a large
 * change no scout could read are said in its notices.
 */
export function reconcileWithMap(
  review: Review,
  { coverage, blind, scouts, propertyChecks }: { coverage?: { notes?: unknown } | null; blind?: ChangeAssessment['blind'] | null; scouts?: unknown; propertyChecks?: readonly PropertyEvidence[] },
): Review {
  const notices = [...review.notices]
  const titled = new Map(review.nodes.map((node) => [node.id, node.title]))
  const called = new Set(review.edges.flatMap((edge) => (edge.kind === 'calls' ? [edge.to] : edge.kind === 'called-by' ? [edge.from] : [])))
  const nodes = review.nodes.map((node) => {
    if (node.lifecycle?.none !== 'no-callers' || !called.has(node.id)) return node
    notices.push(`${node.title}: the scan found nothing that calls it, but the map wires a caller to it. ${CALLERS_LEAD_NOWHERE}`)
    return { ...node, lifecycle: { ...node.lifecycle, path: CALLERS_LEAD_NOWHERE } }
  })
  const byCaller = new Map<string, string[]>()
  for (const [id, through] of crossedThroughCallers(review)) byCaller.set(through, [...(byCaller.get(through) ?? []), titled.get(id) ?? id])
  for (const [through, names] of byCaller) notices.push(`Tests reach ${namedAll(names)} only through ${titled.get(through) ?? through}, a caller they test.`)
  const notes = Array.isArray(coverage?.notes) ? coverage.notes.filter((note): note is string => typeof note === 'string') : []
  notices.push(...notes.filter((note) => REFUSED_OPTIONS.test(note)))
  if (blind && !blind.ran && blind.note && blind.note !== NO_MODEL) notices.push(`The blind check did not run: ${blind.note.replace(/\.+$/, '')}.`)
  const unread = scoutsNotice(scouts)
  if (unread) notices.push(unread)
  if (propertyChecks?.length) notices.push(...propertyNoticeLines(propertyChecks))
  return { ...review, nodes, notices: [...new Set(notices)] }
}

const EFFECTS: ReadonlySet<string> = new Set<Effect>(['text', 'behaviour', 'interface', 'data', 'load'])
const PROOFS: ReadonlySet<string> = new Set<Proof>(['lifecycle-observed', 'lifecycle', 'isolated', 'mocked', 'ci-passed', 'none', 'unknown', 'not-applicable'])
const EXPOSURES: ReadonlySet<string> = new Set<Exposure>(['nobody-yet', 'subset', 'everyone', 'at-load', 'not-established'])
const UNDOS: ReadonlySet<string> = new Set<Undo>(['flag', 'flag-with-residue', 'rollback', 'none'])
const CONFIDENCES: ReadonlySet<string> = new Set(['low', 'medium', 'high'])

/** A value the engine wrote, when it is one the host knows. */
function known<Value extends string>(allowed: ReadonlySet<string>, value: unknown): Value | undefined {
  return typeof value === 'string' && allowed.has(value) ? (value as Value) : undefined
}

/** What the change review found of a definition, as the window needs it, and what the blind check said of its unit. */
function foundOf(node: GraphNode, checked: BlindCheck['units'][number] | undefined, errors: ReadonlySet<string>): Partial<RatedNode> {
  const effect = known<Effect>(EFFECTS, node.facts?.effect?.value)
  const proof = known<Proof>(PROOFS, node.facts?.proof?.value)
  const exposure = known<Exposure>(EXPOSURES, node.facts?.exposure?.value)
  const undo = known<Undo>(UNDOS, node.facts?.undo?.value)
  const confidence = known<'low' | 'medium' | 'high'>(CONFIDENCES, node.confidence)
  const findings = (Array.isArray(node.findings) ? node.findings : []).flatMap((finding) => {
    if (typeof finding?.rule !== 'string') return []
    if (finding.rule === 'failing-test' && finding.by === 'proof' && failureReason(errors, finding.text)) return []
    return [{ rule: finding.rule, by: typeof finding.by === 'string' ? finding.by : '' }]
  })
  const questions = Array.isArray(node.questions) ? node.questions.length : 0
  const sensitive = (Array.isArray(node.sensitive) ? node.sensitive : []).filter((name): name is string => typeof name === 'string')
  const callers = typeof node.callers?.total === 'number' ? node.callers.total : undefined
  const blindLevel = checked?.level_i_would_give
  const blind = checked && {
    agrees: checked.agree !== 'no',
    level: blindLevel === 'safe' || blindLevel === 'mid' || blindLevel === 'high' ? blindLevel : null,
  }
  return {
    ...(effect ? { effect } : {}),
    ...(proof ? { proof } : {}),
    ...(exposure ? { exposure } : {}),
    ...(undo ? { undo } : {}),
    ...(findings.length ? { findings } : {}),
    ...(questions ? { questions } : {}),
    ...(node.unverified ? { unverified: true } : {}),
    ...(confidence ? { confidence } : {}),
    ...(sensitive.length ? { sensitive } : {}),
    ...(callers != null ? { callers } : {}),
    ...(blind ? { blind } : {}),
  }
}

/** Runs git in a folder, as itself: no shell, a timeout, and never a prompt for a password. */
export type GitRun = (cwd: string, ...args: string[]) => Promise<string>

/** git with this time limit, for work that reaches GitHub and may take longer, such as a fetch. */
export const gitWithin =
  (timeoutMs: number): GitRun =>
  async (cwd, ...args) =>
    (await run('git', ['-C', cwd, ...HARDENED_GIT_CONFIG, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024, timeout: timeoutMs, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } })).stdout.trim()

export const gitIn: GitRun = gitWithin(GIT_TIMEOUT_MS)

/** Only a linked worktree has a `.git` file, so a folder that passes this is never the project's own. */
const isLinkedTree = (tree: string) => Boolean(statSync(join(tree, '.git'), { throwIfNoEntry: false })?.isFile())

/** A failed Git command alone doesn't prove the link broke. Recover only a missing entry in this repo. */
function lostReviewLink(tree: string, common: string): boolean {
  const link = /^gitdir: (.+)$/.exec(readFileSync(join(tree, '.git'), 'utf8').trim())
  if (!link) return false
  const entry = resolve(tree, link[1]!)
  return dirname(entry) === join(common, 'worktrees') && !statSync(entry, { throwIfNoEntry: false })
}

/**
 * The review's own checkout of a project, at `head`, clean. It is a linked worktree kept between reviews (no clone,
 * no copy of the history), detached so it holds no branch. What a review changed in it, or left behind, is thrown
 * away before the next one: it is the review's, never the user's folder. A tree that cannot be readied, such as one
 * whose link to the repository broke, would fail every review after it, so it moves aside for a new one, as Hobkin's
 * own trees do. Then it gets the packages the change needs (`tree-installs.ts`): the folder's own installs where its
 * lockfiles are the change's, and an install of its own where they are not, with what was installed said.
 */
export async function readyReviewTree({ repo, tree, head, git = gitIn, log, say, skipInstalls = false }: { repo: string; tree: string; head: string; git?: GitRun; log?: (line: string) => void; say?: (line: string) => void; skipInstalls?: boolean }): Promise<string> {
  safeGitRev(head, 'commit')
  if (resolve(tree) === resolve(repo)) throw new Error('A review tree is never the project’s own folder.')
  if (existsSync(tree) && !isLinkedTree(tree)) throw new Error(`${tree} is not a review worktree, so it is left alone.`)
  const atHead = async () => {
    const at = await git(tree, 'rev-parse', 'HEAD')
    if (at !== head) throw new Error(`The review tree is at ${at.slice(0, 7)}, not ${head.slice(0, 7)}.`)
  }
  if (existsSync(tree)) {
    // A slug or host alias can be reassigned. Check before either checkout or clean, outside broken-tree recovery.
    const [expected, linked, projectPath, treePath] = await Promise.all([
      gitCommonDirectory(repo, git), gitCommonDirectory(tree, git).catch(() => null), realpath(repo), realpath(tree),
    ])
    if (treePath === projectPath || (linked ? linked !== expected : !lostReviewLink(tree, expected))) {
      throw new Error(`${tree} is not a worktree of ${repo}, so it is left alone.`)
    }
    try {
      if (!linked) throw new Error('Git could not read the review worktree link.')
      await git(tree, 'checkout', '--quiet', '--detach', '--force', head)
      // Untracked files a run left behind go. Ignored ones, such as an install, stay.
      await git(tree, 'clean', '-fdq')
      await atHead()
    } catch (error) {
      // It may hold something, so it is never deleted. Git drops its entry as the new tree is made, and any lock in there goes with it.
      const aside = `${tree}-broken-${new Date().toISOString().replace(/[:.]/g, '-')}`
      renameSync(tree, aside)
      const why = (error as { stderr?: string }).stderr?.trim().split('\n', 1)[0] || (error instanceof Error ? error.message : String(error))
      log?.(`The review tree could not be readied (${why}), so it moved to ${aside} and a new one is made.`)
    }
  }
  if (!existsSync(tree)) {
    mkdirSync(dirname(tree), { recursive: true, mode: 0o700 })
    // A tree deleted or moved aside keeps its entry until git is told.
    await git(repo, 'worktree', 'prune')
    await git(repo, 'worktree', 'add', '--quiet', '--detach', tree, head)
    await atHead()
  }
  if (!skipInstalls) {
    for (const line of await readyInstalls({ repo, tree, kept: `${tree}.installs.json`, git, say })) log?.(`Review tree ${tree}: ${line}`)
  }
  return tree
}

const short = (head: string) => head.slice(0, 12)

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Written in full beside the file, then put in place, so a reader never sees half of it. */
function writeWhole(file: string, text: string) {
  const next = `${file}.${process.pid}.next`
  writeFileSync(next, text, { mode: 0o600 })
  renameSync(next, file)
}

function readJson<Value>(file: string): Value | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Value
  } catch {
    return null
  }
}

/** Where a change's reviews keep their artifacts: one folder per commit, beside the change's graph review. */
export function assessmentFolder(root: string, target: ReviewTarget, head: string) {
  return join(root, 'client', 'reviews', reviewFolder(target), 'change-review', short(head))
}

/** Preserve the completed range before its head-keyed output folder is reused for another base. */
async function archiveRetargeted(out: string, base: string, head: string): Promise<void> {
  let previous: AssessmentSummary['range']
  try { previous = (JSON.parse(await readFile(join(out, 'summary.json'), 'utf8')) as AssessmentSummary).range }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error }
  if (!previous || previous.head !== head || previous.base === base || !/^[a-f0-9]{40}$/.test(head) || typeof previous.base !== 'string' || !/^[a-f0-9]{40}$/.test(previous.base)) return
  const archive = join(dirname(dirname(out)), 'history', `${previous.base}..${head}`, 'assessment')
  await mkdir(dirname(archive), { recursive: true, mode: 0o700 })
  try { await rename(out, archive) }
  catch (error) {
    if (!['EEXIST', 'ENOTEMPTY'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error
    await cp(out, archive, { recursive: true })
    await rm(out, { recursive: true })
  }
}

/** The card's summary of finished units: the worst level, whether any is critical, and how many need the user. */
export function summarize(result: AssessResult, at: string): AssessmentSummary {
  const units = result.units.units
  const countAt = (level: Level) => units.filter((unit) => unit.level === level).length
  const worstLevel: Level = countAt('high') > 0 ? 'high' : countAt('mid') > 0 ? 'mid' : 'safe'
  return {
    level: worstLevel,
    critical: units.some((unit) => unit.critical),
    needsYou: countAt('high'),
    worthALook: countAt('mid'),
    safe: countAt('safe'),
    storyBy: result.storyBy,
    at,
    ...(result.answer ? { deploy: result.answer.deploy, why: result.answer.why } : {}),
  }
}

/** A pull request, as a review target. */
type PullTarget = Extract<ReviewTarget, { kind: 'pull' }>

/** The review tree of a target's repository: one per project, and one per pull request repository, apart for each named code host. */
export function treeOf(root: string, target: ReviewTarget): string {
  return join(root, 'client', 'review-trees', target.kind === 'change' ? target.slug : `pr+${target.host ? `${target.host}+` : ''}${target.owner}+${target.repo}`)
}

/** The most lines a run's log keeps: the latest. */
export const LOG_LINES = 40

/** Every step of a run, none started, for a run that waits its turn: the engine plans all of them every time. */
export const pendingSteps = (): NonNullable<AssessmentStatus['steps']> => STEP_IDS.map((id) => ({ id, status: 'pending', done: 0, total: 1, seconds: null }))

/** Each step of the engine, in plain words, for the log. */
const STEP_WORDS: Record<string, string> = {
  triage: 'Sorting the changed files',
  'map-search': 'Finding every changed definition',
  'map-proof': "Running the project's tests and model checks",
  'risk-floor': 'Rating each definition',
  'risk-model': 'Reviewing and reorganizing the map',
  shape: 'Grouping the definitions into units',
  story: 'Writing the story',
  'blind-check': 'The blind check',
  'confirm-ratings': 'Confirming ratings with the reviewer',
}

const capitalized = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`)

/**
 * What the engine says it is doing, as a line of the log in plain words. Its step's name goes, a test run says what it
 * showed, and a step that ended says how.
 */
export function progressWords(now: string): string {
  const ran = /^map-proof: (baseline|revert|probe|reach) run for (.+): (\d+) test files?(?:, exit (-?\d+)| requested; ([\w-]+)(?:: (.+))?)$/.exec(now)
  if (ran) {
    const [, kind, who, files, exit, outcome, reason] = ran
    const result = outcome ? runWords(outcome) : `command exited ${exit} (test outcome unknown)`
    return sentence(`${capitalized(kind!)} run for ${who}: ${count(Number(files), 'test file')} requested; ${result}${reason ? `: ${reason}` : ''}`)
  }
  const step = /^([a-z-]+): (.*)$/.exec(now)
  if (!step || !STEP_WORDS[step[1]!]) return sentence(capitalized(now))
  const [, id, said] = step
  const name = STEP_WORDS[id!]!
  if (said === 'done') return `${name}: done.`
  const ended = /^(skipped|failed), (.*)$/.exec(said!)
  if (ended) return `${name}: ${ended[1]}, ${sentence(ended[2]!)}`
  return sentence(capitalized(said!))
}

/** A finished run in words: its one answer for the whole change, and why. */
function finishedWords(summary: AssessmentSummary): string {
  const deploy = deployOf(summary)
  return `${deploy ? DEPLOY_WORDS[deploy] : 'No deployment verdict'}. ${deployWhy(summary)}`
}

/**
 * The newest finished review of a target, at whatever commit: its commit, its answer and when it finished. It is what a
 * new review says it comes after. Undefined when the target was never reviewed to the end.
 */
async function lastSummary(root: string, target: ReviewTarget): Promise<AssessmentSummary['before']> {
  const folder = dirname(assessmentFolder(root, target, '0'.repeat(40)))
  let newest: { head: string; summary: AssessmentSummary } | undefined
  let heads: string[]
  try {
    heads = await readdir(folder)
  } catch {
    return undefined
  }
  const read = async <Value>(file: string) => readFile(file, 'utf8').then(text => JSON.parse(text) as Value).catch(() => null)
  for (const head of heads) {
    const summary = await read<AssessmentSummary>(join(folder, head, 'summary.json'))
    if (summary?.at && summary.deploy !== null && (!newest || summary.at > newest.summary.at)) {
      const graph = await read<TestGraph>(join(folder, head, 'graph.json'))
      if (!assessTestEvidence(graph).obsolete) newest = { head, summary }
    }
  }
  return newest ? { head: newest.head, deploy: deployOf(newest.summary)!, at: newest.summary.at } : undefined
}

export interface AssessmentsOptions {
  root: string
  run: AssessRun
  observations?: (target: ReviewTarget) => { project: string; history: () => readonly ReviewSnapshot[] } | undefined
  /** A finished change's project folder, or null when Hobkin knows none. */
  repoOf: (slug: string) => string | null
  /** A pull request's repository on this Mac, with its head in it, found, cloned or fetched as needed. Without it no pull request is reviewed. */
  pullRepo?: (target: PullTarget, head: string, say: (text: string) => void) => Promise<string>
  /** The review tree a code host names for a target's repository, used in place of Hobkin's own worktree, or null for none. */
  hostTree?: (target: ReviewTarget) => HostTree | null
  git?: GitRun
  onChange?: () => void
  onStarting?: (target: ReviewTarget, head: string, base: string) => void
  /** Called when refreshed hosted checks revoke prior CI credit or introduce a failure on a change review. Falls back to `onStarting`. */
  onRevoked?: (target: ReviewTarget, head: string, base: string) => void
  explicitMerge?: (target: ReviewTarget, head: string) => boolean
  /** A run finished and its review is ready, with its summary and what it reviewed. Once for each run that finishes. */
  onReady?: (ready: { target: ReviewTarget; head: string; summary: AssessmentSummary; request?: AssessmentRequest }) => void
  /** Read-only exact-head property verification evidence for a target revision; never writes or waits. */
  propertyEvidence?: (target: ReviewTarget, head: string) => readonly PropertyEvidence[]
  /** What asks for the visibility of a finished review again (`visibilityDue`). Without it that score stays as it is. */
  visibility?: {
    /** What is known of the project's monitoring, as its Reviewer is handed it, or undefined while nothing is. */
    monitoring: (target: ReviewTarget) => readonly string[] | undefined
    /** The Reviewer, with what its calls took kept in the review's folder. */
    model: (folder: string) => ModelRunner
    /** The tries the rules allow, when they say. */
    tries: () => number | undefined
  }
  log?: (line: string) => void
  now?: () => number
}

/** One change review to run. */
export interface AssessJob {
  target: ReviewTarget
  head: string
  base: string
  description: AssessRequest['description']
  /** What it reviews, for its status. */
  request?: AssessmentRequest
  /** What the preparation of its graph did before it, so its log reads from the start. */
  log?: readonly AssessmentLogLine[]
  /** When the user asked for it, so the time a window shows counts from there. */
  startedAt?: string
}

/** What a run reviews, its log, and when it was asked for, kept beside how it stands. */
interface RunRecord {
  base: string
  request?: AssessmentRequest
  log: AssessmentLogLine[]
  startedAt: string
}

/** Units in the order the story numbers them: high first, then mid, then safe, each in the order the units came. */
const inStoryOrder = (units: readonly Unit[]) => (['high', 'mid', 'safe'] as const).flatMap((level) => units.filter((unit) => unit.level === level))

/**
 * The words a story was written with, read back from it: its heading, its "Does" line, and each unit's heading and
 * "What changed", where they differ from the unit's own. For a run that kept them nowhere else.
 */
export function wordsInStory(story: string, units: Units | null): StoryWords | null {
  if (!units) return null
  const numbered = inStoryOrder(units.units)
  const said: NonNullable<StoryWords['units']> = {}
  let unit: Unit | undefined
  let fence = ''
  for (const line of story.split('\n')) {
    // Code blocks hold the change's own lines, never the story's words.
    const mark = /^(`{3,})/.exec(line)?.[1]
    if (fence) {
      if (mark && mark.length >= fence.length && line.trim() === mark) fence = ''
      continue
    }
    if (mark) {
      fence = mark
      continue
    }
    const heading = /^### (\d+)\. (.+) \((?:high|mid|safe)(?:, critical)?\)$/.exec(line)
    if (heading) {
      unit = numbered[Number(heading[1]) - 1]
      if (unit && heading[2] !== unit.title) said[unit.id] = { title: heading[2]! }
      continue
    }
    const what = /^\*\*What changed:\*\* (.+)$/.exec(line)?.[1]
    if (unit && what && what !== unit.what) said[unit.id] = { ...said[unit.id], what }
  }
  const title = story.split('\n').find((line) => line.startsWith('# '))?.slice(2).trim()
  const does = story.split('\n').find((line) => line.startsWith('**Does:** '))?.slice('**Does:** '.length).trim()
  return { ...(title ? { title } : {}), ...(does ? { does } : {}), units: said }
}

const capitalize = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`

/**
 * A unit as the window shows it: the model's title and what changed first, and the engine's own words as plain as it
 * writes them now, for a run an older engine wrote: no stop number, no rule name, an entry point named once.
 */
export function toldUnit(unit: Unit, said?: { title?: string; what?: string }): Unit {
  // A unit an engine wrote has every field; one without them keeps its own, with the model's words over them.
  if (typeof unit.where !== 'string' || typeof unit.what !== 'string' || !Array.isArray(unit.why_level)) return { ...unit, ...(said?.title ? { title: said.title } : {}), ...(said?.what ? { what: said.what } : {}) }
  const where = unit.where
    .replace(/^Stop \d+\. /, '')
    .replace(/^Outside the request path: (.)/, (_all, first: string) => first.toUpperCase())
    .replace(/^Reached from (.+?)\.( |$)/, (_all, list: string, rest: string) => `Reached from ${[...new Set(list.split(', ').map((entry) => entry.replace(/ \([\w -]+\)$/, '')))].join(', ')}.${rest}`)
  const why = unit.why_level.filter((line) => !/^Floor rule \d+\.$/.test(line)).map((line) => (/^Floor rule \d+: /.test(line) ? capitalize(line.replace(/^Floor rule \d+: /, '')) : line))
  const old = /^`([^`]+)` in `[^`]+` \(lines \d+ to \d+\) was (changed|added|removed), with (\d+) changed lines?\./.exec(unit.what)
  const lines = old ? `${old[3]} ${old[3] === '1' ? 'line' : 'lines'}` : ''
  const plain = old ? (old[2] === 'added' ? `Adds \`${old[1]}\`, ${lines}.` : old[2] === 'removed' ? `Removes \`${old[1]}\`.` : `Changes ${lines} in \`${old[1]}\`.`) : unit.what
  return { ...unit, title: said?.title ?? unit.title, what: said?.what ?? plain, where, why_level: why }
}

/** How the change review's proof says no test could run, before why. */
const NOT_RUN = 'tests were not run: '

/**
 * Why a run failed, kept beside its progress, so a later host tells a run that failed for a reason of its own from one
 * that was cut short by a quit or a crash, which leaves its progress and nothing else.
 */
const FAILED_FILE = 'failed.json'
/** Written when a run that was cut short is started again, so that happens once for each commit. */
const RESTARTED_FILE = 'restarted.json'
/** When the Reviewer was last asked for the visibility alone and gave none, so it is asked again a day later. */
const UNRATED_FILE = 'visibility-unrated.json'
/** A run that was cut short, and has not been started again yet. */
const CUT_SHORT = 'An earlier review of this commit stopped before it finished.'
/** A run that was cut short again after it was started again. */
const CUT_SHORT_TWICE = 'This review stopped before it finished twice, so it is not started again by itself.'

/** Why a run that close() stopped failed. */
const STOPPED = 'The review was stopped before it finished.'
/** Why a run the user stopped did not finish. */
const STOPPED_BY_USER = 'Stopped before it finished, as you asked.'
/**
 * How many change reviews run at once. Each runs its change's tests in a review checkout, so two that share one
 * checkout (two changes of one project) still take turns there, while reviews of different projects run together.
 */
const AT_ONCE = 4

/** A file a change touched, as the host says it. */
export interface TouchedFile {
  path: string
  status: string
  oldPath?: string
}

const ENGINE_STATUSES: readonly string[] = ['added', 'modified', 'deleted', 'renamed', 'copied'] satisfies ChangedFile['status'][]
/** The files of a change as the engine's facts read them, for a finished review whose diff is not read again. */
const engineFiles = (files: readonly TouchedFile[]): ChangedFile[] =>
  files.map(({ path, status, oldPath }) => ({
    path,
    ...(oldPath ? { oldPath } : {}),
    status: (ENGINE_STATUSES.includes(status) ? status : 'modified') as ChangedFile['status'],
    added: 0,
    deleted: 0,
    binary: false,
  }))

/** Every change review this host has run or is running, several at a time, each commit once. */
export class Assessments {
  private readonly queue: AssessJob[] = []
  private readonly live = new Map<string, AssessmentStatus>()
  private readonly records = new Map<string, RunRecord>()
  /** Each reviewed commit's file buckets, found once from both sides of its files. */
  private readonly buckets = new Map<string, Map<string, NodeBucket>>()
  /** Immutable blobs, keyed by the review and commit for review.file. Misses are never permanent. */
  private readonly heads = new Map<string, string>()
  private readonly presentations = new Map<string, Presentation>()
  private readonly fetching = new Map<string, Promise<string | null>>()
  private readonly retryAfter = new Map<string, number>()
  private readonly blobSlots = Array.from({ length: 4 }, () => Promise.resolve())
  private nextSlot = 0
  /** A finished graph's range and ratings are read together. */
  private readonly ratings = new Map<string, { at: number; summaryAt: number; obsolete: boolean; unrun: boolean; base?: string; head?: string; needs: ReviewNeeds | null; notRated: { tries: number; why: string } | null }>()
  /** The last one waiting for each review tree, so a tree has one user at a time. */
  private readonly turns = new Map<string, Promise<void>>()
  private readonly controller = new AbortController()
  /** The one finished review whose visibility is asked for again now. */
  private rating: Promise<boolean> | null = null
  /** The reviews under way, each with the way to stop that one alone. */
  private readonly active = new Map<string, { run: Promise<void>; stop: AbortController; target: ReviewTarget; why?: string }>()
  private readonly options: AssessmentsOptions

  constructor(options: AssessmentsOptions) {
    this.options = options
  }

  private key = (target: ReviewTarget, head: string) => `${reviewIdOf(target)}@${head}`

  private clockIso() {
    return new Date((this.options.now ?? Date.now)()).toISOString()
  }

  private set(target: ReviewTarget, head: string, status: AssessmentStatus) {
    this.live.set(this.key(target, head), status)
    this.options.onChange?.()
  }

  /** Adds a line to the run's log, keeping the latest `LOG_LINES`. */
  private say(target: ReviewTarget, head: string, text: string, step?: string) {
    const record = this.records.get(this.key(target, head))
    if (!record) return
    record.log.push({ at: this.clockIso(), ...(step ? { step } : {}), text })
    if (record.log.length > LOG_LINES) record.log.splice(0, record.log.length - LOG_LINES)
  }

  private propertyRows(target: ReviewTarget, head: string, graph?: { head?: unknown; property_checks?: unknown } | null): PropertyEvidence[] {
    if (!isFullHeadSha(head)) return []
    if (this.options.propertyEvidence) {
      try {
        return normalizePropertyEvidence({ head, rows: this.options.propertyEvidence(target, head) }, head)
      } catch (error) {
        this.options.log?.(`Property verification of ${reviewIdOf(target)} at ${head.slice(0, 7)} could not be read: ${messageOf(error)}`)
        return []
      }
    }
    return normalizeStoredPropertyChecks(graph?.property_checks, graph?.head, head)
  }

  private withPropertySummary(target: ReviewTarget, head: string, summary: AssessmentSummary, graph?: GraphFile | null): AssessmentSummary {
    const stored = graph !== undefined || this.options.propertyEvidence ? graph : readJson<GraphFile>(join(assessmentFolder(this.options.root, target, head), 'graph.json'))
    const corrected = summary.why === OLD_FAILURE && this.ratingsOf(target, head)?.notRated?.why === SUITE_ERRORS ? { ...summary, why: SUITE_ERRORS } : summary
    return overlayPropertySummary(corrected, this.propertyRows(target, head, stored))
  }

  /** Plain-text notices for exact-head property verification evidence, even before a Change Review completes. */
  propertyNotices(target: ReviewTarget, head: string): string[] {
    const graph = this.options.propertyEvidence ? null : readJson<GraphFile>(join(assessmentFolder(this.options.root, target, head), 'graph.json'))
    return propertyNoticeLines(this.propertyRows(target, head, graph))
  }

  /** How the review of this commit stands: from this host's memory, else from what an earlier run left in the home. */
  status(target: ReviewTarget, head: string | null, base?: string): AssessmentStatus {
    if (!head) return { state: 'idle', head: null }
    const key = this.key(target, head)
    const record = this.records.get(key)
    if (base && record && record.base !== base) {
      const replacement = this.queue.find(job => this.key(job.target, job.head) === key && job.base === base)
      return replacement ? { state: 'queued', head, request: replacement.request, startedAt: replacement.startedAt } : { state: 'idle', head }
    }
    const kept = record ? { ...(record.request ? { request: record.request } : {}), ...(record.log.length ? { log: [...record.log] } : {}) } : {}
    const known = this.live.get(this.key(target, head))
    if (known && known.state !== 'ready') return { ...known, ...kept }
    const folder = assessmentFolder(this.options.root, target, head)
    const summary = known?.summary ?? readJson<AssessmentSummary>(join(folder, 'summary.json'))
    if (summary) return this.matches(target, head, base, summary) ? { state: 'ready', head, summary: this.withPropertySummary(target, head, summary), ...kept } : { state: 'idle', head }
    const failed = readJson<{ error?: unknown }>(join(folder, FAILED_FILE))
    if (typeof failed?.error === 'string') return { state: 'failed', head, error: failed.error }
    if (existsSync(join(folder, 'progress.json'))) {
      const restarted = existsSync(join(folder, RESTARTED_FILE))
      return { state: 'failed', head, error: restarted ? CUT_SHORT_TWICE : CUT_SHORT }
    }
    return { state: 'idle', head }
  }

  /**
   * Whether the review of this commit was cut short, as by a quit or a crash, and was not started again since: it left
   * its progress, no answer and no error of its own, and nothing in this host runs it or ran it.
   */
  cutShort(target: ReviewTarget, head: string): boolean {
    if (this.live.has(this.key(target, head))) return false
    const folder = assessmentFolder(this.options.root, target, head)
    if (!existsSync(join(folder, 'progress.json'))) return false
    return !['summary.json', FAILED_FILE, RESTARTED_FILE].some((name) => existsSync(join(folder, name)))
  }

  /** Keeps why a run failed beside what it wrote, when it wrote anything. A run that never started its folder leaves nothing to tell apart. */
  private keepFailure(target: ReviewTarget, head: string, error: string) {
    const folder = assessmentFolder(this.options.root, target, head)
    if (!existsSync(folder)) return
    try {
      writeWhole(join(folder, FAILED_FILE), JSON.stringify({ error, at: this.clockIso() }))
    } catch (failure) {
      this.options.log?.(`Change review of ${reviewIdOf(target)} at ${head.slice(0, 7)}: why it failed could not be kept: ${messageOf(failure)}`)
    }
  }

  /**
   * Reviews a change at `head` in the background. A commit already reviewed, queued or under way is left as it is, so
   * the same commit is never reviewed twice. `again` reviews it once more.
   */
  start(job: AssessJob, { again = false }: { again?: boolean } = {}): AssessmentStatus {
    const now = this.status(job.target, job.head, job.base)
    if (this.options.explicitMerge?.(job.target, job.head)) return now
    if (now.state === 'queued' || now.state === 'running') return now
    if (now.state === 'ready' && !again) return now
    const key = this.key(job.target, job.head)
    const view = this.presentations.get(reviewIdOf(job.target))
    if (view) this.presentations.set(reviewIdOf(job.target), { range: '', revision: view.revision, pending: new Set() })
    const older = this.queue.findIndex(entry => this.key(entry.target, entry.head) === key)
    if (older >= 0) this.queue.splice(older, 1)
    const active = this.active.get(key)
    if (active) {
      // Both ranges write the same commit folder. Stop the first and wait for it to release the tree.
      active.stop.abort()
      this.queue.push(job)
      return this.status(job.target, job.head, job.base)
    }
    const startedAt = job.startedAt ?? this.clockIso()
    // Started again after it was cut short: said beside it, so a run that keeps dying is started again once.
    if (this.cutShort(job.target, job.head)) {
      const folder = assessmentFolder(this.options.root, job.target, job.head)
      writeWhole(join(folder, RESTARTED_FILE), JSON.stringify({ at: startedAt }))
    }
    this.records.set(this.key(job.target, job.head), { base: job.base, ...(job.request ? { request: job.request } : {}), log: (job.log ?? []).slice(-LOG_LINES), startedAt })
    if (this.active.size >= AT_ONCE) this.say(job.target, job.head, `Waiting its turn: ${AT_ONCE} reviews are running.`)
    this.queue.push(job)
    this.set(job.target, job.head, { state: 'queued', head: job.head, startedAt, percent: 0, eta: null, now: 'waiting its turn', steps: pendingSteps() })
    // Nothing runs on the caller's turn: `start` only queues, and the host publishes its state first.
    void Promise.resolve().then(() => this.pump())
    return this.status(job.target, job.head)
  }

  /** Starts what waits, up to `AT_ONCE` at a time. Each run can be stopped alone, and all of them by `close`. */
  private pump() {
    while (this.active.size < AT_ONCE && this.queue.length && !this.controller.signal.aborted) {
      const next = this.queue.findIndex(entry => !this.active.has(this.key(entry.target, entry.head)))
      if (next < 0) return
      const job = this.queue.splice(next, 1)[0]!
      const key = this.key(job.target, job.head)
      if (this.records.get(key)?.base !== job.base) this.records.set(key, { base: job.base, request: job.request, log: [...(job.log ?? [])], startedAt: job.startedAt ?? this.clockIso() })
      if (this.options.explicitMerge?.(job.target, job.head)) {
        this.live.delete(key)
        this.records.delete(key)
        this.options.onChange?.()
        continue
      }
      const stop = new AbortController()
      const signal = AbortSignal.any([this.controller.signal, stop.signal])
      const run = this.one(job, signal)
        .catch((error: unknown) => {
          const message = stop.signal.aborted ? (this.active.get(key)?.why ?? STOPPED_BY_USER) : messageOf(error)
          // One the host's close stopped was cut short, and says nothing of its own: a later host starts it again.
          if (stop.signal.aborted || !this.controller.signal.aborted) this.keepFailure(job.target, job.head, message)
          this.options.log?.(`Change review of ${reviewIdOf(job.target)} at ${job.head.slice(0, 7)} failed: ${message}`)
          this.say(job.target, job.head, `Stopped: ${message}`)
          this.set(job.target, job.head, { state: 'failed', head: job.head, error: message })
        })
        .finally(() => {
          this.active.delete(key)
          this.pump()
        })
      this.active.set(key, { run, stop, target: job.target })
    }
  }

  /**
   * Takes a target's change review out of the queue while it only waits its turn, as for a change an agent works on
   * again: one under way goes on. Returns whether one was waiting.
   */
  unqueue(target: ReviewTarget, why: string, head?: string): boolean {
    const mine = `${reviewIdOf(target)}@`
    let dropped = false
    for (let index = this.queue.length - 1; index >= 0; index -= 1) {
      const job = this.queue[index]!
      if (!this.key(job.target, job.head).startsWith(mine) || (head && job.head !== head)) continue
      this.queue.splice(index, 1)
      this.live.delete(this.key(job.target, job.head))
      this.records.delete(this.key(job.target, job.head))
      this.options.log?.(`Change review of ${reviewIdOf(target)} at ${job.head.slice(0, 7)} was taken out of the queue: ${why}`)
      dropped = true
    }
    if (dropped) this.options.onChange?.()
    return dropped
  }

  /** The targets with a change review waiting or under way, each once. */
  pending(): ReviewTarget[] {
    const targets = new Map<string, ReviewTarget>()
    for (const { target } of [...this.queue, ...this.active.values()]) targets.set(reviewIdOf(target), target)
    return [...targets.values()]
  }

  /**
   * Stops the change review of a target, waiting or under way, at whatever commit. Its tests are stopped where they
   * are and its checkout is put back. `why` is what its status says: the user's word unless another is given. Returns
   * whether there was one to stop.
   */
  stop(target: ReviewTarget, why: string = STOPPED_BY_USER, head?: string): boolean {
    const mine = `${reviewIdOf(target)}@`
    let stopped = false
    for (let index = this.queue.length - 1; index >= 0; index -= 1) {
      const job = this.queue[index]!
      if (!this.key(job.target, job.head).startsWith(mine) || (head && job.head !== head)) continue
      this.queue.splice(index, 1)
      this.say(job.target, job.head, `Stopped: ${why}`)
      this.set(job.target, job.head, { state: 'failed', head: job.head, error: why })
      stopped = true
    }
    for (const [key, entry] of this.active) {
      if (!key.startsWith(mine) || (head && key !== this.key(target, head))) continue
      entry.why = why
      entry.stop.abort()
      stopped = true
    }
    return stopped
  }

  /** The repository a target's change is in on this Mac: a project's own folder, or a pull request's clone. */
  private async repoFor(target: ReviewTarget, head: string, say: (text: string) => void): Promise<string> {
    if (target.kind === 'change') {
      const repo = this.options.repoOf(target.slug)
      if (!repo) throw new Error(`Hobkin knows no folder for the project ${target.slug}.`)
      return repo
    }
    if (!this.options.pullRepo) throw new Error('This host checks out no pull requests, so it cannot review one.')
    return this.options.pullRepo(target, head, say)
  }

  /**
   * Readies the review tree of the target's repository at `head` and lends it to `use`, one user at a time, so a run's
   * tests and a preparation's scan never share a checkout. The tree is the review's own, never the user's folder.
   */
  async inTree<Value>(target: ReviewTarget, repo: string | (() => Promise<string>), head: string, use: (tree: string) => Promise<Value>, say?: (text: string) => void, base?: string): Promise<Value> {
    // A code host's own tree, when it names one: Hobkin then makes no worktree of its own for the repository.
    const hosted = this.options.hostTree?.(target) ?? null
    const tree = hosted?.path ?? treeOf(this.options.root, target)
    const before = this.turns.get(tree) ?? Promise.resolve()
    let release = () => {}
    const mine = new Promise<void>((resolve) => (release = resolve))
    const tail = before.then(() => mine)
    this.turns.set(tree, tail)
    try {
      await before
      // The repository is found once the checkout is this run's: its turn was taken the moment it asked.
      const from = typeof repo === 'string' ? repo : await repo()
      say?.(`Readying the review checkout at ${head.slice(0, 7)}.`)
      if (hosted) {
        if (!base) throw new Error("The code host's review tree is fitted to the change, so it needs the commit the change starts from.")
        await readyHostTree({ tree: hosted, repo: from, base, head })
      } else await readyReviewTree({ repo: from, tree, head, git: this.options.git ?? gitIn, log: this.options.log, skipInstalls: target.kind === 'pull', ...(say ? { say } : {}) })
      return await use(tree)
    } finally {
      release()
      if (this.turns.get(tree) === tail) this.turns.delete(tree)
    }
  }

  private async one({ target, head, base, description }: AssessJob, signal: AbortSignal) {
    this.options.onStarting?.(target, head, base)
    const observations = this.options.observations?.(target)
    const { root } = this.options
    const say = (text: string, step?: string) => this.say(target, head, text, step)
    // Every update of a run says when it started, so a window that opens late still counts from the start.
    const startedAt = this.records.get(this.key(target, head))?.startedAt ?? this.clockIso()
    const running = (status: Omit<AssessmentStatus, 'state' | 'head' | 'startedAt'>) => this.set(target, head, { state: 'running', head, startedAt, ...status })
    const opening = { percent: 0, now: 'checking the change out in the review tree', eta: null, steps: pendingSteps() }
    // Another review that uses the same checkout goes first: this one waits, and says so, until the checkout is free.
    if (this.turns.has(this.options.hostTree?.(target)?.path ?? treeOf(root, target))) {
      say('Waiting for another review of the same project, which is using its review checkout.')
      this.set(target, head, { state: 'queued', head, startedAt, ...opening, now: 'waiting for another review of the same project' })
    } else running(opening)
    // The review of this change before this one, read before this run takes its place, so the two can be told apart.
    const out = assessmentFolder(root, target, head)
    let previous: AssessmentSummary['before']
    const result = await this.inTree(
      target,
      async () => {
        // Reserve the checkout's turn before any asynchronous archive I/O can reorder the queue.
        signal.throwIfAborted()
        previous = await lastSummary(root, target)
        await archiveRetargeted(out, base, head)
        // Supersede the grade before checkout: a preflight failure or restart cannot publish it again.
        await mkdir(out, { recursive: true, mode: 0o700 })
        await rm(join(out, 'summary.json'), { force: true })
        await rm(join(out, FAILED_FILE), { force: true })
        signal.throwIfAborted()
        return this.repoFor(target, head, say)
      },
      head,
      async (tree) => {
        if (signal.aborted) throw new Error(STOPPED)
        running(opening)
        let said = ''
        return this.options.run({
          target,
          cwd: tree,
          independent: true,
          ...(observations ? { history: observations.history } : {}),
          ...(target.kind === 'change' && tree === treeOf(root, target) && !this.options.hostTree?.(target) && isLinkedTree(tree) ? { prepareLockedRuby: true } : {}),
          base,
          head,
          out,
          description,
          signal,
          onProgress: (progress) => {
            if (progress.now !== said) {
              said = progress.now
              say(progressWords(progress.now), progress.steps.find((step) => step.status === 'running')?.id)
            }
            running({
              percent: progress.percent,
              // In plain words: the engine's own line leads with the name of its step.
              now: progressWords(progress.now),
              eta: progress.eta_seconds,
              steps: progress.steps.map(({ id, status, done, total, seconds, note }) => ({ id, status, done, total, seconds, ...(note ? { note } : {}) })),
            })
          },
        })
      },
      say,
      base,
    )
    // A run stopped on the way has not finished, whatever it answered, so no summary says it has.
    if (signal.aborted) throw new Error(STOPPED)
    const summary: AssessmentSummary = { ...summarize(result, this.clockIso()), range: { base, head }, ...(previous ? { before: previous } : {}) }
    const folder = assessmentFolder(root, target, head)
    const graph = readJson<TestGraph & GraphFile>(join(folder, 'graph.json'))
    const evidence = assessTestEvidence(graph)
    if (evidence.obsolete) throw new Error(evidence.why)
    if (evidence.why) {
      if (deployOf(summary) === 'safe') summary.deploy = null
      summary.why = evidence.why
    }
    writeWhole(join(folder, 'summary.json'), JSON.stringify({ ...summary, learningProject: observations?.project }))
    const shownSummary = this.withPropertySummary(target, head, summary, graph)
    say(`Finished: ${finishedWords(shownSummary)}`)
    this.set(target, head, { state: 'ready', head, summary })
    try {
      const request = this.records.get(this.key(target, head))?.request
      await this.options.onReady?.({ target, head, summary: shownSummary, ...(request ? { request } : {}) })
    } catch (error) {
      this.options.log?.(`Change review of ${reviewIdOf(target)} at ${head.slice(0, 7)}: what was told of it failed: ${messageOf(error)}`)
    }
  }

  /**
   * What a finished review wrote: the story and its units, for the Review screen. Null until one is ready. The units
   * carry the model's words where it wrote some, so the window shows them first.
   */
  read(target: ReviewTarget, head: string, base?: string): ChangeAssessment | null {
    const folder = assessmentFolder(this.options.root, target, head)
    const summary = readJson<AssessmentSummary>(join(folder, 'summary.json'))
    if (!summary || !this.matches(target, head, base, summary)) return null
    let story: string
    try {
      story = readFileSync(join(folder, 'story.md'), 'utf8')
    } catch {
      return null
    }
    const written = readJson<Units>(join(folder, 'units.json'))
    // A run from before story-words.json kept the model's words in its story only.
    const words = readJson<StoryWords>(join(folder, 'story-words.json')) ?? (summary.storyBy === 'model' ? wordsInStory(story, written) : null)
    const graph = readJson<GraphFile>(join(folder, 'graph.json'))
    const suggestions = !summary.carried && base && summary.range?.base === base && summary.range.head === head && graph?.base === base && graph.head === head
      ? savedSuggestions({ base, head }, graph.suggestions) : []
    const errors = errorOnlyFiles(graph, head, base ?? summary.range?.base)
    const units = written && { ...written, units: written.units.map(unit => reconcileUnit(toldUnit(unit, words?.units?.[unit.id]), errors)) }
    if (errors.size) {
      if (summary.why === OLD_FAILURE) summary.why = SUITE_ERRORS
      // Preserve the original narrative and code samples, with the correction before the transcript.
      story = `> ${SUITE_ERRORS} The original review below counted those errors as test failures.\n\n${story}`
    }
    const propertyChecks = this.propertyRows(target, head, graph)
    const unitOf = new Map((units?.units ?? []).flatMap((unit) => unit.nodes.map((node) => [node, unit] as const)))
    const blind = readJson<ChangeAssessment['blind']>(join(folder, 'blind-check.json'))
    const checkedUnits = new Map((Array.isArray(blind?.check?.units) ? blind.check.units : []).map((unit) => [unit.id, unit]))
    return {
      head,
      summary: overlayPropertySummary(summary, propertyChecks),
      ...(suggestions.length ? { suggestions } : {}),
      story: applyPropertyEvidenceToStory(story, propertyChecks, summary.deploy === 'safe' ? summary.why : undefined),
      units,
      triage: readJson(join(folder, 'triage.json')),
      blind,
      progress: readJson(join(folder, 'progress.json')),
      // A node is at its unit's level, as the story tells it: the graph keeps only its own, and an unverified node is
      // high in its unit whatever the graph says. A removed one sits on lines at base, and is marked so.
      nodes: (graph?.nodes ?? []).flatMap((node) => {
        const unit = unitOf.get(node.id)
        const level = unit?.level ?? node.level?.current
        if (node.kind === 'test' || !level) return []
        const removed = node.change === 'removed' ? { removed: true as const } : {}
        const rated = {
          id: node.id,
          symbol: node.symbol,
          path: node.path,
          lines: node.lines,
          level,
          critical: node.critical,
          unit: unit?.id ?? null,
          ...removed,
          ...foundOf(node, unit && checkedUnits.get(unit.id), errors),
        }
        return [rated]
      }),
    }
  }

  /**
   * The review as its change review tells it: each node at its unit's level, and one step per unit in the order the
   * story walks, after an opening with the change's claim. Null until a change review is ready for the review's commit.
   */
  present(target: ReviewTarget, review: Review, files?: readonly ReviewFileContents[], stillCurrent: (() => boolean) | null = () => true): Review | null {
    const deadline = performance.now() + PRESENT_BUDGET_MS
    const id = reviewIdOf(target)
    const range = `${review.change.base}..${review.change.head}`
    let presentation = this.presentations.get(id)
    if (presentation?.range !== range) {
      presentation = { range, revision: presentation?.revision ?? 0, pending: new Set() }
      this.presentations.set(id, presentation)
    }
    const assessment = this.read(target, review.change.head, review.change.base)
    if (!assessment?.units) return null
    const folder = assessmentFolder(this.options.root, target, review.change.head)
    const graph = readJson<GraphFile>(join(folder, 'graph.json'))
    const places: UnitPlace[] = (graph?.nodes ?? []).map(({ id, kind, symbol, path, lines, change, extras, told, hidden }) => ({
      id,
      kind,
      symbol,
      path,
      lines,
      change,
      ...(extras?.broken ? { broken: true } : {}),
      ...(told ? { told } : {}),
      ...(hidden ? { hidden } : {}),
    }))
    // Every run once: a run that concerns several definitions is listed under each of them, and the graph lists them all.
    const runs = new Map<string, UnitRun>()
    const recorded = [...(graph?.nodes ?? []).flatMap((node) => node.runs ?? []), ...(graph?.runs ?? [])]
    for (const run of recorded) {
      const projected = unitRunOf(run, graph?.head === review.change.head && graph.base === review.change.base)
      // Repeated requests can have different receipts. Do not overwrite an explicit failure with a later error.
      runs.set(JSON.stringify(projected), projected)
    }
    const unrun = (graph?.not_run ?? []).flatMap(({ path, why }) => (typeof path === 'string' && typeof why === 'string' ? [{ path, why }] : []))
    // read() already applied and reconciled the unit text. Do not put the raw model answer back over it.
    const opening = readJson<StoryWords>(join(folder, 'story-words.json'))
    const words = opening && { title: opening.title, does: opening.does }
    const levelled = withLevels(review, assessment)
    // When no test could run, every definition's proof says why.
    const notRun = (graph?.nodes ?? []).map((node) => node.facts?.proof?.evidence ?? '').find((evidence) => evidence.startsWith(NOT_RUN))?.slice(NOT_RUN.length)
    const prepared = new Map(files?.map(file => [file.path, file.head]))
    const tested = { units: assessment.units.units, places, words, sources: prepared, runs: [...runs.values()], ...(runs.size === 0 && notRun ? { notRun } : {}), ...(unrun.length ? { unrun } : {}) }
    const { summary } = assessment
    const sameRange = !summary.carried && graph?.head === review.change.head && graph.base === review.change.base &&
      summary.range?.head === graph.head && summary.range.base === graph.base
    const facts = readEngineFacts(graph)
    function* linkedCases() {
      for (const part of facts.parts) for (const item of part.tests) if (item.relation !== 'removed') yield item
    }
    const nodes = unitWords(levelled, { ...tested, compareCases: sameRange, linkedCases: sameRange ? linkedCases() : undefined })
    // What the change review's own walk found that the host's did not (spec 055), before attention weighs it.
    let repos: string[] | undefined
    const placesForRead = () => repos ??= [...new Set([this.options.hostTree?.(target)?.path ?? treeOf(this.options.root, target), target.kind === 'change' ? this.options.repoOf(target.slug) : null])].filter((place): place is string => Boolean(place && existsSync(place)))
    const readHead = (path: string) => prepared.has(path) ? prepared.get(path)! : this.headText(target, review.change.head, path, deadline, presentation, placesForRead, stillCurrent)
    const found = withEngineFacts({ ...levelled, nodes }, facts, files, readHead, tested.runs)
    // Made to agree with its own map before anything is weighed or told: callers the map wires, what tests reach through them.
    const propertyChecks = this.propertyRows(target, review.change.head, graph)
    const reconciled = reconcileWithMap(found, { coverage: graph?.coverage ?? null, blind: assessment.blind, scouts: readJson(join(folder, 'scouts.json')), propertyChecks })
    // What each node asks of the reviewer, once tests say how they ran (spec 053).
    const told = withAttention(reconciled, assessment, this.bucketsOf(target, review, files), testsNotRun(levelled, tested))
    const story = unitStory(told, { units: assessment.units.units, places, words, story: assessment.story, buckets: assessment.triage?.buckets ?? [] })
    const runnerErrors = isolatedRunnerErrors(tested.runs)
    const setupFailed = [...new Set(tested.runs.flatMap(run => run.setupFailed ? run.tests.filter(isSafePath) : []))]
    // Only the current review's own model can offer an example. Never hydrate absent files for it.
    const prediction = files && opening?.experiment && summary.storyBy === 'model' && sameRange
      ? citedPrediction(told, files, opening.experiment) : undefined
    return { ...told, story, ...(prediction ? { prediction } : {}), ...(setupFailed.length ? { setupFailed } : {}), ...(runnerErrors ? { runnerErrors } : {}), ...(graph?.head === review.change.head && graph.model_checks ? { models: graph.model_checks } : {}) }
  }

  /**
   * A file as it is at a reviewed commit, read from git in the review's checkout or the project's folder, once. Null when
   * neither has it, or the path is not one inside the repository.
   */
  private headText(target: ReviewTarget, head: string, path: string, deadline: number, view: Presentation, placesForRead: () => string[], stillCurrent: (() => boolean) | null): string | null {
    if (!isSafePath(path) || !/^[a-f0-9]{40}$/.test(head) || this.controller.signal.aborted) return null
    const key = `${this.key(target, head)}\u0000${path}`
    const cached = this.heads.get(key)
    if (cached != null) return cached
    if (view.pending.has(path) || (this.retryAfter.get(key) ?? 0) > Date.now()) return null
    const places = placesForRead()
    const args = [...HARDENED_GIT_CONFIG, 'show', '--no-ext-diff', '--no-textconv', `${head}:${path}`]
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
    Object.assign(env, { GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' })
    for (const cwd of places) {
      const timeout = Math.floor(deadline - performance.now())
      if (timeout <= 0) break
      try {
        const text = execFileSync('git', args, { cwd, encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: SHOW_BYTES, stdio: ['ignore', 'pipe', 'ignore'], env: { ...env, GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' } })
        this.heads.set(key, text)
        return text
      } catch { /* A promisor may have the blob; never wait for it here. */ }
    }
    if (places.length && stillCurrent) {
      const id = reviewIdOf(target)
      const current = () => !this.controller.signal.aborted && this.presentations.get(id) === view
      view.pending.add(path)
      void (async () => {
        try {
          for (const cwd of places) {
            if (!current()) return
            const text = await this.fetchText(cwd, head, path, env)
            if (text === null) continue
            if (current() && stillCurrent()) {
              this.heads.set(key, text)
              view.revision++
              this.options.onChange?.()
            }
            return
          }
          if (current()) this.retryAfter.set(key, Date.now() + 30_000)
        } finally { view.pending.delete(path) }
      })().catch(error => this.options.log?.(`Review file update failed: ${messageOf(error)}`))
    }
    return null
  }

  private fetchText(cwd: string, head: string, path: string, env: NodeJS.ProcessEnv): Promise<string | null> {
    const key = JSON.stringify([cwd, head, path])
    const existing = this.fetching.get(key)
    if (existing) return existing
    const slot = this.nextSlot++ % this.blobSlots.length
    const fetch = this.blobSlots[slot]!.then(async () => {
      if (this.controller.signal.aborted) return null
      const { stdout } = await run('git', [...HARDENED_GIT_CONFIG, 'show', '--no-ext-diff', '--no-textconv', `${head}:${path}`], { cwd, env: { ...env, ...(process.env.GIT_ALLOW_PROTOCOL !== undefined ? { GIT_ALLOW_PROTOCOL: process.env.GIT_ALLOW_PROTOCOL } : {}) }, encoding: 'utf8', timeout: 20_000, maxBuffer: SHOW_BYTES, signal: this.controller.signal })
      return stdout
    }).catch(() => null).finally(() => this.fetching.delete(key))
    this.blobSlots[slot] = fetch.then(() => {})
    this.fetching.set(key, fetch)
    return fetch
  }

  presentationRevision(target: ReviewTarget): number {
    return this.presentations.get(reviewIdOf(target))?.revision ?? 0
  }

  /**
   * The user's five questions as a finished change review at this commit answered them (spec 058), with Hobkin's rate
   * and floors and when it finished, or null when it is not finished or not rated. Read again only when its graph is.
   */
  needsOf(target: ReviewTarget, head: string, base?: string): ReviewNeeds | null {
    const live = this.live.get(this.key(target, head))
    if (live && live.state !== 'ready') return null
    const read = this.ratingsOf(target, head)
    return read && (!base || read.base === base) ? read.needs : null
  }

  private matches(target: ReviewTarget, head: string, base: string | undefined, summary: AssessmentSummary): boolean {
    const old = this.ratingsOf(target, head)
    if (old?.obsolete || (!old && existsSync(join(assessmentFolder(this.options.root, target, head), 'graph.json')))) return false
    if (summary.range) return summary.range.head === head && (!base || summary.range.base === base)
    if (!base) return true
    return old?.base === base && old.head === head
  }

  /** Whether a finished review at this commit was made while its CI was still to come, so its hosted checks are worth reading again. */
  checksPendingAt(target: ReviewTarget, head: string): boolean {
    const graph = readJson<{ head?: string; hostedChecks?: HostedChecks }>(join(assessmentFolder(this.options.root, target, head), 'graph.json'))
    return Boolean(graph?.hostedChecks && graph.head === head && checksPending(graph.hostedChecks))
  }

  /**
   * Hosted checks read again for a finished review, guarding against out-of-order stale successes overwriting newer
   * failures while allowing reruns/failures/truncation/revocations to update an already-settled review. Recomputes
   * units, `passed_in_ci`, and `graph.needs` (re-applying caps and `ProofDecision` with no model call), clears cached
   * ratings, and withdraws stale recorded grades on revocation. Answers whether anything was written.
   */
  updateChecks(target: ReviewTarget, head: string, fresh: HostedChecks, files: readonly { path: string; status: string }[]): boolean {
    const folder = assessmentFolder(this.options.root, target, head)
    const graph = readJson<{
      base?: string
      head?: string
      hostedChecks?: HostedChecks
      heldBases?: string[]
      nodes?: EngineNode[]
      runs?: TestRun[]
      passed_in_ci?: CiPass[]
      checks?: 'once' | 'hosted'
      model_checks?: ModelCheck[]
      needs?: EngineNeeds
    }>(join(folder, 'graph.json'))
    if (!graph || graph.head !== head || fresh.status !== 'available' || fresh.headSha !== head) return false
    if (JSON.stringify(graph.hostedChecks ?? null) === JSON.stringify(fresh)) return false
    if (isStaleSuccessOverFailure(graph.hostedChecks, fresh, head)) return false
    const settled = !checksPending(fresh)
    const more = fresh.checks.length > (graph.hostedChecks?.checks.length ?? 0)
    const prevWasSettled = Boolean(graph.hostedChecks && !checksPending(graph.hostedChecks))
    const degraded = hasBadConclusion(fresh, head) || fresh.truncated || (prevWasSettled && checksPending(fresh))
    if (!settled && !more && !degraded) return false

    const held = new Set((graph.heldBases ?? []).filter((sha): sha is string => typeof sha === 'string'))
    const written = readJson<{ units?: EngineUnit[] }>(join(folder, 'units.json'))
    const prevNodes = graph.nodes ?? []
    const { nodes, units, upgraded, revoked } = applyCiPassed({ nodes: prevNodes, ...(written?.units ? { units: written.units } : {}), checks: fresh, head, files, held })
    const nodesChanged = upgraded.length > 0 || revoked.length > 0 || nodes.some((node, index) => node !== prevNodes[index])

    let nextPassedInCi = graph.passed_in_ci
    if (graph.passed_in_ci?.length || graph.checks === 'hosted' || graph.checks === 'once') {
      const tracked = [...new Set([...(graph.passed_in_ci ?? []).map((entry) => entry.path), ...nodes.flatMap((node) => (node.tests ?? []).map((test) => test.path)), ...files.map((file) => file.path)])]
      const stillPassed = passedAtHead(fresh, head, tracked, held).map(({ path, job, url }) => ({ path, job, url }))
      nextPassedInCi = stillPassed.length ? stillPassed : undefined
    }

    let nextNeeds = graph.needs
    if (graph.needs && (nodesChanged || hasBadConclusion(fresh, head) !== hasBadConclusion(graph.hostedChecks, head))) {
      const facts = needsFacts({
        nodes,
        runs: graph.runs ?? [],
        passedInCi: nextPassedInCi ?? [],
        files: engineFiles(files),
        checks: graph.model_checks ?? [],
        monitoring: graph.needs.monitoring === 'given',
        ...(graph.needs.proofCoverage ? { proofCoverage: graph.needs.proofCoverage } : {}),
      })
      nextNeeds = reapplyNeedsCaps(graph.needs, facts, {
        ...(typeof graph.base === 'string' ? { base: graph.base } : {}),
        nodes,
        ...(units ? { units } : written?.units ? { units: written.units } : {}),
        runs: graph.runs ?? [],
        checks: graph.model_checks ?? [],
      })
    }

    if ((upgraded.length || revoked.length) && written && units) writeWhole(join(folder, 'units.json'), JSON.stringify({ ...written, units }))
    const nextGraph: Record<string, unknown> = { ...graph, hostedChecks: fresh, nodes, ...(nextNeeds ? { needs: nextNeeds } : {}) }
    if (nextPassedInCi) nextGraph.passed_in_ci = nextPassedInCi
    else delete nextGraph.passed_in_ci
    writeWhole(join(folder, 'graph.json'), JSON.stringify(nextGraph))
    this.ratings.delete(this.key(target, head))

    const newlyHeldOrRevoked = revoked.length > 0 || (hasBadConclusion(fresh, head) && !hasBadConclusion(graph.hostedChecks, head))
    if (newlyHeldOrRevoked && target.kind === 'change' && typeof graph.base === 'string') {
      ;(this.options.onRevoked ?? this.options.onStarting)?.(target, head, graph.base)
    }

    const partsNote = [
      upgraded.length ? `${count(upgraded.length, 'part')} became ci-passed` : '',
      revoked.length ? `${count(revoked.length, 'part')} lost ci-passed` : '',
    ].filter(Boolean).join(', ')
    this.options.log?.(`Change review of ${reviewIdOf(target)} at ${head.slice(0, 7)}: its hosted checks came in${partsNote ? `, and ${partsNote}` : ''}.`)
    return true
  }

  /**
   * Whether the visibility of a finished review at this commit is to be asked for again (spec 106): it was made while nothing was known of the
   * project's monitoring, or the project's monitoring record gained new parts since the review ran. One review at a time, and one that was asked and gave nothing waits a day.
   */
  visibilityDue(target: ReviewTarget, head: string, base?: string): boolean {
    const { visibility } = this.options
    const needs = visibility && !this.rating ? this.needsOf(target, head, base) : null
    if (!needs || needs.scores.visibility?.score === 10 || this.triedToday(target, head)) return false
    const monitoring = visibility!.monitoring(target)
    if (!monitoring?.length) return false
    if (needs.monitoring === 'unknown') return true
    const graph = readJson<{ monitoringHash?: string }>(join(assessmentFolder(this.options.root, target, head), 'graph.json'))
    const nextHash = monitoringDigest(monitoring)
    return Boolean(graph?.monitoringHash && nextHash && graph.monitoringHash !== nextHash)
  }

  /** Whether the review at this commit was asked for its visibility alone in the last day and gave none. */
  triedToday(target: ReviewTarget, head: string): boolean {
    const unrated = readJson<{ at: string }>(join(assessmentFolder(this.options.root, target, head), UNRATED_FILE))
    return Boolean(unrated) && (this.options.now ?? Date.now)() - Date.parse(unrated!.at) < FAILED_WAITS_MS
  }

  /**
   * Asks for the visibility of a finished review again and for nothing else of it: one narrow question about what it found, with no checkout and no
   * test run. Answers whether it was rated. `files` are those the change touched.
   */
  rateVisibility(target: ReviewTarget, head: string, files: readonly TouchedFile[]): Promise<boolean> {
    this.rating = this.askVisibility(target, head, engineFiles(files)).finally(() => (this.rating = null))
    return this.rating
  }

  private async askVisibility(target: ReviewTarget, head: string, files: readonly ChangedFile[]): Promise<boolean> {
    const { visibility, root } = this.options
    const folder = assessmentFolder(root, target, head)
    const read = () => ({
      graph: readJson<{ nodes?: EngineNode[]; model_checks?: ModelCheck[]; needs?: EngineNeeds }>(join(folder, 'graph.json')),
      at: readJson<AssessmentSummary>(join(folder, 'summary.json'))?.at,
    })
    const { graph, at } = read()
    const monitoring = visibility?.monitoring(target)
    if (!graph?.needs || !monitoring) return false
    const repo = target.kind === 'change' ? this.options.repoOf(target.slug) : null
    const onlyUnread = repo != null && (await changesOnlyUnread(files, gitRepo(repo), head).catch(() => false))
    const model = visibility!.model(folder)
    const story = join(folder, 'story.md')
    const problems: string[] = []
    const visible = await rateVisibility({
      kind: graph.needs.kind,
      facts: needsFacts({ nodes: graph.nodes ?? [], files, checks: graph.model_checks ?? [], monitoring: true, onlyUnread }),
      head,
      review: existsSync(story) ? readFileSync(story, 'utf8') : '',
      monitoring,
      tries: visibility!.tries() ?? DEFAULT_RATING_TRIES,
      ask: ({ system, prompt }) =>
        model({ pass: 'review', system, prompt, signal: this.controller.signal }).then(
          (text) => ({ text }),
          (error: unknown) => ({ failed: messageOf(error) }),
        ),
      locations: placesIn(graph.nodes ?? []),
      problems,
    })
    const say = (text: string) => this.options.log?.(`Change review of ${reviewIdOf(target)} at ${head.slice(0, 7)}: ${text}`)
    if (!visible) {
      // One that this host's close stopped is asked again by the next host.
      if (this.controller.signal.aborted) return false
      writeWhole(join(folder, UNRATED_FILE), JSON.stringify({ at: this.clockIso() }))
      say(`its visibility could not be rated again: ${problems.join(' ')}`)
      return false
    }
    // Read again: its CI may have come in meanwhile, which stays, and one that was built again has scores of its own.
    const now = read()
    if (!now.graph?.needs || now.at !== at) return false
    const needs: EngineNeeds = { ...now.graph.needs, monitoring: 'given', scores: { ...now.graph.needs.scores, visibility: visible } }
    const monitoringHash = monitoringDigest(monitoring)
    writeWhole(join(folder, 'graph.json'), JSON.stringify({ ...now.graph, ...(monitoringHash ? { monitoringHash } : {}), needs }))
    this.ratings.delete(this.key(target, head))
    say(`its visibility was rated again with what is known of the monitoring: ${visible.score}.`)
    return true
  }

  /** Whether a finished review at this commit could not show its tests running: they did not run, setup failed, or their outcome is not known. */
  testsUnrun(target: ReviewTarget, head: string, base?: string): boolean {
    const read = this.ratingsOf(target, head)
    return Boolean(read?.unrun && (!base || read.base === base))
  }

  /** Why a finished review at this commit could not give all five ratings, with the tries made, or null when it did or is not finished (spec 063). */
  notRatedOf(target: ReviewTarget, head: string, base?: string): { tries: number; why: string } | null {
    const read = this.ratingsOf(target, head)
    return read && (!base || read.base === base) ? read.notRated : null
  }

  /** Pin the two files that publish a draft set across async placement and remote checks. */
  suggestionRevision(target: ReviewTarget, head: string): string | null {
    const revision = this.ratingsOf(target, head)
    return revision && !revision.obsolete ? `${revision.at}:${revision.summaryAt}` : null
  }

  private ratingsOf(target: ReviewTarget, head: string) {
    const folder = assessmentFolder(this.options.root, target, head)
    const file = join(folder, 'graph.json')
    const at = statSync(file, { throwIfNoEntry: false })?.mtimeMs
    if (at == null) return null
    const key = this.key(target, head)
    const summaryFile = join(folder, 'summary.json')
    const summaryAt = statSync(summaryFile, { throwIfNoEntry: false })?.mtimeMs
    if (summaryAt == null) return null
    const kept = this.ratings.get(key)
    if (kept?.at === at && kept.summaryAt === summaryAt) return kept
    const summary = readJson<AssessmentSummary>(summaryFile)
    if (!summary?.at || (summary.range && summary.range.head !== head)) return null
    const graph = readJson<TestGraph & GraphFile & { needs?: { proofCoverage?: ReviewNeeds['proofCoverage'] } }>(file)
    if (!graph) return null
    if (graph.head && graph.head !== (summary.carried?.from ?? head)) return null
    if (summary.range && graph?.base && !summary.carried && graph.base !== summary.range.base) return null
    const { obsolete, why: evidence } = assessTestEvidence(graph)
    const why = evidence === OLD_FAILURE && errorOnlyFiles(graph, head, summary.range?.base).size ? SUITE_ERRORS : evidence
    const rated = why ? undefined : engineNeeds(graph)
    const sent = (graph as { notRated?: { tries?: unknown; why?: unknown } } | null | undefined)?.notRated
    const notRated = why ? (obsolete ? null : { tries: 0, why }) : typeof sent?.why === 'string' && Number.isInteger(sent.tries) ? { tries: sent.tries as number, why: sent.why.slice(0, 300) } : null
    const coverage = graph?.needs?.proofCoverage
    const fresh = target.kind === 'change' && summary.storyBy === 'model' && !summary.carried && !sent && at <= summaryAt && summary.range?.head === head && graph?.head === head && graph.base === summary.range.base && rated?.head === head && rated.rate != null && rated.decision?.eligibility !== 'held'
    const needs = rated ? { ...rated, at: summary.at, ...(fresh && coverage ? { proofCoverage: coverage } : {}) } : null
    const read = { at, summaryAt, obsolete, unrun: why != null && !obsolete, base: summary.range?.base ?? graph?.base, head: summary.range?.head ?? graph?.head, needs, notRated }
    this.ratings.set(key, read)
    return read
  }

  /** The fresh tokens a change review's model calls at this commit took, or null when none gave a count (spec 058). */
  tokensAt(target: ReviewTarget, head: string): number | null {
    return tokensIn(assessmentFolder(this.options.root, target, head))
  }

  /** A file the review was shown with that its prepared files do not hold: one read at the commit for a test the change review found. */
  shownFile(target: ReviewTarget, head: string, fileId: string): ReviewFileContents | null {
    const text = this.heads.get(`${this.key(target, head)}\u0000${fileId}`)
    return text == null ? null : { fileId, path: fileId, base: text, head: text, binary: false }
  }

  /**
   * Each changed file's bucket. With both sides of the files, what moved or changed only in whitespace is found too, once
   * for each commit; without them the path and the counts decide.
   */
  private bucketsOf(target: ReviewTarget, review: Review, files?: readonly ReviewFileContents[]): Map<string, NodeBucket> {
    const key = `${this.key(target, review.change.head)}:${review.change.base}`
    const kept = files ? this.buckets.get(key) : undefined
    if (kept) return kept
    const sides = new Map((files ?? []).map((file) => [file.fileId, file]))
    const changed = review.files.filter((file) => file.status !== 'unchanged')
    const found = fileBuckets(
      changed.map(({ id, path, status, binary, additions, deletions }) => ({
        path,
        status,
        binary,
        additions,
        deletions,
        base: sides.get(id)?.base ?? null,
        head: sides.get(id)?.head ?? null,
      })),
    )
    if (files) this.buckets.set(key, found)
    return found
  }

  /** Waits for whatever is queued or under way. For tests and for closing. */
  async settled(): Promise<void> {
    for (;;) {
      if (this.active.size) await Promise.allSettled([...this.active.values()].map(({ run }) => run))
      else if (this.fetching.size) await Promise.allSettled(this.fetching.values())
      else if (this.rating) await Promise.allSettled([this.rating])
      else if (this.queue.length && !this.controller.signal.aborted) await new Promise((resolve) => setImmediate(resolve))
      else return
    }
  }

  /** In-process identity for exact operator approval; not an identifier supplied by a client. */
  preparationIdentity(target: ReviewTarget, head: string): object | undefined {
    const key = this.key(target, head)
    return this.active.get(key) ?? this.queue.find(job => this.key(job.target, job.head) === key)
  }

  /** A change review of this target is waiting or under way, at any commit. */
  busy(target: ReviewTarget): boolean {
    const mine = `${reviewIdOf(target)}@`
    return [...this.live].some(([key, status]) => key.startsWith(mine) && (status.state === 'queued' || status.state === 'running'))
  }

  /** Forgets what this host remembers of a target's change reviews, once its files are gone. */
  forget(target: ReviewTarget): void {
    const mine = `${reviewIdOf(target)}@`
    this.presentations.delete(reviewIdOf(target))
    for (const map of [this.live, this.records, this.buckets, this.heads, this.ratings, this.retryAfter]) for (const key of [...map.keys()]) if (key.startsWith(mine)) map.delete(key)
  }

  close(): void {
    this.controller.abort()
    this.queue.length = 0
  }
}
