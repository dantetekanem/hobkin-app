/**
 * Units: the things a reviewer decides on (FOUNDATION section 7, skills/node-curate). Pure code. It checks the map by
 * count and lookup, marks what cannot be trusted, and groups nodes by structure, never by level. Every unit is built
 * by one function, so every unit has the same fields in the same order whatever its level.
 */
import { lineKinds } from './comments.ts'
import type {
  Bucket, CodeShown, Effect, Exposure, Fact, Facts, FileDiff, Graph, GraphEdge, Hunk, Level, Origin, Proof, Question,
  ReviewNode, RunsFrom, Triage, Undo, Unit, Units, Watch,
} from './types.ts'

// ───────────────────────── Checking the map ─────────────────────────

/** One thing wrong with the map. `node` is set when the problem belongs to a node. */
export interface MapProblem {
  rule: string
  text: string
  node?: string
}

const EFFECTS: readonly string[] = ['text', 'behaviour', 'interface', 'data', 'load']
const PROOFS: readonly string[] = ['lifecycle-observed', 'lifecycle', 'isolated', 'ci-passed', 'mocked', 'none', 'unknown', 'not-applicable']
const EXPOSURES: readonly string[] = ['nobody-yet', 'subset', 'everyone', 'at-load', 'not-established']
const UNDOS: readonly string[] = ['flag', 'flag-with-residue', 'rollback', 'none']
/** No test hobkin ran shows it through a request. CI passing at the commit is not such a test. */
const WEAK_PROOF: readonly string[] = ['none', 'mocked', 'isolated', 'unknown', 'ci-passed']
const FACT_VALUES: Record<keyof Facts, readonly string[]> = { effect: EFFECTS, proof: PROOFS, exposure: EXPOSURES, undo: UNDOS }
const FACT_NAMES = ['effect', 'proof', 'exposure', 'undo'] as const

const RANK: Record<Level, number> = { safe: 0, mid: 1, high: 2 }
/**
 * A node's level. One whose map entry could not be checked, or that carries no level, is at least mid: it gets a
 * look. It is not high for that alone, since a map the tool could not check is no sign that the code breaks.
 */
const levelOf = (node: ReviewNode): Level => {
  const level = node.level?.current ?? 'mid'
  return node.unverified && level === 'safe' ? 'mid' : level
}
const worst = (levels: Level[]): Level => levels.reduce((a, b) => (RANK[b] > RANK[a] ? b : a), 'safe' as Level)

/**
 * Counts and lookups, not judgment: edge ends exist, the four facts hold listed values or `unknown`, no file sits in
 * two buckets (or in none, when the diff's files are given), every scanned file has a node, nothing is `safe` without a
 * test that ran, nothing is critical without being high, the scan was not cut short.
 */
export function checkMap(graph: Graph, triage: Triage, scannedFiles: readonly string[], diffPaths?: readonly string[]): MapProblem[] {
  const problems: MapProblem[] = []
  const ids = new Set(graph.nodes.map((node) => node.id))
  for (const edge of graph.edges) {
    for (const end of [edge.from, edge.to]) {
      if (ids.has(end)) continue
      const other = [edge.from, edge.to].find((id) => ids.has(id))
      problems.push({ rule: 'edge-endpoint', text: `edge ${edge.from} -> ${edge.to} names ${end}, which is not a node`, node: other })
    }
  }
  for (const node of graph.nodes) {
    for (const name of FACT_NAMES) {
      const fact = node.facts?.[name] as Fact | undefined
      if (!fact || !(FACT_VALUES[name].includes(fact.value) || fact.value === 'unknown')) {
        problems.push({ rule: 'fact-value', text: `${name} is ${fact ? `"${fact.value}"` : 'missing'}, not a listed value or unknown`, node: node.id })
      }
    }
    if (!node.level) problems.push({ rule: 'no-level', text: 'no level was set', node: node.id })
    if (node.level?.current === 'safe' && WEAK_PROOF.includes(node.facts?.proof?.value)) {
      problems.push({ rule: 'safe-without-proof', text: `safe with proof ${node.facts.proof.value}`, node: node.id })
    }
    if (node.critical && node.level?.current !== 'high') {
      problems.push({ rule: 'critical-not-high', text: `marked critical but ${node.level?.current ?? 'unlevelled'}, not high`, node: node.id })
    }
  }
  const seen = new Map<string, string>()
  for (const bucket of triage.buckets) {
    for (const path of bucket.paths) {
      const before = seen.get(path)
      if (before && before !== bucket.id) problems.push({ rule: 'file-in-two-buckets', text: `${path} is in buckets ${before} and ${bucket.id}` })
      seen.set(path, bucket.id)
    }
  }
  for (const path of diffPaths ?? []) {
    if (!seen.has(path)) problems.push({ rule: 'file-in-no-bucket', text: `${path} is in the diff but in no bucket` })
  }
  const nodePaths = new Set(graph.nodes.map((node) => node.path))
  for (const path of scannedFiles) {
    if (!nodePaths.has(path)) problems.push({ rule: 'scanned-file-without-node', text: `${path} was scanned but has no node` })
  }
  if (graph.coverage.truncated) problems.push({ rule: 'scan-truncated', text: 'the scan was cut short, so nodes may be missing' })
  return problems
}

/** A node with a problem gets `unverified` (the reasons) and is at least mid. Nothing is dropped; the input is left alone. */
export function markUnverified(graph: Graph, problems: readonly MapProblem[]): Graph {
  const reasons = new Map<string, string[]>()
  for (const problem of problems) {
    if (!problem.node) continue
    const list = reasons.get(problem.node)
    if (list) list.push(problem.text)
    else reasons.set(problem.node, [problem.text])
  }
  return { ...graph, nodes: graph.nodes.map((node) => (reasons.has(node.id) ? { ...node, unverified: reasons.get(node.id)!.join('; ') } : node)) }
}

// ───────────────────────── The change as lines ─────────────────────────

/** A trimmed piece of a diff and the lines it covers. */
interface Excerpt {
  lines: string[]
  /** First and last line number of the side shown, when the excerpt has any. */
  range?: [number, number]
  /** Lines left out to stay in budget. */
  cut: number
}

const CONTEXT = 3

/**
 * The part of a file's hunks that falls inside lines `start` to `end` on one side: the head side for a definition that
 * exists at head, the base side for a removed one. Context is trimmed to a few lines around each change.
 */
function excerptOf(file: FileDiff | undefined, start: number, end: number, side: 'new' | 'old', budget: number): Excerpt {
  const picked: { text: string; changed: boolean; number?: number }[] = []
  for (const hunk of file?.hunks ?? []) {
    let oldLine = hunk.oldStart
    let newLine = hunk.newStart
    for (const line of hunk.lines) {
      const mark = line[0]
      if (mark === '\\') continue
      const here = side === 'new' ? newLine : oldLine
      const own = mark === ' ' || (side === 'new' ? mark === '+' : mark === '-')
      const inside = own ? here >= start && here <= end : here >= start && here <= end + 1
      if (inside) picked.push({ text: line, changed: mark !== ' ', number: own ? here : undefined })
      if (mark !== '+') oldLine++
      if (mark !== '-') newLine++
    }
  }
  const keep = picked.map((_, index) => picked.slice(Math.max(0, index - CONTEXT), index + CONTEXT + 1).some((line) => line.changed))
  const kept = picked.filter((_, index) => keep[index])
  if (!kept.some((line) => line.changed)) return { lines: [], cut: 0 }
  const shown = kept.slice(0, budget)
  const numbers = shown.map((line) => line.number).filter((value): value is number => value !== undefined)
  return { lines: shown.map((line) => line.text), range: numbers.length ? [Math.min(...numbers), Math.max(...numbers)] : undefined, cut: kept.length - shown.length }
}

const nodeExcerptFromDiff = (file: FileDiff | undefined, node: ReviewNode, budget: number) =>
  excerptOf(file, node.lines[0], node.lines[1], node.change === 'removed' ? 'old' : 'new', budget)

/** Lines of a file's text as unchanged context. */
function plainLines(text: string, from: number, to: number): Excerpt {
  const all = text.split('\n')
  const first = Math.max(1, from)
  const last = Math.min(all.length, to)
  if (last < first) return { lines: [], cut: 0 }
  return { lines: all.slice(first - 1, last).map((line) => ` ${line}`), range: [first, last], cut: 0 }
}

