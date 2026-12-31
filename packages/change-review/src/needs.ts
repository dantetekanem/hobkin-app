/**
 * The user's questions in every review (spec 058 A11): five ratings from 1 to 10 the Reviewer gives in its one answer,
 * held to what the review measured. A rating says how well a question is answered, never how risky the change is, so
 * it sets no level and no fact; and no level sets a rating, except through the caps here, each said in the score's
 * evidence when it bites.
 */
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { evaluateProofDecision, type ProofDecisionInput } from './decision.ts'
import { isDocument, isTestPath } from './triage.ts'
import { changesOnlyModels, isModelCompanion, isModelFile, modelsOf, modelCheckWords } from './tla.ts'
import { readRatings } from './model.ts'
import { NEED_CRITERIA, NEED_KINDS } from './types.ts'
import type { Answered, ChangedFile, CiPass, ModelCheck, NeedCriterion, NeedKind, NeedScore, NotRated, Proof, ReviewNeeds, ReviewNode, ScorePathItem, TestRun } from './types.ts'

/** Optional additional review artifacts passed through to `evaluateProofDecision`. */
export type DecisionContext = Partial<Omit<ProofDecisionInput, 'head' | 'facts' | 'missing'>>

/** Short fingerprint of the project monitoring lines handed to the Reviewer, or undefined when monitoring is absent. */
export function monitoringDigest(lines: readonly string[] | undefined): string | undefined {
  if (!lines?.length) return undefined
  return createHash('sha256').update(JSON.stringify(lines)).digest('hex').slice(0, 16)
}

/** A part of the review behind a measured gap: where a rule item is placed, and the places a Reviewer's item on it may name. */
export interface GapPlace {
  id: string
  symbol: string
  path: string
  lines: [number, number]
  changed_lines?: number[]
}

/** What the caps read, as the review measured it. */
export interface NeedsFacts {
  /** Changed definitions no test that ran proves, by name. */
  unproven: string[]
  /** How many changed definitions a test that ran proves. */
  proven: number
  /**
   * How many changed definitions no local test answered for while CI passed at this commit: tests ran there, which lifts
   * the coverage and proof caps, but they are still among `unproven`, so 9 and 10 stay out of reach.
   */
  ciPassed?: number
  /** Test files the change adds or edits. */
  testsChanged: number
  /** Parts that are high. */
  high: string[]
  /** Parts nothing undoes. */
  undoNone: string[]
  /** Parts that write data or take effect at load. */
  dataOrLoad: string[]
  /** The project's monitoring was handed in. */
  monitoring: boolean
  /** The change is TLA+ models and their configs, and nothing else. */
  onlyModels: boolean
  onlyTests?: boolean
  /** Reviewed conformance cases ran for a proof-only diff; no production definition changed to mutate. */
  conformance?: boolean
  /** Every changed file is documentation and nothing that runs, builds or generates names it: nothing runs differently. */
  onlyUnread: boolean
  /**
   * The files of a change of only tests, or of only models, that something else may load: a helper, a fixture or a config in a
   * test folder, code kept in a folder named like one, or an agent's prompt. With one of them, what runs may have changed.
   */
  mayRun?: string[]
  /** Models of the change whose check broke a rule at this commit. */
  brokenModels: string[]
  /** Models of the change with no check that held or broke at this commit. */
  uncheckedModels: string[]
  /** Explicit branch gaps are not regressions, even when another test proves the definition. */
  coverageGaps?: string[]
  changedProof?: number
  /**
   * The parts behind each measured gap, by node id, so each has an item on its score's path to 10 (spec 088): changed
   * definitions no test that ran proves, those no test added or changed with the change proves, and parts nothing undoes.
   * Absent only on older callers.
   */
  places?: { unproven: GapPlace[]; unprovenByChange: GapPlace[]; undoNone: GapPlace[] }
  /** Criterion-specific measured evidence. Absent only on older callers. */
  evidence?: Record<string, { criteria: NeedCriterion[]; text: string; uncertain?: boolean; highRisk?: boolean }>
  /** Parts with broken references or failing tests caused by the change. */
  broken?: string[]
  /** Test files that failed at head (locally or in CI). */
  failedTests?: string[]
  /** Changed definitions whose revert check could not run because no trusted parser was available. */
  parserUnavailable?: string[]
  /** Whether local test verification did not run for changed provable behavior. */
  testsNotRun?: boolean
  /** Per-definition snapshots for deterministic `ProofDecision` evaluation. */
  definitions?: {
    id: string
    symbol: string
    path: string
    proof: Proof
    evidence: string
    priorEvidence?: string
    testChangedWithIt: boolean
    broken?: string
    ciFailedTests?: string[]
    localFailedTests?: string[]
    testPaths?: string[]
  }[]
}

/** The longest evidence Hobkin keeps for a score. */
export const LONGEST_EVIDENCE = 400
/** Proof by a test Hobkin ran. `ci-passed` is not: tests ran in CI, and what they reach is not shown. */
const PROVEN = new Set(['lifecycle-observed', 'lifecycle', 'isolated'])
/**
 * The most coverage and proof may be when no test Hobkin ran proves a part and CI passed at this commit.
 * Strictly below the default floor of 5 so a file-level CI pass can rank reviews above 3 (nothing run) without ever
 * clearing floors or eligibility without local revert-tested proof.
 */
const CI_CAP = 4
/** A test by its own name, or its snapshot. `isTestPath` takes every file a test folder holds, and code may load some of those. */
const NAMED_TEST = /\.(test|spec)\.[cm]?[jt]sx?(\.snap)?$|_(test|spec)\.rb$|(^|\/)test_[^/]+\.py$|_test\.(py|go|exs)$|_tests?\.rs$|(^|\/)src\/(?:.+\/)?tests\.rs$|(^|\/)tests\/[^/]+\.rs$/
const PARSER_UNAVAILABLE = /parser unavailable|nothing here can check that .+ still parses|does not parse here|no parser/i
const fileOf = (path: string) => path.split('/').filter(Boolean).at(-1) ?? path

