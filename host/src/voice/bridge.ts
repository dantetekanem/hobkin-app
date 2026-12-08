import type { RawData, WebSocket } from 'ws'
import {
  isVoiceName,
  isVoiceThinkingLevel,
  sanitizeVoicePersonality,
  VOICE_MODEL_DEFAULT,
  VOICE_NAME_DEFAULT,
  VOICE_THINKING_DEFAULT,
  type VoiceActiveContext,
  type VoiceClientEvent,
  type VoiceHostEvent,
  type VoicePhase,
} from '#shared/protocol/voice.ts'
import { GeminiKeyStore, MissingGeminiKeyError, redactSecret } from './credentials.ts'
import { GeminiLiveClient, type GeminiLiveOptions, type GeminiToolCall } from './gemini-live.ts'
import type { VoiceSettingsFile } from './settings.ts'
import {
  buildVoiceSystemInstruction,
  executeVoiceTool,
  gatherVoiceBrainSnapshot,
  VOICE_TOOL_DECLARATIONS,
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
    turns?: number
    last?: { status?: string; said?: string; at?: string } | null
  }>
  runs?: ReadonlyArray<{
    id: string
    title?: string
    status?: string
    state?: string
    kind?: string
    project?: string
  }>
}

export interface VoiceBridgeOptions {
  seat: VoiceHostSeat
  keys?: GeminiKeyStore
  settings?: VoiceSettingsFile
  createLiveClient?: (options: GeminiLiveOptions) => GeminiLiveClient
  log?: (line: string) => void
  /** Quiet delay before flushing proactive background agent updates into live voice (default 650 ms). */
  updateFlushMs?: number
  /** Minimum silence after the user stops speaking before background updates may speak (default 2500 ms). */
  userQuietMs?: number
  /** Minimum delay after a tool starts before live mic voice counts as a new overwriting command (default 350 ms). */
  toolBargeInGraceMs?: number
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
  knownHobkins: Map<string, { state: string; title: string; turns: number; lastAt: string | null }>
  knownRuns: Map<string, { status: string; title: string }>
  announcedKeys: Set<string>
  pendingUpdates: string[]
  flushTimer: ReturnType<typeof setTimeout> | null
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
  private readonly createLiveClient: (options: GeminiLiveOptions) => GeminiLiveClient
  private readonly log: (line: string) => void
  private readonly updateFlushMs: number
  private readonly userQuietMs: number
  private readonly toolBargeInGraceMs: number
  private active: ActiveSession | null = null

