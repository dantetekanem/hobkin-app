import { invoke } from '@tauri-apps/api/core'
import { create } from 'zustand'
import { SCREEN_CAPTURE_MAX_PER_MESSAGE } from '#shared/protocol/screen-dictation.ts'
import { inMacWindow } from '@/lib/native.ts'

export interface ScreenCaptureAttachment {
  id: string
  metadataPath: string
  framesDir: string
  frameCount: number
  durationMs: number
}

export interface NativeCaptureStart {
  id: string
  dir: string
  framesDir: string
  fps: number
}

export interface NativeCaptureStatus {
  id: string
  active: boolean
  paused: boolean
  frameCount: number
  limitReached: boolean
  lastError: string | null
}

export interface NativeCaptureSummary {
  id: string
  metadataPath: string
  framesDir: string
  frameCount: number
  durationMs: number
  limitReached: boolean
}

export interface CaptureTranscriptSegment {
  startMs: number
  endMs: number
  text: string
}

export type ScreenCaptureTarget = string

export function supportsNativeScreenCapture(): boolean {
  return inMacWindow()
}

export async function startNativeScreenCapture(fps: number, offsetMs = 0): Promise<NativeCaptureStart> {
  if (!supportsNativeScreenCapture()) {
    throw Error('Screen capture is only available in the macOS Hobkin app.')
  }
  return invoke<NativeCaptureStart>('screen_capture_start', { fps, offsetMs: Math.max(0, Math.round(offsetMs)) })
}

export async function pauseNativeScreenCapture(id: string): Promise<NativeCaptureStatus | null> {
  if (!supportsNativeScreenCapture()) return null
  return invoke<NativeCaptureStatus>('screen_capture_pause', { id })
}

export async function resumeNativeScreenCapture(id: string, fps?: number): Promise<NativeCaptureStatus | null> {
  if (!supportsNativeScreenCapture()) return null
  return invoke<NativeCaptureStatus>('screen_capture_resume', { id, ...(fps === undefined ? {} : { fps }) })
}

export async function statusNativeScreenCapture(id: string): Promise<NativeCaptureStatus | null> {
  if (!supportsNativeScreenCapture()) return null
  return invoke<NativeCaptureStatus>('screen_capture_status', { id })
}

export async function finalizeNativeScreenCapture(
  id: string,
  segments: readonly CaptureTranscriptSegment[],
  durationMs: number,
): Promise<NativeCaptureSummary | null> {
  if (!supportsNativeScreenCapture()) return null
  return invoke<NativeCaptureSummary>('screen_capture_finalize', {
    id,
    segments: segments.map((seg) => ({
      startMs: Math.max(0, Math.round(seg.startMs)),
      endMs: Math.max(0, Math.round(seg.endMs)),
      text: seg.text,
    })),
    durationMs: Math.max(0, Math.round(durationMs)),
  })
}

export function releaseNativeScreenCapture(id: string, deleteNow: boolean): void {
  if (!supportsNativeScreenCapture()) return
  void invoke('screen_capture_release_draft', { id, deleteNow }).catch(() => {})
}

export function syncScreenCaptureCleanupMinutes(minutes: number): void {
  if (!supportsNativeScreenCapture()) return
  void invoke('screen_capture_set_cleanup', { minutes }).catch(() => {})
}

interface ScreenCapturesState {
  byTarget: Readonly<Record<ScreenCaptureTarget, readonly ScreenCaptureAttachment[]>>
}

export const useScreenCaptures = create<ScreenCapturesState>(() => ({ byTarget: {} }))

const NONE: readonly ScreenCaptureAttachment[] = []

export const screenCapturesOf = (
  state: ScreenCapturesState,
  target: ScreenCaptureTarget,
): readonly ScreenCaptureAttachment[] => state.byTarget[target] ?? NONE

function setCaptures(target: ScreenCaptureTarget, captures: readonly ScreenCaptureAttachment[]): void {
  useScreenCaptures.setState(({ byTarget }) => {
    const next = { ...byTarget }
    if (captures.length) next[target] = captures
    else delete next[target]
    return { byTarget: next }
  })
}

export function addScreenCapture(target: ScreenCaptureTarget, capture: ScreenCaptureAttachment): void {
  if (capture.frameCount <= 0) return
  const current = screenCapturesOf(useScreenCaptures.getState(), target).filter((item) => item.id !== capture.id)
  const combined = [...current, capture]
  if (combined.length > SCREEN_CAPTURE_MAX_PER_MESSAGE) {
    const evicted = combined.slice(0, combined.length - SCREEN_CAPTURE_MAX_PER_MESSAGE)
    for (const old of evicted) releaseNativeScreenCapture(old.id, true)
  }
  setCaptures(target, combined.slice(-SCREEN_CAPTURE_MAX_PER_MESSAGE))
}

export function dropScreenCapture(target: ScreenCaptureTarget, id: string): void {
  const current = screenCapturesOf(useScreenCaptures.getState(), target)
  const removed = current.find((item) => item.id === id)
  if (!removed) return
  setCaptures(target, current.filter((item) => item.id !== id))
  releaseNativeScreenCapture(removed.id, true)
}

export function takeScreenCaptures(target: ScreenCaptureTarget): readonly ScreenCaptureAttachment[] {
  const current = screenCapturesOf(useScreenCaptures.getState(), target)
  if (current.length) setCaptures(target, NONE)
  return current
}

export function restoreScreenCaptures(target: ScreenCaptureTarget, captures: readonly ScreenCaptureAttachment[]): void {
  if (!captures.length) return
  const meanwhile = screenCapturesOf(useScreenCaptures.getState(), target).filter(
    (item) => !captures.some((back) => back.id === item.id),
  )
  setCaptures(target, [...captures, ...meanwhile].slice(-SCREEN_CAPTURE_MAX_PER_MESSAGE))
}

export function confirmSentScreenCaptures(captures: readonly ScreenCaptureAttachment[]): void {
  for (const capture of captures) releaseNativeScreenCapture(capture.id, false)
}

export function formatCaptureDuration(durationMs: number): string {
  const totalSeconds = Math.max(1, Math.round(durationMs / 1000))
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export function screenCaptureErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  if (raw.includes('PERMISSION_DENIED')) {
    return 'Screen Recording permission is needed in System Settings › Privacy & Security › Screen & System Audio Recording. Dictation continues audio-only.'
  }
  return raw || 'Could not start screen capture. Dictation continues audio-only.'
}
