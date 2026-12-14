import type { ReviewNeeds } from '#shared/review/needs.ts'
import { whereInWords, type Note } from '#shared/review/notes.ts'
import type { ReviewStatus } from '#shared/review/status.ts'
import type { Review, StoryStep } from '#shared/review/types.ts'
import type { UnitMatter, WhatMatters } from './sidebar.ts'

export const INVESTIGATION_ACTIONS = [
  { id: 'counterexample', label: 'Try a counterexample', output: 'Smallest failing input, expected and actual behavior, command and result.' },
  { id: 'callers', label: 'Trace callers', output: 'Production entry, affected consumer and reachable input.' },
  { id: 'races', label: 'Check retries and races', output: 'Shortest event sequence, persisted state and missing guard.' },
  { id: 'rollback', label: 'Check rollback', output: 'Exposed users, detection signal and side effects that survive reversal.' },
  { id: 'regressions', label: 'Find past regressions', output: 'Relevant fix or revert and whether its failure case is still covered.' },
  { id: 'api-contract', label: 'Verify an API contract', output: 'Exact dependency version, official source or installed implementation and a local check.' },
] as const

export type InvestigationAction = (typeof INVESTIGATION_ACTIONS)[number]['id']
export interface InvestigationScope {
  key: string
  about: Pick<Note, 'step' | 'target'>
  criterion: { id: string; text: string } | null
  gap: string
  revision: string
}

/** A stable identity for a captured range, not the checkout's moving branch name. */
export const investigationRevision = (review: Review) => JSON.stringify([review.id, review.change.base, review.change.head])

export interface InvestigationEntry {
  request: number
  reviewId: string
  head: string
  scopeKey: string
  actionId: InvestigationAction
  state: 'in-flight' | 'answered' | 'failed' | 'cancelled'
  stale?: true
  archivedForHead?: string
  error?: string
}

export function investigationPrompt(review: Review, scope: InvestigationScope, id: InvestigationAction): string {
  const action = INVESTIGATION_ACTIONS.find((item) => item.id === id)!
  return [
    `Investigation: ${action.label}`,
    scope.criterion ? `Criterion: ${scope.criterion.id} — ${scope.criterion.text}` : '',
    `Commit range: ${review.change.base}..${review.change.head}`,
    `Target: ${whereInWords(review, scope.about)}`,
    `Evidence gap: ${scope.gap}`,
    `Required output: ${action.output}`,
    'Reply in the review chat. Do not post a verdict, leave notes, or move the reviewer. Report what you could not verify; do not invent a result.',
    'Research only: inspect and verify locally if safe; do not edit code, publish, push, or merge. Only verified results change eligibility.',
  ].filter(Boolean).join('\n')
}

export type EvidenceTarget = { node: string } | { step: string }
export interface PrimaryDecision {
  verdict: 'hold' | 'ready' | 'waiting'
  headline: string
  observed: string
  primaryAction: { label: string; actionId: InvestigationAction } | null
  evidenceTarget: EvidenceTarget | null
  scope: InvestigationScope
}

type RecordValue = Record<string, unknown>
const record = (value: unknown): RecordValue | undefined => value != null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined
const words = (value: unknown): string => typeof value === 'string' ? value.trim() : ''
const strings = (value: unknown): string[] => Array.isArray(value) ? value.map(words).filter(Boolean) : []

