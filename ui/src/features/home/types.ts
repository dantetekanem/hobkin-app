import type { IntegrationsState } from '#shared/integrations/wire.ts'
import type { PendingQuestion } from '#shared/protocol/question.ts'
import type { FinishedChange, WorkState } from '#shared/protocol/work.ts'
import type { RunningAgent } from '../../app/running-agents.ts'
import type { ScreenId } from '../../app/screens.ts'
import type { Mood } from '../../avatar/moods.tsx'
import type { WaitingRow } from '../actions/items.ts'
import type { OutcomeDay } from '../reports/briefing.ts'
import type { Report } from '../reports/report.ts'
import type { RoutineFacts } from '../routines/rules.ts'
import type { MarkLook } from '../integrations/marks.ts'

/**
 * Home, the main screen: a smart stack that puts the one thing that matters most right now on top, and fixed widgets
 * around it. Everything here is read from what the app already holds; `homeModel` (model.ts) turns it into what the
 * screen draws, and is pure so its rules can be tested without a window.
 */

/** Everything Home reads. The screen gathers it from the stores; tests build it by hand. */
export interface HomeInput {
  now: number
  /** Reports, newest first, and the ids the user has read. */
  reports: readonly Report[]
  read: ReadonlySet<string>
  /** Hobkin's read rollup (`snapshot.reportAttention`), for what came since the user last looked. Untrusted shape. */
  attention: unknown
  /** Explicit existing-reminder occurrences, published by the host; never inferred from reports. */
  reminders?: unknown
  /** What waits on the user, as Action Items lists it. */
  waiting: readonly WaitingRow[]
  /** The question Hobkin is asking in the conversation now. */
  question: PendingQuestion | null
  work: WorkState | null
  /** A live host: finished changes can open in Review. */
  live: boolean
  /** What each integration's window part adds (`homeContributions`). Empty with no integration. */
  contributions: readonly HomeContributed[]
  routines: readonly RoutineFacts[]
  agents: readonly RunningAgent[]
  /**
   * `snapshot.wins` from Hobkin: `{ today: { merged, decided, asked, good, soFar }, streak, days }`, each of `days`
   * `{ day: 'YYYY-MM-DD', merged, decided, asked, good, soFar }`. An older host sends `{ today: { merged, decided }, streak }`.
   * Untrusted shape.
   */
  wins: unknown
  /** The host's reading of Pi's servers. Null before it has looked, or from a host that does not read Pi. */
  integrations: IntegrationsState | null
  /** Card and row ids the user has dismissed ("seen it / not now"). They are dropped everywhere they would show. */
  dismissed: ReadonlySet<string>
  /** Proactive thoughts Hobkin surfaces in the tip strip (`snapshot.homeThoughts`). Untrusted shape: `thoughtsOf` validates it. */
  thoughts: unknown
}

/** Where a button or row goes. Reminder completion uses its separate user-only control, never a navigation target. */
export type HomeTarget =
  | { to: 'screen'; screen: ScreenId }
  | { to: 'report'; id: string }
  /** An Action Items row. One that Hobkin handles elsewhere (`row.opens`) is resolved by the model, not here. */
  | { to: 'action'; id: string }
  | { to: 'review'; change: FinishedChange }
  | { to: 'agent'; id: string }
  | { to: 'routine'; id: string }
  /** A pull request, opened in the app's own Review. */
  | { to: 'pull'; url: string }
  /** A page of an integration's service, opened in the browser. */
  | { to: 'url'; url: string }
  /** The question Hobkin is asking in the conversation. */
  | { to: 'question' }
  /** A project's own page. */
  | { to: 'project'; slug: string }
  /** A TLA+ proof run's own page. */
  | { to: 'proof'; id: string }

export interface HomeAction {
  label: string
  target: HomeTarget
}

/** The colors a mark can take. They map to the app's tokens: accent yellow, bad, warn, ok, info, and quiet grey. */
export type HomeTone = 'accent' | 'bad' | 'warn' | 'ok' | 'info' | 'quiet'

