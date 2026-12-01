/**
 * The verdict's foot, at the bottom of the review panel for every review (the user, 2026-11-24: "verdict should be fixed
 * in the bottom with my options"), and in the code view's bottom line. Only the verdicts available to the reviewer take up space. Remove is the review and the code: its first press does not act, it shows what
 * will go and offers two ways out (`removeChoices`). Pure, but for the one-confirm removal store.
 */
import { createStore } from 'zustand/vanilla'
import type { PullOwner } from '#shared/review/status.ts'
import { CONFIRM_MS, ownsReview, verdictChoices, type VerdictChoice } from '../verdict.ts'

/** Visible verdicts, their primary action and how Remove works. */
export interface Foot {
  slots: VerdictChoice[]
  primary: 'approve' | 'approve-merge'
  why: string | null
  remove: RemoveWays
}

/**
 * How Remove goes. `both`: the review's own no, which closes the pull request or says no to the change and deletes the
 * branch, or only the review taken out of the list. `review`: only the review, for another author's pull request, which
 * has no branch of the user's to delete and is closed by its author.
 */
export type RemoveWays = 'both' | 'review'

export function footOf(id: string, owner?: PullOwner | null): Foot {
  const { choices, why } = verdictChoices(id, owner)
  const slots = choices.filter(({ verdict }) => verdict !== 'discard' && verdict !== 'discard-branch')
  const own = ownsReview(id, owner)
  return { slots, why, primary: own ? 'approve-merge' : 'approve', remove: own ? 'both' : 'review' }
}

/** What Remove sends. `delete`: the host's `discard-branch` verdict, shown first and confirmed. `review`: `review.remove`. */
export type RemoveChoice =
  | { id: 'delete'; label: string; sends: { command: 'review.verdict'; verdict: 'discard-branch' } }
  | { id: 'review'; label: string; sends: { command: 'review.remove' } }

export const REMOVE_REVIEW_ONLY = 'Only remove the review'
export const REMOVE_THE_REVIEW = 'Remove the review'
/** What Remove says for a pull request that is someone else's, where only the review goes. */
export const REMOVE_REVIEW_LINES = ['Take this review off your list, with the notes you wrote on it.', 'The pull request is not touched: its author closes it.'] as const
/** What the second choice keeps, said under the first's own lines. */
export const KEEPS = `${REMOVE_REVIEW_ONLY} keeps the branch and the pull request as they are.`

/** The choices Remove shows after its first press, the default first: the first one has the keyboard. */
export function removeChoices(ways: RemoveWays): RemoveChoice[] {
  if (ways === 'review') return [{ id: 'review', label: REMOVE_THE_REVIEW, sends: { command: 'review.remove' } }]
  return [
    { id: 'delete', label: 'Remove it and delete the branch', sends: { command: 'review.verdict', verdict: 'discard-branch' } },
    { id: 'review', label: REMOVE_REVIEW_ONLY, sends: { command: 'review.remove' } },
  ]
}

type RemoveCommand = (name: 'review.remove', args: { id: string }) => Promise<unknown>

/**
 * `review.remove`, asked once in place. `ask` shows what goes and waits ten seconds for `run`, which does it and tells
 * `removed`. `run` without `ask` is for the choice that is itself the second press. Escape or the ten seconds go back.
 */
export function createReviewRemoval({ id, command, removed, failed, confirmMs = CONFIRM_MS }: { id: string; command: RemoveCommand; removed: () => void | Promise<void>; failed?: (reason: string) => Promise<boolean>; confirmMs?: number }) {
  const store = createStore<{ asked: boolean; busy: boolean; error: string | null }>(() => ({ asked: false, busy: false, error: null }))
  let waiting: ReturnType<typeof setTimeout> | undefined
  const cancel = () => {
    clearTimeout(waiting)
    if (store.getState().asked) store.setState({ asked: false })
  }
  const ask = () => {
    if (store.getState().busy) return
    clearTimeout(waiting)
    store.setState({ asked: true, error: null })
    waiting = setTimeout(cancel, confirmMs)
  }
  const run = async () => {
    if (store.getState().busy) return
    clearTimeout(waiting)
    store.setState({ asked: false, busy: true, error: null })
    try {
      try {
        await command('review.remove', { id })
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        if (!(await failed?.(reason).catch(() => false))) store.setState({ error: reason })
        return
      }
      await removed()
    } finally {
      store.setState({ busy: false })
    }
  }
  return Object.assign(store, { ask, run, cancel })
}
