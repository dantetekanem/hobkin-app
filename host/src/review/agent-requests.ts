import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { answerRequest, takeRequests } from 'hobkin/src/cli/hobkin-tell.mjs'
import { REVIEW_REQUESTS } from 'hobkin/src/cli/review-command.mjs'
import { reviewIdOf, targetOfReviewId } from '#shared/review/ids.ts'
import type { ReviewActionMessage } from '#shared/protocol/messages.ts'
import type { Verdict } from '#shared/review/verdict.ts'
import type { ConflictRequest } from '#shared/review/conflict.ts'
import type { VerdictPreview } from '#shared/review/status.ts'
import type { CommandOutcome } from '../commands.ts'

/**
 * What a review's own agent asks from its turn's shell with `hobkin review` (086-review-rework): its review's map, a
 * node's lines, a move of the user's view, a note, a fresh review, a link back to it, or a user-confirmed action. Each request is answered once,
 * and only for the review whose agent the asking hobkin is. The hobkin is named by its turn's token, never by anything
 * the request says about itself.
 */

export interface AgentRequestsSeat {
  /** hobkin's home, where the requests wait, or null while hobkin is not open in this host. */
  home: () => string | null
  /** The durable hobkin whose running turn holds this token, or null. */
  turnOf: (token: string) => { id: string; title: string; run: string } | null
  /** The hobkin that is a review's own agent, or null when it has none. */
  agentOf: (review: string) => string | null
  /** The exact live, reviewed commit, or null when it is not current. */
  currentHead: (review: string) => Promise<string | null>
  /** Asks the user, not the agent, to approve the host's exact preview. */
  confirm: (text: string, from: string) => Promise<boolean>
  /** Only the host can offer an update, separately confirmed by the user and rechecked by the discussion handler. */
  updateOffer?: (review: string) => ConflictRequest | null
  update?: (review: string, recovery: ConflictRequest) => Promise<{ sent: boolean }>
  /** Reports the successful result to open review windows. */
  landed?: (message: ReviewActionMessage) => void
  /** Runs a review command as hobkin's client tool does, its arguments checked against the registry first. */
  run: (command: string, args: unknown) => Promise<CommandOutcome>
}

/** What the waiting command reads: the command's value, or why nothing was done. */
export type AgentAnswer = { ok: true; value: unknown } | { ok: false; error: string }

/** The review commands the agent may run, and nothing else. */
const ITS_COMMANDS = ['review.map', 'review.code', 'review.show', 'review.show-code', 'review.note', 'review.again', 'review.open', 'review.action']

const NOT_A_TURN = "Nothing was done: that is not a turn hobkin is running now. hobkin review works only from a review agent's own turn, while it runs."
const NOT_ITS_COMMAND = 'Nothing was done: hobkin review runs review.map, review.code, review.show, review.show-code, review.note, review.again, review.open and review.action, and nothing else.'
const NO_REVIEW = 'Nothing was done: name the review by its id, as in {"id": "<the review id in your brief>"}.'
const notItsReview = (review: string) => `Nothing was done: you are not the agent of ${review}. Name the review you were started for, by the id in your brief.`

const refused = (error: string): AgentAnswer => ({ ok: false, error })

/** The review a request's arguments name, or null when they name none. */
function reviewOf(args: unknown): string | null {
  if (typeof args !== 'object' || args === null || !('id' in args)) return null
  return typeof args.id === 'string' ? args.id : null
}

