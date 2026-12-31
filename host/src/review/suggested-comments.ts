import type { ChangeAssessment, ReviewSuggestion } from '#shared/review/assessment.ts'
import { cachedAlignRows, changedRanges, type ChangeRange } from '#shared/review/diff.ts'
import type { ReviewStatus } from '#shared/review/status.ts'
import type { Review, ReviewFileContents } from '#shared/review/types.ts'
import { Unavailable } from '../commands.ts'
import type { NotesFile } from './store.ts'

/**
 * Assessment storage verifies the content IDs. Also check against the exact diff the reader can see:
 * partial captures, context-only files and a different diff alignment must not invent a place to comment.
 */
export function pendingSuggestions(
  assessment: ChangeAssessment | null,
  review: Review,
  files: readonly ReviewFileContents[],
  status: ReviewStatus,
  sent: NotesFile['sentSuggestions'],
): ReviewSuggestion[] {
  const { base, head } = review.change
  if (!assessment?.suggestions?.length || assessment.head !== head || assessment.summary.carried ||
    assessment.summary.range?.base !== base || assessment.summary.range.head !== head ||
    status.head !== head || status.state !== 'ready' || status.stale || status.historical || status.phase || status.carried ||
    status.landing || status.mergeAsked?.state === 'waiting' || status.mergeAsked?.state === 'merging' || status.assessment?.state !== 'ready' ||
    status.assessment.head !== head || status.assessment.summary?.at !== assessment.summary.at ||
    status.assessment.summary.carried || status.assessment.summary.range?.base !== base || status.assessment.summary.range.head !== head ||
    (status.comparison && status.comparison !== 'pending') || (status.startsAt && status.startsAt !== base)) return []

  const paths = new Set(assessment.suggestions.map(item => item.path))
  const eligible = new Map<string, string>()
  for (const file of review.files) {
    if (paths.has(file.path) && !file.binary && !file.summarized && file.status !== 'unchanged') eligible.set(file.id, file.path)
  }
  const changes = new Map<string, ChangeRange[]>()
  for (const file of files) {
    if (file.binary || eligible.get(file.fileId) !== file.path) continue
    const rows = cachedAlignRows(file, file.base ?? '', file.head ?? '')
    changes.set(file.path, changedRanges(file.fileId, rows))
  }
  return assessment.suggestions.filter(({ id, path, line, side }) =>
    sent?.[id] == null && changes.get(path)?.some(range => range.side === side && range.startLine <= line && line <= range.endLine))
}

export function selectedSuggestions(ids: readonly string[], pending: readonly ReviewSuggestion[]): ReviewSuggestion[] {
  const wanted = new Set(ids)
  const picked = pending.filter(item => wanted.has(item.id))
  if (wanted.size !== ids.length || ids.length > 8 || picked.length !== ids.length) {
    throw new Unavailable('A suggestion changed or was already sent. Reopen the review and check the selection again.')
  }
  return picked
}
