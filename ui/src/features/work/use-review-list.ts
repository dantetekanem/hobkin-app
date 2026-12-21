import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReviewList } from '#shared/review/status.ts'
import { useHost } from '@/lib/host/index.ts'
import { followReviewList, reviewListOwner, type ReviewListFollow } from './review-list-follow.ts'
import { SAMPLE_REVIEW_LIST } from './sample-reviews.ts'

export interface ReviewListView {
  /** Null until there is a list from this host. */
  list: ReviewList | null
  /** Opening or explicitly refreshing the list. Routine polling stays quiet. */
  reading: boolean
  /** Why the last ask failed. The list from before stays. */
  error: string | null
  /** Reads the list now, as after a review was started again. Nothing to do without a host. */
  refresh: () => void
}

type Shown = Omit<ReviewListView, 'refresh'>
type HostRead = Shown & { home: string | null; epoch:number }

// Change Review can reopen before its next read resolves. Keep only its last successful list, in memory.
let lastQueueList: { home: string; epoch:number; list: ReviewList } | null = null

const SAMPLE: Shown = { list: SAMPLE_REVIEW_LIST, reading: false, error: null }

/**
 * Every AI review the host knows, followed while the screen is open (`review-list-follow.ts`), and asked anew from
 * another host. Without a host, the sample.
 */
export function useReviewList(live: boolean, { keepLast = false, fast = true } = {}): ReviewListView {
  const home = useHost((state) => state.home)
  const epoch = useHost((state) => state.epoch)
  const disconnected = useHost((state) => state.link === 'lost')
  const [view, setView] = useState<HostRead | null>(null)
  const retained = keepLast && lastQueueList?.home === home && lastQueueList?.epoch === epoch ? lastQueueList.list : null
  const following = useRef<ReviewListFollow | null>(null)
  const refresh = useCallback(() => {
    if (!following.current) return
    setView((shown) => shown && { ...shown, reading: true, error: null })
    following.current.askNow()
  }, [])

  useEffect(() => {
    setView(null)
    if (!live) return
    const follow = followReviewList({
      owner: reviewListOwner(home, epoch),
      fast: false,
      refreshOnEntry: keepLast,
      onList: (list, cached) => {
        if (keepLast && home !== null) lastQueueList = { home, epoch, list }
        setView({ home, epoch, list, reading: Boolean(cached && keepLast), error: null })
      },
      onError: (error) => setView((shown) => ({ home, epoch, list: shown?.list ?? null, reading: false, error })),
    })
    following.current = follow
    return () => {
      follow.stop()
      if (following.current === follow) following.current = null
    }
  }, [live, home, epoch, keepLast])

  useEffect(() => following.current?.setFast(fast), [fast, live, home, epoch, keepLast])

  if (!live) return { ...SAMPLE, refresh }
  const current = view?.home === home && view?.epoch === epoch ? view : null
  const list = current?.list ?? retained
  // Keep the last rows on screen, but do not advertise them as fresh while the source is paused on disconnect.
  if (disconnected) return { list, reading: false, error: 'Disconnected from hobkin.', refresh }
  return { list, reading: current?.reading ?? true, error: current?.error ?? null, refresh }
}
