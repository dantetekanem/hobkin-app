import { useEffect, useId } from 'react'
import { create } from 'zustand'
import { useHost } from '@/lib/host/index.ts'
import type { Lesson } from './lessons.ts'
import type { Opportunity } from './observe.ts'

/** Only the feature itself knows whether this control is actually offered (not a guessed list length in chat). */
export const useLocalOccasions = create<Record<string, Opportunity & { home: string }>>(() => ({}))

export function useTipOccasion(lesson: Lesson, key?: string | false | null): void {
  const slot = useId()
  const home = useHost(s => s.home)
  useEffect(() => {
    if (!key || !home) return
    useLocalOccasions.setState({ [slot]: { home, lesson, key } })
    return () => useLocalOccasions.setState(previous => {
      const remaining = { ...previous }; delete remaining[slot]; return remaining
    }, true)
  }, [home, key, lesson, slot])
}
