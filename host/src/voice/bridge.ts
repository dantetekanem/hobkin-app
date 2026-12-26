import type { RawData, WebSocket } from 'ws'
import { HOBKIN_ID, hobkinAgentId } from '#shared/protocol/hobkins.ts'
import type { TeamsAgents } from '#shared/protocol/teams.ts'
import { AgentVoice, AGENT_VOICE_TOOLS, agentVoiceInstruction } from './agent.ts'
import {
  displayLabel,
  projectRemoteAgentRow,
  safeRemoteActivity,
  visibleMetadata,
  type RemoteAgentRow,
} from '../remote/principal.ts'
import { RemoteVoiceLeases, requireLivePrincipal, type LocalVoicePrincipal, type RemoteVoicePrincipal, type VoiceLease } from '../remote/leases.ts'
import {
  isLocalVoiceChat, isVoiceName, voicePresetOf,
  resolveVoiceModelPath,
  VOICE_INPUT_RATE,
  VOICE_OUTPUT_RATE,
  type VoiceName,
  isVoiceThinkingLevel,
  sanitizeVoicePersonality,
  VOICE_MODEL_DEFAULT,
  VOICE_NAME_DEFAULT,
  VOICE_THINKING_DEFAULT,
  type VoiceActiveContext,
  type VoiceActiveReviewState,
  type VoiceClientEvent,
  type VoiceHostEvent,
  type VoicePhase,
} from '#shared/protocol/voice.ts'
import { GeminiKeyStore, MissingGeminiKeyError, redactSecret, isAuthOrTokenError, type ResolvedGeminiKey } from './credentials.ts'
import {
  captureMainChatBaseline,
  extractMainChatReply,
  formatVoiceModeMessage,
  normalizeSpokenCompanionAnswer,
  scrubVoiceCompanionText,
  type MainChatBaseline,
  type ObservedMainMessage,
} from './companion.ts'
import { resolveVoicePlace } from './go-to.ts'
import { GeminiLiveClient, type GeminiLiveOptions, type GeminiToolCall } from './gemini-live.ts'
import { buildStepIntel, formatSilentStepIntel, formatStepIntel, warmReviewCache, type VoiceReviewCache } from './review-intel.ts'
import type { VoiceSettingsFile } from './settings.ts'
import type { VoiceTranscriptSession, VoiceTranscriptStore } from './transcripts.ts'
import {
  buildVoiceBrainFrontInstruction,
  buildVoiceSystemInstruction,
  clearActiveReview,
  executeVoiceTool,
  gatherVoiceBrainSnapshot,
  VOICE_BRAIN_FRONT_DECLARATIONS,
  voiceScreenNamed,
  voiceToolDeclarations,
  type VoiceBrainSnapshot,
  type VoiceHostSeat,
  type VoiceToolSessionState,
} from './tools.ts'
import type { VoiceBrainFactory, VoiceBrainSession, VoiceBrainUtterance } from './brain.ts'

const WS_OPEN = 1
const MAX_PCM_CHUNK_BYTES = 128 * 1024
const MAX_RECONNECT_AUDIO_BYTES = 80 * 1024
const RELOAD_RESUME_WINDOW_MS = 20_000
const UNANSWERED_SPEECH_MS = 450
const UNANSWERED_SPEECH_TIMEOUT_MS = 8_000
const MAX_SOFT_WATCHDOG_ROTATIONS = 2
const PLAYBACK_TAIL_GUARD_MS = 350
const UPDATE_FLUSH_QUIET_MS = 650
const BRAIN_FLUSH_QUIET_MS = 80
const MAX_VOICE_TURNS = 40
const MAX_AGENT_UPDATES_FOR_BRAIN = 10
const MAX_CHAT_UPDATES_FOR_BRAIN = 12
const USER_SPEECH_QUIET_MS = 2_500
const INTERRUPT_AUDIO_GUARD_MS = 950
const IDLE_INTERRUPT_AUDIO_GUARD_MS = 250
const SOFT_SPEECH_RMS = 0.025
const BARGE_IN_TOOL_RMS = 0.055
const BARGE_IN_TOOL_SPEECH_MS = 500
const TOOL_BARGE_IN_GRACE_MS = 350
const REVIEW_CONTEXT_DEBOUNCE_MS = 180

function pcm16BufferRms(buf: Buffer): number {
  const samples = Math.floor(buf.byteLength / 2)
  if (samples === 0) return 0
  let sumSq = 0
  for (let i = 0; i < samples; i++) {
    const sample = buf.readInt16LE(i * 2) / 32768
    sumSq += sample * sample
  }
  return Math.sqrt(sumSq / samples)
}

export interface ObservedHostSnapshot {
  busy?: boolean
  messages?: ReadonlyArray<ObservedMainMessage>
  hobkins?: ReadonlyArray<{
    id: string
    title?: string
    state?: string
    origin?: string
    mode?: string
    run?: string | null
    engine?: { kind: string }
    machine?: unknown
    subagentMachine?: unknown
    turns?: number
    last?: { status?: string; said?: string; at?: string } | null
    waiting?: { since?: string; seen?: boolean } | null
  }>
  runs?: ReadonlyArray<{
    id: string
    title?: string
    status?: string
    state?: string
    kind?: string
    scheduleId?: string
    project?: string
    onClaudeCode?: true
    onAntigravity?: true
  }>
  teamsAgents?: TeamsAgents
}

const ACTIVE_AGENT_STATES = new Set(['working', 'running', 'queued'])
/** The most rows one update holds (`frames.ts`). */
const AGENT_ROWS_MOST = 32

export function projectSnapshotAgents(
  p: RemoteVoicePrincipal,
  snapshot: ObservedHostSnapshot | null | undefined,
): RemoteAgentRow[] {
  if (!snapshot || !p.grants.includes('agents_read')) return []
  const items: RemoteAgentRow[] = []
  const seen = new Set<string>()

  const recentMain = [...(snapshot.messages ?? [])]
    .reverse()
    .find((m) => !m.cleared && !m.dismissed && (m.role === 'user' || m.role === 'assistant') && ((typeof m.content === 'string' && m.content.trim()) || (typeof m.text === 'string' && m.text.trim())))
  const mainSnippet = safeRemoteActivity(recentMain?.content ?? recentMain?.text, 440)
  const mainRow = projectRemoteAgentRow(p, {
    id: 'main',
    title: 'Main Hobkin',
    state: snapshot.busy ? 'working' : 'waiting',
    kind: 'hobkin',
    activity: mainSnippet ?? (snapshot.busy ? 'Working on your request' : 'Ready to chat'),
  })
  if (mainRow) {
    seen.add(mainRow.id)
    items.push(mainRow)
  }

  const hobkins = (snapshot.hobkins ?? []).filter((h) => visibleMetadata(h) && /^[a-f0-9]{8}$/.test(h.id))
  const ofHobkin = new Set(hobkins.map((h) => h.run))
  const runs = (snapshot.runs ?? []).filter(
    (r) => visibleMetadata(r) && !ofHobkin.has(r.id) && ACTIVE_AGENT_STATES.has(r.state ?? r.status ?? 'running'),
  )
  // Not all may fit. Who works or has something unread comes before who is done, and sub-agents get the rows left over.
  const rank = (h: (typeof hobkins)[number]) => (ACTIVE_AGENT_STATES.has(h.state ?? '') ? 0 : h.waiting?.seen === false ? 1 : 2)
  const lastAt = (h: (typeof hobkins)[number]) => Date.parse(h.last?.at ?? '') || 0
  hobkins.sort((a, b) => rank(a) - rank(b) || lastAt(b) - lastAt(a))
  const wanted = [...hobkins.filter((h) => rank(h) < 2), ...runs, ...hobkins].map((row) => row.id)
  const kept = new Set([...new Set(wanted)].slice(0, AGENT_ROWS_MOST - items.length))
  let spare = AGENT_ROWS_MOST - items.length - kept.size

  for (const h of hobkins) {
    if (!kept.has(h.id)) continue
    const runSubs = typeof h.run === 'string' && h.run ? snapshot.teamsAgents?.[h.run] : undefined
    const activeSubs = runSubs?.filter((s) => s.state === 'running' || s.state === 'queued').length ?? 0
    const lastSnippet = safeRemoteActivity(h.last?.said, 420)
    const activity =
      activeSubs > 0
        ? lastSnippet
          ? `${activeSubs} sub-agent${activeSubs === 1 ? '' : 's'} · ${lastSnippet}`
          : `${activeSubs} sub-agent${activeSubs === 1 ? '' : 's'} running`
        : lastSnippet ??
          (typeof h.turns === 'number' && h.turns > 0
            ? `${h.turns} turn${h.turns === 1 ? '' : 's'}`
            : undefined)
    const projected = projectRemoteAgentRow(p, {
      id: h.id,
      title: displayLabel(h.title, `Agent ${h.id.slice(0, 8)}`),
      state: h.state ?? 'waiting',
      kind: 'hobkin',
      source: h.engine?.kind,
      ...(activity ? { activity } : {}),
    })
    if (projected && !seen.has(projected.id)) {
      seen.add(projected.id)
      items.push(projected)
    }
    if (runSubs) {
      for (const sub of runSubs) {
        if (spare <= 0) break
        const subId = `${h.id}:${sub.key}`.slice(0, 64)
        const subRow = projectRemoteAgentRow(p, {
          id: subId,
          title: sub.name,
          state: sub.state,
          kind: 'subagent',
          parent_id: h.id,
          source: sub.from,
          activity: sub.progress ?? sub.phase ?? sub.summary ?? sub.task,
        })
        if (subRow && !seen.has(subRow.id)) {
          seen.add(subRow.id)
          items.push(subRow)
          spare--
        }
      }
    }
  }

  for (const r of runs) {
    if (!kept.has(r.id)) continue
    const state = r.state ?? r.status ?? 'running'
    const runRow = projectRemoteAgentRow(p, {
      id: r.id,
      title: r.title ?? r.kind ?? r.id,
      state,
      kind: 'run',
      source: r.onClaudeCode ? 'claude' : r.onAntigravity ? 'antigravity' : 'run',
      ...(r.project ? { activity: r.project } : {}),
    })
    if (runRow && !seen.has(runRow.id)) {
      seen.add(runRow.id)
      items.push(runRow)
    }
    const runSubs = snapshot.teamsAgents?.[r.id]
    if (runSubs) {
      for (const sub of runSubs) {
        if (spare <= 0) break
        const subId = `${r.id.slice(0, 20)}:${sub.key}`.slice(0, 64)
        const subRow = projectRemoteAgentRow(p, {
          id: subId,
          title: sub.name,
          state: sub.state,
          kind: 'subagent',
          parent_id: r.id,
          source: sub.from,
          activity: sub.progress ?? sub.phase ?? sub.summary ?? sub.task,
        })
        if (subRow && !seen.has(subRow.id)) {
          seen.add(subRow.id)
          items.push(subRow)
          spare--
        }
      }
    }
  }

  if (snapshot.teamsAgents) {
    // Whose agent or job the phone may not see stays off it as well.
    const hidden = new Set(
      [...(snapshot.hobkins ?? []), ...(snapshot.runs ?? [])].flatMap((row) => (visibleMetadata(row) ? [] : [row.id, 'run' in row ? row.run : null])),
    )
    for (const [runId, list] of Object.entries(snapshot.teamsAgents)) {
      if (ofHobkin.has(runId) || seen.has(runId) || hidden.has(runId)) continue
      for (const sub of list) {
        if (spare <= 0) break
        const subId = `${runId.slice(0, 20)}:${sub.key}`.slice(0, 64)
        const subRow = projectRemoteAgentRow(p, {
          id: subId,
          title: sub.name,
          state: sub.state,
          kind: 'subagent',
          source: sub.from,
          activity: sub.progress ?? sub.phase ?? sub.summary ?? sub.task,
        })
        if (subRow && !seen.has(subRow.id)) {
          seen.add(subRow.id)
          items.push(subRow)
          spare--
        }
      }
    }
  }

  return items
}

export interface VoiceBridgeOptions {
  mintFetch?: (request: Request) => Promise<Response>
  leases?: RemoteVoiceLeases
  /** Separate isolated seat: no unrestricted local chat, agents, navigation or memory writes. */
  remoteSeat?: VoiceHostSeat
  /** When explicitly enabled for the owner's pinned PQ-E2EE iPhone, Companion & Voice use the full Mac brain & tools. */
  ownerFullRemoteAccess?: boolean
  seat: VoiceHostSeat
  keys?: GeminiKeyStore
  settings?: VoiceSettingsFile
  transcripts?: VoiceTranscriptStore
  createLiveClient?: (options: GeminiLiveOptions) => GeminiLiveClient
  createBrain?: VoiceBrainFactory
  log?: (line: string) => void
  /** Quiet delay before flushing proactive background agent updates into live voice (default 650 ms). */
  updateFlushMs?: number
  /** Quiet delay before flushing Luna brain replies into live voice (default 80 ms). */
  brainFlushMs?: number
  /** Minimum silence after the user stops speaking before background updates may speak (default 2500 ms). */
  userQuietMs?: number
  /** Minimum delay after a tool starts before live mic voice counts as a new overwriting command (default 350 ms). */
  toolBargeInGraceMs?: number
  /** Debounce delay before silently feeding manual keyboard review step changes to the live model (default 180 ms). */
  companionFlushMs?: number
  playbackTailGuardMs?: number
  toolBargeInSpeechMs?: number
  reconnectBaseDelayMs?: number
  healthyResetMs?: number
  goAwayGraceMs?: number
  reviewContextDebounceMs?: number
  reloadResumeWindowMs?: number
  unansweredSpeechTimeoutMs?: number
}

interface Delivery {
  kind: 'brain' | 'companion' | 'agent'
  id: string
  text: string
  transcriptText: string
  status?: 'done' | 'error' | 'timeout' | 'cancelled'
  durationMs?: number
}

interface WatchedMainDelegation {
  id: string
  runId: string
  queued: boolean
  delegatedText: string
  fingerprint: string
  baseline: MainChatBaseline
  startedAt: number
  gen: number
  initialKey?: string
  seenRunning: boolean
  settling: boolean
}

interface ActiveSession {
  agent?: AgentVoice
  lease: VoiceLease<LocalVoicePrincipal>
  sessionGeneration: number
  liveGeneration: number
  resumptionHandle: string | null
  goAwayPending: boolean
  reconnecting: boolean
  reconnectAttempts: number
  connectedAt: number
  failed: boolean
  proxyRefreshedForReconnect: boolean
  healthyTimer: ReturnType<typeof setTimeout> | null
  goAwayGraceTimer: ReturnType<typeof setTimeout> | null
  reconnectTimer: ReturnType<typeof setTimeout> | null
  startOptions?: { voice: VoiceName; thinking: ActiveSession['thinking']; personality: string; requestedModel: string; resolvedModel: string;
    opRef?: string; nativeBrowser: boolean; brainMode: boolean; tools: GeminiLiveOptions['tools']; resolved: ResolvedGeminiKey }
  brainSession: VoiceBrainSession | null
  activeBrainController: AbortController | null
  activeBrainId: string | null
  brainPending: number
  voiceTurns: Array<VoiceBrainUtterance & { seq: number }>
  voiceTurnSeq: number
  pendingUserSpeech: string
  pendingAssistantSpeech: string
  brainConsumedSeq: number
  recentAgentUpdates: string[]
  /** The last main chat message hobkin's voice session knows of. Undefined before the session starts. */
  brainSeenMessage?: string | null
  deferredResponses: Map<string, { id: string; name: string; response: Record<string, unknown> }>
  backgroundLookups: Map<string, { name: string; fingerprint: string; controller: AbortController; startedAt: number; gen: number }>
  watchedMainDelegations: Map<string, WatchedMainDelegation>
  lastMainMessages: ObservedMainMessage[]
  latestSnapshot?: ObservedHostSnapshot