// ───────────────────────── The path ─────────────────────────

const walks = (edge: GraphEdge) => edge.relationship === 'calls' || edge.relationship === 'enqueues'

/**
 * [caller, callee] pairs, each once. Every edge of the map runs from the caller to the callee: the scan writes a
 * `called_by` edge that way too (its `to` is the definition whose callers were looked for), often beside the `calls`
 * edge for the same call.
 */
interface CallPair {
  from: string
  to: string
  line?: number
}

function callPairs(graph: Graph): CallPair[] {
  const pairs = new Map<string, CallPair>()
  for (const edge of graph.edges) {
    if (edge.from === edge.to || !(walks(edge) || edge.relationship === 'called_by')) continue
    const key = `${edge.from}>${edge.to}`
    if (!pairs.has(key)) pairs.set(key, { from: edge.from, to: edge.to, line: edge.line })
  }
  return [...pairs.values()]
}

/** A node is on the request path when an entry point is above it or the graph links it to something that calls or is called. */
export function isOnPath(graph: Graph, node: ReviewNode): boolean {
  return node.entries.length > 0 || callPairs(graph).some((pair) => pair.from === node.id || pair.to === node.id)
}

/** Distance from the nearest node nothing calls: entry first. */
function depths(graph: Graph, pairs: readonly CallPair[]): Map<string, number> {
  const calls = new Map<string, string[]>()
  const called = new Set<string>()
  for (const pair of pairs) {
    const list = calls.get(pair.from)
    if (list) list.push(pair.to)
    else calls.set(pair.from, [pair.to])
    called.add(pair.to)
  }
  const depth = new Map<string, number>()
  const walk = (root: string) => {
    const queue: [string, number][] = [[root, 0]]
    let head = 0
    while (head < queue.length) {
      const [id, d] = queue[head++]!
      if (depth.has(id)) continue
      depth.set(id, d)
      for (const next of calls.get(id) ?? []) queue.push([next, d + 1])
    }
  }
  const ids = graph.nodes.map((node) => node.id).sort()
  for (const id of ids) if (!called.has(id)) walk(id)
  for (const id of ids) if (!depth.has(id)) walk(id)
  return depth
}

// ───────────────────────── Titles, places, words ─────────────────────────

const short = (symbol: string) => symbol.split(/#|::|\./).filter(Boolean).pop() ?? symbol

/** The finding on a part nothing mapped, which is read from its diff. */
export const NOT_MAPPED = 'not-mapped'
/** The finding on a part the Reviewer added to the map after the tests ran. */
export const ADDED_BY_REVIEWER = 'added-by-reviewer'
const readFromDiff = (node: ReviewNode) => node.findings.some((finding) => finding.rule === NOT_MAPPED)
const addedByReviewer = (node: ReviewNode) => node.findings.some((finding) => finding.rule === ADDED_BY_REVIEWER)
/**
 * A part as the review names it: a definition by its short name, and a file read from its diff by its full path, since
 * the short name cuts at dots and would call a Rust file "rs".
 */
const nameOf = (node: ReviewNode) => (readFromDiff(node) ? node.path : short(node.symbol))
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`
const BEHAVES: Record<Effect, string> = {
  text: 'changes only text',
  behaviour: 'changes behaviour',
  interface: 'changes its interface',
  data: 'changes data it writes, sends or keeps',
  load: 'changes what runs at load',
}
/**
 * Who runs it, in a title, only where that tells something: with no condition in front of it, a change runs for everyone,
 * as most do. Where it is not known, callers the scan did not finish listing, nothing is said.
 */
const AUDIENCE: Record<Exposure, string> = { 'nobody-yet': ' for nobody yet', subset: ' for a subset', everyone: '', 'at-load': ' at load', 'not-established': '' }
const PROVEN: Record<Proof, string> = {
  'lifecycle-observed': 'a test added with it goes through a request to it',
  lifecycle: 'a test goes through a request to it',
  isolated: 'tests that call it directly fail without the change',
  'ci-passed': 'its tests passed in CI at this commit, and hobkin did not run them',
  mocked: 'its test mocks it',
  none: 'no test shows it',
  unknown: 'its tests could not be run here',
  'not-applicable': '',
}

const isBroken = (node: ReviewNode) => Boolean(node.extras?.broken) || node.findings.some((finding) => finding.rule === 'dangling-reference')

/** What TLC said of a TLA+ model the diff adds or edits, as a title ends. */
const MODEL_SAID: Record<NonNullable<ReviewNode['extras']['model']>['result'], string> = {
  holds: 'TLC checked it at this commit, and it holds',
  violated: 'TLC found a failure at head; merge impact is unknown',
  unproven: 'TLC checked it at this commit, but not every action ran',
  error: 'TLC could not check it at this commit',
  unchecked: 'its model check was not run at this commit',
}

/** The title of a single node, a claim built from its facts. No model words. */
function titleOf(node: ReviewNode): string {
  const name = `\`${nameOf(node)}\``
  const model = node.extras?.model
  if (model) return `${name} ${{ added: 'is new', removed: 'is removed' }[node.change as string] ?? 'changed'}: ${MODEL_SAID[model.result]}`
  if (readFromDiff(node)) return `${name} ${{ added: 'is new', removed: 'is removed' }[node.change as string] ?? 'changed'} and nothing mapped it: it is read from its diff`
  if (node.extras?.context) return `${name} is unchanged: the Reviewer added it for context`
  if (addedByReviewer(node)) return `${name} ${{ added: 'is new', removed: 'is removed' }[node.change as string] ?? 'changed'} and the Reviewer added it to the map: no test was looked for`
  if (node.unverified) return `${name} has an inconsistent map entry, so read it yourself`
  const brokenTest = node.findings.some((finding) => finding.rule === 'breaks-test')
  if (brokenTest) return `${name} breaks a test that passes without this change`
  if (isBroken(node)) return `${name} leaves a broken reference: ${node.extras?.broken ?? 'something that remains refers to it'}`
  const condition = node.conditions.find((item) => item.added)
  if (node.hosts_condition) return `The new check on \`${condition?.name ?? 'a condition'}\` in ${name} runs for everyone`
  if (isSchema(node)) return `${name} changes the schema${node.extras?.additiveSchema ? ', only by adding' : ''}`
  if (node.extras?.typeOnly) {
    const typeChange = { added: 'is a new type', removed: 'is a removed type' }[node.change as string] ?? 'changes a type'
    return `${name} ${typeChange}, erased before the code runs`
  }
  const facts = normalizedFacts(node)
  const proof = PROVEN[facts.proof.value as Proof] ?? 'no test shows it'
  // That code changes what it does is what a change is, so a title does not say it: it says what is known about
  // whether the change works. An effect other code or data relies on (interface, data, load) is said.
  const plain = facts.effect.value === 'behaviour' || !BEHAVES[facts.effect.value as Effect]
  // "changes what runs at load" already says when; "at load" again would say it twice.
  const audience = facts.effect.value === 'load' && facts.exposure.value === 'at-load' ? '' : (AUDIENCE[facts.exposure.value as Exposure] ?? '')
  let lead = name
  if (node.change === 'removed') lead = `${name} is removed`
  else if (plain) {
    if (node.change === 'added') lead = `${name} is new${audience ? ` and runs${audience}` : ''}`
    else if (audience) lead = `${name} runs${audience}`
  } else lead = `${name} ${node.change === 'added' ? 'is new and ' : ''}${BEHAVES[facts.effect.value as Effect]}${audience}`
  if (lead === name) return proof ? `${name}: ${proof}` : `${name} changed`
  return `${lead}${proof ? `, and ${proof}` : ''}`
}

/** "a", "a and b", "a, b and c". */
const listed = (items: readonly string[]) => (items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)

const calls = (count: number) => `${count} call${count === 1 ? '' : 's'}`

/**
 * An origin as the words of a unit say it: its label, with its definition's name when the label is a route or a key,
 * and "likely" when the scan is not sure of it or only a path rule says so, as the host says it: it never reads as a fact.
 */
