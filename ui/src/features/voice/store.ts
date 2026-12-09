import { create } from 'zustand'
import {
  isVoiceName,
  isVoiceThinkingLevel,
  sanitizeVoicePersonality,
  VOICE_MODEL_DEFAULT,
  VOICE_NAME_DEFAULT,
  VOICE_THINKING_DEFAULT,
  type VoiceActiveContext,
  type VoiceClientEvent,
  type VoiceConfigChange,
  type VoiceConfigView,
  type VoiceHostEvent,
  type VoiceKeySource,
  type VoiceName,
  type VoicePhase,
  type VoiceThinkingLevel,
  type VoiceToolActivity,
} from '#shared/protocol/voice.ts'
import { hobkinOfAgent } from '#shared/protocol/hobkins.ts'
import { useView } from '@/app/view-store.ts'
import { applyVoiceReviewCursor, readActiveReviewState, subscribeActiveReviewState } from '@/features/review/state/live-session.ts'
import { discoverHost } from '@/lib/host/discover.ts'
import { hostStore, runCommand } from '@/lib/host/client.ts'
import { QUIET_AUDIO_LEVELS, VoiceAudioEngine, type AudioLevels } from './audio.ts'

const PREFS_KEY = 'hobkin-voice-prefs'
const MAX_TRANSCRIPT_ITEMS = 24
const MAX_TOOL_ITEMS = 4