  socket: WebSocket
  live: GeminiLiveClient | null
  paused: boolean
  audioStreamEnded: boolean
  pendingAudioChunks: Buffer[]
  pendingAudioBytes: number
  upstreamActivitySeq: number
  unansweredSpeechMs: number
  unansweredSpeechTimer: ReturnType<typeof setTimeout> | null
  watchdogRotations: number
  modelTurnActive: boolean
  suppressCurrentTurn: boolean
  speaking: boolean
  playbackEndsAt: number
  userTurnInProgress: boolean
  userSpeakingUntil: number
  toolStartedAt: number
  speechMsDuringTool: number
  suppressAudioUntil: number
  blockingTools: number
  blockingToolControllers: Map<string, AbortController>
  providerCancelledTools: Set<string>
  userAbortedTools: Set<string>
  thinking: 'low' | 'medium' | 'high'
  brain?: VoiceBrainSnapshot
  context?: VoiceActiveContext
  sessionState: VoiceToolSessionState
  startedAt: number
  knownHobkins: Map<string, { state: string; title: string; turns: number; lastAt: string | null }>
  announcedKeys: Set<string>
  pendingDeliveries: Delivery[]
  flushTimer: ReturnType<typeof setTimeout> | null
  pendingReviewSync: { reviewId: string; reviewState?: VoiceActiveReviewState | null; placeKey: string } | null
  reviewSyncTimer: ReturnType<typeof setTimeout> | null
  reviewSyncGeneration: number
  reviewLoad?: { id: string; revision?: string | null; promise: Promise<VoiceReviewCache | null> }
  transcript: VoiceTranscriptSession | null
  closed: boolean
}

/**
 * Bridges authenticated `/voice` window WebSockets to Gemini Live on the host.
 * Keeps credentials strictly on the host, enforces opt-in session lifecycles,
 * and dispatches Gemini tool calls straight into Hobkin's live agent handlers.
 */
export class VoiceBridge {
  readonly leases: RemoteVoiceLeases
  private readonly seat: VoiceHostSeat
  private readonly keys: GeminiKeyStore
  private readonly settings?: VoiceSettingsFile
  private readonly transcripts?: VoiceTranscriptStore
  private readonly createLiveClient: (options: GeminiLiveOptions) => GeminiLiveClient
  private readonly log: (line: string) => void
  private readonly options: VoiceBridgeOptions
  private readonly updateFlushMs: number
  private readonly playbackTailGuardMs: number
  private readonly userQuietMs: number
  private readonly toolBargeInGraceMs: number
  private readonly reviewContextDebounceMs: number
  private readonly reloadResumeWindowMs: number
  private readonly unansweredSpeechTimeoutMs: number
  private recentReloadHandle: { caller: string; generation: number; handle: string; key: string; savedAt: number } | null = null
  private localReservation?: {lease:VoiceLease<LocalVoicePrincipal>;until:number;timer:ReturnType<typeof setTimeout>}
  private active: ActiveSession | null = null
  private remoteDirect?: import('../remote/ephemeral.ts').DirectVoiceSession
  private remoteLive?: {
    /** The lists the phone follows look at this Mac again. */
    changed?: () => void
    principal: RemoteVoicePrincipal
    sendAgentsSnapshot: (agents: readonly RemoteAgentRow[]) => void
    queueUpdate?: (row: Record<string, unknown>) => void
    flushUpdates?: () => Promise<void>
  }
  private remoteAgentStates = new Map<string,string>()

  constructor(options: VoiceBridgeOptions) {
    this.leases = options.leases ?? new RemoteVoiceLeases()
    this.options = options
    this.seat = options.seat
    this.keys = options.keys ?? new GeminiKeyStore()
    this.settings = options.settings
    this.transcripts = options.transcripts
    this.createLiveClient = options.createLiveClient ?? ((liveOptions) => new GeminiLiveClient(liveOptions))
    this.log = options.log ?? (() => {})
    this.updateFlushMs = options.updateFlushMs ?? UPDATE_FLUSH_QUIET_MS
    this.playbackTailGuardMs = options.playbackTailGuardMs ?? Math.min(PLAYBACK_TAIL_GUARD_MS, this.updateFlushMs)
    this.userQuietMs = options.userQuietMs ?? USER_SPEECH_QUIET_MS
    this.toolBargeInGraceMs = options.toolBargeInGraceMs ?? TOOL_BARGE_IN_GRACE_MS
    this.reviewContextDebounceMs = options.reviewContextDebounceMs ?? REVIEW_CONTEXT_DEBOUNCE_MS
    this.reloadResumeWindowMs = options.reloadResumeWindowMs ?? RELOAD_RESUME_WINDOW_MS
    this.unansweredSpeechTimeoutMs = options.unansweredSpeechTimeoutMs ?? UNANSWERED_SPEECH_TIMEOUT_MS
  }

  /** Resolve only after a pinned hello verifies; provider credentials never enter peer controls. */
  async resolveRemoteProvider() {
    const saved = this.settings?.readRaw()
    if (saved?.enabled === false) throw Error('Voice disabled')
    return this.keys.resolve(saved?.opRef)
  }

  async openRemote(channel: import('../remote/runtime.ts').SessionOptions, provider: ResolvedGeminiKey) {
    const { DirectVoiceSession } = await import('../remote/ephemeral.ts')
    const { RelayAudioSession } = await import('../remote/audio.ts')
    const p = channel.lease.principal, current = () => requireLivePrincipal(p), baseSeat = this.options.remoteSeat
    current()
    if (!baseSeat) throw Error('Restricted voice seat unavailable')
    channel = { ...channel, notices: !!baseSeat.phone?.notices, conferences: () => !!baseSeat.phone?.conferences }
    const saved = this.settings?.readRaw()
    const voice = saved?.voice ?? VOICE_NAME_DEFAULT
    const thinking = saved?.thinking ?? VOICE_THINKING_DEFAULT
    const personality = sanitizeVoicePersonality(saved?.personality)
    const model = resolveVoiceModelPath(VOICE_MODEL_DEFAULT, provider.model)
    const remoteChatHistory: Array<{ role: 'user' | 'assistant'; text: string }> = []
    let remoteBrainPromise: Promise<VoiceBrainSession | null> | null = null
    let remoteBrainSession: VoiceBrainSession | null = null
    p.signal.addEventListener('abort', () => {
      remoteChatHistory.length = 0
      remoteBrainSession?.dispose()
      remoteBrainSession = null
      remoteBrainPromise = null
    }, { once: true })

    const fullAccess = this.options.ownerFullRemoteAccess === true
    const fullBrain = fullAccess ? await gatherVoiceBrainSnapshot(this.seat) : null
    const brain = fullBrain ?? (await gatherVoiceBrainSnapshot(baseSeat, undefined, undefined, p))
    current()
    const ownerThinkTool = VOICE_BRAIN_FRONT_DECLARATIONS.find((t) => t.name === 'think')!
    const tools = fullAccess && channel.lease.mode === 'relay_audio'
      ? [ownerThinkTool]
      : voiceToolDeclarations(false, p).filter((t) =>
          channel.hasRestrictedExecutor || !['send_main_chat', 'start_scoped_agent'].includes(t.name)
        )
    const ownerSound = sanitizeVoicePersonality(personality)
    const ownerName = brain.userName ? `${brain.userName}’s` : 'the user’s'
    const systemInstruction = fullAccess && channel.lease.mode === 'relay_audio'
      ? [
          voicePresetOf(voice).direction,
          `WHAT YOU ARE: the live voice channel on ${ownerName} iPhone connected directly to hobkin on their Mac. You carry their words to hobkin and hobkin’s words back. You are not the one who thinks or acts—hobkin is.`,
          ownerSound ? `HOW YOU SOUND (tone, accent, and pace only):\n${ownerSound}` : '',
          [
            'EACH TIME THE USER SPEAKS:',
            '1. "Stop", "wait", "hold on", "quiet": say nothing and listen.',
            '2. A quick hello, thank you, or "can you hear me?": answer in a few words.',
            '3. EVERYTHING ELSE (any question, agent command, message, status check, file/code/email/calendar/memory request, or task): call `think` immediately with the user’s exact words. Right after calling `think`, say ONE short acknowledgement like "One second." or "Checking." and stop.',
          ].join('\n'),
          'WHEN `[BRAIN REPLY]` ARRIVES: read what follows it aloud, word for word and complete, in your voice. Add nothing before or after it and never say the bracketed labels.',
          'NEVER claim you cannot access something on the Mac: always call `think`.',
          'NOT FOR YOU: stay completely silent when speech is not meant for you (background voices, TV, pets, or thinking aloud).',
          'Speak the language the user speaks.',
        ].filter(Boolean).join('\n\n')
      : buildVoiceSystemInstruction(undefined, brain, voice, undefined, { principal: p })

    const ownerSessionState: VoiceToolSessionState = {}
    const ensureRemoteBrain = async (): Promise<VoiceBrainSession | null> => {
      current()
      if (!this.options.createBrain || !p.grants.includes('chat')) return null
      if (!remoteBrainPromise) {
        remoteBrainPromise = this.options
          .createBrain(
            fullAccess
              ? {
                  thinking,
                  personality: [voicePresetOf(voice).direction, personality].filter(Boolean).join('\n'),
                  brain,
                  sessionState: ownerSessionState,
                  seat: this.seat,
                  emitEvent: () => {},
                  nativeBrowser: this.seat.nativeBrowserEnabled?.() ?? true,
                }
              : {
                  thinking,
                  personality,
                  brain,
                  sessionState: {},
                  seat: sessionSeat,
                  emitEvent: () => {},
                  nativeBrowser: false,
                  remotePrincipal: p,
                  remoteHasRestrictedExecutor: channel.hasRestrictedExecutor === true,
                  remoteExecuteTool: (name, args, signal) =>
                    execute(p, name, args, signal ?? p.signal, /* insideBrain */ true),
                },
          )
          .then((created) => {
            if (p.signal.aborted) {
              created?.dispose()
              return null
            }
            remoteBrainSession = created
            return created
          })
          .catch((error) => {
            this.log(
              `Remote voice brain failed: ${redactSecret(error instanceof Error ? error.message : String(error))}`,
            )
            remoteBrainPromise = null
            return null
          })
      }
      return remoteBrainPromise
    }

    const askRemoteCompanion = async (request: string, signal?: AbortSignal): Promise<{ answer: string }> => {
      current()
      if (!p.grants.includes('chat')) throw Error('Chat scope required')
      const turnSignal = signal ? AbortSignal.any([p.signal, signal]) : p.signal
      turnSignal.throwIfAborted()
      const brainSession = await ensureRemoteBrain()
      current()
      turnSignal.throwIfAborted()
      if (!brainSession) throw Error('Remote companion brain unavailable')
      const recent = remoteChatHistory.slice(-8)
      const out = await brainSession.ask({
        request,
        verbatimTurns: [{ role: 'user', text: request }],
        recentHistory: recent,
        signal: turnSignal,
      })
      current()
      turnSignal.throwIfAborted()
      const safeAnswer = redactSecret(out.answer).trim().slice(0, 8000)
      if (!safeAnswer) throw Error('Empty companion answer')
      remoteChatHistory.push({ role: 'user', text: request.slice(0, 512) })
      remoteChatHistory.push({ role: 'assistant', text: safeAnswer.slice(0, 512) })
      while (remoteChatHistory.length > 16) remoteChatHistory.shift()
      return { answer: safeAnswer }
    }

    const sessionSeat: VoiceHostSeat = {
      ...baseSeat,
      readRemoteChat: async (principal) => {
        requireLivePrincipal(principal)
        const base = (await baseSeat.readRemoteChat?.(principal)) ?? []
        return [...base, ...remoteChatHistory].slice(-8)
      },
      askRemoteBrain: async (request, principal, signal) => {
        requireLivePrincipal(principal)
        if (principal !== p) throw Error('Wrong principal')
        return askRemoteCompanion(request, signal)
      },
    }

    const execute = async (
      principal: RemoteVoicePrincipal,
      name: string,
      args: Record<string, unknown>,
      signal: AbortSignal,
      insideBrain = false,
    ) => {
      current()
      signal.throwIfAborted()
      if (principal !== p || !tools.some((t) => t.name === name)) throw Error('Tool not granted')
      if (insideBrain && name === 'think') throw Error('Recursive think not admitted')
      if (fullAccess && name === 'think') {
        const request = typeof args.request === 'string' ? args.request.trim() : ''
        if (!request) throw Error('Empty voice request')
        const { answer } = await askRemoteCompanion(request, signal)
        current()
        signal.throwIfAborted()
        return { answer }
      }
      if (['answer_action_item', 'send_main_chat', 'start_scoped_agent'].includes(name)) {
        if (!channel.requestApproval) throw Error('Restricted executor unavailable')
        return { approval_required: true, ...await channel.requestApproval(name, args, signal) }
      }
      const result = await executeVoiceTool(sessionSeat, name, args, undefined, { principal: p, signal })
      current()
      signal.throwIfAborted()
      return result.output
    }

    const phone = p.grants.includes('agents_read') ? baseSeat.phone : undefined
    /** Calls back whenever something on this Mac changed, for as long as this session lives. */
    const onHostChange = (changed: () => void) => {
      if (this.remoteLive?.principal === p) this.remoteLive.changed = changed
    }

    const pushInitialAgents = (sendAgentsSnapshot: (agents: readonly RemoteAgentRow[]) => void) => {
      if (!p.grants.includes('agents_read') || !baseSeat.listRemoteAgents) return
      void baseSeat
        .listRemoteAgents(p)
        .then((rows) => {
          if (p.signal.aborted || !rows.length) return
          try {
            sendAgentsSnapshot(phone?.rows(rows) ?? rows)
          } catch {
            /* Lease ended before initial snapshot */
          }
        })
        .catch(() => {})
    }

    const readPreview = async (agentId: string) => {
      current()
      if (!p.grants.includes('agents_read') || !baseSeat.readRemoteConversationPreview) return null
      return baseSeat.readRemoteConversationPreview(agentId, p)
    }

    const sendToAgent = async (agentId: string, text: string, images?: readonly string[], more?: { messageId?: string; report?: string }) => {
      current()
      if (!p.grants.includes('chat') || !p.grants.includes('agents_read') || !baseSeat.sendRemoteAgentMessage) {
        throw Error('Agent messaging unavailable')
      }
      const receipt = await baseSeat.sendRemoteAgentMessage(agentId, text, p, images, more)
      current()
      const liveEntry = this.remoteLive
      if (liveEntry && liveEntry.principal === p) {
        pushInitialAgents(liveEntry.sendAgentsSnapshot)
      }
      return receipt
    }

    const startAgent = async (args: Parameters<NonNullable<VoiceHostSeat['startRemoteAgent']>>[0]) => {
      current()
      if (!p.grants.includes('chat') || !p.grants.includes('agents_read') || !baseSeat.startRemoteAgent) {
        throw Error('Agent launch unavailable')
      }
      const started = await baseSeat.startRemoteAgent(args, p)
      current()
      const liveEntry = this.remoteLive
      if (liveEntry && liveEntry.principal === p) {
        pushInitialAgents(liveEntry.sendAgentsSnapshot)
      }
      return started
    }

    const attachImage = async (args: { agentId: string; name: string; mime: string; bytes: Buffer }) => {
      current()
      if (!p.grants.includes('chat') || !p.grants.includes('agents_read') || !baseSeat.attachRemoteImage) {
        throw Error('Image attachment unavailable')
      }
      return baseSeat.attachRemoteImage(args, p)
    }

    if (channel.lease.mode === 'gemini_ephemeral') {
      if (provider.source === 'proxy' || provider.headers || provider.wsUrl || provider.authMode === 'bearer') {
        throw Error('Private provider')
      }
      const direct = new DirectVoiceSession({
        ...channel,
        fetch: this.options.mintFetch,
        key: provider.apiKey,
        setup: {
          model: model.startsWith('models/') ? model : `models/${model}`,
          voice: voicePresetOf(voice).geminiVoice,
          systemInstruction,
          tools,
        },
        executeTool: execute,
      })
      await direct.start()
      current()
      const liveEntry: NonNullable<VoiceBridge['remoteLive']> = {
        principal: p,
        sendAgentsSnapshot: (rows: readonly RemoteAgentRow[]) => direct.sendAgentsSnapshot(rows),
        queueUpdate: (row: Record<string, unknown>) => direct.queueUpdate(row),
        flushUpdates: () => direct.flushUpdates(),
      }
      this.remoteDirect = direct
      this.remoteLive = liveEntry
      this.remoteAgentStates.clear()
      p.signal.addEventListener('abort', () => {
        if (this.remoteDirect === direct) {
          this.remoteDirect = undefined
        }
        if (this.remoteLive === liveEntry) {
          this.remoteLive = undefined
          this.remoteAgentStates.clear()
        }
      }, { once: true })
      return {
        receiveBinary: (data: Uint8Array) => direct.receiveBinary(data),
        askChat: (text: string, signal?: AbortSignal) => askRemoteCompanion(text, signal).then((r) => r.answer),
        readPreview,
        sendToAgent,
        startAgent,
        attachImage,
        phone,
        onHostChange,
        onLive: () => pushInitialAgents(liveEntry.sendAgentsSnapshot),
      }
    }
    const { WebSocket: ProviderSocket } = await import('ws')
    current()
    let live: GeminiLiveClient | null = null, providerSocket: WebSocket | null = null
    let closedSession = false
    let pendingUserTranscript = ''
    let pendingModelTranscript = ''
    const used = new Set<string>(), calls = new Map<string, AbortController>()
    const end = () => {
      if (this.leases.isCurrent(channel.lease)) this.leases.release(channel.lease)
    }
    const flushTranscript = (role: 'You' | 'Hobkin') => {
      const text = (role === 'You' ? pendingUserTranscript : pendingModelTranscript).trim()
      if (role === 'You') pendingUserTranscript = ''
      else pendingModelTranscript = ''
      if (!text) return
      try {
        current()
        session.sendCompanionUpdate(`${role}: ${redactSecret(text).slice(0, 900)}`)
      } catch { /* lease ended */ }
    }
    const resetUpstream = (which?: GeminiLiveClient | null) => {
      if (which && live !== which) return
      for (const c of calls.values()) c.abort()
      calls.clear()
      pendingUserTranscript = ''
      pendingModelTranscript = ''
      const currentClient = live
      live = null
      providerSocket = null
      try {
        currentClient?.close()
      } catch { /* already closed */ }
    }
    const guarded = (work: () => void) => {
      try {
        current()
        work()
      } catch {
        end()
      }
    }
    const dispatch = async (call: GeminiToolCall) => {
      current()
      if (used.size >= 4096 || calls.size >= 8 || !call.id || call.id.length > 128) {
        end()
        return
      }
      if (used.has(call.id)) return
      used.add(call.id)
      // Non-blocking full Mac VoiceBrain dispatch (same architecture as desktop Voice Mode):
      // return `{ status: 'thinking' }` immediately so Gemini acknowledges with zero lag,
      // then deliver `[BRAIN REPLY]` into live speech as soon as Hobkin finishes.
      if (fullAccess && call.name === 'think') {
        const request = typeof call.args.request === 'string' ? call.args.request.trim() : ''
        if (!request) {
          live?.sendToolResponses([{ id: call.id, name: call.name, response: { status: 'ignored' } }])
          return
        }
        const controller = new AbortController()
        calls.set(call.id, controller)
        live?.sendToolResponses([{ id: call.id, name: call.name, response: { status: 'thinking' } }])
        try {
          const { answer } = await askRemoteCompanion(request, controller.signal)
          current()
          if (!controller.signal.aborted && live?.isReady) {
            live.sendUserText(
              [
                '[BRAIN REPLY]',
                answer,
                '[END OF REPLY] Read the reply above aloud now, word for word and complete. Add nothing, and never say the labels.',
              ].join('\n'),
            )
          }
        } catch (error) {
          this.log(
            `Remote owner voice brain failed: ${redactSecret(error instanceof Error ? error.message : String(error))}`,
          )
          if (!controller.signal.aborted && live?.isReady) {
            live.sendUserText(
              '[BRAIN REPLY]\nSorry, I hit an error checking that on your Mac. Try asking again.\n[END OF REPLY] Read the reply above aloud now, word for word.',
            )
          }
        } finally {
          calls.delete(call.id)
        }
        return
      }
      const controller = new AbortController()
      calls.set(call.id, controller)
      try {
        const response = await execute(p, call.name, call.args, controller.signal)
        current()
        if (!controller.signal.aborted) live?.sendToolResponses([{ id: call.id, name: call.name, response }])
      } catch (error) {
        this.log(
          `Remote voice tool ${call.name} failed: ${redactSecret(error instanceof Error ? error.message : String(error))}`,
        )
        guarded(() => {
          if (!controller.signal.aborted) {
            live?.sendToolResponses([{ id: call.id, name: call.name, response: { status: 'denied' } }])
          }
        })
      } finally {
        calls.delete(call.id)
      }
    }
    const spawnUpstream = (): GeminiLiveClient => {
      current()
      let created: GeminiLiveClient | null = null
      const client = this.createLiveClient({
        ...provider,
        model,
        voice,
        systemInstruction,
        tools,
        enableSessionResumption: false,
        createSocket: (url, options) =>
          providerSocket = new ProviderSocket(url, {
            ...options,
            perMessageDeflate: false,
            maxPayload: 1024 * 1024,
            handshakeTimeout: 10000,
          }),
        callbacks: {
          onSetupComplete: () => guarded(() => session.upstreamReady()),
          onAudio: (data) =>
            guarded(() => {
              this.leases.heard(p)
              session.upstreamAudio(data)
            }),
          onInterrupted: () =>
            guarded(() => {
              flushTranscript('Hobkin')
              session.upstreamInterrupt()
            }),
          onInputTranscript: (text, finished) =>
            guarded(() => {
              if (text) pendingUserTranscript += text
              if (finished) flushTranscript('You')
            }),
          onOutputTranscript: (text) =>
            guarded(() => {
              if (pendingUserTranscript.trim()) flushTranscript('You')
              if (text) pendingModelTranscript += text
            }),
          onTurnComplete: () =>
            guarded(() => {
              flushTranscript('You')
              flushTranscript('Hobkin')
            }),
          onToolCalls: (list) =>
            guarded(() => {
              flushTranscript('You')
              for (const call of list) void dispatch(call).catch(end)
            }),
          onToolCallCancelled: (ids) =>
            guarded(() => {
              for (const id of ids) calls.get(id)?.abort()
            }),
          // Never tear down the Mac-to-iPhone E2EE link on upstream Gemini idle/timeout/goAway;
          // reset cleanly so the next audio frame transparently reconnects upstream.
          onError: (msg) => {
            this.log(`Remote voice upstream error: ${redactSecret(msg)}`)
            resetUpstream(created)
          },
          onClose: (code, reason) => {
            this.log(`Remote voice upstream closed (${code}): ${redactSecret(reason || 'normal')}`)
            resetUpstream(created)
          },
          onGoAway: () => resetUpstream(created),
        },
      })
      created = client
      live = client
      return client
    }
    const session: InstanceType<typeof RelayAudioSession> = new RelayAudioSession({
      ...channel,
      codec: 'pcm16',
      provider,
      connectUpstream: () => {
        spawnUpstream()
        return {
          get isReady() {
            return live?.isReady ?? false
          },
          wake: () => {
            if (closedSession || p.signal.aborted || live) return
            try {
              spawnUpstream()
            } catch { /* lease ended */ }
          },
          sendAudioPcm16: (data: Uint8Array) => {
            this.leases.heard(p)
            if (!live) return
            if ((providerSocket?.bufferedAmount ?? 0) < 64 * 1024) live.sendAudioPcm16(data)
          },
          interrupt: () => live?.sendAudioStreamEnd(),
          close: () => {
            closedSession = true
            used.clear()
            resetUpstream()
          },
        }
      },
    })
    await session.start()
    current()
    const liveEntry: NonNullable<VoiceBridge['remoteLive']> = {
      principal: p,
      sendAgentsSnapshot: (rows: readonly RemoteAgentRow[]) => session.sendAgentsSnapshot(rows),
    }
    this.remoteLive = liveEntry
    this.remoteAgentStates.clear()
    p.signal.addEventListener('abort', () => {
      if (this.remoteLive === liveEntry) {
        this.remoteLive = undefined
        this.remoteAgentStates.clear()
      }
    }, { once: true })
    return {
      receiveBinary: (data: Uint8Array) => session.receiveBinary(data),
      askChat: (text: string, signal?: AbortSignal) => askRemoteCompanion(text, signal).then((r) => r.answer),
      readPreview,
      sendToAgent,
      startAgent,
      attachImage,
      phone,
      onHostChange,
      onLive: () => pushInitialAgents(liveEntry.sendAgentsSnapshot),
    }
  }

