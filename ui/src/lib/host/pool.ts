import { useEffect, useMemo, useState } from 'react'
import type { PoolOverview } from '#shared/protocol/pool.ts'
import { subscribeClock } from '@/lib/clock.ts'
import { runCommand } from './client.ts'
import { useHost } from './hooks.ts'
import { keepSame } from './keep-same.ts'

export type PoolReading =
  | { status: 'live'; snapshot: PoolOverview }
  | { status: 'loading' | 'unavailable' | 'older-host'; snapshot: null }

/** One read at a time. A new overview replaces the old one, so a finished job leaves the dock. */
export function refreshPool(
  read: () => Promise<PoolOverview>,
  show: (reading: PoolReading) => void,
  subscribe: (refresh: () => Promise<void>) => () => void = refresh => subscribeClock(2000, refresh),
): () => void {
  let stopped = false
  let pending = false
  let unsubscribe: (() => void) | undefined
  const stop = () => {
    stopped = true
    unsubscribe?.()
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
    else if (!stopped) unsubscribe ??= subscribe(refresh)
  }
  void refresh()
  return stop
}

/** Last reported facts only; changing the host or project invalidates both the result and any pending read. */
export function usePoolVisibility(cwd?: string, enabled = true): PoolReading {
  const link = useHost(state => state.link)
  const home = useHost(state => state.home)
  const epoch = useHost(state => state.epoch)
  const ready = useHost(state => state.snapshotReady)
  const active = enabled && link === 'open' && ready
  const source = useMemo(() => ({ cwd, home, epoch, active }), [cwd, home, epoch, active])
  const [result, setResult] = useState<{ source: typeof source; reading: PoolReading } | null>(null)

  useEffect(() => {
    if (!source.active) return
    return refreshPool(
      () => runCommand('pool.overview', source.cwd ? { cwd: source.cwd } : {}),
      reading => setResult(held => held?.source === source ? keepSame(held, { source, reading }) : { source, reading }),
    )
  }, [source])

  if (result?.source === source) return result.reading
  return { status: active ? 'loading' : 'unavailable', snapshot: null }
}