export type CardKind = 'reminder' | 'question' | 'decision' | 'review' | 'integration' | 'problem' | 'away' | 'agent' | 'upnext' | 'today'

/** A short labelled fact on a card, such as "Size: 120 lines · 4 files". */
export interface CardFact {
  label: string
  value: string
  tone: HomeTone
}

/** One card in the smart stack. */
export interface StackCard {
  /** Stable across snapshots for the same thing: `<kind>:<source id>`. */
  id: string
  kind: CardKind
  /** The eyebrow: "Decision", "Problem · rpsleague". */
  label: string
  /** Why it is on top, in a few words: "waiting 2 hours", "new 12 minutes ago". */
  reason: string
  tone: HomeTone
  /** Hobkin's face on the card. */
  mood: Mood
  title: string
  detail: string | null
  /** A report's own next step, when it gave one. */
  next: string | null
  facts: CardFact[]
  /** The answers the place it opens will offer, in their own words. Home shows them; it never picks one. */
  choices: string[]
  /** The answer Hobkin or the asker recommends, and why the user is the one to decide. */
  pick: string | null
  why: string | null
  primary: HomeAction
  secondary: HomeAction | null
  /** Only these cards offer user-only Done/Dismissed; report navigation remains a separate action. */
  reminder?: { home: string; id: string }
}

/** A row in a widget. */
export interface HomeRow {
  id: string
  title: string
  detail: string | null
  tone: HomeTone
  /** A short note on the right, such as "12 min ago" or "3 runs". */
  aside: string | null
  /** What the row opens. A row with a button shows the action's label on it. */
  action: HomeAction
  /** A running agent's own face: its hue and mood, and whether it is asking something. */
  face?: { hue: number; mood: Mood; asking: boolean }
}

export type NeedKind = 'question' | 'decision' | 'review' | 'integration' | 'connection' | 'proposal'

export interface NeedRow extends HomeRow {
  kind: NeedKind
}

export interface DayMark {
  at: number
  state: 'done' | 'failed' | 'next'
  /** The routine's name, or the report's title when no routine is known by its schedule. */
  title: string
  /** The run's report when one says it, otherwise its routine. */
  target: HomeTarget
}

/** Today from midnight to midnight: the runs that ended, now, and the runs still to come. */
export interface DayStrip {
  start: number
  end: number
  now: number
  marks: DayMark[]
}

/** An integration, or one of Pi's servers, as the Connections widget draws it. */
export interface ConnectionTile {
  key: string
  name: string
  /** "Connected", "Sign in", "Failed", "Off", "Connecting". */
  status: string
  tone: HomeTone
  /** What went wrong, or who an integration is signed in as. */
  note: string | null
  mark: MarkLook
  target: HomeTarget
}

/** A short, friendly hint that teaches the app. Several rotate through the strip at the top; the user can dismiss any. */
export interface Tip {
  id: string
  text: string
  /** A real keyboard shortcut the tip is about, shown as a key chip. Only bindings that exist today (see `key-list.ts`). */
  kbd?: string
}

/**
 * A short proactive idea Hobkin has, surfaced among the tips so the strip reads as Hobkin thinking, not a canned hint.
 * Hobkin authors these; the client only renders them. Arrives in the host snapshot (`homeThoughts`), so the shape is
 * untrusted and `thoughtsOf` validates it at the boundary.
 */
export interface Thought {
  id: string
  text: string
  /** When Hobkin had the thought, ISO 8601. Optional; carried for a future "just now" treatment. */
  at?: string
}

/** One thing in the top strip: a built-in tip or a Hobkin thought. `id` is its dismissal key (`tip:…` / `thought:…`). */
export type StripItem =
  | { kind: 'tip'; id: string; text: string; kbd?: string }
  | { kind: 'thought'; id: string; text: string }

/** One project in YOLO mode: ready, or the first thing it still needs. */
export interface YoloRow {
  slug: string
  name: string
  ready: boolean
  note: string
}

