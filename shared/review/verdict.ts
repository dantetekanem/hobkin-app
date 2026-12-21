/**
 * What a verdict sends. Built here, in one place, so the confirmation the reviewer reads is exactly what goes.
 * Comments are the reviewer's feedback for the change. Questions are for hobkin, and never go with a verdict. What a
 * pull request gets is the user's feedback and only those suggestions selected in the confirmed preview.
 * See _specs/009-review-notes.
 */
import { indexReviewForWords, whereInWordsWith, type Note, type ReviewWordIndex } from './notes.ts'
import type { Commentable, PlacedComment } from './placement.ts'
import type { ReviewSuggestion } from './assessment.ts'
import type { Review } from './types.ts'

/**
 * `approve` on a pull request is a GitHub review, and on a finished hobkin change the yes to open its pull request.
 * `approve-merge` lands a finished change as its card does, and merges a pull request through GitHub after approving
 * it (or, on the user's own, after the comments they wrote: GitHub lets nobody approve their own).
 * `discard` is the no: a pull request is closed on GitHub without merging, and a finished change gets hobkin's own no,
 * with its pull request closed when one is open. No review is posted with it.
 * `discard-branch` is that no, and then the branch goes: a pull request's head branch on GitHub when it lives in the
 * repository it merges into, and a finished change's own branch on this Mac and on GitHub, with the worktree that holds it.
 */
export type Verdict = 'comment' | 'approve' | 'approve-merge' | 'request-changes' | 'discard' | 'discard-branch'

/** The GitHub reviews a pull request can get here. Approve and merge posts one of them, then merges. */
export type PullVerdict = Exclude<Verdict, 'approve-merge' | 'discard' | 'discard-branch'>

/**
 * One GitHub review: `POST /repos/{owner}/{repo}/pulls/{number}/reviews`. It carries only what the user wrote: with no
 * words of theirs it has no body, as an approval with nothing to say or a review of line comments alone.
 */
export interface PullReviewPost {
  event: 'COMMENT' | 'APPROVE' | 'REQUEST_CHANGES'
  /** The commit the review was built from, so GitHub places the comments on the lines the reviewer saw. */
  commit_id: string
  body?: string
  comments: { path: string; line: number; side: 'LEFT' | 'RIGHT'; start_line?: number; start_side?: 'LEFT' | 'RIGHT'; body: string }[]
}

const EVENT = { comment: 'COMMENT', approve: 'APPROVE', 'request-changes': 'REQUEST_CHANGES' } as const

/** The reviewer's words as the comment a pull request gets before it is closed unmerged, as written, or null when they wrote none. */
export function closingComment(summary: string): string | null {
  return summary.trim() || null
}

/** Whether a review has no words of the reviewer's and no comment on a line. */
export const saysNothing = (post: PullReviewPost) => post.comments.length === 0 && !post.body

/** The comments a verdict can send: not questions, and not anything already handed over. */
const comments = (notes: readonly Note[]) => notes.filter((note) => note.intent === 'comment' && note.sent == null)

/**
 * The comments a pull request gets: every comment kept on the review, the user's and those the review's agent kept with
 * the user's yes. The user's Submit, which shows each one as it will go, is the yes to post them. The user, 2026-12-04:
 * comments added to the review "are designed to be published to a third party".
 */
export const postedComments = (notes: readonly Note[]) => comments(notes)

/** In the order of the story, as the reviewer met them. */
function inStoryOrder(index: ReviewWordIndex, notes: readonly Note[]): Note[] {
  const fallback = index.review.story.length
  const at = (note: Note) => index.stepIndex.get(note.step) ?? fallback
  return [...notes].sort((a, b) => at(a) - at(b) || a.at - b.at)
}

