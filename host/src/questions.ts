import { randomUUID } from 'node:crypto'
import type { QuestionAnswer, QuestionRequest } from 'hobkin/src/cli/application.mjs'
import { QUESTION_WAIT_MS, type Decision } from 'hobkin/src/cli/decisions.mjs'
import {
  cardFacts,
  stepReplyProblem,
  type CardFacts,
  type GivenReply,
  type PendingQuestion,
  type QuestionStep,
  type StepChoice,
  type StepReply,
} from '#shared/protocol/question.ts'
import { Unavailable } from './commands.ts'

/** What Hobkin knows about a filed question beyond its words. */
export type FiledDetails = Partial<Pick<PendingQuestion, 'from' | 'tldr' | 'recommended' | 'why'>> & CardFacts

/**
 * A filed question as the sheet shows it: who filed it, its summary, its pick and why, and what the card says of itself
 * (075 S7). Hobkin asks it with its words and choices only, so the rest comes from its record. What it does not say is left out.
 */
export function filedDetails({ from, tldr, recommended, why, ...card }: Decision): FiledDetails {
  return {
    ...(from ? { from } : {}),
    ...(tldr ? { tldr } : {}),
    ...(recommended ? { recommended } : {}),
    ...(why ? { why } : {}),
    ...cardFacts({ ...card, recommended }),
  }
}

/** A question to ask. One that another agent asks names who asks and gives its summary line, as a filed question does. */
export type AskRequest = QuestionRequest & { from?: string; tldr?: string }

/** Asks on the sheet: a choice's value, the user's own words, null when put off or expired, undefined when it could not be asked. */
export type Ask = (request: AskRequest, signal?: AbortSignal) => Promise<QuestionAnswer>

export interface QuestionsOptions {
  /** The question on screen changed: a new one, or null when it left. */
  onChange: (question: PendingQuestion | null) => void
  /** Whether a UI is connected to show a question at all. */
  canShow: () => boolean
  /** Whether the user is writing a message. A question nobody waits on stays out of their way. */
  typing: () => boolean
  /** What Hobkin knows about a filed question beyond its words: who asked, why, what they recommend, and what the card says of itself. */
  describe?: (request: QuestionRequest) => FiledDetails
  /** A cap on how long a question nobody waits on stays up. Hobkin's own time applies without it. */
  maxWaitMs?: number
}

interface Open {
  question: PendingQuestion
  whenQuiet: boolean
  finish: (answer: QuestionAnswer) => void
}

const GONE = 'That question is no longer open.'
const EACH = 'Answer each of these questions, in their order.'

type AskedStep = NonNullable<QuestionRequest['steps']>[number]

/** A choice as the sheet shows it, without a blank description. */
function shownChoice({ value, label, description }: StepChoice): StepChoice {
  const more = description?.trim()
  return more ? { value, label, description: more } : { value, label }
}

/** A step as the sheet shows it: what it says, without a blank header or summary, and whether it takes the user's own words. */
function shownStep({ question, header, tldr, choices, multiple, other }: AskedStep): QuestionStep {
  const name = header?.trim()
  const summary = tldr?.trim()
  return {
    question,
    ...(name ? { header: name } : {}),
    ...(summary ? { tldr: summary } : {}),
    choices: choices.map(shownChoice),
    ...(multiple ? { multiple: true } : {}),
    other: other === true,
  }
}

/** An answer its step takes, as it goes back: the fields of its one kind, the user's own words without their spaces. */
function tidyReply({ value, values, typed }: GivenReply): StepReply {
  const own = typed?.trim() ?? ''
  if (values) return own ? { values: [...values], typed: own } : { values: [...values] }
  return value === undefined ? { typed: own } : { value }
}

/** One answer for each step, in their order, each one its step takes; otherwise it says why not. */
function stepAnswers(steps: readonly QuestionStep[], answers: readonly GivenReply[] | undefined): StepReply[] {
  if (!answers || answers.length !== steps.length) throw Error(EACH)

  return steps.map((step, index) => {
    const given = answers[index] ?? {}
    const problem = stepReplyProblem(step, given)
    if (problem) throw Error(problem)
    return tidyReply(given)
  })
}

/**
 * Hobkin's `askQuestion`, answered through the UI. One question at a time, a question someone waits on takes the
 * place of one nobody waits on, and a question that times out or is put off resolves to null, which Hobkin files under
 * Action items, the main agent's own questions included. Undefined means it could not be asked at all, and Hobkin
 * tries again later.
 */
export class Questions {
  private open: Open | null = null
  private readonly options: QuestionsOptions

  constructor(options: QuestionsOptions) {
    this.options = options
  }

  /** The question on screen now. */
  current(): PendingQuestion | null {
    return this.open?.question ?? null
  }

  ask: Ask = (request, signal) => this.present(request, signal)

