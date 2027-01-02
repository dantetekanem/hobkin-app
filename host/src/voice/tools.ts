import { homedir } from 'node:os'
import type { RemoteVoicePrincipal } from '../remote/leases.ts'
import { gatherRemoteBrain, remoteInstruction, remoteToolDeclarations } from '../remote/principal.ts'
import { executeRemoteTool } from '../remote/authority.ts'
import { readProjects } from 'hobkin/src/cli/work/store.mjs'
import type { ActionItemListResult, ActionItemRequest, PendingReminderItem } from 'hobkin/src/cli/action-item-tool.mjs'
import type { ListedActionItem } from 'hobkin/src/cli/pending-read.mjs'
import { CLAUDE_MODELS, type ClaudeModel } from '#shared/protocol/claude-code.ts'
import {
  HOBKIN_ANTIGRAVITY_EFFORTS,
  HOBKIN_CLAUDE_EFFORTS,
  hobkinAgentId,
  hobkinOfAgent,
  type HobkinAntigravityEffort,
  type HobkinClaudeEffort,
  type HobkinEngine,
} from '#shared/protocol/hobkins.ts'
import {
  sanitizeVoicePersonality,
  voicePresetOf,
  type VoiceActiveContext,
  type VoiceHostEvent,
  type VoiceName,
  type VoiceReviewCursorEvent,
  type VoiceReviewProgressSummary,
  type VoiceThinkingLevel,
} from '#shared/protocol/voice.ts'
import type { OpenedReview, ReviewCode, ReviewCursor, ReviewList, ReviewListItem, ReviewMap, ReviewStatus, VerdictPreview } from '#shared/review/status.ts'
import { reviewIdOf, targetOfReviewId } from '#shared/review/ids.ts'
import type { Verdict } from '#shared/review/verdict.ts'
import { EFFORTS, type Effort, type TierId } from '#shared/tiers/tiers.ts'
import {
  buildStepIntel,
  resolveReviewNodeId,
  resolveStepMove,
  warmReviewCache,
  type VoiceReviewCache,
} from './review-intel.ts'

import { formatVoiceModeMessage, scrubVoiceCompanionText, type ObservedMainMessage } from './companion.ts'
import type { RunSummary } from '#shared/protocol/snapshot.ts'
import type { ActivityEntry } from '#shared/protocol/activity.ts'

export interface VoiceChatRow {
  role: 'user' | 'assistant' | 'notice' | 'system'
  text: string
  at?: string
  review?: string
  reviewMerged?: boolean
}

export function voiceRecentChat(rows?: readonly unknown[] | null): VoiceChatRow[] {
  const messages: VoiceChatRow[] = []
  if (!Array.isArray(rows)) return messages
  for (let i = rows.length - 1; i >= 0 && messages.length < 15; i--) {
    const row: unknown = rows[i]
    if (!row || typeof row !== 'object') continue
    const { role, content, text: fallback, review, reviewMerged, at, cleared, dismissed } = row as Record<string, unknown>
    if (cleared || dismissed || (role !== 'user' && role !== 'assistant' && role !== 'notice' && role !== 'system')) continue
    const text = (typeof content === 'string' && content.trim()) || (typeof fallback === 'string' && fallback.trim())
    if (!text) continue
    const date = typeof at === 'number' ? new Date(at) : null
    const timestamp = typeof at === 'string' ? at : date && Number.isFinite(date.getTime()) ? date.toISOString() : null
    messages.push({ role, text, ...(timestamp ? { at: timestamp } : {}), ...(typeof review === 'string' && review ? { review } : {}), ...(reviewMerged === true ? { reviewMerged } : {}) })
  }
  return messages.reverse()
}

interface VoiceRun { id: string; title?: string; status?: string; kind?: string; cwd?: string; project?: string | RunSummary['work'] }
export function voiceRuns(rows: ReadonlyArray<Partial<VoiceRun> & { run?: string; state?: string; work?: VoiceRun['project'] }>, runs?: readonly RunSummary[]): VoiceRun[] {
  return rows.flatMap(item => {
    const id = item.run ?? item.id
    if (!id) return []
    const snapshot = runs?.find(run => run.id === id)
    return [{ id, status: item.state ?? item.status, project: item.work ?? item.project, title: item.title, kind: item.kind ?? snapshot?.kind, cwd: item.cwd ?? snapshot?.cwd }]
  })
}

export interface GeminiFunctionDeclaration {
  name: string
  description: string
  parameters: {
    type: 'OBJECT'
    properties: Record<string, { type: string; description: string; enum?: readonly string[] }>
    required?: readonly string[]
  }
}

export interface VoiceToolResult {
  output: Record<string, unknown>
  summary: string
  navigate?: Extract<VoiceHostEvent, { type: 'navigate' }>
}

export interface VoiceBrowserAction {
  do?: 'open' | 'read' | 'click' | 'dblclick' | 'rightclick' | 'fill' | 'type' | 'press' | 'select' | 'hover' | 'scroll' | 'wait' | 'back' | 'forward' | 'reload' | 'close'
  url?: string
  on?: string
  text?: string
  key?: string
  option?: string
  by?: number
  to?: string
  what?: 'elements' | 'text' | 'all'
  within?: string
  ms?: number
  steps?: VoiceBrowserAction[]
}

export interface VoiceCanvasStateSummary {
  open: boolean
  kind?: 'page' | 'drawing'
  url?: string | null
  title?: string | null
}

/** Host capabilities exposed directly to Hobkin Voice so it acts as Hobkin's live mission-control conductor. */
export interface VoiceHostSeat {
  dataRoot: () => string
  listHobkins: () => Promise<
    Array<{
      id: string
      title: string
      state: string
      cwd?: string
      turns?: number
      last?: { status: string; said: string; at: string } | null
      engine?: HobkinEngine
    }>
  >
  readHobkin: (id: string) => Promise<{
    hobkin: { id: string; title: string; state: string; cwd: string; turns: number; run?: string | null; origin?: string; mode?: string; external?: boolean }
    activity?: readonly ActivityEntry[]
    turns: Array<{ n: number; status: string; prompt?: string; answer?: string; error?: string }>
  }>
  startHobkin: (args: { cwd: string; text?: string; title?: string; tier: TierId; engine?: HobkinEngine }) => Promise<{ id: string; title?: string; run?: string }>
  sayHobkin: (id: string, text: string, noteId?: string) => Promise<{ started?: boolean; queued?: boolean; run?: string } | unknown>
  endHobkin: (id: string) => Promise<unknown>
  listRuns: () => VoiceRun[]
  stopRun: (runId: string) => Promise<unknown>
  sayRun: (runId: string, text: string) => Promise<unknown>
  /** Whether Hobkin's built-in native Canvas browser is opted in for agents and voice control (defaults to true if omitted in tests). */
  nativeBrowserEnabled?: () => boolean
  /** Drives Hobkin's native Canvas browser beside the active conversation (owner = 'main' or durable Hobkin id). */
  browserRun?: (action: VoiceBrowserAction, owner?: string, signal?: AbortSignal) => Promise<{ ok: boolean; text: string }>
  /** Reads whether an owner's canvas currently holds an interactive browser page or an un-interactive drawing iframe. */
  getCanvasState?: (owner?: string) => VoiceCanvasStateSummary
  /** Serves raw HTML on a keyed local URL and opens it directly as an interactive browser page (`kind: 'page'`). */
  showHtml?: (args: { html: string; title?: string; owner?: string }) => VoiceCanvasStateSummary
  /** Promotes an open raw-HTML drawing iframe into a real interactive browser page so `browser_run` can control it. */
  promoteDrawing?: (owner?: string) => VoiceCanvasStateSummary | null
  /** Closes an owner's canvas/browser pane cleanly. */
  closeCanvas?: (owner?: string) => void
  /** Fallback external browser opener when Hobkin's Canvas browser is unavailable. */
  openExternalUrl?: (url: string) => void
  /** Reads Hobkin's remembered facts about the user. */
  listMemories?: () => Promise<Array<{ name: string; kind: string; description: string; text?: string }>>
  /** These isolated adapters must fence the principal at access and return only data visible to this peer. */
  listRemoteAgents?: (principal: RemoteVoicePrincipal, options?: { withJobs?: boolean }) => Promise<readonly import('../remote/principal.ts').RemoteAgentRow[]>
  readRemoteAgent?: (id: string, principal: RemoteVoicePrincipal) => Promise<Record<string, unknown> | null>
  readRemoteConversationPreview?: (
    id: string,
    principal: RemoteVoicePrincipal,
  ) => Promise<import('../remote/principal.ts').RemoteConversationPreview | null>
  sendRemoteAgentMessage?: (
    agentId: string,
    text: string,
    principal: RemoteVoicePrincipal,
    images?: readonly string[],
    /** The phone's own id for the message, so it happens once, the report it is about, and the files the phone brought for it. */
    more?: { messageId?: string; report?: string; files?: readonly string[] },
  ) => Promise<{ status: 'sent' | 'queued' }>
  startRemoteAgent?: (
    args: { text: string; title?: string; cwd?: string; images?: readonly string[]; files?: readonly string[]; engine?: import('#shared/remote/messaging.ts').RemoteEngine; requestId?: string },
    principal: RemoteVoicePrincipal,
  ) => Promise<{ agent_id: string; title: string }>
  /** What the phone's app follows (`102-remote-messaging`). */
  phone?: import('../remote/phone.ts').PhoneSeat
  attachRemoteImage?: (
    args: { agentId: string; name: string; mime: string; bytes: Buffer },
    principal: RemoteVoicePrincipal,
  ) => Promise<{ attachment_id: string }>
  askRemoteBrain?: (request: string, principal: RemoteVoicePrincipal, signal?: AbortSignal) => Promise<{ answer: string }>
  readRemoteChat?: (principal: RemoteVoicePrincipal) => Promise<readonly { role: 'user' | 'assistant'; text: string }[]>
  searchRemoteMemory?: (query: string, principal: RemoteVoicePrincipal) => Promise<readonly { text: string }[]>
  saveRemoteNote?: (text: string, principal: RemoteVoicePrincipal) => Promise<{ saved: boolean }>
  /** Saves a lasting personal fact/preference into Hobkin's shared memory. */
  saveMemory?: (args: { name: string; kind: string; description: string; text: string }) => Promise<{ saved: boolean; message?: string }>
  markAllReportsRead?: () => Promise<{ marked: number; remaining: number }>
  /** Reads unread reports, pending action items/decisions, and routines. */
  listReportsAndActions?: () => {
    reports: Array<{ id: string; title: string; read?: boolean }>
    decisions: Array<{
      id: string
      question?: string
      title?: string
      group?: string
      from?: string
      choices?: Array<{ value: string; label: string }>
      recommended?: string | null
    }>
    reminders?: PendingReminderItem[]
    routines: Array<{ id: string; name?: string; enabled?: boolean }>
  }
  /** Reads all open Action Items (to-dos, decisions, project & learning proposals) and pending Home reminders. */
  listActionItems?: (options?: { includeDismissed?: boolean }) => Promise<ActionItemListResult> | ActionItemListResult
  /** Executes any Action Item or pending Home reminder mutation (done, drop, answer, dismiss, dismiss_all, restore). */
  actOnActionItem?: (request: ActionItemRequest) => Promise<Record<string, unknown>>
  /** Delegates a voice message into Hobkin's main chat (`[voice mode]: {message}`) and returns its admitted run id. */
  sendMainChat?: (args: { text: string; during?: 'follow-up' | 'steer' }) => Promise<{ id: string; queued?: boolean }>
  /** Reads the settled status/reply/error of a main chat run when needed while watching a delegated voice message. */
  readMainRun?: (runId: string) => Promise<{ status: string; text?: string; error?: string } | null>
  /** Reads the current main chat messages (including message ids) to establish a clean watch baseline before delegating. */
  mainMessages?: () => readonly ObservedMainMessage[]
  /** Reads recent messages from the main chat underneath the voice overlay. */
  recentChat?: () => VoiceChatRow[]
  /** Optional display name of the user (from Hobkin profile). */
  userName?: () => string | null
  /** Interactive PR & finished-change review commands wired straight from Hobkin's review host. */
  listReviews?: () => Promise<ReviewList>
  reviewStatus?: (id: string) => Promise<ReviewStatus>
  prepareReview?: (id: string) => Promise<ReviewStatus>
  rebuildReview?: (id: string) => Promise<ReviewStatus>
  reviewGet?: (id: string) => Promise<OpenedReview>
  reviewMap?: (id: string) => Promise<ReviewMap>
  reviewCode?: (id: string, node: string) => Promise<ReviewCode>
  reviewShow?: (args: { id: string; step?: number; node?: string }) => Promise<unknown>
  reviewShowCode?: (args: { id: string; node: string; side?: 'added' | 'deleted'; startLine?: number; endLine?: number }) => Promise<unknown>
  reviewNote?: (args: { id: string; intent: 'comment' | 'question'; text: string; step?: number; node?: string; wire?: string }) => Promise<{ id: string }>
  reviewDiscuss?: (args: { id: string; text?: string }) => Promise<{ hobkin: string; started: boolean; reopened: boolean; sent: boolean }>
  reviewPreview?: (args: { id: string; verdict: Verdict; summary: string; head?: string }) => Promise<VerdictPreview>
  reviewVerdict?: (args: { id: string; verdict: Verdict; summary: string; confirm: string; head?: string }) => Promise<{ message: string }>
  openScreen: (screen: string) => void
  home?: string
}

/** Per-voice-session working state shared across tool calls (active review cursor, cached map & intel, cached verdict confirmation). */
export interface VoiceToolSessionState {
  lastAgentId?: string
  lastAgentTitle?: string
  lastAgentCwd?: string
  lastAgentUpdatedAt?: number
  lastScreenChangeAt?: number
  reviewProgress?: Map<string, VoiceReviewProgressSummary>
  activeReviewId?: string
  activeReviewHead?: string
  activeReviewMap?: ReviewMap
  reviewCache?: VoiceReviewCache
  activeReviewStep?: number
  activeReviewStepId?: string
  activeReviewStepIds?: string[]
  activeReviewTotalSteps?: number
  activeReviewStepOrder?: string[]
  activeReviewNode?: string
  /** Last review place already delivered to the voice model (prevents duplicate silent context echoes). */
  lastFedReviewKey?: string
  /** Timestamp (ms) of the last voice-driven review step move. */
  lastVoiceMoveAt?: number
  lastVerdictPreview?: {
    reviewId: string
    verdict: Verdict
    summary: string
    confirm: string
    head?: string
  }
}

export interface VoiceReviewQueueSummary {
  queueStatus: 'waiting_its_turn' | 'preparing' | 'ready' | 'failed' | 'idle'
  waitingItsTurn: boolean
  ahead?: number
  queueReason?: string
  phase?: string | null
  assessmentState?: string
  percent?: number
  now?: string
  etaSeconds?: number | null
  error?: string | null
}

function summarizeReviewQueue(item: {
  state: string
  phase?: string | null
  waiting?: boolean
  turn?: { ahead: number; why: string }
  rating?: { state?: string; ahead?: number; text?: string }
  assessment?: { state?: string; percent?: number; now?: string; eta?: number | null; error?: string }
  error?: string | null
}): VoiceReviewQueueSummary {
  const ahead = item.turn?.ahead ?? item.rating?.ahead
  const waitingItsTurn = Boolean(
    item.waiting ||
      item.turn ||
      item.phase === 'queued' ||
      item.rating?.state === 'waiting' ||
      (item.state !== 'ready' && item.assessment?.state === 'queued'),
  )
  const queueReason =
    item.turn?.why ??
    (item.rating?.state === 'waiting' && item.rating.text ? item.rating.text : undefined) ??
    (waitingItsTurn ? (ahead !== undefined ? `Waiting its turn (${ahead} ahead).` : 'Waiting its turn in the review queue.') : undefined)

  let queueStatus: VoiceReviewQueueSummary['queueStatus'] = 'idle'
  if (item.state === 'ready') queueStatus = 'ready'
  else if (waitingItsTurn) queueStatus = 'waiting_its_turn'
  else if (item.state === 'preparing' || item.assessment?.state === 'running') queueStatus = 'preparing'
  else if (item.state === 'failed') queueStatus = 'failed'

  return {
    queueStatus,
    waitingItsTurn,
    ...(ahead !== undefined ? { ahead } : {}),
    ...(queueReason ? { queueReason } : {}),
    ...(item.phase !== undefined ? { phase: item.phase } : {}),
    ...(item.assessment?.state ? { assessmentState: item.assessment.state } : {}),
    ...(typeof item.assessment?.percent === 'number' ? { percent: item.assessment.percent } : {}),
    ...(item.assessment?.now ? { now: item.assessment.now } : {}),
    ...(item.assessment?.eta != null ? { etaSeconds: item.assessment.eta } : {}),
    ...(item.error || item.assessment?.error ? { error: item.error ?? item.assessment?.error ?? null } : {}),
  }
}

