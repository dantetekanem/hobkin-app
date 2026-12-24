import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { create } from 'zustand'
import { hobkinBriefKey, type HobkinBrief, type HobkinSummary } from '#shared/protocol/hobkins.ts'
import { hostStore, runCommand } from '@/lib/host/index.ts'

/** How long an agent must sit untouched before returning to it surfaces the floating two-line brief. */
export const BRIEF_IDLE_MS = 15 * 60_000
/** A press this soon after the brief appears is the one that brought the user back to the window, not a click away. */
export const BRIEF_PRESS_GRACE_MS = 250
/** Minimum interval between user-activity timestamp refreshes while actively viewing an agent. */
const ACTIVITY_THROTTLE_MS = 30_000
const STORAGE_KEY = 'hobkin-agent-brief-activity-v1'
const MAX_STORED_PER_HOME = 128

export type BriefVisibility = 'hidden' | 'loading' | 'shown'

/**
 * Pure per-agent state machine for the floating two-line catch-up brief (`_specs/tla/AgentRecentBrief.tla`).
 * Every async fetch carries the monotonic `token` minted when entering `loading`, so late, stale, or post-dismissal
 * responses are always ignored.
 */
export interface AgentBriefSlot {
  visibility: BriefVisibility
  /** Settled turn key currently loading or displayed, or null while hidden. */
  activeKey: string | null
  /** Resolved structured brief when `visibility === 'shown'`, else null. */
  brief: HobkinBrief | null
  /** Plain fallback text when `visibility === 'shown'`, else null. */
  text: string | null
  /** Monotonic request token invalidated on dismiss, turn start, new request, or home switch. */
  token: number
  /** Timestamp (ms) when the user last actively viewed or interacted with this agent. */
  lastActiveAt: number | null
  /** Key dismissed during the current active stretch; cleared on the next idle gap or manual `/recap`. */
  dismissedKey: string | null
  /** True when the current loading/shown brief was triggered manually via `/recap`. */
  manual: boolean
}

export interface BriefFetchRequest {
  key: string
  token: number
  again: boolean
}

export interface BriefTransition {
  slot: AgentBriefSlot
  fetch: BriefFetchRequest | null
}

export function initialBriefSlot(lastActiveAt: number | null = null): AgentBriefSlot {
  return {
    visibility: 'hidden',
    activeKey: null,
    brief: null,
    text: null,
    token: 0,
    lastActiveAt,
    dismissedKey: null,
    manual: false,
  }
}

/** Whether returning to this agent at `now` crosses `idleMs` since the user's last activity (or last settled turn). */
export function isIdleGap(
  slot: Pick<AgentBriefSlot, 'lastActiveAt'>,
  settledAtMs: number | null,
  now: number,
  idleMs = BRIEF_IDLE_MS,
): boolean {
  const anchor = slot.lastActiveAt ?? settledAtMs
  return anchor !== null && Number.isFinite(anchor) && now - anchor >= idleMs
}

/**
 * Called when the user opens an agent page, returns to the Hobkin window, or interacts after an idle break.
 * - Never shows while `working` or before any turn has settled (`key === null`).
 * - Never re-shows automatically during the same active stretch (`!idle`) once dismissed.
 * - Advances `lastActiveAt` on arrival so quick tab switches never double-trigger.
 */
export function onVisitOrReturn(
  slot: AgentBriefSlot,
  input: { key: string | null; working: boolean; settledAtMs: number | null; now: number; idleMs?: number },
): BriefTransition {
  const { key, working, settledAtMs, now, idleMs = BRIEF_IDLE_MS } = input
  const idle = isIdleGap(slot, settledAtMs, now, idleMs)

  if (!key) {
    return {
      slot: {
        ...slot,
        visibility: 'hidden',
        activeKey: null,
        brief: null,
        text: null,
        lastActiveAt: now,
        manual: false,
        ...(idle ? { dismissedKey: null } : {}),
      },
      fetch: null,
    }
  }

  if (working) {
    return {
      slot: {
        ...slot,
        lastActiveAt: now,
        ...(idle ? { dismissedKey: null } : {}),
      },
      fetch: null,
    }
  }

  if (!idle) {
    // Active return inside the idle window: preserve an already-visible card for the same key, never re-open a dismissed one.
    if (slot.activeKey !== null && slot.activeKey !== key) {
      return {
        slot: { ...slot, visibility: 'hidden', activeKey: null, brief: null, text: null, token: slot.token + 1, lastActiveAt: now, manual: false },
        fetch: null,
      }
    }
    return { slot: { ...slot, lastActiveAt: now }, fetch: null }
  }

  // Fresh idle break: clear any prior dismissal. If the same key is already visible or loading, keep it without flickering.
  if ((slot.visibility === 'shown' || slot.visibility === 'loading') && slot.activeKey === key) {
    return { slot: { ...slot, lastActiveAt: now, dismissedKey: null }, fetch: null }
  }

  const token = slot.token + 1
  return {
    slot: {
      visibility: 'loading',
      activeKey: key,
      brief: null,
      text: null,
      token,
      lastActiveAt: now,
      dismissedKey: null,
      manual: false,
    },
    fetch: { key, token, again: false },
  }
}