  constructor(options: VoiceBridgeOptions) {
    this.seat = options.seat
    this.keys = options.keys ?? new GeminiKeyStore()
    this.settings = options.settings
    this.createLiveClient = options.createLiveClient ?? ((liveOptions) => new GeminiLiveClient(liveOptions))
    this.log = options.log ?? (() => {})
    this.updateFlushMs = options.updateFlushMs ?? UPDATE_FLUSH_QUIET_MS
    this.userQuietMs = options.userQuietMs ?? USER_SPEECH_QUIET_MS
    this.toolBargeInGraceMs = options.toolBargeInGraceMs ?? TOOL_BARGE_IN_GRACE_MS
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
      knownHobkins: new Map(),
      knownRuns: new Map(),
      announcedKeys: new Set(),
      pendingUpdates: [],
      flushTimer: null,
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
   * Queues proactive updates whenever a background durable hobkin or job finishes,
   * fails, or waits for user input, and delivers them only at quiet turn boundaries.
   */
  observeHostState(snapshot: ObservedHostSnapshot | null | undefined): void {
    const session = this.active
    if (!session || session.closed || !session.live?.isReady || !snapshot) return

    if (Array.isArray(snapshot.hobkins)) {
      for (const h of snapshot.hobkins) {
        if (!h?.id) continue
        const state = h.state ?? 'waiting'
        const title = h.title?.trim() || h.id
        const turns = typeof h.turns === 'number' ? h.turns : 0
        const lastAt = typeof h.last?.at === 'string' ? h.last.at : null
        const prev = session.knownHobkins.get(h.id)

        const transitionedFromWorking = prev?.state === 'working' && state === 'waiting'
        const brandNewCompletedTurn =
          prev !== undefined && state === 'waiting' && lastAt !== null && lastAt !== prev.lastAt && turns >= prev.turns
        const newlySpawnedAndFinished = prev === undefined && state === 'waiting' && turns > 0 && lastAt !== null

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

    if (Array.isArray(snapshot.runs)) {
      for (const r of snapshot.runs) {
        if (!r?.id) continue
        const status = String(r.status ?? r.state ?? '')
        const title = r.title?.trim() || r.kind?.trim() || r.id
        const prev = session.knownRuns.get(r.id)
        session.knownRuns.set(r.id, { status, title })

        const wasActive = prev !== undefined && /^(running|queued|working)$/i.test(prev.status)
        const nowDone = /^(completed|done|failed|error)$/i.test(status)
        if (wasActive && nowDone) {
          const dedupeKey = `run:${r.id}:${status}`
          if (!session.announcedKeys.has(dedupeKey)) {
            session.announcedKeys.add(dedupeKey)
            this.queueProactiveUpdate(
              session,
              `Background job "${title}" (${r.id}) ${status}.`,
            )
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
      session.live.sendUserText(payload)
    }, delayMs)
    session.flushTimer.unref?.()
  }

  private sendEvent(session: ActiveSession, event: VoiceHostEvent): void {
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
          this.handleUserInterrupt(session)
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
        if (message.context?.openReview) {
          if (session.sessionState.activeReviewId !== message.context.openReview) {
            session.sessionState.activeReviewId = message.context.openReview
            delete session.sessionState.activeReviewMap
            delete session.sessionState.activeReviewHead
            delete session.sessionState.activeReviewStep
            delete session.sessionState.activeReviewNode
            delete session.sessionState.lastVerdictPreview
          }
        }
        return
      case 'pause':
        session.paused = message.paused === true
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
        this.handleUserInterrupt(session)
        return
      case 'text':
        if (typeof message.text === 'string' && message.text.trim()) {
          session.suppressAudioUntil = 0
          session.live?.sendUserText(message.text)
          this.setPhase(session, 'thinking')
        }
        return
      case 'stop':
        this.teardown(session, 'Stopped by user')
        return
    }
  }

  private handleUserInterrupt(session: ActiveSession): void {
    session.speaking = false
    session.suppressAudioUntil = Date.now() + INTERRUPT_AUDIO_GUARD_MS
    this.cancelUpdateFlush(session)
    this.abortInFlightTools(session, 'user')
    this.sendEvent(session, { type: 'interrupted' })
    if (!session.paused) this.setPhase(session, 'listening')
  }

  private abortInFlightTools(session: ActiveSession, source: 'user' | 'provider', ids?: readonly string[]): void {
    const targets = ids ? ids : [...session.activeTools.keys()]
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
    }
    session.knownHobkins.clear()
    session.knownRuns.clear()
    session.announcedKeys.clear()
    session.pendingUpdates.length = 0
    this.cancelUpdateFlush(session)
    session.context = message.context

    const saved = this.settings?.readRaw()
    if (saved?.enabled === false) {
      const msg = 'Voice Mode is turned off in Settings. Enable it under Settings → Voice mode.'
      this.setPhase(session, 'error', msg)
      this.sendEvent(session, { type: 'error', message: msg, code: 'disabled' })
      return
    }

    const voice = isVoiceName(message.voice) ? message.voice : (saved?.voice ?? VOICE_NAME_DEFAULT)
    const thinking = isVoiceThinkingLevel(message.thinking) ? message.thinking : (saved?.thinking ?? VOICE_THINKING_DEFAULT)
    const personality = sanitizeVoicePersonality(
      typeof message.personality === 'string' ? message.personality : (saved?.personality ?? ''),
    )
    const model = typeof message.model === 'string' && message.model.trim() ? message.model.trim() : VOICE_MODEL_DEFAULT
    const opRef = typeof message.opRef === 'string' && message.opRef.trim() ? message.opRef.trim() : saved?.opRef
    session.thinking = thinking

    this.setPhase(session, 'connecting', opRef ? 'Unlocking key from 1Password…' : 'Connecting to Gemini Live…')

    let resolved: { apiKey: string; source: 'settings' | 'env' | 'zshrc' | '1password' }
    let brain: VoiceBrainSnapshot
    try {
      ;[resolved, brain] = await Promise.all([this.keys.resolve(opRef), gatherVoiceBrainSnapshot(this.seat)])
    } catch (error) {
      if (session.closed) return
      const msg = error instanceof Error ? error.message : String(error)
      const code = error instanceof MissingGeminiKeyError ? 'missing_key' : 'provider'
      this.setPhase(session, 'error', msg)
      this.sendEvent(session, { type: 'error', message: msg, code })
      return
    }
    if (session.closed) return
    session.brain = brain
    for (const a of brain.agents ?? []) {
      session.knownHobkins.set(a.id, {
        state: a.state,
        title: a.title,
        turns: a.turns ?? 0,
        lastAt: a.last?.at ?? null,
      })
    }
    for (const r of brain.runs ?? []) {
      session.knownRuns.set(r.id, { status: r.status ?? '', title: r.title ?? r.kind ?? r.id })
    }

    const systemInstruction = buildVoiceSystemInstruction(session.context, brain, voice, personality)

    session.live = this.createLiveClient({
      apiKey: resolved.apiKey,
      model,
      voice,
      systemInstruction,
      tools: VOICE_TOOL_DECLARATIONS,
      callbacks: {
        onSetupComplete: () => {
          if (session.closed) return
          this.sendEvent(session, { type: 'ready', model, voice, thinking, keySource: resolved.source })
          this.setPhase(session, session.paused ? 'paused' : 'listening')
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
            this.sendEvent(session, { type: 'interrupted' })
            if (!session.paused && session.runningTools === 0) this.setPhase(session, 'listening')
          }
          this.sendEvent(session, { type: 'transcript', role: 'user', text, final: false })
        },
        onOutputTranscript: (text) => {
          if (session.closed) return
          if (session.suppressAudioUntil > Date.now()) return
          this.sendEvent(session, { type: 'transcript', role: 'assistant', text, final: false })
        },
        onInterrupted: () => {
          if (session.closed) return
          session.speaking = false
          session.userTurnInProgress = true
          session.userSpeakingUntil = Date.now() + this.userQuietMs
          session.suppressAudioUntil = 0
          this.cancelUpdateFlush(session)
          this.abortInFlightTools(session, 'provider')
          this.sendEvent(session, { type: 'interrupted' })
          if (!session.paused) this.setPhase(session, 'listening')
        },
        onTurnComplete: () => {
          if (session.closed) return
          session.speaking = false
          session.userTurnInProgress = false
          session.suppressAudioUntil = 0
          this.sendEvent(session, { type: 'turnComplete' })
          if (!session.paused && session.runningTools === 0) {
            this.setPhase(session, 'listening')
            this.scheduleUpdateFlush(session)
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
          this.setPhase(session, 'error', safe)
          this.sendEvent(session, { type: 'error', message: safe, code: 'provider' })
        },
        onClose: (code, reason) => {
          if (session.closed) return
          if (code === 1000 || code === 1001) return
          const detail = reason ? `Gemini Live closed (${code}): ${reason}` : `Gemini Live closed (${code}).`
          this.log(detail)
          // Clear cached key on auth-like rejections so the next try re-reads fresh credentials.
          if (code === 1008 || /api key|auth|permission|unauthenticated/i.test(reason)) {
            this.keys.clear()
          }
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
        continue
      }
      if (session.userAbortedTools.has(call.id)) {
        session.runningTools = Math.max(0, session.runningTools - 1)
        responses.push({
          id: call.id,
          name: call.name,
          response: { cancelled: true, note: 'Cancelled because the user interrupted with a new instruction.' },
        })
        continue
      }
      const controller = new AbortController()
      session.activeTools.set(call.id, controller)
      this.sendEvent(session, { type: 'tool', id: call.id, name: call.name, summary: labelForTool(call.name), status: 'running' })
      try {
        const result = await executeVoiceTool(this.seat, call.name, call.args, session.context, {
          thinking: session.thinking,
          brain: session.brain,
          sessionState: session.sessionState,
          signal: controller.signal,
        })
        if (session.closed || session.providerCancelledTools.has(call.id)) continue
        if (session.userAbortedTools.has(call.id)) {
          this.sendEvent(session, { type: 'tool', id: call.id, name: call.name, summary: 'Interrupted', status: 'done' })
          responses.push({
            id: call.id,
            name: call.name,
            response: { cancelled: true, note: 'Interrupted by user—follow their latest instruction instead.' },
          })
          continue
        }
        this.log(`Voice tool ok: ${call.name} -> ${result.summary}`)
        this.sendEvent(session, { type: 'tool', id: call.id, name: call.name, summary: result.summary, status: 'done' })
        if (result.navigate) this.sendEvent(session, result.navigate)
        responses.push({ id: call.id, name: call.name, response: { output: result.output } })
      } catch (error) {
        if (session.closed || session.providerCancelledTools.has(call.id)) continue
        if (session.userAbortedTools.has(call.id) || controller.signal.aborted) {
          this.log(`Voice tool aborted by user: ${call.name}`)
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
  }

  private teardown(session: ActiveSession, reason: string): void {
    if (session.closed) return
    session.closed = true
    this.cancelUpdateFlush(session)
    this.abortInFlightTools(session, 'provider')
    session.activeTools.clear()
    session.live?.close(1000, reason)
    session.live = null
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