/** Accept only the parts of the new wire decision that we use, and only from this candidate. */
function decisionFor(needs: ReviewNeeds, review: Review) {
  const decision = record((needs as ReviewNeeds & { decision?: unknown }).decision)
  const candidate = record(decision?.candidate)
  if (!decision || decision.policyVersion !== 1 || candidate?.head !== review.change.head || (candidate.base !== undefined && candidate.base !== review.change.base)) return null
  const { proof, risk, eligibility, requirements } = decision
  if ((eligibility !== 'eligible' && eligibility !== 'held') || (risk !== 'safe' && risk !== 'risky' && risk !== 'unknown') || (proof !== 'demonstrated' && proof !== 'missing' && proof !== 'contradicted' && proof !== 'not-applicable') || !Array.isArray(requirements)) return null
  return {
    proof, eligibility,
    reason: strings(decision.blockingReasons)[0],
    nextAction: words(decision.nextAction),
    evidenceIds: strings(decision.evidenceIds),
    requirements: requirements.flatMap((value: unknown) => {
      const item = record(value)
      const id = words(item?.id)
      const state = item?.state
      const mandatory = item?.mandatory
      return item && id && typeof mandatory === 'boolean' && (state === 'missing' || state === 'unknown' || state === 'proven' || state === 'contradicted')
        ? [{ id, state, mandatory, summary: words(item.summary), observed: words(item.observed), evidenceIds: strings(item.evidenceIds) } as const] : []
    }),
  }
}

const stepFor = (review: Review, node: string | null, criterionId?: string): StoryStep | undefined =>
  review.story.find((step) => node != null && step.focus.includes(node)) ?? review.story.find((step) => criterionId != null && step.criteria.includes(criterionId))

function scopeFor(review: Review, key: string, gap: string, node: string | null, step?: StoryStep, criterion: InvestigationScope['criterion'] = null): InvestigationScope {
  return { key, gap, criterion, revision: investigationRevision(review), about: {
    step: (step ?? stepFor(review, node, criterion?.id) ?? review.story[0])?.id ?? '',
    target: node ? { kind: 'node', node } : { kind: 'step' },
  } }
}

export function unitInvestigationScope(review: Review, unit: UnitMatter, steps: readonly StoryStep[]): InvestigationScope {
  const step = unit.step == null ? stepFor(review, unit.node) : steps[unit.step]
  const criterion = review.nodes.find((node) => node.kind === 'criterion' && (node.id === unit.node || step?.criteria.includes(node.id)))
  const gap = unit.mark ? `${unit.text}: ${unit.mark}` : `${unit.text}: what behavior has been demonstrated on this revision?`
  return scopeFor(review, `unit:${unit.key}`, gap, unit.node, step, criterion ? { id: criterion.id, text: criterion.summary } : null)
}

const sentence = (line: string) => /[.!?]$/.test(line) ? line : `${line}.`
/** Older host warnings have no proof enum. Only explicit observed/reproduced failures qualify. */
const observedFailure = (line: string) => /\b(?:base (?:returned|passed)[^.!?]*[.!?]\s*(?:this change|head) (?:throws|failed|returns)|(?:observed|reproduced) (?:a )?(?:failure|regression|contradiction)|(?:the )?test (?:failed|reproduced the failure))\b/i.test(line)

