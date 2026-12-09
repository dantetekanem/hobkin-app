import type { FinishedChange, WorkState } from '#shared/protocol/work.ts'
import { offersTryIt } from './try-it.ts'

// Only the exact card version that mounted the real sheet can satisfy the open.
export const tryItVersion = (change: FinishedChange) => JSON.stringify([change.key, change.head, change.branch, change.pr, change.at ?? null, change.title])
export function tryItSelection(work: WorkState, key: string): string | undefined {
  const cards = work.finished.flatMap(group => group.changes).filter(change => change.key === key)
  return cards.length === 1 && work.projects.filter(project=>project.slug===cards[0]!.slug).length===1 && offersTryIt(cards[0]!, work.projects) ? tryItVersion(cards[0]!) : undefined
}
const unique = (scope: ParentNode, attribute: string, value: string) => {
  const nodes = [...scope.querySelectorAll<HTMLElement>(`[${attribute}]`)].filter(node => node.getAttribute(attribute) === value && !node.closest('[data-ending-style], [hidden], [aria-hidden="true"]'))
  return nodes.length === 1 ? nodes[0] : undefined
}
export function openTryItMenu(page: Document, row: HTMLElement, key: string, click: (node: HTMLElement, before?: () => void) => boolean, aboutToClick: () => void): boolean {
  const popup = unique(page, 'data-work-try-popup', key)
  if (popup) {
    const item = unique(popup, 'data-work-try-item', key)
    return !!item && click(item, aboutToClick)
  }
  const trigger = unique(row, 'data-work-try-menu', key)
  if (trigger && trigger.getAttribute('aria-expanded') !== 'true') click(trigger)
  return false
}
export function readTryItReceipt(page: Document, key: string, expected: string, drawn: (node: Element | null | undefined) => node is HTMLElement, reachable: (node: HTMLElement) => boolean): boolean {
  const popup = unique(page, 'data-work-try-key', key)
  const panel = popup && unique(popup, 'data-work-try-version', expected)
  const lines = panel?.querySelector<HTMLElement>('[data-work-try-run-lines]')
  return !!popup && !!panel && !!lines && drawn(popup) && reachable(popup) && drawn(lines) && !!lines.textContent?.trim()
    && panel.getAttribute('data-work-try-guide-slug') === key.split(':')[0]
    && ['read', 'failed'].includes(panel.getAttribute('data-work-try-guide') ?? '')
}
