import type { IssueWork } from './protocol.ts'

/** Why the issue closes: its work is done, or it will not be done. The host command's words; gh says "not planned". */
export type CloseReason = 'completed' | 'not-planned'

export const CLOSE_REASONS: readonly { value: CloseReason; label: string }[] = [
  { value: 'completed', label: 'Completed' },
  { value: 'not-planned', label: 'Not planned' },
]

/** Hobkin's states for work that is over, which closing its issue leaves as it is. */
const OVER = new Set(['merged', 'done', 'declined', 'dropped'])

/** What closing the issue does to Hobkin's work for it, for the confirm to say: its item is declined while it is not finished. Null when nothing is filed or the work is over. */
export function closeWarning(work: IssueWork | null | undefined): string | null {
  if (!work || OVER.has(work.state)) return null
  switch (work.state) {
    case 'doing':
      return 'Hobkin is working on it now; the run stops and its item will be declined.'
    case 'waiting':
      return "Hobkin's item for it waits for you; it will be declined."
    case 'branch':
      return "Hobkin's finished work for it waits for your yes; it will be declined, and its branch stays."
    case 'pr':
      return "Hobkin's finished work for it waits for your yes; it will be declined, and its branch and PR stay."
    default:
      return "Hobkin's item for it is in the queue; it will be declined."
  }
}
