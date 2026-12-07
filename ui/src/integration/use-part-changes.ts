import { useEffect, useReducer } from 'react'
import { useRunningParts } from './use-running-parts.ts'

/**
 * A count that moves each time a part says something its `home` or `spotlight` reads besides its slice has changed
 * (`WindowPart.subscribe`). A memo that reads the parts names it among what it follows.
 */
export function usePartChanges(): number {
  const [count, moved] = useReducer((at: number) => at + 1, 0)
  const parts = useRunningParts()
  useEffect(() => {
    const stops = parts.flatMap((part) => (part.subscribe ? [part.subscribe(() => moved())] : []))
    return () => {
      for (const stop of stops) stop()
    }
  }, [parts])
  return count
}
