/**
 * The verdict's foot, at the bottom of the review panel for every review (the user, 2026-11-24: "verdict should be fixed
 * in the bottom with my options"), and in the code view's bottom line, and Submit, which it opens (spec 086). Submit
 * lists only the choices available to the reviewer. Remove is the review and the code: its first press does not act,
 * it shows what will go and offers two ways out (`removeChoices`). Pure, but for the one-confirm removal store.
 */
import { createStore } from 'zustand/vanilla'
import type { PullOwner } from '#shared/review/status.ts'
import type { Verdict } from '#shared/review/verdict.ts'
import { opensAgent } from '../keys.ts'
import { CONFIRM_MS, ownsReview, verdictChoices, type VerdictChoice } from '../verdict.ts'

/**
 * How Remove goes. `both`: the review's own no, which closes the pull request or says no to the change and deletes the
 * branch, or only the review taken out of the list. `review`: only the review, for another author's pull request, which
 * has no branch of the user's to delete and is closed by its author.
 */
export type RemoveWays = 'both' | 'review'

/** One line of Submit: the discussion with the review's agent, one of the host's verdicts, or Remove, which has no key. */
export type SubmitLine =
  | { kind: 'discuss'; label: string; keys: string; questions: number }
  | ({ kind: 'verdict' } & VerdictChoice)
  | { kind: 'remove'; label: string; keys?: never }

/** What Submit offers a review: its lines in order, why some choices are missing, and how Remove goes. */
export interface SubmitChoices {
  lines: SubmitLine[]
  why: string | null
  remove: RemoveWays
}

/**
 * What Submit lists for a review (spec 086, as pi-coder's `s` asks): "Discuss with the agent" first while questions wait,
 * then the verdicts the review has in the order of `VERDICT_CHOICES`, and Remove last, with no key, so it is never one
 * slip away. Someone else's pull request has no merge, and only its review is removed.
 */
export function submitOf(id: string, owner: PullOwner | null | undefined, questions: number): SubmitChoices {
  const { choices, why } = verdictChoices(id, owner)
  const remove: RemoveWays = ownsReview(id, owner) ? 'both' : 'review'

  const lines: SubmitLine[] = []
  if (questions > 0) lines.push({ kind: 'discuss', label: 'Discuss with the agent', keys: 'D', questions })
  for (const choice of choices) {
    // The two discards are Remove's, which offers them once pressed (`removeChoices`).
    if (choice.verdict === 'discard' || choice.verdict === 'discard-branch') continue
    lines.push({ kind: 'verdict', ...choice })
  }
  lines.push({ kind: 'remove', label: remove === 'both' ? 'Remove' : REMOVE_THE_REVIEW })

  return { lines, why, remove }
}

/** One line of what a choice does, under its name. The host says it in full once the choice is pressed. */
export function doesOf(
  line: SubmitLine,
  kind: 'change' | 'pull',
  ways: RemoveWays,
  codeHost: string,
  options?: { ownPull?: boolean; hasComments?: boolean },
): string {
  if (line.kind === 'discuss') return `Opens the review's agent beside the review with ${line.questions === 1 ? 'your question' : `your ${line.questions} questions`}.`
  if (line.kind === 'remove') {
    if (ways === 'review') return 'Takes it off your list. The pull request is not touched.'
    return kind === 'pull' ? 'Closes the pull request unmerged. You choose whether its branch goes too.' : 'Says no to the change. You choose whether its branch goes too.'
  }
  switch (line.verdict) {
    case 'approve-merge':
      if (kind === 'pull' && options?.ownPull) {
        return options.hasComments
          ? `Merges it on ${codeHost} without an approval, your comments posted first.`
          : `Merges it on ${codeHost} without an approval.`
      }
      return kind === 'pull' ? `Merges it on ${codeHost}, your comments posted first.` : 'Merges it into its base branch.'
    case 'approve':
      return kind === 'pull' ? `Approves it on ${codeHost}, with your comments.` : 'Pushes its branch and opens its pull request. Nothing is merged.'
    case 'request-changes':
      return kind === 'pull' ? `Asks for changes on ${codeHost}, with your comments.` : 'Sends your comments and questions back to its agent.'
    case 'comment':
      return `Posts your comments on ${codeHost} as one review.`
    default:
      return ''
  }
}

/** A key as Submit hears it, and whether it was pressed on one of Submit's buttons, which take Enter and Space themselves. */
export interface SubmitPress {
  key: string
  meta: boolean
  ctrl: boolean
  alt: boolean
  shift: boolean
  repeat: boolean
  onButton: boolean
  onSuggestion?: boolean
}

/**
 * What a key or a click does in Submit: shows a verdict, or gives it when it is the one shown (`press`); shows what
 * Remove takes (`remove`); opens the review's agent with the questions that wait (`discuss`); closes Submit with nothing
 * done (`close`); moves the keyboard to the line below or above (`walk`); or nothing, for a key kept from the review.
 */
export type SubmitAction = { do: 'press'; verdict: Verdict } | { do: 'remove' } | { do: 'show-push' } | { do: 'discuss' } | { do: 'close' } | { do: 'walk'; by: 1 | -1 } | { do: 'none' }

/** What choosing a line does, by its key or a click. */
export function lineAction(line: SubmitLine): SubmitAction {
  return line.kind === 'verdict' ? { do: 'press', verdict: line.verdict } : { do: line.kind }
}

/**
 * What a key does in Submit. Escape closes it and ⌘D opens the review's agent. A line's key chooses that line: the first
 * press shows what it will do, and the same key again gives it, as Enter gives the verdict shown, waiting for its second
 * press (`shown`). Up and Down walk the lines. A key held down only repeats: it never gives the second press. Every other
 * key is Submit's and does nothing, so no letter reaches the review underneath. Null for a key that is not Submit's:
 * Tab, Enter and Space on a button, which press it, and the window's other ⌘ keys.
 */
export function submitKey(press: SubmitPress, lines: readonly SubmitLine[], shown: Verdict | null, canAskPush = false): SubmitAction | null {
  const { key, meta, ctrl, alt, shift, repeat, onButton } = press
  if (key === 'Escape') return { do: 'close' }
  // A focused checkbox keeps its native Space/Tab behavior and cannot invoke a verdict shortcut.
  if (press.onSuggestion) return key === ' ' || key === 'Tab' || meta || ctrl || alt ? null : { do: 'none' }
  if (opensAgent(press)) return { do: 'discuss' }
  if (meta || ctrl || alt || key === 'Tab') return null
  if ((key === 'Enter' || key === ' ') && onButton) return null
  if (key === 'ArrowDown' || key === 'ArrowUp') return { do: 'walk', by: key === 'ArrowDown' ? 1 : -1 }
  if (repeat) return { do: 'none' }
  if (canAskPush && !shift && key.toLowerCase() === 'f') return { do: 'show-push' }
  if (key === 'Enter') {
    const waiting = shown == null ? undefined : lines.find((line) => line.kind === 'verdict' && line.verdict === shown)
    return waiting ? lineAction(waiting) : { do: 'none' }
  }
  const chosen = shift ? undefined : lines.find((line) => line.keys?.toLowerCase() === key.toLowerCase())
  return chosen ? lineAction(chosen) : { do: 'none' }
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