  /** True while a session is open: a call here or on the phone, or the phone following its messages. */
  get isActive(): boolean {
    return this.leases.active !== null
  }

  /** True while someone talks, so the host auto-reloader does not cut off a live call. */
  get isTalking(): boolean {
    return this.leases.isTalking
  }

  reserveLocal(caller: string, currentLeaseId: string): void {
    const active = this.leases.active
    if (!active || active.principal.kind !== 'remote' || active.id !== currentLeaseId) {
      throw Error('Remote lease changed')
    }
    const lease = this.leases.takeOverLocal(caller)
    const timer = setTimeout(() => {
      if (this.localReservation?.lease === lease) {
        this.localReservation = undefined
        if (this.leases.isCurrent(lease)) this.leases.release(lease)
      }
    }, 5000)
    timer.unref()
    this.localReservation = { lease, until: Date.now() + 5000, timer }
  }

  handleConnection(socket: WebSocket, caller = 'embedded-local-window'): void {
    const reserved=this.localReservation
    if(reserved && (!this.leases.isCurrent(reserved.lease) || Date.now()>=reserved.until)){
      clearTimeout(reserved.timer);this.localReservation=undefined;if(this.leases.isCurrent(reserved.lease))this.leases.release(reserved.lease)
    }
    let lease:VoiceLease<LocalVoicePrincipal>
    if(this.localReservation?.lease.principal.caller===caller){lease=this.localReservation.lease;clearTimeout(this.localReservation.timer);this.localReservation=undefined}
    else if(this.leases.active?.principal.kind==='local' && this.leases.active.principal.caller===caller){lease=this.leases.takeOverLocal(caller)}
    else if(this.leases.isTalking){socket.close(4009,'Voice busy');return}
    // The phone only follows its messages. That never keeps the user from talking on this Mac.
    else if(this.leases.active)lease=this.leases.takeOverLocal(caller)
    else lease=this.leases.acquireLocal(caller)
    const session: ActiveSession = {
      socket, lease,
      sessionGeneration: 0, liveGeneration: 0, resumptionHandle: null, goAwayPending: false,
      reconnecting: false, reconnectAttempts: 0, connectedAt: 0, failed: false, proxyRefreshedForReconnect: false,
      healthyTimer: null, goAwayGraceTimer: null, reconnectTimer: null,
      brainSession: null, activeBrainController: null, activeBrainId: null, brainPending: 0,
      voiceTurns: [], voiceTurnSeq: 0, pendingUserSpeech: '', pendingAssistantSpeech: '', brainConsumedSeq: 0, recentAgentUpdates: [],
      deferredResponses: new Map(), backgroundLookups: new Map(),
      watchedMainDelegations: new Map(), lastMainMessages: [],
      live: null,
      paused: false,
      audioStreamEnded: false,
      pendingAudioChunks: [],
      pendingAudioBytes: 0,
      upstreamActivitySeq: 0,
      unansweredSpeechMs: 0,
      unansweredSpeechTimer: null,
      watchdogRotations: 0,
      modelTurnActive: false,
      suppressCurrentTurn: false,
      speaking: false,
      playbackEndsAt: 0,
      userTurnInProgress: false,
      userSpeakingUntil: 0,
      toolStartedAt: 0,
      speechMsDuringTool: 0,
      suppressAudioUntil: 0,
      blockingTools: 0,
      blockingToolControllers: new Map(),
      providerCancelledTools: new Set(),
      userAbortedTools: new Set(),
      thinking: VOICE_THINKING_DEFAULT,
      sessionState: {},
      startedAt: Date.now(),
      knownHobkins: new Map(),
      announcedKeys: new Set(),
      pendingDeliveries: [],
      flushTimer: null,
      pendingReviewSync: null,
      reviewSyncTimer: null,
      reviewSyncGeneration: 0,
      transcript: null,
      closed: false,
    }
    this.active = session
    lease.principal.signal.addEventListener('abort', () => this.teardown(session, 'Voice lease ended'), {once: true})

    socket.on('message', (data: RawData, isBinary: boolean) => {
      if (session.closed) return
      if (isBinary) {
        this.handleBinaryAudio(session, data)
      } else {
        void this.handleControl(session, data)
      }
    })

    socket.on('close', () => {
      this.teardown(session, 'Window closed voice socket')
    })

    socket.on('error', () => {
      this.teardown(session, 'Window voice socket error')
    })
  }

  close(): void {
    clearTimeout(this.localReservation?.timer);this.localReservation=undefined
    this.recentReloadHandle = null
    if (this.active) this.teardown(this.active, 'Host closing', 1012)
    if (this.leases.active) this.leases.release(this.leases.active)
    this.keys.clear()
  }

  /** Something the phone's lists were waiting for has been read. */
  phoneListsChanged(): void {
    this.remoteLive?.changed?.()
  }

  /**
   * Observes live Hobkin host state transitions while a voice session is open.
   * Only interactive durable hobkin agents finishing a live turn queue proactive updates
   * (delivered at quiet turn boundaries). Routines, short schedules, dream jobs, work runs,
   * and raw `snapshot.runs` never interrupt Voice Mode.
   */
  observeHostState(snapshot: ObservedHostSnapshot | null | undefined): void {
    const remoteLive = this.remoteLive
    remoteLive?.changed?.()
    if (remoteLive && snapshot) {
      if (remoteLive.principal.grants.includes('agents_read')) {
        try {
          const projected = projectSnapshotAgents(remoteLive.principal, snapshot)
          remoteLive.sendAgentsSnapshot(this.options.remoteSeat?.phone?.rows(projected) ?? projected)
        } catch {
          /* stale grant or lease closed */
        }
      }
      if (remoteLive.queueUpdate && snapshot.hobkins) {
        const latest = new Map<string, string>()
        for (const row of snapshot.hobkins.slice(0, 128)) {
          if (!visibleMetadata(row) || !row.state || !/^[a-f0-9]{8}$/.test(row.id)) continue
          latest.set(row.id, row.state)
          if (this.remoteAgentStates.has(row.id) && this.remoteAgentStates.get(row.id) !== row.state) {
            try {
              remoteLive.queueUpdate({
                kind: 'agent_status',
                id: row.id,
                title: displayLabel(row.title, `Agent ${row.id.slice(0, 8)}`),
                state: row.state,
              })
            } catch {
              /* stale grant */
            }
          }
        }
        this.remoteAgentStates = latest
        void remoteLive.flushUpdates?.().catch(() => {})
      }
    }
    const session = this.active
    if (!session || session.closed || session.failed || !snapshot) return
    if (session.agent) {
      if (!Array.isArray(snapshot.hobkins)) return
      const row = snapshot.hobkins.find(h => h.id === session.agent?.id)
      if (!row || !isLocalVoiceChat(row)) {
        this.sendEvent(session, { type: 'error', message: 'This agent is no longer available.' })
        this.teardown(session, 'Agent unavailable')
        return
      }
      session.agent.observe(row)
      return
    }
    if (!session.startOptions) return
    session.latestSnapshot = snapshot
    if (Array.isArray(snapshot.messages)) {
      session.lastMainMessages = [...snapshot.messages]
    }
    if (session.watchedMainDelegations.size > 0) {
      this.checkWatchedMainDelegations(session, snapshot)
    }

    if (Array.isArray(snapshot.hobkins)) {
      for (const h of snapshot.hobkins) {
        if (!h?.id) continue
        // Never interrupt Voice Mode for background/dream-origin hobkins.
        if (h.origin && h.origin !== 'user') continue
        const state = h.state ?? 'waiting'
        const title = h.title?.trim() || h.id
        const turns = typeof h.turns === 'number' ? h.turns : 0
        const lastAt = typeof h.last?.at === 'string' ? h.last.at : null
        const prev = session.knownHobkins.get(h.id)

        const lastMs = lastAt ? Date.parse(lastAt) : Number.NaN
        const transitionedFromWorking = prev?.state === 'working' && state === 'waiting'
        const brandNewCompletedTurn =
          prev !== undefined && state === 'waiting' && lastAt !== null && lastAt !== prev.lastAt && turns >= prev.turns
        const newlySpawnedAndFinished =
          prev === undefined &&
          state === 'waiting' &&
          turns > 0 &&
          lastAt !== null &&
          Number.isFinite(lastMs) &&
          lastMs >= session.startedAt

        session.knownHobkins.set(h.id, { state, title, turns, lastAt })

        if (transitionedFromWorking || brandNewCompletedTurn || newlySpawnedAndFinished) {
          const dedupeKey = `hobkin:${h.id}:${turns}:${lastAt ?? state}`
          if (!session.announcedKeys.has(dedupeKey)) {
            session.announcedKeys.add(dedupeKey)
            void this.enqueueHobkinFinishedUpdate(session, h.id, title, h.last?.status, h.last?.said)
          }
        }
      }
    }
  }

