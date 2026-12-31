/**
 * A review's story once its change review is ready (spec 032): an opening with the change's claim, then the scanned way in
 * to each unit and the unit's change, then the closing the review already had. Each
 * step tells its unit: its title (a claim), what changed, and its level. Its focus is the graph's nodes that hold the
 * unit's definitions: in the same file, on overlapping lines, at head, or at base for a definition the change removed.
 * A step may hold several nodes, and the walk goes to each node once. Tests are never steps, and never in a step's focus.
 * A large change walks only its parts that need the reader, then those worth a look, at most twelve, and tells every
 * other file in one general step before the closing (spec 086). Any change with more than fourteen units caps detailed
 * steps at thirteen plus one general step so the full walkthrough stays at most fifteen steps.
 */
import type { Level, StoryWords, Unit } from '#shared/review/assessment.ts'
import { pathBucket } from '#shared/review/attention.ts'
import { testCovers } from '#shared/review/draft.ts'
import { caseOutcome } from '../../../packages/change-review/src/test-case.ts'
import { cleanProse, count, listed } from '#shared/review/prose.ts'
import { connectingEdge } from '#shared/review/story.ts'
import { HOST_TEXT_LIMIT, MAX_FOCUS, PROSE_LIMIT, SIZE_LIMIT, type NodeBucket, type NodeStatus, type Review, type ReviewFile, type ReviewNode, type StoryStep } from '#shared/review/types.ts'

/** Where one node of the change review's graph sits: at head, or at base for one the change removed. */
export interface UnitPlace {
  id: string
  /** `function`, `general` or `test`. */
  kind: string
  symbol?: string
  path: string
  lines: [number, number]
  /** `none`: unchanged code the Reviewer added beside the change, which the graph shows as context. */
  change: 'added' | 'modified' | 'removed' | 'none'
  /** A removed definition something still refers to: its lines say nothing, so only its file places it. */
  broken?: boolean
  /** The Reviewer's own name and line for it. */
  told?: { title?: string; what?: string }
  /** The Reviewer took it out of the map, for this reason: it is in no unit. */
  hidden?: string
}

/**
 * One run of test files the change review made: at head (`baseline`), with a definition put back (`revert`) or made to
 * fail (`probe`), or with a definition made to fail to see which request tests run through it (`reach`).
 */
export interface UnitRun {
  kind: string
  /** The definition a mutation run changed, by its id in the change review's graph. */
  node?: string
  tests: readonly string[]
  failed: readonly string[]
  setupFailed?: boolean
  /** Baseline suite errors when the report explicitly counted zero failures. */
  runnerErrors?: number
  testCount?: number
  testError?: ReviewNode['testError']
  /** Case-local failure locations. Missing locations say nothing about individual cases. */
  failed_at?: readonly { path: string; line: number }[]
  /** Each case's own result, as its runner gave it, with the case's line when the runner says where it is. */
  cases?: readonly { path: string; name: string; status: 'passed' | 'failed' | 'skipped'; line?: number }[]
  /** Why the run tells nothing of how its test files did: its command could not start, it was stopped, or it ran no test. */
  not_run?: string
}

export interface UnitStoryParts {
  units: readonly Unit[]
  places: readonly UnitPlace[]
  /** The words the story was written with, when the change review saved them. */
  words: StoryWords | null
  /** The story as Markdown: its heading and its "Does" line open the review when no words were saved. */
  story: string
  /** The change review's buckets, for a unit that holds files rather than definitions. */
  buckets: readonly { id: string; paths: readonly string[] }[]
}

export interface UnitWordsParts {
  units: readonly Unit[]
  places: readonly UnitPlace[]
  words: StoryWords | null
  /** Prepared head text for exact declaration matching when the scan omitted a test. */
  sources?: ReadonlyMap<string, string | null>
  /** The caller checked the graph, assessment and displayed comparison have the same revisions. */
  compareCases?: boolean
  linkedCases?: Iterable<{ path: string; line?: number; symbol?: string }>
  /** Every test run the change review made. */
  runs: readonly UnitRun[]
  /** Why no test ran, when the change review says so. */
  notRun?: string
  /** The test files the change adds or edits that no run ran, each with why. */
  unrun?: readonly { path: string; why: string }[]
}

