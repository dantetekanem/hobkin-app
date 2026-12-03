import { useMemo } from 'react'
import { useSessionStore } from '../state/context.tsx'
import { askHobkin, type AskCommand, type AskReview } from './ask.ts'

/**
 * Asks the review's own agent from the review, as the review's input, the panel, a step's Discuss and the code panel
 * do: about the step, and the node given, else the one the reviewer is on, or the place a note was written. The agent
 * opens beside the review to answer, and the keyboard stays in the review. Null where hobkin is not connected, as in a
 * sample review.
 */
export function useAskHobkin(ask: AskCommand | null, node?: string | null): AskReview | null {
  const store = useSessionStore()
  return useMemo(() => (ask ? (text, onError, about) => askHobkin(store, ask, text, { node, onError, about }) : null), [ask, node, store])
}
