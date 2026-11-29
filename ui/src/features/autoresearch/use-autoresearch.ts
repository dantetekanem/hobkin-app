import { useEffect, useState } from 'react'
import type { AutoresearchView } from '#shared/protocol/autoresearch.ts'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import { useNow } from '@/features/chat/use-now.ts'
import { runCommand } from '@/lib/host/client.ts'

/** The last answer for each hobkin, so a page opened again shows its dashboard at once while it reads again. */
const kept = new Map<string, AutoresearchView | null>()

/** How often a working hobkin's session is read again: its hooks and learnings write the log too. */
const WHILE_WORKING_MS = 5000

/**
 * The autoresearch session in a durable hobkin's folder (`autoresearch.read`, _specs/080-autoresearch), read when its page
 * opens, when its turns or state change, after each of pi-autoresearch's calls finishes (`done`), and every few seconds
 * while it works. A refusal leaves what was shown. A hobkin on Claude Code runs no Pi extension, so it is never asked.
 */
export function useAutoresearch(id: string, hobkin: HobkinSummary | undefined, connected: boolean, done: number): AutoresearchView | null {
  const [view, setView] = useState<AutoresearchView | null>(() => kept.get(id) ?? null)
  const working = hobkin?.state === 'working'
  const tick = useNow(connected && working, WHILE_WORKING_MS)
  const onPi = hobkin !== undefined && hobkin.engine.kind !== 'claude'
  const key = hobkin ? `${hobkin.state}:${hobkin.turns}:${hobkin.last?.at ?? ''}:${done}:${working ? tick : 0}` : null

  useEffect(() => {
    if (!connected || !onPi || key === null) return
    let current = true
    runCommand('autoresearch.read', { id }).then(
      (answer) => {
        if (!current) return
        kept.set(id, answer)
        setView(answer)
      },
      () => {},
    )
    return () => {
      current = false
    }
  }, [id, connected, onPi, key])

  return onPi ? view : null
}