/** How the change review's runs went for one test: what it shows, the definitions it proves and runs through, and why it did not run. */
interface TestTold {
  status: NodeStatus
  testLine?: number
  testContrast?: ReviewNode['testContrast']
  proves: string[]
  reaches: string[]
  why?: string
  errors?: SuiteError
}

type SuiteError = Pick<ReviewNode, 'summary' | 'runnerError' | 'testError'>

/** Count only isolated baseline runs. Never sum the same file across retries, batch runs or mutation runs. */
export function isolatedRunnerErrors(runs: readonly UnitRun[]): number | undefined {
  const counts = new Map<string, number>()
  for (const run of runs) {
    if (run.kind !== 'baseline' || run.node || run.tests.length !== 1 || !run.runnerErrors) continue
    const path = run.tests[0]!
    if (counts.has(path) && counts.get(path) !== run.runnerErrors) return undefined
    counts.set(path, run.runnerErrors)
  }
  const total = [...counts.values()].reduce((sum, errors) => sum + errors, 0)
  return total && Number.isSafeInteger(total) ? total : undefined
}

/** Prefer an isolated run; a batch error is relevant only to a file the runner identified. Keep explicit passes and skips. */
export function baselineErrors(runs: readonly UnitRun[], path: string, symbol?: string, lines?: [number, number]): SuiteError | undefined {
  const atHead = runs.filter((run) => run.kind === 'baseline' && !run.node && run.tests.includes(path))
  const alone = atHead.filter((run) => run.tests.length === 1)
  const relevant = alone.length ? alone : atHead.filter((run) => run.failed.includes(path))
  // A sibling can fail in one attempt while this case errors in another. A path alone cannot identify a case.
  const competingFailure = relevant.some((run) => {
    if (run.runnerErrors || run.not_run) return false
    const receipt = caseOutcome(run, path, symbol, lines)
    if (receipt) return receipt === 'failed'
    if (!symbol && !lines) return run.failed.includes(path)
    return lines && run.failed.includes(path) && run.failed_at?.some((at) => at.path === path && lines[0] <= at.line && at.line <= lines[1])
  })
  if (competingFailure) return undefined
  const errors = relevant.filter((run) => {
    if (!run.runnerErrors || run.setupFailed || run.not_run) return false
    const receipt = caseOutcome(run, path, symbol, lines)
    return receipt !== 'passed' && receipt !== 'skipped'
  })
  const first = errors[0]
  if (!first) return undefined
  // Keep the legacy flag for an explicitly identified batch failure, but never assign batch details to a file.
  if (!alone.length) return { runnerError: true, summary: 'The test batch ran and reported errors, with 0 failures.' }
  const total = errors.every(run => run.testCount === first.testCount) && first.testCount
  const amount = errors.every(run => run.runnerErrors === first.runnerErrors) && first.runnerErrors
  const httpStatus = errors.every(run => run.testError?.httpStatus === first.testError?.httpStatus) && first.testError?.httpStatus
  const assetLookup = errors.some(run => run.testError?.assetLookup)
  const summary = `The suite ran: ${total ? `${count(total, 'test')}, ` : ''}${amount ? count(amount, 'error') : 'errors'}, 0 failures.`
    + (httpStatus ? ` Rails logged HTTP ${httpStatus}.` : '')
    + (assetLookup ? ' The stack shows a Sprockets asset lookup.' : '')
  const suite = total && amount && Number.isSafeInteger(total) && Number.isSafeInteger(amount) ? { tests: total, errors: amount } : undefined
  const testError = { ...(httpStatus ? { httpStatus } : {}), ...(assetLookup ? { assetLookup } : {}), ...(suite ? { suite } : {}) }
  return { runnerError: true, summary, ...(httpStatus || assetLookup || suite ? { testError } : {}) }
}

