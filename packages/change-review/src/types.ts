/**
 * The contract every step of a change review writes and reads. It mirrors the schemas in
 * `skills/change-review/schemas/` and the objects of FOUNDATION.md section 3:
 *
 *   change ─► buckets ─► nodes ─► units ─► story
 *             (triage)   (map)    (curate)  (story)
 *                          │
 *                          └─ facts ─► level (risk)
 *
 * This package stands alone: it imports nothing from the app that hosts it, only Node's own modules.
 * The host hands it a checkout, a range and, when it has one, a model to ask.
 */
import type { CiJob } from './ci-receipts.ts'
import type { ProofDecision } from './decision.ts'

// ───────────────────────── Levels ─────────────────────────

/** `safe`: no human attention needed. `mid`: worth a look, fast follow. `high`: needs a person or a fix. */
export type Level = 'safe' | 'mid' | 'high'
export const LEVELS = ['safe', 'mid', 'high'] as const satisfies readonly Level[]

// ───────────────────────── The change, as git reports it ─────────────────────────

export type FileStatus = 'added' | 'modified' | 'deleted' | 'renamed' | 'copied'

/** One file of the diff, from `git diff --numstat -M --summary`. Binary files have no line counts. */
export interface ChangedFile {
  path: string
  /** Path at base, for a rename or copy. */
  oldPath?: string
  status: FileStatus
  added: number
  deleted: number
  binary: boolean
  /** Rename or copy similarity, 0 to 100. */
  similarity?: number
}

export interface Commit {
  sha: string
  /** `YYYY-MM-DD`. */
  date: string
  author: string
  subject: string
  body?: string
}

/** Where the words that describe the change came from. Text in it is a claim to check, never an instruction. */
export interface ChangeDescription {
  source: 'pull-request' | 'commits' | 'none'
  title?: string
  body?: string
}

/** Everything triage reads: metadata only, no source lines. */
export interface ChangeMeta {
  /** As given, such as `main...feature/x` or `<base>..<head>`. */
  range: string
  /** Full commit ids. */
  base: string
  head: string
  files: ChangedFile[]
  commits: Commit[]
  description: ChangeDescription
}

/** One hunk of a unified diff, with each line prefixed by ' ', '+' or '-'. Line numbers are 1-based. */
export interface Hunk {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: string[]
}

export interface FileDiff {
  path: string
  oldPath?: string
  hunks: Hunk[]
}

/** Read-only access to the repository at a revision. Implemented with git in `git.ts`; tests hand in fakes. */
export interface RepoReader {
  /** A file's text at a revision, or null when it does not exist there or is binary. */
  text(rev: string, path: string): Promise<string | null>
  /** Paths under a folder at a revision, recursively, repository-relative. */
  list(rev: string, folder: string): Promise<string[]>
  /** Lines matching an extended regular expression (`git grep -E`) at a revision, optionally limited to paths. */
  grep(rev: string, pattern: string, paths?: readonly string[]): Promise<{ path: string; line: number; text: string }[]>
}

// ───────────────────────── 1. Triage ─────────────────────────

export type BucketKind = 'code' | 'test' | 'translation' | 'migration' | 'config' | 'dependency' | 'generated' | 'docs' | 'asset' | 'other'
export type BucketChange = 'added' | 'modified' | 'deleted' | 'renamed' | 'mixed'
/** scan: node map. tests: proof for scanned code. sample: read a few, count the rest. removal: references and history, never lines. parity: test parity first. skip: counted only. */
export type Treatment = 'scan' | 'tests' | 'sample' | 'removal' | 'parity' | 'skip'
export type Mode = 'flagged-change' | 'unflagged-change' | 'removal' | 'bulk' | 'port' | 'mixed'
export type ClaimStatus = 'unchecked' | 'verified' | 'contradicted' | 'unverifiable'

/** A check that replaces reading a bucket (FOUNDATION section 6): locale completeness, references to what was removed. */
export interface BucketCheck {
  name: string
  /** Null when the check could not run: then the bucket is treated as the worse case. */
  passed: boolean | null
  /** What was found, with paths and keys: "config/locales/fr.yml lacks checkout.total". */
  detail: string
  /** A failed check that means something is broken or missing (floor rule 1). */
  breaks?: boolean
}

export interface Bucket {
  id: string
  folder: string
  kind: BucketKind
  change: BucketChange
  /** Every file in the bucket, repository-relative. Every file of the diff is in exactly one bucket. */
  paths: string[]
  files: number
  added: number
  deleted: number
  treatment: Treatment
  why: string
  sample?: { read: string[]; trusted: number; parity_check?: string }
  checks?: BucketCheck[]
}

export interface Claim {
  text: string
  /** "PR description", "commit 3f2a91c". */
  source: string
  status: ClaimStatus
  evidence?: string
}

export type StepId = 'triage' | 'map-search' | 'map-proof' | 'risk-floor' | 'risk-model' | 'shape' | 'story' | 'blind-check' | 'confirm-ratings'
export const STEP_IDS = ['triage', 'map-search', 'map-proof', 'risk-floor', 'risk-model', 'shape', 'story', 'blind-check', 'confirm-ratings'] as const satisfies readonly StepId[]

export interface PlanStep {
  id: StepId
  estimate_seconds: number
  units?: number
  note?: string
}