/** Prose on one line: white space made single spaces, with none at the ends. */
const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim()

/** Names as words, each on one line, and a name that is empty left out: "a", "a and b", "a, b, c and 2 more", or "a part". */
function named(names: readonly string[]): string {
  const kept = names.map(oneLine).filter(Boolean)
  const shown = kept.length > 3 ? [...kept.slice(0, 3), `${kept.length - 3} more`] : kept
  if (!shown.length) return 'a part'
  return shown.length < 2 ? shown[0]! : `${shown.slice(0, -1).join(', ')} and ${shown.at(-1)}`
}

/** Whether names that are said as `named` says them are more than one. */
const several = (names: readonly string[]) => names.map(oneLine).filter(Boolean).length > 1

/** Whether nothing that runs changed: tests, models or notes alone, with no file among them that something else may load. */
const nothingRuns = ({ onlyTests, onlyModels, onlyUnread, mayRun }: Pick<NeedsFacts, 'onlyTests' | 'onlyModels' | 'onlyUnread' | 'mayRun'>) =>
  (Boolean(onlyTests) || onlyModels || onlyUnread) && !mayRun?.length

/** What the caps read, from the review's parts as rated, the change's files, the model checks and the monitoring given. */
export function needsFacts({ nodes, files, checks, monitoring, onlyUnread = false, runs = [], passedInCi = [], proofCoverage, specs: atHead = [] }: { specs?: readonly string[]; proofCoverage?: ReviewNeeds['proofCoverage']; nodes: readonly ReviewNode[]; runs?: readonly TestRun[]; /** The test files left to CI, which ran and passed each at this commit (spec 098). */ passedInCi?: readonly CiPass[]; files: readonly ChangedFile[]; checks: readonly ModelCheck[]; monitoring: boolean; onlyUnread?: boolean }): NeedsFacts {
  const paths = files.map((file) => file.path)
  const parts = nodes.filter((node) => !node.hidden && node.kind !== 'test' && node.change !== 'none')
  const modelPaths = [...paths, ...atHead, ...checks.map((check) => check.spec)]
  const definitions = parts.filter(
    (node) =>
      (node.kind === 'function' || node.findings.some((finding) => finding.rule === 'not-mapped')) &&
      node.change !== 'removed' &&
      node.facts.effect.value !== 'text' &&
      node.facts.proof.value !== 'not-applicable' &&
      !isModelFile(node.path, modelPaths) &&
      !isModelCompanion(node.path, modelPaths) &&
      !isDocument(node.path),
  )
  const specs = modelsOf(paths.filter((path) => isModelFile(path, modelPaths)))
  const checkOf = (spec: string) => checks.find((check) => check.spec === spec)
  const onlyTests = paths.length > 0 && paths.some(isTestPath) && paths.every((path) => isTestPath(path) || isDocument(path))
  const onlyModels = changesOnlyModels(paths, modelPaths)
  // A renamed file was something else before, so that counts too, and one whose old place nobody says may have been anything.
  const touched = files.flatMap((file) => (file.status === 'renamed' ? [file.path, file.oldPath ?? ''] : [file.path]))
  const runsNothing = (path: string) =>
    onlyTests ? NAMED_TEST.test(path) || isDocument(path) : isModelFile(path, modelPaths) || isModelCompanion(path, modelPaths) || isDocument(path)
  const mayRun = onlyTests || onlyModels ? touched.filter((path) => !runsNothing(path)) : []
  const evidence: NonNullable<NeedsFacts['evidence']> = Object.create(null)
  for (const node of parts) {
    evidence[`${node.id}:proof`] = { criteria: ['coverage', 'proof'], text: `${node.symbol}: ${node.facts.proof.value}; ${node.facts.proof.evidence}` }
    evidence[`${node.id}:risk`] = { criteria: ['safety'], ...(node.level?.current === 'high' || node.facts.undo.value === 'none' ? { highRisk: true } : {}), text: `${node.symbol}: ${node.level?.current ?? 'unknown'}; ${node.level?.why.join(' ') ?? 'not rated'}` }
    evidence[`${node.id}:undo`] = { criteria: ['rollback'], text: `${node.symbol}: ${node.facts.undo.value}; ${node.facts.undo.evidence}` }
    if (node.facts.proof.value === 'unknown' || node.unverified || node.extras.unresolvedReference) evidence[`${node.id}:uncertainty`] = { criteria: ['safety'], uncertain: true, text: `${node.symbol}: impact is uncertain, not a demonstrated regression; ${node.extras.unresolvedReference ?? node.unverified ?? node.facts.proof.evidence}` }
    if (node.watch) evidence[`${node.id}:watch`] = { criteria: ['visibility'], text: JSON.stringify(node.watch) }
  }
  const anyNamedTestRan = paths.some((p) =>
    NAMED_TEST.test(p) &&
    (runs.some((r) => r.kind === 'baseline' && !r.node && r.tests.length === 1 && r.tests[0] === p && !r.not_run && (r.outcome === 'passed' || r.outcome === 'failed')) ||
      passedInCi.some((c) => c.path === p)),
  )
  for (const path of paths.filter((path) => isTestPath(path) || isModelFile(path, modelPaths))) {
    const check = checks.find((check) => check.spec === path.replace(/\.cfg$/, '.tla'))
    const baselines = runs.filter((run) => run.kind === 'baseline' && !run.node && run.tests.includes(path))
    const own = baselines.find((run) => run.tests.length === 1)
    const run = own ?? baselines.find(run => run.not_run)
    // A file left to CI was not run at head here: its pass there, at this commit, is its result, and no uncertainty.
    const inCi = baselines.length ? undefined : passedInCi.find((passed) => passed.path === path)
    const isHelper = isTestPath(path) && !NAMED_TEST.test(path) && baselines.length === 0 && !inCi
    const caseSummary = own?.cases?.length
      ? ` (cases: ${own.cases.slice(0, 12).map((c) => `${c.name}=${c.status}`).join(', ')}${own.cases.length > 12 ? `, +${own.cases.length - 12} more` : ''})`
      : ''
    const result = check ? `${modelCheckWords(check.spec, check)} Run ${check.run}`
      : run?.not_run ? `not run at head: ${run.not_run}`
      : own?.outcome ? `${own.outcome} at head${caseSummary}`
      : inCi ? `passed in CI at this commit (${inCi.job}); not run at head here`
      : isHelper ? 'test helper or fixture (not a runnable test file)'
      : baselines.length ? 'no individual file result' : 'not run at head'
    evidence[path] = { criteria: onlyTests || onlyModels ? ['coverage', 'proof', 'safety', 'rollback'] : isTestPath(path) ? ['coverage', 'proof'] : [], uncertain: !check && !inCi && !(isHelper && anyNamedTestRan) && (Boolean(own?.not_run) || (own?.outcome !== 'passed' && own?.outcome !== 'failed')), text: `${path}: ${result}; ${onlyModels ? 'model evidence, not an implementation test' : 'test changes, not branch coverage'}. Reverting restores the previous check.` }
  }
  if (proofCoverage) evidence.conformance = { criteria: ['coverage', 'proof'], text: `Native Review matched ${proofCoverage.spec} to ${proofCoverage.models.join(', ')} and observed passing real trace and negative-control cases in ${proofCoverage.tests.join(', ')}.` }
  if (monitoring && !nothingRuns({ onlyTests, onlyModels, onlyUnread, mayRun })) {
    evidence.monitoring = { criteria: ['visibility'], text: 'Use the supplied project monitoring, not CI results.' }
  }
  if (onlyUnread) evidence.unread = { criteria: ['coverage', 'proof', 'safety', 'rollback'], text: `No runtime, build or generator consumer found for ${paths.join(', ')}.` }
  const placeOf = ({ id, symbol, path, lines, changed_lines }: ReviewNode): GapPlace => ({ id, symbol, path, lines, changed_lines })
  const byChange = definitions.filter((node) => !(PROVEN.has(node.facts.proof.value) && node.extras.testChangedWithIt))
  const broken = parts.flatMap((node) => {
    const why = node.extras.broken ?? node.findings.find((finding) => finding.rule === 'breaks-test' || finding.rule === 'dangling-reference')?.text
    return why ? [why] : []
  })
  const failedTests = [
    ...new Set([
      ...runs.flatMap((run) => (run.kind === 'baseline' && !run.node && (run.outcome === 'failed' || run.failed.length > 0) ? (run.failed.length ? run.failed : run.tests) : [])),
      ...parts.flatMap((node) => (node.tests ?? []).filter((test) => test.at_head === 'failed' || test.ci?.outcome === 'failed').map((test) => test.path)),
    ]),
  ]
  const parserUnavailable = definitions
    .filter((node) => PARSER_UNAVAILABLE.test(node.facts.proof.evidence) || (node.extras.priorProof !== undefined && PARSER_UNAVAILABLE.test(node.extras.priorProof.evidence)))
    .map((node) => node.symbol)
  const baselineNotRun = runs.some((run) => run.kind === 'baseline' && !run.node && (Boolean(run.not_run) || ['not-run', 'setup-failed', 'skipped', 'inconclusive'].includes(run.outcome ?? '')))
  const testsNotRun = definitions.length > 0 && (baselineNotRun || definitions.some((node) => node.facts.proof.value === 'unknown' || node.facts.proof.value === 'ci-passed' || node.facts.proof.evidence.startsWith('tests were not run: ')))
  const definitionSnapshots = definitions.map((node) => {
    const brokenWhy = node.extras.broken ?? node.findings.find((finding) => finding.rule === 'breaks-test' || finding.rule === 'dangling-reference')?.text
    const ciFailedTests = (node.tests ?? []).filter((test) => test.ci?.outcome === 'failed').map((test) => test.path)
    const localFailedTests = (node.tests ?? []).filter((test) => test.at_head === 'failed').map((test) => test.path)
    const testPaths = [...new Set((node.tests ?? []).filter((test) => test.ci || test.at_head).map((test) => test.path))]
    return {
      id: node.id,
      symbol: node.symbol,
      path: node.path,
      proof: node.facts.proof.value,
      evidence: node.facts.proof.evidence,
      ...(node.extras.priorProof ? { priorEvidence: node.extras.priorProof.evidence } : {}),
      testChangedWithIt: Boolean(node.extras.testChangedWithIt),
      ...(brokenWhy ? { broken: brokenWhy } : {}),
      ...(ciFailedTests.length ? { ciFailedTests } : {}),
      ...(localFailedTests.length ? { localFailedTests } : {}),
      ...(testPaths.length ? { testPaths } : {}),
    }
  })
  return {
    evidence,
    places: {
      unproven: definitions.filter((node) => !PROVEN.has(node.facts.proof.value)).map(placeOf),
      // With no definition changed, the parts that changed are what a test added with the change would prove.
      unprovenByChange: (definitions.length ? byChange : parts).map(placeOf),
      undoNone: parts.filter((node) => node.facts.undo.value === 'none').map(placeOf),
    },
    coverageGaps: parts.flatMap((node) => node.findings.filter((finding) => finding.rule === 'coverage-gap').map((finding) => `${node.symbol}: ${finding.text}`)),
    changedProof: definitions.filter((node) => PROVEN.has(node.facts.proof.value) && node.extras.testChangedWithIt).length,
    unproven: definitions.filter((node) => !PROVEN.has(node.facts.proof.value)).map((node) => node.symbol),
    proven: definitions.filter((node) => PROVEN.has(node.facts.proof.value)).length,
    ciPassed: definitions.filter((node) => node.facts.proof.value === 'ci-passed').length,
    testsChanged: files.filter((file) => isTestPath(file.path) && file.status !== 'deleted').length,
    high: parts.filter((node) => node.level?.current === 'high').map((node) => node.symbol),
    undoNone: parts.filter((node) => node.facts.undo.value === 'none').map((node) => node.symbol),
    dataOrLoad: parts.filter((node) => ['data', 'load'].includes(node.facts.effect.value) || node.facts.exposure.value === 'at-load').map((node) => node.symbol),
    monitoring,
    onlyModels,
    ...(proofCoverage ? { conformance: true } : {}),
    onlyTests,
    onlyUnread,
    ...(mayRun.length ? { mayRun } : {}),
    brokenModels: specs.filter((spec) => checkOf(spec)?.result === 'violated').map(fileOf),
    uncheckedModels: specs.filter((spec) => !['holds', 'violated'].includes(checkOf(spec)?.result ?? '')).map(fileOf),
    ...(broken.length ? { broken } : {}),
    ...(failedTests.length ? { failedTests } : {}),
    ...(parserUnavailable.length ? { parserUnavailable } : {}),
    testsNotRun,
    definitions: definitionSnapshots,
  }
}

