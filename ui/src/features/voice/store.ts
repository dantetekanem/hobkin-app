import { create } from 'zustand'
import {
  isLocalVoiceChat,
  isVoiceName,
  isVoiceThinkingLevel,
  sanitizeVoicePersonality,
  VOICE_MODEL_DEFAULT,
  VOICE_NAME_DEFAULT,
  VOICE_THINKING_DEFAULT,
  type AgentReadback,
  type VoiceActiveContext,
  type VoiceClientEvent,
  type VoiceConfigChange,
  type VoiceConfigView,
  type VoiceHostEvent,
  type VoiceKeySource,
  type VoiceName,
  type VoicePhase,
  type VoiceReviewProgressSummary,
  type VoiceThinkingLevel,
  type VoiceToolActivity,
} from '#shared/protocol/voice.ts'
import { hobkinAgentId, hobkinOfAgent } from '#shared/protocol/hobkins.ts'
import { shownGridNow, useGrids } from '@/app/grid-store.ts'
import { remembered } from '@/app/location.ts'
import { useView } from '@/app/view-store.ts'
import { useSettingsNav } from '@/features/settings/settings-nav-store.ts'
import { applyVoiceReviewCursor, readActiveReviewState, subscribeActiveReviewState } from '@/features/review/state/live-session.ts'
import { discoverHost } from '@/lib/host/discover.ts'
import { clearCachedHostAddress, confirmedHomeForAddress, getCachedHostAddress, getLiveHostAddress, hostStore, runCommand } from '@/lib/host/client.ts'
import type { HostAddress } from '@/lib/host/connection.ts'
import { isLive, type HostState } from '@/lib/host/state.ts'
import { QUIET_AUDIO_LEVELS, VoiceAudioEngine, type AudioLevels } from './audio.ts'
import { rowsOnScreen, subscribeRows } from './screen-rows.ts'
import { protectSpeech, type SpeechProtection } from './speech-protection.ts'

const PREFS_KEY = 'hobkin-voice-prefs'
const RELOAD_HANDOFF_KEY = 'hobkin-voice-reload-handoff'
const WINDOW_KEY = 'hobkin-voice-window-v1'
let thisWindow: string | undefined
export function voiceWindowCredential(): string {
  if (thisWindow) return thisWindow
  // A newly opened tab can inherit a copy of the opener's sessionStorage. Resume only on a
  // reload of this window; a fresh navigation must not inherit another window's authority.
  try {
    const saved = sessionStorage.getItem(WINDOW_KEY)
    const navigation = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    if (saved && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(saved) && navigation?.type === 'reload') return thisWindow = saved
  } catch { /* Storage unavailable: this window still gets a fresh private caller credential. */ }
  thisWindow = crypto.randomUUID()
  try { sessionStorage.setItem(WINDOW_KEY, thisWindow) } catch { /* No cross-reload resumption without storage. */ }
  return thisWindow
}
const RELOAD_HANDOFF_TTL_MS = 15_000
const HOST_RECONNECT_DELAYS_MS = [250, 500, 1_000, 2_000, 3_000, 4_000] as const
const MAX_TRANSCRIPT_ITEMS = 24
const MAX_TOOL_ITEMS = 4
const AGENT_READY_TIMEOUT_MS = 30_000
const MAX_AGENT_LINE_CHARS = 4_000

/** A connected window needs no handshake. On a cold start give the main socket a chance to win the retry. */
export async function resolveVoiceHostAddress({
  live = getLiveHostAddress,
  cached = getCachedHostAddress,
  discover = discoverHost,
  wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
  current = (): boolean => true,
} = {}): Promise<HostAddress | null> {
  if (!current()) return null
  const hint = live() ?? cached()
  if (hint) return hint
  const lookup = () => discover({ timeoutMs: 5_000 }).catch(() => null)
  const first = await lookup()
  if (!current()) return null
  const confirmed = live() ?? first
  if (confirmed) return confirmed
  await wait(400)
  if (!current()) return null
  const retry = live() ?? await lookup()
  return current() ? retry : null
}

export interface TranscriptLine {
  id: string
  role: 'user' | 'assistant'
  text: string
  final: boolean
}

type AgentLineKind = Extract<VoiceHostEvent, { type: 'agentLine' }>['kind']
type AgentVoiceLine = { id: number; kind: AgentLineKind | 'user' | 'explanation'; text: string; final: boolean }

interface AgentVoiceDialogue {
  id: string
  readback: AgentReadback
  lines: AgentVoiceLine[]
  ready: boolean
}

export function localVoiceAgent(host: HostState, id: string) {
  if (!isLive(host) || !host.snapshotReady || host.snapshot.connection !== 'connected' || !host.home) return
  const agent = host.snapshot.hobkins?.find((candidate) => candidate.id === id)
  if (agent && isLocalVoiceChat(agent)) return agent
}

function agentViewIsOpen(id: string): boolean {
  const view = useView.getState()
  return view.screen === 'agent' && view.openAgent === hobkinAgentId(id) && !view.veil && !view.spotlight && !shownGridNow()
}

interface AgentVoiceOrigin {
  id: string
  epoch: number
  home: string
  address: HostAddress
  readback: AgentReadback
}

interface SavedVoicePrefs {
  voice: VoiceName
  thinking: VoiceThinkingLevel
  personality: string
  opRef: string
}

