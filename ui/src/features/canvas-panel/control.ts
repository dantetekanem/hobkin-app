import { useCallback, useEffect, useRef, useState } from 'react'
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

/** Brief grace period after the agent's turn finishes before fading out the control glow. */
const FINISH_LINGER_MS = 1800

/** Reads whether Hobkin is controlling `owner`'s canvas right now, distinguishing active commands from an ongoing turn. */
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
    if (ownerWorking) return { active: true, live: false, label: 'Thinking…' }
    return { active: false, live: false, label: null }
  }
  return nav ? { active: true, live: true, label: 'Driving browser' } : { active: false, live: false, label: null }
}

/**
 * Tracks Hobkin's live control session on `owner`'s canvas across commands, thinking pauses, and in-place navigations.
 * Stays solidly active for the entire agent turn so the banner and glow never flicker between commands.
 */
export function useCanvasControl(owner: string): { active: boolean; live: boolean; label: string | null; release: () => void } {
  const slice = useSlice<BrowserSliceLike>('browser')
  const ownerWorking = useHost((state) => {
    if (owner === MAIN_CANVAS) return state.live !== null
    return state.snapshot.hobkins?.some((hobkin) => hobkin.id === owner && hobkin.state === 'working') ?? false
  })
  const now = canvasControlOf(slice, owner, ownerWorking)
  const [lingering, setLingering] = useState(false)
  const [lastLabel, setLastLabel] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const releasedRef = useRef(false)

  const release = useCallback(() => {
    releasedRef.current = true
    if (timer.current !== null) {
      clearTimeout(timer.current)
      timer.current = null
    }
    setLingering(false)
    setLastLabel(null)
    void runCommand('browser.canvas.release' as CommandName, { owner } as never).catch(() => {})
  }, [owner])

  useEffect(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current)
      timer.current = null
    }
    if (now.active) {
      releasedRef.current = false
      setLingering(true)
      if (now.label) setLastLabel(now.label)
      return
    }
    if (!lingering) return
    if (releasedRef.current) {
      setLingering(false)
      setLastLabel(null)
      return
    }
    timer.current = setTimeout(() => {
      timer.current = null
      setLingering(false)
      setLastLabel(null)
      void runCommand('browser.canvas.release' as CommandName, { owner } as never).catch(() => {})
    }, FINISH_LINGER_MS)
    return () => {
      if (timer.current !== null) {
        clearTimeout(timer.current)
        timer.current = null
      }
    }
  }, [now.active, now.label, lingering, owner])

  return {
    active: now.active || lingering,
    live: now.live,
    label: now.active ? now.label : lastLabel,
    release,
  }
}
