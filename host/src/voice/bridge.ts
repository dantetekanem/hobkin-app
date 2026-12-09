import type { RawData, WebSocket } from 'ws'
import {
  isVoiceName,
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
import { GeminiKeyStore, MissingGeminiKeyError, redactSecret } from './credentials.ts'
import { GeminiLiveClient, type GeminiLiveOptions, type GeminiToolCall } from './gemini-live.ts'
import { buildStepIntel, formatSilentStepIntel, warmReviewCache } from './review-intel.ts'
import type { VoiceSettingsFile } from './settings.ts'
import type { VoiceTranscriptSession, VoiceTranscriptStore } from './transcripts.ts'
import {
  buildVoiceSystemInstruction,
  executeVoiceTool,
  gatherVoiceBrainSnapshot,
  voiceToolDeclarations,
  type VoiceBrainSnapshot,
  type VoiceHostSeat,
  type VoiceToolSessionState,
} from './tools.ts'

const WS_OPEN = 1
const MAX_PCM_CHUNK_BYTES = 128 * 1024
const UPDATE_FLUSH_QUIET_MS = 650
const USER_SPEECH_QUIET_MS = 2_500
const INTERRUPT_AUDIO_GUARD_MS = 950
const SOFT_SPEECH_RMS = 0.025
const BARGE_IN_TOOL_RMS = 0.055
const BARGE_IN_TOOL_FRAMES = 5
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
  hobkins?: ReadonlyArray<{
    id: string
    title?: string
    state?: string
    origin?: string
    turns?: number
    last?: { status?: string; said?: string; at?: string } | null
  }>
  runs?: ReadonlyArray<{
    id: string
    title?: string
    status?: string
    state?: string
    kind?: string
    scheduleId?: string
    project?: string
  }>
}

export interface VoiceBridgeOptions {
  seat: VoiceHostSeat
  keys?: GeminiKeyStore
  settings?: VoiceSettingsFile
  transcripts?: VoiceTranscriptStore
  createLiveClient?: (options: GeminiLiveOptions) => GeminiLiveClient
  log?: (line: string) => void
  /** Quiet delay before flushing proactive background agent updates into live voice (default 650 ms). */
  updateFlushMs?: number
  /** Minimum silence after the user stops speaking before background updates may speak (default 2500 ms). */
  userQuietMs?: number
  /** Minimum delay after a tool starts before live mic voice counts as a new overwriting command (default 350 ms). */
  toolBargeInGraceMs?: number
  /** Debounce delay before silently feeding manual keyboard review step changes to the live model (default 180 ms). */
  reviewContextDebounceMs?: number
}

interface ActiveSession {
  socket: WebSocket
  live: GeminiLiveClient | null
  paused: boolean
  speaking: boolean
  userTurnInProgress: boolean
  userSpeakingUntil: number
  toolStartedAt: number
  speechFramesDuringTool: number
  suppressAudioUntil: number
  runningTools: number
  activeTools: Map<string, AbortController>
  providerCancelledTools: Set<string>
  userAbortedTools: Set<string>
  thinking: 'low' | 'medium' | 'high'
  brain?: VoiceBrainSnapshot
  context?: VoiceActiveContext
  sessionState: VoiceToolSessionState
  startedAt: number
  knownHobkins: Map<string, { state: string; title: string; turns: number; lastAt: string | null }>
  announcedKeys: Set<string>
  pendingUpdates: string[]
  flushTimer: ReturnType<typeof setTimeout> | null
  pendingReviewSync: { reviewId: string; reviewState?: VoiceActiveReviewState | null; placeKey: string } | null
  reviewSyncTimer: ReturnType<typeof setTimeout> | null
  reviewSyncGeneration: number
  transcript: VoiceTranscriptSession | null
  closed: boolean
}

/**
 * Bridges authenticated `/voice` window WebSockets to Gemini Live on the host.
 * Keeps credentials strictly on the host, enforces opt-in session lifecycles,
 * and dispatches Gemini tool calls straight into Hobkin's live agent handlers.
 */
