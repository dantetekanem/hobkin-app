import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import type { PendingQuestion } from '#shared/protocol/question.ts'
import type { ChatMessage, NoticeLevel } from '#shared/protocol/snapshot.ts'
import { headingOf, type WaitingRow } from '../actions/items.ts'
import { levelOf, readDigest } from '../chat/digest.ts'

/**
 * What needs the user, as the Mac's notifications tell it (_specs/037-notifications). Pure, so the rules can be tested
 * without a window: what notifies, the identity each thing keeps, its words, and where a click on it goes.
 */

/** Where a click on a notification goes. Only these places, through the app's own navigation. */
export type Destination =
  /** The question sheet, which shows the question over every screen. */
  | { to: 'question' }
  /** Action Items, with this item open. */
  | { to: 'item'; id: string }
  /** Action Items, where a question that left the sheet waits. */
  | { to: 'actions' }
  /** A durable Hobkin's page. */
  | { to: 'hobkin'; id: string }
  /** A review, by its id. */
  | { to: 'review'; id: string }
  /** Chat, where the line is: the window's left side, beside every screen. */
  | { to: 'chat' }

export type NeedKind = 'question' | 'item' | 'hobkin' | 'review' | 'notice' | 'digest'

/**
 * How a need reaches the user, by the level Hobkin's desk gave it (075-chief-of-staff S5): `chime`, a notification with
 * Hobkin's chime, as every need had before levels; `soft`, one notification with the softer nudge, for a digest; `cue`,
 * the nudge alone with no notification, for a line for today that came at a pause.
 */
export type Reach = 'chime' | 'soft' | 'cue'

export interface Need {
  /** The thing's own identity in its home: a filed question and its item share it. */
  id: string
  kind: NeedKind
  title: string
  /** One line. */
  body: string
  opens: Destination
  reach: Reach
}

export interface NeedSources {
  /** The question on the sheet now. */
  question: PendingQuestion | null
  /** The action items as Action Items lists them. */
  items: readonly WaitingRow[]
  hobkins: readonly HobkinSummary[] | undefined
  messages: readonly ChatMessage[]
  /** Milliseconds since the epoch. */
  now: number
}

/** A review, or a line by its level, is news while it is this fresh. An older line in the chat is history, not something to tell. */
export const REVIEW_FRESH_MS = 10 * 60_000
const LONGEST_LINE = 140
const LONGEST_TITLE = 60

/** One line of at most `most` characters. */
function line(text: string, most = LONGEST_LINE): string {
  const first = text.split('\n').map((part) => part.trim()).find(Boolean) ?? ''
  return first.length > most ? `${first.slice(0, most - 1).trimEnd()}…` : first
}

const timeOf = (at: ChatMessage['at']): number | null => {
  const ms = typeof at === 'number' ? at : typeof at === 'string' ? Date.parse(at) : Number.NaN
  return Number.isFinite(ms) ? ms : null
}

/** Questions asked in a row are one need: the first one's heading, and how many more come after it. */
function questionNeed(question: PendingQuestion): Need {
  const asker = question.from.trim()
  const heading = headingOf(question.question, question.tldr).question
  const more = (question.steps?.length ?? 1) - 1
  return {
    id: question.id,
    kind: 'question',
    title: line(!asker || asker === 'hobkin' ? 'Hobkin asks' : `${asker} asks`, LONGEST_TITLE),
    body: line(more > 0 ? `${heading} And ${more} more ${more === 1 ? 'question' : 'questions'}.` : heading),
    opens: { to: 'question' },
    reach: 'chime',
  }
}

const itemNeed = (row: WaitingRow): Need => ({
  id: row.id,
  kind: 'item',
  title: 'New action item',
  body: line(row.summary),
  opens: { to: 'item', id: row.id },
  reach: 'chime',
})

const ENDED: Record<NonNullable<HobkinSummary['last']>['status'], string> = {
  completed: 'It finished its turn and waits for you.',
  failed: 'Its turn failed, and it waits for you.',
  interrupted: 'Its turn was stopped, and it waits for you.',
}

const hobkinNeed = (hobkin: HobkinSummary, since: string): Need => ({
  id: `hobkin:${hobkin.id}:${since}`,
  kind: 'hobkin',
  title: line(hobkin.title || 'A Hobkin', LONGEST_TITLE),
  body: hobkin.last ? ENDED[hobkin.last.status] : 'It waits for you.',
  opens: { to: 'hobkin', id: hobkin.id },
  reach: hobkin.origin === 'dream' ? 'soft' : 'chime',
})

