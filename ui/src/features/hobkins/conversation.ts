import { senderName } from '#shared/hobkins/sender.ts'
import type { ActivityEntry } from '#shared/protocol/activity.ts'
import type { HobkinConversation, HobkinIncoming, HobkinSummary, HobkinTurn } from '#shared/protocol/hobkins.ts'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'
import { exchangeOf, pauseOf, type ExchangeItem, type Step } from '../agent-activity/steps.ts'
import type { Attachment } from '../chat/draft.ts'
import { timeOf } from '../reports/time.ts'
import { dreamWakeOf, scheduleWakeOf, type ScheduleWake } from '../schedules/wake.ts'

/**
 * The rules of a durable Hobkin's page (`034-durable-hobkins`): when it reads the conversation again, the order its turns
 * and rows show in, when the talk box goes, and when the window tells the host the user has seen a wait. Pure, so they
 * are tested without a window. The page reads with `use-conversation.ts`.
 */

/** Something the user sent from the page. `started`: it began the turn `run`; otherwise it reached that turn as it worked. */
export interface SentNote {
  text: string
  /** When the user pressed Enter, in this window's clock. Its row is keyed by it from then on. */
  at: number
  run: string
  started: boolean
  /** The images that went with it. The window keeps their previews; the original bytes in the saved turn can be read separately. */
  images?: readonly Attachment[]
  storedCount?: number
  /** The id it was sent with, which Hobkin's receipt names once the turn it reached read it in. */
  noteId?: string
  /** When that turn read it in, by Hobkin's receipt. Kept once seen, so a receipt Hobkin lets go never takes it back. */
  receivedAt?: number
  /** Sent into the turn in flight, it waits for that turn as this says, and shows above the box until the turn reads it. */
  queue?: 'steer' | 'follow-up'
}

/** A note that waits for the Hobkin's turn in flight to read it: sent into that turn to wait, and not read yet. */
export const waitsForTurn = (note: SendingNote & Partial<SentNote>, hobkin: HobkinSummary | undefined): boolean =>
  note.queue !== undefined && note.receivedAt === undefined && hobkin?.state === 'working' && (note.run === undefined || note.run === hobkin.run)

/**
 * How far a message the user sent has got, as a chat app marks it: on its way to the host, with Hobkin, taken in by
 * the turn, or left unread by a turn that ended.
 */
export type Delivery = 'sending' | 'waiting' | 'received' | 'unconfirmed'

/** A message on its way to the host: what the user typed, the images attached to it, and when they pressed Enter. */
export interface SendingNote {
  text: string
  at: number
  images?: readonly Attachment[]
  /** Sent while the Hobkin works, how it will wait for the turn in flight. */
  queue?: 'steer' | 'follow-up'
}

export interface ShownTurn extends Omit<HobkinTurn, 'notes'> {
  /** The turn in flight, drawn with its live steps. */
  live: boolean
  /** A live turn whose run is over before a read has its end: it keeps its last steps, and thinks no more, until one has. */
  ending: boolean
  /** The key of the row with the message that began it. One this window sent keeps the key it had on its way. */
  askedKey: string
  /** When it was asked: Hobkin's time once a read has the turn, and until then when the user pressed Enter. */
  askedWhen: number | null
  /** The images that went with the message that began it, when this window sent it. */
  askedImages: readonly Attachment[]
  /** What the user added to it while it worked: as this window sent it, or as Hobkin kept it for a page that lost its copy (`withKept`). */
  notes: readonly SentNote[]
  /** Hobkin has begun it: a read has it, or the snapshot shows it in flight. Its message is taken in from then on. */
  begun: boolean
}

/** The key of a message's row: when the user pressed Enter. The same on its way, once sent, and once read. */
const saidKey = (at: number) => `said:${at}`

