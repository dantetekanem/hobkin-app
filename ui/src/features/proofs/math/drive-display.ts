import type { ProofRun } from '#shared/protocol/proofs.ts'
import { keepMath, type KeptMath, type MathMode } from '../kept.ts'
import { foldRows, proofRows } from './proof-tree.ts'

export interface MathDisplayOptions {
  mode: MathMode | null
  steps: 'all' | 'fewer' | null
}

/** Configure the same per-run state as the native controls, only when every requested choice is available. */
export function applyMathDisplay(run: ProofRun, options: MathDisplayOptions): boolean {
  const canChooseMode = run.definitions.length > 0
  const rows = run.proof ? proofRows(run.proof) : []
  const canFoldSteps = rows.length > foldRows(rows).length

  if (options.mode !== null && !canChooseMode) return false
  if (options.steps !== null && !canFoldSteps) return false

  const patch: Partial<Pick<KeptMath, 'mode' | 'all'>> = {}
  if (options.mode !== null) patch.mode = options.mode
  if (options.steps !== null) patch.all = options.steps === 'all'
  if (Object.keys(patch).length > 0) keepMath(run.id, patch)
  return true
}

/** Confirm the mounted run's actual controls, never only the kept request. */
export function mathDisplayShown(root: HTMLElement, run: ProofRun, options: MathDisplayOptions): HTMLElement | null {
  const matching = [...root.querySelectorAll<HTMLElement>('[data-math-run]')]
    .filter((element) => element.dataset.mathRun === run.id)
  if (matching.length !== 1) return null
  const mounted = matching[0]!

  if (options.mode !== null) {
    const mode = mounted.querySelector<HTMLElement>(
      `[role="radiogroup"][aria-label="How to read it"] [role="radio"][data-value="${options.mode}"]`,
    )
    if (!mode || mode.getAttribute('aria-checked') !== 'true') return null
  }

  if (options.steps !== null) {
    const expanded = options.steps === 'all'
    const expectedText = expanded ? 'Fold the proved steps' : 'Show every step'
    const toggle = [...mounted.querySelectorAll<HTMLButtonElement>('button[aria-expanded]')]
      .find((button) => button.getAttribute('aria-expanded') === String(expanded) && button.textContent?.trim() === expectedText)
    if (!toggle || toggle.disabled) return null
  }

  return mounted
}