function originSaid(origin: Origin): string {
  // A listener goes by its event, as the host says it. A symbol that is a call expression, such as the `bus.on(...)`
  // a listener is registered in, is no name a reader can use.
  const label = origin.kind === 'listener' ? `the ${origin.label} event` : origin.label
  const named = origin.label !== origin.symbol && !origin.symbol.includes('(')
  const notes = [...(named ? [origin.symbol] : []), ...(origin.exact ? [] : ['likely'])]
  return notes.length ? `${label} (${notes.join(', ')})` : label
}

/** The definitions a way in passes between its origin and the part, as words: ", through a and b". Empty when it passes none. */
function throughOf(origin: Origin): string {
  // A route line is the door a request comes in by, not a definition it passes.
  const between = origin.chain.filter((step) => !step.door).slice(1).map((step) => step.symbol)
  if (!between.length) return ''
  return `, through ${listed(between.length > 3 ? [...between.slice(0, 2), `${between.length - 2} more`] : between)}`
}

/**
 * Where a part runs from, in one sentence, saying only what was looked at: the nearest origin and the way from it,
 * that only tests call it, that the scan found none within so many calls (never that none exists: the scan's
 * "complete" is not proof), or that nothing was looked for. A part other changed code calls is never said to have no
 * caller, whatever the scan listed for it.
 */
function whereFrom(runsFrom: RunsFrom, node: ReviewNode, onPath: boolean, calledByChanged: boolean): string {
  const others = onPath ? 'Other changed code calls it. ' : ''
  switch (runsFrom.found) {
    case 'origins': {
      // Each way in with its own way through, the nearest first, so two ways never read as one.
      const ways = [...new Set(runsFrom.origins.map((origin) => `${originSaid(origin)}${throughOf(origin)}`))]
      const joined = ways.length < 2 ? ways[0] : `${ways.slice(0, -1).join(', from ')}, and from ${ways.at(-1)}`
      const more = runsFrom.more ? `, and ${runsFrom.more} more way${runsFrom.more === 1 ? '' : 's'} in` : ''
      return `Reached from ${joined}${more}.`
    }
    case 'only-tests':
      return 'Only tests call it.'
    case 'none': {
      if (runsFrom.hops === 0) return calledByChanged ? 'Other changed code calls it. No route, job or command was found that leads to it.' : 'The scan found nothing that calls it.'
      const tail = runsFrom.stopped ? ', and the search stopped there' : runsFrom.top ? `: the way out stops at ${runsFrom.top}` : ''
      return `${others}The scan found no route, job or command within ${calls(runsFrom.hops)} of it${tail}.`
    }
    case 'not-looked':
      return node.facts?.effect?.value === 'load' || node.facts?.exposure?.value === 'at-load' ? 'Takes effect when the file loads.' : runsFrom.why
  }
}

/** Where a unit sits on the way a request takes, in one short sentence: what reaches it, or that nothing named does. */
function whereOf(node: ReviewNode, onPath: boolean, calledByChanged: boolean): string {
  const condition = node.hosts_condition ? ' It holds a new check that runs for everyone.' : ''
  // A graph written before spec 055 has no runs_from, and reads as it did.
  if (node.runs_from) return `${whereFrom(node.runs_from, node, onPath, calledByChanged)}${condition}`
  // An entry point once, by its name: the kind it is in brackets is data, not words.
  const entries = [...new Set(node.entries.map((entry) => entry.replace(/ \([\w -]+\)$/, '')))]
  if (entries.length) return `Reached from ${listed(entries.slice(0, 3))}${entries.length > 3 ? ` and ${entries.length - 3} more` : ''}.${condition}`
  if (onPath) return `Other changed code calls it. No route, job or command was found that leads to it.${condition}`
  const load = node.facts?.effect?.value === 'load' || node.facts?.exposure?.value === 'at-load'
  return `${load ? 'Takes effect when the file loads.' : 'No route, job or command was found that leads to it.'}${condition}`
}

/** What changed in a unit, in one short sentence: how many lines, in which definition. */
function whatOf(node: ReviewNode, excerpt: Excerpt): string {
  const name = `\`${nameOf(node)}\``
  if (node.extras?.context) return `${name} is unchanged: it is shown for context.`
  const count = plural(node.changed_lines.length || excerpt.lines.filter((line) => line[0] === '-' || line[0] === '+').length, 'line')
  const said = node.change === 'added' ? `Adds ${name}, ${count}.` : node.change === 'removed' ? `Removes ${name}.` : `Changes ${count} in ${name}.`
  return `${said}${node.hosts_condition ? ' It adds a check that runs for everyone.' : ''}`
}

// ───────────────────────── Nodes, buckets, special cases ─────────────────────────

function normalizedFacts(node: ReviewNode): Facts {
  const missing = { value: 'unknown', evidence: 'not recorded' }
  return {
    effect: node.facts?.effect ?? (missing as Fact<Effect>),
    proof: node.facts?.proof ?? (missing as Fact<Proof>),
    exposure: node.facts?.exposure ?? (missing as Fact<Exposure>),
    undo: node.facts?.undo ?? (missing as Fact<Undo>),
  }
}

function indexBuckets(triage: Triage): { byId: Map<string, Bucket>; byPath: Map<string, Bucket> } {
  const byId = new Map<string, Bucket>()
  const byPath = new Map<string, Bucket>()
  for (const bucket of triage.buckets) {
    if (!byId.has(bucket.id)) byId.set(bucket.id, bucket)
    for (const path of bucket.paths) if (!byPath.has(path)) byPath.set(path, bucket)
  }
  return { byId, byPath }
}

const bucketOfNodeIndexed = (buckets: { byId: ReadonlyMap<string, Bucket>; byPath: ReadonlyMap<string, Bucket> }, node: ReviewNode): Bucket | undefined =>
  (node.bucket !== undefined ? buckets.byId.get(node.bucket) : undefined) ?? buckets.byPath.get(node.path)

const isSchema = (node: ReviewNode) => node.extras?.additiveSchema !== undefined

/** Nodes that are always a unit of their own (node-curate): critical, broken reference, schema change, new condition check, unverified. */
function standsAlone(node: ReviewNode, bucket: Bucket | undefined): boolean {
  return node.critical || isBroken(node) || isSchema(node) || bucket?.kind === 'migration' || node.hosts_condition || Boolean(node.unverified)
}

/** Whether a triage bucket becomes a unit of its own rather than being read through nodes or only counted. */
const bucketIsUnit = (bucket: Bucket) =>
  ['sample', 'removal', 'parity'].includes(bucket.treatment) || bucket.kind === 'generated' || bucket.change === 'renamed'

interface BucketVerdict {
  level: Level
  critical: boolean
  rule: number
  why: string[]
  would: { text: string; level: Level }[]
}

/**
 * Files that set up how the repository is checked or kept up to date on its host: CI workflows, Dependabot and other
 * bots, and what git itself reads. They do not run in production, so a change to them cannot break what is deployed.
 */
const AUTOMATION = /^(\.github\/|\.circleci\/|\.buildkite\/|\.gitlab\/|\.gitlab-ci\.yml$|\.travis\.yml$|\.gitignore$|\.gitattributes$|\.editorconfig$)/

/** Every file of the bucket is one of those. */
const isAutomation = (bucket: Bucket) => bucket.paths.length > 0 && bucket.paths.every((path) => AUTOMATION.test(path))

/**
 * What a bucket's checks say about it (floor rules 1 and 2). Only a check that found a break makes it high. A check
 * that could not run, or files nothing checked, are worth a look: not having checked is no sign that it breaks.
 */
function judgeBucket(bucket: Bucket): BucketVerdict {
  const checks = bucket.checks ?? []
  const outcomeOf = (check: NonNullable<Bucket['checks']>[number]) => {
    if (check.passed === null) return 'could not run'
    return check.passed ? 'passed' : 'failed'
  }
  const why = checks.map((check) => `Check "${check.name}": ${outcomeOf(check)}. ${check.detail}`)
  const breaking = checks.filter((check) => check.passed === false && check.breaks)
  const would = checks
    .filter((check) => check.passed !== true)
    .map((check) => ({
      text: check.passed === null ? `Make the check "${check.name}" run.` : `Fix what "${check.name}" found: ${check.detail}`,
      level: 'safe' as Level,
    }))
  if (breaking.length) return { level: 'high', critical: true, rule: 1, why: ['A check found something broken or missing.', ...why], would }
  if (checks.some((check) => check.passed === null)) return { level: 'mid', critical: false, rule: 5, why: ['A check could not run, so these files are worth a look. Nothing found says they break anything.', ...why], would }
  if (checks.some((check) => check.passed === false)) return { level: 'mid', critical: false, rule: 8, why: ['A check failed without breaking anything.', ...why], would }
  if (checks.length) return { level: 'safe', critical: false, rule: 2, why: ['Every check passed.', ...why], would }
  if (isAutomation(bucket)) {
    return {
      level: 'mid',
      critical: false,
      rule: 11,
      why: [
        'It changes how the repository is checked or kept up to date on GitHub, not what runs in production: it cannot break what is deployed.',
        'Nothing here could run it. Its first run on GitHub shows whether it works.',
      ],
      would,
    }
  }
  return { level: 'mid', critical: false, rule: 5, why: ['Nothing checked these files, and nothing found says they break anything.'], would }
}

