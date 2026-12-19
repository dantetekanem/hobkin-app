import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { AUDIO_CHUNK_SECONDS } from '#shared/protocol/audio-note.ts'
import { VOICE_INPUT_RATE } from '#shared/protocol/voice.ts'
import { overlayOpen } from '@/app/key-page.ts'
import { useView } from '@/app/view-store.ts'
import { hostStore } from '@/lib/host/client.ts'
import { pcm16Rms, VoiceAudioEngine } from './audio.ts'
import { useDictation } from './dictation-window.ts'
import { protectSpeech, type SpeechProtection } from './speech-protection.ts'
import { useVoice } from './store.ts'
import { create } from 'zustand'
import { clearAudioNotes, idle, publish, snapshot, status, subscribe, type AudioDraftClip } from './audio-note-state.ts'

const CHUNK_BYTES = AUDIO_CHUNK_SECONDS * VOICE_INPUT_RATE * 2
const MIC_SETUP_TIMEOUT_MS = 30_000

interface Capture {
  target: string
  owner: symbol
  mic: VoiceAudioEngine
  protection: SpeechProtection
  admitted: boolean
  countIn: boolean
  armed: boolean
  cueTimer?: ReturnType<typeof setTimeout>
  previous: readonly AudioDraftClip[]
  chunks: Blob[]
  frames: ArrayBuffer[]
  buffered: number
  size: number
  cleanup: () => void
  setupTimer?: ReturnType<typeof setTimeout>
}
let active: Capture | undefined

interface Standby {
  target: string
  mic: VoiceAudioEngine
  protection: SpeechProtection
  ready: boolean
  countedIn: boolean
  cleanup: () => void
}
let standby: Standby | undefined
type MicPhase = 'warming' | 'ready' | 'inactive' | 'off'
export const useMicReady = create<ReadonlyMap<string, MicPhase>>(() => new Map())
const headers = new Map<string, number>()

function setMicPhase(target: string, phase: MicPhase) {
  useMicReady.setState(state => new Map(state).set(target, phase), true)
}

// A conversation can keep a live device only while it has a visible place to turn it off.
export function registerMicHeader(target: string) {
  headers.set(target, (headers.get(target) ?? 0) + 1)
  return () => {
    const remaining = (headers.get(target) ?? 1) - 1
    if (remaining) headers.set(target, remaining)
    else {
      headers.delete(target)
      disableMicReady(target)
    }
  }
}

/** A deliberate Off survives later one-shot recordings and switching chats within this home. */
export function turnMicOff(target: string) {
  disableMicReady(target)
  setMicPhase(target, 'off')
}

export function disableMicReady(target: string, message?: string) {
  const current = standby
  if (!current || current.target !== target) return
  const take = active?.mic === current.mic ? active : undefined
  standby = undefined
  current.cleanup()
  if (take) finish(take, take.size > 0, message)
  else {
    current.mic.stop()
    current.protection.close()
  }
  setMicPhase(target, 'inactive')
  const draft = snapshot(target)
  if (message && !take && draft.phase !== 'sending') restorePrevious(target, draft.phase === 'ready' ? draft.clips : [], message)
}

export function enableMicReady(target: string) {
  if (!headers.has(target) || standby || active || otherMicInUse() || document.hidden || snapshot(target).phase === 'sending') return
  let protection: SpeechProtection
  try { protection = protectSpeech() } catch { return }
  openStandby(target, protection)
}

/** Only resume standby after Record has been used in this conversation. A new chat has no phase. */
export function enterAudioConversation(target: string) {
  if (!headers.has(target) || document.hidden || active || otherMicInUse()) return
  if (standby && standby.target !== target) disableMicReady(standby.target)
  if (useMicReady.getState().get(target) === 'inactive') enableMicReady(target)
}

