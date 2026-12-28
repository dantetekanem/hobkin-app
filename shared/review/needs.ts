/**
 * The user's questions of every AI review (spec 058, from spec 049): do tests cover the change, were tests added or
 * changed to prove it, does it risk the deploy or data, would a regression show in the monitoring, and how fast it
 * rolls back. Each is a whole number from 1 to 10 with a line of evidence. With them: the kind of change, what proof is
 * still missing, the general rate and the floors by Hobkin's own formula when they can be worked out, the commit they
 * were made at, and who made them: the change review, or Hobkin's own scored run. Read without trust, so a window can
 * take them from any host.
 */
import { MAX_REQUIREMENTS, requirementWindow } from '../../packages/change-review/src/decision.ts'
import { cleanProse } from './prose.ts'

export { MAX_REQUIREMENTS }

/** The five questions, in the order Hobkin asks them (`CRITERIA` in Hobkin's `classified.mjs`). */
export const NEED_NAMES = ['coverage', 'proof', 'safety', 'visibility', 'rollback'] as const
export type NeedName = (typeof NEED_NAMES)[number]

/** The kinds of change Hobkin names (`KINDS` in Hobkin's `classified.mjs`). */
export const NEED_KINDS = ['performance', 'bug-fix', 'state-machine', 'package-update', 'small-change', 'feature', 'unclear'] as const
export type NeedKind = (typeof NEED_KINDS)[number]

export type RiskState = 'safe' | 'risky' | 'unknown'
export type ProofState = 'demonstrated' | 'missing' | 'contradicted' | 'not-applicable'
export type EligibilityState = 'eligible' | 'held'

export interface DecisionRequirement {
  id: string
  summary: string
  mandatory: boolean
  state: 'proven' | 'missing' | 'contradicted' | 'unknown'
  evidenceIds: string[]
  expected?: string
  observed?: string
  digest?: string
}

export interface ProofDecision {
  policyVersion: 1
  candidate: { base?: string; head: string; effectiveTree?: string }
  risk: RiskState
  proof: ProofState
  eligibility: EligibilityState
  requirements: DecisionRequirement[]
  /** Full count before limiting details; absent on older decisions and small lists. */
  requirementCount?: number
  evidenceIds: string[]
  blockingReasons: string[]
  nextAction: string | null
  exception?: { by: string; scope: string; reason: string; expiresAt: string }
}

/** One thing that would raise a score (spec 106). */
export interface NeedItem {
  /** `path:line` at the rated commit, or `project`. */
  at: string
  do: string
  why: string
  /** The points it adds, 1 to 9. */
  gain: number
  effort: 'small' | 'medium' | 'large'
}

/** One answer: a whole number from 1 to 10, and the one line of evidence it rests on, empty when none was given. */
export interface NeedScore {
  score: number
  evidence: string
  /** Measured fact references cited for this score, when supplied by Change Review. */
  facts?: string[]
  /** What would raise it. Only Work reads these, so a window is sent none. */
  items?: NeedItem[]
  /** A rule set it, and not the Reviewer. Only Work reads this. */
  byRule?: true
}

export interface ReviewNeeds {
  /** Verified starting commit for a pending decision, not inferred from an old grade. */
  base?: string
  /** Coverage verified by a fresh native change review, not the reviewer's ratings output. */
  proofCoverage?: { spec: string; models: string[]; tests: string[] }
  /** The kind of change. Missing when none was given. */
  kind?: NeedKind
  /**
   * Each answer that was given. One can be missing: visibility, when nothing is known of the project's monitoring, as
   * for most pull requests.
   */
  scores: Partial<Record<NeedName, NeedScore>>
  /** What proof is still wanted, in a line. */
  missing?: string
  /** Hobkin's general rate of the five, only when all five are there. */
  rate?: number
  /** The answers under Hobkin's floor for them, which hold the change whatever the rate: each with the number it needs. */
  floors?: { name: NeedName; score: number; needs: number }[]
  /** The full commit they were made at. */
  head: string
  /** When that is another commit than the one their row or status is at, the words that say which. */
  atOtherCommit?: string
  /** Who made them: this change review, from its Reviewer's one answer, or Hobkin's own scored run. */
  by: 'change-review' | 'hobkin'
  /** When they were made, as an ISO time. */
  at?: string
  /** Whether the project's monitoring was known to the change review: unknown means no visibility was asked for. */
  monitoring?: 'given' | 'unknown'
  /** Deterministic risk, proof, and eligibility decision validated without trust. */
  decision?: ProofDecision
}