/** Explicit `/recap` command: opens (or refreshes when already shown or `fresh` is set) the floating brief for `key`. */
export function onManualRecap(
  slot: AgentBriefSlot,
  input: { key: string | null; now: number; fresh?: boolean },
): BriefTransition {
  const { key, now, fresh = false } = input
  if (!key) return { slot: { ...slot, lastActiveAt: now }, fetch: null }

  const again = fresh || (slot.visibility === 'shown' && slot.activeKey === key)
  const token = slot.token + 1
  return {
    slot: {
      visibility: 'loading',
      activeKey: key,
      brief: null,
      text: null,
      token,
      lastActiveAt: now,
      dismissedKey: null,
      manual: true,
    },
    fetch: { key, token, again },
  }
}

/** Applies an async `hobkin.brief` result iff its token and key still match the active loading state. */
export function onBriefResolved(
  slot: AgentBriefSlot,
  result: { key: string; token: number; brief: HobkinBrief | null },
): AgentBriefSlot {
  if (slot.visibility !== 'loading' || slot.token !== result.token || slot.activeKey !== result.key) return slot
  if (!result.brief || !result.brief.text || result.brief.key !== result.key) {
    return { ...slot, visibility: 'hidden', activeKey: null, brief: null, text: null, manual: false }
  }
  return { ...slot, visibility: 'shown', brief: result.brief, text: result.brief.text }
}

/**
 * User closes the floating brief: `×`, a click anywhere, or typing in the message box. Increments token so any
 * in-flight fetch is ignored. A hidden brief stays exactly as it is, so every keystroke may ask.
 */
export function onBriefDismiss(slot: AgentBriefSlot, now: number): AgentBriefSlot {
  if (slot.visibility === 'hidden') return slot
  return {
    visibility: 'hidden',
    activeKey: null,
    brief: null,
    text: null,
    token: slot.token + 1,
    lastActiveAt: now,
    dismissedKey: slot.activeKey,
    manual: false,
  }
}

/** User sends a message or a new turn begins (`working`): immediately clears any visible/loading brief. */
export function onTurnStarted(slot: AgentBriefSlot, now: number): AgentBriefSlot {
  return {
    visibility: 'hidden',
    activeKey: null,
    brief: null,
    text: null,
    token: slot.token + 1,
    lastActiveAt: now,
    dismissedKey: null,
    manual: false,
  }
}

/** Records user presence while actively viewing an agent without disturbing a visible brief. */
export function onActiveHeartbeat(slot: AgentBriefSlot, now: number): AgentBriefSlot {
  return { ...slot, lastActiveAt: now }
}

/**
 * Where clicks close a brief: inside its own `[data-agent-pane]` when sharing a grid, so clicking in one brief or pane
 * never closes another pane's brief; otherwise anywhere in `fallback` (the window). In a grid without a resolved pane
 * element, returns null rather than falling back to the shared window.
 */
export function briefClickTarget(
  anchor: Pick<Element, 'closest'> | null | undefined,
  fallback: EventTarget,
  inPane = false,
): EventTarget | null {
  const pane = anchor?.closest?.('[data-agent-pane]')
  if (pane) return pane
  return inPane ? null : fallback
}

/**
 * Closes a brief shown at `shownAt` (`performance.now()`) on a click inside `scope` (the brief's pane in a grid,
 * or the window when alone), the brief included.
 * - Waits for the click, not the press: the brief leaving moves the conversation, and the click must land first.
 * - Counts only a click whose press began after the brief was up, so the one that opened it never closes it.
 */