/** Refresh for a turn boundary, a new answer or an agent message delivered within a turn. */
export function reloadKey(hobkin: HobkinSummary | undefined): string | null {
  return hobkin ? JSON.stringify([hobkin.id, hobkin.turns, hobkin.state, hobkin.last?.at ?? null, hobkin.lastIncoming]) : null
}

/** Reads numbered as they begin. An answer is taken only when no later read has answered first. */
export function latestWins(): { begin: () => number; accept: (ticket: number) => boolean } {
  let issued = 0
  let shown = 0
  return {
    begin: () => ++issued,
    accept: (ticket) => {
      if (ticket <= shown) return false
      shown = ticket
      return true
    },
  }
}

/**
 * The turns oldest first, and the live one last. A turn the host has begun before the last read had it shows at once,
 * with the message that began it: the one in flight, and the one the user began just now, whose say answers before the
 * snapshot shows it working. With nothing in flight, the turn the last read caught in flight stays live until a read has
 * its end, so its steps never give way to an answer the page does not have yet. Nothing shows before the first read.
 */
export function pageTurns(conversation: HobkinConversation | null, hobkin: HobkinSummary | undefined, sent: readonly SentNote[]): ShownTurn[] {
  if (!conversation) return []
  const working = hobkin?.state === 'working' ? hobkin : undefined
  const inFlight = working?.run ?? null
  const read = [...conversation.turns].sort((left, right) => left.n - right.n)
  const known = new Set(read.map((turn) => turn.run))
  const openingOf = (run: string) => sent.find((note) => note.run === run && note.started)
  const notesOf = (run: string) => sent.filter((note) => note.run === run && !note.started)

  const begun = [...new Set([sent.findLast((note) => note.started)?.run, inFlight])].filter((run): run is string => typeof run === 'string' && !known.has(run))
  const top = read.at(-1)?.n ?? 0
  const unread = begun.map((run, index): HobkinTurn => ({
    n: working && run === inFlight ? working.turns : top + index + 1,
    run,
    asked: openingOf(run)?.text ?? '',
    askedAt: '',
    status: 'running',
    reply: null,
    error: null,
    endedAt: null,
  }))

  const reader = conversation.hobkin
  const caught = reader.state === 'working' ? read.find((turn) => turn.run === reader.run && turn.status === 'running')?.run : undefined
  const liveRun = inFlight ?? begun.at(-1) ?? caught ?? null
  const ending = liveRun !== null && liveRun !== inFlight && liveRun === caught
  const turns = [...read, ...unread].map((turn): ShownTurn => {
    const opening = openingOf(turn.run)
    const live = turn.run === liveRun
    return {
      ...turn,
      live,
      ending: live && ending,
      askedKey: opening ? saidKey(opening.at) : `${turn.run}:asked`,
      askedWhen: timeOf(turn.askedAt) ?? opening?.at ?? null,
      askedImages: opening?.images ?? [],
      notes: notesOf(turn.run),
      begun: known.has(turn.run) || turn.run === inFlight,
    }
  })
  const live = turns.find((turn) => turn.live)
  return live ? [...turns.filter((turn) => turn !== live), live] : turns
}

/** A turn's activity as the page has it, with when this window first saw each entry. */
export interface TurnActivity {
  entries: readonly ActivityEntry[]
  cwd?: string
  seenAt: (id: string) => number | undefined
}

const NO_STEPS: Readonly<Record<string, TurnActivity>> = {}

/**
 * One row of the conversation. A row keeps its `key` in every state it shows in, so nothing on screen is drawn twice
 * or drops out while the host catches up: a message the user sent is keyed by when they pressed Enter. `at` is when the
 * row happened, which the page writes beside it: a message when it was asked or sent, an answer when its turn ended. A
 * step's time is its own (`atOf`). `run` is the run of the turn a row belongs to; a message on its way has none yet. A
 * turn a schedule began opens with its wake (`wake.ts`) in its message's place.
 */