  /** A private, transient desktop confirmation. Never file it, replace another question, or replay it to a new window. */
  askConfirmation(
    request: { from: string; question: string; detail: string; approveLabel?: string; cancelLabel?: string },
    show: QuestionsOptions['onChange'],
    signal: AbortSignal,
  ) {
    if (this.open) return Promise.resolve(undefined)
    const cancel = request.cancelLabel?.trim() || 'Cancel'
    const approve = request.approveLabel?.trim() || 'Approve'
    return this.present({
      from: request.from, question: request.question, tldr: request.detail, other: false, waitMs: 60_000,
      choices: [{ label: cancel, value: 'cancel' }, { label: approve, value: 'start' }],
    }, signal, show)
  }

  /** A private, transient question. Never file it, replace another question, or replay it to a new window. */
  askWorkStart(question: string, detail: string, show: QuestionsOptions['onChange'], signal: AbortSignal) {
    return this.askConfirmation({ from: 'Work', question, detail, approveLabel: 'Start' }, show, signal)
  }

  /** Called only for a frame on the parent app's private pipe, never a client command. */
  approveConfirmation(id: string, revision: string): void {
    const open = this.open
    if (open?.question.workStart && open.question.id === id && open.question.revision === revision) open.finish('start')
  }

  approveWorkStart(id: string, revision: string): void {
    this.approveConfirmation(id, revision)
  }

  private present(request: AskRequest, signal?: AbortSignal, showStart?: QuestionsOptions['onChange']): Promise<QuestionAnswer> {
    const show = showStart ?? this.options.onChange
    // Someone is waiting on this one, and what it replaces can wait under Action items.
    if (this.open?.whenQuiet && !request.whenQuiet) this.open.finish(null)
    if (this.open || !this.options.canShow()) return Promise.resolve(undefined)
    if (signal?.aborted) return Promise.resolve(null)
    if (request.whenQuiet && this.options.typing()) return Promise.resolve(undefined)

    return new Promise((resolve) => {
      const askedAt = Date.now()
      // Companion may be waiting on a hidden or suspended Mac window. Its timer must run here too.
      const requested = request.waitMs ?? (request.inChat ? QUESTION_WAIT_MS : null)
      const waitMs = requested ? Math.min(requested, this.options.maxWaitMs ?? Infinity) : null
      const open: Open = {
        question: {
          id: request.requestId ?? randomUUID(),
          ...(showStart ? { workStart: true as const } : {}),
          from: request.from ?? 'hobkin',
          question: request.question,
          ...(request.tldr ? { tldr: request.tldr } : {}),
          choices: request.choices.map(({ value, label }) => ({ value, label })),
          other: request.other === true,
          askedAt,
          revision: randomUUID(),
          expiresAt: waitMs === null ? null : askedAt + waitMs,
          // One that names its sender is an agent's own question, so a decision filed with the same words does not speak for it.
          ...(request.from ? {} : this.options.describe?.(request)),
          ...(request.steps?.length ? { steps: request.steps.map(shownStep) } : {}),
        },
        whenQuiet: request.whenQuiet === true,
        finish: (answer) => {
          if (this.open !== open) return
          clearTimeout(timer)
          signal?.removeEventListener('abort', leave)
          this.open = null
          resolve(answer)
          show(null)
        },
      }
      const leave = () => open.finish(null)
      const timer = waitMs === null ? undefined : setTimeout(leave, waitMs)
      signal?.addEventListener('abort', leave, { once: true })
      this.open = open
      show(open.question)
    })
  }

  private opened(id: string, revision?: string): Open {
    if (this.open?.question.id !== id || (revision !== undefined && this.open.question.revision !== revision)) throw new Unavailable(GONE)
    return this.open
  }

  /**
   * The user's answer: one of the choices, or their own words where the question takes them. Questions asked in a row
   * take `answers`, one for each, in their order, and resolve to them together.
   */
  answer(id: string, reply: Partial<{ value: string; typed: string; answers: readonly GivenReply[] }>, revision?: string): void {
    const open = this.opened(id, revision)
    if (open.question.workStart) throw new Unavailable('Confirm this change in the Hobkin window.')
    const { steps } = open.question
    if (steps) {
      if (reply.value !== undefined || reply.typed !== undefined) throw Error(EACH)
      open.finish(stepAnswers(steps, reply.answers))
      return
    }
    if (reply.answers !== undefined) throw Error('This question takes one answer, not one for each step.')
    const typed = reply.typed?.trim()
    if (Boolean(reply.value) === Boolean(typed)) throw Error('Answer with one of the choices or with your own words, not both.')
    if (typed) {
      if (!open.question.other) throw Error('This question takes one of its choices.')
      open.finish({ typed })
    } else {
      if (!open.question.choices.some(({ value }) => value === reply.value)) throw Error('That is not one of the choices.')
      open.finish(reply.value as string)
    }
  }

  /** "Later": it leaves the screen, and Hobkin keeps it under Action items. */
  defer(id: string, revision?: string): void {
    this.opened(id, revision).finish(null)
  }

  /**
   * The host is closing. A quit must not reach the asker as an answer, nor as the user putting it off, which would leave it in
   * Action items while the next start asks it again. It could not be asked, so Hobkin asks again later.
   */
  close(): void {
    this.open?.finish(undefined)
  }
}