// ───────────────────────── Building units ─────────────────────────

const MINUTES: Record<Level, number> = { high: 2, mid: 1, safe: 0.5 }
const CODE_BUDGET = 30
const SIDE_BUDGET = 10
const SITES_SHOWN = 3
const MECHANICAL_MIN = 4
const MAX_UNITS = 9

export interface CurateInput {
  graph: Graph
  triage: Triage
  diffs: readonly FileDiff[]
  /** A file's full text at head or base, for the one caller or callee shown. */
  source?: (path: string, side: 'head' | 'base') => string | null
  /** Files triage marked `scan`, for the "every scanned file has a node" check. */
  scannedFiles?: readonly string[]
  /** Changed files the scan listed with no language: it has no parser for them. */
  unparsed?: readonly string[]
  /** Why the scan could not run at all, when it could not: then it mapped nothing, and that is the failure to name. */
  scanFailed?: string
  /** Whether code at a path runs in a request, job or consumer. A script or a build tool does not. Taken as true when not given. */
  runsInRequest?: (path: string) => boolean
  /** How the Reviewer reorganized the units, when it did. */
  layout?: Layout
}

/**
 * What the Reviewer's reshaping leaves for curate to build (reshape.ts): the units it shaped, each its nodes in its
 * order, built as given before the rules group the rest; and its walk through the units, each named by `unitKey`.
 */
export interface Layout {
  groups: string[][]
  order: string[]
}

/** A unit's identity across reshaping: the nodes it holds, or the buckets for a unit with no node. */
export function unitKey(unit: Pick<Unit, 'nodes' | 'buckets'>): string {
  if (unit.nodes.length) return `n:${[...unit.nodes].sort().join(',')}`
  return `b:${[...(unit.buckets ?? [])].sort().join(',')}`
}

/** Which nodes are always a unit of their own, once the map is checked: the Reviewer never puts one with others. */
export function standsAloneIn(input: Pick<CurateInput, 'graph' | 'triage' | 'scannedFiles'>): (id: string) => boolean {
  const graph = markUnverified(input.graph, checkMap(input.graph, input.triage, input.scannedFiles ?? []))
  const byId = new Map(graph.nodes.map((node) => [node.id, node]))
  const buckets = indexBuckets(input.triage)
  return (id) => {
    const node = byId.get(id)
    return Boolean(node && standsAlone(node, bucketOfNodeIndexed(buckets, node)))
  }
}

/** A unit before ids and parts, with what ordering needs. */
interface Draft {
  unit: Omit<Unit, 'id'>
  stop: number
  entry: string
  sensitive: number
  path: string
  line: number
  /** Where the Reviewer put it in its walk, when it did. */
  rank?: number
}

const shown = (path: string, why: string, excerpt: Excerpt): CodeShown => ({
  path,
  ...(excerpt.range ? { lines: excerpt.range } : {}),
  why: excerpt.cut ? `${why} (first ${excerpt.lines.length} lines; ${excerpt.cut} more not shown)` : why,
  diff: excerpt.lines.join('\n'),
})

/** The caller the level rests on: the one with the weakest proof; else the first callee. Never a test, never in the same unit. */
function neighbourOf(context: Context, node: ReviewNode, inside: Set<string>) {
  const weak = (item: ReviewNode) => PROOFS.indexOf(item.facts?.proof?.value ?? 'unknown')
  const usable = (id: string) => {
    const item = context.byId.get(id)
    return item && item.kind !== 'test' && !inside.has(id) ? item : undefined
  }
  const callers: { node: ReviewNode; line: number | undefined; role: 'caller' }[] = []
  for (const pair of context.callersByNode.get(node.id) ?? []) {
    const item = usable(pair.from)
    if (item) callers.push({ node: item, line: pair.line, role: 'caller' })
  }
  if (callers.length) {
    callers.sort((a, b) => weak(a.node) - weak(b.node) || a.node.id.localeCompare(b.node.id))
    return callers[0]
  }
  for (const pair of context.calleesByNode.get(node.id) ?? []) {
    const item = usable(pair.to)
    if (item) return { node: item, line: pair.line, role: 'callee' as const }
  }
  return undefined
}

function neighbourCode(input: CurateInput, owner: ReviewNode, inside: Set<string>, context: Context): CodeShown | undefined {
  const found = neighbourOf(context, owner, inside)
  if (!found) return undefined
  const { node, line, role } = found
  const why = `the ${role} \`${nameOf(node)}\``
  const changed = nodeExcerptFromDiff(context.diffByPath.get(node.path), node, SIDE_BUDGET)
  if (changed.lines.length) return shown(node.path, why, changed)
  const text = input.source?.(node.path, node.change === 'removed' ? 'base' : 'head')
  if (!text) return undefined
  const lineInNode = line && line >= node.lines[0] && line <= node.lines[1]
  const around = lineInNode
    ? plainLines(text, line - 2, line + 2)
    : plainLines(text, node.lines[0], Math.min(node.lines[1], node.lines[0] + SIDE_BUDGET - 1))
  return around.lines.length ? shown(node.path, why, around) : undefined
}

/** The node's own changed lines; when the diff has none for it, the lines around its first changed line from the source. */
function ownCode(input: CurateInput, node: ReviewNode, budget: number, why: string, context: Context, precomputed?: Excerpt): CodeShown {
  if (node.extras?.context) {
    // Unchanged code has no diff: its first lines are shown as they are at head.
    const text = input.source?.(node.path, 'head')
    const lines = text ? plainLines(text, node.lines[0], Math.min(node.lines[1], node.lines[0] + budget - 1)) : { lines: [], cut: 0 }
    return lines.lines.length ? shown(node.path, `${why}, unchanged and shown for context`, lines) : { path: node.path, why: `${why}: no source was available`, diff: '' }
  }
  const found = precomputed ?? nodeExcerptFromDiff(context.diffByPath.get(node.path), node, budget)
  if (found.lines.length) return shown(node.path, why, found)
  const first = node.changed_lines[0] ?? node.lines[0]
  const text = input.source?.(node.path, node.change === 'removed' ? 'base' : 'head')
  const fallback = text ? plainLines(text, first - 2, first + 2) : { lines: [], cut: 0 }
  if (!fallback.lines.length) return { path: node.path, why: `${why}: no diff text or source was available`, diff: '' }
  return shown(node.path, `${why}, as unchanged context: no diff text was available`, fallback)
}

function mergeWatch(nodes: ReviewNode[]): Watch {
  const signals = new Map<string, Watch['signals'][number]>()
  const gaps = new Set<string>()
  for (const node of nodes) {
    for (const signal of node.watch?.signals ?? []) signals.set(`${signal.name}@${signal.at}`, signal)
    for (const gap of node.watch?.gaps ?? []) gaps.add(gap)
  }
  if (!signals.size && !gaps.size) gaps.add('no watch information was recorded for this unit')
  const undo = nodes[0]?.watch?.undo
  return { signals: [...signals.values()], gaps: [...gaps], ...(undo ? { undo } : {}) }
}

function mergeQuestions(nodes: ReviewNode[]): Question[] {
  const out = new Map<string, Question>()
  for (const node of nodes) {
    for (const question of node.questions) out.set(question.text, question)
    if (node.unverified) out.set(`map:${node.id}`, { text: `Is the map entry for \`${nameOf(node)}\` right?`, why: node.unverified })
  }
  return [...out.values()]
}

