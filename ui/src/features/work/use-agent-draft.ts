import { useCallback, type SetStateAction } from 'react'
import { create } from 'zustand'

// Drafts belong to the window, not to the talk box that unmounts on an agent switch.
const useDrafts = create(() => new Map<string, string>())

/** Reload cannot preserve these window-only drafts, even when their talk box is unmounted. */
export const hasAgentDrafts = () => useDrafts.getState().size > 0
export const observeAgentDrafts = (changed: () => void) => useDrafts.subscribe(changed)

export const agentDraftOf = (agent:string) => useDrafts.getState().get(agent) ?? ''

/** Observe a single recipient's draft, including a manual edit or successful send. */
export const observeAgentDraft = (agent:string, changed:()=>void) => useDrafts.subscribe((next,previous)=>{
  if(next.get(agent)!==previous.get(agent))changed()
})

/** The same per-recipient draft change that the agent talk box uses. */
export function changeAgentDraft(agent:string, update:SetStateAction<string>) {
  useDrafts.setState((drafts) => {
      const current = drafts.get(agent) ?? ''
      const next = typeof update === 'function' ? update(current) : update
      if (next === current) return drafts
      const changed = new Map(drafts)
      if (next) changed.set(agent, next)
      else changed.delete(agent)
      return changed
  }, true)
}

export function useAgentDraft(agent:string) {
  const text = useDrafts((drafts) => drafts.get(agent) ?? '')
  const setText = useCallback((update:SetStateAction<string>) => changeAgentDraft(agent,update),[agent])
  return [text, setText] as const
}
