/**
 * A whole change review, end to end (skills/change-review): triage, the map by search, proof by the repository's own
 * tests and by the TLA+ model checks Hobkin ran at the head, the floor, the units, one model call that reviews and
 * reorganizes the map, the story and one blind check. Every step is tracked in
 * progress.json, and everything a step decides is written beside it, so the story never says what the files do not.
 *
 * The checkout at `cwd` must hold the change at `head`, clean: proof changes a definition, runs its tests and puts it
 * back. Without a model, or with one that fails, the review still finishes: levels stay at their floors and the story
 * is written from facts. A review its signal stops ends with an error, never with a result that looks finished.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { CHANGED_CODE_LIMIT, deployAnswer, type DeployAnswer } from './answer.ts'
import { blindActions, runBlindCheck } from './blind.ts'
import { changedCode } from './changed-code.ts'
import { independentRequest, reviewSuggestions } from './suggestions.ts'
import { DEFAULT_CONFIG, entryKindOf, isEntryPath, isLifecycleTestPath, isNotRequestPath, rx, type ReviewConfig } from './config.ts'
import { changesCode, curate, type Layout, NOT_MAPPED, standsAloneIn } from './curate.ts'
import { evaluateProofDecision, type ProofDecision } from './decision.ts'
import { type EntriesOutcome, type EntriesSearch, type EntryAbove, searchEntriesAbove } from './entries.ts'
import { type EntryTestSearch, type EntryTestsOutcome, searchEntryTests } from './entrytests.ts'
import { deriveFacts, goneAtHead, guardsPutOn, type CallerSite } from './facts.ts'
import { gitRepo } from './git.ts'
import { heldBases } from './held-bases.ts'
import { applyCiPassed, ciPassedAtHead, passedAtHead } from './hosted-checks.ts'
import { type ContextEntry, placesIn, readReviewAnswer, reviewRequest } from './model.ts'
import { applyModelChecks, checkMissingModels } from './model-checks.ts'
import { verifyProofCoverage } from './proof-coverage.ts'
import { changesOnlyUnread } from './unread.ts'
import { DEFAULT_RATING_TRIES, monitoringDigest, needsFacts, rateNeeds, type AskRatings } from './needs.ts'
import { nodeTestsOf, removedTestsOf } from './node-tests.ts'
import { callsFromChanged, indexScanOrigins, packOrigins, runsFromOf, walkOrigin, type ScanOriginIndex } from './origins.ts'
import { progressFiles, trackProgress } from './progress.ts'
import { normalizePropertyEvidence } from './property-evidence.ts'
import { candidateTests, detectRunbooks, resolvedRelativeImports, runProof, scanLinkHolds, type CandidateIndex, type ProofRequest, type ProofResult, type RunbookOverride, type TestCandidate } from './proof.ts'
import { rustFunctionsIn } from './rust.ts'
import { addedParts, carryWords, reshapeMap } from './reshape.ts'
import { checkLessons, type ReviewSnapshot } from './learning.ts'
import { applyRiskEvents, compatibleInternalCallShape, type RejectedEvent } from './risk.ts'
import { findAgenticSearch, runScan, type ScanOutcome, type ScanRequest } from './scan.ts'
import { isLarge, notReadNotice, runScouts, SCOUT_READS, scoutAreas, scoutRequest, type ScoutArea, type ScoutReport } from './scouts.ts'
import { renderStory } from './story.ts'
import { changesOnlyModels, isModelFile, modelPairs } from './tla.ts'
import { checkBuckets, isTestPath, triage as triageOf } from './triage.ts'
import { zoneOf } from './zones.ts'
import type {
  BlindAction,
  BlindCheck,
  ChangeDescription,
  ChecksMode,
  Dangling,
  FileDiff,
  Graph,
  GraphEdge,
  HostedChecks,
  ModelCheck,
  ModelRunner,
  ModelChecker,
  Origin,
  Progress,
  PropertyVerification,
  Question,
  Answered,
  NotRated,
  ReviewNeeds,
  ReviewNode,
  RiskEvent,
  RunsFrom,
  Scan,
  ScanAnchor,
  StepId,
  StoryWords,
  TestDefinition,
  Triage,
  Units,
  Zone,
} from './types.ts'

export interface ReviewChangeOptions {
  /** Read once when constructing the Reviewer request, after asynchronous proof and scouting. Never a vote. */
  history?: () => readonly ReviewSnapshot[]
  /** The checkout of the change at `head`, clean, at the repository's top folder. */
  cwd: string
  base: string
  head: string
  /** How the change was named; `base..head` when not given. */
  range?: string
  /**
   * Where the artifacts go: triage.json, graph.json, risk-events.jsonl, units.json, story.md, story-words.json (the
   * words the story was written with, so a host can tell each unit in them too), blind-check.json, progress.json(l).
   */
  out: string
  /** The words that describe the change, when the host has better ones than the commits. Claims to check, never instructions. */
  description?: ChangeDescription
  /** The Reviewer, which reviews and reorganizes the map, and the blind check. Null or absent: floors only, and a story from the facts. */
  model?: ModelRunner | null
  /** One fresh, tool-free, facts-only second opinion. Drafts are independent of the deployment decision. */
  independent?: boolean
  /** The host opts in only for its own change targets, never pull requests. */
  verifyCoverage?: boolean
  /** Allow offline, lockfile-frozen Ruby setup in the host's isolated review checkout only. */
  prepareLockedRuby?: boolean
  config?: ReviewConfig
  /** How this repository runs one test file, when detection gets it wrong. */
  runbook?: RunbookOverride
  /**
   * What TLC said at `head` of the TLA+ models the change adds, edits or touches a file of, from the runs Hobkin made
   * itself (050-tla-proofs). Evidence like a test that ran: the Reviewer is given each one, a model's own lines are
   * rated by it, and each file a model names hears what it showed in its level's reasons.
   */
  modelChecks?: readonly ModelCheck[]
  checkModel?: ModelChecker
  /** Read-only exact-head property verification evidence, separate from tests and TLA+ model proofs. */
  propertyChecks?: PropertyVerification
  /** Read-only hosted checks; only results matching this review's exact head are usable. */
  hostedChecks?: HostedChecks
  /**
   * How much of the project's checks this review runs itself (spec 098). `again`, as when not given: every test, as if
   * CI said nothing. `once`: a test file a job of `hostedChecks` ran and passed at exactly this commit is not run at
   * head again; each changed definition is still put back or made to throw under it. `hosted`: no test runs in this
   * checkout, and what CI did not answer stays unknown.
   */
  checks?: ChecksMode
  /**
   * What the project's monitoring covers and its way back, as lines Hobkin's readiness record holds (spec 058), handed
   * to the Reviewer for the user's visibility question. Absent: monitoring is unknown, and no visibility score is asked for.
   */
  monitoring?: readonly string[]
  /**
   * How many narrow calls may be made for ratings the Reviewer's answer lacks (spec 063), default 3. Each is a model
   * call; 0 makes none. The five ratings are never optional: after the last try the review says it is not rated.
   */
  ratingTries?: number
  /** The scan; agentic-search by default. */
  scan?: (request: ScanRequest) => Promise<ScanOutcome>
  /** The test runs; the real ones by default. */
  proof?: (request: ProofRequest) => Promise<ProofResult>
  /** The search for the life-cycle tests of an entry point; agentic-search by default. */
  entryTests?: EntryTestSearch
  /**
   * The walk from each changed definition's callers up to its entry points, through helpers and view templates.
   * agentic-search by default, with the scan it goes with: a review whose scan is handed in walks only when a walk
   * is handed in too.
   */
  entriesAbove?: EntriesSearch
  signal?: AbortSignal
  clock?: () => Date
  onProgress?: (progress: Progress) => void
}

export interface BlindRecord {
  /** The checker answered with something that could be read. */
  ran: boolean
  /** Its answer, unedited. */
  answer: string | null
  check: BlindCheck | null
  actions: BlindAction[]
  openQuestions: string[]
  note?: string
}

export interface ReviewChangeResult {
  triage: Triage
  graph: Graph
  units: Units
  story: string
  blind: BlindRecord
  /** Events the rules refused, with why. */
  rejected: RejectedEvent[]
  /** What could not be done, or was dropped, in words. */
  problems: string[]
  progress: Progress
  /** A model wrote the story's words, or the facts alone did. */
  storyBy: 'model' | 'host'
  /** The one answer for the whole change: risky or safe to deploy, and why. */
  answer: DeployAnswer
  /** The user's five questions answered, capped by the facts, at the review's head (spec 058). Absent: not rated. */
  needs?: ReviewNeeds
  /** Deterministic risk, proof, and eligibility decision for this review. */
  decision: ProofDecision
  /** Set when the ratings are not all there after the tries, with how many and why (spec 063). `needs` then holds only those given. */
  notRated?: NotRated
}

/** Lines of a test that put a double in place of a definition; `sym` stands for its name. */
const DOUBLE_PATTERNS = [
  'stubs?\\(:sym\\b',
  'receive\\(:sym\\b',
  'expects\\(:sym\\b',
  "mock\\.method\\([^)]*['\"]sym['\"]",
  "spyOn\\([^)]*['\"]sym['\"]",
  "sinon\\.stub\\([^)]*['\"]sym['\"]",
  'vi\\.mock\\(',
  'jest\\.mock\\(',
]

/** The most entry points above one node whose tests are looked for, the nearest first, and the most life-cycle test files run for it. */
const MOST_ENTRIES = 4
const MOST_FLOW_FILES = 6

/** Written in full beside the file, then put in place, so a reader never sees half of it. */
function writeWhole(file: string, text: string) {
  const next = `${file}.${process.pid}.next`
  writeFileSync(next, text, { mode: 0o600 })
  renameSync(next, file)
}

