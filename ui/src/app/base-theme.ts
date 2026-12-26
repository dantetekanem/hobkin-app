import { createStore } from 'zustand/vanilla'
import { isBuiltInTheme, type BuiltInTheme } from '#shared/protocol/appearance.ts'

// Keep the base choice distinct from the first-paint color, which is light or dark under a palette of any theme.
function cachedBaseTheme(): BuiltInTheme {
  try {
    const value = localStorage.getItem('hobkin-base-theme') ?? localStorage.getItem('hobkin-theme')
    return isBuiltInTheme(value) ? value : 'system'
  } catch { return 'system' }
}

export const baseTheme = createStore<BuiltInTheme>(cachedBaseTheme)
baseTheme.subscribe(value => {
  try { localStorage.setItem('hobkin-base-theme', value) } catch { /* Session-only mirror. */ }
})
const restorers = new Set<() => void>()

/** Restore the preference without issuing an appearance command or discarding custom colors. */
export function applyBaseTheme(value: unknown) {
  const next = isBuiltInTheme(value) ? value : 'system'
  if (next === baseTheme.getState()) return
  baseTheme.setState(next, true)
  for (const restore of restorers) restore()
}

export function onBaseThemeRestored(restore: () => void) {
  restorers.add(restore)
  return () => restorers.delete(restore)
}