/** A review decision is evidence-led, and never derived from an agent investigation response. */
export function primaryDecision(review: Review, matters: Pick<WhatMatters, 'units'>, status: ReviewStatus | null, steps: readonly StoryStep[] = review.story): PrimaryDecision | null {
  const { base, head } = review.change
  const outdated = status?.stale || (status?.head != null && status.head !== head) || (status?.startsAt != null && status.startsAt !== base)
  const current = outdated ? null : status
  const assessment = current?.assessment?.head === head ? current.assessment : null
  const needs = current?.needs?.filter((entry) => entry.head === head && !entry.atOtherCommit && (!entry.base || entry.base === base)) ?? []
  const decisions = needs.flatMap((entry) => decisionFor(entry, review) ?? [])
  const requirements = decisions.flatMap((decision) => decision.requirements.map((requirement) => ({ requirement, decision })))
  const criteria = review.nodes.filter((node) => node.kind === 'criterion')
  const isCriterion = (id: string) => /^A\d+$/i.test(id) || criteria.some((node) => node.id === id)
  const evidenceNode = (ids: string[]) => ids.map((id) => review.nodes.find((node) => node.id === id || id.startsWith(`${node.id}:`)) ?? review.nodes.find((node) => node.subtitle === id)).find(Boolean)?.id ?? null
  const display = (verdict: PrimaryDecision['verdict'], title: string, observed: string, scope: InvestigationScope, label?: string, target?: string | null): PrimaryDecision => ({
    verdict, headline: `${verdict === 'hold' ? 'Hold' : verdict === 'waiting' ? 'Waiting' : 'Ready'} · ${title}`, observed, scope,
    primaryAction: label ? { label, actionId: 'counterexample' } : null,
    evidenceTarget: target ? { node: target } : scope.about.target.kind === 'node' ? { node: scope.about.target.node } : scope.about.step ? { step: scope.about.step } : null,
  })
  const general = (gap: string) => scopeFor(review, 'review', gap, null)
  if (outdated) {
    const fact = 'This graph shows a different commit range from the current revision.'
    return display('waiting', 'Current review is pending', fact, general(fact))
  }
  const forRequirement = (id: string, summary: string, observation: string, label: string, target?: string | null) => {
    const node = criteria.find((entry) => entry.id === id)
    const text = summary || node?.summary || ''
    const criterion = isCriterion(id) ? { id, text } : null
    const nodeId = node?.id ?? target ?? null
    const headline = criterion && text ? `${id} — ${text}` : text || id
    const gap = criterion || !text ? observation : `${text}: ${observation}`
    return display('hold', headline, observation, scopeFor(review, `${criterion ? 'criterion' : 'requirement'}:${id}`, gap, nodeId, stepFor(review, nodeId, criterion?.id), criterion), label, target)
  }
  const contradictions = requirements.filter(({ requirement }) => requirement.state === 'contradicted')
  const contradicted = contradictions.find(({ requirement }) => isCriterion(requirement.id)) ?? contradictions[0]
  if (contradicted) {
    const { requirement, decision } = contradicted
    return forRequirement(requirement.id, requirement.summary, requirement.observed || decision.reason || 'The current proof decision records a contradiction.', decision.nextAction || 'Check the contradiction', evidenceNode(requirement.evidenceIds))
  }
  const criterionFailure = criteria.find((node) => observedFailure(words(node.warning)))
  if (criterionFailure) return forRequirement(criterionFailure.id, criterionFailure.summary, words(criterionFailure.warning), 'Check the contradiction')
  const contradiction = decisions.find((decision) => decision.proof === 'contradicted')
  if (contradiction) {
    const fact = contradiction.reason || 'The current proof decision records a contradiction.'
    const node = evidenceNode(contradiction.evidenceIds)
    return display('hold', 'Contradicting evidence', fact, scopeFor(review, 'contradiction', fact, node), contradiction.nextAction || 'Check the contradiction')
  }
  const failedTest = review.nodes.find((node) => node.kind === 'test' && node.status === 'failed')
  if (failedTest) {
    const fact = `The test ${failedTest.title} failed${failedTest.ranIn ? ` in ${failedTest.ranIn.job}` : ''}.`
    const linked = criteria.find((criterion) => review.edges.some((edge) => edge.kind === 'proves' && edge.from === criterion.id && edge.to === failedTest.id))
    if (linked) return forRequirement(linked.id, linked.summary, fact, 'Check the failing test', failedTest.id)
    return display('hold', 'A test failed', fact, scopeFor(review, `test:${failedTest.id}`, fact, failedTest.id), 'Check the failing test')
  }
  const ci = current?.ci?.head === head ? current.ci : null
  if (ci?.state === 'failed' && ci.failed.length) {
    const fact = `CI reported a failed check: ${sentence(ci.failed[0]!)}`
    return display('hold', 'A CI check failed', fact, general(fact), 'Investigate the check')
  }

  const reportedFailure = [words(assessment?.summary?.why), ...needs.map((entry) => words(entry.missing))].find(observedFailure)
  if (reportedFailure) {
    const criterion = criteria.find((node) => reportedFailure.startsWith(`${node.id} `) || reportedFailure.startsWith(`${node.id}:`))
    if (criterion) return forRequirement(criterion.id, criterion.summary, reportedFailure, 'Check the contradiction')
    return display('hold', 'Review observed a failure', reportedFailure, general(reportedFailure), 'Check the contradiction')
  }

  const missingRequirements = requirements.filter(({ requirement }) => requirement.mandatory && (requirement.state === 'missing' || requirement.state === 'unknown'))
  const unproven = criteria.find((node) => node.status === 'unproven' || (node.status !== 'proven' && words(node.warning)))
  const missing = missingRequirements.find(({ requirement }) => isCriterion(requirement.id)) ?? (unproven ? undefined : missingRequirements[0])
  if (missing || unproven) {
    const id = missing?.requirement.id ?? unproven!.id
    const node = criteria.find((entry) => entry.id === id)
    const subject = isCriterion(id) ? 'criterion' : 'requirement'
    const context = missing?.requirement.observed || words(node?.warning) || needs.map((entry) => words(entry.missing)).find(Boolean) || (ci?.state === 'passed' ? `CI passed, but that result does not demonstrate this ${subject}.` : '')
    const fact = `This ${subject} has not been demonstrated.${context ? ` ${sentence(context)}` : ''}`
    return forRequirement(id, missing?.requirement.summary || node?.summary || '', fact, missing?.decision.nextAction || 'Check missing proof', evidenceNode(missing?.requirement.evidenceIds ?? []))
  }
  const proofGap = decisions.find((decision) => decision.proof === 'missing')
  const gap = needs.map((entry) => words(entry.missing)).find(Boolean) || proofGap?.reason
  const floor = needs.flatMap((entry) => entry.floors ?? [])[0]
  if (gap || floor || proofGap) {
    const fact = gap || (floor ? `${floor.name} is rated ${floor.score}; the required floor is ${floor.needs}.` : 'Required behavior has not been demonstrated.')
    return display('hold', 'Missing required evidence', sentence(fact), general(fact), proofGap?.nextAction || 'Check missing proof', evidenceNode(proofGap?.evidenceIds ?? []))
  }
  const unit = matters.units.find((entry) => entry.level === 'high' && entry.critical) ?? matters.units[0]
  if (unit) {
    const scope = unitInvestigationScope(review, unit, steps)
    return display('hold', unit.text, 'The review has not demonstrated that this part works as intended.', scope, 'Check the risk')
  }
  const held = decisions.find((decision) => decision.eligibility === 'held')
  if (held || assessment?.summary?.deploy === 'risky') {
    const fact = held?.reason || 'The review has not demonstrated that the change is safe to deploy.'
    return display('hold', 'Deployment risk is unresolved', fact, general(fact), held?.nextAction || 'Check the risk', evidenceNode(held?.evidenceIds ?? []))
  }
  if (current?.mergeAsked?.state === 'failed') {
    const fact = current.mergeAsked.why || 'The requested merge did not complete.'
    return display('hold', 'Merge did not complete', fact, general(fact))
  }
  if (ci?.state === 'pending' || current?.state === 'preparing' || assessment?.state === 'running' || assessment?.state === 'queued' || current?.mergeAsked?.state === 'waiting' || current?.landing?.state === 'refreshing' || current?.turn) {
    const fact = 'Checks or review work are still pending for this revision.'
    return display('waiting', 'Checks are pending', fact, general(fact))
  }
  if (decisions.some((decision) => decision.eligibility === 'eligible') || assessment?.summary?.deploy === 'safe' || current?.landing?.state === 'merged') {
    const fact = current?.landing?.state === 'merged' ? 'The host reports this change as merged.' : 'The current review reports no blocking gap.'
    return display('ready', 'No blocking gap', fact, general(fact))
  }
  return null
}