export type PageRow =
  | { kind: 'said'; key: string; text: string; delivery: Delivery | null; from: string | null; at: number | null; images?: readonly Attachment[]; stored?: { run: string; row: string; count: number }; run?: string }
  | { kind: 'wake'; key: string; wake: ScheduleWake; at: number | null; run: string }
  | { kind: 'step'; key: string; step: Step; ended: boolean; run: string }
  | { kind: 'answer'; key: string; turn: ShownTurn; at: number | null; run: string }
  | { kind: 'thinking'; key: 'working' }

/**
 * The rows an integration may change the words of now (_specs/093-reply-glosses): an agent's newest finished words, a
 * mid-turn message or a turn's answer, and the user's newest message. Older rows keep what they were told and ask
 * nothing more. Rows of other kinds are passed over.
 */
export function newestToDress(rows: readonly { readonly kind: string; readonly key: string }[]): ReadonlySet<string> {
  let agent: string | null = null
  let user: string | null = null
  for (let index = rows.length - 1; index >= 0 && !(agent && user); index--) {
    const row = rows[index] as PageRow
    if (!agent && ((row.kind === 'step' && row.step.kind === 'says' && !row.step.writing) || (row.kind === 'answer' && row.turn.reply))) agent = row.key
    if (!user && row.kind === 'said' && row.from === null) user = row.key
  }
  return new Set([agent, user].filter((key): key is string => key !== null))
}

/** A message the page shows from this window: on its way, or sent to a turn. */
type PageNote = SendingNote & Partial<SentNote>
type TimelineNote = PageNote | HobkinIncoming
const noteKey = (note: TimelineNote) => 'from' in note ? `mail:${note.id}` : saidKey(note.at)

/**
 * How far what the user added to a turn has got. The words Hobkin answered for are with it until the turn's receipt says
 * it read them in. Words sent with an id that the turn ended without reading say so; with no id there is no receipt to
 * wait for, so they stay with Hobkin.
 */
function addedDelivery(turn: ShownTurn, note: PageNote): Delivery {
  if (note.receivedAt !== undefined) return 'received'

  const ended = !turn.live && turn.status !== 'running'
  return note.noteId && ended ? 'unconfirmed' : 'waiting'
}

const EXTENSION_ERRORS = '\n\n---\n\n**Extension errors during this run:**\n'
const normalizeText = (text: string) => text.replace(/\r\n?/g, '\n').trim()

/** Whether `parts`, joined as Pi or Antigravity joins one reply's text blocks, are the words `reply` shows. */
function matchesAnswer(parts: readonly string[], reply: string): boolean {
  const answer = normalizeText(reply)
  if (!answer || !parts.length) return false
  const trimmed = parts.map(normalizeText).filter(Boolean)
  if (!trimmed.length) return false
  const candidates = new Set<string>([
    normalizeText(parts.join('\n')),
    normalizeText(parts.join('\n\n')),
    trimmed.join('\n'),
    trimmed.join('\n\n'),
    trimmed.join(''),
  ])
  for (const joined of candidates) {
    if (answer === joined || answer.startsWith(`${joined}${EXTENSION_ERRORS}`)) return true
  }
  return false
}

/**
 * The steps of a turn that has its answer, less only the trailing `says` steps whose words the answer shows.
 * Earlier `says` steps after the last action (such as a completed reply emitted before a queued note started a second
 * response) stay in the conversation instead of disappearing when the turn finishes.
 */
function beforeAnswer(items: readonly ExchangeItem[], reply: string): readonly ExchangeItem[] {
  const lastAction = items.findLastIndex(item => item.kind !== 'says' && item.kind !== 'notice')
  const trailing: { index: number; text: string }[] = []
  for (let index = lastAction + 1; index < items.length; index++) {
    const item = items[index]!
    if (item.kind === 'says') trailing.push({ index, text: item.text })
  }
  if (!trailing.length) return items

  let dropFrom = -1
  for (let start = trailing.length - 1; start >= 0; start--) {
    if (matchesAnswer(trailing.slice(start).map((item) => item.text), reply)) {
      dropFrom = start
      break
    }
  }
  if (dropFrom === -1) return items
  const dropped = new Set(trailing.slice(dropFrom).map((item) => item.index))
  return items.filter((_, index) => !dropped.has(index))
}

