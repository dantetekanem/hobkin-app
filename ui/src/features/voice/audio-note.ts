import { useCallback, useLayoutEffect, useRef, useSyncExternalStore } from 'react'
import { AUDIO_NOTE_MAX_SECONDS } from '#shared/protocol/audio-note.ts'
import { VOICE_INPUT_RATE } from '#shared/protocol/voice.ts'
import { overlayOpen } from '@/app/key-page.ts'
import { useView } from '@/app/view-store.ts'
import { hostStore } from '@/lib/host/client.ts'
import { VoiceAudioEngine } from './audio.ts'
import { useDictation } from './dictation-window.ts'
import { useVoice } from './store.ts'

import { clearAudioNotes, idle, publish, snapshot, status, subscribe } from './audio-note-state.ts'

const MAX_BYTES = AUDIO_NOTE_MAX_SECONDS * VOICE_INPUT_RATE * 2

interface Capture {
  target: string
  owner: symbol
  mic: VoiceAudioEngine
  bytes: Uint8Array<ArrayBuffer>
  size: number
  cleanup: () => void
  limit?: ReturnType<typeof setTimeout>
}
let active: Capture | undefined

export function useAudioNoteDraft(target: string) {
  return useSyncExternalStore(subscribe, () => snapshot(target), () => idle)
}

function finish(capture: Capture, keep = false, message?: string) {
  if (active !== capture) return
  active = undefined
  clearTimeout(capture.limit)
  capture.cleanup()
  capture.mic.stop()
  const { target, size, bytes } = capture
  if (keep && size) {
    let binary = ''
    for (let offset = 0; offset < size; offset += 8_192) {
      binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 8_192, size)))
    }
    publish(target, { phase: 'ready', pcm: btoa(binary) })
  } else if (message || keep) {
    publish(target, { phase: 'error', message: message ?? 'No audio was captured. Try recording again.' })
  } else publish(target, idle)
}

function otherMicInUse() {
  const voice = useVoice.getState()
  const dictation = useDictation.getState().phase
  return voice.open || Boolean(voice.agent) || dictation === 'starting' || dictation === 'recording'
}

async function start(target: string, owner: symbol) {
  const { phase } = snapshot(target)
  if (typeof document === 'undefined' || document.hidden || phase === 'ready' || phase === 'sending') return
  if (active || otherMicInUse()) {
    publish(target, { phase: 'error', message: 'Stop the other microphone session before recording an audio note.' })
    return
  }
  const page = document
  const pageWindow = page.defaultView
  const interrupted = () => { if (otherMicInUse()) finish(capture) }
  const hidden = () => { if (page.hidden) finish(capture) }
  const pagehide = () => finish(capture)
  const capture: Capture = {
    target, owner, size: 0,
    bytes: new Uint8Array(MAX_BYTES),
    mic: new VoiceAudioEngine({
      rawRecording: true,
      captureWatchdogMs: 0,
      onPcmChunk: (pcm) => {
        // PCM may arrive while start() still awaits AudioContext.resume(). A silent frame counts.
        if (active !== capture || pcm.byteLength < 2) return
        const first = capture.size === 0
        const length = Math.min(pcm.byteLength - (pcm.byteLength % 2), MAX_BYTES - capture.size)
        capture.bytes.set(new Uint8Array(pcm, 0, length), capture.size)
        capture.size += length
        if (capture.size === MAX_BYTES) return finish(capture, true)
        if (first) {
          clearTimeout(capture.limit)
          capture.limit = setTimeout(() => finish(capture, true), AUDIO_NOTE_MAX_SECONDS * 1000)
          publish(target, { phase: 'recording' })
        }
      },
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
  capture.limit = setTimeout(() => finish(capture, false, 'Microphone setup timed out. Try recording again.'), AUDIO_NOTE_MAX_SECONDS * 1000)
  publish(target, { phase: 'starting' })
  try {
    await capture.mic.start()
    if (active !== capture) return
    if (page.hidden || otherMicInUse()) return finish(capture)
  } catch (error) {
    finish(capture, false, error instanceof Error ? error.message : 'Could not open the microphone.')
  }
}

export function stopAudioNote(target: string) {
  if (active?.target === target) finish(active, snapshot(target).phase === 'recording')
}

export function cancelAudioNote(target: string) {
  if (active?.target === target) finish(active)
}

export function removeAudioNote(target: string) {
  if (snapshot(target).phase === 'ready') publish(target, idle)
}

const stopHost = hostStore.subscribe((state, previous) => {
  if (state.home === previous.home) return
  if (active) finish(active)
  clearAudioNotes()
})

if (import.meta.hot) import.meta.hot.dispose(() => {
  if (active) finish(active)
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

export function useAudioNote(target: string) {
  const owner = useRef<symbol>(Symbol())
  const mountedTarget = useRef<string | undefined>(undefined)
  useLayoutEffect(() => {
    mountedTarget.current = target
    return () => {
      mountedTarget.current = undefined
      if (active?.owner === owner.current) finish(active)
    }
  }, [target])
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