/** Recover a name only for an unambiguous, literal Minitest declaration in the captured head. No template expansion. */
function minitestCases(text: string) {
  const result = new Map<string, { symbol: string; line: number }>()
  const declarations = [...text.matchAll(/^[ \t]*(?:class|module)\s+([A-Z]\w*(?:::[A-Z]\w*)*)/gm)]
  if (declarations.length !== 1 || !declarations[0]![1]!.endsWith('Test') || !declarations[0]![0].startsWith('class ')) return result
  const owner = declarations[0]![1]!
  const seen = new Set<string>()
  for (const [i, line] of text.split('\n').entries()) {
    const found = /^[ \t]+(?:def (test_\w+)[ \t]*$|test (["'])([^"'#\\]+)\2 do[ \t]*$)/.exec(line)
    if (!found) continue
    const name = found[1]?.slice(5).replace(/_/g, ' ') ?? found[3]!
    const symbol = found[1] ? `${owner}#${found[1]}` : `${owner} test "${name}"`
    if (seen.has(name)) result.delete(name)
    else result.set(name, { symbol, line: i + 1 })
    seen.add(name)
  }
  return result
}

/**
 * Each test of the review as the change review's runs went for it, by node id. A test proves the change only when the
 * run failed in that test. A failure elsewhere or a green file does not establish that this case ran or passed.
 * Native runner case receipts can establish named success; missing receipts remain unknown.
 */
function testsTold(review: Review, parts: UnitWordsParts): Map<string, TestTold> {
  const files = new Map(review.files.map((file) => [file.id, file]))
  const symbolOf = new Map(parts.places.map((place) => [place.id, place.symbol ?? place.id]))
  const unrun = new Map((parts.unrun ?? []).map((entry) => [entry.path, entry.why]))
  // Some nested tests only appear as links from a scanned definition. Index the complete
  // suite symbol once. An ambiguous declaration, or hitting the cap, rules out this fallback.
  const linked = new Map<string, string | null>()
  let remaining = 32_000
  for (const item of parts.linkedCases ?? []) {
    if (--remaining < 0) { linked.clear(); break }
    if (!item.line || !item.symbol) continue
    const key = `${item.path}:${item.line}`
    linked.set(key, linked.has(key) && linked.get(key) !== item.symbol ? null : item.symbol)
  }
  const named = new Map<string, ReturnType<typeof minitestCases>>()
  const told = new Map<string, TestTold>()
  for (const node of review.nodes) {
    if (node.kind !== 'test' || node.status == null || !node.subtitle) continue
    const path = node.subtitle
    const ran = parts.runs.filter((run) => run.tests.includes(path))
    const here = node.anchors.filter((anchor) => anchor.side !== 'deleted' && files.get(anchor.fileId)?.path === path)
    const places = parts.places.filter((place) => place.kind === 'test' && place.path === path && place.change !== 'removed')
    const matching = places.filter((place) => here.some((anchor) => anchor.startLine === place.lines[0]))
    const place = matching.length === 1 ? matching[0] : undefined
    let name = place?.symbol && places.filter((entry) => entry.symbol === place.symbol).length === 1 ? place.symbol : undefined
    let lines = place?.lines
    // The first test can own imports and setup. Point to the declaration, but
    // keep the original range and hash for validating the entire block.
    let testLine: number | undefined
    if (path.endsWith('_test.rb') && parts.sources && (!matching.length || here.some(a => a.startLine === 1))) {
      if (!named.has(path)) named.set(path, minitestCases(parts.sources.get(path) ?? ''))
      const candidate = named.get(path)?.get(node.title)
      const anchor = candidate && here.find((span) => span.startLine <= candidate.line && candidate.line <= span.endLine)
      if (anchor) {
        if (candidate.line !== anchor.startLine) testLine = candidate.line
        if (!matching.length) {
          name = candidate.symbol
          lines = [candidate.line, anchor.endLine]
        }
      }
    }
    const receipt = (run: UnitRun) => caseOutcome(run, path, name, lines)
    const failedIn = (run: UnitRun) => {
      if (run.runnerErrors) return false
      const outcome = receipt(run)
      if (outcome) return outcome === 'failed'
      return !run.not_run && run.failed.includes(path) && run.failed_at?.some((at) => at.path === path && (lines ? lines[0] <= at.line && at.line <= lines[1] : here.some((anchor) => anchor.startLine <= at.line && at.line <= anchor.endLine)))
    }
    const namesOf = (kinds: readonly string[]) => [...new Set(ran.filter((run) => kinds.includes(run.kind) && run.node && failedIn(run)).map((run) => symbolOf.get(run.node!) ?? run.node!))]
    const failsAtHead = ran.some((run) => run.kind === 'baseline' && !run.node && failedIn(run))
    const atHead = ran.filter((run) => run.kind === 'baseline' && !run.node)
    const alone = atHead.filter((run) => run.tests.length === 1)
    const telling = alone.length ? alone : atHead
    // A legacy failed receipt can mean an error, not an assertion. Keep explicit sibling passes and skips.
    const passed = telling.some((run) => receipt(run) === 'passed')
    const skipped = telling.some((run) => receipt(run) === 'skipped')
    const errors = baselineErrors(atHead, path, name, lines)
    if (!failsAtHead && errors) {
      if (node.ranIn) continue
      told.set(node.id, { status: 'not-run', testLine, proves: [], reaches: [], errors, why: errors.summary })
      continue
    }
    // A mutation failure is a comparison, not evidence that the original passed. A sibling's pass never counts.
    const proves = passed && !skipped ? namesOf(['revert', 'probe']) : []
    const status: NodeStatus = failsAtHead ? 'failed' : proves.length ? 'proves-change' : passed ? 'passed' : 'not-run'
    const missing = skipped ? 'the runner skipped this case.' : telling.length ? 'no case-local execution receipt was recorded.' : 'the file was not run.'
    const why = status === 'not-run' ? (telling.find((run) => run.not_run)?.not_run ?? unrun.get(path) ?? parts.notRun ?? missing) : undefined
    // A failing throw probe shows reachability, not what the previous code did. Preserve the
    // actual experiment, and only if both runs name this case (a failing line alone is not enough).
    let testContrast: ReviewNode['testContrast']
    const anchor = here.length === 1 ? here[0] : undefined
    const linkedName = !matching.length && anchor && linked.get(`${path}:${anchor.startLine}`)
    const paired = !name && linkedName && anchor
      ? (run: UnitRun) => caseOutcome(run, path, linkedName, [anchor.startLine, anchor.endLine])
      : receipt
    if (parts.compareCases && !node.ranIn && !failsAtHead && (status === 'proves-change' || linkedName) &&
        telling.some(run => !run.setupFailed && paired(run) === 'passed') &&
        !atHead.some(run => ['skipped', 'failed'].includes(paired(run) ?? ''))) {
      for (const kind of ['revert', 'probe'] as const) {
        const mutation = ran.find(run => run.kind === kind && run.node && !run.setupFailed && !run.runnerErrors &&
          run.failed.includes(path) && paired(run) === 'failed')
        if (!mutation?.node) continue
        const symbol = symbolOf.get(mutation.node)
        if (!symbol || !/^[\w.$#?:-]{1,96}$/.test(symbol)) continue
        if (ran.some(run => run.kind === kind && run.node === mutation.node && ['passed', 'skipped'].includes(paired(run) ?? ''))) continue
        testContrast = { kind, symbol }
        break
      }
    }
    told.set(node.id, { status, testLine, testContrast, proves, reaches: namesOf(['reach']), ...(why ? { why } : {}) })
  }
  return told
}

/** Why each test of the review that the change review did not run was not run, by node id, where it says. */
export function testsNotRun(review: Review, parts: UnitWordsParts): Map<string, string> {
  return new Map([...testsTold(review, parts)].flatMap(([id, told]) => (told.why ? [[id, told.why] as const] : [])))
}

/** The graph's nodes of a definition of the change review's graph: the same file and overlapping lines, at head or at base. */
export function holdsPlace(review: Review): (node: ReviewNode, place: Pick<UnitPlace, 'path' | 'lines' | 'change'>) => boolean {
  const files = new Map(review.files.map((file) => [file.id, file]))
  return (node, place) => {
    const side = place.change === 'removed' ? 'deleted' : 'added'
    return node.anchors.some((anchor) => {
      const file = files.get(anchor.fileId)
      const path = side === 'deleted' ? (file?.oldPath ?? file?.path) : file?.path
      return anchor.side === side && path === place.path && anchor.startLine <= place.lines[1] && place.lines[0] <= anchor.endLine
    })
  }
}

/**
 * The graph's nodes in the change review's words. Code that belongs to a unit says what the unit says of it: the
 * Reviewer's line for it, its own member line when the unit groups several, else the unit's "what changed"; and it
 * takes the Reviewer's name for it when that part alone of the unit is on it. Unchanged code the Reviewer put in a unit
 * says the same. Code whose only parts the Reviewer took out of the map says so, and why. A test says what it covers and how the
 * change review's runs went (`testsTold`): it proves the change (it fails when the change is put back), it fails at the
 * change's commit, it passes, or it was not run, and why.
 */
export function unitWords(review: Review, parts: UnitWordsParts): ReviewNode[] {
  const holds = holdsPlace(review)
  const unitOf = new Map(parts.units.flatMap((unit) => unit.nodes.map((id) => [id, unit] as const)))
  const tests = testsTold(review, parts)
  const code = parts.places.filter((place) => place.kind !== 'test' && !place.broken)
  return review.nodes.map((node) => {
    if (node.kind === 'code' || node.kind === 'file' || node.kind === 'context') {
      // A context node of the graph holds only the unchanged code the Reviewer added; changed code holds the rest.
      const mine = code.filter((entry) => (node.kind === 'context') === (entry.change === 'none') && holds(node, entry))
      const told = mine.filter((entry) => unitOf.has(entry.id))
      const place = told[0]
      const unit = place && unitOf.get(place.id)
      if (!unit) {
        const gone = mine.find((entry) => entry.hidden)
        return gone ? { ...node, summary: cleanProse(`Left out of the story by the Reviewer: ${gone.hidden!.replace(/\.$/, '')}.`, PROSE_LIMIT.summary) } : node
      }
      const member = unit.members?.find((entry) => entry.node === place!.id)?.what
      const said = place!.told?.what ?? member ?? parts.words?.units?.[unit.id]?.what ?? unit.what
      const title = told.length === 1 && place!.told?.title ? cleanProse(place!.told.title, PROSE_LIMIT.title) : ''
      return { ...node, ...(title ? { title } : {}), ...(said ? { summary: cleanProse(said, PROSE_LIMIT.summary) } : {}) }
    }
    const told = tests.get(node.id)
    if (!told) return node
    const { status, proves, reaches, why, errors } = told
    const { runnerError: _previous, testError: _details, testLine: _line, testContrast: _pair, ...rest } = node
    const current = { ...rest, ...(told.testLine ? { testLine: told.testLine } : {}), ...(told.testContrast ? { testContrast: told.testContrast } : {}) }
    // A suite error is not a reachability measurement. Keep static links in the graph.
    if (errors) return { ...current, status, ...errors }
    const result = {
      failed: "It fails at the change's commit.",
      'proves-change': told.testContrast?.kind === 'probe'
        ? `It passes at head and fails when ${told.testContrast.symbol} is forced to throw. This shows the test reaches that code.`
        : `It passes at head and fails when Hobkin alters ${listed(proves.slice(0, 2))}${proves.length > 2 ? ' and more' : ''}.`,
      passed: reaches.length
        ? `It runs through ${listed(reaches.slice(0, 2))} and passes, with the change and with it put back: it does not check the change itself.`
        : "It passes at the change's commit, and no change put back made it fail.",
      'not-run': why === 'no case-local execution receipt was recorded.' ? 'No individual result was recorded; the file ran.' : `Not run${why ? `: ${why.replace(/\.$/, '')}` : ' by the change review'}.`,
    }[status as 'failed' | 'proves-change' | 'passed' | 'not-run']
    return { ...current, status, summary: cleanProse(`${testCovers(review.nodes, review.edges, node).said} ${result}`, PROSE_LIMIT.summary) }
  })
}

/** The opening's words from the story itself: its heading and its "Does" line. */
function openingOf(story: string): { title?: string; does?: string } {
  const lines = story.split('\n')
  const title = lines.find((line) => line.startsWith('# '))?.slice(2).trim()
  const does = lines.find((line) => line.startsWith('**Does:** '))?.slice('**Does:** '.length).trim()
  return { ...(title ? { title } : {}), ...(does ? { does } : {}) }
}

/** The graph's nodes that hold each unit's definitions, the unit's own first, at most `MAX_FOCUS`. */
function focusFinder(review: Review, parts: UnitStoryParts): (unit: Unit) => string[] {
  const files = new Map(review.files.map((file) => [file.id, file]))
  const changed = review.nodes.filter((node) => node.kind === 'code' || node.kind === 'file')
  // Unchanged code the Reviewer put in a unit is framed where the graph shows it, as context.
  const context = review.nodes.filter((node) => node.kind === 'context')
  const placeOf = new Map(parts.places.map((place) => [place.id, place]))
  const bucketPaths = new Map(parts.buckets.map((bucket) => [bucket.id, bucket.paths]))
  /** The path an anchor's lines are in, on its side: a renamed file is at its old path at base. */
  const pathAt = (fileId: string, side: 'added' | 'deleted') => {
    const file = files.get(fileId)
    return side === 'deleted' ? (file?.oldPath ?? file?.path) : file?.path
  }
  const holds = (node: ReviewNode, place: UnitPlace) => {
    const side = place.change === 'removed' ? 'deleted' : 'added'
    return node.anchors.some((anchor) => anchor.side === side && pathAt(anchor.fileId, side) === place.path && anchor.startLine <= place.lines[1] && place.lines[0] <= anchor.endLine)
  }
  return (unit) => {
    const focus: string[] = []
    const add = (id: string) => {
      if (!focus.includes(id)) focus.push(id)
    }
    const places = unit.nodes.flatMap((id) => {
      const place = placeOf.get(id)
      return place && place.kind !== 'test' ? [place] : []
    })
    for (const place of places.filter((entry) => !entry.broken)) for (const node of place.change === 'none' ? context : changed) if (holds(node, place)) add(node.id)
    // A unit of files, a broken reference, or definitions the graph shows only as whole files: the nodes of its files.
    if (focus.length === 0) {
      const paths = new Set([...(unit.buckets ?? []).flatMap((id) => bucketPaths.get(id) ?? []), ...places.map((place) => place.path)])
      for (const node of changed) if (node.subtitle && paths.has(node.subtitle)) add(node.id)
    }
    return focus.slice(0, MAX_FOCUS)
  }
}

/** The most parts a large change's story walks in detail (spec 086): those that need the reader, then those worth a look. */
export const MAX_DETAILED = 12
/** The most walk steps a story includes after the opening, keeping the guided walkthrough at most 15 steps. */
export const MAX_STORY_UNITS = 14

/** A change over 60 files or 4,000 changed lines is large: the graph's own limit. */
const isLarge = ({ files, additions, deletions }: Review['change']) => files > SIZE_LIMIT.files || additions + deletions > SIZE_LIMIT.changedLines

/** Each kind of file, as a general step names it. */
const KIND_WORDS: Record<NodeBucket, string> = { generated: 'generated files', lockfile: 'lockfiles', locale: 'translations', moved: 'renames', format: 'reformatted files', docs: 'docs', test: 'tests', code: 'code' }
/** The kinds of file nothing runs in production: a general step of only these, with no part left to tell, is safe. */
const RUNS_NOTHING: ReadonlySet<NodeBucket> = new Set(['generated', 'lockfile', 'locale', 'moved', 'format', 'docs', 'test'])

/**
 * The general step of a large or capped change (spec 086): every changed file its detailed steps do not walk, by kind,
 * the most first, and what to know of them: the parts past the cap that still need the reader or are worth a look, or
 * that they are safe. It frames the largest file of each of its three largest kinds, never a test, falling back to
 * folded unit nodes when every changed file was already touched by a detailed step. None when nothing was left out, or
 * when a large change has no folded units and nothing unwalked can be framed.
 */
function generalStep(
  review: Review,
  parts: UnitStoryParts,
  walked: readonly Unit[],
  folded: readonly Unit[],
  focusOf: (unit: Unit) => string[],
): Omit<StoryStep, 'criteria'> | null {
  const pathOf = new Map(parts.places.map((place) => [place.id, place.path]))
  const bucketPaths = new Map(parts.buckets.map((bucket) => [bucket.id, bucket.paths]))
  const pathsOf = (unit: Unit) => [...unit.nodes.flatMap((id) => pathOf.get(id) ?? []), ...(unit.buckets ?? []).flatMap((id) => bucketPaths.get(id) ?? [])]
  const told = new Set(walked.flatMap(pathsOf))
  const others = review.files.filter((file) => file.status !== 'unchanged' && !told.has(file.path))
  const titleOf = (unit: Unit) => cleanProse(parts.words?.units?.[unit.id]?.title ?? unit.title, PROSE_LIMIT.title)
  /** The parts at a level that the detailed steps had no room for, by their titles: "2 more parts worth a look: A and B." */
  const untold = (level: Level, one: string, many: string) => {
    const left = folded.filter((unit) => unit.level === level)
    if (!left.length) return ''
    const names = left.slice(0, 3).map(titleOf)
    const named = left.length > 3 ? [...names, `${left.length - 3} more`] : names
    return `${left.length} more ${left.length === 1 ? one : many}: ${listed(named)}.`
  }
  const level = folded.some((unit) => unit.level === 'high') ? 'high' : folded.some((unit) => unit.level === 'mid') ? 'mid' : 'safe'
  const foldedFocus = () => [...new Set(folded.flatMap(focusOf))].slice(0, MAX_FOCUS)

  if (!others.length) {
    if (!folded.length) return null
    const toKnow = [
      untold('high', 'part needs you', 'parts need you'),
      untold('mid', 'part worth a look', 'parts worth a look'),
      untold('safe', 'safe part', 'safe parts'),
    ].filter(Boolean).join(' ')
    return {
      id: 'rest',
      kind: 'walk',
      title: 'The rest of the change',
      text: cleanProse(toKnow, PROSE_LIMIT.stepText),
      focus: foldedFocus(),
      level,
    }
  }
  const nodesAt = new Map<string, ReviewNode[]>()
  // The host's own kind for a file once it weighed the change (spec 053), else what its path says.
  const bucketAt = new Map<string, NodeBucket>()
  for (const node of review.nodes) {
    if (!node.subtitle) continue
    if (node.bucket && !bucketAt.has(node.subtitle)) bucketAt.set(node.subtitle, node.bucket)
    if (node.kind === 'code' || node.kind === 'file') nodesAt.set(node.subtitle, [...(nodesAt.get(node.subtitle) ?? []), node])
  }
  const byKind = new Map<NodeBucket, ReviewFile[]>()
  for (const file of others) {
    const kind = bucketAt.get(file.path) ?? pathBucket(file.path, file.binary)
    byKind.set(kind, [...(byKind.get(kind) ?? []), file])
  }
  const kinds = [...byKind.entries()].sort((a, b) => b[1].length - a[1].length)

  const size = (node: ReviewNode) => (node.stats?.additions ?? 0) + (node.stats?.deletions ?? 0)
  const fileFocus = kinds.slice(0, MAX_FOCUS).flatMap(([, files]) => {
    const held = files.flatMap((file) => nodesAt.get(file.path) ?? [])
    return held.length ? [held.reduce((largest, node) => (size(node) > size(largest) ? node : largest)).id] : []
  })
  const focus = fileFocus.length ? fileFocus : foldedFocus()
  if (!focus.length && !folded.length) return null

  const toKnow = [untold('high', 'part needs you', 'parts need you'), untold('mid', 'part worth a look', 'parts worth a look')].filter(Boolean).join(' ')
  const safe = kinds.every(([kind]) => RUNS_NOTHING.has(kind)) ? 'Safe: nothing that runs changed.' : 'Safe: what runs among them is shown working, or cannot break anything.'

  const which = `${walked.length ? 'The other' : 'All'} ${others.length} ${others.length === 1 ? 'file' : 'files'}`
  const kindsSaid = listed(kinds.map(([kind]) => KIND_WORDS[kind]))
  return {
    id: 'rest',
    kind: 'walk',
    title: 'The rest of the change',
    text: cleanProse(`${which}: ${kindsSaid}. ${toKnow || safe}`, PROSE_LIMIT.stepText),
    focus,
    level,
  }
}

/**
 * The story told as the change review's units. The opening takes the story's title and what the change does, a step
 * takes its unit's title and what changed (in the story's words where it has them) and its level, and the closing
 * stays as it was. Units go in the order the story walks: entry first, part by part. A large change walks only its
 * units that need the reader, then those worth a look, at most twelve and with no caller steps, and its other files
 * are one general step before the closing (spec 086). Any change with more than fourteen units walks at most thirteen
 * prioritized units (high, then mid, then safe) in story order, with no caller steps, plus one general step.
 */
export function unitStory(review: Review, parts: UnitStoryParts): StoryStep[] {
  const outcome = review.story.find((step) => step.kind === 'outcome')
  const closing = review.story.find((step) => step.kind === 'closing')
  const told = openingOf(parts.story)
  const opening: StoryStep = {
    id: outcome?.id ?? 'outcome',
    kind: 'outcome',
    title: cleanProse(parts.words?.title ?? told.title ?? outcome?.title ?? review.change.title, PROSE_LIMIT.title) || 'This change',
    text: cleanProse(parts.words?.does ?? told.does ?? outcome?.text ?? '', HOST_TEXT_LIMIT),
    focus: [],
    criteria: [],
  }

  const criteria = new Set(review.nodes.filter((node) => node.kind === 'criterion').map((node) => node.id))
  /** The acceptance lines a focus serves: the ones wired to it. */
  const served = (focus: readonly string[]) => [...criteria].filter((id) => review.edges.some((edge) => edge.from === id && focus.includes(edge.to)))
  const focusOf = focusFinder(review, parts)
  const ordered = parts.units
    .map((unit, index) => ({ unit, index }))
    .sort((a, b) => (a.unit.part ?? 1) - (b.unit.part ?? 1) || a.unit.story_order - b.unit.story_order || a.index - b.index)
    .map(({ unit }) => unit)
  const large = isLarge(review.change)
  const needsReader = ordered.filter((unit) => unit.level === 'high')
  const worthALook = ordered.filter((unit) => unit.level === 'mid')
  const safeUnits = ordered.filter((unit) => unit.level === 'safe')
  const overflow = !large && ordered.length > MAX_STORY_UNITS
  let walked: Unit[]
  if (large) {
    walked = [...needsReader, ...worthALook].slice(0, MAX_DETAILED)
  } else if (overflow) {
    const criticalHigh = needsReader.filter((unit) => unit.critical)
    const otherHigh = needsReader.filter((unit) => !unit.critical)
    const chosen = new Set([...criticalHigh, ...otherHigh, ...worthALook, ...safeUnits].slice(0, MAX_STORY_UNITS - 1))
    walked = ordered.filter((unit) => chosen.has(unit))
  } else {
    walked = ordered
  }
  const capped = large || overflow
  // The walk goes to each node once. A step may hold several nodes, and a node belongs to the first step that holds
  // it: a later step that would go back there keeps only what is its alone. A step left with nothing of its own goes
  // back to its nodes, so its code is told beside the node that holds it, never with the whole graph.
  const visited = new Set<string>()
  const nodes = new Map(review.nodes.map((node) => [node.id, node]))
  const shownCallers = new Set<string>()
  const walks: StoryStep[] = walked.flatMap((unit): StoryStep[] => {
    const said = parts.words?.units?.[unit.id]
    const own = focusOf(unit)
    const fresh = own.filter((id) => !visited.has(id))
    const focus = fresh.length ? fresh : own
    for (const id of focus) visited.add(id)
    const callers: StoryStep[] = []
    for (const target of capped ? [] : fresh) {
      const life = nodes.get(target)?.lifecycle
      if (!life?.origin) continue
      for (const id of life.origin.chain) {
        const caller = nodes.get(id)
        if (!caller || caller.kind === 'test' || shownCallers.has(id)) continue
        shownCallers.add(id)
        callers.push({
          id: `caller-${id}`,
          kind: 'walk',
          title: cleanProse(caller.title, PROSE_LIMIT.title),
          text: cleanProse(life.path ?? caller.summary, PROSE_LIMIT.stepText),
          focus: [id],
          criteria: [],
        })
      }
    }
    const change: StoryStep = {
      id: `unit-${unit.id}`,
      kind: 'walk',
      title: cleanProse(said?.title ?? unit.title, PROSE_LIMIT.title),
      text: cleanProse(said?.what ?? unit.what, PROSE_LIMIT.stepText),
      focus,
      criteria: served(focus),
      level: unit.level,
      unit: unit.id,
    }
    return [...callers, change]
  })
  const walkedSet = new Set(walked)
  const general = capped ? generalStep(review, parts, walked, ordered.filter((unit) => !walkedSet.has(unit)), focusOf) : null
  const generalSteps: StoryStep[] = general ? [{ ...general, criteria: served(general.focus) }] : []

  const steps = [opening, ...walks, ...generalSteps, ...(closing ? [closing] : [])]
  // The camera rides the wire that joins a step to the one before it, when there is one.
  return steps.map((step, index) => {
    const { travel: _travel, ...rest } = step
    const ride = index > 0 ? connectingEdge(review.edges, steps[index - 1]!.focus, step.focus) : undefined
    return ride ? { ...rest, travel: ride.edge.id } : rest
  })
}
