import { useSettings } from '@/features/settings/store.ts'
import { isStill } from './still-rule.ts'

/** What a theme that moves asks of the window it is on (084-theme-styles). */
export interface Stage {
  /** Movement holds still, by the user's setting or the Mac's. */
  still(): boolean
  /** Nobody can see the window: another one covers it, or it is put away. */
  hidden(): boolean
  /** Nobody has touched the window for a while (`away.ts`). */
  resting(): boolean
  /** Hears when one of them may have changed, until the returned function stops it. */
  watch(changed: () => void): () => void
}

const lessMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null

export const windowStage: Stage = {
  still: () => isStill(useSettings.getState().movement, lessMotion?.matches ?? false),
  hidden: () => document.visibilityState === 'hidden',
  resting: () => document.documentElement.hasAttribute('data-resting'),
  watch(changed) {
    const rests = new MutationObserver(changed)
    rests.observe(document.documentElement, { attributes: true, attributeFilter: ['data-resting'] })
    const stopSettings = useSettings.subscribe((state, before) => {
      if (state.movement !== before.movement) changed()
    })
    lessMotion?.addEventListener('change', changed)
    document.addEventListener('visibilitychange', changed)
    return () => {
      rests.disconnect()
      stopSettings()
      lessMotion?.removeEventListener('change', changed)
      document.removeEventListener('visibilitychange', changed)
    }
  },
}