/** YOLO mode as Hobkin reports it (049-yolo-mode), in the words Home shows. */
export interface HomeYolo {
  on: boolean
  /** The lowest general rate a change may have to merge by itself. */
  rate: number
  /** How many of the enabled projects are ready. */
  ready: number
  /** "3 of 5 projects ready". */
  summary: string
  /** What the switch means as it stands. */
  says: string
  projects: YoloRow[]
}

/**
 * What an integration's window part adds to Home (`WindowPart.home`), read from its own state. Home draws it as its
 * own: the rows among what needs the user, their cards on the stack, the integration's tile among the connections.
 */
export interface HomeContribution {
  /** Waiting on the user: a row among Needs, and the card it has on the stack. Both carry the same id. */
  needs?: readonly { row: HomeRow; card: HomeCardFields }[]
  /** Cards for the stack of things that went wrong, which are not among Needs. */
  cards?: readonly HomeCardFields[]
  /** Its tile among the connections, first. Without one, it has none. The part's own mark is drawn on it. */
  tile?: Omit<ConnectionTile, 'mark'>
  /** The host has said something about it, so the Connections widget has something to show. */
  known?: boolean
  /** How many of its things need the user, which lift the Connections widget. */
  lift?: number
  /** Its lists are cut short, so the count of what needs the user is a least. */
  more?: boolean
}

/** A contribution with its tile drawn in the part's mark. */
export type HomeContributed = Omit<HomeContribution, 'tile'> & { tile?: ConnectionTile }

/** A stack card as an integration gives it: what it says, and where it goes. Home gives it its face. */
export type HomeCardFields = Omit<StackCard, 'kind' | 'mood' | 'next' | 'facts' | 'choices' | 'pick' | 'why' | 'secondary'> & Partial<Pick<StackCard, 'next' | 'facts' | 'choices' | 'pick' | 'why' | 'secondary'>>

export interface HomeModel {
  /** The live strip items (tips and Hobkin thoughts), dismissed ones removed. The top strip rotates through them. */
  strip: StripItem[]
  header: {
    /** "5 things need you", or "Nothing needs you". */
    title: string
    /** What came since the user last looked, in one sentence. Null when there is nothing to say. */
    line: string | null
    chips: { tone: HomeTone; label: string; target: HomeTarget }[]
    /** Hobkin's face in the header. */
    mood: Mood
  }
  /** Most relevant first. */
  stack: StackCard[]
  needs: { rows: NeedRow[]; more: number }
  running: {
    rows: HomeRow[]
    more: number
    /** Why work mode is not starting anything, in plain words. */
    held: string | null
    /** "2 of 4 slots · 3 queued". Null without work mode. */
    slots: string | null
    /** What work mode starts next, so an idle widget still says what is coming. */
    queue: HomeRow[]
  }
  upcoming: {
    rows: HomeRow[]
    day: DayStrip
    /** "9 runs · 2 failed" for today. */
    summary: string
  }
  problems: { rows: HomeRow[]; more: number }
  projects: { rows: HomeRow[] }
  connections: {
    /** False until the host has said anything about an integration or Pi's servers. */
    known: boolean
    /** How many things an integration says need the user among its connection, which lift the widget. */
    lift: number
    tiles: ConnectionTile[]
    /** "3 connected · 1 needs sign-in". */
    summary: string | null
  }
  week: {
    /** Each day's runs, and whether it was a good day. */
    days: (OutcomeDay & { good: boolean })[]
    completed: number
    unfinished: number
    wins: {
      /** Changes merged today. */
      merged: number
      /** Today is a good day: work merged. Until then it is still so far. */
      good: boolean
      /** Good days in a row. Null from an older host, whose streak counted answered decisions. */
      streak: number | null
      /** The week's good days. Null from an older host, which does not say which days were good. */
      goodDays: number | null
    } | null
  }
  /** Null before Hobkin has said how YOLO mode stands: an older host, or none. */
  yolo: HomeYolo | null
}
