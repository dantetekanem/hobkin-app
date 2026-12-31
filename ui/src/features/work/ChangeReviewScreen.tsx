import { useMemo, useRef } from 'react'
import { SCREEN_COLUMN, SCREEN_SCROLLER } from '@/app/screen-layout.ts'
import { useStops } from '@/app/stops.ts'
import { usePullRequests } from '@/integration/use-pulls.ts'
import { AiReviews } from './AiReviews.tsx'
import { queueRowsOf } from './ai-reviews.ts'
import { prioritiesOfWork } from './review-order.ts'
import { oneRowPerLayer, placeLookup } from './review-stacks.ts'
import { waitingRows } from './review-story.ts'
import { rowKey, useRowFocus } from './row-keys.ts'
import { useWorkView } from './store.ts'
import { useReviewList } from './use-review-list.ts'
import { partitionReviews } from './yolo-inbox.ts'

/** The same one-per-layer count as the user's Change Review inbox, excluding YOLO-handled and unstarted backlog rows. */
export function useReviewCount() {
  const { work, live } = useWorkView()
  const { list } = useReviewList(live, { fast: false })
  const pulls = usePullRequests()
  const finished = work?.finished
  const merging = work?.merging
  return useMemo(() => {
    const place = placeLookup((finished ?? []).flatMap(group => group.changes), pulls, merging)
    const rows = oneRowPerLayer(queueRowsOf(list), place)
    const { forUser } = partitionReviews(rows, work)
    return waitingRows(forUser).length + forUser.filter(row => row.state.kind === 'requested').length
  }, [list, finished, pulls, merging, work])
}

/** Work supplies optional priorities and stack metadata, never the scope of Change Review. */
export function ChangeReviewScreen() {
  const main = useRef<HTMLDivElement>(null)
  useStops(main)
  const { work, live } = useWorkView()
  const reviews = useReviewList(live, { keepLast: true })
  const priorityOf = useMemo(() => prioritiesOfWork(work), [work])
  const { onFocus, onBlur } = useRowFocus(main, reviews.list)
  return (
    <div ref={main} data-review-queue="" onKeyDownCapture={rowKey} onFocus={onFocus} onBlur={onBlur} className={`${SCREEN_SCROLLER} pb-20`}>
      <div className={SCREEN_COLUMN}>
        <h1 className="mb-5 font-heading text-[26px] leading-tight font-semibold tracking-[-0.025em]">Change Review</h1>
        <AiReviews live={live} reviews={reviews} priorityOf={priorityOf} />
      </div>
    </div>
  )
}
