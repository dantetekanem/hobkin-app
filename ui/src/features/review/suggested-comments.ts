import { createStore } from 'zustand/vanilla'
import type { ChangeAssessment, ReviewSuggestion } from '#shared/review/assessment.ts'
import type { ReviewStatus } from '#shared/review/status.ts'
import type { ReviewChange } from '#shared/review/types.ts'

export interface SuggestedComments {
  items: readonly ReviewSuggestion[]
  /** A fresh array on every change, in the same order as the items on screen. */
  ids: string[]
}

/** One transient selection for the open comparison (not review notes or saved window memory). */
export function createReviewSuggestions() {
  const store = createStore<{ drafts: SuggestedComments | null }>(() => ({ drafts: null }))
  let comparison = ''
  let revision = ''
  const excluded = new Set<string>()
  const idsOf = (items: readonly ReviewSuggestion[]) => items.filter(({ id }) => !excluded.has(id)).map(({ id }) => id)
  const sync = (review: { id: string; snapshot: string; change: Pick<ReviewChange, 'base' | 'head'> }, assessment: ChangeAssessment | null, status: ReviewStatus | null) => {
    const { base, head } = review.change
    const next = JSON.stringify([review.id, base, head])
    if (next !== comparison) {
      comparison = next
      excluded.clear()
    }
    const range = assessment?.summary.range
    const ready = status?.assessment
    const valid = status?.state === 'ready' && status.id === review.id && status.head === head &&
      !status.stale && !status.phase && !status.carried && !status.historical && !status.landing && status.mergeAsked?.state !== 'waiting' && status.mergeAsked?.state !== 'merging' &&
      (status.startsAt == null || status.startsAt === base) && (status.comparison == null || status.comparison === 'pending') &&
      assessment?.head === head && !assessment.summary.carried && range?.base === base && range.head === head &&
      ready?.state === 'ready' && ready.head === head && ready.summary?.at === assessment.summary.at &&
      !ready.summary.carried && ready.summary.range?.base === base && ready.summary.range.head === head
    const seen = new Set<string>()
    const items = valid ? (assessment.suggestions ?? []).filter(({ id, level }) => {
      if ((level !== 'mid' && level !== 'high') || !/^[a-f0-9]{24}$/.test(id) || seen.has(id)) return false
      seen.add(id)
      return true
    }).slice(0, 8) : []
    const version = items.length ? JSON.stringify([comparison, review.snapshot, assessment?.summary.at, items]) : ''
    if (version === revision) return
    revision = version
    store.setState({ drafts: items.length ? { items, ids: idsOf(items) } : null })
  }
  const toggle = (id: string, checked: boolean) => {
    const drafts = store.getState().drafts
    if (!drafts?.items.some((item) => item.id === id) || drafts.ids.includes(id) === checked) return
    if (checked) excluded.delete(id)
    else excluded.add(id)
    store.setState({ drafts: { items: drafts.items, ids: idsOf(drafts.items) } })
  }
  return Object.assign(store, { sync, toggle })
}

export type ReviewSuggestionsStore = ReturnType<typeof createReviewSuggestions>