/** The most each score may be, by the facts, with why: the lowest cap that applies. */
function capsOf(facts: NeedsFacts): Partial<Record<NeedCriterion, { most: number; why: string }>> {
  const caps: Partial<Record<NeedCriterion, { most: number; why: string }>> = {}
  // Tests that passed in CI at this commit ran, so coverage moves from 3 to 4 (still strictly below the default floor of 5): Hobkin ran none of them.
  const ci = (facts.ciPassed ?? 0) > 0
  // A change of only TLA+ models is proven by its model check, not by tests: the test caps do not apply to it.
  if (!facts.conformance && !facts.onlyModels && facts.proven === 0 && facts.unproven.length) {
    caps.coverage = ci
      ? { most: CI_CAP, why: `tests passed in CI at this commit, but no test Hobkin ran proves a changed definition (${named(facts.unproven)})` }
      : { most: 3, why: `no test that ran proves a changed definition (${named(facts.unproven)})` }
  }
  if (facts.brokenModels.length) caps.proof = { most: 3, why: `the model check of ${named(facts.brokenModels)} breaks a rule at this commit` }
  else if (facts.onlyModels && facts.uncheckedModels.length) caps.proof = { most: 4, why: `the model check of ${named(facts.uncheckedModels)} was not run at this commit` }
  else if (!facts.conformance && !facts.onlyModels && !facts.onlyUnread && facts.testsChanged === 0) caps.proof = { most: ci ? CI_CAP : 4, why: 'no test was added or changed with the change' }
  else if (!facts.conformance && !facts.onlyModels && !facts.onlyTests && !facts.onlyUnread && facts.changedProof === 0) {
    caps.proof = ci
      ? { most: CI_CAP, why: 'tests passed in CI at this commit, but no added or changed test Hobkin ran was measured proving a changed definition' }
      : { most: 4, why: 'no added or changed test was measured proving a changed definition' }
  }
  if (facts.high.length) caps.safety = { most: 5, why: `${named(facts.high)} ${several(facts.high) ? 'are' : 'is'} rated high` }
  if (facts.undoNone.length) caps.rollback = { most: 4, why: `nothing undoes ${named(facts.undoNone)}` }
  // Where nothing that runs changed, or no monitoring is known, visibility is set by rule (`visibilityByRule`). Else whether the monitoring
  // covers a part that writes data or runs at load is the Reviewer's to judge: the prompt asks for 4 or less where it does not.
  return caps
}