export class VoiceBridge {
  private readonly seat: VoiceHostSeat
  private readonly keys: GeminiKeyStore
  private readonly settings?: VoiceSettingsFile
  private readonly transcripts?: VoiceTranscriptStore
  private readonly createLiveClient: (options: GeminiLiveOptions) => GeminiLiveClient
  private readonly log: (line: string) => void
  private readonly updateFlushMs: number
  private readonly userQuietMs: number
  private readonly toolBargeInGraceMs: number
  private readonly reviewContextDebounceMs: number
  private active: ActiveSession | null = null

  constructor(options: VoiceBridgeOptions) {
    this.seat = options.seat
    this.keys = options.keys ?? new GeminiKeyStore()
    this.settings = options.settings
    this.transcripts = options.transcripts
    this.createLiveClient = options.createLiveClient ?? ((liveOptions) => new GeminiLiveClient(liveOptions))
    this.log = options.log ?? (() => {})
    this.updateFlushMs = options.updateFlushMs ?? UPDATE_FLUSH_QUIET_MS
    this.userQuietMs = options.userQuietMs ?? USER_SPEECH_QUIET_MS
    this.toolBargeInGraceMs = options.toolBargeInGraceMs ?? TOOL_BARGE_IN_GRACE_MS
    this.reviewContextDebounceMs = options.reviewContextDebounceMs ?? REVIEW_CONTEXT_DEBOUNCE_MS
  }

  /** True while a voice session is open, so the host auto-reloader does not cut off a live call. */
  get isActive(): boolean {
    return this.active !== null && !this.active.closed
  }

  handleConnection(socket: WebSocket): void {
    // Only one voice session runs at a time; opening a new one cleanly replaces any stale one.
    if (this.active && !this.active.closed) {
      this.teardown(this.active, 'Replaced by a new voice session')
    }

    const session: ActiveSession = {
      socket,
      live: null,
      paused: false,
      speaking: false,
      userTurnInProgress: false,
      userSpeakingUntil: 0,
      toolStartedAt: 0,
      speechFramesDuringTool: 0,
      suppressAudioUntil: 0,
      runningTools: 0,
      activeTools: new Map(),
      providerCancelledTools: new Set(),
      userAbortedTools: new Set(),
      thinking: VOICE_THINKING_DEFAULT,
      sessionState: {},
      startedAt: Date.now(),
      knownHobkins: new Map(),
      announcedKeys: new Set(),
      pendingUpdates: [],
      flushTimer: null,
      pendingReviewSync: null,
      reviewSyncTimer: null,
      reviewSyncGeneration: 0,
      transcript: null,
      closed: false,
    }
    this.active = session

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
    if (this.active) this.teardown(this.active, 'Host closing')
    this.keys.clear()
  }

  /**
   * Observes live Hobkin host state transitions while a voice session is open.
   * Only interactive durable hobkin agents finishing a live turn queue proactive updates
   * (delivered at quiet turn boundaries). Routines, short schedules, dream jobs, work runs,
   * and raw `snapshot.runs` never interrupt Voice Mode.
   */
  observeHostState(snapshot: ObservedHostSnapshot | null | undefined): void {
    const session = this.active
    if (!session || session.closed || !session.live?.isReady || !snapshot) return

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
    if (session.closed) return
    const trimmed = snippet.length > 380 ? `${snippet.slice(0, 379)}…` : snippet
    const hasQuestion = /\?/.test(trimmed)
    const detail = trimmed
      ? `Agent "${title}" (id: ${id}) finished its turn (${status}${hasQuestion ? ', appears to have a question/decision for the user' : ''}). Latest reply: "${trimmed}"`
      : `Agent "${title}" (id: ${id}) finished its turn (${status}) and is waiting.`
    this.queueProactiveUpdate(session, detail)
  }

  private queueProactiveUpdate(session: ActiveSession, detail: string): void {
    if (session.closed) return
    session.pendingUpdates.push(detail)
    if (session.pendingUpdates.length > 6) {
      session.pendingUpdates.splice(0, session.pendingUpdates.length - 6)
    }
    this.scheduleUpdateFlush(session)
  }

