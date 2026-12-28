import type { ReviewListItem } from '#shared/review/status.ts'
import { agentDraftOf, changeAgentDraft } from '../work/use-agent-draft.ts'

export function projectReviews(rows: ReviewListItem[], work: { slug: string; repo?: string | null }) {
  return rows.filter(row => row.project === (row.kind === 'change' ? work.slug : work.repo))
}

export function preparedHead(row: ReviewListItem, rows: ReviewListItem[]): string | null {
  if (row.state !== 'ready' || row.outdated || !row.head || !/^[a-f0-9]{40}$/.test(row.head)) return null
  const same = rows.filter(r => r.id === row.id)
  return same.length === 1 && same[0] === row ? row.head : null
}

/** Just a draft in the same window. The recipient's existing words and attachments take priority. */
export function stageHandoff(id: string, text: string, available: boolean): boolean {
  if (!available || !text.trim() || agentDraftOf(id)) return false
  changeAgentDraft(id, text)
  return true
}