/**
 * What a Chat line tells while it is fresh. A digest is one soft notification. A line Hobkin's desk let through by
 * itself goes by its level: P0 with the chime, a P1 as the nudge alone, P2 and P3 not at all. A line without a level,
 * from a Hobkin before the desk, tells only that a review is ready, as before.
 */
function lineNeed(message: ChatMessage, now: number): Need | null {
  if (message.role !== 'notice' || message.routineOrigin) return null
  const at = timeOf(message.at)
  if (at === null || now - at > REVIEW_FRESH_MS) return null

  const digest = readDigest(message)
  if (digest) {
    const items = message.digest!.items
    const other = items.filter(item => item && item.routineOrigin !== true && !(typeof item.id === 'string' && item.id.startsWith('notice:routine:')))
    if (!other.length) return null
    const today = other.filter(item => item.level === 'P0' || item.level === 'P1').length
    const later = other.length - today
    const counts = [today && `${today} for today`, later && `${later} that can wait`].filter(Boolean).join(', ')
    return {
      id: message.id,
      kind: 'digest',
      title: 'Digest',
      body: line(other.length === items.length ? digest.point.replace(/^Digest:\s*/, '') : `${counts}.`),
      opens: { to: 'chat' },
      reach: 'soft',
    }
  }

  const level = levelOf(message.level)
  const reach = reachOfLevel(level)
  if (reach === null) return null

  // Hobkin's notice that a review is ready names it; the shared message type does not declare the field.
  const review = (message as { review?: unknown }).review
  if (typeof review === 'string' && review) {
    return {
      id: message.id,
      kind: 'review',
      title: 'Review ready',
      body: line(message.content),
      opens: { to: 'review', id: review },
      reach,
    }
  }

  if (level === null) return null
  return {
    id: message.id,
    kind: 'notice',
    title: level === 'P0' ? 'Needs you now' : 'For today',
    body: line(message.content),
    opens: { to: 'chat' },
    reach,
  }
}

/** How a line reaches the user by its level, or null when it does not. A line without a level reaches the user as before levels. */
function reachOfLevel(level: NoticeLevel | null): Reach | null {
  if (level === null || level === 'P0') return 'chime'
  if (level === 'P1') return 'cue'
  return null
}

/**
 * Everything that needs the user now, each once: the question on the sheet, each new action item, each durable
 * Hobkin that waits and has not been looked at, and each Chat line that tells (`lineNeed`). A question Hobkin filed keeps
 * its id on the sheet and under Action Items, so it is one need wherever it is. The main agent's own question that the
 * user put off is filed anew under Action Items; it was told as the question, so its item is not told again.
 */
export function needsOf({ question, items, hobkins, messages, now }: NeedSources): Need[] {
  const routineRow = (row: WaitingRow) => {
    const origin = row.item?.answerTo
    if (!origin) return row.kind === 'routine'
    return origin.kind === 'routine' || (origin.kind === 'action' && typeof origin.id === 'string')
  }
  const needs: Need[] = question && !items.some(row => row.id === question.id && routineRow(row)) ? [questionNeed(question)] : []
  for (const row of items) {
    if (routineRow(row) || row.id === question?.id || row.item?.answerTo?.kind === 'chat') continue
    needs.push(itemNeed(row))
  }
  for (const hobkin of hobkins ?? []) {
    if (hobkin.state === 'waiting' && hobkin.waiting && !hobkin.waiting.seen) needs.push(hobkinNeed(hobkin, hobkin.waiting.since))
  }
  for (const message of messages) {
    const need = lineNeed(message, now)
    if (need) needs.push(need)
  }
  return needs
}

/** What the Mac allows: asked and allowed, refused, not asked yet, unknown, or no notifications in this window at all. */
export type NoticePermission = 'granted' | 'denied' | 'prompt' | 'unknown' | 'unavailable'

/** The line Settings shows: with how to request or restore notifications. */
export function permissionLine(state: NoticePermission): string | null {
  if (state === 'prompt') return 'To allow notifications, choose Check this Mac in Settings.'
  return state === 'denied' ? 'Notifications are off for Hobkin. To have them, turn them on in System Settings › Notifications › Hobkin.' : null
}