function whyOf(nodes: ReviewNode[]): string[] {
  const owner = nodes[0]!
  const lines: string[] = []
  if (owner.unverified) lines.push(`Unverified: ${owner.unverified}. Its level could not be checked, so read it yourself.`)
  const base = owner.level?.why ?? []
  lines.push(...base)
  for (const finding of owner.findings) if (!lines.includes(finding.text)) lines.push(finding.text)
  return lines
}

/** One unit from its nodes; the first node is the owner whose facts, reasons and suggestions the unit shows. */
function nodeDraft(input: CurateInput, nodes: ReviewNode[], grouping: Unit['grouping'], context: Context): Draft {
  const level = worst(nodes.map(levelOf))
  // The node the unit's facts and reasons come from: the first, or in a unit the Reviewer shaped, the first at its level.
  const owner = (grouping === 'regrouped' ? nodes.find((node) => levelOf(node) === level) : undefined) ?? nodes[0]!
  const names = new Set(nodes.map((node) => node.id))
  const critical = level === 'high' && nodes.some((node) => node.critical)
  const own = nodeExcerptFromDiff(context.diffByPath.get(owner.path), owner, CODE_BUDGET)
  const memberWhat = (node: ReviewNode) => {
    if (node.told?.what) return node.told.what
    if (grouping === 'regrouped') return whatOf(node, node === owner ? own : nodeExcerptFromDiff(context.diffByPath.get(node.path), node, CODE_BUDGET))
    if (node === owner && grouping === 'definition-with-helpers') return 'the definition'
    if (grouping === 'new-file-setup') return 'runs as the file loads'
    return grouping === 'mechanical' ? 'the same change as the others' : 'a helper changed with it'
  }
  const members = nodes.map((node) => ({ node: node.id, name: nameOf(node), what: memberWhat(node) }))
  /** The owner's title: the Reviewer's name for it, when it gave one, else a claim from its facts. */
  const ownerTitle = owner.told?.title ?? titleOf(owner)
  let code: CodeShown[]
  let title = ownerTitle
  let what: string
  let why = whyOf([owner])
  if (grouping === 'mechanical') {
    const sites = nodes.slice(0, SITES_SHOWN)
    code = sites.map((node) => ownCode(input, node, 8, `site \`${nameOf(node)}\``, context))
    const list = nodes.slice(0, 2).map((node) => `\`${nameOf(node)}\``).join(', ')
    title = `${nodes.length} sites change the same way: ${list} and ${nodes.length - 2} more`
    what = `The same change is repeated at ${nodes.length} sites. ${sites.length} are shown; the others differ only in the name.`
    why = [...why, `Every site has the same hunk once its own name is set aside.`]
  } else if (grouping === 'new-file-setup') {
    // One excerpt from the first of them to the last: in a new file they sit together at the top.
    const span: ReviewNode = { ...owner, lines: [owner.lines[0], nodes.at(-1)!.lines[1]] }
    code = [ownCode(input, span, CODE_BUDGET, 'the lines that run as the file loads', context)]
    const lines = nodes.reduce((sum, node) => sum + Math.max(node.changed_lines.length, 1), 0)
    title = `\`${owner.path}\` is new: ${plural(lines, 'line')} run as it loads`
    const named = nodes.slice(0, 6).map((node) => `\`${nameOf(node)}\``)
    what = `New file. These run once, when it loads: ${listed(named)}${nodes.length > 6 ? ` and ${nodes.length - 6} more` : ''}.`
  } else if (grouping === 'definition-with-helpers') {
    const helpers = nodes.slice(1)
    code = [ownCode(input, owner, CODE_BUDGET, 'the changed lines', context, own)]
    const budget = Math.max(6, Math.floor(CODE_BUDGET / (helpers.length + 1)))
    for (const helper of helpers.slice(0, 3)) code.push(ownCode(input, helper, budget, `the helper \`${nameOf(helper)}\``, context))
    const neighbour = neighbourCode(input, owner, names, context)
    if (neighbour) code.push(neighbour)
    title = `${ownerTitle}, with ${plural(helpers.length, 'helper')} changed alongside`
    what = `${owner.told?.what ?? whatOf(owner, own)} Changed with it, and reached only through it: ${helpers.map((helper) => `\`${nameOf(helper)}\``).join(', ')}.`
  } else if (grouping === 'regrouped') {
    const others = nodes.filter((node) => node !== owner)
    const budget = Math.max(6, Math.floor(CODE_BUDGET / Math.min(nodes.length, SITES_SHOWN)))
    code = [ownCode(input, owner, budget, 'the changed lines', context, budget === CODE_BUDGET ? own : undefined), ...others.slice(0, SITES_SHOWN - 1).map((node) => ownCode(input, node, budget, `\`${nameOf(node)}\`, put with it by the Reviewer`, context))]
    title = `${ownerTitle}, with ${plural(others.length, 'other part')} the Reviewer put with it`
    what = `${owner.told?.what ?? whatOf(owner, own)} With it: ${others.map((node) => `\`${nameOf(node)}\``).join(', ')}.`
  } else {
    code = [ownCode(input, owner, CODE_BUDGET, 'the changed lines', context, own)]
    const neighbour = neighbourCode(input, owner, names, context)
    if (neighbour) code.push(neighbour)
    what = owner.told?.what ?? whatOf(owner, own)
  }
  const onPath = owner.entries.length > 0 || context.onPathIds.has(owner.id)
  const calledByChanged = (context.callersByNode.get(owner.id)?.length ?? 0) > 0
  const unverifiedNode = nodes.find((node) => node.unverified)
  const depth = context.depth.get(owner.id) ?? 0
  const unit: Omit<Unit, 'id'> = {
    title,
    level,
    critical,
    nodes: nodes.map((node) => node.id),
    ...(owner.bucket ? { buckets: [owner.bucket] } : {}),
    ...(grouping !== 'single' ? { represents: { nodes: nodes.length } } : {}),
    grouping,
    story_order: onPath ? depth : OFF_PATH,
    where: whereOf(owner, onPath, calledByChanged),
    what,
    code,
    facts: normalizedFacts(owner),
    why_level: why,
    would_change: owner.level?.if ?? [],
    watch: level === 'safe' ? 'not assessed' : mergeWatch(nodes),
    questions: mergeQuestions(nodes),
    ...(grouping !== 'single' ? { members } : {}),
    ...(unverifiedNode ? { unverified: unverifiedNode.unverified } : {}),
    reading_minutes: MINUTES[level],
  }
  return {
    unit,
    stop: onPath ? depth : OFF_PATH,
    entry: owner.entries[0] ?? '',
    sensitive: nodes.reduce((sum, node) => sum + node.sensitive.length, 0),
    path: owner.path,
    line: owner.lines[0],
  }
}

const OFF_PATH = 1_000_000
const BUCKET_STOP = 2_000_000

interface Context {
  depth: Map<string, number>
  byId: Map<string, ReviewNode>
  callersByNode: Map<string, CallPair[]>
  calleesByNode: Map<string, CallPair[]>
  onPathIds: Set<string>
  diffByPath: Map<string, FileDiff>
  buckets: { byId: Map<string, Bucket>; byPath: Map<string, Bucket> }
}

const KIND_EFFECT: Partial<Record<Bucket['kind'], Effect>> = {
  translation: 'text',
  generated: 'text',
  docs: 'text',
  migration: 'load',
  config: 'load',
  dependency: 'load',
}

/** A mechanical bucket's verdict: the worst level of the sites that were read, with their reasons. */
function sitesVerdict(bucket: Bucket, sites: readonly ReviewNode[], level: Level): BucketVerdict {
  const read = bucket.sample?.read.length ?? sites.length
  const seenText = new Set<string>()
  const would: { text: string; level: Level }[] = []
  for (const node of sites) {
    for (const item of node.level?.if ?? []) {
      if (!seenText.has(item.text)) {
        seenText.add(item.text)
        would.push(item)
      }
    }
  }
  const worstSites = sites.filter((node) => levelOf(node) === level)
  return {
    level,
    critical: false,
    rule: worstSites[0]?.level?.rule ?? 12,
    why: [
      `The same edit in ${plural(bucket.files, 'file')}: ${read} read, and the worst of them is ${level}.`,
      ...worstSites.flatMap((node) => node.level?.why.slice(0, 1) ?? []),
    ],
    would,
  }
}

function bucketDraft(diffByPath: ReadonlyMap<string, FileDiff>, bucket: Bucket, absorbed: ReviewNode[], sitesLevel?: Level, precomputedVerdict?: BucketVerdict): Draft {
  const verdict = sitesLevel ? sitesVerdict(bucket, absorbed, sitesLevel) : (precomputedVerdict ?? judgeBucket(bucket))
  const lead = sitesLevel ? absorbed.find((node) => levelOf(node) === sitesLevel) : undefined
  const removal = bucket.treatment === 'removal' || bucket.change === 'deleted' || bucket.change === 'renamed'
  const effect: Effect = removal ? 'interface' : (KIND_EFFECT[bucket.kind] ?? 'behaviour')
  const failed = (bucket.checks ?? []).filter((check) => check.passed === false).length
  let outcome = 'and every check passed'
  if (!bucket.checks?.length) outcome = 'and nothing checked it'
  else if (failed) outcome = `and ${plural(failed, 'check')} failed`
  else if (bucket.checks.some((check) => check.passed === null)) outcome = 'and a check could not run'
  const readNote =
    bucket.treatment === 'sample' && bucket.sample
      ? `${bucket.sample.read.length} read, ${bucket.sample.trusted} trusted on the checks.`
      : 'Checked rather than read line by line.'
  const what = `${plural(bucket.files, 'file')} in \`${bucket.folder}\` (${bucket.kind}, ${bucket.change}): ${bucket.added} lines added, ${bucket.deleted} removed. ${readNote}`
  const sample = (bucket.sample?.read.length ? bucket.sample.read : bucket.paths).slice(0, 2)
  const code: CodeShown[] = []
  for (const path of sample) {
    const file = diffByPath.get(path)
    const hunk: Hunk | undefined = file?.hunks[0]
    if (hunk) {
      const why = bucket.sample?.read.includes(path) ? 'a file that was read' : 'the first hunk'
      const excerpt: Excerpt = {
        lines: hunk.lines.slice(0, 12),
        range: [hunk.newStart, hunk.newStart + hunk.newLines - 1],
        cut: Math.max(0, hunk.lines.length - 12),
      }
      code.push(shown(path, why, excerpt))
    }
  }
  if (!code.length) {
    const mark = bucket.change === 'deleted' ? '-' : bucket.change === 'added' ? '+' : ' '
    const cut = Math.max(0, bucket.paths.length - 10)
    code.push({
      path: bucket.folder,
      why: `the files in this bucket${cut ? ` (first 10; ${cut} more not shown)` : ''}`,
      diff: bucket.paths
        .slice(0, 10)
        .map((path) => `${mark}${path}`)
        .join('\n'),
    })
  }
  const automation = !sitesLevel && !bucket.checks?.length && isAutomation(bucket)
  const title = automation
    ? `\`${bucket.folder}\`: ${bucket.files === 1 ? '1 file that sets' : `${bucket.files} files that set`} up CI or a bot changed, and ${bucket.files === 1 ? 'it does' : 'they do'} not run in production`
    : `\`${bucket.folder}\`: ${plural(bucket.files, bucket.kind === 'code' ? 'file' : `${bucket.kind} file`)} ${removal ? 'removed or moved' : 'changed'}, ${outcome}`
  const unit: Omit<Unit, 'id'> = {
    title,
    level: verdict.level,
    critical: verdict.critical,
    nodes: absorbed.map((node) => node.id),
    buckets: [bucket.id],
    represents: { files: bucket.files, lines: bucket.added + bucket.deleted, ...(absorbed.length ? { nodes: absorbed.length } : {}) },
    grouping: 'bucket',
    story_order: BUCKET_STOP,
    where: `${bucket.kind.charAt(0).toUpperCase()}${bucket.kind.slice(1)} files in \`${bucket.folder}\`, checked by counts and lookups.`,
    what,
    code,
    facts: lead
      ? normalizedFacts(lead)
      : {
          effect: { value: effect, evidence: bucket.why },
          proof: { value: 'not-applicable', evidence: 'decided by the bucket checks, not by a test' },
          exposure: {
            value: bucket.kind === 'migration' || bucket.kind === 'config' || bucket.kind === 'dependency' ? 'at-load' : 'everyone',
            evidence: `${bucket.kind} files take effect on their own, not through a call`,
          },
          undo: { value: 'rollback', evidence: 'reverting the deploy restores them' },
        },
    why_level: verdict.why,
    would_change: verdict.would,
    watch: verdict.level === 'safe' ? 'not assessed' : { signals: [], gaps: ['no signal was assessed for this bucket'] },
    questions: [],
    reading_minutes: MINUTES[verdict.level],
  }
  return { unit, stop: BUCKET_STOP, entry: '', sensitive: 0, path: bucket.folder, line: 0 }
}

