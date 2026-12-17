import { create } from 'zustand'
import { hobkinOfAgent } from '#shared/protocol/hobkins.ts'
import { shownGridNow } from '@/app/grid-store.ts'
import { overlayOpen } from '@/app/key-page.ts'
import { useView } from '@/app/view-store.ts'
import { useChat } from '@/features/chat/chat-store.ts'
import { useAgentPrompt } from '@/features/chat/prompt-target.ts'
import { useSettings } from '@/features/settings/store.ts'
import { agentDraftOf, changeAgentDraft } from '@/features/work/use-agent-draft.ts'
import { confirmedHomeForAddress, getLiveHostAddress, hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { Dictation, insertSpeech, type DictationPhase } from './dictation.ts'
import {
  addScreenCapture,
  finalizeNativeScreenCapture,
  pauseNativeScreenCapture,
  releaseNativeScreenCapture,
  resumeNativeScreenCapture,
  screenCaptureErrorMessage,
  startNativeScreenCapture,
  supportsNativeScreenCapture,
  syncScreenCaptureCleanupMinutes,
  type CaptureTranscriptSegment,
  type NativeCaptureStart,
  type NativeCaptureStatus,
  type NativeCaptureSummary,
} from './screen-capture.ts'
import { localVoiceAgent, useVoice } from './store.ts'
import { protectSpeech, type SpeechProtection } from './speech-protection.ts'

export interface ScreenCaptureBackend {
  supported(): boolean
  start(fps: number, offsetMs: number): Promise<NativeCaptureStart>
  pause(id: string): Promise<NativeCaptureStatus | null>
  resume(id: string, fps?: number): Promise<NativeCaptureStatus | null>
  finalize(id: string, segments: readonly CaptureTranscriptSegment[], durationMs: number): Promise<NativeCaptureSummary | null>
  release(id: string, deleteNow: boolean): void
  syncCleanup(minutes: number): void
}

const defaultBackend: ScreenCaptureBackend = {
  supported: supportsNativeScreenCapture,
  start: startNativeScreenCapture,
  pause: pauseNativeScreenCapture,
  resume: resumeNativeScreenCapture,
  finalize: finalizeNativeScreenCapture,
  release: releaseNativeScreenCapture,
  syncCleanup: syncScreenCaptureCleanupMinutes,
}

let captureBackend: ScreenCaptureBackend = defaultBackend

/** Test seam for exercising screen-capture dictation without Tauri IPC. */
export function setScreenCaptureBackendForTest(backend: ScreenCaptureBackend | null): void {
  captureBackend = backend ?? defaultBackend
}

interface Status {
  target: string | null
  phase: DictationPhase
  startedAt?: number
  note?: string
  screenCapture: boolean
  screenCaptureId: string | null
  screenCaptureNotice?: string
  armedScreenCapture: Readonly<Record<string, boolean>>
}

const idleBase: Omit<Status, 'armedScreenCapture'> = {
  target: null,
  phase: 'idle',
  screenCapture: false,
  screenCaptureId: null,
}

export const useDictation = create<Status>(() => ({ ...idleBase, armedScreenCapture: {} }))

interface ActiveCaptureController {
  session: Dictation
  target: string
  toggleScreen(): Promise<void>
}

let active: ActiveCaptureController | null = null

export const canStopDictation = ({ phase }: Pick<Status, 'phase'>) => phase === 'starting' || phase === 'recording'
export const sampleDictationScale = (target: string) => useDictation.getState().target === target ? active?.session.sampleScale() ?? 1 : 1
export const isScreenCaptureArmed = (state: Status, target: string): boolean =>
  state.target === target && state.phase !== 'idle' ? state.screenCapture === true : state.armedScreenCapture?.[target] === true

export function stopDictation(target: string) {
  if (useDictation.getState().target === target) active?.session.stop()
}

export function resolveDictation(target: string, action: 'retry' | 'discard') {
  if (useDictation.getState().target !== target) return
  if (!active) useDictation.setState((state) => ({ ...idleBase, armedScreenCapture: state.armedScreenCapture ?? {} }), true)
  else if (active.session.phase === 'retry') active.session[action]()
}

/**
 * Toggles screen capture for a composer:
 * - While idle: flips that composer's pre-recording toggle (defaults to false for normal Ctrl+Cmd+V).
 * - While recording for that target: turns screen capture on/off live mid-dictation.
 */
export function toggleDictationScreenCapture(
  target: string,
  gesture: 'native' | Pick<Event, 'isTrusted'> & { type?: string },
): boolean {
  if (!target || (gesture !== 'native' && !gesture.isTrusted)) return false
  if (active) {
    if (active.target !== target) return false
    if (active.session.phase !== 'recording') return false
    void active.toggleScreen()
    return true
  }
  useDictation.setState((state) => {
    const prev = state.armedScreenCapture ?? {}
    const next = !prev[target]
    const armed = { ...prev }
    if (next) armed[target] = true
    else delete armed[target]
    return { ...state, armedScreenCapture: armed }
  }, true)
  return true
}

function foregroundChat() {
  const view = useView.getState()
  return view.screen === 'agent' ? view.openAgent : 'main'
}

export interface ToggleDictationOptions {
  /** True for Shift+Ctrl+Cmd+V: starts with screen capture ON, or toggles screen capture live while recording. */
  screenCapture?: boolean
}

/** A click names its own draft. V prefers the focused main input when two chats are visible. */
export function toggleDictation(
  recipient: string | null,
  gesture: 'native' | Pick<Event, 'isTrusted'> & { type?: string },
  page = document,
  options?: ToggleDictationOptions,
): boolean {
  if (!recipient || (gesture !== 'native' && !gesture.isTrusted)) return false
  const foreground = foregroundChat()
  const shortcut = gesture === 'native' || gesture.type === 'keydown'
  const wantScreenShortcut = options?.screenCapture === true
  // The native channel captured the screen when registered. Reject a press delayed past navigation.
  if (shortcut && recipient !== foreground) return false
  if (active) {
    if (!shortcut && useDictation.getState().target !== recipient) return false
    if (wantScreenShortcut) {
      // Shift+Ctrl+Cmd+V stays separate from Ctrl+Cmd+V: while recording it toggles screen capture on/off.
      if (active.session.phase === 'recording') {
        void active.toggleScreen()
        return true
      }
      return false
    }
    active.session.stop()
    return true
  }
  const target = shortcut && page.activeElement?.matches('textarea[data-dictation="main"]') ? 'main' : recipient
  const id = hobkinOfAgent(target)
  if (target !== 'main' && (!id || foreground !== target)) return false
  // Only the starting gesture needs a visible composer. The window owns the session and its draft thereafter.
  const interrupted = () => {
    const voice = useVoice.getState()
    return voice.open || !!voice.agent || useChat.getState().draft.place === 'editor' || !!useAgentPrompt.getState().agent
  }
  const view = useView.getState()
  if (page.hidden || view.spotlight || view.veil || shownGridNow() || interrupted() || overlayOpen(page)) return false
  const selector = `textarea[data-dictation="${target}"]:not([inert] *)`
  const input = page.querySelector<HTMLTextAreaElement>(selector)
  if (!input?.getClientRects().length || input.closest('[data-under-page], [data-covered]') || input.readOnly || input.disabled) return false
  if (shortcut && page.activeElement !== input && page.activeElement?.matches('textarea, input, select, [contenteditable="true"]')) return false

  const address = getLiveHostAddress()
  const home = address && confirmedHomeForAddress(address)
  const owner = hostStore.getState().snapshot.stopControls?.epoch
  if (!address || !home) return false
  const url = new URL(address.url)
  if (url.protocol !== 'ws:' || !['127.0.0.1', 'localhost'].includes(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return false
  const connected = () => {
    const host = hostStore.getState()
    const current = getLiveHostAddress()
    return isLive(host) && host.home === home && host.snapshot.stopControls?.epoch === owner && current?.url === address.url && current.token === address.token && (!id || localVoiceAgent(host, id))
  }
  if (!connected()) return false

  // Consume pre-recording armed toggle so normal Ctrl+Cmd+V always defaults back to false next time.
  const wasArmed = useDictation.getState().armedScreenCapture?.[target] === true
  const startWithScreen = wantScreenShortcut || wasArmed
  if (wasArmed) {
    useDictation.setState((state) => {
      const armed = { ...(state.armedScreenCapture ?? {}) }
      delete armed[target]
      return { ...state, armedScreenCapture: armed }
    }, true)
  }

  // Pin every clip to the authenticated local host. Never send a recording to a cached address or a redirect.
  const request = async (signal: AbortSignal, body?: ArrayBuffer) => {
    if (!connected()) throw Error('The local connection changed.')
    const headers = new Headers({ Authorization: `Bearer ${address.token}`, 'X-Hobkin-Home': encodeURIComponent(home) })
    if (body) headers.set('Content-Type', 'application/octet-stream')
    const response = await fetch(`http://${url.host}/voice/dictation`, {
      method: body ? 'POST' : 'HEAD', body, headers, credentials: 'omit', redirect: 'error', cache: 'no-store',
      signal: AbortSignal.any([signal, AbortSignal.timeout(body ? 85_000 : 5_000)]),
    }).catch(() => { throw Error('Could not reach local dictation. Check the Hobkin host.') })
    if (response.status === 503) throw Error('Dictation needs Hex and Whisper Large v3 Turbo installed on this Mac.')
    if (!response.ok || !connected()) throw Error('Local dictation is unavailable. Check that the Hobkin host is up to date.')
    return response
  }

  const draft = () => id ? agentDraftOf(target) : useChat.getState().draft.text
  let cursor = { text: draft(), start: input.selectionStart, end: input.selectionEnd }
  let protection: SpeechProtection | undefined

  // Screen-capture session state owned by this single dictation run.
  let screenEnabled = false
  let captureId: string | null = null
  let screenNotice: string | undefined
  let captureChain: Promise<void> = Promise.resolve()
  let discarded = false
  let attachedCapture = false

  const pushCaptureUi = () => {
    if (active?.session !== session) return
    useDictation.setState((state) => ({
      ...state,
      screenCapture: screenEnabled,
      screenCaptureId: captureId,
      screenCaptureNotice: screenNotice,
    }), true)
  }

  const enqueueCaptureOp = (op: () => Promise<void>): Promise<void> => {
    const next = captureChain.then(op, op)
    captureChain = next.catch(() => {})
    return next
  }

  const beginScreenCapture = async (offsetMs: number) => {
    if (discarded) return
    if (!captureBackend.supported()) {
      screenEnabled = false
      screenNotice = 'Screen capture is only available in the macOS Hobkin app.'
      pushCaptureUi()
      return
    }
    const { fps, cleanupMinutes } = useSettings.getState().dictationScreenCapture
    captureBackend.syncCleanup(cleanupMinutes)
    try {
      const started = await captureBackend.start(fps, offsetMs)
      if (discarded) {
        captureBackend.release(started.id, true)
        return
      }
      captureId = started.id
      screenEnabled = true
      screenNotice = undefined
      pushCaptureUi()
    } catch (error) {
      screenEnabled = false
      captureId = null
      screenNotice = screenCaptureErrorMessage(error)
      pushCaptureUi()
    }
  }

  const toggleScreen = (): Promise<void> => enqueueCaptureOp(async () => {
    if (discarded || session.phase !== 'recording') return
    const { fps } = useSettings.getState().dictationScreenCapture
    if (screenEnabled && captureId) {
      try {
        await captureBackend.pause(captureId)
      } catch {
        // Ignore pause race if session already ended.
      }
      screenEnabled = false
      pushCaptureUi()
      return
    }
    if (captureId) {
      try {
        const status = await captureBackend.resume(captureId, fps)
        screenEnabled = status ? !status.paused : true
        if (status?.limitReached) screenNotice = 'Screen capture reached its 15 minute limit.'
        else screenNotice = undefined
      } catch (error) {
        screenEnabled = false
        screenNotice = screenCaptureErrorMessage(error)
      }
      pushCaptureUi()
      return
    }
    await beginScreenCapture(session.elapsedAudioMs())
  })

  const session = new Dictation({
    ready: async signal => {
      protection = protectSpeech()
      await protection.ready
      if (!signal.aborted) await request(signal)
    },
    onRecordingStarted() {
      if (!startWithScreen) return
      return enqueueCaptureOp(() => beginScreenCapture(0))
    },
    tightChunking: () => screenEnabled,
    transcribe: async (pcm, signal) => {
      const response = await request(signal, pcm)
      const result: unknown = await response.json()
      if (!result || typeof result !== 'object' || !('text' in result) || typeof result.text !== 'string') throw Error('Invalid transcript.')
      return result.text
    },
    insert(words) {
      // Never route words by current focus: the original chat may not even be mounted.
      if (active?.session !== session || !connected()) throw Error('The original draft is not available.')
      cursor = insertSpeech(cursor, draft(), words)
      if (id) changeAgentDraft(target, cursor.text)
      else useChat.getState().change({ type: 'typed', text: cursor.text })
      const focused = page.activeElement
      if (focused?.matches(selector)) page.defaultView?.requestAnimationFrame(() => {
        const field = page.querySelector<HTMLTextAreaElement>(selector)
        if (!field || field !== focused || page.activeElement !== field || field.value !== cursor.text) return
        field.setSelectionRange(cursor.start, cursor.end)
        if (cursor.end === cursor.text.length) field.scrollTop = field.scrollHeight
      })
    },
    onMicClosed() {
      // Freeze frame capture as soon as speech ends so Hex latency never captures unrelated frames.
      void enqueueCaptureOp(async () => {
        if (captureId && screenEnabled) {
          try {
            await captureBackend.pause(captureId)
          } catch {
            // Ignore pause race.
          }
          screenEnabled = false
          pushCaptureUi()
        }
      })
    },
    onComplete(segments, durationMs) {
      if (discarded || !captureId) return
      return enqueueCaptureOp(async () => {
        if (discarded || !captureId) return
        const idToFinalize = captureId
        try {
          const summary = await captureBackend.finalize(idToFinalize, segments, durationMs)
          if (discarded) {
            captureBackend.release(idToFinalize, true)
            return
          }
          if (summary && summary.frameCount > 0 && connected()) {
            addScreenCapture(target, {
              id: summary.id,
              metadataPath: summary.metadataPath,
              framesDir: summary.framesDir,
              frameCount: summary.frameCount,
              durationMs: summary.durationMs,
            })
            attachedCapture = true
            if (summary.limitReached) screenNotice = 'Screen capture reached its 15 minute limit.'
          }
        } catch {
          captureBackend.release(idToFinalize, true)
        } finally {
          captureId = null
          screenEnabled = false
        }
      })
    },
    onDiscard() {
      discarded = true
      void enqueueCaptureOp(async () => {
        if (captureId) {
          captureBackend.release(captureId, true)
          captureId = null
        }
        screenEnabled = false
      })
    },
    changed(phase, note) {
      if (active?.session !== session) return
      const effectiveNote = phase === 'idle' && attachedCapture && note === 'No speech detected.'
        ? undefined
        : note ?? (phase === 'idle' ? screenNotice : undefined)
      if (phase === 'idle') {
        active = null
        for (const off of cleanup) off()
        protection?.close()
      }
      const startedAt = phase === 'recording' ? Date.now() : undefined
      useDictation.setState((state) => ({
        target: phase === 'idle' && !effectiveNote ? null : target,
        phase,
        startedAt,
        note: effectiveNote,
        screenCapture: phase === 'idle' ? false : screenEnabled,
        screenCaptureId: phase === 'idle' ? null : captureId,
        screenCaptureNotice: phase === 'idle' ? undefined : screenNotice,
        armedScreenCapture: state.armedScreenCapture ?? {},
      }), true)
    },
  })

  const interrupt = () => { if (interrupted()) session.stop() }
  // A desktop switch can hide the window. Don't open a new mic unseen, but keep an existing recording.
  const visibility = () => { if (page.hidden && session.phase === 'starting') session.stop() }
  const unload = () => session.discard()
  const cleanup = [
    hostStore.subscribe(() => { if (!connected()) session.stop('Local connection changed. Dictation stopped.') }),
    useVoice.subscribe(interrupt), useChat.subscribe(interrupt), useAgentPrompt.subscribe(interrupt),
    () => page.removeEventListener('visibilitychange', visibility),
    () => page.defaultView?.removeEventListener('pagehide', unload),
  ]
  page.addEventListener('visibilitychange', visibility)
  page.defaultView?.addEventListener('pagehide', unload)
  active = { session, target, toggleScreen }
  void session.start()
  return true
}
