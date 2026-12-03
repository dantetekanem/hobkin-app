/**
 * The tests a card beside a node lists (the user, 2026-11-14: the tests must follow the navigation, never only show
 * when the reviewer goes to them by hand). Whatever is in focus, by a step, an arrow or a click, its card names the tests
 * that cover it and how each went, told apart as there before the change, added or edited by it, and removed by it
 * (spec 055), and says plainly when none does. Code and files then list the tests that reach them through the code
 * that calls them, each with that caller. Pure.
 */
import type { Unit } from '#shared/review/assessment.ts'
import type { ReviewEdge, ReviewNode, ReviewPath } from '#shared/review/types.ts'
import type { TestGroup } from '../graph/arrange.ts'
import { callOf } from '../graph/trail.ts'
import { proofWords } from './words.ts'

/**
 * What the rule reads of the graph: the review's own wires as the reviewer left them, the cards of tests, every node,
 * and the tests' paths.
 */
export interface TestsGraph {
  /** The review's wires, without the proposed ones the reviewer removed. */
  edges: readonly ReviewEdge[]
  groups: Readonly<Record<string, TestGroup>>
  nodeOf: ReadonlyMap<string, ReviewNode>
  /** The tests' paths (`review.paths`), each from its test inward. Missing in a review prepared before paths. */
  paths?: readonly ReviewPath[]
}

/** A test a card lists. One that reaches what is in focus only through code that calls it says that caller, by its title. */
export type FocusTest = ReviewNode & { through?: string }

const isHelper = (node: ReviewNode | undefined) => node?.kind === 'test' && (node.supports?.length ?? 0) > 0
const isTest = (node: ReviewNode | undefined): boolean => node?.kind === 'test' && !isHelper(node)

/**
 * The tests of one node: a card's own, a test itself, a helper's users, an acceptance line's proof, or code's coverage.
 * A test that says what it covers (`covers`) is taken at its word; one that does not, by its wires.
 */
function testIds(id: string, graph: TestsGraph): string[] {
  const group = graph.groups[id]
  if (group) return group.tests
  const node = graph.nodeOf.get(id)
  if (isHelper(node)) return node!.supports!
  if (isTest(node)) return [id]
  if (node?.kind === 'criterion') return graph.edges.filter((edge) => edge.kind === 'proves' && edge.from === id).map((edge) => edge.to)
  const wired = graph.edges.filter((edge) => edge.kind === 'exercises' && edge.to === id).map((edge) => edge.from)
  const said = [...graph.nodeOf.values()].filter((test) => isTest(test) && test.covers?.includes(id)).map((test) => test.id)
  return [...new Set([...wired, ...said])].filter((test) => graph.nodeOf.get(test)?.covers?.includes(id) ?? true)
}

/** A test that reaches a node through other code, and the code it runs on the way. */
interface Reached {
  test: string
  caller: string
}

/** The tests of the code that calls a node, up the call wires a level at a time, the nearest first, each with that caller. */
function upCalls(id: string, graph: TestsGraph): Reached[] {
  const callers = new Map<string, string[]>()
  for (const edge of graph.edges) {
    const call = callOf(edge)
    if (call && call.caller !== call.callee) callers.set(call.callee, [...(callers.get(call.callee) ?? []), call.caller])
  }
  const reached: Reached[] = []
  const seen = new Set([id])
  let level = [id]
  while (level.length > 0) {
    const next: string[] = []
    for (const caller of level.flatMap((at) => callers.get(at) ?? [])) {
      if (seen.has(caller)) continue
      seen.add(caller)
      next.push(caller)
      for (const test of testIds(caller, graph)) if (isTest(graph.nodeOf.get(test))) reached.push({ test, caller })
    }
    level = next
  }
  return reached
}

/** The wires a test's path follows inward, as the host lays the paths (`shared/review/flow.ts`). */
const INWARD: ReadonlySet<ReviewEdge['kind']> = new Set(['exercises', 'calls', 'uses', 'renders', 'imports', 'configures', 'replaces'])

/** The hop a path reached a hop from: the latest before it wired to it, or -1 when none is. */
const reachedFrom = (hops: readonly string[], at: number, wired: ReadonlySet<string>) => hops.findLastIndex((hop, index) => index < at && wired.has(`${hop}>${hops[at]}`))

/**
 * The tests whose paths reach a node through other code, each with the code it runs on the way: back along its path
 * from the node, each hop to the one the path reached it from, until the test. So a sibling way in the test also runs,
 * which can come first on the path or right before the node, is never taken for its caller. A path that a wire the
 * reviewer removed breaks leads nowhere.
 */
function upPaths(id: string, graph: TestsGraph): Reached[] {
  const wired = new Set(graph.edges.filter((edge) => INWARD.has(edge.kind)).map((edge) => `${edge.from}>${edge.to}`))
  const reached: Reached[] = []
  for (const { test, hops } of graph.paths ?? []) {
    const at = hops.indexOf(id)
    if (at < 0 || !isTest(graph.nodeOf.get(test))) continue
    let hop = at
    let from = reachedFrom(hops, hop, wired)
    while (from > 0) {
      hop = from
      from = reachedFrom(hops, hop, wired)
    }
    // Reached from the test itself, the node is the test's own: it has no caller to go through.
    if (from === 0 && hop !== at) reached.push({ test, caller: hops[hop]! })
  }
  return reached
}