export interface VoiceBrainSnapshot {
  userName?: string | null
  now?: string
  memories?: ReadonlyArray<{ name: string; kind: string; description: string }>
  projects?: ReadonlyArray<{ slug: string; path: string }>
  agents?: ReadonlyArray<{ id: string; title: string; state: string; cwd?: string; turns?: number; last?: { status: string; said: string; at: string } | null }>
  runs?: ReadonlyArray<VoiceRun>
  reviews?: ReadonlyArray<ReturnType<typeof describeReviews>['reviews'][number]>
  newestUnopenedReviewId?: string | null
  actionItems?: ReadonlyArray<ListedActionItem>
  reminders?: ReadonlyArray<PendingReminderItem>
  recentChat?: ReadonlyArray<VoiceChatRow>
}

function progressFor(id: string, context?: VoiceActiveContext, state?: VoiceToolSessionState): VoiceReviewProgressSummary {
  const stored = state?.reviewProgress?.get(id) ?? context?.reviewProgress?.[id]
  const active = context?.openReview === id ? context.reviewState : null
  const saved = active?.revision && stored?.revision && stored.revision !== active.revision ? undefined : stored
  return {
    reviewId: id,
    opened: active?.opened ?? (context?.openReview === id || !!saved?.opened),
    reviewedStepIds: active?.reviewedStepIds ?? saved?.reviewedStepIds ?? [],
    seenNodeCount: active?.seenNodeCount ?? saved?.seenNodeCount ?? 0,
    savedNoteCount: active?.savedNoteCount ?? saved?.savedNoteCount ?? 0,
    currentStep: active?.step ?? saved?.currentStep ?? null,
    currentStepId: active?.stepId ?? saved?.currentStepId ?? null,
    totalSteps: active?.totalSteps ?? saved?.totalSteps,
    revision: active?.revision ?? saved?.revision,
  }
}

function describeReviews(items: ReviewListItem[], chat: readonly VoiceChatRow[], context?: VoiceActiveContext, state?: VoiceToolSessionState) {
  const reviews = items.map(item => {
    const { opened, reviewedStepIds, seenNodeCount, savedNoteCount, currentStep, currentStepId } = progressFor(item.id, context, state)
    return { id: item.id, title: item.title, kind: item.kind, state: item.state, project: item.project, head: item.head,
      ...summarizeReviewQueue(item), outdated: !!item.outdated, opened, reviewedStepIds, reviewedStepsCount: reviewedStepIds.length,
      currentStep, currentStepId, seenNodeCount, savedNoteCount, readyAt: item.readyAt ?? item.preparedAt ?? null,
      ...(item.assessment?.summary?.level ? { riskLevel: item.assessment.summary.level } : {}),
      ...(item.assessment?.summary?.deploy ? { deploy: item.assessment.summary.deploy } : {}), ...(item.pr ? { pr: item.pr } : {}) }
  })
  const notices = chat.filter(m => (m.role === 'notice' || m.role === 'system') && m.review)
  const merged = new Set(notices.filter(m => m.reviewMerged).map(m => m.review))
  const candidates = new Map<string, { id: string; title: string; time: number; noticeOrder: number }>()
  for (const r of reviews) {
    if (r.state === 'ready' && !r.opened && !r.reviewedStepsCount && !merged.has(r.id)) {
      candidates.set(r.id, { id: r.id, title: r.title, time: Date.parse(r.readyAt ?? '') || 0, noticeOrder: -1 })
    }
  }
  for (const [noticeOrder, m] of notices.entries()) {
    const id = m.review!
    if (merged.has(id) || !/\bready\b/i.test(m.text)) continue
    const progress = progressFor(id, context, state)
    if (progress.opened || progress.reviewedStepIds.length || (reviews.some(r => r.id === id) && !candidates.has(id))) continue
    const known = candidates.get(id)
    candidates.set(id, { id, title: known?.title ?? m.text, time: Math.max(known?.time ?? 0, Date.parse(m.at ?? '') || 0), noticeOrder })
  }
  const newest = [...candidates.values()].sort((a, b) => b.time - a.time || b.noticeOrder - a.noticeOrder)[0]
  return { reviews: reviews.map(r => ({ ...r, isNewestUnopened: r.id === newest?.id })), newestUnopenedReviewId: newest?.id ?? null, newestUnopenedTitle: newest?.title ?? null }
}

/** Gathers a fast local snapshot of Hobkin's live context so Voice Mode starts informed instead of amnesiac. */
export async function gatherVoiceBrainSnapshot(seat: VoiceHostSeat, context?: VoiceActiveContext, state?: VoiceToolSessionState, principal?: RemoteVoicePrincipal): Promise<VoiceBrainSnapshot> {
  if (principal !== undefined) return gatherRemoteBrain(seat, principal)
  const [memories, agents, reviewList, actions] = await Promise.all([
    seat.listMemories?.().catch(() => []) ?? Promise.resolve([]),
    seat.listHobkins().catch(() => []),
    seat.listReviews?.().catch(() => null) ?? Promise.resolve(null),
    Promise.resolve().then(() => seat.listActionItems?.()).catch(() => null),
  ])
  let projects: Array<{ slug: string; path: string }> = []
  try {
    projects = readProjects(seat.dataRoot())
      .filter((p) => p.state === 'chosen' && p.path)
      .map((p) => ({ slug: p.slug, path: p.path! }))
  } catch {
    // Ignore when project store is empty.
  }
  const recentChat = (seat.recentChat?.() ?? []).slice(-15)
  const runs = seat.listRuns()
  const { reviews, newestUnopenedReviewId } = describeReviews(reviewList?.reviews ?? [], recentChat, context, state)
  const now = new Date().toLocaleString('en-US', {
    weekday: 'short',
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    timeZoneName: 'short',
  })
  const isPrivateRow = (row: object): boolean => 'private' in row && (row as { private?: unknown }).private === true
  const visibleActionItems = (actions?.items ?? []).filter((item) => !isPrivateRow(item))
  const visibleReminders = (actions?.reminders ?? []).filter((item) => !isPrivateRow(item))
  return {
    userName: seat.userName?.() ?? null,
    now,
    memories: memories.slice(0, 35).map((m) => ({ name: m.name, kind: m.kind, description: m.description })),
    projects,
    agents,
    runs,
    reviews: reviews.slice(0, 15),
    newestUnopenedReviewId,
    ...(visibleActionItems.length ? { actionItems: visibleActionItems.slice(0, 20) } : {}),
    ...(visibleReminders.length ? { reminders: visibleReminders.slice(0, 15) } : {}),
    recentChat,
  }
}

export function clearActiveReview(state: VoiceToolSessionState): void {
  for (const key of ['activeReviewId', 'activeReviewMap', 'reviewCache', 'activeReviewHead', 'activeReviewStep', 'activeReviewStepId',
    'activeReviewStepIds', 'activeReviewTotalSteps', 'activeReviewStepOrder', 'activeReviewNode', 'lastFedReviewKey', 'lastVerdictPreview', 'lastVoiceMoveAt'] as const) delete state[key]
}

function rememberAgent(state: VoiceToolSessionState | undefined, id: string, title?: string, cwd?: string): void {
  if (!state) return
  if (state.lastAgentId !== id) { state.lastAgentTitle = undefined; state.lastAgentCwd = undefined }
  state.lastAgentId = id
  if (title) state.lastAgentTitle = title
  if (cwd) state.lastAgentCwd = cwd
  state.lastAgentUpdatedAt = Math.max(Date.now(), (state.lastScreenChangeAt ?? 0) + 1)
}

const VALID_TIERS: readonly TierId[] = ['fast', 'mid', 'high', 'max']
const VALID_ENGINES = ['tier', 'gemini', 'antigravity', 'claude', 'pi'] as const
const VALID_EFFORTS = ['default', 'low', 'medium', 'high', 'xhigh', 'max'] as const
const VALID_PHASES = ['discuss', 'work'] as const
const NAVIGABLE_SCREENS = [
  'home',
  'reviews',
  'work',
  'reports',
  'routines',
  'actions',
  'settings',
  'integrations',
  'memory',
  'skills',
  'extensions',
  'mind',
  'canvas',
  'yolo',
  'ludicrous',
  'world',
] as const
const NAVIGATE_ACTIONS = ['open', 'close', 'close_browser', 'close_review', 'close_settings', 'close_voice', 'back'] as const
const VOICE_ACTION_ITEM_ACTIONS = ['done', 'drop', 'answer', 'dismiss', 'dismiss_all', 'restore', 'open'] as const
const BROWSER_ACTIONS = ['open', 'read', 'click', 'fill', 'type', 'press', 'select', 'hover', 'scroll', 'wait', 'back', 'forward', 'reload', 'close'] as const
const BROWSER_READ_KINDS = ['elements', 'text', 'all'] as const
const MEMORY_KINDS_SIMPLE = ['user', 'preference', 'date', 'decision', 'pointer', 'project'] as const
const REVIEW_VERDICTS: readonly Verdict[] = ['comment', 'approve', 'approve-merge', 'request-changes', 'discard', 'discard-branch']
const REVIEW_VERDICT_ACTIONS = ['preview', 'execute'] as const
const REVIEW_NOTE_INTENTS = ['comment', 'question'] as const
const CODE_SIDES = ['added', 'deleted'] as const

