/**
 * Deterministic proof decision for a change review: keeps risk, proof, and eligibility independent so high ratings or
 * unverified CI passes never discharge missing or contradicted proof. Pure.
 */
import type { NeedsFacts } from './needs.ts'
import { isModelCompanion, isModelFile } from './tla.ts'
import { isDocument } from './triage.ts'
import type { ModelCheck, Proof, ReviewNode, TestRun, Unit } from './types.ts'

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

/** An independent observation about the candidate (for example, a failing check or counterexample). */
export interface ProofObservation {
  id?: string
  summary: string
  contradicts: boolean
  expected?: string
  observed?: string
  evidenceId?: string
  digest?: string
}

export interface ProofDecisionInput {
  head: string
  base?: string
  effectiveTree?: string
  facts: NeedsFacts
  nodes?: readonly ReviewNode[]
  units?: readonly Pick<Unit, 'id' | 'level' | 'critical' | 'title' | 'nodes'>[]
  runs?: readonly TestRun[]
  checks?: readonly ModelCheck[]
  missing?: string
  observations?: readonly ProofObservation[]
  exception?: ProofDecision['exception']
  now?: number
}

const PROVEN: ReadonlySet<string> = new Set(['lifecycle-observed', 'lifecycle', 'isolated'])
const PARSER_UNAVAILABLE = /parser unavailable|nothing here can check that .+ still parses|does not parse here|no parser/i
const LINE_LIMIT = 400
export const MAX_REQUIREMENTS = 100

/** One pass, bounded extra storage, stable within a priority. Both writer and reader keep
 * contradictions ahead of mandatory gaps, and those ahead of ordinary receipts. */
export function requirementWindow<T extends Pick<DecisionRequirement, 'state' | 'mandatory'>>(all: T[]): T[] {
  if (all.length <= MAX_REQUIREMENTS) return all
  const conflicts: T[] = [], gaps: T[] = [], others: T[] = []
  for (const item of all) {
    const bucket = item?.state === 'contradicted' ? conflicts : item?.mandatory && item.state !== 'proven' ? gaps : others
    if (bucket.length < MAX_REQUIREMENTS) bucket.push(item)
  }
  return [...conflicts, ...gaps, ...others].slice(0, MAX_REQUIREMENTS)
}

const MAX_EVIDENCE_IDS = 200
const MAX_BLOCKING_REASONS = 100

const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim().slice(0, LINE_LIMIT)
const unique = (items: readonly string[], limit: number): string[] => [...new Set(items.map(oneLine).filter(Boolean))].slice(0, limit)
const fileOf = (path: string) => path.split('/').filter(Boolean).at(-1) ?? path

interface DefinitionSnapshot {
  id: string
  symbol: string
  path: string
  proof: Proof
  evidence: string
  priorEvidence?: string
  testChangedWithIt: boolean
  broken?: string
  ciFailedTests: string[]
  localFailedTests: string[]
  testPaths: string[]
}