function openStandby(target: string, protection: SpeechProtection): Standby {
  const page = document, win = page.defaultView
  const close = () => { if (standby === current) disableMicReady(target) }
  const hidden = () => { if (page.hidden) close() }
  const interrupted = () => { if (otherMicInUse()) close() }
  const fail = (reason: string) => { if (standby === current) disableMicReady(target, reason) }
  let admitted = false, sampled = false
  const warm = () => {
    if (standby !== current || !admitted || !sampled || current.ready) return
    clearTimeout(timer)
    current.ready = true
    setMicPhase(target, 'ready')
    if (active?.mic === current.mic) {
      active.admitted = true
      if (active.size) showRecording(active)
    }
  }
  const current: Standby = {
    target, protection, ready: false, countedIn: false,
    mic: new VoiceAudioEngine({
      rawRecording: true, rawStandby: true, captureWatchdogMs: 0,
      onRawReady() {
        sampled = true
        warm()
      },
      onPcmChunk(pcm) {
        if (standby !== current || pcm.byteLength < 2) return
        if (active?.mic === current.mic) collect(active, pcm)
      },
      onMicEnded: fail,
      onMicMutedChange: muted => { if (muted) fail('The microphone was muted.') },
    }),
    cleanup() {
      clearTimeout(timer)
      offVoice(); offDictation()
      page.removeEventListener('visibilitychange', hidden)
      win?.removeEventListener('pagehide', close)
    },
  }
  const offVoice = useVoice.subscribe(interrupted)
  const offDictation = useDictation.subscribe(interrupted)
  const timer = setTimeout(() => fail('Microphone setup timed out. Try again.'), MIC_SETUP_TIMEOUT_MS)
  page.addEventListener('visibilitychange', hidden)
  win?.addEventListener('pagehide', close)
  standby = current
  setMicPhase(target, 'warming')
  // WebKit can deliver real input before resume() resolves. Admission and actual
  // input are the two gates; a slow resume acknowledgement must not delay Record.
  const refused = (error: unknown) => fail(error instanceof Error ? error.message : 'Could not open the microphone.')
  void current.mic.start().catch(refused)
  void protection.ready.then(() => { admitted = true; warm() }, refused)
  return current
}

export function useAudioNoteDraft(target: string) {
  return useSyncExternalStore(subscribe, () => snapshot(target), () => idle)
}

function restorePrevious(target: string, clips: readonly AudioDraftClip[], message?: string) {
  if (clips.length) publish(target, { phase: 'ready', clips, ...(message ? { message } : {}) })
  else publish(target, message ? { phase: 'error', message } : idle)
}

function finish(capture: Capture, keep = false, message?: string) {
  if (active !== capture) return
  active = undefined
  const parked = standby?.mic === capture.mic
  try {
    useAudioNoteMeter.setState(null, true)
    clearTimeout(capture.setupTimer)
    clearTimeout(capture.cueTimer)
    capture.cleanup()
    if (parked) capture.mic.setPaused(true)
    else capture.mic.stop()
    const { target, size, previous, chunks, frames } = capture
    if (keep && size && capture.admitted) {
      const clip = { id: crypto.randomUUID(), pcm: new Blob([...chunks, ...frames]) }
      // Acquire the draft's window hold while the capture still owns its hold.
      restorePrevious(target, [...previous, clip], message)
    } else restorePrevious(target, previous, message ?? (keep ? 'No audio was captured. Try recording again.' : undefined))
  } finally {
    if (!parked) capture.protection.close()
    else if (standby && !standby.ready) disableMicReady(capture.target)
  }
}

function otherMicInUse() {
  const voice = useVoice.getState()
  const dictation = useDictation.getState().phase
  return voice.open || Boolean(voice.agent) || dictation === 'starting' || dictation === 'recording'
}

function collect(capture: Capture, pcm: ArrayBuffer) {
  if (active !== capture || !capture.armed || pcm.byteLength < 2) return
  const first = capture.size === 0
  const frame = pcm.byteLength % 2 ? pcm.slice(0, -1) : pcm
  // Never cue from the prewarm probe or a block of startup zeros. The first
  // live block is retained whole, including quiet consonants and leading silence.
  if (first && capture.countIn && !new Int16Array(frame).some(sample => sample !== 0)) return
  capture.frames.push(frame)
  capture.buffered += frame.byteLength
  capture.size += frame.byteLength
  // Compact small frames periodically without copying the whole recording or doing I/O per frame.
  if (capture.buffered >= CHUNK_BYTES) {
    capture.chunks.push(new Blob(capture.frames))
    capture.frames.length = 0
    capture.buffered = 0
  }
  measureRecording(capture.target, pcm, capture.size)
  if (first && capture.admitted) showRecording(capture)
}