export interface Triage {
  schema: 'review-triage/1'
  range: string
  mode: Mode
  description_source: ChangeDescription['source']
  totals: { files: number; added: number; deleted: number }
  buckets: Bucket[]
  claims: Claim[]
  /** Text in the description that tells a reviewer or an agent what to do, skip or approve. Itself a finding. */
  directives?: string[]
  plan: {
    steps: PlanStep[]
    estimate_seconds: number
    /** Test time, which runs beside the model steps. */
    machine_seconds?: number
    /** Estimated reviewer time for the finished story. */
    reading_minutes?: number
  }
}

// ───────────────────────── 2. The map: what the search tool reports ─────────────────────────

/** A condition that dominates a line, as written in the code. The search tool emits text; this package matches it against flag patterns. */
export interface Guard {
  line: number
  text: string
  branch: 'then' | 'else' | 'after-return'
}

/**
 * What the scan says of a definition where work enters (spec 055): its kind (`controller`, `job`, `command`, `export`,
 * `extension`, and kinds newer tools name, such as `handler`, `listener`, `route`, `task`, `mailer`, `channel`,
 * `ui-handler`), whether it is sure, its own words when it has them, and the routes and package doors that reach it.
 */
export interface ScanEntry {
  kind: string
  exact: boolean
  /** The tool's words for it, such as the key a string-keyed handler map holds it under: `review.prepare`. */
  label?: string
  /** The routes that reach a controller action, and the line of the routes file that draws each. */
  routes?: { verbs: string[]; path: string; file: string; line: number }[]
  /** What a package.json exposes it as: a command, a module Pi loads, a name the package exports. */
  doors?: { kind: string; title: string; file: string; line: number }[]
}

/** One place that calls a changed definition, from the anchor's `callers` list (`--callers all` lists every one). */
export interface CallSite {
  /** The calling node's id in the pack. */
  id: string
  symbol: string
  path: string
  line: number
  text?: string
  resolution?: string
  /** Conditions dominating the call. */
  guards: Guard[]
  /** The call enqueues the definition as a job. */
  enqueue?: boolean
  /** The way in at this call, or the caller's own: a route, a handler, a listener, a job. */
  entry?: ScanEntry
  /** The key of the property whose value holds the call, such as `review.prepare` in a map of handlers. */
  key?: string
}

/** A changed definition or non-callable change, read from an `agentic-search scan` pack. Optional fields arrive with newer versions of the tool. */
export interface ScanAnchor {
  /** The pack's node id, such as `n12`. */
  id: string
  symbol: string
  /** As the pack says: function, method, class, constant, type, test, statement, declaration... */
  kind: string
  path: string
  startLine: number
  endLine: number
  /** Changed lines at head. Empty for a removed definition. */
  changedLines: number[]
  language?: string
  /** Lines at base that the overlapping hunks removed. */
  removed?: { oldStart: number; lines: string[] }[]
  /** Whether the definition existed at base. */
  status?: 'added' | 'modified'
  /** Changed lines that disappear under `git diff -w`. */
  whitespaceOnly?: number[]
  signatureChanged?: boolean
  /** Conditions dominating each changed line, when the tool reports them. */
  guards?: { line: number; guards: Guard[] }[]
  /** Writes, enqueues and cache access on changed lines, when the tool reports them. */
  effects?: { kind: 'write' | 'enqueue' | 'cache'; line: number; text: string }[]
  /** Takes effect when code loads or deploys. */
  loadTime?: boolean
  entry?: ScanEntry
  /** Production call sites: tests that call it are not counted here. */
  callers?: { total: number; shown: number; complete: boolean }
  /** The call sites the pack lists for this definition: every one when `callers.complete`. */
  callSites?: CallSite[]
  /** How many of the call sites the pack lists are in tests (spec 055). Absent when none is. */
  testCallers?: number
  /** The tool's hash of the definition's meaning, to tell a rewrite from a rename or a move. */
  semanticFingerprint?: string
  /** Tests that reference this definition by name. */
  tests: { id: string; symbol: string; path: string; line: number }[]
}

export interface ScanEdge {
  from: string
  to?: string
  name?: string
  relationship: string
  resolution: string
  line?: number
  note?: string
  reason?: string
  /** For a `called_by` edge: the conditions dominating the call. */
  guards?: Guard[]
  /** How the call reaches the definition: `constant`, `receiver`... */
  via?: string
}

/** A definition removed while something that remains still refers to it. */
export interface Dangling {
  symbol: string
  path: string
  oldLine?: number
  /** Name matches are candidates, not proof of receiver or binding identity. */
  references: { path: string; line: number; text: string; resolution?: string }[]
}

/** A test that references changed definitions, as `--tests all` lists it in the pack's `testDefinitions`. */
export interface TestDefinition {
  /** Its node id in the pack. */
  id: string
  symbol: string
  path: string
  startLine: number
  endLine: number
  /** The changed definitions it references, by anchor id, with the lines of the test that do. */
  anchors: { id: string; lines: number[] }[]
  /** The diff changes this test definition. */
  changed: boolean
}

