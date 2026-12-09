import { useEffect } from 'react'
import { create } from 'zustand'
import type { AntigravityChange, AntigravityState } from '#shared/protocol/antigravity.ts'
import type { AntigravityTiersChange } from '#shared/tiers/antigravity.ts'
import { hostStore, runCommand } from '@/lib/host/client.ts'
import { readingHost, sameReadingHost, type ReadingHost } from './readings-owner.ts'
import { useHasHost } from '@/lib/host/index.ts'
import { createAntigravitySaver } from './antigravity-save.ts'
import { readClaudeCode } from './claude-code-store.ts'

interface AntigravityStore {
  state: AntigravityState | null
  observedStatus?: {host:ReadingHost; status:AntigravityState['status']}
  /** Why the first look failed, shown while there is no state. */
  readProblem: string | null
  /** Why the last save failed. */
  saveProblem: string | null
}

/** What the host last said about Antigravity CLI. Both Settings tiles and New hobkin read it. */
export const useAntigravity = create<AntigravityStore>(() => ({ state: null, readProblem: null, saveProblem: null }))

let reading: Promise<void> | null = null
let changes = 0

export function readAntigravity(): Promise<void> {
  const before = changes
  const source = readingHost(hostStore.getState())
  reading ??= runCommand('antigravity.read')
    .then(
      (state) => {
        if (changes === before) useAntigravity.setState({ state, readProblem: null, observedStatus: sameReadingHost(source, hostStore.getState()) ? { host:source, status:state.status } : undefined })
      },
      (error) => {
        useAntigravity.setState({ readProblem: error instanceof Error ? error.message : String(error) })
      },
    )
    .finally(() => {
      reading = null
    })
  return reading
}

/** Antigravity's state once a host is connected, read when a tile or sheet that shows it appears. */
export function useReadAntigravity(): AntigravityState | null {
  const hasHost = useHasHost()
  const state = useAntigravity((store) => store.state)
  useEffect(() => {
    if (hasHost) void readAntigravity()
  }, [hasHost])
  return hasHost ? state : null
}

const saver = createAntigravitySaver({
  current: () => useAntigravity.getState().state,
  show: (state) => {
    changes += 1
    useAntigravity.setState({ state })
  },
  problem: (saveProblem) => useAntigravity.setState({ saveProblem }),
  apply: async (change) => {
    const state = await runCommand('antigravity.apply', change)
    if (change.enabled !== undefined || change.kinds !== undefined || change.tiers !== undefined) {
      void readClaudeCode()
    }
    return state
  },
})

/** Shows a change at once and saves it after a short quiet time, merged with the changes made meanwhile. */
export function saveAntigravity(change: AntigravityChange): void {
  saver.change(change)
}

/**
 * Saves the Models lightbox's tiers on Antigravity at once, when the user applies, and shows what the host kept.
 * Rejects with the host's reason, so the lightbox can say it and stay open.
 */
export async function applyAntigravityTiers(tiers: AntigravityTiersChange): Promise<void> {
  const state = await runCommand('antigravity.apply', { tiers })
  changes += 1
  useAntigravity.setState({ state })
  void readClaudeCode()
}