function loadPrefs(): SavedVoicePrefs {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(PREFS_KEY) : null
    if (!raw) return { voice: VOICE_NAME_DEFAULT, thinking: VOICE_THINKING_DEFAULT, personality: '', opRef: '' }
    const parsed = JSON.parse(raw) as { voice?: unknown; thinking?: unknown; personality?: unknown; opRef?: unknown }
    return {
      voice: isVoiceName(parsed.voice) ? parsed.voice : VOICE_NAME_DEFAULT,
      thinking: isVoiceThinkingLevel(parsed.thinking) ? parsed.thinking : VOICE_THINKING_DEFAULT,
      personality: sanitizeVoicePersonality(parsed.personality),
      opRef: typeof parsed.opRef === 'string' ? parsed.opRef : '',
    }
  } catch {
    return { voice: VOICE_NAME_DEFAULT, thinking: VOICE_THINKING_DEFAULT, personality: '', opRef: '' }
  }
}

function savePrefs(prefs: SavedVoicePrefs): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
    }
  } catch {
    // Storage unavailable in private/test environments.
  }
}

function activeContextNow(readAllReviewProgress: () => Record<string, VoiceReviewProgressSummary>, scope: string | null): VoiceActiveContext {
  const view = useView.getState()
  const openAgent = view.screen === 'agent' ? view.openAgent : null
  let openAgentTitle: string | null = null
  if (openAgent) {
    const hobkinId = hobkinOfAgent(openAgent)
    const snapshot = hostStore.getState().snapshot
    if (hobkinId) {
      openAgentTitle = snapshot.hobkins?.find((h) => h.id === hobkinId)?.title ?? null
    } else {
      openAgentTitle = snapshot.runs?.find((r) => r.id === openAgent)?.title ?? null
    }
  }
  const openReview = view.screen === 'review' ? view.openReview : null
  const openAction = view.screen === 'actions' ? remembered.getState().action : null
  const reviewState = openReview ? readActiveReviewState(openReview, scope) : null
  const saved = readAllReviewProgress()
  // The mounted revision wins if an older revision also has saved notes; include a sample explicitly on screen too.
  const reviewProgress = openReview && reviewState ? { ...saved, [openReview]: {
    reviewId: openReview, revision: reviewState.revision, opened: reviewState.opened === true,
    currentStep: reviewState.step || null, currentStepId: reviewState.stepId, totalSteps: reviewState.totalSteps,
    reviewedStepIds: reviewState.reviewedStepIds ?? [], seenNodeCount: reviewState.seenNodeCount ?? 0, savedNoteCount: reviewState.savedNoteCount ?? 0,
  } } : saved
  return {
    screen: view.screen,
    openAgent,
    openAgentTitle,
    openReview,
    openAction,
    reviewState,
    reviewProgress,
    rows: rowsOnScreen(view.screen),
  }
}

export interface VoiceStartOptions {
  paused?: boolean
  resume?: boolean
}

export interface VoiceState {
  open: boolean
  enabled: boolean
  saveTranscripts: boolean
  configLoaded: boolean
  configHostEpoch: number | null
  /** Agent dialogue lives beside chat; `open` continues to mean only the general voice overlay. */
  agent: AgentVoiceDialogue | null
  hasStoredKey: boolean
  keyHint: string | null
  detectedSource: VoiceKeySource | null
  phase: VoicePhase
  statusDetail: string | null
  paused: boolean
  micMuted: boolean
  error: string | null
  errorCode: 'missing_key' | 'disabled' | 'provider' | 'network' | null
  keySource: VoiceKeySource | null
  model: string
  voice: VoiceName
  thinking: VoiceThinkingLevel
  personality: string
  opRef: string
  transcript: TranscriptLine[]
  tools: VoiceToolActivity[]
  verifyingCompanion: boolean
  thinkingBrain: boolean
  settingsOpen: boolean
  loadConfig: () => Promise<VoiceConfigView | null>
  saveConfig: (change: VoiceConfigChange) => Promise<VoiceConfigView | null>
  toggle: () => void
  start: (options?: VoiceStartOptions) => Promise<void>
  retry: () => Promise<void>
  toggleAgent: (target: string, gesture: Pick<KeyboardEvent, 'isTrusted'> | 'native') => Promise<void>
  setAgentReadback: (readback: AgentReadback) => void
  readAgentReply: () => void
  togglePause: () => void
  /** Stops hobkin's voice. What the user asked for goes on. */
  interrupt: () => void
  /** Stops hobkin's voice and the work the user asked for. */
  cancel: () => void
  end: () => void
  setVoice: (voice: VoiceName) => void
  setThinking: (thinking: VoiceThinkingLevel) => void
  setPersonality: (personality: string) => void
  setOpRef: (opRef: string) => void
  setSettingsOpen: (open: boolean) => void
}

interface VoiceRuntime {
  store?: ReturnType<typeof createVoiceStore>
  activeSocket: WebSocket | null
  activeAudio: VoiceAudioEngine | null
  protection?: SpeechProtection
  unsubscribeContext: (() => void) | null
  unsubscribeHostLink: (() => void) | null
  unsubscribeAgentOrigin?: () => void
  agentReadyTimer?: ReturnType<typeof setTimeout>
  hostReconnectTimer: ReturnType<typeof setTimeout> | null
  hostReconnectAttempt: number
  sessionGeneration: number
  activeCompanionIds: Set<string>
  activeBrainIds: Set<string>
  providerReady: boolean
  interruptSeq: number
  awaitingInterruptSeq: number | null
  lineCounter: number
  lifecycleBound: boolean
}

