import { useCallback } from 'react'
import { MAIN_CANVAS } from '#shared/protocol/canvas.ts'
import type { CommandName } from '#shared/commands/registry.ts'
import { useSlice } from '@/integration/use-slice.ts'
import { runCommand } from '@/lib/host/client.ts'
import { useHost } from '@/lib/host/index.ts'

export interface ActiveCanvasControl {
  owner: string
  label: string
  live?: boolean
  since: number
}

interface BrowserSliceLike {
  navigation?: { owner: string }[]
  controlling?: ActiveCanvasControl[]
}

/**
 * Reads whether Hobkin is controlling `owner`'s canvas right now.
 * Pure selector so `CanvasPane`, `CanvasScreen`, and `BrowserPane` always agree on the exact same frame
 * with zero competing client timers or release races.
 */
export function canvasControlOf(
  slice: unknown,
  owner: string,
  ownerWorking = true,
): { active: boolean; live: boolean; label: string | null } {
  if (!slice || typeof slice !== 'object') return { active: false, label: null, live: false }
  const { controlling, navigation } = slice as BrowserSliceLike
  const nav = Array.isArray(navigation) && navigation.some((item) => item?.owner === owner)
  const entry = Array.isArray(controlling) ? controlling.find((item) => item?.owner === owner) : undefined
  if (entry) {
    const live = entry.live !== false || nav
    if (live) return { active: true, live: true, label: entry.label || 'Driving browser' }
    if (ownerWorking) return { active: true, live: false, label: 'Working…' }
    return { active: false, live: false, label: null }
  }
  return nav ? { active: true, live: true, label: 'Driving browser' } : { active: false, live: false, label: null }
}

/**
 * Tracks Hobkin's live control session on `owner`'s canvas across commands, thinking pauses, and in-place navigations.
 * Session lifetime is owned by the host so the banner and aurora glow never flicker or race across mounted views.
 */
export function useCanvasControl(owner: string): { active: boolean; live: boolean; label: string | null; release: () => void } {
  const slice = useSlice<BrowserSliceLike>('browser')
  const ownerWorking = useHost((state) => {
    if (!state.snapshotReady) return true
    if (owner === MAIN_CANVAS) return state.live !== null || state.snapshot.busy === true
    return state.snapshot.hobkins?.some((hobkin) => hobkin.id === owner && hobkin.state === 'working') ?? false
  })

  const release = useCallback(() => {
    void runCommand('browser.canvas.release' as CommandName, { owner } as never).catch(() => {})
  }, [owner])

  return { ...canvasControlOf(slice, owner, ownerWorking), release }
}