/** Synthetic activity entries for earlier completed replies persisted on a turn when live/saved steps are unavailable. */
function earlierReplySteps(turn: ShownTurn): TurnActivity | null {
  if (turn.live || !turn.earlierReplies?.length) return null
  return {
    entries: turn.earlierReplies.map((reply, index) => ({
      id: `earlier:${index}`,
      kind: 'assistant' as const,
      text: reply.text,
      state: 'completed' as const,
      at: reply.at,
    })),
    seenAt: () => undefined,
  }
}

interface RowsFrom {
  /** The message on its way to the host now. */
  sending: SendingNote | null
  /** The live turn's steps. */
  activity: TurnActivity | null
  /** The steps the page has of turns that are over, by their runs (`turn-steps.ts`). */
  finished?: Readonly<Record<string, TurnActivity>>
}

/** One reader per immutable set of turns (including its notes). While the last turn streams,
 * the host can replace the feed wrappers without changing any of the finished entries. */
export function rowsForTurns(turns: readonly ShownTurn[]): (from: RowsFrom) => PageRow[] {
  const live = turns.at(-1)
  if (turns.length < 2 || !live?.live || live.ending) return (from) => pageRows(turns, from)
  const past = turns.slice(0, -1)
  const current = [live]
  let kept: { feeds: Map<string, TurnActivity>; rows: PageRow[] } | undefined
  return (from) => {
    // A pending message can already be in any turn. Let the full pass check it.
    if (from.sending) return pageRows(turns, from)
    const finished = from.finished ?? NO_STEPS
    const runs = Object.keys(finished).filter((run) => run !== live.run)
    const previous = kept
    if (!previous || previous.feeds.size !== runs.length || runs.some((run) => {
      const feed = previous.feeds.get(run)
      return !feed || feed.entries !== finished[run]!.entries || feed.cwd !== finished[run]!.cwd
    })) {
      // Without a timestamp, step order depends on the window's changing seenAt lookup.
      if (runs.some((run) => finished[run]!.entries.some((entry) => entry.at == null))) return pageRows(turns, from)
      kept = {
        feeds: new Map(runs.map((run) => [run, finished[run]!])),
        rows: pageRows(past, { sending: null, activity: null, finished }),
      }
    }
    return kept!.rows.concat(pageRows(current, from))
  }
}

/**
 * The conversation's rows, oldest first. Each turn's steps stand between its message and its answer, with what the user
 * added while it worked, each where it was sent, as on an agent's page: the live turn's, and those the page has of a turn
 * that is over. A turn that answered ended on the words its answer shows, so they are not drawn twice. The message on its
 * way shows where it lands: in the turn in flight, or else as the next turn. Thinking is last while the turn in flight is
 * between steps. Each of the user's messages is marked with how far it has got (`Delivery`); another Hobkin's words have
 * no mark.
 */