function definitionsFromInput(input: ProofDecisionInput): DefinitionSnapshot[] {
  const modelPaths = [
    ...(input.nodes ?? []).map((node) => node.path),
    ...(input.checks ?? []).map((check) => check.spec),
    ...(input.facts.definitions ?? []).map((def) => def.path),
  ]
  const isSpecOrDoc = (path: string) => isModelFile(path, modelPaths) || isModelCompanion(path, modelPaths) || isDocument(path)
  if (input.nodes) {
    const parts = input.nodes.filter((node) => !node.hidden && node.kind !== 'test' && node.change !== 'none')
    const defs = parts.filter(
      (node) =>
        (node.kind === 'function' || node.findings.some((finding) => finding.rule === 'not-mapped')) &&
        node.change !== 'removed' &&
        node.facts.effect.value !== 'text' &&
        node.facts.proof.value !== 'not-applicable' &&
        !isSpecOrDoc(node.path),
    )
    return defs.map((node) => {
      const brokenFinding = node.findings.find((finding) => finding.rule === 'breaks-test' || finding.rule === 'dangling-reference')
      const broken = node.extras.broken ?? brokenFinding?.text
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
        ...(broken ? { broken } : {}),
        ciFailedTests,
        localFailedTests,
        testPaths,
      }
    })
  }
  if (input.facts.definitions?.length) {
    return input.facts.definitions.filter((def) => def.proof !== 'not-applicable' && !isSpecOrDoc(def.path)).map((def) => ({
      id: def.id,
      symbol: def.symbol,
      path: def.path,
      proof: def.proof,
      evidence: def.evidence,
      ...(def.priorEvidence ? { priorEvidence: def.priorEvidence } : {}),
      testChangedWithIt: def.testChangedWithIt,
      ...(def.broken ? { broken: def.broken } : {}),
      ciFailedTests: def.ciFailedTests ?? [],
      localFailedTests: def.localFailedTests ?? [],
      testPaths: def.testPaths ?? [],
    }))
  }
  // Fallback when only lightweight NeedsFacts is provided (e.g. unit tests without nodes).
  const places = input.facts.places?.unproven ?? []
  if (places.length) {
    return places.map((place) => ({
      id: place.id,
      symbol: place.symbol,
      path: place.path,
      proof: (input.facts.ciPassed ?? 0) > 0 ? 'ci-passed' : 'none',
      evidence: (input.facts.ciPassed ?? 0) > 0 ? 'tests passed in CI at this commit; Hobkin did not run them' : 'no test that ran proves this definition',
      testChangedWithIt: false,
      ciFailedTests: [],
      localFailedTests: [],
      testPaths: [],
    }))
  }
  return input.facts.unproven.map((symbol, index) => ({
    id: `u${index + 1}`,
    symbol,
    path: symbol,
    proof: (input.facts.ciPassed ?? 0) > 0 ? 'ci-passed' : 'none',
    evidence: (input.facts.ciPassed ?? 0) > 0 ? 'tests passed in CI at this commit; Hobkin did not run them' : 'no test that ran proves this definition',
    testChangedWithIt: false,
    ciFailedTests: [],
    localFailedTests: [],
    testPaths: [],
  }))
}

function isParserUnavailable(def: DefinitionSnapshot): boolean {
  return PARSER_UNAVAILABLE.test(def.evidence) || (def.priorEvidence !== undefined && PARSER_UNAVAILABLE.test(def.priorEvidence))
}

function cleanException(exception: ProofDecision['exception']): ProofDecision['exception'] | undefined {
  if (!exception) return undefined
  const by = oneLine(exception.by)
  const scope = oneLine(exception.scope)
  const reason = oneLine(exception.reason)
  const expiresAt = oneLine(exception.expiresAt)
  if (!by || !scope || !reason || !expiresAt || Number.isNaN(Date.parse(expiresAt))) return undefined
  return { by, scope, reason, expiresAt }
}

function exceptionGrantsEligibility(
  exception: NonNullable<ProofDecision['exception']>,
  { head, base, risk, proof, requirements, now }: { head: string; base?: string; risk: RiskState; proof: ProofState; requirements: readonly DecisionRequirement[]; now: number },
): boolean {
  const expiresMs = Date.parse(exception.expiresAt)
  if (!Number.isFinite(expiresMs) || expiresMs <= now) return false
  const { scope } = exception
  if (scope === head || (base !== undefined && scope === `${base}..${head}`) || scope === 'all') return true
  if (scope === 'proof') return risk === 'safe'
  if (scope === 'risk') return proof === 'demonstrated' || proof === 'not-applicable'
  const failing = requirements.filter((req) => req.mandatory && req.state !== 'proven')
  return risk === 'safe' && failing.length === 1 && failing[0]!.id === scope
}

/**
 * Evaluates a candidate change's deterministic Risk, Proof, and Eligibility states from measured review facts.
 * High reviewer scores never discharge missing or contradicted proof.
 */
