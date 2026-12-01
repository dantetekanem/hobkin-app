/**
 * Questions asked in a row on one sheet (022-questions, 2026-12-01): which step is on screen, what each was answered
 * with, when the review comes, and what each key does there. Pure, so the rules can be tested without a window.
 *
 * A plain question is one step, and answering it sends it, as it always has. A set of steps moves on after each
 * answer to the next one still unanswered, and once every one has its answer the review shows them all before they go.
 */
import { stepReplyProblem, type QuestionStep, type StepReply } from '../../../../shared/protocol/question.ts'
import type { Answer, Question } from './queue.ts'

/** The steps a question asks: its own when it asks in steps, or the one it is when it asks a plain question. */
export function stepsOf(question: Question): QuestionStep[] {
  if (question.steps?.length) return question.steps
  const { question: words, tldr, choices, other } = question
  return [{ question: words, ...(tldr ? { tldr } : {}), choices, other: other !== false }]
}

/** Where the user is in a set of steps, and what each step was answered with so far. */
export interface Progress {
  /** The step on screen: a question's place, or the number of steps for the review of every answer before they go. */
  at: number
  given: (StepReply | null)[]
}

export const startProgress = (steps: readonly QuestionStep[]): Progress => ({ at: 0, given: steps.map(() => null) })

const complete = (progress: Progress) => progress.given.every((given) => given !== null)

export const reviewing = (progress: Progress) => progress.at === progress.given.length

/** Every step's answer, in order, once each has one. */
export function answersOf(progress: Progress): StepReply[] | null {
  return complete(progress) ? progress.given.filter((given) => given !== null) : null
}

/**
 * What goes back once every step has its answer: the answers together for a question asked in steps, and for a plain
 * question its one answer, as it always went.
 */
export function finalAnswer(question: Question, answers: readonly StepReply[]): Answer | null {
  if (question.steps?.length) return { answers: [...answers] }

  // A plain question is one step, which takes one choice or the user's words.
  const [only, ...more] = answers
  if (!only || more.length || 'values' in only) return null
  return only
}

/** Shows another step. The review opens only once every step has its answer. */
export function goTo(progress: Progress, to: number): Progress {
  const review = progress.given.length
  const outside = to < 0 || to > review
  const reviewTooSoon = to === review && !complete(progress)
  if (outside || reviewTooSoon || to === progress.at) return progress

  return { ...progress, at: to }
}

const trimmed = (reply: StepReply): StepReply => ('typed' in reply && reply.typed !== undefined ? { ...reply, typed: reply.typed.trim() } : reply)

/**
 * Gives a step its answer and moves on: to the next step still unanswered, looking past this one first and then from
 * the start, or to the review once every step has its answer. An answer the step does not take changes nothing.
 */
export function give(progress: Progress, steps: readonly QuestionStep[], index: number, reply: StepReply): Progress {
  const step = steps[index]
  if (!step || stepReplyProblem(step, reply)) return progress

  const given = progress.given.map((each, at) => (at === index ? trimmed(reply) : each))
  const places = [...given.keys()]
  const othersInTurn = [...places.slice(index + 1), ...places.slice(0, index)]
  const next = othersInTurn.find((at) => given[at] === null)

  return { at: next ?? given.length, given }
}

/** A step's picks with one more picked, or unpicked. They keep the order of the step's choices. */
export function toggle(step: QuestionStep, picks: readonly string[], value: string): string[] {
  if (!step.choices.some((choice) => choice.value === value)) return [...picks]
  const next = picks.includes(value) ? picks.filter((pick) => pick !== value) : [...picks, value]
  return step.choices.map((choice) => choice.value).filter((each) => next.includes(each))
}

/** What a step that takes several answers with: its picks, the user's own words, or both. Null with neither. */
export function severalReply(picks: readonly string[], typed: string): StepReply | null {
  const own = typed.trim()
  if (!picks.length) return own ? { typed: own } : null
  return own ? { values: [...picks], typed: own } : { values: [...picks] }
}