export function pageRows(turns: readonly ShownTurn[], { sending, activity, finished = NO_STEPS }: RowsFrom): PageRow[] {
  const live = turns.find((turn) => turn.live)
  const into = live && !live.ending ? live : null
  // Once the say has answered, the message is a sent note, and the two never show together.
  const sent = (at: number) => turns.some((turn) => turn.askedKey === saidKey(at) || turn.notes.some((note) => note.at === at))
  const pending = sending && !sent(sending.at) ? sending : null
  // Whatever the page sends is the user's own.
  const said = (note: SendingNote, delivery: Delivery): Extract<PageRow, { kind: 'said' }> => ({
    kind: 'said',
    key: saidKey(note.at),
    text: note.text,
    delivery,
    from: null,
    at: note.at,
    ...(note.images?.length ? { images: note.images } : {}),
  })

  const rows: PageRow[] = []
  const saidIn = (turn: ShownTurn, note: TimelineNote): PageRow => {
    if ('from' in note) {
      return { kind: 'said', key: noteKey(note), text: note.text, from: senderName(note.from), delivery: null, at: note.at, run: turn.run }
    }
    const delivery = note === pending ? 'sending' : addedDelivery(turn, note)
    return { ...said(note, delivery), run: turn.run, ...(note.noteId && note.storedCount ? { stored: { run: turn.run, row: note.noteId, count: note.storedCount } } : {}) }
  }
  // Agent messages and user notes can arrive in the same millisecond. Match by identity, not time.
  const exchange = (turn: ShownTurn, notes: readonly TimelineNote[], steps: TurnActivity, ended: boolean) => {
    const options = { seenAt: steps.seenAt, ended, cwd: steps.cwd, tasksOnLine: true }
    const byKey = new Map(notes.map(note => [noteKey(note), note]))
    const items = exchangeOf(steps.entries, notes.map(note => ({ ...note, id: noteKey(note) })), options)
    const answered = !turn.live && Boolean(turn.reply)
    for (const item of answered ? beforeAnswer(items, turn.reply!) : items) {
      if (item.kind !== 'note') {
        rows.push({ kind: 'step', key: `${turn.run}:${item.key}`, step: item, ended, run: turn.run })
        continue
      }
      const note = byKey.get(item.note.id)
      if (note) rows.push(saidIn(turn, note))
    }
  }
  for (const turn of turns) {
    const images = turn.askedImages.length ? { images: turn.askedImages } : {}
    const from = senderName(turn.from)
    // The message that began a turn was taken in once the turn began.
    const askedDelivery = from ? null : turn.begun ? 'received' : 'waiting'
    // A schedule's or dream's wake is no one's words: one quiet collapsible row, never a user bubble.
    const wake = scheduleWakeOf(turn.asked) ?? dreamWakeOf(turn.asked)
    if (wake) {
      rows.push({ kind: 'wake', key: turn.askedKey, wake, at: turn.askedWhen, run: turn.run })
    } else if (turn.asked || images.images || turn.images) {
      rows.push({ kind: 'said', key: turn.askedKey, text: turn.asked, delivery: askedDelivery, from, at: turn.askedWhen, ...images, ...(turn.images ? { stored: { run: turn.run, row: 'asked', count: turn.images } } : {}), run: turn.run })
    }

    const userNotes = turn === into && pending ? [...turn.notes, pending] : turn.notes
    const notes = turn.incoming?.length ? [...userNotes, ...turn.incoming] : userNotes
    const steps = turn.live ? activity : (finished[turn.run] ?? null)
    const ended = !turn.live || turn.ending
    const shownSteps = steps?.entries.length ? steps : earlierReplySteps(turn)
    if (shownSteps) exchange(turn, notes, shownSteps, ended)
    else {
      const ordered = turn.incoming?.length ? notes.toSorted((a, b) => a.at - b.at) : notes
      rows.push(...ordered.map((note) => saidIn(turn, note)))
    }
    if (!turn.live) rows.push({ kind: 'answer', key: `${turn.run}:answer`, turn, at: timeOf(turn.endedAt), run: turn.run })
  }
  if (pending && !into) rows.push(said(pending, 'sending'))
  if (into && (!activity || pauseOf(activity.entries) === 'thinking')) rows.push({ kind: 'thinking', key: 'working' })
  return rows
}

/**
 * The turns drawn in `rows`, after those in `held`, drawn before. The page watches their steps from then on: the turn in
 * flight's, so they are there the moment it ends, and a finished turn's, which it reads when the host holds too few, so a
 * turn whose steps push its rows out of sight is not let go. The same list when no turn is new.
 */