// Persist runtime handles and store on globalThis so Vite HMR never drops or leaks an active voice session.
const voiceHolder = globalThis as { __hobkinVoice?: VoiceRuntime }
const runtime: VoiceRuntime = (voiceHolder.__hobkinVoice ??= {
  activeSocket: null,
  activeAudio: null,
  unsubscribeContext: null,
  unsubscribeHostLink: null,
  hostReconnectTimer: null,
  hostReconnectAttempt: 0,
  sessionGeneration: 0,
  activeCompanionIds: new Set<string>(),
  activeBrainIds: new Set<string>(),
  providerReady: false,
  interruptSeq: 0,
  awaitingInterruptSeq: null,
  lineCounter: 0,
  lifecycleBound: false,
})

function writeReloadHandoff(paused: boolean): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(RELOAD_HANDOFF_KEY, JSON.stringify({ v: 1, paused, at: Date.now() }))
    }
  } catch {
    // Storage unavailable.
  }
}

function clearReloadHandoff(): void {
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.removeItem(RELOAD_HANDOFF_KEY)
    }
  } catch {
    // Storage unavailable.
  }
}

function consumeReloadHandoff(): { paused: boolean } | null {
  try {
    if (typeof sessionStorage === 'undefined') return null
    const raw = sessionStorage.getItem(RELOAD_HANDOFF_KEY)
    if (!raw) return null
    sessionStorage.removeItem(RELOAD_HANDOFF_KEY)
    const parsed = JSON.parse(raw) as { v?: unknown; paused?: unknown; at?: unknown }
    if (parsed?.v !== 1 || typeof parsed.at !== 'number' || !Number.isFinite(parsed.at)) return null
    const age = Date.now() - parsed.at
    if (age > RELOAD_HANDOFF_TTL_MS || age < -5_000) return null
    return { paused: parsed.paused === true }
  } catch {
    return null
  }
}

export function sampleVoiceAudioLevels(): AudioLevels {
  return runtime.activeAudio ? runtime.activeAudio.sampleLevels() : QUIET_AUDIO_LEVELS
}

function sendControl(message: VoiceClientEvent): void {
  if (runtime.activeSocket && runtime.activeSocket.readyState === WebSocket.OPEN) {
    try {
      runtime.activeSocket.send(JSON.stringify(message))
    } catch {
      // Socket closed concurrently.
    }
  }
}

function clearHostReconnect(): void {
  if (runtime.hostReconnectTimer) {
    clearTimeout(runtime.hostReconnectTimer)
    runtime.hostReconnectTimer = null
  }
  runtime.unsubscribeHostLink?.()
  runtime.unsubscribeHostLink = null
}

function detachSocketOnly(sendStop: boolean): void {
  runtime.providerReady = false
  runtime.awaitingInterruptSeq = null
  if (runtime.agentReadyTimer) clearTimeout(runtime.agentReadyTimer)
  runtime.agentReadyTimer = undefined
  runtime.unsubscribeContext?.()
  runtime.unsubscribeContext = null
  if (runtime.activeSocket) {
    const sock = runtime.activeSocket
    runtime.activeSocket = null
    sock.onopen = null
    sock.onmessage = null
    sock.onerror = null
    sock.onclose = null
    if (sendStop && sock.readyState === WebSocket.OPEN) {
      try {
        sock.send(JSON.stringify({ type: 'stop' } satisfies VoiceClientEvent))
      } catch {
        // Ignore close race.
      }
    }
    try {
      sock.close(1000, sendStop ? 'Voice closed' : 'Voice reloading')
    } catch {
      // Already closing.
    }
  }
}

function cleanupTransport(sendStop = true, keepAgentOrigin = false): void {
  if (!keepAgentOrigin) {
    runtime.unsubscribeAgentOrigin?.()
    runtime.unsubscribeAgentOrigin = undefined
  }
  runtime.activeCompanionIds.clear()
  runtime.activeBrainIds?.clear()
  runtime.hostReconnectAttempt = 0
  clearHostReconnect()
  detachSocketOnly(sendStop)
  if (runtime.activeAudio) {
    const audio = runtime.activeAudio
    runtime.activeAudio = null
    audio.stop()
  }
  runtime.protection?.close()
  runtime.protection = undefined
}

function appendTranscript(lines: TranscriptLine[], role: 'user' | 'assistant', chunk: string): TranscriptLine[] {
  if (!chunk) return lines
  const last = lines.at(-1)
  if (last && last.role === role && !last.final) {
    return [...lines.slice(0, -1), { ...last, text: last.text + chunk }]
  }
  const finalized = lines.map((line) => (line.final ? line : { ...line, final: true }))
  const next: TranscriptLine = { id: `vt-${++runtime.lineCounter}`, role, text: chunk, final: false }
  return [...finalized, next].slice(-MAX_TRANSCRIPT_ITEMS)
}

function finishAgentLines(lines: AgentVoiceLine[]): AgentVoiceLine[] {
  return lines.map((line) => line.final ? line : { ...line, final: true })
}

