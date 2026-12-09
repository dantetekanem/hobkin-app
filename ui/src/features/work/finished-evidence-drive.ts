import type { FinishedChange } from '#shared/protocol/work.ts'
import type { ProofsState } from '#shared/protocol/proofs.ts'
import { finishedReviewId } from '@/features/review/entry.ts'

/** Read-only evidence destinations. Text on the card is not itself a link. Proofs must be
 * named by a rendered card control AND observed at this exact project/item/full head. */
export function finishedEvidenceSelection(change: FinishedChange, proofs: ProofsState | null | undefined, part: 'proof' | 'review' | 'pr', run?: string): string | undefined {
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(change.head ?? '')) return
  if (part === 'proof') {
    if (!run || change.proofCheck?.run !== run && !change.models?.some(fact => fact.run === run && fact.state !== 'unchecked')) return
    const matches = proofs?.runs.filter(candidate => candidate.id === run) ?? []
    const saved = matches.length === 1 ? matches[0] : undefined
    return saved && saved.project === change.slug && saved.item === change.item && saved.head === change.head && saved.outcome !== 'checking' ? `proof:${run}` : undefined
  }
  if (run !== undefined) return
  if (part === 'review') {
    const id = finishedReviewId(change, true)
    // Opening this ordinary control may prepare a review: focus it, do not activate it.
    return id && change.choices.some(choice => choice.value === 'diff') ? `review:${id}` : undefined
  }
  return change.pr && /^https:\/\/[^\s\x00-\x1f\x7f]+$/.test(change.pr) && change.choices.some(choice => choice.value === 'open') ? change.pr : undefined
}

type Part = 'proof' | 'review' | 'pr'
function exact(scope: ParentNode, attribute: string, value: string): HTMLElement[] {
  return [...scope.querySelectorAll<HTMLElement>(`[${attribute}]`)].filter(node => node.getAttribute(attribute) === value && !node.closest('[hidden], [inert], [data-ending-style], [aria-hidden="true"], [data-base-ui-inert]'))
}

/** Never resolve a generic row click. Prefer the score's named run, then the model's
 * first chip (a model and its formal proof can be two ordinary buttons for one run). */
export function finishedEvidenceControl(row: HTMLElement, part: Part, destination: string): HTMLElement | undefined {
  if (part === 'proof') {
    const run = destination.startsWith('proof:') ? destination.slice(6) : ''
    if (!run) return
    const score = exact(row, 'data-work-proof-score-run', run)
    if (score.length) return score.length === 1 && score[0]!.matches('button') ? score[0] : undefined
    const chips = exact(row, 'data-work-proof-run', run)
    // The marker is on the first chip for each distinct run in a chip list.
    return chips.length === 1 && chips[0]!.matches('button') ? chips[0] : undefined
  }
  const nodes = exact(row, `data-work-evidence-${part}`, destination)
  const node = nodes.length === 1 ? nodes[0] : undefined
  if (part === 'review') return node?.matches('button') ? node : undefined
  return node?.matches('a[href]') && node.getAttribute('href') === destination ? node : undefined
}

/** Selection alone is not evidence: the loaded whole run must be visibly mounted. */
export function proofEvidenceReceipt(owner: ParentNode, project: string, item: string, head: string, run: string, drawn: (node: Element | null | undefined) => boolean): boolean {
  const nodes = exact(owner, 'data-work-proof-complete', run)
  const node = nodes.length === 1 ? nodes[0] : undefined
  return !!node && drawn(node) && node.getAttribute('data-work-proof-project') === project && node.getAttribute('data-work-proof-item') === item && node.getAttribute('data-work-proof-head') === head && node.getAttribute('data-ui-drive-entity-id') === run
}
