import type { ProofRun } from '#shared/protocol/proofs.ts'
import { keepGraph } from '../kept.ts'
import { stateGraph } from './model.ts'

/** Public steps are one-based; kept selections are zero-based. Reject before mutating. */
export function selectGraphStep(run: ProofRun, step: number): boolean {
  if (!Number.isSafeInteger(step) || step < 1 || step > (run.trace?.length ?? 0)) return false
  const graph = stateGraph(run)
  const id = graph.path[step - 1]
  if (!id) return false
  keepGraph(run.id, { picked: { id, step: step - 1 } })
  return true
}

export function qualifiedState(run: string, id: string): string {
  return `${run}/${id}`
}

export function pickQualifiedState(run: string, states: ReadonlyMap<string, unknown>, address: string): string | null {
  const prefix = `${run}/`
  if (!address.startsWith(prefix)) return null
  const id = address.slice(prefix.length)
  return states.has(id) ? id : null
}

/** Attest the mounted inspector, not merely the requested selection in memory. */
export function graphStepShown(root: HTMLElement, step: number, run?: string): boolean {
  const inspector = root.querySelector<HTMLElement>('[data-proof-graph-inspector]')
  return inspector != null && inspector.dataset.proofGraphStep === String(step) && (run === undefined || inspector.dataset.proofGraphInspector === run)
}
