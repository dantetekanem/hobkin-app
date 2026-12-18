/**
 * What the change review's own walk found (spec 055), laid over the graph review once it is ready: how a test did at
 * the change's commit, an unchanged test it found that the host's scan did not, what a test the change removed
 * covered, where changed code is run from when the host found no way in, and the names the Reviewer gave zones.
 * Where the two walks disagree, the host's nodes are what is drawn and the engine's words are what is said: a test
 * joins only on lines of a file the review holds, so the window can show it, and a way in names only the steps the
 * review has nodes for. Everything in graph.json is read without trust.
 */
import { edgeId, removedTestWords, testCovers, testFromBefore, testName, TESTS_FROM_BEFORE, unchangedFile, withCovers } from '#shared/review/draft.ts'
import { NODE_SIZE } from '#shared/review/layout.ts'
import { splitLines } from '#shared/review/lines.ts'
import { fileName } from '#shared/review/paths.ts'
import { cleanProse, isSafePath } from '#shared/review/prose.ts'
import { PROSE_LIMIT, TITLE_LIMIT, type NodeStatus, type Review, type ReviewEdge, type ReviewFile, type ReviewFileContents, type ReviewLifecycle, type ReviewNode } from '#shared/review/types.ts'
import { testCaseNear } from '#shared/review/units.ts'
import { withZones } from '#shared/review/zones.ts'
import type { NodeTest, Origin, OriginStep, RemovedTest, RunsFrom } from '../../../packages/change-review/src/types.ts'
import { baselineErrors, holdsPlace, type UnitRun } from './unit-story.ts'

type EngineOrigin = Pick<Origin, 'kind' | 'label' | 'exact' | 'hops'> & { chain: Pick<OriginStep, 'symbol' | 'path' | 'line'>[] }
type EngineRunsFrom =
  | { found: 'origins'; origins: EngineOrigin[] }
  | { found: 'only-tests' }
  | { found: 'none'; stopped?: Extract<RunsFrom, { found: 'none' }>['stopped']; why: string }
  | { found: 'not-looked'; why: string }
type EngineTest = Pick<NodeTest, 'path' | 'symbol' | 'line' | 'relation' | 'at_head' | 'shows'> & Partial<Pick<NodeTest, 'found' | 'ci'>> & { assertionsRemoved?: number }

/** A changed part of the engine's graph, as far as the host lays it over the review. */
interface EnginePart {
  symbol: string
  path: string
  lines: [number, number]
  change: 'added' | 'modified' | 'removed' | 'none'
  runsFrom?: EngineRunsFrom
  tests: EngineTest[]
}

export interface EngineFacts {
  parts: EnginePart[]
  /** The Reviewer's own names for zones, by zone id. */
  zoneNames: Map<string, string>
  removed: Pick<RemovedTest, 'path' | 'base_line' | 'names'>[]
}

type Raw = Record<string, unknown>
const record = (value: unknown): Raw | undefined => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Raw) : undefined)
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined)
const line = (value: unknown): number | undefined => (Number.isInteger(value) && (value as number) > 0 ? (value as number) : undefined)
const oneOf = <Value extends string>(allowed: readonly Value[], value: unknown): Value | undefined => (allowed.includes(value as Value) ? (value as Value) : undefined)

const CHANGES = ['added', 'modified', 'removed', 'none'] as const
const RELATIONS = ['before', 'added', 'edited', 'removed'] as const
const AT_HEAD = ['passed', 'passed-with-skips', 'failed', 'skipped', 'timed-out', 'not-run'] as const
const SHOWS = ['proves', 'reaches', 'still-passes', 'mocks'] as const
const FOUND = ['scan', 'import', 'convention', 'entry', 'diff'] as const
const STOPS = ['limit', 'time', 'failed'] as const
const ENTRY_KIND = /^[a-z][a-z-]{0,31}$/