/** An answer in words, as the review says it: the labels picked, then the user's own words. */
export function replyWords(step: QuestionStep, reply: StepReply): string {
  const label = (value: string) => step.choices.find((choice) => choice.value === value)?.label ?? value
  const picked = 'value' in reply ? [reply.value] : 'values' in reply ? reply.values : []
  const own = 'typed' in reply && reply.typed ? [reply.typed] : []
  return [...picked.map(label), ...own].join(', ')
}

/** What a step shows when it comes on screen: its answer when it has one, or nothing picked with the pick selected. */
export interface Draft {
  /** The row selected: a choice's place, or the number of choices for the field. */
  selected: number
  picks: string[]
  typed: string
}

export function draftOf(step: QuestionStep, given: StepReply | null, recommended?: string): Draft {
  const placeOf = (value: string | undefined) => step.choices.findIndex((choice) => choice.value === value)
  const picks = given && 'values' in given ? [...given.values] : []
  const typed = given && 'typed' in given ? (given.typed ?? '') : ''
  const chosen = given && 'value' in given ? placeOf(given.value) : placeOf(picks[0])

  if (chosen >= 0) return { selected: chosen, picks, typed }
  if (typed) return { selected: step.choices.length, picks, typed }
  return { selected: Math.max(0, placeOf(recommended)), picks, typed }
}

/** What the sheet needs to know to read a key. */
export interface KeyPlace {
  steps: number
  /** The step on screen, or `steps` for the review. */
  at: number
  choices: number
  multiple: boolean
  /** Whether the step takes the user's own words, so its field is the row after the choices. */
  other: boolean
  selected: number
  inField: boolean
}

/** What a key does on the sheet. Null leaves the key to whatever has focus. */
export type KeyIntent =
  | { kind: 'later' }
  /** Answers the step with that choice. */
  | { kind: 'choose'; index: number }
  /** Picks that choice, or unpicks it, in a step that takes several. */
  | { kind: 'toggle'; index: number }
  | { kind: 'move'; to: number }
  /** Answers the step with what is picked or typed in it. */
  | { kind: 'done' }
  | { kind: 'step'; to: number }
  /** A letter: the user is writing an answer of their own, so it lands in the field. */
  | { kind: 'type' }
  /** Sends every answer, from the review. */
  | { kind: 'send' }

const digitOf = (key: string) => (/^[1-9]$/.test(key) ? Number(key) : 0)

/**
 * What a key does where the user is. A plain question keeps its keys as they were: a number answers at once, the arrows
 * move through the choices and into the field, Enter answers, a letter goes to the field and Escape puts it off. Steps add
 * Left, Right and Tab to move between the questions, and the review sends them all with Enter.
 */
export function keyIntent(key: string, place: KeyPlace, { shift = false }: { shift?: boolean } = {}): KeyIntent | null {
  if (key === 'Escape') return { kind: 'later' }

  const inSet = place.steps > 1
  const sideways = (by: number): KeyIntent | null => (inSet ? { kind: 'step', to: place.at + by } : null)
  if (key === 'Tab') return sideways(shift ? -1 : 1)

  const digit = digitOf(key)
  const onReview = place.at === place.steps
  if (onReview) {
    if (digit && digit <= place.steps) return { kind: 'step', to: digit - 1 }
    if (key === 'Enter') return { kind: 'send' }
    return key === 'ArrowLeft' ? sideways(-1) : null
  }

  if (place.inField) {
    if (key === 'ArrowUp') return { kind: 'move', to: place.choices - 1 }
    return key === 'Enter' ? { kind: 'done' } : null
  }

  if (digit > place.choices) return null
  if (digit) return place.multiple ? { kind: 'toggle', index: digit - 1 } : { kind: 'choose', index: digit - 1 }

  const last = place.other ? place.choices : place.choices - 1
  if (key === 'ArrowDown') return { kind: 'move', to: Math.min(last, place.selected + 1) }
  if (key === 'ArrowUp') return { kind: 'move', to: Math.max(0, place.selected - 1) }
  if (key === 'ArrowRight') return sideways(1)
  if (key === 'ArrowLeft') return sideways(-1)
  if (key === 'Enter') return place.multiple ? { kind: 'done' } : { kind: 'choose', index: place.selected }
  if (key === ' ') return place.multiple ? { kind: 'toggle', index: place.selected } : null
  return key.length === 1 && place.other ? { kind: 'type' } : null
}