/** Refuse unsupported numbers, rather than inventing a replacement for a false premise. */
function unsupportedScore(criterion: NeedCriterion, score: NeedScore, facts: NeedsFacts): string | null {
  if (!facts.evidence || (criterion === 'visibility' && visibilityByRule(facts))) return null
  const cited = (score.facts ?? []).map((id) => Object.hasOwn(facts.evidence!, id) ? facts.evidence![id] : undefined)
  if (!cited.length || cited.some((fact) => !fact?.criteria.includes(criterion))) return 'cite measured rating_evidence for this criterion; CI or an unaccepted finding is not proof'
  if (criterion === 'safety' && score.score <= 5 && !cited.some((fact) => fact?.highRisk || fact?.uncertain)) return 'a safety score of 5 or less needs an established break, irreversible effect, or explicitly cited uncertainty; not an invented failure'
  if (criterion === 'coverage' && score.score >= 9 && (facts.unproven.length || facts.coverageGaps?.length)) return `near-complete ${criterion} conflicts with unproven parts or branch gaps: ${named([...facts.unproven, ...(facts.coverageGaps ?? [])])}`
  return null
}

/** A score held to its cap, the cap said at the end of its evidence, within the length Hobkin keeps. */
function heldTo(kept: NeedScore, cap: { most: number; why: string } | undefined): NeedScore {
  if (!cap || kept.score <= cap.most) return kept
  // The cap's words join the evidence as prose: one line, single spaces, within the length Hobkin keeps.
  const why = oneLine(cap.why)
  const said = ` Capped at ${cap.most}: ${why}.`
  const room = LONGEST_EVIDENCE - said.length
  const own = oneLine(kept.evidence)
  const evidence = own.length <= room ? own : `${own.slice(0, Math.max(0, room - 1)).trimEnd()}…`
  return { ...kept, score: cap.most, evidence: `${evidence}${said}`.slice(0, LONGEST_EVIDENCE), capped: { from: kept.score, why } }
}

/** The rating visibility gets when no monitoring is known: a stated rule, never the Reviewer's guess (spec 063). */
export const VISIBILITY_BY_RULE: NeedScore = { score: 3, evidence: 'no monitoring is known for this project, so a regression would not show', byRule: true }
/** The rating visibility gets when nothing that runs changed, whatever is known of the monitoring (spec 106). */
const NOTHING_TO_SHOW: NeedScore = { score: 10, evidence: 'nothing that runs changed, so there is no regression to show', byRule: true }

