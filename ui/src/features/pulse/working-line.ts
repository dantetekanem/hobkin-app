import type { ActivityEntry } from '#shared/protocol/activity.ts'
import { pulseCount, pulseLine, type PulseTone, type RunPulse } from '#shared/protocol/pulse.ts'
import { commandOf, familyOf } from '@/features/agent-activity/steps.ts'
import { ACTION_WORD, type WorkingAction } from '@/features/settings/working-verbs.ts'

/**
 * What the working line over a talk box says (the user, 2026-12-03). It says a verb for what the agent is doing: one of
 * its thinking verbs while the model thinks, a running verb while a command or tool runs, a working verb otherwise. Each
 * action's own word comes first, Thinking…, Running… or Working…, and then its verbs, one at a time with "smart timing",
 * not on a beat. What a command is shows on its own row, never here ("the 'Running env' should be in the box the cd was,
 * not the working"). Then come the run's time and tokens, and the quiet notice unless a command runs. Pure, so the
 * choices are tested without a window.
 */

/** The command a turn waits on: its id, its line, and when it began, where that is known. */
export interface Waiting {
  id: string
  command: string
  started?: number
}

/** `Pondering…` `(2m 3s · ↓ 4.2k tokens)`, and the quiet notice in its tone. */
export interface WorkingLine {
  verb: string
  count: string
  notice: string | null
  tone: PulseTone
}

/** How long an action's own word holds before its other verbs start. */
export const FIRST_MS = 8_000
/** How long each later verb holds, give or take half of VARY_MS, so the changes keep no beat. */
export const VERB_MS = 11_000
export const VARY_MS = 4_000
/** How long a new action must last before the line says it, so a tool that runs for a moment does not flicker the word. */
export const SETTLE_MS = 1_500

/** Steps through a list by one of these, the first that shares no factor with its length, so it reads in a shuffled order. */
const STRIDES = [7, 5, 3]

/** A number from `seed` and `step` that is the same each time, to spread the holds and the order. */
function mix(seed: number, step: number): number {
  let x = (Math.trunc(seed) ^ Math.imul(step + 1, 2654435761)) >>> 0
  x = Math.imul(x ^ (x >>> 15), 2246822507) >>> 0
  return (x ^ (x >>> 13)) >>> 0
}

/** What the agent is doing, as the line's verbs say it. */
export const actionOf = (pulse: RunPulse, waiting: Waiting | null): WorkingAction => (waiting ? 'running' : pulse.phase === 'thinking' ? 'thinking' : 'working')

/**
 * The verb for `action`, which the line has said since `since`, at `now`. Its own word comes first for FIRST_MS. Then the
 * user's verbs for it come one at a time, each for VERB_MS give or take, never one twice in a row, every one before one
 * comes back, in an order that differs from turn to turn (`seed`).
 */
export function verbAt(verbs: readonly string[], action: WorkingAction, since: number, now: number, seed: number): string {
  const word = ACTION_WORD[action]
  const list = verbs.filter((verb) => verb !== word)
  const elapsed = now - since
  if (!list.length || !(elapsed >= FIRST_MS)) return word
  let left = elapsed - FIRST_MS
  let step = 0
  for (; step < 100_000; step++) {
    const hold = VERB_MS - VARY_MS / 2 + (mix(seed, step) % VARY_MS)
    if (left < hold) break
    left -= hold
  }
  const stride = STRIDES.find((each) => list.length % each !== 0) ?? 1
  return list[(mix(seed, -2) + step * stride) % list.length]!
}

/** The action the line says and since when, and the one it may move on to, with since when that has lasted. */
export interface Settled {
  shown: { action: WorkingAction; since: number }
  next: { action: WorkingAction; since: number }
}

/**
 * What the line says next, given what it said: a new action takes over once it has lasted SETTLE_MS, and then starts at
 * its own word. A line drawn first says its action from the turn's start, so it goes on through its verbs.
 */
export function settleAction(held: Settled | null, action: WorkingAction, now: number, turnStart: number): Settled {
  if (!held) return { shown: { action, since: turnStart }, next: { action, since: now } }
  const next = held.next.action === action ? held.next : { action, since: now }
  if (next.action === held.shown.action) return { shown: held.shown, next }
  return now - next.since >= SETTLE_MS ? { shown: { action, since: now }, next } : { shown: held.shown, next }
}

/** The verb the line says, and the action it says it for. */
export interface SaidVerb {
  action: WorkingAction
  verb: string
}

/**
 * The verb the line says, given what it said and the verb of the moment. While nobody touches the window (`resting`,
 * app/away.ts) it keeps the verb it said for as long as the agent does the same thing, and says a new action's verb at
 * once, so the line never says what the agent stopped doing. Touched, the verbs go on.
 */
export function restVerb(said: SaidVerb | null, now: SaidVerb, resting: boolean): SaidVerb {
  if (!resting || !said || said.action !== now.action) return now
  return said
}

/**
 * The command the turn waits on: its newest running step, when that is a command with words. Where the window timed the
 * call (`timeOf`) it began then, else when hobkin first saw it.
 */
export function waitingOn(entries: readonly ActivityEntry[], timeOf?: (id: string) => { started?: number } | undefined): Waiting | null {
  const newest = entries.findLast((entry) => entry.kind === 'tool' && entry.state === 'running')
  if (!newest || familyOf(newest.name) !== 'shell') return null
  const command = commandOf(newest, false).command
  if (!command.trim()) return null
  const started = timeOf?.(newest.id)?.started ?? newest.at
  return { id: newest.id, command, ...(started === undefined ? {} : { started }) }
}

/** Two waits say the same, so the line need not draw again. */
export function sameWaiting(left: Waiting | null, right: Waiting | null): boolean {
  if (left === right) return true
  return left !== null && right !== null && left.id === right.id && left.command === right.command && left.started === right.started
}

/**
 * What the line says at `now` for the settled action, or null without a pulse, where it shows what it showed before.
 * While a command runs the agent is not quiet, so no quiet notice.
 */
export function workingLineOf({ pulse, settled, verbs, now }: { pulse: RunPulse | null; settled: Settled['shown']; verbs: readonly string[]; now: number }): WorkingLine | null {
  if (!pulse) return null
  const { notice, tone } = pulseLine(pulse, now)
  const running = settled.action === 'running'
  return {
    verb: `${verbAt(verbs, settled.action, settled.since, now, pulse.startedAt)}…`,
    count: pulseCount(pulse, now),
    notice: running ? null : notice,
    tone: running ? 'plain' : tone,
  }
}
