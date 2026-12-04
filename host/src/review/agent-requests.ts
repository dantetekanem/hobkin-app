import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { answerRequest, takeRequests } from 'hobkin/src/cli/hobkin-tell.mjs'
import { REVIEW_REQUESTS } from 'hobkin/src/cli/review-command.mjs'
import type { CommandOutcome } from '../commands.ts'

/**
 * What a review's own agent asks from its turn's shell with `hobkin review` (086-review-rework): its review's map, a
 * node's lines, a move of the user's view, a note, a fresh review or a link back to it. Each request is answered once,
 * and only for the review whose agent the asking hobkin is. The hobkin is named by its turn's token, never by anything
 * the request says about itself.
 */

export interface AgentRequestsSeat {
  /** hobkin's home, where the requests wait, or null while hobkin is not open in this host. */
  home: () => string | null
  /** The durable hobkin whose running turn holds this token, or null. */
  turnOf: (token: string) => { id: string; title: string } | null
  /** The hobkin that is a review's own agent, or null when it has none. */
  agentOf: (review: string) => string | null
  /** Runs a review command as hobkin's client tool does, its arguments checked against the registry first. */
  run: (command: string, args: unknown) => Promise<CommandOutcome>
}

/** What the waiting command reads: the command's value, or why nothing was done. */
export type AgentAnswer = { ok: true; value: unknown } | { ok: false; error: string }

/** The review commands the agent may run, and nothing else. */
const ITS_COMMANDS = ['review.map', 'review.code', 'review.show', 'review.show-code', 'review.note', 'review.again', 'review.open']

const NOT_A_TURN = "Nothing was done: that is not a turn hobkin is running now. hobkin review works only from a review agent's own turn, while it runs."
const NOT_ITS_COMMAND = 'Nothing was done: hobkin review runs review.map, review.code, review.show, review.show-code, review.note, review.again and review.open, and nothing else.'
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
