import { create, type StoreApi, type UseBoundStore } from 'zustand'
import { REVIEW_ORDERS, type ReviewOrder } from './ai-reviews.ts'
export { prioritiesOfWork } from './review-queue.ts'

/**
 * The order the user picked for the Review list (spec 032, 067), and where a review's priority comes from. The order is
 * kept in the app's own storage on this machine, so it is still there after a reload and the next time the app opens.
 */

const KEY = 'hobkin-client-review-order-2'
const FIRST_ORDER: ReviewOrder = 'easiest'

/** The order a kept value names. Anything that is no order reads as the one the list starts in. */
export function readReviewOrder(kept: string | null): ReviewOrder {
  const known = REVIEW_ORDERS.find((order) => order.value === kept)
  return known ? known.value : FIRST_ORDER
}

function storage(): Storage | null {
  try {
    return localStorage
  } catch {
    return null
  }
}

function keptOrder(): ReviewOrder {
  try {
    return readReviewOrder(storage()?.getItem(KEY) ?? null)
  } catch {
    return FIRST_ORDER
  }
}

function keepOrder(order: ReviewOrder): void {
  try {
    storage()?.setItem(KEY, order)
  } catch {
    // Storage can be unavailable. The order still holds while the window is open.
  }
}

export interface ReviewOrderState {
  order: ReviewOrder
  choose: (order: ReviewOrder) => void
}

/** The store lives on globalThis, as the Work tab's does, so a hot update of this file keeps the order on screen. */
const holder = globalThis as { __hobkinReviewOrder?: UseBoundStore<StoreApi<ReviewOrderState>> }
export const useReviewOrder = (holder.__hobkinReviewOrder ??= create<ReviewOrderState>()(() => ({ order: keptOrder() }) as ReviewOrderState))

// The action is this copy of the file's, given to the kept store each time it loads, so a hot update brings its own.
useReviewOrder.setState({
  choose: (order) => {
    keepOrder(order)
    useReviewOrder.setState({ order })
  },
})