/** Visibility where a rule sets it, so the Reviewer is neither asked for it nor listened to. None where the Reviewer rates it. */
const visibilityByRule = (facts: NeedsFacts): NeedScore | undefined =>
  nothingRuns(facts) ? NOTHING_TO_SHOW : facts.monitoring ? undefined : VISIBILITY_BY_RULE

/** The most items a score's path to 10 has. */
export const MOST_ITEMS = 5
/** The longest `do` and `why` of an item. */
const ITEM_LINE = 200
const clipped = (text: string) => (text.length <= ITEM_LINE ? text : `${text.slice(0, ITEM_LINE - 1).trimEnd()}…`)

/** A gap the review measured on one question: the cap it holds the score to, the parts behind it, and what closes it. */
interface Gap {
  cap: { most: number; why: string }
  places: readonly GapPlace[]
  effort: ScorePathItem['effort']
  words: (names: readonly string[]) => { do: string; why: string }
}

const PROJECT: GapPlace = { id: 'project', symbol: 'the project', path: '', lines: [0, 0] }

/**
 * The gaps Hobkin's rule writes items for, whatever the Reviewer said (spec 088): each changed definition no test
 * proves (coverage), no test added or changed with the change (proof), each part nothing undoes (rollback), and no
 * monitoring known (visibility, a project item). Coverage with unproven definitions is held below 9 even with no cap
 * (`unsupportedScore`), so that is the cap its items lift then.
 */
function gapsOf(facts: NeedsFacts, caps: ReturnType<typeof capsOf>): Partial<Record<NeedCriterion, Gap>> {
  const places = facts.places
  const gaps: Partial<Record<NeedCriterion, Gap>> = {}
  const unproven = places?.unproven ?? []
  const coverageCap = caps.coverage ?? (unproven.length ? { most: 8, why: `no test that ran proves ${named(unproven.map(({ symbol }) => symbol))}` } : undefined)
  if (coverageCap && unproven.length) {
    gaps.coverage = {
      cap: coverageCap,
      places: unproven,
      effort: 'small',
      words: (names) => ({ do: clipped(`Add ${several(names) ? 'tests that run' : 'a test that runs'} ${named(names)} and fail${several(names) ? '' : 's'} without this change.`), why: clipped(`No test that ran proves ${named(names)}.`) }),
    }
  }
  const testGap = !facts.conformance && !facts.onlyModels && !facts.onlyUnread && !facts.brokenModels.length && (facts.testsChanged === 0 || (!facts.onlyTests && facts.changedProof === 0))
  if (caps.proof && testGap && places?.unprovenByChange.length) {
    gaps.proof = {
      cap: caps.proof,
      places: places.unprovenByChange,
      effort: 'small',
      words: (names) => ({ do: clipped(`Add or change a test with this change that shows ${named(names)} working.`), why: clipped(`No test added or changed with the change proves ${named(names)}.`) }),
    }
  }
  if (caps.rollback && places?.undoNone.length) {
    gaps.rollback = {
      cap: caps.rollback,
      places: places.undoNone,
      effort: 'medium',
      words: (names) => ({ do: clipped(`Give ${named(names)} a way back: a reverse migration, a flag or a step that undoes ${several(names) ? 'them' : 'it'}.`), why: clipped(`Nothing undoes ${named(names)}, so a bad deploy cannot be rolled back.`) }),
    }
  }
  if (!facts.monitoring && !nothingRuns(facts)) {
    gaps.visibility = {
      cap: { most: VISIBILITY_BY_RULE.score, why: VISIBILITY_BY_RULE.evidence },
      places: [PROJECT],
      effort: 'medium',
      words: () => ({ do: "Hand Hobkin the project's monitoring: where its errors, metrics and alerts are kept.", why: 'No monitoring is known, so a regression here would not show.' }),
    }
  }
  return gaps
}

/** Whether an item's place is the part: its node id, or one of its lines at head. */
function isAt(at: string, place: GapPlace): boolean {
  if (at === place.id) return true
  const colon = at.lastIndexOf(':')
  if (colon < 0 || at.slice(0, colon) !== place.path) return false
  const line = Number(at.slice(colon + 1))
  return Number.isInteger(line) && ((place.changed_lines ?? []).includes(line) || (line >= place.lines[0] && line <= place.lines[1]))
}

const gainOf = (items: readonly ScorePathItem[]) => items.reduce((total, { gain }) => total + gain, 0)
const largestFirst = (a: ScorePathItem, b: ScorePathItem) => b.gain - a.gain

/**
 * A score's path to 10 (spec 088): the rule's items for the gap measured on its question first, each part's even share
 * of the points the cap holds back, and past five the rest as one item that names them; a Reviewer's or a lane's item
 * on the same part takes the rule item's place. The model's other items fill what the score lost beyond, largest gain
 * first, at most five in all. A score of 10 has none. Items that explain less than it lost say how many points.
 */
function pathOf(score: NeedScore, gap?: Gap): NeedScore {
  const { items: given = [], explains: _was, ...rest } = score
  const lost = 10 - score.score
  if (lost <= 0) return rest
  const offered = [...given].sort(largestFirst)
  const used = new Set<ScorePathItem>()
  const ruled: ScorePathItem[] = []
  const held = gap ? Math.min(lost, (score.capped?.from ?? 10) - gap.cap.most) : 0
  if (gap && held >= 1 && gap.places.length) {
    const lifts = { most: gap.cap.most, why: oneLine(gap.cap.why) }
    const ownOf = (place: GapPlace) => offered.find((item) => !used.has(item) && isAt(item.at, place))
    // Parts the model wrote an item for come first, so each keeps an item of its own rather than going into the rest.
    const places = [...gap.places].sort((a, b) => Number(Boolean(ownOf(b))) - Number(Boolean(ownOf(a))))
    const shares = places.map((_, index) => Math.floor(held / places.length) + (index < held % places.length ? 1 : 0))
    const slots = Math.min(places.length, MOST_ITEMS, held)
    for (let slot = 0; slot < slots; slot += 1) {
      const last = slot === slots - 1 && places.length > slots
      const gain = last ? shares.slice(slot).reduce((total, share) => total + share, 0) : shares[slot]!
      const own = last ? undefined : ownOf(places[slot]!)
      if (own) used.add(own)
      ruled.push(own ? { ...own, gain, lifts } : { at: places[slot]!.id, ...gap.words(places.slice(slot, last ? undefined : slot + 1).map(({ symbol }) => symbol)), gain, effort: gap.effort, by: 'rule', lifts })
    }
  }
  let room = lost - gainOf(ruled)
  const others = offered.filter((item) => {
    if (used.has(item) || item.gain > room) return false
    room -= item.gain
    return true
  })
  const items = [...ruled, ...others.slice(0, MOST_ITEMS - ruled.length)].sort(largestFirst)
  const points = gainOf(items)
  return { ...rest, ...(items.length ? { items } : {}), ...(items.length && points < lost ? { explains: { points, of: lost } } : {}) }
}