/** The most characters a line of evidence, or of what is missing, has: Hobkin's own limit. */
export const NEED_LINE_LIMIT = 400

const COMMIT = /^[0-9a-f]{40}$/
const TREE_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const RISK_STATES: readonly RiskState[] = ['safe', 'risky', 'unknown']
const PROOF_STATES: readonly ProofState[] = ['demonstrated', 'missing', 'contradicted', 'not-applicable']
const ELIGIBILITY_STATES: readonly EligibilityState[] = ['eligible', 'held']
const REQUIREMENT_STATES: readonly DecisionRequirement['state'][] = ['proven', 'missing', 'contradicted', 'unknown']
const MAX_FACTS = 64
const MAX_EVIDENCE_IDS = 200
const MAX_BLOCKING_REASONS = 100

const record = (value: unknown): Record<string, unknown> | undefined => (value != null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined)
const isScore = (value: unknown): value is number => Number.isInteger(value) && (value as number) >= 1 && (value as number) <= 10
/** Prose as one clean line within Hobkin's limit: what can be cleaned is, and nothing else is lost with it. */
const lineOf = (value: unknown): string => cleanProse(value, NEED_LINE_LIMIT)
const isName = (value: unknown): value is NeedName => NEED_NAMES.includes(value as NeedName)

function stringList(value: unknown, limit: number): string[] {
  if (!Array.isArray(value)) return []
  return value
    .flatMap((entry) => {
      const cleaned = lineOf(entry)
      return cleaned ? [cleaned] : []
    })
    .slice(0, limit)
}

/** An answer whose number is valid, with its evidence and facts cleaned; none when the number is not. */
function scoreOf(value: unknown): NeedScore | undefined {
  const answer = record(value)
  if (!answer || !isScore(answer.score)) return undefined
  const facts = stringList(answer.facts, MAX_FACTS)
  return { score: answer.score, evidence: lineOf(answer.evidence), ...(facts.length ? { facts } : {}) }
}

function floorOf(value: unknown): NonNullable<ReviewNeeds['floors']>[number][] {
  const floor = record(value)
  return floor && isName(floor.name) && isScore(floor.score) && isScore(floor.needs) ? [{ name: floor.name, score: floor.score, needs: floor.needs }] : []
}

function requirementOf(value: unknown): DecisionRequirement | undefined {
  const req = record(value)
  if (!req) return undefined
  const id = lineOf(req.id)
  const summary = lineOf(req.summary)
  if (!id || !summary || typeof req.mandatory !== 'boolean' || !REQUIREMENT_STATES.includes(req.state as DecisionRequirement['state']) || !Array.isArray(req.evidenceIds)) return undefined
  const expected = lineOf(req.expected)
  const observed = lineOf(req.observed)
  const digest = lineOf(req.digest)
  return {
    id,
    summary,
    mandatory: req.mandatory,
    state: req.state as DecisionRequirement['state'],
    evidenceIds: stringList(req.evidenceIds, MAX_FACTS),
    ...(expected ? { expected } : {}),
    ...(observed ? { observed } : {}),
    ...(digest ? { digest } : {}),
  }
}

function exceptionOf(value: unknown): ProofDecision['exception'] | undefined {
  const exc = record(value)
  if (!exc) return undefined
  const by = lineOf(exc.by)
  const scope = lineOf(exc.scope)
  const reason = lineOf(exc.reason)
  const expiresAt = typeof exc.expiresAt === 'string' ? lineOf(exc.expiresAt) : ''
  if (!by || !scope || !reason || !expiresAt || Number.isNaN(Date.parse(expiresAt))) return undefined
  return { by, scope, reason, expiresAt }
}

