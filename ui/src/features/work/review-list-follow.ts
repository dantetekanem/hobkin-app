import type { ReviewList } from '#shared/review/status.ts'
import { hostStore, runCommand } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { isActive } from './ai-reviews.ts'
import { onAnyReviewStarted } from './review-started.ts'

const PROGRESS_MS = 1_000
const SAFETY_MIN_MS = 10_000
const SAFETY_MAX_MS = 15_000

export interface ReviewListFollow {
  askNow(): void
  setFast(fast: boolean): void
  stop(): void
}

interface Follower {
  owner: string
  fast: boolean
  /** The queue must not certify the menu's cached rows as a new answer. */
  refreshOnEntry?: boolean
  onList: (list: ReviewList, cached?: boolean) => void
  onError: (message: string) => void
}

interface Environment {
  run: () => Promise<ReviewList>
  /** Null while the window is hidden or away, or the connection isn't ready. */
  readableOwner: () => string | null
  watch: (changed: () => void) => () => void
  random?: () => number
}

/** One read and one clock per owner, no matter how many screens show its list. */
export function createReviewListSource({ run, readableOwner, watch, random = Math.random }: Environment) {
  const owners = new Map<string, ReturnType<typeof scope>>()
  let stopWatching: (() => void) | undefined
  let subscribers = 0

  function scope(owner: string) {
    const followers = new Set<Follower>()
    let active = false
    // Keep the flight even when the last follower leaves. A quick remount must not dispatch another read over it.
    // An obsolete flight consumes all invalidations until it settles, then makes way for one trailing read.
    let flight: 'current' | 'obsolete' | null = null
    const obsolete = () => flight === 'obsolete'
    let timer: ReturnType<typeof setTimeout> | undefined
    let list: ReviewList | undefined
    let error: string | undefined
    let running = false
    const fast = () => [...followers].some((follower) => follower.fast)
    const eligible = () => followers.size > 0 && readableOwner() === owner

    const clearTimer = () => {
      clearTimeout(timer)
      timer = undefined
    }
    const retire = () => {
      if (followers.size === 0 && !flight) owners.delete(owner)
    }
    const ask = async () => {
      if (flight || !eligible()) return
      clearTimer()
      flight = 'current'
      try {
        let answer: { list: ReviewList } | { error: string }
        try {
          answer = { list: await run() }
        } catch (failure) {
          answer = { error: failure instanceof Error ? failure.message : String(failure) }
        }
        if (obsolete() || !eligible()) return
        if ('list' in answer) {
          list = answer.list
          error = undefined
          running = list.reviews.some(isActive)
          for (const follower of followers) follower.onList(list)
        } else {
          error = answer.error
          for (const follower of followers) follower.onError(error)
        }
      } finally {
        const trailing = obsolete()
        flight = null
        if (eligible()) {
          if (trailing) void ask()
          else schedule()
        }
        retire()
      }
    }
    const schedule = () => {
      const delay = running && fast() ? PROGRESS_MS : SAFETY_MIN_MS + Math.floor(random() * (SAFETY_MAX_MS - SAFETY_MIN_MS + 1))
      timer = setTimeout(() => {
        timer = undefined
        void ask()
      }, delay)
    }
    const invalidate = () => {
      clearTimer()
      if (flight) flight = 'obsolete'
      else void ask()
    }
    const sync = () => {
      const next = eligible()
      if (next === active) return
      active = next
      invalidate()
    }
    const paceChanged = (wasFast: boolean) => {
      if (timer === undefined || wasFast === fast()) return
      clearTimer()
      if (!eligible()) return
      if (wasFast) schedule()
      else void ask()
    }
    return {
      sync,
      signal() {
        if (eligible()) invalidate()
      },
      add(follower: Follower): ReviewListFollow {
        const wasFast = fast()
        followers.add(follower)
        if (list) follower.onList(list, true)
        if (error !== undefined) follower.onError(error)
        sync()
        if (follower.refreshOnEntry && timer !== undefined) void ask()
        paceChanged(wasFast)
        return {
          askNow() {
            if (followers.has(follower) && eligible()) invalidate()
          },
          setFast(value) {
            if (!followers.has(follower)) return
            const before = fast()
            follower.fast = value
            paceChanged(before)
          },
          stop() {
            const before = fast()
            if (!followers.delete(follower)) return
            if (followers.size === 0) {
              list = undefined
              error = undefined
              running = false
            }
            sync()
            paceChanged(before)
            retire()
            if (--subscribers === 0) {
              stopWatching?.()
              stopWatching = undefined
            }
          },
        }
      },
    }
  }

  return (follower: Follower): ReviewListFollow => {
    if (++subscribers === 1) {
      const stopEnvironment = watch(() => { for (const owned of owners.values()) owned.sync() })
      const stopStarted = onAnyReviewStarted(() => {
        const owner = readableOwner()
        if (owner !== null) owners.get(owner)?.signal()
      })
      stopWatching = () => { stopEnvironment(); stopStarted() }
    }
    const owned = owners.get(follower.owner) ?? scope(follower.owner)
    owners.set(follower.owner, owned)
    return owned.add({ ...follower })
  }
}

export const reviewListOwner = (home: string | null, epoch: number) => JSON.stringify([home, epoch])

const away = () => typeof document !== 'undefined' && (document.visibilityState === 'hidden' || document.documentElement?.hasAttribute?.('data-away'))
const holder = globalThis as { __hobkinReviewList?: ReturnType<typeof createReviewListSource> }

/** The window's shared source, scoped to the connection's current home and snapshot epoch. */
export const followReviewList = (holder.__hobkinReviewList ??= createReviewListSource({
  run: () => runCommand('review.list'),
  readableOwner: () => {
    const state = hostStore.getState()
    return !away() && isLive(state) && state.snapshotReady && state.home !== null ? reviewListOwner(state.home, state.epoch) : null
  },
  watch(changed) {
    const page = typeof document === 'undefined' ? undefined : document
    page?.addEventListener('visibilitychange', changed)
    const root = page?.documentElement
    const awayWatcher = root && typeof MutationObserver === 'function' ? new MutationObserver(changed) : undefined
    if (root) awayWatcher?.observe(root, { attributes: true, attributeFilter: ['data-away'] })
    const stop = hostStore.subscribe((state, previous) => {
      if (state.home !== previous.home || state.epoch !== previous.epoch || state.snapshotReady !== previous.snapshotReady || isLive(state) !== isLive(previous)) changed()
    })
    return () => { page?.removeEventListener('visibilitychange', changed); awayWatcher?.disconnect(); stop() }
  },
}))
