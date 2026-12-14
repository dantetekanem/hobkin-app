/** How sure the asker is of its pick, in hobkin's words for it. */
export type Sure = 'high' | 'medium' | 'low'

/**
 * What a card from `hobkin decide` says of itself besides its question and choices (075 S7). Each is left out when the
 * card does not say it: a card filed before hobkin kept these, a question hobkin's main agent asks, and any other asker.
 */
export interface CardFacts {
  /** How sure the asker is of its pick. Said only of a card with a pick. */
  sure?: Sure
  /** Whether what the card decides can be undone. */
  reversible?: boolean
  /** When hobkin takes the pick by itself if nobody answers first, as an ISO time. */
  defaultsAt?: string
  /** A learn card: its last choice, valued `always`, takes the pick and keeps it as a standing rule. */
  learn?: true
}

/** The value of the choice hobkin adds last to a learn card, labelled "Always: <rule>". */
export const ALWAYS_CHOICE = 'always'

/** A card as hobkin files it (`src/cli/decisions.mjs`), with only what `cardFacts` reads. hobkin writes null for a field not given. */
export interface FiledCard {
  choices: readonly { value: string; label: string }[]
  recommended?: string | null
  answerTo?: { kind: string } | null
  sure?: unknown
  reversible?: unknown
  deadline?: unknown
  learn?: unknown
  /** hobkin's own word on when the card takes its pick, or null when it waits for the user, should hobkin send one. */
  defaultsAt?: unknown
}

const SURE: readonly string[] = ['high', 'medium', 'low'] satisfies Sure[]
// Only these askers' cards take their pick by themselves (`DEFAULT_ASKERS` in hobkin's decisions.mjs). Another session's card waits for the user.
const DEFAULT_ASKERS: readonly string[] = ['routine', 'work']

const isTime = (value: unknown): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value))
const isSure = (value: unknown): value is Sure => typeof value === 'string' && SURE.includes(value)

/**
 * When a card with a pick takes it by itself, as hobkin's `isDueAt` decides: one that can be undone, with a deadline, from a
 * routine or a work run. hobkin also keeps cards of the kinds it guards (`outward.mjs`) waiting, which this cannot tell, so
 * hobkin's own `defaultsAt`, when the card carries one, settles it.
 */
function defaultOf(card: FiledCard): string | null {
  if (card.defaultsAt !== undefined) {
    return isTime(card.defaultsAt) ? card.defaultsAt : null
  }

  const fromDefaultAsker = DEFAULT_ASKERS.includes(card.answerTo?.kind ?? '')
  if (card.reversible !== true || !fromDefaultAsker) return null
  return isTime(card.deadline) ? card.deadline : null
}

/** What a filed card says of itself, read the way hobkin writes it. A value hobkin does not write is left out, never guessed at. */
export function cardFacts(card: FiledCard): CardFacts {
  const hasPick = card.choices.some(({ value }) => value === card.recommended)
  const keepsRule = card.learn === true && card.choices.some(({ value }) => value === ALWAYS_CHOICE)
  // How sure, and when it is taken, are said of a pick, so a card without one says neither.
  const defaultsAt = hasPick ? defaultOf(card) : null

  return {
    ...(hasPick && isSure(card.sure) ? { sure: card.sure } : {}),
    ...(typeof card.reversible === 'boolean' ? { reversible: card.reversible } : {}),
    ...(defaultsAt ? { defaultsAt } : {}),
    ...(keepsRule ? { learn: true as const } : {}),
  }
}

/** A choice in a step: its value goes back, its label is what the user reads, and its description says more under it. */
export interface StepChoice {
  value: string
  label: string
  /** A line more under the label, such as Claude Code's description of an option. */
  description?: string
}

/**
 * One of the questions an asker asks together, in a row on one sheet (022, 2026-12-01). A single question that says more
 * than a plain one can (a header, choices with descriptions, several picks) is asked as one step.
 */
export interface QuestionStep {
  question: string
  /** A short name for it, such as "Database", on its tab in the row of steps. */
  header?: string
  /** A short form of the question, when the asker gave one. */
  tldr?: string
  choices: StepChoice[]
  /** The user may pick several of its choices. */
  multiple?: boolean
  /** The user may answer in their own words: instead of a choice, or besides those picked when it takes several. */
  other: boolean
}

/** How many questions an asker may ask in a row on one sheet. */
export const MOST_STEPS = 4

/**
 * One step's answer: a choice's value, the user's own words, or for a step that takes several, the values picked, with
 * the user's own words too when they wrote some.
 */
export type StepReply = { value: string } | { typed: string } | { values: string[]; typed?: string }

/** The answers to a question asked in steps, one for each step, in order. */
export interface StepsReply {
  answers: StepReply[]
}

/** A step's answer as it arrives, off the wire or from the sheet: any of the fields of a `StepReply`, which may be more than one kind or none. */
export interface GivenReply {
  value?: string
  values?: readonly string[]
  typed?: string
}

const NOT_A_CHOICE = 'That is not one of the choices.'

/**
 * Why a step's answer is not one it takes, or null when it takes it. The host and the sheet hold an answer to the same
 * rules. An answer that names a value and something more is refused rather than read one way.
 */
export function stepReplyProblem(step: QuestionStep, { value, values, typed }: GivenReply): string | null {
  const offered = (each: string) => step.choices.some((choice) => choice.value === each)

  if (typed !== undefined && !typed.trim()) return 'Your own words are empty.'
  if (typed !== undefined && !step.other) return 'This question takes one of its choices.'

  if (values !== undefined) {
    if (value !== undefined) return 'Answer with `value` or with `values`, not both.'
    if (!step.multiple) return 'This question takes one choice.'
    if (!values.length) return 'Pick at least one of the choices.'
    if (new Set(values).size !== values.length) return 'A choice is picked twice.'
    return values.every(offered) ? null : NOT_A_CHOICE
  }

  if (value !== undefined) {
    if (typed !== undefined) return 'Answer with one of the choices or with your own words, not both.'
    return offered(value) ? null : NOT_A_CHOICE
  }

  return typed === undefined ? 'Answer with one of the choices or with your own words.' : null
}

/**
 * A question hobkin is asking right now. It comes from hobkin's `askQuestion`: the main agent's `ask_question`
 * tool, or a question a routine, work mode or another session filed. One is up at a time.
 */
export interface PendingQuestion extends CardFacts {
  /** A one-shot trusted desktop confirmation. Ordinary question commands cannot approve it. */
  workStart?: true
  /** Names this asking. The answer carries it back. */
  id: string
  /** Who asks: `hobkin`, or the routine, project or session that filed it. */
  from: string
  question: string
  /** A short form of the question, when the asker gave one. */
  tldr?: string
  choices: { value: string; label: string }[]
  /** The user may answer in their own words instead of picking a choice. */
  other: boolean
  /** The value of the choice the asker recommends. */
  recommended?: string
  /** Why the user is the one to decide. */
  why?: string
  /** Milliseconds since the epoch. */
  askedAt: number
  /** Unique to this asking, even when an asker reuses its request ID. */
  revision?: string
  /** When it leaves the screen by itself and waits under Action items, or null when someone is waiting on it. */
  expiresAt: number | null
  /**
   * The questions it asks in a row, this one first, answered together with `answers` (`StepsReply`). Left out when it
   * asks one plain question, which a choice's value or the user's own words answer. The fields above then say its first.
   */
  steps?: QuestionStep[]
}

/** A choice's value, or the user's own words. */
export type QuestionReply = { value: string } | { typed: string }
