import { useEffect, useState } from 'react'
import { autoresearchScope, eligibleAutoresearch, type AutoresearchView } from '#shared/protocol/autoresearch.ts'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import { useNow } from '@/features/chat/use-now.ts'
import { runCommand } from '@/lib/host/client.ts'
import { useHost } from '@/lib/host/index.ts'

const WHILE_WORKING_MS = 5000

/** Never display a retained answer from a replaced owner, conversation, checkout or turn. */
export function useAutoresearch(id: string, hobkin: HobkinSummary | undefined, connected: boolean, done: number) {
  const epoch = useHost(state => state.epoch)
  const home = useHost(state => state.home)
  const [held, setHeld] = useState<{ key: string; value: AutoresearchView | null; error: string | null }>()
  const working = hobkin?.state === 'working'
  const tick = useNow(connected && working, WHILE_WORKING_MS)
  const onPi = hobkin !== undefined && hobkin.engine.kind !== 'claude' && hobkin.engine.kind !== 'antigravity'
  const scope = hobkin ? autoresearchScope(hobkin) : null
  const key = scope === null ? null : JSON.stringify([id, home, epoch, scope, done])
  const scoped = hobkin && eligibleAutoresearch(hobkin) ? scope : null
  useEffect(() => {
    if (!connected || !onPi || key === null) return
    let current = true
    runCommand('autoresearch.read', { id, ...(scoped === null ? {} : { scope: scoped }) }).then(
      value => { if (current) setHeld({ key, value, error: null }) },
      error => { if (current) setHeld({ key, value: null, error: error instanceof Error ? error.message : String(error) }) },
    )
    return () => { current = false }
  }, [id, connected, onPi, key, scoped, tick])
  return connected && onPi && held?.key === key ? { view: held.value, ready: true, error: held.error } : { view: null, ready: false, error: null }
}