  private cancelUpdateFlush(session: ActiveSession): void {
    if (session.flushTimer) {
      clearTimeout(session.flushTimer)
      session.flushTimer = null
    }
  }

  private scheduleUpdateFlush(session: ActiveSession): void {
    if (session.closed || session.pendingUpdates.length === 0) return
    if (session.paused || session.speaking || session.runningTools > 0 || !session.live?.isReady) return

    const now = Date.now()
    // User speech always has highest priority: never inject background news while the user is talking
    // or while their active turn is still being answered. Wait until sustained quiet after their turn ends.
    const quietAt = session.userTurnInProgress
      ? Math.max(session.userSpeakingUntil + Math.max(this.userQuietMs, 1_500), now + this.userQuietMs)
      : session.userSpeakingUntil
    const delayMs = Math.max(this.updateFlushMs, quietAt - now)

    this.cancelUpdateFlush(session)
    session.flushTimer = setTimeout(() => {
      session.flushTimer = null
      const checkNow = Date.now()
      if (session.closed || session.paused || session.speaking || session.runningTools > 0 || !session.live?.isReady) return
      if (session.pendingUpdates.length === 0) return
      // Re-check user speech guard right before sending; reschedule if the user spoke recently.
      if (checkNow < session.userSpeakingUntil) {
        this.scheduleUpdateFlush(session)
        return
      }
      if (session.userTurnInProgress) {
        // Clear a dangling userTurnInProgress only after extended silence (e.g. ambient noise / cough with no reply).
        if (checkNow < session.userSpeakingUntil + Math.max(this.userQuietMs, 1_500)) {
          this.scheduleUpdateFlush(session)
          return
        }
        session.userTurnInProgress = false
      }
      const batch = session.pendingUpdates.splice(0, session.pendingUpdates.length)
      const payload = [
        '[LIVE AGENT UPDATE — DO NOT SAY THE BRACKETED TAG ALOUD]',
        ...batch.map((line) => `- ${line}`),
        'Briefly notify the user in 1 short sentence: share the key result or question and ask if they want to handle it now or stay on topic.',
      ].join('\n')
      this.log(`Voice proactive agent update (${batch.length})`)
      session.transcript?.recordProactiveUpdate(batch.length, payload)
      session.live.sendUserText(payload)
    }, delayMs)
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

  private handleBinaryAudio(session: ActiveSession, raw: RawData): void {
    if (session.paused || !session.live?.isReady) return
    const buffer = Buffer.isBuffer(raw)
      ? raw
      : Array.isArray(raw)
        ? Buffer.concat(raw)
        : Buffer.from(raw as ArrayBuffer)
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_PCM_CHUNK_BYTES) return

    // Live user speech always takes priority over queued background news and can overwrite slow tools.
    const rms = pcm16BufferRms(buffer)
    if (rms >= SOFT_SPEECH_RMS) {
      session.userSpeakingUntil = Date.now() + this.userQuietMs
      session.userTurnInProgress = true
      this.cancelUpdateFlush(session)
    }
    if (session.runningTools > 0 && Date.now() - session.toolStartedAt >= this.toolBargeInGraceMs) {
      if (rms >= BARGE_IN_TOOL_RMS) {
        session.speechFramesDuringTool += 1
        if (session.speechFramesDuringTool >= BARGE_IN_TOOL_FRAMES) {
          session.speechFramesDuringTool = 0
          this.handleUserInterrupt(session, 'barge_in')
        }
      } else {
        session.speechFramesDuringTool = 0
      }
    } else {
      session.speechFramesDuringTool = 0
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

    switch (message.type) {
      case 'start':
        await this.startLive(session, message)
        return
      case 'context':
        session.context = message.context
        session.transcript?.recordContextChange(message.context)
        if (message.context?.openReview) {
          this.handleReviewContextChange(session, message.context.openReview, message.context.reviewState ?? null)
        }
        return
      case 'pause':
        session.paused = message.paused === true
        session.transcript?.recordPause(session.paused)
        if (session.paused) {
          session.speaking = false
          this.cancelUpdateFlush(session)
          session.live?.sendAudioStreamEnd()
          this.setPhase(session, 'paused')
        } else {
          this.setPhase(session, session.runningTools > 0 ? 'thinking' : 'listening')
          this.scheduleUpdateFlush(session)
        }
        return
      case 'interrupt':
        this.handleUserInterrupt(session, 'client')
        return
      case 'text':
        if (typeof message.text === 'string' && message.text.trim()) {
          session.suppressAudioUntil = 0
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

  private handleUserInterrupt(session: ActiveSession, source: 'client' | 'barge_in'): void {
    const hadSpeaking = session.speaking
    const runningTools = session.runningTools
    session.speaking = false
    session.suppressAudioUntil = Date.now() + INTERRUPT_AUDIO_GUARD_MS
    this.cancelUpdateFlush(session)
    session.transcript?.recordInterrupt(source, hadSpeaking, runningTools)
    this.abortInFlightTools(session, 'user')
    this.sendEvent(session, { type: 'interrupted' })
    if (!session.paused) this.setPhase(session, 'listening')
  }

  private abortInFlightTools(session: ActiveSession, source: 'user' | 'provider', ids?: readonly string[]): void {
    const targets = ids ? ids : [...session.activeTools.keys()]
    if (targets.length > 0) {
      session.transcript?.recordToolCancelled(source, targets)
    }
    for (const id of targets) {
      if (source === 'provider') session.providerCancelledTools.add(id)
      else session.userAbortedTools.add(id)
      const controller = session.activeTools.get(id)
      if (controller && !controller.signal.aborted) {
        controller.abort()
      }
    }
  }

  private async startLive(session: ActiveSession, message: Extract<VoiceClientEvent, { type: 'start' }>): Promise<void> {
    if (session.transcript) {
      session.transcript.end('Restarted session')
      session.transcript = null
    }
    session.live?.close(1000, 'Restarting session')
    session.live = null
    session.paused = false
    session.speaking = false
    session.userTurnInProgress = false
    session.userSpeakingUntil = 0
    session.toolStartedAt = 0
    session.speechFramesDuringTool = 0
    session.suppressAudioUntil = 0
    this.abortInFlightTools(session, 'provider')
    session.runningTools = 0
    session.activeTools.clear()
    session.providerCancelledTools.clear()
    session.userAbortedTools.clear()
    session.sessionState = {
      ...(message.context?.openReview ? { activeReviewId: message.context.openReview } : {}),
      ...(message.context?.reviewState
        ? {
            activeReviewStep: message.context.reviewState.step,
            activeReviewStepId: message.context.reviewState.stepId,
            activeReviewStepIds: message.context.reviewState.stepIds,
            activeReviewTotalSteps: message.context.reviewState.totalSteps,
            activeReviewStepOrder: message.context.reviewState.stepOrder,
            activeReviewNode: message.context.reviewState.nodeId ?? undefined,
          }
        : {}),
    }
    session.startedAt = Date.now()
    session.knownHobkins.clear()
    session.announcedKeys.clear()
    session.pendingUpdates.length = 0
    this.cancelUpdateFlush(session)
    this.cancelReviewSync(session)
    session.pendingReviewSync = null
    session.context = message.context

    const saved = this.settings?.readRaw()
    const voice = isVoiceName(message.voice) ? message.voice : (saved?.voice ?? VOICE_NAME_DEFAULT)
    const thinking = isVoiceThinkingLevel(message.thinking) ? message.thinking : (saved?.thinking ?? VOICE_THINKING_DEFAULT)
    const personality = sanitizeVoicePersonality(
      typeof message.personality === 'string' ? message.personality : (saved?.personality ?? ''),
    )
    const model = typeof message.model === 'string' && message.model.trim() ? message.model.trim() : VOICE_MODEL_DEFAULT
    const opRef = typeof message.opRef === 'string' && message.opRef.trim() ? message.opRef.trim() : saved?.opRef
    const nativeBrowser = this.seat.nativeBrowserEnabled ? this.seat.nativeBrowserEnabled() : true
    const tools = voiceToolDeclarations(nativeBrowser)
    session.thinking = thinking

    session.transcript =
      this.transcripts?.openSession({
        model,
        voice,
        thinking,
        hasPersonality: Boolean(personality),
        personalityChars: personality.length,
        nativeBrowser,
        toolCount: tools.length,
        context: message.context,
      }) ?? null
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

    let resolved: { apiKey: string; source: 'settings' | 'env' | 'zshrc' | '1password' }
    let brain: VoiceBrainSnapshot
    let prewarmedReview: Awaited<ReturnType<typeof warmReviewCache>> = null
    try {
      ;[resolved, brain, prewarmedReview] = await Promise.all([
        this.keys.resolve(opRef),
        gatherVoiceBrainSnapshot(this.seat),
        message.context?.openReview
          ? warmReviewCache(this.seat, message.context.openReview).catch(() => null)
          : Promise.resolve(null),
      ])
    } catch (error) {
      if (session.closed) return
      const msg = error instanceof Error ? error.message : String(error)
      const code = error instanceof MissingGeminiKeyError ? 'missing_key' : 'provider'
      session.transcript?.recordError({ code, message: msg, phase: 'error' })
      this.setPhase(session, 'error', msg)
      this.sendEvent(session, { type: 'error', message: msg, code })
      return
    }
    if (session.closed) return
    session.transcript?.setSecret(resolved.apiKey)
    if (prewarmedReview) {
      session.sessionState.reviewCache = prewarmedReview
      if (prewarmedReview.map) {
        session.sessionState.activeReviewMap = prewarmedReview.map
        session.sessionState.activeReviewHead = prewarmedReview.head
      }
    }
    session.brain = brain
    for (const a of brain.agents ?? []) {
      session.knownHobkins.set(a.id, {
        state: a.state,
        title: a.title,
        turns: a.turns ?? 0,
        lastAt: a.last?.at ?? null,
      })
    }

    const systemInstruction = buildVoiceSystemInstruction(session.context, brain, voice, personality, { nativeBrowser })

    session.live = this.createLiveClient({
      apiKey: resolved.apiKey,
      model,
      voice,
      systemInstruction,
      tools,
      callbacks: {
        onSetupComplete: () => {
          if (session.closed) return
          session.transcript?.recordReady({
            setupMs: Date.now() - session.startedAt,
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
          })
          this.setPhase(session, session.paused ? 'paused' : 'listening')
          if (session.context?.openReview) {
            this.handleReviewContextChange(session, session.context.openReview, session.context.reviewState ?? null, true)
          }
        },
        onAudio: (pcm24k) => {
          if (session.closed || session.paused) return
          if (session.suppressAudioUntil > Date.now()) return
          session.suppressAudioUntil = 0
          if (!session.speaking) {
            session.speaking = true
            this.cancelUpdateFlush(session)
            this.setPhase(session, 'speaking')
          }
          this.sendAudio(session, pcm24k)
        },
        onInputTranscript: (text) => {
          if (session.closed) return
          // User is actively speaking: hold all background news and cut assistant speech immediately.
          // Do NOT abort freshly started tools on delayed ASR chunks from the triggering utterance;
          // sustained new mic speech (handleBinaryAudio) or explicit interrupt aborts running tools.
          session.userTurnInProgress = true
          session.userSpeakingUntil = Date.now() + this.userQuietMs
          this.cancelUpdateFlush(session)
          if (session.speaking) {
            session.speaking = false
            session.suppressAudioUntil = Date.now() + INTERRUPT_AUDIO_GUARD_MS
            session.transcript?.recordInterrupt('input_transcript', true, session.runningTools)
            this.sendEvent(session, { type: 'interrupted' })
            if (!session.paused && session.runningTools === 0) this.setPhase(session, 'listening')
          }
          session.transcript?.recordTranscriptChunk('user', text)
          this.sendEvent(session, { type: 'transcript', role: 'user', text, final: false })
        },
        onOutputTranscript: (text) => {
          if (session.closed) return
          if (session.suppressAudioUntil > Date.now()) {
            session.transcript?.recordTranscriptChunk('assistant', text, { suppressed: true })
            return
          }
          session.transcript?.recordTranscriptChunk('assistant', text)
          this.sendEvent(session, { type: 'transcript', role: 'assistant', text, final: false })
        },
        onInterrupted: () => {
          if (session.closed) return
          const hadSpeaking = session.speaking
          const runningTools = session.runningTools
          session.speaking = false
          session.userTurnInProgress = true
          session.userSpeakingUntil = Date.now() + this.userQuietMs
          session.suppressAudioUntil = 0
          this.cancelUpdateFlush(session)
          session.transcript?.recordInterrupt('provider', hadSpeaking, runningTools)
          this.abortInFlightTools(session, 'provider')
          this.sendEvent(session, { type: 'interrupted' })
          if (!session.paused) this.setPhase(session, 'listening')
        },
        onTurnComplete: () => {
          if (session.closed) return
          session.speaking = false
          session.userTurnInProgress = false
          session.suppressAudioUntil = 0
          session.transcript?.recordTurnComplete()
          this.sendEvent(session, { type: 'turnComplete' })
          if (!session.paused && session.runningTools === 0) {
            this.setPhase(session, 'listening')
            this.scheduleUpdateFlush(session)
            this.scheduleReviewSyncFlush(session, 0)
          }
        },
        onToolCallCancelled: (ids) => {
          this.abortInFlightTools(session, 'provider', ids)
        },
        onToolCalls: (calls) => {
          if (session.closed) return
          session.suppressAudioUntil = 0
          void this.runToolCalls(session, calls)
        },
        onError: (errMsg) => {
          if (session.closed) return
          const safe = redactSecret(errMsg, resolved.apiKey)
          this.log(`Voice provider error: ${safe}`)
          session.transcript?.recordError({ code: 'provider', message: safe, phase: 'error' })
          this.setPhase(session, 'error', safe)
          this.sendEvent(session, { type: 'error', message: safe, code: 'provider' })
        },
        onClose: (code, reason) => {
          if (session.closed) return
          session.transcript?.recordProviderClose(code, reason)
          if (code === 1000 || code === 1001) return
          const detail = reason ? `Gemini Live closed (${code}): ${reason}` : `Gemini Live closed (${code}).`
          this.log(detail)
          // Clear cached key on auth-like rejections so the next try re-reads fresh credentials.
          if (code === 1008 || /api key|auth|permission|unauthenticated/i.test(reason)) {
            this.keys.clear()
          }
          session.transcript?.recordError({ code: 'provider', message: detail, phase: 'error' })
          this.setPhase(session, 'error', detail)
          this.sendEvent(session, { type: 'error', message: detail, code: 'provider' })
        },
      },
    })
  }

  private async runToolCalls(session: ActiveSession, calls: readonly GeminiToolCall[]): Promise<void> {
    session.runningTools += calls.length
    session.toolStartedAt = Date.now()
    session.speechFramesDuringTool = 0
    this.cancelUpdateFlush(session)
    this.setPhase(session, 'thinking')

    const responses: Array<{ id: string; name: string; response: Record<string, unknown> }> = []
    for (const call of calls) {
      if (session.closed || session.providerCancelledTools.has(call.id)) {
        session.runningTools = Math.max(0, session.runningTools - 1)
        if (!session.closed) {
          session.transcript?.recordToolCall(call.id, call.name, call.args)
          session.transcript?.recordToolResult({
            id: call.id,
            name: call.name,
            status: 'cancelled',
            durationMs: 0,
            summary: 'Cancelled by provider before execution',
          })
        }
        continue
      }
      if (session.userAbortedTools.has(call.id)) {
        session.runningTools = Math.max(0, session.runningTools - 1)
        session.transcript?.recordToolCall(call.id, call.name, call.args)
        session.transcript?.recordToolResult({
          id: call.id,
          name: call.name,
          status: 'aborted',
          durationMs: 0,
          summary: 'Cancelled because user interrupted before execution',
        })
        responses.push({
          id: call.id,
          name: call.name,
          response: { cancelled: true, note: 'Cancelled because the user interrupted with a new instruction.' },
        })
        continue
      }
      const controller = new AbortController()
      const callStartedAt = Date.now()
      session.activeTools.set(call.id, controller)
      session.transcript?.recordToolCall(call.id, call.name, call.args)
      this.log(`Voice tool call: ${call.name}`)
      this.sendEvent(session, { type: 'tool', id: call.id, name: call.name, summary: labelForTool(call.name), status: 'running' })
      try {
        const result = await executeVoiceTool(this.seat, call.name, call.args, session.context, {
          thinking: session.thinking,
          brain: session.brain,
          sessionState: session.sessionState,
          signal: controller.signal,
          emitEvent: (event) => {
            if (session.closed || session.providerCancelledTools.has(call.id) || session.userAbortedTools.has(call.id)) return
            this.sendEvent(session, event)
          },
        })
        if (session.closed || session.providerCancelledTools.has(call.id)) {
          if (!session.closed) {
            session.transcript?.recordToolResult({
              id: call.id,
              name: call.name,
              status: 'cancelled',
              durationMs: Date.now() - callStartedAt,
              summary: 'Cancelled by provider',
            })
          }
          continue
        }
        if (session.userAbortedTools.has(call.id)) {
          session.transcript?.recordToolResult({
            id: call.id,
            name: call.name,
            status: 'aborted',
            durationMs: Date.now() - callStartedAt,
            summary: 'Interrupted by user',
          })
          this.sendEvent(session, { type: 'tool', id: call.id, name: call.name, summary: 'Interrupted', status: 'done' })
          responses.push({
            id: call.id,
            name: call.name,
            response: { cancelled: true, note: 'Interrupted by user—follow their latest instruction instead.' },
          })
          continue
        }
        this.log(`Voice tool ok: ${call.name} -> ${result.summary}`)
        session.transcript?.recordToolResult({
          id: call.id,
          name: call.name,
          status: 'done',
          durationMs: Date.now() - callStartedAt,
          summary: result.summary,
          output: result.output,
          ...(result.navigate ? { navigate: result.navigate } : {}),
        })
        this.sendEvent(session, { type: 'tool', id: call.id, name: call.name, summary: result.summary, status: 'done' })
        if (result.navigate) this.sendEvent(session, result.navigate)
        responses.push({ id: call.id, name: call.name, response: { output: result.output } })
      } catch (error) {
        if (session.closed || session.providerCancelledTools.has(call.id)) {
          if (!session.closed) {
            session.transcript?.recordToolResult({
              id: call.id,
              name: call.name,
              status: 'cancelled',
              durationMs: Date.now() - callStartedAt,
              summary: 'Cancelled by provider',
            })
          }
          continue
        }
        if (session.userAbortedTools.has(call.id) || controller.signal.aborted) {
          this.log(`Voice tool aborted by user: ${call.name}`)
          session.transcript?.recordToolResult({
            id: call.id,
            name: call.name,
            status: 'aborted',
            durationMs: Date.now() - callStartedAt,
            summary: 'Interrupted by user',
          })
          this.sendEvent(session, { type: 'tool', id: call.id, name: call.name, summary: 'Interrupted', status: 'done' })
          responses.push({
            id: call.id,
            name: call.name,
            response: { cancelled: true, note: 'Interrupted by user—follow their latest instruction instead.' },
          })
          continue
        }
        const msg = error instanceof Error ? error.message : String(error)
        this.log(`Voice tool failed: ${call.name} -> ${msg}`)
        session.transcript?.recordToolResult({
          id: call.id,
          name: call.name,
          status: 'error',
          durationMs: Date.now() - callStartedAt,
          summary: msg,
          error: msg,
        })
        this.sendEvent(session, { type: 'tool', id: call.id, name: call.name, summary: msg, status: 'error' })
        responses.push({ id: call.id, name: call.name, response: { error: msg } })
      } finally {
        session.activeTools.delete(call.id)
        session.runningTools = Math.max(0, session.runningTools - 1)
      }
    }

    if (!session.closed && responses.length > 0) {
      session.live?.sendToolResponses(responses)
    }
    if (!session.closed && session.runningTools === 0 && !session.speaking) {
      this.scheduleReviewSyncFlush(session, this.reviewContextDebounceMs)
    }
  }

  private cancelReviewSync(session: ActiveSession): void {
    if (session.reviewSyncTimer) {
      clearTimeout(session.reviewSyncTimer)
      session.reviewSyncTimer = null
    }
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
      session.sessionState.activeReviewId = reviewId
      delete session.sessionState.activeReviewMap
      delete session.sessionState.reviewCache
      delete session.sessionState.activeReviewHead
      delete session.sessionState.activeReviewStep
      delete session.sessionState.activeReviewStepId
      delete session.sessionState.activeReviewStepIds
      delete session.sessionState.activeReviewTotalSteps
      delete session.sessionState.activeReviewStepOrder
      delete session.sessionState.activeReviewNode
      delete session.sessionState.lastFedReviewKey
      delete session.sessionState.lastVerdictPreview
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

    // Always pre-warm the review cache in the background the moment a review is on screen.
    if (session.sessionState.reviewCache?.id !== reviewId && (this.seat.reviewGet || this.seat.reviewMap)) {
      void warmReviewCache(this.seat, reviewId, session.sessionState.reviewCache)
        .then((cache) => {
          if (session.closed || !cache || session.sessionState.activeReviewId !== reviewId) return
          session.sessionState.reviewCache = cache
          if (cache.map) {
            session.sessionState.activeReviewMap = cache.map
            session.sessionState.activeReviewHead = cache.head
          }
        })
        .catch(() => {})
    }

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
    if (session.speaking || session.runningTools > 0) return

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
    if (session.closed || !session.live?.isReady || session.speaking || session.runningTools > 0) return
    const pending = session.pendingReviewSync
    if (!pending) return
    session.pendingReviewSync = null

    if (session.sessionState.lastFedReviewKey === pending.placeKey) return
    const gen = ++session.reviewSyncGeneration

    const cache = await warmReviewCache(this.seat, pending.reviewId, session.sessionState.reviewCache).catch(() => null)
    if (session.closed || !cache || gen !== session.reviewSyncGeneration || !session.live?.isReady) return
    if (session.sessionState.activeReviewId !== pending.reviewId) return

    session.sessionState.reviewCache = cache
    if (cache.map) {
      session.sessionState.activeReviewMap = cache.map
      session.sessionState.activeReviewHead = cache.head
    }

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
    if (session.speaking || session.runningTools > 0) {
      session.pendingReviewSync = pending
      return
    }
    session.sessionState.lastFedReviewKey = pending.placeKey
    const noteText = formatSilentStepIntel(intel)
    session.transcript?.recordContextNote({ reviewId: pending.reviewId, placeKey: pending.placeKey, text: noteText })
    session.live.sendContextNote(noteText)
  }

  private teardown(session: ActiveSession, reason: string): void {
    if (session.closed) return
    session.closed = true
    this.cancelUpdateFlush(session)
    this.cancelReviewSync(session)
    session.pendingReviewSync = null
    this.abortInFlightTools(session, 'provider')
    session.activeTools.clear()
    session.live?.close(1000, reason)
    session.live = null
    session.transcript?.end(reason)
    session.transcript = null
    if (this.active === session) this.active = null
    if (session.socket.readyState === WS_OPEN) {
      try {
        session.socket.close(1000, reason)
      } catch {
        // Already closing.
      }
    }
  }
}

function labelForTool(name: string): string {
  switch (name) {
    case 'ask_companion': return 'Thinking with companion…'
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
    case 'review_comment': return 'Adding review comment…'
    case 'review_discuss': return 'Asking review agent…'
    case 'review_verdict': return 'Review verdict…'
    case 'navigate_hobkin': return 'Switching view…'
    case 'search_memories': return 'Checking memories…'
    case 'save_memory': return 'Saving memory…'
    case 'list_reports_and_actions': return 'Checking reports & actions…'
    case 'read_recent_chat': return 'Reading chat context…'
    default: return `Running ${name}…`
  }
}