  private async enqueueHobkinFinishedUpdate(
    session: ActiveSession,
    id: string,
    title: string,
    lastStatus?: string,
    lastSaid?: string,
  ): Promise<void> {
    const gen = session.sessionGeneration
    let snippet = lastSaid?.trim() ?? ''
    let status = lastStatus ?? 'completed'
    try {
      const read = await this.seat.readHobkin(id)
      const latest = read.turns.at(-1)
      if (latest) {
        status = latest.status || status
        snippet = (latest.error || latest.answer || snippet).trim()
      }
    } catch {
      // Fall back to snapshot summary when readHobkin is unavailable.
    }
    if (session.closed || session.sessionGeneration !== gen) return
    const trimmed = snippet.length > 380 ? `${snippet.slice(0, 379)}…` : snippet
    const hasQuestion = /\?/.test(trimmed)
    const detail = trimmed
      ? `Agent "${title}" (id: ${id}) finished its turn (${status}${hasQuestion ? ', appears to have a question/decision for the user' : ''}). Latest reply: "${trimmed}"`
      : `Agent "${title}" (id: ${id}) finished its turn (${status}) and is waiting.`
    const text = redactSecret(detail, session.startOptions?.resolved.apiKey)
    session.recentAgentUpdates.push(text)
    if (session.recentAgentUpdates.length > MAX_AGENT_UPDATES_FOR_BRAIN) session.recentAgentUpdates.shift()
    // The channel only says who finished. What it means is hobkin's to tell, and hobkin has the details above.
    const spoken = session.startOptions?.brainMode ? `Agent "${title}" finished${hasQuestion ? ' and asks a question' : ''}.` : text
    this.enqueueDelivery(session, { kind: 'agent', id, text: spoken, transcriptText: spoken })
  }

  private flushPendingSpeech(session: ActiveSession, role?: 'user' | 'assistant'): void {
    const push = (r: 'user' | 'assistant', raw: string) => {
      const text = raw.trim()
      if (!text) return
      const last = session.voiceTurns.at(-1)
      if (last && last.role === r && last.seq > session.brainConsumedSeq) {
        last.text = `${last.text} ${text}`
      } else {
        const seq = ++session.voiceTurnSeq
        session.voiceTurns.push({ seq, role: r, text })
        if (session.voiceTurns.length > MAX_VOICE_TURNS) {
          session.voiceTurns.shift()
        }
      }
    }
    if (!role || role === 'user') {
      if (session.pendingUserSpeech) {
        push('user', session.pendingUserSpeech)
        session.pendingUserSpeech = ''
      }
    }
    if (!role || role === 'assistant') {
      if (session.pendingAssistantSpeech) {
        push('assistant', session.pendingAssistantSpeech)
        session.pendingAssistantSpeech = ''
      }
    }
  }

  private enqueueDelivery(session: ActiveSession, delivery: Delivery): void {
    const newPriority =
      (delivery.kind === 'brain' && !session.pendingDeliveries.some(item => item.kind === 'brain')) ||
      (delivery.kind === 'companion' && !session.pendingDeliveries.some(item => item.kind === 'companion' || item.kind === 'brain'))
    session.pendingDeliveries.push(delivery)
    if (delivery.kind === 'agent' && session.pendingDeliveries.filter(item => item.kind === 'agent').length > 12) {
      session.pendingDeliveries.splice(session.pendingDeliveries.findIndex(item => item.kind === 'agent'), 1)
    }
    if (!session.flushTimer || newPriority) this.scheduleDeliveryFlush(session)
  }

  private cancelDeliveryFlush(session: ActiveSession): void {
    if (session.flushTimer) clearTimeout(session.flushTimer)
    session.flushTimer = null
  }

  private scheduleDeliveryFlush(session: ActiveSession): void {
    this.cancelDeliveryFlush(session)
    if (session.closed || session.paused || session.failed) return
    if (session.agent ? !session.agent.readyToRead : !session.pendingDeliveries.length) return
    const hasBrain = session.pendingDeliveries.some(item => item.kind === 'brain')
    const companion = !hasBrain && session.pendingDeliveries.some(item => item.kind === 'companion')
    const quiet = hasBrain
      ? (this.options.brainFlushMs ?? BRAIN_FLUSH_QUIET_MS)
      : companion
        ? (this.options.companionFlushMs ?? 150)
        : this.updateFlushMs
    const playbackWait = session.playbackEndsAt > 0 ? session.playbackEndsAt + this.playbackTailGuardMs - Date.now() : 0
    session.flushTimer = setTimeout(() => {
      session.flushTimer = null
      if (session.closed || session.paused || session.failed) return
      const live = session.live
      const stillPlaying = session.playbackEndsAt > 0 && Date.now() < session.playbackEndsAt + this.playbackTailGuardMs
      if (session.speaking || stillPlaying || session.suppressCurrentTurn || session.blockingTools || !live?.isReady || Date.now() < session.userSpeakingUntil) {
        this.scheduleDeliveryFlush(session)
        return
      }
      // The provider need not send turnComplete for ambient noise or an interrupted utterance.
      session.userTurnInProgress = false
      if (session.agent) {
        const passage = session.agent.beginReading()
        if (passage) {
          live.sendUserText(passage)
          session.transcript?.recordProactiveUpdate(1, passage, 'agent')
        }
        return
      }
      const kind: Delivery['kind'] = hasBrain ? 'brain' : companion ? 'companion' : 'agent'
      const batch = session.pendingDeliveries.filter(d => d.kind === kind)
      const payload =
        kind === 'brain'
          ? [
              '[BRAIN REPLY]',
              ...batch.map(d => d.text),
              '[END OF REPLY] Read the reply above aloud now, word for word and complete. Add nothing, and never say the labels.',
            ].join('\n')
          : [
              companion ? '[COMPANION RESULT]' : '[LIVE AGENT UPDATE]',
              ...batch.map(d => d.text),
              companion
                ? 'Share the chat reply aloud in 1 to 3 concise plain sentences in character. If it failed, timed out or was cancelled, report that honestly. Never read internal framing labels.'
                : session.startOptions?.brainMode
                  ? 'Say that in one short sentence and add nothing. Never say the label.'
                  : 'Briefly share the key result or question in one short sentence; do not read the internal label.',
            ].join('\n')
      session.suppressCurrentTurn = false
      session.suppressAudioUntil = 0
      live.sendUserText(payload)
      // sendUserText can synchronously report a socket failure. Keep the batch for the replacement connection.
      if (session.live === live && live.isReady) {
        session.pendingDeliveries = session.pendingDeliveries.filter(d => !batch.includes(d))
        session.transcript?.recordProactiveUpdate(batch.length, payload, kind === 'brain' ? 'companion' : kind)
      }
      this.scheduleDeliveryFlush(session)
    }, Math.max(1, quiet, session.userSpeakingUntil - Date.now(), playbackWait))
    session.flushTimer.unref?.()
  }

  private sendEvent(session: ActiveSession, event: VoiceHostEvent): void {
    if (event.type === 'navigate') {
      session.transcript?.recordNavigate(event)
    } else if (event.type === 'reviewCursor') {
      session.transcript?.recordReviewCursor(event)
    }
    if (session.closed || session.socket.readyState !== WS_OPEN) return
    try {
      session.socket.send(JSON.stringify(event))
    } catch {
      // Socket closed concurrently.
    }
  }

  private sendAudio(session: ActiveSession, pcm24k: Buffer): void {
    if (session.closed || session.socket.readyState !== WS_OPEN) return
    try {
      session.socket.send(pcm24k, { binary: true })
    } catch {
      // Socket closed concurrently.
    }
  }

  private setPhase(session: ActiveSession, phase: VoicePhase, detail?: string): void {
    session.transcript?.recordPhase(phase, detail)
    this.sendEvent(session, { type: 'phase', phase, ...(detail ? { detail } : {}) })
  }

  private reloadKey(options: NonNullable<ActiveSession['startOptions']>): string {
    return JSON.stringify([
      options.resolvedModel,
      options.voice,
      options.personality,
      options.resolved.source,
      options.resolved.wsUrl ?? '',
    ])
  }

  private clearPendingAudio(session: ActiveSession): void {
    session.pendingAudioChunks.length = 0
    session.pendingAudioBytes = 0
  }

  private bufferReconnectAudio(session: ActiveSession, chunk: Buffer): void {
    session.pendingAudioChunks.push(chunk)
    session.pendingAudioBytes += chunk.byteLength
    while (session.pendingAudioBytes > MAX_RECONNECT_AUDIO_BYTES && session.pendingAudioChunks.length > 0) {
      const dropped = session.pendingAudioChunks.shift()!
      session.pendingAudioBytes -= dropped.byteLength
    }
  }

  private resetUpstreamWatchdog(session: ActiveSession): void {
    if (session.unansweredSpeechTimer) {
      clearTimeout(session.unansweredSpeechTimer)
      session.unansweredSpeechTimer = null
    }
    session.unansweredSpeechMs = 0
  }

  private noteUpstreamActivity(session: ActiveSession, realActivity = true): void {
    session.upstreamActivitySeq += 1
    if (realActivity) session.watchdogRotations = 0
    this.resetUpstreamWatchdog(session)
  }

  private armUpstreamWatchdog(session: ActiveSession, resetExisting = false): void {
    if (this.unansweredSpeechTimeoutMs <= 0) return
    if (session.unansweredSpeechTimer) {
      if (!resetExisting) return
      clearTimeout(session.unansweredSpeechTimer)
      session.unansweredSpeechTimer = null
    }
    const gen = session.liveGeneration
    const armedSeq = session.upstreamActivitySeq
    session.unansweredSpeechTimer = setTimeout(() => {
      session.unansweredSpeechTimer = null
      const stillPlaying = session.playbackEndsAt > 0 && Date.now() < session.playbackEndsAt + this.playbackTailGuardMs
      if (
        session.closed ||
        session.liveGeneration !== gen ||
        session.paused ||
        session.speaking ||
        stillPlaying ||
        session.reconnecting ||
        session.blockingTools > 0 ||
        session.brainPending > 0 ||
        !session.live?.isReady
      ) {
        return
      }
      if (session.upstreamActivitySeq !== armedSeq) return
      session.unansweredSpeechMs = 0
      // Cap soft watchdog rotations so intentional proactive silence never burns the reconnect budget into an error.
      if (session.watchdogRotations >= MAX_SOFT_WATCHDOG_ROTATIONS) return
      session.watchdogRotations += 1
      this.log('Voice upstream stream stopped responding after speech ended; rotating connection.')
      this.reconnect(session, 'Upstream voice stream stopped responding', false, true, true)
    }, this.unansweredSpeechTimeoutMs)
    session.unansweredSpeechTimer.unref?.()
  }

  private handleBinaryAudio(session: ActiveSession, raw: RawData): void {
    if (session.paused) return
    const buffer = Buffer.isBuffer(raw)
      ? raw
      : Array.isArray(raw)
        ? Buffer.concat(raw)
        : Buffer.from(raw as ArrayBuffer)
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_PCM_CHUNK_BYTES) return
    if (!session.live?.isReady) {
      if (session.reconnecting) this.bufferReconnectAudio(session, buffer)
      return
    }

    // Live user speech always takes priority over queued background news and can overwrite slow tools.
    const rms = pcm16BufferRms(buffer)
    const frameMs = (buffer.byteLength / 2) * 1000 / VOICE_INPUT_RATE
    const stillPlaying = session.playbackEndsAt > 0 && Date.now() < session.playbackEndsAt + this.playbackTailGuardMs
    if (rms >= SOFT_SPEECH_RMS) {
      session.userSpeakingUntil = Date.now() + this.userQuietMs
      session.userTurnInProgress = true
      this.scheduleDeliveryFlush(session)
      if (!session.speaking && !stillPlaying && session.blockingTools === 0 && session.brainPending === 0) {
        session.unansweredSpeechMs += frameMs
        if (session.unansweredSpeechMs >= UNANSWERED_SPEECH_MS) {
          // Reset the silence countdown on every spoken frame so long monologues NEVER trigger mid-sentence reconnects.
          this.armUpstreamWatchdog(session, true)
        }
      }
    }
    if (session.blockingTools > 0 && Date.now() - session.toolStartedAt >= this.toolBargeInGraceMs) {
      if (rms >= BARGE_IN_TOOL_RMS) {
        session.speechMsDuringTool += frameMs
        if (session.speechMsDuringTool >= (this.options.toolBargeInSpeechMs ?? BARGE_IN_TOOL_SPEECH_MS)) {
          session.speechMsDuringTool = 0
          // The model hears nothing until a running tool answers, so a tool the user talks over has to give way.
          this.handleUserInterrupt(session, 'barge_in')
        }
      } else {
        session.speechMsDuringTool = 0
      }
    } else {
      session.speechMsDuringTool = 0
    }