function decisionOf(value: unknown, expectedHead: string): ProofDecision | undefined {
  const sent = record(value)
  if (!sent || sent.policyVersion !== 1) return undefined
  const candidate = record(sent.candidate)
  if (!candidate || typeof candidate.head !== 'string' || !COMMIT.test(candidate.head) || candidate.head !== expectedHead) return undefined
  if (!RISK_STATES.includes(sent.risk as RiskState)) return undefined
  if (!PROOF_STATES.includes(sent.proof as ProofState)) return undefined
  if (!ELIGIBILITY_STATES.includes(sent.eligibility as EligibilityState)) return undefined
  if (!Array.isArray(sent.requirements) || !Array.isArray(sent.evidenceIds) || !Array.isArray(sent.blockingReasons)) return undefined
  if (sent.nextAction !== null && typeof sent.nextAction !== 'string') return undefined

  const requirements: DecisionRequirement[] = []
  for (const item of requirementWindow(sent.requirements)) {
    const parsed = requirementOf(item)
    if (!parsed) return undefined
    requirements.push(parsed)
  }
  // A list of exactly 100 from an older host may be a prefix; don't claim we know its total.
  const total = typeof sent.requirementCount === 'number' && Number.isSafeInteger(sent.requirementCount) && sent.requirementCount >= sent.requirements.length
    ? sent.requirementCount : sent.requirements.length > MAX_REQUIREMENTS ? sent.requirements.length : undefined
  const evidenceIds = stringList(sent.evidenceIds, MAX_EVIDENCE_IDS)
  const blockingReasons = stringList(sent.blockingReasons, MAX_BLOCKING_REASONS)
  const nextAction = sent.nextAction === null ? null : (lineOf(sent.nextAction) || null)
  const exception = sent.exception !== undefined ? exceptionOf(sent.exception) : undefined
  const risk = sent.risk as RiskState
  const proof = sent.proof as ProofState
  const rawEligibility = sent.eligibility as EligibilityState
  // Fail closed: an untrusted payload without an exception cannot declare eligible when risk/proof/reasons hold.
  const mustHold = risk !== 'safe' || proof === 'missing' || proof === 'contradicted' || blockingReasons.length > 0 ||
    requirements.some(req => req.state === 'contradicted' || (req.mandatory && req.state !== 'proven'))
  const eligibility: EligibilityState = rawEligibility === 'eligible' && mustHold && !exception ? 'held' : rawEligibility

  return {
    policyVersion: 1,
    candidate: {
      ...(typeof candidate.base === 'string' && COMMIT.test(candidate.base) ? { base: candidate.base } : {}),
      head: candidate.head,
      ...(typeof candidate.effectiveTree === 'string' && TREE_HASH.test(candidate.effectiveTree) ? { effectiveTree: candidate.effectiveTree } : {}),
    },
    risk,
    proof,
    eligibility,
    requirements,
    ...(total !== undefined ? { requirementCount: total } : {}),
    evidenceIds,
    blockingReasons,
    nextAction,
    ...(exception ? { exception } : {}),
  }
}

/** A review's ratings as a host sent them, or undefined when they cannot be placed: no full commit, or no maker. */
export function readNeeds(value: unknown): ReviewNeeds | undefined {
  const sent = record(value)
  if (!sent || typeof sent.head !== 'string' || !COMMIT.test(sent.head) || (sent.by !== 'change-review' && sent.by !== 'hobkin')) return undefined
  const given = record(sent.scores)
  const scores: ReviewNeeds['scores'] = {}
  for (const name of NEED_NAMES) {
    const answer = scoreOf(given?.[name])
    if (answer) scores[name] = answer
  }
  const kind = NEED_KINDS.includes(sent.kind as NeedKind) ? (sent.kind as NeedKind) : undefined
  const rate = typeof sent.rate === 'number' && Number.isFinite(sent.rate) && sent.rate >= 1 && sent.rate <= 10 ? sent.rate : undefined
  const missing = lineOf(sent.missing)
  const atOtherCommit = lineOf(sent.atOtherCommit)
  const decision = sent.decision !== undefined ? decisionOf(sent.decision, sent.head) : undefined
  return {
    ...(kind ? { kind } : {}),
    scores,
    ...(missing ? { missing } : {}),
    ...(rate != null ? { rate } : {}),
    ...(Array.isArray(sent.floors) ? { floors: sent.floors.flatMap(floorOf) } : {}),
    head: sent.head,
    ...(typeof sent.base === 'string' && COMMIT.test(sent.base) ? { base: sent.base } : {}),
    ...(atOtherCommit ? { atOtherCommit } : {}),
    by: sent.by,
    ...(typeof sent.at === 'string' && !Number.isNaN(Date.parse(sent.at)) ? { at: sent.at } : {}),
    ...(sent.monitoring === 'given' || sent.monitoring === 'unknown' ? { monitoring: sent.monitoring } : {}),
    ...(decision ? { decision } : {}),
  }
}

/** Every rating a host sent for a review, each read without trust; none from a host that sends none. */
export function readNeedsList(value: unknown): ReviewNeeds[] {
  return Array.isArray(value) ? value.flatMap((entry) => readNeeds(entry) ?? []) : []
}