/** How many narrow calls a review makes for ratings still missing, when the host passes no number. */
export const DEFAULT_RATING_TRIES = 3

/**
 * The Reviewer's answers to the user's questions, held to what the review measured, at the review's commit. With no
 * monitoring known a visibility score the Reviewer gave is a guess: it is not kept, and `problems` says so. Visibility
 * is then 3 by rule and says so, which keeps the general rate. Where nothing that runs changed it is 10 by rule, for the
 * question does not apply. Every other rating is the Reviewer's, never invented.
 */
export function capNeeds(answered: Answered, facts: NeedsFacts, head: string, problems: string[] = [], decisionContext?: DecisionContext): ReviewNeeds {
  const caps = capsOf(facts)
  const ruled = visibilityByRule(facts)
  const given = Object.entries(answered.scores).filter(([criterion, score]) => {
    if (criterion === 'visibility' && ruled) {
      const where = nothingRuns(facts) ? 'where nothing that runs changed' : 'with no monitoring known'
      problems.push(`needs.scores.visibility: a visibility rating was given ${where}, and was not kept`)
      return false
    }
    const reason = unsupportedScore(criterion as NeedCriterion, score!, facts)
    if (!reason) return true
    problems.push(`needs.scores.${criterion}: ${reason}; dropped`)
    return false
  })
  const gaps = gapsOf(facts, caps)
  const held = given.map(([criterion, kept]) => [criterion, pathOf(heldTo(kept!, caps[criterion as NeedCriterion]), gaps[criterion as NeedCriterion])] as const)
  const byRule = ruled ? ([['visibility', pathOf(ruled, gaps.visibility)]] as const) : []
  const scores = Object.fromEntries(NEED_CRITERIA.flatMap((criterion) => [...held, ...byRule].filter(([name]) => name === criterion)))
  const decision = evaluateProofDecision({ head, facts, ...(answered.missing ? { missing: answered.missing } : {}), ...decisionContext })
  return { ...answered, scores, head, by: 'change-review', monitoring: facts.monitoring ? 'given' : 'unknown', decision }
}

/**
 * What the Reviewer and the lanes wrote would raise a score, without what Hobkin's rule made of it. The rule's own items go, since they are written
 * anew, and one that took the place of a gap the review measured is worth its share of what the score itself lost again.
 */
function writtenItems({ items = [], score, capped }: NeedScore): ScorePathItem[] {
  const written = items.filter(({ by }) => by !== 'rule')
  const tookOver = written.filter(({ lifts }) => lifts)
  const left = 10 - (capped?.from ?? score) - gainOf(written.filter(({ lifts }) => !lifts))
  return written.map(({ lifts, ...item }) => (lifts ? { ...item, gain: Math.max(1, Math.floor(left / tookOver.length)) } : item))
}

/** An already-accepted score as it was before any cap, so it can be capped anew after its CI checks came in or were revoked. */
function unwrapScore(kept: NeedScore): NeedScore {
  const { capped, items: _items, explains: _explains, byRule: _byRule, ...bare } = kept
  const items = writtenItems(kept)
  const rest = items.length ? { ...bare, items } : bare
  if (!capped) return rest
  const suffix = ` Capped at ${kept.score}: ${oneLine(capped.why)}.`
  const evidence = rest.evidence.endsWith(suffix) ? rest.evidence.slice(0, -suffix.length).trimEnd() : rest.evidence.replace(/\s+Capped at \d+: .*\.$/, '').trimEnd()
  return { ...rest, score: capped.from, evidence: evidence || rest.evidence }
}

/**
 * Re-applies measured caps, paths to 10, and deterministic `ProofDecision` onto an existing saved `ReviewNeeds`
 * without calling a model (for example, after hosted CI checks settle or revoke `ci-passed`).
 */
export function reapplyNeedsCaps(existing: ReviewNeeds, seen: NeedsFacts, decisionContext?: DecisionContext): ReviewNeeds {
  // The commit is the same, so what the review found of its files still holds, though the caller does not search again for who reads them.
  const ranNothing = existing.scores.visibility?.byRule && existing.scores.visibility.score === NOTHING_TO_SHOW.score
  const facts = ranNothing && !seen.onlyTests && !seen.onlyModels ? { ...seen, onlyUnread: true } : seen
  const caps = capsOf(facts)
  const gaps = gapsOf(facts, caps)
  const scores: Partial<Record<NeedCriterion, NeedScore>> = {}
  for (const criterion of NEED_CRITERIA) {
    const kept = existing.scores[criterion]
    const ruled = criterion !== 'visibility' ? undefined : ranNothing ? kept : visibilityByRule(facts)
    if (ruled) {
      scores[criterion] = pathOf(ruled, gaps[criterion])
      continue
    }
    if (!kept) continue
    const raw = unwrapScore(kept)
    const cap = caps[criterion] ?? (criterion === 'coverage' && raw.score >= 9 && (facts.unproven.length || facts.coverageGaps?.length) ? { most: 8, why: `unproven parts or branch gaps remain: ${named([...facts.unproven, ...(facts.coverageGaps ?? [])])}` } : undefined)
    scores[criterion] = pathOf(heldTo(raw, cap), gaps[criterion])
  }
  const decision = evaluateProofDecision({ head: existing.head, facts, ...(existing.missing ? { missing: existing.missing } : {}), ...decisionContext })
  const keepCoverage = existing.proofCoverage && decision.eligibility === 'eligible' && !existing.missing
  return {
    kind: existing.kind,
    ...(existing.missing ? { missing: existing.missing } : {}),
    scores,
    head: existing.head,
    by: 'change-review',
    monitoring: facts.monitoring ? 'given' : 'unknown',
    ...(keepCoverage ? { proofCoverage: existing.proofCoverage } : {}),
    decision,
  }
}