/** The tests with a failed one first, each kept in its order. */
const failedFirst = <Test extends ReviewNode>(tests: readonly Test[]): Test[] => [...tests.filter((test) => test.status === 'failed'), ...tests.filter((test) => test.status !== 'failed')]

/**
 * The tests of what is in focus, each once: its own first, in the order of the focus and of the review's wires. Then,
 * for code and files, the tests that reach them through the code that calls them, each saying that caller: those of
 * its callers up the call wires, else, where those add none, those whose paths pass through it. Each part has a failed
 * test first, since that is the one a reviewer must not miss. Empty when no test covers any of it.
 */
export function testsFor(focus: readonly string[], graph: TestsGraph): FocusTest[] {
  const own = [...new Set(focus.flatMap((id) => testIds(id, graph)))].map((id) => graph.nodeOf.get(id)).filter((node): node is ReviewNode => isTest(node))
  const listed = new Set(own.map((test) => test.id))
  const unlisted = (reached: readonly Reached[]) => reached.filter(({ test }) => !listed.has(test))
  const through: FocusTest[] = []
  for (const id of focus) {
    const kind = graph.nodeOf.get(id)?.kind
    if (kind !== 'code' && kind !== 'file') continue
    const called = unlisted(upCalls(id, graph))
    for (const { test, caller } of called.length > 0 ? called : unlisted(upPaths(id, graph))) {
      if (listed.has(test)) continue
      listed.add(test)
      through.push({ ...graph.nodeOf.get(test)!, through: graph.nodeOf.get(caller)?.title ?? caller })
    }
  }
  return [...failedFirst(own), ...failedFirst(through)]
}

/** A node's tests by how they stand to the change: there before it, added or edited by it, and removed by it. */
export interface SplitTests {
  before: FocusTest[]
  changed: FocusTest[]
  removed: FocusTest[]
}

/** The headings the tests are listed under, in their order, always all three so none moves. */
export const TEST_HEADINGS: readonly (readonly [keyof SplitTests, string])[] = [
  ['before', 'There before'],
  ['changed', 'Added or edited'],
  ['removed', 'Removed'],
]

const placeOf = (test: Pick<ReviewNode, 'change'>): keyof SplitTests => (test.change === 'unchanged' ? 'before' : test.change === 'deleted' ? 'removed' : 'changed')

/** The tests split by how they stand to the change, each kept in its order, so a failed one stays first. */
export function splitTests(tests: readonly FocusTest[]): SplitTests {
  const split: SplitTests = { before: [], changed: [], removed: [] }
  for (const test of tests) split[placeOf(test)].push(test)
  return split
}

/** How many of a card's tests stand each way to the change. */
export function splitCounts(tests: readonly (Pick<ReviewNode, 'change'> | undefined)[]): Record<keyof SplitTests, number> {
  const counts = { before: 0, changed: 0, removed: 0 }
  for (const test of tests) if (test) counts[placeOf(test)] += 1
  return counts
}

/** The tests shown while the list is folded: a test of each heading in turn, so a heading that has one shows it. */
export function firstTests(split: SplitTests, most: number): Set<string> {
  const shown = new Set<string>()
  const lists = TEST_HEADINGS.map(([key]) => split[key])
  const longest = Math.max(...lists.map((list) => list.length))
  for (let round = 0; round < longest; round += 1) {
    for (const list of lists) {
      const test = list[round]
      if (test && shown.size < most) shown.add(test.id)
    }
  }
  return shown
}

/** Enough of the graph as drawn to find the card of a node's tests. */
export interface DrawnTests {
  nodes: readonly { id: string }[]
  /** Each test, by its id, to the node it covers. */
  covers: Readonly<Record<string, string>>
  /** Each folded test, by its id, to its card. */
  groupOf: Readonly<Record<string, string>>
}

/** The card drawn for the tests that cover a node: their card, or a test drawn alone. Null when none is drawn. */
export function testCardOf(graph: DrawnTests, id: string): string | null {
  const drawn = new Set(graph.nodes.map((node) => node.id))
  for (const [test, subject] of Object.entries(graph.covers)) {
    const card = graph.groupOf[test] ?? test
    if (subject === id && drawn.has(card)) return card
  }
  return null
}

/**
 * Proof that comes from tests: a unit proven so by tests the review has no node for still names them, as one whose
 * tests passed in CI at this commit does.
 */
const BY_TESTS: ReadonlySet<Unit['facts']['proof']['value']> = new Set(['lifecycle-observed', 'lifecycle', 'isolated', 'mocked', 'ci-passed'])

/** What a card says when no test covers what it is about. */
export const NO_TEST = 'No test covers this.'

/** What a card says when no test of the review covers what it is about: that plainly, or what its unit says proves it. */
export function noTestWords(unit: Pick<Unit, 'facts'> | undefined): string {
  return unit && BY_TESTS.has(unit.facts.proof.value) ? proofWords(unit.facts) : NO_TEST
}