export function withDrawnTurns(held: readonly string[], rows: readonly object[]): readonly string[] {
  const known = new Set(held)
  const added: string[] = []
  for (const row of rows) {
    const run = 'run' in row && typeof row.run === 'string' ? row.run : null
    if (run === null || known.has(run)) continue
    known.add(run)
    added.push(run)
  }
  return added.length ? [...held, ...added] : held
}

/** The run of the turn a row belongs to, or null for one of no turn's, as the thinking row or a schedule's run. */
const runOfRow = (row: object): string | null => ('run' in row && typeof row.run === 'string' ? row.run : null)

interface Drawing {
  /** The turns, oldest first and the one in flight last (`pageTurns`). */
  turns: readonly ShownTurn[]
  /** The page's rows from them, oldest first. */
  rows: readonly object[]
  /** Whether the page has all the steps of a turn it draws. */
  known: (run: string) => boolean
  /** How many rows the page draws from the newest up. */
  window: number
}

/**
 * The turn a page draws next, newest first, so it watches and reads only the turns that reach its newest rows. With none
 * drawn, the newest. Once every turn drawn has its steps, the next older one, while their rows, from the first of them to
 * the end, are fewer than `window`. `settled` once every turn drawn has its steps and none is to come: their rows fill
 * the window, or every turn is drawn. `drawn` are the runs of the turns drawn, the one in flight among them.
 */
export function drawNext(drawn: readonly string[], { turns, rows, known, window }: Drawing): { next: string | null; settled: boolean } {
  if (!turns.length) return { next: null, settled: true }

  const order = new Map(turns.map((turn, index) => [turn.run, index]))
  const held = drawn.filter((run) => order.has(run))
  if (!held.length) return { next: turns.at(-1)!.run, settled: false }
  if (!held.every(known)) return { next: null, settled: false }

  const oldest = Math.min(...held.map((run) => order.get(run)!))
  const firstDrawnRow = rows.findIndex((row) => {
    const run = runOfRow(row)
    return run !== null && (order.get(run) ?? -1) >= oldest
  })
  const filled = firstDrawnRow >= 0 && rows.length - firstDrawnRow >= window
  const everyTurnDrawn = oldest === 0
  if (filled || everyTurnDrawn) return { next: null, settled: true }

  return { next: turns[oldest - 1]!.run, settled: false }
}

/**
 * A durable Hobkin's page can show whole: its conversation is read and the steps of the turns it draws first are there,
 * so nothing drawn is thrown away when they come (`drawNext`). At once when there is nothing to wait for: no host, a
 * Hobkin with no turn yet or one that is not there, or a read that failed, which the page says.
 */
export function pageReady({ connected, state, fresh, problem, read, settled }: PageReadiness): boolean {
  const nothingToWaitFor = !connected || state !== 'live' || fresh || problem !== null
  return nothingToWaitFor || (read && settled)
}

interface PageReadiness {
  connected: boolean
  state: PageState
  /** The Hobkin has had no turn yet (`firstMessageNext`). */
  fresh: boolean
  /** Why the conversation could not be read. */
  problem: string | null
  /** The conversation is read. */
  read: boolean
  /** The turns it draws first have their steps (`drawNext`). */
  settled: boolean
}

/**
 * The notes the user sent, by Hobkin, with each one Hobkin's receipts now say its turn read in marked so. A receipt
 * counts only under the run of the turn the note reached. A Hobkin's notes with nothing new stay the same list, and with
 * nothing new anywhere the same notes come back.
 */