export function closeOnClick(scope: EventTarget, shownAt: number, close: () => void): () => void {
  let armed = false
  const onPress = (event: Event) => {
    armed = event.timeStamp - shownAt >= BRIEF_PRESS_GRACE_MS
  }
  const onClick = () => {
    if (!armed) return
    armed = false
    close()
  }
  scope.addEventListener('pointerdown', onPress, true)
  scope.addEventListener('click', onClick, true)
  return () => {
    scope.removeEventListener('pointerdown', onPress, true)
    scope.removeEventListener('click', onClick, true)
  }
}

// --- Persistent per-home activity timestamps ---

type StoredActivity = Record<string, Record<string, number>>

function readStoredActivity(): StoredActivity {
  try {
    const raw = globalThis.localStorage?.getItem(STORAGE_KEY)
    if (!raw) return {}
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const out: StoredActivity = {}
    for (const [home, entries] of Object.entries(parsed as Record<string, unknown>)) {
      if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue
      const clean: Record<string, number> = {}
      for (const [id, at] of Object.entries(entries as Record<string, unknown>)) {
        if (typeof at === 'number' && Number.isFinite(at) && at > 0) clean[id] = at
      }
      out[home] = clean
    }
    return out
  } catch {
    return {}
  }
}

function writeStoredActivity(all: StoredActivity): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(all))
  } catch {
    // Storage unavailable or full: in-memory state still works.
  }
}

function saveLastActive(home: string | null, id: string, at: number): void {
  if (!home) return
  const all = readStoredActivity()
  const current = { ...(all[home] ?? {}), [id]: at }
  const entries = Object.entries(current)
  if (entries.length > MAX_STORED_PER_HOME) {
    entries.sort((a, b) => b[1] - a[1])
    all[home] = Object.fromEntries(entries.slice(0, MAX_STORED_PER_HOME))
  } else {
    all[home] = current
  }
  writeStoredActivity(all)
}

function loadLastActive(home: string | null, id: string): number | null {
  if (!home) return null
  const at = readStoredActivity()[home]?.[id]
  return typeof at === 'number' && Number.isFinite(at) ? at : null
}

// --- Zustand store scoped by active home ---

interface RecentBriefStore {
  home: string | null
  slots: Record<string, AgentBriefSlot>
  ensureHome: (home: string | null) => void
  slotOf: (home: string | null, id: string) => AgentBriefSlot
  visit: (
    home: string | null,
    id: string,
    input: { key: string | null; working: boolean; settledAtMs: number | null; now?: number; idleMs?: number },
  ) => BriefFetchRequest | null
  manualRecap: (
    home: string | null,
    id: string,
    input: { key: string | null; fresh?: boolean; now?: number },
  ) => BriefFetchRequest | null
  resolve: (home: string | null, id: string, result: { key: string; token: number; brief: HobkinBrief | null }) => void
  dismiss: (home: string | null, id: string, now?: number) => void
  turnStarted: (home: string | null, id: string, now?: number) => void
  heartbeat: (home: string | null, id: string, now?: number) => void
}

const EMPTY_SLOT = initialBriefSlot()

export const useRecentBriefStore = create<RecentBriefStore>()((set, get) => ({
  home: null,
  slots: {},
  ensureHome: (home) => {
    if (get().home === home) return
    set({ home, slots: {} })
  },
  slotOf: (home, id) => {
    const state = get()
    if (state.home !== home) return initialBriefSlot(loadLastActive(home, id))
    return state.slots[id] ?? initialBriefSlot(loadLastActive(home, id))
  },
  visit: (home, id, { key, working, settledAtMs, now = Date.now(), idleMs = BRIEF_IDLE_MS }) => {
    const current = get().slotOf(home, id)
    const { slot, fetch } = onVisitOrReturn(current, { key, working, settledAtMs, now, idleMs })
    set((state) => ({
      home,
      slots: { ...(state.home === home ? state.slots : {}), [id]: slot },
    }))
    if (slot.lastActiveAt !== null) saveLastActive(home, id, slot.lastActiveAt)
    return fetch
  },
  manualRecap: (home, id, { key, fresh = false, now = Date.now() }) => {
    const current = get().slotOf(home, id)
    const { slot, fetch } = onManualRecap(current, { key, fresh, now })
    set((state) => ({
      home,
      slots: { ...(state.home === home ? state.slots : {}), [id]: slot },
    }))
    if (slot.lastActiveAt !== null) saveLastActive(home, id, slot.lastActiveAt)
    return fetch
  },
  resolve: (home, id, result) => {
    set((state) => {
      if (state.home !== home) return state
      const current = state.slots[id]
      if (!current) return state
      const next = onBriefResolved(current, result)
      if (next === current) return state
      return { slots: { ...state.slots, [id]: next } }
    })
  },
  dismiss: (home, id, now = Date.now()) => {
    const current = get().slotOf(home, id)
    const next = onBriefDismiss(current, now)
    if (next === current) return
    set((state) => ({
      home,
      slots: { ...(state.home === home ? state.slots : {}), [id]: next },
    }))
    saveLastActive(home, id, now)
  },
  turnStarted: (home, id, now = Date.now()) => {
    const current = get().slotOf(home, id)
    const next = onTurnStarted(current, now)
    set((state) => ({
      home,
      slots: { ...(state.home === home ? state.slots : {}), [id]: next },
    }))
    saveLastActive(home, id, now)
  },
  heartbeat: (home, id, now = Date.now()) => {
    const current = get().slotOf(home, id)
    const next = onActiveHeartbeat(current, now)
    set((state) => ({
      home,
      slots: { ...(state.home === home ? state.slots : {}), [id]: next },
    }))
    saveLastActive(home, id, now)
  },
}))