export function evaluateProofDecision(input: ProofDecisionInput): ProofDecision {
  const { facts, head, base, effectiveTree } = input
  const missingText = input.missing ? oneLine(input.missing) : ''
  const defs = definitionsFromInput(input)
  const requirements: DecisionRequirement[] = []
  const blockingReasons: string[] = []
  const evidencePool: string[] = Object.keys(facts.evidence ?? {})

  const failedBaselinePaths = new Set<string>()
  for (const run of input.runs ?? []) {
    if (run.kind === 'baseline' && !run.node && (run.outcome === 'failed' || run.failed.length > 0)) {
      for (const path of run.failed.length ? run.failed : run.tests) failedBaselinePaths.add(path)
    }
  }
  for (const path of facts.failedTests ?? []) failedBaselinePaths.add(path)

  const nodeBreaks = (input.nodes ?? [])
    .filter((node) => !node.hidden && node.kind !== 'test' && node.change !== 'none')
    .flatMap((node) => {
      const finding = node.findings.find((item) => item.rule === 'breaks-test' || item.rule === 'dangling-reference')
      const why = node.extras.broken ?? finding?.text
      return why ? [{ id: node.id, symbol: node.symbol, why }] : []
    })

  let hasContradiction = false
  const parserUnavailableDefs: DefinitionSnapshot[] = []
  const seenFailedPaths = new Set<string>()

  for (const def of defs) {
    const parserHeld = isParserUnavailable(def)
    if (parserHeld) parserUnavailableDefs.push(def)
    const contradicted = Boolean(def.broken || def.ciFailedTests.length || def.localFailedTests.length)
    if (contradicted) hasContradiction = true
    for (const path of [...def.ciFailedTests, ...def.localFailedTests]) seenFailedPaths.add(path)
    const state: DecisionRequirement['state'] = contradicted
      ? 'contradicted'
      : PROVEN.has(def.proof)
        ? 'proven'
        : def.proof === 'unknown' || def.proof === 'ci-passed' || parserHeld
          ? 'unknown'
          : 'missing'
    const ids = unique([`${def.id}:proof`, ...def.testPaths], 32)
    evidencePool.push(...ids)
    requirements.push({
      id: `proof:${def.id}`,
      summary: oneLine(`Demonstrate changed behavior of ${def.symbol}${def.path !== def.symbol ? ` (${def.path})` : ''}`),
      mandatory: true,
      state,
      evidenceIds: ids,
      observed: oneLine(def.evidence),
    })
    if (def.broken) blockingReasons.push(oneLine(`${def.symbol}: ${def.broken}`))
    if (def.ciFailedTests.length) blockingReasons.push(oneLine(`${def.symbol}: CI test failed (${def.ciFailedTests.join(', ')})`))
    if (def.localFailedTests.length && !def.broken) blockingReasons.push(oneLine(`${def.symbol}: test failed at head (${def.localFailedTests.join(', ')})`))
    if (parserHeld) blockingReasons.push(oneLine(`${def.symbol}: parser unavailable prevented revert verification (${def.priorEvidence ?? def.evidence})`))
  }

  for (const brk of nodeBreaks) {
    if (defs.some((def) => def.id === brk.id && def.broken)) continue
    hasContradiction = true
    requirements.push({
      id: `break:${brk.id}`,
      summary: oneLine(`No broken reference or failing test on ${brk.symbol}`),
      mandatory: true,
      state: 'contradicted',
      evidenceIds: [`${brk.id}:risk`],
      observed: oneLine(brk.why),
    })
    blockingReasons.push(oneLine(`${brk.symbol}: ${brk.why}`))
  }

  for (const broken of facts.broken ?? []) {
    if (!nodeBreaks.some((item) => item.why === broken) && !defs.some((def) => def.broken === broken)) {
      hasContradiction = true
      blockingReasons.push(oneLine(broken))
    }
  }

  for (const path of failedBaselinePaths) {
    hasContradiction = true
    if (seenFailedPaths.has(path)) continue
    evidencePool.push(path)
    requirements.push({
      id: `baseline:${path}`,
      summary: oneLine(`Baseline test ${path} passes at head`),
      mandatory: true,
      state: 'contradicted',
      evidenceIds: [path],
      observed: oneLine(`${path} failed at head`),
    })
    blockingReasons.push(oneLine(`Baseline test failed at head: ${path}`))
  }

  for (const [index, obs] of (input.observations ?? []).entries()) {
    const id = oneLine(obs.id || `observation:${index + 1}`)
    const ids = obs.evidenceId ? [oneLine(obs.evidenceId)] : []
    evidencePool.push(...ids)
    requirements.push({
      id,
      summary: oneLine(obs.summary),
      mandatory: true,
      state: obs.contradicts ? 'contradicted' : 'proven',
      evidenceIds: ids,
      ...(obs.expected ? { expected: oneLine(obs.expected) } : {}),
      ...(obs.observed ? { observed: oneLine(obs.observed) } : {}),
      ...(obs.digest ? { digest: oneLine(obs.digest) } : {}),
    })
    if (obs.contradicts) {
      hasContradiction = true
      const detail = obs.expected && obs.observed ? `${obs.summary} (expected ${obs.expected}, observed ${obs.observed})` : obs.summary
      blockingReasons.push(oneLine(detail))
    }
  }

  for (const model of facts.brokenModels) {
    hasContradiction = true
    evidencePool.push(model)
    requirements.push({
      id: `model:${model}`,
      summary: oneLine(`TLA+ model ${model} satisfies all invariants`),
      mandatory: true,
      state: 'contradicted',
      evidenceIds: [model],
      observed: oneLine(`Model check of ${model} broke a rule at this commit`),
    })
    blockingReasons.push(oneLine(`Model check of ${model} breaks a rule at this commit`))
  }

  for (const check of input.checks ?? []) {
    if (check.result === 'violated') {
      const name = fileOf(check.spec)
      if (!facts.brokenModels.includes(name)) {
        hasContradiction = true
        evidencePool.push(check.spec)
        requirements.push({
          id: `model:${name}`,
          summary: oneLine(`TLA+ model ${name} satisfies all invariants`),
          mandatory: true,
          state: 'contradicted',
          evidenceIds: [check.spec],
          observed: oneLine(check.broken ? `Violated ${check.broken}` : `Model check of ${name} violated`),
        })
        blockingReasons.push(oneLine(`Model check of ${name} breaks a rule at this commit`))
      }
    } else if (check.result === 'holds' && facts.onlyModels) {
      const name = fileOf(check.spec)
      evidencePool.push(check.spec)
      requirements.push({
        id: `model:${name}`,
        summary: oneLine(`TLA+ model ${name} satisfies all invariants`),
        mandatory: true,
        state: 'proven',
        evidenceIds: [check.spec],
      })
    }
  }

  for (const model of facts.uncheckedModels) {
    evidencePool.push(model)
    requirements.push({
      id: `model:${model}`,
      summary: oneLine(`TLA+ model ${model} checked at this commit`),
      mandatory: true,
      state: 'unknown',
      evidenceIds: [model],
      observed: oneLine(`Model check of ${model} was not run at this commit`),
    })
    blockingReasons.push(oneLine(`Model check of ${model} was not run at this commit`))
  }

  if (facts.conformance) {
    evidencePool.push('conformance')
    requirements.push({
      id: 'proof:conformance',
      summary: 'Committed proof coverage conformance verified',
      mandatory: true,
      state: 'proven',
      evidenceIds: ['conformance'],
    })
  }

  const hasProvableBehavior = !facts.onlyUnread && !facts.onlyModels && !facts.onlyTests && !facts.conformance && (defs.length > 0 || facts.proven > 0 || facts.unproven.length > 0 || (facts.ciPassed ?? 0) > 0)
  const changedProofMissing = hasProvableBehavior && (facts.changedProof === 0 || (facts.changedProof === undefined && facts.testsChanged === 0))
  const ciOnlyCount = facts.ciPassed ?? 0

  if (changedProofMissing && facts.proven > 0 && facts.unproven.length === 0) {
    requirements.push({
      id: 'proof:changed-test',
      summary: 'An added or changed test must fail when the change is reverted',
      mandatory: true,
      state: 'missing',
      evidenceIds: [],
    })
  }

  if (missingText) {
    requirements.push({
      id: 'reviewer:missing',
      summary: missingText,
      mandatory: true,
      state: 'missing',
      evidenceIds: [],
    })
    blockingReasons.push(oneLine(`Missing proof: ${missingText}`))
  }

  for (const parserSymbol of facts.parserUnavailable ?? []) {
    if (!parserUnavailableDefs.some((def) => def.symbol === parserSymbol)) {
      blockingReasons.push(oneLine(`${parserSymbol}: parser unavailable prevented revert verification`))
    }
  }

  const hasHighNodes = facts.high.length > 0 || (input.nodes ?? []).some((node) => !node.hidden && node.kind !== 'test' && (node.level?.current === 'high' || node.critical))
  const hasHighUnits = (input.units ?? []).some((unit) => unit.level === 'high' || unit.critical)
  const hasHigh = hasHighNodes || hasHighUnits
  if (hasHigh && !hasContradiction) {
    const names = facts.high.length ? facts.high.join(', ') : (input.units ?? []).filter((unit) => unit.level === 'high' || unit.critical).map((unit) => unit.title).join(', ')
    blockingReasons.push(oneLine(`High-risk change requires attention: ${names || 'rated high'}`))
  }

  const hasUnrunProvable =
    hasProvableBehavior &&
    (facts.testsNotRun === true ||
      defs.some((def) => def.proof === 'unknown' || def.proof === 'ci-passed' || isParserUnavailable(def)) ||
      (defs.length === 0 && facts.proven === 0 && ciOnlyCount > 0))

  const hasParserHold = parserUnavailableDefs.length > 0 || (facts.parserUnavailable?.length ?? 0) > 0
  const hasUnprovenProvable = hasProvableBehavior && (facts.proven === 0 || facts.unproven.length > 0 || changedProofMissing)
  const hasCiWithoutRevert = ciOnlyCount > 0 && (facts.proven === 0 || facts.unproven.length > 0 || changedProofMissing)
  const hasUnrunOnlyTests = Boolean(facts.onlyTests) && Object.values(facts.evidence ?? {}).some((entry) => entry.uncertain)

  if (hasCiWithoutRevert) {
    blockingReasons.push(oneLine(`Hosted CI file pass does not establish revert-tested proof of changed behavior (${facts.unproven.join(', ') || 'changed definition'})`))
  } else if (hasUnprovenProvable) {
    if (facts.unproven.length > 0) {
      blockingReasons.push(oneLine(`Changed behavior is not proven by a revert-tested run: ${facts.unproven.join(', ')}`))
    } else if (changedProofMissing) {
      blockingReasons.push('No added or changed test was measured proving a changed definition')
    } else if (facts.proven === 0) {
      blockingReasons.push('No test that ran proves a changed definition')
    }
  }
  if (hasUnrunOnlyTests) {
    blockingReasons.push('Changed test files did not run cleanly at head')
  }

  const risk: RiskState = hasHigh || hasContradiction ? 'risky' : hasUnrunProvable ? 'unknown' : 'safe'

  let proof: ProofState
  if (hasContradiction) {
    proof = 'contradicted'
  } else if (
    facts.uncheckedModels.length > 0 ||
    Boolean(missingText) ||
    hasParserHold ||
    hasCiWithoutRevert ||
    hasUnprovenProvable ||
    hasUnrunOnlyTests ||
    requirements.some(req => req.mandatory && req.state !== 'proven')
  ) {
    proof = 'missing'
  } else if (facts.onlyUnread || (!hasProvableBehavior && !facts.onlyModels && !facts.conformance)) {
    proof = 'not-applicable'
  } else {
    proof = 'demonstrated'
  }

  if (risk === 'unknown' && blockingReasons.length === 0) {
    blockingReasons.push('Tests did not run locally for changed behavior')
  }

  const finalBlocking = unique(blockingReasons, MAX_BLOCKING_REASONS)
  const finalEvidenceIds = unique(evidencePool, MAX_EVIDENCE_IDS)
  const exception = cleanException(input.exception)
  const waived = exception ? exceptionGrantsEligibility(exception, { head, base, risk, proof, requirements, now: input.now ?? Date.now() }) : false
  const held = risk !== 'safe' || proof === 'missing' || proof === 'contradicted' || finalBlocking.length > 0
  const eligibility: EligibilityState = held && !waived ? 'held' : 'eligible'

  let nextAction: string | null = null
  if (eligibility === 'held') {
    if (proof === 'contradicted') nextAction = 'Fix the failing test, broken model, or contradicted behavior and re-run verification.'
    else if (hasParserHold) nextAction = 'Provide a trusted parser/runtime so revert verification can run on the changed definitions.'
    else if (hasCiWithoutRevert) nextAction = 'Run local revert-tested proof against the changed definition instead of relying on a hosted CI file pass.'
    else if (facts.uncheckedModels.length > 0) nextAction = `Run TLC model checks for ${facts.uncheckedModels.join(', ')} at this commit.`
    else if (hasUnprovenProvable) nextAction = 'Add or update a test that fails when the change is reverted and passes with the change.'
    else if (missingText) nextAction = oneLine(`Provide the missing proof: ${missingText}`)
    else if (hasHigh) nextAction = 'Review and resolve the high-risk finding before merging.'
    else nextAction = 'Run verification tests at this commit to establish proof.'
  }

  return {
    policyVersion: 1,
    candidate: {
      ...(base ? { base } : {}),
      head,
      ...(effectiveTree ? { effectiveTree } : {}),
    },
    risk,
    proof,
    eligibility,
    requirements: requirementWindow(requirements),
    ...(requirements.length >= MAX_REQUIREMENTS ? { requirementCount: requirements.length } : {}),
    evidenceIds: finalEvidenceIds,
    blockingReasons: finalBlocking,
    nextAction,
    ...(exception ? { exception } : {}),
  }
}