    session.live.sendAudioPcm16(buffer)
  }

  private async handleControl(session: ActiveSession, raw: RawData): Promise<void> {
    let message: VoiceClientEvent
    try {
      const text = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw)
      message = JSON.parse(text) as VoiceClientEvent
    } catch {
      this.sendEvent(session, { type: 'error', message: 'Invalid voice control message.' })
      return
    }

    if (!message || typeof message !== 'object') return
    switch (message.type) {
      case 'startAgent': {
        if (session.sessionGeneration || session.agent) return
        const { agentId, readback, voice, model, opRef, paused } = message
        if (typeof agentId !== 'string' || !HOBKIN_ID.test(agentId) || (readback !== 'brief' && readback !== 'full')) {
          this.sendEvent(session, { type: 'error', message: 'Choose a local agent for Voice over.' })
          this.teardown(session, 'Invalid voice target')
          return
        }
        session.agent = new AgentVoice(agentId, readback, {
          seat: this.seat,
          current: () => !session.closed && !session.failed && session.connectedAt > 0 && !!session.startOptions,
          emit: event => this.sendEvent(session, event),
          safe: text => this.safeCompanionText(session, text),
          wake: () => this.scheduleDeliveryFlush(session),
        })
        await this.startLive(session, { type: 'start', voice, model, opRef, paused,
          context: { screen: 'agent', openAgent: hobkinAgentId(agentId) } })
        return
      }
      case 'agentReadback':
        session.agent?.setMode(message.readback)
        return
      case 'readAgentReply':
        if (session.live?.isReady && !session.paused) session.agent?.replay()
        return
      case 'start':
        if (!session.agent) await this.startLive(session, message)
        return
      case 'context':
        if (session.agent) return
        this.syncContext(session, message.context)
        session.transcript?.recordContextChange(message.context)
        if (message.context?.openReview) {
          this.handleReviewContextChange(session, message.context.openReview, message.context.reviewState ?? null)
        }
        return
      case 'pause':
        session.paused = message.paused === true
        session.transcript?.recordPause(session.paused)
        if (session.paused) {
          if (session.agent) {
            session.agent.suspend()
            this.abortInFlightTools(session, 'user')
          }
          session.speaking = false
          session.playbackEndsAt = 0
          session.suppressCurrentTurn = false
          session.suppressAudioUntil = Date.now() + INTERRUPT_AUDIO_GUARD_MS
          this.clearPendingAudio(session)
          this.resetUpstreamWatchdog(session)
          this.scheduleDeliveryFlush(session)
          if (session.live?.isReady) {
            session.live.sendAudioStreamEnd()
            session.audioStreamEnded = true
          }
          this.setPhase(session, 'paused')
        } else {
          session.reconnectAttempts = 0
          session.proxyRefreshedForReconnect = false
          session.suppressCurrentTurn = false
          session.suppressAudioUntil = 0
          session.userTurnInProgress = false
          session.userSpeakingUntil = 0
          session.speechMsDuringTool = 0
          this.resetUpstreamWatchdog(session)
          const neededFreshStream = session.audioStreamEnded
          session.audioStreamEnded = false
          if (!session.live?.isReady) {
            if (session.reconnecting) this.setPhase(session, 'connecting', 'Reconnecting…')
            else if (session.startOptions && !session.failed) this.reconnect(session, 'Resuming voice session', false, true)
          } else if (neededFreshStream && session.resumptionHandle && !session.blockingTools) {
            // Re-open with session resumption after audioStreamEnd so Gemini Live VAD never stays wedged.
            this.reconnect(session, 'Resuming after pause', false, true)
          } else {
            this.setPhase(session, session.blockingTools > 0 ? 'thinking' : 'listening')
          }
          this.scheduleDeliveryFlush(session)
        }
        return
      case 'interrupt':
        this.handleUserInterrupt(session, 'client', { seq: message.seq, cancel: message.cancel === true })
        return
      case 'text':
        if (session.agent) return
        if (session.live?.isReady && typeof message.text === 'string' && message.text.trim()) {
          session.suppressCurrentTurn = false
          session.suppressAudioUntil = 0
          session.pendingUserSpeech = session.pendingUserSpeech
            ? `${session.pendingUserSpeech} ${message.text.trim()}`
            : message.text.trim()
          this.flushPendingSpeech(session, 'user')
          session.transcript?.recordTextInput(message.text)
          session.live?.sendUserText(message.text)
          this.setPhase(session, 'thinking')
        }
        return
      case 'stop':
        this.teardown(session, 'Stopped by user')
        return
    }
  }

  /**
   * The user talked over hobkin, or pressed a control. Either stops its voice at once. What the user asked for keeps
   * running, since talking is not cancelling: only `cancel` stops the work too.
   */
  private handleUserInterrupt(
    session: ActiveSession,
    source: 'client' | 'barge_in',
    { seq, cancel = false }: { seq?: number; cancel?: boolean } = {},
  ): void {
    const hadSpeaking = session.speaking
    session.agent?.interrupt()
    const hadActiveModelTurn = session.speaking || session.modelTurnActive
    const blockingTools = session.blockingTools
    session.speaking = false
    session.playbackEndsAt = 0
    if (!session.paused && hadActiveModelTurn && session.live?.isReady) {
      session.suppressCurrentTurn = true
      session.live.sendTurnCancel()
    }
    session.suppressAudioUntil =
      Date.now() + (hadActiveModelTurn || blockingTools > 0 ? INTERRUPT_AUDIO_GUARD_MS : IDLE_INTERRUPT_AUDIO_GUARD_MS)
    session.userSpeakingUntil = Date.now() + this.userQuietMs
    session.userTurnInProgress = true
    this.clearPendingAudio(session)
    this.resetUpstreamWatchdog(session)
    this.scheduleDeliveryFlush(session)
    session.transcript?.recordInterrupt(source, hadSpeaking, blockingTools)
    const working = source === 'client' && !cancel && blockingTools > 0
    if (!working) this.abortInFlightTools(session, 'user')
    if (cancel) {
      session.activeBrainController?.abort(new Error('Cancelled by user'))
      for (const lookup of session.backgroundLookups.values()) lookup.controller.abort(new Error('Cancelled by user'))
      for (const watch of [...session.watchedMainDelegations.values()]) {
        if (!watch.settling) this.settleWatchedMainDelegation(session, watch, 'cancelled', 'Cancelled')
      }
    }
    this.sendEvent(session, { type: 'interrupted', ...(typeof seq === 'number' ? { seq } : {}) })
    if (!session.paused && session.live?.isReady) this.setPhase(session, working ? 'thinking' : 'listening')
  }

  /** hobkin already has this request. The provider drops its open calls when the user talks over it, and that must not undo it. */
  private handedOver(session: ActiveSession, id: string): boolean {
    return session.activeBrainId === id || session.watchedMainDelegations.has(id) || session.backgroundLookups.get(id)?.name === 'ask_companion'
  }

  private abortInFlightTools(session: ActiveSession, source: 'user' | 'provider', ids?: readonly string[]): void {
    const targets = (ids ?? [...session.blockingToolControllers.keys()]).filter((id) => source === 'user' || !this.handedOver(session, id))
    if (targets.length > 0) {
      session.transcript?.recordToolCancelled(source, targets)
    }
    for (const id of targets) {
      if (source === 'provider') session.providerCancelledTools.add(id)
      else session.userAbortedTools.add(id)
      const controller = session.blockingToolControllers.get(id) ?? (source === 'provider' ? session.backgroundLookups.get(id)?.controller : undefined)
      if (controller && !controller.signal.aborted) {
        controller.abort()
      }
    }
  }

  private syncContext(session: ActiveSession, context?: VoiceActiveContext): void {
    const state = session.sessionState
    if (context?.screen !== session.context?.screen || context?.openAgent !== session.context?.openAgent || context?.openAction !== session.context?.openAction) {
      state.lastScreenChangeAt = Math.max(Date.now(), (state.lastAgentUpdatedAt ?? 0) + 1)
    }
    const progress = state.reviewProgress ??= new Map()
    const before = context?.openReview ? progress.get(context.openReview) : undefined
    for (const [id, entry] of Object.entries(context?.reviewProgress ?? {})) progress.set(id, entry)
    if (context?.openReview) {
      const id = context.openReview
      const ui = context.reviewState
      const merged = progress.get(id)
      const saved = ui?.revision && merged?.revision && ui.revision !== merged.revision ? undefined : merged
      progress.set(id, { ...saved, reviewId: id, opened: ui?.opened ?? true, reviewedStepIds: ui?.reviewedStepIds ?? saved?.reviewedStepIds ?? [],
        currentStep: ui?.step ?? saved?.currentStep, currentStepId: ui?.stepId ?? saved?.currentStepId, totalSteps: ui?.totalSteps ?? saved?.totalSteps,
        seenNodeCount: ui?.seenNodeCount ?? saved?.seenNodeCount ?? 0, savedNoteCount: ui?.savedNoteCount ?? saved?.savedNoteCount ?? 0,
        revision: ui?.revision ?? saved?.revision })
      const next = progress.get(id)!
      if (state.activeReviewId === id && ((next.revision && before?.revision !== next.revision) || (before && before.savedNoteCount !== next.savedNoteCount))) {
        session.reviewLoad = undefined
        clearActiveReview(state)
        session.reviewSyncGeneration++
      }
    } else {
      clearActiveReview(state)
      session.reviewLoad = undefined
      this.cancelReviewSync(session)
      session.pendingReviewSync = null
      session.reviewSyncGeneration++
    }
    session.context = context
  }

  private clearConnectionTimers(session: ActiveSession): void {
    if (session.goAwayGraceTimer) clearTimeout(session.goAwayGraceTimer)
    if (session.healthyTimer) clearTimeout(session.healthyTimer)
    if (session.reconnectTimer) clearTimeout(session.reconnectTimer)
    session.goAwayGraceTimer = session.healthyTimer = session.reconnectTimer = null
    this.resetUpstreamWatchdog(session)
  }

  private abortSessionWork(session: ActiveSession): void {
    session.reviewLoad = undefined
    session.sessionGeneration++
    session.liveGeneration++
    this.clearConnectionTimers(session)
    this.clearPendingAudio(session)
    for (const c of session.blockingToolControllers.values()) c.abort()
    for (const lookup of session.backgroundLookups.values()) lookup.controller.abort()
    session.activeBrainController?.abort(new Error('Voice session reset'))
    session.activeBrainController = null
    session.activeBrainId = null
    session.brainPending = 0
    session.brainSession?.dispose()
    session.brainSession = null
    session.voiceTurns = []
    session.voiceTurnSeq = 0
    session.pendingUserSpeech = ''
    session.pendingAssistantSpeech = ''
    session.brainConsumedSeq = 0
    session.recentAgentUpdates = []
    session.brainSeenMessage = undefined
    session.blockingToolControllers.clear()
    session.backgroundLookups.clear()
    session.watchedMainDelegations.clear()
    session.deferredResponses.clear()
    session.providerCancelledTools.clear()
    session.userAbortedTools.clear()
    session.blockingTools = 0
    session.pendingDeliveries = []
    this.cancelDeliveryFlush(session)
  }

  private async startLive(session: ActiveSession, message: Extract<VoiceClientEvent, { type: 'start' }>): Promise<void> {
    this.abortSessionWork(session)
    const gen = session.sessionGeneration
    session.startOptions = undefined
    session.resumptionHandle = null
    session.reconnectAttempts = session.connectedAt = 0
    session.goAwayPending = session.reconnecting = session.failed = session.proxyRefreshedForReconnect = false
    if (session.transcript) {
      session.transcript.end('Restarted session')
      session.transcript = null
    }
    session.live?.close(1000, 'Restarting session')
    session.live = null
    session.paused = message.paused === true
    session.audioStreamEnded = false
    this.clearPendingAudio(session)
    session.upstreamActivitySeq = 0
    session.watchdogRotations = 0
    this.resetUpstreamWatchdog(session)
    session.modelTurnActive = false
    session.suppressCurrentTurn = false
    session.speaking = false
    session.playbackEndsAt = 0
    session.userTurnInProgress = false
    session.userSpeakingUntil = 0
    session.toolStartedAt = 0
    session.speechMsDuringTool = 0
    session.suppressAudioUntil = 0
    session.sessionState = { reviewProgress: new Map() }
    session.reviewSyncGeneration++
    session.startedAt = Date.now()
    session.knownHobkins.clear()
    session.announcedKeys.clear()
    session.lastMainMessages = []
    session.latestSnapshot = undefined
    this.cancelReviewSync(session)
    session.pendingReviewSync = null
    this.syncContext(session, message.context)
    session.sessionState.activeReviewId = message.context?.openReview ?? undefined

    const saved = this.settings?.readRaw()
    const voice = isVoiceName(message.voice) ? message.voice : (saved?.voice ?? VOICE_NAME_DEFAULT)
    const thinking = isVoiceThinkingLevel(message.thinking) ? message.thinking : (saved?.thinking ?? VOICE_THINKING_DEFAULT)
    const personality = sanitizeVoicePersonality(
      typeof message.personality === 'string' ? message.personality : (saved?.personality ?? ''),
    )
    const model = typeof message.model === 'string' && message.model.trim() ? message.model.trim() : VOICE_MODEL_DEFAULT
    const opRef = typeof message.opRef === 'string' && message.opRef.trim() ? message.opRef.trim() : saved?.opRef
    const nativeBrowser = this.seat.nativeBrowserEnabled ? this.seat.nativeBrowserEnabled() : true
    const agent = session.agent
    const tools = agent ? AGENT_VOICE_TOOLS : voiceToolDeclarations(nativeBrowser)
    session.thinking = thinking

    const saveTranscripts = saved?.saveTranscripts !== false
    session.transcript = saveTranscripts
      ? (this.transcripts?.openSession({
          model,
          voice,
          thinking,
          hasPersonality: Boolean(personality),
          personalityChars: personality.length,
          nativeBrowser,
          toolCount: tools.length,
          context: message.context,
        }) ?? null)
      : null
    if (session.transcript) {
      this.log(`Voice transcript: ${session.transcript.file}`)
    }

    if (saved?.enabled === false) {
      const msg = 'Voice Mode is turned off in Settings. Enable it under Settings → Voice mode.'
      session.transcript?.recordError({ code: 'disabled', message: msg, phase: 'error' })
      this.setPhase(session, 'error', msg)
      this.sendEvent(session, { type: 'error', message: msg, code: 'disabled' })
      return
    }

    this.setPhase(session, 'connecting', opRef ? 'Unlocking key from 1Password…' : 'Connecting to Gemini Live…')

    let resolved: ResolvedGeminiKey
    let brain: VoiceBrainSnapshot
    try {
      ;[resolved, brain] = await Promise.all([
        this.keys.resolve(opRef),
        agent ? agent.attach().then(() => ({})) : gatherVoiceBrainSnapshot(this.seat, message.context, session.sessionState),
        message.context?.openReview
          ? this.contextReviewCache(session, message.context.openReview)
          : Promise.resolve(null),
      ])
    } catch (error) {
      if (session.closed || gen !== session.sessionGeneration) return
      const msg = redactSecret(error instanceof Error ? error.message : String(error))
      const code = error instanceof MissingGeminiKeyError ? 'missing_key' : 'provider'
      session.transcript?.recordError({ code, message: msg, phase: 'error' })
      this.setPhase(session, 'error', msg)
      this.sendEvent(session, { type: 'error', message: msg, code })
      return
    }
    if (session.closed || gen !== session.sessionGeneration) return
    session.transcript?.setSecret(resolved.apiKey)
    session.brain = brain
    if (!agent) session.lastMainMessages = [...(this.seat.mainMessages?.() ?? brain.recentChat ?? [])]
    for (const a of brain.agents ?? []) {
      session.knownHobkins.set(a.id, {
        state: a.state,
        title: a.title,
        turns: a.turns ?? 0,
        lastAt: a.last?.at ?? null,
      })
    }

    let brainSession: VoiceBrainSession | null = null
    if (!agent && this.options.createBrain) {
      try {
        brainSession = await this.options.createBrain({
          thinking,
          personality: [voicePresetOf(voice).direction, personality].filter(Boolean).join('\n'),
          brain,
          context: session.context,
          sessionState: session.sessionState,
          seat: this.seat,
          emitEvent: (event) => {
            if (!session.closed && gen === session.sessionGeneration) this.sendEvent(session, event)
          },
          nativeBrowser,
        })
      } catch (error) {
        this.log(`Voice brain initialization failed; sending requests to the main chat instead: ${error instanceof Error ? error.message : String(error)}`)
        brainSession = null
      }
      if (session.closed || gen !== session.sessionGeneration) {
        brainSession?.dispose()
        return
      }
    }

    // Without its own session, hobkin is reached through the main chat. The voice model never gets the tools instead.
    const brainMode = !agent && this.options.createBrain !== undefined
    session.brainSession = brainSession
    if (brainMode) this.newMainChat(session)
    const activeTools = brainMode ? VOICE_BRAIN_FRONT_DECLARATIONS : tools
    session.startOptions = {
      voice,
      personality,
      thinking,
      requestedModel: model,
      resolvedModel: resolveVoiceModelPath(model, resolved.model),
      opRef,
      nativeBrowser,
      brainMode,
      tools: activeTools,
      resolved,
    }
    if (!agent && message.resume === true && this.recentReloadHandle) {
      const savedHandle = this.recentReloadHandle
      this.recentReloadHandle = null
      if (
        savedHandle.caller === session.lease.principal.caller && savedHandle.generation + 1 === this.leases.generation &&
        savedHandle.key === this.reloadKey(session.startOptions) &&
        Date.now() - savedHandle.savedAt <= this.reloadResumeWindowMs
      ) {
        session.resumptionHandle = savedHandle.handle
      }
    }
    this.connectUpstream(session)
  }

  private connectUpstream(session: ActiveSession): void {
    const { voice, personality, thinking, resolvedModel: model, nativeBrowser, brainMode, tools, resolved } = session.startOptions!
    const gen = ++session.liveGeneration
    const current = () => !session.closed && gen === session.liveGeneration
    const resetBudget = () => { session.reconnectAttempts = 0; session.proxyRefreshedForReconnect = false }
    const startedAt = Date.now()
    let setup = false
    const handle = session.resumptionHandle
    const agent = session.agent
    const systemInstruction = agent ? agentVoiceInstruction(voice) : brainMode
      ? buildVoiceBrainFrontInstruction(session.brain, voice, personality)
      : buildVoiceSystemInstruction(session.context, session.brain, voice, personality, { nativeBrowser })
    const fail = (code: number, detail: string) => {
      if (!current()) return
      if (setup && Date.now() - session.connectedAt >= (this.options.healthyResetMs ?? 30_000)) resetBudget()
      const auth = isAuthOrTokenError(code, detail)
      if (auth) this.keys.clear()
      const safe = redactSecret(detail, resolved.apiKey)
      const rejectedHandle = !!handle && !setup && Date.now() - startedAt < 3000
      // A policy close can reject an expired resumption handle rather than the API credential.
      if (rejectedHandle && /resum(?:e|ption)|session handle/i.test(detail)) {
        session.resumptionHandle = null
        this.reconnect(session, safe, false, true)
        return
      }
      if (auth && (resolved.source !== 'proxy' || session.proxyRefreshedForReconnect)) {
        this.providerFailure(session, safe)
        return
      }
      if (rejectedHandle) session.resumptionHandle = null
      this.reconnect(session, safe, auth, rejectedHandle)
    }
    try {
      session.live = this.createLiveClient({
        apiKey: resolved.apiKey, wsUrl: resolved.wsUrl, authMode: resolved.authMode, headers: resolved.headers, resumptionHandle: handle,
        model,
        voice,
        systemInstruction,
        tools,
        callbacks: {
          onSetupComplete: () => {
            if (!current()) return
            setup = true
            session.connectedAt = Date.now()
            session.reconnecting = false
            session.audioStreamEnded = false
            session.modelTurnActive = false
            session.suppressCurrentTurn = false
            session.suppressAudioUntil = 0
            this.noteUpstreamActivity(session, false)
            if (session.healthyTimer) clearTimeout(session.healthyTimer)
            session.healthyTimer = setTimeout(() => {
              if (current()) resetBudget()
            }, this.options.healthyResetMs ?? 30_000)
            session.healthyTimer.unref?.()
            session.transcript?.recordReady({
              setupMs: Date.now() - startedAt,
              keySource: resolved.source,
              toolCount: tools.length,
            })
            this.log(`Voice session ready (model=${model}, voice=${voice}, tools=${tools.length})`)
            this.sendEvent(session, {
              type: 'ready',
              model,
              voice,
              thinking,
              keySource: resolved.source,
              ...(session.transcript ? { sessionId: session.transcript.id } : {}),
              ...(agent ? { agentId: agent.id } : {}),
            })
            agent?.observe() // Deliver completions during setup only after the window knows which call is ready.
            this.setPhase(session, session.paused ? 'paused' : session.blockingTools ? 'thinking' : 'listening')
            if (!session.paused && session.pendingAudioChunks.length > 0) {
              const buffered = session.pendingAudioChunks.splice(0)
              session.pendingAudioBytes = 0
              for (const chunk of buffered) {
                if (!current() || session.paused || !session.live?.isReady) break
                session.live.sendAudioPcm16(chunk)
              }
            } else {
              this.clearPendingAudio(session)
            }
            for (const response of session.deferredResponses.values()) {
              if (session.providerCancelledTools.has(response.id)) continue
              if (handle) session.live?.sendToolResponses([response])
              else this.enqueueDelivery(session, { kind: 'agent', id: response.id, text: `Tool completed before reconnect: ${response.name}. ${JSON.stringify(response.response)}`, transcriptText: response.name })
            }
            session.deferredResponses.clear()
            this.scheduleDeliveryFlush(session)
            if (session.context?.openReview) {
              this.handleReviewContextChange(session, session.context.openReview, session.context.reviewState ?? null, true)
            }
          },
          onAudio: (pcm24k) => {
            if (!current()) return
            session.modelTurnActive = true
            if (session.paused) return
            if (session.suppressCurrentTurn || session.suppressAudioUntil > Date.now()) return
            this.noteUpstreamActivity(session)
            session.suppressAudioUntil = 0
            const chunkMs = (pcm24k.byteLength / 2) * 1000 / VOICE_OUTPUT_RATE
            session.playbackEndsAt = Math.max(Date.now(), session.playbackEndsAt) + chunkMs
            if (!session.speaking) {
              session.speaking = true
              this.scheduleDeliveryFlush(session)
              this.setPhase(session, 'speaking')
            }
            this.sendAudio(session, pcm24k)
          },
          onInputTranscript: (text, finished) => {
            if (!current() || (agent && session.paused)) return
            agent?.hear(text, finished)
            if (!text) return
            this.noteUpstreamActivity(session)
            // User is actively speaking: hold all background news and cut assistant speech immediately.
            // Do NOT abort freshly started tools on delayed ASR chunks from the triggering utterance;
            // sustained new mic speech (handleBinaryAudio) or explicit interrupt aborts running tools.
            session.userTurnInProgress = true
            session.userSpeakingUntil = Date.now() + this.userQuietMs
            this.scheduleDeliveryFlush(session)
            if (session.speaking || (session.modelTurnActive && !session.suppressCurrentTurn)) {
              const hadSpeaking = session.speaking
              session.speaking = false
              session.playbackEndsAt = 0
              if (!session.paused && session.live?.isReady) {
                session.suppressCurrentTurn = true
                session.live.sendTurnCancel()
              }
              session.suppressAudioUntil = Date.now() + INTERRUPT_AUDIO_GUARD_MS
              session.transcript?.recordInterrupt('input_transcript', hadSpeaking, session.blockingTools)
              this.sendEvent(session, { type: 'interrupted' })
              if (!session.paused && session.blockingTools === 0) this.setPhase(session, 'listening')
            } else if (!session.suppressCurrentTurn) {
              // Fresh user speech heard when no cancelled turn is draining: clear any brief idle guard so the next reply never clips.
              session.suppressAudioUntil = 0
            }
            this.flushPendingSpeech(session, 'assistant')
            session.pendingUserSpeech += text
            session.transcript?.recordTranscriptChunk('user', text)
            this.sendEvent(session, { type: 'transcript', role: 'user', text, final: false })
          },
          onOutputTranscript: (text) => {
            if (!current()) return
            session.modelTurnActive = true
            if (session.paused || session.suppressCurrentTurn || session.suppressAudioUntil > Date.now()) {
              session.transcript?.recordTranscriptChunk('assistant', text, { suppressed: true })
              return
            }
            this.noteUpstreamActivity(session)
            this.flushPendingSpeech(session, 'user')
            session.pendingAssistantSpeech += text
            session.transcript?.recordTranscriptChunk('assistant', text)
            this.sendEvent(session, { type: 'transcript', role: 'assistant', text, final: false })
          },
          onInterrupted: () => {
            if (!current()) return
            const wasSuppressed = session.suppressCurrentTurn
            if (!wasSuppressed && !session.paused) agent?.interrupt()
            session.modelTurnActive = false
            session.suppressCurrentTurn = false
            session.suppressAudioUntil = 0
            if (wasSuppressed) {
              session.speaking = false
              session.playbackEndsAt = 0
              session.transcript?.recordInterrupt('provider', false, session.blockingTools)
              this.scheduleDeliveryFlush(session)
              return
            }
            this.noteUpstreamActivity(session)
            const hadSpeaking = session.speaking
            const blockingTools = session.blockingTools
            session.speaking = false
            session.playbackEndsAt = 0
            session.userTurnInProgress = true
            session.userSpeakingUntil = Date.now() + this.userQuietMs
            this.scheduleDeliveryFlush(session)
            session.transcript?.recordInterrupt('provider', hadSpeaking, blockingTools)
            this.sendEvent(session, { type: 'interrupted' })
            if (!session.paused) this.setPhase(session, session.blockingTools ? 'thinking' : 'listening')
          },
          onTurnComplete: () => {
            if (!current()) return
            const wasSuppressed = session.suppressCurrentTurn
            if (!wasSuppressed) agent?.complete()
            session.modelTurnActive = false
            session.suppressCurrentTurn = false
            session.suppressAudioUntil = 0
            session.speaking = false
            if (wasSuppressed) {
              session.transcript?.recordTurnComplete()
              if (session.goAwayPending && !session.blockingTools) { this.reconnect(session, 'Provider rotation', false, true); return }
              if (!session.paused && session.blockingTools === 0) {
                this.scheduleDeliveryFlush(session)
                this.scheduleReviewSyncFlush(session, 0)
              }
              return
            }
            this.noteUpstreamActivity(session)
            this.flushPendingSpeech(session)
            session.userTurnInProgress = false
            session.transcript?.recordTurnComplete()
            this.sendEvent(session, { type: 'turnComplete' })
            if (session.goAwayPending && !session.blockingTools) { this.reconnect(session, 'Provider rotation', false, true); return }
            if (!session.paused && session.blockingTools === 0) {
              this.setPhase(session, 'listening')
              this.scheduleDeliveryFlush(session)
              this.scheduleReviewSyncFlush(session, 0)
            }
          },
          onToolCallCancelled: (ids) => {
            if (current()) {
              this.noteUpstreamActivity(session)
              this.abortInFlightTools(session, 'provider', ids)
            }
          },
          onToolCalls: (calls) => {
            if (!current() || (agent && session.paused)) return
            this.noteUpstreamActivity(session)
            session.modelTurnActive = false
            session.suppressCurrentTurn = false
            session.suppressAudioUntil = 0
            session.speaking = false
            for (const call of calls) void this.executeSingleToolCall(session, call)
          },
          onSessionResumptionUpdate: ({ handle, resumable }) => {
            if (current()) session.resumptionHandle = handle?.trim() || (resumable ? session.resumptionHandle : null)
          },
          onGoAway: () => {
            if (!current() || session.goAwayPending) return
            session.goAwayPending = true
            const rotate = () => { if (current()) this.reconnect(session, 'Provider rotation', false, true) }
            if (!session.speaking && !session.blockingTools) rotate()
            else { session.goAwayGraceTimer = setTimeout(rotate, this.options.goAwayGraceMs ?? 4000); session.goAwayGraceTimer.unref?.() }
          },
          onError: message => fail(0, message),
          onClose: (code, reason) => {
            if (!current()) return
            session.transcript?.recordProviderClose(code, redactSecret(reason, resolved.apiKey))
            fail(code, `Gemini Live closed (${code}): ${reason}`)
          },
        },
      })
    } catch (error) { fail(0, error instanceof Error ? error.message : String(error)) }
  }

  private detachUpstream(session: ActiveSession): void {
    session.agent?.suspend()
    session.liveGeneration++
    this.clearConnectionTimers(session)
    session.live?.close(1000, 'Replacing voice connection')
    session.live = null
    session.modelTurnActive = false
    session.suppressCurrentTurn = false
    session.suppressAudioUntil = 0
    session.speaking = false
    session.playbackEndsAt = 0
    session.goAwayPending = false
  }

  private providerFailure(session: ActiveSession, reason: string): void {
    this.detachUpstream(session)
    this.clearPendingAudio(session)
    session.failed = true
    session.reconnecting = false
    this.cancelDeliveryFlush(session)
    const message = `Voice connection stopped: ${redactSecret(reason, session.startOptions?.resolved.apiKey)}. Reconnect to try again.`
    session.transcript?.recordError({ code: 'provider', message, phase: 'error' })
    this.log(message)
    this.setPhase(session, 'error', message)
    this.sendEvent(session, { type: 'error', code: 'provider', message })
  }

  private reconnect(session: ActiveSession, reason: string, refresh = false, immediate = false, soft = false): void {
    const options = session.startOptions!
    if (!soft && session.reconnectAttempts >= 4) {
      if (session.paused) {
        // Never kill a deliberately paused session from repeated upstream idle timeouts;
        // park cleanly in paused state and reconnect on unpause.
        this.detachUpstream(session)
        session.reconnecting = false
        this.setPhase(session, 'paused')
        return
      }
      this.providerFailure(session, reason)
      return
    }
    this.detachUpstream(session)
    const gen = session.liveGeneration
    const current = () => !session.closed && session.liveGeneration === gen
    session.reconnecting = true
    const attempt = soft ? session.reconnectAttempts + 1 : ++session.reconnectAttempts
    this.setPhase(session, 'connecting', 'Reconnecting…')
    session.transcript?.recordSessionReconnect({ attempt, reason, resumed: !!session.resumptionHandle })
    const connect = async () => {
      if (!current()) return
      if (refresh) {
        session.proxyRefreshedForReconnect = true
        try {
          const fresh = await this.keys.resolve(options.opRef, { forceRefresh: true })
          if (!current()) return
          // Never apply replacement credentials from a different source to a private proxy endpoint.
          if (fresh.source !== 'proxy') throw new Error('Voice proxy credential is no longer available')
          options.resolved = fresh
          session.transcript?.setSecret(fresh.apiKey)
        } catch (error) {
          if (current()) this.providerFailure(session, error instanceof Error ? error.message : String(error))
          return
        }
      }
      this.connectUpstream(session)
    }
    if (immediate || refresh) void connect()
    else {
      session.reconnectTimer = setTimeout(() => void connect(), (this.options.reconnectBaseDelayMs ?? 250) * 2 ** (attempt - 1))
      session.reconnectTimer.unref?.()
    }
  }

  private safeCompanionText(session: ActiveSession, text: string, initialKey?: string): string {
    return scrubVoiceCompanionText(redactSecret(redactSecret(text, initialKey), session.startOptions?.resolved.apiKey))
  }

  private settleWatchedMainDelegation(
    session: ActiveSession,
    watch: WatchedMainDelegation,
    status: NonNullable<Delivery['status']>,
    rawText: string,
  ): void {
    if (session.closed || watch.gen !== session.sessionGeneration) return
    if (session.watchedMainDelegations.get(watch.id) !== watch) return
    watch.settling = true
    session.watchedMainDelegations.delete(watch.id)
    session.backgroundLookups.delete(watch.id)
    session.userAbortedTools.delete(watch.id)
    session.providerCancelledTools.delete(watch.id)
    const durationMs = Date.now() - watch.startedAt
    const cleaned = status === 'done'
      ? this.safeCompanionText(session, normalizeSpokenCompanionAnswer(rawText), watch.initialKey)
      : this.safeCompanionText(session, rawText, watch.initialKey)
    const summary = status === 'done' ? 'Chat replied' : cleaned || (status === 'cancelled' ? 'Cancelled' : 'Chat failed to reply.')
    const deliveryText = cleaned || summary
    session.transcript?.recordToolResult({
      id: watch.id,
      name: 'ask_companion',
      status: status === 'done' ? 'done' : status === 'cancelled' ? 'cancelled' : 'error',
      summary,
      durationMs,
      ...(status === 'done'
        ? { output: { ok: true, delegated: true, runId: watch.runId, answer: deliveryText } }
        : status !== 'cancelled'
          ? { error: summary }
          : {}),
    })
    this.sendEvent(session, {
      type: 'tool',
      id: watch.id,
      name: 'ask_companion',
      status: status === 'done' ? 'done' : 'error',
      summary,
      background: true,
    })
    session.transcript?.recordCompanionDelivery({ id: watch.id, status, text: deliveryText, durationMs })
    this.enqueueDelivery(session, {
      kind: 'companion',
      id: watch.id,
      status,
      durationMs,
      text: `${status}: ${deliveryText}`,
      transcriptText: deliveryText,
    })
  }

  private checkWatchedMainDelegations(session: ActiveSession, snapshot?: ObservedHostSnapshot): void {
    const messages = Array.isArray(snapshot?.messages)
      ? snapshot.messages
      : (this.seat.mainMessages?.() ?? session.lastMainMessages)
    for (const watch of [...session.watchedMainDelegations.values()]) {
      if (watch.settling || session.closed || watch.gen !== session.sessionGeneration) continue
      const run = snapshot?.runs?.find((r) => r.id === watch.runId)
      const runState = run?.state ?? run?.status
      if (runState === 'running' || snapshot?.busy === true) {
        watch.seenRunning = true
      }
      const extracted = extractMainChatReply(messages, watch.delegatedText, watch.baseline)
      if (extracted.foundUser && extracted.followedByUser && extracted.reply) {
        this.settleWatchedMainDelegation(session, watch, 'done', extracted.reply)
        continue
      }
      if (runState && runState !== 'running' && runState !== 'waiting') {
        watch.settling = true
        void this.resolveTerminalMainDelegation(session, watch, runState, extracted, snapshot?.busy === false)
        continue
      }
      if (!run && watch.seenRunning && snapshot?.busy === false) {
        if (extracted.foundUser && extracted.reply) {
          this.settleWatchedMainDelegation(session, watch, 'done', extracted.reply)
        } else if (this.seat.readMainRun) {
          watch.settling = true
          void this.inspectMissingMainRun(session, watch, extracted)
        }
        continue
      }
      if (!run && !watch.seenRunning && snapshot?.busy === false && extracted.foundUser && extracted.reply) {
        this.settleWatchedMainDelegation(session, watch, 'done', extracted.reply)
      }
    }
  }

  private async resolveTerminalMainDelegation(
    session: ActiveSession,
    watch: WatchedMainDelegation,
    runState: string,
    extracted: ReturnType<typeof extractMainChatReply>,
    idle: boolean,
  ): Promise<void> {
    const current = () => !session.closed && watch.gen === session.sessionGeneration && session.watchedMainDelegations.get(watch.id) === watch
    if (runState === 'interrupted') {
      const details = await this.seat.readMainRun?.(watch.runId).catch(() => null)
      if (!current()) return
      this.settleWatchedMainDelegation(session, watch, 'cancelled', details?.error || 'Main chat turn was stopped.')
      return
    }
    if (runState === 'failed' || runState === 'incomplete') {
      const details = await this.seat.readMainRun?.(watch.runId).catch(() => null)
      if (!current()) return
      this.settleWatchedMainDelegation(session, watch, 'error', details?.error || extracted.reply || 'Main chat failed to reply.')
      return
    }
    if (extracted.reply) {
      this.settleWatchedMainDelegation(session, watch, 'done', extracted.reply)
      return
    }
    if (!watch.queued && !extracted.followedByUser && this.seat.readMainRun) {
      const details = await this.seat.readMainRun(watch.runId).catch(() => null)
      if (!current()) return
      if (details?.status === 'interrupted') {
        this.settleWatchedMainDelegation(session, watch, 'cancelled', details.error || 'Main chat turn was stopped.')
        return
      }
      if (details?.status === 'failed' || details?.status === 'incomplete') {
        this.settleWatchedMainDelegation(session, watch, 'error', details.error || 'Main chat failed to reply.')
        return
      }
      if (details?.text?.trim()) {
        this.settleWatchedMainDelegation(session, watch, 'done', details.text)
        return
      }
    }
    if (extracted.foundUser || idle) {
      this.settleWatchedMainDelegation(session, watch, 'error', 'Main chat finished without a reply.')
      return
    }
    watch.settling = false
  }

  private async inspectMissingMainRun(
    session: ActiveSession,
    watch: WatchedMainDelegation,
    extracted: ReturnType<typeof extractMainChatReply>,
  ): Promise<void> {
    const current = () => !session.closed && watch.gen === session.sessionGeneration && session.watchedMainDelegations.get(watch.id) === watch
    const details = await this.seat.readMainRun?.(watch.runId).catch(() => null)
    if (!current()) return
    if (details?.status === 'running' || details?.status === 'waiting') {
      watch.settling = false
      return
    }
    if (details?.status) {
      await this.resolveTerminalMainDelegation(session, watch, details.status, extracted, true)
      return
    }
    this.settleWatchedMainDelegation(session, watch, 'error', 'Main chat finished without a reply.')
  }

  private async executeCompanionDelegation(session: ActiveSession, call: GeminiToolCall): Promise<void> {
    const { id, name, args } = call
    if (session.closed || session.providerCancelledTools.has(id)) return
    const gen = session.sessionGeneration
    const initialKey = session.startOptions?.resolved.apiKey
    const current = () => !session.closed && gen === session.sessionGeneration
    const respond = (response: Record<string, unknown>) => {
      if (!current() || session.providerCancelledTools.has(id)) return
      const item = { id, name, response }
      if (session.live?.isReady) session.live.sendToolResponses([item])
      else session.deferredResponses.set(id, item)
    }
    // The voice model may call this `think`. Everywhere but in its answer to the model, it is a message to the main chat.
    const tool = 'ask_companion'
    const formatted = formatVoiceModeMessage(typeof args.question === 'string' ? args.question : '')
    const fingerprint = JSON.stringify([tool, formatted.toLowerCase().replace(/\s+/g, ' ')])
    const alreadyActive =
      Boolean(formatted) &&
      ([...session.backgroundLookups.values()].some((lookup) => lookup.fingerprint === fingerprint) ||
        [...session.watchedMainDelegations.values()].some((watch) => watch.fingerprint === fingerprint))
    if (alreadyActive) {
      respond({
        output: {
          status: 'already_running',
          note: 'That message is already delegated to chat and being watched; do not re-send it, wait for the reply to arrive.',
        },
      })
      session.transcript?.recordToolCall(id, tool, args)
      session.transcript?.recordToolResult({ id, name: tool, status: 'done', durationMs: 0, summary: 'Already running' })
      return
    }

    const controller = new AbortController()
    const startedAt = Date.now()
    const baseline = captureMainChatBaseline(this.seat.mainMessages?.() ?? session.lastMainMessages, formatted)
    session.backgroundLookups.set(id, { name: tool, fingerprint, controller, startedAt, gen })
    // Acknowledge immediately so voice stays responsive while the message is delegated and watched.
    respond({
      output: {
        status: 'started',
        lookupId: id,
        delegated: true,
        ...(formatted ? { message: formatted } : {}),
        note: 'Message delegated to chat and being watched. Give a brief 1-to-2-word confirmation now and stay open for normal conversation. The reply will arrive automatically when chat finishes.',
      },
    })
    if (!session.blockingTools && !session.paused && !session.speaking) this.setPhase(session, 'listening')
    this.sendEvent(session, { type: 'tool', id, name: tool, status: 'running', summary: labelForTool(tool), background: true })
    session.transcript?.recordToolCall(id, tool, args)
    const deliverFailure = (status: 'cancelled' | 'error', rawMessage: string) => {
      const durationMs = Date.now() - startedAt
      const summary = status === 'cancelled' ? 'Cancelled' : this.safeCompanionText(session, rawMessage, initialKey)
      session.transcript?.recordToolResult({
        id,
        name: tool,
        status: status === 'cancelled' ? 'cancelled' : 'error',
        summary,
        durationMs,
        ...(status === 'error' ? { error: summary } : {}),
      })
      this.sendEvent(session, { type: 'tool', id, name: tool, status: 'error', summary, background: true })
      session.transcript?.recordCompanionDelivery({ id, status, text: summary, durationMs })
      this.enqueueDelivery(session, { kind: 'companion', id, status, durationMs, text: `${status}: ${summary}`, transcriptText: summary })
    }

    try {
      await Promise.resolve()
      controller.signal.throwIfAborted()
      const cancelled = new Promise<never>((_, reject) =>
        controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }),
      )
      const result = await Promise.race([
        cancelled,
        executeVoiceTool(this.seat, tool, args, session.context, {
          thinking: session.thinking,
          brain: session.brain,
          sessionState: session.sessionState,
          signal: controller.signal,
          emitEvent: (event) => {
            if (current() && !controller.signal.aborted) this.sendEvent(session, event)
          },
        }),
      ])
      if (!current()) return
      controller.signal.throwIfAborted()
      const runId = typeof result.output.runId === 'string' ? result.output.runId : ''
      const delegatedText = typeof result.output.message === 'string' ? result.output.message : formatted
      const watch: WatchedMainDelegation = {
        id,
        runId,
        queued: result.output.queued === true,
        delegatedText,
        fingerprint,
        baseline,
        startedAt,
        gen,
        initialKey,
        seenRunning: false,
        settling: false,
      }
      session.backgroundLookups.delete(id)
      session.watchedMainDelegations.set(id, watch)
      this.checkWatchedMainDelegations(session, session.latestSnapshot)
    } catch (error) {
      if (!current()) return
      session.backgroundLookups.delete(id)
      const isCancelled = controller.signal.aborted || session.providerCancelledTools.has(id)
      deliverFailure(isCancelled ? 'cancelled' : 'error', error instanceof Error ? error.message : String(error))
    } finally {
      if (current()) {
        session.userAbortedTools.delete(id)
        session.providerCancelledTools.delete(id)
        if (!session.flushTimer) this.scheduleDeliveryFlush(session)
      }
    }
  }

  /** What was said in the main chat since the last request. The session's brain read the chat as it was at the start. */
  private newMainChat(session: ActiveSession): VoiceBrainUtterance[] {
    const messages = this.seat.mainMessages?.() ?? session.lastMainMessages
    const seen = messages.findLastIndex((message) => message.id !== undefined && message.id === session.brainSeenMessage)
    const fresh = session.brainSeenMessage === undefined ? [] : messages.slice(seen + 1).slice(-MAX_CHAT_UPDATES_FOR_BRAIN)
    session.brainSeenMessage = messages.findLast((message) => message.id !== undefined)?.id ?? session.brainSeenMessage ?? null
    return fresh.flatMap(({ role, content, text, cleared, dismissed }) => {
      const said = (content ?? text ?? '').trim()
      if (!said || cleared || dismissed || (role !== 'user' && role !== 'assistant')) return []
      return [{ role, text: this.safeCompanionText(session, said) }]
    })
  }

  /** What the open review says about the step on screen, when it is already loaded. Never worth waiting for. */
  private async openReviewStep(session: ActiveSession): Promise<string | undefined> {
    const id = session.context?.openReview
    const cache = session.sessionState.reviewCache
    const at = session.context?.reviewState
    if (!id || !at || cache?.id !== id || !cache.map) return undefined
    const intel = await buildStepIntel(cache, this.seat, {
      uiStep: at.step, totalUiSteps: at.totalSteps, stepId: at.stepId, stepIds: at.stepIds, stepOrder: at.stepOrder,
      rawStep: at.step, node: at.nodeId ?? undefined, includeCode: Boolean(at.codeNode), wholeGraph: at.wholeGraph,
    }).catch(() => null)
    return intel ? formatStepIntel(intel) : undefined
  }

  /** hobkin gets the request: its own voice session, or the main chat when that could not start. */
  private async askHobkin(session: ActiveSession, call: GeminiToolCall): Promise<void> {
    if (session.brainSession) return this.executeBrainThink(session, call)
    return this.executeCompanionDelegation(session, { ...call, args: { question: call.args.request } })
  }

  private async executeBrainThink(session: ActiveSession, call: GeminiToolCall): Promise<void> {
    const { id, name, args } = call
    const brain = session.brainSession
    if (!brain || session.closed || session.providerCancelledTools.has(id)) return
    const gen = session.sessionGeneration
    const initialKey = session.startOptions?.resolved.apiKey
    const current = () => !session.closed && gen === session.sessionGeneration
    const respond = (response: Record<string, unknown>) => {
      if (!current() || session.providerCancelledTools.has(id)) return
      const item = { id, name, response }
      if (session.live?.isReady) session.live.sendToolResponses([item])
      else session.deferredResponses.set(id, item)
    }

    // Flush the user's exact verbatim speech before clearing any stale silence window from the triggering turn.
    // Advance brainConsumedSeq ONLY when this turn settles cleanly so superseded/aborted turns never drop speech.
    this.flushPendingSpeech(session)
    const request = typeof args.request === 'string' ? args.request.trim() : ''
    const verbatimTurns = session.voiceTurns
      .filter((t) => t.seq > session.brainConsumedSeq)
      .map(({ role, text }) => ({ role, text }))
    const watermarkSeq = session.voiceTurnSeq
    const agentUpdates = session.recentAgentUpdates.splice(0)
    const recentHistory = session.voiceTurns.slice(-12).map(({ role, text }) => ({ role, text }))
    const chatUpdates = this.newMainChat(session)

    // Acknowledge IMMEDIATELY so Gemini Live says a crisp 1–2 word quick reply ("One sec.", "Ok.", "Checking.") right away.
    respond({
      output: {
        status: 'thinking',
        note: 'Hobkin’s brain is handling this behind the curtains. Give a brief 1–2 word quick reply ("One sec.", "Ok.", "Checking.", "On it.") and wait for [BRAIN REPLY].',
      },
    })

    // Clear stale speech quiet delay from the triggering utterance so the reply plays immediately once the brain + quick-ack finish.
    session.userSpeakingUntil = 0
    this.resetUpstreamWatchdog(session)
    if (!session.blockingTools && !session.paused && !session.speaking) this.setPhase(session, 'listening')

    // Supersede any older in-flight brain call cleanly so corrections/follow-ups take over immediately.
    const prior = session.activeBrainController
    if (prior && !prior.signal.aborted) {
      prior.abort(new Error('Superseded by newer voice request'))
    }
    const controller = new AbortController()
    session.activeBrainController = controller
    session.activeBrainId = id
    session.brainPending += 1

    const startedAt = Date.now()
    this.sendEvent(session, { type: 'tool', id, name, status: 'running', summary: 'Thinking…', background: true })
    session.transcript?.recordToolCall(id, name, { ...args, verbatimCount: verbatimTurns.length })

    try {
      const reviewStep = await this.openReviewStep(session)
      // A newer request may have arrived. It must not be cut off by this one starting late.
      controller.signal.throwIfAborted()
      const result = await brain.ask({
        request,
        verbatimTurns,
        recentHistory,
        context: session.context,
        agentUpdates,
        chatUpdates,
        reviewStep,
        signal: controller.signal,
        onToolActivity: (ev) => {
          if (!current() || controller.signal.aborted) return
          this.sendEvent(session, {
            type: 'tool',
            id: `brain:${id}:${ev.id}`,
            name: ev.name,
            status: ev.status,
            summary: ev.summary,
          })
        },
        onEmitEvent: (event) => {
          if (!current() || controller.signal.aborted) return
          this.sendEvent(session, event)
        },
      })
      if (!current()) return
      if (controller.signal.aborted || session.activeBrainController !== controller || session.providerCancelledTools.has(id)) {
        const superseded = session.activeBrainController !== controller
        const label = superseded ? 'Updated' : 'Cancelled'
        session.transcript?.recordToolResult({ id, name, status: 'cancelled', durationMs: Date.now() - startedAt, summary: label })
        this.sendEvent(session, { type: 'tool', id, name, status: 'done', summary: label, background: true })
        return
      }

      session.brainConsumedSeq = Math.max(session.brainConsumedSeq, watermarkSeq)
      const answer = this.safeCompanionText(session, result.answer, initialKey)
      const durationMs = Date.now() - startedAt
      session.transcript?.recordToolResult({
        id,
        name,
        status: 'done',
        durationMs,
        summary: 'Replied',
        output: { ok: true, model: result.model, effort: result.effort, toolCalls: result.toolCalls, answer },
      })
      this.sendEvent(session, { type: 'tool', id, name, status: 'done', summary: 'Replied', background: true })
      session.transcript?.recordCompanionDelivery({ id, status: 'done', text: answer, durationMs })
      this.enqueueDelivery(session, {
        kind: 'brain',
        id,
        status: 'done',
        durationMs,
        text: answer,
        transcriptText: answer,
      })
    } catch (error) {
      if (!current()) return
      const durationMs = Date.now() - startedAt
      const superseded = session.activeBrainController !== controller
      const cancelled = controller.signal.aborted || session.providerCancelledTools.has(id)
      if (superseded || cancelled) {
        const label = superseded ? 'Updated' : 'Cancelled'
        session.transcript?.recordToolResult({ id, name, status: 'cancelled', durationMs, summary: label })
        this.sendEvent(session, { type: 'tool', id, name, status: 'done', summary: label, background: true })
        return
      }
      const errMsg = this.safeCompanionText(session, error instanceof Error ? error.message : String(error), initialKey)
      session.transcript?.recordToolResult({ id, name, status: 'error', durationMs, summary: errMsg, error: errMsg })
      this.sendEvent(session, { type: 'tool', id, name, status: 'error', summary: errMsg, background: true })
      session.transcript?.recordCompanionDelivery({ id, status: 'error', text: errMsg, durationMs })
      this.enqueueDelivery(session, {
        kind: 'brain',
        id,
        status: 'error',
        durationMs,
        text: `Error: ${errMsg}`,
        transcriptText: errMsg,
      })
    } finally {
      if (current()) {
        session.brainPending = Math.max(0, session.brainPending - 1)
        if (session.activeBrainController === controller) {
          session.activeBrainController = null
          session.activeBrainId = null
        }
        session.providerCancelledTools.delete(id)
        if (!session.flushTimer) this.scheduleDeliveryFlush(session)
      }
    }
  }

  private async executeSingleToolCall(session: ActiveSession, call: GeminiToolCall): Promise<void> {
    const { id, name, args } = call
    const agent = session.agent
    const provider = session.liveGeneration
    if (agent && session.blockingToolControllers.has(id)) return
    const channel = !agent && session.startOptions?.brainMode === true
    if (channel && name === 'think') {
      await this.askHobkin(session, call)
      return
    }
    // Where the screen does not settle what the user meant, hobkin works it out. The voice model gets no second guess.
    const place = channel && name === 'go_to' ? resolveVoicePlace(args, session.context, voiceScreenNamed) : null
    if (channel && ((name === 'go_to' && !place) || (name === 'review_step' && !session.context?.openReview))) {
      const said = [args.what, args.list, args.number, args.step].filter((part) => typeof part === 'string' || typeof part === 'number').join(' ')
      await this.askHobkin(session, { id, name, args: { request: `Open or move to: ${said}` } })
      return
    }
    if (!agent && name === 'end_voice') {
      if (!session.closed && !session.providerCancelledTools.has(id)) {
        session.transcript?.recordToolCall(id, name, args)
        session.transcript?.recordToolResult({ id, name, status: 'done', durationMs: 0, summary: 'Closing Voice Mode' })
        this.sendEvent(session, { type: 'tool', id, name, status: 'done', summary: 'Closing Voice Mode' })
        this.sendEvent(session, { type: 'navigate', action: 'close-voice' })
        if (session.live?.isReady) session.live.sendToolResponses([{ id, name, response: { output: { ok: true, closed: 'voice' } } }])
      }
      return
    }
    if (!agent && name === 'ask_companion') {
      await this.executeCompanionDelegation(session, call)
      return
    }
    if (session.closed || session.providerCancelledTools.has(id)) return
    const gen = session.sessionGeneration
    const initialKey = session.startOptions?.resolved.apiKey
    const current = () => !session.closed && gen === session.sessionGeneration
    const respond = (response: Record<string, unknown>) => {
      if (!current() || session.providerCancelledTools.has(id)) return
      if (agent && provider !== session.liveGeneration) return
      const item = { id, name, response }
      if (session.live?.isReady) session.live.sendToolResponses([item])
      else if (!agent) session.deferredResponses.set(id, item)
    }
    const background = !agent && name === 'review_discuss'
    const normalize = (value: unknown) => typeof value === 'string' ? value.trim().replace(/\s+/g, ' ').toLowerCase() : ''
    const fingerprint = JSON.stringify([name, normalize(args.question)])
    const controller = new AbortController()
    const startedAt = Date.now()
    if (background) session.backgroundLookups.set(id, { name, fingerprint, controller, startedAt, gen })
    else {
      session.blockingToolControllers.set(id, controller)
      session.blockingTools++
      session.speechMsDuringTool = 0
      session.toolStartedAt = startedAt
      this.scheduleDeliveryFlush(session)
      if (!session.paused) this.setPhase(session, 'thinking')
    }
    if (background && !session.blockingTools && !session.paused && !session.speaking) this.setPhase(session, 'listening')
    this.sendEvent(session, { type: 'tool', id, name, status: 'running', summary: labelForTool(name), ...(background ? { background } : {}) })
    session.transcript?.recordToolCall(id, name, args)
    const safe = (message: string) => agent ? this.safeCompanionText(session, message, initialKey)
      : redactSecret(redactSecret(message, initialKey), session.startOptions?.resolved.apiKey)
    try {
      // Also settle locally on explicit cancellation when a host adapter cannot itself be interrupted.
      if (background) await Promise.resolve()
      controller.signal.throwIfAborted()
      const cancelled = new Promise<never>((_, reject) => controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true }))
      const operation = agent ? agent.execute(call, controller.signal) : executeVoiceTool(this.seat, place ? 'navigate_hobkin' : name, place?.args ?? args, session.context, {
        thinking: session.thinking, brain: session.brain, sessionState: session.sessionState, signal: controller.signal,
        emitEvent: event => { if (current() && !controller.signal.aborted) this.sendEvent(session, event) },
      })
      const result = await Promise.race([cancelled, operation])
      if (!current()) return
      controller.signal.throwIfAborted()
      const summary = safe(result.summary)
      session.transcript?.recordToolResult({ id, name, status: 'done', summary, durationMs: Date.now() - startedAt,
        output: agent && name === 'read_page' ? undefined : result.output, navigate: result.navigate })
      this.sendEvent(session, { type: 'tool', id, name, status: 'done', summary, ...(background ? { background } : {}) })
      if (result.navigate) this.sendEvent(session, result.navigate)
      if (channel) {
        this.flushPendingSpeech(session)
        const seq = ++session.voiceTurnSeq
        session.voiceTurns.push({ seq, role: 'assistant', text: place ? `[Opened on screen: ${place.title}]`
          : name === 'mark_all_reports_read' ? `[Reports: ${summary}]`
          : name === 'review_rebuild' ? `[Review rebuild: ${summary}]` : `[Moved review on screen: ${summary}]` })
        if (session.voiceTurns.length > MAX_VOICE_TURNS) {
          session.voiceTurns.shift()
        }
      }
      // Navigation only acknowledges movement; direct actions need their actual receipts.
      const directAction = name === 'review_rebuild' || name === 'mark_all_reports_read'
      respond({ output: channel && !directAction ? { ok: true, note: 'Done on screen. Say one or two words, or nothing.' }
        : JSON.parse(redactSecret(JSON.stringify(result.output), session.startOptions?.resolved.apiKey, 'jsonl')) })
    } catch (error) {
      if (!current()) return
      const cancelled = controller.signal.aborted || (error as { code?: string })?.code === 'cancelled'
      const summary = cancelled ? 'Cancelled' : safe(error instanceof Error ? error.message : String(error))
      session.transcript?.recordToolResult({ id, name, status: cancelled && session.userAbortedTools.has(id) ? 'aborted' : cancelled ? 'cancelled' : 'error',
        summary, durationMs: Date.now() - startedAt, ...(!cancelled ? { error: summary } : {}) })
      this.sendEvent(session, { type: 'tool', id, name, status: cancelled && !background ? 'done' : 'error', summary, ...(background ? { background } : {}) })
      if (agent && !cancelled) this.sendEvent(session, { type: 'agentLine', agentId: agent.id, kind: 'error', text: summary })
      if (background && cancelled) this.enqueueDelivery(session, { kind: 'agent', id, text: 'Review discussion request cancelled.', transcriptText: summary })
      respond(cancelled ? { cancelled: true, note: 'Interrupted. Follow the latest instruction.' } : { error: summary })
    } finally {
      if (current()) {
        session.backgroundLookups.delete(id)
        session.userAbortedTools.delete(id)
        session.providerCancelledTools.delete(id)
        if (session.blockingToolControllers.delete(id)) session.blockingTools--
        if (!session.blockingTools && !session.speaking && session.live?.isReady) {
          if (session.goAwayPending) this.reconnect(session, 'Provider rotation', false, true)
          else {
            if (!session.paused && !background) this.setPhase(session, 'listening')
            this.scheduleReviewSyncFlush(session, this.reviewContextDebounceMs)
          }
        }
        if (!background || !session.flushTimer) this.scheduleDeliveryFlush(session)
      }
    }
  }

  private cancelReviewSync(session: ActiveSession): void {
    if (session.reviewSyncTimer) {
      clearTimeout(session.reviewSyncTimer)
      session.reviewSyncTimer = null
    }
  }

  /** Share one cold load between eager prewarming and silent step intel; never publish an older revision's reply. */
  private contextReviewCache(session: ActiveSession, id: string): Promise<VoiceReviewCache | null> {
    const state = session.sessionState
    const revision = state.reviewProgress?.get(id)?.revision
    if (state.reviewCache?.id === id && (!revision || revision === state.reviewCache.revision)) return Promise.resolve(state.reviewCache)
    if (session.reviewLoad?.id === id && session.reviewLoad.revision === revision) return session.reviewLoad.promise
    const promise = warmReviewCache(this.seat, id, state.reviewCache).then(cache => {
      if (!cache || session.closed || state !== session.sessionState || state.activeReviewId !== id || session.reviewLoad?.promise !== promise) return null
      if (revision && cache.revision && cache.revision !== revision) return null
      cache.revision ??= revision ?? undefined
      state.reviewCache = cache
      state.activeReviewMap = cache.map
      state.activeReviewHead = cache.head
      return cache
    }).catch(() => null).finally(() => {
      if (session.reviewLoad?.promise === promise) session.reviewLoad = undefined
    })
    session.reviewLoad = { id, revision, promise }
    return promise
  }

  /**
   * Keeps host review state locked to what is on screen, pre-warms the review cache immediately, and
   * silently pushes full step intel (`turnComplete: false`) to Gemini Live whenever the user navigates
   * a review with keyboard or clicks so voice replies have instant intel with zero follow-up tool calls.
   */
  private handleReviewContextChange(
    session: ActiveSession,
    reviewId: string,
    reviewState: VoiceActiveReviewState | null,
    immediate = false,
  ): void {
    const switchedReview = session.sessionState.activeReviewId !== reviewId
    const prevStep = switchedReview ? undefined : session.sessionState.activeReviewStep
    if (switchedReview) {
      clearActiveReview(session.sessionState)
      session.sessionState.activeReviewId = reviewId
    }

    if (reviewState) {
      session.sessionState.activeReviewStep = reviewState.step
      session.sessionState.activeReviewStepId = reviewState.stepId
      session.sessionState.activeReviewStepIds = reviewState.stepIds
      session.sessionState.activeReviewTotalSteps = reviewState.totalSteps
      if (reviewState.stepOrder && reviewState.stepOrder.length > 0) {
        session.sessionState.activeReviewStepOrder = reviewState.stepOrder
      }
      session.sessionState.activeReviewNode = reviewState.nodeId ?? reviewState.focus?.[0] ?? undefined
    }

    if (this.seat.reviewGet || this.seat.reviewMap) void this.contextReviewCache(session, reviewId)
    // hobkin gets the step with each request. The voice model does not, or it would answer for hobkin.
    if (session.startOptions?.brainMode) return

    const focusKey = reviewState?.nodeId ?? reviewState?.focus?.[0] ?? ''
    const stepKey = reviewState?.wholeGraph ? 'whole' : (reviewState?.stepId ?? reviewState?.step ?? 1)
    const placeKey = `${reviewId}:${stepKey}:${focusKey}`

    // Skip echoing back a move that voice's own `review_step` / `open_review` just returned intel for.
    if (!immediate && session.sessionState.lastFedReviewKey === placeKey) return
    if (
      !immediate &&
      !switchedReview &&
      session.sessionState.lastVoiceMoveAt &&
      Date.now() - session.sessionState.lastVoiceMoveAt < 500 &&
      prevStep !== undefined &&
      reviewState?.step === prevStep
    ) {
      session.sessionState.lastFedReviewKey = placeKey
      return
    }

    session.pendingReviewSync = { reviewId, reviewState, placeKey }
    this.scheduleReviewSyncFlush(session, immediate ? 0 : this.reviewContextDebounceMs)
  }

  private scheduleReviewSyncFlush(session: ActiveSession, delayMs: number): void {
    if (session.closed || !session.pendingReviewSync || !session.live?.isReady) return
    if (session.speaking || session.blockingTools > 0) return

    this.cancelReviewSync(session)
    const run = () => {
      session.reviewSyncTimer = null
      void this.flushPendingReviewSync(session)
    }
    if (delayMs <= 0) {
      run()
    } else {
      session.reviewSyncTimer = setTimeout(run, delayMs)
      session.reviewSyncTimer.unref?.()
    }
  }

  private async flushPendingReviewSync(session: ActiveSession): Promise<void> {
    if (session.closed || !session.live?.isReady || session.speaking || session.blockingTools > 0) return
    const pending = session.pendingReviewSync
    if (!pending) return
    session.pendingReviewSync = null

    if (session.sessionState.lastFedReviewKey === pending.placeKey) return
    const gen = ++session.reviewSyncGeneration

    const cache = await this.contextReviewCache(session, pending.reviewId)
    if (session.closed || !cache || gen !== session.reviewSyncGeneration || !session.live?.isReady) return
    if (session.sessionState.activeReviewId !== pending.reviewId) return

    const rs = pending.reviewState
    const intel = await buildStepIntel(cache, this.seat, {
      uiStep: rs?.step ?? 1,
      totalUiSteps: rs?.totalSteps,
      stepId: rs?.stepId,
      stepIds: rs?.stepIds,
      stepOrder: rs?.stepOrder ?? session.sessionState.activeReviewStepOrder,
      rawStep: rs?.step ?? 1,
      node: rs?.nodeId ?? undefined,
      includeCode: Boolean(rs?.codeNode),
      wholeGraph: rs?.wholeGraph,
    })

    if (session.closed || gen !== session.reviewSyncGeneration || !session.live?.isReady) return
    if (session.speaking || session.blockingTools > 0) {
      session.pendingReviewSync = pending
      return
    }
    session.sessionState.lastFedReviewKey = pending.placeKey
    const noteText = formatSilentStepIntel(intel)
    session.transcript?.recordContextNote({ reviewId: pending.reviewId, placeKey: pending.placeKey, text: noteText })
    session.live.sendContextNote(noteText)
  }

  private teardown(session: ActiveSession, reason: string, closeCode = 1000): void {
    if (session.closed) return
    session.closed = true
    if (reason === 'Stopped by user') {
      this.recentReloadHandle = null
    } else if (
      !session.agent && (reason === 'Window closed voice socket' || reason === 'Window voice socket error') &&
      session.resumptionHandle &&
      session.startOptions
    ) {
      this.recentReloadHandle = {
        caller: session.lease.principal.caller, generation: this.leases.generation,
        handle: session.resumptionHandle,
        key: this.reloadKey(session.startOptions),
        savedAt: Date.now(),
      }
    }
    this.abortSessionWork(session)
    this.cancelReviewSync(session)
    session.pendingReviewSync = null
    session.live?.close(1000, reason)
    session.live = null
    session.transcript?.end(reason)
    session.transcript = null
    if (this.active === session) this.active = null
    if (this.leases.isCurrent(session.lease)) this.leases.release(session.lease)
    if (session.socket.readyState === WS_OPEN) {
      try {
        session.socket.close(closeCode, reason)
      } catch {
        // Already closing.
      }
    }
  }
}

