import { useRef } from 'react'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import { useNewHobkin } from './store.ts'

export type PalKind = 'claude' | 'antigravity' | null

/**
 * Which companion pal a durable hobkin's page draws beside its face (`claude` crab or `antigravity` Gemini sparkle).
 * Known from the moment this window starts one, before the host lists it, and kept once it has ended, so the header
 * never changes its width.
 */
export function usePalKind(id: string, hobkin: HobkinSummary | undefined): PalKind {
  const startedPal = useNewHobkin((store) => {
    if (store.started?.id !== id) return null
    if (store.started.onAntigravity) return 'antigravity' as const
    if (store.started.onClaude) return 'claude' as const
    return null
  })
  const known = useRef<{ id: string; pal: PalKind } | null>(null)
  if (hobkin) {
    known.current = {
      id,
      pal: hobkin.engine.kind === 'claude' ? 'claude' : hobkin.engine.kind === 'antigravity' ? 'antigravity' : null,
    }
  }
  return known.current?.id === id ? known.current.pal : startedPal
}

/** Backwards-compatible wrapper for callers checking specifically for Claude Code. */
export function useOnClaudeCode(id: string, hobkin: HobkinSummary | undefined): boolean {
  return usePalKind(id, hobkin) === 'claude'
}