/** Whether a file's diff changes a line that runs: one added at head or removed at base that is not blank or only a comment. A line that cannot be read counts as one that runs. */
export function changesCode(input: Pick<CurateInput, 'source'>, file: FileDiff): boolean {
  let headLoaded = false
  let head: ReturnType<typeof lineKinds> | null = null
  let baseLoaded = false
  let base: ReturnType<typeof lineKinds> | null = null
  const headKinds = () => {
    if (!headLoaded) {
      headLoaded = true
      const text = input.source?.(file.path, 'head')
      head = text == null ? null : lineKinds(file.path, text)
    }
    return head
  }
  const baseKinds = () => {
    if (!baseLoaded) {
      baseLoaded = true
      const text = input.source?.(file.oldPath ?? file.path, 'base')
      base = text == null ? null : lineKinds(file.path, text)
    }
    return base
  }
  const runs = (kinds: ReturnType<typeof lineKinds> | null, at: number) => {
    const kind = kinds?.[at - 1]
    return kind !== 'blank' && kind !== 'comment'
  }
  for (const hunk of file.hunks) {
    let [oldLine, newLine] = [hunk.oldLines === 0 ? hunk.oldStart + 1 : hunk.oldStart, hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart]
    for (const line of hunk.lines) {
      if (line[0] === '+') {
        if (runs(headKinds(), newLine)) return true
        newLine += 1
      } else if (line[0] === '-') {
        if (runs(baseKinds(), oldLine)) return true
        oldLine += 1
      } else {
        oldLine += 1
        newLine += 1
      }
    }
  }
  return false
}

/**
 * A code file the scan was given and found no definition in, though lines that run changed in it: a script with no
 * file ending, a language the search tool does not read. Nothing in it was checked, so it is a unit of its own that
 * says so (FOUNDATION section 7: a failure to report, never "nothing to review"). That it was not checked is said in
 * its words, and it is mid, for a look: not having read a file is no sign that it breaks anything.
 */
function unreadDraft(bucket: Bucket, file: FileDiff, runsInRequest: boolean): Draft {
  const path = file.path
  const changed = file.hunks.flatMap((hunk) => hunk.lines)
  const [added, removed] = [changed.filter((line) => line[0] === '+').length, changed.filter((line) => line[0] === '-').length]
  const isNew = removed === 0 && file.hunks.every((hunk) => hunk.oldLines === 0)
  const level: Level = 'mid'
  let risk = 'It changes code that was already there, where a request can run it. Nothing found says it breaks; nothing was checked either.'
  if (isNew) risk = 'It is a new file, so nothing that runs today changes because of it.'
  else if (!runsInRequest) risk = 'It does not run in a request, a job or a consumer.'
  const hunk = file.hunks[0]!
  const excerpt: Excerpt = { lines: hunk.lines.slice(0, 12), range: [hunk.newStart, hunk.newStart + Math.max(hunk.newLines, 1) - 1], cut: Math.max(0, changed.length - 12) }
  const unit: Omit<Unit, 'id'> = {
    title: `\`${path}\` ${isNew ? 'is new' : 'changed'} and was not checked: the search tool found no definition in it`,
    level,
    critical: false,
    nodes: [],
    buckets: [bucket.id],
    represents: { files: 1, lines: added + removed },
    grouping: 'bucket',
    story_order: BUCKET_STOP,
    where: `In \`${bucket.folder}\`. What calls it, and what it calls, was not looked for.`,
    what: `${plural(added, 'line')} added and ${removed} removed that this review did not read. Read the file yourself.`,
    code: [shown(path, 'the first changed lines', excerpt)],
    facts: {
      effect: { value: 'behaviour', evidence: 'lines that run changed, and none was read as part of a definition' },
      proof: { value: 'unknown', evidence: 'no definition was found to run tests against' },
      exposure: { value: 'everyone', evidence: 'no condition in front of it was looked for' },
      undo: { value: 'rollback', evidence: 'reverting the deploy restores the file' },
    },
    why_level: [risk, 'The search tool found no definition in this file, so nothing in it was checked: none of the four facts, and no test was run for it.'],
    would_change: [],
    watch: { signals: [], gaps: ['nothing in this file was assessed'] },
    questions: [],
    unverified: `the search tool found no definition in ${path}`,
    reading_minutes: MINUTES[level],
  }
  return { unit, stop: BUCKET_STOP, entry: '', sensitive: 0, path, line: 0 }
}