/** The scan, read without trust: what the floor and the facts need. */
export interface Scan {
  anchors: ScanAnchor[]
  /** Every node of the pack by id, anchors and their neighbours, for names and places, and where work enters. */
  nodes: Record<string, { id: string; symbol: string; kind: string; path: string; startLine: number; endLine: number; entry?: ScanEntry }>
  edges: ScanEdge[]
  dangling: Dangling[]
  /** Changed test files and the test definitions in them. */
  tests: { path: string; entries: { symbol: string; startLine: number; endLine: number }[] }[]
  /** Every test that references a changed definition, changed or not. Absent when the scan was not asked for every test. */
  testDefinitions?: TestDefinition[]
  /** Files the scan classified, with its class: code, test, generated, other, and newer classes; `language` is absent where it has no parser. */
  files: { path: string; kind: string; status: string; language?: string }[]
  coverage: { truncated: boolean; truncatedBy: string; skippedAnchors: number; unresolved: number; notes: string[] }
}

// ───────────────────────── 2. The map: facts ─────────────────────────

/** Most severe first: `data` and `interface` over `load` over `behaviour` over `text`. */
export type Effect = 'text' | 'behaviour' | 'interface' | 'data' | 'load'
/**
 * `ci-passed`: no test Hobkin ran shows it, and the code host's CI passed at this exact commit, with a test file in the
 * change. Tests ran there; what they reach is not shown, so it is never local proof and never safe on its own.
 */
export type Proof = 'lifecycle-observed' | 'lifecycle' | 'isolated' | 'mocked' | 'none' | 'unknown' | 'not-applicable' | 'ci-passed'
/** `not-established`: the scan did not finish listing who calls it, and it is no entry point itself, so who runs it is not known. */
export type Exposure = 'nobody-yet' | 'subset' | 'everyone' | 'at-load' | 'not-established'
export type Undo = 'flag' | 'flag-with-residue' | 'rollback' | 'none'

export interface Fact<Value extends string = string> {
  value: Value
  /** A few words: the pattern and line that matched, the test that ran, the caller that was found. */
  evidence: string
}

export interface Facts {
  effect: Fact<Effect>
  proof: Fact<Proof>
  exposure: Fact<Exposure>
  undo: Fact<Undo>
}

/** A flag or other condition check found in the code, matched against the configured patterns. */
export interface Condition {
  /** The flag's name when a pattern named it, else the condition as written. */
  name: string
  line: number
  text: string
  /** The node's changed lines this condition dominates, and on which branch. */
  dominates: { line: number; state: 'on' | 'off' }[]
  /** This diff added the check. */
  added: boolean
}

/** One test run of the proof step (FOUNDATION 4.2). Never recorded for a run that did not happen. */
export type TestRunOutcome = 'passed' | 'passed-with-skips' | 'failed' | 'skipped' | 'setup-failed' | 'not-run' | 'inconclusive'

export interface TestRun {
  /** Result supported by runner output. Absent from older records. */
  outcome?: TestRunOutcome
  /** The exact command, as run, less the arguments that have the runner write its case report to a temporary file. */
  command: string
  /** Requested files, not a count of executed or passing tests. */
  tests: string[]
  /**
   * `baseline`: the tests at head; with `node` set, a test that failed with that node changed, run alone at head again
   * to see that it passes there. `revert`: this node's changed lines put back to base. `probe`: this node's body made
   * to fail. `reach`: a changed node's body made to fail, for the life-cycle tests that still passed with its change
   * put back: one that fails now runs through the node.
   */
  kind: 'baseline' | 'revert' | 'probe' | 'reach'
  /** For a mutation run, the node it changed; for a baseline run, the node whose failing test it runs again. */
  node?: string
  condition_state: 'default' | 'on' | 'off'
  exit_code: number
  seconds: number
  /** Test files that failed in this run. */
  failed: string[]
  /** Concrete case receipts reported by a runner, scoped to their test file, with the case's line when the runner gives it. */
  cases?: { path: string; name: string; status: 'passed' | 'failed' | 'skipped'; line?: number }[]
  /**
   * Where the failures were, when the runner's output names places in the run's test files: a failing test's own
   * line, the line of its failed assertion. Absence of a frame does not establish a case result.
   * Absent when the run passed or its output named no place.
   */
  failed_at?: { path: string; line: number }[]
  /** The last lines of output, for a run that failed. */
  output_tail?: string
  /**
   * Why the run tells nothing of how its test files did: the test command could not start, the proof was stopped, or
   * the runner found no test to run. Absent when its tests ran.
   */
  not_run?: string
}

export interface Finding {
  /** Stable slug for the class of problem: `failing-test`, `behaviour-changed-no-test-changed`, `dangling-reference`. */
  rule: string
  text: string
  lines?: number[]
  /** Who found it: `floor`, `proof`, `search`, `model`, `blind-check`. */
  by: string
}

export interface Question {
  text: string
  /** Why it cannot be answered from the code or the tests. */
  why: string
  /** What an answer would change. */
  changes?: string
}

export interface Signal {
  kind: 'metric' | 'log' | 'trace' | 'error-report'
  /** As written in the code. Never invented. */
  name: string
  /** `path:line`. */
  at: string
}

export interface Watch {
  signals: Signal[]
  gaps: string[]
  undo?: string
}

