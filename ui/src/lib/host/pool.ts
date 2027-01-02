import { useCallback, useSyncExternalStore } from 'react'
import type { PoolOverview } from '#shared/protocol/pool.ts'
import { subscribeClock } from '@/lib/clock.ts'
import { hostStore, runCommand } from './client.ts'
import { useHost } from './hooks.ts'
import { keepSame } from './keep-same.ts'

export type PoolReading =
  | { status: 'live'; snapshot: PoolOverview }
  | { status: 'loading' | 'unavailable' | 'older-host'; snapshot: null }

export const POOL_ACTIVE_MS = 2000
export const POOL_IDLE_MS = 30_000

const LOADING: PoolReading = { status: 'loading', snapshot: null }
const UNAVAILABLE: PoolReading = { status: 'unavailable', snapshot: null }

const cadenceFor = (reading: PoolReading): number =>
  reading.status === 'live' && reading.snapshot.machines.length === 0 && reading.snapshot.jobs.length === 0
    ? POOL_IDLE_MS
    : POOL_ACTIVE_MS

/** One read at a time. A new overview replaces the old one, so a finished job leaves the dock. */
export function refreshPool(
  read: () => Promise<PoolOverview>,
  show: (reading: PoolReading) => void,
  subscribe: (refresh: () => Promise<void>, everyMs: number) => () => void = (refresh, everyMs) => subscribeClock(everyMs, refresh),
): () => void {
  let stopped = false
  let pending = false
  let unsubscribe: (() => void) | undefined
  let subscribedMs: number | null = null
  const stop = () => {
    stopped = true
    unsubscribe?.()
    unsubscribe = undefined
    subscribedMs = null
  }
  const refresh = async () => {
    if (stopped || pending) return
    pending = true
    let reading: PoolReading
    try {
      reading = { status: 'live', snapshot: await read() }
    } catch (error) {
      const unsupported = error instanceof Error && 'code' in error && error.code === 'unknown-command'
      reading = { status: unsupported ? 'older-host' : 'unavailable', snapshot: null }
    }
    pending = false
    if (stopped) return
    show(reading)
    // The same host will not learn a command between ticks. A reconnect starts a new read.
    if (reading.status === 'older-host') stop()
    else if (!stopped) {
      const nextMs = cadenceFor(reading)
      if (subscribedMs !== nextMs) {
        unsubscribe?.()
        subscribedMs = nextMs
        unsubscribe = subscribe(refresh, nextMs)
      }
    }
  }
  void refresh()
  return stop
}

interface SharedPool {
  reading: PoolReading
  listeners: Set<() => void>
  stop: () => void
}

const sharedPools = new Map<string, SharedPool>()

function subscribeSharedPool(key: string, cwd: string | undefined, listener: () => void): () => void {
  let entry = sharedPools.get(key)
  if (!entry) {
    const created: SharedPool = { reading: LOADING, listeners: new Set([listener]), stop: () => {} }
    sharedPools.set(key, created)
    created.stop = refreshPool(
      () => runCommand('pool.overview', cwd ? { cwd } : {}),
      (reading) => {
        const next = keepSame(created.reading, reading)
        if (next === created.reading) return
        created.reading = next
        for (const fn of [...created.listeners]) fn()
      },
      (refresh, everyMs) => subscribeClock(everyMs, () => {
        if (hostStore.getState().link === 'open') void refresh()
      }),
    )
    entry = created
  } else {
    entry.listeners.add(listener)
  }
  return () => {
    if (!entry.listeners.delete(listener)) return
    if (entry.listeners.size === 0) {
      if (sharedPools.get(key) === entry) sharedPools.delete(key)
      entry.stop()
    }
  }
}

import.meta.hot?.dispose(() => {
  for (const entry of sharedPools.values()) entry.stop()
  sharedPools.clear()
})

const NOOP_SUBSCRIBE = () => () => {}

/** Last reported facts only; shared per `(home, epoch, cwd)` so callers never duplicate polling. */
export function usePoolVisibility(cwd?: string, enabled = true): PoolReading {
  const link = useHost(state => state.link)
  const home = useHost(state => state.home)
  const epoch = useHost(state => state.epoch)
  const ready = useHost(state => state.snapshotReady)
  const active = enabled && link === 'open' && ready
  const key = active ? JSON.stringify([home, epoch, cwd ?? '']) : null

  const subscribe = useCallback(
    (listener: () => void) => (key === null ? NOOP_SUBSCRIBE() : subscribeSharedPool(key, cwd, listener)),
    [key, cwd],
  )
  const getSnapshot = useCallback(
    () => (key === null ? UNAVAILABLE : (sharedPools.get(key)?.reading ?? LOADING)),
    [key],
  )
  return useSyncExternalStore(subscribe, getSnapshot, () => (active ? LOADING : UNAVAILABLE))
}