// ───────────────────────── Grouping ─────────────────────────

/** The sole caller of a node in the graph, or undefined when it has none or several. */
function soleCaller(context: Context, node: ReviewNode): string | undefined {
  if (node.callers && (!node.callers.complete || node.callers.total > 1)) return undefined
  const pairs = context.callersByNode.get(node.id)
  if (!pairs?.length) return undefined
  let sole: string | undefined
  for (const pair of pairs) {
    if (sole === undefined) sole = pair.from
    else if (sole !== pair.from) return undefined
  }
  return sole
}

/** Helpers by owner: same file, only caller is the owner, same level, nothing that stands alone. Chains collapse into the root. */
function helpersByOwner(nodes: ReviewNode[], context: Context): Map<string, ReviewNode[]> {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const parent = new Map<string, string>()
  /** Whether `id` is already above `from`: two definitions that call each other have no owner between them. */
  const above = (id: string, from: string): boolean => {
    for (let up = parent.get(from); up; up = parent.get(up)) if (up === id) return true
    return false
  }
  for (const node of nodes) {
    const caller = soleCaller(context, node)
    const owner = caller ? byId.get(caller) : undefined
    if (!owner || owner.id === node.id || owner.path !== node.path || node.kind !== 'function' || owner.kind !== 'function') continue
    if (standsAlone(node, bucketOfNodeIndexed(context.buckets, node)) || levelOf(owner) !== levelOf(node)) continue
    if (above(node.id, owner.id)) continue
    parent.set(node.id, owner.id)
  }
  const root = (id: string): string => {
    const up = parent.get(id)
    return up ? root(up) : id
  }
  const groups = new Map<string, ReviewNode[]>()
  for (const node of nodes) {
    const top = root(node.id)
    if (top === node.id) continue
    const list = groups.get(top)
    if (list) list.push(node)
    else groups.set(top, [node])
  }
  return groups
}

/** A node's changed lines with its own name set aside, to tell whether sites changed the same way. */
function signature(diffByPath: ReadonlyMap<string, FileDiff>, node: ReviewNode): string {
  const lines = nodeExcerptFromDiff(diffByPath.get(node.path), node, 200).lines.filter((line) => line[0] === '+' || line[0] === '-')
  if (!lines.length) return ''
  const name = short(node.symbol).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const pattern = new RegExp(`(?<![A-Za-z0-9])${name}(?![A-Za-z0-9])`, 'g')
  return lines.map((line) => line.replace(pattern, '$S')).join('\n')
}

const byPosition = (a: ReviewNode, b: ReviewNode) => a.path.localeCompare(b.path) || a.lines[0] - b.lines[0]

// ───────────────────────── curate ─────────────────────────

/**
 * Units from the map. Throws `scan failure` when lines that run changed in scanned code and no node holds any of them,
 * saying which files and, for a file the scan has no parser for, that; never "nothing to review". Comments and blank
 * lines alone are no code change. Never drops a node and never merges units to fit nine.
 */