function originOf(value: unknown): EngineOrigin[] {
  const origin = record(value)
  const [kind, label] = [text(origin?.kind), text(origin?.label)]
  if (!origin || !kind || !ENTRY_KIND.test(kind) || !label || typeof origin.exact !== 'boolean') return []
  const chain = list(origin.chain).flatMap((item) => {
    const step = record(item)
    const [symbol, path, at] = [text(step?.symbol), text(step?.path), line(step?.line)]
    return symbol && path && isSafePath(path) && at ? [{ symbol, path, line: at }] : []
  })
  return [{ kind, label, exact: origin.exact, hops: Number.isInteger(origin.hops) ? Math.max(0, origin.hops as number) : chain.length, chain }]
}

function runsFromOf(value: unknown): EngineRunsFrom | undefined {
  const said = record(value)
  const why = text(said?.why) ?? ''
  switch (said?.found) {
    case 'origins': {
      const origins = list(said.origins).flatMap(originOf)
      return origins.length ? { found: 'origins', origins } : undefined
    }
    case 'only-tests':
      return { found: 'only-tests' }
    case 'none': {
      const stopped = oneOf(STOPS, said.stopped)
      return { found: 'none', why, ...(stopped ? { stopped } : {}) }
    }
    case 'not-looked':
      return { found: 'not-looked', why }
    default:
      return undefined
  }
}

function testOf(value: unknown): EngineTest[] {
  const test = record(value)
  const [path, symbol, at, relation] = [text(test?.path), text(test?.symbol), line(test?.line), oneOf(RELATIONS, test?.relation)]
  if (!test || !path || !isSafePath(path) || !relation) return []
  const [atHead, shows, found] = [oneOf(AT_HEAD, test.at_head), oneOf(SHOWS, test.shows), oneOf(FOUND, test.found)]
  const removed = record(test.weakened)?.assertions_removed
  const assertionsRemoved = Number.isInteger(removed) && (removed as number) > 0 ? (removed as number) : undefined
  // How it went in CI, read without trust: a known outcome, a job's name and its page on GitHub (spec 087).
  const said = record(test.ci)
  const [outcome, job, url] = [oneOf(['passed', 'failed'] as const, said?.outcome), text(said?.job), text(said?.url)]
  const ci = outcome && job && url && /^https:\/\/github\.com\//.test(url) ? { outcome, job: job.slice(0, 240), url } : undefined
  return [{ path, relation, ...(symbol ? { symbol } : {}), ...(at ? { line: at } : {}), ...(found ? { found } : {}), ...(atHead ? { at_head: atHead } : {}), ...(shows ? { shows } : {}), ...(assertionsRemoved ? { assertionsRemoved } : {}), ...(ci ? { ci } : {}) }]
}

/** The facts of graph.json the host lays over a review. A graph written before spec 055 has none of them. */
export function readEngineFacts(graph: unknown): EngineFacts {
  const raw = record(graph)
  const parts = list(raw?.nodes).flatMap((item): EnginePart[] => {
    const node = record(item)
    const [symbol, path, change] = [text(node?.symbol), text(node?.path), oneOf(CHANGES, node?.change)]
    const [start, end] = list(node?.lines).map(line)
    if (!node || node.kind === 'test' || !symbol || !path || !isSafePath(path) || !change || !start || !end || end < start) return []
    const runsFrom = runsFromOf(node.runs_from)
    return [{ symbol, path, lines: [start, end], change, ...(runsFrom ? { runsFrom } : {}), tests: list(node.tests).flatMap(testOf) }]
  })
  const zoneNames = new Map(list(raw?.zones).flatMap((item) => {
    const zone = record(item)
    const [id, told] = [text(zone?.id), text(zone?.told)]
    return id && told ? [[id, told] as const] : []
  }))
  const removed = list(raw?.removed_tests).flatMap((item) => {
    const test = record(item)
    const [path, at] = [text(test?.path), line(test?.base_line)]
    const names = list(test?.names).filter((name): name is string => typeof name === 'string' && name !== '')
    return path && isSafePath(path) && at ? [{ path, base_line: at, names }] : []
  })
  return { parts, zoneNames, removed }
}