function appendAgentLine(agent: AgentVoiceDialogue, kind: AgentVoiceLine['kind'], text: string, final: boolean): AgentVoiceDialogue {
  function bounded(value: string) {
    return value.length > MAX_AGENT_LINE_CHARS ? `${value.slice(0, MAX_AGENT_LINE_CHARS - 1)}…` : value
  }
  const last = agent.lines.at(-1)
  if (last?.kind === kind && !last.final) {
    return { ...agent, lines: [...agent.lines.slice(0, -1), { ...last, text: bounded(last.text + text), final }] }
  }
  if (!text) return agent
  return {
    ...agent,
    lines: [...finishAgentLines(agent.lines), { id: ++runtime.lineCounter, kind, text: bounded(text), final }].slice(-MAX_TRANSCRIPT_ITEMS),
  }
}

function upsertTool(tools: VoiceToolActivity[], incoming: VoiceToolActivity): VoiceToolActivity[] {
  const index = tools.findIndex((item) => item.id === incoming.id)
  if (index >= 0) {
    const copy = [...tools]
    copy[index] = incoming
    return copy
  }
  return [...tools, incoming].slice(-MAX_TOOL_ITEMS)
}

const initialPrefs = loadPrefs()

function createVoiceStore() {
  return create<VoiceState>((set, get) => {
  const quiet = (cancel: boolean) => {
    const state = get()
    if ((!state.open && !state.agent?.ready) || state.phase === 'error' || !runtime.providerReady) return
    const seq = (runtime.interruptSeq = (runtime.interruptSeq ?? 0) + 1)
    runtime.awaitingInterruptSeq = seq
    // First the stop, then what the user had begun to say: the host must not take those words for old ones.
    sendControl({ type: 'interrupt', seq, ...(cancel ? { cancel } : {}) })
    runtime.activeAudio?.flushOutput()
    if (!state.paused) {
      set({ phase: 'listening', statusDetail: state.micMuted ? 'Microphone muted by system' : null })
    }
  }

  const startSession = async (options?: VoiceStartOptions, agentOrigin?: AgentVoiceOrigin) => {
    const gen = ++runtime.sessionGeneration
    const startPaused = options?.paused === true
    const startResume = options?.resume === true
    clearReloadHandoff()
    cleanupTransport()

    set({
      open: !agentOrigin,
      agent: agentOrigin ? { id: agentOrigin.id, readback: agentOrigin.readback, ready: false, lines: [] } : null,
      phase: 'connecting',
      statusDetail: startResume ? 'Reconnecting voice…' : 'Starting microphone…',
      paused: startPaused,
      micMuted: false,
      error: null,
      errorCode: null,
      keySource: null,
      transcript: [],
      tools: [],
      verifyingCompanion: false,
      thinkingBrain: false,
      settingsOpen: false,
    })

    const fail = (error: string, errorCode: NonNullable<VoiceState['errorCode']> = 'network') => {
      if (gen !== runtime.sessionGeneration) return
      ++runtime.sessionGeneration // Also cancels pending microphone permission, worklet load, and host lookup.
      clearReloadHandoff()
      cleanupTransport(true, agentOrigin !== undefined)
      set((state) => ({ phase: 'error', error, errorCode, statusDetail: null, micMuted: false, verifyingCompanion: false, thinkingBrain: false,
        agent: state.agent ? { ...state.agent, ready: false, lines: finishAgentLines(state.agent.lines) } : null }))
    }
    if (agentOrigin) {
      const endIfMoved = () => {
        const host = hostStore.getState()
        if (host.epoch !== agentOrigin.epoch || host.home !== agentOrigin.home || getLiveHostAddress() !== agentOrigin.address ||
            !localVoiceAgent(host, agentOrigin.id) || !agentViewIsOpen(agentOrigin.id)) get().end()
      }
      const stops = [hostStore.subscribe(endIfMoved), useView.subscribe(endIfMoved), useGrids.subscribe(endIfMoved)]
      runtime.unsubscribeAgentOrigin = () => stops.forEach((stop) => stop())
    }
    const audio = new VoiceAudioEngine({
      onPcmChunk: (buffer) => {
        if (gen !== runtime.sessionGeneration || !runtime.providerReady || get().paused) return
        if (runtime.activeSocket && runtime.activeSocket.readyState === WebSocket.OPEN) {
          runtime.activeSocket.send(buffer)
        }
      },
      onPlaybackIdle: () => {
        if (gen !== runtime.sessionGeneration) return
        const state = get()
        if (state.phase === 'speaking' && !state.paused) {
          set({ phase: 'listening', statusDetail: state.micMuted ? 'Microphone muted by system' : null })
        }
      },
      onMicEnded: (reason) => fail(reason),
      onMicMutedChange: (micMuted) => {
        if (gen !== runtime.sessionGeneration) return
        set((state) => ({
          micMuted,
          ...(!state.paused && state.phase === 'listening'
            ? { statusDetail: micMuted ? 'Microphone muted by system' : null }
            : {}),
        }))
      },
      onBargeIn: () => {
        if (gen !== runtime.sessionGeneration) return
        get().interrupt()
      },
    })
    runtime.activeAudio = audio
    if (startPaused) audio.setPaused(true)

    try {
      runtime.protection = protectSpeech()
      await runtime.protection.ready
      if (gen !== runtime.sessionGeneration) return
      await audio.start()
    } catch (error) {
      fail(error instanceof Error ? error.message : String(error))
      return
    }
    if (gen !== runtime.sessionGeneration) {
      audio.stop()
      return
    }

    const scheduleHostReconnect = (reason: string) => {
      if (gen !== runtime.sessionGeneration) return
      const attempt = runtime.hostReconnectAttempt++
      if (attempt >= HOST_RECONNECT_DELAYS_MS.length) {
        fail(reason)
        return
      }
      clearHostReconnect()
      const delayMs = HOST_RECONNECT_DELAYS_MS[attempt]!
      let triggered = false
      const runReconnect = () => {
        if (triggered || gen !== runtime.sessionGeneration) return
        triggered = true
        clearHostReconnect()
        void openVoiceSocket(true, true)
      }
      runtime.unsubscribeHostLink = hostStore.subscribe((state, before) => {
        if (state.link === 'open' && (before.link !== 'open' || state.epoch !== before.epoch)) {
          runReconnect()
        }
      })
      runtime.hostReconnectTimer = setTimeout(runReconnect, delayMs)
      runtime.hostReconnectTimer.unref?.()
    }

    const openVoiceSocket = async (resumeFlag: boolean, recoveringHost: boolean): Promise<void> => {
      if (gen !== runtime.sessionGeneration) return
      set({
        phase: 'connecting',
        statusDetail: recoveringHost ? 'Reconnecting to Hobkin host…' : 'Connecting to Hobkin host…',
      })
      // Agent voice binds to the confirmed app host, never an old hint or a newly discovered address.
      const address = agentOrigin?.address ?? await resolveVoiceHostAddress({ current: () => gen === runtime.sessionGeneration })
      if (gen !== runtime.sessionGeneration) return
      if (!address) {
        if (recoveringHost) {
          scheduleHostReconnect('Voice connection closed.')
          return
        }
        fail('Hobkin host is not connected. Wait for the green status dot and try again.')
        return
      }

      let socket: WebSocket
      try {
        socket = new WebSocket(`${address.url}/voice?token=${encodeURIComponent(address.token)}&window=${voiceWindowCredential()}`)
      } catch {
        if (!agentOrigin) clearCachedHostAddress(address)
        if (recoveringHost) {
          scheduleHostReconnect('Could not open the voice connection. Please try again.')
          return
        }
        fail('Could not open the voice connection. Please try again.')
        return
      }
      socket.binaryType = 'arraybuffer'
      runtime.activeSocket = socket
      if (agentOrigin) {
        runtime.agentReadyTimer = setTimeout(() => {
          fail('Voice over did not connect. Make sure the Hobkin host is up to date, then try again.')
        }, AGENT_READY_TIMEOUT_MS)
        runtime.agentReadyTimer.unref?.()
      }

      socket.onopen = async () => {
        if (gen !== runtime.sessionGeneration || runtime.activeSocket !== socket) return
        if (agentOrigin) {
          const { voice, model, opRef } = get()
          sendControl({ type: 'startAgent', agentId: agentOrigin.id, readback: agentOrigin.readback, voice, model,
            ...(opRef.trim() ? { opRef: opRef.trim() } : {}) })
          return
        }
        // Keep review hydration/graph code off the normal window startup path.
        const modules = await Promise.all([import('@/features/review/state/context.tsx'), import('@/features/review/state/memory.ts')]).catch(() => null)
        if (gen !== runtime.sessionGeneration || runtime.activeSocket !== socket) return
        if (!modules) return fail('Could not load the voice context. Please try again.')
        const [{ reviewMemory }, { reviewProgressReader }] = modules
        const homeNow = () => {
          const home = confirmedHomeForAddress(address)
          return home ? `host:${home}` : null
        }
        const { readAllReviewProgress, subscribeReviewProgress } = reviewProgressReader(reviewMemory, homeNow)
        const { voice, thinking, personality, model, opRef, paused } = get()
        const initialContext = activeContextNow(readAllReviewProgress, homeNow())
        let lastContextKey = JSON.stringify(initialContext)
        let pending = false
        const push = () => {
          pending = false
          if (gen !== runtime.sessionGeneration || runtime.activeSocket !== socket) return
          const nextContext = activeContextNow(readAllReviewProgress, homeNow())
          const key = JSON.stringify(nextContext)
          if (key === lastContextKey) return
          lastContextKey = key
          sendControl({ type: 'context', context: nextContext })
        }
        // One move updates memory, seen marks, then the mounted cursor synchronously. Send only its final state.
        const pushContextIfChanged = () => {
          if (!pending) { pending = true; queueMicrotask(push) }
        }
        const stops = [
          useView.subscribe(pushContextIfChanged), remembered.subscribe(pushContextIfChanged), subscribeActiveReviewState(pushContextIfChanged), subscribeReviewProgress(pushContextIfChanged), subscribeRows(pushContextIfChanged),
          hostStore.subscribe((state, before) => { if (state.epoch !== before.epoch || state.link !== before.link) pushContextIfChanged() }),
        ]
        runtime.unsubscribeContext?.()
        runtime.unsubscribeContext = () => stops.forEach((stop) => stop())
        sendControl({
          type: 'start',
          voice,
          thinking,
          personality: sanitizeVoicePersonality(personality),
          model,
          ...(opRef.trim() ? { opRef: opRef.trim() } : {}),
          ...(resumeFlag ? { resume: true } : {}),
          ...(paused ? { paused: true } : {}),
          context: initialContext,
        })
      }

      socket.onmessage = (event) => {
        if (gen !== runtime.sessionGeneration || runtime.activeSocket !== socket) return
        if (event.data instanceof ArrayBuffer) {
          // Drop stale pre-interrupt PCM chunks already in flight on the local WS so playback/echo gating never re-engages.
          if (runtime.awaitingInterruptSeq !== null || (agentOrigin && !runtime.providerReady)) return
          runtime.activeAudio?.enqueuePcm24k(event.data)
          return
        }
        let message: VoiceHostEvent
        try {
          message = JSON.parse(String(event.data)) as VoiceHostEvent
        } catch {
          return
        }
        if (!message || typeof message !== 'object') return
        if (agentOrigin && !runtime.providerReady && message.type !== 'ready' && message.type !== 'error') {
          if (message.type === 'phase' && message.phase === 'connecting') set({ statusDetail: message.detail ?? null })
          return
        }
        switch (message.type) {
          case 'ready':
            if (agentOrigin ? message.agentId !== agentOrigin.id : message.agentId !== undefined) {
              fail('The voice bridge did not confirm the requested conversation. Please update the Hobkin host and try again.')
              return
            }
            if (runtime.agentReadyTimer) clearTimeout(runtime.agentReadyTimer)
            runtime.agentReadyTimer = undefined
            runtime.providerReady = true
            runtime.awaitingInterruptSeq = null
            runtime.hostReconnectAttempt = 0
            clearHostReconnect()
            set((state) => ({
              model: message.model,
              voice: message.voice,
              thinking: message.thinking ?? state.thinking,
              keySource: message.keySource,
              error: null,
              errorCode: null,
              ...(state.agent ? { agent: { ...state.agent, ready: true }, phase: state.paused ? 'paused' : 'listening',
                statusDetail: state.paused ? 'Microphone paused' : state.micMuted ? 'Microphone muted by system' : null } : {}),
            }))
            return
          case 'agentLine':
            if (!agentOrigin || message.agentId !== agentOrigin.id || typeof message.text !== 'string' ||
                !['sent', 'queued', 'reply', 'error'].includes(message.kind)) return
            set((state) => state.agent ? { agent: appendAgentLine(state.agent, message.kind, message.text, true) } : state)
            return
          case 'agentReadback':
            if (!agentOrigin || message.agentId !== agentOrigin.id || (message.readback !== 'brief' && message.readback !== 'full')) return
            set((state) => state.agent ? { agent: { ...state.agent, readback: message.readback } } : state)
            return
          case 'phase': {
            const current = get()
            // Keep local pause intent authoritative against delayed in-flight host phase frames.
            if (current.paused && message.phase !== 'paused' && message.phase !== 'connecting' && message.phase !== 'error') {
              return
            }
            if (!current.paused && message.phase === 'paused') {
              return
            }
            // Ignore stale in-flight 'speaking' frames arriving before the host acknowledges our latest interrupt.
            if (runtime.awaitingInterruptSeq !== null && message.phase === 'speaking') {
              return
            }
            const detail = message.detail ?? (message.phase === 'listening' && current.micMuted ? 'Microphone muted by system' : null)
            set({ phase: message.phase, statusDetail: detail })
            return
          }
          case 'transcript':
            if (agentOrigin) {
              if (typeof message.text !== 'string' || (message.role !== 'assistant' && message.role !== 'user')) return
              const kind = message.role === 'user' ? 'user' : 'explanation'
              set((state) => state.agent ? { agent: appendAgentLine(state.agent, kind, message.text, message.final === true) } : state)
              return
            }
            set((state) => ({ transcript: appendTranscript(state.transcript, message.role, message.text) }))
            return
          case 'tool':
            if (agentOrigin) {
              set((state) => ({ tools: upsertTool(state.tools, message) }))
              return
            }
            if (message.name === 'ask_companion') {
              if (message.status === 'running') runtime.activeCompanionIds.add(message.id)
              else runtime.activeCompanionIds.delete(message.id)
            } else if (message.name === 'think') {
              const ids = (runtime.activeBrainIds ??= new Set<string>())
              if (message.status === 'running') ids.add(message.id)
              else ids.delete(message.id)
            }
            set((state) => ({
              tools: upsertTool(state.tools, { id: message.id, name: message.name, summary: message.summary, status: message.status, background: message.background }),
              verifyingCompanion: runtime.activeCompanionIds.size > 0,
              thinkingBrain: (runtime.activeBrainIds?.size ?? 0) > 0,
            }))
            return
          case 'navigate': {
            if (agentOrigin && message.action !== 'close-voice') return
            const view = useView.getState()
            if (message.action === 'close-voice') {
              get().end()
            } else if (message.action === 'close-canvas') {
              view.closeCanvasPlace()
            } else if (message.action === 'close-review') {
              view.closeReview()
            } else if (message.action === 'close-settings') {
              view.closeSettings()
            } else if (message.action === 'close-agent') {
              view.closeAgentCanvas()
            } else if (message.action === 'back') {
              view.back()
            } else if (message.action === 'close-current') {
              if (view.screen === 'canvas') view.closeCanvasPlace()
              else if (view.screen === 'review') view.closeReview()
              else if (view.screen === 'agent') view.closeAgentCanvas()
              else view.leave()
            } else if (message.actionId) {
              view.openMenuScreen('actions')
              remembered.setState({ action: message.actionId })
            } else if (message.reviewId) {
              view.openReviewFor(message.reviewId)
            } else if (message.agentId) {
              view.openAgentCanvas(message.agentId)
            } else if (message.screen === 'canvas') {
              view.openCanvasPlace()
            } else if (message.screen === 'settings') {
              if (view.screen !== 'settings') view.toggleSettings()
            } else if (message.screen === 'integrations') {
              if (view.screen !== 'integrations') view.toggleIntegrations()
            } else if (message.screen === 'skills' || message.screen === 'extensions' || message.screen === 'memory') {
              if (view.screen !== message.screen) view.togglePage(message.screen)
            } else if (
              message.screen === 'home' ||
              message.screen === 'reports' ||
              message.screen === 'routines' ||
              message.screen === 'actions' ||
              message.screen === 'reviews' ||
              message.screen === 'work'
            ) {
              view.openMenuScreen(message.screen)
            } else if (message.screen) {
              view.openScreen(message.screen)
            }
            return
          }
          case 'reviewCursor': {
            if (agentOrigin) return
            const view = useView.getState()
            if (view.screen !== 'review' || view.openReview !== message.reviewId) {
              view.openReviewFor(message.reviewId)
            }
            applyVoiceReviewCursor(message)
            return
          }
          case 'interrupted':
            if (
              typeof message.seq === 'number' &&
              runtime.awaitingInterruptSeq !== null &&
              message.seq >= runtime.awaitingInterruptSeq
            ) {
              runtime.awaitingInterruptSeq = null
            }
            runtime.activeAudio?.flushOutput()
            set((state) => ({
              ...(state.agent ? { agent: { ...state.agent, lines: finishAgentLines(state.agent.lines) } } : {}),
              transcript: state.transcript.map((line) => (line.final ? line : { ...line, final: true })),
            }))
            return
          case 'turnComplete':
            set((state) => ({
              ...(state.agent ? { agent: { ...state.agent, lines: finishAgentLines(state.agent.lines) } } : {}),
              transcript: state.transcript.map((line) => (line.final ? line : { ...line, final: true })),
            }))
            return
          case 'error':
            fail(message.message, message.code ?? 'provider')
            return
        }
      }

      const connectionFailed = (reason: string) => {
        if (gen !== runtime.sessionGeneration || runtime.activeSocket !== socket) return
        if (!agentOrigin && !runtime.providerReady) clearCachedHostAddress(address)
        if (recoveringHost) {
          detachSocketOnly(false)
          scheduleHostReconnect(reason)
          return
        }
        fail(reason)
      }
      socket.onerror = () => connectionFailed('Could not reach Hobkin’s voice bridge. Please try again.')
      socket.onclose = (event) => {
        if (gen !== runtime.sessionGeneration || runtime.activeSocket !== socket) return
        const code = typeof event?.code === 'number' ? event.code : 0
        const recoverable = !agentOrigin && runtime.providerReady && (code === 1012 || code === 1001 || code === 1006)
        if (recoverable) {
          clearCachedHostAddress(address)
          detachSocketOnly(false)
          runtime.activeCompanionIds.clear()
          runtime.activeBrainIds?.clear()
          set({ phase: 'connecting', statusDetail: 'Reconnecting to Hobkin host…', verifyingCompanion: false, thinkingBrain: false })
          scheduleHostReconnect('Voice connection closed.')
          return
        }
        connectionFailed('Voice connection closed.')
      }
    }

    await openVoiceSocket(startResume, startResume)
  }

  return {
  open: false,
  enabled: true,
  saveTranscripts: true,
  configLoaded: false,
  configHostEpoch: null,
  agent: null,
  hasStoredKey: false,
  keyHint: null,
  detectedSource: null,
  phase: 'idle',
  statusDetail: null,
  paused: false,
  micMuted: false,
  error: null,
  errorCode: null,
  keySource: null,
  model: VOICE_MODEL_DEFAULT,
  voice: initialPrefs.voice,
  thinking: initialPrefs.thinking,
  personality: initialPrefs.personality,
  opRef: initialPrefs.opRef,
  transcript: [],
  tools: [],
  verifyingCompanion: false,
  thinkingBrain: false,
  settingsOpen: false,

  loadConfig: async () => {
    const { epoch } = hostStore.getState()
    try {
      const view = await runCommand('voice.read')
      if (hostStore.getState().epoch !== epoch) return null
      const personality = sanitizeVoicePersonality(view.personality)
      set({
        enabled: view.enabled,
        saveTranscripts: view.saveTranscripts ?? true,
        configLoaded: true,
        configHostEpoch: epoch,
        voice: view.voice,
        thinking: view.thinking,
        personality,
        hasStoredKey: view.hasStoredKey,
        keyHint: view.keyHint,
        detectedSource: view.detectedSource,
        opRef: view.opRef,
      })
      savePrefs({ voice: view.voice, thinking: view.thinking, personality, opRef: view.opRef })
      if (!view.enabled && get().agent) get().end()
      return view
    } catch {
      // Older running host before restart does not expose voice.read yet.
      return null
    }
  },

  saveConfig: async (change) => {
    const { epoch } = hostStore.getState()
    const view = await runCommand('voice.save', change)
    if (hostStore.getState().epoch !== epoch) return null
    const personality = sanitizeVoicePersonality(view.personality)
    set({
      enabled: view.enabled,
      saveTranscripts: view.saveTranscripts ?? true,
      configLoaded: true,
      configHostEpoch: epoch,
      voice: view.voice,
      thinking: view.thinking,
      personality,
      hasStoredKey: view.hasStoredKey,
      keyHint: view.keyHint,
      detectedSource: view.detectedSource,
      opRef: view.opRef,
    })
    savePrefs({ voice: view.voice, thinking: view.thinking, personality, opRef: view.opRef })
    if (!view.enabled && (get().open || get().agent)) get().end()
    return view
  },

  toggle: () => {
    if (get().open) {
      get().end()
      return
    }
    if (get().configLoaded && !get().enabled) {
      useSettingsNav.getState().requestJump('Voice mode')
      const view = useView.getState()
      if (view.screen !== 'settings') view.toggleSettings()
      return
    }
    void get().start()
  },

  start: (options) => startSession(options),

  retry: async () => {
    if (!get().agent) await get().start()
  },

  toggleAgent: async (target, gesture) => {
    // Native presses come only from the main WebView's private AppKit receiver, not a page event.
    if (gesture !== 'native' && !gesture.isTrusted) return
    const id = hobkinOfAgent(target)
    if (!id || !agentViewIsOpen(id) || (typeof document !== 'undefined' && document.hidden)) return
    const { enabled, configHostEpoch, open, agent } = get()
    if (agent) {
      if (agent.id === id) get().end()
      return
    }
    if (!enabled || open) return
    const host = hostStore.getState()
    const address = getLiveHostAddress()
    if (!host.home || !address || host.epoch !== configHostEpoch || !localVoiceAgent(host, id)) return
    await startSession(undefined, { id, epoch: host.epoch, home: host.home, address, readback: 'brief' })
  },

  setAgentReadback: (readback) => {
    if (get().agent?.ready) sendControl({ type: 'agentReadback', readback })
  },

  readAgentReply: () => {
    const { agent, paused, phase } = get()
    if (agent?.ready && !paused && phase !== 'connecting' && phase !== 'error') sendControl({ type: 'readAgentReply' })
  },

  togglePause: () => {
    const state = get()
    if ((!state.open && !state.agent?.ready) || state.phase === 'idle' || state.phase === 'error') return
    if (!state.paused && state.phase === 'connecting') return
    const nextPaused = !state.paused
    runtime.activeAudio?.setPaused(nextPaused)
    sendControl({ type: 'pause', paused: nextPaused })
    set({
      paused: nextPaused,
      phase: nextPaused ? 'paused' : (runtime.providerReady ? 'listening' : 'connecting'),
      statusDetail: nextPaused
        ? 'Microphone paused'
        : runtime.providerReady
          ? (state.micMuted ? 'Microphone muted by system' : null)
          : 'Reconnecting…',
    })
  },

  interrupt: () => quiet(false),
  cancel: () => quiet(true),

  end: () => {
    runtime.sessionGeneration += 1
    clearReloadHandoff()
    cleanupTransport(true)
    set({
      open: false,
      agent: null,
      phase: 'idle',
      verifyingCompanion: false,
      thinkingBrain: false,
      statusDetail: null,
      paused: false,
      micMuted: false,
      error: null,
      errorCode: null,
      settingsOpen: false,
    })
  },

  setVoice: (voice) => {
    set({ voice })
    savePrefs({ voice, thinking: get().thinking, personality: get().personality, opRef: get().opRef })
    void runCommand('voice.save', { voice }).catch(() => {})
  },

  setThinking: (thinking) => {
    set({ thinking })
    savePrefs({ voice: get().voice, thinking, personality: get().personality, opRef: get().opRef })
    void runCommand('voice.save', { thinking }).catch(() => {})
  },

  setPersonality: (rawPersonality) => {
    const personality = sanitizeVoicePersonality(rawPersonality)
    set({ personality })
    savePrefs({ voice: get().voice, thinking: get().thinking, personality, opRef: get().opRef })
    void runCommand('voice.save', { personality }).catch(() => {})
  },

  setOpRef: (opRef) => {
    set({ opRef })
    savePrefs({ voice: get().voice, thinking: get().thinking, personality: get().personality, opRef })
    void runCommand('voice.save', { opRef }).catch(() => {})
  },

  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  }
  })
}