async function start(target: string, owner: symbol) {
  const draft = snapshot(target)
  if (typeof document === 'undefined' || document.hidden || draft.phase === 'sending' || active?.target === target) return
  const previous = draft.phase === 'ready' ? draft.clips : []
  if (!active && standby && standby.target !== target) disableMicReady(standby.target)
  const warm = standby?.target === target ? standby : undefined
  if (active || otherMicInUse()) {
    restorePrevious(target, previous, 'Stop the other microphone session before recording an audio note.')
    return
  }
  let protection: SpeechProtection
  try {
    protection = warm?.protection ?? protectSpeech()
  } catch (error) {
    restorePrevious(target, previous, error instanceof Error ? error.message : 'Could not protect the microphone.')
    return
  }
  const lease = warm ?? (headers.has(target) && useMicReady.getState().get(target) !== 'off'
    ? openStandby(target, protection) : undefined)
  const page = document
  const pageWindow = page.defaultView
  const interrupted = () => { if (otherMicInUse()) finish(capture) }
  const hidden = () => { if (page.hidden) finish(capture) }
  const pagehide = () => finish(capture)
  const capture: Capture = {
    target, owner, protection, admitted: Boolean(lease?.ready), countIn: !lease?.countedIn, armed: false,
    previous, chunks: [], frames: [], buffered: 0, size: 0,
    mic: lease?.mic ?? new VoiceAudioEngine({
      rawStandby: true,
      captureWatchdogMs: 0,
      onPcmChunk: pcm => collect(capture, pcm),
      onMicEnded: reason => finish(capture, capture.size > 0, reason),
      onMicMutedChange: muted => { if (muted) finish(capture, capture.size > 0, 'The microphone was muted.') },
    }),
    cleanup: () => {
      stopVoice()
      stopDictation()
      page.removeEventListener('visibilitychange', hidden)
      pageWindow?.removeEventListener('pagehide', pagehide)
    },
  }
  const stopVoice = useVoice.subscribe(interrupted)
  const stopDictation = useDictation.subscribe(interrupted)
  page.addEventListener('visibilitychange', hidden)
  pageWindow?.addEventListener('pagehide', pagehide)
  active = capture
  capture.setupTimer = setTimeout(() => {
    const reason = 'Microphone setup timed out. Try recording again.'
    if (lease && lease === standby) disableMicReady(target, reason)
    else finish(capture, false, reason)
  }, MIC_SETUP_TIMEOUT_MS)
  // Start the device on the gesture but leave the processor parked during the
  // countdown. At zero beginRawTake establishes a fresh sample boundary.
  if (capture.countIn) countDown(capture, 3)
  else arm(capture)
  if (lease || active !== capture) return
  try {
    if (page.hidden || otherMicInUse()) return finish(capture)
    const admission = capture.protection.ready.then(() => {
      if (active !== capture) return
      if (page.hidden || otherMicInUse()) return finish(capture)
      capture.admitted = true
      if (capture.size) showRecording(capture)
    })
    await Promise.all([capture.mic.start(), admission])
    if (active !== capture) return
    if (page.hidden || otherMicInUse()) return finish(capture)
  } catch (error) {
    if (active !== capture) return
    const message = error instanceof Error ? error.message : 'Could not open the microphone.'
    finish(capture, false, message)
  }
}

function countDown(capture: Capture, seconds: 3 | 2 | 1) {
  publish(capture.target, { phase: 'starting', countdown: seconds })
  capture.cueTimer = setTimeout(() => {
    if (active !== capture) return
    if (seconds === 1) arm(capture)
    else countDown(capture, seconds === 3 ? 2 : 1)
  }, 1000)
}

function arm(capture: Capture) {
  if (active !== capture) return
  if (document.hidden || otherMicInUse()) return finish(capture)
  publish(capture.target, { phase: 'starting' })
  if (active !== capture) return
  capture.armed = true
  void capture.mic.beginRawTake().catch(error => {
    if (active !== capture) return
    const message = error instanceof Error ? error.message : 'Could not open the microphone.'
    if (standby?.mic === capture.mic) disableMicReady(capture.target, message)
    else finish(capture, false, message)
  })
}