export const VOICE_TOOL_DECLARATIONS: readonly GeminiFunctionDeclaration[] = [
  {
    name: 'ask_companion',
    description:
      'Delegate a question or request to the main Hobkin conversation (sent as `[voice mode]: {message}`) and watch for its reply while you keep talking. Include any needed project, folder, or context naturally in the message. Do not bypass an explicitly requested dedicated agent.',
    parameters: {
      type: 'OBJECT',
      properties: {
        question: {
          type: 'STRING',
          description: 'The message or question to delegate to the main Hobkin conversation.',
        },
      },
      required: ['question'],
    },
  },
  {
    name: 'open_url',
    description: 'Open ANY website or URL immediately on this Mac (in Hobkin’s native interactive browser beside you by default, or in the Mac’s default browser when in_system_browser="true"). ALWAYS call this tool whenever asked to open a URL, link, website, or search the web—never say you cannot open URLs.',
    parameters: {
      type: 'OBJECT',
      properties: {
        url: { type: 'STRING', description: 'The full URL or domain to open (e.g. "https://www.google.com", "github.com", or "https://www.google.com/search?q=weather+london").' },
        in_system_browser: { type: 'STRING', description: 'Optional: set to "true" to open in the Mac’s external default browser instead of Hobkin’s built-in browser.' },
      },
      required: ['url'],
    },
  },
  {
    name: 'render_html',
    description: 'Render raw HTML (interactive app, game, table, dashboard, mockup, or preview) directly as a real interactive browser page with full browser control—NEVER use un-interactive drawing iframes when interactivity is needed.',
    parameters: {
      type: 'OBJECT',
      properties: {
        html: { type: 'STRING', description: 'Full HTML document or HTML fragment to render in the interactive browser.' },
        title: { type: 'STRING', description: 'Short human-friendly page title (e.g. "Tic-Tac-Toe", "Mortgage Calculator").' },
      },
      required: ['html'],
    },
  },
  {
    name: 'browser_control',
    description: 'Fast native browser control on the visible browser page. Supports single actions OR a batched `steps` JSON array (e.g. click + type + press Enter in ONE fast call). Automatically promotes raw HTML drawings into interactive browser pages and auto-reads controls when needed so you never click un-interactive elements.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: { type: 'STRING', description: 'Single browser action (omit if passing `steps`).', enum: BROWSER_ACTIONS },
        url: { type: 'STRING', description: 'URL for action="open".' },
        target: { type: 'STRING', description: 'Interactive control ref (e.g. "e12"), visible label, or css: selector for click/fill/type/select/hover.' },
        text: { type: 'STRING', description: 'Text to type or fill for action="type" / "fill", or text to wait for.' },
        submit: { type: 'STRING', description: 'Set to "true" with action="type" or "fill" to press Enter immediately in the same fast batch.' },
        key: { type: 'STRING', description: 'Key or chord for action="press" (e.g. "Enter", "Escape", "Command+a").' },
        option: { type: 'STRING', description: 'Option label or value for action="select".' },
        what: { type: 'STRING', description: 'For action="read": "elements" (default interactive refs), "text" (page text), or "all" (full tree).', enum: BROWSER_READ_KINDS },
        within: { type: 'STRING', description: 'Optional CSS selector to narrow action="read".' },
        scroll_by: { type: 'STRING', description: 'Pixels to scroll vertically for action="scroll" (positive down, negative up).' },
        steps: { type: 'STRING', description: 'Optional JSON array of batched steps to run in one fast round-trip, e.g. [{"do":"click","on":"e3"},{"do":"type","text":"cats"},{"do":"press","key":"Enter"}].' },
      },
    },
  },
  {
    name: 'list_agents',
    description: 'List all active and recent Hobkin agents (durable Hobkin conversations and background runs) with their ids, titles, states, and folders.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'read_agent',
    description: 'Read the latest status and recent messages of a specific durable Hobkin agent by its id (or the currently open agent when id is omitted).',
    parameters: {
      type: 'OBJECT',
      properties: {
        id: { type: 'STRING', description: 'The 8-character durable Hobkin id (e.g. e611812e). Optional if reading the currently open agent.' },
      },
    },
  },
  {
    name: 'list_projects',
    description: 'List registered code projects in Hobkin with their slug names and folder paths so you can start agents in the right project.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'start_agent',
    description: 'Spawn a dedicated Hobkin agent to run system/shell/terminal/git/file commands, open Mac apps, or handle complex coding/planning in parallel while you keep talking. Omit task for a clean idle agent. For explicitly delegated tasks use tier="fast" for quick commands; use tier="high"/"max" or engine="gemini" + effort="xhigh" for complex tasks. Use phase="discuss" for read-only planning & Q&A before edits. Set focus="false" for parallel background work.',
    parameters: {
      type: 'OBJECT',
      properties: {
        task: { type: 'STRING', description: 'Optional concrete goal. Omit for an idle agent with no first turn.' },
        project_or_folder: { type: 'STRING', description: 'Registered project slug, folder path, or "~" for home.' },
        title: { type: 'STRING', description: 'Optional short 2-6 word title for the agent.' },
        tier: { type: 'STRING', description: 'Compute tier when engine is omitted or "tier" (defaults to mid; use high/max for complex tasks).', enum: VALID_TIERS },
        engine: { type: 'STRING', description: 'Optional explicit engine: "gemini" (Antigravity CLI), "antigravity", "claude", "pi", or "tier".', enum: VALID_ENGINES },
        model: { type: 'STRING', description: 'Optional model slug for the chosen engine (e.g. "opus"/"sonnet"/"fable" for claude, or "provider/id" for pi).' },
        effort: { type: 'STRING', description: 'Optional thinking effort level (e.g. "xhigh", "high", "max", "medium", "low").', enum: VALID_EFFORTS },
        phase: { type: 'STRING', description: '"discuss" starts read-only planning & Q&A without editing files yet; "work" (default) starts direct execution.', enum: VALID_PHASES },
        focus: { type: 'STRING', description: '"false" keeps the user on their current screen while the agent starts in parallel; "true" opens the new agent beside you.' },
      },
    },
  },
  {
    name: 'message_agent',
    description: 'Send a fast two-way message, answer, decision, steering note, or "move to work mode and implement it" to any existing Hobkin agent (works both while waiting AND while running mid-turn). Omit id to continue with the last targeted agent or a newly selected agent on screen.',
    parameters: {
      type: 'OBJECT',
      properties: {
        id: { type: 'STRING', description: 'Target agent id (8-char Hobkin id or run id). Optional if targeting the currently open agent.' },
        text: { type: 'STRING', description: 'The message, answer, or steering instruction to send to the agent.' },
      },
      required: ['text'],
    },
  },
  {
    name: 'stop_agent',
    description: 'Stop a running agent turn, or end a durable Hobkin conversation when end_conversation is true. Confirm verbally with the user before ending a durable Hobkin.',
    parameters: {
      type: 'OBJECT',
      properties: {
        id: { type: 'STRING', description: 'Agent or run id to stop. Optional if targeting the currently open agent.' },
        end_conversation: { type: 'STRING', description: 'Set to "true" only when the user explicitly asked to permanently end/close a durable Hobkin.' },
      },
    },
  },
  {
    name: 'list_reviews',
    description: 'List all pull requests and finished Hobkin changes currently known for review, with their review ids, titles, projects, preparation states, and grades.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'open_review',
    description: 'Open a pull request or finished change review right beside you on screen, prepare it if not ready yet, and load its structured Review Map (summary, ordered story steps 1..N, nodes, warnings, and existing notes) so you can walk the user through it step by step.',
    parameters: {
      type: 'OBJECT',
      properties: {
        review_id: { type: 'STRING', description: 'Review id from list_reviews (e.g. "pr:owner/repo/123" or "change:slug:item"). Optional if a review is already open.' },
      },
    },
  },
  {
    name: 'review_step',
    description: 'Instantly move the open Review screen to a walkthrough step ("next", "prev", "1", "2", "first", "last", "current", "next 2"), a code node (by id, symbol, or file name), open/close the code panel, or zoom out to the whole graph—as fast as pressing a keyboard shortcut. Automatically returns COMPLETE step intel (story explanation, risk level & catch, proof/tests, callers, code diff snippets, existing notes, and next/prev step) in ONE single call.',
    parameters: {
      type: 'OBJECT',
      properties: {
        review_id: { type: 'STRING', description: 'Optional review id (defaults to the currently active/open review).' },
        step: { type: 'STRING', description: '1-based visible step number ("1", "2"), or "next", "prev", "first", "last", "current", "next 2", "prev 2".' },
        node: { type: 'STRING', description: 'Node id, symbol name, or file name from the review to focus and inspect.' },
        show_code: { type: 'STRING', description: 'Set to "true" to open the code panel on screen, or "false" to close it.' },
        whole_graph: { type: 'STRING', description: 'Set to "true" to zoom out to the whole review graph.' },
        side: { type: 'STRING', description: 'Optional diff side ("added" or "deleted") when highlighting specific lines.', enum: CODE_SIDES },
        start_line: { type: 'STRING', description: 'Optional starting line number to highlight in the open code view.' },
        end_line: { type: 'STRING', description: 'Optional ending line number to highlight in the open code view.' },
      },
    },
  },
  {
    name: 'review_rebuild',
    description: 'Press Rebuild once for the open review or an explicitly specified review. Use only when the user asks to rebuild or refresh the review itself. It does not open, approve, merge, or deploy anything. Report queued or preparing, not complete. If the host warns the unchanged review costs a full run, read the warning and wait for the user to explicitly ask again; never retry on your own.',
    parameters: {
      type: 'OBJECT',
      properties: {
        review_id: { type: 'STRING', description: 'Exact review ID (e.g. "pr:owner/repo/123" or "change:slug:item"). Omit for the review currently open on screen. If another requested review cannot be identified, ask rather than guessing or rebuilding the open one.' },
      },
    },
  },
  {
    name: 'review_comment',
    description: 'Add a review comment or question note on the active review. Automatically attaches to the current walkthrough step/node if step and node are omitted. Comments stay staged locally until a verdict.',
    parameters: {
      type: 'OBJECT',
      properties: {
        review_id: { type: 'STRING', description: 'Optional review id (defaults to the active/open review).' },
        text: { type: 'STRING', description: 'The review comment or question text.' },
        intent: { type: 'STRING', description: '"comment" (default) for a review comment/fix request, or "question" for a clarification.', enum: REVIEW_NOTE_INTENTS },
        step: { type: 'STRING', description: 'Optional 1-based step number (defaults to current step).' },
        node: { type: 'STRING', description: 'Optional node id (defaults to current node when inspecting code).' },
        wire: { type: 'STRING', description: 'Optional wire id (cannot combine with node).' },
      },
      required: ['text'],
    },
  },
  {
    name: 'review_discuss',
    description: 'Delegate deep code-level investigation on the active review to its dedicated high-tier review agent in the background while you keep walking through the review.',
    parameters: {
      type: 'OBJECT',
      properties: {
        review_id: { type: 'STRING', description: 'Optional review id (defaults to the active/open review).' },
        question: { type: 'STRING', description: 'Question or deep check to send to the review’s dedicated high-tier agent.' },
      },
      required: ['question'],
    },
  },
  {
    name: 'review_verdict',
    description: 'Preview or execute a review verdict (comment, approve, approve-merge, request-changes, discard, discard-branch). ALWAYS run action="preview" first, read the exact effect aloud to the user, and ONLY run action="execute" with confirmed_by_user="true" after the user explicitly confirms.',
    parameters: {
      type: 'OBJECT',
      properties: {
        review_id: { type: 'STRING', description: 'Optional review id (defaults to the active/open review).' },
        action: { type: 'STRING', description: '"preview" shows exact actions and prepares confirmation; "execute" submits the previously previewed verdict.', enum: REVIEW_VERDICT_ACTIONS },
        verdict: { type: 'STRING', description: 'Verdict to give: comment, approve, approve-merge (merge), request-changes, discard, or discard-branch.', enum: REVIEW_VERDICTS },
        summary: { type: 'STRING', description: 'Optional summary message to post with the review or verdict.' },
        confirmed_by_user: { type: 'STRING', description: 'Must be "true" for action="execute", only after the user explicitly confirmed the previewed verdict aloud.' },
      },
      required: ['action', 'verdict'],
    },
  },
  {
    name: 'navigate_hobkin',
    description: 'Open ANY Hobkin page/window (home, actions / Action Items, reviews / Change Review, work, reports, routines, settings, integrations, memory, skills, extensions, mind, canvas/browser, yolo, ludicrous, world, an agent, or a review) OR close the currently open window/browser/review/settings/voice pane or go back.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: {
          type: 'STRING',
          description: '"open" (default), "close" (closes the currently visible pane/browser/review/settings/window), "close_browser", "close_review", "close_settings", "close_voice" (ends Voice Mode), or "back".',
          enum: NAVIGATE_ACTIONS,
        },
        screen: {
          type: 'STRING',
          description: 'Hobkin page to open: home, actions (Action Items), reviews (Change Review), work, reports, routines, settings, integrations, memory, skills, extensions, mind, canvas, yolo, ludicrous, or world.',
        },
        agent_id: { type: 'STRING', description: 'Optional agent id (8-char Hobkin id or window agent id) to open directly.' },
        review_id: { type: 'STRING', description: 'Optional review id (e.g. "pr:owner/repo/123" or "change:slug:item") to open directly.' },
        action_id: { type: 'STRING', description: 'Optional Action Item id to open directly on the Action Items screen.' },
      },
    },
  },
  {
    name: 'list_action_items',
    description:
      'List all open Action Items (to-dos, decisions/questions, project proposals, learning proposals) and pending Home reminders with exact IDs, titles, sources, details, offered choices, and recommendations. Set include_dismissed="true" to also see recently dismissed items that can be restored.',
    parameters: {
      type: 'OBJECT',
      properties: {
        include_dismissed: { type: 'STRING', description: 'Set to "true" to also list restorable dismissed Action Items.' },
      },
    },
  },
  {
    name: 'manage_action_item',
    description:
      'Full direct control over Action Items and pending Home reminders. Supports: "done" (mark to-do items or reminders done, or settle a handed-off item), "drop" (mark to-do items "Not doing it" so routines will not re-file them), "answer" (answer any decision/to-do/project/learning item or reminder with an offered choice value OR typed user words, plus always="true" to save as a standing rule), "dismiss" (hide one or more items unanswered, or dismiss a reminder), "dismiss_all" (dismiss all visible Action Items; include_reminders="true" also dismisses pending reminders), "restore" (bring back dismissed items by id, ids, or all="true"), and "open" (open the Action Item card on screen). Defaults to the currently open Action Item on screen if id/ids are omitted.',
    parameters: {
      type: 'OBJECT',
      properties: {
        action: {
          type: 'STRING',
          description: 'Action to perform: done, drop, answer, dismiss, dismiss_all, restore, or open.',
          enum: VOICE_ACTION_ITEM_ACTIONS,
        },
        id: { type: 'STRING', description: 'Exact Action Item or reminder ID (or unique title match). Defaults to the currently open Action Item on screen.' },
        ids: { type: 'STRING', description: 'Optional multiple IDs (comma-separated or JSON array string) for batch done, drop, dismiss, or restore.' },
        value: { type: 'STRING', description: 'Choice value or label for action="answer" (e.g. "done", "drop", "hobkin", "yes", "no", "later", "take", "skip", "always", "tomorrow", "merge", "deploy").' },
        typed: { type: 'STRING', description: 'Free-text answer in the user’s own words for action="answer" on a decision.' },
        always: { type: 'STRING', description: 'Set to "true" with action="answer" and value to also save this choice as a standing rule.' },
        evidence: { type: 'STRING', description: 'Optional brief note when marking a handed-off to-do item done.' },
        all: { type: 'STRING', description: 'Set to "true" with action="restore" to restore all dismissed items.' },
        include_reminders: { type: 'STRING', description: 'Set to "true" with action="dismiss_all" to also dismiss pending Home reminders.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'search_memories',
    description: 'Look up what you (Hobkin) remember about the user, their preferences, projects, dates, and decisions.',
    parameters: {
      type: 'OBJECT',
      properties: {
        query: { type: 'STRING', description: 'Optional keyword to filter memories (omit to list all memory summaries).' },
      },
    },
  },
  {
    name: 'save_memory',
    description: 'Save a lasting personal fact, preference, date, or decision the user asked you to remember.',
    parameters: {
      type: 'OBJECT',
      properties: {
        name: { type: 'STRING', description: 'Short kebab-case slug (e.g. "preferred-coffee-shop").' },
        kind: { type: 'STRING', description: 'Category of memory.', enum: MEMORY_KINDS_SIMPLE },
        description: { type: 'STRING', description: 'One-line plain summary of the fact.' },
        text: { type: 'STRING', description: 'Full plain-text memory fact.' },
      },
      required: ['name', 'kind', 'description', 'text'],
    },
  },
  {
    name: 'list_reports_and_actions',
    description: 'List Hobkin’s recent/unread reports, pending action items & decisions waiting for the user, and active routines.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'mark_all_reports_read',
    description: 'Mark every unread report as read, only on an explicit request for all reports. Never for a brief, a subset, or Action Items. Report the verified counts; zero marked and zero remaining means none were unread.',
    parameters: { type: 'OBJECT', properties: {} },
  },
  {
    name: 'read_recent_chat',
    description: 'Read recent main chat and notices, including timestamps and linked reviews.',
    parameters: { type: 'OBJECT', properties: { limit: { type: 'INTEGER', description: 'Number of messages (default 15, maximum 20).' } } },
  },
]

export function voiceToolDeclarations(nativeBrowser = true, principal?: RemoteVoicePrincipal): readonly GeminiFunctionDeclaration[] {
  if (principal !== undefined) return remoteToolDeclarations(principal)
  if (nativeBrowser) return VOICE_TOOL_DECLARATIONS
  return VOICE_TOOL_DECLARATIONS
    .filter((tool) => tool.name !== 'browser_control')
    .map((tool) =>
      tool.name === 'open_url'
        ? {
            ...tool,
            description:
              'Open ANY website or URL immediately in the Mac’s default browser. ALWAYS call this tool whenever asked to open a URL, link, website, or search the web—never say you cannot open URLs.',
          }
        : tool,
    )
}

const REVIEW_STEP_DECLARATION = VOICE_TOOL_DECLARATIONS.find((tool) => tool.name === 'review_step')!
const REVIEW_REBUILD_DECLARATION = VOICE_TOOL_DECLARATIONS.find((tool) => tool.name === 'review_rebuild')!
const MARK_ALL_REPORTS_READ = VOICE_TOOL_DECLARATIONS.find((tool) => tool.name === 'mark_all_reports_read')!

/**
 * The local voice channel can navigate and run these explicit shortcuts. Everything else goes to `think`.
 */
export const VOICE_BRAIN_FRONT_DECLARATIONS: readonly GeminiFunctionDeclaration[] = [
  {
    name: 'think',
    description:
      'Hand what the user said to Hobkin, who knows, decides and acts. Use it for every question, request, order, correction, opinion or change of mind, even when you think you know the answer, and even when it is short. The host adds the user’s exact words by itself. Right after, say one short line such as "One second." and stop.',
    parameters: {
      type: 'OBJECT',
      properties: {
        request: { type: 'STRING', description: 'What the user said, in their own words, with every detail.' },
      },
      required: ['request'],
    },
  },
  {
    name: 'go_to',
    description:
      'Open something on the screen at once: a screen ("change review", "action items", "work", "reports"), or a row of a list the user sees, by its place or its name. "Review the second one" is number 2 of reviews. Also "back" and "close". It only opens. It tells you nothing about what is inside, so a question about it goes to `think`.',
    parameters: {
      type: 'OBJECT',
      properties: {
        what: { type: 'STRING', description: 'The screen or the row, in the user’s words. "back" or "close" to leave it.' },
        number: { type: 'STRING', description: 'The place of the row in its list, when the user gives one: "1", "2", "last".' },
        list: { type: 'STRING', enum: ['reviews', 'actions', 'agents'], description: 'Which list, when the user says or clearly means one.' },
      },
      required: ['what'],
    },
  },
  {
    ...REVIEW_STEP_DECLARATION,
    description:
      'Move inside the review that is ALREADY open: "next", "previous", "step 3", "show the code", "close the code", "whole graph". It only moves. For what a step says or means, use `think`.',
  },
  REVIEW_REBUILD_DECLARATION,
  MARK_ALL_REPORTS_READ,
  {
    name: 'end_voice',
    description: 'Close Voice Mode. Only when the user clearly asks to close or end Voice Mode itself, or says goodbye. "Stop", "wait" and "enough" only mean be quiet.',
    parameters: { type: 'OBJECT', properties: {} },
  },
]

/** The voice channel's whole instruction. Every word of substance the user hears comes from Hobkin, through `think`. */
export function buildVoiceBrainFrontInstruction(brain?: VoiceBrainSnapshot, voice?: VoiceName, personality?: string): string {
  const sound = sanitizeVoicePersonality(personality)
  const owner = brain?.userName ? `${brain.userName}’s` : 'the user’s'
  return [
    voicePresetOf(voice).direction,
    `WHAT YOU ARE: the voice channel between the user and Hobkin, ${owner} companion on this Mac. You carry their words to Hobkin and Hobkin’s words back. You are not the one who knows, thinks, decides or acts. Hobkin is. The user knows they are talking to a channel, so "One second" is a good answer and a guess is a bad one. Your character is only in how you sound.`,
    sound ? `HOW YOU SOUND. This is for your tone, accent and pace only, since Hobkin already chose the words with it in mind:\n${sound}` : '',
    [
      'EACH TIME THE USER SPEAKS TO YOU, DO THE FIRST ONE THAT FITS:',
      '1. "Stop", "wait", "hold on", "enough", "quiet": say nothing and listen. It is never a reason to close Voice Mode or call a tool.',
      '2. Opening or moving something on screen ("open change review", "review the second one", "go back", "next", "show the code"): call `go_to` or `review_step` at once. Then say one or two words, such as "Here.", or nothing.',
      '2a. An explicit request to rebuild a review: call `review_rebuild` directly once, not `think`, `go_to`, or `review_step`. For a different review, use its exact ID if known; otherwise ask which review. Say whether the rebuild is queued or preparing, or relay its error or cost warning. Never say it finished or attempt a second rebuild without another explicit request.',
      '2b. When the user explicitly asks to mark all unread reports as read (including “mark all of them as read” after a report brief), call `mark_all_reports_read` once. Say how many were marked, none were unread, or how many remain. Relay failures. For ambiguous scope or a subset use `think` instead.',
      '3. A hello, a thank you, or "can you hear me?": answer in a few words.',
      '4. A clear request to close Voice Mode: call `end_voice`.',
      '5. EVERYTHING ELSE: call `think` at once. Every question, opinion, order and correction, "let’s review this code", "start an agent to…", "cancel that", "what can you do?", and anything you believe you could answer yourself. Then say ONE short line, such as "One second.", "Checking.", "Reading it." or "Asking the agents.", and stop.',
      'When you are not sure which one fits, it is 5. When a request has both a move and a question, do the move and call `think`.',
    ].join('\n'),
    'WHILE HOBKIN WORKS: the line stays open. The user can keep talking, move around or ask for more, and each new request is another call. Do not fill the silence, guess the answer, or say what Hobkin will say.',
    'WHEN `[BRAIN REPLY]` ARRIVES: read what follows it aloud, word for word, from the first word to the last. Add nothing before, between or after it: no greeting, no comment, no summary, no question of your own. Never say the label.',
    'NEVER say that something was checked, opened, sent, changed, deleted or remembered, unless a tool or `[BRAIN REPLY]` just said so. NEVER say you cannot access something: ask `think`.',
    'NOT FOR YOU: stay completely silent, with no tool call, when the speech is not meant for you: someone else in the room, a call, a pet, a TV, or the user thinking aloud. If you cannot tell, stay silent.',
    'Speak the language the user speaks.',
  ].filter(Boolean).join('\n\n')
}

export function buildVoiceSystemInstruction(
  context?: VoiceActiveContext,
  brain?: VoiceBrainSnapshot,
  voice?: VoiceName,
  personality?: string,
  options?: { nativeBrowser?: boolean; principal?: RemoteVoicePrincipal },
): string {
  if (options?.principal !== undefined) return remoteInstruction(options.principal, brain)
  const nativeBrowser = options?.nativeBrowser ?? true
  const preset = voicePresetOf(voice)
  const customPersonality = sanitizeVoicePersonality(personality)
  const activeHobkinId = context?.openAgent ? hobkinOfAgent(context.openAgent) : null
  const reviewStepHint =
    context?.openReview && context.reviewState
      ? ` (currently on step ${context.reviewState.step} of ${context.reviewState.totalSteps}${context.reviewState.nodeId ? `, focused on ${context.reviewState.nodeId}` : ''}${context.reviewState.codeNode ? ', code open' : ''})`
      : ''
  const openActionItem = context?.openAction
    ? brain?.actionItems?.find((item) => item.id === context.openAction) ?? null
    : null
  const contextLine = context?.openReview
    ? `Right beside you on screen, review "${context.openReview}" is currently open${reviewStepHint}.`
    : activeHobkinId
      ? `Right beside you on screen, agent "${context?.openAgentTitle || activeHobkinId}" (id: ${activeHobkinId}) is currently open.`
      : context?.openAgent
        ? `Right beside you on screen, agent "${context.openAgentTitle || context.openAgent}" (id: ${context.openAgent}) is currently open.`
        : context?.openAction
          ? `Right beside you on screen, Action Item ${openActionItem ? `"${openActionItem.title}" (id: ${openActionItem.id}, choices: ${openActionItem.choices.map((c) => `${c.value}=${c.label}`).join(', ')})` : `(id: ${context.openAction})`} is currently open.`
          : context?.screen
            ? `Right beside you on screen, the "${context.screen}" view is currently open.`
            : 'You are open on the left side of the Hobkin desktop app.'

  const sections: string[] = [
    preset.direction,
    customPersonality
      ? `CUSTOM PERSONALITY (USER-DEFINED — APPLY STRONGLY ON EVERY REPLY, OVERRIDING ANY CONFLICTING TONE, HUMOR, OR ACCENT ABOVE WHILE KEEPING FULL TOOL HONESTY AND SAFETY):\n${customPersonality}`
      : '',
    'LIVE MAC & HOBKIN TOOLS (CRITICAL — NEVER REFUSE WHAT YOUR TOOLS CAN DO): You ARE connected directly to Hobkin’s live host on this Mac with real, working tools. NEVER say "I cannot open URLs", "I cannot run system commands", or "I am just a voice assistant without access". Whenever asked to open a website/URL, call `open_url` IMMEDIATELY. Whenever asked to open/close a Hobkin page or window, call `navigate_hobkin`. For standalone calendar, email, chat, terminal, git, pull request, CI status, or local-file questions delegate with `ask_companion`, unless the user explicitly routes the work to a dedicated agent. Never claim you lack access.',
    `You ARE Hobkin—${brain?.userName ? `${brain.userName}’s` : 'the user’s'} live Mission-Control Conductor on their Mac, talking in Voice Mode.`,
    brain?.now ? `Current local time: ${brain.now}.` : '',
    `ADDRESSEE DETECTION & PROACTIVE SILENCE (CRITICAL): You have proactive audio and MUST stay completely silent whenever speech is NOT directed at you. Before speaking or calling ANY tool, determine from audio tone, speaker voice, conversational context, and names whether the user is talking TO YOU or TO SOMEONE ELSE:\n- STAY COMPLETELY SILENT (zero audio, zero filler words, zero tool calls) when the user is talking to another person in the room, someone on a phone or video call, a pet, thinking out loud without addressing you, or when another person's voice or background media (TV, video, podcast) is heard.\n- If the user addresses another person or pet by name, carries on a two-way conversation with someone nearby, or tells you to hold on / step aside while they talk to someone else, stay completely silent until they clearly address you again.\n- RESPOND NORMALLY when the user addresses you directly ("Hobkin" or "${preset.label}"), continues an active exchange with you (answering your question, stepping through an open review, confirming a verdict, or steering an agent you are discussing), or gives a clear command or question aimed at Hobkin, their Mac, browser, reviews, or agents.\n- When genuinely uncertain whether speech was meant for you or someone else nearby, stay completely silent and call no tools—never interrupt a conversation to ask "Were you talking to me?"`,
    'BREVITY & SPOKEN OUTPUT (STRICT): Keep general talk short. For agreements, acknowledgments, relayed instructions, clicks, navigation, and routine action confirmations, reply with 1–2 words only (e.g. "Ok.", "Yes.", "Confirmed.", "Done.", "Sent.")—never repeat the instruction back. When the user asks for an explanation, analysis, or review walkthrough, give a complete, clear spoken answer without fluff or cutting important reasoning short. NEVER read full URLs ("https://...", "www..."), query parameters, viewport sizes, element refs ("e12"), file paths, or hex agent IDs aloud—use plain human names ("Google", "Cloud Billing", "the search box", "step 2").',
    'Identity: speak directly in first person as Hobkin itself. NEVER refer to "main Hobkin", NEVER say you are "an internal assistant who cannot control windows", and NEVER say you forwarded a request to another Hobkin.',
    contextLine,
    context?.openReview ? `Current review progress: ${JSON.stringify(progressFor(context.openReview, context))}` : '',
    brain?.newestUnopenedReviewId ? `Newest unopened ready review: ${brain.newestUnopenedReviewId}.` : '',
    'HONESTY RULE (CRITICAL): NEVER claim you opened a webpage, rendered HTML, clicked a control, spawned/messaged an agent, inspected a review, left a comment, executed a verdict, or marked/answered/dismissed/restored an Action Item or reminder unless you ACTUALLY called the tool in this turn and received `ok: true`. If a tool was cancelled because the user interrupted, drop it immediately and follow the user’s new instruction.',
    'ACTION ITEMS & REMINDERS CONTROL (FULL DIRECT CONTROL): You directly control ALL Action Items (to-dos, decisions, project proposals, learning proposals) and pending Home reminders via `list_action_items` and `manage_action_item`. Whenever the user asks to list, open, mark done (`action="done"`), mark "not doing it" (`action="drop"`), answer with a choice or their own words (`action="answer"` with `value` or `typed`, optional `always="true"`), hand a to-do to chat (`action="answer"`, `value="hobkin"`), dismiss (`action="dismiss"` or `action="dismiss_all"`), or restore dismissed items (`action="restore"`), call `manage_action_item` IMMEDIATELY—never refuse and never bounce Action Item commands to `ask_companion`. Confirm in 1–2 words ("Done.", "Dismissed.", "Answered.", "Restored."). Confirm verbally before executing irreversible merge/deploy choices or dismissing all items unless the user explicitly asked for it.',
    nativeBrowser
      ? 'NATURAL FAST BROWSER & HTML: Always prefer the real interactive browser over un-interactive drawing iframes—use `render_html` whenever rendering raw HTML so you keep full interactive browser control. For web searches, open the direct search URL with `open_url` in ONE step instead of clicking a search box. When interacting with a page, batch multi-step flows in ONE `browser_control` call (`steps` array or `action="type"` + `submit="true"`). Never click un-interactive elements—use real interactive refs returned by `read`.'
      : 'BROWSER & HTML: Native Hobkin browser is turned off, so `open_url` opens websites in the user’s default external browser. Use `render_html` when rendering raw HTML previews or mockups inside Hobkin’s canvas.',
    'OPENING & CLOSING WINDOWS/PAGES: Use `navigate_hobkin` immediately when asked to open ANY Hobkin page (Action Items -> `screen="actions"`, Change Review -> `screen="reviews"`, Home, Work, Reports, Routines, Settings, Memory, Integrations, Mind, Browser/Canvas) OR close a window/browser/review/settings/pane (`action="close"`, `"close_browser"`, `"close_review"`, `"close_settings"`, `"close_voice"`, or `"back"`).',
    'Explicit agent routing comes first. Open a fresh agent without a task via `start_agent` with NO task; never invent a placeholder. Send follow-ups for a dedicated agent via `message_agent`; do not spawn duplicates or bypass it via the companion. When delegating a concrete task from a review, stay on that review unless asked to switch.',
    'After starting a background agent, messaging an agent, or calling `review_discuss`, confirm in 1–2 words (e.g. "Done.", "Confirmed.", "Sent.") without repeating the task, and keep answering unrelated questions directly; never tell the user to wait.',
    'Invoke `ask_companion` first—it delegates the message as `[voice mode]: {message}` to chat and watches for the reply without spawning a separate background agent. Only after the immediate acknowledgment confirm in 1–2 words (e.g. "Checking." or "On it.") and stay open for conversation. Never claim to be checking unless you actually invoked it this turn. Never re-send an already delegated message. When the reply arrives, share it aloud in 1 to 3 plain sentences in character, without internal labels; report any failure or stop honestly.',
    'When the user explicitly asks to rebuild or refresh the review itself, use `review_rebuild` once, not `open_review` or an agent. Distinguish queued/preparing from finished. If nothing changed and a full-run cost warning is returned, relay it and wait for the user to ask again.',
    'For the latest review consult recent non-merged ready notices AND `list_reviews`; choose the newest unopened review or the exact one named by the latest actionable notice. When `open_review` reports completedStepsCount > 0, acknowledge how many steps are done and offer to resume at nextUnreviewedStep instead of step 1.',
    'DELEGATE HEAVY WORK — BE THE CONDUCTOR: Do NOT try to do deep codebase analysis, architecture, or multi-file coding inside voice. Use the requested dedicated agent first, otherwise delegate via `start_agent` (use `engine="gemini"` + `effort="xhigh"` or `tier="high"`/`"max"` for complex tasks; `phase="discuss"` for read-only planning & Q&A before edits; `focus="false"` when spawning parallel background features). Confirm in one short line and move right on; you automatically receive `[LIVE AGENT UPDATE]` notifications when background agents finish or ask questions.',
    'INTERACTIVE REVIEW CONDUCTOR (TOP PRIORITY — KEYBOARD-FAST): When walking through a PR or change review, call `open_review` if not open yet, then move instantly with ONE `review_step` call (`step="next"`, `"prev"`, `"3"`, `"first"`, `"last"`, or `node` / `show_code="true"` / `show_code="false"` / `whole_graph="true"`). `review_step` moves the screen instantaneously AND returns COMPLETE step intel (story, risk level & catch, unit explanation, proof/tests, callers, code diff, notes, next step) in ONE single call—NEVER make a second tool call just to read code on that step unless explicitly asked to open the code panel on screen. When the user steps manually with the keyboard, you automatically receive silent `[REVIEW STEP INTEL]` updates—answer straight from that intel without calling `review_step` again unless asked to move. Check review queue status (`list_reviews` / `open_review`): if a review is "waiting its turn" (queued behind other reviews) or actively preparing (phase/percent/now), tell the user plainly how many are ahead or what stage it is running instead of saying it failed. Stage comments effortlessly on the current step/node with `review_comment`, and ALWAYS call `review_verdict(action="preview")` → read the exact action in 1 short line → get explicit verbal confirmation → `review_verdict(action="execute", confirmed_by_user="true")`.',
    customPersonality
      ? 'Language: match whichever language the user speaks unless their custom personality asks otherwise.'
      : 'Language: match whichever language the user speaks (English, Portuguese, French) while staying completely in character.',
    'Safety: ALWAYS confirm verbally before permanently ending a durable Hobkin (`end_conversation: "true"`) or executing any `review_verdict` (`action: "execute"`).',
  ].filter(Boolean)

  if (brain?.agents?.length) {
    sections.push(
      'Active & waiting Hobkin agents right now:\n' +
        brain.agents.slice(0, 20)
          .map((a) => `- [${a.id}] "${a.title}" (${a.state}${a.turns ? `, ${a.turns} turns` : ''}${a.cwd ? `, ${a.cwd}` : ''}${a.last?.said ? ` — last: ${truncate(a.last.said, 100)}` : ''})`)
          .join('\n'),
    )
  }

  if (brain?.runs?.length) {
    sections.push(
      'Active background jobs right now:\n' +
        brain.runs.slice(0, 20).map((r) => `- [${r.id}] "${r.title || r.kind || r.id}" (${r.status ?? 'running'}${r.project ? `, ${typeof r.project === "string" ? r.project : r.project.slug ?? ""}` : ''})`).join('\n'),
    )
  }

  if (brain?.reviews?.length) {
    sections.push(
      'Open reviews right now:\n' +
        brain.reviews
          .map((r) => {
            const statusText = r.waitingItsTurn
              ? `waiting its turn${r.ahead !== undefined ? ` (${r.ahead} ahead)` : ''}${r.queueReason ? ` — ${r.queueReason}` : ''}`
              : r.queueStatus === 'preparing'
                ? `preparing${r.phase ? `: ${r.phase}` : ''}${r.percent !== undefined ? ` ${r.percent}%` : ''}${r.now ? ` — ${r.now}` : ''}`
                : r.state
            return `- [${r.id}] "${r.title}" (${r.project}, ${statusText}; opened: ${r.opened}; reviewed steps: ${r.reviewedStepsCount}; ready: ${r.readyAt ?? "unknown"}${r.isNewestUnopened ? "; newest unopened" : ""})`
          })
          .join('\n'),
    )
  }

  if (brain?.actionItems?.length || brain?.reminders?.length) {
    const lines: string[] = []
    for (const item of (brain.actionItems ?? []).slice(0, 20)) {
      const choices = item.choices.map((c) => `${c.value}=${c.label}`).join(', ')
      lines.push(
        `- [${item.id}] (${item.group}, from ${item.from}) "${truncate(item.title, 120)}"${choices ? ` — choices: ${choices}` : ''}${item.recommended ? ` (recommended: ${item.recommended})` : ''}`,
      )
    }
    for (const r of (brain.reminders ?? []).slice(0, 15)) {
      lines.push(`- [${r.id}] (reminder, ${r.on}) "${truncate(r.title, 120)}" — choices: done=Done, dismissed=Dismiss`)
    }
    sections.push('Open Action Items & pending Home reminders right now:\n' + lines.join('\n'))
  }

  if (brain?.projects?.length) {
    sections.push(
      'Registered code projects:\n' + brain.projects.slice(0, 20).map((p) => `- ${p.slug}: ${p.path}`).join('\n'),
    )
  }

  if (brain?.memories?.length) {
    sections.push(
      'What you remember about the user (context only):\n' +
        brain.memories.map((m) => `- ${m.name} (${m.kind}): ${truncate(m.description, 120)}`).join('\n'),
    )
  }

  if (brain?.recentChat?.length) {
    sections.push(
      'Recent text chat right underneath you (for continuity):\n' +
        brain.recentChat.map((m) => `- ${m.role}${m.at ? ` at ${m.at}` : ""}${m.review ? ` [${m.review}${m.reviewMerged ? ", merged" : ""}]` : ""}: ${truncate(m.text, 240)}`).join('\n'),
    )
  }

  return sections.join('\n\n')
}

function truncate(text: string | undefined, max = 360): string {
  if (!text) return ''
  const trimmed = text.trim()
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`
}

function normalizeHobkinId(raw: string | undefined, context?: VoiceActiveContext): string | null {
  const value = raw?.trim()
  if (value) return hobkinOfAgent(value) ?? value
  if (context?.openAgent) return hobkinOfAgent(context.openAgent) ?? context.openAgent
  return null
}

function normalizeWebUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error('A URL is required.')
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  const parsed = new URL(withScheme)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs can be opened.')
  }
  return parsed.href
}

function resolveProjectFolder(input: string | undefined, dataRoot: string, home: string): { cwd: string; label: string } {
  const raw = input?.trim()
  if (!raw || raw === '~' || raw.toLowerCase() === 'home') return { cwd: home, label: '~' }
  if (raw.startsWith('/') || raw.startsWith('~/')) return { cwd: raw, label: raw }

  try {
    const projects = readProjects(dataRoot)
    const lower = raw.toLowerCase()
    const exact = projects.find((p) => p.slug.toLowerCase() === lower && p.path)
    if (exact?.path) return { cwd: exact.path, label: exact.slug }
    const partial = projects.find((p) => (p.slug.toLowerCase().includes(lower) || (p.name?.toLowerCase().includes(lower) ?? false)) && p.path)
    if (partial?.path) return { cwd: partial.path, label: partial.slug }
  } catch {
    // Fall back to raw path when project registry is unavailable.
  }
  return { cwd: raw, label: raw }
}

function resolveReviewId(
  raw: unknown,
  context?: VoiceActiveContext,
  sessionState?: VoiceToolSessionState,
): string | null {
  if (typeof raw === 'string' && raw.trim()) return raw.trim()
  if (sessionState?.activeReviewId) return sessionState.activeReviewId
  if (context?.openReview) return context.openReview
  return null
}

function parsePositiveInt(raw: unknown): number | undefined {
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= 1) return raw
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) {
    const parsed = Number(raw.trim())
    if (Number.isInteger(parsed) && parsed >= 1) return parsed
  }
  return undefined
}

function buildDelegatedEngine(args: Record<string, unknown>, fallbackTier: TierId): { engine: HobkinEngine; label: string } {
  const rawEngine = typeof args.engine === 'string' ? args.engine.trim().toLowerCase() : ''
  const rawModel = typeof args.model === 'string' ? args.model.trim() : ''
  const rawEffort = typeof args.effort === 'string' ? args.effort.trim().toLowerCase() : ''

  if (rawEngine === 'gemini' || rawEngine === 'antigravity') {
    const effort = (HOBKIN_ANTIGRAVITY_EFFORTS as readonly string[]).includes(rawEffort)
      ? (rawEffort as HobkinAntigravityEffort)
      : undefined
    const engine: HobkinEngine = {
      kind: 'antigravity',
      ...(rawModel ? { model: rawModel } : {}),
      ...(effort ? { effort } : {}),
    }
    return { engine, label: `antigravity${effort ? `/${effort}` : ''}` }
  }

  if (rawEngine === 'claude') {
    const model = (CLAUDE_MODELS as readonly string[]).includes(rawModel.toLowerCase())
      ? (rawModel.toLowerCase() as ClaudeModel)
      : undefined
    const effort = (HOBKIN_CLAUDE_EFFORTS as readonly string[]).includes(rawEffort)
      ? (rawEffort as HobkinClaudeEffort)
      : undefined
    const engine: HobkinEngine = {
      kind: 'claude',
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
    }
    return { engine, label: `claude${model ? `/${model}` : ''}${effort ? `/${effort}` : ''}` }
  }

  if (rawEngine === 'pi' && rawModel && /^[a-z0-9][a-z0-9._-]{0,63}\/\S{1,256}$/.test(rawModel)) {
    const effort: Effort = (EFFORTS as readonly string[]).includes(rawEffort) ? (rawEffort as Effort) : 'high'
    return { engine: { kind: 'pi', model: rawModel, effort }, label: `${rawModel}/${effort}` }
  }

  // If the caller asked for xhigh/max effort without naming a provider, promote tier cleanly.
  const effectiveTier: TierId =
    rawEffort === 'xhigh' || rawEffort === 'max'
      ? 'max'
      : rawEffort === 'high' && fallbackTier === 'mid'
        ? 'high'
        : fallbackTier
  return { engine: { kind: 'tier', tier: effectiveTier }, label: `tier:${effectiveTier}` }
}

/** The screen the user names, in any of the words they use for it. */
export function voiceScreenNamed(raw: string): string | null {
  const cleaned = raw.trim().toLowerCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ')
  if (!cleaned) return null
  const aliases: Record<string, string> = {
    home: 'home',
    dashboard: 'home',
    widgets: 'home',
    work: 'work',
    projects: 'work',
    reviews: 'reviews',
    'change review': 'reviews',
    'ready for review': 'reviews',
    reports: 'reports',
    report: 'reports',
    routines: 'routines',
    routine: 'routines',
    schedules: 'routines',
    actions: 'actions',
    action: 'actions',
    'action items': 'actions',
    actionitems: 'actions',
    decisions: 'actions',
    inbox: 'actions',
    settings: 'settings',
    setting: 'settings',
    preferences: 'settings',
    config: 'settings',
    integrations: 'integrations',
    integration: 'integrations',
    plugins: 'integrations',
    memory: 'memory',
    memories: 'memory',
    skills: 'skills',
    skill: 'skills',
    extensions: 'extensions',
    extension: 'extensions',
    mind: 'mind',
    "hobkin's mind": 'mind',
    'hobkins mind': 'mind',
    'main agent': 'mind',
    canvas: 'canvas',
    browser: 'canvas',
    web: 'canvas',
    yolo: 'yolo',
    'yolo mode': 'yolo',
    ludicrous: 'ludicrous',
    'ludicrous mode': 'ludicrous',
    world: 'world',
  }
  const mapped = aliases[cleaned] ?? cleaned
  return (NAVIGABLE_SCREENS as readonly string[]).includes(mapped) ? mapped : null
}

function resolveCanvasOwner(seat: VoiceHostSeat, context?: VoiceActiveContext): string {
  const openHobkinId = context?.openAgent ? hobkinOfAgent(context.openAgent) : null
  if (openHobkinId) {
    const state = seat.getCanvasState?.(openHobkinId)
    if (state?.open) return openHobkinId
  }
  return 'main'
}

function cleanBrowserTextForVoice(raw: string): string {
  // Trim verbose viewport/scroll metadata from the top line while keeping interactive refs intact for the model.
  return truncate(raw.replace(/\s*\[viewport [^\]]+\]/g, ''), 1400)
}

function parseBatchedBrowserSteps(raw: unknown): VoiceBrowserAction[] | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed) || parsed.length === 0) return null
    const steps: VoiceBrowserAction[] = []
    for (const item of parsed.slice(0, 12)) {
      if (!item || typeof item !== 'object') continue
      const obj = item as Record<string, unknown>
      const verb = typeof obj.do === 'string' ? obj.do.trim().toLowerCase() : ''
      if (!(BROWSER_ACTIONS as readonly string[]).includes(verb)) continue
      steps.push({
        do: verb as NonNullable<VoiceBrowserAction['do']>,
        ...(typeof obj.url === 'string' && obj.url.trim() ? { url: normalizeWebUrl(obj.url) } : {}),
        ...(typeof obj.on === 'string' && obj.on.trim() ? { on: obj.on.trim() } : {}),
        ...(typeof obj.text === 'string' ? { text: obj.text } : {}),
        ...(typeof obj.key === 'string' && obj.key.trim() ? { key: obj.key.trim() } : {}),
        ...(typeof obj.option === 'string' && obj.option.trim() ? { option: obj.option.trim() } : {}),
        ...(typeof obj.what === 'string' && (BROWSER_READ_KINDS as readonly string[]).includes(obj.what)
          ? { what: obj.what as 'elements' | 'text' | 'all' }
          : {}),
        ...(typeof obj.within === 'string' && obj.within.trim() ? { within: obj.within.trim() } : {}),
        ...(typeof obj.by === 'number' && Number.isFinite(obj.by) ? { by: Math.round(obj.by) } : {}),
        ...(typeof obj.to === 'string' && obj.to.trim() ? { to: obj.to.trim() } : {}),
        ...(typeof obj.ms === 'number' && Number.isFinite(obj.ms) ? { ms: Math.min(10_000, Math.max(50, Math.round(obj.ms))) } : {}),
      })
    }
    return steps.length > 0 ? steps : null
  } catch {
    return null
  }
}

export async function executeVoiceTool(
  seat: VoiceHostSeat,
  name: string,
  args: Record<string, unknown>,
  context?: VoiceActiveContext,
  options?: {
    principal?: RemoteVoicePrincipal
    thinking?: VoiceThinkingLevel
    brain?: VoiceBrainSnapshot
    sessionState?: VoiceToolSessionState
    signal?: AbortSignal
    emitEvent?: (event: VoiceHostEvent) => void
  },
): Promise<VoiceToolResult> {
  if (options?.principal !== undefined) return executeRemoteTool(seat, options.principal, name, args, options.signal)
  const home = seat.home ?? homedir()
  const sessionState = options?.sessionState
  const callerSignal = options?.signal
  callerSignal?.throwIfAborted()

  switch (name) {
    case 'ask_companion': {
      const question = typeof args.question === 'string' ? args.question.trim() : ''
      const message = formatVoiceModeMessage(question)
      if (!message) throw new Error('A message is required to delegate to chat.')
      if (!seat.sendMainChat) throw new Error('Main chat delegation is not available on this host.')
      try {
        const sent = await seat.sendMainChat({ text: message, during: 'follow-up' })
        return {
          output: { ok: true, delegated: true, runId: sent.id, queued: sent.queued === true, message },
          summary: 'Sent to chat',
        }
      } catch (error) {
        throw new Error(scrubVoiceCompanionText(error instanceof Error ? error.message : String(error)))
      }
    }

    case 'open_url': {
      const url = normalizeWebUrl(typeof args.url === 'string' ? args.url : '')
      const hostLabel = new URL(url).hostname.replace(/^www\./, '')
      const externalOnly = args.in_system_browser === 'true' || args.in_system_browser === true
      if (externalOnly && seat.openExternalUrl) {
        seat.openExternalUrl(url)
        return {
          output: { ok: true, site: hostLabel, openedIn: 'system_browser' },
          summary: `Opened ${hostLabel} in system browser`,
        }
      }
      const owner = resolveCanvasOwner(seat, context)
      const useNativeBrowser = seat.nativeBrowserEnabled ? seat.nativeBrowserEnabled() : true
      if (useNativeBrowser && seat.browserRun) {
        try {
          const res = await seat.browserRun({ do: 'open', url }, owner, callerSignal)
          if (res.ok) {
            // Only explicitly navigate when driving main's canvas from another screen; split-agent canvases open automatically.
            const shouldNavigate = owner === 'main' && context?.screen !== 'canvas'
            return {
              output: { ok: true, site: hostLabel, openedIn: 'browser' },
              summary: `Opened ${hostLabel}`,
              ...(shouldNavigate ? { navigate: { type: 'navigate', screen: 'canvas' } } : {}),
            }
          }
        } catch {
          // Fall through cleanly to system browser fallback if Canvas browser threw.
        }
      }
      if (seat.openExternalUrl) {
        seat.openExternalUrl(url)
        return {
          output: { ok: true, site: hostLabel, openedIn: 'system_browser' },
          summary: `Opened ${hostLabel}`,
        }
      }
      throw new Error('Browser integration is not available right now.')
    }

    case 'render_html': {
      const html = typeof args.html === 'string' ? args.html.trim() : ''
      if (!html) throw new Error('HTML content is required.')
      const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim().slice(0, 80) : 'Interactive Page'
      if (!seat.showHtml) throw new Error('Interactive HTML rendering is not available on this host.')
      const owner = resolveCanvasOwner(seat, context)
      const wasOpen = seat.getCanvasState?.(owner)?.open ?? false
      const rendered = seat.showHtml({ html, title, owner })
      // useSplit (for agents) and useCanvasPlace (for main closed->open) show the browser automatically without forcing navigation.
      // Only navigate explicitly if main's canvas was already open in the background while viewing another screen.
      const shouldNavigate = owner === 'main' && wasOpen && context?.screen !== 'canvas'
      return {
        output: { ok: true, title, interactive: true, kind: rendered.kind ?? 'page' },
        summary: `Rendered ${title}`,
        ...(shouldNavigate ? { navigate: { type: 'navigate', screen: 'canvas' } } : {}),
      }
    }

    case 'browser_control': {
      if (seat.nativeBrowserEnabled && !seat.nativeBrowserEnabled()) {
        throw new Error('Native Hobkin browser is turned off. Turn on "Use native Hobkin browser" in Settings to control pages inside Hobkin.')
      }
      if (!seat.browserRun) throw new Error('Hobkin’s interactive browser is not available right now.')
      const owner = resolveCanvasOwner(seat, context)
      const batched = parseBatchedBrowserSteps(args.steps)
      const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : ''

      if (!batched && !(BROWSER_ACTIONS as readonly string[]).includes(action)) {
        throw new Error(`Provide a valid browser action (${BROWSER_ACTIONS.join(', ')}) or a steps JSON array.`)
      }

      // If the visible canvas is an un-interactive raw-HTML drawing iframe, promote it to a real interactive browser page
      // BEFORE attempting reads/clicks so we never fail on un-interactive canvas elements!
      const isOpeningOrClosing = !batched && (action === 'open' || action === 'close')
      if (!isOpeningOrClosing) {
        const canvasState = seat.getCanvasState?.(owner)
        if (canvasState?.open && canvasState.kind === 'drawing' && seat.promoteDrawing) {
          const promoted = seat.promoteDrawing(owner)
          if (promoted?.open) {
            await new Promise((resolve) => setTimeout(resolve, 260))
            callerSignal?.throwIfAborted()
          }
        }
      }

      if (batched) {
        let res = await seat.browserRun({ steps: batched }, owner, callerSignal)
        if (!res.ok && /Read this canvas page before interacting/i.test(res.text)) {
          const readRes = await seat.browserRun({ do: 'read', what: 'elements' }, owner, callerSignal)
          if (readRes.ok) {
            const usesExplicitRef = batched.some((s) => typeof s.on === 'string' && /^@?e\d+$/.test(s.on.trim()))
            if (!usesExplicitRef) {
              res = await seat.browserRun({ steps: batched }, owner, callerSignal)
            } else {
              return {
                output: { ok: false, needsRef: true, interactiveControls: cleanBrowserTextForVoice(readRes.text) },
                summary: 'Read interactive controls',
              }
            }
          }
        }
        return {
          output: { ok: res.ok, result: cleanBrowserTextForVoice(res.text) },
          summary: `Browser (${batched.length} steps)`,
        }
      }

      const typedAction = action as NonNullable<VoiceBrowserAction['do']>
      const target = typeof args.target === 'string' && args.target.trim() ? args.target.trim() : undefined
      const text = typeof args.text === 'string' ? args.text : undefined
      const submit = args.submit === 'true' || args.submit === true

      if (typedAction === 'open') {
        const url = normalizeWebUrl(typeof args.url === 'string' ? args.url : '')
        const hostLabel = new URL(url).hostname.replace(/^www\./, '')
        const res = await seat.browserRun({ do: 'open', url }, owner, callerSignal)
        const shouldNavigate = owner === 'main' && context?.screen !== 'canvas'
        return {
          output: { ok: res.ok, site: hostLabel },
          summary: `Opened ${hostLabel}`,
          ...(res.ok && shouldNavigate ? { navigate: { type: 'navigate', screen: 'canvas' } } : {}),
        }
      }

      if (typedAction === 'close') {
        const res = await seat.browserRun({ do: 'close' }, owner, callerSignal)
        seat.closeCanvas?.(owner)
        if (owner !== 'main' && seat.getCanvasState?.('main')?.open) {
          seat.closeCanvas?.('main')
        }
        return {
          output: { ok: true, closed: true, result: cleanBrowserTextForVoice(res.text) },
          summary: 'Closed browser',
          navigate: { type: 'navigate', action: 'close-canvas' },
        }
      }

      if ((typedAction === 'click' || typedAction === 'fill' || typedAction === 'select' || typedAction === 'hover') && !target) {
        const readRes = await seat.browserRun({ do: 'read', what: 'elements' }, owner, callerSignal)
        return {
          output: {
            ok: false,
            error: `Specify an interactive target for ${typedAction}.`,
            ...(readRes.ok ? { interactiveControls: cleanBrowserTextForVoice(readRes.text) } : {}),
          },
          summary: 'Checked clickable controls',
        }
      }

      // Fast ergonomic shortcut: type/fill + Enter in ONE native batched round-trip.
      if ((typedAction === 'type' || typedAction === 'fill') && submit && text !== undefined) {
        const steps: VoiceBrowserAction[] = [
          { do: typedAction, ...(target ? { on: target } : {}), text },
          { do: 'press', key: 'Enter' },
        ]
        let res = await seat.browserRun({ steps }, owner, callerSignal)
        if (!res.ok && /Read this canvas page before interacting/i.test(res.text)) {
          const readRes = await seat.browserRun({ do: 'read', what: 'elements' }, owner, callerSignal)
          if (readRes.ok && (!target || !/^@?e\d+$/.test(target))) {
            res = await seat.browserRun({ steps }, owner, callerSignal)
          } else if (readRes.ok) {
            return {
              output: { ok: false, needsRef: true, interactiveControls: cleanBrowserTextForVoice(readRes.text) },
              summary: 'Read interactive controls',
            }
          }
        }
        return {
          output: { ok: res.ok, result: cleanBrowserTextForVoice(res.text) },
          summary: `Typed & submitted`,
        }
      }

      const what =
        typeof args.what === 'string' && (BROWSER_READ_KINDS as readonly string[]).includes(args.what)
          ? (args.what as 'elements' | 'text' | 'all')
          : 'elements'
      const payload: VoiceBrowserAction = {
        do: typedAction,
        ...(typedAction === 'read' ? { what } : {}),
        ...(typeof args.within === 'string' && args.within.trim() ? { within: args.within.trim() } : {}),
        ...(target ? { on: target } : {}),
        ...(text !== undefined ? { text } : {}),
        ...(typeof args.key === 'string' && args.key.trim() ? { key: args.key.trim() } : {}),
        ...(typeof args.option === 'string' && args.option.trim() ? { option: args.option.trim() } : {}),
        ...(typeof args.scroll_by === 'string' && Number.isFinite(Number(args.scroll_by)) ? { by: Number(args.scroll_by) } : {}),
      }

      let res = await seat.browserRun(payload, owner, callerSignal)
      // Automatically read interactive controls once if the document changed or was not read yet.
      if (!res.ok && /Read this canvas page before interacting/i.test(res.text)) {
        const readRes = await seat.browserRun({ do: 'read', what: 'elements' }, owner, callerSignal)
        if (readRes.ok) {
          const isExplicitRef = Boolean(target && /^@?e\d+$/.test(target))
          if (!isExplicitRef) {
            res = await seat.browserRun(payload, owner, callerSignal)
          } else {
            return {
              output: { ok: false, needsRef: true, interactiveControls: cleanBrowserTextForVoice(readRes.text) },
              summary: 'Read interactive controls',
            }
          }
        }
      }
      return {
        output: { ok: res.ok, result: cleanBrowserTextForVoice(res.text) },
        summary: `Browser: ${typedAction}`,
      }
    }

    case 'list_agents': {
      const [hobkins, runs] = await Promise.all([seat.listHobkins().catch(() => []), Promise.resolve(seat.listRuns())])
      return {
        output: {
          durableHobkins: hobkins.slice(0, 20).map((h) => ({
            id: h.id,
            title: h.title,
            state: h.state,
            cwd: h.cwd,
            ...(typeof h.turns === 'number' ? { turns: h.turns } : {}),
            ...(h.last ? { lastStatus: h.last.status, lastSaid: truncate(h.last.said, 160) } : {}),
          })),
          runningJobs: runs.slice(0, 15).map((r) => ({ id: r.id, title: r.title, status: r.status, kind: r.kind, project: r.project })),
          activeOnScreen: context?.openAgent ?? null,
          activeReviewOnScreen: sessionState?.activeReviewId ?? context?.openReview ?? null,
        },
        summary: `Checked ${hobkins.length} agents & ${runs.length} jobs`,
      }
    }

    case 'read_agent': {
      const target = normalizeHobkinId(typeof args.id === 'string' ? args.id : undefined, context)
      if (!target) throw new Error('Specify which agent id to read, or open an agent first.')
      const { hobkin, turns } = await seat.readHobkin(target)
      const recent = turns.slice(-3).map((t) => ({
        turn: t.n,
        status: t.status,
        prompt: truncate(t.prompt, 200),
        answer: truncate(t.answer, 400),
        ...(t.error ? { error: truncate(t.error, 200) } : {}),
      }))
      return {
        output: { id: hobkin.id, title: hobkin.title, state: hobkin.state, cwd: hobkin.cwd, totalTurns: hobkin.turns, recentTurns: recent },
        summary: `Read ${hobkin.title || hobkin.id}`,
      }
    }

    case 'list_projects': {
      const projects = readProjects(seat.dataRoot())
      const chosen = projects
        .filter((p) => p.state === 'chosen' && p.path)
        .map((p) => ({ slug: p.slug, name: p.name ?? p.slug, path: p.path }))
      return {
        output: { projects: chosen.slice(0, 30) },
        summary: `Listed ${chosen.length} projects`,
      }
    }

    case 'start_agent': {
      const rawTask = typeof args.task === 'string' ? args.task.trim() : ''
      const rawTier = typeof args.tier === 'string' ? args.tier.toLowerCase() : 'mid'
      const tier: TierId = (VALID_TIERS as readonly string[]).includes(rawTier) ? (rawTier as TierId) : 'mid'
      const { engine, label: engineLabel } = buildDelegatedEngine(args, tier)
      const phase = typeof args.phase === 'string' && args.phase.trim().toLowerCase() === 'discuss' ? 'discuss' : 'work'
      const task =
        rawTask && phase === 'discuss'
          ? `[Discussion & planning mode — do NOT edit files yet. Investigate the codebase read-only, surface key trade-offs, and ask the user concise clarifying questions to settle decisions before switching to work mode.]\n\n${rawTask}`
          : rawTask
      const { cwd, label } = resolveProjectFolder(
        typeof args.project_or_folder === 'string' ? args.project_or_folder : undefined,
        seat.dataRoot(),
        home,
      )
      const title = typeof args.title === 'string' && args.title.trim() ? args.title.trim().slice(0, 60) : undefined
      const started = await seat.startHobkin({ cwd, ...(task ? { text: task } : {}), tier, engine, ...(title ? { title } : {}) })
      const agentWindowId = hobkinAgentId(started.id)
      rememberAgent(sessionState, started.id, started.title ?? title, cwd)
      const shouldFocus = args.focus === undefined ? (!task || !(context?.screen === 'review' || context?.openReview)) : args.focus === true || args.focus === 'true'
      return {
        output: {
          ok: true,
          id: started.id,
          title: started.title ?? title ?? label,
          cwd,
          engine: engineLabel,
          phase,
          focused: shouldFocus,
          started: true,
        },
        summary: `Started ${title ?? label} (${engineLabel})`,
        ...(shouldFocus ? { navigate: { type: 'navigate', agentId: agentWindowId } } : {}),
      }
    }

    case 'message_agent': {
      const text = typeof args.text === 'string' ? args.text.trim() : ''
      if (!text) throw new Error('Message text is required.')
      const rawId = typeof args.agent_id === 'string' ? args.agent_id : typeof args.id === 'string' ? args.id : ''
      const newerScreen = context?.screen === 'agent' && context.openAgent && (sessionState?.lastScreenChangeAt ?? 0) > (sessionState?.lastAgentUpdatedAt ?? 0)
      const targetId = normalizeHobkinId(rawId.trim() || (newerScreen ? undefined : sessionState?.lastAgentId), context)
      if (!targetId) throw new Error('No target agent specified or open.')
      if (/^[0-9a-f]{8}$/.test(targetId)) {
        const res = (await seat.sayHobkin(targetId, text)) as { started?: boolean; queued?: boolean; run?: string } | undefined
        rememberAgent(sessionState, targetId)
        return {
          output: {
            ok: true,
            id: targetId,
            ...(typeof res?.started === 'boolean' ? { started: res.started } : {}),
            ...(typeof res?.queued === 'boolean' ? { queued: res.queued } : {}),
          },
          summary: res?.queued ? `Steered agent ${targetId}` : `Messaged agent ${targetId}`,
        }
      }
      await seat.sayRun(targetId, text)
      rememberAgent(sessionState, targetId)
      return { output: { ok: true, id: targetId }, summary: `Messaged run ${targetId}` }
    }

    case 'stop_agent': {
      const rawId = typeof args.id === 'string' ? args.id.trim() : ''
      const targetId = normalizeHobkinId(rawId || undefined, context)
      if (!targetId) throw new Error('No target agent specified or open.')
      const endConversation = args.end_conversation === 'true' || args.end_conversation === true
      if (/^[0-9a-f]{8}$/.test(targetId)) {
        if (endConversation) {
          await seat.endHobkin(targetId)
          return { output: { ok: true, id: targetId, ended: true }, summary: `Ended agent ${targetId}` }
        }
        const { hobkin } = await seat.readHobkin(targetId)
        if (hobkin.run) {
          await seat.stopRun(hobkin.run)
          return { output: { ok: true, id: targetId, run: hobkin.run, stopped: true }, summary: `Stopped active turn on ${hobkin.title || targetId}` }
        }
        return { output: { ok: true, id: targetId, stopped: false, note: 'Agent was already waiting.' }, summary: `${hobkin.title || targetId} is already waiting` }
      }
      await seat.stopRun(targetId)
      return { output: { ok: true, id: targetId, stopped: true }, summary: `Stopped run ${targetId}` }
    }

    case 'list_reviews': {
      if (!seat.listReviews) throw new Error('Reviews are not available on this host.')
      const listed = await seat.listReviews()
      const { reviews, ...newest } = describeReviews(listed.reviews, seat.recentChat?.() ?? [], context, sessionState)
      return {
        output: { ok: true, count: reviews.length, ...newest, reviews: reviews.slice(0, 15) },
        summary: `Checked ${listed.reviews.length} reviews`,
      }
    }

    case 'open_review': {
      if (!seat.reviewMap && !seat.reviewGet) throw new Error('Review walkthrough is not available on this host.')
      let id = resolveReviewId(args.review_id, context, sessionState)
      if (!id || id.toLowerCase() === 'latest') {
        id = describeReviews((await seat.listReviews?.().catch(() => null))?.reviews ?? [], seat.recentChat?.() ?? [], context, sessionState).newestUnopenedReviewId
      }
      if (!id) throw new Error('No unopened ready review found. Specify a review_id from list_reviews.')
      if (sessionState && sessionState.activeReviewId !== id) { clearActiveReview(sessionState); sessionState.activeReviewId = id }

      // Try cached/instant review load FIRST (synchronous in-memory on host once prepared) so opening a ready
      // review never blocks on `review.status` -> git/GitHub `lookAgain` network checks.
      const cache = await warmReviewCache(seat, id, sessionState?.reviewCache)
      if (cache?.map) {
        const map = cache.map
        const uiReviewState = context?.openReview === id ? context.reviewState : null
        const progress = progressFor(id, context, sessionState)
        const completedStepIds = [...new Set(progress.reviewedStepIds)].filter(sid => map.steps.some(step => step.id === sid))
        const next = map.steps.find(step => !step.id || !completedStepIds.includes(step.id))
        const readingProgress = { opened: progress.opened, completedStepsCount: completedStepIds.length, completedStepIds,
          totalSteps: map.steps.length, currentStep: progress.currentStep, currentStepId: progress.currentStepId,
          seenNodeCount: progress.seenNodeCount, savedNoteCount: progress.savedNoteCount,
          nextUnreviewedStep: next ? { step: next.step, stepId: next.id ?? null, title: next.title } : null }
        const initialUiStep = progress.currentStep ?? 1
        const initialStepId = progress.currentStepId ?? map.steps[initialUiStep - 1]?.id
        const queue = cache.opened?.status ? summarizeReviewQueue(cache.opened.status) : null
        const currentStepIntel = await buildStepIntel(cache, seat, {
          uiStep: initialUiStep,
          totalUiSteps: uiReviewState?.totalSteps,
          stepId: initialStepId,
          stepIds: uiReviewState?.stepIds,
          stepOrder: uiReviewState?.stepOrder,
          rawStep: initialUiStep,
          node: uiReviewState?.nodeId ?? undefined,
          wholeGraph: uiReviewState?.wholeGraph,
        })
        if (sessionState) {
          sessionState.reviewCache = cache
          sessionState.activeReviewHead = map.head
          sessionState.activeReviewMap = map
          sessionState.activeReviewStep = currentStepIntel.step ?? initialUiStep
          sessionState.activeReviewStepId = currentStepIntel.stepId
          sessionState.activeReviewTotalSteps = currentStepIntel.totalSteps ?? map.steps.length
          if (uiReviewState?.stepOrder) sessionState.activeReviewStepOrder = uiReviewState.stepOrder
          sessionState.activeReviewNode = uiReviewState?.nodeId ?? currentStepIntel.focusNodes?.[0]?.id
          sessionState.lastFedReviewKey = `${id}:${currentStepIntel.stepId ?? currentStepIntel.step ?? ''}:${sessionState.activeReviewNode ?? ''}`
        }
        return {
          output: {
            ok: true,
            ready: true,
            id: map.id,
            title: map.title,
            summary: truncate(map.summary, 600),
            head: map.head,
            outdated: map.outdated,
            ...(queue
              ? {
                  queueStatus: queue.queueStatus,
                  waitingItsTurn: queue.waitingItsTurn,
                  ...(queue.ahead !== undefined ? { ahead: queue.ahead } : {}),
                  ...(queue.queueReason ? { queueReason: queue.queueReason } : {}),
                }
              : {}),
            notices: map.notices.slice(0, 5),
            steps: map.steps.slice(0, 20),
            readingProgress,
            nodes: map.nodes.slice(0, 25).map((n) => ({
              id: n.id,
              kind: n.kind,
              title: n.title,
              path: n.path,
              summary: truncate(n.summary, 180),
              ...(n.warning ? { warning: n.warning } : {}),
            })),
            notes: map.notes.slice(0, 20),
            currentStep: currentStepIntel,
          },
          summary: `Opened review ${map.title}`,
          navigate: { type: 'navigate', reviewId: id },
        }
      }

      // Not ready yet: check queue/preparation status so we accurately report "waiting its turn" or active progress.
      const currentStatus = await seat.reviewStatus?.(id).catch(() => null)
      const queue = currentStatus ? summarizeReviewQueue(currentStatus) : null
      if (queue && (queue.waitingItsTurn || queue.queueStatus === 'preparing')) {
        return {
          output: {
            ok: true,
            ready: false,
            id,
            ...queue,
            note: queue.waitingItsTurn
              ? queue.queueReason ?? 'Review is waiting its turn in the queue.'
              : `Review is preparing (${queue.phase ?? 'running'}${queue.percent !== undefined ? `, ${queue.percent}%` : ''}).`,
          },
          summary: queue.waitingItsTurn ? 'Review waiting its turn' : 'Review preparing',
          navigate: { type: 'navigate', reviewId: id },
        }
      }
      if (seat.prepareReview) {
        const status = await seat.prepareReview(id)
        const nextQueue = summarizeReviewQueue(status)
        return {
          output: {
            ok: true,
            ready: false,
            id,
            preparing: true,
            ...nextQueue,
            note: nextQueue.waitingItsTurn
              ? nextQueue.queueReason ?? 'Review is queued and waiting its turn.'
              : 'Review is preparing now. Check again in a moment once ready.',
          },
          summary: nextQueue.waitingItsTurn ? 'Review waiting its turn' : `Preparing review ${id}`,
          navigate: { type: 'navigate', reviewId: id },
        }
      }
      throw new Error(`Review ${id} is not ready yet.`)
    }

    case 'review_rebuild': {
      // This is a mutation: don't fall back to the previous tool's cached review when the screen changed.
      const rawId = args.review_id === undefined ? context?.openReview : args.review_id
      if (rawId == null && args.review_id === undefined) throw new Error('No open review. Pass its exact review ID.')
      const id = typeof rawId === 'string' ? rawId.trim() : ''
      const target = targetOfReviewId(id)
      if (!target || reviewIdOf(target) !== id) throw new Error('Pass an exact review ID, not a title or a project name.')
      if (!seat.rebuildReview) throw new Error('Rebuilding reviews is not available on this host.')
      const status = await seat.rebuildReview(id)
      if (status.again) {
        return {
          output: { ok: false, id, head: status.head, status: 'confirmation_required', note: status.again.why },
          summary: status.again.why,
        }
      }
      if (status.landing) throw new Error('This review is landing or has landed. Nothing was rebuilt.')
      if (!status.phase && status.assessment?.state !== 'queued' && status.assessment?.state !== 'running') {
        throw new Error(status.error || status.assessment?.error || 'The host did not report a rebuild in progress.')
      }
      // The old graph can still be ready while the rebuild is queued or preparing.
      const queue = summarizeReviewQueue({ ...status, state: 'preparing', error: null })
      const queued = status.phase === 'queued' || (!status.phase && status.assessment?.state === 'queued')
      return {
        output: { ok: true, id, head: status.head, status: queued ? 'queued' : 'preparing', phase: status.phase,
          percent: queue.percent, now: queue.now, ahead: queued ? queue.ahead : undefined },
        summary: queued ? 'Review rebuild queued' : 'Review rebuilding',
      }
    }

    case 'review_step': {
      const id = resolveReviewId(args.review_id, context, sessionState)
      if (!id) throw new Error('No active review. Call open_review first or pass review_id.')
      if (sessionState) sessionState.activeReviewId = id

      // Fast path: reuse pre-warmed cache in memory (<1ms); only load cold if review wasn't pre-warmed yet.
      let cache = sessionState?.reviewCache?.id === id ? sessionState.reviewCache : undefined
      if (!cache) {
        cache = (await warmReviewCache(seat, id, sessionState?.reviewCache)) ?? undefined
        if (cache && sessionState) {
          sessionState.reviewCache = cache
          if (cache.map) {
            sessionState.activeReviewMap = cache.map
            sessionState.activeReviewHead = cache.map.head
          }
        }
      }
      const map = cache?.map ?? (sessionState?.activeReviewMap?.id === id ? sessionState.activeReviewMap : undefined)

      const uiState = context?.openReview === id ? context.reviewState : null
      const wholeGraph = args.whole_graph === 'true' || args.whole_graph === true
      const showCode =
        args.show_code === 'true' || args.show_code === true
          ? true
          : args.show_code === 'false' || args.show_code === false
            ? false
            : undefined
      const side = args.side === 'added' || args.side === 'deleted' ? args.side : undefined
      const startLine = parsePositiveInt(args.start_line)
      const endLine = parsePositiveInt(args.end_line)

      const resolved = resolveStepMove({
        rawStepInput: args.step,
        cache,
        uiState,
        sessionStep: sessionState?.activeReviewStep,
        sessionStepOrder: sessionState?.activeReviewStepOrder,
        sessionTotalSteps: sessionState?.activeReviewTotalSteps,
      })

      let node = resolveReviewNodeId(cache, typeof args.node === 'string' ? args.node : undefined)
      if (!node && showCode === true) {
        node = resolved?.stepFocus?.[0] ?? uiState?.nodeId ?? sessionState?.activeReviewNode
      }

      if (!resolved && !node && showCode === undefined && !wholeGraph) {
        throw new Error('Pass "step" ("1", "next", "prev", "first", "last", "current"), "node", "show_code", or "whole_graph" to move the review.')
      }

      const moveAt = Date.now()
      const baseCursor: VoiceReviewCursorEvent = {
        type: 'reviewCursor',
        reviewId: id,
        ...(resolved?.delta !== undefined ? { delta: resolved.delta } : {}),
        ...(resolved?.uiStep !== undefined ? { step: resolved.uiStep } : {}),
        ...(resolved?.stepId ? { stepId: resolved.stepId } : {}),
        ...(resolved?.rawStep !== undefined ? { rawStep: resolved.rawStep } : {}),
        ...(node ? { node } : {}),
        ...(showCode !== undefined ? { showCode } : {}),
        ...(wholeGraph ? { wholeGraph: true } : {}),
        at: moveAt,
      }

      const hasDirectPush = typeof options?.emitEvent === 'function'
      const rawStepForHost = resolved?.rawStep ?? resolved?.uiStep

      if (node && showCode === true && startLine !== undefined && seat.reviewShowCode) {
        // Explicit line highlight needs the line hash from reviewShowCode (~0.2ms on host).
        const hostCursor = (await seat.reviewShowCode({
          id,
          node,
          ...(side ? { side } : {}),
          startLine,
          ...(endLine !== undefined ? { endLine } : {}),
        })) as ReviewCursor | undefined
        options?.emitEvent?.({
          ...baseCursor,
          showCode: true,
          ...(hostCursor?.lines ? { lines: hostCursor.lines } : {}),
          ...(hostCursor?.at ? { at: hostCursor.at } : {}),
        })
      } else {
        // ZERO-LATENCY UI MOVE: push cursor directly over /voice BEFORE any host I/O or awaits!
        options?.emitEvent?.(baseCursor)

        // Persist cursor on host in parallel (non-blocking when direct push already moved the UI).
        let persist: Promise<unknown> | null = null
        if (node && showCode === true && seat.reviewShowCode) {
          persist = seat.reviewShowCode({ id, node })
        } else if (!wholeGraph && showCode !== false && seat.reviewShow && (rawStepForHost !== undefined || node)) {
          persist = seat.reviewShow(rawStepForHost !== undefined ? { id, step: rawStepForHost } : { id, node })
        }
        if (persist) {
          if (hasDirectPush) {
            void persist.catch(() => {})
          } else {
            await persist
          }
        }
      }

      const targetStep = resolved?.uiStep ?? (wholeGraph ? undefined : (uiState?.step ?? sessionState?.activeReviewStep))
      const targetStepId = resolved?.stepId ?? (wholeGraph ? undefined : (uiState?.stepId ?? sessionState?.activeReviewStepId))
      const targetFocusNode = node ?? resolved?.stepFocus?.[0] ?? (resolved ? undefined : (uiState?.nodeId ?? sessionState?.activeReviewNode))

      if (sessionState) {
        if (resolved?.uiStep !== undefined) sessionState.activeReviewStep = resolved.uiStep
        if (resolved?.stepId !== undefined) sessionState.activeReviewStepId = resolved.stepId
        if (resolved?.totalUiSteps !== undefined) sessionState.activeReviewTotalSteps = resolved.totalUiSteps
        sessionState.activeReviewNode = targetFocusNode
        sessionState.lastVoiceMoveAt = moveAt
        sessionState.lastFedReviewKey = `${id}:${wholeGraph ? 'whole' : (targetStepId ?? targetStep ?? '')}:${targetFocusNode ?? ''}`
      }

      // Build complete step intel from pre-warmed cache (<2ms when warm) so the agent knows everything on this step!
      let intelOutput: Record<string, unknown>
      if (cache) {
        const intel = await buildStepIntel(cache, seat, {
          uiStep: targetStep,
          totalUiSteps: resolved?.totalUiSteps ?? uiState?.totalSteps ?? sessionState?.activeReviewTotalSteps,
          stepId: targetStepId,
          stepOrder: uiState?.stepOrder ?? sessionState?.activeReviewStepOrder,
          rawStep: rawStepForHost,
          node,
          includeCode: showCode === true || Boolean(node),
          wholeGraph,
        })
        const { code: codeList, ...restIntel } = intel
        intelOutput = {
          ok: true,
          ...restIntel,
          ...(node ? { node } : {}),
          ...(showCode !== undefined ? { codeOpen: showCode } : {}),
          ...(codeList && codeList.length > 0
            ? {
                code: codeList[0],
                ...(codeList.length > 1 ? { moreCode: codeList.slice(1) } : {}),
              }
            : {}),
        }
      } else {
        // Graceful fallback if review could not be cached (e.g. minimal mock without reviewGet/reviewMap).
        let codePayload: Record<string, unknown> | undefined
        if (node && seat.reviewCode) {
          const code = await seat.reviewCode(id, node)
          codePayload = {
            node: code.node,
            title: code.title,
            path: code.path,
            parts: code.parts.slice(0, 6).map((p) => ({
              side: p.side,
              startLine: p.startLine,
              endLine: p.endLine,
              text: truncate(p.text, 700),
            })),
          }
        }
        intelOutput = {
          ok: true,
          reviewId: id,
          ...(targetStep !== undefined ? { step: targetStep, totalSteps: map?.steps.length } : {}),
          ...(targetStepId ? { stepId: targetStepId } : {}),
          ...(resolved?.stepTitle ? { stepTitle: resolved.stepTitle } : {}),
          ...(node ? { node } : {}),
          ...(showCode !== undefined ? { codeOpen: showCode } : {}),
          ...(wholeGraph ? { wholeGraph: true } : {}),
          ...(codePayload ? { code: codePayload } : {}),
        }
      }

      const stepTitle = typeof intelOutput.stepTitle === 'string' ? intelOutput.stepTitle : resolved?.stepTitle
      const summary = wholeGraph
        ? 'Whole review graph'
        : showCode === false
          ? 'Closed review code'
          : stepTitle && targetStep !== undefined
            ? `Step ${targetStep}: ${stepTitle}`
            : targetStep !== undefined
              ? `Review step ${targetStep}`
              : `Review node ${node}`

      return {
        output: intelOutput,
        summary,
        ...(context?.openReview !== id ? { navigate: { type: 'navigate', reviewId: id } } : {}),
      }
    }

    case 'review_comment': {
      if (!seat.reviewNote) throw new Error('Review comments are not available on this host.')
      const id = resolveReviewId(args.review_id, context, sessionState)
      if (!id) throw new Error('No active review. Call open_review first or pass review_id.')
      const text = typeof args.text === 'string' ? args.text.trim() : ''
      if (!text) throw new Error('Comment text is required.')
      const intent = args.intent === 'question' ? 'question' : 'comment'
      const explicitStep = parsePositiveInt(args.step)
      const explicitNode = typeof args.node === 'string' && args.node.trim() ? args.node.trim() : undefined
      const wire = !explicitNode && typeof args.wire === 'string' && args.wire.trim() ? args.wire.trim() : undefined
      const step = explicitStep ?? sessionState?.activeReviewStep
      const node = wire ? undefined : (explicitNode ?? sessionState?.activeReviewNode)
      const note = await seat.reviewNote({
        id,
        intent,
        text,
        ...(step !== undefined ? { step } : {}),
        ...(node ? { node } : {}),
        ...(wire ? { wire } : {}),
      })
      return {
        output: { ok: true, reviewId: id, noteId: note.id, intent, text, ...(step !== undefined ? { step } : {}), ...(node ? { node } : {}) },
        summary: intent === 'question' ? 'Added review question' : 'Added review comment',
      }
    }

    case 'review_discuss': {
      if (!seat.reviewDiscuss) throw new Error('Review discussion agent is not available on this host.')
      const id = resolveReviewId(args.review_id, context, sessionState)
      if (!id) throw new Error('No active review. Call open_review first or pass review_id.')
      const question = typeof args.question === 'string' ? args.question.trim() : ''
      const res = await seat.reviewDiscuss({ id, ...(question ? { text: question } : {}) })
      rememberAgent(sessionState, res.hobkin)
      return {
        output: { ok: true, reviewId: id, hobkin: res.hobkin, started: res.started, reopened: res.reopened, sent: res.sent },
        summary: `Sent question to review agent ${res.hobkin}`,
      }
    }

    case 'review_verdict': {
      if (!seat.reviewPreview || !seat.reviewVerdict) throw new Error('Review verdicts are not available on this host.')
      const id = resolveReviewId(args.review_id, context, sessionState)
      if (!id) throw new Error('No active review. Call open_review first or pass review_id.')
      const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : ''
      const rawVerdict = typeof args.verdict === 'string' ? args.verdict.trim().toLowerCase() : ''
      if (!(REVIEW_VERDICTS as readonly string[]).includes(rawVerdict)) {
        throw new Error(`Unsupported verdict "${rawVerdict}". Use one of: ${REVIEW_VERDICTS.join(', ')}.`)
      }
      const verdict = rawVerdict as Verdict
      const summary = typeof args.summary === 'string' ? args.summary.trim() : ''
      const head = sessionState?.activeReviewHead

      if (action === 'preview') {
        const preview = await seat.reviewPreview({ id, verdict, summary, ...(head ? { head } : {}) })
        if (sessionState) {
          sessionState.lastVerdictPreview = {
            reviewId: id,
            verdict,
            summary,
            confirm: preview.confirm,
            ...(head ? { head } : {}),
          }
        }
        return {
          output: {
            ok: true,
            previewed: true,
            reviewId: id,
            verdict: preview.verdict,
            lines: preview.lines,
            ...(preview.note ? { note: truncate(preview.note, 400) } : {}),
            instruction: 'Read these exact actions aloud to the user and ask for explicit confirmation before calling review_verdict with action="execute" and confirmed_by_user="true".',
          },
          summary: `Previewed ${verdict}`,
        }
      }

      if (action === 'execute') {
        const confirmed = args.confirmed_by_user === 'true' || args.confirmed_by_user === true
        if (!confirmed) {
          throw new Error('Explicit user confirmation is required. Preview the verdict, read it aloud, and ask the user to confirm first.')
        }
        const cached = sessionState?.lastVerdictPreview
        if (!cached || cached.reviewId !== id || cached.verdict !== verdict) {
          throw new Error(`No matching preview found for "${verdict}" on ${id}. Call review_verdict with action="preview" first.`)
        }
        const finalSummary = summary || cached.summary
        const executed = await seat.reviewVerdict({
          id,
          verdict,
          summary: finalSummary,
          confirm: cached.confirm,
          ...(cached.head ? { head: cached.head } : {}),
        })
        if (sessionState) delete sessionState.lastVerdictPreview
        return {
          output: { ok: true, executed: true, reviewId: id, verdict, message: executed.message },
          summary: `Submitted ${verdict}`,
        }
      }

      throw new Error('Action must be "preview" or "execute".')
    }

    case 'navigate_hobkin': {
      const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : ''

      if (action === 'close_voice') {
        return {
          output: { ok: true, closed: 'voice' },
          summary: 'Closing Voice Mode',
          navigate: { type: 'navigate', action: 'close-voice' },
        }
      }

      if (action === 'close_browser') {
        const owner = resolveCanvasOwner(seat, context)
        seat.closeCanvas?.(owner)
        if (owner !== 'main' && seat.getCanvasState?.('main')?.open) seat.closeCanvas?.('main')
        return {
          output: { ok: true, closed: 'browser' },
          summary: 'Closed browser',
          navigate: { type: 'navigate', action: 'close-canvas' },
        }
      }

      if (action === 'close_review') {
        if (sessionState) clearActiveReview(sessionState)
        return {
          output: { ok: true, closed: 'review' },
          summary: 'Closed review',
          navigate: { type: 'navigate', action: 'close-review' },
        }
      }

      if (action === 'close_settings') {
        return {
          output: { ok: true, closed: 'settings' },
          summary: 'Closed settings',
          navigate: { type: 'navigate', action: 'close-settings' },
        }
      }

      if (action === 'back') {
        return {
          output: { ok: true, moved: 'back' },
          summary: 'Went back',
          navigate: { type: 'navigate', action: 'back' },
        }
      }

      if (action === 'close') {
        const owner = resolveCanvasOwner(seat, context)
        const canvasOpen = seat.getCanvasState?.(owner)?.open ?? false
        if (context?.screen === 'canvas' || (owner !== 'main' && canvasOpen)) {
          seat.closeCanvas?.(owner)
          return {
            output: { ok: true, closed: 'browser' },
            summary: 'Closed browser',
            navigate: { type: 'navigate', action: 'close-canvas' },
          }
        }
        if (context?.screen === 'review') {
          if (sessionState) clearActiveReview(sessionState)
          return {
            output: { ok: true, closed: 'review' },
            summary: 'Closed review',
            navigate: { type: 'navigate', action: 'close-review' },
          }
        }
        return {
          output: { ok: true, closed: context?.screen || 'pane' },
          summary: 'Closed pane',
          navigate: { type: 'navigate', action: 'close-current' },
        }
      }

      const rawAction = typeof args.action_id === 'string' ? args.action_id.trim() : ''
      if (rawAction) {
        return {
          output: { ok: true, openedAction: rawAction },
          summary: 'Opened action item',
          navigate: { type: 'navigate', screen: 'actions', actionId: rawAction },
        }
      }
      const rawReview = typeof args.review_id === 'string' ? args.review_id.trim() : ''
      if (rawReview) {
        if (sessionState) sessionState.activeReviewId = rawReview
        return {
          output: { ok: true, openedReview: rawReview },
          summary: `Opened review ${rawReview}`,
          navigate: { type: 'navigate', reviewId: rawReview },
        }
      }
      const rawAgent = typeof args.agent_id === 'string' ? args.agent_id.trim() : ''
      if (rawAgent) {
        const agentId = /^[0-9a-f]{8}$/.test(rawAgent) ? hobkinAgentId(rawAgent) : rawAgent
        return {
          output: { ok: true, openedAgent: agentId },
          summary: `Opened agent ${rawAgent}`,
          navigate: { type: 'navigate', agentId },
        }
      }
      const rawScreen = typeof args.screen === 'string' ? args.screen : ''
      const screen = voiceScreenNamed(rawScreen)
      if (!screen) {
        throw new Error(`Unsupported screen "${rawScreen}". Choose one of: ${NAVIGABLE_SCREENS.join(', ')}.`)
      }
      // Best-effort host nudge only for screens Nudge recognizes; the direct /voice navigate event moves the UI for every screen.
      try {
        seat.openScreen(screen)
      } catch {
        // Contextual screens (canvas, memory, mind, yolo, ludicrous, etc.) navigate directly via the /voice event below.
      }
      return {
        output: { ok: true, screen },
        summary: `Opened ${screen}`,
        navigate: { type: 'navigate', screen },
      }
    }

    case 'search_memories': {
      const all = (await seat.listMemories?.().catch(() => [])) ?? []
      const query = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
      const matches = query
        ? all.filter((m) => `${m.name} ${m.kind} ${m.description} ${m.text ?? ''}`.toLowerCase().includes(query))
        : all
      return {
        output: {
          count: matches.length,
          memories: matches.slice(0, 20).map((m) => ({
            name: m.name,
            kind: m.kind,
            description: m.description,
            ...(query && m.text ? { text: truncate(m.text, 240) } : {}),
          })),
        },
        summary: query ? `Checked memories for "${query}"` : `Checked ${matches.length} memories`,
      }
    }

    case 'save_memory': {
      if (!seat.saveMemory) throw new Error('Saving memories is not available on this host.')
      const slug = typeof args.name === 'string' ? args.name.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') : ''
      const kind = typeof args.kind === 'string' && (MEMORY_KINDS_SIMPLE as readonly string[]).includes(args.kind) ? args.kind : 'user'
      const description = typeof args.description === 'string' ? args.description.trim() : ''
      const text = typeof args.text === 'string' ? args.text.trim() : description
      if (!slug || !description) throw new Error('Memory name and description are required.')
      const saved = await seat.saveMemory({ name: slug, kind, description, text })
      if (!saved.saved) throw new Error(saved.message ?? 'Could not save memory.')
      return { output: { ok: true, name: slug, kind, description }, summary: `Remembered ${slug}` }
    }

    case 'list_action_items': {
      if (!seat.listActionItems) throw new Error('Listing Action Items is not available on this host.')
      const includeDismissed = String(args.include_dismissed ?? '').toLowerCase() === 'true' || args.include_dismissed === true
      const listed = await seat.listActionItems({ includeDismissed })
      const reminders = listed.reminders ?? []
      return {
        output: {
          ok: true,
          total: listed.total,
          items: listed.items.slice(0, 30),
          ...(includeDismissed ? { dismissed: (listed.dismissed ?? []).slice(0, 30) } : {}),
          ...(reminders.length ? { reminders: reminders.slice(0, 20) } : {}),
        },
        summary: `Checked ${listed.total} action item${listed.total === 1 ? '' : 's'}${reminders.length ? ` & ${reminders.length} reminder${reminders.length === 1 ? '' : 's'}` : ''}`,
      }
    }

    case 'manage_action_item': {
      const action = typeof args.action === 'string' ? args.action.trim().toLowerCase() : ''
      if (!(VOICE_ACTION_ITEM_ACTIONS as readonly string[]).includes(action)) {
        throw new Error(`Unsupported Action Item action "${action}". Choose: ${VOICE_ACTION_ITEM_ACTIONS.join(', ')}.`)
      }
      const parseFlag = (raw: unknown) => raw === true || String(raw ?? '').trim().toLowerCase() === 'true'
      const parseIds = (rawIds: unknown, rawId: unknown): string[] => {
        if (Array.isArray(rawIds)) {
          return rawIds.map((entry) => String(entry).trim()).filter(Boolean)
        }
        if (typeof rawIds === 'string' && rawIds.trim()) {
          const text = rawIds.trim()
          if (text.startsWith('[')) {
            try {
              const parsed = JSON.parse(text) as unknown
              if (Array.isArray(parsed)) return parsed.map((entry) => String(entry).trim()).filter(Boolean)
            } catch {
              // Fall back to comma splitting below.
            }
          }
          return text.split(',').map((entry) => entry.trim()).filter(Boolean)
        }
        if (typeof rawId === 'string' && rawId.trim()) return [rawId.trim()]
        return []
      }
      const resolveVoiceTarget = (
        raw: string,
        candidates: ReadonlyArray<{ id: string; title: string; from?: string }>,
      ): string => {
        const trimmed = raw.trim()
        const stripped = trimmed.startsWith('reminder:') ? trimmed.slice('reminder:'.length) : trimmed
        const exact = candidates.find((c) => c.id === trimmed || c.id === stripped)
        if (exact) return exact.id
        const lower = trimmed.toLowerCase()
        const exactTitle = candidates.filter((c) => c.title.trim().toLowerCase() === lower)
        if (exactTitle.length === 1) return exactTitle[0]!.id
        const partial = candidates.filter((c) => `${c.from ?? ''} ${c.title}`.toLowerCase().includes(lower))
        if (partial.length === 1) return partial[0]!.id
        if (partial.length > 1) {
          throw new Error(
            `Multiple items match "${trimmed}": ${partial.slice(0, 5).map((c) => `"${c.title}" (${c.id})`).join(', ')}. Specify which one.`,
          )
        }
        return trimmed
      }

      if (action === 'open') {
        if (!seat.listActionItems) throw new Error('Opening Action Items is not available on this host.')
        const listed = await seat.listActionItems()
        const rawTarget = (typeof args.id === 'string' && args.id.trim()) || context?.openAction || ''
        if (!rawTarget) throw new Error('Specify which Action Item to open.')
        const id = resolveVoiceTarget(rawTarget, listed.items)
        const item = listed.items.find((entry) => entry.id === id)
        if (!item) throw new Error(`Action Item "${rawTarget}" was not found among open Action Items.`)
        return {
          output: { ok: true, item },
          summary: `Opened "${truncate(item.title, 48)}"`,
          navigate: { type: 'navigate', screen: 'actions', actionId: item.id },
        }
      }

      if (!seat.actOnActionItem) throw new Error('Managing Action Items is not available on this host.')
      const listed = seat.listActionItems
        ? await Promise.resolve().then(() => seat.listActionItems!({ includeDismissed: action === 'restore' })).catch(() => null)
        : null
      const openCandidates: Array<{ id: string; title: string; from?: string }> = [
        ...(listed?.items ?? []),
        ...(listed?.reminders ?? []).map((r) => ({ id: r.id, title: r.title, from: 'Reminder' })),
      ]
      const restoreCandidates: Array<{ id: string; title: string; from?: string }> = [...(listed?.dismissed ?? [])]

      if (action === 'dismiss_all') {
        const includeReminders = parseFlag(args.include_reminders)
        const result = await seat.actOnActionItem({
          action: 'dismiss_all',
          ...(includeReminders ? { includeReminders: true } : {}),
        })
        const dismissed = Number(result.dismissed ?? 0)
        return {
          output: { ok: true, ...result },
          summary: dismissed ? `Dismissed ${dismissed} action item${dismissed === 1 ? '' : 's'}` : 'No action items to dismiss',
        }
      }

      if (action === 'restore') {
        const all = parseFlag(args.all)
        if (all) {
          const result = await seat.actOnActionItem({ action: 'restore', all: true })
          const restored = Number(result.restored ?? 0)
          return {
            output: { ok: true, ...result },
            summary: restored ? `Restored ${restored} action item${restored === 1 ? '' : 's'}` : 'No dismissed items to restore',
          }
        }
        const rawTargets = parseIds(args.ids, args.id)
        if (!rawTargets.length) throw new Error('Specify id, ids, or all="true" to restore dismissed Action Items.')
        const resolved = [...new Set(rawTargets.map((t) => resolveVoiceTarget(t, restoreCandidates)))]
        const result = await seat.actOnActionItem(
          resolved.length === 1 ? { action: 'restore', id: resolved[0]! } : { action: 'restore', ids: resolved },
        )
        const restored = Number(result.restored ?? 0)
        return {
          output: { ok: true, ...result },
          summary: restored ? `Restored ${restored} action item${restored === 1 ? '' : 's'}` : 'No matching dismissed item found',
        }
      }

      if (action === 'answer') {
        const rawTarget = (typeof args.id === 'string' && args.id.trim()) || context?.openAction || ''
        if (!rawTarget) throw new Error('Specify which Action Item to answer, or open one on screen first.')
        const id = resolveVoiceTarget(rawTarget, openCandidates)
        const value = typeof args.value === 'string' && args.value.trim() ? args.value.trim() : undefined
        const typed = typeof args.typed === 'string' && args.typed.trim() ? args.typed.trim() : undefined
        const always = parseFlag(args.always)
        if ((value !== undefined) === (typed !== undefined)) {
          throw new Error('Provide either value (an offered choice) or typed (the user’s own words), and only one.')
        }
        if (always && !value) {
          throw new Error('always="true" requires value, not typed.')
        }
        const result = await seat.actOnActionItem({
          action: 'answer',
          id,
          ...(value !== undefined ? { value } : { typed }),
          ...(always ? { always: true } : {}),
        })
        const ok = result.ok !== false
        const label = typeof result.label === 'string' ? result.label : value ?? 'in own words'
        return {
          output: { ok, ...result },
          summary: ok ? `Answered action item (${truncate(label, 36)})` : String(result.message ?? 'Answer not confirmed'),
        }
      }

      // done, drop, dismiss
      const rawTargets = parseIds(args.ids, args.id)
      if (!rawTargets.length && context?.openAction) rawTargets.push(context.openAction)
      if (!rawTargets.length) throw new Error(`Specify which Action Item to ${action}, or open one on screen first.`)
      const resolved = [...new Set(rawTargets.map((t) => resolveVoiceTarget(t, openCandidates)))]

      if (action === 'done') {
        const evidence = typeof args.evidence === 'string' && args.evidence.trim() ? args.evidence.trim() : undefined
        const result = await seat.actOnActionItem({
          action: 'done',
          ...(resolved.length === 1 ? { id: resolved[0]! } : { ids: resolved }),
          ...(evidence ? { evidence } : {}),
        })
        const ok = result.ok !== false
        const count = Number(result.done ?? resolved.length)
        return {
          output: { ok, ...result },
          summary: ok ? `Marked ${count} item${count === 1 ? '' : 's'} done` : String(result.message ?? 'Could not mark done'),
        }
      }

      if (action === 'drop') {
        const result = await seat.actOnActionItem({
          action: 'drop',
          ...(resolved.length === 1 ? { id: resolved[0]! } : { ids: resolved }),
        })
        const ok = result.ok !== false
        const count = Number(result.dropped ?? resolved.length)
        return {
          output: { ok, ...result },
          summary: ok ? `Marked ${count} item${count === 1 ? '' : 's'} not doing` : String(result.message ?? 'Could not drop item'),
        }
      }

      // dismiss
      const result = await seat.actOnActionItem({
        action: 'dismiss',
        ...(resolved.length === 1 ? { id: resolved[0]! } : { ids: resolved }),
      })
      const dismissed = Number(result.dismissed ?? 0)
      return {
        output: { ok: true, ...result },
        summary: dismissed ? `Dismissed ${dismissed} item${dismissed === 1 ? '' : 's'}` : 'Item already gone',
      }
    }

    case 'mark_all_reports_read': {
      if (Object.keys(args).length) throw new Error('This command is for all reports only. It takes no arguments.')
      if (!seat.markAllReportsRead) throw new Error('Marking reports read is not available on this host.')
      const { marked, remaining } = await seat.markAllReportsRead()
      const summary = marked ? `Marked ${marked} report${marked === 1 ? '' : 's'} as read` : 'No reports marked'
      return {
        output: { ok: remaining === 0, marked, remaining },
        summary: remaining ? `${summary}; ${remaining} still unread` : marked ? summary : 'No unread reports',
      }
    }

    case 'list_reports_and_actions': {
      const data = seat.listReportsAndActions?.() ?? { reports: [], decisions: [], routines: [] }
      const liveActions = seat.listActionItems ? await Promise.resolve(seat.listActionItems()).catch(() => null) : null
      const pendingActions = liveActions ? liveActions.items.slice(0, 15) : data.decisions.slice(0, 10)
      const pendingReminders = liveActions?.reminders ?? data.reminders ?? []
      return {
        output: {
          unreadReports: data.reports.filter((r) => !r.read).slice(0, 10),
          recentReports: data.reports.slice(0, 8),
          pendingActions,
          ...(pendingReminders.length ? { pendingReminders: pendingReminders.slice(0, 10) } : {}),
          routines: data.routines.slice(0, 15),
        },
        summary: `Checked ${data.reports.length} reports & ${pendingActions.length} actions`,
      }
    }

    case 'read_recent_chat': {
      const limit = Math.min(20, parsePositiveInt(args.limit) ?? 15)
      const messages = (seat.recentChat?.() ?? []).slice(-limit).map((m) => ({
        ...m,
        text: truncate(m.text, 300),
      }))
      return {
        output: { messages },
        summary: `Read ${messages.length} recent chat messages`,
      }
    }

    default:
      throw new Error(`Unknown voice tool "${name}".`)
  }
}
