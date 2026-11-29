import { useCallback, type SetStateAction } from 'react'
import { create } from 'zustand'

// Drafts belong to the window, not to the talk box that unmounts on an agent switch.
const useDrafts = create(() => new Map<string, string>())

export function useAgentDraft(agent: string) {
  const text = useDrafts((drafts) => drafts.get(agent) ?? '')
  const setText = useCallback((update: SetStateAction<string>) => {
    useDrafts.setState((drafts) => {
      const current = drafts.get(agent) ?? ''
      const next = typeof update === 'function' ? update(current) : update
      if (next === current) return drafts
      const changed = new Map(drafts)
      if (next) changed.set(agent, next)
      else changed.delete(agent)
      return changed
    }, true)
  }, [agent])
  return [text, setText] as const
}