/** The ratings a review needs from the Reviewer: all five, or four where visibility is set by rule. */
const requiredOf = (facts: NeedsFacts): NeedCriterion[] => NEED_CRITERIA.filter((criterion) => criterion !== 'visibility' || !visibilityByRule(facts))

const MOST_OF_REVIEW = 30_000
/** How the Reviewer writes a score's path to 10 (spec 088), read only by this code, so `review.md` stays as it was. */
const TO_TEN = () => readFileSync(new URL('../prompts/to-ten.md', import.meta.url), 'utf8')
/** How `review.md` has the Reviewer rate visibility. What a project watches is read many ways, and a narrow call has none of `review.md`. */
const VISIBILITY = () =>
  readFileSync(new URL('../prompts/review.md', import.meta.url), 'utf8').split('\n').filter((line) => line.startsWith('- `visibility`'))

/** What the narrow call is told, and what it asks for: only the ratings that are missing. */
function ratingsRequest({ held, missing, paths, kind, review, monitoring, attempt, of, facts, locations }: { facts: NeedsFacts; held: Answered['scores']; missing: readonly ('kind' | NeedCriterion)[]; paths: readonly NeedCriterion[]; kind?: NeedKind; review: string; monitoring?: readonly string[]; attempt: number; of: number; locations?: ReadonlySet<string> }) {
  const examplePlace = locations?.size ? 'n1' : 'project'
  const system = [
    "You are the Reviewer of a change. Your earlier answer left some of the user's ratings out or malformed, or gave a score under 10 with no path to 10. Give only the ratings named in `missing`, each from 1 to 10, as the user reads them: a whole number and one line of evidence that names what it rests on.",
    'For each name in `paths`, give the score and evidence you gave in `given` again, with its `items`: what would make it 10. The number you gave first is kept.',
    'Never give a rating that is not in `missing` or `paths`. Answer with one JSON object: {"needs":{"kind":"<one of ' + NEED_KINDS.join(', ') + '>","scores":{"<name>":{"score":7,"evidence":"one line","facts":["rating_evidence key"],"items":[{"at":"' + examplePlace + '","do":"one line","why":"one line","gain":2,"effort":"small"}]}}}}. The kind is needed only when `missing` names it.',
    ...(facts.evidence ? ['For each score in `missing`, cite `rating_evidence` keys whose `criteria` include that score.'] : []),
    ...(missing.includes('visibility') || paths.includes('visibility') ? VISIBILITY() : []),
    TO_TEN(),
    ...(!locations?.size ? ['There are no mapped item locations. Only `at: "project"` is accepted. Use it for genuine project-level items; never invent a location or item.'] : []),
  ].join('\n')
  const data = { rating_evidence: facts.evidence, measured: { unproven: facts.unproven, coverage_gaps: facts.coverageGaps, high: facts.high, changed_proof: facts.changedProof, undo_none: facts.undoNone }, ask: 'missing-ratings', try: attempt, of, kind: kind ?? null, missing, paths, given: held, monitoring: monitoring?.length ? monitoring : 'unknown', review: review.slice(0, MOST_OF_REVIEW) }
  return { attempt, of, system, prompt: `Ratings still missing\n${JSON.stringify(data)}` }
}

