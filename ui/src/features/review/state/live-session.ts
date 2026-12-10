import type { VoiceActiveReviewState, VoiceReviewCursorEvent } from '#shared/protocol/voice.ts'
import type { ReviewCursor } from '#shared/review/status.ts'
import type { ShownPlaces } from './cursor.ts'
import type { CameraRig } from '../story/rig.ts'
import type { SessionStore } from './session.ts'

export interface ActiveReviewRegistration {
  reviewId: string
  session: SessionStore
  place: string
  shown: ShownPlaces
  camera?: CameraRig
  workspaceEpoch?: number
  workspaceReady?: () => boolean
  workspaceRoot?: () => HTMLElement | null
  setShortcuts?: (open: boolean) => void
  shortcutPrior?: () => HTMLElement|null
  shortcutFocusRestored?: () => boolean
}

interface AppliedVoiceCursor {
  place: string
  uiStep?: number
  rawStep?: number
  node?: string
  showCode?: boolean
  appliedAt: number
}

const PENDING_CURSOR_TTL_MS = 4_000
const DUPLICATE_CURSOR_WINDOW_MS = 2_500

let active: ActiveReviewRegistration | null = null
let activeUnsubscribe: (() => void) | null = null
let lastEmittedKey = ''
let pendingCursor: { event: VoiceReviewCursorEvent; queuedAt: number } | null = null
let lastVoiceCursor: AppliedVoiceCursor | null = null
const listeners = new Set<() => void>()
const workspaceListeners = new Set<() => void>()
function notifyWorkspaceListeners():void {
  for(const listener of workspaceListeners) {
    try { listener() } catch { /* A handoff observer must not interrupt native review mounting. */ }
  }
}
/** Registration changes even when the new review has the same cursor and id. */
export function subscribeMountedReviewWorkspace(listener:()=>void):()=>void {
  workspaceListeners.add(listener)
  return ()=>workspaceListeners.delete(listener)
}

function deriveReviewState(session: SessionStore): VoiceActiveReviewState {
  const state = session.getState()
  const totalSteps = state.view.story.length
  const stepIndex = totalSteps > 0 ? Math.max(0, Math.min(totalSteps - 1, state.story.step)) : 0
  const currentStep = totalSteps > 0 ? state.view.story[stepIndex] : undefined
  const nodeId = state.story.detour ?? state.pointed ?? state.focus[0] ?? null
  return {
    step: totalSteps > 0 ? stepIndex + 1 : 0,
    totalSteps,
    ...(currentStep ? { stepId: currentStep.id, stepIds: [...currentStep.steps] } : {}),
    stepOrder: state.view.story.map((entry) => entry.id),
    opened: state.reviewOpened,
    reviewedStepIds: state.story.reviewedStepIds ?? state.story.seen,
    seenNodeCount: state.seen.size,
    savedNoteCount: state.notes.length,
    revision: state.review.snapshot,
    nodeId,
    focus: [...state.focus],
    codeNode: state.code,
    wholeGraph: state.story.whole,
    look: state.look,
    mode: state.mode,
  }
}

function keyOf(reviewId: string | null, state: VoiceActiveReviewState | null): string {
  if (!reviewId || !state) return ''
  return JSON.stringify([reviewId, state])
}

function notifyListeners(): void {
  if (listeners.size === 0) return
  const nextKey = active ? keyOf(active.reviewId, deriveReviewState(active.session)) : ''
  if (nextKey === lastEmittedKey) return
  lastEmittedKey = nextKey
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // Listener errors must never disrupt review navigation.
    }
  }
}

/**
 * Registers the mounted Review `Stage` session so Voice Mode can read live keyboard/click step changes
 * and apply voice step moves synchronously (identical speed to keyboard shortcuts, zero 1s poll lag).
 */
export function registerActiveReviewSession(entry: ActiveReviewRegistration): () => void {
  activeUnsubscribe?.()
  active = entry
  activeUnsubscribe = entry.session.subscribe((state, before) => {
    if (state.view !== before.view || state.story !== before.story || state.focus !== before.focus || state.pointed !== before.pointed ||
        state.code !== before.code || state.look !== before.look || state.mode !== before.mode || state.review !== before.review ||
        state.seen !== before.seen || state.notes !== before.notes || state.reviewOpened !== before.reviewOpened) notifyListeners()
  })

  if (
    pendingCursor &&
    pendingCursor.event.reviewId === entry.reviewId &&
    Date.now() - pendingCursor.queuedAt <= PENDING_CURSOR_TTL_MS
  ) {
    const queued = pendingCursor.event
    pendingCursor = null
    applyVoiceReviewCursor(queued)
  }

  notifyListeners()
  notifyWorkspaceListeners()

  return () => {
    if (active !== entry) return
    activeUnsubscribe?.()
    activeUnsubscribe = null
    active = null
    notifyListeners()
    notifyWorkspaceListeners()
  }
}