export function curate(input: CurateInput): Units {
  const graph = markUnverified(input.graph, checkMap(input.graph, input.triage, input.scannedFiles ?? []))
  const work: CurateInput = { ...input, graph }
  const diffByPath = new Map<string, FileDiff>()
  for (const file of input.diffs) if (!diffByPath.has(file.path)) diffByPath.set(file.path, file)
  // A node the Reviewer took out is still mapped, so its file is never said to be unread, and it is in no unit.
  const mappedCode = graph.nodes.filter((node) => node.kind !== 'test')
  const code = mappedCode.filter((node) => !node.hidden)
  if (!mappedCode.length) {
    // A file with no diff to read is taken as code that runs, as a line that cannot be read is.
    const runs = (path: string) => {
      const file = diffByPath.get(path)
      return !file || (file.hunks.length > 0 && changesCode(input, file))
    }
    const scanned = input.triage.buckets.filter((bucket) => bucket.kind === 'code' && (bucket.treatment === 'scan' || bucket.treatment === 'parity'))
    const running = scanned.flatMap((bucket) => bucket.paths).filter(runs)
    const named = (paths: readonly string[]) => `${paths.slice(0, 3).map((path) => `\`${path}\``).join(', ')}${paths.length > 3 ? ` and ${paths.length - 3} more` : ''}`
    if (running.length && input.scanFailed) throw new Error(`scan failure: the scan could not run (${input.scanFailed.replace(/\.$/, '')}), so ${named(running)} could not be mapped`)
    const unparsedSet = new Set(input.unparsed ?? [])
    const unread: string[] = []
    const missed: string[] = []
    for (const path of running) {
      if (unparsedSet.has(path)) unread.push(path)
      else missed.push(path)
    }
    const reasons = [
      unread.length ? `agentic-search has no parser for ${named(unread)}, so what changed in ${unread.length === 1 ? 'it' : 'them'} could not be mapped` : '',
      missed.length ? `lines that run changed in ${named(missed)}, and the scan found no definition holding them` : '',
    ].filter(Boolean)
    if (reasons.length) throw new Error(`scan failure: ${reasons.join('; ')}`)
  }

  const pairs = callPairs(graph)
  const callersByNode = new Map<string, CallPair[]>()
  const calleesByNode = new Map<string, CallPair[]>()
  const onPathIds = new Set<string>()
  for (const pair of pairs) {
    onPathIds.add(pair.from)
    onPathIds.add(pair.to)
    const callers = callersByNode.get(pair.to)
    if (callers) callers.push(pair)
    else callersByNode.set(pair.to, [pair])
    const callees = calleesByNode.get(pair.from)
    if (callees) callees.push(pair)
    else calleesByNode.set(pair.from, [pair])
  }
  const buckets = indexBuckets(input.triage)
  const context: Context = {
    depth: depths(graph, pairs),
    byId: new Map(graph.nodes.map((node) => [node.id, node])),
    callersByNode,
    calleesByNode,
    onPathIds,
    diffByPath,
    buckets,
  }
  const drafts: Draft[] = []
  const claimed = new Set<string>()

  // Buckets that are units of their own take the nodes that sit in them at the bucket's level.
  const covered = new Set(mappedCode.map((node) => node.path))
  const codeByBucketId = new Map<string, ReviewNode[]>()
  for (const node of code) {
    const bucket = bucketOfNodeIndexed(buckets, node)
    if (!bucket) continue
    const list = codeByBucketId.get(bucket.id)
    if (list) list.push(node)
    else codeByBucketId.set(bucket.id, [node])
  }
  for (const bucket of input.triage.buckets) {
    const fallback = bucket.treatment === 'scan' && bucket.kind !== 'code' && bucket.kind !== 'test' && !bucket.paths.some((path) => covered.has(path))
    if (bucket.treatment === 'tests' || bucket.kind === 'test') continue
    if (!(bucketIsUnit(bucket) || fallback)) continue
    const inside = (codeByBucketId.get(bucket.id) ?? []).filter((node) => !standsAlone(node, bucket))
    // Identical edits are judged by the sites that were read: the unit takes their worst level and all of them.
    const sitesRead = bucket.treatment === 'sample' && bucket.kind === 'code' && inside.length > 0
    const bucketVerdict = sitesRead ? undefined : judgeBucket(bucket)
    const level = sitesRead ? worst(inside.map(levelOf)) : bucketVerdict!.level
    const absorbed = sitesRead ? inside : inside.filter((node) => levelOf(node) === level)
    for (const node of absorbed) claimed.add(node.id)
    drafts.push(bucketDraft(diffByPath, bucket, absorbed, sitesRead ? level : undefined, bucketVerdict))
  }
  // A code file with no node, and lines that run changed in it: said, never left out.
  const mapped = new Set(graph.nodes.map((node) => node.path))
  for (const path of input.scannedFiles ?? []) {
    const bucket = buckets.byPath.get(path)
    const file = diffByPath.get(path)
    if (mapped.has(path) || bucket?.kind !== 'code' || bucket.treatment !== 'scan' || !file?.hunks.length) continue
    if (changesCode(input, file)) drafts.push(unreadDraft(bucket, file, input.runsInRequest?.(path) ?? true))
  }
  const fileLevelUnits = drafts.length

  // The units the Reviewer shaped, each as it gave them: a node is in one unit only, and a bucket keeps what it took.
  const byId = new Map(code.map((node) => [node.id, node]))
  for (const group of input.layout?.groups ?? []) {
    const members = [...new Set(group)].flatMap((id) => {
      const node = byId.get(id)
      return node && !claimed.has(id) ? [node] : []
    })
    if (!members.length) continue
    drafts.push(nodeDraft(work, members, members.length === 1 ? 'single' : 'regrouped', context))
    for (const node of members) claimed.add(node.id)
  }

  // The lines of a new file that run as it loads are told once: a require and a constant of a file that did not exist
  // change nothing that loads today, and one unit for each would bury the definitions beside them.
  const newFileCache = new Map<string, boolean>()
  const isNewFile = (path: string) => {
    const cached = newFileCache.get(path)
    if (cached !== undefined) return cached
    const file = diffByPath.get(path)
    const result = Boolean(file?.hunks.length) && file!.hunks.every((hunk) => hunk.oldLines === 0 && hunk.lines.every((line) => line[0] !== '-'))
    newFileCache.set(path, result)
    return result
  }
  const setup = new Map<string, ReviewNode[]>()
  for (const node of code) {
    if (claimed.has(node.id) || node.kind !== 'general' || node.change !== 'added') continue
    if (standsAlone(node, bucketOfNodeIndexed(buckets, node)) || !isNewFile(node.path)) continue
    const list = setup.get(node.path)
    if (list) list.push(node)
    else setup.set(node.path, [node])
  }
  for (const list of setup.values()) {
    if (list.length < 2) continue
    drafts.push(nodeDraft(work, list.sort(byPosition), 'new-file-setup', context))
    for (const node of list) claimed.add(node.id)
  }

  // Helpers fold into their owner; then identical sites fold into a mechanical unit; the rest stand alone.
  const open = code.filter((node) => !claimed.has(node.id))
  const helpers = helpersByOwner(open, context)
  const helperIds = new Set<string>()
  for (const list of helpers.values()) for (const node of list) helperIds.add(node.id)
  for (const [ownerId, list] of helpers) {
    const owner = byId.get(ownerId)!
    drafts.push(nodeDraft(work, [owner, ...list.sort(byPosition)], 'definition-with-helpers', context))
    for (const node of [owner, ...list]) claimed.add(node.id)
  }
  const sites = new Map<string, ReviewNode[]>()
  for (const node of open) {
    if (claimed.has(node.id) || helperIds.has(node.id)) continue
    const bucket = bucketOfNodeIndexed(buckets, node)
    if (standsAlone(node, bucket)) continue
    const key = signature(diffByPath, node)
    if (!key) continue
    const id = `${bucket?.id ?? ''}|${levelOf(node)}|${key}`
    const list = sites.get(id)
    if (list) list.push(node)
    else sites.set(id, [node])
  }
  for (const list of sites.values()) {
    if (list.length < MECHANICAL_MIN) continue
    drafts.push(nodeDraft(work, list.sort(byPosition), 'mechanical', context))
    for (const node of list) claimed.add(node.id)
  }
  for (const node of open) {
    if (!claimed.has(node.id)) drafts.push(nodeDraft(work, [node], 'single', context))
  }

  const ranks = new Map((input.layout?.order ?? []).map((key, index) => [key, index]))
  for (const draft of drafts) {
    const rank = ranks.get(unitKey(draft.unit))
    if (rank !== undefined) draft.rank = rank
  }
  return finish(drafts, input.triage, drafts.length > fileLevelUnits)
}

/**
 * Dense stops, ordering inside a level, parts by entry point, ids, and the attention totals. The units the Reviewer
 * ordered come first in the walk, in its order; the rest follow by their place on the path.
 */
function finish(drafts: Draft[], triage: Triage, hasNodeUnits: boolean): Units {
  const ranked = drafts.filter((draft) => draft.rank !== undefined).sort((a, b) => a.rank! - b.rank!)
  ranked.forEach((draft, index) => (draft.unit.story_order = index + 1))
  const rest = drafts.filter((draft) => draft.rank === undefined)
  const stops = [...new Set(rest.map((draft) => draft.stop))].sort((a, b) => a - b)
  const stopRank = new Map(stops.map((stop, index) => [stop, index]))
  for (const draft of rest) draft.unit.story_order = ranked.length + stopRank.get(draft.stop)! + 1

  const inLevel = (a: Draft, b: Draft) =>
    RANK[b.unit.level] - RANK[a.unit.level] ||
    a.unit.story_order - b.unit.story_order ||
    b.sensitive - a.sensitive ||
    a.path.localeCompare(b.path) ||
    a.line - b.line
  const parts = drafts.length > MAX_UNITS ? splitByEntry(drafts) : new Map(drafts.map((draft) => [draft, 1]))
  const ordered = [...drafts].sort((a, b) => parts.get(a)! - parts.get(b)! || inLevel(a, b))
  const partCount = Math.max(...parts.values(), 1)

  const units: Unit[] = ordered.map((draft, index) => {
    const base = { id: `u${index + 1}`, ...draft.unit }
    return partCount > 1 ? { ...base, part: parts.get(draft)! } : base
  })
  const nodesAlone = units.filter((unit) => unit.grouping !== 'bucket')
  const absorbedByBuckets = units.filter((unit) => unit.grouping === 'bucket').reduce((sum, unit) => sum + unit.nodes.length, 0)
  const collapsed = nodesAlone.reduce((sum, unit) => sum + unit.nodes.length - 1, 0) + absorbedByBuckets
  const hasBucketUnitForConfig = triage.buckets.some(
    (bucket) =>
      bucket.treatment === 'scan' &&
      bucket.kind !== 'code' &&
      units.some((unit) => unit.grouping === 'bucket' && unit.buckets?.includes(bucket.id)),
  )
  let mapKind: Units['map'] = 'node-level'
  if (!hasNodeUnits) mapKind = 'file-level'
  else if (hasBucketUnitForConfig) mapKind = 'mixed'
  const skipped = triage.buckets.filter((bucket) => bucket.treatment === 'skip')
  return {
    schema: 'review-units/1',
    map: mapKind,
    attention: {
      units: units.length,
      reading_minutes: units.reduce((sum, unit) => sum + unit.reading_minutes, 0),
      ...(collapsed ? { nodes_collapsed: collapsed } : {}),
      ...(triage.buckets.some((bucket) => bucket.sample)
        ? { files_sampled: triage.buckets.reduce((sum, bucket) => sum + (bucket.sample?.read.length ?? 0), 0) }
        : {}),
      ...(skipped.length ? { files_skipped: skipped.reduce((sum, bucket) => sum + bucket.files, 0) } : {}),
      parts: partCount,
    },
    units,
  }
}

/** Parts by entry point: whole entry groups go into a part while it stays within nine; a group larger than nine is cut in order. Nothing is dropped. */
function splitByEntry(drafts: Draft[]): Map<Draft, number> {
  const groups = new Map<string, Draft[]>()
  for (const draft of [...drafts].sort((a, b) => a.unit.story_order - b.unit.story_order || a.path.localeCompare(b.path))) {
    const list = groups.get(draft.entry)
    if (list) list.push(draft)
    else groups.set(draft.entry, [draft])
  }
  const result = new Map<Draft, number>()
  let part = 1
  let used = 0
  for (const group of groups.values()) {
    if (used > 0 && used + group.length > MAX_UNITS) {
      part++
      used = 0
    }
    for (const draft of group) {
      if (used === MAX_UNITS) {
        part++
        used = 0
      }
      result.set(draft, part)
      used++
    }
  }
  return result
}
