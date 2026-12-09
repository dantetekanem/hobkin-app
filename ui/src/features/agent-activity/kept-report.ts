import { useEffect, useRef, useState } from 'react'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { runCommand, useHost } from '@/lib/host/index.ts'
import type { ReportFile } from './steps.ts'

/** A report teams keeps for an agent that came back in a group, as its row has it: not asked for yet, being read, read, or gone. */
export type KeptReport = { state: 'idle' | 'reading' | 'missing' } | { state: 'read'; text: string }

/**
 * Reads the report teams keeps for an agent that came back in a group (`teams.report`), the first time its row opens,
 * and only once. A reply that comes after the row is gone is let go.
 */
export function useKeptReport(file: ReportFile | undefined, wanted: boolean): KeptReport {
  const epoch = useHost(state => state.epoch)
  const home = useHost(state => state.home)
  const team = file?.team, name = file?.file
  const key = JSON.stringify([epoch, home, team, name])
  const [held, setHeld] = useState<{ key: string; report: KeptReport }>({ key, report: { state: 'idle' } })
  const drawn = useRef<string | null>(null)
  const requested = useRef<string | null>(null)
  useEffect(() => {
    drawn.current = key
    return () => { drawn.current = null }
  }, [key])

  useEffect(() => {
    if (!wanted || !team || !name || requested.current === key) return
    const before = hostStore.getState()
    if (!isLive(before) || !before.snapshotReady) return
    requested.current = key
    setHeld({ key, report: { state: 'reading' } })
    const finish = (report: KeptReport) => {
      const now = hostStore.getState()
      if (drawn.current === key && requested.current === key && isLive(now) && now.snapshotReady && now.owner === before.owner && now.epoch === before.epoch && now.home === before.home) setHeld({ key, report })
    }
    void runCommand('teams.report', { team, file: name }).then(
      found => finish(found ? { state: 'read', text: found.text } : { state: 'missing' }),
      () => finish({ state: 'missing' }),
    )
  }, [wanted, team, name, key])
  return held.key === key ? held.report : { state: 'idle' }
}
