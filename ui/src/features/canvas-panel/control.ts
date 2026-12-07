import { useEffect, useRef, useState } from 'react'
import { useSlice } from '@/integration/use-slice.ts'

export interface ActiveCanvasControl {
  owner: string
  label: string
  since: number
}

interface BrowserSliceLike {
  navigation?: { owner: string }[]
  controlling?: ActiveCanvasControl[]
}

/** How long the "Being controlled by Hobkin" glow lingers after a step finishes so rapid actions stay smooth. */
const LINGER_MS = 2400

/** Reads whether Hobkin is actively driving `owner`'s canvas right now, and what it is doing. */
export function canvasControlOf(slice: unknown, owner: string): { active: boolean; label: string | null } {
  if (!slice || typeof slice !== 'object') return { active: false, label: null }
  const { controlling, navigation } = slice as BrowserSliceLike
  const entry = Array.isArray(controlling) ? controlling.find((item) => item?.owner === owner) : undefined
  if (entry) return { active: true, label: entry.label || null }
  const nav = Array.isArray(navigation) && navigation.some((item) => item?.owner === owner)
  return nav ? { active: true, label: 'Driving browser' } : { active: false, label: null }
}

/** Smoothly tracks Hobkin's live control of `owner`'s canvas, holding the glow briefly between back-to-back commands. */
export function useCanvasControl(owner: string): { active: boolean; live: boolean; label: string | null } {
  const slice = useSlice<BrowserSliceLike>('browser')
  const now = canvasControlOf(slice, owner)
  const [lingering, setLingering] = useState(false)
  const [lastLabel, setLastLabel] = useState<string | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current)
      timer.current = null
    }
    if (now.active) {
      setLingering(true)
      if (now.label) setLastLabel(now.label)
      return
    }
    if (!lingering) return
    timer.current = setTimeout(() => {
      timer.current = null
      setLingering(false)
      setLastLabel(null)
    }, LINGER_MS)
    return () => {
      if (timer.current !== null) {
        clearTimeout(timer.current)
        timer.current = null
      }
    }
  }, [now.active, now.label, lingering])

  return {
    active: now.active || lingering,
    live: now.active,
    label: now.active ? now.label : lastLabel,
  }
}