/** What a note is about, without the step: for a line in a pull request's body. */
const aboutOnly = (index: ReviewWordIndex, note: Note) => whereInWordsWith(index, note).replace(/^(?:Step \d+ of \d+, "[^"]*"\.|A step that is no longer in the story\.)\s*/, '')

/**
 * A pull request review of the review's comments: each on the line `placed` gives it (`placement.ts`), with the words
 * the review's agent gave it there when it did, and the user's summary as its body. A comment with no place goes in the
 * body with what it is about. With no placement, a comment on lines goes on them and the others go in the body. hobkin
 * adds nothing: no line saying who wrote it and no filler.
 */
export function pullReviewPost(review: Review, notes: readonly Note[], verdict: PullVerdict, summary: string, detached: ReadonlySet<string> = new Set(), placed?: ReadonlyMap<string, PlacedComment>): PullReviewPost {
  const index = indexReviewForWords(review)
  const lines: PullReviewPost['comments'] = []
  const loose: string[] = []
  for (const note of inStoryOrder(index, postedComments(notes))) {
    const at = placed?.get(note.id)
    if (at) {
      const { path, side, line, start_line } = at.place
      lines.push({ path, side, ...(start_line != null ? { start_line, start_side: side } : {}), line, body: at.body ?? note.text })
      continue
    }
    const { target } = note
    if (!placed && target.kind === 'lines' && !detached.has(note.id)) {
      const path = index.filePathById.get(target.fileId) ?? target.fileId
      const side = target.side === 'added' ? 'RIGHT' : 'LEFT'
      lines.push({ path, side, ...(target.startLine < target.endLine ? { start_line: target.startLine, start_side: side } : {}), line: target.endLine, body: note.text })
      continue
    }
    const about = aboutOnly(index, note)
    loose.push(`${about ? `${about.replace(/\.$/, '')}: ` : ''}${note.text}`)
  }
  const said = [summary.trim(), ...loose].filter(Boolean).join('\n\n')
  // GitHub asks every request for changes for words in its body. With every comment on its line and nothing else
  // written, one line points to them, so the request never fails for want of a body.
  const body = said || (verdict === 'request-changes' && lines.length ? REQUEST_ON_LINES : '')
  return { event: EVENT[verdict], commit_id: review.change.head, ...(body ? { body } : {}), comments: lines }
}

/** The body of a request for changes whose words are all in its comments on lines. */
export const REQUEST_ON_LINES = 'Please see the comments on the lines.'

/** A generated comment keeps its wording and location; never let placement or grammar move or rewrite it. */
export function withSuggestions(post: PullReviewPost, suggestions: readonly ReviewSuggestion[], shown: Commentable | null): PullReviewPost {
  if (!suggestions.length) return post
  const comments = [...post.comments]
  const loose: string[] = []
  for (const { path, line, side, text } of suggestions) {
    const added = side === 'added'
    if (shown?.get(path)?.[added ? 'added' : 'removed'].has(line)) {
      comments.push({ path, line, side: added ? 'RIGHT' : 'LEFT', body: text })
    } else {
      // Some hosts omit a patch. Keep the location explicit rather than guessing another line.
      const fence = '`'.repeat(Math.max(0, ...(path.match(/`+/g) ?? []).map(run => run.length)) + 1)
      loose.push(`${fence} ${path}:${line} ${fence} (${side}): ${text}`)
    }
  }
  const body = [post.body, ...loose].filter(Boolean).join('\n\n') || (post.event === 'REQUEST_CHANGES' ? REQUEST_ON_LINES : '')
  return { ...post, ...(body ? { body } : {}), comments }
}

/** The user's questions not asked yet: what "Talk to agent" takes to discuss, as pi-coder's DISCUSS items. */
export const questionsToDiscuss = (notes: readonly Note[]) => notes.filter((note) => note.intent === 'question' && note.author !== 'hobkin' && note.sent == null)

const COMMENTS_HEADING = 'Comments: act on each one, or answer it when it asks something.'
const DISCUSS_HEADING = 'To discuss: answer these in words, and change no code for them.'

/**
 * What "Talk to agent" gives a finished change's agent: the reviewer's words, then each comment, then each question to
 * discuss, with its step and target written out, so the work agent can act without the graph. With questions, each
 * kind is named, as pi-coder names its COMMENT and DISCUSS items; comments alone go as they always have. The items are
 * numbered through, so the agent can answer one by its number. Null when there is nothing to send.
 */
export function askForChanges(review: Review, notes: readonly Note[], summary: string, suggestions: readonly ReviewSuggestion[] = []): string | null {
  const rawAsked = comments(notes)
  const rawDiscussed = questionsToDiscuss(notes)
  const said = summary.trim()
  if (!suggestions.length && rawAsked.length === 0 && rawDiscussed.length === 0 && !said) return null

  const index = indexReviewForWords(review)
  const asked = inStoryOrder(index, rawAsked)
  const discussed = inStoryOrder(index, rawDiscussed)

  const parts: string[] = said ? [said] : []
  /** Adds lines as a block of their own, a blank line after whatever came before. */
  const block = (...lines: string[]) => {
    if (parts.length > 0) parts.push('')
    parts.push(...lines)
  }
  let number = 0
  const list = (items: readonly Note[]) => {
    for (const note of items) {
      number += 1
      block(`${number}. ${whereInWordsWith(index, note)}`, ...note.text.split('\n').map((line) => `   ${line}`))
    }
  }

  const named = discussed.length > 0
  if (named && (asked.length || suggestions.length)) block(COMMENTS_HEADING)
  list(asked)
  if (suggestions.length) block(`Selected review suggestions at ${review.change.head}. Verify the commit before editing. These authorize no push or merge.`)
  for (const { path, line, side, text } of suggestions) block(`${++number}. ${path}:${line} (${side})`, `   ${text}`)
  if (named) block(DISCUSS_HEADING)
  list(discussed)
  return parts.join('\n')
}