function showRecording(capture: Capture) {
  clearTimeout(capture.setupTimer)
  if (standby?.mic === capture.mic) standby.countedIn = true
  if (capture.countIn) {
    capture.cueTimer = setTimeout(() => {
      if (active === capture) publish(capture.target, { phase: 'recording' })
    }, 1200)
  }
  publish(capture.target, { phase: 'recording', speak: capture.countIn })
}

export function stopAudioNote(target: string) {
  if (active?.target === target) finish(active, snapshot(target).phase === 'recording')
}

export function cancelAudioNote(target: string) {
  if (active?.target === target) finish(active)
}

export function recordAnother(target: string) {
  if (snapshot(target).phase === 'ready' || standby?.target === target) void start(target, Symbol())
}

export function removeAudioNote(target: string, id: string) {
  const draft = snapshot(target)
  if (draft.phase === 'ready') restorePrevious(target, draft.clips.filter(clip => clip.id !== id))
}

const stopHost = hostStore.subscribe((state, previous) => {
  if (state.home === previous.home) return
  if (active) finish(active)
  if (standby) disableMicReady(standby.target)
  useMicReady.setState(new Map(), true)
  clearAudioNotes()
})

if (import.meta.hot) import.meta.hot.dispose(() => {
  if (active) finish(active)
  if (standby) disableMicReady(standby.target)
  stopHost()
})

/** Called only by the main window's real key event or its AppKit receiver. A delayed key must not record in another chat. */
export function toggleAudioShortcut(recipient: string | null, page = document): boolean {
  const view = useView.getState()
  const foreground = view.screen === 'agent' ? view.openAgent : 'main'
  if (!recipient || recipient !== foreground || page.hidden || view.spotlight || view.veil || overlayOpen(page)) return false
  if (active) {
    stopAudioNote(active.target)
    return true
  }
  const focused = page.activeElement
  const target = focused?.matches('textarea[data-dictation="main"]') ? 'main' : recipient
  const field = [...page.querySelectorAll<HTMLTextAreaElement>('textarea[data-dictation]')].find(input =>
    input.dataset.dictation === target && !input.disabled && !input.readOnly && input.getClientRects().length &&
    !input.closest('[inert], [hidden], [aria-hidden="true"], [data-under-page], [data-covered]'))
  if (!field || (focused !== field && focused?.matches('textarea, input, select, [contenteditable="true"]'))) return false
  // AudioNoteDraft cancels the microphone on coverage or unmount, including during permission prompts.
  void start(target, Symbol())
  return true
}

export function useAudioNote(target: string, selected = false) {
  const owner = useRef<symbol>(Symbol())
  const mountedTarget = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    mountedTarget.current = target
    return () => {
      mountedTarget.current = undefined
      if (active?.owner === owner.current) finish(active)
    }
  }, [target])
  useEffect(() => {
    if (!selected) return
    // Let the header register first. Skip a stale mount (including Strict Mode's trial mount).
    let current = true
    queueMicrotask(() => { if (current) enterAudioConversation(target) })
    return () => {
      current = false
      disableMicReady(target)
    }
  }, [selected, target])
  const toggle = useCallback(() => {
    if (mountedTarget.current !== target) return
    if (active?.target === target) stopAudioNote(target)
    else void start(target, owner.current)
  }, [target])
  const cancel = useCallback(() => {
    if (mountedTarget.current === target) cancelAudioNote(target)
  }, [target])
  return { ...status(useAudioNoteDraft(target)), toggle, cancel }
}

// Only the visible meter subscribes to frames. The composer observes draft changes, not audio levels.
export const useAudioNoteMeter = create<{ target: string; level: number; tenths: number } | null>(() => null)

function measureRecording(target: string, pcm: ArrayBuffer, bytes: number) {
  // Map -60 to 0 dBFS onto the bar so quiet consonants are visible without boosting the recording.
  const db = 20 * Math.log10(pcm16Rms(pcm))
  const level = Math.max(0, Math.round((db + 60) * 100 / 60))
  const tenths = Math.floor(bytes * 5 / VOICE_INPUT_RATE)
  useAudioNoteMeter.setState({ target, level, tenths }, true)
}
