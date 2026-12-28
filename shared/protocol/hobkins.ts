import type { ClaudeModel } from './claude-code.ts'
import type { PoolTarget } from './pool.ts'
import type { AgentContext } from './context.ts'
import { EFFORTS, type Effort, type TierId } from '../tiers/tiers.ts'

/** Persistent is an explicit local Pi chat choice, never a tier or worker effort. */
export const CHAT_EFFORTS = [...EFFORTS, 'persistent'] as const
export type ChatEffort = (typeof CHAT_EFFORTS)[number]
export const PERSISTENT_WARNING = 'A task can run for up to 24 hours and use more tokens.'

/**
 * Durable Hobkins: the Hobkins the user starts with Command+N and drives themselves. Each keeps one conversation,
 * stays listed while it waits, and is there again after a restart. Hobkin's runtime owns them and sends these shapes
 * as they are. See _specs/034-durable-hobkins.
 */

/** What a durable Hobkin runs on, chosen once when it starts. */
export type HobkinEngine =
  /** One of Hobkin's tiers: the model and thinking that tier has when each turn starts, with an optional per-conversation Pi effort override. */
  | { kind: 'tier'; tier: TierId; effort?: Effort }
  /**
   * The installed Claude Code, with nothing asked. `model` is one of its aliases, and `default` or none is the account's
   * own. `effort` is one of its levels, and `default` or none passes no level, so Claude Code uses its own.
   * `tier` records a Cmd+N tier choice, not a runtime binding.
   */
  | { kind: 'claude'; model?: ClaudeModel; effort?: HobkinClaudeEffort; tier?: TierId }
  /**
   * The installed Antigravity CLI (`agy acp`), with nothing asked (`--dangerously-skip-permissions`).
   * `model` is a model slug (`gemini-4-neon`, etc.), and `default` or none is the account's own.
   * `effort` is one of its thinking levels, and `default` or none uses the model's default.
   * `tier` records a Cmd+N tier choice, not a runtime binding.
   */
  | { kind: 'antigravity'; model?: string; effort?: HobkinAntigravityEffort; tier?: TierId }
  /** Any model Pi can reach, as `provider/id`, with one of its thinking levels; `tier: null` records an explicit Custom launch. */
  | { kind: 'pi'; model: string; effort: ChatEffort; tier?: null }

/**
 * What a durable Hobkin does beyond talking, chosen once when it starts. `autoresearch` runs pi-autoresearch's loop in
 * its approved project, on Pi (_specs/080-autoresearch). In Home, it first discusses the goal.
 */
export const HOBKIN_MODES = ['autoresearch'] as const
export type HobkinMode = (typeof HOBKIN_MODES)[number]