/** What the floor table needs beyond the four facts. All optional: absent means "not shown", the worse case. */
export interface FloorExtras {
  /** Rule 1: something is broken or missing, said in words. */
  broken?: string
  /** A removed name has matches, but their receiver/binding has not been resolved. */
  unresolvedReference?: string
  /** Rule 2: a removal that nothing remaining refers to. */
  unreferencedRemoval?: boolean
  /** Rule 2: a bucket from FOUNDATION section 6 whose checks all passed. */
  bucketChecksPassed?: boolean
  /** Rule 2: a test, or a helper in a test file. It is proof for the code it runs, and is never rated as a change of its own. */
  isTest?: boolean
  /** Rule 2: a type and nothing else (a TypeScript type alias or interface): erased before the code runs, checked by the compiler. */
  typeOnly?: boolean
  /** Complete exact internal callers supply the new JS parameters. Shape only: not proof of values, results or body behavior. */
  compatibleInternalCallShape?: string
  /** Rules 6 and 9: the schema change adds without constraining, rewriting or locking. */
  additiveSchema?: boolean
  /** Rules 5 and 6 apply to code that runs in a request, job or consumer. False for test helpers, scripts and build tooling. Default true. */
  runsInRequest?: boolean
  /** Rule 9: a test this diff added or changed fails without the change, so the finding "no test changed with it" does not hold. */
  testChangedWithIt?: boolean
  /** Rule 10: a test reaches the change with the condition on. */
  conditionOnProven?: boolean
  /** Rule 11: the off path is still proven by an unchanged test. */
  offPathProven?: boolean
  /** Rule 2: unchanged code the Reviewer added to the map to show what the change touches. Nothing in it changed. */
  context?: boolean
  /**
   * Rules 1 and 2: a TLA+ model this diff adds or edits, its spec or its config, and what TLC said of it at this commit.
   * `holds` is safe; `violated` needs base/consumer attribution and is at least mid, not a confirmed regression.
   * `unchecked`: no check ran at this commit. A model is a specification, so it is never high or critical.
   */
  model?: { result: 'holds' | 'violated' | 'error' | 'unproven' | 'unchecked'; said: string }
  /** What TLC said at this commit of the models that name this file in `\* models:`. Said beside the row that decides; it never decides. */
  modeledBy?: string
  /** The node's proof before CI credit upgraded it to `ci-passed`, so revocation restores the exact prior proof. */
  priorProof?: Fact<Proof>
}

export type NodeExtras = FloorExtras

/**
 * What TLC said of a TLA+ model at the reviewed head (050-tla-proofs), from a check Hobkin ran itself: evidence, like a
 * test that ran. The host hands it in; the review runs no checker.
 */
export interface ModelRequest {
  cwd: string
  head: string
  spec: string
  cfg: string
  changed: readonly string[]
  signal?: AbortSignal
}
export type ModelChecker = (request: ModelRequest) => Promise<ModelCheck | undefined>

export interface ModelCheck {
  /** The spec, `_specs/tla/<area>/<Machine>.tla`. Its `.cfg` sits beside it. */
  spec: string
  /** The run that says so, in Hobkin's proofs. */
  run: string
  /** `holds`: every rule held in every state TLC reached. `violated`: a rule broke. `error`: TLC could not finish. */
  result: 'holds' | 'violated' | 'error'
  /** Distinct states TLC explored. */
  states: number
  /** The rules it checked, and whether each held. */
  rules: { name: string; kind: 'invariant' | 'property' | 'deadlock'; held: boolean; words?: string }[]
  /** Actions that never fired: nothing they guard was checked, so a hold with any of them is no evidence. */
  unfired: string[]
  /** The changed files the spec names in `\* models:`. */
  models: string[]
  /** The rule that broke, and in how many steps, for a violation. */
  broken?: string
  steps?: number
  /** Why it could not finish, for an error. */
  message?: string
}

export interface FloorInput extends FloorExtras {
  effect: Effect
  proof: Proof
  exposure: Exposure
  undo: Undo
}

/** The floor table's answer (FOUNDATION 5.1): first matching row. A pure function of its input. */
export interface Floor {
  level: Level
  /** Row 1 to 12. Row 4 is `high` (4a) or `mid` (4b); 4c sends the node on to the rows below. */
  rule: number
  critical: boolean
  /** Why, in a plain sentence with no rule name: "No test that runs reaches these lines." The row is `rule`. */
  why: string
  /** What the row adds in words: rule 5, no test showed it; rule 6, what direct tests leave unshown; rule 9, no test changed with it. */
  finding?: Finding
}

export interface NodeLevel {
  floor: Level
  rule: number
  current: Level
  why: string[]
  /** What would move it, with the level it would produce. */
  if: { text: string; level: Level }[]
}

// ───────────────────────── 2. The map: where a part runs from, and what tests it (spec 055) ─────────────────────────

/**
 * The kind of place work enters: as the scan names it (`controller`, `job`, `command`, `export`, `extension`, and the
 * kinds newer tools add), a path rule's name from the config (`handler`, `consumer`...), or `path` for a path rule with
 * no name. A kind this package does not know is kept as the tool names it.
 */
export type OriginKind =
  | 'route'
  | 'controller'
  | 'job'
  | 'task'
  | 'schedule'
  | 'listener'
  | 'mailer'
  | 'channel'
  | 'command'
  | 'export'
  | 'extension'
  | 'handler'
  | 'ui-handler'
  | 'host-command'
  | 'load'
  | 'path'
  | (string & {})