export function withReceipts(
  sent: Readonly<Record<string, readonly SentNote[]>>,
  receipts: WireSnapshot['steeringReceipts'],
): Readonly<Record<string, readonly SentNote[]>> {
  const marked = (note: SentNote): SentNote => {
    if (note.noteId === undefined || note.receivedAt !== undefined) return note

    const receipt = receipts?.[note.run]?.find((each) => each.noteId === note.noteId)
    return receipt ? { ...note, receivedAt: receipt.at } : note
  }

  let changed = false
  const next: Record<string, readonly SentNote[]> = {}
  for (const [id, notes] of Object.entries(sent)) {
    const now = notes.map(marked)
    const same = now.every((note, index) => note === notes[index])
    next[id] = same ? notes : now
    if (!same) changed = true
  }
  return changed ? next : sent
}

const NONE_TAKEN_BACK: ReadonlySet<string> = new Set()

/**
 * The notes the user sent, with what Hobkin kept of those this window no longer has: sent from a page that a reload, a
 * hot update or another screen has taken away since. Each joins in the order it was sent, under its turn's run, as the
 * page would have it had it sent it now, with references to saved images. A note this window still has stays as it is, so with nothing
 * new the same notes come back. One the user took back into the box, by its id in `takenBack`, never comes back: a
 * conversation read before then still holds it.
 */
export function withKept(sent: readonly SentNote[], turns: readonly HobkinTurn[], takenBack: ReadonlySet<string> = NONE_TAKEN_BACK): readonly SentNote[] {
  const known = new Set(sent.map((note) => note.noteId))
  const kept = turns.flatMap(({ run, notes = [] }) =>
    notes
      .filter(({ noteId }) => !known.has(noteId) && !takenBack.has(noteId))
      .map(({ noteId, text, at, queue, receivedAt, images }): SentNote => ({
        text,
        at,
        run,
        started: false,
        noteId,
        ...(images ? { storedCount: images } : {}),
        ...(receivedAt === undefined ? {} : { receivedAt }),
        // An interrupting note began over at once, so it waits for nothing.
        ...(queue === 'interrupt' ? {} : { queue }),
      })),
  )
  return kept.length ? [...sent, ...kept].sort((left, right) => left.at - right.at) : sent
}

export type PageState = 'live' | 'starting' | 'ended'

/**
 * Whether the Hobkin is there. One the window just started may not be in the snapshot yet, and before the host has said
 * nothing is known. One that has been there and is gone was ended.
 */
export function pageState(hobkin: HobkinSummary | undefined, { known, started, ready }: { known: boolean; started: boolean; ready: boolean }): PageState {
  if (hobkin) return 'live'
  if (known) return 'ended'
  if (ready && !started) return 'ended'
  return 'starting'
}

/** The talk box is there until the Hobkin is ended. */
export const talkOpen = (state: PageState): boolean => state !== 'ended'

/**
 * The Hobkin has had no turn yet: it was started with no message, and the first one sent from its page starts its first
 * turn. One this window just started counts before the snapshot has it.
 */
export function firstMessageNext({ hobkin, started }: { hobkin: HobkinSummary | undefined; started: boolean }): boolean {
  return hobkin ? hobkin.turns === 0 : started
}

/** Where ending a durable Hobkin stands: not asked, asking once, or ending now. */
export type Ending = 'no' | 'asking' | 'busy'

/** What a press of End, or of Control+X, does: the first asks, one while it asks ends it, and one while it ends does nothing. */
export function pressEnd(now: Ending): 'ask' | 'end' | null {
  if (now === 'no') return 'ask'
  return now === 'asking' ? 'end' : null
}

/**
 * The wait to tell the host the user has seen, or null. Only while the page is on screen, only for a wait the host does not
 * know was seen, and once for each wait (`told` is the last one told).
 */
export function seenToSend({ hobkin, onScreen, told }: { hobkin: HobkinSummary | undefined; onScreen: boolean; told: string | null }): string | null {
  if (!onScreen || hobkin?.state !== 'waiting') return null
  const { waiting } = hobkin
  if (!waiting || waiting.seen) return null

  const wait = `${hobkin.id}@${waiting.since}`
  return wait === told ? null : wait
}