export const useVoice = (runtime.store ??= createVoiceStore())

/** Preserves an active Voice Mode session across a window reload (Cmd+R or Vite full reload) without sending stop. */
export function prepareVoiceForReload(): boolean {
  const state = useVoice.getState()
  if (state.agent) {
    state.end()
    return false
  }
  if (!state.open || state.phase === 'idle' || state.phase === 'error') {
    clearReloadHandoff()
    return false
  }
  writeReloadHandoff(state.paused)
  runtime.sessionGeneration += 1
  cleanupTransport(false)
  return true
}

/** Reopens an active Voice Mode session immediately after a window reload; no-op on fresh launch or CLI preview. */
export function restoreVoiceAfterReload(): boolean {
  const handoff = consumeReloadHandoff()
  if (!handoff) return false
  const state = useVoice.getState()
  if (state.open || state.agent || (state.configLoaded && !state.enabled)) return false
  void state.start({ paused: handoff.paused, resume: true })
  return true
}

if (!runtime.lifecycleBound && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  runtime.lifecycleBound = true
  const onUnload = () => {
    prepareVoiceForReload()
  }
  const onWake = () => {
    const state = useVoice.getState()
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
      if (state.agent) state.end()
      return
    }
    if ((state.open || state.agent) && !state.paused && state.phase !== 'idle' && state.phase !== 'error') {
      runtime.activeAudio?.ensureActive()
    }
  }
  window.addEventListener('pagehide', onUnload)
  window.addEventListener('beforeunload', onUnload)
  window.addEventListener('focus', onWake)
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', onWake)
  }
}