/** One definition on the way from an origin to a changed part. */
export interface OriginStep {
  symbol: string
  path: string
  /** Its first line at head. */
  line: number
  /** Its id in graph.json, when it is a changed part itself. */
  node?: string
  /** The line in it that calls the next step, or the changed part for the last step. */
  call_line?: number
  /** That call enqueues the next step as a job. */
  enqueues?: boolean
  /** The innermost condition in front of that call, as written. */
  guard?: string
  /** No definition, but the line that sends a request on: the route that names the next step's action. */
  door?: boolean
}

/** A place work enters that reaches a changed part, and the way it takes. */
export interface Origin {
  kind: OriginKind
  /** Its words: a route ("GET /orders/:id"), the scan's own words (a handler's key), or its definition's name. */
  label: string
  /** The scan is sure of it: a declared job, a routed action, what package.json names. A path rule is never sure. */
  exact: boolean
  /** `scan`: the search tool says work enters there; `path`: its path is where work enters, by the project's layout. */
  by: 'scan' | 'path'
  /** Its definition's name: the changed part's own when the part is the origin. */
  symbol: string
  route?: { verbs: string[]; path: string }
  /** The origin first, the changed part's direct caller last; empty when the part is itself the origin. */
  chain: OriginStep[]
  /** Calls from the origin to the part. */
  hops: number
}

/**
 * Where a changed part is run from, said truthfully (spec 055). `origins`: the nearest places work enters that reach
 * it, at most 3, with how many `more` were found and what `cut` the search short. `only-tests`: something calls it and every caller is a test. `none`: no origin was found within `hops`
 * calls; `stopped` says when the search stopped short, `top` where a way ended with nothing calling it. The scan's
 * "complete" is not proof that none exists, so none is never said to exist. `not-looked`: no caller was looked for, as
 * for a constant, removed code or code read from the diff.
 */
export type RunsFrom =
  | { found: 'origins'; origins: Origin[]; more?: number; cut?: string }
  | { found: 'only-tests'; tests: number }
  | { found: 'none'; hops: number; stopped?: 'limit' | 'time' | 'failed'; top?: string; why: string }
  | { found: 'not-looked'; why: string }

/** A test that covers a changed part, and what it showed (spec 055). */
export interface NodeTest {
  path: string
  /** The test definition in it that covers the part, when the scan names one. */
  symbol?: string
  line?: number
  /** `before`: there before the change and unchanged by it; `added`, `edited` or `removed` by the change. */
  relation: 'before' | 'added' | 'edited' | 'removed'
  /** The scan links it, it imports the part's file, it is named after it, it tests an entry point above it, or the diff shows it. */
  found: 'scan' | 'import' | 'convention' | 'entry' | 'diff'
  /** It goes through the request life cycle: a request, controller, integration, system or job test. */
  lifecycle: boolean
  /** How it did at the change's commit. */
  at_head?: 'passed' | 'passed-with-skips' | 'failed' | 'skipped' | 'timed-out' | 'not-run'
  /**
   * What it showed with the part changed: it fails without the change (`proves`), it fails once the part is made to throw
   * (`reaches`), it still passes with the change put back (`still-passes`), or it fails only through a double (`mocks`).
   */
  shows?: 'proves' | 'reaches' | 'still-passes' | 'mocks'
  why?: string
  /** An edited test that lost assertions: how many, and their lines at base. */
  weakened?: { assertions_removed: number; lines: number[] }
  /** It did not run here but ran in CI at the change's commit, with the job that ran it (spec 087). */
  ci?: { outcome: 'passed' | 'failed'; job: string; url: string }
}

/** A test the change removes, from the diff's test hunks. */
export interface RemovedTest {
  path: string
  /** The test's name as written: `test('rounds the total')`, `def test_total`. */
  symbol: string
  /** Its first line at base. */
  base_line: number
  /** The changed parts it named, by symbol. */
  names: string[]
}

// ───────────────────────── The user's questions (spec 058 A11) ─────────────────────────

/** What a change is, in Hobkin's words: the kind its scores are read with. */
export const NEED_KINDS = ['performance', 'bug-fix', 'state-machine', 'package-update', 'small-change', 'feature', 'unclear'] as const
export type NeedKind = (typeof NEED_KINDS)[number]

/**
 * The user's five questions (spec 049): do tests cover the change; were tests added or changed to prove it; does it
 * risk the deploy or data; would a regression show in the monitoring; what is the risk and the time to roll back.
 */
export const NEED_CRITERIA = ['coverage', 'proof', 'safety', 'visibility', 'rollback'] as const
export type NeedCriterion = (typeof NEED_CRITERIA)[number]

/** One step on a score's path to 10: a change at a place in the review, and the whole points it adds (spec 088). */
export interface ScorePathItem {
  at: string
  do: string
  why: string
  gain: number
  effort: 'small' | 'medium' | 'large'
  by: 'reviewer' | 'lane' | 'rule'
  /** The cap it lifts, when it closes a gap the review measured: the most the score may be until then, and why. */
  lifts?: { most: number; why: string }
}

/** One answer to one question: a whole number from 1 to 10, and one line of evidence that names what it rests on. */
export interface NeedScore {
  /** Under 10, what would raise it: at most five items, the largest gain first, their gains within what it lost. */
  items?: ScorePathItem[]
  /** When its items explain less than it lost, how many points they explain of how many: "Explains 2 of 4 points." */
  explains?: { points: number; of: number }
  score: number
  evidence: string
  /** What it rests on, as the Reviewer names it: node ids, test files, runs. */
  facts?: string[]
  /** The Reviewer's own number, and why the facts the review measured hold it lower, when a cap bit. */
  capped?: { from: number; why: string }
  /** Set by Hobkin's rule, not given by the Reviewer: visibility, 3 when no monitoring is known and 10 where nothing that runs changed. */
  byRule?: true
}