/** Answers one request: the turn's hobkin must be the agent of the review it names, and the command one of its allowed commands. */
export async function answerAgentRequest(seat: AgentRequestsSeat, request: unknown): Promise<AgentAnswer> {
  if (typeof request !== 'object' || request === null) return refused(NOT_A_TURN)
  const token = 'token' in request && typeof request.token === 'string' ? request.token : null
  const turn = token ? seat.turnOf(token) : null
  if (!turn) return refused(NOT_A_TURN)

  const command = 'command' in request ? request.command : undefined
  if (typeof command !== 'string' || !ITS_COMMANDS.includes(command)) return refused(NOT_ITS_COMMAND)

  const args = 'args' in request ? request.args : undefined
  const review = reviewOf(args)
  if (!review) return refused(NO_REVIEW)
  if (seat.agentOf(review) !== turn.id) return refused(notItsReview(review))

  if (command === 'review.action') {
    const current = () => {
      const now = token && seat.turnOf(token)
      return now && now.id === turn.id && now.run === turn.run && seat.agentOf(review) === turn.id
    }
    const action = args as Record<string, unknown>
    const { head, verdict } = action
    if (typeof head !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head) || typeof verdict !== 'string' || !['approve', 'approve-merge', 'request-changes', 'comment', 'discard', 'discard-branch', 'remove-review'].includes(verdict) || Object.keys(action).some((key) => !['id', 'head', 'verdict'].includes(key))) {
      return refused('Nothing was done: review.action needs id, the full reviewed head, and verdict. It takes no agent-written summary or confirmation.')
    }
    if (await seat.currentHead(review) !== head || !current()) return refused('Nothing was done: this review or turn is no longer current. Request a fresh review with hobkin review again, then ask for approval on the new commit.')
    // Exact: the host holds the preview and the verdict to this commit alone, read fresh where the change lives, and a
    // merge goes to its code host carrying it, so a commit pushed after the review can never land on this yes.
    const pinned = { id: review, head, verdict, summary: '', exact: true }
    let preview: VerdictPreview | null = null
    if (verdict !== 'remove-review') {
      const result = await seat.run('review.preview', pinned)
      if (!result.ok) {
        const offer = verdict === 'approve-merge' && current() ? seat.updateOffer?.(review) : null
        if (!offer || offer.head !== head || offer.forcePush || !seat.update) return refused(result.error.message)
        const destination = offer.pull ? `Push a history-preserving update to ${offer.pull}. No force push.` : 'Keep the update local. Nothing will be pushed.'
        const question = `${review} at ${head}\n\n${result.error.message}\n\nInstead, rebase onto ${offer.base}, resolve conflicts and run checks? ${destination} Request a new review. Merging requires a new approval.`
        if (await seat.currentHead(review) !== head || !current()) return refused('The review changed. No update was requested.')
        if (!await seat.confirm(question, turn.title)) return refused('The user did not confirm an update. Nothing was merged.')
        if (!current() || await seat.currentHead(review) !== head || !current()) return refused('The review changed during confirmation. No update was requested.')
        const { sent } = await seat.update(review, offer)
        return { ok: true, value: { updated: false, sent, message: `Update ${sent ? 'requested' : 'already requested'}, not merged. Review and approve the result separately.` } }
      }
      preview = result.value as VerdictPreview
      if (preview.verdict !== verdict) return refused('Nothing was done: the host previewed a different verdict.')
    }
    const text = preview ? [...preview.lines, ...(preview.note ? [preview.note] : []), ...(preview.post ? [JSON.stringify(preview.post, null, 2)] : [])].join('\n\n') : 'Only remove the review and its notes from Hobkin. The branch and pull request are not touched.'
    if (!current() || await seat.currentHead(review) !== head || !current()) return refused('Nothing was done: this review or turn is no longer current.')
    if (!await seat.confirm(`${review} at ${head}\n\n${text}`, turn.title)) return refused('Nothing was done: the user did not confirm the action.')
    if (!current() || await seat.currentHead(review) !== head || !current()) return refused('Nothing was done: this review or turn changed during confirmation.')
    const result = preview ? await seat.run('review.verdict', { ...pinned, confirm: preview.confirm, ...(preview.keepEditsOn ? { keepEditsOn: preview.keepEditsOn } : {}) }) : await seat.run('review.remove', { id: review })
    if (!result.ok) return refused(result.error.message)
    const target = targetOfReviewId(review)
    seat.landed?.({ type: 'review-action', id: target ? reviewIdOf(target) : review, head, verdict: verdict === 'remove-review' ? 'discard' : verdict as Verdict, message: preview ? (result.value as { message: string }).message : 'Removed the review.' })
    return { ok: true, value: result.value }
  }
  const outcome = await seat.run(command, args)
  return outcome.ok ? { ok: true, value: outcome.value } : refused(outcome.error.message)
}

/**
 * Takes the requests waiting in the home and answers each once. The folder is looked in only once a command has made
 * it, and trouble with one request costs that request only, so this never fails.
 */
export async function takeAgentRequests(seat: AgentRequestsSeat): Promise<void> {
  const home = seat.home()
  if (!home || !existsSync(join(home, 'runtime', REVIEW_REQUESTS))) return
  for (const { id, request } of takeRequests(home, REVIEW_REQUESTS)) {
    let answer: AgentAnswer
    try {
      answer = await answerAgentRequest(seat, request)
    } catch (error) {
      answer = refused(error instanceof Error ? error.message : String(error))
    }
    try {
      answerRequest(home, REVIEW_REQUESTS, id, answer)
    } catch {
      // The command then says hobkin did not answer.
    }
  }
}
