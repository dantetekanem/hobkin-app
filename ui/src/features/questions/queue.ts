/**
 * The questions Hobkin is waiting on, and the rules for answering them or putting them off.
 * Pure, so the rules can be tested without a window. See _specs/022-questions.
 */
import { stepReplyProblem, type CardFacts, type QuestionStep, type StepReply } from '../../../../shared/protocol/question.ts'

/** How long a question stays on screen with the user idle before it moves to Action Items. Hobkin's own wait. */
export const WAIT_MS = 30_000

/** Keep the main sender's wire value on the question, not in its label. */
export const askerName = (from: string) => from === 'hobkin' ? 'Hobkin' : from

export interface Choice {
  value: string
  label: string
  /** A line more under the label, when the asker gave one. */
  description?: string
}

/** Hobkin's pick comes first (075's card), so 1 answers with it. The others keep their order. */
export function pickFirst(choices: Choice[], recommended: string | undefined): Choice[] {
  const pick = choices.find(({ value }) => value === recommended)
  return pick ? [pick, ...choices.filter((choice) => choice !== pick)] : choices
}

/** A question, with what its card says of itself when Hobkin filed it with `hobkin decide`. */
export interface Question extends CardFacts {
  workStart?: true
  id: string
  revision?: string
  /** Who asks: Hobkin, or the routine or agent it asks for. */
  from: string
  question: string
  /** One line of summary, when Hobkin gave one. */
  tldr?: string
  choices: Choice[]
  /** The value of the choice Hobkin recommends, and why. */
  recommended?: string
  why?: string
  /** False when it takes only its choices, so the sheet offers no field for the user's own words. */
  other?: boolean
  /** The questions it asks in a row, this one first, answered together (`steps.ts`). Left out for a plain question. */
  steps?: QuestionStep[]
}

/** A plain question's answer: one of its choices, or the user's own words. */
export type PlainAnswer = { value: string } | { typed: string }

/** A plain question's answer, or each answer of a question asked in steps. */
export type Answer = PlainAnswer | { answers: StepReply[] }

export interface QuestionQueue {
  /** Shown one at a time, oldest first. */
  waiting: Question[]
  /** Put off or timed out. These wait under Action Items. */
  deferred: Question[]
  answered: { id: string; revision?: string; answer: Answer }[]
  /** How long the question on screen has waited with the user idle. */
  idleMs: number
}

export const emptyQueue: QuestionQueue = { waiting: [], deferred: [], answered: [], idleMs: 0 }

export function current(queue: QuestionQueue): Question | null {
  return queue.waiting[0] ?? null
}

export function raise(queue: QuestionQueue, question: Question): QuestionQueue {
  if (queue.waiting.some((item) => item.id === question.id)) return queue
  return { ...queue, waiting: [...queue.waiting, question] }
}

function leave(queue: QuestionQueue, id: string): QuestionQueue {
  const first = current(queue)?.id === id
  // A new question on screen gets its own full wait.
  return { ...queue, waiting: queue.waiting.filter((item) => item.id !== id), idleMs: first ? 0 : queue.idleMs }
}

/** Whether each step of a question asked in steps has an answer it takes, and only those. */
function answersEach(steps: readonly QuestionStep[] | undefined, answers: readonly StepReply[]): boolean {
  if (!steps?.length || answers.length !== steps.length) return false

  return steps.every((step, index) => {
    const reply = answers[index]
    return reply !== undefined && stepReplyProblem(step, reply) === null
  })
}

/**
 * Answers a waiting question. An unknown choice or an empty typed answer changes nothing, and so does a question asked
 * in steps without an answer it takes for each step, or a plain one given answers for steps.
 */
export function answer(queue: QuestionQueue, id: string, given: Answer): QuestionQueue {
  const question = queue.waiting.find((item) => item.id === id)
  if (!question) return queue

  if ('answers' in given) {
    if (!answersEach(question.steps, given.answers)) return queue
    return { ...leave(queue, id), answered: [...queue.answered, { id, ...(question.revision ? { revision:question.revision } : {}), answer: given }] }
  }
  if (question.steps?.length) return queue
  if ('typed' in given) {
    const typed = given.typed.trim()
    if (!typed) return queue
    return { ...leave(queue, id), answered: [...queue.answered, { id, ...(question.revision ? { revision:question.revision } : {}), answer: { typed } }] }
  }
  if (!question.choices.some((choice) => choice.value === given.value)) return queue
  return { ...leave(queue, id), answered: [...queue.answered, { id, ...(question.revision ? { revision:question.revision } : {}), answer: given }] }
}

/** Puts a waiting question off. It then waits under Action Items with the same choices. */
export function defer(queue: QuestionQueue, id: string): QuestionQueue {
  const question = queue.waiting.find((item) => item.id === id)
  if (!question) return queue
  // Start expires with the sheet. Dismissal and idle timeout must not create a second, actionable copy.
  if (question.workStart) return answer(queue, id, { value: 'cancel' })
  return { ...leave(queue, id), deferred: [...queue.deferred, question] }
}

export function timeLeft(queue: QuestionQueue): number {
  return Math.max(0, WAIT_MS - queue.idleMs)
}

/** Do not take the keyboard from a full prompt or active typing unless the question was opened. */
export function shouldPeek(id: string, promptOpen: boolean, typing: boolean, opened: string | undefined): boolean {
  return (promptOpen || typing) && opened !== id
}

/**
 * The question the sheet shows. While something covers the window (`covered`), such as the first-run setup or its
 * tour, the sheet under it could not be reached, so it shows nothing and its wait does not run. What waits stays.
 */
export function onSheet(queue: QuestionQueue, covered: boolean): Question | null {
  return covered ? null : current(queue)
}

/** The question on screen gets its whole wait again, as when the sheet comes back from behind the setup or the tour. */
export function freshWait(queue: QuestionQueue): QuestionQueue {
  return queue.idleMs === 0 ? queue : { ...queue, idleMs: 0 }
}

/** Lets time pass. While the user is choosing or typing (`engaged`) the wait does not run. */
export function advance(queue: QuestionQueue, ms: number, engaged: boolean): QuestionQueue {
  const question = current(queue)
  if (!question || engaged) return queue
  const idleMs = queue.idleMs + ms
  return idleMs >= WAIT_MS ? defer(queue, question.id) : { ...queue, idleMs }
}