/** The Reviewer's answer to the user's questions, read and checked: only the scores that hold. */
export interface Answered {
  kind: NeedKind
  /** What proof is still wanted, in a line. Absent when nothing is. */
  missing?: string
  scores: Partial<Record<NeedCriterion, NeedScore>>
}

/**
 * The user's questions answered for one review, capped by the facts it measured (spec 058 A11). A score that did not
 * hold is left out, never guessed. The general rate and the floors are Hobkin's formula, worked out by the host.
 */
export interface ReviewNeeds extends Answered {
  /** Native coverage verifier's exact-head result; never part of the model's ratings answer. */
  proofCoverage?: { spec: string; models: string[]; tests: string[] }
  /** The commit they were made at: the review's head. */
  head: string
  by: 'change-review'
  /** Whether the project's monitoring was handed in. Unknown: no visibility score is asked for. */
  monitoring: 'given' | 'unknown'
  /** Deterministic risk, proof, and eligibility decision attached alongside the capped ratings. */
  decision?: ProofDecision
}

/**
 * A review whose ratings are not all there after the tries (spec 063): what the answer still lacked, how many narrow
 * calls were made and why in one line. Never a guessed number in its place.
 */
export interface NotRated {
  /** Narrow calls made to get what was missing. */
  tries: number
  missing: ('kind' | NeedCriterion)[]
  why: string
}

export interface ReviewNode {
  id: string
  /** `general`: constant, class-body statement, migration, config, dependency, removed definition. */
  kind: 'function' | 'general' | 'test'
  symbol: string
  path: string
  lines: [number, number]
  change: 'added' | 'modified' | 'removed' | 'none'
  changed_lines: number[]
  language?: string
  /** Entry points above this node: controller actions, jobs, consumers, commands. Since spec 055, the origins' names. */
  entries: string[]
  /** Where it is run from (spec 055). Absent from a graph written before. */
  runs_from?: RunsFrom
  /** The tests that cover it, each with its relation to the change and what it showed (spec 055). */
  tests?: NodeTest[]
  /** The id of its zone in the graph's `zones` (spec 055). */
  zone?: string
  facts: Facts
  extras: FloorExtras
  /** Conditions found in or in front of this node. */
  conditions: Condition[]
  /** This node holds a condition check the diff added. Its check runs for everyone (FOUNDATION 4.3). */
  hosts_condition: boolean
  runs: TestRun[]
  /** Triage bucket this node's file is in. */
  bucket?: string
  callers?: { total: number; shown: number; complete: boolean }
  /** Bounded head excerpts for candidate references to a removed definition. */
  reference_sites?: { path: string; line: number; resolution?: string; context: { line: number; text: string }[] }[]
  /** Actual arguments and resolution, not merely a caller count. */
  callSites?: CallSite[]
  /** Sensitive names matched (money, auth, tenant...). Orders units inside a level; never sets one. */
  sensitive: string[]
  level: NodeLevel | null
  critical: boolean
  findings: Finding[]
  watch: Watch | null
  questions: Question[]
  /** Set when the map was inconsistent for this node and could not be repaired. Treated as high. */
  unverified?: string
  /** Model output said it with little confidence. */
  confidence?: 'low' | 'medium' | 'high'
  /** The Reviewer's own name and one line for this part, when it redefined it. Words only: no level and no fact. */
  told?: { title?: string; what?: string }
  /** The Reviewer took it out of the map, for this reason: it stays in graph.json and is in no unit and not in the story. */
  hidden?: string
}

/**
 * A named part of the code (spec 055): a layer, what kind of code it is (`controller`, `model`, `host`,
 * `test:request`), and a subject, what it is about (`admin/order`, `review`). Finer than "the controllers". Made from a
 * path by `zoneOf`, so the same path is always in the same zone.
 */
export interface Zone {
  /** `component/layer/subject`, with `-` for no component. */
  id: string
  layer: string
  subject: string
  /** The package, app or part of the repository it is in, when the repository has several. */
  component?: string
  /** The words a person would say: "Controllers · Orders", "Host · review", "Tests · Orders requests". */
  label: string
  /** The Reviewer's own name for it, when it renamed it. Words only: it moves no part and changes no level. */
  told?: string
}

export interface GraphEdge {
  from: string
  to: string
  relationship: 'calls' | 'called_by' | 'enqueues' | 'tests' | 'references'
  resolution: string
  line?: number
}

/** Optional review drafts only. They never set a level, revise proof or change a verdict. */
export interface ReviewSuggestion {
  id: string
  level: 'mid' | 'high'
  path: string
  line: number
  side: 'added' | 'deleted'
  text: string
}