function labelForTool(name: string): string {
  switch (name) {
    case 'think': return 'Thinking…'
    case 'go_to': return 'Opening…'
    case 'end_voice': return 'Closing Voice Mode…'
    case 'ask_companion': return 'Sent to chat…'
    case 'open_url': return 'Opening page…'
    case 'render_html': return 'Rendering page…'
    case 'browser_control': return 'Using browser…'
    case 'list_agents': return 'Checking agents…'
    case 'read_agent': return 'Reading agent…'
    case 'list_projects': return 'Checking projects…'
    case 'start_agent': return 'Starting agent…'
    case 'message_agent': return 'Messaging agent…'
    case 'stop_agent': return 'Stopping agent…'
    case 'list_reviews': return 'Checking reviews…'
    case 'open_review': return 'Opening review…'
    case 'review_step': return 'Stepping through review…'
    case 'review_rebuild': return 'Requesting review rebuild…'
    case 'review_comment': return 'Adding review comment…'
    case 'review_discuss': return 'Asking review agent…'
    case 'review_verdict': return 'Review verdict…'
    case 'navigate_hobkin': return 'Switching view…'
    case 'search_memories': return 'Checking memories…'
    case 'save_memory': return 'Saving memory…'
    case 'list_action_items': return 'Checking action items…'
    case 'manage_action_item': return 'Updating action item…'
    case 'mark_all_reports_read': return 'Marking reports as read…'
    case 'list_reports_and_actions': return 'Checking reports & actions…'
    case 'read_recent_chat': return 'Reading chat context…'
    default: return `Running ${name}…`
  }
}
