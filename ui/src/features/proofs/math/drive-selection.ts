import type { ProofRun } from '#shared/protocol/proofs.ts'
import { keep } from '../kept.ts'
import { relatedDefinition } from './proof-tree.ts'

/** Public step numbers are one-based positions in this run's stored proof tree, not repeating TLA+ labels. */
export function selectMathStep(run: ProofRun, step: number): boolean {
  if (!Number.isSafeInteger(step) || step < 1) return false
  const obligation = run.proof?.obligations[step - 1]
  if (!obligation) return false
  const block = relatedDefinition(obligation.label, run.definitions.map((definition) => definition.name))
  keep(run.id, (old) => ({ ...old, tab: 'math', math: { ...old.math, step: step - 1, block, all: true } }))
  return true
}

/** Never resolve a partial, case-insensitive or ambiguous definition name. */
export function selectMathDefinition(run: ProofRun, name: string): boolean {
  if (!name || run.definitions.filter((definition) => definition.name === name).length !== 1) return false
  keep(run.id, (old) => ({ ...old, tab: 'math', math: { ...old.math, block: name, step: null } }))
  return true
}

/** The caller scopes the root to the requested live run; confirm exact selected detail, not just a highlighted row. */
export function mathStepShown(root: HTMLElement, step: number): boolean {
  return Number.isSafeInteger(step) && step > 0 && [...root.querySelectorAll<HTMLElement>('[data-math-step-detail]')]
    .some((detail) => detail.dataset.mathStepDetail === String(step))
}

export function mathDefinitionShown(root: HTMLElement, name: string): boolean {
  return [...root.querySelectorAll<HTMLElement>('[data-block][aria-pressed="true"]')]
    .filter((block) => block.dataset.block === name).length === 1
}