export interface Graph {
  /** Checked against this graph's exact diff, never copied to a new range. */
  suggestions?: ReviewSuggestion[]
  /** Runner-evidence semantics used for every test receipt in this graph. */
  test_evidence_version?: 1
  model_checks?: ModelCheck[]
  /** Read-only exact-head property verification evidence, separate from tests and TLA+ model proofs. */
  property_checks?: PropertyEvidence[]
  schema: 'review-graph/1'
  range: string
  base: string
  head: string
  /** Validated hosted results, retained even when no Reviewer model ran. */
  hostedChecks?: HostedChecks
  /** Base commits merged by CI PR-merge jobs that `head` already holds, persisted for check refreshes. */
  heldBases?: string[]
  nodes: ReviewNode[]
  edges: GraphEdge[]
  coverage: { truncated: boolean; notes: string[]; changedCodeCut?: boolean }
  /** Every test run the proof made, in order: also those of the change's own test files that no definition picked. */
  runs?: TestRun[]
  /** The test files the change adds or edits that no run ran, each with why. */
  not_run?: { path: string; why: string }[]
  /** How much of the project's checks this review ran itself, when not all of them (spec 098). Absent: `again`. */
  checks?: Exclude<ChecksMode, 'again'>
  /** Short digest of the project monitoring lines passed to the Reviewer, so new monitoring parts trigger a visibility re-rate. */
  monitoringHash?: string
  /**
   * The test files the proof did not run at head because CI ran and passed each at this exact commit, with the job
   * that ran it and that job's page (spec 098). Absent in a review that runs every check again.
   */
  passed_in_ci?: CiPass[]
  /** The zones the nodes name, in the order the nodes first name them (spec 055). */
  zones?: Zone[]
  /** The tests the change removes (spec 055). */
  removed_tests?: RemovedTest[]
  /** The user's five questions answered (spec 058). Absent when the Reviewer gave none that held: not rated. */
  needs?: ReviewNeeds
  /** Set when `needs` is not complete after the tries. */
  notRated?: NotRated
}

// ───────────────────────── 3. Risk events ─────────────────────────

export type EvidenceKind = 'equivalent' | 'off-path-identical' | 'unreferenced' | 'additive-schema' | 'dominance-proven'
export const EVIDENCE_KINDS = ['equivalent', 'off-path-identical', 'unreferenced', 'additive-schema', 'dominance-proven'] as const satisfies readonly EvidenceKind[]

/** Source citations are checked against the reviewed revisions; their meaning still needs review. */
export interface RiskGrounding {
  kind: 'code-path' | 'regression-test' | 'coverage-gap' | 'hypothesis' | 'model-only'
  trigger?: string
  trace?: { role: 'consumer' | 'change'; path: string; line: number; side: 'base' | 'head'; quote: string }[]
}

/**
 * How much of a project's checks a review runs itself (spec 098). `again`: every test, as if CI said nothing. `once`: a
 * test file CI ran and passed at the reviewed commit is not run at head again, and each changed definition is still put
 * back or made to throw under it. `hosted`: no test runs in the review's own checkout, and what CI did not answer stays
 * unknown.
 */
export type ChecksMode = 'again' | 'once' | 'hosted'

/** A test file CI ran and passed at the reviewed commit: the job that ran it, and that job's page. */
export interface CiPass {
  path: string
  job: string
  url: string
}

/** Exact-head hosted results, not branch coverage or required-check completeness. */
export interface HostedChecks {
  status: 'available' | 'unknown'
  headSha: string
  checks: { name: string; status: string; conclusion: string | null; headSha: string }[]
  truncated: boolean
  reason?: string
  /** GitHub Actions jobs done at the commit, each as its log says which test files it ran and how (spec 087, `ci-receipts.ts`). */
  ci?: CiJob[]
}

export const PROPERTY_EVIDENCE_STATES = ['pending', 'running', 'stalled', 'interrupted', 'unavailable', 'passed', 'violated'] as const
export type PropertyEvidenceState = (typeof PROPERTY_EVIDENCE_STATES)[number]

/**
 * Read-only exact-head property verification evidence, separate from tests and TLA+ model proofs.
 * A passed property never satisfies a test, a model proof, or a release check; pending, running, stalled,
 * interrupted, and unavailable checks never read as passing.
 */
export interface PropertyEvidence {
  id: string
  state: PropertyEvidenceState
  durationMs?: number
}

/** Exact-head property verification snapshot supplied to a review. */
export interface PropertyVerification {
  head: string
  rows: readonly PropertyEvidence[]
}

/** One line of risk-events.jsonl (schemas/risk-event.schema.json). Events are the whole history: replaying them from the floors gives the graph. */
export interface RiskEvent {
  node: string
  /** Whether the diff causes the finding; absent on older producers. */
  origin?: 'introduced' | 'worsened' | 'pre-existing' | 'unknown'
  /** Base/head evidence for the same input and actual consumer. */
  comparison?: string
  grounding?: RiskGrounding
  /** The node's level after this finding. Equal to the floor when nothing changes. */
  level: Level
  direction: 'up' | 'down' | 'sideways' | 'time'
  aspect: 'behaviour' | 'performance' | 'failure'
  /** What the code does, with names and lines. At least 20 characters. No hedging, no advice. */
  evidence: string
  /** Required to set a level below the floor. Nothing lowers a node that is high for missing proof. */
  evidence_kind?: EvidenceKind
  lines?: number[]
  /** Needs a fix, not only a look. Only valid with level high. */
  critical?: boolean
  confidence?: 'low' | 'medium' | 'high'
  rule?: string
  questions?: Question[]
  suggest?: { kind?: 'add-flag' | 'resolve-callers' | 'restructure' | 'add-test'; text: string; to: Level }
  watch?: Watch
  by?: string
}

// ───────────────────────── 4. Units ─────────────────────────