export interface TranscriptLine {
  id: string
  role: 'user' | 'assistant'
  text: string
  final: boolean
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

function activeContextNow(): VoiceActiveContext {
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
  return {
    screen: view.screen,
    openAgent,
    openAgentTitle,
    openReview,
    reviewState: openReview ? readActiveReviewState(openReview) : null,
  }
}

export interface VoiceState {
  open: boolean
  enabled: boolean
  configLoaded: boolean
  hasStoredKey: boolean
  keyHint: string | null
  detectedSource: VoiceKeySource | null
  phase: VoicePhase
  statusDetail: string | null
  paused: boolean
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
  settingsOpen: boolean
  loadConfig: () => Promise<VoiceConfigView | null>
  saveConfig: (change: VoiceConfigChange) => Promise<VoiceConfigView | null>
  toggle: () => void
  start: () => Promise<void>
  retry: () => Promise<void>
  togglePause: () => void
  interrupt: () => void
  end: () => void
  setVoice: (voice: VoiceName) => void
  setThinking: (thinking: VoiceThinkingLevel) => void
  setPersonality: (personality: string) => void
  setOpRef: (opRef: string) => void
  setSettingsOpen: (open: boolean) => void
}

// Runtime handles live outside React state so 60fps audio/orb sampling causes zero re-renders.
let activeSocket: WebSocket | null = null
let activeAudio: VoiceAudioEngine | null = null
let unsubscribeViewContext: (() => void) | null = null
let unsubscribeReviewContext: (() => void) | null = null
let sessionGeneration = 0
let providerReady = false
let lineCounter = 0

export function sampleVoiceAudioLevels(): AudioLevels {
  return activeAudio ? activeAudio.sampleLevels() : QUIET_AUDIO_LEVELS
}

function sendControl(message: VoiceClientEvent): void {
  if (activeSocket && activeSocket.readyState === WebSocket.OPEN) {
    try {
      activeSocket.send(JSON.stringify(message))
    } catch {
      // Socket closed concurrently.
    }
  }
}

function cleanupTransport(): void {
  providerReady = false
  if (unsubscribeViewContext) {
    unsubscribeViewContext()
    unsubscribeViewContext = null
  }
  if (unsubscribeReviewContext) {
    unsubscribeReviewContext()
    unsubscribeReviewContext = null
  }
  if (activeSocket) {
    const sock = activeSocket
    activeSocket = null
    sock.onopen = null
    sock.onmessage = null
    sock.onerror = null
    sock.onclose = null
    if (sock.readyState === WebSocket.OPEN) {
      try {
        sock.send(JSON.stringify({ type: 'stop' } satisfies VoiceClientEvent))
      } catch {
        // Ignore close race.
      }
    }
    try {
      sock.close(1000, 'Voice closed')
    } catch {
      // Already closing.
    }
  }
  if (activeAudio) {
    const audio = activeAudio
    activeAudio = null
    audio.stop()
  }
}

function appendTranscript(lines: TranscriptLine[], role: 'user' | 'assistant', chunk: string): TranscriptLine[] {
  if (!chunk) return lines
  const last = lines.at(-1)
  if (last && last.role === role && !last.final) {
    return [...lines.slice(0, -1), { ...last, text: last.text + chunk }]
  }
  const finalized = lines.map((line) => (line.final ? line : { ...line, final: true }))
  const next: TranscriptLine = { id: `vt-${++lineCounter}`, role, text: chunk, final: false }
  return [...finalized, next].slice(-MAX_TRANSCRIPT_ITEMS)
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

export const useVoice = create<VoiceState>((set, get) => ({
  open: false,
  enabled: true,
  configLoaded: false,
  hasStoredKey: false,
  keyHint: null,
  detectedSource: null,
  phase: 'idle',
  statusDetail: null,
  paused: false,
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
  settingsOpen: false,

  loadConfig: async () => {
    try {
      const view = await runCommand('voice.read')
      const personality = sanitizeVoicePersonality(view.personality)
      set({
        enabled: view.enabled,
        configLoaded: true,
        voice: view.voice,
        thinking: view.thinking,
        personality,
        hasStoredKey: view.hasStoredKey,
        keyHint: view.keyHint,
        detectedSource: view.detectedSource,
        opRef: view.opRef,
      })
      savePrefs({ voice: view.voice, thinking: view.thinking, personality, opRef: view.opRef })
      return view
    } catch {
      // Older running host before restart does not expose voice.read yet.
      return null
    }
  },

  saveConfig: async (change) => {
    const view = await runCommand('voice.save', change)
    const personality = sanitizeVoicePersonality(view.personality)
    set({
      enabled: view.enabled,
      configLoaded: true,
      voice: view.voice,
      thinking: view.thinking,
      personality,
      hasStoredKey: view.hasStoredKey,
      keyHint: view.keyHint,
      detectedSource: view.detectedSource,
      opRef: view.opRef,
    })
    savePrefs({ voice: view.voice, thinking: view.thinking, personality, opRef: view.opRef })
    if (!view.enabled && get().open) get().end()
    return view
  },

  toggle: () => {
    if (get().open) {
      get().end()
      return
    }
    if (get().configLoaded && !get().enabled) {
      useView.getState().openScreen('settings')
      return
    }
    void get().start()
  },

  start: async () => {
    const gen = ++sessionGeneration
    cleanupTransport()

    set({
      open: true,
      phase: 'connecting',
      statusDetail: 'Starting microphone…',
      paused: false,
      error: null,
      errorCode: null,
      keySource: null,
      transcript: [],
      tools: [],
      settingsOpen: false,
    })

    const audio = new VoiceAudioEngine({
      onPcmChunk: (buffer) => {
        if (gen !== sessionGeneration || !providerReady || get().paused) return
        if (activeSocket && activeSocket.readyState === WebSocket.OPEN) {
          activeSocket.send(buffer)
        }
      },
      onPlaybackIdle: () => {
        if (gen !== sessionGeneration) return
        const state = get()
        if (state.phase === 'speaking' && !state.paused) {
          set({ phase: 'listening', statusDetail: null })
        }
      },
      onBargeIn: () => {
        if (gen !== sessionGeneration) return
        get().interrupt()
      },
    })
    activeAudio = audio

    try {
      await audio.start()
    } catch (error) {
      if (gen !== sessionGeneration) return
      cleanupTransport()
      const msg = error instanceof Error ? error.message : String(error)
      set({ phase: 'error', error: msg, errorCode: 'network', statusDetail: null })
      return
    }
    if (gen !== sessionGeneration) {
      audio.stop()
      return
    }

    set({ statusDetail: 'Connecting to Hobkin host…' })
    const address = await discoverHost().catch(() => null)
    if (gen !== sessionGeneration) return
    if (!address) {
      cleanupTransport()
      set({
        phase: 'error',
        error: 'Hobkin host is not connected. Wait for the green status dot and try again.',
        errorCode: 'network',
        statusDetail: null,
      })
      return
    }

    const wsUrl = `${address.url}/voice?token=${encodeURIComponent(address.token)}`
    const socket = new WebSocket(wsUrl)
    socket.binaryType = 'arraybuffer'
    activeSocket = socket

    socket.onopen = () => {
      if (gen !== sessionGeneration || activeSocket !== socket) return
      const { voice, thinking, personality, model, opRef } = get()
      const initialContext = activeContextNow()
      let lastContextKey = JSON.stringify(initialContext)
      const pushContextIfChanged = () => {
        if (gen !== sessionGeneration || activeSocket !== socket) return
        const nextContext = activeContextNow()
        const key = JSON.stringify(nextContext)
        if (key === lastContextKey) return
        lastContextKey = key
        sendControl({ type: 'context', context: nextContext })
      }
      unsubscribeViewContext?.()
      unsubscribeViewContext = useView.subscribe(pushContextIfChanged)
      unsubscribeReviewContext?.()
      unsubscribeReviewContext = subscribeActiveReviewState(pushContextIfChanged)
      sendControl({
        type: 'start',
        voice,
        thinking,
        personality: sanitizeVoicePersonality(personality),
        model,
        ...(opRef.trim() ? { opRef: opRef.trim() } : {}),
        context: initialContext,
      })
    }

    socket.onmessage = (event) => {
      if (gen !== sessionGeneration || activeSocket !== socket) return
      if (event.data instanceof ArrayBuffer) {
        activeAudio?.enqueuePcm24k(event.data)
        return
      }
      let message: VoiceHostEvent
      try {
        message = JSON.parse(String(event.data)) as VoiceHostEvent
      } catch {
        return
      }
      switch (message.type) {
        case 'ready':
          providerReady = true
          set({
            model: message.model,
            voice: message.voice,
            thinking: message.thinking ?? get().thinking,
            keySource: message.keySource,
            error: null,
            errorCode: null,
          })
          return
        case 'phase':
          set({ phase: message.phase, statusDetail: message.detail ?? null })
          return
        case 'transcript':
          set((state) => ({ transcript: appendTranscript(state.transcript, message.role, message.text) }))
          return
        case 'tool':
          set((state) => ({ tools: upsertTool(state.tools, { id: message.id, name: message.name, summary: message.summary, status: message.status }) }))
          return
        case 'navigate': {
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
            message.screen === 'work'
          ) {
            view.openMenuScreen(message.screen)
          } else if (message.screen) {
            view.openScreen(message.screen)
          }
          return
        }
        case 'reviewCursor': {
          const view = useView.getState()
          if (view.screen !== 'review' || view.openReview !== message.reviewId) {
            view.openReviewFor(message.reviewId)
          }
          applyVoiceReviewCursor(message)
          return
        }
        case 'interrupted':
          activeAudio?.flushOutput()
          set((state) => ({
            transcript: state.transcript.map((line) => (line.final ? line : { ...line, final: true })),
          }))
          return
        case 'turnComplete':
          set((state) => ({
            transcript: state.transcript.map((line) => (line.final ? line : { ...line, final: true })),
          }))
          return
        case 'error':
          providerReady = false
          activeAudio?.flushOutput()
          if (message.code === 'missing_key') {
            // Stop mic capture while user sets up key so no mic stays live during config.
            activeAudio?.setPaused(true)
          }
          set({
            phase: 'error',
            error: message.message,
            errorCode: message.code ?? 'provider',
            statusDetail: null,
          })
          return
      }
    }

    socket.onerror = () => {
      if (gen !== sessionGeneration || activeSocket !== socket) return
      set({
        phase: 'error',
        error: 'Could not reach Hobkin’s voice bridge. If the host was running before voice mode was added, restart Hobkin once.',
        errorCode: 'network',
        statusDetail: null,
      })
    }

    socket.onclose = () => {
      if (gen !== sessionGeneration || activeSocket !== socket) return
      providerReady = false
      const state = get()
      if (state.open && state.phase !== 'error') {
        activeAudio?.stop()
        activeAudio = null
        set({
          phase: 'error',
          error: 'Voice connection closed.',
          errorCode: 'network',
          statusDetail: null,
        })
      }
    }
  },

  retry: async () => {
    await get().start()
  },

  togglePause: () => {
    const state = get()
    if (!state.open || state.phase === 'idle' || state.phase === 'error' || state.phase === 'connecting') return
    const nextPaused = !state.paused
    activeAudio?.setPaused(nextPaused)
    sendControl({ type: 'pause', paused: nextPaused })
    set({
      paused: nextPaused,
      phase: nextPaused ? 'paused' : 'listening',
      statusDetail: nextPaused ? 'Microphone paused' : null,
    })
  },

  interrupt: () => {
    const state = get()
    if (!state.open) return
    activeAudio?.flushOutput()
    sendControl({ type: 'interrupt' })
    if (!state.paused) {
      set({ phase: 'listening', statusDetail: null })
    }
  },

  end: () => {
    sessionGeneration += 1
    cleanupTransport()
    set({
      open: false,
      phase: 'idle',
      statusDetail: null,
      paused: false,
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
}))
