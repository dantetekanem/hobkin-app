/**
 * What hobkin says in the bubble by its face: what it is doing while it works, and a greeting and tips while it
 * waits. The words for what it is doing are hobkin's own (`src/cli/doing.mjs`). Pure, so the rules are tested without
 * a window.
 */

/** The greeting shows for the first 30 seconds after the window opens. */
export const GREETING_MS = 30000

/** hobkin's greetings for someone it knows by name, shown as the window opens. */
export const GREETINGS: readonly ((name: string) => string)[] = [
  (name) => `Welcome ${name}! Nice to see you again.`,
  (name) => `Welcome back, ${name}. Good to see you.`,
  (name) => `Hey ${name}, glad you're back.`,
  (name) => `Good to see you again, ${name}.`,
  (name) => `There you are, ${name}. Nice to have you back.`,
  (name) => `Hello again, ${name}!`,
  (name) => `${name}! You're back. Let's get going.`,
]

/** hobkin's pick: the same choice for the same turn, spread over the choices. */
export function pickFrom<Choice>(choices: readonly Choice[], turn: number): Choice {
  return choices[(Math.imul(turn + 1, 2654435761) >>> 16) % choices.length]!
}

/** hobkin's one word for what its turn is doing, said by hobkin. */
const DOING: Record<string, string> = {
  delegating: 'handing this to a session',
  retrying: 'trying again',
  compacting: 'compacting our conversation',
}

export function doingWords(doing: string): string {
  return `I'm ${DOING[doing] ?? doing}…`
}

export type Bubble = { kind: 'doing' | 'greeting'; text: string }

export interface BubbleFacts {
  /** hobkin's word for what its turn is doing, or null when no turn runs. */
  doing: string | null
  /** The message input holds text. */
  typing: boolean
  /** The line the status row shows instead: a problem, what a command said, why nothing can be sent, or that a stop waits for its answer. */
  line: 'problem' | 'said' | 'reason' | 'stopping' | null
  userName: string | null
  /** When the window opened, for the greeting. */
  openedAt: number
  now: number
}

/**
 * What the bubble says now, or null. A problem has the row to itself. A turn under way says what it is doing, even
 * while the user writes a follow-up. Greetings and tips wait for an empty input and a row with nothing else to say.
 */
export function bubbleNow({ doing, typing, line, userName, openedAt, now }: BubbleFacts): Bubble | null {
  if (line === 'problem' || line === 'stopping') return null
  if (doing) return { kind: 'doing', text: doingWords(doing) }
  if (line || typing) return null
  if (userName && now - openedAt < GREETING_MS) return { kind: 'greeting', text: pickFrom(GREETINGS, Math.floor(openedAt / 1000))(userName) }
  return null
}