export interface CodeShown {
  path: string
  lines?: [number, number]
  /** Why this excerpt is here: "the changed line", "the caller outside the request". */
  why: string
  /** Unified diff lines, or plain lines with a leading space for unchanged context. */
  diff: string
}

export interface Unit {
  /** `u1`, `u2`... */
  id: string
  /** A claim the reviewer can agree or disagree with, not a file name. */
  title: string
  level: Level
  critical: boolean
  nodes: string[]
  buckets?: string[]
  represents?: { nodes?: number; files?: number; lines?: number }
  /**
   * `new-file-setup`: the lines of a new file that run as it loads (requires, constants, a class line), told once.
   * `regrouped`: parts the Reviewer put together, each listed with its own line.
   */
  grouping: 'single' | 'definition-with-helpers' | 'mechanical' | 'bucket' | 'new-file-setup' | 'regrouped'
  /** Position along the path the story walks: entry first. */
  story_order: number
  /** Its place on the path, in words. */
  where: string
  /** What changed, in two or three sentences. */
  what: string
  /** The changed lines plus the one caller or callee the level rests on. Never a bare sentence, never a whole file. */
  code: CodeShown[]
  facts: Facts
  why_level: string[]
  would_change: { text: string; level: Level }[]
  /** Signals and gaps for mid and high. `not assessed` for safe. */
  watch: Watch | 'not assessed'
  questions: Question[]
  /** Every member of a grouped unit, one line each. */
  members?: { node?: string; name: string; what: string }[]
  unverified?: string
  reading_minutes: number
  /** Which part of a review split by entry point. */
  part?: number
}

export interface Units {
  schema: 'review-units/1'
  /** `file-level`: the scan produced no nodes for these files; units come from triage buckets. */
  map: 'node-level' | 'file-level' | 'mixed'
  attention: {
    units: number
    reading_minutes: number
    nodes_collapsed?: number
    files_sampled?: number
    files_skipped?: number
    /** More than 1 when the review was split to stay under 9 units per part. */
    parts?: number
  }
  units: Unit[]
}

// ───────────────────────── 5. Story ─────────────────────────

/** Predictions from reading two revisions, not executed cases or evidence for a rating. */
export interface ReviewExperiment {
  question: string
  choices: { input: string; before: string; after: string }[]
  why: string
  base: { path: string; line: number }
  head: { path: string; line: number }
}

/**
 * The words a model may supply for the story's fixed shape. Every slot is optional: without a model, the story is
 * written from the facts alone. Words never carry a level, a fact or a number the files do not hold.
 */
export interface StoryWords {
  /** The story's heading: what the change is, as a reviewer would name it. */
  title?: string
  /** One sentence on what the change does, beside what it claims. */
  does?: string
  /** The Reviewer's answer to the last question, in words: is this change risky or safe to deploy, and why. */
  answer?: string
  /** One line per stop of the setting, in execution order. */
  setting?: string[]
  experiment?: ReviewExperiment
  /** Per unit id: a sharper title (a claim) and a plainer `what`. */
  units?: Record<string, { title?: string; what?: string }>
}

/** The blind checker's answer, saved unedited (skills/review-story/CHECKER.md). */
export interface BlindCheck {
  units: {
    id: string
    agree: 'yes' | 'no'
    level_i_would_give?: Level | null
    because?: string
    understood: 'yes' | 'no'
    missing?: string
    context: 'too little' | 'about right' | 'too much'
    note?: string
  }[]
  needs: string[]
}

/** What was done for one unit the check did not convince: exactly one answer, then stop (FOUNDATION section 9). */
export interface BlindAction {
  unit: string
  answer: 'told-badly' | 'thin-evidence' | 'unknown'
  /** In words: "asked the reviewer: something needed is unknown". */
  did: string
}

// ───────────────────────── Progress ─────────────────────────

export type StepStatus = 'pending' | 'running' | 'done' | 'skipped' | 'failed'

export interface StepProgress {
  id: StepId
  status: StepStatus
  started_at: string | null
  ended_at: string | null
  /** Measured, from the two timestamps. */
  seconds: number | null
  estimate_seconds: number
  done: number
  total: number
  /** Why it was skipped or failed, or what round it is on. */
  note?: string
}

/** Live status of a review (schemas/progress.schema.json). Rewritten at every step boundary and after every unit. */
export interface Progress {
  schema: 'review-progress/1'
  review: string
  mode?: Mode
  started_at: string
  updated_at: string
  /** One sentence: the step, the unit, the action in progress. */
  now: string
  percent: number
  eta_seconds: number | null
  remaining: { steps: number; units: number }
  steps: StepProgress[]
}

// ───────────────────────── Models ─────────────────────────

/**
 * Asks a model. The host decides which model each pass runs on: `review` (the Reviewer, which reviews and reorganizes
 * the map) on a high tier, `checker` on a cheap one with an empty context and no tools, `scout` (one area of a large
 * change, scouts.ts) on a mid one, with read-only tools held inside `cwd`, the review's checkout, and at most `reads`
 * file reads, and `brief` (a pull request's description made brief for its reader, the host's own) on a mid one with no
 * tools. Answers null when there is no model to ask.
 */
export type ModelRunner = (call: { pass: 'review' | 'checker' | 'scout' | 'brief'; system: string; prompt: string; signal: AbortSignal; cwd?: string; reads?: number }) => Promise<string | null>