const hasFacts = ({ parts, zoneNames, removed }: EngineFacts) => zoneNames.size > 0 || removed.length > 0 || parts.some((part) => part.runsFrom || part.tests.length)

/** A test's result at the change's commit, as the change review gives it. */
function resultOf(test: EngineTest): NodeStatus | undefined {
  if (test.at_head === 'failed') return 'failed'
  if (test.at_head === 'passed') return test.shows === 'proves' ? 'proves-change' : 'passed'
  return undefined
}

const RESULT_WORDS: Partial<Record<NodeStatus, string>> = { passed: "It passes at the change's commit.", failed: "It fails at the change's commit.", 'proves-change': 'It proves the change.' }

/** How a test did at the change's commit when it ran there: one stopped at its deadline ran, one skipped did not. */
const RAN: readonly EngineTest['at_head'][] = ['passed', 'passed-with-skips', 'failed', 'timed-out']

/** A test the change review matched to the code by its file's name alone, and did not see prove or reach it. */
const byNameAlone = (test: EngineTest) => test.found === 'convention' && test.shows !== 'proves' && test.shows !== 'reaches'

/** What a test matched by its file's name alone is said to be: no more than that, and how it did at the change's commit. */
function byNameWords(test: EngineTest): string {
  const result = resultOf(test)
  const how = result ? RESULT_WORDS[result] : RAN.includes(test.at_head) ? "It ran at the change's commit." : "It did not run at the change's commit."
  const what = test.symbol ? "This test did not change. It is in a test file whose name matches this code's file." : "This test file did not change. Its name matches this code's file."
  return `${what} ${how}`
}

/** Where changed code is run from in the engine's words, with the steps the review has nodes for. */
function engineLifecycle(part: EnginePart, node: ReviewNode, stepAt: (step: { path: string; line: number }) => ReviewNode | undefined): ReviewLifecycle | undefined {
  const said = part.runsFrom
  const host = node.lifecycle
  if (said?.found === 'origins') {
    const [nearest, ...others] = said.origins
    const chain = [...new Set(nearest!.chain.flatMap((step) => stepAt(step)?.id ?? []))].filter((id) => id !== node.id)
    return {
      role: 'changed',
      hops: Math.min(9, nearest!.hops),
      path: cleanProse([nearest!.label, ...nearest!.chain.map((step) => step.symbol), part.symbol].join(' → '), PROSE_LIMIT.summary),
      origin: { kind: nearest!.kind, label: cleanProse(nearest!.label, TITLE_LIMIT), exact: nearest!.exact, chain, ...(others.length ? { more: others.length } : {}) },
    }
  }
  if (said?.found === 'only-tests') return { role: 'changed', hops: host?.hops ?? 0, path: 'Only tests call it.', none: 'only-tests' }
  // The engine's word on why there is none counts only where the host did not look itself.
  if (!said || (host && host.none !== 'not-looked')) return undefined
  const path = cleanProse(said.why, PROSE_LIMIT.summary)
  return { role: 'changed', hops: host?.hops ?? 0, ...(path ? { path } : {}), none: noWayReason(said) }
}

/** Why the engine found no way in, in the review's word: a search that failed ran out of what it could do, as one out of time. */
function noWayReason(said: Extract<EngineRunsFrom, { found: 'none' | 'not-looked' }>): NonNullable<ReviewLifecycle['none']> {
  if (said.found === 'not-looked') return 'not-looked'
  if (said.stopped === 'limit') return 'limit'
  return said.stopped ? 'time' : 'no-callers'
}