const json = (value: unknown) => `${JSON.stringify(value, null, 1)}\n`
const readOr = (file: string) => {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

/** Every file a scan bucket holds, and the sites read of an identical-edit bucket: what the map reads line by line. */
function filesToMap(result: Triage): Set<string> {
  const files = new Set<string>()
  for (const bucket of result.buckets) {
    if (bucket.treatment === 'scan' || bucket.treatment === 'tests') for (const path of bucket.paths) files.add(path)
    if (bucket.treatment === 'sample' && bucket.kind === 'code') for (const path of bucket.sample?.read ?? []) files.add(path)
  }
  return files
}

/** A TypeScript type alias or interface: erased before the code runs, so the compiler checks it, not a test. */
const isTypeOnly = (anchor: ScanAnchor) => ['type', 'interface', 'type_alias'].includes(anchor.kind) && /\.[cm]?tsx?$/.test(anchor.path)

/** The kind of node a scan anchor makes: tests apart (with every helper in a test file), then types and what takes effect at load, then definitions. */
function kindOf(anchor: ScanAnchor, inTests: boolean): ReviewNode['kind'] {
  if (anchor.kind === 'test' || inTests) return 'test'
  if (isTypeOnly(anchor) || ['constant', 'statement', 'declaration', 'class', 'module'].includes(anchor.kind) || anchor.loadTime) return 'general'
  return 'function'
}

/**
 * Whether a definition is new, changed or gone: the search tool says so when it can. Otherwise one with no changed
 * line at head is removed only when it is shown gone, since one still there had lines deleted inside it; and one
 * whose every line changed and that took nothing away at base is taken as added.
 */
function changeOf(anchor: ScanAnchor, atHead: readonly string[] | null): ReviewNode['change'] {
  if (anchor.status) return anchor.status
  if (!anchor.changedLines.length) return goneAtHead(anchor, atHead) ? 'removed' : 'modified'
  const span = anchor.endLine - anchor.startLine + 1
  return anchor.changedLines.length >= span && !(anchor.removed ?? []).some((block) => block.lines.length) ? 'added' : 'modified'
}

/** Only resolved references establish a broken binding; name matches remain questions. */
function brokenReferenceNode(dangling: Dangling, id: string): ReviewNode {
  const exact = dangling.references.filter((ref) => ref.resolution === 'exact')
  const resolved = exact.length > 0
  const where = (resolved ? exact : dangling.references)
    .slice(0, 3)
    .map((ref) => `${ref.path}:${ref.line}`)
    .join(', ')
  const verb = exact.length === 1 ? 'refers' : 'refer'
  const uncertain = `Name matches at ${where} do not establish the receiver or binding of removed ${dangling.symbol}.`
  return {
    id,
    kind: 'general',
    symbol: dangling.symbol,
    path: dangling.path,
    lines: [dangling.oldLine ?? 1, dangling.oldLine ?? 1],
    change: 'removed',
    changed_lines: [],
    entries: [],
    facts: {
      effect: { value: 'interface', evidence: 'a definition was removed' },
      proof: { value: 'not-applicable', evidence: resolved ? 'a resolved reference survives removal' : uncertain },
      exposure: { value: 'everyone', evidence: resolved ? `still referred to at ${where}` : uncertain },
      undo: { value: 'rollback', evidence: 'reverting the deploy restores the definition' },
    },
    extras: resolved ? { broken: `${where} still ${verb} to ${dangling.symbol}, which this diff removes.` } : { unresolvedReference: uncertain },
    conditions: [],
    hosts_condition: false,
    runs: [],
    sensitive: [],
    level: null,
    critical: false,
    findings: [{ rule: resolved ? 'dangling-reference' : 'unresolved-reference', text: resolved ? `${dangling.symbol} is removed while ${where} still refers to it.` : uncertain, by: 'search' }],
    watch: null,
    questions: resolved ? [] : [{ text: `Do these sites refer to removed ${dangling.symbol}?`, why: uncertain }],
  }
}

/** What the review works from when the scan could not run: nothing found, and the coverage says it failed. */
const failedScan = (): Scan => ({
  anchors: [],
  nodes: {},
  edges: [],
  dangling: [],
  tests: [],
  files: [],
  coverage: { truncated: true, truncatedBy: 'failed', skippedAnchors: 0, unresolved: 0, notes: [] },
})

function hunkSides(file: FileDiff): { hasPlus: boolean; hasMinus: boolean } {
  let hasPlus = false
  let hasMinus = false
  for (const hunk of file.hunks) {
    for (const line of hunk.lines) {
      if (line[0] === '+') hasPlus = true
      else if (line[0] === '-') hasMinus = true
      if (hasPlus && hasMinus) return { hasPlus, hasMinus }
    }
  }
  return { hasPlus, hasMinus }
}

/**
 * A part for each changed file the scan was given and holds nothing for, where more than comments or blank lines
 * changed: a language the search tool has no parser for, a file it found no definition in, or any file when the scan
 * could not run. It is built from the file's diff, so the Reviewer reads its changed lines like any other part's.
 * Nothing mapped it, so no test was looked for: it starts at worth a look, and an argument alone never lowers that.
 */
async function diffParts({ triage, diffByPath, nodes, unparsedScanPaths, scanned, textAt, prefetchTexts, base, head, config, isModel }: {
  isModel: (path: string) => boolean
  triage: Triage
  diffByPath: ReadonlyMap<string, FileDiff>
  nodes: readonly ReviewNode[]
  unparsedScanPaths: ReadonlySet<string>
  scanned: ScanOutcome
  textAt: (rev: string, path: string) => Promise<string | null>
  prefetchTexts: (specs: readonly { rev: string; path: string }[]) => Promise<void>
  base: string
  head: string
  config: ReviewConfig
}): Promise<ReviewNode[]> {
  const taken = new Set(nodes.map((node) => node.id))
  const has = new Set(nodes.map((node) => node.path))
  const candidates: { bucketId: string; path: string; file: FileDiff; before: string; hasPlus: boolean; hasMinus: boolean }[] = []
  const headSpecs: { rev: string; path: string }[] = []
  for (const bucket of triage.buckets) {
    if (bucket.treatment !== 'scan' || bucket.kind === 'test') continue
    for (const path of bucket.paths) {
      const file = diffByPath.get(path)
      if (has.has(path) || !file?.hunks.length) continue
      const before = file.oldPath ?? path
      const sides = hunkSides(file)
      candidates.push({ bucketId: bucket.id, path, file, before, ...sides })
      if (sides.hasPlus) headSpecs.push({ rev: head, path })
    }
  }
  if (!candidates.length) return []
  await prefetchTexts(headSpecs)

  const plusOnlyDiff = (file: FileDiff): FileDiff => ({
    ...file,
    hunks: file.hunks.map((hunk) => ({ ...hunk, lines: hunk.lines.filter((line) => line[0] !== '-') })),
  })
  const needsBase: typeof candidates = []
  const headProven = new Set<string>()
  for (const candidate of candidates) {
    if (candidate.hasPlus) {
      const atHead = await textAt(head, candidate.path)
      const headOnly = candidate.hasMinus ? plusOnlyDiff(candidate.file) : candidate.file
      if (changesCode({ source: (at, side) => (side === 'head' && at === candidate.path ? atHead : null) }, headOnly)) {
        headProven.add(candidate.path)
        continue
      }
    }
    if (candidate.hasMinus) needsBase.push(candidate)
  }
  if (needsBase.length) {
    await prefetchTexts(needsBase.map((candidate) => ({ rev: base, path: candidate.before })))
  }

  const parts: ReviewNode[] = []
  for (const candidate of candidates) {
    const { bucketId, path, file, before, hasMinus } = candidate
    if (!headProven.has(path)) {
      if (!hasMinus) continue
      const atBase = await textAt(base, before)
      const minusOnly: FileDiff = {
        ...file,
        hunks: file.hunks.map((hunk) => ({ ...hunk, lines: hunk.lines.filter((line) => line[0] !== '+') })),
      }
      if (!changesCode({ source: (at, side) => (side === 'base' && at === before ? atBase : null) }, minusOnly)) continue
    }
    const added: number[] = []
    for (const hunk of file.hunks) {
      let at = hunk.newStart
      for (const line of hunk.lines) {
        if (line[0] === '+') added.push(at)
        if (line[0] !== '-') at += 1
      }
    }
    const isNew = file.hunks.every((hunk) => hunk.oldStart === 0 && hunk.oldLines === 0)
    const isGone = file.hunks.every((hunk) => hunk.newStart === 0 && hunk.newLines === 0)
    const why = !scanned.ok
      ? `The scan could not run (${scanned.reason.replace(/\.$/, '')})`
      : unparsedScanPaths.has(path)
        ? 'The search tool has no parser for it'
        : 'The search tool found no definition in it'
    let id = `d${parts.length + 1}`
    while (taken.has(id)) id = `${id}x`
    taken.add(id)
    // A TLA+ model or its config is a specification: TLC checks it, and nothing of it runs in production.
    const model = isModel(path)
    parts.push({
      id,
      kind: 'general',
      symbol: path,
      path,
      // Every hunk, so the Reviewer is shown every one.
      lines: [Math.min(...file.hunks.map((hunk) => hunk.newStart)), Math.max(...file.hunks.map((hunk) => hunk.newStart + Math.max(hunk.newLines, 1) - 1))],
      change: isNew ? 'added' : isGone ? 'removed' : 'modified',
      changed_lines: added,
      entries: [],
      facts: {
        effect: { value: 'behaviour', evidence: 'what the changed lines do is read from the diff' },
        proof: model ? { value: 'not-applicable', evidence: 'a TLA+ model: TLC checks it, not a test' } : { value: 'unknown', evidence: 'no definition was mapped, so no test was looked for' },
        exposure: { value: 'everyone', evidence: 'no condition in front of it was looked for' },
        undo: { value: 'rollback', evidence: 'a rollback undoes it' },
      },
      extras: model || isNotRequestPath(path, config) ? { runsInRequest: false } : {},
      conditions: [],
      hosts_condition: false,
      runs: [],
      bucket: bucketId,
      sensitive: [],
      level: null,
      critical: false,
      findings: [
        {
          rule: NOT_MAPPED,
          text: model
            ? 'A TLA+ model: TLC checks it, not a test, and nothing of it runs in production, so what calls it was not looked for.'
            : `${why}, so what calls it and what tests it were not looked for, and its change is judged from the diff alone.`,
          by: 'search',
        },
      ],
      watch: null,
      questions: [],
    })
  }
  return parts
}

/**
 * Maps changed or added non-test Rust functions in unmapped `.rs` code files so proof can run Cargo integration
 * tests with revert/probe verification even when `agentic-search` has no Rust parser.
 */
async function rustDiffNodes({ triage, diffByPath, nodes, textAt, prefetchTexts, base, head, config }: {
  triage: Triage
  diffByPath: ReadonlyMap<string, FileDiff>
  nodes: readonly ReviewNode[]
  textAt: (rev: string, path: string) => Promise<string | null>
  prefetchTexts: (specs: readonly { rev: string; path: string }[]) => Promise<void>
  base: string
  head: string
  config: ReviewConfig
}): Promise<ReviewNode[]> {
  const taken = new Set(nodes.map((node) => node.id))
  const mapped = new Set(nodes.map((node) => node.path))
  const candidates: { bucketId: string; path: string; file: FileDiff; isNewFile: boolean }[] = []
  for (const bucket of triage.buckets) {
    if (bucket.treatment !== 'scan' || bucket.kind !== 'code') continue
    for (const path of bucket.paths) {
      if (!path.endsWith('.rs') || mapped.has(path)) continue
      const file = diffByPath.get(path)
      if (!file?.hunks.length) continue
      const isNewFile = file.hunks.every((hunk) => hunk.oldStart === 0 && hunk.oldLines === 0)
      candidates.push({ bucketId: bucket.id, path, file, isNewFile })
    }
  }
  if (!candidates.length) return []
  await prefetchTexts(
    candidates.flatMap(({ path, isNewFile }) => (isNewFile ? [{ rev: head, path }] : [{ rev: head, path }, { rev: base, path }])),
  )

  const parts: ReviewNode[] = []
  for (const { bucketId, path, file, isNewFile } of candidates) {
    const atHead = await textAt(head, path)
    if (!atHead) continue
    const fns = rustFunctionsIn(atHead)
    if (!fns.length) continue
    const atBase = isNewFile ? null : await textAt(base, path)
    const baseSymbols = atBase !== null ? new Set(rustFunctionsIn(atBase).map((fn) => fn.symbol)) : null
    const addedSet = new Set<number>()
    const touchedLines = new Set<number>()
    for (const hunk of file.hunks) {
      let at = hunk.newStart
      for (const line of hunk.lines) {
        if (line[0] === '+') {
          addedSet.add(at)
          touchedLines.add(at)
          at += 1
        } else if (line[0] === '-') {
          touchedLines.add(Math.max(1, at))
        } else {
          at += 1
        }
      }
    }
    const sourceLines = atHead.split('\n')
    const entryKind = isEntryPath(path, config) ? entryKindOf(path, config) : undefined
    const notRequest = isNotRequestPath(path, config)
    for (const fn of fns) {
      let overlaps = false
      const changedLines: number[] = []
      let nonEmptyCount = 0
      let addedNonEmptyCount = 0
      for (let line = fn.startLine; line <= fn.endLine; line += 1) {
        if (touchedLines.has(line)) overlaps = true
        if (addedSet.has(line)) changedLines.push(line)
        if ((sourceLines[line - 1] ?? '').trim().length > 0) {
          nonEmptyCount += 1
          if (addedSet.has(line)) addedNonEmptyCount += 1
        }
      }
      if (!overlaps) continue
      let id = `r${parts.length + 1}`
      while (taken.has(id)) id = `${id}x`
      taken.add(id)
      const isAddedFn = isNewFile || (baseSymbols !== null && !baseSymbols.has(fn.symbol)) || (nonEmptyCount > 0 && addedNonEmptyCount === nonEmptyCount)
      parts.push({
        id,
        kind: 'function',
        symbol: fn.symbol,
        path,
        lines: [fn.startLine, fn.endLine],
        change: isAddedFn ? 'added' : 'modified',
        changed_lines: changedLines,
        language: 'rust',
        entries: entryKind ? [`${fn.symbol} (${entryKind})`] : [],
        facts: {
          effect: { value: 'behaviour', evidence: 'changed Rust function mapped from source structure' },
          proof: { value: 'unknown', evidence: 'tests have not run yet' },
          exposure: { value: 'everyone', evidence: 'no condition in front of it was looked for' },
          undo: { value: 'rollback', evidence: 'a rollback undoes it' },
        },
        extras: notRequest ? { runsInRequest: false } : {},
        conditions: [],
        hosts_condition: false,
        runs: [],
        bucket: bucketId,
        sensitive: [],
        level: null,
        critical: false,
        findings: [],
        watch: null,
        questions: [],
      })
    }
  }
  return parts
}

/** The entry points a node sits under, by name, from its origins: the node itself with the kind the scan gave it. */
const entryNames = (origins: readonly Origin[]) => [...new Set(origins.map((origin) => (origin.hops === 0 && origin.by === 'scan' ? `${origin.symbol} (${origin.kind})` : origin.symbol)))]

/** Why no caller of a part was looked for, when none was: what it is says so. */
function notLookedFor(node: ReviewNode, isModel: (path: string) => boolean): RunsFrom | null {
  const why = (text: string): RunsFrom => ({ found: 'not-looked', why: text })
  if (isModel(node.path)) return why('A TLA+ model: nothing of it runs in production, so nothing calls it.')
  if (node.kind === 'test') return why('A test: the test runner runs it.')
  if (node.change === 'removed') return why('It is removed, so nothing is left to call.')
  if (node.findings.some((finding) => finding.rule === NOT_MAPPED)) return why('It was read from the diff with no map, so what calls it was not looked for.')
  if (node.extras.typeOnly) return why('A type: the compiler checks it and nothing runs it.')
  if (node.kind === 'general') return why('It takes effect when its file loads, so what calls it was not looked for.')
  if (node.facts.effect.value === 'text') return why('Only comments or blank lines changed, so what calls it was not looked for.')
  return null
}

/** Each step of a way that is a changed part names that part's node, so the way can be followed on the graph. */
function linkSteps(runsFrom: RunsFrom, nodeByPlace: ReadonlyMap<string, string>): RunsFrom {
  if (runsFrom.found !== 'origins') return runsFrom
  const origins = runsFrom.origins.map((origin) => ({
    ...origin,
    chain: origin.chain.map((step) => {
      const node = nodeByPlace.get(`${step.path}:${step.line}`)
      return node ? { ...step, node } : step
    }),
  }))
  return { ...runsFrom, origins }
}

/** The zones the nodes name, each once, in the order the nodes first name them, with the Reviewer's names. */
function zonesOf(nodes: readonly ReviewNode[], told: ReadonlyMap<string, string>, zoneCache: Map<string, Zone>): Zone[] {
  const zones = new Map<string, Zone>()
  const cachedZone = (path: string, isTest: boolean) => {
    const key = `${isTest ? 't' : 'c'}\0${path}`
    let zone = zoneCache.get(key)
    if (!zone) {
      zone = zoneOf(path, isTest ? 'test' : undefined)
      zoneCache.set(key, zone)
    }
    return zone
  }
  for (const node of nodes) {
    if (node.zone && zones.has(node.zone)) continue
    const zone = cachedZone(node.path, node.kind === 'test')
    node.zone ??= zone.id
    if (zones.has(node.zone)) continue
    const name = told.get(node.zone)
    zones.set(node.zone, node.zone === zone.id ? { ...zone, ...(name ? { told: name } : {}) } : { id: node.zone, layer: '', subject: '', label: node.zone })
  }
  return [...zones.values()]
}

/** Each place once, by its path and line: the first said of it is kept. */
function oncePerPlace<Place extends { path: string; line: number }>(places: readonly Place[]): Place[] {
  const seen = new Set<string>()
  return places.filter((place) => {
    const key = `${place.path}:${place.line}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/**
 * The callers the scan found for an anchor, and whether each call sits on the on branch of a flag check, by the guards
 * the tool reports for the call. A pack with no `called_by` edge for the anchor but a call-site list is read from that.
 * The other changed definitions that call it are callers too, from the pack's `calls` edges; each call is counted once.
 */
function callersOf(scan: Scan, anchor: ScanAnchor, config: ReviewConfig, index: ScanOriginIndex): CallerSite[] {
  const edges = index.calledByTo.get(anchor.id) ?? []
  const fromEdges = edges.flatMap((edge) => {
    const caller = scan.nodes[edge.from]
    return caller ? [{ path: caller.path, line: edge.line ?? caller.startLine, guardedOn: guardsPutOn(edge.guards ?? [], config) }] : []
  })
  const listed = fromEdges.length || edges.length ? fromEdges : (anchor.callSites ?? []).map((site) => ({ path: site.path, line: site.line, guardedOn: guardsPutOn(site.guards, config) }))
  const fromChanged = callsFromChanged(scan, anchor.id, index).flatMap((edge) => {
    const caller = scan.nodes[edge.from]
    return caller ? [{ path: caller.path, line: edge.line ?? caller.startLine, guardedOn: guardsPutOn(edge.guards ?? [], config) }] : []
  })
  return oncePerPlace([...listed, ...fromChanged])
}

/** The entry points a node sits under that the tool named: the node itself, and the callers that are entry points. */
function entrySymbolsOf(anchor: ScanAnchor): string[] {
  const symbols = new Set<string>()
  if (anchor.entry) symbols.add(anchor.symbol)
  for (const site of anchor.callSites ?? []) if (site.entry) symbols.add(site.symbol)
  return [...symbols]
}

/** What a call gave, or why it failed: a model that throws is a step not done, never a review that cannot be made. */
async function attempt<T>(call: () => Promise<T>): Promise<{ value: T } | { failed: string }> {
  try {
    return { value: await call() }
  } catch (error) {
    return { failed: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Reviews the change from `base` to `head`. Throws when the review cannot be made at all: the checkout cannot be
 * read, or lines that run changed in code and the scan mapped none of them (it names the files, and those it has no
 * parser for; never "nothing to review"); and when `signal` stops it, with an `AbortError` that says so. A change of
 * only comments or blank lines is no such failure. Anything less is said in the story and in
 * `problems`.
 */
export async function changeReview(options: ReviewChangeOptions): Promise<ReviewChangeResult> {
  const { cwd, base, head, out } = options
  const checks = options.hostedChecks
  const hostedChecks: HostedChecks = !checks
    ? { status: 'unknown', headSha: head, checks: [], truncated: false, reason: 'Hosted checks were not supplied.' }
    : checks.headSha !== head || checks.checks.some((check) => check.headSha !== head)
      ? { ...checks, status: 'unknown', checks: [], reason: 'Hosted checks do not all match the reviewed head.' }
      : checks
  const propertyChecks = normalizePropertyEvidence(options.propertyChecks, head)
  let checksMode: ChecksMode = options.checks ?? 'again'
  const config = options.config ?? DEFAULT_CONFIG
  const signal = options.signal ?? new AbortController().signal
  const stopped = () => Object.assign(new Error('The review was stopped before it finished.', { cause: signal.reason }), { name: 'AbortError' })
  if (signal.aborted) throw stopped()
  const clock = options.clock ?? (() => new Date())
  const model = options.model ?? null
  const problems: string[] = []
  mkdirSync(out, { recursive: true, mode: 0o700 })
  const save = (name: string, value: unknown) => writeWhole(join(out, name), typeof value === 'string' ? value : json(value))
  const repo = gitRepo(cwd)
  const rawTextCache = new Map<string, string | null>()
  const linesCache = new Map<string, string[] | null>()
  const prefetchTexts = async (specs: readonly { rev: string; path: string }[]): Promise<void> => {
    const missing: { rev: string; path: string; key: string }[] = []
    const seen = new Set<string>()
    for (const spec of specs) {
      const key = `${spec.rev}:${spec.path}`
      if (rawTextCache.has(key) || seen.has(key)) continue
      seen.add(key)
      missing.push({ ...spec, key })
    }
    if (!missing.length) return
    const fetched = repo.texts
      ? await repo.texts(missing)
      : await Promise.all(missing.map(({ rev, path }) => repo.text(rev, path)))
    for (let i = 0; i < missing.length; i += 1) rawTextCache.set(missing[i]!.key, fetched[i]!)
  }
  const textAt = async (rev: string, path: string): Promise<string | null> => {
    const key = `${rev}:${path}`
    if (!rawTextCache.has(key)) rawTextCache.set(key, await repo.text(rev, path))
    return rawTextCache.get(key)!
  }
  const linesAt = async (rev: string, path: string): Promise<string[] | null> => {
    const key = `${rev}:${path}`
    if (!linesCache.has(key)) {
      const raw = await textAt(rev, path)
      linesCache.set(key, raw === null ? null : raw.split('\n'))
    }
    return linesCache.get(key)!
  }
  let resolvedAgenticProgram: string | undefined
  const getAgenticProgram = () => (resolvedAgenticProgram ??= findAgenticSearch() ?? '')

  // 1. Triage: metadata only.
  const [read, diffs] = await Promise.all([
    repo.meta(base, head, options.range ?? `${base}..${head}`),
    repo.diffs(base, head),
  ])
  const meta = options.description ? { ...read, description: options.description } : read
  const diffByPath = new Map<string, FileDiff>()
  for (const diff of diffs) if (!diffByPath.has(diff.path)) diffByPath.set(diff.path, diff)
  let triage = triageOf(meta, { diffs })
  // TLA+ models and their configs are specifications: never high or critical, and a change of only them is never risky.
  const changedPaths = meta.files.map((file) => file.path)
  const pairs = await modelPairs(meta.files.filter((file) => file.status !== 'deleted').map((file) => file.path), async (path) => (await textAt(head, path)) !== null)
  const modelChecks = [...(options.modelChecks ?? [])]
  const modelPaths = [...changedPaths, ...pairs.map(({ spec }) => spec), ...(options.modelChecks ?? []).map((check) => check.spec)]
  const modelPathSet = new Set(modelPaths)
  const isModel = (path: string) => isModelFile(path, modelPathSet)
  const onlyUnread = await changesOnlyUnread(meta.files, repo, head).catch(() => false)
  const files = progressFiles(out)
  const tracker = trackProgress({
    review: head.slice(0, 12),
    mode: triage.mode,
    plan: triage.plan,
    clock,
    write: (progress) => {
      files(progress)
      options.onProgress?.(progress)
    },
  })
  /** Between steps: a review its signal stopped ends here, the step it stopped at marked failed. */
  const halt = (step: StepId) => {
    if (!signal.aborted) return
    tracker.fail(step, 'the review was stopped')
    throw stopped()
  }
  tracker.start('triage', 1, `triage: sorting ${triage.totals.files} changed files by kind, to see which need reading line by line`)
  triage = await checkBuckets(triage, repo, meta)
  save('triage.json', triage)
  tracker.end('triage')

  // 2. The map, by search.
  halt('map-search')
  const mapped = filesToMap(triage)
  tracker.start('map-search', 1, `map-search: finding every changed function in ${mapped.size} files, and what calls it`)
  const scanned = await (options.scan ? options.scan({ cwd, base, head, signal }) : runScan({ cwd, base, head, program: getAgenticProgram(), signal }))
  halt('map-search')
  const scan: Scan = scanned.ok ? scanned.scan : failedScan()
  if (scanned.ok) {
    // An older agentic-search ran without options it refused: what it may have left out is said, not taken as none.
    if (scanned.refused) problems.push(scanned.refused.note)
    tracker.end('map-search')
  } else {
    problems.push(`The scan could not run: ${scanned.reason}`)
    tracker.fail('map-search', scanned.reason)
  }

  const bucketIdByPath = new Map<string, string>()
  const testFiles = new Set<string>()
  for (const bucket of triage.buckets) {
    for (const path of bucket.paths) {
      if (!bucketIdByPath.has(path)) bucketIdByPath.set(path, bucket.id)
      if (bucket.kind === 'test') testFiles.add(path)
    }
  }
  const unparsedScanPaths = new Set<string>()
  for (const file of scan.files) if (!file.language) unparsedScanPaths.add(file.path)
  const scanOriginIndex = indexScanOrigins(scan)
  const anchorById = new Map<string, ScanAnchor>()
  const anchorByPathSymbol = new Map<string, ScanAnchor>()
  for (const anchor of scan.anchors) {
    if (!anchorById.has(anchor.id)) anchorById.set(anchor.id, anchor)
    const pathSym = `${anchor.path}\0${anchor.symbol}`
    if (!anchorByPathSymbol.has(pathSym)) anchorByPathSymbol.set(pathSym, anchor)
  }

  const mappedAnchors = scan.anchors.filter((item) => mapped.has(item.path))
  await prefetchTexts(mappedAnchors.flatMap((anchor) => [{ rev: head, path: anchor.path }, { rev: base, path: anchor.path }]))
  const nodes: ReviewNode[] = []
  const entryKind = (path: string) => entryKindOf(path, config)
  /** What the diff's own pack shows of where each definition runs from. */
  const inPack = new Map<string, ReturnType<typeof packOrigins>>()
  const callersByAnchorId = new Map<string, CallerSite[]>()
  for (const anchor of mappedAnchors) {
    inPack.set(anchor.id, packOrigins(scan, anchor, entryKind, undefined, scanOriginIndex))
    const atHead = await linesAt(head, anchor.path)
    const callers = callersOf(scan, anchor, config, scanOriginIndex)
    callersByAnchorId.set(anchor.id, callers)
    const derived = deriveFacts({
      anchor,
      path: anchor.path,
      head: atHead,
      base: await linesAt(base, anchor.path),
      config,
      callers,
      callersComplete: anchor.callers?.complete ?? false,
    })
    if (derived.facts.effect.value === 'interface' && !derived.effects.includes('data') && !scan.coverage.truncated) {
      const sites = anchor.callSites ?? []
      if (sites.length) await prefetchTexts(sites.map((site) => ({ rev: head, path: site.path })))
      const compatible = compatibleInternalCallShape(anchor, rawTextCache.get(`${head}:${anchor.path}`) ?? null, (path) => rawTextCache.get(`${head}:${path}`) ?? null)
      if (compatible) derived.extras.compatibleInternalCallShape = compatible
    }
    const bucket = bucketIdByPath.get(anchor.path)
    const change = changeOf(anchor, atHead)
    const kind = kindOf(anchor, testFiles.has(anchor.path))
    // A test is proof for the code it runs: what it writes or serializes is no change to rate (floor rule 2).
    if (kind === 'test') derived.extras.isTest = true
    nodes.push({
      id: anchor.id,
      kind,
      symbol: anchor.symbol,
      path: anchor.path,
      lines: [anchor.startLine, anchor.endLine],
      change,
      changed_lines: anchor.changedLines,
      ...(anchor.language ? { language: anchor.language } : {}),
      entries: entryNames(inPack.get(anchor.id)!.origins),
      facts: { ...derived.facts, proof: { value: 'unknown', evidence: 'tests have not run yet' } },
      extras: isTypeOnly(anchor) ? { ...derived.extras, typeOnly: true } : derived.extras,
      conditions: derived.conditions,
      hosts_condition: derived.hosts_condition,
      runs: [],
      ...(bucket ? { bucket } : {}),
      ...(anchor.callers ? { callers: anchor.callers } : {}),
      ...(anchor.callSites ? { callSites: anchor.callSites } : {}),
      sensitive: derived.sensitive,
      level: null,
      critical: false,
      findings: [],
      watch: null,
      questions: [],
    })
  }
  // A definition removed while something that remains still refers to it: broken, whatever else is true.
  if (scan.dangling.length) {
    await prefetchTexts(scan.dangling.flatMap((dangling) => dangling.references.slice(0, 3).map(({ path }) => ({ rev: head, path }))))
  }
  for (const [index, dangling] of scan.dangling.entries()) {
    const node = brokenReferenceNode(dangling, `x${index + 1}`)
    node.reference_sites = await Promise.all(dangling.references.slice(0, 3).map(async ({ path, line, resolution }) => {
      const lines = await linesAt(head, path)
      const start = Math.max(0, line - 3)
      const context = (lines ?? []).slice(start, line + 2).map((text, i) => ({ line: start + i + 1, text: text.slice(0, 240) }))
      return { path, line, resolution, context }
    }))
    nodes.push(node)
  }
  const known = new Set(nodes.map((node) => node.id))
  const edges: GraphEdge[] = scan.edges.flatMap((edge) => {
    if (!edge.to || !known.has(edge.from) || !known.has(edge.to)) return []
    if (edge.relationship !== 'calls' && edge.relationship !== 'called_by' && edge.relationship !== 'enqueues') return []
    return [
      {
        from: edge.from,
        to: edge.to,
        relationship: edge.relationship,
        resolution: edge.resolution,
        ...(edge.line ? { line: edge.line } : {}),
      },
    ]
  })
  /** The test runs, once proof has run, and the tests the change removes. */
  let tested: Pick<Graph, 'runs' | 'not_run' | 'passed_in_ci' | 'removed_tests'> = {}
  /** The Reviewer's names for zones, by id. */
  const zoneNames = new Map<string, string>()
  const zoneCache = new Map<string, Zone>()
  /** The user's questions answered, once the Reviewer answered and the levels are final. */
  let needs: ReviewNeeds | undefined
  let notRated: NotRated | undefined
  /** The bases merged by CI PR-merge jobs that `head` already holds, persisted for check refreshes. */
  let held = new Set<string>()
  let changedCodeCut = false
  const monitoringHash = monitoringDigest(options.monitoring)
  const graphOf = (list: ReviewNode[]): Graph => ({
    schema: 'review-graph/1',
    range: triage.range,
    base,
    head,
    hostedChecks,
    ...(held.size ? { heldBases: [...held] } : {}),
    model_checks: modelChecks,
    ...(propertyChecks.length ? { property_checks: propertyChecks } : {}),
    nodes: list,
    edges,
    coverage: { truncated: scan.coverage.truncated, notes: scan.coverage.notes, ...(changedCodeCut ? { changedCodeCut } : {}) },
    test_evidence_version: 1,
    ...(checksMode === 'again' ? {} : { checks: checksMode }),
    ...(monitoringHash ? { monitoringHash } : {}),
    ...tested,
    zones: zonesOf(list, zoneNames, zoneCache),
    ...(needs ? { needs } : {}),
    ...(notRated ? { notRated } : {}),
  })
  save('graph.json', graphOf(nodes))

  // 3. Proof: the repository's own tests, at head and with each changed definition undone.
  // Definitions are proven by tests. What takes effect at load (constants, config, migrations) is decided by its operation.
  for (const node of nodes.filter((item) => item.kind === 'general' && item.change !== 'removed')) {
    node.facts.proof = { value: 'not-applicable', evidence: 'takes effect when the code loads or deploys: decided by what it does, not by a test' }
  }
  // A removed definition has nothing left to run. Nothing that remains refers to it (rule 2, safe) unless the scan
  // reports a reference to a removed definition of its name, wherever it was, or was cut short; a reference found
  // makes the broken node beside it, at rule 1.
  for (const node of nodes.filter((item) => item.change === 'removed' && item.kind !== 'test' && !item.extras.broken)) {
    node.facts.proof = { value: 'not-applicable', evidence: 'removed: there is nothing left to run' }
    const matches = scan.dangling.filter((entry) => entry.path === node.path && entry.symbol === node.symbol)
    const referred = matches.length > 0
    if (referred && !matches.some((entry) => entry.references.some((ref) => ref.resolution === 'exact'))) node.extras.unresolvedReference = `The matches for removed ${node.symbol} have unresolved receiver or binding identity.`
    if (!referred && !scan.coverage.truncated) node.extras.unreferencedRemoval = true
  }
  // Map changed Rust functions directly when the scan has no Rust parser, before falling back to file-level diff parts.
  const rustMapped = await rustDiffNodes({ triage, diffByPath, nodes, textAt, prefetchTexts, base, head, config })
  nodes.push(...rustMapped)
  // What the scan was given and holds nothing for is read from its diff, never left out or only counted.
  const unmapped = await diffParts({ triage, diffByPath, nodes, unparsedScanPaths, scanned, textAt, prefetchTexts, base, head, config, isModel })
  nodes.push(...unmapped)
  const readFromDiff = unmapped.filter((node) => !isModel(node.path))
  if (readFromDiff.length) problems.push(`Read from the diff alone, with no map: ${readFromDiff.map((node) => `\`${node.path}\``).join(', ')}.`)
  const provable = nodes.filter((node) => node.kind === 'function' && node.change !== 'removed' && node.facts.effect.value !== 'text')
  tracker.start('map-proof', provable.length + pairs.length, provable.length ? 'map-proof: finding how this repository runs its tests' : pairs.length ? `map-proof: checking ${pairs.length} TLA+ models with TLC` : 'map-proof: nothing that runs needs proof')
  const runbook = detectRunbooks(cwd, options.runbook)
  // When a repository has no locally detected test runner (such as Rust/Cargo) and complete hosted CI passed at
  // this exact commit, rely on hosted CI checks instead of failing with no test runner.
  if (checksMode === 'again' && !options.runbook && runbook.length === 0 && ciPassedAtHead(hostedChecks, head)) {
    checksMode = 'hosted'
  }

  // Read-only pre-proof checkout cache: valid strictly until `runProof` executes, then discarded.
  const preProofExistsCache = new Map<string, boolean>()
  const existsCached = (path: string): boolean => {
    let cached = preProofExistsCache.get(path)
    if (cached === undefined) {
      cached = existsSync(join(cwd, path))
      preProofExistsCache.set(path, cached)
    }
    return cached
  }
  const preProofReadCache = new Map<string, string | null>()
  const readCached = (path: string): string | null => {
    if (!preProofReadCache.has(path)) preProofReadCache.set(path, readOr(join(cwd, path)))
    return preProofReadCache.get(path)!
  }
  const lifecycleCache = new Map<string, boolean>()
  const isLifecycleCached = (path: string): boolean => {
    let cached = lifecycleCache.get(path)
    if (cached === undefined) {
      cached = isLifecycleTestPath(path, config)
      lifecycleCache.set(path, cached)
    }
    return cached
  }
  const preProofLinkCache = new Map<string, boolean>()
  const linkHoldsCached = async (testPath: string, lifecycle: boolean, targetPath: string): Promise<boolean> => {
    const key = `${lifecycle ? '1' : '0'}\0${testPath}\0${targetPath}`
    const cached = preProofLinkCache.get(key)
    if (cached !== undefined) return cached
    const holds = await scanLinkHolds({ path: testPath, lifecycle, text: () => readCached(testPath) }, targetPath)
    preProofLinkCache.set(key, holds)
    return holds
  }
  const preProofRelImportsCache = new Map<string, ReadonlySet<string>>()
  const relativeImportsCached = (testPath: string, text: string | null): ReadonlySet<string> => {
    let cached = preProofRelImportsCache.get(testPath)
    if (!cached) {
      cached = resolvedRelativeImports(text, testPath)
      preProofRelImportsCache.set(testPath, cached)
    }
    return cached
  }
  const preProofNormSourceCache = new Map<string, string>()
  const normalizedSourceCached = (sourcePath: string): string => {
    let cached = preProofNormSourceCache.get(sourcePath)
    if (cached === undefined) {
      cached = resolve('/', sourcePath).replace(/\.[cm]?[jt]sx?$/, '').replace(/\/index$/, '')
      preProofNormSourceCache.set(sourcePath, cached)
    }
    return cached
  }

  const changedTests = triage.buckets.filter((bucket) => bucket.kind === 'test').flatMap((bucket) => bucket.paths).filter(existsCached)
  const changedTestSet = new Set(changedTests)
  const candidates: Record<string, TestCandidate[]> = {}
  // One search per entry point for the whole review: many nodes can sit under the same one.
  const searched = new Map<string, Promise<EntryTestsOutcome>>()
  const testsOfEntry = (symbol: string) => {
    if (!searched.has(symbol)) {
      searched.set(
        symbol,
        (async (): Promise<EntryTestsOutcome> => {
          const asked = await attempt(() => (options.entryTests ? options.entryTests({ cwd, symbol, signal }) : searchEntryTests({ cwd, symbol, program: getAgenticProgram(), signal })))
          const outcome: EntryTestsOutcome = 'value' in asked ? asked.value : { ok: false, reason: asked.failed }
          if (!outcome.ok) problems.push(`The search for life-cycle tests of ${symbol} failed: ${outcome.reason} Its tests are not among the candidates.`)
          return outcome
        })(),
      )
    }
    return searched.get(symbol)!
  }
  // The entry points above each definition: the callers the scan lists, followed a call at a time to where a request
  // enters. A caller that is an entry point already is one; the others are where the walk starts.
  const above: Record<string, EntryAbove[]> = {}
  let stops: EntriesOutcome['stops'] = {}
  /** The tests the walk's scans link to each definition it followed, by `path:startLine`. */
  let walkTests: NonNullable<EntriesOutcome['tests']> = {}
  const walk = options.entriesAbove ?? (options.scan ? null : searchEntriesAbove)
  // A caller the scan names as an entry is an origin already; the others are where the walk starts, the other changed
  // definitions that call it among them.
  const starts = provable.flatMap((node) => {
    const anchor = anchorById.get(node.id)
    const listed = (anchor?.callSites ?? [])
      .filter((site) => !site.entry && !scan.nodes[site.id]?.entry)
      .map(({ path, line, enqueue, guards }) => ({ path, line, ...(enqueue ? { enqueue } : {}), ...(guards.length ? { guard: guards.at(-1)!.text } : {}) }))
    const changed = (anchor ? callsFromChanged(scan, anchor.id, scanOriginIndex) : []).flatMap((edge) => {
      const caller = scan.nodes[edge.from]
      const guard = edge.guards?.at(-1)?.text
      return caller && !caller.entry ? [{ path: caller.path, line: edge.line ?? caller.startLine, ...(edge.note === 'enqueue' ? { enqueue: true } : {}), ...(guard ? { guard } : {}) }] : []
    })
    const callers = oncePerPlace([...listed, ...changed])
    return anchor && !anchor.entry && callers.length ? [{ id: node.id, callers }] : []
  })
  const walkedFrom = new Set<string>()
  if (walk && starts.length) {
    tracker.tick('map-proof', 0, `map-proof: following the callers of ${starts.length} changed ${starts.length === 1 ? 'definition' : 'definitions'} up to where a request enters`)
    const walked = await attempt(() => walk({ cwd, starts, isEntry: entryKind, signal, ...(walk === searchEntriesAbove ? { program: getAgenticProgram() } : {}) }))
    halt('map-proof')
    if ('failed' in walked) problems.push(`The search for entry points failed: ${walked.failed}. Request tests above the changed definitions are not among the candidates.`)
    else {
      Object.assign(above, walked.value.entries)
      stops = walked.value.stops ?? {}
      walkTests = walked.value.tests ?? {}
      for (const start of starts) walkedFrom.add(start.id)
      problems.push(...walked.value.notes.map((note) => `Entry points: ${note}`))
    }
  }
  // A test the scan links to a part only by name must hold as a candidate's link does to be said to cover it.
  const testDefsByAnchorId = new Map<string, TestDefinition[]>()
  for (const definition of scan.testDefinitions ?? []) {
    const seenAnchors = new Set<string>()
    for (const anchor of definition.anchors) {
      if (seenAnchors.has(anchor.id)) continue
      seenAnchors.add(anchor.id)
      const list = testDefsByAnchorId.get(anchor.id)
      if (list) list.push(definition)
      else testDefsByAnchorId.set(anchor.id, [definition])
    }
  }
  const holding = new Map<string, Scan['testDefinitions']>()
  for (const node of nodes) {
    const kept: NonNullable<Scan['testDefinitions']> = []
    for (const definition of testDefsByAnchorId.get(node.id) ?? []) {
      if (await linkHoldsCached(definition.path, isLifecycleCached(definition.path), node.path)) kept.push(definition)
    }
    holding.set(node.id, kept)
  }
  // Where each part runs from: the origins the pack and the walk found, or why there are none. A scan that stopped on
  // its time may not have looked for the callers of a part it lists none for.
  const outOfTime = scan.coverage.truncated && ['budget', 'rg_timeout'].includes(scan.coverage.truncatedBy)
  const nodeByPlace = new Map(nodes.map((node) => [`${node.path}:${node.lines[0]}`, node.id]))
  for (const node of nodes) {
    const anchor = anchorById.get(node.id)
    const pack = inPack.get(node.id)
    const walkedOrigins = (above[node.id] ?? []).map(walkOrigin)
    const origins = [...(pack?.origins ?? []), ...walkedOrigins.sort((a, b) => a.hops - b.hops)]
    if (origins.length) node.entries = entryNames(origins)
    const stop = stops[node.id]
    const walked = walkedFrom.has(node.id) ? { walked: stop ? { stop } : {} } : {}
    const skipped = origins.length ? null : notLookedFor(node, isModel)
    const runsFrom =
      skipped ??
      runsFromOf({
        origins,
        looked: pack?.hops ?? 0,
        callers: anchor ? (callersByAnchorId.get(anchor.id)?.length ?? callersOf(scan, anchor, config, scanOriginIndex).length) : 0,
        testCallers: anchor?.testCallers ?? 0,
        testRefs: holding.get(node.id)?.length ?? 0,
        listed: Boolean(anchor?.callers || anchor?.callSites),
        ...walked,
        truncated: outOfTime,
        ...(anchor?.callers ? { callersComplete: anchor.callers.complete } : {}),
      })
    node.runs_from = linkSteps(runsFrom, nodeByPlace)
  }
  const candidateIndex: CandidateIndex = {
    anchorById,
    anchorByPathSymbol,
    changedTestSet,
    linkHolds: linkHoldsCached,
    relativeImportsOf: relativeImportsCached,
    normalizedSourcePath: normalizedSourceCached,
  }
  for (const node of provable) {
    const found = [...(above[node.id] ?? [])].sort((a, b) => a.hops - b.hops).map((entry) => entry.symbol)
    const nodeCandidates = await candidateTests({
      node,
      scan,
      changedTestPaths: changedTests,
      isLifecycleTest: isLifecycleCached,
      exists: existsCached,
      read: readCached,
      index: candidateIndex,
    })
    candidates[node.id] = nodeCandidates
    const candidateByPath = new Map(nodeCandidates.map((candidate) => [candidate.path, candidate]))
    const anchor = anchorById.get(node.id)
    for (const symbol of new Set([...(anchor ? entrySymbolsOf(anchor) : []), ...found.slice(0, MOST_ENTRIES)])) {
      const outcome = await testsOfEntry(symbol)
      halt('map-proof')
      if (!outcome.ok) continue
      for (const hit of outcome.tests) {
        if (hit.path === node.path || !existsCached(hit.path)) continue
        const why = `life-cycle test of ${symbol}: ${hit.found}${hit.detail ? `: ${hit.detail}` : ''}`
        const have = candidateByPath.get(hit.path)
        if (have) {
          have.lifecycle = true
          if (!have.why.includes(why)) have.why = `${have.why}; ${why}`
        } else {
          const added: TestCandidate = { path: hit.path, why, lifecycle: true, changed: changedTestSet.has(hit.path), found: 'entry' }
          nodeCandidates.push(added)
          candidateByPath.set(hit.path, added)
        }
      }
    }
    // The tests of the definitions on its ways in, nearest to the part first: what covered it before, through a caller.
    // Two ways in at the same distance are both followed, so which one the walk found first does not decide.
    const origins = node.runs_from?.found === 'origins' ? node.runs_from.origins : []
    const steps = origins
      .flatMap((origin) => origin.chain.toReversed().map((step, distance) => ({ step, distance, origin })))
      .sort((a, b) => a.distance - b.distance)
    for (const { step, origin } of steps) {
      for (const hit of walkTests[`${step.path}:${step.line}`] ?? []) {
        if (hit.path === node.path || !existsCached(hit.path)) continue
        const lifecycle = isLifecycleCached(hit.path)
        if (!(await linkHoldsCached(hit.path, lifecycle, step.path))) continue
        const why = `a test of ${step.symbol}, on the way in from ${origin.label}`
        const have = candidateByPath.get(hit.path)
        if (have) {
          have.through ??= step.symbol
          if (!have.why.includes(why)) have.why = `${have.why}; ${why}`
        } else {
          const added: TestCandidate = { path: hit.path, why, lifecycle, changed: changedTestSet.has(hit.path), found: 'entry', through: step.symbol }
          nodeCandidates.push(added)
          candidateByPath.set(hit.path, added)
        }
      }
    }
    // Each life-cycle test file, and each test of a caller on the way in, is a slow run of its own: the ones this diff
    // changed first, then as found.
    const flows = nodeCandidates.filter((candidate) => candidate.lifecycle || candidate.through).sort((a, b) => Number(b.changed) - Number(a.changed))
    if (flows.length > MOST_FLOW_FILES) {
      const left = new Set(flows.slice(MOST_FLOW_FILES))
      candidates[node.id] = nodeCandidates.filter((candidate) => !left.has(candidate))
      const kinds = flows.some((candidate) => !candidate.lifecycle) ? 'life-cycle and caller' : 'life-cycle'
      problems.push(`${left.size} of the ${flows.length} ${kinds} test files found for ${node.symbol} were not run: ${MOST_FLOW_FILES} are run for one definition.`)
    }
  }
  const referenceTests = new Set(nodes.flatMap((node) => node.reference_sites?.filter((site) => site.context.length && isTestPath(site.path)).map((site) => site.path) ?? []))
  // What CI already ran and passed on this commit's own content, of the test files the proof would run at head (spec 098).
  // A job that tested a pull request's merge counts only where this commit holds the base it merged.
  held = await heldBases(cwd, head, hostedChecks)
  const leftToCi = (): Pick<ProofRequest, 'checks' | 'ciPassed'> => {
    if (checksMode === 'again') return {}
    const asked = [...new Set([...Object.values(candidates).flatMap((found) => found.map((candidate) => candidate.path)), ...changedTests, ...referenceTests])]
    return { checks: checksMode, ciPassed: passedAtHead(hostedChecks, head, asked, held) }
  }
  const nodeById = new Map(nodes.map((node) => [node.id, node]))
  const proved = new Set<string>()
  const proof = await (options.proof ?? runProof)({
    cwd,
    head,
    nodes: provable,
    candidates,
    runbook,
    diffs,
    doublePatterns: DOUBLE_PATTERNS,
    changedTests,
    referenceTests: [...referenceTests].slice(0, 8),
    prepareLockedRuby: options.prepareLockedRuby,
    ...leftToCi(),
    signal,
    onRun: (run) => {
      if (run.node) proved.add(run.node)
      const who = run.node ? (nodeById.get(run.node)?.symbol ?? run.node) : 'every candidate test'
      const testFileWord = run.tests.length === 1 ? 'file' : 'files'
      tracker.tick('map-proof', proved.size, `map-proof: ${run.kind} run for ${who}: ${run.tests.length} test ${testFileWord} requested; ${run.outcome ?? 'inconclusive'}${run.not_run ? `: ${run.not_run}` : ''}`)
    },
  })
  halt('map-proof')
  const removedTests = removedTestsOf(diffs, [...new Set(nodes.filter((node) => node.kind !== 'test').map((node) => node.symbol))])
  tested = { runs: proof.runs, ...(proof.notRun?.length ? { not_run: proof.notRun } : {}), ...(proof.passedInCi?.length ? { passed_in_ci: proof.passedInCi } : {}), ...(removedTests.length ? { removed_tests: removedTests } : {}) }
  const statusOf = new Map(meta.files.map((file) => [file.path, file.status]))
  const testAnchors = scan.anchors.filter((anchor) => anchor.kind === 'test' || testFiles.has(anchor.path)).map(({ id, status }) => ({ id, ...(status ? { status } : {}) }))
  if (proof.refused) problems.push(`Tests did not run: ${proof.refused}`)
  else if (!proof.clean) problems.push('The checkout was not clean after the test runs.')
  const postProofText = new Map<string, string>()
  for (const node of nodes) {
    if (node.kind === 'test') node.facts.proof = { value: 'not-applicable', evidence: 'a test itself' }
    else if (node.kind === 'function' && node.facts.effect.value === 'text') {
      node.facts.proof = { value: 'not-applicable', evidence: 'only comments or whitespace changed' }
    }
    const answer = proof.nodes[node.id]
    if (answer) node.facts.proof = { value: answer.value, evidence: answer.evidence }
    node.tests = nodeTestsOf({
      node,
      candidates: candidates[node.id] ?? [],
      definitions: holding.get(node.id) ?? [],
      testAnchors,
      ...(answer ? { proof: answer } : {}),
      runs: proof.runs,
      findings: proof.findings,
      status: (path) => statusOf.get(path),
      diffs,
      removed: removedTests,
      isLifecycleTest: isLifecycleCached,
    })
    if (answer?.observedBy.some((path) => changedTestSet.has(path))) node.extras.testChangedWithIt = true
    const mine = new Set((candidates[node.id] ?? []).map((candidate) => candidate.path))
    for (const site of node.reference_sites ?? []) if (referenceTests.has(site.path)) mine.add(site.path)
    node.runs = proof.runs.filter((run) => run.node === node.id || (!run.node && run.kind === 'baseline' && run.tests.some((test) => mine.has(test))))
    // A test that fails with the change in place is said on the node. It is a break, and high, only when the proof
    // showed the change is why: the test passes once the definition is put back.
    const minePaths = [...mine]
    for (const finding of proof.findings) {
      if (minePaths.some((path) => finding.text.startsWith(`${path} `))) node.findings.push(finding)
    }
    if (answer?.brokenTests?.length) {
      const files = answer.brokenTests.map((path) => `\`${path}\``).join(', ')
      node.extras.broken = `It breaks ${files}: ${answer.brokenTests.length === 1 ? 'that test passes' : 'those tests pass'} without this change and ${answer.brokenTests.length === 1 ? 'fails' : 'fail'} with it`
      node.findings.push({ rule: 'breaks-test', text: answer.evidence, by: 'proof' })
    }
    // Rule 10 needs the condition on in a test that observes it, and the off path held by an unchanged life-cycle test
    // that ran and still passed with the change undone: one never run, failing or cut short holds nothing.
    if (node.facts.exposure.value === 'nobody-yet' && answer) {
      const flagSet = new Set(node.conditions.map((condition) => condition.name))
      const turnsOn = (path: string) => {
        if (flagSet.size === 0) return false
        let text = postProofText.get(path)
        if (text === undefined) {
          text = readOr(join(cwd, path)) ?? ''
          postProofText.set(path, text)
        }
        for (const pattern of config.flags.testOn) {
          const matched = text.match(rx(pattern))?.groups?.flag
          if (matched !== undefined && flagSet.has(matched)) return true
        }
        return false
      }
      node.extras.conditionOnProven = answer.observedBy.some(turnsOn)
      node.extras.offPathProven = (candidates[node.id] ?? []).some((candidate) => candidate.lifecycle && !candidate.changed && answer.stillPass.includes(candidate.path))
    }
  }
  // Strict CI receipts at this exact commit say tests ran where no local test could answer:
  // such a part is `ci-passed`, never more than that.
  for (const [index, node] of applyCiPassed({ nodes, checks: hostedChecks, head, files: meta.files, held }).nodes.entries()) nodes[index] = node
  // The model checks are proof too: of a model's own lines, and words beside the level of each file it models.
  if (options.checkModel) await checkMissingModels(pairs, { cwd, head, changed: changedPaths, signal }, modelChecks, options.checkModel,
    (done, line) => tracker.tick('map-proof', provable.length + done, `map-proof: ${line}`), problems)
  halt('map-proof')
  applyModelChecks(nodes, modelChecks, modelPaths)
  tracker.end('map-proof', proof.refused ? `map-proof: no test ran: ${proof.refused}` : undefined)
  save('graph.json', graphOf(nodes))

  // 4. The floor: a table over the four facts.
  tracker.start('risk-floor', nodes.length, `risk-floor: rating ${nodes.length} changed parts from what the tests showed`)
  const before = structuredClone(nodes)
  let events: RiskEvent[] = []
  let independentAnswer: string | null = null
  let applied = applyRiskEvents(before, events)
  tracker.end('risk-floor')

  // Units as they stand, for the Reviewer to read, name and reorganize.
  const texts = new Map<string, string | null>()
  // Every file mapped is read too, with no node in it, so a change of only comments or blank lines can be told apart.
  const mappedPaths = diffs.filter((file) => mapped.has(file.path)).flatMap((file) => [file.path, ...(file.oldPath ? [file.oldPath] : [])])
  const allTextPaths = [...new Set([...nodes.map((node) => node.path), ...nodes.flatMap((node) => node.callSites?.map((site) => site.path) ?? []), ...Object.values(scan.nodes).map((node) => node.path), ...mappedPaths])]
  await prefetchTexts(allTextPaths.flatMap((path) => [{ rev: head, path }, { rev: base, path }]))
  for (const path of allTextPaths) {
    texts.set(`head:${path}`, rawTextCache.get(`${head}:${path}`) ?? null)
    texts.set(`base:${path}`, rawTextCache.get(`${base}:${path}`) ?? null)
  }
  const source = (path: string, side: 'head' | 'base') => texts.get(`${side}:${path}`) ?? null
  // A file the scan listed with no language is one it has no parser for; a file it did not list is not said to be.
  const unparsed = [...mapped].filter((path) => scanned.ok && unparsedScanPaths.has(path))
  const shape = (list: ReviewNode[], layout?: Layout | null) => curate({ graph: graphOf(list), triage, diffs, source, scannedFiles: [...mapped], unparsed, ...(scanned.ok ? {} : { scanFailed: scanned.reason }), runsInRequest: (path) => !isNotRequestPath(path, config), ...(layout ? { layout } : {}) })
  let units = shape(applied.nodes)

  // 5. Review and reorganize the map, in one call: levels, questions, what to watch, claims, the story's words, and how
  // the map is shaped. Code checks every operation on the map; none of them sets a level.
  let words: StoryWords = meta.description.title ? { title: meta.description.title } : {}
  /** The Reviewer's answers to the user's questions, before the caps. */
  let answered: Answered | undefined
  let storyBy: 'model' | 'host' = 'host'
  const assessed = applied.nodes.filter((node) => node.level?.current !== 'safe' || node.hosts_condition).length
  halt('risk-model')
  tracker.start('risk-model', model ? 1 : 0, model ? `risk-model: the Reviewer is reading ${assessed} changed part${assessed === 1 ? '' : 's'} to see whether anything breaks, and reorganizing the map` : 'risk-model: no model')
  let proofCoverage: ReviewNeeds['proofCoverage']
  let proofOnly = false
  const hasContract = changedPaths.some((path) => /^_specs\/\d{3}-[^/]+\/proof-coverage\.json$/.test(path))
  const baselineFailed = proof.runs.some(run => run.kind === 'baseline' && (run.outcome !== 'passed' || run.exit_code !== 0 || run.not_run || run.failed.length))
  if (model && options.verifyCoverage && hasContract && proof.clean && !proof.refused && !baselineFailed && runbook.some(book => book.report?.runner === 'node')) {
    const verified = await attempt(() => verifyProofCoverage({ cwd, base, head, paths: changedPaths, signal, ask: async (prompt) => (await model({ pass: 'review', system: 'Verify the committed proof coverage contract. Return only the requested JSON.', prompt, signal })) ?? '' }))
    halt('risk-model')
    if ('value' in verified) proofCoverage = verified.value
    proofOnly = Boolean(proofCoverage)
  }
  const measuredNeeds = () => needsFacts({ nodes: applied.nodes, runs: proof.runs, files: meta.files, checks: modelChecks, monitoring: Boolean(options.monitoring?.length), specs: pairs.map(({ spec }) => spec), onlyUnread, ...(proof.passedInCi?.length ? { passedInCi: proof.passedInCi } : {}), ...(proofOnly && proofCoverage ? { proofCoverage } : {}) })
  if (!model) tracker.skip('risk-model', 'no model to ask: levels stay at their floors and the story is written from the facts')
  else {
    const { parts: code, rest: otherCode } = changedCode(diffs, nodes, mapped)
    const mappedIds = new Set(nodes.map((node) => node.id))
    const directCallees = new Set(scan.edges.filter((edge) => mappedIds.has(edge.from) && edge.relationship === 'calls').map((edge) => edge.to))
    const context: ContextEntry[] = Object.values(scan.nodes)
      .filter((entry) => !mappedIds.has(entry.id) && entry.kind !== 'test' && !testFiles.has(entry.path))
      .sort((a, b) => Number(directCallees.has(b.id)) - Number(directCallees.has(a.id)) || a.path.localeCompare(b.path) || a.startLine - b.startLine)
      .map((entry) => ({ symbol: entry.symbol, path: entry.path, lines: [entry.startLine, entry.endLine], ...(directCallees.has(entry.id) ? { direct: true } : {}) }))
    const zones = graphOf(applied.nodes).zones
    const ratingEvidence = measuredNeeds().evidence
    // A large change is read in areas first, by one scout per area side by side, and the Reviewer reads what they found
    // (spec 086). A small change has none.
    const large = isLarge(triage.totals)
    const areas = large ? scoutAreas(applied.nodes) : []
    let scouts: ScoutReport[] | null = null
    if (areas.length) {
      const who = areas.length === 1 ? 'a scout is' : `${areas.length} scouts are`
      tracker.tick('risk-model', 0, `risk-model: ${who} reading the riskiest areas of this large change side by side, before the Reviewer`)
      const appliedById = new Map(applied.nodes.map((node) => [node.id, node]))
      const ask = (area: ScoutArea) => model({ pass: 'scout', ...scoutRequest(area, { nodes: applied.nodes, code, byId: appliedById }), signal, cwd, reads: SCOUT_READS })
      scouts = await runScouts(areas, ask)
      halt('risk-model')
      if (!scouts) tracker.tick('risk-model', 0, 'risk-model: no model could be asked to scout this large change, so the Reviewer reads it alone')
      else {
        save('scouts.json', scouts)
        const notice = notReadNotice(scouts)
        if (notice) problems.push(notice)
        // The files where a scout says the change breaks are read at head, so the Reviewer is shown the code there.
        const scoutBreakPaths = scouts.flatMap((report) => (report.read ? report.breaks.map(({ path }) => path) : []))
        await prefetchTexts(scoutBreakPaths.map((path) => ({ rev: head, path })))
        for (const path of scoutBreakPaths) {
          if (!texts.has(`head:${path}`)) texts.set(`head:${path}`, rawTextCache.get(`${head}:${path}`) ?? null)
        }
      }
    }
    // The author's own words go with it, from the description the review was read with (spec 086).
    const described = meta.description.body ? { description: meta.description.body } : {}
    const projectChecks = checkLessons(options.history?.() ?? [], head, applied.nodes)
    const request = reviewRequest({ source, hostedChecks, ratingEvidence, triage, title: meta.description.title, projectChecks, ...described, files: meta.files, diffs, onlyUnread, nodes: applied.nodes, units: units.units, code, otherCode, context, modelChecks, ...(propertyChecks.length ? { propertyChecks } : {}), ...(zones?.length ? { zones } : {}), ...(options.monitoring?.length ? { monitoring: options.monitoring } : {}), ...(large ? { large } : {}), ...(scouts ? { scouts } : {}) })
    changedCodeCut = request.changedCodeCut
    problems.push(...request.cut.map((cut) => `Left out of what the Reviewer read: ${cut}`))
    const kindAdvice = proofOnly ? '\nThe separate committed coverage verification accepted this proof-only change. Classify it as state-machine, not feature or unclear; assess all scores, safety and missing proof independently.' : ''
    // Separate, empty sessions. Neither reviewer reads the other's answer. A failed second opinion is not a failed assessment.
    const draftAdvice = options.independent ? '\nFor demonstrated mid/high regressions, include a concise trigger and impact in evidence, a concrete fix in suggest, and a whole changed line as one change witness in grounding.trace. Never invent an event to offer a suggestion.' : ''
    const [asked, opinion] = await Promise.all([
      attempt(() => model({ pass: 'review', system: request.system + kindAdvice + draftAdvice, prompt: request.prompt, signal })),
      options.independent && diffs.some(file => file.hunks.length)
        ? attempt(() => model({ pass: 'review', ...independentRequest(graphOf(nodes), diffs), signal }))
        : null,
    ])
    if (opinion && 'value' in opinion) independentAnswer = opinion.value
    if (opinion && 'failed' in opinion) problems.push('The independent review could not run. No second opinion is available.')
    // A call the signal stopped is the review stopping, not the model failing.
    halt('risk-model')
    const text = 'value' in asked ? asked.value : null
    if ('failed' in asked) {
      problems.push(`The Reviewer could not be asked: ${asked.failed}. Levels stay at their floors.`)
      tracker.skip('risk-model', `the Reviewer could not be asked (${asked.failed}): levels stay at their floors`)
    } else if (text == null) tracker.skip('risk-model', 'the model gave no answer: levels stay at their floors')
    else {
      const answer = readReviewAnswer(text, { nodes: applied.nodes, units: units.units, claims: triage.claims })
      const said = (problem: string) => `From the Reviewer: ${problem}`
      problems.push(...answer.problems.map(said))
      const settled = new Map(answer.claims.map((claim) => [claim.text, claim]))
      // A part the Reviewer adds is checked against the diff and the scan, then rated by its floor and the events, as every part is.
      const adds = answer.map.flatMap((op) => (op.op === 'add' ? [op] : []))
      if (adds.length) {
        await prefetchTexts(adds.map((op) => ({ rev: op.side === 'base' ? base : head, path: op.path })))
        for (const op of adds) {
          if (!texts.has(`${op.side}:${op.path}`)) {
            texts.set(`${op.side}:${op.path}`, rawTextCache.get(`${op.side === 'base' ? base : head}:${op.path}`) ?? null)
          }
        }
      }
      const added = adds.length
        ? addedParts(answer.map, {
            nodes,
            diffs,
            scanned: Object.values(scan.nodes).map((entry) => ({ symbol: entry.symbol, path: entry.path, lines: [entry.startLine, entry.endLine] })),
            source,
            runsInRequest: (path) => !isNotRequestPath(path, config),
          })
        : { nodes: [], problems: [] }
      problems.push(...added.problems.map(said))
      const pathOf = new Map([...nodes, ...added.nodes].map((node) => [node.id, node.path]))
      const allowed = answer.events.filter((event, index) => {
        const path = pathOf.get(event.node)
        if (!path || !isModel(path) || (event.level !== 'high' && !event.critical)) return true
        problems.push(said(`events[${index}] on ${event.node} was refused: ${path} is a TLA+ model, which nothing runs in production, so it is never high or critical.`))
        return false
      })
      events = [...events, ...allowed]
      applied = applyRiskEvents([...before, ...added.nodes], events, source)
      const rejectedRisk = applied.rejected.some(({ event }) => event.by === 'model' && event.level === 'high')
      if (rejectedRisk) {
        // Words have no citation links of their own: fall back to measured facts when their premise was rejected.
        answer.words = {}
        answer.map = answer.map.filter((op) => op.op !== 'describe' && op.op !== 'zone').map((op) =>
          op.op === 'unit' || op.op === 'merge' || op.op === 'add' ? { ...op, title: undefined, what: undefined } : op)
        for (const node of applied.nodes) delete node.told
        problems.push(said('Unsupported high-risk claims were rejected; narrative descriptions were replaced by measured facts.'))
      }
      if (!rejectedRisk) triage = { ...triage, claims: triage.claims.map((claim) => settled.get(claim.text) ?? claim) }
      const title = answer.words.title ?? words.title
      const told: StoryWords = { ...words, ...answer.words, ...(title ? { title } : {}) }
      if (answer.map.length) {
        const reshaped = reshapeMap({
          nodes: applied.nodes,
          units: units.units,
          ops: answer.map,
          added: new Set(added.nodes.map((node) => node.id)),
          claims: triage.claims,
          alone: standsAloneIn({ graph: graphOf(applied.nodes), triage, scannedFiles: [...mapped] }),
          ...(zones?.length ? { zones } : {}),
        })
        problems.push(...reshaped.problems.map(said))
        for (const [zone, name] of Object.entries(reshaped.zones)) zoneNames.set(zone, name)
        applied = { ...applied, nodes: reshaped.nodes }
        const next = shape(applied.nodes, reshaped.layout)
        words = carryWords({ ...told, units: { ...reshaped.words, ...told.units } }, reshaped.groups, next.units)
        units = next
      } else {
        const next = shape(applied.nodes)
        words = carryWords(told, units.units, next.units)
        units = next
      }
      answered = answer.needs
      if (rejectedRisk && answered) {
        delete answered.scores.safety
        delete answered.missing
      }
      storyBy = rejectedRisk ? 'host' : 'model'
      tracker.end('risk-model')
    }
  }
  save('risk-events.jsonl', events.map((event) => JSON.stringify(event)).join('\n') + (events.length ? '\n' : ''))
  save('triage.json', triage)

  // 6. The units, in the same shape at every level.
  tracker.start('shape', 1, `shape: grouping the changed parts into ${units.units.length} to read`)
  save('units.json', units)
  tracker.end('shape')

  // 7. The story.
  tracker.start('story', 1, 'story: writing what you will read')
  let story = renderStory({ triage, graph: graphOf(applied.nodes), units, words })
  save('story.md', story)
  save('story-words.json', words)
  tracker.end('story')

  // 8. One blind check, then rules: ask the reviewer, or note that it was told badly. It changes no level and never loops.
  const blind: BlindRecord = { ran: false, answer: null, check: null, actions: [], openQuestions: [] }
  halt('blind-check')
  if (!model) {
    blind.note = 'no model to ask'
    tracker.skip('blind-check', 'no model to ask')
  } else {
    tracker.start('blind-check', 1, 'blind-check: a second model reads the finished review as someone who knows nothing else')
    const asked = await attempt(() => runBlindCheck(model, { story, units: units.units }, signal))
    halt('blind-check')
    const checked = 'value' in asked ? asked.value : null
    blind.answer = checked?.answer ?? null
    blind.check = checked?.check ?? null
    if (!checked?.check) {
      blind.note =
        'failed' in asked
          ? `the checker failed (${asked.failed}), so the check did not run`
          : 'the checker gave no answer that could be read, so the check did not run'
      problems.push('failed' in asked ? `The blind check failed: ${asked.failed}. It counts as not run.` : 'The blind check gave no answer that could be read. It counts as not run.')
      tracker.skip('blind-check', blind.note)
    } else {
      blind.ran = true
      blind.openQuestions = checked.openQuestions
      blind.actions = checked.actions
      units = withBlindQuestions(units, checked)
      story = renderStory({ triage, graph: graphOf(applied.nodes), units, words, blind: checked.check, actions: blind.actions })
      save('units.json', units)
      save('story.md', story)
      tracker.end('blind-check')
    }
  }
  save('blind-check.json', blind)
  // The user's five questions, held to what the review measured once every level is final. They set no level. They are
  // never optional: what the answer lacked is asked again, narrowly, up to the tries (spec 063).
  const dropped: string[] = []
  let askedForRatings = false
  const askRatings: AskRatings | undefined = model
    ? async ({ system, prompt, attempt: attemptNumber, of }) => {
        halt('confirm-ratings')
        const now = `confirm-ratings: confirming missing ratings with the reviewer (attempt ${attemptNumber} of ${of})`
        if (askedForRatings) tracker.say(now)
        else tracker.start('confirm-ratings', 1, now)
        askedForRatings = true
        const asked = await attempt(() => model({ pass: 'review', system: system + (proofOnly ? '\nVerified proof-only changes are state-machine, not feature or unclear.' : ''), prompt, signal }))
        if (signal.aborted) throw stopped()
        return 'value' in asked ? { text: asked.value } : asked
      }
    : undefined
  const finalFacts = measuredNeeds()
  const decisionContext = { base, nodes: applied.nodes, units: units.units, runs: proof.runs, checks: modelChecks }
  const rating = await rateNeeds({
    ...(answered ? { answered } : {}),
    facts: finalFacts,
    head,
    review: story,
    ...(options.monitoring?.length ? { monitoring: options.monitoring } : {}),
    tries: options.ratingTries ?? DEFAULT_RATING_TRIES,
    ...(askRatings ? { ask: askRatings } : {}),
    locations: placesIn(applied.nodes),
    decisionContext,
    problems: dropped,
  })
  needs = rating.needs
  notRated = rating.notRated
  const decision = needs?.decision ?? evaluateProofDecision({ head, facts: finalFacts, ...decisionContext })
  const answer = deployAnswer(units.units, words.answer, modelChecks, changesOnlyModels(changedPaths, modelPaths) ? { models: changedPaths } : undefined)
  if (changedCodeCut) answer.why += ` ${CHANGED_CODE_LIMIT}`
  const completeReview = scanned.ok && !scan.coverage.truncated && !changedCodeCut && storyBy === 'model' && blind.ran && !blind.openQuestions.length && answer.deploy === 'safe'
  if (completeReview && needs?.kind === 'state-machine' && !needs.missing && !notRated && proofCoverage) needs = { ...needs, proofCoverage }
  problems.push(...dropped.map((problem) => `From the Reviewer: ${problem}`))
  const graph = graphOf(applied.nodes)
  if (options.independent && model) {
    const rejected = new Set(applied.rejected.map(({ event }) => event))
    const drafts = reviewSuggestions(graph, diffs, independentAnswer, events.filter(event => !rejected.has(event)))
    if (drafts.length) graph.suggestions = drafts
  }
  save('graph.json', graph)
  if (applied.rejected.length) save('rejected-events.json', applied.rejected)
  if (askedForRatings) {
    tracker.end('confirm-ratings', notRated ? 'confirm-ratings: some ratings are still missing' : undefined)
  } else {
    tracker.skip('confirm-ratings', notRated?.why ?? 'the review already has its required ratings')
  }
  return { triage, graph, units, story, blind, rejected: applied.rejected, problems, progress: tracker.progress(), storyBy, answer, decision, ...(needs ? { needs } : {}), ...(notRated ? { notRated } : {}) }
}

/** @deprecated Use changeReview. Older integrations and saved replays import this name. */
export { changeReview as reviewChange }

/** What the blind check leaves on the units: its questions, each on the unit it was asked of. It changes no level. */
function withBlindQuestions(units: Units, outcome: Pick<ReturnType<typeof blindActions>, 'questions'>): Units {
  const byUnit = new Map<string, Question[]>()
  for (const entry of outcome.questions) {
    const list = byUnit.get(entry.unit)
    if (list) list.push(entry.question)
    else byUnit.set(entry.unit, [entry.question])
  }
  const next = units.units.map((unit) => {
    const asked = byUnit.get(unit.id)
    if (!asked?.length) return unit
    const existing = new Set(unit.questions.map((have) => have.text))
    return { ...unit, questions: [...unit.questions, ...asked.filter((question) => !existing.has(question.text))] }
  })
  return { ...units, units: next }
}
