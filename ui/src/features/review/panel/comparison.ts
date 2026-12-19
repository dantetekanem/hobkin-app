import type { ChangeAssessment } from '#shared/review/assessment.ts'
import type { Review, ReviewComparison, ReviewNode, ReviewObservation } from '#shared/review/types.ts'
import type { SessionStore } from '../state/session.ts'
import { showsBrief, terms } from './brief.ts'
import type { defense, reviewOpening } from './defense.ts'
import { openEvidenceNode } from './open-evidence.ts'

type Plan = ReturnType<typeof defense>
type Example = ReviewComparison | ReviewNode
export type Comparison = ReviewComparison | { kind: 'recorded'; test: ReviewNode; run: NonNullable<ReviewNode['testContrast']> }

/** A reading aid can use two exact anchors even on a partial map. Missing material is not fetched. */
function location(review: Review, pair: ReviewComparison, side: 'base' | 'head', nodes?: ReadonlyMap<string, ReviewNode>) {
  const { node: id, line } = pair[side]
  const node = nodes?.size ? nodes.get(id) : review.nodes.find(n => n.id === id)
  const face = side === 'base' ? 'deleted' : 'added'
  const anchor = node?.anchors.find(a => a.side === face && a.startLine <= line && line <= a.endLine)
  if (!node || !anchor || !anchor.hash || node.anchors.some(a => a.fileId !== anchor.fileId) ||
      (node.kind !== 'code' && node.kind !== 'file') || node.change === 'unchanged') return
  const file = review.files.find(f => f.id === anchor.fileId)
  if (file && !file.binary && !file.summarized) return { node: id, line, side: face } as const
}

/** One useful comparison. Never attach an unrelated test to a prediction or turn a mutation into a base run. */
export function comparisonOf(review: Review, plan: Plan, opening: ReturnType<typeof reviewOpening>, assessment?: ChangeAssessment | null): Comparison | null {
  const { head, base } = review.change
  const range = assessment?.summary.range
  if (plan.historical || assessment?.summary.carried || (assessment && assessment.head !== head) ||
      (range && (range.base !== base || range.head !== head))) return null
  const valid = (pair: ReviewComparison) => location(review, pair, 'base', plan.nodes) && location(review, pair, 'head', plan.nodes)
  const example = opening?.example?.node
  const trigger = example && plan.facts.get(example.id)?.find(fact => fact.question?.text === opening.question)?.comparison
  if (trigger && valid(trigger)) return trigger
  const rules = review.observations?.filter(fact => fact.comparison && fact.side === 'added' && !fact.question &&
    fact.comparison.head.node === fact.node) ?? []
  const requested = terms(review.change.title)
  const named = rules.filter(fact => {
    const subject = [...terms(fact.comparison!.subject)]
    return subject.length > 0 && subject.every(word => requested.has(word))
  })
  const rule = (rules.find(fact => plan.main?.focus.includes(fact.node)) ??
    (named.length === 1 ? named[0] : review.change.files <= 3 && rules.length === 1 ? rules[0] : undefined))?.comparison
  if (rule && valid(rule)) return rule
  if (range && assessment?.summary.storyBy === 'model' && review.prediction?.kind === 'prediction' && valid(review.prediction)) return review.prediction
  if (range && example?.testContrast && example.status === 'proves-change' && !example.runnerError && !example.ranIn) {
    return { kind: 'recorded', test: example, run: example.testContrast }
  }
  return null
}

/** This is a presentation choice for one open review. No verdict, stored progress or test result changes. */
export function selectExample(store: SessionStore, example: Example, index: number) {
  const state = store.getState()
  if (!showsBrief(state)) return
  const { review } = state
  if (!Number.isInteger(index) || index < 0 || index >= ('choices' in example ? example.choices.length : 2)) return
  if ('choices' in example ? review.prediction !== example && !review.observations?.some(row => row.comparison === example)
    : !example.testContrast || !review.nodes.includes(example)) return
  store.setState({ exampleChoice: { example, index } })
}

export function inspectSide(store: SessionStore, pair: ReviewComparison, side: 'base' | 'head', snapshot: string) {
  const state = store.getState()
  if (!showsBrief(state)) return
  const { review, nodeOf, exampleChoice } = state
  if (review.snapshot !== snapshot || (pair !== review.prediction && !review.observations?.some(row => row.comparison === pair))) return
  const point = location(review, pair, side, nodeOf)
  const choice = pair.choices[exampleChoice?.example === pair ? exampleChoice.index : 0]
  if (!point || !choice) return
  const result = side === 'base' ? choice.before : choice.after
  const label = pair.kind === 'prediction' ? 'AI prediction, not a run' : 'Calculated from code'
  const fact: ReviewObservation = { ...point, text: `${label}: ${pair.subject} · ${choice.input} → ${result}`, contrast: pair.why }
  openEvidenceNode(store, point.node, fact)
}