/** The names of what is missing as words: "coverage", "coverage and proof", "the kind, coverage and proof". */
const lacking = (names: readonly ('kind' | NeedCriterion)[]) => {
  const words = names.map((name) => (name === 'kind' ? 'the kind' : name))
  return words.length < 2 ? words[0]! : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`
}

/** One call to the Reviewer for ratings: its text, nothing when it gave none, or why it could not be asked. */
export type AskRatings = (call: { attempt: number; of: number; system: string; prompt: string }) => Promise<{ text: string | null } | { failed: string }>

/**
 * The five ratings of a review, always (spec 063). What the Reviewer's answer lacks, a missing score or one that did
 * not hold, is asked again if it can be supported, in a narrow call at most `tries` times and never once more than
 * needed. A score the Reviewer gave is never replaced. After the last try what is missing stays
 * missing and `notRated` says how many tries and why: never a guessed number. Only visibility is set by rule, with no
 * monitoring known or where nothing that runs changed, and says so.
 */
export async function rateNeeds(input: {
  answered?: Answered
  facts: NeedsFacts
  head: string
  /** The finished review's story: what the narrow call is told the review found. */
  review: string
  monitoring?: readonly string[]
  tries: number
  /** Absent: there is no model to ask. */
  ask?: AskRatings
  problems?: string[]
  /** The places an item may be at: the review's node ids and their changed lines at head (`placesIn`). */
  locations?: ReadonlySet<string>
  /** Additional artifacts for evaluating `ProofDecision`. */
  decisionContext?: DecisionContext
}): Promise<{ needs?: ReviewNeeds; notRated?: NotRated }> {
  const { facts, head, review, monitoring, ask, locations } = input
  const problems = input.problems ?? []
  const allowed = Math.max(0, Math.floor(Number.isFinite(input.tries) ? input.tries : DEFAULT_RATING_TRIES))
  const required = requiredOf(facts)
  let kind = input.answered?.kind
  const validScores = (given: Answered['scores']) => Object.fromEntries(Object.entries(given).filter(([criterion, score]) => {
    const reason = unsupportedScore(criterion as NeedCriterion, score!, facts)
    if (reason) problems.push(`needs.scores.${criterion}: ${reason}; dropped`)
    return !reason
  })) as Answered['scores']
  const scores: Answered['scores'] = validScores(input.answered?.scores ?? {})
  const missingNow = (): ('kind' | NeedCriterion)[] => [...(kind ? [] : (['kind'] as const)), ...required.filter((criterion) => !scores[criterion])]
  // With an explicit evidence catalog, unsupportedScore rejects every score without a compatible own key.
  // Its absence is the legacy case, not evidence that a rating is impossible. Item locations don't constrain scores.
  const evidence = facts.evidence
  const supported = evidence && new Set(Object.getOwnPropertyNames(evidence).flatMap((key) => evidence[key]?.criteria ?? []))
  const canAsk = (name: 'kind' | NeedCriterion) => !supported || name === 'kind' || supported.has(name)
  const askableMissing = () => missingNow().filter(canAsk)
  // A score under 10 whose path is still empty once the rule's items for its measured gap are in: asked for its items (spec 088).
  const caps = capsOf(facts)
  const gaps = gapsOf(facts, caps)
  const pathless = (): NeedCriterion[] => required.filter((criterion) => {
    const given = scores[criterion]
    if (!given) return false
    const path = pathOf(heldTo(given, caps[criterion]), gaps[criterion])
    return path.score < 10 && !path.items?.length
  })
  let reason = input.answered ? 'the answer lacked ratings' : 'the answer had no ratings'
  let tried = 0
  while (ask && tried < allowed) {
    const missing = askableMissing()
    const paths = pathless()
    if (!missing.length && !paths.length) break
    tried += 1
    const call = ratingsRequest({ facts, held: scores, missing, paths, ...(kind ? { kind } : {}), review, ...(monitoring ? { monitoring } : {}), ...(locations ? { locations } : {}), attempt: tried, of: allowed })
    const answer = await ask(call)
    if ('failed' in answer) {
      reason = `the Reviewer could not be asked (${answer.failed})`
      problems.push(`The ratings were asked for again (try ${tried} of ${allowed}) and the Reviewer could not be asked: ${answer.failed}.`)
      continue
    }
    if (answer.text == null) {
      reason = 'the Reviewer gave no answer'
      continue
    }
    const read = readRatings(answer.text, [...missing.filter((name): name is NeedCriterion => name !== 'kind'), ...paths], missing.includes('kind'), locations)
    // An item whose place is not in the review is dropped and said in the problems, as in the first answer.
    problems.push(...read.why.filter((line) => /^\w+\.items\[\d+\]: /.test(line)).map((line) => `needs.scores.${line}; dropped`))
    if (read.kind && !kind) kind = read.kind
    // A path keeps the number given first: its items are taken within what that number lost, largest gain first.
    for (const criterion of paths) {
      const kept = scores[criterion]!
      let room = 10 - kept.score
      const items = (read.scores[criterion]?.items ?? []).filter((item) => {
        if (item.gain > room) return false
        room -= item.gain
        return true
      })
      if (items.length) scores[criterion] = { ...kept, items }
    }
    const valid = validScores(Object.fromEntries(Object.entries(read.scores).filter(([criterion]) => !paths.includes(criterion as NeedCriterion))))
    for (const criterion of required) if (valid[criterion] && !scores[criterion]) scores[criterion] = valid[criterion]
    const left = askableMissing()
    if (left.length) {
      reason = read.why.find((line) => left.some((name) => line.startsWith(`${name}:`))) ?? read.why[0] ?? 'the answer lacked ratings'
      problems.push(`Ratings asked for again (try ${tried} of ${allowed}): ${reason}.`)
    }
  }
  if (ask && tried) for (const criterion of pathless()) problems.push(`needs.scores.${criterion}: a score under 10 with no path to 10 after ${tried} ${tried === 1 ? 'try' : 'tries'}`)
  const missing = missingNow()
  const needs = kind ? capNeeds({ kind, ...(input.answered?.missing ? { missing: input.answered.missing } : {}), scores }, facts, head, problems, input.decisionContext) : undefined
  if (!missing.length) return { needs }
  const askable = missing.filter(canAsk)
  const unsupported = missing.filter((name) => !canAsk(name))
  const whyAsked = !askable.length ? '' : !ask
    ? `there is no model to ask: the answer lacked ${lacking(askable)}`
    : tried === 0
      ? `no tries were allowed: the answer lacked ${lacking(askable)}`
      : `after ${tried} ${tried === 1 ? 'try' : 'tries'} the answer still lacked ${lacking(askable)}: ${reason}`
  const whyUnasked = unsupported.length ? `no measured rating evidence supports ${lacking(unsupported)}` : ''
  const why = [whyAsked, whyUnasked].filter(Boolean).join('; ')
  return { ...(needs ? { needs } : {}), notRated: { tries: tried, missing, why } }
}

/**
 * Visibility alone, for a finished review made while nothing was known of its project's monitoring, now that something is
 * (spec 106): the narrow call, told what the review found, at most `tries` times. `facts` are the review's with the monitoring
 * handed in. Where nothing that runs changed the rule answers and nobody is asked. Null when no answer held.
 */
export async function rateVisibility({
  kind,
  facts,
  ...call
}: { kind: NeedKind; facts: NeedsFacts; monitoring: readonly string[] } & Pick<
  Parameters<typeof rateNeeds>[0],
  'head' | 'review' | 'tries' | 'ask' | 'problems' | 'locations'
>): Promise<NeedScore | null> {
  // Only what has measured evidence is ever asked for, so with that of visibility alone no other rating is.
  const evidence = Object.fromEntries(Object.entries(facts.evidence ?? {}).filter(([, { criteria }]) => criteria.includes('visibility')))
  const { needs } = await rateNeeds({ ...call, answered: { kind, scores: {} }, facts: { ...facts, evidence } })
  return needs?.scores.visibility ?? null
}