function settledTimeMs(hobkin: HobkinSummary | undefined): number | null {
  if (!hobkin?.last?.at) return null
  const parsed = Date.parse(hobkin.last.at)
  return Number.isFinite(parsed) ? parsed : null
}

function windowFocused(): boolean {
  if (typeof document === 'undefined') return true
  if (document.visibilityState === 'hidden') return false
  return typeof document.hasFocus !== 'function' || document.hasFocus()
}

/**
 * Drives the floating two-line brief for one durable hobkin:
 * - Evaluates idle return when the page becomes visible, when the window regains focus/visibility, or when the user
 *   interacts after sitting idle.
 * - Clears automatically when a new turn starts or the user sends a message.
 * - Closes on a click inside this agent's pane when sharing a grid (or anywhere in the window when alone).
 * - Exposes `recap()` for `/recap` and `dismiss()` for `×` and typing.
 */
export function useRecentBrief({
  id,
  home,
  hobkin,
  connected,
  active,
  scope,
  inPane = false,
  onUnavailable,
}: {
  id: string
  home: string | null
  hobkin: HobkinSummary | undefined
  connected: boolean
  /** True while this agent's page is mounted and shown (not hidden in kept-pages cache). */
  active: boolean
  /** Element inside this agent's composer/pane used to scope click-to-close to its own grid pane. */
  scope?: RefObject<Pick<Element, 'closest'> | null>
  /** True while mounted inside a multi-agent grid pane (`usePane() !== null`). */
  inPane?: boolean
  /** Called if an explicit `/recap` finds no settled turn or no fast model. */
  onUnavailable?: (message: string) => void
}) {
  const slot = useRecentBriefStore((state) => (state.home === home ? state.slots[id] ?? EMPTY_SLOT : EMPTY_SLOT))
  const key = hobkinBriefKey(hobkin)
  const working = hobkin?.state === 'working'
  const run = hobkin?.run ?? null
  const settledAtMs = settledTimeMs(hobkin)
  const lastRunRef = useRef<{ id: string; run: string | null }>({ id, run })
  const lastHeartbeatRef = useRef(0)

  // Reset store cleanly on home switch.
  useEffect(() => {
    useRecentBriefStore.getState().ensureHome(home)
  }, [home])

  const executeFetch = useCallback(
    (request: BriefFetchRequest | null, isManual: boolean) => {
      if (!request || !connected) return
      void runCommand('hobkin.brief', { id, ...(request.again ? { again: true } : {}) })
        .then(
          (result: HobkinBrief | null) => {
            if (hostStore.getState().home !== home) return
            const matched = result && result.key === request.key ? result : null
            useRecentBriefStore.getState().resolve(home, id, { key: request.key, token: request.token, brief: matched })
            if (!matched && isManual) onUnavailable?.('No fast-tier brief is available right now.')
          },
          () => {
            if (hostStore.getState().home !== home) return
            useRecentBriefStore.getState().resolve(home, id, { key: request.key, token: request.token, brief: null })
            if (isManual) onUnavailable?.('Could not generate a brief right now.')
          },
        )
    },
    [connected, home, id, onUnavailable],
  )

  // Clear any visible/loading brief when a new turn begins on this same agent (`run` starts or changes).
  useEffect(() => {
    const previous = lastRunRef.current
    lastRunRef.current = { id, run }
    if (previous.id === id && run && run !== previous.run) {
      useRecentBriefStore.getState().turnStarted(home, id)
    }
  }, [home, id, run])

  // Check idle return on page activation and when settled turn state becomes ready while active.
  useEffect(() => {
    if (!active || !connected || !home || !hobkin) return
    if (!windowFocused()) return
    const now = Date.now()
    lastHeartbeatRef.current = now
    const request = useRecentBriefStore.getState().visit(home, id, { key, working, settledAtMs, now })
    executeFetch(request, false)
  }, [active, connected, home, id, key, working, settledAtMs, hobkin !== undefined, executeFetch])

  // Listen for window return (focus / visibility) and post-idle user activity while staying on the same page.
  useEffect(() => {
    if (!active || !connected || !home || typeof window === 'undefined' || typeof document === 'undefined') return

    const checkReturn = () => {
      if (!windowFocused()) return
      const now = Date.now()
      lastHeartbeatRef.current = now
      const request = useRecentBriefStore.getState().visit(home, id, { key, working, settledAtMs, now })
      executeFetch(request, false)
    }

    const onUserEvent = () => {
      if (!windowFocused()) return
      const now = Date.now()
      const current = useRecentBriefStore.getState().slotOf(home, id)
      if (isIdleGap(current, settledAtMs, now)) {
        lastHeartbeatRef.current = now
        const request = useRecentBriefStore.getState().visit(home, id, { key, working, settledAtMs, now })
        executeFetch(request, false)
        return
      }
      if (now - lastHeartbeatRef.current >= ACTIVITY_THROTTLE_MS) {
        lastHeartbeatRef.current = now
        useRecentBriefStore.getState().heartbeat(home, id, now)
      }
    }

    // Ignore WebKit's synthetic pointermove after scrolling under a stationary pointer (`app/away.ts`).
    let pointerX = Number.NaN
    let pointerY = Number.NaN
    const onPointerMove = (event: Event) => {
      const { screenX, screenY } = event as MouseEvent
      if (screenX === pointerX && screenY === pointerY) return
      pointerX = screenX
      pointerY = screenY
      onUserEvent()
    }

    const onFocus = (event: Event) => {
      if (event.target === window) checkReturn()
    }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') checkReturn()
    }

    const opts = { capture: true, passive: true } as const
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pointerdown', onUserEvent, opts)
    window.addEventListener('pointermove', onPointerMove, opts)
    window.addEventListener('keydown', onUserEvent, opts)
    window.addEventListener('wheel', onUserEvent, opts)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pointerdown', onUserEvent, opts)
      window.removeEventListener('pointermove', onPointerMove, opts)
      window.removeEventListener('keydown', onUserEvent, opts)
      window.removeEventListener('wheel', onUserEvent, opts)
    }
  }, [active, connected, home, id, key, working, settledAtMs, executeFetch])

  const dismiss = useCallback(() => {
    useRecentBriefStore.getState().dismiss(home, id)
  }, [home, id])

  // The token names one opening of the brief, so each opening waits for a press of its own.
  // In a multi-agent grid, listen only on this agent's own pane so clicking one brief never closes another's.
  const visible = slot.visibility !== 'hidden'
  useEffect(() => {
    if (!active || !visible || typeof window === 'undefined') return
    const target = briefClickTarget(scope?.current, window, inPane)
    if (!target) return
    return closeOnClick(target, performance.now(), dismiss)
  }, [active, visible, slot.token, dismiss, scope, inPane])

  const notifySent = useCallback(() => {
    useRecentBriefStore.getState().turnStarted(home, id)
  }, [home, id])

  const recap = useCallback(
    ({ fresh = false }: { fresh?: boolean } = {}) => {
      if (!key) {
        onUnavailable?.('No finished turn to brief yet.')
        return
      }
      const request = useRecentBriefStore.getState().manualRecap(home, id, { key, fresh })
      executeFetch(request, true)
    },
    [executeFetch, home, id, key, onUnavailable],
  )

  return {
    visibility: slot.visibility,
    brief: slot.brief,
    text: slot.text,
    dismiss,
    notifySent,
    recap,
  }
}