/** The thinking a durable Hobkin on Claude Code runs at: Claude Code's own, or one of its `--effort` levels. */
export const HOBKIN_CLAUDE_EFFORTS = ['default', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type HobkinClaudeEffort = (typeof HOBKIN_CLAUDE_EFFORTS)[number]

/** The thinking a durable Hobkin on Antigravity CLI runs at: the model's default, or one of its `thought_level` values. */
export const HOBKIN_ANTIGRAVITY_EFFORTS = ['default', 'low', 'medium', 'high', 'xhigh', 'max'] as const
export type HobkinAntigravityEffort = (typeof HOBKIN_ANTIGRAVITY_EFFORTS)[number]

/** How a finished turn ended: Hobkin's own words for a run's end. */
export type HobkinTurnEnd = 'completed' | 'failed' | 'interrupted'

export interface HobkinSummary {
  /** Eight hex characters. */
  id: string
  title: string
  /** The folder it works in. */
  cwd: string
  engine: HobkinEngine
  machine?: PoolTarget
  /** First turn using the local project session after a confirmed move from Home. */
  projectSessionTurn?: number
  subagentMachine?: PoolTarget
  /** Left out for a Hobkin the user talks to, and by a runtime from before 2026-11-28. */
  mode?: HobkinMode
  /** Set to `'dream'` when staged by Morning Recalibration so notifications stay soft. */
  origin?: 'dream'
  /** `working` while a turn runs, `waiting` between turns. An ended Hobkin is not listed. */
  state: 'working' | 'waiting'
  /** How many turns it has had, the one in flight included. None yet for one started without a first message. */
  turns: number
  /** The run of the turn in flight, or null while it waits. Its activity is `jobActivity[run]`. */
  run: string | null
  /** Changes when a message arrives inside an existing turn, even if the turn just finished. */
  lastIncoming?: string
  /** How the last finished turn ended and the start of what it said. Null before the first turn ends. */
  last: { status: HobkinTurnEnd; said: string; at: string } | null
  /** Since when it waits, and whether the user has looked. Null while it works. */
  waiting: { since: string; seen: boolean } | null
  createdAt: string
  /** On-disk size of this conversation's session file in bytes, when available. */
  sessionBytes?: number
  /** How full its context was when its last turn ended (`083-context-meter`). The turn in flight's is in the snapshot's `contexts`. None before a turn ends with one, and from a runtime from before. */
  context?: AgentContext
}

/** A structured catch-up brief for a durable Hobkin after going idle. */
export interface HobkinBrief {
  /** Identifies the settled state of the Hobkin this brief summarizes. */
  key: string
  /** Plain fallback text combining the brief (always non-empty). */
  text: string
  /** What this session is about overall, in one concise line. */
  about?: string
  /** Project or repo(s) this work belongs to, or null for general non-project chats. */
  project?: string | null
  /** Concrete summary of what has been done or found so far. */
  done?: string
  /** What is pending, waiting on the user, blocked, or interrupted — or null when nothing is pending. */
  pending?: string | null
  /** ISO timestamp when this brief was generated. */
  at: string
  /** True when served from local cache without asking the model again. */
  cached: boolean
}

/**
 * Deterministic key for a durable Hobkin's latest settled turn, or null before any turn finishes.
 * Uses the settled turn count (`turns - 1` while a newer turn is in flight) so an in-flight turn
 * never busts the cache of the preceding settled turn.
 */
export function hobkinBriefKey(hobkin: Pick<HobkinSummary, 'id' | 'turns' | 'run' | 'last'> | null | undefined): string | null {
  if (!hobkin?.last) return null
  const settledTurn = hobkin.run ? Math.max(0, hobkin.turns - 1) : hobkin.turns
  return `${hobkin.id}:${settledTurn}:${hobkin.last.status}:${hobkin.last.at}`
}

export function isLocalPiChat(hobkin: Pick<HobkinSummary, 'engine' | 'machine' | 'subagentMachine' | 'mode' | 'origin'>): boolean {
  return (hobkin.engine.kind === 'pi' || hobkin.engine.kind === 'tier') && !hobkin.machine && !hobkin.subagentMachine && !hobkin.mode && !hobkin.origin
}

/**
 * Who asked for a turn: the user, the main Hobkin, or another durable Hobkin by its id, with its name when it sent
 * (`hobkin tell`). Words from either Hobkin are an agent's, acting for the user, and the page must not show them as the user's.
 */
export type HobkinSender = { kind: 'user' } | { kind: 'main' } | { kind: 'dream' }
  | { kind: 'conference'; id: string; title: string }
  | { kind: 'hobkin'; id: string; title: string }

/** When a waiting Pi durable turn hit Google AI Ultra's third-party app allowance, Hobkin proposes handing off to Antigravity CLI. */
export interface HobkinAntigravityHandoff {
  reason: 'google-ai-ultra-allowance'
  model: string
  effort: HobkinAntigravityEffort
}

/** A message another Hobkin sent into a running turn. Never a user note or a new turn. */
export interface HobkinIncoming {
  id: string
  from: Extract<HobkinSender, { kind: 'main' | 'hobkin' }>
  text: string
  at: number
}

/** One turn: what was asked, by whom, and what the Hobkin answered. */
export interface HobkinTurn {
  /** 1 for the first turn. */
  n: number
  run: string
  asked: string
  /** Number of originals in the turn-opening message, recovered from its own saved conversation. */
  images?: number
  /** Who asked. The runtime always says; one from before messages between Hobkins leaves it out, which means the user. */
  from?: HobkinSender
  askedAt: string
  status: 'running' | HobkinTurnEnd
  /** Its answer, or null while it runs or when it ended without one. */
  reply: string | null
  /** Why it failed or was cut off, when it was. */
  error: string | null
  endedAt: string | null
  /** Requested thinking level for this turn when recorded by the runtime. */
  requestedEffort?: ChatEffort
  /** Effective thinking level observed from the runtime, or null when unconfirmed. */
  effectiveEffort?: ChatEffort | null
  /** What the user added to it while it worked, oldest first. None when they added nothing, and from a runtime from before. */
  notes?: KeptNote[]
  incoming?: readonly HobkinIncoming[]
  /** Completed replies emitted earlier in this turn before a queued note triggered another response, for turns whose steps are not saved. */
  earlierReplies?: readonly EarlierReply[]
  /** Present only on the latest waiting failed Pi turn eligible to hand off to Antigravity CLI. */
  antigravityHandoff?: HobkinAntigravityHandoff
}

/** A completed assistant reply emitted earlier in a multi-response turn, with when it appeared. */
export interface EarlierReply {
  text: string
  at: number
}

/**
 * Something the user added to a run while it worked, as Hobkin keeps it on the run (`HobkinRunner.keepNotes`): the id the
 * window sent it with, its words, when Hobkin took it, in milliseconds, how it waited for the turn and, once the turn read
 * it in, when. Hobkin counts the images that went with it and keeps none of them.
 */
export interface KeptNote {
  noteId: string
  text: string
  at: number
  queue: 'steer' | 'follow-up' | 'interrupt'
  images?: number
  receivedAt?: number
}

export interface HobkinConversation {
  hobkin: HobkinSummary
  /** Oldest first. */
  turns: HobkinTurn[]
}

export const HOBKIN_ID = /^[0-9a-f]{8}$/
/** Local Pi history is kept per workspace. Never take a filename from a command or a model reply. */
export function hobkinSessionName(id: string, firstProjectTurn?: number): string | null {
  if (!HOBKIN_ID.test(id)) return null
  if (firstProjectTurn === undefined) return `${id}.jsonl`
  return Number.isSafeInteger(firstProjectTurn) && firstProjectTurn > 0 ? `${id}-${firstProjectTurn}.jsonl` : null
}
/** The most durable Hobkins kept at once, as Hobkin's `MOST_HOBKINS` in `src/cli/hobkins.mjs` has it. */
export const MOST_HOBKINS = 48
/** The longest message a durable Hobkin takes, in characters. */
export const HOBKIN_MESSAGE_MAX = 32768
export const HOBKIN_TITLE_MAX = 120
/** The longest message one Hobkin sends another (`hobkin.tell`), in characters: a note, not a document. */
export const HOBKIN_TELL_MAX = 4096
/** The longest message an agent sends the user's iPhone, in characters (104-phone-notifications). */
export const PHONE_WORDS_MAX = 300

/** A durable Hobkin the main Hobkin can message (`hobkin.list`). */
export interface HobkinReach {
  id: string
  title: string
  state: 'working' | 'waiting'
}

/** In the window a durable Hobkin is an agent with this before its id, so the agent screen and the list address it. */
export const HOBKIN_AGENT = 'hobkin:'

export const hobkinAgentId = (id: string): string => `${HOBKIN_AGENT}${id}`

/** The durable Hobkin an agent id names, or null for any other agent. */
export function hobkinOfAgent(agentId: string | null | undefined): string | null {
  if (!agentId?.startsWith(HOBKIN_AGENT)) return null
  const id = agentId.slice(HOBKIN_AGENT.length)
  return HOBKIN_ID.test(id) ? id : null
}

const TURN_SCHEDULE = /^hobkin\.[0-9a-f]{8}$/

/** True for the run of a durable Hobkin's turn, and for nothing else: a routine the user named `hobkin.nightly` is still a routine. */
export const isHobkinTurn = (run: { scheduleId?: string }): boolean => TURN_SCHEDULE.test(run.scheduleId ?? '')