/** The exact currently mounted workspace, not a registry lookup. */
export function mountedReviewWorkspace(): ActiveReviewRegistration | null {
  return active
}

/** Reads the live step/node state of the mounted Review screen, or null when no matching review is mounted. */
export function readActiveReviewState(reviewId?: string | null, scope?: string | null): VoiceActiveReviewState | null {
  if (!active) return null
  if (reviewId && active.reviewId !== reviewId) return null
  if (scope !== undefined) {
    const review = active.session.getState().review
    const mountedScope = (review as typeof review & { memoryScope?: string }).memoryScope
    // A sample intentionally on screen is safe; a previous host's still-unmounting workspace is not.
    if (mountedScope !== scope && mountedScope !== 'sample') return null
  }
  return deriveReviewState(active.session)
}

/** Subscribes to live Review step/node/code changes (fires only when step, node, code, or view changes). */
export function subscribeActiveReviewState(listener: () => void): () => void {
  if (listeners.size === 0) lastEmittedKey = active ? keyOf(active.reviewId, deriveReviewState(active.session)) : ''
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * Applies a direct `/voice` review cursor move synchronously on the mounted Review `SessionStore`
 * using the exact same state transitions as keyboard navigation (`step`, `goTo`, `reach`, `openCode`).
 */
export function applyVoiceReviewCursor(event: VoiceReviewCursorEvent): boolean {
  if (!active || active.reviewId !== event.reviewId) {
    pendingCursor = { event, queuedAt: Date.now() }
    return false
  }

  const { session, place, shown } = active
  const before = session.getState()
  const beforeMoveKey = before.move.key

  if (typeof event.at === 'number' && Number.isFinite(event.at)) {
    shown.mark(place, event.at)
  }

  let moved = false
  if (event.wholeGraph) {
    before.leave() || before.refit()
    moved = true
  } else if (typeof event.delta === 'number' && event.delta !== 0) {
    before.step(event.delta)
    moved = true
  } else if (event.stepId && before.view.stepOf[event.stepId] !== undefined) {
    before.goTo(before.view.stepOf[event.stepId]!)
    moved = true
  } else if (
    typeof event.step === 'number' &&
    Number.isInteger(event.step) &&
    event.step >= 1 &&
    before.view.story.length > 0
  ) {
    before.goTo(Math.min(event.step, before.view.story.length) - 1)
    moved = true
  } else if (event.node && before.nodeOf.has(event.node)) {
    before.reach(event.node)
    moved = true
  }

  if (event.showCode === true) {
    const after = session.getState()
    const targetNode = event.node && after.nodeOf.has(event.node) ? event.node : undefined
    after.openCode(targetNode)
    if (event.lines) {
      const latest = session.getState()
      if (latest.look === 'code') {
        latest.showFile(event.lines.fileId, {
          side: event.lines.side,
          startLine: event.lines.startLine,
          endLine: event.lines.endLine,
        })
      }
      latest.selectLines(event.lines)
    }
    moved = true
  } else if (event.showCode === false) {
    session.getState().closeCode()
    moved = true
  } else if (moved && session.getState().move.key === beforeMoveKey) {
    session.getState().refit()
  }

  const finalState = deriveReviewState(session)
  lastVoiceCursor = {
    place,
    uiStep: finalState.step || event.step,
    rawStep: event.rawStep,
    node: event.node ?? finalState.nodeId ?? undefined,
    showCode: event.showCode === true,
    appliedAt: Date.now(),
  }

  notifyListeners()
  return moved
}

/**
 * True when a polled `review.status` cursor matches the move already applied instantaneously
 * over `/voice` within the last 2.5 seconds, preventing a redundant delayed `refit()`.
 */
export function isDuplicateVoiceCursor(place: string, cursor: ReviewCursor): boolean {
  if (!lastVoiceCursor || lastVoiceCursor.place !== place) return false
  if (Date.now() - lastVoiceCursor.appliedAt > DUPLICATE_CURSOR_WINDOW_MS) {
    lastVoiceCursor = null
    return false
  }
  const cursorIsCode = Boolean(cursor.code)
  if (cursorIsCode !== Boolean(lastVoiceCursor.showCode)) return false
  if (cursor.node) return cursor.node === lastVoiceCursor.node
  if (cursor.step != null) {
    return cursor.step === lastVoiceCursor.rawStep || cursor.step === lastVoiceCursor.uiStep
  }
  return false
}

/** Test-only reset for isolated unit tests. */
export function resetActiveReviewSessionForTest(): void {
  activeUnsubscribe?.()
  activeUnsubscribe = null
  active = null
  lastEmittedKey = ''
  pendingCursor = null
  lastVoiceCursor = null
  listeners.clear()
  notifyWorkspaceListeners()
  workspaceListeners.clear()
}