/** The lines of a test the engine names in a file: by its name as written, or the words its quotes hold, nearest its line. */
function caseIn(text: string, symbol: string, line = 1): { startLine: number; endLine: number } | undefined {
  const quoted = /["'`]([^"'`]+)["'`]\s*$/.exec(symbol)?.[1]
  return testCaseNear(text, symbol, line) ?? (quoted ? testCaseNear(text, quoted, line) : undefined)
}

/** A whole file's lines, up to its last line with something on it. */
function wholeFile(text: string): { startLine: number; endLine: number } | undefined {
  const last = splitLines(text).findLastIndex((entry) => entry.trim() !== '') + 1
  return last >= 1 ? { startLine: 1, endLine: last } : undefined
}

/**
 * The review with the engine's facts over it. A review prepared before zones keeps none, and gets no covers; any other
 * has its covers and zones found again for what joined, with the Reviewer's names for its zones. `readHead` reads a
 * file at the change's commit, for a test in a file the review does not hold yet; the file then joins the review.
 */
export function withEngineFacts(review: Review, facts: EngineFacts, files: readonly ReviewFileContents[] = [], readHead: (path: string) => string | null = () => null, runs: readonly UnitRun[] = []): Review {
  if (!hasFacts(facts)) return review
  const holds = holdsPlace(review)
  let nodes = review.nodes.map((node) => ({ ...node }))
  const edges: ReviewEdge[] = [...review.edges]
  const joinedFiles: ReviewFile[] = []
  const wired = new Set(edges.map((edge) => `${edge.from}>${edge.to}`))
  const wire = (from: string, to: string) => {
    if (wired.has(`${from}>${to}`)) return
    wired.add(`${from}>${to}`)
    edges.push({ id: edgeId('exercises', from, to), from, to, kind: 'exercises', certainty: 'host' })
  }
  const codeOf = (place: Pick<EnginePart, 'path' | 'lines' | 'change'>) => nodes.filter((node) => node.kind === 'code' && holds(node, place))
  const holdsLine = (node: ReviewNode, path: string, at: number, side: 'added' | 'deleted') => node.subtitle === path && node.anchors.some((anchor) => anchor.side === side && anchor.startLine <= at && at <= anchor.endLine)
  /** The review's own node of a test the engine names: by its name, else by a line of it. */
  const shownTest = (test: EngineTest) => {
    const inFile = nodes.filter((node) => node.kind === 'test' && node.subtitle === test.path)
    const title = test.symbol ? cleanProse(testName(test.symbol), TITLE_LIMIT) : undefined
    const named = title ? inFile.find((node) => node.title === title) : undefined
    if (named) return named
    if (test.symbol) {
      return inFile.find((node) =>
        node.anchors.some((anchor) => anchor.side === 'added' && anchor.startLine === test.line),
      )
    }
    return inFile.find((node) => test.line != null && holdsLine(node, test.path, test.line, 'added'))
  }
  const results = new Map<string, NodeStatus>()
  const removed = new Set<string>()
  const weakened = new Map<string, number>()
  /** The tests that joined on their file's name alone, whose own words say no more than that. */
  const byName = new Set<string>()
  /** The tests that did not run here but ran in CI, with how they went there (spec 087). */
  const inCi = new Map<string, NonNullable<EngineTest['ci']>>()

  // Each test the engine says covers a changed part: the host's own, else an unchanged one the review can show.
  for (const part of facts.parts) {
    const code = codeOf(part)
    for (const test of code.length ? part.tests : []) {
      if (test.relation === 'removed') continue
      const node = shownTest(test) ?? (test.relation === 'before' ? joinBefore(test, code) : undefined)
      if (!node) continue
      for (const target of code) wire(node.id, target.id)
      // Older graphs used the same at_head value for errors and failed assertions. This also covers tests
      // that just joined the graph, which the earlier case projection could not see.
      const errors = node.status === 'not-run' && baselineErrors(runs, test.path, test.symbol)
      const result = resultOf(test)
      if (errors && (result || (test.at_head === 'not-run' && !test.ci))) {
        if (!node.runnerError) Object.assign(node, errors)
      } else if (result && node.status === 'not-run') results.set(node.id, result)
      // One that did not run here but ran in CI takes how it went there, with its job.
      else if (!result && test.ci && node.status === 'not-run' && !RAN.includes(test.at_head)) inCi.set(node.id, test.ci)
      if (test.assertionsRemoved && node.change === 'modified') weakened.set(node.id, Math.max(weakened.get(node.id) ?? 0, test.assertionsRemoved))
    }
  }

  // What a removed test covered, by the names it used.
  for (const gone of facts.removed) {
    const node = nodes.find((entry) => entry.kind === 'test' && holdsLine(entry, gone.path, gone.base_line, 'deleted'))
    if (!node) continue
    const byPart = facts.parts.filter((part) => gone.names.includes(part.symbol)).flatMap(codeOf)
    const targets = byPart.length ? byPart : nodes.filter((entry) => entry.kind === 'code' && gone.names.includes(entry.title))
    for (const target of targets) wire(node.id, target.id)
    removed.add(node.id)
  }

  // Where changed code is run from, where the host found no way in.
  for (const part of facts.parts) {
    for (const node of part.runsFrom ? codeOf(part) : []) {
      if (node.lifecycle?.origin) continue
      const said = engineLifecycle(part, node, (step) => nodes.find((entry) => entry.kind !== 'test' && holdsLine(entry, step.path, step.line, 'added')))
      if (said) node.lifecycle = said
    }
  }

  for (const node of nodes) {
    const result = results.get(node.id)
    if (removed.has(node.id)) node.summary = removedTestWords(nodes, edges, node)
    const ci = inCi.get(node.id)
    if (ci && !result) {
      delete node.runnerError
      delete node.testError
      node.status = ci.outcome
      node.ranIn = { place: 'ci', job: ci.job, url: ci.url }
      const went = `It ${ci.outcome} in CI (${ci.job}) at the change's commit; hobkin did not run it here.`
      node.summary = cleanProse(`${cleanProse(node.summary, PROSE_LIMIT.summary - went.length - 1)} ${went}`, PROSE_LIMIT.summary)
    }
    if (result) {
      delete node.runnerError
      delete node.testError
      node.status = result
      // One that joined on its name alone already says how it did, and is never said to cover the code.
      if (!byName.has(node.id)) node.summary = cleanProse(`${testCovers(nodes, edges, node).said} ${RESULT_WORDS[result]}`, PROSE_LIMIT.summary)
    }
    const lost = weakened.get(node.id)
    if (!lost) continue
    node.assertionsRemoved = lost
    const took = `The change took ${lost === 1 ? '1 assertion' : `${lost} assertions`} out of it.`
    // The words of what it lost come last, so they are never what a long summary cuts.
    node.summary = `${cleanProse(node.summary, PROSE_LIMIT.summary - took.length - 1)} ${took}`
  }
  // Sync criterion proof status strictly from host-certified `proves` edges once local test results arrive.
  // Never promote dropped specs, model-suggested edges, or CI-only file passes without local observation.
  const nodeById = new Map(nodes.map((node) => [node.id, node]))
  for (const node of nodes) {
    if (node.kind !== 'criterion') continue
    if (/^Dropped spec:/i.test(node.warning ?? '')) continue
    const hostProofEdges = edges.filter((edge) => edge.from === node.id && edge.kind === 'proves' && edge.certainty === 'host')
    if (!hostProofEdges.length) continue
    const linkedTests = hostProofEdges.map((edge) => nodeById.get(edge.to)).filter((entry): entry is ReviewNode => entry?.kind === 'test')
    if (!linkedTests.length) continue
    const failedTest = linkedTests.find((test) => test.status === 'failed')
    if (failedTest) {
      node.status = 'unproven'
      node.warning = `The named test failed, contradicting this criterion's proof: \`${failedTest.subtitle ?? ''}\` › "${failedTest.title}".`
    } else if (linkedTests.every((test) => (test.status === 'passed' || test.status === 'proves-change') && test.ranIn?.place !== 'ci')) {
      node.status = 'proven'
      delete node.warning
    } else {
      node.status = 'unproven'
      // Reprojecting a saved review must retire our previous failure claim, not the author's other warnings.
      if (node.warning?.startsWith("The named test failed, contradicting this criterion's proof:")) delete node.warning
    }
  }

  const allFiles = [...review.files, ...joinedFiles]
  if (review.zones === undefined) return { ...review, files: allFiles, nodes, edges }
  const zoned = withZones(withCovers(nodes, edges), edges)
  const zones = zoned.zones.map((zone) => {
    const name = facts.zoneNames.get(zone.id)
    return name ? { ...zone, label: cleanProse(name, PROSE_LIMIT.title) || zone.label } : zone
  })
  return { ...review, files: allFiles, nodes: zoned.nodes, edges, zones }

  /**
   * An unchanged test the host's scan did not find, within the few a changed part and a review take: in a file the
   * review holds unchanged, or one read at the change's commit, which joins the review. A test the engine names is its
   * own lines; one it found by its file alone, as a request test of a way in, is the whole file. One matched to the code
   * by its file's name alone says only that, and how it did at the change's commit; a whole file matched so, which did
   * not run and showed nothing, does not join. It goes below every other node until the window lays the graph out.
   */
  function joinBefore(test: EngineTest, code: readonly ReviewNode[]): ReviewNode | undefined {
    // A whole file matched by its name alone, which did not run and showed nothing, is no sign it covers the code.
    if (test.found === 'convention' && !test.symbol && !test.shows && !RAN.includes(test.at_head)) return undefined
    const held = [...review.files, ...joinedFiles].find((entry) => entry.path === test.path)
    if (held && held.status !== 'unchanged') return undefined
    const text = (held ? files.find((entry) => entry.fileId === held.id)?.head : undefined) ?? readHead(test.path)
    const span = text == null ? undefined : test.symbol ? caseIn(text, test.symbol, test.line) : wholeFile(text)
    if (text == null || !span) return undefined
    const same = nodes.find((node) => node.kind === 'test' && node.subtitle === test.path && node.anchors.some((anchor) => anchor.side === 'added' && anchor.startLine === span.startLine && anchor.endLine === span.endLine))
    if (same) return same
    const before = nodes.filter((node) => node.kind === 'test' && node.change === 'unchanged')
    const coveringBefore = (id: string) => before.filter((node) => wired.has(`${node.id}>${id}`)).length
    if (before.length >= TESTS_FROM_BEFORE.review || code.every((target) => coveringBefore(target.id) >= TESTS_FROM_BEFORE.perDefinition)) return undefined
    if (!held) joinedFiles.push(unchangedFile(test.path))
    let id = before.length + 1
    while (nodes.some((node) => node.id === `b${id}`)) id += 1
    const bottom = Math.max(0, ...nodes.map((node) => node.position.y + NODE_SIZE[node.kind].height))
    const joined = nodes.length - review.nodes.length
    const made = testFromBefore(`b${id}`, { path: test.path, symbol: test.symbol ?? fileName(test.path) }, text, { fileId: held?.id ?? test.path, ...span }, 'not-run')
    const node = {
      ...made,
      summary: byNameAlone(test) ? byNameWords(test) : test.symbol ? 'This test did not change. The change review found it covers this code.' : 'This test file did not change. The change review found it goes through this code.',
      position: { x: joined * (NODE_SIZE.test.width + 40), y: bottom + 80 },
    }
    if (byNameAlone(test)) byName.add(node.id)
    nodes = [...nodes, node]
    return node
  }
}
